import { AllureReport, resolveConfig } from "@allurereport/core";
import { BufferResultFile } from "@allurereport/reader-api";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { epic, feature, label, parameter, Stage, Status, story } from "allure-js-commons";

import { GlobalsPage, TestResultPage } from "../../pageObjects";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import { makeReportConfig, makeTestResult } from "../utils/mocks.js";

async function expectSelectedEnvBucket(page: Page, tabLocator: Locator, visibleTexts: string[], hiddenTexts: string[]) {
  await expect(tabLocator).toContainText("1");

  for (const text of visibleTexts) {
    await expect(page.getByText(text)).toBeVisible();
  }

  for (const text of hiddenTexts) {
    await expect(page.getByText(text)).toHaveCount(0);
  }
}

test.describe("globals", () => {
  let bootstrap: ReportBootstrap;
  let globalsPage: GlobalsPage;
  let testResultPage: TestResultPage;

  test.beforeEach(async ({ page, browserName }) => {
    await page.route("https://www.googletagmanager.com/**", (route) => route.abort());

    globalsPage = new GlobalsPage(page);
    testResultPage = new TestResultPage(page);

    await feature("Global data");
    await parameter("browser", browserName);
    await epic("coverage");
    await feature("report-data-model");
    await story("globals");
    await label("coverage", "report-data-model");
  });

  test.afterEach(async () => {
    await bootstrap.shutdown();
  });

  test("opens Results for links to empty Resolutions, Global Attachments and Global Errors tabs", async ({ page }) => {
    bootstrap = await bootstrapReport({ reportConfig: makeReportConfig(), testResults: [] });
    const results = page.getByTestId("nav-tab-results");

    for (const id of ["resolutionCategories", "globalAttachments", "globalErrors"]) {
      await page.goto(`${bootstrap.url}?query=checkout#${id}`);
      await expect(page).toHaveURL(/\?query=checkout#results$/);
      await expect(results).toHaveAttribute("aria-current", "true");
      await expect(page.getByTestId(`nav-tab-${id}`)).toHaveCount(0);
    }
    await expect(results.getByTestId("counter")).toHaveText("0");
    await globalsPage.attachScreenshot();
  });

  test("keeps report tabs visible when the selected environment has no matching data", async ({ page }) => {
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        resolutions: {
          rules: [{ resolution: "muted", messageRegexp: "Known failure", comment: "Under investigation" }],
        },
        environments: {
          foo: { matcher: ({ labels }) => labels.some(({ value }) => value === "foo") },
          bar: { matcher: ({ labels }) => labels.some(({ value }) => value === "bar") },
        },
      }),
      testResults: [
        makeTestResult({
          status: Status.FAILED,
          stage: Stage.FINISHED,
          statusDetails: { message: "Known failure" },
          labels: [{ name: "env", value: "foo" }],
        }),
        makeTestResult({ name: "Unhandled runner failure", status: Status.BROKEN, stage: Stage.FINISHED }),
        makeTestResult({ status: Status.PASSED, stage: Stage.FINISHED, labels: [{ name: "env", value: "bar" }] }),
      ],
      globals: {
        attachmentsByEnv: { foo: { "runner.log": Buffer.from("Runner output") } },
        errors: [{ message: "Runner error", environment: "foo" }],
      },
    });

    await page.goto(`${bootstrap.url}#categories`);
    const results = page.getByTestId("nav-tab-results");
    const categories = page.getByTestId("nav-tab-categories");
    const tabs = [
      { tab: categories, empty: "No categories results available" },
      { tab: page.getByTestId("nav-tab-resolutionCategories"), empty: "No resolution categories available" },
      { tab: globalsPage.globalAttachmentsTabLocator, empty: "No attachments information available" },
      { tab: globalsPage.globalErrorsTabLocator, empty: "No global errors information available" },
    ];
    await expect(results.getByTestId("counter")).toHaveText("1");
    await expect(results).toHaveAccessibleDescription("Unresolved failures · 0 failed, 1 broken (3 total)");
    await expect(categories).toHaveAccessibleDescription("1 of 2 with unresolved failures");
    for (const { tab } of tabs) {
      await expect(tab.getByTestId("counter")).toHaveText("1");
    }

    await globalsPage.selectEnv("bar");
    await expect(categories).toHaveAttribute("aria-current", "true");
    await expect(page.getByText(tabs[0].empty)).toBeVisible();
    await page.reload();
    await expect(categories).toHaveAttribute("aria-current", "true");
    await expect(results.getByTestId("counter")).toHaveText("1");
    const gray = await results.getByTestId("counter").evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const [index, { tab, empty }] of tabs.entries()) {
      await expect(tab.getByTestId("counter")).toHaveText("0");
      await expect(tab.getByTestId("counter")).toHaveCSS("background-color", gray);
      await page.keyboard.press(String(index + 2));
      await expect(tab).toHaveAttribute("aria-current", "true");
      await expect(page.getByText(empty)).toBeVisible();
    }
    await globalsPage.attachScreenshot();

    await globalsPage.selectEnv("foo");
    await expect(results.getByTestId("counter")).toHaveText("1");
    await expect(results.getByTestId("counter")).toHaveCSS("background-color", gray);
    await expect(results).toHaveAccessibleDescription("Unresolved failures · 0 failed, 0 broken (1 total)");
    await expect(categories.getByTestId("counter")).toHaveCSS("background-color", gray);
    await expect(categories).toHaveAccessibleDescription("0 of 1 with unresolved failures");
    await expect(globalsPage.globalErrorsTabLocator).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("Runner error")).toBeVisible();
    for (const { tab } of tabs) {
      await expect(tab.getByTestId("counter")).toHaveText("1");
    }

    await globalsPage.selectEnv("All");
    await expect(results).toHaveAccessibleDescription("Unresolved failures · 0 failed, 1 broken (3 total)");
    await expect(categories).toHaveAccessibleDescription("1 of 2 with unresolved failures");
  });

  test.describe("exit code", () => {
    test("should show only original exit code", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          exitCode: {
            original: 1,
          },
        },
      });

      await page.goto(bootstrap.url);

      const reportHeader = page.getByTestId("report-header");

      await expect(reportHeader.getByTestId("test-result-status-failed")).toBeVisible();
      await expect(page.getByTestId("report-data")).toContainText("with exit code 1");
      await globalsPage.attachScreenshot();
    });

    test("should show both exit codes", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          exitCode: {
            actual: 0,
            original: 1,
          },
        },
      });

      await page.goto(bootstrap.url);

      const reportHeader = page.getByTestId("report-header");

      await expect(reportHeader.getByTestId("test-result-status-passed")).toBeVisible();
      await expect(page.getByTestId("report-data")).toContainText("with exit code 0 (original 1)");
      await globalsPage.attachScreenshot();
    });

    test("shouldn't show global status and exit code when exit code isn't available", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {},
      });

      await page.goto(bootstrap.url);

      const reportHeader = page.getByTestId("report-header");

      await expect(reportHeader.getByTestId("report-data")).not.toContainText("with exit code");
      await expect(reportHeader.getByTestId("test-result-status-passed")).not.toBeVisible();
      await expect(reportHeader.getByTestId("test-result-status-failed")).not.toBeVisible();
      await globalsPage.attachScreenshot();
    });

    test("should show failed status when global errors exist without exit code", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          errors: [{ message: "runner crashed", trace: "Error: runner crashed" }],
        },
      });

      await page.goto(bootstrap.url);

      const reportHeader = page.getByTestId("report-header");

      await expect(reportHeader.getByTestId("test-result-status-failed")).toBeVisible();
      await expect(reportHeader.getByTestId("test-result-status-passed")).not.toBeVisible();
      await expect(reportHeader.getByTestId("report-data")).not.toContainText("with exit code");
      await globalsPage.attachScreenshot();
    });

    test("should show failed status when global errors exist even with exit code 0", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          exitCode: {
            original: 0,
            actual: 0,
          },
          errors: [{ message: "runner crashed", trace: "Error: runner crashed" }],
        },
      });

      await page.goto(bootstrap.url);

      const reportHeader = page.getByTestId("report-header");

      await expect(reportHeader.getByTestId("test-result-status-failed")).toBeVisible();
      await expect(reportHeader.getByTestId("test-result-status-passed")).not.toBeVisible();
      await expect(page.getByTestId("report-data")).toContainText("with exit code 0");
      await globalsPage.attachScreenshot();
    });
  });

  test.describe("attachments", () => {
    test("opens each shard's global log when the file names match", async ({ page }, testInfo) => {
      const dumps: string[] = [];
      for (const name of ["beta", "alpha"]) {
        const dump = testInfo.outputPath(name);
        const producer = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
        await producer.start();
        producer.realtimeDispatcher.sendGlobalAttachment(
          new BufferResultFile(Buffer.from(`evidence ${name}`), "log.txt"),
          `Log ${name}`,
        );
        await producer.done();
        dumps.push(`${dump}.zip`);
      }

      bootstrap = await bootstrapReport({ reportConfig: makeReportConfig({ appendHistory: false }), dumps });
      await page.goto(bootstrap.url);
      await globalsPage.globalAttachmentsTabLocator.click();
      await expect(testResultPage.testResultAttachmentLocator).toHaveCount(2);
      for (const name of ["alpha", "beta"]) {
        const title = page.getByText(`Log ${name}`, { exact: true });
        await title.click();
        await expect(testResultPage.codeAttachmentContentLocator).toHaveText([`evidence ${name}`]);
        await title.click();
        await expect(testResultPage.codeAttachmentContentLocator).toHaveCount(0);
      }
    });

    test("should shows global attachments", async ({ page }) => {
      const fixtures = {
        attachments: {
          "test-file-1.txt": "Content of test file 1",
          "test-file-2.json": JSON.stringify({ test: "data" }),
        },
      };
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          attachments: {
            "test-file-1.txt": Buffer.from(fixtures.attachments["test-file-1.txt"], "utf8"),
            "test-file-2.json": Buffer.from(fixtures.attachments["test-file-2.json"], "utf8"),
          },
        },
      });

      await page.goto(bootstrap.url);

      await expect(globalsPage.globalAttachmentsTabLocator).toContainText("2");
      await globalsPage.globalAttachmentsTabLocator.click();
      await expect(testResultPage.testResultAttachmentLocator).toHaveCount(2);

      await testResultPage.toggleAttachmentByTitle("test-file-1.txt");
      await testResultPage.toggleAttachmentByTitle("test-file-2.json");

      await expect(testResultPage.codeAttachmentContentLocator).toHaveCount(2);
      await expect(testResultPage.codeAttachmentContentLocator.nth(0)).toHaveText(
        fixtures.attachments["test-file-1.txt"],
      );
      await expect(testResultPage.codeAttachmentContentLocator.nth(1)).toHaveText(
        fixtures.attachments["test-file-2.json"],
      );

      await globalsPage.attachScreenshot();
    });

    test("should render grouped global attachments like quality gates", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
          environments: {
            foo: {
              name: "foo",
              matcher: () => false,
            },
            bar: {
              name: "bar",
              matcher: () => false,
            },
          },
        }),
        testResults: [],
        globals: {
          attachments: {
            "default-global.txt": Buffer.from("default global attachment", "utf8"),
          },
          attachmentsByEnv: {
            foo: {
              "foo-global.txt": Buffer.from("foo global attachment", "utf8"),
            },
            bar: {
              "bar-global.txt": Buffer.from("bar global attachment", "utf8"),
            },
          },
        },
      });

      await page.goto(bootstrap.url);

      await expect(globalsPage.globalAttachmentsTabLocator).toContainText("3");
      await globalsPage.globalAttachmentsTabLocator.click();
      await expect(page.getByRole("button", { name: /^All\s+1$/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Environment: "default"/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Environment: "foo"/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Environment: "bar"/ })).toBeVisible();
      await expect(page.getByText("default-global.txt")).toBeVisible();
      await expect(page.getByText("foo-global.txt")).toBeVisible();
      await expect(page.getByText("bar-global.txt")).toBeVisible();

      await globalsPage.selectEnv("foo");

      await expectSelectedEnvBucket(
        page,
        globalsPage.globalAttachmentsTabLocator,
        ["foo-global.txt"],
        ["default-global.txt", "bar-global.txt"],
      );

      await globalsPage.attachScreenshot();
    });
  });

  test.describe("errors", () => {
    test("should show global errors", async ({ page }) => {
      const testErrors = [
        {
          message: "First global error occurred",
          trace: "Error at line 1\n  at test.js:10:5",
        },
        {
          message: "Second global error with assertion failure",
          trace: "AssertionError: Expected true but got false\n  at test.js:20:10",
          actual: "false",
          expected: "true",
        },
      ];

      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
        }),
        testResults: [],
        globals: {
          errors: testErrors,
        },
      });

      await page.goto(bootstrap.url);

      await expect(globalsPage.globalErrorsTabLocator).toContainText("2");
      await globalsPage.globalErrorsTabLocator.click();
      await expect(page.getByTestId("test-result-error")).toHaveCount(2);
      await expect(page.getByTestId("test-result-error").nth(0)).toContainText(testErrors[0].message);
      await expect(page.getByTestId("test-result-error").nth(1)).toContainText(testErrors[1].message);

      await globalsPage.attachScreenshot();
    });

    test("should render grouped global errors like quality gates", async ({ page }) => {
      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: "Test Report",
          appendHistory: false,
          environments: {
            foo: {
              name: "foo",
              matcher: () => false,
            },
            bar: {
              name: "bar",
              matcher: () => false,
            },
          },
        }),
        testResults: [],
        globals: {
          errors: [
            {
              message: "default global error",
              trace: "Error: default global error",
            },
            {
              message: "foo global error",
              trace: "Error: foo global error",
              environment: "foo",
            },
            {
              message: "bar global error",
              trace: "Error: bar global error",
              environment: "bar",
            },
          ],
        },
      });

      await page.goto(bootstrap.url);

      await expect(globalsPage.globalErrorsTabLocator).toContainText("3");
      await globalsPage.globalErrorsTabLocator.click();
      await expect(page.getByRole("button", { name: /^All\s+1$/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Environment: "default"/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Environment: "foo"/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Environment: "bar"/ })).toBeVisible();
      await expect(page.getByText("default global error")).toBeVisible();
      await expect(page.getByText("foo global error")).toBeVisible();
      await expect(page.getByText("bar global error")).toBeVisible();

      await globalsPage.selectEnv("foo");

      await expectSelectedEnvBucket(
        page,
        globalsPage.globalErrorsTabLocator,
        ["foo global error"],
        ["default global error", "bar global error"],
      );

      await globalsPage.attachScreenshot();
    });
  });
});
