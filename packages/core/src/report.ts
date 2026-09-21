import console from "node:console";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync, readFileSync, type ReadStream } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { createReportCiContext, detect } from "@allurereport/ci";
/* eslint max-lines: 0 */
import { createProgressLogger } from "@allurereport/cli-commons";
import type {
  AllureHistory,
  CategoryDefinition,
  CiDescriptor,
  HistoryDataPoint,
  MetricHierarchyNode,
  TestResult,
} from "@allurereport/core-api";
import {
  ExpressionError,
  buildMetricHierarchy,
  normalizeCategoriesConfig,
  normalizeQualityGateResults,
  parseIntegerConfigValue,
} from "@allurereport/core-api";
import {
  type AllureStoreDump,
  AllureStoreDumpFiles,
  type Plugin,
  type PluginContext,
  type PluginReportFile,
  type PluginState,
  type PluginSummary,
  type ReportFiles,
  type ResultFile,
  createTestResultRegistry,
  isPluginFatalError,
} from "@allurereport/plugin-api";
import {
  allure1,
  allure2,
  attachments,
  cucumberjson,
  cucumberMessages,
  junitXml,
  openTestReporting,
  readXcResultBundle,
} from "@allurereport/reader";
import { PathResultFile, type ResultsReader } from "@allurereport/reader-api";
import {
  AllureRemoteHistory,
  AllureServiceClient,
  AllureTestOpsClient,
  type AllureServiceApiClient,
  KnownError,
  UnknownError,
} from "@allurereport/service";
import { generateSummary } from "@allurereport/summary";
import { glob } from "glob";
import ZipReadStream from "node-stream-zip";
import pLimit from "p-limit";
import ZipWriteStream from "zip-stream";

import type { FullConfig, PluginInstance } from "./api.js";
import { AllureLocalHistory, createHistory, normalizeHistoryBaseUrl } from "./history.js";
import { DefaultPluginState, PluginFiles, TrackedReportFiles } from "./plugin.js";
import { QualityGate, type QualityGateState } from "./qualityGate/index.js";
import { writeKnownIssues } from "./resolutions.js";
import { SHARED_DIR } from "./sharedStorage.js";
import { DefaultAllureStore } from "./store/store.js";
import {
  ARTIFACTS_MANIFEST_FILENAME,
  type ReportArtifact,
  type ReportArtifactsManifest,
  type RestoreStateDumpInput,
  createReportArtifact,
  deduplicateDumpInputs,
} from "./utils/artifacts.js";
import { environmentIdentityById, environmentIdentityByName } from "./utils/environment.js";
import { RealtimeEventsDispatcher, RealtimeSubscriber } from "./utils/event.js";
import {
  isPerfMetricsEnabled,
  measurePerf,
  PERF_METRIC_NAMES,
  PERF_METRIC_PREFIXES,
  startPerfSpan,
} from "./utils/perf.js";
import { RealtimeChannel } from "./utils/realtimeChannel.js";
import { RealtimeUpdateScheduler } from "./utils/realtimeUpdateScheduler.js";
import { resolveDumpAttachmentPath, UnsafeDumpPathError } from "./utils/safeDumpPath.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const INIT_REQUIRED_ERROR_MESSAGE = "report is not initialised. Call the start() method first.";
const DEFAULT_READ_CONCURRENCY = 64;
const MAX_READ_CONCURRENCY = 256;
const TEST_RESULTS_REGISTRY_FILENAME = "test-results.json";
const QUALITY_GATE_RESULTS_FILENAME = "quality-gate.json";
// directories next to the report ones that are not reports on their own, for example the `export` one with the
// Allure 2 compatible metrics files, so they must not prevent a single report from being moved to the root
const AUXILIARY_OUTPUT_DIRECTORIES = new Set(["export", SHARED_DIR]);
const ROOT_INTEGRATION_FILENAMES = new Set([
  TEST_RESULTS_REGISTRY_FILENAME,
  QUALITY_GATE_RESULTS_FILENAME,
  ARTIFACTS_MANIFEST_FILENAME,
]);
type PluginPerformance = {
  measure<T>(name: string, fn: () => Promise<T>): Promise<T>;
};

type PerfAwarePluginContext = PluginContext & {
  perf?: PluginPerformance;
};

const readConcurrency = () => {
  const parsed = Number.parseInt(process.env.ALLURE_READ_CONCURRENCY ?? "", 10);

  if (!Number.isFinite(parsed)) {
    return DEFAULT_READ_CONCURRENCY;
  }

  return Math.min(MAX_READ_CONCURRENCY, Math.max(1, parsed));
};

const fatalPluginErrorMessage = (pluginId: string, error: Error) =>
  `Plugin "${pluginId}" failed the report generation: ${error.message}`;

const clonePluginSummary = (summary: PluginSummary): PluginSummary => structuredClone(summary);

type RemoteBranchParams = { repo?: string; branch?: string };

const remoteBranchParams = (ci: CiDescriptor | undefined, branch: string | undefined): RemoteBranchParams => {
  const repo = ci?.repoName;

  return repo && branch ? { repo, branch } : {};
};

// For calculating history related data we prioritize target branch over job run branch
const remoteHistoryParams = (ci: CiDescriptor | undefined): RemoteBranchParams => {
  const historyBranch = ci?.targetBranch || ci?.jobRunBranch;

  return remoteBranchParams(ci, historyBranch);
};

const remoteReportParams = (ci: CiDescriptor | undefined): RemoteBranchParams =>
  remoteBranchParams(ci, ci?.jobRunBranch);

const errorDetails = (err: unknown): string => (err instanceof Error ? (err.stack ?? err.message) : String(err));

const getExecutorReportUrl = (executor: unknown): string | undefined => {
  if (!executor || typeof executor !== "object" || !("reportUrl" in executor)) {
    return undefined;
  }

  const { reportUrl } = executor as { reportUrl?: unknown };

  if (typeof reportUrl !== "string") {
    return undefined;
  }

  try {
    return new URL(reportUrl).toString();
  } catch {
    return undefined;
  }
};

const closeReadStream = async (stream: ReadStream): Promise<void> => {
  if (stream.closed) {
    return;
  }

  const closed = once(stream, "close").then(() => undefined);

  if (!stream.destroyed) {
    stream.destroy();
  }

  await closed.catch(() => undefined);
};

