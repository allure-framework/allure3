import type { TestFixtureResult, TestResult } from "@allurereport/core-api";
import { describe, expect, it, vi } from "vite-plus/test";

import { createTimelineFixtureData, createTimelineData, generateTimeline } from "../src/utils/timeline.js";

const mockTestResult = (overrides: Partial<TestResult> = {}): TestResult =>
  ({
    id: "tr-1",
    name: "test",
    status: "passed",
    start: 1000,
    stop: 1500,
    duration: 500,
    flaky: false,
    isRetry: false,
    retryHash: "retry-hash",
    labels: [
      { name: "host", value: "host-1" },
      { name: "thread", value: "thread-1" },
    ],
    ...overrides,
  }) as TestResult;

describe("createTimelineData", () => {
  it("should map test results with host and thread labels to timeline items", () => {
    const result = createTimelineData([mockTestResult({ flaky: true, environment: "default" })]);

    expect(result).toEqual([
      {
        id: "tr-1",
        name: "test",
        status: "passed",
        flaky: true,
        isRetry: false,
        retryHash: "retry-hash",
        environment: "default",
        host: "host-1",
        thread: "thread-1",
        start: 1000,
        duration: 500,
      },
    ]);
  });

  it("should compute duration from fractional timestamps when duration is missing", () => {
    const [item] = createTimelineData([mockTestResult({ duration: undefined, start: 10.25, stop: 25.75 })]);

    expect(item).toMatchObject({ start: 10.25, duration: 15.5 });
  });

  it("should skip test results without timestamps", () => {
    const result = createTimelineData([
      mockTestResult({ id: "no-start", start: undefined }),
      mockTestResult({ id: "no-stop", stop: undefined }),
    ]);

    expect(result).toEqual([]);
  });

  it("should skip test results without host or thread labels", () => {
    const result = createTimelineData([
      mockTestResult({ id: "no-host", labels: [{ name: "thread", value: "thread-1" }] }),
      mockTestResult({ id: "no-thread", labels: [{ name: "host", value: "host-1" }] }),
      mockTestResult({
        id: "empty-host",
        labels: [
          { name: "host", value: "" },
          { name: "thread", value: "thread-1" },
        ],
      }),
    ]);

    expect(result).toEqual([]);
  });

  it("should skip test results shorter than the default min duration", () => {
    const result = createTimelineData([mockTestResult({ id: "zero", start: 5, stop: 5, duration: 0 })]);

    expect(result).toEqual([]);
  });

  it("should respect the configured min duration", () => {
    const result = createTimelineData(
      [mockTestResult({ id: "short", duration: 50 }), mockTestResult({ id: "long", duration: 200 })],
      { minDuration: 100 },
    );

    expect(result.map(({ id }) => id)).toEqual(["long"]);
  });

  it("should keep retries so they can be shown on the timeline", () => {
    const result = createTimelineData([
      mockTestResult({ id: "retry", isRetry: true }),
      mockTestResult({ id: "final" }),
    ]);

    expect(result.map(({ id, isRetry }) => ({ id, isRetry }))).toEqual([
      { id: "retry", isRetry: true },
      { id: "final", isRetry: false },
    ]);
  });
});

