import { expect, it, vi } from "vite-plus/test";

import { readXcResultBundle } from "../src/xcresult/index.js";
import { xcresulttool } from "../src/xcresult/xcresulttool/cli.js";
import { mockVisitor } from "./utils.js";

vi.mock("../src/xcresult/bundle.js", () => ({
  IS_MAC: true,
  isXcResultBundle: async () => true,
}));
vi.mock("../src/xcresult/xcresulttool/cli.js", () => ({
  version: async () => "xcresulttool version 22000",
  xcresulttool: vi.fn(),
}));

const value = (_value: string) => ({ _value });
const list = (..._values: unknown[]) => ({ _values });

const readTests = async (
  activities: unknown[],
  duration: string,
  devices: (string | undefined)[],
  bounds: { startedTime?: unknown; endedTime?: unknown } = {},
) => {
  const actions = devices.map((device, i) => ({
    ...bounds,
    runDestination:
      device === undefined
        ? undefined
        : {
            displayName: value("Device 1"),
            localComputerRecord: { name: value("Builder") },
            targetDeviceRecord: { identifier: value(device) },
          },
    actionResult: { testsRef: { id: value(`plan-${i}`) } },
  }));
  const test = {
    _type: { _name: "ActionTestSummary" },
    name: value("checkout"),
    testStatus: value("Success"),
    duration: value(duration),
    activitySummaries: list(...activities),
  };
  vi.mocked(xcresulttool).mockResolvedValueOnce({ actions: list(...actions) });
  for (const _action of actions) {
    vi.mocked(xcresulttool).mockResolvedValueOnce({
      summaries: list({ testableSummaries: list({ tests: list(test) }) }),
    });
  }

  const visitor = mockVisitor();
  expect(await readXcResultBundle(visitor, "results.xcresult")).toBe(true);
  expect(visitor.visitTestResult.mock.calls).toHaveLength(devices.length);
  return visitor.visitTestResult.mock.calls.map(([result]) => result);
};

const readTest = async (activities: unknown[], duration = "1.25", device?: string) =>
  (await readTests(activities, duration, [device]))[0];

it("anchors the test at the earliest nested activity and keeps XCTest's duration", async () => {
  const result = await readTest([
    { start: value("2026-01-01T00:00:01.000Z") },
    { subactivities: list({ start: value("2026-01-01T00:00:00.125Z"), finish: value("2026-01-01T00:00:00.900Z") }) },
  ]);
  const start = Date.UTC(2026, 0, 1, 0, 0, 0, 125);
  expect(result).toMatchObject({ start, stop: start + 1250, duration: 1250 });
  expect(result.labels).not.toContainEqual(expect.objectContaining({ name: "thread" }));
});

it.each([
  ["missing activities", [], "1"],
  ["ambiguous local time", [{ start: value("2026-11-01T01:30:00") }], "1"],
  ["invalid date", [{ start: value("bad") }], "1"],
  ["epoch placeholder", [{ start: value("1970-01-01T00:00:00Z") }], "1"],
  ["missing duration", [{ start: value("2026-01-01T00:00:00Z") }], ""],
  [
    "finish before first start",
    [{ finish: value("2026-01-01T00:00:00Z") }, { start: value("2026-01-01T00:00:01Z") }],
    "1",
  ],
  ["negative duration", [{ start: value("2026-01-01T00:00:00Z") }], "-1"],
  ["reversed activity", [{ start: value("2026-01-01T00:00:01Z"), finish: value("2026-01-01T00:00:00Z") }], "1"],
  ["conflicting duration", [{ start: value("2026-01-01T00:00:00Z"), finish: value("2026-01-01T00:00:02Z") }], "1"],
] as const)("keeps test boundaries unknown for %s", async (_, activities, duration) => {
  const result = await readTest([...activities], duration);
  expect(result.start).toBeUndefined();
  expect(result.stop).toBeUndefined();
});

it.each([{ startedTime: value("2026-01-01T12:00:21Z") }, { endedTime: value("2026-01-01T12:00:21Z") }])(
  "rejects an estimate outside the action %#",
  async (bounds) => {
    const [result] = await readTests([{ start: value("2026-01-01T12:00:20Z") }], "20", ["a"], bounds);
    expect(result.start).toBeUndefined();
    expect(result.stop).toBeUndefined();
    expect(result.duration).toBe(20000);
  },
);

it("checks offset-aware activity times against inclusive action boundaries", async () => {
  const [result] = await readTests(
    [{ start: value("2026-11-01T01:59:00-0400") }, { start: value("2026-11-01T01:01:00-05:00") }],
    "120",
    ["a"],
    {
      startedTime: value("2026-11-01T05:59:00Z"),
      endedTime: value("2026-11-01T06:01:00Z"),
    },
  );
  expect(result).toMatchObject({ start: Date.UTC(2026, 10, 1, 5, 59), stop: Date.UTC(2026, 10, 1, 6, 1) });
});

it("keeps the host and distinguishes identically named targets across repeated runs", async () => {
  const results = await readTests([{ start: value("2026-01-01T00:00:01Z") }], "1", [
    "device-a",
    "device-b",
    "device-a",
    "",
  ]);
  const lanes = results.map(({ labels }) => {
    expect(labels).toContainEqual({ name: "host", value: "Builder" });
    return labels?.find(({ name }) => name === "thread")?.value;
  });
  expect(JSON.stringify(results)).not.toContain("device-");
  expect(lanes[0]).toBeTruthy();
  expect(lanes[0]).toEqual(lanes[2]);
  expect(lanes[0]).not.toEqual(lanes[1]);
  expect(lanes[3]).toBeTruthy();
  expect(lanes[0]).not.toEqual(lanes[3]);
});

it("respects an explicit thread label", async () => {
  const result = await readTest([{ title: value("allure.label.thread:worker") }], "1", "a");
  expect(result.labels?.filter(({ name }) => name === "thread")).toEqual([{ name: "thread", value: "worker" }]);
});
