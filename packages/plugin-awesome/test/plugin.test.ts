import { gunzipSync } from "node:zlib";

import type {
  AllureQualityGateResult,
  EnvironmentIdentity,
  Statistic,
  TestEnvGroup,
  TestResult,
} from "@allurereport/core-api";
import { gzipReportDataPrefix } from "@allurereport/core-api";
import { collectGitHead } from "@allurereport/git";
import type { AllureStore, PluginContext, ReportFiles } from "@allurereport/plugin-api";
import { readReportStaticAssets } from "@allurereport/plugin-api/static-assets";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import AwesomePlugin from "../src/index.js";

// the report must not depend on the git repository the tests are run in
vi.mock("@allurereport/git", () => ({ collectGitHead: vi.fn() }));

beforeEach(async () => {
  await epic("coverage");
  await feature("plugin-awesome");
  await story("plugin");
  await label("coverage", "plugin-awesome");
});

// duplicated the code from core to avoid circular dependency
export const getTestResultsStats = (trs: TestResult[], filter: (tr: TestResult) => boolean = () => true) => {
  const trsToProcess = trs.filter((tr) => !tr.isRetry && filter(tr));

  return trsToProcess.reduce(
    (acc, test) => {
      if (!acc[test.status]) {
        acc[test.status] = 0;
      }

      acc[test.status]!++;

      if (test.resolution === "issue") {
        acc.resolutions ??= {};
        acc.resolutions.issues = (acc.resolutions.issues ?? 0) + 1;
      }

      if (test.resolution === "muted") {
        acc.resolutions ??= {};
        acc.resolutions.muted = (acc.resolutions.muted ?? 0) + 1;
      }

      if (test.resolution === "accepted") {
        acc.resolutions ??= {};
        acc.resolutions.accepted = (acc.resolutions.accepted ?? 0) + 1;
      }

      return acc;
    },
    { total: trsToProcess.length } as Statistic,
  );
};

const createRelatedByTestResultIdsMock = (retries: ReadonlyMap<string, TestResult[]> = new Map()) =>
  vi.fn(async (trIds: readonly string[]) => ({
    attachmentsByTrId: new Map(trIds.map((trId) => [trId, []])),
    fixturesByTrId: new Map(trIds.map((trId) => [trId, []])),
    historyByTrId: new Map(trIds.map((trId) => [trId, undefined])),
    resolutionIssuesByTrId: new Map(trIds.map((trId) => [trId, undefined])),
    retriesByTrId: new Map(trIds.map((trId) => [trId, retries.get(trId) ?? []])),
  }));

const fixtures: any = {
  testResults: {
    passed: {
      name: "passed sample",
      status: "passed",
    },
    failed: {
      name: "failed sample",
      status: "failed",
    },
    broken: {
      name: "broken sample",
      status: "broken",
    },
    unknown: {
      name: "unknown sample",
      status: "unknown",
    },
    skipped: {
      name: "skipped sample",
      status: "skipped",
    },
  },
  qualityGateResults: [
    {
      status: "passed",
      key: "approval",
      source: { type: "manual" },
    },
    {
      status: "failed",
      key: "lint",
      source: { type: "command", command: "npm run lint" },
      details: { stderr: "lint failed" },
    },
  ] satisfies AllureQualityGateResult[],
  context: {
    reportUuid: "report-uuid",
  } as PluginContext,
  store: {
    allTestResults: async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
      const all = [
        fixtures.testResults.passed,
        fixtures.testResults.failed,
        fixtures.testResults.broken,
        fixtures.testResults.skipped,
        fixtures.testResults.unknown,
      ];
      const trs = options?.filter ? all.filter(options.filter) : all;

      return trs;
    },
    allNewTestResults: () => Promise.resolve([]),
    retriesByTr: () => Promise.resolve([]),
    globalExitCode: () => Promise.resolve(undefined),
    allGlobalErrors: () => Promise.resolve([]),
    qualityGateResults: () => Promise.resolve([]),
    testsStatistic: async (filter: (tr: TestResult) => boolean) => {
      const all = await fixtures.store.allTestResults();

      return getTestResultsStats(all, filter);
    },
  } as unknown as AllureStore,
};

