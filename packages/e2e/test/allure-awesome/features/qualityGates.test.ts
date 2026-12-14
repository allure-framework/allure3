import type { AllureQualityGateResult } from "@allurereport/core-api";
import { md5 } from "@allurereport/plugin-api";
import { expect, test } from "@playwright/test";
import { epic, feature, label, parameter, Stage, Status, story } from "allure-js-commons";
import { QualityGatesPage } from "test/pageObjects/QualityGates.js";

import { CommonPage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import { makeReportConfig, makeTestResult } from "../utils/mocks.js";

const qualityGateResult = (
  status: AllureQualityGateResult["status"],
  key: string,
  message: string,
  actual: number,
  expected: number,
  environment?: string,
): AllureQualityGateResult => ({
  status,
  key,
  source: { type: "rule" },
  details: { message, actual, expected },
  ...(environment ? { environment } : {}),
});

test.describe("quality gates", () => {
  let bootstrap: ReportBootstrap;
  let qualityGatesPage: QualityGatesPage;
  let commonPage: CommonPage;

  test.beforeEach(async ({ page, browserName }) => {
    await page.route("https://www.googletagmanager.com/**", (route) => route.abort());

    commonPage = new CommonPage(page);
    qualityGatesPage = new QualityGatesPage(page);

    await feature("Quality Gates");
    await parameter("browser", browserName);
    await epic("coverage");
    await feature("quality-gates");
    await story("qualityGates");
    await label("coverage", "quality-gates");
  });

  test.afterEach(async () => {
    await bootstrap.shutdown();
  });

  test("opens Results and hides Quality Gates when the report has no gate outcomes", async ({ page }) => {
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        name: "Test Report",
        appendHistory: false,
      }),
      testResults: [],
      qualityGateResults: [],
    });

    await page.goto(bootstrap.url);

    const resultsTab = page.getByTestId("nav-tab-results");
    await expect(resultsTab).toHaveAttribute("aria-current", "true");
    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveCount(0);

    await page.goto(`${bootstrap.url}#qualityGate`);
    await expect(page).toHaveURL(/#results$/);
    await expect(resultsTab).toHaveAttribute("aria-current", "true");
  });

  test("opens configured Results when gates are reported and respects a later tab selection", async ({ page }) => {
    bootstrap = await bootstrapReport(
      {
        reportConfig: makeReportConfig({ name: "Configured Results" }),
        testResults: [makeTestResult({ name: "Checkout", status: Status.PASSED })],
        qualityGateResults: [qualityGateResult("failed", "lint", "Lint failed", 1, 0)],
      },
      { defaultTab: "results" },
    );

    await page.goto(bootstrap.url);
    await expect(page).toHaveURL(/#results$/);
    await expect(page.getByTestId("nav-tab-results")).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("tree-leaf")).toContainText("Checkout");

    await qualityGatesPage.qualityGatesTabLocator.click();
    await page.reload();
    await expect(page).toHaveURL(/#qualityGate$/);
    await expect(qualityGatesPage.qualityGatesResultLocator).toContainText("lint");
  });

  test("opens configured Quality Gates in a single-file report without gate outcomes", async ({ page }) => {
    bootstrap = await bootstrapReport(
      { reportConfig: makeReportConfig({ name: "Empty gates" }), qualityGateResults: [] },
      { singleFile: true, defaultTab: "qualityGate" },
    );

    await page.goto(bootstrap.url);
    await expect(page).toHaveURL(/#qualityGate$/);
    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("No quality gate results available", { exact: true })).toBeVisible();
  });

  test("opens passing gates first and keeps explicit tab choices across refresh and Back", async ({ page }) => {
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({ name: "Passing checks" }),
      testResults: [],
      qualityGateResults: [qualityGateResult("passed", "lint", "Lint passed", 0, 0)],
    });

    await page.goto(`${bootstrap.url}?source=ci`);
    const gates = qualityGatesPage.qualityGatesTabLocator;
    const results = page.getByTestId("nav-tab-results");
    await expect(gates).toHaveAttribute("aria-current", "true");
    await expect(gates.locator("+ button")).toHaveAttribute("data-testid", "nav-tab-results");
    await expect(qualityGatesPage.qualityGatesPassedResultLocator).toHaveCount(1);
    const neutralBackground = await results
      .getByTestId("counter")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect(gates.getByTestId("counter")).toHaveText("1");
    await expect(gates.getByTestId("counter")).toHaveCSS("background-color", neutralBackground);
    await expect(gates).toHaveAccessibleDescription("0 failed, 1 passed");

    await results.click();
    await expect(page).toHaveURL(/source=ci#results$/);
    await page.reload();
    await expect(results).toHaveAttribute("aria-current", "true");
    await page.goBack();
    await expect(gates).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("2");
    await expect(results).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("1");
    await expect(gates).toHaveAttribute("aria-current", "true");
  });

  test("keeps a filtered link on Results when there are no matching failures", async ({ page }) => {
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({ name: "Passing report" }),
      testResults: [makeTestResult({ name: "Checkout", fullName: "shop#checkout", status: Status.PASSED })],
      qualityGateResults: [qualityGateResult("passed", "lint", "Lint passed", 0, 0)],
    });

    await page.goto(`${bootstrap.url}?status=failed`);
    await expect(page).toHaveURL(/\?status=failed#results$/);
    await expect(page.getByTestId("nav-tab-results")).toHaveAttribute("aria-current", "true");
    const failed = page.getByTestId("tab-failed");
    await expect(failed).toHaveAttribute("aria-current", "true");
    await expect(failed.getByTestId("counter")).toHaveText("0");
    await expect(page.getByTestId("tree-leaf")).toHaveCount(0);
    await page.getByTestId("tab-all").click();
    await expect(page.getByTestId("tree-leaf")).toContainText("Checkout");
  });

  test("surfaces gate widget errors and hides the tab for an absent widget", async ({ page }) => {
    bootstrap = await bootstrapReport({ reportConfig: makeReportConfig({ name: "Gate widget" }) });
    let response = { status: 500, body: "" };
    await page.route("**/widgets/quality-gate.json*", (route) => route.fulfill(response));
    const gates = qualityGatesPage.qualityGatesTabLocator;
    await page.goto(bootstrap.url);
    await expect(gates).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("alert")).toContainText("500");
    await expect(gates.getByTestId("counter")).toHaveCount(0);

    response = { status: 200, body: "{" };
    await page.reload();
    await expect(page).toHaveURL(/#qualityGate$/);
    await expect(gates).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("alert")).toHaveText(/\S+/);
    await expect(page.getByRole("alert")).not.toContainText("500");
    await expect(gates.getByTestId("counter")).toHaveCount(0);

    response = { status: 404, body: "" };
    await page.reload();
    await expect(page).toHaveURL(/#results$/);
    await expect(gates).toHaveCount(0);
  });

  test("opens filtered Results ahead of the default section and respects explicit links", async ({ page }) => {
    bootstrap = await bootstrapReport(
      {
        reportConfig: makeReportConfig({ name: "Filtered landing" }),
        testResults: [
          makeTestResult({ name: "Payment failed", fullName: "payments#failed", status: Status.FAILED }),
          makeTestResult({ name: "Login passed", fullName: "login#passed", status: Status.PASSED }),
        ],
        qualityGateResults: [qualityGateResult("failed", "maxFailures", "One failure", 1, 0)],
      },
      { sections: ["timeline"], defaultSection: "timeline", defaultTab: "globalErrors" },
    );

    await page.goto(bootstrap.url);
    await expect(page).toHaveURL(/#timeline$/);
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.getByRole("button", { name: "Report", exact: true }).click();
    await expect(page).toHaveURL(/#globalErrors$/);
    await expect(page.getByTestId("nav-tab-globalErrors")).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("No global errors information available", { exact: true })).toBeVisible();

    await page.goto(`${bootstrap.url}?status=failed`);
    const results = page.getByTestId("nav-tab-results");
    const tests = page.getByTestId("tree-leaf");
    await expect(results).toHaveAttribute("aria-current", "true");
    await expect(tests).toHaveCount(1);
    await expect(tests).toContainText("Payment failed");

    await qualityGatesPage.qualityGatesTabLocator.click();
    await expect(page).toHaveURL(/status=failed#qualityGate$/);
    await page.reload();
    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");
    await results.click();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(/#results$/);
    await expect(tests).toHaveCount(2);

    await tests.filter({ hasText: "Payment failed" }).click();
    const testTitle = page.getByTestId("test-result-info-title");
    await expect(testTitle).toHaveText("Payment failed");
    const testLink = new URL(page.url());
    expect(testLink.hash).toMatch(/^#[^/]+$/);
    expect(testLink.hash).not.toBe("#results");
    testLink.searchParams.set("status", "passed");
    await page.goto(testLink.href);
    await expect(testTitle).toHaveText("Payment failed");
  });

  test("should not render quality gate sections when there're results without any environment", async ({ page }) => {
    const fixture = {
      qualityGateResults: [
        qualityGateResult("failed", "foo", "bar", 0, 0),
        qualityGateResult("failed", "bar", "baz", 0, 0),
      ] as AllureQualityGateResult[],
    };
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        name: "Test Report",
        appendHistory: false,
      }),
      testResults: [],
      qualityGateResults: fixture.qualityGateResults,
    });

    await page.goto(bootstrap.url);

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");

    await expect(qualityGatesPage.qualityGatesTabLocator).toContainText("2");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(2);
    await expect(qualityGatesPage.qualityGatesResultLocator.nth(0).getByTestId("quality-gate-result-rule")).toHaveText(
      fixture.qualityGateResults[0].key,
    );
    await expect(
      qualityGatesPage.qualityGatesResultLocator.nth(0).getByTestId("quality-gate-result-message"),
    ).toContainText(fixture.qualityGateResults[0].details?.message ?? "");
    await expect(qualityGatesPage.qualityGatesResultLocator.nth(1).getByTestId("quality-gate-result-rule")).toHaveText(
      fixture.qualityGateResults[1].key,
    );
    await expect(
      qualityGatesPage.qualityGatesResultLocator.nth(1).getByTestId("quality-gate-result-message"),
    ).toContainText(fixture.qualityGateResults[1].details?.message ?? "");

    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(0);

    await qualityGatesPage.attachScreenshot();
  });

  test("should list failures first and toggle the gate message and related results together", async ({ page }) => {
    const checkout = makeTestResult({ name: "Checkout", status: Status.FAILED, stage: Stage.FINISHED });
    const failedMessage = "The number of failed tests exceeds the threshold of 0";
    const passedOutput = "Type check passed";
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        name: "Test Report",
        appendHistory: false,
      }),
      testResults: [checkout],
      qualityGateResults: [
        {
          key: "typecheck",
          status: "passed",
          source: { type: "command", command: "npm run typecheck" },
          details: { stderr: "", stdout: passedOutput, testResults: [md5(checkout.uuid)] },
        },
        {
          key: "maxFailures",
          status: "failed",
          source: { type: "rule" },
          details: { message: failedMessage, actual: 1, expected: 0, testResults: [md5(checkout.uuid)] },
        },
        {
          key: "lint",
          status: "failed",
          source: { type: "command", command: "npm run lint" },
          details: { stderr: "Lint failed" },
        },
      ],
      globals: { errors: [{ message: "Runner error" }] },
    });

    await page.goto(bootstrap.url);

    await qualityGatesPage.qualityGatesTabLocator.click();

    const failedBackground = await page
      .getByTestId("nav-tab-globalErrors")
      .getByTestId("counter")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    const gateCounter = qualityGatesPage.qualityGatesTabLocator.getByTestId("counter");
    await expect(gateCounter).toHaveText("2");
    await expect(gateCounter).toHaveCSS("background-color", failedBackground);
    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAccessibleDescription("2 failed, 1 passed");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(3);
    await expect(qualityGatesPage.qualityGatesFailedResultLocator).toHaveCount(2);
    await expect(qualityGatesPage.qualityGatesPassedResultLocator).toHaveCount(1);
    await expect(page.getByRole("alert", { name: "Report failed" })).toHaveCount(0);

    const failedResult = qualityGatesPage.qualityGatesResultLocator.nth(0);
    const failedCommand = qualityGatesPage.qualityGatesResultLocator.nth(1);
    const passedResult = qualityGatesPage.qualityGatesResultLocator.nth(2);

    await expect(failedResult.getByTestId("quality-gate-result-message")).toContainText(failedMessage);
    await expect(failedCommand.getByTestId("quality-gate-result-command")).toHaveText("npm run lint");
    await expect(failedCommand.getByTestId("quality-gate-result-message")).toContainText("Lint failed");
    const failedToggle = failedResult.getByRole("button", { name: /maxFailures/ });
    const passedToggle = passedResult.getByRole("button", { name: /typecheck/ });
    const failedTitle = failedResult.getByTestId("quality-gate-result-rule");
    const failedIcon = failedResult.getByTestId("quality-gate-result-failed-icon");
    const checkoutRow = failedResult.getByTestId("tree-leaf").filter({ hasText: "Checkout" });
    const command = passedResult.getByText("npm run typecheck", { exact: true });
    await expect(failedToggle).toHaveAttribute("aria-expanded", "true");
    await expect(passedToggle).toHaveAttribute("aria-expanded", "false");
    const passedMessage = passedResult.getByTestId("quality-gate-result-message");
    await expect(passedMessage).toBeHidden();
    await expect(command).toBeVisible();
    await expect(checkoutRow).toBeHidden();
    await expect(passedResult.getByTestId("tree-arrow")).toBeHidden();
    await expect(passedResult.getByTestId("tree-leaf")).toBeHidden();

    await failedTitle.click();
    await expect(failedToggle).toHaveAttribute("aria-expanded", "true");
    await failedIcon.click();
    await expect(failedToggle).toHaveAttribute("aria-expanded", "true");
    const titleBounds = (await failedTitle.boundingBox())!;
    const iconBounds = (await failedIcon.boundingBox())!;
    expect(Math.abs(titleBounds.y + titleBounds.height / 2 - (iconBounds.y + iconBounds.height / 2))).toBeLessThan(1);
    await failedToggle.hover();
    await expect(failedToggle).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(failedTitle.locator("..")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await qualityGatesPage.attachScreenshot();

    await failedResult.getByTestId("tree-arrow").click();
    await expect(checkoutRow).toBeVisible();
    await passedToggle.press("Enter");
    await expect(passedMessage).toContainText(passedOutput);
    await expect(passedResult.getByTestId("tree-arrow")).toBeVisible();
    await expect(passedResult.getByTestId("tree-leaf")).toBeHidden();
    await expect(command).toBeVisible();
    await failedToggle.press("Space");
    await expect(failedResult.getByTestId("quality-gate-result-message")).toBeHidden();
    await expect(failedResult.getByTestId("quality-gate-result-test-results-title")).toBeHidden();
    await expect(checkoutRow).toBeHidden();
    await expect(passedMessage).toBeVisible();

    await page.reload();
    await expect(failedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(passedToggle).toHaveAttribute("aria-expanded", "true");
    await expect(checkoutRow).toBeHidden();
    await failedToggle.click();
    await passedToggle.click();
    await expect(failedResult.getByTestId("quality-gate-result-message")).toBeVisible();
    await expect(failedResult.getByTestId("tree-arrow")).toBeVisible();
    await expect(passedMessage).toBeHidden();
    await expect(passedResult.getByTestId("quality-gate-result-test-results-title")).toBeHidden();
    await expect(command).toBeVisible();
  });

  test("should allow opening a gate with related tests and no message", async ({ page }) => {
    const checkout = makeTestResult({ name: "Checkout", status: Status.PASSED, stage: Stage.FINISHED });
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({ name: "Related tests" }),
      testResults: [checkout],
      qualityGateResults: [
        { key: "checkout", status: "passed", source: { type: "rule" }, details: { testResults: [md5(checkout.uuid)] } },
      ],
    });

    await page.goto(bootstrap.url);
    const gate = qualityGatesPage.qualityGatesResultLocator;
    const arrow = gate.getByRole("button", { name: "checkout", exact: true });
    const relatedTests = gate.getByTestId("quality-gate-result-test-results-title");
    await expect(arrow).toHaveAttribute("aria-expanded", "false");
    await expect(relatedTests).toHaveCount(0);
    await arrow.click();
    await expect(relatedTests).toBeVisible();
    await expect(gate.getByTestId("quality-gate-result-message")).toHaveCount(0);
    await expect(gate.getByTestId("tree-leaf")).toBeHidden();
    await relatedTests.getByTestId("tree-arrow").click();
    await expect(gate.getByTestId("tree-leaf")).toContainText("Checkout");
    await arrow.click();
    await expect(relatedTests).toHaveCount(1);
    await expect(relatedTests).toBeHidden();
    await arrow.click();
    await expect(gate.getByTestId("tree-leaf")).toBeVisible();
  });

  test("should match Results indentation and hover behavior in nested related tests", async ({ page }) => {
    const checkout = makeTestResult({
      name: "Checkout",
      status: Status.FAILED,
      stage: Stage.FINISHED,
      labels: [{ name: "suite", value: "Payments" }],
    });
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({ name: "Related tests" }),
      testResults: [checkout],
      qualityGateResults: [
        {
          key: "maxFailures",
          status: "failed",
          source: { type: "rule" },
          details: { message: "Checkout failed", testResults: [md5(checkout.uuid)] },
        },
      ],
    });

    await page.goto(`${bootstrap.url}#results`);
    const resultsGroup = page.getByTestId("tree-section").filter({ hasText: "Payments" });
    const resultsLeaf = page.getByTestId("tree-leaf");
    await expect(resultsLeaf).toBeVisible();
    const indent = (await resultsLeaf.boundingBox())!.x - (await resultsGroup.boundingBox())!.x;
    expect(indent).toBeGreaterThan(0);
    await resultsLeaf.hover();
    const hoverColor = await resultsLeaf.evaluate(async (row) => {
      await Promise.all(row.getAnimations().map((animation) => animation.finished));
      return getComputedStyle(row).backgroundColor;
    });

    await qualityGatesPage.qualityGatesTabLocator.click();
    const related = page.getByTestId("quality-gate-result-test-results-title");
    const heading = related.getByTestId("tree-section").filter({ hasText: "Related test results" });
    const group = related.getByTestId("tree-section").filter({ hasText: "Payments" });
    const leaf = related.getByTestId("tree-leaf");
    await expect(group).toBeHidden();
    await heading.getByTestId("tree-arrow").click();
    await expect(leaf).toBeHidden();
    await group.getByTestId("tree-arrow").click();
    await expect(leaf).toBeVisible();

    const groupX = (await group.boundingBox())!.x;
    expect(groupX - (await heading.boundingBox())!.x).toBeCloseTo(indent);
    expect((await leaf.boundingBox())!.x - groupX).toBeCloseTo(indent);
    await leaf.hover();
    await expect(leaf).toHaveCSS("background-color", hoverColor);
    await expect(heading).toHaveCSS("box-shadow", "none");
    await expect(group.getByTestId("tree-subtree-toggle")).toHaveCSS("opacity", "0");

    await group.hover();
    const toggle = group.getByRole("button", { name: "Collapse all", exact: true });
    await expect(toggle).toHaveCSS("opacity", "1");
    await toggle.hover();
    await expect(page.getByText("Collapse all", { exact: true })).toBeVisible();
    await qualityGatesPage.attachScreenshot("Nested related tests");
  });

  test("should render quality gate sections with environments from validation results", async ({ page }) => {
    const fixture = {
      qualityGateResults: [
        qualityGateResult("failed", "foo", "bar", 0, 0, "foo"),
        qualityGateResult("failed", "bar", "baz", 0, 0, "bar"),
      ] as AllureQualityGateResult[],
    };
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        name: "Test Report",
        appendHistory: false,
      }),
      testResults: [],
      qualityGateResults: fixture.qualityGateResults,
    });

    await page.goto(bootstrap.url);

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");

    await expect(qualityGatesPage.qualityGatesTabLocator).toContainText("2");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(2);
    await expect(qualityGatesPage.qualityGatesResultLocator.nth(0).getByTestId("quality-gate-result-rule")).toHaveText(
      fixture.qualityGateResults[0].key,
    );
    await expect(
      qualityGatesPage.qualityGatesResultLocator.nth(0).getByTestId("quality-gate-result-message"),
    ).toContainText(fixture.qualityGateResults[0].details?.message ?? "");
    await expect(qualityGatesPage.qualityGatesResultLocator.nth(1).getByTestId("quality-gate-result-rule")).toHaveText(
      fixture.qualityGateResults[1].key,
    );
    await expect(
      qualityGatesPage.qualityGatesResultLocator.nth(1).getByTestId("quality-gate-result-message"),
    ).toContainText(fixture.qualityGateResults[1].details?.message ?? "");
    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(2);

    await qualityGatesPage.attachScreenshot();
  });

  test("should allow to switch between environments to see certain quality gate results", async ({ page }) => {
    const now = Date.now();
    const fixtures = {
      testResults: [
        {
          name: "0 sample passed test",
          fullName: "sample.js#0 sample passed test",
          historyId: "1",
          testCaseId: "1",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: now,
          stop: now + 1000,
        },
        {
          name: "1 sample passed test",
          fullName: "sample.js#1 sample passed test",
          historyId: "2",
          testCaseId: "2",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: now + 1000,
          stop: now + 2000,
          labels: [
            {
              name: "env",
              value: "foo",
            },
          ],
        },
        {
          name: "2 sample passed test",
          fullName: "sample.js#2 sample passed test",
          historyId: "3",
          testCaseId: "3",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: now + 2000,
          stop: now + 3000,
          labels: [
            {
              name: "env",
              value: "foo",
            },
          ],
        },
        {
          name: "2 sample passed test",
          fullName: "sample.js#2 sample passed test",
          historyId: "3",
          testCaseId: "3",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: now + 3000,
          stop: now + 4000,
          labels: [
            {
              name: "env",
              value: "bar",
            },
          ],
        },
      ],
      qualityGateResults: [
        qualityGateResult("failed", "foo", "bar", 0, 0, "foo"),
        qualityGateResult("passed", "foo", "baz", 0, 0, "bar"),
      ] as AllureQualityGateResult[],
    };
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({
        name: "Test Report",
        appendHistory: false,
        environments: {
          foo: {
            matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
          },
          bar: {
            matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "bar"),
          },
        },
      }),
      testResults: fixtures.testResults,
      qualityGateResults: fixtures.qualityGateResults,
    });

    await page.goto(bootstrap.url);

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");

    await expect(qualityGatesPage.qualityGatesTabLocator.getByTestId("counter")).toHaveText("1");
    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAccessibleDescription("1 failed, 1 passed");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(2);
    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(2);

    await qualityGatesPage.qualityGatesResultLocator.nth(1).getByRole("button", { name: /foo/ }).click();
    await expect(
      qualityGatesPage.qualityGatesResultLocator.nth(1).getByTestId("quality-gate-result-message"),
    ).toBeVisible();

    await commonPage.selectEnv("foo");

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAccessibleDescription("1 failed, 0 passed");
    await expect(qualityGatesPage.qualityGatesTabLocator).toContainText("1");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(1);
    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(0);

    const toggle = qualityGatesPage.qualityGatesResultLocator.getByRole("button", { name: /foo/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await commonPage.selectEnv("bar");

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAccessibleDescription("0 failed, 1 passed");
    await expect(qualityGatesPage.qualityGatesTabLocator).toContainText("1");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(1);
    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(0);

    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(qualityGatesPage.qualityGatesResultMessageLocator).toContainText("baz");

    await commonPage.selectEnv("default");

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAccessibleDescription("0 failed, 0 passed");
    await expect(qualityGatesPage.qualityGatesTabLocator).toContainText("0");
    await expect(qualityGatesPage.qualityGatesResultLocator).toHaveCount(0);
    await expect(qualityGatesPage.qualityGatesSectionLocator).toHaveCount(0);

    await expect(qualityGatesPage.qualityGatesTabLocator).toHaveAttribute("aria-current", "true");
    await page.goto(bootstrap.url);
    await expect(page.getByTestId("nav-tab-results")).toHaveAttribute("aria-current", "true");
    await expect(qualityGatesPage.qualityGatesTabLocator).toBeVisible();

    await qualityGatesPage.attachScreenshot();
  });
});
