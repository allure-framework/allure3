import { type Locator, expect, test } from "@playwright/test";
import { Stage, Status, epic, feature, label, story } from "allure-js-commons";

import { TestResultPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";
import { makeReportConfig, makeTestResult, makeTestResultNames } from "../utils/mocks.js";

const longValue = Array.from({ length: 30 }, (_, i) => `part-${i}`).join(" ");
const longLink = `https://example.com/${"segment/".repeat(30)}`;

const { name: testName, fullName: testFullName } = makeTestResultNames("test with long parameter values");

test.describe("long parameter values", () => {
  let bootstrap: ReportBootstrap;

  test.beforeAll(async () => {
    bootstrap = await bootstrapReport({
      reportConfig: makeReportConfig({ name: "Sample allure report" }),
      testResults: [
        makeTestResult({
          name: testName,
          fullName: testFullName,
          status: Status.PASSED,
          stage: Stage.FINISHED,
          parameters: [{ name: "reason", value: longValue }],
          links: [],
          labels: [{ name: "story", value: longValue }],
          steps: [
            {
              type: "step",
              name: "step with parameters",
              status: Status.PASSED,
              parameters: [{ name: "step reason", value: longValue }],
              steps: [],
            },
          ] as any,
        }),
        makeTestResult({
          name: "test with a long link value",
          fullName: "sample.js#test with a long link value",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          links: [{ name: longLink, url: longLink, type: "link" }],
        }),
      ],
    });
  });

  test.beforeEach(async ({ browserName, page }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("parameters");
    await story("long values");

    await page.goto(bootstrap.url);
    await new TreePage(page).openTestResultByTitle(testName);
    await new TestResultPage(page).expandStepByTitle("step with parameters");
  });

  test.afterAll(async () => {
    await bootstrap?.shutdown?.();
  });

  // every box around the value which hides the overflow, so none of them may be scrolled
  const scrollIntoViewAndGetScrolls = (value: Locator) =>
    value.evaluate((element) => {
      element.scrollIntoView({ block: "center", inline: "center" });

      const scrolls: number[] = [];

      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        scrolls.push(node.scrollLeft);
      }

      return scrolls.filter(Boolean);
    });

  test("should not shift the text of a long value when the value is scrolled into view", async ({ page }) => {
    const values = page.getByTestId("metadata-item-value").getByText(longValue, { exact: true });

    await expect(values).toHaveCount(3);

    for (const value of await values.all()) {
      expect(await scrollIntoViewAndGetScrolls(value)).toEqual([]);
    }
  });

  test("should truncate a long value and show it in full in the popup", async ({ page }) => {
    const values = page.getByTestId("metadata-item-value").getByText(longValue, { exact: true });

    await expect(values).toHaveCount(3);

    for (const value of await values.all()) {
      const isTruncated = await value.evaluate((element) => {
        const pill = element.parentElement!;

        return element.getBoundingClientRect().width > pill.getBoundingClientRect().width;
      });

      expect(isTruncated).toBe(true);
      expect(
        await value.evaluate((element) => {
          const cell = element.closest('[data-testid="metadata-item-value"]')!;

          return element.parentElement!.getBoundingClientRect().right <= cell.getBoundingClientRect().right;
        }),
      ).toBe(true);
    }

    // the middle of the whole text is cut off, so the click goes to its visible beginning
    await values.first().click({ position: { x: 10, y: 5 } });

    await expect(page.getByRole("list").getByText(longValue, { exact: true })).toBeVisible();
  });
});
