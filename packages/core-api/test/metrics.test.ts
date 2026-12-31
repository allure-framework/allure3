import { describe, expect, it } from "vite-plus/test";

import {
  averageMetricSamples,
  buildMetricHierarchy,
  metricChange,
  resolveMetricSamples,
  validateMetricsConfig,
  type MetricDefinition,
  type ResolvableMetric,
} from "../src/metrics.js";

const definition = (parent?: string): MetricDefinition => ({
  title: "Operation",
  unit: "ms",
  better: "lower",
  ...(parent === undefined ? {} : { parent }),
});

describe("configured metric units", () => {
  const sample = { id: "one", key: "time", start: 17, stop: 31, value: 0.014, unit: "s" };
  const config = (unit: string) => ({ metrics: { time: { ...definition(), unit } } });

  it.each([
    [0.014, "s", "ms", 14],
    [90, "s", "min", 1.5],
    [0.5, "h", "ms", 1800000],
    [0.125, "ns", "µs", 0.000125],
    [14, "ms", "s", 0.014],
    [1.001, "s", "ms", 1001],
    [1.2e-7, "s", "ns", 120],
    [0.0002, "us", "ms", 2e-7],
    [2e-10, "s", "ms", 2e-7],
    [0, "us", "s", 0],
    [-3, "ms", "µs", -3000],
    [1750, "μs", "ms", 1.75],
    [42, "µs", "us", 42],
  ] as const)("converts %s %s to %s without changing event times", (value, unit, target, expected) => {
    const input = { ...sample, value, unit };
    const [resolved] = resolveMetricSamples([input], config(target));

    expect(resolved).toEqual({ ...sample, ...definition(), value: expected, unit: target });
    expect(input).toEqual({ ...sample, value, unit });
  });

  it("uses the configured unit for unlabelled raw numbers and matches only the exact key", () => {
    const other = { ...sample, key: "time.child" };
    const values = resolveMetricSamples([{ ...sample, unit: undefined }, { ...sample, unit: "" }, other], config("ms"));

    expect(values).toEqual([{ ...sample, ...definition() }, { ...sample, ...definition() }, other]);
  });

  it.each([
    [14, "bytes"],
    [14, "MS"],
    [14, "constructor"],
    [Number.MAX_VALUE, "s"],
    [Number.MIN_VALUE, "ns"],
  ] as const)("keeps %s %s out of a millisecond series if conversion is unsafe", (value, unit) => {
    const samples = resolveMetricSamples([{ ...sample, value, unit }], config("ms"));
    expect(samples[0]).toMatchObject({ unit, value });
    expect(averageMetricSamples(samples).averages.has("time")).toBe(false);
    expect(averageMetricSamples([...samples, { ...sample, unit: "ms" }]).mixedUnits.has("time")).toBe(true);
  });
});

describe("metric averages", () => {
  const sample = (id: string, value: number, unit?: string) => ({
    id,
    key: "duration",
    value,
    unit,
    start: 0,
    stop: 1,
  });

  it("averages decimal seconds independently of input order", () => {
    const values = [0.1, 0.2, 0.3].map((value, index) => sample(String(index), value, "s"));

    expect(averageMetricSamples(values).averages.get("duration")).toBe(0.2);
    expect(averageMetricSamples(values.reverse()).averages.get("duration")).toBe(0.2);
  });

  it("keeps fractional nanoseconds when averaging converted durations", () => {
    const config = { metrics: { duration: { ...definition(), unit: "s" } } };
    const values = resolveMetricSamples([sample("a", 1, "ns"), sample("b", 2, "ns")], config);
    expect(averageMetricSamples(values).averages.get("duration")).toBe(1.5e-9);

    const repeats = [0.1, 0.3, 1].map((value, index) => sample(String(index), value, "s"));
    expect(averageMetricSamples(repeats).averages.get("duration")).toBe(14 / 30);
    expect(averageMetricSamples(repeats.reverse()).averages.get("duration")).toBe(14 / 30);
  });

  it("ignores rounding noise in older time averages without masking a measured change", () => {
    const previous = (0.3 + 0.2 + 0.1) / 3;

    expect(metricChange(0.2, previous, "s")).toEqual({ delta: 0, percent: 0 });
    expect(metricChange(0.2, previous, "ratio").delta).toBeGreaterThan(0);
    expect(metricChange(0.200000000000001, previous, "s").delta).toBeGreaterThan(0);
    expect(metricChange(0.1, 0.0999999999999998, "s").delta).toBeGreaterThan(0);
    expect(metricChange(1e-24, 0, "s")).toEqual({ delta: 1e-24, percent: Number.NaN });
    expect(metricChange(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1, "ns").delta).toBe(1);
  });

  it("keeps equal fractional times unchanged even if the stored time rounds to a whole nanosecond", () => {
    const time = 123_456_789_012_345.1;
    expect(metricChange(time, time, "ns").delta).toBe(0);
  });

  it("keeps the average finite when adding two converted durations would overflow", () => {
    const measurements = resolveMetricSamples([sample("a", 1e305, "s"), sample("b", 1e305, "s")], {
      metrics: { duration: definition() },
    });

    expect(averageMetricSamples(measurements).averages.get("duration")).toBe(1e308);
  });

  it("averages only finite samples and treats omitted and empty units alike", () => {
    const { averages, mixedUnits } = averageMetricSamples([
      sample("a", 0),
      sample("b", 2, ""),
      sample("ignored", Number.NaN, "s"),
    ]);

    expect(averages.get("duration")).toBe(1);
    expect(mixedUnits.size).toBe(0);
  });

  it.each([undefined, "MS", "s"])("excludes the entire key when one unit differs from ms (%s)", (unit) => {
    const { averages, mixedUnits } = averageMetricSamples([
      sample("a", 14, "ms"),
      sample("b", 14, unit),
      sample("c", 14, "ms"),
    ]);

    expect(averages.has("duration")).toBe(false);
    expect(mixedUnits.has("duration")).toBe(true);
  });
});

