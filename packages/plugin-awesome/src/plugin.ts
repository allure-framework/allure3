import { defaultChartsConfig } from "@allurereport/charts-api";
import {
  DEFAULT_ENVIRONMENT,
  createDictionary,
  incrementStatistic,
  hasRetriesStatusChange,
  type EnvironmentItem,
  type Statistic,
  type TestResult,
  isIgnoredResolution,
  validateEnvironmentId,
  joinPosixPath,
} from "@allurereport/core-api";
import { collectGitHead } from "@allurereport/git";
import {
  type AllureStore,
  type ReportExecutorInfo,
  type ReportRunSummary,
  type Plugin,
  type PluginExpressionFields,
  type PluginContext,
  type PluginSummary,
  REPORT_ROOT_TAB,
  createPluginSummary,
  generateTimeline,
  getRunSummary,
} from "@allurereport/plugin-api";
import { preciseTreeLabels } from "@allurereport/plugin-api";
import { generateHistoryDataPoints } from "@allurereport/plugin-api/internal/report";
import { collectChartAssetFeatures, validateChartsOptions } from "@allurereport/web-commons";

import { collectViewerAssetFeatures } from "./assetRequirements.js";
import { applyCategoriesToTestResults, generateCategories } from "./categories.js";
import {
  generateAllCharts,
  generateAttachmentsFiles,
  generateEnvironmentJson,
  generateEnvirontmentsList,
  generateGlobals,
  generateMetricsWidget,
  generateNav,
  generateQualityGateResults,
  generateResolutionCategories,
  generateSearchIndex,
  generateStaticFiles,
  generateStatistic,
  generateTestCases,
  generateTestEnvGroups,
  generateTestResults,
  generateTree,
  generateTreeFilters,
  generateVariables,
} from "./generators.js";
import type { AwesomePluginOptions } from "./model.js";
import { type AwesomeDataWriter, InMemoryReportDataWriter, ReportFileDataWriter } from "./writer.js";

const statisticByTestResults = (
  testResults: Awaited<ReturnType<AllureStore["allTestResults"]>>,
  retriesByTrId: ReadonlyMap<string, readonly Pick<TestResult, "status">[]>,
): Statistic => {
  const statistic: Statistic = { total: 0 };
  const incrementResolution = (testResult: (typeof testResults)[number]) => {
    if (testResult.resolution === "issue") {
      statistic.resolutions ??= {};
      statistic.resolutions.issues = (statistic.resolutions.issues ?? 0) + 1;
    }

    if (testResult.resolution === "muted") {
      statistic.resolutions ??= {};
      statistic.resolutions.muted = (statistic.resolutions.muted ?? 0) + 1;
    }

    if (testResult.resolution === "accepted") {
      statistic.resolutions ??= {};
      statistic.resolutions.accepted = (statistic.resolutions.accepted ?? 0) + 1;
    }
  };

  for (const testResult of testResults) {
    if (testResult.isRetry) {
      continue;
    }

    incrementStatistic(statistic, testResult.status);

    const retries = retriesByTrId.get(testResult.id) ?? [];

    if (retries.length > 0) {
      statistic.retries = (statistic.retries ?? 0) + 1;
    }

    if (hasRetriesStatusChange(testResult, retries)) {
      statistic.retriesStatusChange = (statistic.retriesStatusChange ?? 0) + 1;
    }

    if (testResult.flaky) {
      statistic.flaky = (statistic.flaky ?? 0) + 1;
    }

    if (testResult.transition === "new") {
      statistic.new = (statistic.new ?? 0) + 1;
    }

    incrementResolution(testResult);
  }

  return statistic;
};

type PluginPerformance = {
  measure<T>(name: string, fn: () => Promise<T>): Promise<T>;
};

type PerfAwarePluginContext = PluginContext & {
  perf?: PluginPerformance;
};

// Core and the CLI can load separate copies of the bundled plugin.
const awesomePlugin = Symbol.for("@allurereport/plugin-awesome");

export class AwesomePlugin implements Plugin {
  readonly [awesomePlugin] = true;

  static isAwesome(this: void, plugin: Plugin): boolean {
    return awesomePlugin in plugin;
  }

