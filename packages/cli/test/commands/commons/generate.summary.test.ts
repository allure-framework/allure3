import nodeConsole from "node:console";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { renderReportSummaryMarkdown } from "@allurereport/ci";
import { resolveConfig, type PluginInstance } from "@allurereport/core";
import type { HistoryDataPoint, TestResult } from "@allurereport/core-api";
import { createPluginSummary } from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import { serve } from "@allurereport/static-server";
import { run } from "clipanion";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { generate } from "../../../src/commands/commons/generate.js";
import { GenerateCommand } from "../../../src/commands/generate.js";

vi.mock("@allurereport/static-server", () => ({ serve: vi.fn() }));

const md5 = (value: string): string => createHash("md5").update(value).digest("hex");

const summaryPlugin = (id: string, filter?: (tr: TestResult) => boolean): PluginInstance => ({
  id,
  enabled: true,
  options: {},
  plugin: {
    done: async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("<html>Report</html>"));
    },
    info: (context, store) =>
      createPluginSummary({
        name: context.reportName,
        plugin: id,
        store,
        history: context.history,
        filter,
        meta: {},
      }),
  },
});

const writeAllureResult = async (
  resultsDir: string,
  result: { uuid: string; testCaseId: string; status: "passed" | "failed"; start: number; duration: number },
) => {
  await writeFile(
    join(resultsDir, `${result.uuid}-result.json`),
    JSON.stringify({
      uuid: result.uuid,
      name: `${result.testCaseId} test`,
      fullName: `native.${result.testCaseId}`,
      testCaseId: result.testCaseId,
      status: result.status,
      start: result.start,
      stop: result.start + result.duration,
    }),
  );
};

const tempDirs: string[] = [];

const setup = async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "allure-generated-summary-"));
  tempDirs.push(tempDir);
  const resultsDir = join(tempDir, "allure-results");
  await mkdir(resultsDir);
  const config = await resolveConfig(
    {
      name: "Native Retry Report",
      output: join(tempDir, "report"),
      historyPath: join(tempDir, "history.jsonl"),
      historyBaseUrl: "https://example.test/allure-report/",
    },
    { plugins: {} },
  );

  return { tempDir, resultsDir, config };
};

