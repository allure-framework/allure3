import console from "node:console";
import { randomUUID } from "node:crypto";
import { createReadStream, type Dirent, existsSync, readFileSync, type ReadStream } from "node:fs";
import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { createReportCiContext, detect } from "@allurereport/ci";
/* eslint max-lines: 0 */
import { Logger, createProgressLogger } from "@allurereport/cli-commons";
import type {
  AllureHistory,
  CategoryDefinition,
  CiDescriptor,
  HistoryDataPoint,
  LivePublishConfig,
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
  type PluginConstructor,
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
import pLimit from "p-limit";

import type { FullConfig, PluginInstance } from "./api.js";
import { resolveConfig } from "./config.js";
import { assertUniquePluginIds } from "./config/pluginIds.js";
import { AllureLocalHistory, createHistory, normalizeHistoryBaseUrl } from "./history.js";
import { DefaultPluginState, PluginFiles } from "./plugin.js";
import { QualityGate, type QualityGateState } from "./qualityGate/index.js";
import { writeKnownIssues } from "./resolutions.js";
import { DefaultAllureStore, markAttachmentLinkMissed } from "./store/store.js";
import {
  ARTIFACTS_MANIFEST_FILENAME,
  type ReportArtifact,
  type ReportArtifactsManifest,
  type RestoreStateDumpInput,
  createReportArtifact,
  deduplicateDumpInputs,
} from "./utils/artifacts.js";
import { DumpAttachmentReader, type RestoredAttachment } from "./utils/dumpAttachments.js";
import { cleanupDumpDirectories, cleanupDumpDirectoriesOnExit } from "./utils/dumpCleanup.js";
import { type DumpInput, isDumpUnchanged, openDumpArchive } from "./utils/dumpReader.js";
import { writeDumpArchive } from "./utils/dumpWriter.js";
import { environmentIdentityById, environmentIdentityByName } from "./utils/environment.js";
import { RealtimeEventsDispatcher, RealtimeSubscriber } from "./utils/event.js";
import { LivePublisher } from "./utils/livePublisher.js";
import {
  isPerfMetricsEnabled,
  measurePerf,
  PERF_METRIC_NAMES,
  PERF_METRIC_PREFIXES,
  startPerfSpan,
} from "./utils/perf.js";
import { RealtimeChannel } from "./utils/realtimeChannel.js";
import { RealtimeUpdateScheduler } from "./utils/realtimeUpdateScheduler.js";
import { fileFingerprint, planRootRefresh, writeRootAssets } from "./utils/reportOutput.js";
import { resolveDumpAttachmentPath, UnsafeDumpPathError } from "./utils/safeDumpPath.js";
import { isWindows } from "./utils/windows.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const INIT_REQUIRED_ERROR_MESSAGE = "report is not initialised. Call the start() method first.";
const DEFAULT_READ_CONCURRENCY = 64;
const MAX_READ_CONCURRENCY = 256;
const DUMP_METADATA_FILES = new Set<string>(Object.values(AllureStoreDumpFiles));
const TEST_RESULTS_REGISTRY_FILENAME = "test-results.json";
const QUALITY_GATE_RESULTS_FILENAME = "quality-gate.json";
// directories next to the report ones that are not reports on their own, for example the `export` one with the
// Allure 2 compatible metrics files, so they must not prevent a single report from being moved to the root
const AUXILIARY_OUTPUT_DIRECTORIES = new Set(["export"]);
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

const dumpLogger = new Logger("AllureDump");

export type ReportResult = {
  /** A plugin failed during start or done. Test outcomes and quality gates are evaluated separately. */
  failed: boolean;
};

export class AllureReport {
  readonly #ci: CiDescriptor | undefined;
  readonly #store: DefaultAllureStore;
  readonly #readers: readonly ResultsReader[];
  readonly #plugins: readonly PluginInstance[];
  readonly #reportFiles: ReportFiles;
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
  readonly #livePublish: LivePublishConfig | undefined;
  readonly #qualityGate: QualityGate | undefined;
  readonly #dump: string | undefined;
  readonly #categories: CategoryDefinition[];
  readonly #environments: NonNullable<FullConfig["environments"]>;
  readonly #globalAttachments: FullConfig["globalAttachments"];
  readonly #knownIssuesPath: string | undefined;
  readonly #dumpTempDirs = new Set<string>();
  readonly #unpublishedInputs = new Map<string, DumpInput>();
  readonly #restoredAttachments = new WeakMap<ResultFile, RestoredAttachment>();
  #cwd?: string;
  #state?: Record<string, PluginState>;
  readonly #fingerprints = new Map<string, Record<string, string>>();
  #executionStage: "init" | "running" | "finishing" | "done" = "init";
  #pendingDump = Promise.resolve();
  readonly #publishedDumps = new Set<string>();
  #historyDataPoint?: HistoryDataPoint;
  #summaryPath?: string;
  #reportDirectory?: string;
  #summaryFiles: readonly string[] = [];
  #overviewHref?: string;
  #testResultsRegistryPath?: string;
  #summariesByPluginId: Map<string, PluginSummary> = new Map();
  #publishedRemoteHrefs: Set<string> = new Set();
  #artifactFilesByPath: Map<string, ReportArtifact> = new Map();
  #published = false;
  #livePublisher?: LivePublisher;
  readonly #failedGenerationPlugins = new Set<string>();
  readonly #fatalPluginErrors: { pluginId: string; error: Error }[] = [];
  #endGeneratePerfSpan?: () => void;
  #resolvedReportUrl?: string;
  #reportUrl?: string;

  readonly reportUuid: string;
  readonly reportName: string;

  /** Read results with the default readers without generating a report or touching its output directory. */
  static async readTestResults(directories: readonly string[]): Promise<TestResult[]> {
    const report = new AllureReport(await resolveConfig({}, { plugins: {} }));

    await report.start();
    try {
      for (const directory of directories) {
        await report.readDirectory(directory);
      }
    } finally {
      await report.#finish({ readOnly: true });
    }

    return report.store.allTestResults();
  }

  constructor(opts: FullConfig) {
    const {
      name,
      readers = [allure1, allure2, cucumberjson, cucumberMessages, openTestReporting, junitXml, attachments],
      plugins = [],
      resolutions,
      reportFiles,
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
      livePublish,
      globalAttachments,
      cwd,
    } = opts;
    assertUniquePluginIds(plugins);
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
    this.#livePublish = livePublish;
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
    this.#plugins =
      dump && !realTime
        ? plugins.filter(({ plugin }) => (plugin.constructor as PluginConstructor)?.supportsDump === true)
        : [...plugins];
    this.#reportFiles = reportFiles;
    this.#output = output;
  }

  get hasQualityGate() {
    return !!this.#qualityGate;
  }

  /** Directory to serve for this run, including a directory listing when several pages have no overview. */
  get reportDirectory() {
    return this.#reportDirectory;
  }

  /** Final plugin summary paths written by this run, available after done(). */
  get summaryFiles() {
    return this.#summaryFiles;
  }

  get store(): DefaultAllureStore {
    return this.#store;
  }

  /** Subscribe before calling done(). Later subscriptions return a no-op unsubscribe function. */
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

  #createHistoryDataPoint = async (singlePage?: string): Promise<HistoryDataPoint> => {
    const allTrs = await Promise.all(
      (await this.#store.allTestResults()).map(async (tr) => ({
        ...tr,
        retries: await this.#store.retriesByTrId(tr.id),
      })),
    );
    const allTcs = await this.#store.allTestCases();
    // A trailing slash lets history readers select their own plugin in a multi-report run.
    let historyUrl = this.#reportUrl ?? this.#resolvedReportUrl;
    if (!this.#reportUrl && this.#historyBaseUrl) {
      const url = new URL(this.#historyBaseUrl);
      if (singlePage) {
        url.pathname += singlePage;
      }
      historyUrl = url.toString();
    }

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

  #publish = async (reports: PluginReportFile[]): Promise<void> => {
    if (this.#published) {
      return;
    }

    if (this.#executionStage !== "finishing") {
      throw new Error("report is not completed. Call the done() method first.");
    }

    if (this.#realTime) {
      this.#published = true;
      return;
    }

    const reportsToPublish = reports.filter(
      ({ pluginId, publish, files }) =>
        publish &&
        !this.#failedGenerationPlugins.has(pluginId) &&
        Object.keys(files).some((filename) => filename !== "summary.json"),
    );

    if (!this.#allureServiceClient || reportsToPublish.length === 0) {
      if (this.#allureServiceClient && this.#livePublisher?.created) {
        await this.#cleanupFailedRemoteReport(this.#allureServiceClient);
      }

      this.#published = true;
      return;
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
    let reportCreated = this.#livePublisher?.created ?? false;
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

      const updatedReports = await this.#getPluginReports();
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

      this.#livePublisher?.hrefs.forEach((href, pluginId) => {
        if (!reportsToPublish.some((report) => report.pluginId === pluginId)) {
          console.warn(`The live report "${pluginId}" was not replaced with the final one and is incomplete: ${href}`);
        }
      });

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

      let entries: Dirent[];
      try {
        entries = await measurePerf(PERF_METRIC_NAMES.generateReadResultsReaddir, async () =>
          (await readdir(resultsDirPath, { withFileTypes: true }))
            .filter((dirent) => dirent.isFile() && !dirent.name.endsWith(".tmp"))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
      } catch (error) {
        this.#store.inputFailures.recordDirectory(resultsDirPath);
        console.error("can't read directory", error);
        this.#store.updateHistoryFlags();
        return;
      }

      this.#store.inputFailures.acceptDirectory(resultsDirPath);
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
          // The attachment fallback accepts arbitrary bytes, including truncated JSON.
          if (reader.readerId() !== attachments.readerId()) {
            this.#store.inputFailures.accept(data);
          }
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
      inputFailures: state ? undefined : this.#store.inputFailures.snapshot(),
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

    if (this.#executionStage === "running" || this.#executionStage === "finishing") {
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

    this.#livePublisher = this.#createLivePublisher();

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

    if (this.#livePublisher) {
      const livePublisher = this.#livePublisher;

      this.#realtimeChannel.onResultLikeChanged(() => livePublisher.request());
      livePublisher.start(this.#livePluginIds());
    }
  };

  #createLivePublisher = (): LivePublisher | undefined => {
    const client = this.#allureServiceClient;

    if (!this.#livePublish || !client || this.#realTime) {
      return undefined;
    }

    if (this.#dump) {
      console.warn("Live publishing is skipped: it is not available with --dump");
      return undefined;
    }

    if (!(client instanceof AllureServiceClient)) {
      console.warn("Live publishing is skipped: it requires an Allure Report Storage access token");
      return undefined;
    }

    if (this.#livePluginIds().length === 0) {
      console.warn("Live publishing is skipped: there are no published plugins that support it");
      return undefined;
    }

    return new LivePublisher({
      client,
      report: { reportUuid: this.reportUuid, reportName: this.reportName, ...remoteReportParams(this.#ci) },
      interval: this.#livePublish.interval,
      concurrency: client.config.uploadConcurrency,
      render: async (pluginId) => {
        this.#store.updateHistoryFlags();

        const failedPlugins = await this.#eachPlugin(
          false,
          async (plugin, context) => {
            await plugin.update?.(context, this.#store);
          },
          pluginId,
        );

        return !failedPlugins.has(pluginId);
      },
    });
  };

  #livePluginIds = (): string[] =>
    this.#plugins
      .filter(
        ({ enabled, id, plugin, options }) =>
          enabled &&
          options?.publish &&
          // plugins end the process when a single file is too large, that must not happen while the tests are running
          !options.singleFile &&
          typeof plugin.update === "function" &&
          !this.#failedGenerationPlugins.has(id),
      )
      .map(({ id }) => id);

  #runRealtimeUpdate = async (): Promise<void> => {
    if (this.#executionStage !== "running" && this.#executionStage !== "finishing") {
      return;
    }

    this.#store.updateHistoryFlags();

    await this.#eachPlugin(false, async (plugin, context) => {
      await plugin.update?.(context, this.#store);
    });
  };

  // Register both operations before done() can start finalizing. Each failure belongs to its
  // caller and must not prevent a later restore or write from running.
  async #queueDumpOperation(action: "restore" | "write", operation: (path: string) => Promise<void>): Promise<void> {
    if (this.#executionStage === "finishing") {
      throw new Error(`Cannot ${action} a dump during report finalization`);
    }

    // Resolve relative paths on acceptance, before the queue yields to the caller.
    const path = action === "restore" ? this.#getCwd() : this.#dumpPath();
    const result = this.#pendingDump.then(() => operation(path));
    this.#pendingDump = result.catch(() => undefined);
    return result;
  }

  #dumpPath() {
    const path = `${this.#dump}.zip`;
    // POSIX resolves symlinks before "..". Normalizing it here could replace a different ZIP.
    if (isWindows()) {
      return resolve(path);
    }
    return isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  }

  dumpState = (): Promise<void> =>
    this.#queueDumpOperation("write", async (path) => {
      await this.#writeDump(path);
      if (this.#executionStage === "done") {
        await this.#cleanupRestoredAttachments();
      }
    });

  async #createDumpDirectory(prefix: string) {
    const dir = resolve(await mkdtemp(join(tmpdir(), prefix)));
    this.#dumpTempDirs.add(dir);
    // Restores after done() keep their files until a successful dump or process exit.
    if (this.#executionStage === "done") {
      cleanupDumpDirectoriesOnExit([dir]);
    }
    return dir;
  }

  async #directoriesNeededForRetry(changed: Set<string>) {
    const keep = new Set<string>();
    const reader = this.#publishedDumps.size ? new DumpAttachmentReader(this.#publishedDumps) : undefined;
    try {
      // A later restore can supersede an entire directory or keep just one global link to it.
      for (const { id } of await this.#store.allAttachments()) {
        const file = await this.#store.attachmentContentById(id);
        if (!(file instanceof PathResultFile)) {
          continue;
        }
        const dir = dirname(file.path);
        if (!changed.has(dir) || keep.has(dir)) {
          continue;
        }

        // An intermediate dump may have been removed or replaced before the final write failed.
        const restored = this.#restoredAttachments.get(file);
        if (reader && restored && (await reader.read(id, restored).catch(() => undefined))) {
          continue;
        }
        keep.add(dir);
      }
      return keep;
    } finally {
      await reader?.close();
    }
  }

  async #cleanupRestoredAttachments() {
    const changed = new Set<string>();
    for (const [dir, input] of this.#unpublishedInputs) {
      if (!(await isDumpUnchanged(input))) {
        changed.add(dir);
      }
    }
    this.#unpublishedInputs.clear();
    // Keep potential last copies if the store itself failed. Preserve the original dump error.
    const keep = changed.size ? await this.#directoriesNeededForRetry(changed).catch(() => changed) : changed;
    cleanupDumpDirectoriesOnExit([...keep]);
    const dirs: string[] = [];
    for (const dir of this.#dumpTempDirs) {
      if (!keep.has(dir)) {
        this.#dumpTempDirs.delete(dir);
        dirs.push(dir);
      }
    }
    if (dirs.length) {
      return cleanupDumpDirectories(dirs, this.#realtimeChannel);
    }
  }

  #writeDump = async (path: string): Promise<void> => {
    const errMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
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

    await writeDumpArchive(path, async (addEntry) => {
      const allAttachments = await this.#store.allAttachments();
      const reader = this.#executionStage === "done" ? new DumpAttachmentReader(this.#publishedDumps) : undefined;
      let skippedAttachments = 0;

      try {
        for (const attachment of allAttachments) {
          const skipAttachment = (message: string) => {
            const originalFileName = attachment.originalFileName ? ` (${attachment.originalFileName})` : "";

            this.#store.markAttachmentMissed(attachment.id);
            skippedAttachments++;
            dumpLogger.debug(`Skipping attachment while writing dump: ${attachment.id}${originalFileName}. ${message}`);
          };

          let data: Buffer | ReadStream | undefined;
          let restored: RestoredAttachment | undefined;
          try {
            const content = await this.#store.attachmentContentById(attachment.id);
            if (reader && content) {
              restored = this.#restoredAttachments.get(content);
            }
            if (content instanceof PathResultFile) {
              if (!restored || this.#dumpTempDirs.has(dirname(content.path))) {
                data = createReadStream(content.path);
              }
            } else {
              data = await content?.asBuffer();
            }
          } catch (err) {
            skipAttachment(errMessage(err));
            continue;
          }

          // A retry must not replace a good dump with an archive of missing files.
          if (reader && restored && !data) {
            data = await reader.read(attachment.id, restored);
          }
          if (data === undefined) {
            skipAttachment("attachment content is missing");
            continue;
          }

          const err = await addEntry(data, attachment.id);
          if (err && restored) {
            throw err;
          }
          if (err) {
            skipAttachment(`failed to add attachment entry: ${errMessage(err)}`);
          }
        }
      } finally {
        await reader?.close();
      }

      if (skippedAttachments > 0) {
        dumpLogger.warn(
          `Skipped ${skippedAttachments} attachment${skippedAttachments === 1 ? "" : "s"} while writing dump. Run with --verbose for details.`,
        );
      }

      const dump = this.#store.dumpState();
      const entries = dumpJsonEntries(dump);
      if (dump.inputFailures?.length) {
        entries.push([AllureStoreDumpFiles.InputFailures, dump.inputFailures]);
      }
      for (const [entryName, value] of entries) {
        const err = await addEntry(Buffer.from(JSON.stringify(value)), entryName);
        if (err) {
          throw new Error(`Failed to write dump entry "${entryName}": ${errMessage(err)}`);
        }
      }
    });
    this.#publishedDumps.delete(path);
    this.#publishedDumps.add(path);
  };

  restoreState = async (dumps: string[]): Promise<void> => {
    const inputs = dumps.map((path) => ({ artifactPath: path, path }));
    return this.#queueDumpOperation("restore", async () => {
      await this.#restoreStateDumps(inputs);
      this.#store.updateHistoryFlags();
    });
  };

  #recordArtifact = (filePath: string, name = basename(filePath)): void => {
    const artifact = createReportArtifact(filePath, this.#getCwd(), name);

    if (!this.#artifactFilesByPath.has(artifact.path)) {
      this.#artifactFilesByPath.set(artifact.path, artifact);
    }
  };

  #restoreStateDumps = async (dumps: RestoreStateDumpInput[], outerInput?: DumpInput): Promise<number> =>
    measurePerf(PERF_METRIC_NAMES.restoreStateTotal, async () => {
      let restoredCount = 0;

      for (const { artifactPath, path: dump, source = dump, recordArtifact = true } of deduplicateDumpInputs(
        dumps,
        this.#getCwd(),
      )) {
        const artifactFilePath = artifactPath ?? dump;

        await measurePerf(PERF_METRIC_NAMES.restoreStateDump, async () => {
          if (!existsSync(dump)) {
            console.error(`Failed to restore state from "${dump}", continuing without it`);
            console.error("Dump file does not exist");
            return;
          }

          try {
            const dumpArchive = await openDumpArchive(dump);
            let restoreError: unknown;

            try {
              const dumpEntries = dumpArchive.entries;
              const requiredEntryData = async (entryName: AllureStoreDumpFiles) => {
                if (!dumpEntries[entryName]) {
                  throw new Error(`Missing required dump entry "${entryName}"`);
                }

                return dumpArchive.entryData(entryName);
              };
              const optionalEntryData = async (entryName: AllureStoreDumpFiles) =>
                dumpEntries[entryName] ? dumpArchive.entryData(entryName) : undefined;

              const extractEntry = async (name: string, path: string) => {
                try {
                  await writeFile(path, await dumpArchive.entryData(name));
                  return true;
                } catch (err) {
                  console.error(`Failed to restore entry "${name}" from "${dump}", continuing without it`);
                  console.error(errorDetails(err));
                  return false;
                }
              };

              if (!dumpEntries[AllureStoreDumpFiles.TestResults]) {
                const nestedDumpEntries = Object.entries(dumpEntries).filter(
                  ([entryName, entry]) =>
                    !entry.isDirectory &&
                    !entryName.startsWith("__MACOSX/") &&
                    !basename(entryName).startsWith("._") &&
                    entryName.toLowerCase().endsWith(".zip"),
                );

                if (nestedDumpEntries.length > 0) {
                  const nestedDumpsTempDir = await this.#createDumpDirectory(`${basename(dump, ".zip")}-nested-`);
                  const nestedDumps: RestoreStateDumpInput[] = [];

                  for (const [entryName] of nestedDumpEntries) {
                    const nestedDumpPath = join(nestedDumpsTempDir, `${nestedDumps.length}-${basename(entryName)}`);

                    if (!(await extractEntry(entryName, nestedDumpPath))) {
                      continue;
                    }
                    nestedDumps.push({
                      artifactPath: artifactFilePath,
                      path: nestedDumpPath,
                      source: { parent: source, entry: entryName },
                      recordArtifact: false,
                    });
                  }

                  const nestedRestoredCount = await this.#restoreStateDumps(
                    nestedDumps,
                    outerInput ?? dumpArchive.input,
                  );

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
              const failuresEntry = await optionalEntryData(AllureStoreDumpFiles.InputFailures);
              const attachmentsLinks = JSON.parse(attachmentsEntry.toString("utf8")) as AllureStoreDump["attachments"];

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
                inputFailures: failuresEntry ? JSON.parse(failuresEntry.toString("utf8")) : [],
              };
              const dumpTempDir = await this.#createDumpDirectory(basename(dump, ".zip"));
              const resultsAttachments: Record<string, ResultFile> = {};

              await measurePerf(PERF_METRIC_NAMES.restoreStateAttachments, async () => {
                for (const [attachmentId, link] of Object.entries(attachmentsLinks)) {
                  if (link.missed) {
                    continue;
                  }
                  const entry = dumpEntries[attachmentId];
                  if (!entry || entry.isDirectory || DUMP_METADATA_FILES.has(attachmentId)) {
                    // The writer deliberately omits bodies for unused files.
                    if (link.used) {
                      markAttachmentLinkMissed(link);
                    }
                    continue;
                  }
                  const path = resolveDumpAttachmentPath(dumpTempDir, attachmentId);
                  if (!(await extractEntry(attachmentId, path))) {
                    markAttachmentLinkMissed(link);
                    continue;
                  }
                  const file = new PathResultFile(path, attachmentId);
                  const { crc, size } = entry;
                  this.#restoredAttachments.set(file, { source, entry: attachmentId, crc, size });
                  if (this.#dump && this.#executionStage !== "done") {
                    this.#unpublishedInputs.set(dumpTempDir, outerInput ?? dumpArchive.input);
                  }
                  resultsAttachments[attachmentId] = file;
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
            if (err instanceof UnsafeDumpPathError) {
              console.error(
                `Cannot restore dump from "${dump}": the archive lists attachment paths that would write outside the extract directory (unsafe zip paths such as "../" or absolute names).`,
              );
              console.error(err.message);
              console.error(
                "Only use dump archives produced by this tool; do not load untrusted or third-party --dump zip files.",
              );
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
   * Plugins need the link before they write their HTML. The overview is only available after generation.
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

  #getPluginReports = async (): Promise<PluginReportFile[]> => {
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
    const liveHrefs = this.#livePublisher?.hrefs;

    // people may already have the live report open, its last state is better than a broken link
    if (liveHrefs?.size) {
      console.warn("The final report was not published. The live one is still available, but can be incomplete:");
      liveHrefs.forEach((href) => console.warn(`- ${href}`));
      return;
    }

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

  #planRootReport = async (entries: Dirent[]) => {
    if (this.#summaryPath) {
      return;
    }

    const directories = entries.filter((entry) => entry.isDirectory() && !AUXILIARY_OUTPUT_DIRECTORIES.has(entry.name));
    const pluginDirs = directories.filter((entry) =>
      this.#plugins.some(({ id, enabled }) => enabled && id === entry.name),
    );

    if (pluginDirs.length !== 1) {
      return;
    }

    const pluginId = pluginDirs[0].name;
    const source = join(this.#output, pluginId);
    const rootIndex = entries.find((entry) => entry.name === "index.html");
    const files = this.#fingerprints.get(pluginId);
    const hasReportId = this.#summariesByPluginId.get(pluginId)?.meta?.reportId === this.reportUuid;

    if (this.#failedGenerationPlugins.has(pluginId)) {
      return;
    }

    if (hasReportId && (rootIndex || entries.some(({ name }) => files?.[name]))) {
      if (!files?.["summary.json"]) {
        throw new KnownError(
          `Cannot refresh the root report: plugin "${pluginId}" did not finish writing index.html and summary.json`,
        );
      }
      // A remote report can provide a summary without a local page.
      if (!files["index.html"]) {
        return;
      }
      const install = await planRootRefresh(this.#output, pluginId, files, this.reportUuid);
      return install && { pluginId, install };
    }

    // File exports such as CSV can still move next to a user landing page.
    if (directories.length !== 1 || (rootIndex && existsSync(join(source, "index.html")))) {
      return;
    }

    const install = async () => {
      for (const entry of await readdir(source)) {
        if (!ROOT_INTEGRATION_FILENAMES.has(entry)) {
          await rename(join(source, entry), join(this.#output, entry));
        }
      }
      await rm(source, { recursive: true });

      if (hasReportId && files?.["index.html"] && files["summary.json"]) {
        await writeRootAssets(this.#output, this.reportUuid, files);
      }
    };
    return { pluginId, install };
  };

  #generateRootSummary = async (): Promise<void> => {
    const summaries = [...this.#summariesByPluginId.values()].map(clonePluginSummary);

    if (summaries.length > 1) {
      this.#summaryPath = await measurePerf(PERF_METRIC_NAMES.summaryGenerate, async () =>
        generateSummary(this.#output, summaries),
      );
    } else {
      this.#summaryPath = undefined;
    }
  };

  done = async (): Promise<ReportResult> => {
    await this.#finish();

    // the report is finished anyway, then a fatal plugin error makes the caller fail (e.g. the CLI exits with 1)
    this.#throwFatalPluginErrors();
    return { failed: this.#failedGenerationPlugins.size > 0 };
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

  async #drainUpdates() {
    try {
      await this.#realtimeUpdateScheduler.close();
    } catch (e) {
      console.error("realtime update failed during shutdown", e);
    }
    await this.#pendingDump;
    this.#store.updateHistoryFlags();
  }

  async #finishDump() {
    let path: string;
    try {
      // Resolve before yielding to the caller, which may change the working directory.
      path = this.#dumpPath();
    } finally {
      // A missing working directory must not let cleanup overtake an accepted operation.
      await this.#drainUpdates();
      await this.#realtimeChannel.waitForDumpListeners();
    }
    await this.#writeDump(path);
    this.#unpublishedInputs.clear();
  }

  #finish = async ({ readOnly = false } = {}): Promise<void> => {
    const summaries: PluginSummary[] = [];

    if (this.#executionStage === "finishing") {
      throw new Error("Report finalization is already in progress");
    }
    if (this.#executionStage !== "running") {
      throw new Error(INIT_REQUIRED_ERROR_MESSAGE);
    }

    this.#executionStage = "finishing";
    try {
      this.#realtimeChannel.close();

      // without live publishing nothing may be awaited here: a dump path is resolved before the first yield
      if (this.#livePublisher) {
        await this.#livePublisher.stop();
      }

      // Preserve watch's undocumented dump-on-exit behavior for now. Consider removing this support in the future.
      if (this.#dump && this.#realTime) {
        await this.#finishDump();
        return;
      }

      let dumpFailure: { error: unknown } | undefined;
      if (this.#dump) {
        try {
          await this.#finishDump();
        } catch (error) {
          // Finish plugins that already started before propagating the archive failure.
          dumpFailure = { error };
        }
      } else {
        await this.#drainUpdates();
        if (readOnly) {
          return;
        }
        // resolve report url from available sources so it is available to plugins
        await this.#resolveReportUrl();
        this.#overviewHref = await this.#resolveOverviewHref();
      }

      // fatal plugin errors have to be in the store before any report, summary or history entry is written
      await this.#eachPlugin(false, async (plugin, context) => {
        try {
          await plugin.prepare?.(context, this.#store);
        } catch (e) {
          // Only prepare can record a fatal error in every report before rendering starts.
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

      const ciContext = this.#dump ? undefined : createReportCiContext(this.#ci);

      await this.#eachPlugin(false, async (plugin, context) => {
        const summary = await plugin?.info?.(context, this.#store);

        if (this.#dump || !summary) {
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
          href: this.#failedGenerationPlugins.has(context.id) ? undefined : `${context.id}/`,
        });
      });

      if (dumpFailure) {
        throw dumpFailure.error;
      }
      if (this.#dump) {
        return;
      }

      this.#summariesByPluginId = new Map(
        summaries
          .filter((summary): summary is PluginSummary & { pluginId: string } => !!summary.pluginId)
          .map((summary) => [summary.pluginId, summary]),
      );

      await this.#prepareReportFiles();

      let entries: Dirent[] = [];

      try {
        entries = await readdir(this.#output, { withFileTypes: true });
      } catch {}

      const root = await this.#planRootReport(entries);
      const reports = await this.#getPluginReports();
      const pages = reports.filter(
        ({ files, pluginId }) => files["index.html"] && !this.#failedGenerationPlugins.has(pluginId),
      );
      let singlePage: string | undefined;
      if (!this.#summaryPath && pages.length === 1) {
        const { pluginId } = pages[0];
        singlePage = pluginId === root?.pluginId ? "index.html" : `${encodeURIComponent(pluginId)}/index.html`;
      }

      this.#historyDataPoint = await this.#createHistoryDataPoint(singlePage);
      await this.#publish(reports);
      const unpublished = [...this.#summariesByPluginId.values()].filter((summary) => summary.published === false);
      if (unpublished.length > 0) {
        console.warn("Expected reports were not published:");
        unpublished.forEach(({ pluginId }) => console.warn(`- ${pluginId}`));
      }

      if (this.#knownIssuesPath) {
        await writeKnownIssues(this.#store, this.#knownIssuesPath);
      }

      if (entries.length === 0) {
        return;
      }

      await root?.install();
      this.#summaryFiles = reports.flatMap(({ files, pluginId }) => {
        const summary = files["summary.json"];
        return summary ? [pluginId === root?.pluginId ? resolve(this.#output, "summary.json") : summary] : [];
      });

      if (this.#summaryPath || (pages.length > 1 && !entries.some(({ name }) => name === "index.html"))) {
        this.#reportDirectory = this.#output;
      } else if (pages.length) {
        const first = pages[0];
        this.#reportDirectory = first.pluginId === root?.pluginId ? this.#output : dirname(first.files["index.html"]);
      }

      await this.#finishArtifactsManifest();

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
      this.#fingerprints.clear();

      await this.#cleanupRestoredAttachments();
      this.#executionStage = "done";
    }
  };

  #finishGeneratePerfSpan = () => {
    this.#endGeneratePerfSpan?.();
    this.#endGeneratePerfSpan = undefined;
  };

  #eachPlugin = async (
    initState: boolean,
    consumer: (plugin: Plugin, context: PluginContext) => Promise<void>,
    onlyPluginId?: string,
  ) => {
    if (initState) {
      // reset state on start;
      this.#state = {};
    }

    const failed = new Set<string>();

    for (const { enabled, id, plugin, options } of this.#plugins) {
      if (!enabled || (onlyPluginId !== undefined && id !== onlyPluginId)) {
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
        this.#fingerprints.set(id, Object.create(null));
      }

      const pluginFiles = new PluginFiles(this.#reportFiles, id, async (key, filepath, data) => {
        const currentPluginState = this.#getPluginState(false, id);
        const files: Record<string, string> | undefined = await currentPluginState?.get("files");

        if (!files) {
          return;
        }

        files[key] = filepath;
        const fingerprints = this.#fingerprints.get(id);

        if (fingerprints && data && !this.#overviewHref && !ROOT_INTEGRATION_FILENAMES.has(key)) {
          fingerprints[key] = fileFingerprint(data);
        }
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
        reportFiles: this.#livePublisher?.reportFiles(id, pluginFiles) ?? pluginFiles,
        ...(isPerfMetricsEnabled()
          ? {
              perf: {
                measure: <T>(name: string, fn: () => Promise<T>) =>
                  measurePerf(`${PERF_METRIC_PREFIXES.generatePlugin}${id}.${name}`, fn),
              },
            }
          : {}),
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
