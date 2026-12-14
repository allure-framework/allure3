import {
  type AllureHistory,
  type AllureQualityGateResult,
  type TestResult,
  getWorstStatus,
} from "@allurereport/core-api";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  convertToTestResultSummary,
  calculateRunDuration,
  createPluginSummary,
  createTestResultRegistry,
  getRunSummary,
  resolveReportStatus,
} from "../src/utils/summary.js";

const emptyStoreGlobals = (qualityGateResults: AllureQualityGateResult[] = []) => ({
  globalExitCode: vi.fn().mockResolvedValue(undefined),
  allGlobalErrors: vi.fn().mockResolvedValue([]),
  qualityGateResults: vi.fn().mockResolvedValue(qualityGateResults),
});

const testResult = (args: Partial<TestResult> = {}): TestResult => ({
  id: "test-id",
  name: "test name",
  status: "passed",
  testCaseHash: null,
  parametersHash: "",
  environmentHash: null,
  retryHash: null,
  steps: [],
  parameters: [],
  labels: [],
  links: [],
  flaky: false,
  muted: false,
  isRetry: false,
  known: false,
  sourceMetadata: {
    readerId: "system",
    metadata: {},
  },
  ...args,
});

describe("summary utils", () => {
  it("convertToTestResultSummary maps fields", () => {
    expect(
      convertToTestResultSummary(
        testResult({
          id: "id-1",
          name: "name-1",
          status: "failed",
          duration: 123,
          environment: "chrome",
        }),
      ),
    ).toEqual({
      id: "id-1",
      name: "name-1",
      status: "failed",
      duration: 123,
      environment: "chrome",
    });
  });

  it("createTestResultRegistry indexes reduced test results by id", () => {
    expect(
      createTestResultRegistry([
        testResult({
          id: "id-1",
          name: "name-1",
          status: "failed",
          duration: 123,
          environment: "chrome",
        }),
        testResult({ id: "id-2", name: "name-2", status: "passed", duration: 456, environment: "firefox" }),
      ]),
    ).toEqual({
      byId: {
        "id-1": {
          id: "id-1",
          name: "name-1",
          duration: 123,
          environment: "chrome",
          status: "failed",
        },
        "id-2": { id: "id-2", name: "name-2", duration: 456, environment: "firefox", status: "passed" },
      },
    });
  });

  it("createPluginSummary aggregates store data and history", async () => {
    const filter = vi.fn((tr: TestResult) => tr.status !== "skipped");
    const allTrs = [
      testResult({
        id: "t1",
        name: "one",
        status: "failed",
        duration: 10,
        stop: 100,
        retryHash: "retry-1",
      }),
      testResult({ id: "t2", name: "two", status: "broken", duration: 20, stop: 250, flaky: true }),
      testResult({ id: "t3", name: "three", status: "passed", duration: 5, stop: 0 }),
    ];
    const allTrsWithRetries = [...allTrs, testResult({ id: "r1", retryHash: "retry-1", isRetry: true })];
    const newTrs = allTrs.slice(0, 2);
    const stats = { total: 3, resolutions: { issues: 1, muted: 1, accepted: 1 } } as any;
    const historyReadHistory = vi.fn().mockResolvedValue([{ branch: "main" }]);
    const history = { readHistory: historyReadHistory } as unknown as AllureHistory;
    const retriesByTr = vi.fn().mockResolvedValue([]);
    const qualityGateResults: AllureQualityGateResult[] = [
      {
        status: "failed",
        key: "lint",
        source: { type: "command", command: "npm run lint" },
        details: { stderr: "lint failed" },
      },
    ];
    const store = {
      allTestResults: vi.fn(({ includeRetries }: { includeRetries?: boolean } = {}) =>
        Promise.resolve(includeRetries ? allTrsWithRetries : allTrs),
      ),
      allNewTestResults: vi.fn().mockResolvedValue(newTrs),
      testsStatistic: vi.fn().mockResolvedValue(stats),
      retriesByTr,
      ...emptyStoreGlobals(qualityGateResults),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      filter,
      history,
      meta: { build: 1 },
    });

    expect(store.allTestResults).toHaveBeenCalledWith({ filter });
    expect(store.allTestResults).toHaveBeenCalledWith({ includeRetries: true });
    expect(historyReadHistory).toHaveBeenCalledWith({ branch: "" });
    expect(store.allNewTestResults).toHaveBeenCalledWith(filter, [{ branch: "main" }]);
    expect(store.testsStatistic).toHaveBeenCalledWith(filter);
    expect(store.qualityGateResults).toHaveBeenCalledTimes(1);
    expect(retriesByTr).not.toHaveBeenCalled();
    expect(summary).toEqual({
      stats,
      status: getWorstStatus(allTrs.map(({ status }) => status)),
      hasComparisonHistory: true,
      newTests: ["t1", "t2"],
      flakyTests: ["t2"],
      retryTests: ["t1"],
      qualityGateResults: [
        {
          status: "failed",
          key: "lint",
          source: { type: "command", command: "npm run lint" },
        },
      ],
      name: "summary-name",
      duration: 35,
      createdAt: 250,
      filtered: true,
      plugin: "summary-plugin",
      meta: { build: 1 },
    });
    expect(summary).not.toHaveProperty("exitCode");
    expect(summary).not.toHaveProperty("globalErrorsCount");
  });

  it("calculateRunDuration uses the wall clock span of parallel test results", () => {
    expect(
      calculateRunDuration([
        testResult({ duration: 100, start: 1000, stop: 1100 }),
        testResult({ duration: 90, start: 1010, stop: 1100 }),
        testResult({ duration: 80, start: 1020, stop: 1100 }),
      ]),
    ).toEqual(100);
  });

  it("calculateRunDuration keeps pauses up to an hour as part of the run", () => {
    const hour = 60 * 60 * 1000;

    expect(
      calculateRunDuration([
        testResult({ duration: 100, start: 1000, stop: 1100 }),
        testResult({ duration: 100, start: 1100 + hour, stop: 1200 + hour }),
      ]),
    ).toEqual(hour + 200);
  });

  it("calculateRunDuration does not count the time between runs made more than an hour apart", () => {
    const day = 24 * 60 * 60 * 1000;

    expect(
      calculateRunDuration([
        testResult({ duration: 200, start: day + 50, stop: day + 250 }),
        testResult({ duration: 100, start: 1000, stop: 1100 }),
        testResult({ duration: 90, start: 1010, stop: 1150 }),
        testResult({ duration: 100, start: day, stop: day + 100 }),
      ]),
    ).toEqual(150 + 250);
  });

  it("calculateRunDuration treats a stop before the start as an empty interval", () => {
    expect(calculateRunDuration([testResult({ duration: 100, start: 1000, stop: 900 })])).toEqual(0);
  });

  it("calculateRunDuration ignores test results with invalid time bounds", () => {
    expect(
      calculateRunDuration([
        testResult({ duration: 100, start: 1000, stop: 1100 }),
        testResult({ duration: 50, start: Number.NaN, stop: Number.POSITIVE_INFINITY }),
      ]),
    ).toEqual(100);
  });

  it("calculateRunDuration sums durations when test results have no time bounds", () => {
    expect(calculateRunDuration([testResult({ duration: 100 }), testResult({ duration: 90 })])).toEqual(190);
  });

  it("excludes retry attempts and results outside the report filter from new test IDs", async () => {
    const current = testResult({ id: "current", retryHash: "retry-current" });
    const existing = testResult({ id: "existing" });
    const store = {
      allTestResults: vi.fn(({ includeRetries }: { includeRetries?: boolean } = {}) =>
        Promise.resolve(
          includeRetries
            ? [
                current,
                existing,
                testResult({ id: "current-retry", status: "failed", retryHash: "retry-current", isRetry: true }),
              ]
            : [current, existing],
        ),
      ),
      allNewTestResults: vi
        .fn()
        .mockResolvedValue([
          testResult({ id: "retry", status: "failed", isRetry: true }),
          current,
          testResult({ id: "excluded", status: "skipped" }),
        ]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 2, passed: 2 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      ...emptyStoreGlobals(),
    };
    const summary = await createPluginSummary({
      name: "Passed tests",
      plugin: "awesome",
      store: store as any,
      filter: (tr) => tr.status === "passed",
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.newTests).toEqual(["current"]);
    expect(summary.retryTests).toEqual(["current"]);
  });

  it("createPluginSummary counts the retried attempts as test activity", async () => {
    const minute = 60 * 1000;
    const first = testResult({ id: "a", start: 0, stop: minute });
    const retried = testResult({ id: "b-1", start: minute, stop: 121 * minute, isRetry: true });
    const last = testResult({ id: "b-2", start: 121 * minute, stop: 122 * minute });
    const filter = (tr: TestResult) => tr.id !== "hidden";
    const store = {
      allCheckResults: vi.fn().mockResolvedValue([]),
      allTestResults: vi.fn(({ includeRetries }: { includeRetries?: boolean } = {}) =>
        Promise.resolve(includeRetries ? [first, retried, last] : [first, last]),
      ),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 2 }),
      ...emptyStoreGlobals(),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      filter,
      meta: {},
    });

    expect(summary.duration).toBe(122 * minute);
    expect(store.allTestResults).toHaveBeenCalledWith({ includeRetries: true, filter });
  });

  it("createPluginSummary falls back to passed when status is empty", async () => {
    const store = {
      allTestResults: vi.fn().mockResolvedValue([testResult({ status: "passed" })]),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      ...emptyStoreGlobals(),
    };
    const history = { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory;
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      history,
      meta: {},
    });

    expect(summary.status).toBe("passed");
    expect(summary.filtered).toBeUndefined();
    expect(summary).not.toHaveProperty("exitCode");
    expect(summary).not.toHaveProperty("globalErrorsCount");
    expect(store.allNewTestResults).toHaveBeenCalledWith(undefined, []);
    expect(store.allTestResults).toHaveBeenCalledWith({ includeRetries: true });
    expect(summary.hasComparisonHistory).toBe(false);
  });

  it("createPluginSummary marks failed when global errors exist even with passed tests and exit 0", async () => {
    const exitCode = { original: 0, actual: 0 };
    const store = {
      allTestResults: vi.fn().mockResolvedValue([testResult({ status: "passed" })]),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 1, passed: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      globalExitCode: vi.fn().mockResolvedValue(exitCode),
      allGlobalErrors: vi.fn().mockResolvedValue([{ message: "runner crashed" }]),
      qualityGateResults: vi.fn().mockResolvedValue([]),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.status).toBe("failed");
    expect(summary.exitCode).toEqual(exitCode);
    expect(summary.globalErrorsCount).toBe(1);
  });

  it("createPluginSummary marks failed when exit code is nonzero", async () => {
    const exitCode = { original: 1 };
    const store = {
      allTestResults: vi.fn().mockResolvedValue([testResult({ status: "passed" })]),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 1, passed: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      globalExitCode: vi.fn().mockResolvedValue(exitCode),
      allGlobalErrors: vi.fn().mockResolvedValue([]),
      qualityGateResults: vi.fn().mockResolvedValue([]),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.status).toBe("failed");
    expect(summary.exitCode).toEqual(exitCode);
    expect(summary).not.toHaveProperty("globalErrorsCount");
  });

  it("createPluginSummary applies report-wide globals and exit to filtered summaries", async () => {
    const exitCode = { original: 1 };
    const passedOnly = testResult({ id: "passed-1", status: "passed" });
    const store = {
      allTestResults: vi.fn(({ includeRetries }: { includeRetries?: boolean } = {}) =>
        Promise.resolve(includeRetries ? [passedOnly] : [passedOnly]),
      ),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 1, passed: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      globalExitCode: vi.fn().mockResolvedValue(exitCode),
      allGlobalErrors: vi.fn().mockResolvedValue([{ message: "env setup failed" }]),
      qualityGateResults: vi.fn().mockResolvedValue([]),
    };
    const summary = await createPluginSummary({
      name: "Passed tests",
      plugin: "awesome",
      store: store as any,
      filter: (tr) => tr.status === "passed",
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.filtered).toBe(true);
    expect(summary.status).toBe("failed");
    expect(summary.exitCode).toEqual(exitCode);
    expect(summary.globalErrorsCount).toBe(1);
  });

  it("createPluginSummary marks passed when the quality gate passed with failed tests", async () => {
    const exitCode = { original: 1, actual: 0 };
    const store = {
      allTestResults: vi
        .fn()
        .mockResolvedValue([
          testResult({ id: "passed-1", status: "passed" }),
          testResult({ id: "failed-1", status: "failed" }),
        ]),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 2, passed: 1, failed: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      globalExitCode: vi.fn().mockResolvedValue(exitCode),
      allGlobalErrors: vi.fn().mockResolvedValue([]),
      qualityGateResults: vi.fn().mockResolvedValue([]),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.status).toBe("passed");
    expect(summary.exitCode).toEqual(exitCode);
    expect(summary.stats).toEqual({ total: 2, passed: 1, failed: 1 });
  });

  it("createPluginSummary includes exitCode and globalErrorsCount when set", async () => {
    const exitCode = { original: 0, actual: 0 };
    const store = {
      allTestResults: vi.fn().mockResolvedValue([testResult({ status: "failed" })]),
      allNewTestResults: vi.fn().mockResolvedValue([]),
      testsStatistic: vi.fn().mockResolvedValue({ total: 1, failed: 1 }),
      retriesByTr: vi.fn().mockResolvedValue([]),
      globalExitCode: vi.fn().mockResolvedValue(exitCode),
      allGlobalErrors: vi.fn().mockResolvedValue([{ message: "err-1" }, { message: "err-2" }]),
      qualityGateResults: vi.fn().mockResolvedValue([]),
    };
    const summary = await createPluginSummary({
      name: "summary-name",
      plugin: "summary-plugin",
      store: store as any,
      history: { readHistory: vi.fn().mockResolvedValue([]) } as unknown as AllureHistory,
      meta: {},
    });

    expect(summary.exitCode).toEqual(exitCode);
    expect(summary.globalErrorsCount).toBe(2);
    expect(summary.status).toBe("failed");
  });

  describe("resolveReportStatus", () => {
    it("returns failed when global errors exist", () => {
      expect(
        resolveReportStatus({
          globalErrorsCount: 1,
          exitCode: { original: 0, actual: 0 },
          testStatuses: ["passed"],
        }),
      ).toBe("failed");
    });

    it("returns failed when exit code is nonzero", () => {
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          exitCode: { original: 2 },
          testStatuses: ["passed"],
        }),
      ).toBe("failed");
    });

    it("returns worst test status when exit is zero or missing", () => {
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          exitCode: { original: 0 },
          testStatuses: ["passed", "broken"],
        }),
      ).toBe("broken");
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          testStatuses: ["passed", "failed"],
        }),
      ).toBe("failed");
    });

    it("returns passed when Allure resolved the run exit code to 0 despite failed tests", () => {
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          exitCode: { original: 1, actual: 0 },
          testStatuses: ["passed", "failed", "broken"],
        }),
      ).toBe("passed");
    });

    it("returns passed when there are no signals of failure", () => {
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          exitCode: { original: 0, actual: 0 },
          testStatuses: ["passed"],
        }),
      ).toBe("passed");
      expect(
        resolveReportStatus({
          globalErrorsCount: 0,
          testStatuses: [],
        }),
      ).toBe("passed");
    });
  });
});

describe("getRunSummary", () => {
  it("should keep the whole span as start and stop but leave the time between distant runs out of the duration", () => {
    const day = 24 * 60 * 60 * 1000;

    expect(
      getRunSummary([
        { start: day, stop: day + 500 },
        { start: 1000, stop: 2000 },
      ]),
    ).toEqual({ start: 1000, stop: day + 500, duration: 1500 });
  });

  it("spans from the earliest start to the latest stop", () => {
    expect(
      getRunSummary([
        { start: 2000, stop: 3000 },
        { start: 1000, stop: 1500 },
        { start: 2500, stop: 5000 },
      ]),
    ).toEqual({ start: 1000, stop: 5000, duration: 4000 });
  });

  it("ignores results without timings", () => {
    expect(getRunSummary([{ start: undefined, stop: 10 }, { start: 5 }, { start: 1, stop: 2 }])).toEqual({
      start: 1,
      stop: 2,
      duration: 1,
    });
  });

  it("returns undefined when nothing has timings", () => {
    expect(getRunSummary([])).toBeUndefined();
    expect(getRunSummary([{ start: 1 }, { start: undefined, stop: 2000 }])).toBeUndefined();
  });
});
