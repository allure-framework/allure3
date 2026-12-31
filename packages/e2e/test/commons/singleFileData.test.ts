import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { gzipReportDataPrefix } from "@allurereport/core-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import { expect, test } from "@playwright/test";
import { feature, label, Stage, Status } from "allure-js-commons";

import { TestResultPage, TreePage } from "../pageObjects/index.js";
import { bootstrapReport } from "../utils/index.js";

test("Awesome single-file report opens and downloads compressed logs from file://", async ({ browserName, page }) => {
  await feature("single-file-report-data");
  await label("env", browserName);
  await page.route("https://**/*", (route) => route.abort());

  const testName = "Offline report result";
  const logLine = "Request completed – café";
  const log = Buffer.from(Array.from({ length: 128 }, () => logLine).join("\r\n") + "\r\n");
  const tinyLog = Buffer.from("ok\n");
  const binary = Buffer.alloc(512, 1);
  const report = await bootstrapReport({
    reportConfig: {
      appendHistory: false,
      plugins: [
        {
          id: "awesome",
          enabled: true,
          options: {},
          plugin: new AwesomePlugin({ singleFile: true, charts: [] }),
        },
      ],
    },
    testResults: [
      {
        name: testName,
        fullName: "offline.report.result",
        status: Status.PASSED,
        stage: Stage.FINISHED,
        attachments: [
          { name: "Full log", source: "full.log", type: "text/plain" },
          { name: "Tiny log", source: "tiny.txt", type: "text/plain" },
          { name: "Binary", source: "file.bin", type: "application/octet-stream" },
        ],
      },
    ],
    attachments: [
      { source: "full.log", content: log },
      { source: "tiny.txt", content: tinyLog },
      { source: "file.bin", content: binary },
    ],
  });

  try {
    await page.goto(pathToFileURL(join(report.reportDir, "index.html")).href);
    const tree = new TreePage(page);
    await expect(page.getByTestId("tree-leaf")).toContainText(testName);
    await tree.clickNthLeaf(0);

    const result = new TestResultPage(page);
    await result.tabById("attachments").click();
    await result.toggleAttachmentByTitle("Tiny log");
    await expect(result.codeAttachmentContentLocator).toContainText("ok");
    await result.toggleAttachmentByTitle("Full log");
    await expect(result.codeAttachmentContentLocator.filter({ hasText: logLine })).toBeVisible();

    const row = result.testResultAttachmentLocator.filter({ hasText: "Full log" });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      row.getByTestId("attachment-download-button").click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.log$/);
    expect(await readFile(await download.path())).toEqual(log);

    const entries = await page.evaluate(() => {
      const { allureReportData } = window as Window & { allureReportData?: Record<string, string> };
      return Object.entries(allureReportData ?? {});
    });
    const encodedFile = (suffix: string) => entries.find(([name]) => name.endsWith(suffix))?.[1];
    const compressedLog = gzipReportDataPrefix + gzipSync(log, { level: 1 }).toString("base64");
    expect(encodedFile(".log")).toBe(compressedLog);
    expect(compressedLog.length).toBeLessThan(log.toString("base64").length);
    expect(encodedFile(".txt")).toBe(tinyLog.toString("base64"));
    expect(encodedFile(".bin")).toBe(binary.toString("base64"));
    const encodedResult = entries.find(([name]) => name.startsWith("data/test-results/"))?.[1];
    expect(encodedResult?.startsWith(gzipReportDataPrefix)).toBe(true);
  } finally {
    await report.shutdown();
  }
});
