import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { TestResultPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import { makeHistoryId, makeReportConfig, makeTestResultNames, makeTestResults } from "../utils/mocks.js";

const reportName = "Sample allure report";

const { name: firstTestWithRetries, fullName: firstTestWithRetriesFullname } =
  makeTestResultNames("first test with retries");
const firstTestWithRetriesHistoryId = makeHistoryId(firstTestWithRetriesFullname);

const { name: secondTestWithRetriesName, fullName: secondTestWithRetriesFullname } =
  makeTestResultNames("second test with retries");
const secondTestWithRetriesHistoryId = makeHistoryId(secondTestWithRetriesFullname);

const { name: testWithoutRetriesName, fullName: testWithoutRetriesFullname } =
  makeTestResultNames("test without retries");
const testWithoutRetriesHistoryId = makeHistoryId(testWithoutRetriesFullname);

test.describe("retries", () => {
  test.describe("tree", () => {
    let bootstrap: ReportBootstrap;
    let treePage: TreePage;

    test.beforeAll(async () => {
      const testResults = makeTestResults(6, (index) => {
        if ([0, 1, 2].includes(index)) {
          return {
            name: firstTestWithRetries,
            fullName: firstTestWithRetriesFullname,
            historyId: firstTestWithRetriesHistoryId,
            status: index % 2 === 0 ? Status.FAILED : Status.PASSED,
            stage: Stage.FINISHED,
          };
        } else if ([3, 4].includes(index)) {
          return {
            name: secondTestWithRetriesName,
            fullName: secondTestWithRetriesFullname,
            historyId: secondTestWithRetriesHistoryId,
            status: Status.PASSED,
            stage: Stage.FINISHED,
          };
        }

        return {
          name: testWithoutRetriesName,
          fullName: testWithoutRetriesFullname,
          historyId: testWithoutRetriesHistoryId,
          status: Status.PASSED,
          stage: Stage.FINISHED,
        };
      });

      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: reportName,
          appendHistory: false,
        }),
        testResults,
      });
    });

    test.beforeEach(async ({ browserName, page }) => {
      await label("env", browserName);
      await epic("coverage");
      await feature("flakiness-and-transitions");
      await story("retries");
      await label("coverage", "flakiness-and-transitions");
      treePage = new TreePage(page);
    });

    test.afterAll(async () => {
      await bootstrap?.shutdown?.();
    });

    test("shows only tests with retries", async ({ page }) => {
      await page.goto(bootstrap.url);

      await expect(treePage.leafLocator).toHaveCount(3);
      await treePage.toggleRetryFilter();
      await expect(treePage.leafLocator).toHaveCount(2);
      await treePage.toggleRetryFilter();
      await expect(treePage.leafLocator).toHaveCount(3);
    });

    test("shows only tests whose status changed on retry", async ({ page }) => {
      await page.goto(bootstrap.url);

      await expect(treePage.leafLocator).toHaveCount(3);
      await treePage.toggleRetriesStatusChangeFilter();
      await expect(treePage.leafLocator).toHaveCount(1);
      await expect(treePage.getLeafByTitle(firstTestWithRetries)).toBeVisible();

      await page.reload();
      await expect(treePage.leafLocator).toHaveCount(1);

      await treePage.toggleRetriesStatusChangeFilter();
      await expect(treePage.leafLocator).toHaveCount(3);
    });

    test("should show retry count and status change icons in the tree for tests with retries", async ({ page }) => {
      await page.goto(bootstrap.url);

      const retryIcons = page.getByTestId("tree-leaf-retries");
      const retriesStatusChangeIcons = page.getByTestId("tree-leaf-retries-status-change");

      await expect(retryIcons).toHaveCount(2);
      await expect(retriesStatusChangeIcons).toHaveCount(1);

      const firstTestWithRetriesIcon = treePage
        .getLeafByTitle(firstTestWithRetries)
        .getByTestId("tree-leaf-retries-status-change");
      const firstTestWithRetriesCount = treePage.getLeafByTitle(firstTestWithRetries).getByTestId("tree-leaf-retries");
      const anotherTestWithRetriesIcon = treePage
        .getLeafByTitle(secondTestWithRetriesName)
        .getByTestId("tree-leaf-retries");

      await expect(firstTestWithRetriesIcon).toBeVisible();
      await expect(firstTestWithRetriesCount).toContainText("2");
      await expect(anotherTestWithRetriesIcon).toContainText("1");
    });

    test("metadata shows correct count of retries", async ({ page }) => {
      await page.goto(bootstrap.url);

      const total = await treePage.getMetadataValue("total");
      const retries = await treePage.getMetadataValue("retries");

      expect(total).toBe("3");
      expect(retries).toBe("2");
    });

    test("should apply regressed filter to the tree when filter=regressed query parameter is present", async ({
      page,
    }) => {
      await page.goto(`${bootstrap.url}?filter=retry`);

      await expect(treePage.leafLocator).toHaveCount(2);

      await treePage.toggleRetryFilter();

      await expect(treePage.leafLocator).toHaveCount(3);
    });
  });

  test.describe("test results", () => {
    let bootstrap: ReportBootstrap;
    let treePage: TreePage;
    let testResultPage: TestResultPage;

    test.beforeAll(async () => {
      const now = Date.now();

      bootstrap = await bootstrapReport({
        reportConfig: makeReportConfig({
          name: reportName,
          appendHistory: false,
        }),
        rawTestResults: [
          {
            name: "With timestamps",
            fullName: "With timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
            start: now,
            stop: now + 1000,
          },
          {
            name: "With timestamps",
            fullName: "With timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
            start: now + 1010,
            stop: now + 2000,
          },
          {
            name: "With timestamps",
            fullName: "With timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
            start: now + 2010,
            stop: now + 3000,
          },
          {
            name: "Without timestamps",
            fullName: "Without timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
          },
          {
            name: "Without timestamps",
            fullName: "Without timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
          },
          {
            name: "Without timestamps",
            fullName: "Without timestamps",
            status: Status.PASSED,
            stage: Stage.FINISHED,
          },
        ],
      });
    });

    test.beforeEach(async ({ page, browserName }) => {
      await label("env", browserName);
      await epic("coverage");
      await feature("flakiness-and-transitions");
      await story("retries");
      await label("coverage", "flakiness-and-transitions");
      treePage = new TreePage(page);
      testResultPage = new TestResultPage(page);

      await page.goto(bootstrap.url);
    });

    test.afterAll(async () => {
      await bootstrap.shutdown();
    });

    test.describe("titles", () => {
      test("retry titles of tests with timestampts have prefixes and timestamps", async () => {
        await treePage.clickLeafByTitle("With timestamps");
        await testResultPage.tabById("retries").click();

        const retryAt0 = testResultPage.getRetry(0);
        const retryAt1 = testResultPage.getRetry(1);

        await expect(retryAt0.textLocator).toHaveText(/^Attempt 3 – \d+\/\d+\/\d+ at \d+:\d+:\d+$/);
        await expect(retryAt1.textLocator).toHaveText(/^Attempt 2 – \d+\/\d+\/\d+ at \d+:\d+:\d+$/);
      });

      test("retry titles of tests with no timestampts have prefixes", async () => {
        await treePage.clickLeafByTitle("Without timestamps");
        await testResultPage.tabById("retries").click();

        const retryAt0 = testResultPage.getRetry(0);
        const retryAt1 = testResultPage.getRetry(1);

        await expect(retryAt0.textLocator).toHaveText("Attempt 3");
        await expect(retryAt1.textLocator).toHaveText("Attempt 2");
      });
    });

    test("an earlier attempt leads to the other attempts and back to the final result", async ({ page }) => {
      const attempt = page.getByTestId("test-result-attempt");

      await treePage.clickLeafByTitle("With timestamps");
      const position = await testResultPage.navCurrentLocator.textContent();
      await expect(attempt).toHaveText("Attempt 3 of 3 · final");

      await testResultPage.tabById("retries").click();
      await testResultPage.getRetry(2).openRetry();
      await expect(attempt).toHaveText("Attempt 1 of 3");
      await expect(testResultPage.navCurrentLocator).toHaveText(position!);

      await page.reload();
      await expect(attempt).toHaveText("Attempt 1 of 3");

      await page.getByTestId("test-result-attempt-next").click();
      await expect(attempt).toHaveText("Attempt 2 of 3");

      await page.getByTestId("test-result-attempt-final").click();
      await expect(attempt).toHaveText("Attempt 3 of 3 · final");
      await expect(testResultPage.navCurrentLocator).toHaveText(position!);

      await page.getByTestId("test-result-attempt-prev").click();
      await expect(attempt).toHaveText("Attempt 2 of 3");
    });
  });

  test.describe("with a filter", () => {
    let bootstrap: ReportBootstrap;

    test.beforeAll(async () => {
      const now = Date.now();
      const attempts = (name: string, statuses: Status[]) =>
        statuses.map((status, index) => ({
          name,
          fullName: name,
          status,
          stage: Stage.FINISHED,
          start: now + index * 1000,
          stop: now + index * 1000 + 500,
        }));

      bootstrap = await bootstrapReport(
        {
          reportConfig: makeReportConfig({
            name: reportName,
            appendHistory: false,
          }),
          rawTestResults: [
            ...attempts("Failed then passed", [Status.FAILED, Status.PASSED]),
            ...attempts("Passed then failed", [Status.PASSED, Status.PASSED, Status.FAILED]),
          ],
        },
        { filter: ({ status }) => status === "passed" },
      );
    });

    test.beforeEach(async ({ browserName }) => {
      await label("env", browserName);
      await epic("coverage");
      await feature("flakiness-and-transitions");
      await story("retries");
      await label("coverage", "flakiness-and-transitions");
    });

    test.afterAll(async () => {
      await bootstrap?.shutdown?.();
    });

    test("doesn't lead to an earlier attempt left out of the report", async ({ page }) => {
      const testResultPage = new TestResultPage(page);

      await page.goto(bootstrap.url);
      await new TreePage(page).clickLeafByTitle("Failed then passed");

      await expect(page.getByTestId("test-result-attempt")).toHaveText("Attempt 2 of 2 · final");
      await expect(page.getByTestId("test-result-attempt-prev")).toBeDisabled();

      await testResultPage.tabById("retries").click();
      await expect(testResultPage.getRetry(1).textLocator).toHaveText(/^Attempt 1 –/);
      await expect(page.getByTestId("test-result-retries-item-open-button")).toHaveCount(0);
    });

    test("doesn't lead to a final result left out of the report", async ({ page }) => {
      const resultsDir = join(bootstrap.reportDir, "data", "test-results");
      const results = await Promise.all(
        (await readdir(resultsDir)).map(async (file) => JSON.parse(await readFile(join(resultsDir, file), "utf8"))),
      );
      const first = results.find(({ name, attempt }) => name === "Passed then failed" && attempt === 1);

      await page.goto(`${bootstrap.url}#${first.id}`);

      const attempt = page.getByTestId("test-result-attempt");
      const final = page.getByTestId("test-result-attempt-final");

      await expect(attempt).toHaveText("Attempt 1 of 3");
      await page.getByTestId("test-result-attempt-next").click();
      await expect(attempt).toHaveText("Attempt 2 of 3");
      await expect(page.getByTestId("test-result-attempt-next")).toBeDisabled();

      await expect(final).toHaveText("Final result: Failed");
      await final.click();
      await expect(attempt).toHaveText("Attempt 2 of 3");
    });
  });
});