export class AllureReport {
  readonly #ci: CiDescriptor | undefined;
  readonly #store: DefaultAllureStore;
  readonly #readers: readonly ResultsReader[];
  readonly #plugins: readonly PluginInstance[];
  readonly #reportFiles: ReportFiles;
  readonly #sharedReportFiles: ReportFiles | undefined;
  readonly #sharedAssetsFiles: ReportFiles | undefined;
  readonly #realtimeChannel: RealtimeChannel;
  readonly #realtimeUpdateScheduler: RealtimeUpdateScheduler;
  readonly #realTime: any;
  readonly #hideLabels: FullConfig["hideLabels"];
  readonly #metricHierarchy: MetricHierarchyNode[];
  readonly #output: string;
  readonly #history: AllureHistory | undefined;
  readonly #historyBaseUrl: string | undefined;
  readonly #appendHistory: boolean;
  readonly #allureServiceClient: AllureServiceApiClient | undefined;
  readonly #qualityGate: QualityGate | undefined;
  readonly #dump: string | undefined;
  readonly #categories: CategoryDefinition[];
  readonly #environments: NonNullable<FullConfig["environments"]>;
  readonly #globalAttachments: FullConfig["globalAttachments"];
  readonly #knownIssuesPath: string | undefined;
  #dumpTempDirs: string[] = [];
  #cwd?: string;
  #state?: Record<string, PluginState>;
  #executionStage: "init" | "running" | "done" = "init";
  #historyDataPoint?: HistoryDataPoint;
  #summaryPath?: string;
  #overviewHref?: string;
  #testResultsRegistryPath?: string;
  #summariesByPluginId: Map<string, PluginSummary> = new Map();
  #publishedRemoteHrefs: Set<string> = new Set();
  #artifactFilesByPath: Map<string, ReportArtifact> = new Map();
  #sharedFiles: Record<string, string> = {};
  #published = false;
  readonly #failedGenerationPlugins = new Set<string>();
  readonly #fatalPluginErrors: { pluginId: string; error: Error }[] = [];
  #endGeneratePerfSpan?: () => void;
  #resolvedReportUrl?: string;
  #reportUrl?: string;

  readonly reportUuid: string;
  readonly reportName: string;

