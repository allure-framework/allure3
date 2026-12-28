import AwesomePlugin from "@allurereport/plugin-awesome";
import ClassicPlugin from "@allurereport/plugin-classic";
import DashboardPlugin from "@allurereport/plugin-dashboard";
import { expect, test } from "@playwright/test";
import { Status } from "allure-js-commons";

import { bootstrapReport } from "../utils/index.js";

const buildReport = (durations: number[]) =>
  bootstrapReport({
    rawTestResults: durations.map((duration, index) => ({
      uuid: String(index),
      name: `test ${index}`,
      fullName: `suite.test ${index}`,
      status: Status.PASSED,
      start: 1000,
      stop: 1000 + duration,
    })),
    reportConfig: {
      plugins: [
        { id: "awesome", enabled: true, plugin: new AwesomePlugin({ singleFile: false }), options: {} },
        { id: "classic", enabled: true, plugin: new ClassicPlugin({ singleFile: false }), options: {} },
        { id: "dashboard", enabled: true, plugin: new DashboardPlugin({ singleFile: false }), options: {} },
      ],
    },
  });

type Range = { label: string; count: number; tick?: RegExp };

const longDurations = [
  350, 1000, 30000, 72000, 73000, 90000, 120000, 150000, 180000, 210000, 240000, 260000, 280000, 300000, 330000, 360000,
];
const minuteRanges = [
  { label: "350ms - 1m 12s", count: 4 },
  { label: "1m 12s - 2m 24s", count: 3 },
  { label: "2m 24s - 3m 36s", count: 3 },
  { label: "3m 36s - 4m 48s", count: 3 },
  { label: "4m 48s - 6m 0s", count: 3 },
];

const examples: { name?: string; durations: number[]; ranges: Range[] }[] = [
  { name: "adjacent minute ranges with whole milliseconds", durations: longDurations, ranges: minuteRanges },
  {
    name: "adjacent minute ranges with fractional milliseconds",
    durations: longDurations.map((ms) => ms + 0.125),
    ranges: minuteRanges,
  },
  {
    durations: [1234.125, 1235.125],
    ranges: [
      { label: "1234.125ms - 1234.125ms", count: 1 },
      { label: "1235.125ms - 1235.125ms", count: 1 },
    ],
  },
  {
    durations: [999.5, 1999.5],
    ranges: [
      { label: "1s 0ms - 1s 200ms", count: 1 },
      { label: "1s 804ms - 2s 0ms", count: 1 },
    ],
  },
  {
    durations: [60000, 60001],
    ranges: [
      { label: "60000ms - 60000ms", count: 1 },
      { label: "60001ms - 60001ms", count: 1 },
    ],
  },
  { durations: [999, 999.5], ranges: [{ label: "999ms - 999.5ms", count: 2 }] },
  { durations: [60000.5, 60001], ranges: [{ label: "60000.5ms - 60001ms", count: 2 }] },
  {
    durations: [0, 1.5],
    ranges: [
      { label: "0ms - 0ms", count: 1 },
      { label: "1ms - 1.5ms", count: 1 },
    ],
  },
  {
    durations: [0, 1],
    ranges: [
      { label: "0s - 0s", count: 1 },
      { label: "1ms - 1ms", count: 1 },
    ],
  },
  {
    durations: [60000, 60000.5, 60005],
    ranges: [
      { label: "60000ms - 60001ms", count: 2 },
      { label: "60004ms - 60005ms", count: 1 },
    ],
  },
  {
    durations: [60000, 60000.999755859375, 60001],
    ranges: [
      { label: "60000ms - 60000.999755859375ms", count: 2, tick: /^60000ms - 60000\.999\d+ms$/ },
      { label: "60001ms - 60001ms", count: 1 },
    ],
  },
  {
    durations: [60000, 120000],
    ranges: [
      { label: "1m 0s - 1m 12s", count: 1 },
      { label: "1m 48s - 2m 0s", count: 1 },
    ],
  },
];

