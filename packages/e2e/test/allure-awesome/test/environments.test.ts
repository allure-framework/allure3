import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { CommonPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";

let bootstrap: ReportBootstrap;
let commonPage: CommonPage;
let treePage: TreePage;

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
};

const longUnicodeEnv = "я".repeat(64);
const longUnicodeEnvId = "long_unicode_env";

test.beforeEach(async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("environments");
  await story("environments");
  await label("coverage", "environments");
  commonPage = new CommonPage(page);
  treePage = new TreePage(page);

  bootstrap = await bootstrapReport({
    reportConfig: {
      name: "Sample allure report",
      appendHistory: false,

      variables: {
        env_variable: "unknown",
      },
      environments: {
        foo: {
          variables: {
            env_variable: "foo",
            env_specific_variable: "foo",
          },
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
        },
        bar: {
          variables: {
            env_variable: "bar",
            env_specific_variable: "bar",
          },
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "bar"),
        },
        [longUnicodeEnvId]: {
          name: longUnicodeEnv,
          variables: {
            env_variable: longUnicodeEnv,
          },
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === longUnicodeEnv),
        },
      },
    },
    testResults: fixtures.testResults.concat({
      name: "3 sample passed test with long unicode env",
      fullName: "sample.js#3 sample passed test with long unicode env",
      historyId: "4",
      testCaseId: "4",
      status: Status.PASSED,
      stage: Stage.FINISHED,
      start: now + 4000,
      stop: now + 5000,
      labels: [
        {
          name: "env",
          value: longUnicodeEnv,
        },
      ],
    }),
  });

  await page.goto(bootstrap.url);
});

test.afterAll(async () => {
  await bootstrap?.shutdown?.();
});

