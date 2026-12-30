import type {
  AllureHistory,
  AllureQualityGateResult,
  CategoryDefinition,
  CiDescriptor,
  GlobalAttachmentLink,
  HistoryDataPoint,
  LabelMatcher,
  MetricHierarchyNode,
  Statistic,
  TestError,
  TestResult,
  TestStatus,
} from "@allurereport/core-api";
import type { NameContext } from "@allurereport/core-api/expression";

import type { ResultFile } from "./resultFile.js";
import type { AllureStore } from "./store.js";

export interface PluginDescriptor {
  import?: string;
  /**
   * Set to false to skip all lifecycle hooks. Disabled plugins may still be
   * loaded and instantiated, and their options may still be validated.
   */
  enabled?: boolean;
  options?: Record<string, any>;
}

export interface PluginConstructorContext {
  enabled?: boolean;
  /** Whether the caller permits uploads. Defaults to true. */
  upload?: boolean;
}

export type PluginExpressionKind = "name" | "testFilter" | "qualityGateFilter";

export interface PluginExpressionContext extends NameContext {
  path: string;
}

export type PluginExpressionResolver = (source: string, context: PluginExpressionContext) => unknown;

export type PluginExpressionFields = {
  readonly [field: string]:
    | PluginExpressionKind
    | PluginExpressionResolver
    | { readonly items: PluginExpressionFields };
};

/**
 * Plugin authors must keep module loading and construction free of external
 * side effects. Store configuration and validate options here, but defer
 * network requests, environment changes and subscriptions to lifecycle hooks.
 */
export interface PluginConstructor {
  new (options?: Record<string, any>, context?: PluginConstructorContext): Plugin;
  /** Run when writing a dump without core report assembly, publishing or history updates. Defaults to false. */
  readonly supportsDump?: boolean;
  readonly configExpressions?: PluginExpressionFields;
}

export interface ReportFiles {
  addFile(path: string, data: Buffer): Promise<string>;
}

export interface PluginState {
  set(key: string, value: any): Promise<void>;

  get<T>(key: string): Promise<T>;

  unset(key: string): Promise<void>;
}

export interface PluginContext {
  id: string;
  publish: boolean;
  state: PluginState;
  allureVersion: string;
  reportUuid: string;
  reportName: string;
  hideLabels?: LabelMatcher[];
  /** Configured metric-key structure, independent of observed samples and dump metadata. */
  metricHierarchy?: readonly MetricHierarchyNode[];
  reportFiles: ReportFiles;
  reportUrl?: string;
  /**
   * Relative link from the plugin report to the root overview page.
   * Defined only when the report is generated (not in real time) and at least two plugins
   * generate a report of their own, so the root overview page exists.
   */
  overviewHref?: string;
  realTime?: boolean;
  output: string;
  ci?: CiDescriptor;
  categories?: CategoryDefinition[];
  history?: AllureHistory;
}

/**
 * Reduced test result information shared by report integrations.
 */
export type TestResultSummary = Pick<TestResult, "id" | "name" | "duration" | "environment" | "status">;

export interface TestResultRegistry {
  byId: Record<string, TestResultSummary>;
}

export type { GlobalAttachmentLink } from "@allurereport/core-api";

export interface PluginSummary {
  /** Whether requested publication completed. Omitted when publication was not requested. */
  published?: boolean;
  href?: string;
  remoteHref?: string;
  jobHref?: string;
  /** Pipeline/workflow context, or the generating job when no parent context is available. */
  ciRunName?: string;
  ciRunHref?: string;
  /** Commit captured when the report was generated, not when it was published. */
  commitSha?: string;
  commitHref?: string;
  pullRequestHref?: string;
  name: string;
  stats: Statistic;
  status: TestStatus;
  duration: number;
  plugin?: string;
  pluginId?: string;
  /** Whether prior run data was available when classifying new tests. */
  hasComparisonHistory?: boolean;
  newTests?: string[];
  flakyTests?: string[];
  retryTests?: string[];
  qualityGateResults?: Array<Pick<AllureQualityGateResult, "status" | "key" | "environment" | "source">>;
  createdAt?: number;
  /**
   * Process exit code for the run. Omitted when the store has no exit code.
   */
  exitCode?: ExitCode;
  /**
   * Number of global (runner-level) errors. Omitted when zero.
   */
  globalErrorsCount?: number;
  /**
   * Marks summaries produced from a filtered test result subset. Unfiltered summaries describe the same
   * generation-wide result set and CI integrations may aggregate their stats instead of repeating them per report.
   */
  filtered?: boolean;
  /**
   * May contain useful information provided by plugins (for example it's id, single file mode, etc.)
   * The field can be used in integrations to make better experience
   */
  meta?: Record<string, any>;
}

