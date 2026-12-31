import type {
  AllureQualityGateResult,
  AttachmentLink,
  EnvironmentIdentity,
  GlobalAttachmentLink,
  HistoryDataPoint,
  HistoryTestResult,
  ResolutionIssue,
  MetricSample,
  ReportVariables,
  Statistic,
  TestCase,
  TestEnvGroup,
  TestError,
  TestFixtureResult,
  TestResult,
} from "@allurereport/core-api";

import type { ExitCode, PluginGlobalError } from "./plugin.js";
import type { ResultFile } from "./resultFile.js";

export type TestResultFilter = (testResult: TestResult) => boolean;

export interface TestResultRelatedData {
  attachmentsByTrId: Map<string, AttachmentLink[]>;
  fixturesByTrId: Map<string, TestFixtureResult[]>;
  historyByTrId: Map<string, HistoryTestResult[] | undefined>;
  resolutionIssuesByTrId?: Map<string, ResolutionIssue | undefined>;
  retriesByTrId: Map<string, TestResult[]>;
}

export interface AllureStore {
  // base state
  allTestCases: () => Promise<TestCase[]>;
  allTestResults: (options?: { includeRetries?: boolean; filter?: TestResultFilter }) => Promise<TestResult[]>;
  allAttachments: () => Promise<AttachmentLink[]>;
  allMetadata: () => Promise<Record<string, any>>;
  allFixtures: () => Promise<TestFixtureResult[]>;
  allHistoryDataPoints: () => Promise<HistoryDataPoint[]>;
  allHistoryDataPointsByEnvironment: (environment: string) => Promise<HistoryDataPoint[]>;
  allHistoryDataPointsByEnvironmentId: (environmentId: string) => Promise<HistoryDataPoint[]>;
  allResolutionIssues: () => Promise<ResolutionIssue[]>;
  resolutionIssueByTestResultId: (trId: string) => Promise<ResolutionIssue | undefined>;
  testResultsByResolutionIssueId: (resolutionIssueId: string) => Promise<TestResult[]>;
  allMetrics: () => Promise<MetricSample[]>;
  allNewTestResults: (filter?: TestResultFilter, history?: HistoryDataPoint[]) => Promise<TestResult[]>;
  // quality gate data
  addQualityGateResult: (result: AllureQualityGateResult) => Promise<void>;
  qualityGateResults: () => Promise<AllureQualityGateResult[]>;
  qualityGateResultsByEnv: () => Promise<Record<string, AllureQualityGateResult[]>>;
  qualityGateResultsByEnvironmentId: () => Promise<Record<string, AllureQualityGateResult[]>>;
  // global data
  globalExitCode: () => Promise<ExitCode | undefined>;
  allGlobalErrors: () => Promise<TestError[]>;
  allGlobalErrorsByEnv: () => Promise<Record<string, PluginGlobalError[]>>;
  allGlobalAttachments: () => Promise<GlobalAttachmentLink[]>;
  allGlobalAttachmentsByEnv: () => Promise<Record<string, GlobalAttachmentLink[]>>;
  // search api
  testCaseById: (tcId: string) => Promise<TestCase | undefined>;
  testResultById: (trId: string) => Promise<TestResult | undefined>;
  attachmentById: (attachmentId: string) => Promise<AttachmentLink | undefined>;
  attachmentContentById: (attachmentId: string) => Promise<ResultFile | undefined>;
  metadataByKey: <T>(key: string) => Promise<T | undefined>;
  testResultsByTcId: (tcId: string) => Promise<TestResult[]>;
  environmentIdByTrId: (trId: string) => Promise<string | undefined>;
  attachmentsByTrId: (trId: string) => Promise<AttachmentLink[]>;
  retriesByTr: (tr: TestResult) => Promise<TestResult[]>;
  retriesByTrId: (trId: string) => Promise<TestResult[]>;
  historyByTrId: (trId: string) => Promise<HistoryTestResult[] | undefined>;
  fixturesByTrId: (trId: string) => Promise<TestFixtureResult[]>;
  relatedByTestResultIds: (trIds: readonly string[]) => Promise<TestResultRelatedData>;
  // aggregate api
  failedTestResults: () => Promise<TestResult[]>;
  blockingFailedTestResults: () => Promise<TestResult[]>;
  unknownFailedTestResults: () => Promise<TestResult[]>;
  testResultsByLabel: (labelName: string) => Promise<{
    _: TestResult[];
    [x: string]: TestResult[];
  }>;
  testsStatistic: (filter?: (testResult: TestResult) => boolean) => Promise<Statistic>;
  // environments
  allEnvironments: () => Promise<string[]>;
  allEnvironmentIdentities: () => Promise<EnvironmentIdentity[]>;
  testResultsByEnvironment: (env: string, options?: { includeRetries?: boolean }) => Promise<TestResult[]>;
  testResultsByEnvironmentId: (envId: string, options?: { includeRetries?: boolean }) => Promise<TestResult[]>;
  /** Groups the supplied attempts by test case and parameters. Defaults to all stored attempts. */
  allTestEnvGroups: (testResults?: Iterable<TestResult>) => Promise<TestEnvGroup[]>;
  // variables
  allVariables: () => Promise<Record<string, any>>;
  envVariables: (env: string) => Promise<Record<string, any>>;
  envVariablesByEnvironmentId: (envId: string) => Promise<Record<string, any>>;
}

