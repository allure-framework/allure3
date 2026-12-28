import {
  ChartType,
  type DurationDynamicsChartData,
  type DurationsChartData,
  type StabilityDistributionChartData,
  type StatusAgePyramidChartData,
  type TrSeveritiesChartData,
} from "@allurereport/charts-api";
import {
  DEFAULT_ENVIRONMENT,
  type HistoryDataPoint,
  type Statistic,
  type TestResult,
  fallbackTestCaseIdLabelName,
} from "@allurereport/core-api";
import * as coreApi from "@allurereport/core-api";
import { type AllureStore, md5 } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { generateCharts } from "../../src/charts/generators.js";

beforeEach(async () => {
  await epic("coverage");
  await feature("charts");
  await story("generators");
  await label("coverage", "charts");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const baseTestResult: Pick<
  TestResult,
  | "id"
  | "name"
  | "flaky"
  | "muted"
  | "known"
  | "isRetry"
  | "labels"
  | "parameters"
  | "links"
  | "steps"
  | "sourceMetadata"
  | "testCaseHash"
  | "parametersHash"
  | "environmentHash"
  | "retryHash"
> = {
  id: "tr-1",
  testCaseHash: null,
  parametersHash: "",
  environmentHash: null,
  retryHash: null,
  name: "Test",
  flaky: false,
  muted: false,
  known: false,
  isRetry: false,
  labels: [],
  parameters: [],
  links: [],
  steps: [],
  sourceMetadata: { readerId: "", metadata: {} },
};

const createTestResult = (overrides: Partial<TestResult> & { status: TestResult["status"] }): TestResult => {
  const { status, ...rest } = overrides;

  return {
    ...baseTestResult,
    status,
    ...rest,
  };
};

const createStore = (params: {
  environments?: string[];
  testResults: TestResult[];
  allTestResults?: TestResult[];
  historyDataPoints: HistoryDataPoint[];
  testResultsByEnvironment?: Record<string, TestResult[]>;
  allTestResultsByEnvironment?: Record<string, TestResult[]>;
  historyDataPointsByEnvironment?: Record<string, HistoryDataPoint[]>;
  statistic?: Statistic;
  retriesByTestResultId?: Record<string, TestResult[]>;
}): AllureStore => {
  const {
    environments,
    testResults,
    allTestResults,
    historyDataPoints,
    testResultsByEnvironment,
    allTestResultsByEnvironment,
    historyDataPointsByEnvironment,
    statistic,
  } = params;
  const environmentIdentities = (environments ?? [DEFAULT_ENVIRONMENT]).map((environment) => ({
    id: environment,
    name: environment,
  }));

  return {
    allEnvironments: async () => environments ?? [DEFAULT_ENVIRONMENT],
    allEnvironmentIdentities: async () => environmentIdentities,
    allTestResults: async (options?: { includeRetries?: boolean }) =>
      options?.includeRetries ? (allTestResults ?? testResults) : testResults,
    testResultsByEnvironment: async (env: string, options?: { includeRetries?: boolean }) =>
      options?.includeRetries
        ? (allTestResultsByEnvironment?.[env] ?? testResultsByEnvironment?.[env] ?? [])
        : (testResultsByEnvironment?.[env] ?? []),
    testResultsByEnvironmentId: async (envId: string, options?: { includeRetries?: boolean }) =>
      options?.includeRetries
        ? (allTestResultsByEnvironment?.[envId] ?? testResultsByEnvironment?.[envId] ?? [])
        : (testResultsByEnvironment?.[envId] ?? []),
    allHistoryDataPoints: async () => historyDataPoints,
    allHistoryDataPointsByEnvironment: async (env: string) => historyDataPointsByEnvironment?.[env] ?? [],
    allHistoryDataPointsByEnvironmentId: async (envId: string) => historyDataPointsByEnvironment?.[envId] ?? [],
    testsStatistic: async () => statistic ?? { total: testResults.length, failed: testResults.length },
    retriesByTrId: async (id: string) => params.retriesByTestResultId?.[id] ?? [],
  } as unknown as AllureStore;
};

describe("generateCharts", () => {
  it("supplies current attempts to the stability classifier", async () => {
    const classifier = vi.spyOn(coreApi, "getTestFlakiness");
    const current = createTestResult({
      status: "passed",
      retryHash: "test",
      labels: [{ name: "feature", value: "Recovery" }],
    });
    const retry = { ...current, id: "retry", status: "failed" as const, isRetry: true };
    const store = createStore({
      testResults: [current],
      retriesByTestResultId: { [current.id]: [retry] },
      historyDataPoints: [
        {
          uuid: "run",
          name: "previous",
          timestamp: 1,
          knownTestCaseIds: [],
          metrics: {},
          url: "",
          testResults: { test: { id: "previous", name: "Test", status: "passed", url: "" } },
        },
      ],
    });

    const charts = await generateCharts([{ type: ChartType.StabilityDistribution }], store, "Report", () => "chart");

    expect(classifier).toHaveBeenCalledWith(
      expect.objectContaining({
        id: current.id,
        retries: [expect.objectContaining({ id: retry.id, status: "failed" })],
      }),
      [expect.objectContaining({ id: "previous" })],
      expect.objectContaining({ historyDepth: undefined }),
    );
    expect((charts.general.chart as StabilityDistributionChartData).data[0].stabilityRate).toBe(100);
    expect(current.retries).toBeUndefined();
  });
  it("loads current retries for retry failure-rate stability charts", async () => {
    const current = createTestResult({
      status: "passed",
      retryHash: "retry-failure-rate-test",
      labels: [{ name: "feature", value: "Recovery" }],
    });
    const retry = { ...current, id: "retry", status: "failed" as const, isRetry: true };
    const store = createStore({
      testResults: [current],
      retriesByTestResultId: { [current.id]: [retry] },
      historyDataPoints: [
        {
          uuid: "run",
          name: "previous",
          timestamp: 1,
          knownTestCaseIds: [],
          metrics: {},
          url: "",
          testResults: {
            "retry-failure-rate-test": { id: "previous", name: "Test", status: "passed", retries: ["failed"], url: "" },
          },
        },
      ],
    });

    const charts = await generateCharts(
      [{ type: ChartType.StabilityDistribution, algorithm: "retry-failure-rate" }],
      store,
      "Report",
      () => "retry-failure-rate-chart",
    );

    expect((charts.general["retry-failure-rate-chart"] as StabilityDistributionChartData).data[0].stabilityRate).toBe(
      0,
    );
    expect(current.retries).toBeUndefined();
  });
  it("should ignore fallback identity without a cross-report catalog", async () => {
    const fallbackTestCaseId = md5("legacy-test-case-id");
    const fallbackRetryHash = `${fallbackTestCaseId}.${md5("")}`;
    const currentRetryHash = "new-history-id";
    const store = createStore({
      historyDataPoints: [
        {
          url: "",
          uuid: "run-1",
          name: "run-1",
          timestamp: 1_700_000_000_000,
          knownTestCaseIds: [],
          metrics: {},
          testResults: {
            [fallbackRetryHash]: {
              url: "",
              id: "legacy-result-id",
              retryHash: fallbackRetryHash,
              name: "legacy test name",
              status: "failed",
            },
          },
        },
      ],
      testResults: [
        createTestResult({
          id: "tr-current",
          name: "migrated test",
          status: "failed",
          retryHash: currentRetryHash,
          stop: 1_700_000_001_000,
          labels: [{ name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId }],
        }),
      ],
    });

    const charts = await generateCharts(
      [{ type: ChartType.StatusAgePyramid }],
      store,
      "Sample report",
      () => "chart-1",
    );
    const chart = charts.general["chart-1"] as StatusAgePyramidChartData;
    const historyPoint = chart.data.find(({ id }) => id === "run-1");
    const currentPoint = chart.data.find(({ id }) => id === "current");

    expect(historyPoint).toBeDefined();
    expect(currentPoint).toBeDefined();
    expect(historyPoint?.failed).toBe(0);
    expect(currentPoint?.failed).toBe(1);
  });

  it("should not map ambiguous fallback aliases to current history ids", async () => {
    const fallbackTestCaseId = md5("legacy-test-case-id");
    const fallbackRetryHash = `${fallbackTestCaseId}.${md5("")}`;
    const store = createStore({
      historyDataPoints: [
        {
          url: "",
          uuid: "run-1",
          name: "run-1",
          timestamp: 1_700_000_000_000,
          knownTestCaseIds: [],
          metrics: {},
          testResults: {
            [fallbackRetryHash]: {
              url: "",
              id: "legacy-result-id",
              retryHash: fallbackRetryHash,
              name: "legacy test name",
              status: "failed",
            },
          },
        },
      ],
      testResults: [
        createTestResult({
          id: "tr-current-1",
          name: "migrated test #1",
          status: "failed",
          retryHash: "new-history-id-1",
          stop: 1_700_000_001_000,
          labels: [{ name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId }],
        }),
        createTestResult({
          id: "tr-current-2",
          name: "migrated test #2",
          status: "failed",
          retryHash: "new-history-id-2",
          stop: 1_700_000_002_000,
          labels: [{ name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId }],
        }),
      ],
    });

    const charts = await generateCharts(
      [{ type: ChartType.StatusAgePyramid }],
      store,
      "Sample report",
      () => "chart-1",
    );
    const chart = charts.general["chart-1"] as StatusAgePyramidChartData;
    const historyPoint = chart.data.find(({ id }) => id === "run-1");
    const currentPoint = chart.data.find(({ id }) => id === "current");

    expect(historyPoint).toBeDefined();
    expect(currentPoint).toBeDefined();
    expect(historyPoint?.failed).toBe(0);
    expect(currentPoint?.failed).toBe(2);
  });

  it("should use environment-specific history data for environment charts", async () => {
    const chromeRetryHash = "chrome-history-id";
    const firefoxRetryHash = "firefox-history-id";
    const chromeTestResult = createTestResult({
      id: "chrome-tr",
      name: "chrome test",
      status: "failed",
      retryHash: chromeRetryHash,
      environment: "chrome",
      stop: 1_700_000_001_000,
    });
    const firefoxTestResult = createTestResult({
      id: "firefox-tr",
      name: "firefox test",
      status: "failed",
      retryHash: firefoxRetryHash,
      environment: "firefox",
      stop: 1_700_000_002_000,
    });
    const store = createStore({
      environments: ["chrome", "firefox"],
      testResults: [chromeTestResult, firefoxTestResult],
      testResultsByEnvironment: {
        chrome: [chromeTestResult],
        firefox: [firefoxTestResult],
      },
      historyDataPoints: [
        {
          url: "",
          uuid: "chrome-run",
          name: "chrome-run",
          timestamp: 1_700_000_000_000,
          knownTestCaseIds: [],
          metrics: {},
          testResults: {
            [chromeRetryHash]: {
              url: "",
              id: "chrome-history-result",
              retryHash: chromeRetryHash,
              name: "chrome test",
              status: "failed",
            },
          },
        },
        {
          url: "",
          uuid: "firefox-run",
          name: "firefox-run",
          timestamp: 1_700_000_000_100,
          knownTestCaseIds: [],
          metrics: {},
          testResults: {
            [firefoxRetryHash]: {
              url: "",
              id: "firefox-history-result",
              retryHash: firefoxRetryHash,
              name: "firefox test",
              status: "failed",
            },
          },
        },
      ],
      historyDataPointsByEnvironment: {
        chrome: [
          {
            url: "",
            uuid: "chrome-run",
            name: "chrome-run",
            timestamp: 1_700_000_000_000,
            knownTestCaseIds: [],
            metrics: {},
            testResults: {
              [chromeRetryHash]: {
                url: "",
                id: "chrome-history-result",
                retryHash: chromeRetryHash,
                name: "chrome test",
                status: "failed",
              },
            },
          },
        ],
        firefox: [
          {
            url: "",
            uuid: "firefox-run",
            name: "firefox-run",
            timestamp: 1_700_000_000_100,
            knownTestCaseIds: [],
            metrics: {},
            testResults: {
              [firefoxRetryHash]: {
                url: "",
                id: "firefox-history-result",
                retryHash: firefoxRetryHash,
                name: "firefox test",
                status: "failed",
              },
            },
          },
        ],
      },
    });

    const charts = await generateCharts(
      [{ type: ChartType.StatusAgePyramid }],
      store,
      "Sample report",
      () => "chart-1",
    );
    const chromeChart = charts.byEnv.chrome["chart-1"] as StatusAgePyramidChartData;

    expect(chromeChart.data.map(({ id }) => id)).toEqual(["chrome-run", "current"]);
    expect(chromeChart.data.find(({ id }) => id === "chrome-run")?.failed).toBe(1);
  });

  describe("duration histogram", () => {
    const histogram = async (inputs: Partial<TestResult>[], groupBy: "none" | "layer" = "none") => {
      const store = createStore({
        testResults: inputs.map((input, i) => createTestResult({ id: String(i), status: "passed", ...input })),
        historyDataPoints: [],
      });
      const charts = await generateCharts(
        [{ type: ChartType.Durations, groupBy }],
        store,
        "Sample report",
        () => "chart",
      );
      const chart = charts.general.chart as DurationsChartData;
      const [key] = Object.keys(chart.keys);

      return { chart, key };
    };

    it("counts fractional durations between whole milliseconds", async () => {
      const { chart, key } = await histogram([
        { start: 1000, stop: 1001 },
        { start: 1000, stop: 1001.5 },
      ]);

      expect(chart.data).toEqual([{ from: 1, to: 1.5, [key]: 2 }]);
    });

    it("keeps the exact decimal bounds of single-value buckets", async () => {
      const { chart, key } = await histogram([
        { start: 0, stop: 0.1 },
        { start: 0, stop: 1.1 },
      ]);

      expect(chart.data).toEqual([
        { from: 0.1, to: 0.1, [key]: 1 },
        { from: 1.1, to: 1.1, [key]: 1 },
      ]);
    });

    it("counts a duration on a decimal boundary in the bucket starting there", async () => {
      const { chart, key } = await histogram([{ duration: 0.1 }, { duration: 4.1 }, { duration: 5 }]);

      expect(chart.data).toEqual([
        { from: 0.1, to: 1.1, [key]: 1 },
        { from: 4.1, to: 5, [key]: 2 },
      ]);
    });

    it("uses only labeled tests for the range and counts by layer", async () => {
      const labels = [{ name: "layer", value: "api" }];
      const { chart, key } = await histogram(
        [{ labels, duration: 11 }, { duration: 100 }, { labels, duration: 1 }, { labels, duration: 3 }],
        "layer",
      );

      expect(chart.keys).toEqual({ [key]: "api" });
      expect(chart.data).toEqual([
        { from: 1, to: 3, [key]: 2 },
        { from: 10, to: 11, [key]: 1 },
      ]);
    });

    it("treats a non-finite duration like a missing duration", async () => {
      const { chart, key } = await histogram([
        { duration: Number.NaN },
        { duration: 1 },
        { duration: Infinity, start: 1, stop: 2 },
      ]);

      expect(chart.data).toEqual([
        { from: 0, to: 0, [key]: 1 },
        { from: 1, to: 1, [key]: 2 },
      ]);
    });

    it("keeps both results when the span of finite durations overflows", async () => {
      const { chart, key } = await histogram([{ duration: -1e308 }, { duration: 1e308 }]);

      expect(chart.data).toEqual([{ from: -1e308, to: 1e308, [key]: 2 }]);
    });
  });

  it("should include retry attempts in duration buckets", async () => {
    const retryHash = "same-retry";
    const retry = createTestResult({
      id: "old-attempt",
      name: "Retried test",
      status: "failed",
      retryHash,
      isRetry: true,
      start: 1_700_000_000_000,
      stop: 1_700_000_010_000,
      duration: 10_000,
    });
    const latest = createTestResult({
      id: "latest-attempt",
      name: "Retried test",
      status: "passed",
      retryHash,
      isRetry: false,
      start: 1_700_000_015_000,
      stop: 1_700_000_020_000,
      duration: 5_000,
    });
    const store = createStore({
      testResults: [latest],
      allTestResults: [retry, latest],
      historyDataPoints: [],
    });

    const charts = await generateCharts([{ type: ChartType.Durations }], store, "Sample report", () => "chart-1");
    const chart = charts.general["chart-1"] as DurationsChartData;
    const valueKey = Object.keys(chart.keys)[0];

    expect(chart.data.reduce((sum, bucket) => sum + (bucket[valueKey] ?? 0), 0)).toBe(2);
  });

  it("should include only environment-scoped retry attempts in environment duration buckets", async () => {
    const retryHash = "same-retry";
    const chromeRetry = createTestResult({
      id: "chrome-old-attempt",
      name: "Chrome retried test",
      status: "failed",
      retryHash,
      isRetry: true,
      environment: "chrome",
      start: 1_700_000_000_000,
      stop: 1_700_000_010_000,
      duration: 10_000,
    });
    const chromeLatest = createTestResult({
      id: "chrome-latest-attempt",
      name: "Chrome retried test",
      status: "passed",
      retryHash,
      isRetry: false,
      environment: "chrome",
      start: 1_700_000_015_000,
      stop: 1_700_000_020_000,
      duration: 5_000,
    });
    const firefoxRetry = createTestResult({
      id: "firefox-old-attempt",
      name: "Firefox retried test",
      status: "failed",
      retryHash,
      isRetry: true,
      environment: "firefox",
      start: 1_700_000_001_000,
      stop: 1_700_000_008_000,
      duration: 7_000,
    });
    const store = createStore({
      environments: ["chrome", "firefox"],
      testResults: [chromeLatest],
      allTestResults: [chromeRetry, chromeLatest, firefoxRetry],
      testResultsByEnvironment: {
        chrome: [chromeLatest],
        firefox: [],
      },
      allTestResultsByEnvironment: {
        chrome: [chromeRetry, chromeLatest],
        firefox: [firefoxRetry],
      },
      historyDataPoints: [],
    });

    const charts = await generateCharts([{ type: ChartType.Durations }], store, "Sample report", () => "chart-1");
    const chart = charts.byEnv.chrome["chart-1"] as DurationsChartData;
    const valueKey = Object.keys(chart.keys)[0];

    expect(chart.data.reduce((sum, bucket) => sum + (bucket[valueKey] ?? 0), 0)).toBe(2);
  });

  it("should include retry attempts in duration dynamics", async () => {
    const retryHash = "same-retry";
    const retry = createTestResult({
      id: "old-attempt",
      name: "Retried test",
      status: "failed",
      retryHash,
      isRetry: true,
      start: 1_700_000_000_000,
      stop: 1_700_000_010_000,
      duration: 10_000,
    });
    const latest = createTestResult({
      id: "latest-attempt",
      name: "Retried test",
      status: "passed",
      retryHash,
      isRetry: false,
      start: 1_700_000_015_000,
      stop: 1_700_000_020_000,
      duration: 5_000,
    });
    const store = createStore({
      testResults: [latest],
      allTestResults: [retry, latest],
      historyDataPoints: [
        {
          url: "",
          uuid: "run-1",
          name: "run-1",
          timestamp: 1_700_000_000_000,
          knownTestCaseIds: [],
          metrics: {},
          testResults: {},
        },
      ],
    });

    const charts = await generateCharts(
      [{ type: ChartType.DurationDynamics }],
      store,
      "Sample report",
      () => "chart-1",
    );
    const chart = charts.general["chart-1"] as DurationDynamicsChartData;
    const current = chart.data.find(({ id }) => id === "current");

    expect(current).toMatchObject({
      duration: 15_000,
      sequentialDuration: 15_000,
      speedup: 1,
    });
  });

  it("should not mutate severity chart options during chart generation", async () => {
    const layout = [
      {
        type: ChartType.TrSeverities,
        levels: ["blocker", "critical"],
        includeUnset: true,
      },
    ] satisfies Parameters<typeof generateCharts>[0];
    const store = createStore({
      testResults: [
        createTestResult({
          id: "tr-current",
          name: "without severity",
          status: "failed",
        }),
      ],
      historyDataPoints: [],
    });

    await generateCharts(layout, store, "Sample report", () => "first-chart");
    const charts = await generateCharts(layout, store, "Sample report", () => "second-chart");
    const chart = charts.general["second-chart"] as TrSeveritiesChartData;

    expect(layout[0].levels).toEqual(["blocker", "critical"]);
    expect(chart.levels).toEqual(["blocker", "critical", "unset"]);
  });
});
