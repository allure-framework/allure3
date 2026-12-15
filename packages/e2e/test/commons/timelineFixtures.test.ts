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
      for (const bar of [first, second]) {
        await bar.hover();
        await expect(
          page
            .locator('[data-visible="true"]')
            .getByText((await bar.getAttribute("data-test-result-name"))!, { exact: true }),
        ).toBeVisible();
      }
    });
  }
});
