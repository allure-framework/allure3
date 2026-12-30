import { mkdir, readdir, readFile } from "node:fs/promises";

import { md5, type ReportTestResult } from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import ClassicPlugin from "@allurereport/plugin-classic";
import { expect, test } from "@playwright/test";
import { epic, feature, label, Stage, Status, story } from "allure-js-commons";

import { TreePage } from "../pageObjects/index.js";
import {
  AwesomePluginWithoutSummary,
  type ReportBootstrap,
  bootstrapReport,
  generateReport,
  serveReport,
} from "../utils/index.js";

test.describe("output", () => {
  let bootstrap: ReportBootstrap;

  test.afterAll(async () => {
    await bootstrap?.shutdown?.();
  });

  test.beforeEach(async ({ browserName }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("report-output");
    await story("output");
    await label("coverage", "report-output");
  });

  test("keeps parameters only on their own attempt in Awesome and Classic", async () => {
    const info = test.info();
    const resultsDir = info.outputPath("results");
    const reportDir = info.outputPath("report");
    const failure = { message: "Mismatch", trace: "stack", actual: "one", expected: "two" };
    await mkdir(resultsDir, { recursive: true });
    await generateReport({
      rootDir: info.outputDir,
      resultsDir,
      reportDir,
      reportConfig: {
        plugins: [
          { id: "awesome", enabled: true, plugin: new AwesomePlugin({}), options: {} },
          { id: "classic", enabled: true, plugin: new ClassicPlugin({}), options: {} },
        ],
      },
      rawTestResults: ["first", "last"].map((uuid, index) => ({
        uuid,
        name: "Login",
        fullName: "Login",
        stage: Stage.FINISHED,
        status: index === 0 ? Status.FAILED : Status.PASSED,
        statusDetails: index === 0 ? failure : {},
        start: 1000 + index * 100,
        stop: 1050 + index * 100,
        parameters: [
          { name: "attempt", value: uuid, excluded: true },
          { name: "token", value: `secret-${uuid}`, mode: "masked", excluded: true },
          { name: "internal", value: `private-${uuid}`, mode: "hidden", excluded: true },
        ],
        steps: [
          {
            name: "Authenticate",
            stage: Stage.FINISHED,
            status: Status.PASSED,
            statusDetails: {},
            steps: [],
            attachments: [],
            parameters: [{ name: "step token", value: `secret-step-${uuid}`, mode: "masked" }],
          },
        ],
      })),
    });

    for (const plugin of ["awesome", "classic"]) {
      for (const [current, other] of [
        ["first", "last"],
        ["last", "first"],
      ]) {
        const path = info.outputPath("report", plugin, "data", "test-results", `${md5(current)}.json`);
        const json = await readFile(path, "utf8");
        expect.soft(json, `${plugin} / ${current}`).not.toMatch(/(?:secret|private)-(?:step-)?(?:first|last)/);
        const reportTestResult: ReportTestResult = JSON.parse(json);
        expect.soft(reportTestResult.parameters).toMatchObject([
          { name: "attempt", value: current },
          { name: "token", value: "<masked>" },
        ]);
        expect
          .soft(reportTestResult.steps)
          .toMatchObject([{ parameters: [{ name: "step token", value: "<masked>" }] }]);
        expect(reportTestResult.retries).toHaveLength(1);
        const { error, ...retry } = reportTestResult.retries![0];
        expect.soft(retry).toEqual({
          id: md5(other),
          status: other === "first" ? Status.FAILED : Status.PASSED,
          stop: other === "first" ? 1050 : 1150,
          duration: 50,
        });
        expect.soft(error ?? {}).toEqual(other === "first" ? failure : {});
      }
    }
  });

  test("updates the Awesome report at the same URL when the output is reused", async ({ page }, info) => {
    const reportDir = info.outputPath("report");
    const generate = async (status: Status) => {
      const resultsDir = info.outputPath(status);

      await mkdir(resultsDir);
      await generateReport({
        rootDir: info.outputDir,
        resultsDir,
        reportDir,
        reportConfig: {
          plugins: [{ id: "awesome", enabled: true, plugin: new AwesomePlugin({}), options: {} }],
        },
        rawTestResults: [{ uuid: status, name: "Login", fullName: "Login", status, stage: Stage.FINISHED }],
      });
    };

    await generate(Status.PASSED);
    const server = await serveReport(reportDir);
    const tree = new TreePage(page);

    try {
      await page.goto(server.url);
      await expect(tree.leafStatusPassedLocator).toBeVisible();
      const previous = `${server.url}/#testresult/${md5(Status.PASSED)}`;
      await page.goto(previous);
      await expect(page.getByTestId("test-result-info-title")).toHaveText("Login");
      await page.goto(server.url);

      await generate(Status.FAILED);
      await page.reload();
      await expect(tree.leafStatusFailedLocator).toBeVisible();
      await expect(tree.leafLocator).toHaveCount(1);
      await page.goto(previous);
      await expect(page.getByText(/Failed to fetch/).first()).toBeVisible();
    } finally {
      await server.shutdown();
    }
  });

  test("should generate single report in the report output directory without sub-directories", async () => {
    bootstrap = await bootstrapReport({
      reportConfig: {
        name: "Sample allure report",
        appendHistory: false,

        plugins: [
          {
            id: "awesome",
            enabled: true,
            plugin: new AwesomePlugin({}),
            options: {},
          },
        ],
      },
      testResults: [
        {
          name: "0 sample passed test",
          fullName: "sample.js#0 sample passed test",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: 1000,
        },
      ],
    });

    const reportDirFiles = await readdir(bootstrap.reportDir, { withFileTypes: true });

    // usually output directory contains `index.html` summary file and directories for each plugin
    expect(reportDirFiles.length > 2).toBe(true);
    expect(reportDirFiles.find(({ name }) => name === "awesome")).toBeUndefined();
  });

  test("should generate summary page and sub-directories for every report", async () => {
    bootstrap = await bootstrapReport({
      reportConfig: {
        name: "Sample allure report",
        appendHistory: false,

        plugins: [
          {
            id: "awesome1",
            enabled: true,
            plugin: new AwesomePlugin({}),
            options: {},
          },
          {
            id: "awesome2",
            enabled: true,
            plugin: new AwesomePlugin({}),
            options: {},
          },
        ],
      },
      testResults: [
        {
          name: "0 sample passed test",
          fullName: "sample.js#0 sample passed test",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: 1000,
        },
      ],
    });

    const reportDirFiles = await readdir(bootstrap.reportDir, { withFileTypes: true });

    // The output contains the shared test result registry, summary, and directories for each plugin.
    expect(reportDirFiles.length).toBe(4);
    expect(reportDirFiles.find((dirent) => dirent.name === "test-results.json" && dirent.isFile())).not.toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "index.html" && dirent.isFile())).not.toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "awesome1" && !dirent.isFile())).not.toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "awesome2" && !dirent.isFile())).not.toBeUndefined();
  });

  test("should not generate summary page if no one report provided summary, but still should generate sub-directories for every report", async () => {
    bootstrap = await bootstrapReport({
      reportConfig: {
        name: "Sample allure report",
        appendHistory: false,

        plugins: [
          {
            id: "awesome1",
            enabled: true,
            plugin: new AwesomePluginWithoutSummary({}),
            options: {},
          },
          {
            id: "awesome2",
            enabled: true,
            plugin: new AwesomePluginWithoutSummary({}),
            options: {},
          },
        ],
      },
      testResults: [
        {
          name: "0 sample passed test",
          fullName: "sample.js#0 sample passed test",
          status: Status.PASSED,
          stage: Stage.FINISHED,
          start: 1000,
        },
      ],
    });
    const reportDirFiles = await readdir(bootstrap.reportDir, { withFileTypes: true });

    // The output contains the shared test result registry and directories for each plugin.
    expect(reportDirFiles.length).toBe(3);
    expect(reportDirFiles.find((dirent) => dirent.name === "test-results.json" && dirent.isFile())).not.toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "index.html" && dirent.isFile())).toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "awesome1" && !dirent.isFile())).not.toBeUndefined();
    expect(reportDirFiles.find((dirent) => dirent.name === "awesome2" && !dirent.isFile())).not.toBeUndefined();
  });
});
