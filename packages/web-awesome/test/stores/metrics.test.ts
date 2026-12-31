import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchReportJsonDataMock } = vi.hoisted(() => ({
  fetchReportJsonDataMock: vi.fn(),
}));

vi.mock("@allurereport/web-commons", async () => {
  const actual = await vi.importActual<typeof import("@allurereport/web-commons")>("@allurereport/web-commons");

  return {
    ...actual,
    fetchReportJsonData: fetchReportJsonDataMock,
  };
});

import { ReportFetchError } from "@allurereport/web-commons";

import {
  fetchMetricsData,
  metricHistoryRows,
  metricSummaryRows,
  metricRows,
  metricsStore,
  type MetricsWidgetData,
} from "@/stores/metrics";

const data: MetricsWidgetData = {
  current: [
    {
      id: "generate-total-avg",
      key: "generate.total.avgMs",
      value: 180,
      start: 100,
      stop: 280,
      unit: "ms",
      source: "generate-total-performance.json",
      better: "lower",
    },
    {
      id: "generate-total-count",
      key: "generate.total.count",
      value: 1,
      start: 100,
      stop: 280,
      unit: "count",
      source: "generate-total-performance.json",
      better: "neutral",
    },
    {
      id: "generate-total-total",
      key: "generate.total.totalMs",
      value: 180,
      start: 100,
      stop: 280,
      unit: "ms",
      source: "generate-total-performance.json",
      better: "lower",
    },
    {
      id: "generate-total-min",
      key: "generate.total.minMs",
      value: 180,
      start: 100,
      stop: 280,
      unit: "ms",
      source: "generate-total-performance.json",
      better: "lower",
    },
    {
      id: "generate-total-max",
      key: "generate.total.maxMs",
      value: 180,
      start: 100,
      stop: 280,
      unit: "ms",
      source: "generate-total-performance.json",
      better: "lower",
    },
    {
      id: "browser-heap",
      key: "browser.heap.usedMb",
      value: 48,
      start: 300,
      stop: 331,
      unit: "MB",
      source: "performance.json",
      better: "lower",
    },
  ],
  history: [
    {
      uuid: "history-2",
      name: "Newer report without heap",
      timestamp: 2000,
      metrics: {
        "generate.total.avgMs": 220,
      },
    },
    {
      uuid: "history-1",
      name: "Older report",
      timestamp: 1000,
      metrics: {
        "generate.total.avgMs": 240,
        "browser.heap.usedMb": 50,
      },
    },
  ],
};