describe("performance metric hierarchy", () => {
  it("builds explicit parent links independently of key prefixes, groups and definition order", () => {
    const metrics = {
      "prepare": definition("render"),
      "run.read": definition("run"),
      "render": { ...definition("run"), group: "another group" },
      "run": definition(),
      "run.unrelated": definition(),
    };
    const original = structuredClone(metrics);
    const expected = [
      {
        key: "run",
        children: [
          { key: "render", children: [{ key: "prepare", children: [] }] },
          { key: "run.read", children: [] },
        ],
      },
      { key: "run.unrelated", children: [] },
    ];
    expect(buildMetricHierarchy({ metrics })).toEqual(expected);
    expect(buildMetricHierarchy({ metrics: Object.fromEntries(Object.entries(metrics).reverse()) })).toEqual(expected);
    expect(metrics).toEqual(original);
  });

  it("retains the full configured chain without requiring measured results or inventing values", () => {
    expect(buildMetricHierarchy({ metrics: { a: definition(), b: definition("a"), c: definition("b") } })).toEqual([
      { key: "a", children: [{ key: "b", children: [{ key: "c", children: [] }] }] },
    ]);
    expect(buildMetricHierarchy()).toEqual([]);
  });

  it("handles prototype-like keys as ordinary keys", () => {
    const metrics = JSON.parse(
      '{"__proto__":{"title":"Root","unit":"ms","better":"lower"},"constructor":{"title":"Child","unit":"ms","better":"lower","parent":"__proto__"}}',
    );
    expect(() => validateMetricsConfig({ metrics })).not.toThrow();
    expect(buildMetricHierarchy({ metrics })).toEqual([
      { key: "__proto__", children: [{ key: "constructor", children: [] }] },
    ]);
  });

  it("matches parent keys exactly without trimming or inferring a hierarchy from names", () => {
    const metrics = { " root ": definition(), "root.child": definition(" root ") };
    expect(() => validateMetricsConfig({ metrics })).not.toThrow();
    expect(buildMetricHierarchy({ metrics })).toEqual([
      { key: " root ", children: [{ key: "root.child", children: [] }] },
    ]);
  });

  it("validates deeply nested hierarchies without recursive traversal", () => {
    const metrics = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, i) => [String(i), definition(i ? String(i - 1) : undefined)]),
    );
    expect(() => validateMetricsConfig({ metrics })).not.toThrow();
  });

  it.each([undefined, {}, { metrics: { root: definition() } }])("accepts existing flat config %j", (config) => {
    expect(() => validateMetricsConfig(config)).not.toThrow();
  });

  it.each(["", null, 123])("rejects invalid parent %j", (parent) => {
    const config = { metrics: { child: { ...definition(), parent } } };
    expect(() => validateMetricsConfig(config as unknown as Parameters<typeof validateMetricsConfig>[0])).toThrow(
      'metrics.metrics["child"].parent must be a non-empty metric key',
    );
  });

  it("rejects a missing parent, including inherited object properties", () => {
    for (const parent of ["missing", "constructor", "__proto__"]) {
      expect(() => validateMetricsConfig({ metrics: { child: definition(parent) } })).toThrow("Unknown parent");
    }
  });

  it("rejects self-parenting and cycles even when there are no measured results", () => {
    expect(() => validateMetricsConfig({ metrics: { root: definition("root") } })).toThrow("its own parent");
    expect(() =>
      validateMetricsConfig({
        metrics: {
          a: definition("b"),
          b: definition("c"),
          c: definition("a"),
          leaf: definition("b"),
          unrelated: definition(),
          reachable: definition("unrelated"),
        },
      }),
    ).toThrow('Cyclic metric parents: "a", "b", "c", "leaf"');
  });

  it("keeps samples flat and preserves repeated measurements independently of configured parents", () => {
    const samples: ResolvableMetric[] = [
      { id: "one", key: "read", value: 2, start: 1, stop: 3 },
      { id: "two", key: "read", value: 4, start: 2, stop: 6 },
    ];
    const original = structuredClone(samples);
    const resolved = resolveMetricSamples(samples, { metrics: { read: definition("run"), run: definition() } });
    expect(resolved).toEqual(samples.map((sample) => ({ ...sample, title: "Operation", unit: "ms", better: "lower" })));
    expect(samples).toEqual(original);
  });

  it("resolves metric and group metadata only from own config properties", () => {
    const sample = { id: "one", key: "constructor", group: "__proto__", value: 2, start: 1, stop: 3 };
    expect(resolveMetricSamples([sample])).toEqual([sample]);
    const metrics = JSON.parse('{"constructor":{"title":"Own metric","unit":"ms","better":"lower"}}');
    const groups = JSON.parse('{"__proto__":{"title":"Own group"}}');
    expect(resolveMetricSamples([sample], { metrics, groups })).toEqual([
      { ...sample, title: "Own metric", unit: "ms", better: "lower", groupTitle: "Own group" },
    ]);
  });
});
