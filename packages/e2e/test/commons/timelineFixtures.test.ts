import AwesomePlugin from "@allurereport/plugin-awesome";
import ClassicPlugin from "@allurereport/plugin-classic";
import { expect, test } from "@playwright/test";
import { Status } from "allure-js-commons";

import { bootstrapReport, type ReportBootstrap } from "../utils/index.js";

test.describe("execution timeline fixtures", () => {
  let report: ReportBootstrap;
  const name = "test with overlapping teardown";

  test.beforeAll(async () => {
    report = await bootstrapReport({
      reportConfig: {
        plugins: [
          { id: "awesome", enabled: true, options: {}, plugin: new AwesomePlugin({ sections: ["timeline"] }) },
          { id: "classic", enabled: true, options: {}, plugin: new ClassicPlugin() },
        ],
      },
      rawTestResults: [
        {
          uuid: "fixture-owner",
          name,
          fullName: name,
          status: Status.PASSED,
          start: 1000,
          stop: 3000,
          labels: [
            { name: "host", value: "host" },
            { name: "thread", value: "worker" },
          ],
        },
      ],
      rawTestResultContainers: [
        {
          children: ["fixture-owner"],
          befores: [{ name: "prepare service", status: "passed", start: 500, stop: 900 }],
          afters: [{ name: "close service", status: "broken", start: 1800, stop: 2500 }],
        },
      ],
    });
  });
  test.afterAll(async () => report?.shutdown());

  for (const frontend of ["awesome", "classic"]) {
    test(`${frontend} shows fixture timing and opens the owning attempt`, async ({ page }, testInfo) => {
      await page.goto(`${report.url}/${frontend}/index.html#timeline`);

      const body = page.locator(`[data-test-result-name="${name}"]`);
      const setup = page.locator('[data-fixture-type="before"][data-test-result-name="prepare service"]');
      const teardown = page.locator('[data-fixture-type="after"][data-test-result-name="close service"]');

      await expect(body).toBeVisible();
      await expect(setup).toBeVisible();
      await expect(teardown).toBeVisible();
      await expect
        .poll(async () => {
          const [before, testBar, after] = await Promise.all([
            setup.boundingBox(),
            body.boundingBox(),
            teardown.boundingBox(),
          ]);

          return (
            !!before &&
            !!testBar &&
            !!after &&
            before.x < testBar.x &&
            after.x > testBar.x &&
            after.x + after.width <= testBar.x + testBar.width &&
            after.y !== testBar.y
          );
        })
        .toBe(true);
      await expect(page.locator('[data-label="groups-axis"]')).toContainText("Set up");
      await expect(page.locator('[data-label="groups-axis"]')).toContainText("Tear down");

      await teardown.hover();

      await expect(page.locator('[data-visible="true"]').getByText("close service", { exact: true })).toBeInViewport();

      await testInfo.attach("fixture timeline", { body: await page.screenshot(), contentType: "image/png" });
      await teardown.click();

      await expect(page.getByTestId("test-result-info-title")).toHaveText(name);
    });
  }
});
