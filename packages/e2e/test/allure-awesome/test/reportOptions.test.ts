import { mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";

import { AllureReport, FileSystemReportFiles, type FullConfig } from "@allurereport/core";
import { md5 } from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import { BufferResultFile } from "@allurereport/reader-api";
import { serve } from "@allurereport/static-server";
import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { CommonPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport, generateReport } from "../../utils/index.js";

let bootstrap: ReportBootstrap;
let commonPage: CommonPage;
let treePage: TreePage;

const now = Date.now();
const fixtures = {
  testResults: [
    {
      name: "0 sample passed test",
      fullName: "sample.js#0 sample passed test",
      status: Status.PASSED,
      stage: Stage.FINISHED,
      start: now,
      stop: now + 1000,
    },
  ],
};

test.afterAll(async () => {
  await bootstrap?.shutdown?.();
});

test.beforeEach(async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("report-config");
  await story("reportOptions");
  await label("coverage", "report-config");
  commonPage = new CommonPage(page);
  treePage = new TreePage(page);
});

test.describe("allure-awesome", () => {
  test.describe("report options", () => {
    test("should contain title from config in the page title", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: {
          name: "Sample allure report",
          appendHistory: false,

          plugins: [
            {
              id: "awesome",
              enabled: true,
              plugin: new AwesomePlugin(),
              options: {},
            },
          ],
        },
        testResults: fixtures.testResults,
      });
      await page.goto(bootstrap.url);

      const pageTitle = await page.title();

      await expect(commonPage.reportTitleLocator).toContainText("Sample allure report");
      expect(pageTitle).toContain("Sample allure report");
    });

    test("replaces the report while keeping the open result route", async ({ page }, info) => {
      const current = info.outputPath("current");
      const replacement = info.outputPath("replacement");
      const result = { ...fixtures.testResults[0], uuid: "login" };
      for (const [reportDir, name] of [
        [current, "First report"],
        [replacement, "Next report"],
      ]) {
        const resultsDir = reportDir + "-results";
        await mkdir(resultsDir, { recursive: true });
        await generateReport({
          rootDir: info.outputDir,
          resultsDir,
          reportDir,
          rawTestResults: [{ ...result, name: name + " result" }],
          reportConfig: {
            name,
            appendHistory: false,
            plugins: [{ id: "awesome", enabled: true, plugin: new AwesomePlugin({ charts: [] }), options: {} }],
          },
        });
      }
      const server = await serve({ servePath: current });
      const route = `#testresult/${md5(result.uuid)}/environments`;
      try {
        await page.route("https://**/*", (route) => route.abort());
        await page.goto(server.url + "/" + route);
        await expect(page).toHaveTitle(/First report/);
        await expect(page.getByRole("heading", { name: "First report result" })).toBeVisible();
        await expect(page.getByText("No environments information available")).toBeVisible();
        await rename(current, info.outputPath("original"));
        await rename(replacement, current);
        await server.reload();
        await expect(page).toHaveTitle(/Next report/);
        await expect(page.getByRole("heading", { name: "Next report result" })).toBeVisible();
        await expect(page.getByText("No environments information available")).toBeVisible();
        expect(new URL(page.url()).hash).toBe(route);
      } finally {
        await server.stop();
      }
    });

    const createLiveReport = async (output: string, dynamicEnvironments?: FullConfig["dynamicEnvironments"]) => {
      const server = await serve({ servePath: output });
      const report = new AllureReport({
        name: "Live report",
        open: false,
        port: undefined,
        realTime: true,
        dynamicEnvironments,
        output,
        reportFiles: new FileSystemReportFiles(output),
        plugins: [
          {
            id: "awesome",
            enabled: true,
            plugin: new AwesomePlugin({ charts: [], sections: ["metrics"], defaultSection: "metrics" }),
            options: {},
          },
          {
            id: "reload",
            enabled: true,
            plugin: { update: ({ reportUuid }) => server.reload({ reportUuid }) },
            options: {},
          },
        ],
      });

      return { report, server };
    };

    test("refreshes widgets when a result arrives in the open report", async ({ page }, info) => {
      const output = info.outputPath("report");
      const { report, server } = await createLiveReport(output);
      const result = { ...fixtures.testResults[0], uuid: "login", labels: [{ name: "tag", value: "smoke" }] };
      const id = md5(result.uuid);
      const read = (file: string, data: string) => report.readResult(new BufferResultFile(Buffer.from(data), file));

      try {
        await report.start();
        await page.route("https://**/*", (route) => route.abort());
        const missing = page.waitForResponse((response) => response.url().includes(`/test-results/${id}.json`));
        await page.goto(`${server.url}/awesome/#testresult/${id}`);
        expect((await missing).status()).toBe(404);
        const initialDocument = await page.evaluateHandle(() => document);

        report.realtimeDispatcher.sendGlobalError({ message: "Setup failed" });
        await read("environment.properties", "browser=WebKit");
        await read("executor.json", JSON.stringify({ name: "Live executor" }));
        await read(
          "timing-metric.json",
          JSON.stringify([{ id: "duration", key: "duration", value: 42, start: 0, stop: 42 }]),
        );
        await read("login-result.json", JSON.stringify(result));

        await expect(page.getByRole("heading", { name: result.name })).toBeVisible();
        await page.getByRole("navigation", { name: "Breadcrumbs" }).getByRole("button").first().click();
        await expect(page.getByTestId("nav-tab-globalErrors")).toBeVisible();
        await expect(page.getByText("Tags", { exact: true })).toBeVisible();
        await expect(page.getByText("WebKit", { exact: true })).toBeVisible();
        await expect(page.getByText("Live executor", { exact: true })).toBeVisible();
        await expect(page.getByTestId("report-data")).toContainText("(1s 0ms)");
        await page.getByRole("button", { name: "Report", exact: true }).click();
        await expect(page.getByText("Metrics", { exact: true })).toBeVisible();
        await expect(page.getByText("Graphs", { exact: true })).toHaveCount(0);
        await expect(page.getByText("Timeline", { exact: true })).toHaveCount(0);
        await page.keyboard.press("Escape");
        await page.evaluate(() => {
          location.hash = "";
        });
        await expect(page).toHaveURL(/#metrics$/);
        await expect(page.getByTestId("metrics-view")).toContainText("duration");
        expect(await initialDocument.evaluate((initial) => initial === document)).toBe(true);
      } finally {
        await server.stop();
        await report.done();
      }
    });

    test("keeps the expanded environment when another result arrives in watch mode", async ({ page }, info) => {
      const { report, server } = await createLiveReport(
        info.outputPath("report"),
        ({ labels }) => labels.find(({ name }) => name === "browser")?.value,
      );
      const addResult = async (browser: string, status: Status) => {
        const result = {
          ...fixtures.testResults[0],
          uuid: browser,
          status,
          statusDetails: status === Status.FAILED ? { message: "Login failed" } : undefined,
          labels: [{ name: "browser", value: browser }],
        };
        await report.readResult(new BufferResultFile(Buffer.from(JSON.stringify(result)), `${browser}-result.json`));
      };

      try {
        await report.start();
        await page.route("https://**/*", (route) => route.abort());
        const id = md5("Chrome");
        const missing = page.waitForResponse((response) => response.url().includes(`/test-results/${id}.json`));
        await page.goto(`${server.url}/awesome/#testresult/${id}/environments`);
        expect((await missing).status()).toBe(404);

        await addResult("Chrome", Status.FAILED);
        const tab = page.getByTestId("test-result-tab-environments");
        const rows = page.getByTestId("test-result-env-item");
        const chrome = rows.filter({ hasText: "Chrome" });
        await expect(tab).toContainText("1");
        await chrome.getByRole("button").click();
        await expect(chrome).toContainText("Login failed");
        const initialDocument = await page.evaluateHandle(() => document);

        await tab.focus();
        await addResult("Firefox", Status.PASSED);
        await expect(tab).toContainText("2");
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ hasText: "Firefox" })).toBeVisible();
        await expect(tab).toBeFocused();
        await expect(chrome).toContainText("Login failed");
        expect(await initialDocument.evaluate((initial) => initial === document)).toBe(true);
      } finally {
        await server.stop();
        await report.done();
      }
    });

    test("reloads environment groups when a static report is replaced on an open result", async ({ page }, info) => {
      const result = { ...fixtures.testResults[0], uuid: "login" };
      const firefox = { ...result, uuid: "firefox", labels: [{ name: "browser", value: "Firefox" }] };
      const current = info.outputPath("current");
      const mixed = info.outputPath("mixed");
      const original = info.outputPath("original");

      for (const reportDir of [current, mixed]) {
        const resultsDir = reportDir + "-results";
        await mkdir(resultsDir, { recursive: true });
        await generateReport({
          rootDir: info.outputDir,
          resultsDir,
          reportDir,
          rawTestResults: reportDir === current ? [result] : [result, firefox],
          reportConfig: {
            appendHistory: false,
            environments: {
              Firefox: {
                matcher: ({ labels }) => labels.some(({ name, value }) => name === "browser" && value === "Firefox"),
              },
            },
            plugins: [{ id: "awesome", enabled: true, plugin: new AwesomePlugin(), options: {} }],
          },
        });
      }

      const { meta } = JSON.parse(await readFile(join(mixed, "summary.json"), "utf8"));
      const server = await serve({ servePath: current });
      const route = `#testresult/${md5(result.uuid)}/environments`;
      const empty = page.getByText("No environments information available");
      const groups = page.getByTestId("test-result-env-item");
      const groupPath = "/data/test-env-groups/";
      const requests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes(groupPath)) {
          requests.push(request.url());
        }
      });
      const expectNoGroupRequest = async () => {
        await expect(empty).toBeVisible();
        // The empty state can render before the result's fetch effect runs.
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        );
        expect(requests).toEqual([]);
      };

      try {
        await page.route("https://**/*", (route) => route.abort());
        await page.goto(server.url + "/" + route);
        await expectNoGroupRequest();

        await rename(current, original);
        await rename(mixed, current);
        const group = page.waitForResponse((response) => response.url().includes(groupPath));
        await server.reload({ reportUuid: meta.reportId });
        expect((await group).status()).toBe(200);
        await expect(groups).toHaveCount(2);
        await expect(groups.filter({ hasText: "Firefox" })).toBeVisible();

        expect(requests).toHaveLength(1);
        requests.length = 0;
        await rename(current, mixed);
        await rename(original, current);
        await server.reload();
        await expectNoGroupRequest();
        expect(new URL(page.url()).hash).toBe(route);
      } finally {
        await server.stop();
      }
    });

    test.describe("layout switching", () => {
      test("should render split layout when it's enabled in the plugin options", async ({ page }) => {
        bootstrap = await bootstrapReport({
          reportConfig: {
            name: "Sample allure report",
            appendHistory: false,

            plugins: [
              {
                id: "awesome",
                enabled: true,
                plugin: new AwesomePlugin({
                  layout: "split",
                }),
                options: {
                  layout: "split",
                },
              },
            ],
          },
          testResults: fixtures.testResults,
        });

        await page.goto(bootstrap.url);
        await expect(commonPage.baseLayoutLocator).toBeHidden();
        await expect(commonPage.splitLayoutLocator).toBeVisible();
      });

      test("should render single layout by default", async ({ page }) => {
        bootstrap = await bootstrapReport({
          reportConfig: {
            name: "Sample allure report",
            appendHistory: false,

            plugins: [
              {
                id: "awesome",
                enabled: true,
                plugin: new AwesomePlugin(),
                options: {},
              },
            ],
          },
          testResults: fixtures.testResults,
        });

        await page.goto(bootstrap.url);
        await expect(commonPage.baseLayoutLocator).toBeVisible();
        await expect(commonPage.splitLayoutLocator).toBeHidden();
      });

      test("should toggle from base layout to splitted one and back", async ({ page }) => {
        bootstrap = await bootstrapReport({
          reportConfig: {
            name: "Sample allure report",
            appendHistory: false,

            plugins: [
              {
                id: "awesome",
                enabled: true,
                plugin: new AwesomePlugin(),
                options: {},
              },
            ],
          },
          testResults: fixtures.testResults,
        });

        await page.goto(bootstrap.url);
        await commonPage.toggleLayout();
        await expect(commonPage.splitLayoutLocator).toBeVisible();
        await expect(commonPage.baseLayoutLocator).toBeHidden();
        await commonPage.toggleLayout();
        await expect(commonPage.splitLayoutLocator).toBeHidden();
        await expect(commonPage.baseLayoutLocator).toBeVisible();
      });
    });

    test("render test results which match the filter", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: {
          name: "Sample allure report",
          appendHistory: false,

          plugins: [
            {
              id: "awesome",
              enabled: true,
              plugin: new AwesomePlugin({
                filter: ({ name }: { name: string }) => name === "0 sample passed test",
              }),
              options: {
                filter: ({ name }: { name: string }) => name === "0 sample passed test",
              },
            },
          ],
        },
        testResults: fixtures.testResults,
      });
      await page.goto(bootstrap.url);

      await expect(treePage.leafLocator).toHaveCount(1);
      await expect(treePage.getNthLeafTitleLocator(0)).toHaveText("0 sample passed test");
      expect(await treePage.getMetadataValue("total")).toBe("1");
      expect(await treePage.getMetadataValue("passed")).toBe("1");
    });
  });
});
