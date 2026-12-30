import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { TestResultPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import {
  makeHistory,
  makeHistoryId,
  makeHistoryTestResults,
  makeReportConfig,
  makeTestCaseId,
  makeTestResult,
  makeTestResultNames,
} from "../utils/mocks.js";

const reportName = "Allure report with history";
const { name: testName, fullName } = makeTestResultNames("sample test");
const testCaseId = makeTestCaseId(fullName);
const historyId = makeHistoryId(fullName);
const testResult = makeTestResult({
  name: testName,
  fullName,
  status: Status.PASSED,
  stage: Stage.FINISHED,
  historyId,
});
const history = makeHistory(1, () => ({
  name: reportName,
  knownTestCaseIds: [testCaseId],
  testResults: makeHistoryTestResults([testResult]),
}));
const fixtures = {
  url: "http://allurereport.org/report/1",
  reportConfig: makeReportConfig({
    name: reportName,
  }),
  history,
  testResults: [testResult],
};

test.describe("history", () => {
  let bootstrap: ReportBootstrap;
  let treePage: TreePage;
  let testResultPage: TestResultPage;

  test.beforeEach(async ({ browserName, page }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("history");
    await story("history");
    await label("coverage", "history");
    treePage = new TreePage(page);
    testResultPage = new TestResultPage(page);

    await page.goto(bootstrap.url);
  });

  test.afterAll(async () => {
    await bootstrap?.shutdown?.();
  });

  test.describe("without history", () => {
    test.beforeAll(async () => {
      bootstrap = await bootstrapReport({
        reportConfig: { ...fixtures.reportConfig },
        testResults: [...fixtures.testResults],
      });
    });

    test("should not show history for the test result", async () => {
      await treePage.clickNthLeaf(0);
      await testResultPage.historyTabLocator.click();

      await expect(testResultPage.historyItemLocator).toHaveCount(0);
      await expect(testResultPage.prevStatusLocator).toHaveCount(0);
    });
  });

  test.describe("with local history and no base history url", () => {
    test.beforeAll(async () => {
      const historyPath = test.info().outputPath("history.jsonl");
      const previous = await bootstrapReport({
        reportConfig: { ...fixtures.reportConfig },
        historyPath,
        rawTestResults: [
          {
            uuid: "failed-run",
            name: testName,
            fullName,
            historyId,
            status: Status.FAILED,
            statusDetails: { message: "Order rejected", trace: "at checkout (order.ts:42)" },
          },
        ],
      });
      await previous.shutdown();
      bootstrap = await bootstrapReport({
        reportConfig: { ...fixtures.reportConfig },
        historyPath,
        testResults: [testResult],
      });
    });

    test("should show history for the test result, but without links", async () => {
      await treePage.clickNthLeaf(0);
      await testResultPage.historyTabLocator.click();

      await expect(testResultPage.historyItemLocator).toHaveCount(1);
      await expect(testResultPage.prevStatusLocator).toHaveCount(1);

      await expect(testResultPage.historyItemLocator.nth(0).getByRole("link")).not.toBeVisible();
      await expect(testResultPage.prevStatusLocator.nth(0).getByRole("link")).not.toBeVisible();
    });

    test("opens the previous message and stack trace after the test passes", async () => {
      await treePage.clickNthLeaf(0);
      await testResultPage.historyTabLocator.click();

      const item = testResultPage.historyItemLocator;
      await expect(item).toHaveCount(1);
      const toggle = item.getByRole("button", { name: "toggle history error" });
      await expect(toggle).toBeVisible();
      await toggle.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(item.getByTestId("test-result-error-message")).toHaveText("Order rejected");
      await item.getByTestId("test-result-error-message").click();
      await expect(item.getByTestId("test-result-error-trace")).toHaveText("at checkout (order.ts:42)");
      await toggle.press("Space");
      await expect(item.getByTestId("test-result-error")).toHaveCount(0);
    });
  });

  test.describe("with local history and base url configured", () => {
    test.beforeAll(async () => {
      bootstrap = await bootstrapReport({
        reportConfig: { ...fixtures.reportConfig, historyBaseUrl: fixtures.url },
        history: [
          {
            ...fixtures.history[0],
            url: fixtures.url,
          },
        ],
        testResults: [...fixtures.testResults],
      });
    });

    test("should show history for the test result", async () => {
      await treePage.clickNthLeaf(0);
      await testResultPage.historyTabLocator.click();

      await expect(testResultPage.historyItemLocator).toHaveCount(1);
      await expect(testResultPage.prevStatusLocator).toHaveCount(1);
      await expect(testResultPage.historyItemLocator.nth(0).getByRole("link")).toHaveCount(2);
      await expect(testResultPage.historyItemLocator.nth(0).getByRole("link").first()).toBeVisible();
      await expect(testResultPage.prevStatusLocator.nth(0).getByRole("link")).toHaveCount(1);
      await expect(testResultPage.prevStatusLocator.nth(0).getByRole("link")).toBeVisible();
    });
  });

  test.describe("with remote history", () => {
    test.beforeAll(async () => {
      bootstrap = await bootstrapReport({
        reportConfig: { ...fixtures.reportConfig },
        history: [
          {
            ...fixtures.history[0],
            url: fixtures.url,
          },
        ],
        testResults: [...fixtures.testResults],
      });
    });

    test("should show history for the test result with external links", async () => {
      await treePage.clickNthLeaf(0);
      await testResultPage.historyTabLocator.click();

      await expect(testResultPage.historyItemLocator).toHaveCount(1);
      await expect(testResultPage.prevStatusLocator).toHaveCount(1);
      await expect(testResultPage.historyItemLocator.nth(0).getByRole("link")).toHaveCount(2);
      await expect(testResultPage.historyItemLocator.nth(0).getByRole("link").first()).toBeVisible();
      await expect(testResultPage.prevStatusLocator.nth(0).getByRole("link")).toHaveCount(1);
      await expect(testResultPage.prevStatusLocator.nth(0).getByRole("link")).toBeVisible();
    });
  });
});
