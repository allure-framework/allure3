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
