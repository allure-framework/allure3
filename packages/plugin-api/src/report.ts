import type {
  AllureQualityGateResult,
  AttachmentTestStepResult,
  CiDescriptor,
  DefaultTreeGroup,
  HistoryTestResult,
  MutedResolutionState,
  ResolutionCategory,
  ResolutionIssue,
  TestFixtureResult,
  TestResult,
  TestStatus,
  TestStepResult,
  TreeData,
  WithChildren,
} from "@allurereport/core-api";

export type Layout = "base" | "split";

export const REPORT_ROOT_TAB = {
  QualityGate: "qualityGate",
  Results: "results",
  Categories: "categories",
  ResolutionCategories: "resolutionCategories",
  GlobalAttachments: "globalAttachments",
  GlobalErrors: "globalErrors",
} as const;

export type ReportRootTabId = (typeof REPORT_ROOT_TAB)[keyof typeof REPORT_ROOT_TAB];

export type StepTreeExpansion = "collapsed" | "expand_failed_only" | "expanded";

export type ReportRunSummary = {
  start: number;
  stop: number;
  duration: number;
};

export type ReportExecutorInfo = {
  name?: string;
  type?: string;
  url?: string;
  buildOrder?: number;
  buildName?: string;
  buildUrl?: string;
  reportName?: string;
  reportUrl?: string;
};

export type ReportGitInfo = {
  commit: string;
  branch?: string;
};

export type ReportOptions = {
  id?: string;
  allureVersion: string;
  reportName?: string;
  logo?: string;
  theme?: "light" | "dark" | "auto";
  groupBy?: string[];
  reportLanguage?: string;
  createdAt: number;
  reportUuid: string;
  layout?: Layout;
  defaultSection?: string;
  defaultTab?: ReportRootTabId;
  sections?: string[];
  cacheKey?: string;
  ci?: CiDescriptor;
  git?: ReportGitInfo;
  executor?: ReportExecutorInfo;
  runSummary?: ReportRunSummary;
  runSummaryByEnv?: Record<string, ReportRunSummary>;
  /** Only an explicit false lets the viewer skip environment group requests. */
  hasEnvGroups?: boolean;
  stepTreeExpansion?: StepTreeExpansion;
  defaultSortBy?: string;
  overviewHref?: string;
};

export type ReportFixtureResult = Omit<
  TestFixtureResult,
  "testResultIds" | "start" | "stop" | "sourceMetadata" | "steps"
> & {
  steps: ReportTestStepResult[];
  /** True when the fixture error message repeats the error of one of its nested steps. */
  hasSimilarErrorInSubSteps?: boolean;
};

export type ReportStatus = TestStatus | "total";

export type ReportTestStepResult = TestStepResult;

type ReportBreadcrumbItem = string[] | string[][];

export interface ReportCategory {
  id?: string;
  name: string;
  grouping?: { key: string; value?: string; name?: string }[];
  description?: string;
  descriptionHtml?: string;
  messageRegex?: string;
  traceRegex?: string;
  matchedStatuses?: TestStatus[];
  flaky?: boolean;
}

/** Full details are available by id when the attempt is included in the report. */
export type ReportRetry = Pick<TestResult, "id" | "status" | "stop" | "duration" | "error"> & {
  /** The attempt was filtered out, so the report has no test result with this id. */
  excluded?: true;
};

export type ReportTestResult = Omit<
  TestResult,
  | "runSelector"
  | "sourceMetadata"
  | "expectedResult"
  | "precondition"
  | "steps"
  | "categories"
  | "environment"
  | "retries"
> & {
  isRetry: boolean;
  setup: ReportFixtureResult[];
  teardown: ReportFixtureResult[];
  steps: ReportTestStepResult[];
  history: HistoryTestResult[];
  retries?: ReportRetry[];
  retriesCount?: number;
  /** Position among all attempts of a retried test, starting from 1. The final attempt has the highest one. */
  attempt?: number;
  retriesStatusChange?: boolean;
  groupedLabels: Record<string, string[]>;
  attachments?: AttachmentTestStepResult[];
  breadcrumbs: ReportBreadcrumbItem[];
  order?: number;
  groupOrder?: number;
  retry: boolean;
  categories?: ReportCategory[];
  environment?: string | "default";
  resolutionIssue?: ResolutionIssue;
  resolutionState?: MutedResolutionState;
  tooltips?: Record<string, string>;
  time?: Record<string, string[]>;
  extra?: { severity: string };
};

export type ReportTreeLeaf = Pick<
  ReportTestResult,
  | "duration"
  | "name"
  | "start"
  | "stop"
  | "status"
  | "groupOrder"
  | "flaky"
  | "transition"
  | "retry"
  | "retriesCount"
  | "retriesStatusChange"
  | "resolution"
  | "resolutionExpiresAt"
> & {
  nodeId: string;
  id?: string;
  transitionTooltip?: string;
  tooltips?: Partial<Record<string, string>>;
  tags?: string[];
  categories?: string[];
  /**
   * Value of the test result's `severity` label. Absent when the test result has no severity label.
   */
  severity?: string;
  /**
   * Resolution filter bucket. Present for resolved test results and for unresolved failed/broken test results.
   */
  resolutionStatus?: ResolutionCategory | "none";
  resolutionState?: MutedResolutionState;
  /**
   * Non-empty, redacted parameter values displayed next to the test name in report trees.
   */
  parameters?: string[];
};

export type ReportTreeGroup = WithChildren & DefaultTreeGroup & { nodeId: string };

export type ReportTree = TreeData<ReportTreeLeaf, ReportTreeGroup>;

export type ReportQualityGateResult = AllureQualityGateResult & {
  testResultsTree?: ReportTree;
};

export type ReportQualityGateResults = Record<string, ReportQualityGateResult[]>;

export type ReportSearchDocument = {
  id: string;
  nodeId: string;
  name: string;
  titlePath?: string;
  fullName?: string;
  retryHash?: string | null;
  labels?: string;
  owner?: string;
  tags?: string;
  parameters?: string;
  categories?: string;
  statusMessage?: string;
  links?: string;
};

export type ReportResolutionTestResult = Pick<
  ReportTreeLeaf,
  | "nodeId"
  | "id"
  | "name"
  | "status"
  | "duration"
  | "flaky"
  | "transition"
  | "retry"
  | "retriesCount"
  | "retriesStatusChange"
  | "resolution"
  | "tooltips"
> & {
  groupOrder?: number;
};

export type ReportResolutionGroup = {
  id: string;
  resolution: ResolutionCategory;
  name: string;
  comment?: string;
  expiresAt?: string;
  resolutionState?: MutedResolutionState;
  issue?: ResolutionIssue;
  testResults: ReportResolutionTestResult[];
};

export type ReportResolutionCategories = {
  groups: ReportResolutionGroup[];
};

/**
 * Tree which contains tree leaves instead of their IDs and recursive trees structure instead of groups.
 */
export type ReportRecursiveTree = DefaultTreeGroup & {
  nodeId: string;
  leaves: ReportTreeLeaf[];
  trees: ReportRecursiveTree[];
  duration?: number;
  groupOrder?: number;
  minStart?: number;
};

export type ReportTestResultGroup = Pick<ReportTestResult, "name" | "fullName" | "groupOrder"> & {
  testResults: ReportTestResult[];
};