test.describe("environments", () => {
  test("should render all environment tree sections by default and allow to toggle them", async () => {
    const expectExpandedTree = async () => {
      await expect(treePage.envSectionContentLocator).toHaveCount(4);
      for (const section of await treePage.envSectionContentLocator.all()) {
        await expect(section).toBeVisible();
      }
      await expect(treePage.leafLocator).toHaveCount(5);
    };

    await expect(commonPage.envPickerButtonLocator).toHaveText("All");
    await expect(treePage.envSectionButtonLocator).toHaveCount(4);
    await expectExpandedTree();

    const buttons = await treePage.envSectionButtonLocator.all();
    for (const button of buttons) {
      await button.click();
    }

    await expect(treePage.envSectionContentLocator).toHaveCount(0);
    await expect(treePage.leafLocator).toHaveCount(0);

    for (const button of buttons) {
      await button.click();
    }

    await expectExpandedTree();
  });

  test("should allow to switch environments using the picker in the header", async () => {
    await expect(commonPage.envPickerButtonLocator).toHaveText("All");
    await commonPage.selectEnv("foo");
    await expect(treePage.envSectionContentLocator).toHaveCount(0);
    await expect(treePage.envSectionButtonLocator).toHaveCount(0);
    await expect(treePage.leafLocator).toHaveCount(2);
  });

  test("should render statistics for all environments by default", async () => {
    const total = await treePage.getMetadataValue("total");
    const passed = await treePage.getMetadataValue("passed");

    expect(passed).toEqual("5");
    expect(total).toEqual("5");
  });

  test("shouldn't render any environment for test result which doesn't match any environment", async ({ page }) => {
    const envItems = page.getByTestId("test-result-env-item");
    const envTab = page.getByText("Environments");

    await treePage.openTestResultByNthLeaf(0);
    await envTab.click();

    await expect(envItems).toHaveCount(0);
  });

  test("should render a matched environment for test result", async ({ page }) => {
    const envItems = page.getByTestId("test-result-env-item");
    const envTab = page.getByText("Environments");

    await treePage.openTestResultByNthLeaf(1);
    await expect(envTab).toContainText("1");
    await envTab.click();
    await expect(envItems).toHaveCount(1);

    const pageUrl = page.url();
    const envItem = envItems.nth(0);

    await expect(envItem).toContainText("foo");
    await expect(envItems.getByTestId("test-result-env-item-new-tab-button")).not.toBeVisible();
    await envItem.click();
    expect(page.url()).toBe(pageUrl);
  });

  test("should render several environments for test result", async ({ page, context }) => {
    const envItems = page.getByTestId("test-result-env-item");
    const envTab = page.getByText("Environments");

    await commonPage.selectEnv("bar");
    await treePage.openTestResultByNthLeaf(0);
    await expect(envTab).toContainText("2");
    await envTab.click();
    await expect(envItems).toHaveCount(2);

    await expect(envItems.nth(0)).toContainText("foo");
    await expect(envItems.nth(0).getByTestId("test-result-env-item-new-tab-button")).toBeVisible();
    await expect(envItems.nth(1)).toContainText("bar");
    await expect(envItems.nth(1).getByTestId("test-result-env-item-new-tab-button")).not.toBeVisible();

    const pageUrl = page.url();

    expect(context.pages()).toHaveLength(1);
    expect(context.pages()[0].url()).toBe(pageUrl);

    const [newTab] = await Promise.all([
      context.waitForEvent("page"),
      envItems.nth(0).getByTestId("test-result-env-item-new-tab-button").click(),
    ]);

    expect(context.pages()[0].url()).toBe(pageUrl);
    expect(newTab.url()).not.toBe(pageUrl);
  });

  test("keeps the open result visible when another environment cannot be loaded", async ({ page }) => {
    await commonPage.selectEnv("bar");
    await treePage.openTestResultByNthLeaf(0);

    const tab = page.getByText("Environments");

    await expect(tab).toContainText("2");
    await page.route("**/data/test-results/*", (route) => route.fulfill({ status: 404 }));
    await tab.click();

    await expect(page.getByTestId("test-result-env-item")).toContainText("bar");
    await expect(page.getByRole("alert")).toContainText("foo");
    await expect(page.getByRole("alert")).toContainText("404");
  });

  test("should use different navigations between all environments and a specific one", async ({ page }) => {
    const treeLeaves = page.getByTestId("tree-leaf");
    const navCounter = page.getByTestId("test-result-nav-current");

    await treePage.openTestResultByNthLeaf(0);
    await expect(navCounter).toHaveText("1/5");
    await page.goto(bootstrap.url);
    await commonPage.selectEnv("bar");
    await expect(treeLeaves).toHaveCount(1);
    await treePage.openTestResultByNthLeaf(0);
    await expect(navCounter).toHaveText("1/1");
  });

  test("should render report variables by default", async ({ page }) => {
    const reportVariablesSection = page.getByTestId("report-variables");
    const reportVariablesButton = page.getByTestId("report-variables-button");
    const reportVariablesItems = page.getByTestId("metadata-item");

    await expect(reportVariablesSection).toBeVisible();
    await expect(reportVariablesButton).toContainText("1");
    await expect(reportVariablesItems).toHaveCount(1);
    await expect(reportVariablesItems.nth(0).getByTestId("metadata-item-key")).toHaveText("env_variable");
    await expect(reportVariablesItems.nth(0).getByTestId("metadata-item-value")).toHaveText("unknown");
  });

  test("toggles Variables with the keyboard while the tree is active", async ({ page }) => {
    const button = page.getByTestId("report-variables-button");
    const item = page.getByTestId("report-variables").getByTestId("metadata-item");

    await expect(item).toBeVisible();
    await button.focus();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(item).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();

    await page.keyboard.press("Space");
    await expect(item).toBeVisible();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(button).toBeFocused();
  });

  test("returns keyboard control to the tree after focusing Variables", async ({ page }) => {
    // Enter only opens a focused row inside the tree scrollport.
    await page.setViewportSize({ width: 1280, height: 1080 });
    await commonPage.selectEnv("foo");
    await expect(treePage.leafLocator).toHaveCount(2);
    const button = page.getByTestId("report-variables-button");

    await button.focus();
    await page.keyboard.press("[");
    await expect(button).not.toBeFocused();

    await button.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("test-result-info-title")).toHaveText("2 sample passed test");
  });

  test("opens the selected tree row after Escape from Labels in split layout", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1080 });
    await commonPage.selectEnv("foo");
    await commonPage.toggleLayout();
    await expect(commonPage.splitLayoutLocator).toBeVisible();
    await treePage.openTestResultByTitle("1 sample passed test");

    await page.keyboard.press("[");
    await page.keyboard.press("End");
    await page.keyboard.press("]");
    const labels = page.getByRole("button", { name: /^Labels/ });
    await labels.focus();
    await expect(labels).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(labels).not.toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("test-result-info-title")).toHaveText("2 sample passed test");
  });

  test("should render environment variables for a chosen environment", async ({ page }) => {
    const reportVariablesSection = page.getByTestId("report-variables");
    const reportVariablesButton = page.getByTestId("report-variables-button");
    const reportVariablesItems = page.getByTestId("metadata-item");

    await commonPage.selectEnv("foo");
    await expect(reportVariablesSection).toBeVisible();
    await expect(reportVariablesButton).toContainText("2");
    await expect(reportVariablesItems).toHaveCount(2);
    await expect(reportVariablesItems.nth(0).getByTestId("metadata-item-key")).toHaveText("env_variable");
    await expect(reportVariablesItems.nth(0).getByTestId("metadata-item-value")).toHaveText("foo");
    await expect(reportVariablesItems.nth(1).getByTestId("metadata-item-key")).toHaveText("env_specific_variable");
    await expect(reportVariablesItems.nth(1).getByTestId("metadata-item-value")).toHaveText("foo");
  });
});
