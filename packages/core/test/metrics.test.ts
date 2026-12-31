import { feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { createHistory } from "../src/history.js";
import { DefaultAllureStore } from "../src/store/store.js";

beforeEach(async () => {
  await feature("metrics");
  await story("perf metrics");
  await label("coverage", "metrics");
});

describe("metrics", () => {
  it("stores, dumps, and restores metric samples", async () => {
    const source = new DefaultAllureStore();

    await source.visitMetrics([
      {
        id: "generate-total",
        key: "generate.total.avgMs",
        value: 123,
        start: 0,
        stop: 1,
      },
    ]);

    expect(await source.allMetrics()).toEqual([
      {
        id: "generate-total",
        key: "generate.total.avgMs",
        value: 123,
        start: 0,
        stop: 1,
      },
    ]);

    const target = new DefaultAllureStore();

    await target.restoreState(source.dumpState());

    expect(await target.allMetrics()).toEqual(await source.allMetrics());
  });

  it("appends a large batch of metric samples in order", async () => {
    const store = new DefaultAllureStore();
    const metric = (value: number) => ({ id: String(value), key: "latency", value, start: 0, stop: 1 });
    const batch = Array.from({ length: 150_000 }, (_, i) => metric(i + 1));

    await store.visitMetrics([metric(0)]);
    await store.visitMetrics(batch, { readerId: "allure2", metadata: { originalFileName: "large-metric.json" } });

    const samples = await store.allMetrics();
    expect(samples.length).toBe(batch.length + 1);
    expect(samples[0]).toEqual(metric(0));
    expect(samples.every((sample, i) => sample.value === i)).toBe(true);
    expect(samples.at(-1)?.source).toBe("large-metric.json");
  });

  it("ignores malformed metric results", async () => {
    const store = new DefaultAllureStore();

    await store.visitMetrics([
      {
        id: "",
        key: "bundle.size",
        value: 10,
        start: 0,
        stop: 1,
      },
      {
        id: "missing-key",
        key: "",
        value: 10,
        start: 0,
        stop: 1,
      },
      {
        id: "missing-timing",
        key: "bundle.size",
        value: 10,
        start: Number.NaN,
        stop: 1,
      },
      {
        id: "non-finite-value",
        key: "bundle.size",
        value: Number.POSITIVE_INFINITY,
        start: 0,
        stop: 1,
      },
      {
        id: "non-finite-start",
        key: "bundle.size",
        value: 10,
        start: Number.NEGATIVE_INFINITY,
        stop: 1,
      },
      {
        id: "non-finite-stop",
        key: "bundle.size",
        value: 10,
        start: 0,
        stop: Number.NaN,
      },
      {
        id: "valid",
        key: "bundle.size",
        value: 0,
        start: 0,
        stop: 1,
      },
    ]);

    expect(await store.allMetrics()).toEqual([
      {
        id: "valid",
        key: "bundle.size",
        value: 0,
        start: 0,
        stop: 1,
      },
    ]);
  });

  it.each(["ms", "s"])("combines raw and restored measurements in the configured unit %s", async (unit) => {
    const metrics = { metrics: { duration: { title: "Duration", unit, better: "lower" as const } } };
    const source = new DefaultAllureStore({
      metrics: { metrics: { duration: { title: "Reading", unit: "s", better: "lower" } } },
    });
    const sample = { id: "first", key: "duration", value: 0.014, start: 12, stop: 26 };
    await source.visitMetrics([sample]);
    const dump = source.dumpState();
    const target = new DefaultAllureStore({ metrics });
    const raw = { ...sample, id: "second", unit: "ms", value: 16 };

    await target.restoreState(dump);
    await target.visitMetrics([raw]);
    const samples = await target.allMetrics();

    expect(samples).toEqual([
      { ...sample, unit, value: unit === "ms" ? 14 : 0.014, title: "Reading", better: "lower" },
      { ...raw, unit, value: unit === "ms" ? 16 : 0.016, title: "Duration", better: "lower" },
    ]);
    expect(createHistory("report", "Report", [], [], "", samples).metrics).toEqual({
      duration: unit === "ms" ? 15 : 0.015,
    });
    expect(dump.metrics?.[0]).toMatchObject({ value: 0.014, unit: "s" });

    const restored = new DefaultAllureStore({ metrics });
    await restored.restoreState(target.dumpState());
    expect(await restored.allMetrics()).toEqual(samples);
  });

  it("preserves unlabelled dumps until the same key also has a known unit", async () => {
    const source = new DefaultAllureStore();
    const sample = { id: "first", key: "time", value: 14, start: 0, stop: 14 };
    await source.visitMetrics([sample]);
    const report = new DefaultAllureStore({
      metrics: { metrics: { time: { title: "Time", unit: "ms", better: "lower" } } },
    });

    await report.restoreState(source.dumpState());
    expect(await report.allMetrics()).toEqual([sample]);
    expect(createHistory("old", "Old", [], [], "", await report.allMetrics()).metrics).toEqual({ time: 14 });

    await report.visitMetrics([{ ...sample, id: "second", unit: "ms" }]);
    expect(createHistory("mixed", "Mixed", [], [], "", await report.allMetrics()).metrics).toEqual({});
  });

  it("rechecks incompatible samples against the receiving report's unit", async () => {
    const store = new DefaultAllureStore({
      metrics: { metrics: { time: { title: "Time", unit: "ms", better: "lower" } } },
    });
    await store.visitMetrics([{ id: "one", key: "time", unit: "bytes", value: 14, start: 0, stop: 1 }]);

    expect(createHistory("report", "Report", [], [], "", await store.allMetrics()).metrics).toEqual({});
    const other = new DefaultAllureStore({
      metrics: { metrics: { time: { title: "Size", unit: "bytes", better: "lower" } } },
    });
    await other.restoreState(store.dumpState());

    expect(createHistory("other", "Other", [], [], "", await other.allMetrics()).metrics).toEqual({ time: 14 });
    expect(createHistory("report", "Report", [], [], "", await store.allMetrics()).metrics).toEqual({});
  });

  it("keeps measurements from both dumps but omits keys with different units from history", async () => {
    const report = new DefaultAllureStore();

    for (const [unit, value] of [
      ["ms", 14],
      ["s", 0.014],
    ] as const) {
      const source = new DefaultAllureStore({
        metrics: { metrics: { duration: { title: "Duration", unit, better: "lower" } } },
      });

      await source.visitMetrics([{ id: unit, key: "duration", value, start: 0, stop: 14 }]);
      await report.restoreState(source.dumpState());
    }

    await report.visitMetrics([{ id: "errors", key: "errors", value: 0, start: 0, stop: 1 }]);

    const samples = await report.allMetrics();

    expect(samples).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "duration", unit: "ms", value: 14 }),
        expect.objectContaining({ key: "duration", unit: "s", value: 0.014 }),
      ]),
    );
    expect(createHistory("report", "Report", [], [], "", samples).metrics).toEqual({ errors: 0 });
  });

  it("writes average metric values into history metrics", () => {
    const historyPoint = createHistory("report-1", "Report", [], [], "", [
      {
        id: "first",
        key: "generate.total.avgMs",
        value: 200,
        start: 0,
        stop: 1,
      },
      {
        id: "second",
        key: "generate.total.avgMs",
        value: 150,
        start: 1,
        stop: 2,
      },
      {
        id: "lint",
        key: "lint.errors",
        value: 0,
        start: 2,
        stop: 3,
      },
    ]);

    expect(historyPoint.metrics).toEqual({
      "generate.total.avgMs": 175,
      "lint.errors": 0,
    });
  });
});
