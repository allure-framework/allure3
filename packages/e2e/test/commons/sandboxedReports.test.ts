import { join } from "node:path";

import ClassicPlugin from "@allurereport/plugin-classic";
import DashboardPlugin from "@allurereport/plugin-dashboard";
import { expect, test } from "@playwright/test";
import { Status } from "allure-js-commons";

import { bootstrapReport, type ReportBootstrap } from "../utils/index.js";

test.describe("single-file reports with sandboxed storage", () => {
  let report: ReportBootstrap;

  test.beforeAll(async () => {
    report = await bootstrapReport({
      reportConfig: {
        plugins: [
          { id: "classic", enabled: true, options: {}, plugin: new ClassicPlugin({ singleFile: true }) },
          { id: "dashboard", enabled: true, options: {}, plugin: new DashboardPlugin({ singleFile: true }) },
        ],
      },
      testResults: [{ name: "Sandboxed test", status: Status.PASSED }],
    });
  });

  test.afterAll(async () => report?.shutdown());

  test.beforeEach(async ({ page }) => {
    // Serve the generated file without the development server's live-reload script.
    await page.route("**/index.html", (route) =>
      route.fulfill({
        path: join(report.reportDir, new URL(route.request().url()).pathname),
        contentType: "text/html",
        headers: { "content-security-policy": "sandbox allow-scripts" },
      }),
    );
  });

  test.afterEach(async ({ page }) => {
    expect(await page.pageErrors()).toEqual([]);
  });

  test("Classic opens the suites tree", async ({ page }) => {
    await page.goto(new URL("/classic/index.html#suites", report.url).href);
    await expect(page.getByText("Sandboxed test", { exact: true })).toBeVisible();
  });

  test("Dashboard renders its layout", async ({ page }) => {
    await page.goto(new URL("/dashboard/index.html", report.url).href);
    await expect(page.getByTestId("base-layout")).toBeVisible();
  });

  test("Summary lists both reports and can change language", async ({ page }) => {
    await page.goto(new URL("/index.html", report.url).href);
    await expect(page.getByTestId("summary-report-card")).toHaveCount(2);
    await page.getByRole("button", { name: "Eng", exact: true }).click();
    await page.getByText("Español", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Es", exact: true })).toBeVisible();
  });
});
