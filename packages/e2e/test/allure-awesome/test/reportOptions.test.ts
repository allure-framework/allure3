import { mkdir, rename } from "node:fs/promises";

import { md5 } from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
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