describe("metrics store helpers", () => {
  beforeEach(() => {
    fetchReportJsonDataMock.mockReset();
    metricsStore.value = { loading: true, error: undefined, data: undefined };
  });

  it("keeps the trend flat after a legacy average becomes an older history point", () => {
    const legacy = Array.from({ length: 50 }, () => 0.1).reduce((sum, value) => sum + value, 0) / 50;
    const history = [
      { uuid: "a", name: "A", timestamp: 1, metrics: { time: legacy } },
      { uuid: "b", name: "B", timestamp: 2, metrics: { time: 0.1 } },
    ];
    const current = [{ id: "c", key: "time", value: 0.1, unit: "s", start: 0, stop: 100 }];
    const [row] = metricRows({ current, history });
    expect(row.delta).toBe(0);
    expect(row.trend).toHaveLength(3);
    expect(new Set(row.trend).size).toBe(1);
    expect(metricHistoryRows({ current, history }, "time")).toMatchObject([
      { value: legacy },
      { value: 0.1, delta: 0 },
    ]);

    const [slower] = metricRows({ current: [{ ...current[0], value: 0.100000000000001 }], history });
    expect(slower.delta).toBeGreaterThan(0);
    expect(slower.trend[2]).toBeGreaterThan(slower.trend[1]);
  });

  it("keeps a zero delta when the converted times average exactly to the previous value", () => {
    const history = [{ uuid: "previous", name: "Previous", timestamp: 1, metrics: { time: 0.2 } }];
    const current = [0.1, 0.2, 0.3].map((value, index) => ({
      id: String(index),
      key: "time",
      value,
      unit: "s",
      start: 0,
      stop: 100,
    }));

    for (const samples of [current, [...current].reverse()]) {
      const [row] = metricRows({ current: samples, history });
      expect(row).toMatchObject({ value: 0.2, delta: 0, trend: [0.2, 0.2] });
    }
  });

  it("does not compare an incompatible measurement with unlabelled history", () => {
    const current = [
      { id: "one", key: "time", value: 14, unit: "bytes", unitMismatch: true as const, start: 0, stop: 1 },
    ];
    const history = [{ uuid: "old", name: "Previous", timestamp: 1, metrics: { time: 10 } }];

    const [row] = metricRows({ current, history });
    expect(row.mixedUnits).toBe(true);
    expect(row.delta).toBeUndefined();
    expect(row.trend).toEqual([]);
    expect(history[0].metrics.time).toBe(10);
  });

  it("should compute metric rows with nearest available previous value", () => {
    expect(metricRows(data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "generate.total.avgMs",
          delta: -40,
          trend: [240, 220, 180],
        }),
        expect.objectContaining({
          key: "browser.heap.usedMb",
          delta: -2,
          trend: [50, 48],
        }),
      ]),
    );
  });

  it("should build one compact summary row per metric key", () => {
    expect(metricSummaryRows(metricRows(data))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "browser.heap.usedMb",
          count: 1,
          totalMs: 48,
          avgMs: 48,
          minMs: 48,
          maxMs: 48,
          group: "browser",
          delta: -2,
          trend: [50, 48],
        }),
        expect.objectContaining({
          key: "generate.total.avgMs",
          count: 1,
          totalMs: 180,
          avgMs: 180,
          minMs: 180,
          maxMs: 180,
          group: "generate",
          delta: -40,
          trend: [240, 220, 180],
        }),
      ]),
    );
  });

  it("should average repeated current samples for summary deltas and trends", () => {
    expect(
      metricSummaryRows(
        metricRows({
          current: [
            { id: "avg-1", key: "generate.total.avgMs", value: 220, start: 0, stop: 220 },
            { id: "avg-2", key: "generate.total.avgMs", value: 180, start: 250, stop: 430 },
            { id: "count", key: "generate.total.count", value: 1, start: 0, stop: 430 },
          ],
          history: [
            {
              uuid: "history-1",
              name: "Older report",
              timestamp: 1000,
              metrics: {
                "generate.total.avgMs": 200,
              },
            },
          ],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        key: "generate.total.avgMs",
        count: 2,
        avgMs: 200,
        delta: 0,
        trend: [200, 200],
      }),
      expect.objectContaining({
        key: "generate.total.count",
        avgMs: 1,
      }),
    ]);
  });

  it("should prefer explicit metric group for summary rows", () => {
    expect(
      metricSummaryRows(
        metricRows({
          current: [
            {
              id: "parser-duration",
              key: "parser.duration.avgMs",
              value: 20,
              start: 0,
              stop: 20,
              unit: "ms",
              group: "backend",
              source: "performance.json",
            },
          ],
          history: [],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        key: "parser.duration.avgMs",
        group: "backend",
        avgMs: 20,
      }),
    ]);
  });

  it("should return sorted drilldown rows for one metric", () => {
    expect(metricHistoryRows(data, "generate.total.avgMs")).toEqual([
      expect.objectContaining({
        uuid: "history-1",
        value: 240,
        delta: undefined,
      }),
      expect.objectContaining({
        uuid: "history-2",
        value: 220,
        delta: -20,
      }),
    ]);
  });

  it.each([
    [["a", "b", "a"], undefined, 2],
    [["a", "a", "a"], "a", 1],
    [["a", undefined, "b"], undefined, undefined],
    [["", "a", "a"], undefined, undefined],
  ] as const)("identifies only known sources for %j", (sources, source, sourceCount) => {
    const current = sources.map((file, i) => ({
      key: "k",
      id: String(i),
      source: file,
      value: i + 1,
      start: i,
      stop: i + 1,
    }));
    const [row] = metricRows({ current, history: [] });
    expect(row).toMatchObject({ source, sourceCount, samples: current, value: 2 });
  });

  it.each([
    [undefined, "ms", true],
    ["ms", undefined, true],
    [undefined, undefined, false],
    ["", undefined, false],
  ] as const)("checks compatibility of %s and %s", (first, second, mixedUnits) => {
    const current = [first, second].map((unit, i) => ({
      key: "k",
      unit,
      id: String(i),
      value: i + 1,
      start: i,
      stop: i + 1,
    }));
    const [row] = metricRows({ current, history: [] });
    expect(row.mixedUnits).toBe(mixedUnits);
    expect(row.trend).toEqual(mixedUnits ? [] : [1.5]);
  });

  it("keeps measurements with malformed source metadata from restored dumps", () => {
    const current = JSON.parse(
      '[{"id":"a","key":"k","source":"a","value":2,"start":0,"stop":2},{"id":"b","key":"k","source":42,"value":4,"start":2,"stop":6}]',
    );
    const [row] = metricRows({ current, history: [] });
    expect(row).toMatchObject({ value: 3, source: undefined, sourceCount: undefined });
  });

  it.each([false, true])("preserves the last matching point at a tied timestamp (reverse %s)", (reverse) => {
    const history = [10, 20].map((value) => ({
      uuid: String(value),
      name: "Report",
      timestamp: 1,
      metrics: { k: value },
    }));
    if (reverse) history.reverse();
    const widget = {
      current: [{ key: "k", id: "i", start: 1, stop: 2, value: 14 }],
      history: [...history, { uuid: "other", name: "Other", timestamp: 2, metrics: { k: NaN } }],
    };
    const [row] = metricRows(widget);
    expect(row.delta).toBe(reverse ? 4 : -6);
    expect(metricHistoryRows(widget, "k").at(-1)?.uuid).toBe(reverse ? "10" : "20");
  });

  it.each([false, true])("keeps conflicting preferences neutral in either order (reverse %s)", (reverse) => {
    const current = (["higher", "lower"] as const).map((better, i) => ({
      id: String(i),
      key: "k",
      value: 14,
      start: 0,
      stop: 1,
      better,
    }));
    const [row] = metricRows({
      current: reverse ? current.reverse() : current,
      history: [{ uuid: "p", name: "P", timestamp: 1, metrics: { k: 10 } }],
    });
    expect(row).toMatchObject({ better: "neutral", mixedDirections: true, delta: 4 });
  });

  it("should expose loading and store fetched metrics", async () => {
    let resolveFetch: (value: MetricsWidgetData) => void = () => {};
    fetchReportJsonDataMock.mockReturnValue(
      new Promise<MetricsWidgetData>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    metricsStore.value = { loading: false, error: "stale metrics error", data: undefined };

    const pending = fetchMetricsData();

    expect(metricsStore.value).toEqual({ loading: true, error: undefined, data: undefined });
    resolveFetch(data);
    await pending;
    expect(fetchReportJsonDataMock).toHaveBeenCalledWith("widgets/metrics.json", { bustCache: true });
    expect(metricsStore.value).toEqual({ loading: false, error: undefined, data });
  });

  it("should treat a missing optional widget as empty and expose other fetch errors", async () => {
    fetchReportJsonDataMock.mockRejectedValueOnce(
      new ReportFetchError("missing metrics", new Response(null, { status: 404, statusText: "Not Found" })),
    );

    await fetchMetricsData();
    expect(metricsStore.value).toEqual({ loading: false, error: undefined, data: undefined });

    fetchReportJsonDataMock.mockRejectedValueOnce(new Error("metrics service unavailable"));
    await fetchMetricsData();
    expect(metricsStore.value).toEqual({
      loading: false,
      error: "metrics service unavailable",
      data: undefined,
    });
  });
});