afterEach(async () => {
  vi.mocked(serve).mockClear();
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("generated report summary", () => {
  it.each(["flattened", "multiple", "filtered"] as const)(
    "reads finalized %s reports without counting retries or overlapping summaries twice",
    async (layout) => {
      const { tempDir, resultsDir, config } = await setup();
      await writeAllureResult(resultsDir, {
        uuid: "retry-b",
        testCaseId: "b",
        status: "failed",
        start: 100,
        duration: 10,
      });
      await writeAllureResult(resultsDir, { uuid: "b", testCaseId: "b", status: "passed", start: 200, duration: 30 });
      await writeAllureResult(resultsDir, { uuid: "a", testCaseId: "a", status: "failed", start: 300, duration: 40 });
      config.plugins = [summaryPlugin("awesome")];
      if (layout !== "flattened") {
        config.plugins.push(
          summaryPlugin("second", layout === "filtered" ? (tr) => tr.status === "failed" : undefined),
        );
      }

      const result = await generate({ cwd: tempDir, config, resultsDir: [resultsDir], collectSummary: true });
      const summary = result?.summary;

      expect(summary?.totals).toEqual({
        duration: 70,
        stats: { total: 2, passed: 1, failed: 1, broken: 0, skipped: 0, unknown: 0 },
        flags: { new: 2, flaky: 0, retry: 1 },
        resolutions: { issues: 0, muted: 0, accepted: 0 },
      });
      expect(Object.keys(summary!.testResults!.byId).sort()).toEqual([md5("a"), md5("b")]);
      expect(summary?.reports).toHaveLength(layout === "flattened" ? 1 : 2);
      expect(summary?.reports.find(({ plugin }) => plugin === "awesome")).toMatchObject({
        reportPath: layout === "flattened" ? "" : "awesome",
        newTests: expect.arrayContaining([md5("a"), md5("b")]),
      });
      if (layout === "filtered") {
        expect(summary?.reports.find(({ plugin }) => plugin === "second")).toMatchObject({
          filtered: true,
          reportPath: "second",
          newTests: [md5("a")],
          stats: { total: 1, failed: 1 },
        });
      }
      const history = (await readFile(config.historyPath!, "utf8")).trim().split("\n");
      expect(history).toHaveLength(1);
      const historyPoint: HistoryDataPoint = JSON.parse(history[0]);
      const expectedHistoryUrl =
        layout === "flattened"
          ? "https://example.test/allure-report/index.html"
          : "https://example.test/allure-report/";
      expect(historyPoint.url).toBe(expectedHistoryUrl);
      expect(Object.values(historyPoint.testResults)).toEqual([
        expect.objectContaining({ url: expectedHistoryUrl }),
        expect.objectContaining({ url: expectedHistoryUrl }),
      ]);
    },
  );

  it("refreshes the root page when the test plan appears and when its directory remains", async () => {
    const { tempDir, resultsDir, config } = await setup();
    const { output, historyPath, historyBaseUrl } = config;
    const ids = new Set<string>();
    for (const status of ["passed", "failed", "passed"] as const) {
      await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status, start: 100, duration: 10 });
      const current = await resolveConfig({
        output,
        historyPath,
        historyBaseUrl,
        plugins: { "awesome": {}, "@allurereport/plugin-testplan": {} },
      });
      const result = await generate({ cwd: tempDir, config: current, resultsDir: [resultsDir], collectSummary: true });
      expect(result?.exitCode).toBe(0);
      expect(result?.servePath).toBe(output);
      expect(result?.summary?.reports).toMatchObject([{ reportPath: "", status }]);
      const summary = JSON.parse(await readFile(join(output, "summary.json"), "utf8"));
      expect(summary.status).toBe(status);
      expect(await readFile(join(output, "index.html"), "utf8")).toContain(summary.meta.reportId);
      ids.add(summary.meta.reportId);
      if (status === "failed") {
        const plan = JSON.parse(await readFile(join(output, "plugin-testplan", "testplan.json"), "utf8"));
        expect(plan.tests).toEqual([{ selector: "native.one" }]);
      }
    }
    expect(ids.size).toBe(3);
  });

  it("keeps the previous registry and metric history when Awesome cannot write test cards", async () => {
    const { tempDir, resultsDir, config } = await setup();
    const { output, historyPath } = config;
    const runWithMetric = async (status: "passed" | "failed", value: number) => {
      await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status, start: 100, duration: 10 });
      await writeFile(
        join(resultsDir, "time-metric.json"),
        JSON.stringify([{ id: "m", key: "time", value, unit: "ms", start: 1, stop: 11 }]),
      );
      const current = await resolveConfig({
        output,
        historyPath,
        historyBaseUrl: config.historyBaseUrl,
        plugins: { awesome: {} },
      });
      return generate({ cwd: tempDir, config: current, resultsDir: [resultsDir] });
    };

    expect((await runWithMetric("passed", 10))?.exitCode).toBe(0);
    const registry = join(output, "test-results.json");
    const previous = await readFile(registry);
    const history = await readFile(historyPath!);
    const blocked = join(output, "awesome", "data", "test-results");
    await mkdir(join(output, "awesome", "data"), { recursive: true });
    await writeFile(blocked, "blocked");
    const error = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    expect(await runWithMetric("failed", 90)).toMatchObject({ exitCode: 1, generationFailed: true });
    expect(error).toHaveBeenCalledWith("plugin awesome error", expect.objectContaining({ path: blocked }));
    expect(await readFile(registry)).toEqual(previous);
    expect(await readFile(historyPath!)).toEqual(history);

    await rm(blocked);
    expect((await runWithMetric("passed", 20))?.exitCode).toBe(0);
    const metrics = JSON.parse(await readFile(join(output, "widgets", "metrics.json"), "utf8"));
    expect(metrics.history).toMatchObject([{ metrics: { time: 10 } }]);
  });

  it("opens the current nested report when the previous root cannot be replaced", async () => {
    const { tempDir, resultsDir, config } = await setup();
    const generateAndOpen = async (status: "passed" | "failed") => {
      await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status, start: 100, duration: 10 });
      const code = await run(GenerateCommand, [
        "generate",
        "--cwd",
        tempDir,
        "-o",
        config.output,
        "--open",
        resultsDir,
      ]);
      expect(code).toBe(0);
      expect(serve).toHaveBeenLastCalledWith(expect.objectContaining({ open: true }));
      const servePath = vi.mocked(serve).mock.lastCall?.[0]?.servePath;
      expect(servePath).toBeDefined();
      const summary = JSON.parse(await readFile(join(servePath!, "summary.json"), "utf8"));
      expect(summary.status).toBe(status);
    };

    await generateAndOpen("passed");
    const index = join(config.output, "index.html");
    const original = await readFile(index);
    await writeFile(join(config.output, "widgets", "statistic.json"), "user data");
    await generateAndOpen("failed");
    expect(await readFile(index)).toEqual(original);
  });

  it("does not open a previous report when generating ZIP output", async () => {
    const { tempDir, resultsDir, config } = await setup();
    const dump = join(tempDir, "snapshot");
    await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status: "passed", start: 100, duration: 10 });
    await mkdir(config.output);
    await writeFile(join(config.output, "index.html"), "previous report");
    await writeFile(join(tempDir, "allurerc.json"), JSON.stringify({ dump }));

    const code = await run(GenerateCommand, ["generate", "--cwd", tempDir, "-o", config.output, "--open", resultsDir]);

    expect(code).toBe(0);
    expect((await readFile(`${dump}.zip`)).subarray(0, 2).toString()).toBe("PK");
    expect(serve).not.toHaveBeenCalled();
  });

  it.each([false, true])("serves current pages without summaries (existing root: %s)", async (existing) => {
    const { tempDir, resultsDir, config } = await setup();
    await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status: "passed", start: 100, duration: 10 });
    config.plugins = ["left", "right"].map((id) => ({
      id,
      enabled: true,
      options: {},
      plugin: {
        done: async ({ reportFiles }) => {
          await reportFiles.addFile("index.html", Buffer.from(id));
        },
      },
    }));
    if (existing) {
      await mkdir(config.output);
      await writeFile(join(config.output, "index.html"), "previous");
    }
    const result = await generate({ cwd: tempDir, config, resultsDir: [resultsDir] });
    expect(result?.servePath).toBe(existing ? join(config.output, "left") : config.output);
    for (const id of ["left", "right"]) {
      await expect(readFile(join(config.output, id, "index.html"), "utf8")).resolves.toBe(id);
    }
  });

  it("keeps the export report URL and summary when only CSV moves to the root", async () => {
    const { tempDir, resultsDir, config } = await setup();
    await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status: "failed", start: 100, duration: 10 });
    await mkdir(config.output);
    await writeFile(join(config.output, "index.html"), "previous");
    const current = await resolveConfig({
      output: config.output,
      plugins: { export: { import: "awesome" }, csv: {} },
    });
    const result = await generate({ cwd: tempDir, config: current, resultsDir: [resultsDir], collectSummary: true });
    expect(result?.servePath).toBe(join(config.output, "export"));
    expect(result?.summary?.reports).toMatchObject([{ reportPath: "export", status: "failed" }]);
    await expect(readFile(join(config.output, "allure-report.csv"), "utf8")).resolves.toContain("one test");
    await expect(readFile(join(config.output, "index.html"), "utf8")).resolves.toBe("previous");
  });

  it("opens the overview for distinct plugin IDs using the same module", async () => {
    const { tempDir, resultsDir, config } = await setup();
    await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status: "passed", start: 100, duration: 10 });
    await writeFile(
      join(tempDir, "allurerc.json"),
      JSON.stringify({ plugins: { first: { import: "awesome" }, second: { import: "awesome" } } }),
    );

    const code = await run(GenerateCommand, ["generate", "--cwd", tempDir, "-o", config.output, "--open", resultsDir]);

    expect(code).toBe(0);
    expect(serve).toHaveBeenLastCalledWith(expect.objectContaining({ servePath: config.output, open: true }));
    const overview = await readFile(join(config.output, "index.html"), "utf8");
    expect(overview).toContain("first/");
    expect(overview).toContain("second/");
  });

  it.each(["modified file", "renamed plugin"])("uses only the new nested summary after a %s", async (reason) => {
    const { tempDir, resultsDir, config } = await setup();
    const run = async (status: "passed" | "failed", id: string) => {
      await writeAllureResult(resultsDir, { uuid: "one", testCaseId: "one", status, start: 100, duration: 10 });
      const current = await resolveConfig({ output: config.output });
      current.plugins = [{ id, enabled: true, options: {}, plugin: new AwesomePlugin({}) }];
      return generate({ cwd: tempDir, config: current, resultsDir: [resultsDir], collectSummary: true });
    };

    const first = await run("passed", "awesome");
    expect(first?.summary?.reports).toMatchObject([{ reportPath: "", status: "passed" }]);

    if (reason === "modified file") {
      await writeFile(join(config.output, "widgets", "statistic.json"), "user data");
    }
    const id = reason === "renamed plugin" ? "renamed" : "awesome";
    const second = await run("failed", id);

    expect(second?.exitCode).toBe(0);
    expect(second?.summary?.reports).toMatchObject([{ reportPath: id, status: "failed" }]);
    expect(second?.summary?.totals.stats).toMatchObject({ total: 1, failed: 1, passed: 0 });
  });

  it("warns about malformed optional summaries while retaining statistics from the generated registry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { tempDir, resultsDir, config } = await setup();
    await writeAllureResult(resultsDir, { uuid: "a", testCaseId: "a", status: "passed", start: 100, duration: 40 });
    config.plugins = [
      {
        id: "custom",
        enabled: true,
        options: {},
        plugin: {
          done: async (context) => {
            await context.reportFiles.addFile("index.html", Buffer.from("<html>Report</html>"));
            await context.reportFiles.addFile("summary.json", Buffer.from("{invalid json"));
          },
        },
      },
    ];

    const result = await generate({ cwd: tempDir, config, resultsDir: [resultsDir], collectSummary: true });

    expect(result?.summary?.totals.stats).toEqual({
      total: 1,
      passed: 1,
      failed: 0,
      broken: 0,
      skipped: 0,
      unknown: 0,
    });
    expect(result?.summary?.reports).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Failed to read Allure report context file"));
  });

  it("returns a valid empty context rather than treating an empty report as missing data", async () => {
    const { tempDir, resultsDir, config } = await setup();
    config.plugins = [summaryPlugin("awesome")];

    const result = await generate({ cwd: tempDir, config, resultsDir: [resultsDir], collectSummary: true });

    expect(result?.summary?.testResults).toEqual({ byId: {} });
    expect(result?.summary?.totals).toEqual({
      duration: 0,
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      flags: { new: 0, flaky: 0, retry: 0 },
      resolutions: { issues: 0, muted: 0, accepted: 0 },
    });
  });
});

it("returns a successful CLI result and readable warning when remote publication has no client", async () => {
  const { tempDir, resultsDir, config } = await setup();
  await writeAllureResult(resultsDir, {
    uuid: "passed",
    testCaseId: "passed",
    status: "passed",
    start: 100,
    duration: 10,
  });
  const reportPlugin = summaryPlugin("awesome");
  reportPlugin.options.publish = true;
  config.plugins = [reportPlugin];
  const warning = vi.spyOn(nodeConsole, "warn").mockImplementation(() => {});

  const result = await generate({ cwd: tempDir, config, resultsDir: [resultsDir], collectSummary: true });

  expect(result?.exitCode).toBe(0);
  expect(result?.summary?.reports[0].published).toBe(false);
  expect(result?.summary?.totals.stats).toMatchObject({ total: 1, passed: 1, failed: 0 });
  expect(result?.summary?.reports[0].status).toBe("passed");
  expect(warning).toHaveBeenCalledWith("Expected reports were not published:");
  expect(renderReportSummaryMarkdown(result!.summary!)).toContain("Expected reports were not published");
});
