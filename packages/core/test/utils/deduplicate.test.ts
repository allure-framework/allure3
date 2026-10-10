import type {
  DefaultTestStepResult,
  HistoryDataPoint,
  HistoryTestResult,
  TestCase,
  TestFixtureResult,
  TestResult,
  TestStepResult,
} from "@allurereport/core-api";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { StringPool, deduplicateHistoryDataPoints, deduplicateStoreState } from "../../src/utils/deduplicate.js";

beforeEach(async () => {
  await epic("coverage");
  await feature("memory");
  await story("deduplication");
  await label("coverage", "memory");
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Equal strings compare equal whether or not they are one instance, so sharing is checked through what reaches
// the pool: everything passed to it comes back as the pool's own instance.
const recordPoolInputs = (stringPool: StringPool = StringPool.prototype) => {
  const deduplicate = vi.spyOn(stringPool, "deduplicate");

  return () => deduplicate.mock.calls.map(([value]) => value);
};

// Separate JSON.parse calls produce separate objects, as when history points are read line by line.
const parsePoint = (uuid: string, testResults: Record<string, HistoryTestResult>): HistoryDataPoint =>
  JSON.parse(
    JSON.stringify({
      uuid,
      name: "report",
      timestamp: 1,
      knownTestCaseIds: ["tc-1", "tc-2"],
      testResults,
      metrics: {},
      url: "",
    }),
  );

const historyTestResult = (id: string, overrides: Partial<HistoryTestResult> = {}): HistoryTestResult =>
  ({
    id,
    name: "test",
    fullName: "suite.test",
    environment: "default",
    status: "failed",
    message: "boom",
    trace: "at line 1",
    url: "",
    retryHash: "tc-1.hash",
    labels: [
      { name: "suite", value: "suite" },
      { name: "host", value: `agent-${id}` },
    ],
    ...overrides,
  }) as HistoryTestResult;

describe("StringPool", () => {
  it("should return values equal to the input and leave non-strings alone", () => {
    const stringPool = new StringPool();
    const object = { a: 1 };

    expect(stringPool.deduplicate("value")).toBe("value");
    expect(stringPool.deduplicate("value")).toBe("value");
    expect(stringPool.deduplicate(undefined)).toBeUndefined();
    expect(stringPool.deduplicate(object)).toBe(object);
  });
});

describe("deduplicateHistoryDataPoints", () => {
  it("should keep every history value unchanged", () => {
    const points = [
      parsePoint("run-1", { "tc-1.hash": historyTestResult("r1") }),
      parsePoint("run-2", { "tc-1.hash": historyTestResult("r2", { status: "passed" }) }),
    ];
    const before = JSON.stringify(points);

    deduplicateHistoryDataPoints(points);

    expect(JSON.stringify(points)).toBe(before);
  });

  it("should share equal label objects between history points", () => {
    const points = [
      parsePoint("run-1", { "tc-1.hash": historyTestResult("r1") }),
      parsePoint("run-2", { "tc-1.hash": historyTestResult("r2") }),
    ];

    deduplicateHistoryDataPoints(points);

    const [first, second] = points.map((point) => point.testResults["tc-1.hash"].labels!);

    expect(first[0]).toBe(second[0]);
    // host differs between runs, so those labels stay separate
    expect(first[1]).not.toBe(second[1]);
    expect(first[1]).toEqual({ name: "host", value: "agent-r1" });
    expect(second[1]).toEqual({ name: "host", value: "agent-r2" });
  });

  it("should pass the strings of every history item through one pool", () => {
    const item = (id: string) =>
      historyTestResult(id, {
        status: "passed",
        retries: ["broken", "skipped"],
        transition: "fixed",
        url: "https://example.test/report",
        error: { message: "error message", trace: "error trace" },
      });
    const points = [parsePoint("run-1", { "tc-1.hash": item("r1") }), parsePoint("run-2", { "tc-1.hash": item("r2") })];
    const poolInputs = recordPoolInputs();

    deduplicateHistoryDataPoints(points);

    const inputs = poolInputs();
    const timesPooled = (value: string) => inputs.filter((input) => input === value).length;

    // once per history point
    for (const value of [
      "test",
      "suite.test",
      "default",
      "passed",
      "boom",
      "at line 1",
      "broken",
      "skipped",
      "fixed",
      "https://example.test/report",
      "tc-1.hash",
      "error message",
      "error trace",
      "tc-2",
    ]) {
      expect(timesPooled(value), value).toBe(2);
    }
    // every item keeps its own retries array, only the strings are shared
    expect(points[0].testResults["tc-1.hash"].retries).not.toBe(points[1].testResults["tc-1.hash"].retries);
    expect(points[0].testResults["tc-1.hash"].retries).toEqual(["broken", "skipped"]);
  });

  it("should not merge labels that only look alike as strings", () => {
    const labels = [
      { name: "x" },
      { name: "x", value: "undefined" },
      { name: "y", value: "null" },
      { name: "y", value: null },
      { name: "z", value: "1", extra: true },
      { name: "z", value: "1" },
    ] as unknown as HistoryTestResult["labels"];
    const points = [
      parsePoint("run-1", { "tc-1.hash": historyTestResult("r1", { labels }) }),
      parsePoint("run-2", { "tc-1.hash": historyTestResult("r2", { labels }) }),
    ];
    const before = JSON.stringify(points);

    deduplicateHistoryDataPoints(points);

    expect(JSON.stringify(points)).toBe(before);
    expect(points[0].testResults["tc-1.hash"].labels).toEqual(labels);
    expect(points[1].testResults["tc-1.hash"].labels).toEqual(labels);
  });

  it("should leave frozen history items untouched", () => {
    const frozenLabels = Object.freeze([Object.freeze({ name: "suite", value: "suite" })]);
    const frozen = Object.freeze(historyTestResult("r1", { labels: frozenLabels as HistoryTestResult["labels"] }));
    const point = parsePoint("run-1", {});

    point.testResults["tc-1.hash"] = frozen;

    expect(() => deduplicateHistoryDataPoints([point])).not.toThrow();
    expect(point.testResults["tc-1.hash"]).toBe(frozen);
    expect(point.testResults["tc-1.hash"].labels).toBe(frozenLabels);
  });

  it("should tolerate points without test results or labels", () => {
    const point = parsePoint("run-1", { "tc-1.hash": historyTestResult("r1", { labels: undefined }) });

    delete (point as Partial<HistoryDataPoint>).knownTestCaseIds;

    expect(() => deduplicateHistoryDataPoints([point, { ...point, testResults: undefined! }])).not.toThrow();
    expect(point.testResults["tc-1.hash"].labels).toBeUndefined();
  });
});

// Separate JSON.parse calls produce separate objects, as when dump entries are parsed one by one.
const parseTestResult = (id: string, overrides: Partial<TestResult> = {}): TestResult =>
  JSON.parse(
    JSON.stringify({
      id,
      name: "test",
      fullName: "suite.test",
      status: "failed",
      environment: "default",
      descriptionHtml: "<p>shared description</p>",
      testCaseHash: "tc-1.hash",
      parametersHash: "params.hash",
      environmentHash: "env.hash",
      retryHash: "tc-1.hash",
      flaky: false,
      muted: false,
      known: false,
      isRetry: false,
      labels: [{ name: "suite", value: "suite" }],
      parameters: [{ name: "browser", value: "chrome", hidden: false, excluded: false, masked: false }],
      links: [{ name: "docs", url: "https://example.test/docs", type: "link" }],
      errors: [{ message: "test error", trace: "test trace" }],
      titlePath: ["parent suite"],
      testCase: { id: "tc-1.hash", name: "test", externalId: "suite.test", fullName: "suite.test" },
      sourceMetadata: { readerId: "test", metadata: {} },
      steps: [
        {
          type: "step",
          stepId: "outer",
          name: "open page",
          status: "failed",
          message: "boom",
          trace: "at line 1",
          parameters: [{ name: "request", value: "GET /index.html", hidden: false, excluded: false, masked: false }],
          steps: [
            {
              type: "step",
              stepId: "inner",
              name: "nested",
              status: "failed",
              parameters: [],
              steps: [],
            },
          ],
        },
        {
          type: "attachment",
          link: {
            id: "att-1",
            name: "screenshot",
            originalFileName: "screenshot.png",
            ext: ".png",
            used: true,
            missed: false,
          },
        },
      ],
      ...overrides,
    }),
  );

const parseFixtureResult = (id: string): TestFixtureResult =>
  JSON.parse(
    JSON.stringify({
      id,
      testResultIds: ["tr-1"],
      type: "before",
      name: "beforeEach",
      status: "passed",
      sourceMetadata: { readerId: "test", metadata: {} },
      steps: [
        {
          type: "step",
          name: "open page",
          status: "passed",
          parameters: [{ name: "request", value: "GET /index.html", hidden: false, excluded: false, masked: false }],
          steps: [],
        },
      ],
    }),
  );

const parseTestCase = (id: string, overrides: Partial<TestCase> = {}): TestCase =>
  JSON.parse(JSON.stringify({ id, name: "test", externalId: "suite.test", fullName: "suite.test", ...overrides }));

const stepByName = (steps: TestStepResult[], name: string): DefaultTestStepResult =>
  steps.find((step) => step.type === "step" && step.name === name) as DefaultTestStepResult;

describe("deduplicateStoreState", () => {
  it("should keep every restored value unchanged", () => {
    const state = {
      testResults: { "tr-1": parseTestResult("tr-1") },
      fixtures: { "fx-1": parseFixtureResult("fx-1") },
      testCases: { "tc-1.hash": parseTestCase("tc-1.hash") },
    };
    const before = JSON.stringify(state);

    deduplicateStoreState(new StringPool(), state);

    expect(JSON.stringify(state)).toBe(before);
  });

  it("should pass step, label, parameter, link, error and title path strings of every result through the pool", () => {
    const stringPool = new StringPool();
    const state = {
      testResults: { "tr-1": parseTestResult("tr-1"), "tr-2": parseTestResult("tr-2") },
      fixtures: {},
      testCases: {},
    };
    const poolInputs = recordPoolInputs(stringPool);

    deduplicateStoreState(stringPool, state);

    const inputs = poolInputs();
    const timesPooled = (value: string) => inputs.filter((input) => input === value).length;

    // once per restored result
    for (const value of [
      "open page",
      "request",
      "GET /index.html",
      "boom",
      "at line 1",
      "browser",
      "chrome",
      "https://example.test/docs",
      "test error",
      "test trace",
      "<p>shared description</p>",
      "parent suite",
      "screenshot.png",
    ]) {
      expect(timesPooled(value), value).toBe(2);
    }
    // the step objects themselves stay separate
    expect(stepByName(state.testResults["tr-1"].steps, "open page")).not.toBe(
      stepByName(state.testResults["tr-2"].steps, "open page"),
    );
  });

  it("should walk nested steps, retries, fixtures and test cases", () => {
    const stringPool = new StringPool();
    const state = {
      testResults: {
        "tr-1": parseTestResult("tr-1", {
          retries: [parseTestResult("tr-0", { name: "retry" })],
        }),
      },
      fixtures: { "fx-1": parseFixtureResult("fx-1") },
      testCases: { "tc-1.hash": parseTestCase("tc-1.hash", { name: "test case name" }) },
    };
    const poolInputs = recordPoolInputs(stringPool);

    deduplicateStoreState(stringPool, state);

    const inputs = poolInputs();

    // nested step, retry, fixture and test case strings all reach the pool
    expect(inputs).toEqual(expect.arrayContaining(["nested", "retry", "beforeEach", "test case name"]));
    // the result's own step, its retry's step and the fixture step
    expect(inputs.filter((input) => input === "open page")).toHaveLength(3);
    expect(inputs.filter((input) => input === "GET /index.html")).toHaveLength(3);
  });

  it("should leave frozen state untouched", () => {
    const frozenStep = Object.freeze({
      type: "step",
      name: "open page",
      status: "passed",
      parameters: [],
      steps: [],
    } as TestStepResult);
    const withFrozenStep = parseTestResult("tr-1");

    withFrozenStep.steps = [frozenStep];

    const frozenResult = Object.freeze(parseTestResult("tr-2"));
    const state = {
      testResults: { "tr-1": withFrozenStep, "tr-2": frozenResult },
      fixtures: {},
      testCases: {},
    };

    expect(() => deduplicateStoreState(new StringPool(), state)).not.toThrow();
    expect(state.testResults["tr-1"].steps[0]).toBe(frozenStep);
    expect(state.testResults["tr-2"]).toBe(frozenResult);
  });
});
