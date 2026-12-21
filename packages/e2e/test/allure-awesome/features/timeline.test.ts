import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { TestResultPage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import { makeReportConfig, makeTestResult } from "../utils/mocks.js";

const selectedTestName = "test selected from timeline";

test.describe("timeline", () => {
  let bootstrap: ReportBootstrap;
  let testResultPage: TestResultPage;

  test.beforeAll(async () => {
    const start = Date.now();
    const timelineLabels = [
      { name: "host", value: "worker-host" },
      { name: "thread", value: "worker-1" },
    ];

    bootstrap = await bootstrapReport(
      {
        reportConfig: makeReportConfig({ name: "Timeline test result navigation" }),
        testResults: [
          makeTestResult({
            uuid: "timeline-selected-test",
            name: selectedTestName,
            fullName: selectedTestName,
            status: Status.FAILED,
            stage: Stage.FINISHED,
            labels: timelineLabels,
            start,
            stop: start + 2_000,
          }),
          ...["other timeline test", "coincident test"].map((name) =>
            makeTestResult({
              name,
              fullName: name,
              status: Status.PASSED,
              stage: Stage.FINISHED,
              labels: timelineLabels,
              start: start + 2_500,
              stop: start + 3_500,
            }),
          ),
        ],
      },
      { sections: ["timeline"], defaultSection: "timeline" },
    );
  });

  test.beforeEach(async ({ browserName, page }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("timeline");
    await story("test-result-navigation");
    await label("coverage", "timeline");

    testResultPage = new TestResultPage(page);
    await page.goto(`${bootstrap.url}#/timeline`);
  });

  test.afterAll(async () => {
    await bootstrap?.shutdown?.();
  });

  test("counts both attempts and shows both names on a shared interval", async ({ page }) => {
    await expect(page.getByTestId("timeline-segment")).toHaveCount(2);
    await expect(page.getByText(/Selected 3 tests \(100\.00%\)/)).toBeVisible();

    const shared = page.getByRole("link", { name: /^(other timeline test|coincident test)$/ });
    await shared.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("other timeline test");
    await expect(tooltip).toContainText("coincident test");
  });

  test("opens the selected test result from a timeline segment", async ({ page }) => {
    const segment = page.locator(`[data-testid="timeline-segment"][data-test-result-name="${selectedTestName}"]`);

    await expect(segment).toBeVisible();
    const testResultId = await segment.getAttribute("data-test-result-id");

    expect(testResultId).toBeTruthy();
    await segment.click();

    await expect(testResultPage.titleLocator).toHaveText(selectedTestName);
    await expect(testResultPage.statusFailedLocator).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#${testResultId}$`, "u"));
  });
});
