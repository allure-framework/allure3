import { randomUUID } from "node:crypto";

import { defaultChartsConfig } from "@allurereport/charts-api";
import {
  type AttachmentLink,
  type AllureQualityGateResult,
  type EnvironmentIdentity,
  type EnvironmentItem,
  type HistoryTestResultUrlResolver,
  type LabelMatcher,
  type MetricSample,
  type MetricHierarchyNode,
  type ResolutionCategory,
  type Statistic,
  type TestEnvGroup,
  type TestLabel,
  type TestResult,
  type TreeData,
  appLoaderFaviconDataUri,
  appLoaderStyles,
  compareBy,
  createAppLoaderMarkup,
  createBaseUrlScript,
  createFaviconLinkTag,
  createFontLinkTag,
  injectReportDataScript,
  reportDataScriptPlaceholder,
  stringifyForInlineScript,
  createScriptTag,
  createStylesLinkTag,
  hasRetriesStatusChange,
  incrementStatistic,
  joinPosixPath,
  nullsLast,
  ordinal,
  parseResolutionExpiresAt,
  redactParameters,
  severityLabelName,
} from "@allurereport/core-api";
import type {
  AllureStore,
  ReportCategory,
  ReportExecutorInfo,
  ReportGitInfo,
  ReportFixtureResult,
  ReportOptions,
  ReportRunSummary,
  ReportSearchDocument,
  ReportTestResult,
  ReportTreeGroup,
  ReportTreeLeaf,
  GlobalAttachmentLink,
  ExitCode,
  PluginContext,
  PluginGlobalError,
  PluginGlobals,
  ReportFiles,
  ResultFile,
  ReportResolutionCategories,
  ReportResolutionGroup,
  ReportResolutionTestResult,
  TestResultRelatedData,
} from "@allurereport/plugin-api";
import {
  createTreeByLabels,
  createTreeByLabelsAndTitlePath,
  createTreeByTitlePath,
  preciseTreeLabels,
  processTree,
} from "@allurereport/plugin-api";
import {
  convertFixtureResult,
  convertRetry,
  mapBatch,
  mapConcurrently,
} from "@allurereport/plugin-api/internal/report";
import {
  createSingleFileScripts,
  copyReportStaticAssets,
  getReportStaticAsset,
  readReportStaticAssets,
  selectReportStaticFiles,
} from "@allurereport/plugin-api/static-assets";
import { generateCharts, getPieChartValues } from "@allurereport/web-commons";
import Handlebars from "handlebars";

import { convertTestResult } from "./converters.js";
import type { AwesomeOptions, IdeaLinksOptions } from "./model.js";
import { type AwesomeDataWriter, InMemoryReportDataWriter, type ReportFile } from "./writer.js";

const reportStaticArchive = new URL("../dist/static/report.tar", import.meta.url);