export interface PluginReportFile {
  pluginId: string;
  publish: boolean;
  files: Record<string, string>;
}

export interface PluginPublishContext {
  reportUuid: string;
  reportName: string;
  ci?: CiDescriptor;
  historyPoint?: HistoryDataPoint;
  reports: PluginReportFile[];
  summary?: {
    filepath: string;
    summaries?: PluginSummary[];
  };
}

export interface PluginPublishResult {
  linksByPluginId: Record<string, string>;
  remoteHref?: string;
}

export interface ExitCode {
  /**
   * Actual exit code the allure command exited with
   */
  actual?: number;
  /**
   * Original exit code of the process inside the allure command exited with
   */
  original: number;
}

export type PluginGlobalError = TestError & {
  environment?: string;
};

export type PluginGlobalAttachment = GlobalAttachmentLink;

export interface PluginGlobals {
  exitCode?: ExitCode;
  errors: PluginGlobalError[];
  attachments: PluginGlobalAttachment[];
  errorsByEnv?: Record<string, PluginGlobalError[]>;
  attachmentsByEnv?: Record<string, PluginGlobalAttachment[]>;
}

export interface BatchOptions {
  maxTimeout?: number;
  /**
   * Finish an already running batch before the final dump is written. Only use for
   * work that completes independently of report finalization and plugin hooks.
   */
  waitForCompletionOnDump?: boolean;
}

/**
 * Return a promise for work that needs restored attachments. Core keeps the
 * extracted files until that work settles or Node.js exits. When watch writes
 * a dump on exit it skips the final plugin hooks, so listeners should not wait
 * for prepare() or done() in that mode.
 */
export type RealtimeListenerResult = void | Promise<void>;

export interface RealtimeSubscriber {
  onGlobalAttachment(
    listener: (payload: { attachment: ResultFile; fileName?: string; environment?: string }) => RealtimeListenerResult,
  ): () => void;

  onProcessGlobalAttachment(
    listener: (payload: { attachment: ResultFile; fileName?: string; environment?: string }) => RealtimeListenerResult,
  ): () => void;

  onGlobalExitCode(listener: (payload: ExitCode) => RealtimeListenerResult): () => void;

  onGlobalError(listener: (error: PluginGlobalError) => RealtimeListenerResult): () => void;

  onProcessGlobalError(listener: (error: PluginGlobalError) => RealtimeListenerResult): () => void;

  onProcessGlobalsReset(listener: () => RealtimeListenerResult): () => void;

  onQualityGateResults(listener: (payload: AllureQualityGateResult[]) => RealtimeListenerResult): () => void;

  onTestResults(listener: (trIds: string[]) => RealtimeListenerResult, options?: BatchOptions): () => void;

  onTestFixtureResults(listener: (tfrIds: string[]) => RealtimeListenerResult, options?: BatchOptions): () => void;

  onAttachmentFiles(listener: (afIds: string[]) => RealtimeListenerResult, options?: BatchOptions): () => void;
}

export interface RealtimeEventsDispatcher {
  sendGlobalAttachment(attachment: ResultFile, fileName?: string, environment?: string): void;

  sendProcessGlobalAttachment(attachment: ResultFile, fileName?: string, environment?: string): void;

  sendGlobalExitCode(payload: ExitCode): void;

  sendGlobalError(error: PluginGlobalError): void;

  sendProcessGlobalError(error: PluginGlobalError): void;

  sendProcessGlobalsReset(): void;

  sendQualityGateResults(payload: AllureQualityGateResult[]): void;

  sendTestResult(trId: string): void;

  sendTestFixtureResult(tfrId: string): void;

  sendAttachmentFile(afId: string): void;
}

export interface Plugin {
  start?(context: PluginContext, store: AllureStore, realtime: RealtimeSubscriber): Promise<void>;

  update?(context: PluginContext, store: AllureStore): Promise<void>;

  /**
   * Runs for every participating plugin once all the results are collected, before any plugin `done`. Throw `PluginFatalError` here
   * to fail the report generation: the error is recorded as a global error and the exit code before the reports and
   * summaries are written, published or added to history, so they show the failure too
   */
  prepare?(context: PluginContext, store: AllureStore): Promise<void>;

  done?(context: PluginContext, store: AllureStore): Promise<void>;

  info?(context: PluginContext, store: AllureStore): Promise<PluginSummary | undefined>;
}