describe("plugin", () => {
  describe("info", () => {
    it("should returns info for all test results in the store", async () => {
      const plugin = new AwesomePlugin({ reportName: "Sample report" });
      const info = await plugin.info(fixtures.context, fixtures.store);

      expect(info).toEqual({
        createdAt: 0,
        duration: 0,
        name: "Sample report",
        plugin: "Awesome",
        status: "failed",
        stats: {
          passed: 1,
          failed: 1,
          broken: 1,
          skipped: 1,
          unknown: 1,
          total: 5,
        },
        newTests: [],
        flakyTests: [],
        retryTests: [],
        hasComparisonHistory: false,
        meta: {
          reportId: fixtures.context.reportUuid,
          singleFile: false,
          withTestResultsLinks: true,
        },
      });
    });

    it("should return info for filtered test results in the store", async () => {
      const plugin = new AwesomePlugin({
        reportName: "Sample report",
        filter: ({ status }) => status === "passed",
      });
      const info = await plugin.info(fixtures.context, fixtures.store);

      expect(info).toEqual({
        createdAt: 0,
        duration: 0,
        name: "Sample report",
        status: "passed",
        plugin: "Awesome",
        stats: {
          passed: 1,
          total: 1,
        },
        newTests: [],
        flakyTests: [],
        hasComparisonHistory: false,
        retryTests: [],
        filtered: true,
        meta: {
          reportId: fixtures.context.reportUuid,
          singleFile: false,
          withTestResultsLinks: true,
        },
      });
    });

    it("should return compact unified quality gate results in the summary", async () => {
      const plugin = new AwesomePlugin({ reportName: "Sample report" });
      const info = await plugin.info(fixtures.context, {
        ...fixtures.store,
        qualityGateResults: () => Promise.resolve(fixtures.qualityGateResults),
      });

      expect(info).toEqual(
        expect.objectContaining({
          qualityGateResults: [
            {
              status: "passed",
              key: "approval",
              source: { type: "manual" },
            },
            {
              status: "failed",
              key: "lint",
              source: { type: "command", command: "npm run lint" },
            },
          ],
        }),
      );
    });

    it("should add single file mode flag to the summary meta", async () => {
      const plugin = new AwesomePlugin({
        reportName: "Sample report",
        singleFile: true,
      });
      const info = await plugin.info(fixtures.context, fixtures.store);

      expect(info?.meta?.singleFile).toBe(true);
    });
  });

  describe("tree filters", () => {
    it("should write only tags from filtered tests to tree-filters.json when filter is passed in config", async () => {
      const testResultsWithTags: TestResult[] = [
        {
          id: "tr-1",
          name: "passed test",
          status: "passed",
          labels: [{ name: "tag", value: "smoke" }],
        },
        {
          id: "tr-2",
          name: "failed test",
          status: "failed",
          labels: [{ name: "tag", value: "regression" }],
        },
        {
          id: "tr-3",
          name: "another passed test",
          status: "passed",
          labels: [{ name: "tag", value: "critical" }],
        },
      ] as TestResult[];

      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue([]),
        allEnvironmentIdentities: vi.fn().mockResolvedValue([]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResultsWithTags.filter(options.filter) : testResultsWithTags;
          return trs;
        }),
        testResultsByEnvironment: vi.fn().mockResolvedValue([]),
        testResultsByEnvironmentId: vi.fn().mockResolvedValue([]),
        environmentIdByTrId: vi.fn().mockImplementation(async () => "default"),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) =>
          getTestResultsStats(testResultsWithTags, filter),
        ),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({
        filter: (tr) => tr.status === "passed",
      });

      await plugin.start(context);
      await plugin.update(context, store);

      const treeFiltersPath = "widgets/tree-filters.json";
      expect(addedFiles.has(treeFiltersPath)).toBe(true);

      const treeFiltersBuffer = addedFiles.get(treeFiltersPath);
      const treeFilters = JSON.parse(treeFiltersBuffer!.toString("utf-8")) as { tags: string[] };

      // Only tags from filtered (passed) tests: "smoke" and "critical", sorted
      expect(treeFilters.tags).toEqual(["critical", "smoke"]);
      // Tag from excluded (failed) test must not be present
      expect(treeFilters.tags).not.toContain("regression");
    });
  });

  describe("generated widget files", () => {
    it("should include outdated muted failures in pie chart statistics", async () => {
      const testResults: TestResult[] = [
        {
          id: "tr-passed",
          name: "passed test",
          status: "passed",
          labels: [],
        },
        {
          id: "tr-issue",
          name: "issue test",
          status: "failed",
          resolution: "issue",
          labels: [],
        },
        {
          id: "tr-muted",
          name: "muted test",
          status: "failed",
          resolution: "muted",
          labels: [],
        },
        {
          id: "tr-outdated-muted",
          name: "outdated muted test",
          status: "failed",
          resolution: "muted",
          resolutionExpiresAt: "2000-01-01T00:00:00Z",
          labels: [],
        },
        {
          id: "tr-accepted",
          name: "accepted test",
          status: "broken",
          resolution: "accepted",
          labels: [],
        },
      ] as unknown as TestResult[];

      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue([]),
        allEnvironmentIdentities: vi.fn().mockResolvedValue([]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironment: vi.fn().mockResolvedValue([]),
        testResultsByEnvironmentId: vi.fn().mockResolvedValue([]),
        environmentIdByTrId: vi.fn().mockResolvedValue(undefined),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({ charts: [] });

      await plugin.start(context);
      await plugin.update(context, store);

      expect(JSON.parse(addedFiles.get("widgets/statistic.json")!.toString("utf-8"))).toEqual({
        total: 5,
        passed: 1,
        failed: 3,
        broken: 1,
        resolutions: {
          issues: 1,
          muted: 2,
          accepted: 1,
        },
      });
      expect(JSON.parse(addedFiles.get("widgets/pie_chart.json")!.toString("utf-8"))).toMatchObject({
        slices: [
          expect.objectContaining({ status: "failed", count: 2 }),
          expect.objectContaining({ status: "passed", count: 1 }),
        ],
      });
    });

    it("always writes widgets/allure_environment.json (and environments.json) in multi-file mode when metadata is absent", async () => {
      const testResults: TestResult[] = [
        {
          id: "tr-1",
          name: "passed test",
          status: "passed",
          labels: [],
        },
      ] as unknown as TestResult[];

      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue(["default"]),
        allEnvironmentIdentities: vi
          .fn()
          .mockResolvedValue([{ id: "default", name: "default" } satisfies EnvironmentIdentity]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironment: vi.fn().mockResolvedValue(testResults),
        testResultsByEnvironmentId: vi.fn().mockResolvedValue(testResults),
        environmentIdByTrId: vi.fn().mockResolvedValue("default"),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue([]),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({ charts: [] });

      await plugin.start(context);
      await plugin.update(context, store);

      expect(addedFiles.has("widgets/allure_environment.json")).toBe(true);
      expect(JSON.parse(addedFiles.get("widgets/allure_environment.json")!.toString("utf-8"))).toEqual([]);

      expect(addedFiles.has("widgets/environments.json")).toBe(true);
      expect(addedFiles.get("widgets/environments.json")!.toString("utf-8")).toBeTruthy();

      expect(addedFiles.has("widgets/tree-filters.json")).toBe(true);
      expect(JSON.parse(addedFiles.get("widgets/tree-filters.json")!.toString("utf-8"))).toEqual({
        tags: [],
        categories: [],
      });
    });
  });

  describe("environment-specific outputs", () => {
    it("should derive environment-specific widgets from the store environment index without double-counting default", async () => {
      const stagingTestResult = {
        id: "tr-staging",
        name: "staging test",
        status: "failed",
        resolution: "accepted",
        environment: "staging",
        labels: [],
        parameters: [],
        links: [],
        steps: [],
        isRetry: false,
        sourceMetadata: { readerId: "system", metadata: {} },
      } as unknown as TestResult;
      const testResults = [stagingTestResult];
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue(["default", "staging"]),
        allEnvironmentIdentities: vi.fn().mockResolvedValue([
          { id: "default", name: "default" },
          { id: "staging", name: "staging" },
        ] satisfies EnvironmentIdentity[]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironmentId: vi
          .fn()
          .mockImplementation(async (environmentId: string) =>
            environmentId === "staging" ? [stagingTestResult] : [],
          ),
        environmentIdByTrId: vi.fn().mockResolvedValue("staging"),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({
        charts: [],
      });

      await plugin.start(context);
      await plugin.update(context, store);

      expect(JSON.parse(addedFiles.get("widgets/statistic.json")!.toString("utf-8"))).toEqual({
        total: 1,
        failed: 1,
        resolutions: {
          accepted: 1,
        },
      });
      expect(JSON.parse(addedFiles.get("widgets/staging/statistic.json")!.toString("utf-8"))).toEqual({
        total: 1,
        failed: 1,
        resolutions: {
          accepted: 1,
        },
      });
      expect(JSON.parse(addedFiles.get("widgets/default/statistic.json")!.toString("utf-8"))).toEqual({
        total: 0,
      });
      expect(JSON.parse(addedFiles.get("widgets/staging/nav.json")!.toString("utf-8"))).toEqual(["tr-staging"]);
      expect(JSON.parse(addedFiles.get("widgets/default/nav.json")!.toString("utf-8"))).toEqual([]);
      expect(JSON.parse(addedFiles.get("widgets/staging/search-index.json")!.toString("utf-8"))).toEqual([
        expect.objectContaining({
          id: "tr-staging",
          nodeId: "tr-staging",
          name: "staging test",
        }),
      ]);
      expect(JSON.parse(addedFiles.get("widgets/default/search-index.json")!.toString("utf-8"))).toEqual([]);
      expect(JSON.parse(addedFiles.get("widgets/resolution-categories.json")!.toString("utf-8"))).toMatchObject({
        groups: [
          expect.objectContaining({
            resolution: "accepted",
            testResults: [expect.objectContaining({ nodeId: "tr-staging" })],
          }),
        ],
      });
      expect(JSON.parse(addedFiles.get("widgets/staging/resolution-categories.json")!.toString("utf-8"))).toMatchObject(
        {
          groups: [
            expect.objectContaining({
              resolution: "accepted",
              testResults: [expect.objectContaining({ nodeId: "tr-staging" })],
            }),
          ],
        },
      );
      expect(JSON.parse(addedFiles.get("widgets/default/resolution-categories.json")!.toString("utf-8"))).toEqual({
        groups: [],
      });
    });

    it("should keep env-specific widgets separated by environment id when allEnvironments exposes one shared display name", async () => {
      const qaATestResult = {
        id: "tr-qa-a",
        name: "qa a test",
        status: "broken",
        resolution: "muted",
        environment: "QA",
        labels: [],
        parameters: [],
        links: [],
        steps: [],
        isRetry: false,
        sourceMetadata: { readerId: "system", metadata: {} },
      } as unknown as TestResult;
      const qaBTestResult = {
        id: "tr-qa-b",
        name: "qa b test",
        status: "failed",
        resolution: "issue",
        environment: "QA",
        labels: [],
        parameters: [],
        links: [],
        steps: [],
        isRetry: false,
        sourceMetadata: { readerId: "system", metadata: {} },
      } as unknown as TestResult;
      const testResults = [qaATestResult, qaBTestResult];
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue(["QA"]),
        allEnvironmentIdentities: vi.fn().mockResolvedValue([
          { id: "qa_a", name: "QA" },
          { id: "qa_b", name: "QA" },
        ] satisfies EnvironmentIdentity[]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironmentId: vi
          .fn()
          .mockImplementation(async (environmentId: string) =>
            environmentId === "qa_a" ? [qaATestResult] : environmentId === "qa_b" ? [qaBTestResult] : [],
          ),
        environmentIdByTrId: vi.fn().mockImplementation(async (trId: string) => (trId === "tr-qa-a" ? "qa_a" : "qa_b")),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({
        charts: [],
      });

      await plugin.start(context);
      await plugin.update(context, store);

      expect(JSON.parse(addedFiles.get("widgets/qa_a/nav.json")!.toString("utf-8"))).toEqual(["tr-qa-a"]);
      expect(JSON.parse(addedFiles.get("widgets/qa_b/nav.json")!.toString("utf-8"))).toEqual(["tr-qa-b"]);
      expect(JSON.parse(addedFiles.get("widgets/qa_a/search-index.json")!.toString("utf-8"))).toEqual([
        expect.objectContaining({ id: "tr-qa-a", nodeId: "tr-qa-a", name: "qa a test" }),
      ]);
      expect(JSON.parse(addedFiles.get("widgets/qa_b/search-index.json")!.toString("utf-8"))).toEqual([
        expect.objectContaining({ id: "tr-qa-b", nodeId: "tr-qa-b", name: "qa b test" }),
      ]);
      expect(JSON.parse(addedFiles.get("widgets/qa_a/statistic.json")!.toString("utf-8"))).toEqual({
        total: 1,
        broken: 1,
        resolutions: {
          muted: 1,
        },
      });
      expect(JSON.parse(addedFiles.get("widgets/qa_b/statistic.json")!.toString("utf-8"))).toEqual({
        total: 1,
        failed: 1,
        resolutions: {
          issues: 1,
        },
      });
      expect(JSON.parse(addedFiles.get("widgets/resolution-categories.json")!.toString("utf-8"))).toMatchObject({
        groups: expect.arrayContaining([
          expect.objectContaining({
            resolution: "muted",
            testResults: [expect.objectContaining({ nodeId: "tr-qa-a" })],
          }),
          expect.objectContaining({
            resolution: "issue",
            testResults: [expect.objectContaining({ nodeId: "tr-qa-b" })],
          }),
        ]),
      });
      expect(JSON.parse(addedFiles.get("widgets/qa_a/resolution-categories.json")!.toString("utf-8"))).toMatchObject({
        groups: [
          expect.objectContaining({
            resolution: "muted",
            testResults: [expect.objectContaining({ nodeId: "tr-qa-a" })],
          }),
        ],
      });
      expect(JSON.parse(addedFiles.get("widgets/qa_b/resolution-categories.json")!.toString("utf-8"))).toMatchObject({
        groups: [
          expect.objectContaining({
            resolution: "issue",
            testResults: [expect.objectContaining({ nodeId: "tr-qa-b" })],
          }),
        ],
      });
      expect(store.environmentIdByTrId).toHaveBeenCalledWith("tr-qa-a");
      expect(store.environmentIdByTrId).toHaveBeenCalledWith("tr-qa-b");
    });

    it("should write timeline entries with environment ids and display names when two ids share one display name", async () => {
      const qaATestResult = {
        id: "tr-qa-a",
        name: "qa a test",
        status: "passed",
        environment: "QA",
        labels: [
          { name: "host", value: "shared-host" },
          { name: "thread", value: "thread-1" },
        ],
        parameters: [],
        links: [],
        steps: [],
        isRetry: false,
        start: 1,
        stop: 11,
        sourceMetadata: { readerId: "system", metadata: {} },
      } as unknown as TestResult;
      const qaBTestResult = {
        id: "tr-qa-b",
        name: "qa b test",
        status: "failed",
        environment: "QA",
        labels: [
          { name: "host", value: "shared-host" },
          { name: "thread", value: "thread-1" },
        ],
        parameters: [],
        links: [],
        steps: [],
        isRetry: false,
        start: 2,
        stop: 22,
        sourceMetadata: { readerId: "system", metadata: {} },
      } as unknown as TestResult;
      const testResults = [qaATestResult, qaBTestResult];
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const store: AllureStore = {
        metadataByKey: vi.fn().mockResolvedValue(undefined),
        allEnvironments: vi.fn().mockResolvedValue(["QA"]),
        allEnvironmentIdentities: vi.fn().mockResolvedValue([
          { id: "qa_a", name: "QA" },
          { id: "qa_b", name: "QA" },
        ] satisfies EnvironmentIdentity[]),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironmentId: vi
          .fn()
          .mockImplementation(async (environmentId: string) =>
            environmentId === "qa_a" ? [qaATestResult] : environmentId === "qa_b" ? [qaBTestResult] : [],
          ),
        environmentIdByTrId: vi.fn().mockImplementation(async (trId: string) => (trId === "tr-qa-a" ? "qa_a" : "qa_b")),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      } as unknown as AllureStore;

      const context: PluginContext = {
        id: "Awesome",
        publish: true,
        state: {} as PluginContext["state"],
        allureVersion: "3.0.0",
        reportUuid: "report-uuid",
        reportName: "Test report",
        reportFiles,
        output: "/tmp/out",
      };

      const plugin = new AwesomePlugin({
        charts: [],
      });

      await plugin.start(context);
      await plugin.update(context, store);

      expect(JSON.parse(addedFiles.get("widgets/timeline.json")!.toString("utf-8"))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "tr-qa-a",
            environment: "qa_a",
            environmentName: "QA",
          }),
          expect.objectContaining({
            id: "tr-qa-b",
            environment: "qa_b",
            environmentName: "QA",
          }),
        ]),
      );
    });
  });

  describe("report assets", () => {
    const environmentIdOf = (tr: TestResult) => tr.environment ?? "default";

    const makeSingleFileStore = (
      testResults: TestResult[],
      metadata: Record<string, unknown> = {},
      retries: ReadonlyMap<string, TestResult[]> = new Map(),
    ): AllureStore =>
      ({
        metadataByKey: vi.fn(async (key: string) => metadata[key]),
        allEnvironments: vi.fn(async () => [...new Set(testResults.map(environmentIdOf))]),
        allEnvironmentIdentities: vi.fn(
          async () =>
            [...new Set(testResults.map(environmentIdOf))].map((id) => ({
              id,
              name: id,
            })) satisfies EnvironmentIdentity[],
        ),
        allAttachments: vi.fn().mockResolvedValue([]),
        allTestResults: vi.fn(async (options?: { includeRetries?: boolean; filter?: (tr: TestResult) => boolean }) => {
          const trs = options?.filter ? testResults.filter(options.filter) : testResults;
          return trs;
        }),
        testResultsByEnvironmentId: vi.fn(async (envId: string) =>
          testResults.filter((tr) => environmentIdOf(tr) === envId),
        ),
        environmentIdByTrId: vi.fn(async (trId: string) => {
          const tr = testResults.find(({ id }) => id === trId);

          return tr ? environmentIdOf(tr) : undefined;
        }),
        testsStatistic: vi.fn(async (filter: (tr: TestResult) => boolean) => getTestResultsStats(testResults, filter)),
        allTestEnvGroups: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allGlobalAttachmentsByEnv: vi.fn().mockResolvedValue({}),
        globalExitCode: vi.fn().mockResolvedValue(undefined),
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalErrorsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResults: vi.fn().mockResolvedValue([]),
        qualityGateResultsByEnv: vi.fn().mockResolvedValue({}),
        qualityGateResultsByEnvironmentId: vi.fn().mockResolvedValue({}),
        fixturesByTrId: vi.fn().mockResolvedValue([]),
        historyByTrId: vi.fn().mockResolvedValue([]),
        retriesByTrId: vi.fn().mockResolvedValue([]),
        attachmentsByTrId: vi.fn().mockResolvedValue([]),
        relatedByTestResultIds: createRelatedByTestResultIdsMock(retries),
        allVariables: vi.fn().mockResolvedValue([]),
        envVariables: vi.fn().mockResolvedValue([]),
        envVariablesByEnvironmentId: vi.fn().mockResolvedValue([]),
        allMetrics: vi.fn().mockResolvedValue([]),
        allHistoryDataPoints: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironment: vi.fn().mockResolvedValue([]),
        allHistoryDataPointsByEnvironmentId: vi.fn().mockResolvedValue([]),
        allNewTestResults: vi.fn().mockResolvedValue([]),
        resolutionIssueByTestResultId: vi.fn().mockResolvedValue(undefined),
        attachmentContentById: vi.fn().mockResolvedValue(undefined),
      }) as unknown as AllureStore;

    const makeSingleFileContext = (reportFiles: ReportFiles): PluginContext => ({
      id: "Awesome",
      publish: true,
      state: {} as PluginContext["state"],
      allureVersion: "3.0.0",
      reportUuid: "report-uuid",
      reportName: "Test report",
      reportFiles,
      output: "/tmp/out",
    });

    it.each([false, true])("writes compact environment groups (singleFile=%s)", async (singleFile) => {
      const group: TestEnvGroup = {
        id: "login",
        testResultsByEnv: { staging: "tr-staging" },
      };
      const store: AllureStore = {
        ...makeSingleFileStore([]),
        allTestEnvGroups: vi.fn().mockResolvedValue([group]),
      };
      const files = new Map<string, Buffer>();
      const context = makeSingleFileContext({
        addFile: vi.fn(async (path: string, data: Buffer) => {
          files.set(path, data);
          return path;
        }),
      });
      const plugin = new AwesomePlugin({ charts: [], singleFile });

      await plugin.start(context);
      await plugin.done(context, store);

      const path = "data/test-env-groups/login.json";
      const data = singleFile
        ? decodeEmbeddedJson(extractEmbeddedData(files.get("index.html")!.toString("utf8"))[path])
        : JSON.parse(files.get(path)!.toString("utf8"));

      expect(data).toEqual({ testResultsByEnv: group.testResultsByEnv });
    });

    /** Extract the allureReportData entries embedded in index.html. */
    const extractEmbeddedData = (html: string): Record<string, string> => {
      const data: Record<string, string> = {};
      const pattern = /d\(("(?:[^"\\]|\\.)*"),("(?:[^"\\]|\\.)*")\)/g;
      let match: RegExpExecArray | null;

      while ((match = pattern.exec(html)) !== null) {
        data[JSON.parse(match[1]) as string] = JSON.parse(match[2]) as string;
      }

      return data;
    };

    const decodeEmbeddedJson = (value: string) => {
      const compressed = value.startsWith(gzipReportDataPrefix);
      const bytes = Buffer.from(compressed ? value.slice(gzipReportDataPrefix.length) : value, "base64");
      return JSON.parse((compressed ? gunzipSync(bytes) : bytes).toString("utf8"));
    };

    const extractReportOptions = (html: string) => {
      const match = html.match(/<script id="allure-report-options" type="application\/json">([^<]+)<\/script>/);

      expect(match, "index.html must include report options").not.toBeNull();

      return JSON.parse(match![1]);
    };

    const defaultResult: TestResult = {
      id: "first",
      name: "login",
      status: "passed",
      environment: "default",
      start: 1,
      stop: 2,
      testCaseHash: "login",
      parametersHash: "params",
      environmentHash: null,
      retryHash: "login.params",
      isRetry: false,
      flaky: false,
      muted: false,
      known: false,
      labels: [],
      parameters: [],
      links: [],
      steps: [],
      sourceMetadata: { readerId: "system", metadata: {} },
    };

    it.each([
      { scenario: "static directory", realTime: false, omit: true },
      { scenario: "static single file", singleFile: true, realTime: false, omit: true },
      {
        scenario: "named result without a start time",
        realTime: false,
        results: [
          defaultResult,
          { ...defaultResult, id: "second", environment: "staging", start: undefined, stop: undefined },
        ],
      },
      {
        scenario: "single named environment",
        realTime: false,
        results: [{ ...defaultResult, environment: "staging" }],
      },
      { scenario: "unspecified environment", realTime: false, results: [{ ...defaultResult, environment: undefined }] },
      { scenario: "filtered report", filter: () => true, realTime: false },
      { scenario: "context without realTime" },
      { scenario: "live report", realTime: true },
      { scenario: "report after an update", update: true, realTime: false },
      { scenario: "empty report", results: [], realTime: false },
    ])(
      "selects environment groups for a $scenario",
      async ({ singleFile, results = [defaultResult], filter, realTime, update, omit }) => {
        const store = makeSingleFileStore(results);
        let html = "";
        const context = {
          ...makeSingleFileContext({
            addFile: async (name, data) => {
              if (name === "index.html") {
                html = data.toString("utf8");
              }
              return name;
            },
          }),
          ...(realTime !== undefined && { realTime }),
        };
        const plugin = new AwesomePlugin({ singleFile, filter, charts: [] });

        await plugin.start(context);
        if (update) {
          await plugin.update(context, store);
          expect(store.allTestEnvGroups).toHaveBeenCalledOnce();
          vi.mocked(store.allTestEnvGroups).mockClear();
        }
        await plugin.done(context, store);

        expect(store.allTestEnvGroups).toHaveBeenCalledTimes(omit ? 0 : 1);
        expect(extractReportOptions(html).hasEnvGroups).toBe(omit ? false : undefined);
      },
    );

    it.each([
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ])(
      "selects a final snapshot but retains live/update scripts and resets on start (realTime=%s, singleFile=%s)",
      async (realTime, singleFile) => {
        const files = new Map<string, Buffer>();
        const reportFiles: ReportFiles = {
          addFile: async (name, data) => {
            files.set(name, data);
            return name;
          },
        };
        const context = { ...makeSingleFileContext(reportFiles), realTime };
        const store = makeSingleFileStore([]);
        const plugin = new AwesomePlugin({ singleFile, charts: [] });
        const assets = await readReportStaticAssets(new URL("../dist/static/report.tar", import.meta.url));
        const scripts = () =>
          !singleFile
            ? [...files.keys()].filter((name) => name.endsWith(".js")).sort()
            : Object.keys(
                JSON.parse(
                  files
                    .get("index.html")!
                    .toString()
                    .match(/<script id="allure-single-file-assets" type="application\/json">([^<]+)<\/script>/)![1],
                ),
              ).sort();
        const allScripts = [...assets.files.keys()].filter((name) => name.endsWith(".js")).sort();
        const baseScripts = assets.featureAssets!.base.filter((name) => name.endsWith(".js")).sort();
        await plugin.start(context);
        await plugin.done(context, store);
        expect(scripts()).toEqual(realTime ? allScripts : baseScripts);
        expect(files.has("widgets/live.json")).toBe(realTime && !singleFile);

        await plugin.update(context, store);
        expect(scripts()).toEqual(allScripts);
        expect(files.has("widgets/live.json")).toBe(!singleFile);
        if (singleFile) {
          expect(Object.keys(extractEmbeddedData(files.get("index.html")!.toString()))).not.toContain(
            "widgets/live.json",
          );
        }
        await plugin.done(context, store);
        expect(scripts()).toEqual(allScripts);
        files.clear();
        await plugin.start({ ...context, realTime: false });
        await plugin.done({ ...context, realTime: false }, store);
        expect(scripts()).toEqual(baseScripts);
        expect(files.has("widgets/live.json")).toBe(false);
      },
    );

    it("reads the CI branch once for the live widget and HTML of the same update", async () => {
      const files = new Map<string, Buffer>();
      const context = makeSingleFileContext({
        addFile: async (name, data) => {
          files.set(name, data);
          return name;
        },
      });
      const readBranch = vi.fn(() => "feature");
      const git = { commit: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", branch: "feature" };
      const plugin = new AwesomePlugin({ charts: [] });

      context.ci = {
        get sourceBranch() {
          return readBranch();
        },
      } as PluginContext["ci"];
      vi.mocked(collectGitHead).mockReturnValueOnce(git);
      await plugin.start(context);
      await plugin.update(context, makeSingleFileStore([]));

      const info = JSON.parse(files.get("widgets/live.json")!.toString());
      const options = extractReportOptions(files.get("index.html")!.toString());

      expect(readBranch).toHaveBeenCalledTimes(1);
      expect(info).toMatchObject({
        reportUuid: context.reportUuid,
        createdAt: options.createdAt,
        sections: options.sections,
        ci: { sourceBranch: "feature" },
        git,
      });
      expect(options).toMatchObject(info);
    });

    it("keeps configured chart renderers when only the charts section is hidden", async () => {
      const files = new Set<string>();
      const writer: ReportFiles = {
        addFile: async (name) => {
          files.add(name);
          return name;
        },
      };
      const plugin = new AwesomePlugin({ sections: ["timeline"] });
      const context = makeSingleFileContext(writer);
      await plugin.start(context);
      await plugin.done(context, makeSingleFileStore([]));
      for (const renderer of ["pie", "bar", "treemap", "heatmap", "funnel"]) {
        expect(
          [...files].some((file) => file.startsWith(`chart-${renderer}-`)),
          renderer,
        ).toBe(true);
      }
    });

    it("should copy only base assets to a directory without charts or attachments", async () => {
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const testResults = [
        { id: "tr-1", name: "passed test", status: "passed", environment: "default", labels: [] },
      ] as unknown as TestResult[];
      const plugin = new AwesomePlugin({ charts: [] });
      const staticAssets = await readReportStaticAssets(new URL("../dist/static/report.tar", import.meta.url));

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore(testResults));

      expect([...addedFiles.keys()].filter((name) => staticAssets.files.has(name)).sort()).toEqual(
        [...staticAssets.featureAssets!.base].sort(),
      );
      for (const fileName of staticAssets.featureAssets!.base) {
        expect(addedFiles.has(fileName), `"${fileName}" must be copied to the report`).toBe(true);
      }
    });

    it("should retain all scripts in live reports and embed widget files with posix keys", async () => {
      const testResults: TestResult[] = [
        {
          id: "tr-1",
          name: "passed test",
          status: "passed",
          environment: "default",
          labels: [{ name: "tag", value: "smoke" }],
        },
      ] as TestResult[];

      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };

      const plugin = new AwesomePlugin({ singleFile: true });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.update(makeSingleFileContext(reportFiles), makeSingleFileStore(testResults));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore(testResults));

      const indexHtml = addedFiles.get("index.html")?.toString("utf-8") ?? "";

      expect(indexHtml, "index.html must be generated").not.toBe("");
      expect(indexHtml).not.toContain("data:text/javascript;base64,");
      expect(indexHtml).toContain('id="allure-single-file-assets"');
      expect(indexHtml).toContain('new DecompressionStream("gzip")');

      const staticAssets = await readReportStaticAssets(new URL("../dist/static/report.tar", import.meta.url));
      const scriptsMatch = indexHtml.match(
        /<script id="allure-single-file-assets" type="application\/json">([^<]+)<\/script>/,
      );
      const embeddedScripts = JSON.parse(scriptsMatch?.[1] ?? "{}") as Record<string, string>;

      for (const [fileName, content] of staticAssets.files) {
        if (fileName.endsWith(".js")) {
          expect(
            gunzipSync(Buffer.from(embeddedScripts[fileName], "base64")).equals(content),
            `embedded script "${fileName}" must decompress to its original content`,
          ).toBe(true);
        }
      }

      const embeddedData = extractEmbeddedData(indexHtml);

      // All keys must use normalized report paths and POSIX separators.
      for (const key of Object.keys(embeddedData)) {
        expect(key).toMatch(/^(widgets|data)\//);
        expect(key).not.toContain("\\");
        expect(key).not.toMatch(/^(widgets|data)[^/]/);
      }

      // Required widget files must be present
      const requiredKeys = [
        "widgets/nav.json",
        "widgets/search-index.json",
        "widgets/default/tree.json",
        "widgets/default/nav.json",
        "widgets/default/search-index.json",
        "widgets/environments.json",
        "widgets/allure_environment.json",
        "widgets/statistic.json",
        "widgets/globals.json",
      ];

      for (const key of requiredKeys) {
        expect(Object.keys(embeddedData), `"${key}" must be embedded`).toContain(key);
      }

      // Every value must decode to valid JSON
      for (const [key, value] of Object.entries(embeddedData)) {
        expect(() => decodeEmbeddedJson(value), `"${key}" value must be valid JSON`).not.toThrow();
      }

      // widgets/environments.json must include the default environment identity
      const envs = decodeEmbeddedJson(embeddedData["widgets/environments.json"]) as EnvironmentIdentity[];

      expect(envs).toContainEqual({ id: "default", name: "default" });

      const envMeta = decodeEmbeddedJson(embeddedData["widgets/allure_environment.json"]);

      expect(envMeta).toEqual([]);

      const treeFilters = decodeEmbeddedJson(embeddedData["widgets/tree-filters.json"]) as {
        tags: string[];
        categories: string[];
      };

      expect(treeFilters.tags).toEqual(["smoke"]);
      expect(Array.isArray(treeFilters.categories)).toBe(true);

      // data test results file for the test must be present
      expect(Object.keys(embeddedData).some((k) => k.startsWith("data/test-results/"))).toBe(true);
    });

    it("should expose metrics section only when current metrics exist", async () => {
      const testResults = [
        { id: "tr-1", name: "passed test", status: "passed", environment: "default", labels: [] },
      ] as unknown as TestResult[];
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ sections: ["metrics"], singleFile: true });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore(testResults));

      const indexHtml = addedFiles.get("index.html")?.toString("utf-8") ?? "";
      const reportOptions = extractReportOptions(indexHtml);
      const embeddedData = extractEmbeddedData(indexHtml);

      expect(reportOptions.sections).not.toContain("metrics");
      expect(embeddedData["widgets/metrics.json"]).toBeUndefined();

      const metricsStore = {
        ...makeSingleFileStore(testResults),
        allMetrics: vi.fn().mockResolvedValue([
          {
            id: "metric-1",
            key: "sandbox.report.awesome",
            value: 120,
            start: 0,
            stop: 120,
          },
        ]),
      } as unknown as AllureStore;

      addedFiles.clear();
      await plugin.done(makeSingleFileContext(reportFiles), metricsStore);

      const metricsIndexHtml = addedFiles.get("index.html")?.toString("utf-8") ?? "";
      const metricsReportOptions = extractReportOptions(metricsIndexHtml);
      const metricsEmbeddedData = extractEmbeddedData(metricsIndexHtml);

      expect(metricsReportOptions.sections).toContain("metrics");
      expect(metricsEmbeddedData["widgets/metrics.json"]).toBeDefined();
    });

    it("should include launch timing and allure2 executor metadata in report options", async () => {
      const testResults: TestResult[] = [
        {
          id: "tr-1",
          name: "passed test",
          status: "passed",
          environment: "default",
          start: 1000,
          stop: 2000,
          labels: [],
        },
        {
          id: "tr-retry",
          name: "failed retry",
          status: "failed",
          environment: "default",
          isRetry: true,
          start: 500,
          stop: 2500,
          labels: [],
        },
      ] as unknown as TestResult[];
      const executor = {
        name: "TeamCity",
        type: "teamcity",
        buildName: "Wrike #123",
        buildUrl: "https://teamcity.example/build/123",
        reportUrl: "https://teamcity.example/report/123",
      };
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ singleFile: true });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(
        makeSingleFileContext(reportFiles),
        makeSingleFileStore(testResults, { allure2_executor: executor }),
      );

      const indexHtml = addedFiles.get("index.html")?.toString("utf-8") ?? "";
      const reportOptions = extractReportOptions(indexHtml);

      expect(reportOptions.runSummary).toEqual({
        start: 500,
        stop: 2500,
        duration: 2000,
      });
      expect(reportOptions.executor).toEqual(executor);
    });

    it("should include the branch and the commit of the git repository in the report options", async () => {
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ singleFile: true });

      vi.mocked(collectGitHead).mockReturnValue({ commit: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", branch: "main" });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore([]));

      const reportOptions = extractReportOptions(addedFiles.get("index.html")?.toString("utf-8") ?? "");

      expect(reportOptions.git).toEqual({ commit: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", branch: "main" });
    });

    it("should not include git info in the report options when the report is not generated in a git repository", async () => {
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ singleFile: true });

      vi.mocked(collectGitHead).mockReturnValue(undefined);

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore([]));

      const reportOptions = extractReportOptions(addedFiles.get("index.html")?.toString("utf-8") ?? "");

      expect(reportOptions).not.toHaveProperty("git");
    });

    it("should include a separate launch interval for every environment", async () => {
      const testResults: TestResult[] = [
        {
          id: "tr-staging",
          name: "staging test",
          status: "passed",
          environment: "staging",
          start: 1000,
          stop: 3000,
          labels: [],
        },
        {
          id: "tr-staging-retry",
          name: "staging test",
          status: "failed",
          environment: "staging",
          isRetry: true,
          start: 500,
          stop: 900,
          labels: [],
        },
        {
          id: "tr-prototype",
          name: "test with a special environment ID",
          status: "passed",
          environment: "__proto__",
          start: 4000,
          stop: 4500,
          labels: [],
        },
        {
          id: "tr-prod",
          name: "prod test",
          status: "passed",
          environment: "prod",
          start: 10_000,
          stop: 12_500,
          labels: [],
        },
      ] as unknown as TestResult[];
      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ singleFile: true });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), makeSingleFileStore(testResults));

      const reportOptions = extractReportOptions(addedFiles.get("index.html")?.toString("utf-8") ?? "");

      // The report-wide summary still spans everything, the per-environment ones must not.
      expect(reportOptions.runSummary).toEqual({ start: 500, stop: 12_500, duration: 12_000 });
      expect(reportOptions.runSummaryByEnv).toEqual({
        staging: { start: 500, stop: 3000, duration: 2500 },
        ["__proto__"]: { start: 4000, stop: 4500, duration: 500 },
        prod: { start: 10_000, stop: 12_500, duration: 2500 },
      });
    });

    it("should emit retry status change flags and environment-specific counters", async () => {
      const changed = {
        id: "tr-changed",
        name: "changed",
        status: "passed",
        environment: "staging",
        isRetry: false,
        labels: [],
      } as unknown as TestResult;
      const changedRetry = {
        id: "retry-changed",
        name: "changed",
        status: "failed",
        environment: "staging",
        isRetry: true,
        labels: [],
      } as unknown as TestResult;
      const unchanged = {
        id: "tr-unchanged",
        name: "unchanged",
        status: "failed",
        environment: "prod",
        isRetry: false,
        labels: [],
      } as unknown as TestResult;
      const unchangedRetry = {
        id: "retry-unchanged",
        name: "unchanged",
        status: "failed",
        environment: "prod",
        isRetry: true,
        labels: [],
      } as unknown as TestResult;
      const retries = new Map<string, TestResult[]>([
        [changed.id, [changedRetry]],
        [unchanged.id, [unchangedRetry]],
      ]);
      const testResults = [changed, changedRetry, unchanged, unchangedRetry];
      const store = makeSingleFileStore(testResults, {}, retries);

      store.testsStatistic = vi.fn().mockResolvedValue({
        total: 2,
        passed: 1,
        failed: 1,
        retries: 2,
        retriesStatusChange: 1,
      });

      const addedFiles = new Map<string, Buffer>();
      const reportFiles: ReportFiles = {
        addFile: vi.fn(async (path: string, data: Buffer) => {
          addedFiles.set(path, data);
          return path;
        }),
      };
      const plugin = new AwesomePlugin({ singleFile: true, charts: [] });

      await plugin.start(makeSingleFileContext(reportFiles));
      await plugin.done(makeSingleFileContext(reportFiles), store);

      const embeddedData = extractEmbeddedData(addedFiles.get("index.html")?.toString("utf-8") ?? "");
      const decode = (path: string) => decodeEmbeddedJson(embeddedData[path]);

      expect(decode("widgets/statistic.json")).toMatchObject({ retries: 2, retriesStatusChange: 1 });
      expect(decode("widgets/staging/statistic.json")).toMatchObject({
        total: 1,
        passed: 1,
        retries: 1,
        retriesStatusChange: 1,
      });
      expect(decode("widgets/prod/statistic.json")).toMatchObject({ total: 1, failed: 1, retries: 1 });
      expect(decode("widgets/prod/statistic.json").retriesStatusChange).toBeUndefined();
      expect(decode("data/test-results/tr-changed.json")).toMatchObject({
        retry: true,
        retriesCount: 1,
        retriesStatusChange: true,
      });
      expect(decode("data/test-results/tr-unchanged.json")).toMatchObject({
        retry: true,
        retriesCount: 1,
        retriesStatusChange: false,
      });
    });
  });
});
