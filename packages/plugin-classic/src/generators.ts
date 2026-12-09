import { randomUUID } from "node:crypto";

import { type ChartOptions, ChartType, defaultChartsConfig } from "@allurereport/charts-api";
import {
  type CategoryDefinition,
  type EnvironmentItem,
  appLoaderFaviconDataUri,
  createFaviconLinkTag,
  type HistoryTestResultUrlResolver,
  type Statistic,
  type TreeGroup,
  type TreeLeaf,
  compareBy,
  createBaseUrlScript,
  createFontLinkTag,
  injectReportDataScript,
  reportDataScriptPlaceholder,
  stringifyForInlineScript,
  createScriptTag,
  createStylesLinkTag,
  incrementStatistic,
  joinPosixPath,
  nullsLast,
  ordinal,
} from "@allurereport/core-api";
import {
  ATTACHMENTS_DIR,
  SHARED_DIR,
  type AllureStore,
  type ReportFixtureResult,
  type ReportOptions,
  type ReportTestResult,
  type ReportTreeGroup,
  type ReportTreeLeaf,
  type PluginContext,
  type ReportFiles,
  createTreeByCategories,
  createTreeByLabels,
  processTree,
} from "@allurereport/plugin-api";
import { convertFixtureResult, writeConcurrently } from "@allurereport/plugin-api/internal/report";
import {
  copyReportStaticAssets,
  getReportStaticAsset,
  readReportStaticAssets,
} from "@allurereport/plugin-api/static-assets";
import { generateCharts, getPassedRate, getPieChartValues } from "@allurereport/web-commons";
import Handlebars from "handlebars";

import { matchClassicCategories, toCategoriesTreeItems } from "./categories.js";
import { convertTestResult } from "./converters.js";
import { resolveClassicHistoryUrl } from "./historyUrl.js";
import type { ClassicOptions, IdeaLinksOptions } from "./model.js";
import type { ClassicOverviewOptions } from "./overview.js";
import type { ClassicDataWriter, ReportFile } from "./writer.js";

const reportStaticArchive = new URL("../dist/static/report.tar", import.meta.url);

const template = `<!DOCTYPE html>
<html dir="ltr" lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title> {{ reportName }} </title>
    ${createFaviconLinkTag(appLoaderFaviconDataUri)}
    {{{ headTags }}}
    <script>
      window.allureReportOptions = {{{ reportOptions }}}
    </script>
</head>
<body>
    <div id="app"></div>
    ${createBaseUrlScript()}
    <script>
      window.allure = window.allure || {};
    </script>
    {{{ bodyTags }}}
    {{#if analyticsEnable}}
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-LNDJ3J7WT0"></script>
    <script>
        window.dataLayer = window.dataLayer || [];
        function gtag(){dataLayer.push(arguments);}
        gtag('js', new Date());
        gtag('config', 'G-LNDJ3J7WT0', {
          "report": "classic",
          "allureVersion": "{{ allureVersion }}",
          "reportUuid": "{{ reportUuid }}",
          "single_file": "{{singleFile}}"
        });
    </script>
    {{/if}}
    {{{ reportFilesScript }}}
</body>
</html>
`;

const compiledTemplate = Handlebars.compile(template);

const createBreadcrumbs = (convertedTr: ReportTestResult) => {
  const labelsByType = convertedTr.labels.reduce(
    (acc, label) => {
      if (!acc[label.name]) {
        acc[label.name] = [];
      }
      acc[label.name].push(label.value || "");
      return acc;
    },
    {} as Record<string, string[]>,
  );

  const parentSuites = labelsByType.parentSuite || [""];
  const suites = labelsByType.suite || [""];
  const subSuites = labelsByType.subSuite || [""];

  return parentSuites.reduce((acc, parentSuite) => {
    suites.forEach((suite) => {
      subSuites.forEach((subSuite) => {
        const path = [parentSuite, suite, subSuite].filter(Boolean);
        if (path.length > 0) {
          acc.push(path);
        }
      });
    });
    return acc;
  }, [] as string[][]);
};