  static readonly configExpressions = {
    filter: "testFilter",
    reportName: "name",
    charts: { items: { title: "name" } },
  } as const satisfies PluginExpressionFields;

  // Once updated, a report stays live through done, including its optional assets.
  #live = false;

  #writer: AwesomeDataWriter | undefined;

  constructor(readonly options: AwesomePluginOptions = {}) {
    const tabs = Object.values(REPORT_ROOT_TAB);

    if (options.defaultTab !== undefined && !tabs.includes(options.defaultTab)) {
      throw new Error(`Invalid defaultTab: expected one of ${tabs.join(", ")}`);
    }

    validateChartsOptions(options.charts ?? []);
  }

  #generateAfterStart = async (context: PluginContext, store: AllureStore) => {
    if (!this.#writer) {
      throw new Error("call start first");
    }

    await this.#generate(context, store);
  };

  #generate = async (context: PluginContext, store: AllureStore) => {
    const { singleFile, groupBy = [], filter, appendTitlePath } = this.options ?? {};
    const resolutionEvaluatedAt = Date.now();
    const perf = (context as PerfAwarePluginContext).perf;
    const measure = <T>(name: string, fn: () => Promise<T>) => perf?.measure(name, fn) ?? fn();
    const hideLabels = context.hideLabels;
    const categories = context.categories ?? [];
    const {
      environmentItems,
      executor,
      attachments,
      allTrs,
      related,
      runSummary,
      statistics,
      environments,
      allTestEnvGroups,
      omitEnvGroups,
      globalAttachments,
      globalAttachmentsByEnv,
      globalExitCode,
      globalErrors,
      globalErrorsByEnv,
      qualityGateResults,
    } = await measure("readData", async () => {
      const testResults = await store.allTestResults({ includeRetries: true, filter });
      const omitEnvGroups =
        context.realTime === false &&
        !this.#live &&
        !filter &&
        testResults.length > 0 &&
        testResults.every((tr) => tr.environment === DEFAULT_ENVIRONMENT);
      const relatedData = await store.relatedByTestResultIds(testResults.map(({ id }) => id));

      return {
        environmentItems: await store.metadataByKey<EnvironmentItem[]>("allure_environment"),
        executor: await store.metadataByKey<ReportExecutorInfo>("allure2_executor"),
        attachments: await store.allAttachments(),
        allTrs: testResults,
        related: relatedData,
        runSummary: getRunSummary(testResults),
        statistics: await store.testsStatistic(filter),
        environments: await store.allEnvironmentIdentities(),
        allTestEnvGroups: omitEnvGroups ? [] : await store.allTestEnvGroups(testResults),
        omitEnvGroups,
        globalAttachments: await store.allGlobalAttachments(),
        globalAttachmentsByEnv: await store.allGlobalAttachmentsByEnv(),
        globalExitCode: await store.globalExitCode(),
        globalErrors: await store.allGlobalErrors(),
        globalErrorsByEnv: await store.allGlobalErrorsByEnv(),
        qualityGateResults: await store.qualityGateResultsByEnvironmentId(),
      };
    });
    const envIdByTrId = new Map<string, string>();

    await measure("environmentMap", async () => {
      await Promise.all(
        allTrs.map(async (tr) => {
          const environmentId = await store.environmentIdByTrId(tr.id);

          if (!environmentId) {
            return;
          }

          envIdByTrId.set(tr.id, environmentId);
        }),
      );
    });

    const trsByEnvId = new Map<string, typeof allTrs>();

    await measure("stats", async () => {
      const envStatistics = new Map<string, Statistic>();
      const pieEnvStatistics = new Map<string, Statistic>();

      const pieStatistics = statisticByTestResults(
        allTrs.filter((testResult) => !isIgnoredResolution(testResult, resolutionEvaluatedAt)),
        related.retriesByTrId,
      );

      for (const tr of allTrs) {
        const environmentId = envIdByTrId.get(tr.id);

        if (!environmentId) {
          continue;
        }

        const group = trsByEnvId.get(environmentId);

        if (group) {
          group.push(tr);
        } else {
          trsByEnvId.set(environmentId, [tr]);
        }
      }

      await Promise.all(
        environments.map(async ({ id }) => {
          const envTrs = trsByEnvId.get(id) ?? [];

          envStatistics.set(id, statisticByTestResults(envTrs, related.retriesByTrId));
          pieEnvStatistics.set(
            id,
            statisticByTestResults(
              envTrs.filter((testResult) => !isIgnoredResolution(testResult, resolutionEvaluatedAt)),
              related.retriesByTrId,
            ),
          );
        }),
      );

      await generateStatistic(this.#writer!, {
        stats: statistics,
        statsByEnv: envStatistics,
        pieStats: pieStatistics,
        pieStatsByEnv: pieEnvStatistics,
        envs: environments,
      });
    });
    const runSummaryByEnv = createDictionary<ReportRunSummary>();

    for (const { id } of environments) {
      const envRunSummary = getRunSummary(trsByEnvId.get(id) ?? []);

      if (envRunSummary) {
        runSummaryByEnv[id] = envRunSummary;
      }
    }
    await measure("charts", () => generateAllCharts(this.#writer!, store, this.options, context));
    const hasMetrics = await generateMetricsWidget(this.#writer!, store, context.reportUuid, context.metricHierarchy);

    const convertedTrs = await measure("convert", () =>
      generateTestResults(this.#writer!, store, allTrs, {
        pluginId: context.id,
        hideLabels,
        ideaLinks: this.options.ideaLinks,
        related,
        resolveHistoryUrl: context.history?.resolveTestResultUrl,
        resolutionEvaluatedAt,
      }),
    );

    await measure("categories", async () => {
      applyCategoriesToTestResults(convertedTrs, categories);
      await generateCategories(this.#writer!, {
        tests: convertedTrs,
        categories,
        environmentCount: environments.length,
        environments: environments.map(({ id }) => id),
        defaultEnvironment: "default",
        selectedEnvironmentCount: environments.length,
      });
      await generateResolutionCategories(this.#writer!, convertedTrs);
    });
    const hasGroupBy = groupBy.length > 0;

    await measure("timeline", () =>
      generateTimeline(this.#writer!, allTrs, {
        fixturesByTrId: related.fixturesByTrId,
        minDuration: this.options.timeline?.minDuration,
        environments: {
          idByTrId: envIdByTrId,
          nameById: new Map(environments.map(({ id, name }) => [id, name])),
        },
      }),
    );

    const treeLabels = hasGroupBy
      ? preciseTreeLabels(groupBy, convertedTrs, ({ labels }) => labels.map(({ name }) => name))
      : [];

    await generateHistoryDataPoints(this.#writer!, store);
    await measure("testCases", () => generateTestCases(this.#writer!, convertedTrs));
    await measure("tree", () =>
      generateTree(this.#writer!, "tree.json", treeLabels, convertedTrs, { appendTitlePath }),
    );
    await measure("nav", () => generateNav(this.#writer!, convertedTrs, "nav.json"));
    await measure("searchIndex", () => generateSearchIndex(this.#writer!, convertedTrs, "search-index.json"));
    await measure("testEnvGroups", () => generateTestEnvGroups(this.#writer!, allTestEnvGroups));

    const convertedTrsById = new Map(convertedTrs.map((tr) => [tr.id, tr] as const));

    await measure("environmentsOutput", async () => {
      for (const reportEnvironment of environments) {
        const environmentIdValidation = validateEnvironmentId(reportEnvironment.id);

        if (!environmentIdValidation.valid) {
          throw new Error(
            `Invalid environmentId ${JSON.stringify(reportEnvironment.id)}: ${environmentIdValidation.reason}`,
          );
        }

        const envTrs = trsByEnvId.get(reportEnvironment.id) ?? [];
        const envConvertedTrs = envTrs
          .map((tr) => convertedTrsById.get(tr.id))
          .filter((tr): tr is (typeof convertedTrs)[number] => Boolean(tr));

        await generateTree(
          this.#writer!,
          joinPosixPath(reportEnvironment.id, "tree.json"),
          treeLabels,
          envConvertedTrs,
          {
            appendTitlePath,
          },
        );
        await generateNav(this.#writer!, envConvertedTrs, joinPosixPath(reportEnvironment.id, "nav.json"));
        await generateSearchIndex(
          this.#writer!,
          envConvertedTrs,
          joinPosixPath(reportEnvironment.id, "search-index.json"),
        );
        await generateCategories(this.#writer!, {
          tests: envConvertedTrs,
          categories,
          environmentCount: 1,
          defaultEnvironment: "default",
          selectedEnvironmentCount: 1,
          filename: joinPosixPath(reportEnvironment.id, "categories.json"),
        });
        await generateResolutionCategories(
          this.#writer!,
          envConvertedTrs,
          joinPosixPath(reportEnvironment.id, "resolution-categories.json"),
        );
      }
    });

    await generateTreeFilters(this.#writer!, convertedTrs);

    await generateEnvirontmentsList(this.#writer!, store);
    await generateVariables(this.#writer!, store);

    await generateEnvironmentJson(this.#writer!, environmentItems ?? []);

    if (attachments?.length) {
      await measure("attachments", () =>
        generateAttachmentsFiles(this.#writer!, attachments, (id) => store.attachmentContentById(id)),
      );
    }

    await generateQualityGateResults(this.#writer!, qualityGateResults, {
      tests: convertedTrs,
      labels: treeLabels,
      appendTitlePath,
    });
    const globals = await measure("globals", () =>
      generateGlobals(this.#writer!, {
        globalAttachments,
        globalAttachmentsByEnv,
        globalErrors,
        globalErrorsByEnv,
        globalExitCode,
        contentFunction: (id) => store.attachmentContentById(id),
      }),
    );

    const reportDataFiles = singleFile
      ? await measure("singleFileReportFiles", () => (this.#writer as InMemoryReportDataWriter).reportFiles())
      : [];

    const configuredSections = this.options.sections ?? ["charts", "timeline"];
    const sections = hasMetrics
      ? [...new Set([...configuredSections, "metrics"])]
      : configuredSections.filter((section) => section !== "metrics");

    const chartFeatures = !this.#live
      ? collectChartAssetFeatures(this.options.charts ?? defaultChartsConfig)
      : undefined;

    const reportInfo = await measure("staticFiles", () =>
      generateStaticFiles({
        ...this.options,
        sections,
        id: context.id,
        allureVersion: context.allureVersion,
        reportFiles: context.reportFiles,
        reportUuid: context.reportUuid,
        reportName: context.reportName,
        overviewHref: context.overviewHref,
        ci: context.ci,
        git: collectGitHead(),
        executor,
        runSummary,
        runSummaryByEnv,
        reportDataFiles,
        omitEnvGroups,
        requiredAssetFeatures: chartFeatures
          ? [
              ...chartFeatures,
              ...(hasMetrics ? ["chart-metrics-timeline"] : []),
              ...collectViewerAssetFeatures(convertedTrs, attachments, globals),
            ]
          : undefined,
      }),
    );

    // Open result pages keep their document when the same run changes.
    if (this.#live && !singleFile) {
      await this.#writer!.writeWidget("live.json", reportInfo);
    }
  };

  start = async (context: PluginContext) => {
    this.#live = context.realTime === true;
    const { singleFile } = this.options;

    if (singleFile) {
      this.#writer = new InMemoryReportDataWriter();
      return;
    }

    this.#writer = new ReportFileDataWriter(context.reportFiles);

    await Promise.resolve();
  };

  update = async (context: PluginContext, store: AllureStore) => {
    this.#live = true;
    await this.#generateAfterStart(context, store);
  };

  done = async (context: PluginContext, store: AllureStore) => {
    await this.#generateAfterStart(context, store);
  };

  async info(context: PluginContext, store: AllureStore): Promise<PluginSummary> {
    const perf = (context as PerfAwarePluginContext).perf;
    const create = () =>
      createPluginSummary({
        name: this.options.reportName || context.reportName,
        plugin: "Awesome",
        meta: {
          reportId: context.reportUuid,
          singleFile: this.options.singleFile ?? false,
          withTestResultsLinks: true,
        },
        filter: this.options.filter,
        ci: context.ci,
        history: context.history,
        store,
      });

    return perf?.measure("summary.create", create) ?? create();
  }
}
