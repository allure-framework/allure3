import {
  type TestResult,
  type TestStatus,
  fallbackTestCaseIdLabelName,
  resolveMetricSamples,
} from "@allurereport/core-api";
import { type QualityGateRuleState, md5 } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createHistory } from "../../src/history.js";
import {
  allTestsContainEnvRule,
  environmentsTestedRule,
  maxDurationRule,
  maxFailuresRule,
  minTestsCountRule,
  metricMaxDeltaPercentRule,
  metricMaxDeltaRule,
  metricMaxRule,
  metricMinRule,
  newTestsRule,
  successRateRule,
} from "../../src/qualityGate/rules.js";

const createTestResult = (
  id: string,
  status: TestStatus,
  retryHash?: string,
  duration?: number,
  environment?: string,
  labels: TestResult["labels"] = [],
  parameters: TestResult["parameters"] = [],
) =>
  ({
    id,
    name: `Test ${id}`,
    retryHash: retryHash ?? null,
    testCaseHash: null,
    parametersHash: "",
    environmentHash: null,
    status,
    duration,
    environment,
    flaky: false,
    muted: false,
    known: false,
    isRetry: false,
    labels,
    parameters,
    links: [],
    steps: [],
    sourceMetadata: { readerId: "", metadata: {} },
  }) satisfies TestResult;

beforeEach(async () => {
  await epic("coverage");
  await feature("quality-gates");
  await story("rules");
  await label("coverage", "quality-gates");
  vi.clearAllMocks();
});

const createStatefulState = () => {
  let value: unknown;

  return {
    getResult: () => value,
    setResult: (next: unknown) => {
      value = next;
    },
  };
};

describe("maxFailuresRule", () => {
  const setState = vi.fn();
  const state: QualityGateRuleState = {
    getResult: () => 0,
    setResult: (value, testResults) => setState(value, testResults),
  };

  it("should pass when failures count is less than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "passed"),
      createTestResult("3", "failed"),
    ];
    const expected = 2;
    const result = await maxFailuresRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(1);
    expect(result.testResults).toEqual(["3"]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), ["3"]);
  });

  it("should fail when failures count is greater than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "failed"),
      createTestResult("3", "failed"),
    ];
    const expected = 1;
    const result = await maxFailuresRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(2);
    expect(result.testResults).toEqual(["2", "3"]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), ["2", "3"]);
  });

  it("should count an unresolved failure", async () => {
    const fallbackTestCaseId = md5("legacy-test-case-id");
    const testResults: TestResult[] = [
      createTestResult("1", "failed", "new-history-id", undefined, undefined, [
        { name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId },
      ]),
    ];

    const result = await maxFailuresRule.validate({
      trs: testResults,
      expected: 0,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(1);
    expect(result.testResults).toEqual(["1"]);
  });

  describe("with framework-level retries", () => {
    it("should count several failed attempts of the same test once", async () => {
      const state = createStatefulState();
      const first = await maxFailuresRule.validate({
        trs: [createTestResult("1", "failed", "foo")],
        expected: 1,
        state,
      });
      const second = await maxFailuresRule.validate({
        trs: [createTestResult("2", "failed", "foo"), createTestResult("3", "failed", "foo")],
        expected: 1,
        state,
      });

      expect(first.actual).toBe(1);
      expect(second.actual).toBe(1);
      expect(second.success).toBe(true);
    });

    it("should not count a test that passed on a later attempt", async () => {
      const state = createStatefulState();

      await maxFailuresRule.validate({ trs: [createTestResult("1", "failed", "foo")], expected: 0, state });
      const result = await maxFailuresRule.validate({
        trs: [createTestResult("2", "passed", "foo")],
        expected: 0,
        state,
      });

      expect(result.actual).toBe(0);
      expect(result.success).toBe(true);
    });

    it("should still count different tests separately", async () => {
      const state = createStatefulState();
      const result = await maxFailuresRule.validate({
        trs: [createTestResult("1", "failed", "foo"), createTestResult("2", "failed", "bar")],
        expected: 1,
        state,
      });

      expect(result.actual).toBe(2);
      expect(result.success).toBe(false);
    });
  });
});