  constructor(opts: FullConfig) {
    const {
      name,
      readers = [allure1, allure2, cucumberjson, cucumberMessages, openTestReporting, junitXml, attachments],
      plugins = [],
      resolutions,
      reportFiles,
      sharedReportFiles,
      sharedAssetsFiles,
      realTime,
      historyPath,
      historyBaseUrl,
      historyLimit,
      flakyDetection,
      appendHistory,
      defaultLabels = {},
      variables = {},
      environment,
      allowedEnvironments,
      environments,
      dynamicEnvironments,
      output,
      hideLabels,
      qualityGate,
      metrics: metricsConfig = opts.performance,
      dump,
      categories,
      allureService,
      globalAttachments,
      cwd,
    } = opts;
    const allureServiceAccessToken = allureService?.accessToken;

    if (allureServiceAccessToken) {
      const allureServiceClientConfig = {
        ...allureService,
        accessToken: allureServiceAccessToken,
        uploadConcurrency: parseIntegerConfigValue(allureService.uploadConcurrency, 1),
      };

      this.#allureServiceClient = allureServiceAccessToken.startsWith("ato1.")
        ? new AllureTestOpsClient(allureServiceClientConfig)
        : allureServiceAccessToken.startsWith("ars1.")
          ? new AllureServiceClient(allureServiceClientConfig)
          : undefined;
    }

    this.reportUuid = randomUUID();
    this.#cwd = cwd ? resolve(cwd) : undefined;
    this.#ci = detect();

    const reportTitleSuffix = this.#ci?.pullRequestName ?? this.#ci?.jobRunName;

    this.reportName = [name, reportTitleSuffix].filter(Boolean).join(" – ");
    this.#realtimeChannel = new RealtimeChannel(() => {
      if (this.#executionStage === "running") {
        this.#store.updateHistoryFlags();
      }
    });
    this.#realtimeUpdateScheduler = new RealtimeUpdateScheduler(this.#runRealtimeUpdate);
    this.#realTime = realTime;
    this.#dump = dump;
    this.#hideLabels = hideLabels;
    this.#environments = environments ?? {};
    this.#globalAttachments = globalAttachments;
    this.#appendHistory = appendHistory ?? true;
    this.#knownIssuesPath = resolutions?.knownIssuesPath;

    if (qualityGate && qualityGate.enabled !== false) {
      this.#qualityGate = new QualityGate(qualityGate);
    }

    this.#categories = normalizeCategoriesConfig(categories);
    this.#metricHierarchy = buildMetricHierarchy(metricsConfig);

    this.#historyBaseUrl =
      !this.#allureServiceClient && historyPath && historyBaseUrl ? normalizeHistoryBaseUrl(historyBaseUrl) : undefined;

    if (this.#allureServiceClient) {
      this.#history = new AllureRemoteHistory({
        limit: historyLimit,
        ...remoteHistoryParams(this.#ci),
        allureServiceClient: this.#allureServiceClient,
      });
    } else if (historyPath) {
      this.#history = new AllureLocalHistory({
        limit: historyLimit,
        historyPath,
      });
    }

    this.#store = new DefaultAllureStore({
      realtimeSubscriber: this.#realtimeChannel.subscriber,
      realtimeDispatcher: this.#realtimeChannel.dispatcher,
      reportVariables: variables,
      environmentsConfig: environments,
      dynamicEnvironments,
      history: this.#history,
      flakyDetection,
      resolutionsConfig: resolutions,
      defaultLabels,
      environment,
      allowedEnvironments,
      metrics: metricsConfig,
    });
    this.#readers = [...readers];
    this.#plugins = [...plugins];
    this.#reportFiles = reportFiles;
    this.#sharedReportFiles = sharedReportFiles
      ? new TrackedReportFiles(sharedReportFiles, (key, filepath) => {
          this.#sharedFiles[key] = filepath;
        })
      : undefined;
    this.#sharedAssetsFiles = sharedAssetsFiles
      ? new TrackedReportFiles(sharedAssetsFiles, (key, filepath) => {
          this.#sharedFiles[key] = filepath;
        })
      : undefined;
    this.#output = output;
  }

  get hasQualityGate() {
    return !!this.#qualityGate;
  }

  get store(): DefaultAllureStore {
    return this.#store;
  }

  get realtimeSubscriber(): RealtimeSubscriber {
    return this.#realtimeChannel.subscriber;
  }

  get realtimeDispatcher(): RealtimeEventsDispatcher {
    return this.#realtimeChannel.dispatcher;
  }

  get reportUrl(): string | undefined {
    return this.#reportUrl ?? this.#resolvedReportUrl;
  }

  set reportUrl(url: string | undefined) {
    this.#reportUrl = url;
  }

  #resolveReportUrl = async (): Promise<void> => {
    if (this.#reportUrl) return;

    // when base url is set, expose root report url to plugins as the main report url
    if (this.#historyBaseUrl) {
      const historyUrl = new URL(this.#historyBaseUrl);
      historyUrl.pathname = `${historyUrl.pathname}index.html`;

      this.#resolvedReportUrl = historyUrl.toString();
      return;
    }

    const executorReportUrl = getExecutorReportUrl(await this.#store.metadataByKey("allure2_executor"));
    if (!executorReportUrl) return;

    this.#resolvedReportUrl = executorReportUrl;
  };

  #createHistoryDataPoint = async (flattenReport: boolean): Promise<HistoryDataPoint> => {
    const allTrs = await Promise.all(
      (await this.#store.allTestResults()).map(async (tr) => ({
        ...tr,
        retries: await this.#store.retriesByTrId(tr.id),
      })),
    );
    const allTcs = await this.#store.allTestCases();
    // always use explicitly set reportUrl for history
    //
    // if multiple reports exist and historyBaseUrl is present, use the base as history url so the final history urls
    // can add correct plugin id to final href
    const historyUrl =
      this.#reportUrl ?? (!flattenReport && this.#historyBaseUrl ? this.#historyBaseUrl : this.#resolvedReportUrl);

    return createHistory(
      this.reportUuid,
      this.reportName,
      allTcs,
      allTrs,
      historyUrl ?? "",
      await this.#store.allMetrics(),
    );
  };

  #prepareReportFiles = async (): Promise<void> => {
    await this.#writeTestResultRegistry();
    await this.#writeQualityGateFiles();
    await this.#writeSummaryFiles();
    await this.#generateRootSummary();
  };

  #publish = async (): Promise<void> => {
    if (this.#published) {
      return;
    }

    if (this.#executionStage !== "done") {
      throw new Error("report is not completed. Call the done() method first.");
    }

    if (this.#realTime) {
      this.#published = true;
      return;
    }

    const reportsToPublish = (await this.#getReportsToPublish()).filter(
      ({ pluginId, publish, files }) =>
        publish &&
        !this.#failedGenerationPlugins.has(pluginId) &&
        Object.keys(files).some((filename) => filename !== "summary.json"),
    );

    if (!this.#allureServiceClient || reportsToPublish.length === 0) {
      this.#published = true;
      return;
    }

    if (Object.keys(this.#sharedFiles).length > 0) {
      reportsToPublish.push({
        pluginId: SHARED_DIR,
        publish: true,
        files: { ...this.#sharedFiles },
      });
    }

    const client = this.#allureServiceClient;
    const linksByPluginId: Record<string, string> = {};
    const summariesSnapshot = this.#cloneSummariesByPluginId();
    const uploadProgressMessage =
      reportsToPublish.length === 1 ? `Publishing "${reportsToPublish[0].pluginId}" report` : "Publishing reports";
    const rootRemoteReportFiles = this.#getRootRemoteReportFiles();
    const totalFilesToUpload =
      reportsToPublish.reduce((acc, report) => acc + Object.keys(report.files).length, 0) +
      Object.keys(rootRemoteReportFiles).length;
    let summariesMutated = false;
    let reportCreated = false;
    let publishErrorMessage = "Report upload has failed, the report won't be published";
    const progressLogger = createProgressLogger({
      total: totalFilesToUpload,
      message: uploadProgressMessage,
      unitLabel: "files uploaded",
      prefix: "[AllureReport]",
      silent: !!this.#realTime,
    });
    const endPublishPerfSpan = startPerfSpan(PERF_METRIC_NAMES.publishUploadTotal);
    const logUploadProgress = progressLogger.log;
    const incrementUploadProgress = progressLogger.increment;

    try {
      logUploadProgress(true);

      await client.createReport({
        reportUuid: this.reportUuid,
        reportName: this.reportName,
        ...remoteReportParams(this.#ci),
      });

      reportCreated = true;

      for (const report of reportsToPublish) {
        publishErrorMessage = `Plugin "${report.pluginId}" upload has failed, the plugin won't be published`;
        const reportFiles = Object.fromEntries(
          Object.entries(report.files).filter(([filename]) => filename !== "summary.json"),
        ) as Record<string, string>;

        const uploadResult = await measurePerf(`${PERF_METRIC_PREFIXES.publishUploadPlugin}${report.pluginId}`, () =>
          client.uploadReport({
            reportUuid: this.reportUuid,
            pluginId: report.pluginId,
            files: reportFiles,
            onProgress: incrementUploadProgress,
          }),
        );

        if (uploadResult.indexHref) {
          linksByPluginId[report.pluginId] = uploadResult.indexHref;
        }
      }

      if (Object.keys(rootRemoteReportFiles).length > 0) {
        publishErrorMessage = "Test results registry upload has failed, the report won't be published";

        await client.uploadReport({
          reportUuid: this.reportUuid,
          files: rootRemoteReportFiles,
          onProgress: incrementUploadProgress,
        });
      }

      for (const { pluginId } of reportsToPublish) {
        const summary = this.#summariesByPluginId.get(pluginId);
        if (!summary) {
          continue;
        }
        summary.published = true;
        if (linksByPluginId[pluginId]) {
          summary.remoteHref = linksByPluginId[pluginId];
        }
      }
      summariesMutated = true;
      await this.#writeSummaryFiles();
      await this.#generateRootSummary();

      const updatedReports = await this.#getReportsToPublish();
      const updatedReportsByPluginId = new Map(updatedReports.map((report) => [report.pluginId, report]));

      for (const report of reportsToPublish) {
        const updatedReport = updatedReportsByPluginId.get(report.pluginId) ?? report;
        const summaryFilepath = updatedReport.files["summary.json"];

        if (!summaryFilepath) {
          continue;
        }

        publishErrorMessage = `Plugin "${report.pluginId}" summary upload has failed, the plugin won't be published`;

        await client.uploadReport({
          reportUuid: this.reportUuid,
          pluginId: updatedReport.pluginId,
          files: { "summary.json": summaryFilepath },
          onProgress: incrementUploadProgress,
        });
      }

      publishErrorMessage = "Report summary upload has failed, the report won't be published";

      const summaryHref = this.#summaryPath
        ? (await client.uploadReport({ reportUuid: this.reportUuid, files: { "index.html": this.#summaryPath } }))
            .indexHref
        : undefined;

      publishErrorMessage = "Report completion has failed, the report won't be published";

      await client.completeReport({
        reportUuid: this.reportUuid,
        historyPoint: this.#historyDataPoint,
      });

      Object.values(linksByPluginId)
        .filter(Boolean)
        .forEach((href) => this.#publishedRemoteHrefs.add(href));

      if (summaryHref) {
        this.#publishedRemoteHrefs.add(summaryHref);
      }

      this.#published = true;
      logUploadProgress(true);
    } catch (err) {
      if (reportCreated) {
        await this.#cleanupFailedRemoteReport(client);
      }

      if (summariesMutated) {
        this.#summariesByPluginId = summariesSnapshot;
        await this.#writeSummaryFiles();
        await this.#generateRootSummary();
      }

      this.#logPublishError(publishErrorMessage, err);
    } finally {
      progressLogger.cancel?.();
      endPublishPerfSpan();
    }
  };

  readDirectory = async (resultsDir: string) =>
    measurePerf(PERF_METRIC_NAMES.generateReadResults, async () => {
      if (this.#executionStage !== "running") {
        throw new Error(INIT_REQUIRED_ERROR_MESSAGE);
      }

      const resultsDirPath = resolve(resultsDir);

      if (
        await measurePerf(PERF_METRIC_NAMES.generateReadResultsXcresultCheck, () =>
          readXcResultBundle(this.#store, resultsDirPath),
        )
      ) {
        this.#store.updateHistoryFlags();
        return;
      }

      try {
        const entries = await measurePerf(PERF_METRIC_NAMES.generateReadResultsReaddir, async () =>
          (await readdir(resultsDirPath, { withFileTypes: true }))
            .filter((dirent) => dirent.isFile() && !dirent.name.endsWith(".tmp"))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
        const limit = pLimit(readConcurrency());

        await Promise.all(
          entries.map((dirent) =>
            limit(async () => {
              try {
                await this.readResult(new PathResultFile(join(resultsDirPath, dirent.name), dirent.name));
              } catch (e) {
                if (e instanceof ExpressionError) {
                  throw e;
                }
                console.error(`can't read result file ${dirent.name}`, e);
              }
            }),
          ),
        );
      } catch (e) {
        if (e instanceof ExpressionError) {
          throw e;
        }
        console.error("can't read directory", e);
      }

      this.#store.updateHistoryFlags();
    });

  readFile = async (resultsFile: string) =>
    measurePerf(PERF_METRIC_NAMES.generateReadResults, async () => {
      if (this.#executionStage !== "running") {
        throw new Error(INIT_REQUIRED_ERROR_MESSAGE);
      }
      await this.readResult(new PathResultFile(resultsFile));
      this.#store.updateHistoryFlags();
    });

  readResult = async (data: ResultFile) => {
    if (this.#executionStage !== "running") {
      throw new Error(INIT_REQUIRED_ERROR_MESSAGE);
    }

    for (const reader of this.#readers) {
      try {
        if (reader.matches && !(await reader.matches(data))) {
          continue;
        }

        const processed = await reader.read(this.#store, data);

        if (processed) {
          return;
        }
      } catch (error) {
        if (error instanceof ExpressionError) {
          throw new ExpressionError(`${error.message} (result file ${JSON.stringify(data.getOriginalFileName())})`, {
            cause: error,
          });
        }
      }
    }
  };

  validate = async (params: { trs: TestResult[]; state?: QualityGateState; environment?: string }) => {
    const { trs, state, environment } = params;

    if (this.#executionStage !== "done") {
      this.#store.updateHistoryFlags(trs.filter(Boolean));
    }

    const qualityGateEnvironment =
      environment === undefined
        ? undefined
        : (environmentIdentityById(this.#environments, environment)?.name ??
          environmentIdentityByName(this.#environments, environment)?.name ??
          environment);

    return this.#qualityGate!.validate({
      trs: trs.filter(Boolean),
      state,
      metrics: await this.#store.allMetrics(),
      previousHistory: (await this.#store.allHistoryDataPoints()).filter(({ uuid }) => uuid !== this.reportUuid),
      environment: qualityGateEnvironment,
    });
  };

  #getCwd = (): string => {
    this.#cwd ??= resolve(process.cwd());

    return this.#cwd;
  };

  start = async (): Promise<void> => {
    await this.#store.readHistory();

    if (this.#executionStage === "running") {
      throw new Error("the report is already started");
    }

    if (this.#executionStage === "done") {
      throw new Error("the report is already stopped, the restart isn't supported at the moment");
    }

    this.#store.updateHistoryFlags();
    this.#executionStage = "running";
    this.#endGeneratePerfSpan = startPerfSpan(PERF_METRIC_NAMES.generateTotal);

    if (this.#globalAttachments?.length) {
      const cwd = this.#getCwd();
      const matchedFiles = new Set<string>();

      for (const pattern of this.#globalAttachments) {
        const files = await glob(pattern, { cwd, nodir: true, absolute: true });

        files.forEach((filePath) => matchedFiles.add(resolve(cwd, filePath)));
      }

      for (const absoluteFilePath of matchedFiles) {
        const originalFileName = basename(absoluteFilePath);

        this.#realtimeChannel.dispatcher.sendGlobalAttachment(
          new PathResultFile(absoluteFilePath, originalFileName),
          originalFileName,
        );
        this.#recordArtifact(absoluteFilePath, originalFileName);
      }
    }

    const failedPlugins = await this.#eachPlugin(true, async (plugin, context) => {
      await plugin.start?.(context, this.#store, this.#realtimeChannel.subscriber);
    });
    failedPlugins.forEach((id) => this.#failedGenerationPlugins.add(id));

    if (this.#realTime) {
      await this.#runRealtimeUpdate();

      this.#realtimeChannel.onResultLikeChanged(() => {
        this.#realtimeUpdateScheduler.request();
      });
    }
  };

  #runRealtimeUpdate = async (): Promise<void> => {
    if (this.#executionStage !== "running") {
      return;
    }

    this.#store.updateHistoryFlags();

    await this.#eachPlugin(false, async (plugin, context) => {
      await plugin.update?.(context, this.#store);
    });
  };

  dumpState = async (): Promise<void> => {
    const dumpArchive = new ZipWriteStream({
      zlib: { level: 5 },
    });
    const addEntry = promisify(dumpArchive.entry.bind(dumpArchive));
    const dumpPath = `${this.#dump}.zip`;
    const dumpTempPath = `${dumpPath}.${randomUUID()}.tmp`;
    const dumpArchiveWriteStream = createWriteStream(dumpTempPath);
    let dumpArchiveError: unknown;
    let dumpArchiveFinished = false;
    let resolveDumpArchivePromise: (() => void) | undefined;
    const finishDumpArchive = (err?: unknown) => {
      dumpArchiveError ??= err;

      if (!dumpArchiveFinished) {
        dumpArchiveFinished = true;
        resolveDumpArchivePromise?.();
      }
    };
    const dumpArchivePromise = new Promise<void>((res) => {
      resolveDumpArchivePromise = res;

      dumpArchive.on("error", (err) => {
        dumpArchiveWriteStream.destroy();
        finishDumpArchive(err);
      });
      dumpArchiveWriteStream.on("finish", () => finishDumpArchive());
      dumpArchiveWriteStream.on("error", (err) => finishDumpArchive(err));
    });
    const errMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
    const addDumpEntry = async (data: Buffer | ReadStream, entryName: string): Promise<unknown | undefined> => {
      try {
        await addEntry(data, { name: entryName });
        return undefined;
      } catch (err) {
        return err;
      }
    };
    const addRequiredDumpEntry = async (data: Buffer, entryName: string) => {
      const err = await addDumpEntry(data, entryName);

      if (err) {
        throw new Error(`Failed to write dump entry "${entryName}": ${errMessage(err)}`);
      }
    };
    const addJsonDumpEntry = async (entryName: AllureStoreDumpFiles, value: unknown) => {
      await addRequiredDumpEntry(Buffer.from(JSON.stringify(value)), entryName);
    };
    const dumpJsonEntries = ({
      testResults,
      testCases,
      fixtures,
      attachments,
      environments,
      reportVariables,
      metadata = {},
      globalAttachmentIds = [],
      globalErrors = [],
      indexAttachmentByTestResult = {},
      indexTestResultByRetryHash = {},
      indexTestResultByTestCase = {},
      indexTestResultByResolutionIssue = {},
      indexAttachmentByFixture = {},
      indexFixturesByTestResult = {},
      resolutionIssues = {},
      qualityGateResults = [],
      testResultIdsIngestOrder = [],
      metrics = [],
    }: AllureStoreDump): [AllureStoreDumpFiles, unknown][] => [
      [AllureStoreDumpFiles.TestResults, testResults],
      [AllureStoreDumpFiles.TestCases, testCases],
      [AllureStoreDumpFiles.Fixtures, fixtures],
      [AllureStoreDumpFiles.Attachments, attachments],
      [AllureStoreDumpFiles.Environments, environments],
      [AllureStoreDumpFiles.ReportVariables, reportVariables],
      [AllureStoreDumpFiles.Metadata, metadata],
      [AllureStoreDumpFiles.ResolutionIssues, resolutionIssues],
      [AllureStoreDumpFiles.GlobalAttachments, globalAttachmentIds],
      [AllureStoreDumpFiles.GlobalErrors, globalErrors],
      [AllureStoreDumpFiles.IndexAttachmentsByTestResults, indexAttachmentByTestResult],
      [AllureStoreDumpFiles.IndexTestResultsByRetryHash, indexTestResultByRetryHash],
      [AllureStoreDumpFiles.IndexTestResultsByTestCase, indexTestResultByTestCase],
      [AllureStoreDumpFiles.IndexTestResultsByResolutionIssue, indexTestResultByResolutionIssue],
      [AllureStoreDumpFiles.IndexAttachmentsByFixture, indexAttachmentByFixture],
      [AllureStoreDumpFiles.IndexFixturesByTestResult, indexFixturesByTestResult],
      [AllureStoreDumpFiles.QualityGateResults, qualityGateResults],
      [AllureStoreDumpFiles.TestResultIngestOrder, testResultIdsIngestOrder],
      [AllureStoreDumpFiles.Metrics, metrics],
    ];
    let dumpError: unknown;

    dumpArchive.pipe(dumpArchiveWriteStream);

    try {
      const allAttachments = await this.#store.allAttachments();

      for (const attachment of allAttachments) {
        const skipAttachment = (message: string) => {
          const originalFileName = attachment.originalFileName ? ` (${attachment.originalFileName})` : "";

          this.#store.markAttachmentMissed(attachment.id);
          console.warn(`Skipping attachment while writing dump: ${attachment.id}${originalFileName}. ${message}`);
        };

        try {
          const content = await this.#store.attachmentContentById(attachment.id);

          if (!content) {
            skipAttachment("attachment content is missing");
            continue;
          }

          if (content instanceof PathResultFile) {
            const stream = createReadStream(content.path);
            const err = await addDumpEntry(stream, attachment.id);

            if (err) {
              await closeReadStream(stream);
              skipAttachment(`failed to add attachment entry: ${errMessage(err)}`);
            }

            continue;
          }

          const data = await content.asBuffer();

          if (data === undefined) {
            skipAttachment("attachment content is missing");
            continue;
          }

          const err = await addDumpEntry(data, attachment.id);

          if (err) {
            skipAttachment(`failed to add attachment entry: ${errMessage(err)}`);
          }
        } catch (err) {
          skipAttachment(errMessage(err));
        }
      }

      for (const [entryName, value] of dumpJsonEntries(this.#store.dumpState())) {
        await addJsonDumpEntry(entryName, value);
      }
    } catch (err) {
      dumpError = err;
    } finally {
      try {
        dumpArchive.finalize();
      } catch (err) {
        dumpError ??= err;
        dumpArchiveWriteStream.destroy();
        finishDumpArchive(err);
      }

      await dumpArchivePromise;
    }

    dumpError ??= dumpArchiveError;

    if (dumpError) {
      await rm(dumpTempPath, { force: true });
      throw dumpError;
    }

    await rename(dumpTempPath, dumpPath);
  };

  restoreState = async (dumps: string[]): Promise<void> => {
    this.#store.resetIngestOrder();
    await this.#restoreStateDumps(dumps.map((path) => ({ artifactPath: path, path })));
    this.#store.updateHistoryFlags();
  };

  #recordArtifact = (filePath: string, name = basename(filePath)): void => {
    const artifact = createReportArtifact(filePath, this.#getCwd(), name);

    if (!this.#artifactFilesByPath.has(artifact.path)) {
      this.#artifactFilesByPath.set(artifact.path, artifact);
    }
  };

  #restoreStateDumps = async (dumps: RestoreStateDumpInput[]): Promise<number> =>
    measurePerf(PERF_METRIC_NAMES.restoreStateTotal, async () => {
      let restoredCount = 0;

      for (const { artifactPath, path: dump, recordArtifact = true } of deduplicateDumpInputs(dumps, this.#getCwd())) {
        const artifactFilePath = artifactPath ?? dump;

        await measurePerf(PERF_METRIC_NAMES.restoreStateDump, async () => {
          if (!existsSync(dump)) {
            console.error(`Failed to restore state from "${dump}", continuing without it`);
            console.error("Dump file does not exist");
            return;
          }

          try {
            const dumpArchive = new ZipReadStream.async({
              file: dump,
            });
            let restoreError: unknown;

            try {
              const dumpEntries = await dumpArchive.entries();
              const dumpEntriesList = Object.entries(dumpEntries);
              const requiredEntryData = async (entryName: AllureStoreDumpFiles) => {
                if (!dumpEntries[entryName]) {
                  throw new Error(`Missing required dump entry "${entryName}"`);
                }

                return dumpArchive.entryData(entryName);
              };
              const optionalEntryData = async (entryName: AllureStoreDumpFiles) =>
                dumpEntries[entryName] ? dumpArchive.entryData(entryName) : undefined;

              if (!dumpEntries[AllureStoreDumpFiles.TestResults]) {
                const nestedDumpEntries = dumpEntriesList.filter(
                  ([entryName, entry]) =>
                    !entry.isDirectory &&
                    !entryName.startsWith("__MACOSX/") &&
                    !basename(entryName).startsWith("._") &&
                    entryName.toLowerCase().endsWith(".zip"),
                );

                if (nestedDumpEntries.length > 0) {
                  const nestedDumpsTempDir = await mkdtemp(join(tmpdir(), `${basename(dump, ".zip")}-nested-`));
                  const nestedDumps: RestoreStateDumpInput[] = [];

                  this.#dumpTempDirs.push(nestedDumpsTempDir);

                  for (const [entryName] of nestedDumpEntries) {
                    const nestedDumpPath = join(nestedDumpsTempDir, `${nestedDumps.length}-${basename(entryName)}`);

                    await writeFile(nestedDumpPath, await dumpArchive.entryData(entryName));
                    nestedDumps.push({
                      artifactPath: artifactFilePath,
                      path: nestedDumpPath,
                      recordArtifact: false,
                    });
                  }

                  const nestedRestoredCount = await this.#restoreStateDumps(nestedDumps);

                  if (nestedRestoredCount > 0) {
                    restoredCount += 1;

                    if (recordArtifact) {
                      this.#recordArtifact(artifactFilePath);
                    }
                  }

                  return;
                }
              }

              const testResultsEntry = await requiredEntryData(AllureStoreDumpFiles.TestResults);
              const testCasesEntry = await requiredEntryData(AllureStoreDumpFiles.TestCases);
              const fixturesEntry = await requiredEntryData(AllureStoreDumpFiles.Fixtures);
              const attachmentsEntry = await requiredEntryData(AllureStoreDumpFiles.Attachments);
              const checkResultsEntry = await optionalEntryData(AllureStoreDumpFiles.CheckResults);
              const environmentsEntry = await requiredEntryData(AllureStoreDumpFiles.Environments);
              const reportVariablesEntry = await requiredEntryData(AllureStoreDumpFiles.ReportVariables);
              const metadataEntry = await optionalEntryData(AllureStoreDumpFiles.Metadata);
              const globalAttachmentsEntry = await requiredEntryData(AllureStoreDumpFiles.GlobalAttachments);
              const globalErrorsEntry = await requiredEntryData(AllureStoreDumpFiles.GlobalErrors);
              const indexAttachmentsEntry = await requiredEntryData(AllureStoreDumpFiles.IndexAttachmentsByTestResults);
              const indexTestResultsByResolutionIssueEntry = await optionalEntryData(
                AllureStoreDumpFiles.IndexTestResultsByResolutionIssue,
              );
              const indexAttachmentsByFixtureEntry = await requiredEntryData(
                AllureStoreDumpFiles.IndexAttachmentsByFixture,
              );
              const indexFixturesByTestResultEntry = await requiredEntryData(
                AllureStoreDumpFiles.IndexFixturesByTestResult,
              );
              const resolutionIssuesEntry = await optionalEntryData(AllureStoreDumpFiles.ResolutionIssues);
              const qualityGateResultsEntry = await requiredEntryData(AllureStoreDumpFiles.QualityGateResults);
              const testResultIngestOrderEntry = await optionalEntryData(AllureStoreDumpFiles.TestResultIngestOrder);
              const metricsEntry = await optionalEntryData(AllureStoreDumpFiles.Metrics);
              const attachmentsLinks = JSON.parse(attachmentsEntry.toString("utf8")) as AllureStoreDump["attachments"];

              const attachmentsEntries = dumpEntriesList.reduce((acc, [entryName, entry]) => {
                switch (entryName) {
                  case AllureStoreDumpFiles.Attachments:
                  case AllureStoreDumpFiles.CheckResults:
                  case AllureStoreDumpFiles.TestResults:
                  case AllureStoreDumpFiles.TestCases:
                  case AllureStoreDumpFiles.Fixtures:
                  case AllureStoreDumpFiles.Environments:
                  case AllureStoreDumpFiles.ReportVariables:
                  case AllureStoreDumpFiles.Metadata:
                  case AllureStoreDumpFiles.ResolutionIssues:
                  case AllureStoreDumpFiles.GlobalAttachments:
                  case AllureStoreDumpFiles.GlobalErrors:
                  case AllureStoreDumpFiles.IndexAttachmentsByTestResults:
                  case AllureStoreDumpFiles.IndexTestResultsByRetryHash:
                  case AllureStoreDumpFiles.IndexTestResultsByTestCase:
                  case AllureStoreDumpFiles.IndexTestResultsByResolutionIssue:
                  case AllureStoreDumpFiles.IndexAttachmentsByFixture:
                  case AllureStoreDumpFiles.IndexFixturesByTestResult:
                  case AllureStoreDumpFiles.QualityGateResults:
                  case AllureStoreDumpFiles.TestResultIngestOrder:
                  case AllureStoreDumpFiles.Metrics:
                    return acc;
                  default:
                    if (entry.isDirectory || !attachmentsLinks[entryName] || attachmentsLinks[entryName].missed) {
                      return acc;
                    }

                    return Object.assign(acc, {
                      [entryName]: entry,
                    });
                }
              }, {});
              const dumpState: AllureStoreDump = {
                testResults: JSON.parse(testResultsEntry.toString("utf8")),
                testCases: JSON.parse(testCasesEntry.toString("utf8")),
                fixtures: JSON.parse(fixturesEntry.toString("utf8")),
                attachments: attachmentsLinks,
                environments: JSON.parse(environmentsEntry.toString("utf8")),
                reportVariables: JSON.parse(reportVariablesEntry.toString("utf8")),
                metadata: metadataEntry ? JSON.parse(metadataEntry.toString("utf8")) : {},
                globalAttachmentIds: JSON.parse(globalAttachmentsEntry.toString("utf8")),
                globalErrors: JSON.parse(globalErrorsEntry.toString("utf8")),
                indexAttachmentByTestResult: JSON.parse(indexAttachmentsEntry.toString("utf8")),
                indexTestResultByRetryHash: {},
                indexTestResultByTestCase: {},
                indexTestResultByResolutionIssue: indexTestResultsByResolutionIssueEntry
                  ? JSON.parse(indexTestResultsByResolutionIssueEntry.toString("utf8"))
                  : {},
                indexAttachmentByFixture: JSON.parse(indexAttachmentsByFixtureEntry.toString("utf8")),
                indexFixturesByTestResult: JSON.parse(indexFixturesByTestResultEntry.toString("utf8")),
                resolutionIssues: resolutionIssuesEntry ? JSON.parse(resolutionIssuesEntry.toString("utf8")) : {},
                qualityGateResults: [
                  ...normalizeQualityGateResults(JSON.parse(qualityGateResultsEntry.toString("utf8"))),
                  ...normalizeQualityGateResults(
                    checkResultsEntry ? JSON.parse(checkResultsEntry.toString("utf8")) : undefined,
                  ),
                ],
                testResultIdsIngestOrder: testResultIngestOrderEntry
                  ? JSON.parse(testResultIngestOrderEntry.toString("utf8"))
                  : [],
                metrics: metricsEntry ? JSON.parse(metricsEntry.toString("utf8")) : [],
              };
              const dumpTempDir = await mkdtemp(join(tmpdir(), basename(dump, ".zip")));
              const resultsAttachments: Record<string, ResultFile> = {};

              this.#dumpTempDirs.push(dumpTempDir);

              await measurePerf(PERF_METRIC_NAMES.restoreStateAttachments, async () => {
                try {
                  for (const [attachmentId] of Object.entries(attachmentsEntries)) {
                    const attachmentContentEntry = await dumpArchive.entryData(attachmentId);
                    const attachmentFilePath = resolveDumpAttachmentPath(dumpTempDir, attachmentId);

                    await writeFile(attachmentFilePath, attachmentContentEntry);

                    resultsAttachments[attachmentId] = new PathResultFile(attachmentFilePath, attachmentId);
                  }
                } catch (err) {
                  if (err instanceof UnsafeDumpPathError) {
                    console.error(
                      `Cannot restore dump from "${dump}": the archive lists attachment paths that would write outside the extract directory (unsafe zip paths such as "../" or absolute names).`,
                    );
                    console.error(err.message);
                    console.error(
                      "Only use dump archives produced by this tool; do not load untrusted or third-party --dump zip files.",
                    );
                    throw err;
                  }
                  console.error(`Can't restore attachment contents from "${dump}", continuing without them`);
                  console.error(errorDetails(err));
                }
              });

              await measurePerf(PERF_METRIC_NAMES.restoreStateStoreRestore, async () =>
                this.#store.restoreState(dumpState, resultsAttachments),
              );

              console.info(`Successfully restored state from "${dump}"`);
              restoredCount += 1;

              if (recordArtifact) {
                this.#recordArtifact(artifactFilePath);
              }
            } catch (err) {
              restoreError = err;
              throw err;
            } finally {
              try {
                await dumpArchive.close();
              } catch (err) {
                if (!restoreError) {
                  console.error(`Failed to close dump archive "${dump}"`);
                  console.error(errorDetails(err));
                }
              }
            }
          } catch (err) {
            if (err instanceof ExpressionError) {
              throw new ExpressionError(`${err.message} (state dump ${JSON.stringify(dump)})`, { cause: err });
            }
            console.error(`Failed to restore state from "${dump}", continuing without it`);
            console.error(errorDetails(err));
          }
        });
      }

      return restoredCount;
    });

  /**
   * Resolves the link from the plugin reports to the root overview.
   * The overview page is written when several plugins provide a summary (see `#generateRootSummary`), and every
   * summary, including the one with a remote link (TestOps), gets its own directory with `summary.json`, so the
   * report is not moved to the output root (see `shouldFlattenOutput`). The root page is written when the report is
   * done, so it isn't linked in real time
   */
  #resolveOverviewHref = async (): Promise<string | undefined> => {
    if (this.#realTime) {
      return undefined;
    }

    let summariesCount = 0;

    await this.#eachPlugin(false, async (plugin, context) => {
      const summary = await plugin.info?.(context, this.#store);

      if (summary) {
        summariesCount += 1;
      }
    });

    return summariesCount > 1 ? "../index.html" : undefined;
  };

  #getReportsToPublish = async (): Promise<PluginReportFile[]> => {
    const reports: PluginReportFile[] = [];

    for (const { enabled, id, options } of this.#plugins) {
      if (!enabled) {
        continue;
      }

      const files = (await this.#state?.[id]?.get<Record<string, string>>("files")) ?? {};

      reports.push({
        pluginId: id,
        publish: !!options?.publish,
        files,
      });
    }

    return reports;
  };

  #cleanupFailedRemoteReport = async (client: AllureServiceApiClient): Promise<void> => {
    try {
      await client.deleteReport({
        reportUuid: this.reportUuid,
      });
    } catch (cleanupError) {
      console.error("Failed to clean up failed report upload");
      console.error(errorDetails(cleanupError));
    }
  };

  #logPublishError = (message: string, err: unknown): void => {
    console.error(message);

    if (err instanceof KnownError) {
      console.error(err.message);
    } else {
      console.error(errorDetails(err));
    }
  };

  #cloneSummariesByPluginId = (): Map<string, PluginSummary> =>
    new Map([...this.#summariesByPluginId].map(([pluginId, summary]) => [pluginId, clonePluginSummary(summary)]));

  #writeSummaryFiles = async (pluginIds?: Iterable<string>): Promise<void> => {
    if (this.#summariesByPluginId.size === 0) {
      return;
    }

    const pluginIdsSet = pluginIds ? new Set(pluginIds) : undefined;

    await this.#eachPlugin(false, async (_plugin, context) => {
      if (pluginIdsSet && !pluginIdsSet.has(context.id)) {
        return;
      }

      const summary = this.#summariesByPluginId.get(context.id);

      if (!summary) {
        return;
      }

      // expose summary.json file to the FS to make possible to use it in the integrations
      await context.reportFiles.addFile("summary.json", Buffer.from(JSON.stringify(summary)));
    });
  };

  #writeTestResultRegistry = async (): Promise<void> => {
    const testResults = await this.#store.allTestResults({ includeRetries: false });
    const registry = createTestResultRegistry(testResults);

    this.#testResultsRegistryPath = await this.#reportFiles.addFile(
      TEST_RESULTS_REGISTRY_FILENAME,
      Buffer.from(JSON.stringify(registry)),
    );
  };

  #getRootRemoteReportFiles = (): Record<string, string> => ({
    ...(this.#testResultsRegistryPath ? { [TEST_RESULTS_REGISTRY_FILENAME]: this.#testResultsRegistryPath } : {}),
  });

  #writeQualityGateFiles = async (): Promise<void> => {
    const qualityGateResults = await this.#store.qualityGateResults();

    if (!this.#qualityGate && qualityGateResults.length === 0) {
      return;
    }

    await this.#reportFiles.addFile(QUALITY_GATE_RESULTS_FILENAME, Buffer.from(JSON.stringify(qualityGateResults)));
  };

  #finishArtifactsManifest = async (): Promise<void> => {
    if (this.#artifactFilesByPath.size === 0) {
      return;
    }

    const manifest: ReportArtifactsManifest = [...this.#artifactFilesByPath.values()];

    try {
      await writeFile(join(this.#output, ARTIFACTS_MANIFEST_FILENAME), JSON.stringify(manifest));
    } catch (err) {
      console.error("Failed to write Allure artifacts manifest", err);
    }
  };

  #generateRootSummary = async (): Promise<void> => {
    const summaries = [...this.#summariesByPluginId.values()].map(clonePluginSummary);

    if (summaries.length > 1) {
      this.#summaryPath = await measurePerf(PERF_METRIC_NAMES.summaryGenerate, async () =>
        generateSummary(this.#output, summaries, this.reportName),
      );
    } else {
      this.#summaryPath = undefined;
    }
  };

  done = async (): Promise<void> => {
    await this.#finish();

    // the report is finished anyway, then a fatal plugin error makes the caller fail (e.g. the CLI exits with 1)
    this.#throwFatalPluginErrors();
  };

  #throwFatalPluginErrors = (): void => {
    if (this.#fatalPluginErrors.length === 0) {
      return;
    }

    const message = this.#fatalPluginErrors
      .map(({ pluginId, error }) => fatalPluginErrorMessage(pluginId, error))
      .join("\n");

    throw new KnownError(message, undefined, { cause: this.#fatalPluginErrors[0].error });
  };

  #finish = async (): Promise<void> => {
    const summaries: PluginSummary[] = [];

    if (this.#executionStage !== "running") {
      throw new Error(INIT_REQUIRED_ERROR_MESSAGE);
    }

    try {
      this.#realtimeChannel.close();
      try {
        await this.#realtimeUpdateScheduler.close();
      } catch (e) {
        console.error("realtime update failed during shutdown", e);
      }
      // closing it after realtime update settles, to prevent future reads
      this.#executionStage = "done";

      this.#store.updateHistoryFlags();

      // just dump state when dump is set and generate nothing
      if (this.#dump) {
        await this.dumpState();
        return;
      }

      // resolve report url from available sources so it is available to plugins
      await this.#resolveReportUrl();

      this.#overviewHref = await this.#resolveOverviewHref();

      // fatal plugin errors have to be in the store before any report, summary or history entry is written
      await this.#eachPlugin(false, async (plugin, context) => {
        try {
          await plugin.prepare?.(context, this.#store);
        } catch (e) {
          // only `prepare` can fail the generation: a later fatal error could not reach the reports already rendered
          if (isPluginFatalError(e)) {
            this.#fatalPluginErrors.push({ pluginId: context.id, error: e });
          }

          throw e;
        }
      });
      this.#fatalPluginErrors.forEach(({ pluginId, error }) => {
        this.#store.addFatalError({ message: fatalPluginErrorMessage(pluginId, error) });
      });

      // isolate logs of different reports dumps: done and summary
      const failedPlugins = await measurePerf(PERF_METRIC_NAMES.generatePluginsDone, () =>
        this.#eachPlugin(false, async (plugin, context) => {
          await measurePerf(`${PERF_METRIC_PREFIXES.generatePluginDone}${context.id}`, async () => {
            await plugin.done?.(context, this.#store);
          });
        }),
      );
      failedPlugins.forEach((id) => this.#failedGenerationPlugins.add(id));
      this.#finishGeneratePerfSpan();

      const ciContext = createReportCiContext(this.#ci);

      await this.#eachPlugin(false, async (plugin, context) => {
        const summary = await plugin?.info?.(context, this.#store);

        if (!summary) {
          return;
        }

        if (context.publish && !this.#realTime) {
          summary.published = false;
        } else {
          delete summary.published;
        }
        summary.pluginId = context.id;
        summary.pullRequestHref = this.#ci?.pullRequestUrl;
        summary.jobHref = this.#ci?.jobRunUrl;
        Object.assign(summary, ciContext);

        summaries.push({
          ...summary,
          href: `${context.id}/`,
        });
      });

      this.#summariesByPluginId = new Map(
        summaries
          .filter((summary): summary is PluginSummary & { pluginId: string } => !!summary.pluginId)
          .map((summary) => [summary.pluginId, summary]),
      );

      await this.#prepareReportFiles();

      let outputDirFiles: string[] = [];

      try {
        // recursive flag is not applicable, it can provoke the process freeze
        outputDirFiles = await readdir(this.#output);
      } catch {}

      const outputEntries = await Promise.all(
        outputDirFiles.map(async (file) => ({ file, stats: await lstat(join(this.#output, file)) })),
      );
      const outputDirectoryEntries = outputEntries.filter(({ stats }) => stats.isDirectory());
      // only a plugin report directory is moved to the root, auxiliary directories are left where they are
      const reportDirectoryEntries = outputDirectoryEntries.filter(
        ({ file }) => !AUXILIARY_OUTPUT_DIRECTORIES.has(file),
      );
      const shouldFlattenOutput =
        reportDirectoryEntries.length === 1 && this.#plugins.some(({ id }) => id === reportDirectoryEntries[0].file);

      this.#historyDataPoint = await this.#createHistoryDataPoint(shouldFlattenOutput);

      await this.#publish();
      const unpublished = [...this.#summariesByPluginId.values()].filter((summary) => summary.published === false);
      if (unpublished.length > 0) {
        console.warn("Expected reports were not published:");
        unpublished.forEach(({ pluginId }) => console.warn(`- ${pluginId}`));
      }

      if (this.#knownIssuesPath) {
        await writeKnownIssues(this.#store, this.#knownIssuesPath);
      }

      // just do nothing if there is no reports in the output directory
      if (outputDirFiles.length === 0) {
        return;
      }

      // if there is a single report directory in the output directory, move it to the root and prevent summary generation
      if (shouldFlattenOutput) {
        const pluginDirPath = join(this.#output, reportDirectoryEntries[0].file);
        const reportContent = await readdir(pluginDirPath);

        for (const entry of reportContent) {
          if (ROOT_INTEGRATION_FILENAMES.has(entry)) {
            continue;
          }

          const currentFilePath = join(pluginDirPath, entry);
          const newFilePath = resolve(dirname(currentFilePath), "..", entry);

          await rename(currentFilePath, newFilePath);
        }

        await rm(pluginDirPath, { recursive: true });

        if (this.#sharedReportFiles) {
          const indexPath = join(this.#output, "index.html");

          try {
            const html = await readFile(indexPath, "utf-8");

            await writeFile(indexPath, html.replaceAll("../_shared/", "_shared/"), "utf-8");
          } catch {}
        }
      }

      await this.#finishArtifactsManifest();

      // remove all dump temp dirs
      for (const dir of this.#dumpTempDirs) {
        try {
          await rm(dir, { recursive: true });
        } catch {}
      }

      if (this.#history && this.#appendHistory) {
        try {
          await this.#store.appendHistory(this.#historyDataPoint!);
        } catch (err) {
          if (err instanceof KnownError) {
            console.error("Failed to append history", err.message);
          } else if (err instanceof UnknownError) {
            // TODO: append log here? is it right to interact with the console here or we need to emit errors to the main process and render them outside?
            console.error("Failed to append history due to unexpected error", err.message);
          } else {
            throw err;
          }
        }
      }

      if (this.#publishedRemoteHrefs.size > 0) {
        console.info("Next reports have been published:");

        this.#publishedRemoteHrefs.forEach((href) => {
          console.info(`- ${href}`);
        });
      }
    } finally {
      this.#finishGeneratePerfSpan();
    }
  };

  #finishGeneratePerfSpan = () => {
    this.#endGeneratePerfSpan?.();
    this.#endGeneratePerfSpan = undefined;
  };

  #eachPlugin = async (initState: boolean, consumer: (plugin: Plugin, context: PluginContext) => Promise<void>) => {
    if (initState) {
      // reset state on start;
      this.#state = {};
    }

    const failed = new Set<string>();

    for (const { enabled, id, plugin, options } of this.#plugins) {
      if (!enabled) {
        continue;
      }

      const pluginState = this.#getPluginState(initState, id);

      if (!pluginState) {
        failed.add(id);
        console.error("plugin error: state is empty");
        continue;
      }

      if (initState) {
        await pluginState.set("files", {});
      }

      const pluginFiles = new PluginFiles(this.#reportFiles, id, async (key, filepath) => {
        const currentPluginState = this.#getPluginState(false, id);
        const files: Record<string, string> | undefined = await currentPluginState?.get("files");

        if (!files) {
          return;
        }

        files[key] = filepath;
      });
      const pluginContext: PerfAwarePluginContext = {
        id,
        publish: !!options?.publish,
        allureVersion: version,
        reportUuid: this.reportUuid,
        reportName: this.reportName,
        hideLabels: this.#hideLabels,
        metricHierarchy: this.#metricHierarchy,
        state: pluginState,
        reportFiles: pluginFiles,
        ...(isPerfMetricsEnabled()
          ? {
              perf: {
                measure: <T>(name: string, fn: () => Promise<T>) =>
                  measurePerf(`${PERF_METRIC_PREFIXES.generatePlugin}${id}.${name}`, fn),
              },
            }
          : {}),
        sharedReportFiles: this.#sharedReportFiles,
        sharedAssetsFiles: this.#sharedAssetsFiles,
        unifiedStorage: !!this.#sharedReportFiles,
        reportUrl: this.reportUrl,
        overviewHref: this.#overviewHref,
        realTime: !!this.#realTime,
        output: this.#output,
        ci: this.#ci,
        categories: this.#categories,
        history: this.#history,
      };

      try {
        await consumer.call(this, plugin, pluginContext);

        // update reportUrl if it was mutated by consumer
        if (pluginContext.reportUrl !== null && pluginContext.reportUrl !== this.reportUrl) {
          this.reportUrl = pluginContext.reportUrl;
        }

        if (initState) {
          this.#state![id] = pluginState;
        }
      } catch (e) {
        failed.add(id);
        console.error(`plugin ${id} error`, e);
      }
    }

    return failed;
  };

  #getPluginState(init: boolean, id: string) {
    return init ? new DefaultPluginState({}) : this.#state?.[id];
  }
}
