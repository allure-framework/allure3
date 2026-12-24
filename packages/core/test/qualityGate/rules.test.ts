import { type TestResult, type TestStatus, fallbackTestCaseIdLabelName } from "@allurereport/core-api";
import { type QualityGateRuleState, md5 } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