describe("rules with framework-level retries", () => {
  it("should treat attempts of one test as a single test in minTestsCount", async () => {
    const state = createStatefulState();

    await minTestsCountRule.validate({ trs: [createTestResult("1", "failed", "foo")], expected: 2, state });
    const result = await minTestsCountRule.validate({
      trs: [createTestResult("2", "passed", "foo"), createTestResult("3", "passed", "bar")],
      expected: 2,
      state,
    });

    expect(result.actual).toBe(2);
    expect(result.success).toBe(true);
  });

  it("should use the latest attempt of a retried test in successRate", async () => {
    const state = createStatefulState();

    await successRateRule.validate({ trs: [createTestResult("1", "failed", "foo")], expected: 1, state });
    const result = await successRateRule.validate({
      trs: [createTestResult("2", "passed", "foo")],
      expected: 1,
      state,
    });

    expect(result.actual).toBe(1);
    expect(result.success).toBe(true);
  });

  it("should use the duration of the latest attempt in maxDuration", async () => {
    const state = createStatefulState();

    await maxDurationRule.validate({
      trs: [{ ...createTestResult("1", "failed", "foo", 5000), stop: 1 }],
      expected: 1000,
      state,
    });
    const result = await maxDurationRule.validate({
      trs: [{ ...createTestResult("2", "passed", "foo", 100), stop: 2 }],
      expected: 1000,
      state,
    });

    expect(result.actual).toBe(100);
  });

  it("should ignore an older attempt which arrives after a newer one", async () => {
    const state = createStatefulState();

    await maxFailuresRule.validate({
      trs: [{ ...createTestResult("2", "passed", "foo"), stop: 2 }],
      expected: 0,
      state,
    });
    const result = await maxFailuresRule.validate({
      trs: [{ ...createTestResult("1", "failed", "foo"), stop: 1 }],
      expected: 0,
      state,
    });

    expect(result.actual).toBe(0);
    expect(result.success).toBe(true);
  });

  it("should not merge the same test from different environments", async () => {
    const result = await maxFailuresRule.validate({
      trs: [
        createTestResult("1", "failed", "foo", undefined, "a"),
        createTestResult("2", "failed", "foo", undefined, "b"),
      ],
      expected: 1,
      state: createStatefulState(),
    });

    expect(result.actual).toBe(2);
  });
});

describe("minTestsCountRule", () => {
  const setState = vi.fn();
  const state: QualityGateRuleState = {
    getResult: () => 0,
    setResult: (value, testResults) => setState(value, testResults),
  };

  it("should pass when test count is greater than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "passed"),
      createTestResult("3", "failed"),
    ];
    const expected = 2;
    const result = await minTestsCountRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(3);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), []);
  });

  it("should fail when test count is less than expected", async () => {
    const testResults: TestResult[] = [createTestResult("1", "passed")];
    const expected = 2;
    const result = await minTestsCountRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(1);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), []);
  });
});