const template = `<!DOCTYPE html>
<html dir="ltr" lang="en">
<head>
    <meta charset="utf-8">
    <title> {{ reportName }} </title>
    ${createFaviconLinkTag(appLoaderFaviconDataUri)}
    ${appLoaderStyles}
    {{{ headTags }}}
    <script id="allure-report-options" type="application/json">{{{ reportOptions }}}</script>
    <script>
      window.allureReportOptions = JSON.parse(document.getElementById("allure-report-options").textContent)
    </script>
</head>
<body>
    ${createAppLoaderMarkup()}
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
          "report": "awesome",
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
    (acc: Record<string, string[]>, label: TestLabel) => {
      if (!acc[label.name]) {
        acc[label.name] = [];
      }
      acc[label.name].push(label.value || "");
      return acc;
    },
    {} as Record<string, string[]>,
  );

  const parentSuites: string[] = labelsByType.parentSuite ?? [""];
  const suites: string[] = labelsByType.suite ?? [""];
  const subSuites: string[] = labelsByType.subSuite ?? [""];

  return parentSuites.reduce((acc: string[][], parentSuite: string) => {
    suites.forEach((suite: string) => {
      subSuites.forEach((subSuite: string) => {
        const path = [parentSuite, suite, subSuite].filter(Boolean);
        if (path.length > 0) {
          acc.push(path);
        }
      });
    });
    return acc;
  }, [] as string[][]);
};

// Every list of retries holds the other attempts, the latest first, so only the list of the final one has all the positions.
const getAttemptNumber = async (
  tr: TestResult,
  retriesByTrId: TestResultRelatedData["retriesByTrId"],
  store: AllureStore,
) => {
  const retries = retriesByTrId.get(tr.id) ?? [];

  if (!retries.length) {
    return undefined;
  }

  if (!tr.isRetry) {
    return retries.length + 1;
  }

  const finalId = retries[0].id;
  // a filter can leave the final attempt out of the report
  const earlierAttempts = retriesByTrId.get(finalId) ?? (await store.retriesByTrId(finalId));

  return earlierAttempts.length - earlierAttempts.findIndex(({ id }) => id === tr.id);
};

export const generateTestResults = async (
  _writer: AwesomeDataWriter,
  store: AllureStore,
  trs: TestResult[],
  options: {
    pluginId: string;
    hideLabels?: readonly LabelMatcher[];
    ideaLinks?: boolean | IdeaLinksOptions;
    related?: TestResultRelatedData;
    resolveHistoryUrl?: HistoryTestResultUrlResolver;
    resolutionEvaluatedAt?: number;
  },
) => {
  let convertedTrs: ReportTestResult[] = [];
  const related = options.related ?? (await store.relatedByTestResultIds(trs.map(({ id }) => id)));
  const resolutionIssuesByTrId = related.resolutionIssuesByTrId;
  const includedIds = new Set(trs.map(({ id }) => id));

  for (const tr of trs) {
    const trFixtures = related.fixturesByTrId.get(tr.id) ?? [];
    const convertedTrFixtures: ReportFixtureResult[] = [...trFixtures]
      .sort(nullsLast(compareBy("start", ordinal())))
      .map(convertFixtureResult);
    const convertedTr: ReportTestResult = convertTestResult(tr, {
      hideLabels: options.hideLabels,
      ideaLinks: options.ideaLinks,
      resolutionEvaluatedAt: options.resolutionEvaluatedAt,
    });

    convertedTr.history = (related.historyByTrId.get(tr.id) ?? []).map((item) => ({
      ...item,
      url: options.resolveHistoryUrl?.(item.url, options.pluginId, item.id) ?? "",
    }));
    convertedTr.retries = (related.retriesByTrId.get(tr.id) ?? []).map((retry) =>
      includedIds.has(retry.id) ? convertRetry(retry) : { ...convertRetry(retry), excluded: true },
    );
    convertedTr.retriesCount = convertedTr.retries.length;
    convertedTr.attempt = await getAttemptNumber(tr, related.retriesByTrId, store);
    convertedTr.retry = convertedTr.retriesCount > 0;
    convertedTr.retriesStatusChange = hasRetriesStatusChange(tr, convertedTr.retries);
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
    convertedTr.resolutionIssue = resolutionIssuesByTrId
      ? resolutionIssuesByTrId.get(tr.id)
      : await store.resolutionIssueByTestResultId(tr.id);

    convertedTrs.push(convertedTr);
  }

  convertedTrs = convertedTrs.sort(nullsLast(compareBy("start", ordinal()))).map((tr, idx) => ({
    ...tr,
    order: idx + 1,
  }));

  return convertedTrs;
};

export const generateTestCases = async (writer: AwesomeDataWriter, trs: ReportTestResult[]) => {
  const concurrency = 64;
  for (let i = 0; i < trs.length; i += concurrency) {
    await mapBatch(trs.slice(i, i + concurrency), (tr) => writer.writeTestCase(tr));
  }
};

const envGroupWriteConcurrency = 64;

export const generateTestEnvGroups = async (writer: AwesomeDataWriter, groups: TestEnvGroup[]) => {
  const writeGroup = async ({ id, testResultsByEnv }: TestEnvGroup) => {
    const src = joinPosixPath("test-env-groups", `${id}.json`);
    await writer.writeData(src, { testResultsByEnv });
  };

  if (writer instanceof InMemoryReportDataWriter) {
    for (const group of groups) {
      await writeGroup(group);
    }
    return;
  }

  for (let i = 0; i < groups.length; i += envGroupWriteConcurrency) {
    // The output directory can be moved as soon as generation exits, even on failure.
    const batch = groups.slice(i, i + envGroupWriteConcurrency);
    const results = await Promise.allSettled(batch.map(writeGroup));
    const failure = results.find((result) => result.status === "rejected");

    if (failure) {
      throw failure.reason;
    }
  }
};

export const generateNav = async (writer: AwesomeDataWriter, trs: ReportTestResult[], filename = "nav.json") => {
  await writer.writeWidget(
    filename,
    trs.filter(({ isRetry }) => !isRetry).map(({ id }) => id),
  );
};

const SEARCHABLE_LABELS = new Set([
  "owner",
  "parentSuite",
  "suite",
  "subSuite",
  "package",
  "testClass",
  "testMethod",
  "epic",
  "feature",
  "story",
  "tag",
  "host",
  "thread",
]);

const joinSearchValues = (values: (string | undefined)[]) => {
  const uniqueValues = new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)));

  return uniqueValues.size > 0 ? [...uniqueValues].join(" ") : undefined;
};

const searchDocumentFactory = (test: ReportTestResult): ReportSearchDocument => {
  const labels = (test.labels ?? []).flatMap(({ name, value }) => {
    if (!value || !SEARCHABLE_LABELS.has(name)) {
      return [];
    }

    return [`${name}:${value}`, value];
  });
  const tags = (test.labels ?? []).flatMap(({ name, value }) => (name === "tag" && value ? [value] : []));
  const parameters = (test.parameters ?? []).flatMap(({ name, value, hidden, masked }) => {
    if (hidden) {
      return [];
    }

    return masked ? [name] : [`${name}:${value}`, name, value];
  });

  const links = (test.links ?? []).flatMap(({ name, url, type }) => [name, url, type]);
  const categories = test.categories?.map((category: ReportCategory) => category.name);
  const statusMessages = (test.errors?.length ? test.errors : test.error ? [test.error] : [])
    .map((error) => error.message)
    .filter(Boolean);

  return {
    id: test.id,
    nodeId: test.id,
    name: test.name,
    titlePath: joinSearchValues(test.titlePath ?? []),
    fullName: test.fullName,
    retryHash: test.retryHash,
    labels: joinSearchValues(labels),
    owner: joinSearchValues(test.groupedLabels.owner ?? []),
    tags: joinSearchValues(tags),
    parameters: joinSearchValues(parameters),
    categories: joinSearchValues(categories ?? []),
    statusMessage: joinSearchValues(statusMessages),
    links: joinSearchValues(links),
  };
};

export const generateSearchIndex = async (
  writer: AwesomeDataWriter,
  trs: ReportTestResult[],
  filename = "search-index.json",
) => {
  const searchDocuments = trs.filter(({ isRetry }) => !isRetry).map(searchDocumentFactory);

  await writer.writeWidget(filename, searchDocuments);
};

export const generateTree = async (
  writer: AwesomeDataWriter,
  treeFilename: string,
  labels: string[],
  tests: ReportTestResult[],
  options?: {
    appendTitlePath?: boolean;
  },
) => {
  const tree = generateTreeData(labels, tests, options);

  await writer.writeWidget(treeFilename, tree);
};

const generateTreeData = (
  labels: string[],
  tests: ReportTestResult[],
  options?: {
    appendTitlePath?: boolean;
  },
) => {
  const visibleTests = tests.filter((test) => !test.isRetry);
  const { appendTitlePath } = options || {};
  let tree: TreeData<ReportTreeLeaf, ReportTreeGroup>;

  if (labels.length === 0) {
    tree = buildTreeByTitlePath(visibleTests);
  } else if (appendTitlePath && labels.length) {
    tree = createTreeByLabelsAndTitlePath<ReportTestResult, ReportTreeLeaf, ReportTreeGroup>(
      visibleTests,
      labels,
      leafFactory,
      undefined,
      (group, leaf) => incrementStatistic(group.statistic, leaf.status),
    );
  } else {
    tree = buildTreeByLabels(visibleTests, labels);
  }

  processTree(tree, {
    sort: nullsLast(compareBy("start", ordinal())),
    transform: (leaf, idx) => ({ ...leaf, groupOrder: idx + 1 }),
  });

  return tree;
};

const buildTreeByLabels = (tests: ReportTestResult[], labels: string[]): TreeData<ReportTreeLeaf, ReportTreeGroup> => {
  return createTreeByLabels<ReportTestResult, ReportTreeLeaf, ReportTreeGroup>(
    tests,
    labels,
    leafFactory,
    undefined,
    (group, leaf) => {
      incrementStatistic(group.statistic, leaf.status);
    },
  );
};

const buildTreeByTitlePath = (tests: ReportTestResult[]): TreeData<ReportTreeLeaf, ReportTreeGroup> => {
  const testsWithTitlePath: ReportTestResult[] = [];
  const testsWithoutTitlePath: ReportTestResult[] = [];

  for (const test of tests) {
    if (Array.isArray(test.titlePath) && test.titlePath.length > 0) {
      testsWithTitlePath.push(test);
    } else {
      testsWithoutTitlePath.push(test);
    }
  }

  const treeByTitlePath = createTreeByTitlePath<ReportTestResult>(
    testsWithTitlePath,
    leafFactory,
    undefined,
    (group, leaf) => incrementStatistic(group.statistic, leaf.status),
  ) as TreeData<ReportTreeLeaf, ReportTreeGroup>;

  if (!testsWithoutTitlePath.length) {
    return treeByTitlePath;
  }

  const defaultLabels = preciseTreeLabels(
    ["parentSuite", "suite", "subSuite"],
    testsWithoutTitlePath,
    ({ labels }: { labels: TestLabel[] }) => labels.map(({ name }: TestLabel) => name),
  );

  let treeByDefaultLabels: TreeData<ReportTreeLeaf, ReportTreeGroup> | null = null;

  if (defaultLabels.length) {
    treeByDefaultLabels = createTreeByLabelsAndTitlePath<ReportTestResult, ReportTreeLeaf, ReportTreeGroup>(
      testsWithoutTitlePath,
      defaultLabels,
      leafFactory,
      undefined,
      (group, leaf) => incrementStatistic(group.statistic, leaf.status),
    );
  } else {
    for (const test of testsWithoutTitlePath) {
      const leaf = leafFactory(test);
      treeByTitlePath.leavesById[leaf.nodeId] = leaf;
      if (!treeByTitlePath.root.leaves) {
        treeByTitlePath.root.leaves = [];
      }
      treeByTitlePath.root.leaves.push(leaf.nodeId);
    }

    return treeByTitlePath;
  }

  const mergedLeavesById = {
    ...treeByTitlePath.leavesById,
    ...treeByDefaultLabels.leavesById,
  };

  const mergedGroupsById = {
    ...treeByTitlePath.groupsById,
    ...treeByDefaultLabels.groupsById,
  };

  const mergedRootLeaves = Array.from(
    new Set([...(treeByTitlePath.root.leaves ?? []), ...(treeByDefaultLabels.root.leaves ?? [])]),
  );

  const mergedRootGroups = Array.from(
    new Set([...(treeByTitlePath.root.groups ?? []), ...(treeByDefaultLabels.root.groups ?? [])]),
  );

  return {
    root: {
      leaves: mergedRootLeaves,
      groups: mergedRootGroups,
    },
    leavesById: mergedLeavesById,
    groupsById: mergedGroupsById,
  };
};

const leafFactory = ({
  id,
  name,
  status,
  duration,
  flaky,
  start,
  stop,
  retry,
  retriesCount,
  retriesStatusChange,
  resolution,
  resolutionExpiresAt,
  resolutionState,
  transition,
  tooltips,
  retryHash,
  groupedLabels,
  categories,
  parameters,
}: ReportTestResult): ReportTreeLeaf => {
  const unresolvedFailure = (status === "failed" || status === "broken") && !resolution;
  const parameterValues = redactParameters(parameters).flatMap(({ value }) => (value ? [value] : []));
  const leaf: ReportTreeLeaf = {
    nodeId: id,
    id: retryHash ?? id,
    name,
    status,
    duration,
    flaky,
    start,
    stop,
    retry,
    retriesCount,
    retriesStatusChange,
    resolution,
    resolutionExpiresAt,
    resolutionState,
    resolutionStatus: resolution ?? (unresolvedFailure ? "none" : undefined),
    transition,
    tooltips,
  };

  if (parameterValues.length) {
    leaf.parameters = parameterValues;
  }

  const severity = groupedLabels[severityLabelName]?.[0];

  if (severity) {
    leaf.severity = severity;
  }

  if (groupedLabels.tag && groupedLabels.tag.length > 0) {
    leaf.tags = groupedLabels.tag;
  }

  if (categories?.length) {
    leaf.categories = categories.map((category: ReportCategory) => category.name).filter(Boolean);
  }

  return leaf;
};

const resolutionOrder: ResolutionCategory[] = ["issue", "muted", "accepted"];

const getResolutionGroupName = (test: ReportTestResult): string => {
  if (test.resolution === "issue") {
    return test.resolutionIssue?.id ?? test.resolution;
  }

  return test.resolutionComment ?? test.resolution ?? "";
};

const resolutionTestResultFactory = (test: ReportTestResult, index: number): ReportResolutionTestResult => ({
  nodeId: test.id,
  id: test.retryHash ?? test.id,
  name: test.name,
  status: test.status,
  duration: test.duration,
  flaky: test.flaky,
  transition: test.transition,
  retry: test.retry,
  retriesCount: test.retriesCount,
  retriesStatusChange: test.retriesStatusChange,
  resolution: test.resolution,
  groupOrder: index + 1,
  tooltips: test.tooltips,
});

export const generateResolutionCategories = async (
  writer: AwesomeDataWriter,
  tests: ReportTestResult[],
  filename = "resolution-categories.json",
) => {
  const groupsById = new Map<string, ReportResolutionGroup>();

  tests
    .filter((test) => !test.isRetry && test.resolution)
    .forEach((test) => {
      const resolution = test.resolution!;
      const mutedExpirationKey =
        test.resolutionExpiresAt === undefined
          ? "forever"
          : (parseResolutionExpiresAt(test.resolutionExpiresAt)?.toString() ?? `invalid:${test.resolutionExpiresAt}`);
      const groupId =
        resolution === "issue"
          ? `${resolution}:${test.resolutionIssue?.id ?? test.id}`
          : [resolution, test.resolutionComment ?? test.id, resolution === "muted" ? mutedExpirationKey : undefined]
              .filter(Boolean)
              .join(":");
      const group = groupsById.get(groupId) ?? {
        id: groupId,
        resolution,
        name: getResolutionGroupName(test),
        comment: test.resolutionComment ?? test.resolutionIssue?.comment,
        ...(test.resolutionExpiresAt ? { expiresAt: test.resolutionExpiresAt } : {}),
        ...(test.resolutionState ? { resolutionState: test.resolutionState } : {}),
        issue: test.resolutionIssue,
        testResults: [],
      };

      group.testResults.push(resolutionTestResultFactory(test, group.testResults.length));
      groupsById.set(groupId, group);
    });

  const groups = [...groupsById.values()].sort((a, b) => {
    const resolutionDiff = resolutionOrder.indexOf(a.resolution) - resolutionOrder.indexOf(b.resolution);

    return resolutionDiff || a.name.localeCompare(b.name);
  });

  await writer.writeWidget(filename, { groups } satisfies ReportResolutionCategories);
};

export const generateEnvironmentJson = async (writer: AwesomeDataWriter, env: EnvironmentItem[]) => {
  await writer.writeWidget("allure_environment.json", env);
};

export const generateEnvirontmentsList = async (writer: AwesomeDataWriter, store: AllureStore) => {
  const environments = await store.allEnvironmentIdentities();

  await writer.writeWidget("environments.json", environments);
};

export const generateVariables = async (writer: AwesomeDataWriter, store: AllureStore) => {
  const reportVariables = await store.allVariables();
  const environments = await store.allEnvironmentIdentities();

  await writer.writeWidget("variables.json", reportVariables);

  for (const env of environments) {
    const envVariables = await store.envVariablesByEnvironmentId(env.id);

    await writer.writeWidget(joinPosixPath(env.id, "variables.json"), envVariables);
  }
};

export const generateStatistic = async (
  writer: AwesomeDataWriter,
  data: {
    stats: Statistic;
    statsByEnv: Map<string, Statistic>;
    pieStats?: Statistic;
    pieStatsByEnv?: Map<string, Statistic>;
    envs: EnvironmentIdentity[];
  },
) => {
  const { stats, statsByEnv, pieStats = stats, pieStatsByEnv, envs } = data;

  await writer.writeWidget("statistic.json", stats);
  await writer.writeWidget("pie_chart.json", getPieChartValues(pieStats));

  for (const env of envs) {
    const envStats = statsByEnv.get(env.id);

    if (!envStats) {
      continue;
    }

    await writer.writeWidget(joinPosixPath(env.id, "statistic.json"), envStats);
    await writer.writeWidget(
      joinPosixPath(env.id, "pie_chart.json"),
      getPieChartValues(pieStatsByEnv?.get(env.id) ?? envStats),
    );
  }
};

export const generateAttachmentsFiles = async (
  writer: AwesomeDataWriter,
  attachmentLinks: AttachmentLink[],
  contentFunction: (id: string) => Promise<ResultFile | undefined>,
) => {
  const writtenAttachments = await mapConcurrently(attachmentLinks, async ({ id, ext, ...link }) => {
    if (link.missed) {
      return;
    }
    const content = await contentFunction(id);

    if (!content) {
      return;
    }
    const src = `${id}${ext}`;
    await writer.writeAttachment(src, content);
    return [id, src] as const;
  });
  return new Map(writtenAttachments.filter((attachment) => attachment !== undefined));
};

export const generateGlobals = async (
  writer: AwesomeDataWriter,
  payload: {
    globalExitCode?: ExitCode;
    globalAttachments?: GlobalAttachmentLink[];
    globalAttachmentsByEnv?: Record<string, GlobalAttachmentLink[]>;
    globalErrors?: PluginGlobalError[];
    globalErrorsByEnv?: Record<string, PluginGlobalError[]>;
    contentFunction: (id: string) => Promise<ResultFile | undefined>;
  },
) => {
  const {
    globalExitCode,
    globalAttachments = [],
    globalAttachmentsByEnv = {},
    globalErrors = [],
    globalErrorsByEnv = {},
    contentFunction,
  } = payload;
  const globals: PluginGlobals = {
    errors: globalErrors,
    attachments: [],
  };
  const attachmentsByEnv: Record<string, GlobalAttachmentLink[]> = {};

  if (globalExitCode) {
    globals.exitCode = globalExitCode;
  }

  const attachmentWrites = new Map<string, Promise<void>>();
  const writtenAttachments = await mapConcurrently(globalAttachments, async (attachment) => {
    const src = `${attachment.id}${attachment.ext}`;
    const content = await contentFunction(attachment.id);

    if (!content) {
      return;
    }

    let write = attachmentWrites.get(src);
    if (!write) {
      write = writer.writeAttachment(src, content);
      attachmentWrites.set(src, write);
    }
    await write;

    return attachment;
  });
  globals.attachments = writtenAttachments.filter((attachment) => attachment !== undefined);

  Object.entries(globalAttachmentsByEnv).forEach(([environmentId, attachments]) => {
    const attachmentIds = new Set(globals.attachments.map(({ id }) => id));
    const writtenAttachments = attachments.filter(({ id }) => attachmentIds.has(id));

    if (writtenAttachments.length === 0) {
      return;
    }

    attachmentsByEnv[environmentId] = writtenAttachments;
  });

  if (Object.keys(attachmentsByEnv).length > 0) {
    globals.attachmentsByEnv = attachmentsByEnv;
  }

  if (Object.keys(globalErrorsByEnv).length > 0) {
    globals.errorsByEnv = globalErrorsByEnv;
  }

  await writer.writeWidget("globals.json", globals);
  return globals;
};

export const generateQualityGateResults = async (
  writer: AwesomeDataWriter,
  qualityGateResults: Record<string, AllureQualityGateResult[]> = {},
  options: {
    tests?: ReportTestResult[];
    labels?: string[];
    appendTitlePath?: boolean;
  } = {},
) => {
  const { tests = [], labels = [], appendTitlePath } = options;
  const testsById = new Map(tests.map((test) => [test.id, test] as const));
  const resultsWithTrees = Object.fromEntries(
    Object.entries(qualityGateResults).map(([environment, results]) => [
      environment,
      results.map((result) => {
        const relatedTests = [...new Set(result.details?.testResults ?? [])]
          .map((testResultId) => testsById.get(testResultId))
          .filter((test): test is ReportTestResult => Boolean(test));

        if (relatedTests.length === 0) {
          return result;
        }

        return {
          ...result,
          testResultsTree: generateTreeData(labels, relatedTests, { appendTitlePath }),
        };
      }),
    ]),
  );

  await writer.writeWidget("quality-gate.json", resultsWithTrees);
};

export const generateStaticFiles = async (
  payload: AwesomeOptions & {
    id: string;
    allureVersion: string;
    reportFiles: ReportFiles;
    reportDataFiles: ReportFile[];
    omitEnvGroups?: boolean;
    requiredAssetFeatures?: readonly string[];
    reportUuid: string;
    reportName: string;
    overviewHref?: string;
    git?: ReportGitInfo;
    executor?: ReportExecutorInfo;
    runSummary?: ReportRunSummary;
    runSummaryByEnv?: Record<string, ReportRunSummary>;
  },
) => {
  const {
    id,
    reportName = "Allure Report",
    reportLanguage = "en",
    logo = "",
    theme = "auto",
    groupBy,
    reportFiles,
    reportDataFiles,
    reportUuid,
    allureVersion,
    layout = "base",
    defaultSection = "",
    defaultTab,
    ci,
    git,
    executor,
    runSummary,
    runSummaryByEnv,
    stepTreeExpansion,
    defaultSortBy,
    overviewHref,
  } = payload;
  const staticAssets = await readReportStaticAssets(reportStaticArchive);
  const { manifest } = staticAssets;
  const selectedFiles = selectReportStaticFiles(staticAssets, payload.requiredAssetFeatures);
  const headTags: string[] = [];
  const bodyTags: string[] = [];
  const sections: string[] = payload.sections?.length ? payload.sections : ["charts", "timeline"];

  if (!payload.singleFile) {
    for (const key in manifest) {
      const fileName = manifest[key];
      if (!selectedFiles.has(fileName)) continue;

      if (key.includes(".woff")) {
        headTags.push(createFontLinkTag(fileName));
      }

      if (key === "main.css") {
        headTags.push(createStylesLinkTag(fileName));
      }

      if (key === "main.js") {
        bodyTags.push(createScriptTag(fileName));
      }
    }

    await copyReportStaticAssets({ ...staticAssets, files: selectedFiles }, reportFiles);
  } else {
    const mainJs = manifest["main.js"];
    const mainCss = manifest["main.css"];

    if (mainCss) {
      const mainCssContent = getReportStaticAsset(staticAssets, mainCss);

      headTags.push(createStylesLinkTag(`data:text/css;base64,${mainCssContent.toString("base64")}`));
    }

    bodyTags.push(createSingleFileScripts(selectedFiles, mainJs));
  }

  const reportInfo = {
    reportUuid,
    createdAt: Date.now(),
    sections,
    runSummary,
    runSummaryByEnv,
    executor,
    git,
    // Some CI fields read Git on access. Capture them once for both outputs.
    ci: ci && { ...ci },
  };
  const reportOptions: ReportOptions & { id: string } = {
    ...reportInfo,
    id,
    reportName,
    logo,
    theme,
    reportLanguage,
    groupBy: groupBy?.length ? groupBy : [],
    cacheKey: reportInfo.createdAt.toString(),
    hasEnvGroups: payload.omitEnvGroups ? false : undefined,
    layout,
    allureVersion,
    defaultSection,
    defaultTab,
    stepTreeExpansion,
    defaultSortBy,
    overviewHref,
  };

  let index: Buffer;
  try {
    const html = compiledTemplate({
      headTags: headTags.join("\n"),
      bodyTags: bodyTags.join("\n"),
      reportFilesScript: reportDataScriptPlaceholder,
      reportOptions: stringifyForInlineScript(reportOptions),
      analyticsEnable: true,
      allureVersion,
      reportUuid,
      reportName,
      singleFile: payload.singleFile,
    });

    index = injectReportDataScript(html, reportDataFiles);
  } catch (err) {
    if (payload.singleFile && err instanceof RangeError) {
      throw new Error("The report is too large to be generated in the single file mode!", { cause: err });
    }

    throw err;
  }

  await reportFiles.addFile("index.html", index);
  return reportInfo;
};

export const generateAllCharts = async (
  writer: AwesomeDataWriter,
  store: AllureStore,
  options: AwesomeOptions,
  context: PluginContext,
): Promise<void> => {
  const { charts = defaultChartsConfig, filter } = options;

  const generatedChartsData = await generateCharts(
    charts,
    store,
    context.reportName,
    randomUUID,
    filter,
    context.categories,
  );

  if (Object.keys(generatedChartsData.general).length > 0) {
    await writer.writeWidget("charts.json", generatedChartsData);
  }
};

export type AwesomeMetricsWidget = {
  current: MetricSample[];
  hierarchy?: readonly MetricHierarchyNode[];
  history: {
    uuid: string;
    name: string;
    timestamp: number;
    url?: string;
    metrics: Record<string, number>;
  }[];
};

export const generateMetricsWidget = async (
  writer: AwesomeDataWriter,
  store: AllureStore,
  reportUuid: string,
  hierarchy?: readonly MetricHierarchyNode[],
): Promise<boolean> => {
  const current = await store.allMetrics();

  if (current.length === 0) {
    return false;
  }

  const history = (await store.allHistoryDataPoints())
    .filter(({ uuid, metrics = {} }) => uuid !== reportUuid && Object.keys(metrics).length > 0)
    .map(({ uuid, name, timestamp, url, metrics = {} }) => ({
      uuid,
      name,
      timestamp,
      ...(url ? { url } : {}),
      metrics,
    }));

  await writer.writeWidget("metrics.json", {
    current,
    history,
    ...(hierarchy?.length ? { hierarchy } : {}),
  } satisfies AwesomeMetricsWidget);
  return true;
};

export const generateTreeFilters = async (writer: AwesomeDataWriter, testResults: ReportTestResult[]) => {
  const trTags = new Set<string>();
  const trCategories = new Set<string>();

  for (const tr of testResults) {
    for (const tag of tr.groupedLabels.tag ?? []) {
      trTags.add(tag);
    }

    tr.categories?.forEach((category: ReportCategory) => {
      if (category.name) {
        trCategories.add(category.name);
      }
    });
  }

  const tags = Array.from(trTags).sort((a, b) => a.localeCompare(b));
  const categories = Array.from(trCategories).sort((a, b) => a.localeCompare(b));

  await writer.writeWidget("tree-filters.json", { tags, categories });
};