export type InputFailure = {
  kind: "result" | "metric";
  name: string;
};

export interface AllureStoreDump {
  inputFailures?: InputFailure[];
  testResults: Record<string, TestResult>;
  attachments: Record<string, AttachmentLink>;
  globalAttachmentIds: string[];
  globalErrors: PluginGlobalError[];
  testCases: Record<string, TestCase>;
  fixtures: Record<string, TestFixtureResult>;
  environments: Array<string | EnvironmentIdentity>;
  reportVariables: ReportVariables;
  metadata?: Record<string, any>;
  resolutionIssues: Record<string, ResolutionIssue>;
  qualityGateResults: AllureQualityGateResult[];
  metrics?: MetricSample[];
  indexAttachmentByTestResult: Record<string, string[]>;
  indexTestResultByRetryHash: Record<string, string[]>;
  indexTestResultByTestCase: Record<string, string[]>;
  indexTestResultByResolutionIssue: Record<string, string[]>;
  indexAttachmentByFixture: Record<string, string[]>;
  indexFixturesByTestResult: Record<string, string[]>;
  /** Global ingest order of test result ids (append order in store). */
  testResultIdsIngestOrder: string[];
}

export enum AllureStoreDumpFiles {
  TestResults = "test-results.json",
  TestCases = "test-cases.json",
  Fixtures = "fixtures.json",

  GlobalErrors = "global-errors.json",
  GlobalAttachments = "global-attachments.json",
  Attachments = "attachments.json",
  /** @deprecated Kept for restoring dumps created before Quality Gate results were unified. */
  CheckResults = "check-results.json",
  Environments = "environments.json",
  ReportVariables = "report-variables.json",
  Metadata = "metadata.json",
  ResolutionIssues = "resolution-issues.json",
  IndexAttachmentsByTestResults = "index-attachments-by-test-results.json",
  IndexTestResultsByRetryHash = "index-test-results-by-retry-hash.json",
  IndexTestResultsByTestCase = "index-test-results-by-test-case.json",
  IndexTestResultsByResolutionIssue = "index-test-results-by-resolution-issue.json",
  IndexAttachmentsByFixture = "index-attachments-by-fixture.json",
  IndexFixturesByTestResult = "index-fixtures-by-test-result.json",
  QualityGateResults = "quality-gate-results.json",
  TestResultIngestOrder = "test-result-ingest-order.json",
  Metrics = "metrics.json",
  InputFailures = "input-failures.json",
}