describe("createTimelineFixtureData", () => {
  const setup: TestFixtureResult = {
    id: "shared",
    type: "before",
    name: "start server",
    status: "broken",
    start: 5,
    stop: 20,
    testResultIds: ["a", "b", "filtered"],
    steps: [],
    sourceMetadata: { readerId: "allure2", metadata: {} },
  };

  it("keeps a shared fixture once with the included attempts, even when their bodies are too short", () => {
    const a = mockTestResult({ id: "a", duration: 1, isRetry: true });
    const b = mockTestResult({ id: "b", duration: 2, labels: [a.labels[0], { name: "thread", value: "worker-2" }] });
    const options = {
      minDuration: 10,
      environments: {
        idByTrId: new Map([
          ["a", "qa"],
          ["b", "prod"],
        ]),
      },
      fixturesByTrId: new Map([
        ["a", [setup, setup]],
        ["b", [setup]],
        ["filtered", [setup]],
      ]),
    };

    expect(createTimelineData([a, b], options)).toEqual([]);
    expect(createTimelineFixtureData([b, a], options)).toEqual([
      {
        id: setup.id,
        name: setup.name,
        status: "broken",
        start: 5,
        duration: 15,
        host: "host-1",
        thread: "",
        fixture: {
          type: "before",
          lane: 0,
          locationsByEnvironment: {
            qa: { host: "host-1", thread: "thread-1", lane: 0 },
            prod: { host: "host-1", thread: "worker-2", lane: 0 },
          },
          owners: [
            { id: "a", name: a.name, environment: "qa" },
            { id: "b", name: b.name, environment: "prod" },
          ],
        },
      },
    ]);
  });

  it("places overlapping fixtures on distinct lanes and skips unplaceable and too-short intervals", () => {
    const fixtures = [
      { ...setup, id: "a" },
      { ...setup, id: "b" },
      { ...setup, id: "c", start: 20, stop: 21 },
      { ...setup, id: "point", start: 42, stop: 42 },
      { ...setup, id: "untimed", start: undefined },
    ];
    const options = { fixturesByTrId: new Map([["tr-1", fixtures]]) };

    expect(createTimelineFixtureData([mockTestResult()], options).map(({ id, fixture }) => [id, fixture.lane])).toEqual(
      [
        ["a", 0],
        ["b", 1],
        ["c", 0],
      ],
    );
    expect(createTimelineFixtureData([mockTestResult()], { ...options, minDuration: 0 }).map(({ id }) => id)).toEqual([
      "a",
      "b",
      "c",
      "point",
    ]);
  });

  it("filters by the measured fractional interval and reuses a lane at the exact end time", () => {
    const fixtures = [
      { ...setup, id: "first", start: 10.25, stop: 10.75, duration: 0 },
      { ...setup, id: "second", start: 10.75, stop: 11.5 },
      { ...setup, id: "short", start: 11.5, stop: 11.75, duration: 1 },
      { ...setup, id: "reversed", start: 12, stop: 11, duration: 1 },
      { ...setup, id: "invalid-start", start: NaN },
      { ...setup, id: "invalid-stop", stop: Infinity },
    ];
    const items = createTimelineFixtureData([mockTestResult()], {
      fixturesByTrId: new Map([["tr-1", fixtures]]),
      minDuration: 0.5,
    });

    expect(items.map(({ id, duration, fixture }) => [id, duration, fixture.lane])).toEqual([
      ["first", 0.5, 0],
      ["second", 0.75, 0],
    ]);
  });

  it("allocates separate lanes when filtering moves overlapping setups onto the same worker", () => {
    const qa = mockTestResult({ id: "qa", environment: "qa" });
    const prod = mockTestResult({
      id: "prod",
      environment: "prod",
      labels: [
        { name: "host", value: "prod-host" },
        { name: "thread", value: "worker" },
      ],
    });
    const local = { ...setup, id: "qa-only", start: 10 };
    const [shared, qaOnly] = createTimelineFixtureData([qa, prod], {
      fixturesByTrId: new Map([
        ["qa", [setup, local]],
        ["prod", [setup]],
      ]),
      environments: { idByTrId: new Map() },
    });

    expect(shared.fixture.locationsByEnvironment?.qa).toEqual({ host: "host-1", thread: "thread-1", lane: 0 });
    expect(qaOnly.fixture.lane).toBe(0);
    expect(qaOnly.fixture.locationsByEnvironment?.qa).toEqual({ host: "host-1", thread: "thread-1", lane: 1 });
  });

  it("retains every included owner while using the location of the owner with both labels", () => {
    const a = mockTestResult({ id: "a", environment: "qa", labels: [{ name: "host", value: "host-2" }] });
    const b = mockTestResult({ id: "b", environment: "prod" });
    const options = {
      fixturesByTrId: new Map([
        ["a", [setup, setup]],
        ["b", [setup]],
      ]),
    };

    for (const tests of [
      [a, b],
      [b, a],
    ]) {
      expect(createTimelineFixtureData(tests, options)).toMatchObject([
        {
          host: "host-1",
          thread: "thread-1",
          fixture: {
            owners: [
              { id: "a", environment: "qa" },
              { id: "b", environment: "prod" },
            ],
          },
        },
      ]);
    }

    expect(createTimelineFixtureData([a], options)).toEqual([]);
    const [shared] = createTimelineFixtureData([a, b], { ...options, environments: { idByTrId: new Map() } });
    expect(shared.fixture.locationsByEnvironment).toEqual({ qa: { host: "host-2", thread: "", lane: 0 } });
  });

  it("keeps a shared fixture on its known worker when selecting the environment of both owners", () => {
    const known = mockTestResult({ id: "known", environment: "qa" });
    const unknown = mockTestResult({ id: "unknown", environment: "qa", labels: [] });
    const [item] = createTimelineFixtureData([unknown, known], {
      fixturesByTrId: new Map([
        [known.id, [setup]],
        [unknown.id, [setup]],
      ]),
      environments: { idByTrId: new Map() },
    });

    expect(item).toMatchObject({ host: "host-1", thread: "thread-1", fixture: { lane: 0 } });
    expect(item.fixture.owners.map(({ id }) => id)).toEqual(["known", "unknown"]);
    expect(item.fixture.locationsByEnvironment?.qa).toBeUndefined();
  });
});

describe("generateTimeline", () => {
  it("should write timeline widget", async () => {
    const writeWidget = vi.fn();

    await generateTimeline({ writeWidget }, [mockTestResult(), mockTestResult({ id: "skipped", labels: [] })]);

    expect(writeWidget).toHaveBeenCalledTimes(1);
    expect(writeWidget).toHaveBeenCalledWith("timeline.json", [expect.objectContaining({ id: "tr-1" })]);
  });

  it("should write an empty timeline when no test results qualify", async () => {
    const writeWidget = vi.fn();

    await generateTimeline({ writeWidget }, []);

    expect(writeWidget).toHaveBeenCalledWith("timeline.json", []);
  });

  it("should write configured environment ids and names without changing the test result", async () => {
    const writeWidget = vi.fn();
    const result = {
      id: "result",
      name: "test",
      status: "passed",
      start: 1,
      stop: 5,
      duration: 4,
      environment: "qa-eu",
      labels: [
        { name: "host", value: "host" },
        { name: "thread", value: "thread" },
      ],
      retryHash: "case.params.env",
      isRetry: false,
    } as TestResult;
    await generateTimeline({ writeWidget }, [result], {
      environments: {
        idByTrId: new Map([["result", "qa-eu"]]),
        nameById: new Map([["qa-eu", "Quality Assurance"]]),
      },
    });
    expect(writeWidget).toHaveBeenCalledWith("timeline.json", [
      expect.objectContaining({
        environment: "qa-eu",
        environmentName: "Quality Assurance",
        retryHash: result.retryHash,
      }),
    ]);
    expect(result.environment).toBe("qa-eu");
  });
});
