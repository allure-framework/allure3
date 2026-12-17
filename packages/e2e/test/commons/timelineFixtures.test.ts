import AwesomePlugin from "@allurereport/plugin-awesome";
import ClassicPlugin from "@allurereport/plugin-classic";
import { expect, test } from "@playwright/test";
import { Status } from "allure-js-commons";

import { CommonPage } from "../pageObjects/index.js";
import { bootstrapReport, type ReportBootstrap } from "../utils/index.js";

test.describe("execution timeline fixtures", () => {
  let report: ReportBootstrap;
  const name = "test with overlapping teardown";

  test.beforeAll(async () => {
    report = await bootstrapReport({
      reportConfig: {
        plugins: [
          { id: "awesome", enabled: true, options: {}, plugin: new AwesomePlugin({ sections: ["timeline"] }) },
          { id: "classic", enabled: true, options: {}, plugin: new ClassicPlugin() },
        ],
      },
      rawTestResults: [
        {
          uuid: "fixture-owner",
          name,
          fullName: name,
          status: Status.PASSED,
          start: 1000,
          stop: 3000,
          labels: [
            { name: "host", value: "host" },
            { name: "thread", value: "worker" },
          ],
        },
      ],
      rawTestResultContainers: [
        {
          children: ["fixture-owner"],
          befores: [{ name: "prepare service", status: "passed", start: 500, stop: 900 }],
          afters: [{ name: "close service", status: "broken", start: 1800, stop: 2500 }],
        },
      ],
    });
  });
  test.afterAll(async () => report?.shutdown());

  for (const frontend of ["awesome", "classic"]) {
    test(`${frontend} zooms on the first drag and restores the full time range`, async ({ page }) => {
      await page.goto(`${report.url}/${frontend}/index.html#timeline`);
      const bars = page.getByTestId("timeline-segment");
      await expect(bars).toHaveCount(3);

      // Select 1250–1625 ms, inside the attempt and between both fixture intervals.
      const graph = await page.locator('[data-label="graph-selection"]').boundingBox();
      if (!graph) {
        throw new Error("Missing Timeline graph");
      }
      await page.mouse.move(graph.x + graph.width * 0.3, graph.y + 1);
      await page.mouse.down();
      await page.mouse.move(graph.x + graph.width * 0.45, graph.y + graph.height - 1, { steps: 4 });
      await page.mouse.up();
      await expect(bars).toHaveCount(1);
      await expect(bars).toHaveAttribute("data-test-result-name", name);

      const overview = page.locator("svg .overlay").last();
      await overview.click({ position: { x: 5, y: 6 } });
      await expect(bars).toHaveCount(3);
      await expect(page.locator('[data-fixture-type="before"]')).toBeVisible();
      await expect(page.locator('[data-fixture-type="after"]')).toBeVisible();
    });

    test(`${frontend} opens a fixture's test result with the keyboard`, async ({ page }) => {
      await page.goto(`${report.url}/${frontend}/index.html?query=fixture#timeline`);
      const setup = page.getByRole("link", { name: /Set up.*prepare service/ });
      const teardown = page.getByRole("link", { name: /Tear down.*close service/ });
      const tooltip = page.getByRole("tooltip");
      await expect(setup).toBeVisible();
      await expect(teardown).toHaveAttribute("href", /#.+/);

      await setup.focus();
      await expect(tooltip).toContainText("prepare service");
      await page.keyboard.press("Tab");
      await expect(teardown).toBeFocused();
      await expect(tooltip).toContainText("close service");
      await expect(tooltip).toContainText(name);
      await page.keyboard.press("Shift+Tab");
      await expect(setup).toBeFocused();
      await expect(tooltip).toContainText("prepare service");
      await page.keyboard.press("Escape");
      await expect(tooltip).toBeHidden();
      await expect(setup).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("test-result-info-title")).toHaveText(name);
      await expect(page).toHaveURL(/\/index\.html\?query=fixture#.+/);
    });

    test(`${frontend} shows fixture timing and opens the owning attempt`, async ({ page }, testInfo) => {
      await page.goto(`${report.url}/${frontend}/index.html#timeline`);

      const body = page.locator(`[data-test-result-name="${name}"]`);
      const setup = page.locator('[data-fixture-type="before"][data-test-result-name="prepare service"]');
      const teardown = page.locator('[data-fixture-type="after"][data-test-result-name="close service"]');

      await expect(body).toBeVisible();
      await expect(setup).toBeVisible();
      await expect(teardown).toBeVisible();
      await expect
        .poll(async () => {
          const [before, testBar, after] = await Promise.all([
            setup.boundingBox(),
            body.boundingBox(),
            teardown.boundingBox(),
          ]);

          return (
            !!before &&
            !!testBar &&
            !!after &&
            before.x < testBar.x &&
            after.x > testBar.x &&
            after.x + after.width <= testBar.x + testBar.width &&
            after.y !== testBar.y
          );
        })
        .toBe(true);
      await expect(page.locator('[data-label="groups-axis"]')).toContainText("Set up");
      await expect(page.locator('[data-label="groups-axis"]')).toContainText("Tear down");

      await teardown.hover();

      await expect(page.locator('[data-visible="true"]').getByText("close service", { exact: true })).toBeInViewport();

      await testInfo.attach("fixture timeline", { body: await page.screenshot(), contentType: "image/png" });
      await teardown.click();

      await expect(page.getByTestId("test-result-info-title")).toHaveText(name);
    });
  }
});

test.describe("shared and fractional timeline fixtures", () => {
  let report: ReportBootstrap;

  test.beforeAll(async () => {
    const timeline = { minDuration: 0.5 };
    report = await bootstrapReport({
      reportConfig: {
        environments: {
          QA: { matcher: ({ labels }) => labels.some(({ value }) => value === "host-qa") },
          PROD: { matcher: ({ labels }) => labels.some(({ value }) => value === "host-prod") },
        },
        plugins: [
          {
            id: "awesome",
            enabled: true,
            options: {},
            plugin: new AwesomePlugin({ timeline, sections: ["timeline"] }),
          },
          { id: "classic", enabled: true, options: {}, plugin: new ClassicPlugin({ timeline }) },
        ],
      },
      rawTestResults: [
        {
          uuid: "qa",
          name: "QA attempt",
          status: Status.PASSED,
          start: 12,
          stop: 14,
          labels: [{ name: "host", value: "host-qa" }],
        },
        {
          uuid: "prod",
          name: "PROD attempt",
          status: Status.PASSED,
          start: 12,
          stop: 14,
          labels: [
            { name: "host", value: "host-prod" },
            { name: "thread", value: "worker" },
          ],
        },
      ],
      rawTestResultContainers: [
        { children: ["qa", "prod"], befores: [{ name: "shared setup", status: "passed", start: 10.25, stop: 10.75 }] },
        { children: ["prod"], befores: [{ name: "worker setup", status: "passed", start: 10.75, stop: 11.5 }] },
      ],
    });
  });
  test.afterAll(async () => report?.shutdown());

  test("Awesome places a shared fixture on the selected environment's host and links its attempt", async ({ page }) => {
    await page.goto(`${report.url}/awesome/index.html#timeline`);
    const common = new CommonPage(page);
    const shared = page.locator('[data-test-result-name="shared setup"]');

    await common.selectEnv("PROD");
    await expect(page.getByText("Host: host-prod", { exact: true })).toBeVisible();
    await expect(shared).toBeVisible();
    await common.selectEnv("QA");
    await expect(page.getByText("Host: host-qa", { exact: true })).toBeVisible();
    await expect(page.getByText("Host: host-prod", { exact: true })).toHaveCount(0);
    await shared.click();
    await expect(page.getByTestId("test-result-info-title")).toHaveText("QA attempt");
  });

  for (const frontend of ["awesome", "classic"]) {
    test(`${frontend} draws consecutive fractional fixtures edge to edge and exposes both tooltips`, async ({
      page,
    }) => {
      await page.goto(`${report.url}/${frontend}/index.html#timeline`);
      const first = page.locator('[data-test-result-name="shared setup"]');
      const second = page.locator('[data-test-result-name="worker setup"]');
      await expect(first).toBeVisible();
      await expect(second).toBeVisible();
      await expect
        .poll(
          async () => {
            const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
            return (
              !!a &&
              !!b &&
              a.y === b.y &&
              Math.abs(a.x + a.width - b.x) < 1 &&
              Math.abs(a.width / b.width - 2 / 3) < 0.01
            );
          },
          { message: "the 0.5 ms and 0.75 ms setups share an edge and retain their relative widths" },
        )
        .toBe(true);
      for (const [bar, range] of [
        [first, "0s — 0.5ms"],
        [second, "0.5ms — 1.25ms"],
      ] as const) {
        await bar.hover();
        const tooltip = page.getByRole("tooltip");
        await expect(tooltip).toContainText((await bar.getAttribute("data-test-result-name"))!);
        await expect(tooltip.getByText(range, { exact: true })).toBeVisible();
      }
    });
  }
});

test("Awesome uses the selected environment's duration scale when dragging the filter", async ({ page }) => {
  const attempt = (name: string, environment: string, duration: number) => ({
    uuid: name,
    name,
    status: Status.PASSED,
    start: 2000,
    stop: 2000 + duration,
    labels: [
      { name: "host", value: "host" },
      { name: "thread", value: "worker" },
      { name: "stage", value: environment },
    ],
  });
  const report = await bootstrapReport({
    reportConfig: {
      environments: {
        QA: { matcher: ({ labels }) => labels.some(({ value }) => value === "QA") },
        PROD: { matcher: ({ labels }) => labels.some(({ value }) => value === "PROD") },
      },
      plugins: [{ id: "awesome", enabled: true, options: {}, plugin: new AwesomePlugin({ sections: ["timeline"] }) }],
    },
    rawTestResults: [attempt("short QA", "QA", 100), attempt("long QA", "QA", 200), attempt("prod", "PROD", 200)],
    rawTestResultContainers: [
      { children: ["prod"], befores: [{ name: "long setup", status: "passed", start: 1000, stop: 2000 }] },
    ],
  });
  try {
    await page.goto(`${report.url}/index.html#timeline`);
    const filter = page.locator("svg").filter({ hasText: "Selected" });
    await expect(filter).toContainText("less than 1s");
    await new CommonPage(page).selectEnv("QA");
    await expect(filter).toContainText("Selected 2 tests (100.00%) with duration more than 100ms and less than 200ms");

    await filter.locator(".handle--w").hover();
    const track = await filter.locator(".overlay").boundingBox();
    if (!track) throw new Error("Duration filter is not visible");
    await page.mouse.down();
    await page.mouse.move(track.x + track.width * 0.6, track.y + track.height / 2, { steps: 4 });
    await page.mouse.up();

    await expect(filter).toContainText("Selected 1 test (50.00%) with duration more than 160ms and less than 200ms");
    await expect(page.getByRole("link", { name: "long QA", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "short QA", exact: true })).toHaveCount(0);
  } finally {
    await report.shutdown();
  }
});