export const generateTestResults = async (
  writer: ClassicDataWriter,
  store: AllureStore,
  options: {
    filter?: ClassicOptions["filter"];
    categories?: CategoryDefinition[];
    pluginId?: string;
    ideaLinks?: boolean | IdeaLinksOptions;
    resolveHistoryUrl?: HistoryTestResultUrlResolver;
  } = {},
) => {
  const { filter, categories = [] } = options;
  const allTr = await store.allTestResults({ includeRetries: true, filter });
  const related = await store.relatedByTestResultIds(allTr.map(({ id }) => id));
  let convertedTrs: ReportTestResult[] = [];

  for (const tr of allTr) {
    const trFixtures = related.fixturesByTrId.get(tr.id) ?? [];
    const convertedTrFixtures: ReportFixtureResult[] = [...trFixtures]
      .sort(nullsLast(compareBy("start", ordinal())))
      .map(convertFixtureResult);
    const convertedTr: ReportTestResult = convertTestResult(tr, { ideaLinks: options.ideaLinks });

    convertedTr.categories = matchClassicCategories(categories, tr);
    convertedTr.history = (related.historyByTrId.get(tr.id) ?? []).map((item) => ({
      ...item,
      url: resolveClassicHistoryUrl(item, options.pluginId ?? "", options.resolveHistoryUrl),
    }));
    convertedTr.retries = related.retriesByTrId.get(tr.id) ?? [];
    convertedTr.retry = convertedTr.retries.length > 0;
    convertedTr.isRetry = tr.isRetry;
    convertedTr.setup = convertedTrFixtures.filter((f) => f.type === "before");
    convertedTr.teardown = convertedTrFixtures.filter((f) => f.type === "after");
    // FIXME: the type is correct, but typescript still shows an error
    // @ts-ignore
    convertedTr.attachments = (related.attachmentsByTrId.get(tr.id) ?? []).map((attachment) => ({
      link: attachment,
      type: "attachment",
    }));
    convertedTr.breadcrumbs = createBreadcrumbs(convertedTr);

    convertedTrs.push(convertedTr);
  }

  convertedTrs = convertedTrs.sort(nullsLast(compareBy("start", ordinal()))).map((tr, idx) => ({
    ...tr,
    order: idx + 1,
  }));

  await writeConcurrently(convertedTrs, (convertedTr) => writer.writeTestCase(convertedTr));

  await writer.writeWidget(
    "nav.json",
    convertedTrs.filter(({ isRetry }) => !isRetry).map(({ id }) => id),
  );

  return convertedTrs;
};

export const generateTree = async (
  writer: ClassicDataWriter,
  treeName: string,
  labels: string[],
  tests: ReportTestResult[],
) => {
  const visibleTests = tests.filter((test) => !test.isRetry);
  const tree = createTreeByLabels<ReportTestResult, ReportTreeLeaf, ReportTreeGroup>(
    visibleTests,
    labels,
    ({ id, name, status, duration, flaky, transition, start, retries }) => {
      const retriesCount = retries?.length ?? 0;

      return {
        nodeId: id,
        retry: Boolean(retriesCount),
        retriesCount,
        name,
        status,
        duration,
        flaky,
        transition,
        start,
      };
    },
    undefined,
    (group, leaf) => {
      incrementStatistic(group.statistic, leaf.status);
    },
  );

  processTree(tree, {
    sort: nullsLast(compareBy("start", ordinal())),
    transform: (leaf, idx) => ({ ...leaf, groupOrder: idx + 1 }),
  });

  await writer.writeWidget(`${treeName}.json`, tree);
};

export const generateEnvironmentJson = async (writer: ClassicDataWriter, env: EnvironmentItem[]) => {
  await writer.writeWidget("allure_environment.json", env);
};

export const generateStatistic = async (writer: ClassicDataWriter, statistic: Statistic) => {
  await writer.writeWidget("allure_statistic.json", statistic);
};

export const generatePieChart = async (writer: ClassicDataWriter, statistic: Statistic) => {
  // Allure 2 shows passed out of all tests, the same share as the Graphs "Current status" pie
  const chartData = getPieChartValues(statistic, getPassedRate);

  await writer.writeWidget("allure_pie_chart.json", chartData);
};

/**
 * Allure 2 keeps the trends of the last 20 runs
 */
const CLASSIC_TREND_LIMIT = 20;

/**
 * Charts of the classic Graphs page: the default charts and the Allure 2 trends missing among them
 */
export const classicChartsConfig: ChartOptions[] = [
  ...defaultChartsConfig,
  { type: ChartType.DurationTrend, limit: CLASSIC_TREND_LIMIT },
  { type: ChartType.RetriesTrend, limit: CLASSIC_TREND_LIMIT },
  { type: ChartType.CategoriesTrend, limit: CLASSIC_TREND_LIMIT },
];

export const generateAllCharts = async (
  writer: ClassicDataWriter,
  store: AllureStore,
  options: ClassicOptions,
  context: PluginContext,
  categories?: CategoryDefinition[],
) => {
  const { filter } = options;
  const generatedChartsData = await generateCharts(
    classicChartsConfig,
    store,
    context.reportName,
    randomUUID,
    filter,
    categories,
    matchClassicCategories,
  );

  if (Object.keys(generatedChartsData.general).length > 0) {
    await writer.writeWidget("charts.json", generatedChartsData);
  }
};

const SINGLE_FILE_SIZE_WARNING_THRESHOLD = 50 * 1024 * 1024;

