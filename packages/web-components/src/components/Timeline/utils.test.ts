import { scaleLinear, scaleUtc } from "d3-scale";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineChartData } from "./types";
import { fitTimeTicks, toTimelineData } from "./utils";

describe("toTimelineData", () => {
  const attempt = {
    id: "a",
    name: "First",
    host: "host",
    thread: "worker",
    status: "failed",
    flaky: false,
    isRetry: true,
    retryHash: "retry-hash",
    start: 10.25,
    duration: 0.5,
  } as const;

  it("keeps the first attempt as the link and deduplicates only IDs with their own segment", () => {
    const other = { ...attempt, id: "b", name: "Second", status: "passed", isRetry: false } as const;
    const [row] = toTimelineData(
      [attempt, other, { ...attempt, name: "Duplicate" }, { ...attempt, start: 12 }, { ...other, start: 12 }],
      "timeline",
    );

    expect(row.segments).toEqual([
      expect.objectContaining({
        id: "a",
        testResultId: "a",
        labelGroup: ["First", "Second"],
        timeRange: [10.25, 10.75],
        status: "failed",
        isRetry: true,
      }),
      expect.objectContaining({ id: "b", labelGroup: ["Second"], timeRange: [12, 12.5] }),
    ]);
  });

  it("matches both endpoints within a host and thread, preserving row and segment order", () => {
    const rows = toTimelineData(
      [
        attempt,
        { ...attempt, host: "other" },
        { ...attempt, thread: "other" },
        { ...attempt, id: "same-start", duration: 0.75 },
        { ...attempt, id: "same-stop", start: 10, duration: 0.75 },
      ],
      "timeline",
    );

    expect(rows.map(({ name, segments }) => [name, segments.map(({ id }) => id)])).toEqual([
      ["worker", ["a", "same-start", "same-stop"]],
      ["worker", ["a"]],
      ["other", ["a"]],
    ]);
  });

  it("does not merge attempts with missing end times", () => {
    const [row] = toTimelineData(
      [
        { ...attempt, duration: undefined },
        { ...attempt, id: "b", duration: undefined },
      ],
      "timeline",
    );

    expect(row.segments.map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("keeps all 10,000 sequential setups in a single fixture lane", () => {
    const data: TimelineChartData = Array.from({ length: 10_000 }, (_, i) => ({
      id: `setup-${i}`,
      name: "Set up worker",
      status: "passed",
      host: "host",
      thread: "worker",
      start: i,
      duration: 1,
      fixture: { type: "before", lane: 0, owners: [{ id: `test-${i}`, name: `Test ${i}` }] },
    }));

    const rows = toTimelineData(data, "timeline");

    expect(rows).toHaveLength(1);
    expect(rows[0].segments).toHaveLength(data.length);
    expect(rows[0].segments.at(-1)).toMatchObject({ id: "fixture/setup-9999", testResultId: "test-9999" });
  });

  it("keeps retry attempts with the same canonical retryHash as separate timeline segments", () => {
    const timelineData: TimelineChartData = [
      {
        id: "old-attempt",
        name: "old attempt",
        status: "failed",
        flaky: false,
        isRetry: true,
        start: 100,
        duration: 10,
        retryHash: "retry-hash",
        host: "host",
        thread: "thread",
      },
      {
        id: "latest-attempt",
        name: "latest attempt",
        status: "passed",
        flaky: false,
        isRetry: false,
        start: 200,
        duration: 10,
        retryHash: "retry-hash",
        host: "host",
        thread: "thread",
      },
    ];

    const groups = toTimelineData(timelineData, "timeline");

    expect(groups).toHaveLength(1);
    expect(groups[0].segments).toEqual([
      expect.objectContaining({
        id: "old-attempt",
        label: "old attempt",
        testResultId: "old-attempt",
        isRetry: true,
      }),
      expect.objectContaining({
        id: "latest-attempt",
        label: "latest attempt",
        testResultId: "latest-attempt",
        isRetry: false,
      }),
    ]);
  });
});

describe("fitTimeTicks", () => {
  // 18 seconds on a 554px axis: d3 asks for 1s ticks at counts 7..10, which gives 19 overlapping labels
  const scale = scaleLinear().domain([1_000, 19_000]).range([0, 554]);

  it("keeps the default ticks when no spacing is set", () => {
    const ticks = scaleUtc().domain(scale.domain()).ticks(7).map(Number);
    expect(fitTimeTicks(scale, 7)).toEqual(ticks);
    expect(fitTimeTicks(scale, 7, 0)).toEqual(ticks);
  });

  it("drops ticks until labels are at least the given distance apart", () => {
    expect(fitTimeTicks(scale, 10)).toHaveLength(19);

    const ticks = fitTimeTicks(scale, 10, 80);
    const positions = ticks.map((tick) => scale(tick));

    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(Math.floor(554 / 80) + 1);
    positions.slice(1).forEach((position, index) => {
      expect(position - positions[index]).toBeGreaterThanOrEqual(80);
    });
  });

  it("keeps the preferred count when the ticks already fit", () => {
    const wide = scale.copy().range([0, 2000]);

    expect(fitTimeTicks(wide, 7, 80)).toEqual(fitTimeTicks(wide, 7));
  });

  it("keeps the axis tick inside a window shorter than one millisecond", () => {
    expect(fitTimeTicks(scale.copy().domain([10.25, 10.75]), 7)).toEqual([10.25]);
  });
});
