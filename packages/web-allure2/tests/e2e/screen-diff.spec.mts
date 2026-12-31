import { expect, test } from "@playwright/test";

import { fixtures, REPORT_MODES } from "./support/fixtures.mts";
import { openCaseFromTree } from "./support/report.mts";
import { previewContainerFor, stepLocator } from "./support/ui.mts";

const screenDiff = fixtures.screenDiff;

const svgImage = (width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`,
  )}`;

const overlayCases = [
  { title: "a taller actual image", expected: { width: 400, height: 200 }, actual: { width: 400, height: 500 } },
  { title: "a shorter actual image", expected: { width: 400, height: 500 }, actual: { width: 400, height: 200 } },
  { title: "images of equal size", expected: { width: 400, height: 300 }, actual: { width: 400, height: 300 } },
  { title: "a wider actual image", expected: { width: 400, height: 200 }, actual: { width: 2000, height: 200 } },
  {
    title: "a right-to-left report",
    expected: { width: 400, height: 200 },
    actual: { width: 400, height: 500 },
    direction: "rtl",
  },
];

test.describe("Screen Diff", () => {
  for (const { title, expected, actual, direction = "ltr" } of overlayCases) {
    test(`fits both images into the overlay for ${title}`, async ({ page }) => {
      await page.route("**/data/attachments/*", (route) =>
        route.fulfill({
          json: {
            expected: svgImage(expected.width, expected.height),
            actual: svgImage(actual.width, actual.height),
            diff: svgImage(expected.width, expected.height),
          },
        }),
      );
      await openCaseFromTree(page, {
        fixture: screenDiff.name,
        mode: REPORT_MODES.DIRECTORY,
        tab: "suites",
        caseName: screenDiff.caseName,
      });

      const checkoutStep = stepLocator(page, screenDiff.steps.checkout);
      await checkoutStep.locator(".step__name").first().click();
      const checkoutRow = checkoutStep.locator(".attachment-row", { hasText: screenDiff.attachments.checkout });
      await checkoutRow.click();
      const preview = previewContainerFor(checkoutRow);
      await preview.locator('.screen-diff__switchers input[value="overlay"]').check();

      await page.evaluate((dir) => (document.dir = dir), direction);

      const overlay = preview.locator(".screen-diff__overlay");
      const imageOver = overlay.locator(".screen-diff__image-over");
      await expect
        .poll(() =>
          overlay
            .locator("img")
            .evaluateAll((images: HTMLImageElement[]) =>
              images.map((image) => ({ width: image.clientWidth, height: image.clientHeight })),
            ),
        )
        .toEqual([expected, actual]);

      const tallest = Math.max(expected.height, actual.height);
      const overlayHeight = await overlay.evaluate((element) => element.clientHeight);
      expect(overlayHeight).toBeGreaterThanOrEqual(tallest);
      expect(overlayHeight).toBeLessThan(tallest + 10);
      expect(await imageOver.evaluate((element) => element.clientHeight)).toBe(overlayHeight);
      expect(await overlay.evaluate((element) => element.scrollWidth)).toBeGreaterThanOrEqual(
        Math.max(expected.width, actual.width),
      );

      await overlay.hover({ position: { x: 100, y: tallest - 10 } });
      await expect
        .poll(() =>
          imageOver.evaluate((element) => {
            const { left } = element.parentElement!.getBoundingClientRect();
            const layer = element.getBoundingClientRect();
            return Math.abs(layer.left - left) + Math.abs(layer.right - left - 100);
          }),
        )
        .toBeLessThan(5);
    });
  }

  test("renders the dedicated screen-diff block and persists the selected mode", async ({ page }) => {
    await openCaseFromTree(page, {
      fixture: screenDiff.name,
      mode: REPORT_MODES.DIRECTORY,
      tab: "suites",
      caseName: screenDiff.caseName,
    });

    await expect(page.locator(".pane__section-title", { hasText: screenDiff.blockTitle })).toBeVisible();
    await expect(page.locator('.screen-diff__switchers input[value="diff"]')).toBeChecked();

    await page.locator('.screen-diff__switchers input[value="overlay"]').check();
    await expect(page.locator(".screen-diff__overlay")).toBeVisible();

    await page.reload();
    await expect(page.locator(".test-result__name")).toContainText(screenDiff.caseName);
    await expect(page.locator(".pane__section-title", { hasText: screenDiff.blockTitle })).toBeVisible();
    await expect(page.locator('.screen-diff__switchers input[value="overlay"]')).toBeChecked();
    await expect(page.locator(".screen-diff__overlay")).toBeVisible();

    await expect(page.locator('.attachment-row[data-type="application/vnd.allure.image.diff"]')).toHaveCount(3);

    const checkoutStep = stepLocator(page, screenDiff.steps.checkout);
    await checkoutStep.locator(".step__name").first().click();
    await expect(checkoutStep).toHaveClass(/step_expanded/);

    const checkoutRow = checkoutStep.locator(".attachment-row", {
      hasText: screenDiff.attachments.checkout,
    });
    await expect(checkoutRow).toBeVisible();
    await checkoutRow.click();

    const checkoutPreview = previewContainerFor(checkoutRow);
    await expect(checkoutPreview.locator(".screen-diff__content")).toBeVisible();
    await expect(checkoutPreview.locator('.screen-diff__switchers input[value="overlay"]')).toBeChecked();
    await expect(checkoutPreview.locator(".screen-diff__overlay")).toBeVisible();
    await checkoutPreview.locator('.screen-diff__switchers input[value="diff"]').check();
    await expect(checkoutPreview.locator('.screen-diff__switchers input[value="diff"]')).toBeChecked();
  });
});