export const generateStaticFiles = async (
  payload: Omit<ClassicOptions, "ci"> &
    Partial<ClassicOverviewOptions> & {
      allureVersion: string;
      reportFiles: ReportFiles;
      sharedReportFiles?: ReportFiles;
      reportDataFiles: ReportFile[];
      reportUuid: string;
      reportName: string;
      overviewHref?: string;
    },
) => {
  const {
    reportName = "Allure Report",
    reportLanguage = "en",
    logo = "",
    theme = "auto",
    groupBy,
    reportFiles,
    sharedReportFiles,
    reportDataFiles,
    reportUuid,
    allureVersion,
    overviewHref,
    ci,
    git,
    executor,
    runSummary,
  } = payload;
  const staticAssets = await readReportStaticAssets(reportStaticArchive);
  const { manifest } = staticAssets;
  const headTags: string[] = [];
  const bodyTags: string[] = [];
  const sharedAssetsDir = sharedReportFiles ? "classic" : undefined;
  const assetsTarget = sharedReportFiles ?? reportFiles;
  const assetsPrefix = sharedAssetsDir ? `../${joinPosixPath(SHARED_DIR, sharedAssetsDir)}/` : "";

  if (!payload.singleFile) {
    for (const key in manifest) {
      const fileName = manifest[key];

      if (key.includes(".woff")) {
        headTags.push(createFontLinkTag(`${assetsPrefix}${fileName}`));
      }

      if (key === "main.css") {
        headTags.push(createStylesLinkTag(`${assetsPrefix}${fileName}`));
      }
      if (key === "main.js") {
        bodyTags.push(createScriptTag(`${assetsPrefix}${fileName}`));
      }
    }

    await copyReportStaticAssets(staticAssets, assetsTarget, sharedAssetsDir);
  } else {
    const mainJs = manifest["main.js"];
    const mainCss = manifest["main.css"];

    if (mainCss) {
      const mainCssContent = getReportStaticAsset(staticAssets, mainCss);

      headTags.push(createStylesLinkTag(`data:text/css;base64,${mainCssContent.toString("base64")}`));
    }

    const mainJsContentBuffer = getReportStaticAsset(staticAssets, mainJs);

    bodyTags.push(createScriptTag(`data:text/javascript;base64,${mainJsContentBuffer.toString("base64")}`));
  }

  const now = Date.now();
  const attachmentsBasePath =
    sharedReportFiles && !payload.singleFile ? `../${joinPosixPath(SHARED_DIR, ATTACHMENTS_DIR)}` : undefined;
  const reportOptions: ReportOptions = {
    reportName,
    logo,
    theme,
    reportLanguage,
    createdAt: now,
    reportUuid,
    groupBy: groupBy?.length ? groupBy : ["parentSuite", "suite", "subSuite"],
    allureVersion,
    cacheKey: now.toString(),
    overviewHref,
    ci,
    git,
    executor,
    runSummary,
    attachmentsBasePath,
  };

  try {
    const html = compiledTemplate({
      headTags: headTags.join("\n"),
      bodyTags: bodyTags.join("\n"),
      reportFilesScript: reportDataScriptPlaceholder,
      reportOptions: stringifyForInlineScript(reportOptions),
      analyticsEnable: process.env.ALLURE_NO_ANALYTICS?.toLowerCase() !== "true",
      allureVersion,
      reportUuid,
      reportName,
      singleFile: payload.singleFile,
    });

    const htmlBuffer = injectReportDataScript(html, reportDataFiles);

    if (payload.singleFile && htmlBuffer.byteLength > SINGLE_FILE_SIZE_WARNING_THRESHOLD) {
      const sizeMb = (htmlBuffer.byteLength / (1024 * 1024)).toFixed(1);
      const thresholdMb = SINGLE_FILE_SIZE_WARNING_THRESHOLD / (1024 * 1024);

      // eslint-disable-next-line no-console
      console.warn(
        `Warning: the generated single-file report is ${sizeMb} MB. ` +
          `Reports larger than ${thresholdMb} MB may be slow to open in a browser. ` +
          `Consider using multi-file mode instead.`,
      );
    }

    await reportFiles.addFile("index.html", htmlBuffer);
  } catch (err) {
    if (err instanceof RangeError) {
      // eslint-disable-next-line no-console
      console.error("The report is too large to be generated in the single file mode!");
      process.exit(1);
    }

    throw err;
  }
};

export const generateTreeByCategories = async (
  writer: ClassicDataWriter,
  treeName: string,
  tests: ReportTestResult[],
) => {
  const tree = createTreeByCategories<ReportTestResult, ReportTreeLeaf, ReportTreeGroup>(
    toCategoriesTreeItems(tests),
    ({ id, name, status, duration, flaky, transition, start, retries }: ReportTestResult) => {
      const retriesCount = retries?.length ?? 0;

      return {
        nodeId: id,
        retry: Boolean(retriesCount),
        retriesCount,
        name,
        status,
        duration,
        flaky,
        transition,
        start,
      };
    },
    undefined,
    (group: TreeGroup<ReportTreeGroup>, leaf: TreeLeaf<ReportTreeLeaf>) => {
      incrementStatistic(group.statistic, leaf.status);
    },
  );

  processTree(tree, {
    sort: nullsLast(compareBy("start", ordinal())),
    transform: (leaf: TreeLeaf<ReportTreeLeaf>, idx: number) => ({
      ...leaf,
      groupOrder: idx + 1,
    }),
  });

  await writer.writeWidget(`${treeName}.json`, tree);
};
