import { expect, test, type Page } from "@playwright/test";
import { metric, Status } from "allure-js-commons";

import { bootstrapReport } from "../test/allure-awesome/utils/index.js";

const testCount = 10_000;

const measureNavigation = async (page: Page, url: string) => {
  await page.goto(url, { waitUntil: "commit" });

  // Use the browser clock. Each wait ends on the first frame with the expected content.
  const tree = await page.waitForFunction(() =>
    document.querySelector('[data-testid="tree-section-title"]')?.getClientRects().length ? performance.now() : 0,
  );

  const startTimeline = await page.evaluate(() => {
    const start = performance.now();
    location.hash = "timeline";
    return start;
  });
  const timeline = await page.waitForFunction(
    ({ count, start }) => {
      const bars = document.querySelectorAll<SVGRectElement>('[data-testid="timeline-segment"]');
      return bars.length === count && bars[count - 1].width.baseVal.value > 0 ? performance.now() - start : 0;
    },
    { count: testCount, start: startTimeline },
  );

  const startResult = await page.locator('[data-test-result-name="Test 0"]').evaluate((bar) => {
    const href = bar.closest("a")?.getAttribute("href");
    if (!href) {
      throw new Error("Missing test result link on the Timeline segment");
    }
    const start = performance.now();
    location.href = href;
    return start;
  });
  const result = await page.waitForFunction(
    (start) =>
      document.querySelector('[data-testid="test-result-info-title"]')?.textContent === "Test 0"
        ? performance.now() - start
        : 0,
    startResult,
  );

  return { tree: await tree.jsonValue(), timeline: await timeline.jsonValue(), testResult: await result.jsonValue() };
};

test("measures Awesome navigation with 10,000 tests on one thread", async ({ browser }) => {
  const report = await bootstrapReport({
    reportConfig: { name: "Awesome UI measurements" },
    rawTestResults: Array.from({ length: testCount }, (_, index) => {
      const start = 1_700_000_000_000 + index * 20;
      return {
        uuid: `test-${index}`,
        name: `Test ${index}`,
        fullName: `suite.test${index}`,
        status: Status.PASSED,
        start,
        stop: start + 10,
        labels: [
          { name: "suite", value: `Suite ${index % 10}` },
          { name: "host", value: "host" },
          { name: "thread", value: "worker" },
        ],
      };
    }),
  });

  try {
    const samples = [];
    // Warm up the server once. Give each measured run an empty browser cache and a fresh report state.
    for (let i = 0; i < 4; i++) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      try {
        const timings = await measureNavigation(page, report.url);
        if (i > 0) {
          samples.push(timings);
        }
      } finally {
        await page.close();
      }
    }

    await test.info().attach("Navigation samples (ms)", {
      body: JSON.stringify({ browser: browser.version(), testCount, samples }, null, 2),
      contentType: "application/json",
    });

    for (const key of ["tree", "timeline", "testResult"] as const) {
      const times = samples.map((sample) => sample[key]).sort((a, b) => a - b);
      expect(times[0]).toBeGreaterThan(0);
      await metric(`allure.report.ui.awesome.${key}`, times[1]);
    }
  } finally {
    await report.shutdown();
  }
});