for (const { durations, ranges, name = `${durations.join(", ")} ms` } of examples) {
  test(`duration histograms show distinct ranges for ${name}`, async ({ page }) => {
    const report = await buildReport(durations);
    try {
      await page.setViewportSize({ width: 1580, height: 1040 });
      for (const path of ["awesome/index.html#/charts", "classic/index.html#graphs", "dashboard/index.html"]) {
        await page.goto(new URL(path, report.url).href);
        const widget = page
          .locator("[data-drop-shadow]")
          .filter({ has: page.getByText("Durations histogram", { exact: true }) });
        const chart = widget.locator("svg").filter({ has: page.getByTestId("hover-rect") });
        const labels = chart.locator("text").filter({ hasText: " - " });
        await expect(labels).toHaveText(ranges.map(({ label, tick }) => tick ?? label));
        const bars = chart.getByTestId("hover-rect");
        await expect(bars).toHaveCount(ranges.length);
        const bounds = await chart.boundingBox();
        const tooltip = page.getByTestId("chart-tooltip");
        for (const [index, { label, count }] of ranges.entries()) {
          const tick = await labels.nth(index).boundingBox();
          expect(tick!.y + tick!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height + 1);
          const bar = bars.nth(index);
          await expect(bar).toHaveAttribute("aria-label", label);
          const checkTooltip = async () => {
            await expect(tooltip.getByText(label, { exact: true })).toBeVisible();
            await expect(tooltip.getByText(String(count), { exact: true })).toBeVisible();
          };
          await bar.hover();
          await checkTooltip();
          await page.mouse.move(0, 0);
          await expect(tooltip).not.toBeVisible();
          await bar.focus();
          await checkTooltip();
          await page.keyboard.press("Escape");
          await expect(tooltip).not.toBeVisible();
        }
      }
    } finally {
      await report.shutdown();
    }
  });
}

test("narrow duration histograms keep labels apart and expose every range on hover and focus", async ({ page }) => {
  const report = await buildReport([60000, 60000.5, 60001, 60002, 60003, 60004]);
  const ranges = ["60000ms - 60000.5ms", "60001ms", "60002ms", "60003ms", "60004ms"];
  try {
    await page.setViewportSize({ width: 600, height: 900 });
    await page.goto(new URL("dashboard/index.html", report.url).href);
    const chart = page.locator("svg").filter({ hasText: /6000[0-4]ms/ });
    const bars = chart.getByTestId("hover-rect");
    await expect(bars).toHaveCount(ranges.length);

    const labels = chart.locator("text").filter({ hasText: /6000[0-4]ms/ });
    const boxes = await labels.evaluateAll((ticks) => ticks.map((t) => t.getBoundingClientRect().toJSON()));
    expect(boxes.length).toBeGreaterThan(0);
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right);
    }

    const tooltip = page.getByTestId("chart-tooltip");
    await bars.first().focus();
    for (const [i, range] of ranges.entries()) {
      if (i > 0) {
        await page.keyboard.press("Tab");
      }
      await expect(bars.nth(i)).toBeFocused();
      await expect(tooltip).toContainText(range);
    }
    await page.keyboard.press("Escape");
    await expect(tooltip).not.toBeVisible();
    await expect(bars.last()).toBeFocused();

    for (const [i, range] of ranges.entries()) {
      await bars.nth(i).hover();
      await expect(tooltip).toContainText(range);
    }
  } finally {
    await report.shutdown();
  }
});

test("the Dashboard histogram keeps both ranges accessible with four-digit counts at 320 px", async ({ page }) => {
  const report = await buildReport([...Array.from({ length: 1000 }, () => 1), 1.5, 2]);
  try {
    await page.setViewportSize({ width: 320, height: 850 });
    await page.goto(new URL("dashboard/index.html", report.url).href);
    await page.getByLabel("1ms - 1.5ms", { exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("2ms - 2ms", { exact: true })).toBeFocused();
    await expect(page.getByTestId("chart-tooltip").getByText("1", { exact: true })).toBeVisible();
  } finally {
    await report.shutdown();
  }
});