describe("newTestsRule", () => {
  const setState = vi.fn();
  const state: QualityGateRuleState = {
    getResult: () => 0,
    setResult: (value, testResults) => setState(value, testResults),
  };

  beforeEach(() => {
    setState.mockClear();
  });

  it("should pass when the run has new tests", async () => {
    const testResults: TestResult[] = [
      { ...createTestResult("1", "passed"), transition: "new" },
      { ...createTestResult("2", "passed"), transition: "fixed" },
      { ...createTestResult("3", "failed"), transition: "new" },
    ];
    const result = await newTestsRule.validate({
      trs: testResults,
      expected: true,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(2);
    expect(result.testResults).toEqual(["1", "3"]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), ["1", "3"]);
  });

  it("should fail when there are no new tests", async () => {
    const testResults: TestResult[] = [
      { ...createTestResult("1", "passed"), transition: "fixed" },
      { ...createTestResult("2", "failed"), transition: "regressed" },
    ];
    const result = await newTestsRule.validate({
      trs: testResults,
      expected: true,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(0);
    expect(result.testResults).toEqual([]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), []);
  });

  it("should keep passing when previous batches already found new tests", async () => {
    const accumulatedState = createStatefulState();

    await newTestsRule.validate({
      trs: [{ ...createTestResult("1", "passed"), transition: "new" }],
      expected: true,
      state: accumulatedState,
    });
    const result = await newTestsRule.validate({
      trs: [{ ...createTestResult("2", "passed"), transition: "fixed" }],
      expected: true,
      state: accumulatedState,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(1);
    expect(result.testResults).toEqual([]);
  });

  it("should count several attempts of the same new test once", async () => {
    const result = await newTestsRule.validate({
      trs: [
        { ...createTestResult("1", "failed", "foo"), transition: "new" },
        { ...createTestResult("2", "passed", "foo"), transition: "new" },
      ],
      expected: true,
      state: createStatefulState(),
    });

    expect(result.actual).toBe(1);
  });
});

describe("successRateRule", () => {
  it("excludes skipped and unknown across batches and from failure evidence", async () => {
    const state = createStatefulState();
    const first = await successRateRule.validate({
      trs: [createTestResult("pass", "passed"), createTestResult("skip", "skipped")],
      expected: 1,
      state,
    });
    expect(first).toMatchObject({ success: true, actual: 1, testResults: [] });
    const second = await successRateRule.validate({
      trs: [createTestResult("broken", "broken"), createTestResult("unknown", "unknown")],
      expected: 0.75,
      state,
    });
    expect(second).toMatchObject({ success: false, actual: 0.5, testResults: ["broken"] });
  });

  it("fails a positive threshold when all results are excluded", async () => {
    const result = await successRateRule.validate({
      trs: [createTestResult("skip", "skipped"), createTestResult("unknown", "unknown")],
      expected: 0.01,
      state: { getResult: () => undefined, setResult: () => {} },
    });
    expect(result).toMatchObject({ success: false, actual: 0, testResults: [] });
  });

  const setState = vi.fn();
  const state: QualityGateRuleState = {
    getResult: () => undefined,
    setResult: (value, testResults) => setState(value, testResults),
  };

  it("should pass when success rate is greater than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "passed"),
      createTestResult("3", "failed"),
    ];
    const expected = 0.6;
    const result = await successRateRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(2 / 3);
    expect(result.testResults).toEqual(["3"]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), ["3"]);
  });

  it("should fail when success rate is less than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "failed"),
      createTestResult("3", "failed"),
    ];
    const expected = 0.6;
    const result = await successRateRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(1 / 3);
    expect(result.testResults).toEqual(["2", "3"]);
    expect(setState).toHaveBeenCalledWith(expect.any(Object), ["2", "3"]);
  });

  it("should fail empty suite with zero success rate", async () => {
    const result = await successRateRule.validate({
      trs: [],
      expected: 1,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(0);
  });

  it("should count an unresolved failure", async () => {
    const fallbackTestCaseId = md5("legacy-test-case-id");
    const testResults: TestResult[] = [
      createTestResult("1", "failed", "new-history-id", undefined, undefined, [
        { name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId },
      ]),
    ];

    const result = await successRateRule.validate({
      trs: testResults,
      expected: 1,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(0);
    expect(result.testResults).toEqual(["1"]);
  });
});

describe("maxDurationRule", () => {
  const setState = vi.fn();
  const state: QualityGateRuleState = {
    getResult: () => 0,
    setResult: (value, testResults) => setState(value, testResults),
  };

  it("should pass when max duration is less than expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, 100),
      createTestResult("2", "passed", undefined, 200),
      createTestResult("3", "failed", undefined, 150),
    ];
    const expected = 300;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(200);
    expect(result.testResults).toEqual([]);
  });

  it("should fail when max duration exceeds expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, 100),
      createTestResult("2", "passed", undefined, 500),
      createTestResult("3", "failed", undefined, 150),
    ];
    const expected = 300;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(500);
    expect(result.testResults).toEqual(["2"]);
  });

  it("should pass when max duration equals expected", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, 100),
      createTestResult("2", "passed", undefined, 300),
      createTestResult("3", "failed", undefined, 150),
    ];
    const expected = 300;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(300);
  });

  it("should handle tests with no duration as 0", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, 100),
      createTestResult("2", "passed"),
      createTestResult("3", "failed", undefined, 50),
    ];
    const expected = 150;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(100);
  });

  it("should handle all tests with no duration", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed"),
      createTestResult("2", "passed"),
      createTestResult("3", "failed"),
    ];
    const expected = 100;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(0);
  });

  it("should use every result provided to the rule", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, 100),
      createTestResult("2", "failed", "known-issue-1", 500),
      createTestResult("3", "failed", undefined, 150),
    ];
    const expected = 300;
    const result = await maxDurationRule.validate({
      trs: testResults,
      expected,
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(500);
    expect(result.testResults).toEqual(["2"]);
  });
});

describe("allTestsContainEnvRule", () => {
  const state: QualityGateRuleState = {
    getResult: () => undefined,
    setResult: () => {},
  };

  it("should pass when all tests have the required environment", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed", undefined, undefined, "staging"),
    ];
    const result = await allTestsContainEnvRule.validate({
      trs: testResults,
      expected: "staging",
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(0);
  });

  it("should fail when some tests have different environment", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed", undefined, undefined, "prod"),
    ];
    const result = await allTestsContainEnvRule.validate({
      trs: testResults,
      expected: "staging",
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(1);
    expect(result.testResults).toEqual(["2"]);
  });

  it("should fail when some tests have no environment", async () => {
    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed"),
    ];
    const result = await allTestsContainEnvRule.validate({
      trs: testResults,
      expected: "staging",
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toBe(1);
    expect(result.testResults).toEqual(["2"]);
  });

  it("should pass when no tests and expected env is given", async () => {
    const result = await allTestsContainEnvRule.validate({
      trs: [],
      expected: "staging",
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toBe(0);
    expect(result.testResults).toEqual([]);
  });
});

describe("environmentsTestedRule", () => {
  it("should pass when all required environments are present in the run", async () => {
    const state: QualityGateRuleState = {
      getResult: () => undefined,
      setResult: () => {},
    };

    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed", undefined, undefined, "prod"),
    ];
    const result = await environmentsTestedRule.validate({
      trs: testResults,
      expected: ["staging", "prod"],
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toEqual([]);
  });

  it("should fail when some required environments are missing", async () => {
    const state: QualityGateRuleState = {
      getResult: () => undefined,
      setResult: () => {},
    };

    const testResults: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed", undefined, undefined, "staging"),
    ];
    const result = await environmentsTestedRule.validate({
      trs: testResults,
      expected: ["staging", "prod"],
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toEqual(["prod"]);
  });

  it("should fail when all required environments are missing", async () => {
    const state: QualityGateRuleState = {
      getResult: () => undefined,
      setResult: () => {},
    };

    const testResults: TestResult[] = [createTestResult("1", "passed", undefined, undefined, "dev")];
    const result = await environmentsTestedRule.validate({
      trs: testResults,
      expected: ["staging", "prod"],
      state,
    });

    expect(result.success).toBe(false);
    expect(result.actual).toEqual(["staging", "prod"]);
  });

  it("should pass when expected list is empty", async () => {
    const state: QualityGateRuleState = {
      getResult: () => undefined,
      setResult: () => {},
    };

    const result = await environmentsTestedRule.validate({
      trs: [createTestResult("1", "passed", undefined, undefined, "staging")],
      expected: [],
      state,
    });

    expect(result.success).toBe(true);
    expect(result.actual).toEqual([]);
  });

  it("should accumulate tested environments across multiple batches using state", async () => {
    let stored: string[] | undefined;
    const setState = vi.fn((value: string[]) => {
      stored = value;
    });

    const state: QualityGateRuleState = {
      getResult: () => stored,
      setResult: setState,
    };

    const expected = ["staging", "prod"];

    // First batch: only "staging" is present, so rule should fail
    const firstBatch: TestResult[] = [
      createTestResult("1", "passed", undefined, undefined, "staging"),
      createTestResult("2", "passed", undefined, undefined, "staging"),
    ];

    const firstResult = await environmentsTestedRule.validate({
      trs: firstBatch,
      expected,
      state,
    });

    expect(firstResult.success).toBe(false);
    expect(firstResult.actual).toEqual(["prod"]);
    expect(setState).toHaveBeenLastCalledWith(["staging"], []);

    // Second batch: only "prod" is present, but state already contains "staging"
    const secondBatch: TestResult[] = [
      createTestResult("3", "passed", undefined, undefined, "prod"),
      createTestResult("4", "passed", undefined, undefined, "prod"),
    ];

    const secondResult = await environmentsTestedRule.validate({
      trs: secondBatch,
      expected,
      state,
    });

    expect(secondResult.success).toBe(true);
    expect(secondResult.actual).toEqual([]);
    expect(setState).toHaveBeenLastCalledWith(expect.arrayContaining(["staging", "prod"]), []);
  });
});

// default rule messages are highlighted with ANSI codes whenever the terminal supports colors
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[\\d+m`, "g");
const stripAnsi = (value: string) => value.replaceAll(ansiPattern, "");

describe("default rules success messages", () => {
  it.each([
    [
      maxFailuresRule,
      { actual: 0, expected: 1 },
      "The number of failed tests 0 is within the allowed threshold value 1",
    ],
    [minTestsCountRule, { actual: 2, expected: 1 }, "The total number of tests 2 meets the expected threshold value 1"],
    [newTestsRule, { actual: 1, expected: true }, "New tests were found: 1"],
    [successRateRule, { actual: 1, expected: 0.9 }, "Success rate 1 is not less, than expected 0.9"],
    [
      maxDurationRule,
      { actual: 100, expected: 200 },
      "Maximum duration of the tests is within the defined limit; actual 100, expected 200",
    ],
    [allTestsContainEnvRule, { actual: 0, expected: "prod" }, 'All tests contain the required "prod" environment'],
    [
      environmentsTestedRule,
      { actual: [], expected: ["prod", "staging"] },
      'All expected environments were tested: "prod", "staging"',
    ],
  ])("should provide a success message for the %# default rule", (rule, payload, expectedMessage) => {
    expect(stripAnsi(rule.successMessage?.(payload as any) ?? "")).toBe(expectedMessage);
  });

  it("should round fractional success rate values in messages", () => {
    const payload = { actual: 0.782608695652174, expected: 0.95 };

    expect(stripAnsi(successRateRule.message(payload))).toBe("Success rate 0.783 is less, than expected 0.95");
    expect(stripAnsi(successRateRule.successMessage?.(payload) ?? "")).toBe(
      "Success rate 0.783 is not less, than expected 0.95",
    );
  });
});

describe("metric quality gate rules", () => {
  const state: QualityGateRuleState = {
    getResult: () => undefined,
    setResult: () => {},
  };
  const basePayload = {
    trs: [] as TestResult[],
    knownIssues: [] as TestResult[],
    state,
  };

  const mixedDurations = [
    { id: "first", key: "duration", value: 14, unit: "ms", start: 0, stop: 14 },
    { id: "second", key: "duration", value: 0.014, unit: "s", start: 0, stop: 14 },
  ];

  it.each([
    { rule: metricMaxRule, value: 15 },
    { rule: metricMinRule, value: 6 },
    { rule: metricMaxDeltaRule, value: 3 },
    { rule: metricMaxDeltaPercentRule, value: 30 },
  ])("$rule.rule reports conflicting units for the measured key", async ({ rule, value }) => {
    const expected = { key: "duration", value };
    const { success, actual } = await rule.validate({
      ...basePayload,
      expected,
      metrics: mixedDurations,
      previousHistory: [{ metrics: { duration: 10 } }],
    });
    const message = rule.message({ actual, expected });

    expect(success).toBe(false);
    expect(actual.value).toBeNaN();
    expect(actual).toMatchObject({ mixedUnits: true, title: "duration", unit: "" });
    expect(message).toContain("duration");
    expect(message).toMatch(/units/i);
  });

  it.each([metricMaxDeltaRule, metricMaxDeltaPercentRule])(
    "$rule rejects conflicting units without a baseline",
    async (rule) => {
      const result = await rule.validate({
        ...basePayload,
        expected: { key: "duration", value: 30 },
        metrics: mixedDurations,
      });

      expect(result.success).toBe(false);
    },
  );

  const legacyMean = Array.from({ length: 50 }, () => 0.1).reduce((sum, value) => sum + value, 0) / 50;

  it.each([
    { rule: metricMaxRule, values: [100, 200, 300], limit: 0.2, outside: 0.199 },
    { rule: metricMinRule, values: [300, 200, 100], limit: 0.2, outside: 0.201 },
    { rule: metricMaxDeltaRule, values: [10], previous: 0.009, limit: 0.001, outside: 0.00099 },
    { rule: metricMaxDeltaPercentRule, values: [1100], previous: 1, limit: 10, outside: 9.99 },
    { rule: metricMaxDeltaRule, values: [130], previous: legacyMean, limit: 0.03, outside: 0.029999999 },
    { rule: metricMaxDeltaPercentRule, values: [130], previous: legacyMean, limit: 30, outside: 29.999999 },
  ])(
    "$rule.rule respects the inclusive limit $limit after converting milliseconds to seconds",
    async ({ rule, values, previous, limit, outside }) => {
      const metrics = resolveMetricSamples(
        values.map((value, i) => ({ id: String(i), key: "time", value, unit: "ms", start: 0, stop: value })),
        { metrics: { time: { title: "Time", unit: "s", better: "lower" } } },
      );
      const previousHistory = previous === undefined ? [] : [{ metrics: { time: previous } }];
      const check = (value: number) =>
        rule.validate({ ...basePayload, expected: { key: "time", value }, metrics, previousHistory });

      expect(await check(limit)).toMatchObject({ success: true, actual: { value: limit } });
      expect(await check(outside)).toMatchObject({ success: false, actual: { value: limit } });
    },
  );

  it.each([
    ["s", 0.16],
    ["ms", 160],
    ["ns", 160_000_000],
  ] as const)("applies inclusive delta limits to fractional averages in %s", async (unit, limit) => {
    const values = (last: number) =>
      resolveMetricSamples(
        [100, 500, last].map((value, i) => ({ id: String(i), key: "time", value, unit: "ms", start: 0, stop: value })),
        { metrics: { time: { title: "Time", unit, better: "lower" } } },
      );
    const previousHistory = [createHistory("old", "Report", [], [], "", values(1000))];

    for (const [rule, value] of [
      [metricMaxDeltaRule, limit],
      [metricMaxDeltaPercentRule, 30],
    ] as const) {
      const check = (last: number) =>
        rule.validate({ ...basePayload, previousHistory, metrics: values(last), expected: { key: "time", value } });
      expect((await check(1480)).success).toBe(true);
      expect((await check(1480.000001)).success).toBe(false);
    }
  });

  it("compares converted fractions of a nanosecond independently of sample order", async () => {
    const metrics = resolveMetricSamples(
      [
        { id: "a", key: "time", value: 0.1234567, unit: "ms", start: 0, stop: 1 },
        { id: "b", key: "time", value: 246.9134, unit: "us", start: 0, stop: 1 },
        { id: "c", key: "time", value: 0.3703701, unit: "ms", start: 0, stop: 1 },
      ],
      { metrics: { time: { title: "Time", unit: "ms", better: "lower" } } },
    );
    const expected = { key: "time", value: 0.2469134 };
    for (const order of [metrics, [...metrics].reverse()]) {
      expect(createHistory("id", "Report", [], [], "", order).metrics).toEqual({ time: expected.value });
      expect(await metricMaxRule.validate({ ...basePayload, metrics: order, expected })).toMatchObject({
        success: true,
      });
    }
  });

  it.each([
    { previous: 432_000_000_000_003, current: 864_000_000_000_006, limit: 100 },
    { previous: 432_000_000_000_300, current: 552_960_000_000_384, limit: 28 },
  ])(
    "includes the $limit% limit for long durations but rejects one more nanosecond",
    async ({ previous, current, limit }) => {
      const check = (value: number) =>
        metricMaxDeltaPercentRule.validate({
          ...basePayload,
          expected: { key: "time", value: limit },
          metrics: [{ id: "a", key: "time", value, unit: "ns", better: "lower", start: 0, stop: 1 }],
          previousHistory: [{ metrics: { time: previous } }],
        });

      expect((await check(current - 1)).success).toBe(true);
      expect(await check(current)).toMatchObject({ success: true, actual: { value: limit } });
      expect((await check(current + 1)).success).toBe(false);
    },
  );

  it("applies delta limits to a fractional average after upgrading from a report with a rounded sum", async () => {
    const values = [...Array<number>(20).fill(0.2), ...Array<number>(19).fill(0.1), 0.10000004];
    const previous = values.reduce((sum, value) => sum + value, 0) / values.length;
    const previousHistory = [{ metrics: { time: previous } }];

    for (const offset of [-1, 0, 1]) {
      const metrics = resolveMetricSamples(
        Array.from({ length: 10 }, (_, i) => ({
          id: String(i),
          key: "time",
          value: (i < 7 ? 195_000_001 : 195_000_002) + offset,
          unit: "ns",
          start: 0,
          stop: 195,
        })),
        { metrics: { time: { title: "Time", unit: "s", better: "lower" } } },
      );
      for (const [rule, value] of [
        [metricMaxDeltaRule, 0.0450000003],
        [metricMaxDeltaPercentRule, 30],
      ] as const) {
        const result = await rule.validate({
          ...basePayload,
          previousHistory,
          metrics,
          expected: { key: "time", value },
        });
        expect(result.success).toBe(offset <= 0);
      }
    }
  });

  it("compares a legacy average independently of the new sample order", async () => {
    const samples = Array.from({ length: 40 }, (_, index) => ({
      id: String(index),
      key: "time",
      value: index < 20 ? 0.2 : 0.1,
      unit: "s",
      better: "lower" as const,
      start: 0,
      stop: index < 20 ? 200 : 100,
    }));
    const previous = samples.reduce((total, sample) => total + sample.value, 0) / samples.length;

    for (const rule of [metricMaxDeltaRule, metricMaxDeltaPercentRule]) {
      const check = (metrics: typeof samples) =>
        rule.validate({
          ...basePayload,
          expected: { key: "time", value: 0 },
          metrics,
          previousHistory: [{ metrics: { time: previous } }],
        });

      for (const order of [samples, [...samples].reverse()]) {
        expect(await check(order)).toMatchObject({ success: true, actual: { value: 0 } });
      }
      const slower = samples.map((sample) => ({ ...sample, value: sample.value + 1e-15 }));
      expect((await check(slower)).success).toBe(false);
    }
  });

  it("uses the unit and direction of finite measurements for the gate", async () => {
    const invalid = {
      id: "bad",
      key: "time",
      title: "Size",
      value: NaN,
      unit: "bytes",
      better: "higher",
      start: 0,
      stop: 1,
    } as const;
    const valid = {
      id: "good",
      key: "time",
      title: "Time",
      value: 1.1,
      unit: "s",
      better: "lower",
      start: 0,
      stop: 1,
    } as const;

    for (const metrics of [
      [invalid, valid],
      [valid, invalid],
    ]) {
      const result = await metricMaxDeltaRule.validate({
        ...basePayload,
        metrics,
        previousHistory: [{ metrics: { time: 1 } }],
        expected: { key: "time", value: 0.09 },
      });
      expect(result).toMatchObject({ success: false, actual: { title: "Time", unit: "s", value: 0.1 } });
    }
  });

  it("keeps the measurement and the exceeded limit distinct in the failure message", () => {
    const key = "time";
    const message = metricMaxRule.message({
      actual: { key, unit: "s", value: 1.5e-9 },
      expected: { key, value: 1.4e-9 },
    });

    expect(stripAnsi(message)).toContain("1.5e-9 s exceeds the allowed maximum 1.4e-9 s");
  });

  it("uses the last available value after a report with mixed units", async () => {
    const mixed = createHistory("mixed", "Report", [], [], "", mixedDurations);
    const result = await metricMaxDeltaPercentRule.validate({
      ...basePayload,
      expected: { key: "duration", value: 30 },
      metrics: [{ id: "next", key: "duration", value: 14, unit: "ms", start: 0, stop: 14 }],
      previousHistory: [mixed, { timestamp: 1, metrics: { duration: 10 } }],
    });

    expect(result.success).toBe(false);
    expect(result.actual.value).toBe(40);
  });

  it("should validate maximum metric threshold against the current average", async () => {
    await expect(
      metricMaxRule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 10 },
        metrics: [
          { id: "1", key: "bundle.size", value: 8, start: 0, stop: 1 },
          { id: "2", key: "bundle.size", value: 12, start: 1, stop: 2 },
        ],
      }),
    ).resolves.toEqual({
      success: true,
      actual: {
        key: "bundle.size",
        value: 10,
      },
      testResults: [],
    });
  });

  it("reports a missing measurement for a maximum threshold", async () => {
    const expected = { key: "bundle.size", title: "Bundle size", value: 10 };
    const result = await metricMaxRule.validate({ ...basePayload, expected });

    expect(result.success).toBe(false);
    expect(metricMaxRule.message({ actual: result.actual, expected })).toContain("No measurement available for");
  });

  it("should validate minimum metric threshold against the current average", async () => {
    const passing = await metricMinRule.validate({
      ...basePayload,
      expected: { key: "bundle.size", value: 10 },
      metrics: [
        { id: "1", key: "bundle.size", value: 8, start: 0, stop: 1 },
        { id: "2", key: "bundle.size", value: 12, start: 1, stop: 2 },
      ],
    });
    const failing = await metricMinRule.validate({
      ...basePayload,
      expected: { key: "bundle.size", value: 11 },
      metrics: [
        { id: "1", key: "bundle.size", value: 8, start: 0, stop: 1 },
        { id: "2", key: "bundle.size", value: 12, start: 1, stop: 2 },
      ],
    });

    expect(passing).toEqual({
      success: true,
      actual: { key: "bundle.size", value: 10 },
      testResults: [],
    });
    expect(failing).toEqual({
      success: false,
      actual: { key: "bundle.size", value: 10 },
      testResults: [],
    });
  });

  it("should fail missing metrics instead of silently passing", async () => {
    await expect(
      metricMinRule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 1 },
        metrics: [],
      }),
    ).resolves.toEqual({
      success: false,
      actual: {
        key: "bundle.size",
        value: Number.NaN,
      },
      testResults: [],
    });
  });

  it("should compare the current metric against the latest previous history point with that key", async () => {
    await expect(
      metricMaxDeltaRule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 5 },
        metrics: [{ id: "1", key: "bundle.size", value: 112, start: 0, stop: 1 }],
        previousHistory: [
          {
            uuid: "new",
            timestamp: 2,
            metrics: { "bundle.size": 110 },
          },
          {
            uuid: "old",
            timestamp: 1,
            metrics: { "bundle.size": 100 },
          },
        ],
      }),
    ).resolves.toEqual({
      success: true,
      actual: {
        key: "bundle.size",
        value: 2,
      },
      testResults: [],
    });
  });

  it("should pass metric delta rules when no previous baseline exists", async () => {
    await expect(
      metricMaxDeltaRule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 5 },
        metrics: [{ id: "1", key: "bundle.size", value: 112, start: 0, stop: 1 }],
        previousHistory: [],
      }),
    ).resolves.toEqual({
      success: true,
      actual: {
        key: "bundle.size",
        value: 0,
      },
      testResults: [],
    });
  });

  it.each([
    {
      name: "lower improvement: absolute delta",
      rule: metricMaxDeltaRule,
      better: "lower" as const,
      current: 80,
      success: true,
      actual: -20,
    },
    {
      name: "higher improvement: absolute delta",
      rule: metricMaxDeltaRule,
      better: "higher" as const,
      current: 120,
      success: true,
      actual: 20,
    },
    {
      name: "lower regression: absolute delta",
      rule: metricMaxDeltaRule,
      better: "lower" as const,
      current: 120,
      success: false,
      actual: 20,
    },
    {
      name: "higher regression: absolute delta",
      rule: metricMaxDeltaRule,
      better: "higher" as const,
      current: 80,
      success: false,
      actual: -20,
    },
    {
      name: "lower improvement: percent delta",
      rule: metricMaxDeltaPercentRule,
      better: "lower" as const,
      current: 80,
      success: true,
      actual: -20,
    },
    {
      name: "higher improvement: percent delta",
      rule: metricMaxDeltaPercentRule,
      better: "higher" as const,
      current: 120,
      success: true,
      actual: 20,
    },
    {
      name: "lower regression: percent delta",
      rule: metricMaxDeltaPercentRule,
      better: "lower" as const,
      current: 120,
      success: false,
      actual: 20,
    },
    {
      name: "higher regression: percent delta",
      rule: metricMaxDeltaPercentRule,
      better: "higher" as const,
      current: 80,
      success: false,
      actual: -20,
    },
  ])("should evaluate $name", async ({ rule, better, current, success, actual }) => {
    await expect(
      rule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 5 },
        metrics: [{ id: "1", key: "bundle.size", value: current, start: 0, stop: 1, better }],
        previousHistory: [
          {
            uuid: "previous",
            timestamp: 1,
            metrics: { "bundle.size": 100 },
          },
        ],
      }),
    ).resolves.toEqual({
      success,
      actual: {
        key: "bundle.size",
        value: actual,
      },
      testResults: [],
    });
  });

  it("should fail when the percent delta exceeds the configured threshold", async () => {
    await expect(
      metricMaxDeltaPercentRule.validate({
        ...basePayload,
        expected: { key: "bundle.size", value: 10 },
        metrics: [{ id: "1", key: "bundle.size", value: 120, start: 0, stop: 1 }],
        previousHistory: [
          {
            uuid: "previous",
            timestamp: 1,
            metrics: { "bundle.size": 100 },
          },
        ],
      }),
    ).resolves.toEqual({
      success: false,
      actual: {
        key: "bundle.size",
        value: 20,
      },
      testResults: [],
    });
  });

  it("should format metric rule messages from expected and enriched actual values", async () => {
    const result = await metricMaxRule.validate({
      ...basePayload,
      expected: { key: "bundle.size", value: 10 },
      metrics: [{ id: "1", key: "bundle.size", value: 12, start: 0, stop: 1, title: "Bundle size", unit: "MB" }],
    });
    const message = metricMaxRule.message({
      actual: result.actual,
      expected: { key: "bundle.size", value: 10 },
    });

    expect(message).toContain("Bundle size");
    expect(message).toContain("12 MB");

    const successMessage = metricMaxRule.successMessage!({
      actual: result.actual,
      expected: { key: "bundle.size", value: 15 },
    });
    expect(successMessage).toContain("Bundle size");
    expect(successMessage).toContain("12 MB");
    expect(successMessage).toContain("15 MB");
  });
});
