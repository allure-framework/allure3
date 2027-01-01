import console from "node:console";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { setTimeout } from "node:timers/promises";

import { createReportCiContext, detect } from "@allurereport/ci";
import type { TestError, TestResult } from "@allurereport/core-api";
import Allure2Plugin from "@allurereport/plugin-allure2";
import {
  type ExitCode,
  type Plugin,
  PluginFatalError,
  type QualityGateConfigInput,
  type QualityGateRule,
  md5,
} from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import CsvPlugin from "@allurereport/plugin-csv";
import MetricsPlugin from "@allurereport/plugin-metrics";
import TestPlanPlugin from "@allurereport/plugin-testplan";
import { BufferResultFile, type ResultsReader } from "@allurereport/reader-api";
import { KnownError } from "@allurereport/service";
import { Attachment, epic, feature, label, step, story } from "allure-js-commons";
import type { Mock, Mocked } from "vite-plus/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveConfig } from "../src/index.js";
import { QualityGateState } from "../src/qualityGate/index.js";
import { AllureReport } from "../src/report.js";
import { mockRequests } from "./testops/features/helpers.js";
import { AllureServiceClientMock, AllureTestOpsClientMock } from "./utils.js";

// Token payload: { "accessToken": "ELzFh8...", "url": "http://localhost:3000" }
const validAccessToken =
  "ars1.eyJhY2Nlc3NUb2tlbiI6IkVMekZoOFZvaENXeXRrTFlGZ0U2QzVtTS1DWTlyWnd2ZXVYMkRlbmtkTm8iLCJ1cmwiOiJodHRwOi8vbG9jYWxob3N0OjMwMDAifQ.OEwujL5WsTP0TQ8nFxrUauKfRLslw-S2ZFnlgFPTwO8";
const defaultUploadConfig = {
  uploadMaxAttempts: 5,
  uploadMaxSimultaneousFailures: 5,
};
const allureServiceConfig = (overrides: Partial<typeof defaultUploadConfig> & { uploadConcurrency?: number } = {}) => ({
  accessToken: validAccessToken,
  ...defaultUploadConfig,
  ...overrides,
});
const ARTIFACTS_MANIFEST_FILENAME = "artifacts.json";

const manifestPath = (cwd: string, filePath: string): string => relative(cwd, filePath).split(sep).join("/");

const readArtifactsManifest = async (output: string) => {
  return JSON.parse(await readFile(join(output, ARTIFACTS_MANIFEST_FILENAME), "utf8")) as {
    name: string;
    path: string;
  }[];
};

vi.mock("@allurereport/service", async (importOriginal) => {
  const utils = await import("./utils.js");

  return {
    ...(await importOriginal()),
    AllureServiceClient: utils.AllureServiceClientMock,
    AllureTestOpsClient: utils.AllureTestOpsClientMock,
  };
});
vi.mock("@allurereport/ci", async (importOriginal) => {
  const ci = await importOriginal<typeof import("@allurereport/ci")>();
  return {
    ...ci,
    createReportCiContext: vi.fn(ci.createReportCiContext),
    detect: vi.fn().mockReturnValue({
      repoName: "allure3",
      jobRunBranch: "main",
    }),
  };
});
const createPlugin = (id: string, enabled: boolean = true, options: Record<string, any> = {}) => {
  const plugin: Mocked<Required<Plugin>> = {
    start: vi.fn<Required<Plugin>["start"]>(),
    update: vi.fn<Required<Plugin>["update"]>(),
    prepare: vi.fn<Required<Plugin>["prepare"]>(),
    done: vi.fn<Required<Plugin>["done"]>(),
    info: vi.fn<Required<Plugin>["info"]>(),
  };

  return {
    id,
    enabled,
    options,
    plugin,
  };
};

class DumpPlugin {
  static readonly supportsDump = true;
}

const createDumpPlugin = (...args: Parameters<typeof createPlugin>) => {
  const instance = createPlugin(...args);

  return { ...instance, plugin: Object.assign(new DumpPlugin(), instance.plugin) };
};

const createSignal = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
};

const readHistoryEntries = async (historyPath: string) =>
  (await readFile(historyPath, "utf-8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

let previousCwd: string;

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("report");
  await label("coverage", "report-engine");
  previousCwd = process.cwd();
  vi.clearAllMocks();
  (detect as Mock).mockReturnValue({
    repoName: "allure3",
    jobRunBranch: "main",
  });
  (AllureServiceClientMock.prototype.createReport as Mock).mockResolvedValue(
    new URL("https://allurereport.com/reports"),
  );
  (AllureServiceClientMock.prototype.uploadReport as Mock).mockImplementation(
    ({ pluginId, files }: { pluginId?: string; files: Record<string, string> }) => ({
      indexHref:
        pluginId && files["index.html"]
          ? `https://example.org/${pluginId}/index.html`
          : files["index.html"]
            ? "https://example.org/index.html"
            : undefined,
      hrefs: {},
    }),
  );
});

afterEach(() => {
  process.chdir(previousCwd);
  vi.unstubAllEnvs();
});

describe("report", () => {
  it("leaves profiling publication to the test reporter rather than report output or store", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-native-measures-"));
    vi.stubEnv("ALLURE_PERF_METRICS", "1");
    try {
      const config = await resolveConfig({ name: "Allure Report", output });
      config.plugins = [createPlugin("p1")];
      const report = new AllureReport(config);
      await report.start();
      await report.done();

      expect(await report.store.allMetrics()).toEqual([]);
      expect(
        (await readdir(output)).filter((name) => name.endsWith("-perf.json") || name === "performance.json"),
      ).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await rm(output, { recursive: true, force: true });
    }
  });
  it("should not fail with the empty report", async () => {
    const config = await resolveConfig(
      {
        name: "Allure Report",
        output: "out/allure-report",
      },
      { plugins: {} },
    );

    const allureReport = new AllureReport(config);

    await step("complete empty report lifecycle without plugins", async () => {
      await expect(allureReport.start()).resolves.toBeUndefined();
      await expect(allureReport.done()).resolves.toEqual({ failed: false });
    });
  });

  it("keeps Cucumber JSON example history separate when one row is retried", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-cucumber-"));
    const row = (line: number, status: string) => ({
      type: "scenario",
      keyword: "Scenario Outline",
      name: "payment",
      id: "orders;payment",
      line,
      steps: [{ name: line === 6 ? "pay cash" : "pay by card", result: { status } }],
    });
    const file = (...elements: ReturnType<typeof row>[]) => {
      const content = JSON.stringify([{ keyword: "Feature", uri: "orders.feature", elements }]);
      return new BufferResultFile(Buffer.from(content), "cucumber.json");
    };

    try {
      const config = await resolveConfig(
        { historyPath: join(cwd, "history.jsonl"), appendHistory: true, qualityGate: { rules: [{ maxFailures: 0 }] } },
        { cwd, output: join(cwd, "report"), plugins: {} },
      );
      const first = new AllureReport(config);
      await first.start();
      await first.readResult(file(row(6, "failed"), row(7, "passed")));
      const gate = await first.validate({ trs: await first.store.allTestResults() });
      await first.done();
      expect(gate.results).toMatchObject([{ key: "maxFailures", status: "failed", details: { actual: 1 } }]);

      const next = new AllureReport(config);
      await next.start();
      await next.readResult(file(row(7, "passed"), row(6, "failed")));
      await next.readResult(file(row(6, "passed")));
      const results = await next.store.allTestResults();
      expect(results.map(({ status }) => status)).toEqual(["passed", "passed"]);
      const byStep = (name: string) =>
        results.find(({ steps }) => steps.some((item) => item.type === "step" && item.name === name))!;
      const cash = byStep("pay cash");
      const card = byStep("pay by card");
      expect(await next.store.retriesByTr(cash)).toMatchObject([{ status: "failed" }]);
      expect(await next.store.retriesByTr(card)).toEqual([]);
      expect(await next.store.historyByTr(cash)).toMatchObject([{ status: "failed" }]);
      expect(await next.store.historyByTr(card)).toMatchObject([{ status: "passed" }]);
      await next.done();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reads the latest attempts across result directories without generating a report", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-read-results-"));
    try {
      process.chdir(cwd);
      await mkdir("first");
      await mkdir("second");
      const result = (uuid: string, historyId: string, status: string, start: number) =>
        JSON.stringify({ uuid, historyId, name: historyId, fullName: historyId, status, start, stop: start + 1 });

      await writeFile("first/old-result.json", result("old", "retried", "failed", 1));
      await writeFile("first/other-result.json", result("other", "other", "broken", 2));
      await writeFile("second/new-result.json", result("new", "retried", "passed", 3));

      const results = await AllureReport.readTestResults(["second", "first"]);

      expect(results.toSorted((a, b) => a.name.localeCompare(b.name))).toMatchObject([
        { name: "other", status: "broken" },
        { name: "retried", status: "passed" },
      ]);
      expect((await readdir(cwd)).sort()).toEqual(["first", "second"]);
    } finally {
      process.chdir(previousCwd);
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("should write root test result registry and keep a single plugin report at the root", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-test-results-registry-"));
    const p1 = createPlugin("p1");
    const config = await resolveConfig({ name: "Allure Report", output });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitTestResult(
      {
        uuid: "result-1",
        name: "failed test",
        status: "failed",
        duration: 123,
      },
      { readerId: "report.test.ts" },
    );
    await allureReport.done();

    const registry = JSON.parse(await readFile(join(output, "test-results.json"), "utf8"));
    const id = md5("result-1");

    const registryEntry = registry.byId[id];

    expect(registryEntry).toEqual(
      expect.objectContaining({
        id,
        name: "failed test",
        duration: 123,
        status: "failed",
      }),
    );
    expect(registryEntry).not.toHaveProperty("labels");
    expect(registryEntry).not.toHaveProperty("steps");
    expect(registryEntry).not.toHaveProperty("attachments");
    expect(registryEntry).not.toHaveProperty("error");
    await expect(readFile(join(output, "index.html"), "utf8")).resolves.toBe("index");
  });

  describe("overview link", () => {
    const summary = {
      name: "Summary",
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      status: "passed",
      duration: 0,
    } as const;
    const overviewHref = "../index.html";
    type TestPlugin = ReturnType<typeof createPlugin>;

    const collectOverviewHrefs = async (plugins: TestPlugin[], options: { realTime?: boolean } = {}) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-overview-href-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      const hrefs: Record<string, string | undefined> = {};

      config.plugins = plugins;
      plugins.forEach(({ id, plugin }) => {
        (plugin.done as Mock).mockImplementation(async (context) => {
          hrefs[id] = context.overviewHref;
          await context.reportFiles.addFile("index.html", Buffer.from(id));
        });
      });

      const allureReport = new AllureReport({ ...config, ...options });

      await allureReport.start();
      await allureReport.done();

      return hrefs;
    };
    const withSummary = (plugin: TestPlugin, override: Record<string, unknown> = {}) => {
      (plugin.plugin.info as Mock).mockResolvedValue({ ...summary, ...override });

      return plugin;
    };

    it("should pass the overview link to every plugin when at least two plugins generate a report", async () => {
      const hrefs = await collectOverviewHrefs([withSummary(createPlugin("p1")), withSummary(createPlugin("p2"))]);

      expect(hrefs).toStrictEqual({ p1: overviewHref, p2: overviewHref });
    });

    it("should not pass the overview link when only one plugin provides a summary", async () => {
      const hrefs = await collectOverviewHrefs([withSummary(createPlugin("p1")), createPlugin("p2")]);

      expect(hrefs).toStrictEqual({ p1: undefined, p2: undefined });
    });

    it("should not pass the overview link when plugins have no info method", async () => {
      const p1 = createPlugin("p1");
      const p2 = createPlugin("p2");

      delete (p1.plugin as Partial<typeof p1.plugin>).info;
      delete (p2.plugin as Partial<typeof p2.plugin>).info;

      const hrefs = await collectOverviewHrefs([p1, p2]);

      expect(hrefs).toStrictEqual({ p1: undefined, p2: undefined });
    });

    it("should count the summaries that point to a remote report, they get a directory and the overview is written", async () => {
      const hrefs = await collectOverviewHrefs([
        withSummary(createPlugin("p1")),
        withSummary(createPlugin("remote"), { remoteHref: "https://example.org/launch/1" }),
      ]);

      expect(hrefs).toStrictEqual({ p1: overviewHref, remote: overviewHref });
    });

    it("should not count the plugins that are disabled", async () => {
      const disabled = withSummary(createPlugin("p2", false));
      const hrefs = await collectOverviewHrefs([withSummary(createPlugin("p1")), disabled]);

      expect(hrefs).toStrictEqual({ p1: undefined });
    });

    it("should not pass the overview link in the real time mode, the overview is written when the report is done", async () => {
      const hrefs = await collectOverviewHrefs([withSummary(createPlugin("p1")), withSummary(createPlugin("p2"))], {
        realTime: true,
      });

      expect(hrefs).toStrictEqual({ p1: undefined, p2: undefined });
    });
  });

  describe("flattening of the output directory", () => {
    const visitFailedTest = async (allureReport: AllureReport) => {
      await allureReport.start();
      await allureReport.store.visitTestResult(
        { uuid: "result-1", name: "failed test", status: "failed", duration: 123 },
        { readerId: "report.test.ts" },
      );
    };

    it("should keep the metrics export directory when metrics is the only report plugin", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-metrics-only-"));
      const config = await resolveConfig({ name: "Allure Report", output });

      config.plugins = [{ id: "metrics", enabled: true, options: {}, plugin: new MetricsPlugin() }];

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      await expect(readFile(join(output, "export", "prometheusData.txt"), "utf8")).resolves.toContain(
        "launch_status_failed 1\n",
      );
      await expect(readFile(join(output, "export", "influxDbData.txt"), "utf8")).resolves.toContain(
        "launch_status failed=1 ",
      );
      await expect(readFile(join(output, "prometheusData.txt"), "utf8")).rejects.toThrow();
    });

    it("should keep a single plugin report in the root next to the metrics export directory", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-metrics-with-plugin-"));
      const p1 = createPlugin("p1");
      const config = await resolveConfig({ name: "Allure Report", output });

      config.plugins = [p1, { id: "metrics", enabled: true, options: {}, plugin: new MetricsPlugin() }];
      (p1.plugin.done as Mock).mockImplementation(async (context) => {
        await context.reportFiles.addFile("index.html", Buffer.from("index"));
      });

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toBe("index");
      await expect(readFile(join(output, "p1", "index.html"), "utf8")).rejects.toThrow();
      await expect(readFile(join(output, "export", "prometheusData.txt"), "utf8")).resolves.toContain(
        "launch_status_failed 1\n",
      );
    });

    it("should keep every plugin report directory next to the metrics export directory", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-metrics-with-plugins-"));
      const p1 = createPlugin("p1");
      const p2 = createPlugin("p2");
      const config = await resolveConfig({ name: "Allure Report", output });

      config.plugins = [p1, p2, { id: "metrics", enabled: true, options: {}, plugin: new MetricsPlugin() }];

      for (const plugin of [p1, p2]) {
        (plugin.plugin.done as Mock).mockImplementation(async (context) => {
          await context.reportFiles.addFile("index.html", Buffer.from(context.id));
        });
      }

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      await expect(readFile(join(output, "p1", "index.html"), "utf8")).resolves.toBe("p1");
      await expect(readFile(join(output, "p2", "index.html"), "utf8")).resolves.toBe("p2");
      await expect(readFile(join(output, "export", "prometheusData.txt"), "utf8")).resolves.toContain(
        "launch_status_failed 1\n",
      );
    });

    it("should not move a plugin report to the root when the output has other directories", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-other-directories-"));
      const p1 = createPlugin("p1");
      const config = await resolveConfig({ name: "Allure Report", output });

      await mkdir(join(output, "other"), { recursive: true });
      await writeFile(join(output, "other", "keep.txt"), "keep");

      config.plugins = [p1];
      (p1.plugin.done as Mock).mockImplementation(async (context) => {
        await context.reportFiles.addFile("index.html", Buffer.from("index"));
      });

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      await expect(readFile(join(output, "p1", "index.html"), "utf8")).resolves.toBe("index");
      await expect(readFile(join(output, "other", "keep.txt"), "utf8")).resolves.toBe("keep");
    });

    it("should keep the history base url as is when the output is not flattened", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-history-url-not-flattened-"));
      const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-history-url-data-")), "history.jsonl");
      const config = await resolveConfig({
        name: "Allure Report",
        output,
        historyPath,
        appendHistory: true,
        historyBaseUrl: "https://bucket.example/runs/42",
      });

      config.plugins = [{ id: "metrics", enabled: true, options: {}, plugin: new MetricsPlugin() }];

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      const [historyPoint] = await readHistoryEntries(historyPath);

      expect(historyPoint.url).toBe("https://bucket.example/runs/42/");
    });

    it("should point the history url to the root report when the output is flattened", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-history-url-flattened-"));
      const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-history-url-data-")), "history.jsonl");
      const p1 = createPlugin("p1");
      const config = await resolveConfig({
        name: "Allure Report",
        output,
        historyPath,
        appendHistory: true,
        historyBaseUrl: "https://bucket.example/runs/42",
      });

      config.plugins = [p1];
      (p1.plugin.done as Mock).mockImplementation(async (context) => {
        await context.reportFiles.addFile("index.html", Buffer.from("index"));
      });

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      const [historyPoint] = await readHistoryEntries(historyPath);

      expect(historyPoint.url).toBe("https://bucket.example/runs/42/index.html");
    });

    const generateReport = async (
      output: string,
      plugin: Plugin = new AwesomePlugin({}),
      historyPath?: string,
      status: TestResult["status"] = "failed",
      withMetrics = false,
    ) => {
      const config = await resolveConfig({
        output,
        historyPath,
        appendHistory: !!historyPath,
        historyBaseUrl: "https://bucket.example/runs/42/",
      });

      config.plugins = [{ id: "custom", enabled: true, options: {}, plugin }];

      const report = new AllureReport(config);

      await report.start();
      await report.store.visitTestResult(
        { uuid: "result", name: "Login", status, duration: 123 },
        { readerId: "report.test.ts" },
      );
      if (withMetrics) {
        await report.store.visitMetrics([{ id: "duration", key: "duration", value: 50, start: 0, stop: 50 }]);
      }
      await report.done();

      return report.reportUuid;
    };

    it("refreshes a flattened report without moving unrelated files or changing history links", async ({
      onTestFinished,
    }) => {
      const cwd = await mkdtemp(join(tmpdir(), "allure3-repeat-"));
      const output = join(cwd, "report");
      const historyPath = join(cwd, "history.jsonl");

      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      await generateReport(output, new AwesomePlugin({}), historyPath);
      await mkdir(join(output, "custom"));
      await writeFile(join(output, "custom", "keep.txt"), "nested file");
      await writeFile(join(output, "data", "keep.txt"), "data file");

      const id = await generateReport(output, new AwesomePlugin({}), historyPath);

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
      await expect(readFile(join(output, "summary.json"), "utf8")).resolves.toContain(id);
      await expect(readFile(join(output, "custom", "summary.json"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(join(output, "custom", "keep.txt"), "utf8")).resolves.toBe("nested file");
      await expect(readFile(join(output, "data", "keep.txt"), "utf8")).resolves.toBe("data file");
      const history = await readHistoryEntries(historyPath);

      expect(history.map((point) => point.url)).toEqual([
        "https://bucket.example/runs/42/index.html",
        "https://bucket.example/runs/42/index.html",
      ]);
    });

    it("refreshes an unchanged report restored without dotfiles and with new timestamps", async ({
      onTestFinished,
    }) => {
      const cwd = await mkdtemp(join(tmpdir(), "allure3-restore-"));
      const original = join(cwd, "original");
      const output = join(cwd, "report");
      const historyPath = join(cwd, "history.jsonl");

      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      await generateReport(original, new AwesomePlugin({}), historyPath, "passed");
      await cp(original, output, { recursive: true, filter: (path) => !basename(path).startsWith(".") });
      const widget = join(output, "widgets", "statistic.json");

      await utimes(widget, 2_000_000_000, 2_000_000_000);
      const id = await generateReport(output, new AwesomePlugin({}), historyPath);

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
      expect(JSON.parse(await readFile(widget, "utf8"))).toMatchObject({ failed: 1 });
      expect(JSON.parse(await readFile(join(output, "summary.json"), "utf8")).status).toBe("failed");
      expect((await readHistoryEntries(historyPath)).map(({ url }) => url)).toEqual([
        "https://bucket.example/runs/42/index.html",
        "https://bucket.example/runs/42/index.html",
      ]);
    });

    it("keeps a modified file with the original size and an old timestamp and links to the nested report", async ({
      onTestFinished,
    }) => {
      const cwd = await mkdtemp(join(tmpdir(), "allure3-conflict-"));
      const output = join(cwd, "report");
      const historyPath = join(cwd, "history.jsonl");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      onTestFinished(() => {
        warn.mockRestore();
      });
      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      const old = await generateReport(output, new AwesomePlugin({}), historyPath, "passed");
      const widget = join(output, "widgets", "statistic.json");
      const replacement = Buffer.alloc((await readFile(widget)).length, "x");

      await writeFile(widget, replacement);
      await utimes(widget, 1, 1);
      const id = await generateReport(output, new AwesomePlugin({}), historyPath);

      await expect(readFile(widget)).resolves.toEqual(replacement);
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(old);
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(id);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(widget));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(join(output, "custom", "index.html")));
      expect((await readHistoryEntries(historyPath)).map(({ url }) => url)).toEqual([
        "https://bucket.example/runs/42/index.html",
        "https://bucket.example/runs/42/custom/index.html",
      ]);
    });

    it("preserves a user landing page even when the previous report summary remains", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-user-index-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await generateReport(output);
      await writeFile(join(output, "index.html"), "user page");
      const id = await generateReport(output);

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toBe("user page");
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(id);
    });

    it("keeps a repeated single-file Allure 2 report at the root", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-allure2-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      for (const status of ["passed", "failed"] as const) {
        const id = await generateReport(output, new Allure2Plugin({ singleFile: true }), undefined, status);

        await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
        expect(JSON.parse(await readFile(join(output, "summary.json"), "utf8")).status).toBe(status);
      }
    });

    it("keeps a remote summary without a local entry page next to an existing report", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-remote-only-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const previous = await generateReport(output, new AwesomePlugin({ singleFile: true }));
      const next = await generateReport(output, {
        info: async ({ reportUuid }) => ({
          name: "Remote report",
          status: "failed",
          stats: { total: 1, failed: 1 },
          duration: 123,
          remoteHref: "https://example.org/launch/42",
          meta: { reportId: reportUuid },
        }),
      });

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(previous);
      await expect(readFile(join(output, "summary.json"), "utf8")).resolves.toContain(previous);
      await expect(readFile(join(output, "custom", "summary.json"), "utf8")).resolves.toContain(next);
    });

    it("preserves an unrelated summary even without a root page", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-existing-summary-"));
      const summary = join(output, "summary.json");

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await writeFile(summary, "user data");
      const next = await generateReport(output);

      await expect(readFile(summary, "utf8")).resolves.toBe("user data");
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(next);
    });

    it("keeps a CSV export next to a user landing page", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-csv-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await writeFile(join(output, "index.html"), "user page");
      await generateReport(output, new CsvPlugin());

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toBe("user page");
      await expect(readFile(join(output, "allure-report.csv"), "utf8")).resolves.toContain("Login");
    });

    it("does not overwrite user assets when switching from a single file to a directory", async ({
      onTestFinished,
    }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-assets-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const id = await generateReport(output, new AwesomePlugin({ singleFile: true }));

      await mkdir(join(output, "widgets"));
      await writeFile(join(output, "widgets", "statistic.json"), "keep");

      const next = await generateReport(output);
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(next);
      await expect(readFile(join(output, "widgets", "statistic.json"), "utf8")).resolves.toBe("keep");
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
    });

    it("preserves a user file when a later report adds a metrics widget", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-widget-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await generateReport(output);
      const widget = join(output, "widgets", "metrics.json");

      await writeFile(widget, "keep", { flag: "wx" });

      const next = await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(next);
      await expect(readFile(widget, "utf8")).resolves.toBe("keep");
    });

    it("protects an old user widget copied into a report without a file list", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-old-widget-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const id = await generateReport(output);
      const widget = join(output, "widgets", "metrics.json");

      await rm(join(output, `allure-${id}.json`));
      await writeFile(widget, "user data", { flag: "wx" });
      await utimes(widget, 1, 1);

      const next = await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(next);
      await expect(readFile(widget, "utf8")).resolves.toBe("user data");
    });

    it("preserves user changes to a widget no longer in the report", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-modified-widget-"));
      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
      const widget = join(output, "widgets", "metrics.json");
      await writeFile(widget, "replacement");
      const next = await generateReport(output);
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(next);
      await expect(readFile(widget, "utf8")).resolves.toBe("replacement");
    });

    it("protects a file that replaced a retired widget", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-retired-widget-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
      await generateReport(output);

      const widget = join(output, "widgets", "metrics.json");

      await expect(readFile(widget)).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(widget, "replacement");
      const next = await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
      await expect(readFile(join(output, "custom", "index.html"), "utf8")).resolves.toContain(next);
      await expect(readFile(widget, "utf8")).resolves.toBe("replacement");
    });

    it.for([
      { missing: "summary.json", service: false },
      { missing: "index.html", service: false },
      { missing: "index.html", service: true },
      { missing: "widgets/statistic.json", service: false },
    ])(
      "restores the previous run and allows retry when staged $missing disappears (service: $service)",
      async ({ missing, service }, { onTestFinished }) => {
        const output = await mkdtemp(join(tmpdir(), "allure3-retry-"));

        onTestFinished(() => rm(output, { recursive: true, force: true }));
        const previous = await generateReport(output, new AwesomePlugin({}), undefined, "passed", true);
        const previousRegistry = await readFile(join(output, "test-results.json"));
        const config = await resolveConfig({ output });

        config.plugins = [{ id: "custom", enabled: true, options: {}, plugin: new AwesomePlugin({}) }];
        const write = config.reportFiles.addFile.bind(config.reportFiles);

        config.reportFiles.addFile = async (key, content) => {
          const path = await write(key, content);

          if (key === "custom/summary.json") {
            await rm(join(output, "custom", missing));
          }
          return path;
        };
        const report = new AllureReport({
          ...config,
          allureService: service ? allureServiceConfig() : undefined,
        });

        await visitFailedTest(report);
        await expect(report.done()).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readFile(join(output, "test-results.json"))).toEqual(previousRegistry);
        await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(previous);
        await expect(readFile(join(output, "summary.json"), "utf8")).resolves.toContain(previous);
        await expect(readFile(join(output, "widgets", "metrics.json"), "utf8")).resolves.toContain("duration");
        expect(JSON.parse(await readFile(join(output, "widgets", "statistic.json"), "utf8"))).toMatchObject({
          passed: 1,
        });
        await expect(readFile(join(output, "data", "test-results", `${md5("result-1")}.json`))).rejects.toMatchObject({
          code: "ENOENT",
        });

        const next = await generateReport(output);

        await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(next);
      },
    );

    it("keeps the previous page and history if the registry write fails", async ({ onTestFinished }) => {
      const cwd = await mkdtemp(join(tmpdir(), "allure3-registry-"));
      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      const output = join(cwd, "report");
      const historyPath = join(cwd, "history.jsonl");
      const previous = await generateReport(output, new AwesomePlugin({}), historyPath, "passed");
      const registry = await readFile(join(output, "test-results.json"));
      const config = await resolveConfig({ output, historyPath });
      config.plugins = [{ id: "custom", enabled: true, options: {}, plugin: new AwesomePlugin({}) }];
      const write = config.reportFiles.addFile.bind(config.reportFiles);
      config.reportFiles.addFile = async (key, data) => {
        if (basename(key) === "test-results.json") {
          throw new Error("registry write failed");
        }
        return write(key, data);
      };
      const report = new AllureReport(config);
      await visitFailedTest(report);
      await expect(report.done()).rejects.toThrow("registry write failed");
      expect(await readFile(join(output, "index.html"), "utf8")).toContain(previous);
      expect(await readFile(join(output, "test-results.json"))).toEqual(registry);
      expect(await readHistoryEntries(historyPath)).toMatchObject([{ uuid: previous }]);
    });

    it("publishes the current registry with a test plan while keeping the last local report", async ({
      onTestFinished,
    }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-publish-plan-"));
      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const previous = await generateReport(output, new AwesomePlugin({}), undefined, "passed");
      const registry = await readFile(join(output, "test-results.json"));
      const config = await resolveConfig({ output });
      config.plugins = [
        { id: "custom", enabled: true, options: {}, plugin: new AwesomePlugin({}) },
        { id: "plan", enabled: true, options: { publish: true }, plugin: new TestPlanPlugin() },
      ];
      await mkdir(join(output, "custom", "data"), { recursive: true });
      await writeFile(join(output, "custom", "data", "test-results"), "blocked");
      vi.spyOn(console, "error").mockImplementation(() => {});
      let uploaded;
      (AllureServiceClientMock.prototype.uploadReport as Mock).mockImplementation(
        async ({ files }: { files: Record<string, string> }) => {
          if (files["test-results.json"]) {
            uploaded = JSON.parse(await readFile(files["test-results.json"], "utf8")).byId;
          }
          return { hrefs: {} };
        },
      );
      const report = new AllureReport({ ...config, allureService: allureServiceConfig() });
      await visitFailedTest(report);
      await expect(report.done()).resolves.toEqual({ failed: true });
      expect(uploaded).toMatchObject({ [md5("result-1")]: { status: "failed" } });
      expect(AllureServiceClientMock.prototype.completeReport).toHaveBeenCalledWith(
        expect.objectContaining({ reportUuid: report.reportUuid }),
      );
      expect(await readFile(join(output, "index.html"), "utf8")).toContain(previous);
      expect(await readFile(join(output, "test-results.json"))).toEqual(registry);
      expect((await readdir(output)).filter((name) => name.startsWith(".registry-"))).toEqual([]);
    });

    it("fails a refresh when the new summary cannot be written", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-blocked-summary-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const id = await generateReport(output);

      await mkdir(join(output, "custom", "summary.json"), { recursive: true });
      await expect(generateReport(output)).rejects.toThrow("summary.json");
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
      await expect(readFile(join(output, "summary.json"), "utf8")).resolves.toContain(id);
    });

    it("recognizes the summary rewritten by successful publication on the following run", async ({
      onTestFinished,
    }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-publish-refresh-"));

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      await generateReport(output);
      const config = await resolveConfig({ output });

      config.plugins = [{ id: "custom", enabled: true, options: { publish: true }, plugin: new AwesomePlugin({}) }];
      const report = new AllureReport({ ...config, allureService: allureServiceConfig() });

      await visitFailedTest(report);
      await report.done();
      expect(JSON.parse(await readFile(join(output, "summary.json"), "utf8"))).toMatchObject({
        published: true,
        meta: { reportId: report.reportUuid },
      });

      const id = await generateReport(output);

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(id);
    });

    it("replaces a directory of test results without moving unrelated files from either side", async ({
      onTestFinished,
    }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-many-results-"));
      // A directory swap requires more replacements than the file concurrency limit (32).
      const resultCount = 40;
      const data = join(output, "data", "test-results");
      const staged = join(output, "custom", "data", "test-results");

      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const generate = async (duration: number) => {
        const config = await resolveConfig({ output });
        config.plugins = [{ id: "custom", enabled: true, options: {}, plugin: new AwesomePlugin({}) }];
        const report = new AllureReport(config);

        await report.start();
        for (let i = 0; i < resultCount; i++) {
          await report.store.visitTestResult(
            { uuid: String(i), name: `case ${i}`, status: "passed", duration },
            { readerId: "report.test.ts" },
          );
        }
        await report.done();
        for (const i of [0, resultCount - 1]) {
          const file = join(data, `${md5(String(i))}.json`);

          expect(JSON.parse(await readFile(file, "utf8")).duration).toBe(duration);
        }
      };

      await generate(1);
      await generate(2);
      await mkdir(staged, { recursive: true });
      await writeFile(join(staged, "notes.txt"), "staged");
      await generate(3);
      await expect(readFile(join(staged, "notes.txt"), "utf8")).resolves.toBe("staged");
      await rm(join(staged, "notes.txt"));
      await writeFile(join(data, "notes.txt"), "root");
      await generate(4);
      await expect(readFile(join(data, "notes.txt"), "utf8")).resolves.toBe("root");
    }, 10_000);

    it("decides on the nested layout before publishing a conflicting report", async ({ onTestFinished }) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-publish-conflict-"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      onTestFinished(() => {
        warn.mockRestore();
      });
      onTestFinished(() => rm(output, { recursive: true, force: true }));
      const old = await generateReport(output);
      const widget = join(output, "widgets", "statistic.json");

      await writeFile(widget, "user data");
      const config = await resolveConfig({ output });

      config.plugins = [{ id: "custom", enabled: true, options: { publish: true }, plugin: new AwesomePlugin({}) }];
      const report = new AllureReport({ ...config, allureService: allureServiceConfig() });

      await visitFailedTest(report);
      await report.done();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining(widget));
      expect(warn).toHaveBeenCalledBefore(AllureServiceClientMock.prototype.createReport);
      expect(AllureServiceClientMock.prototype.completeReport).toHaveBeenCalledTimes(1);
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain(old);
      await expect(readFile(widget, "utf8")).resolves.toBe("user data");
      expect(JSON.parse(await readFile(join(output, "custom", "summary.json"), "utf8"))).toMatchObject({
        published: true,
        meta: { reportId: report.reportUuid },
      });
    });

    it("should still move a single plugin report directory to the root", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-single-plugin-"));
      const p1 = createPlugin("p1");
      const config = await resolveConfig({ name: "Allure Report", output });

      config.plugins = [p1];
      (p1.plugin.done as Mock).mockImplementation(async (context) => {
        await context.reportFiles.addFile("index.html", Buffer.from("index"));
      });

      const allureReport = new AllureReport(config);

      await visitFailedTest(allureReport);
      await allureReport.done();

      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toBe("index");
      await expect(readFile(join(output, "p1", "index.html"), "utf8")).rejects.toThrow();
    });
  });

  describe("dump finalization", () => {
    it("renders a live report before writing the watch dump without final hooks", async ({ onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), "allure3-watch-dump-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const output = join(dir, "report");
      const dump = join(dir, "shard");
      const config = await resolveConfig({ output, dump }, { realTime: true });
      const probe = createDumpPlugin("probe");
      const report = new AllureReport({ ...config, plugins: [...config.plugins!, probe] });

      await report.start();
      await report.store.visitTestResult({ uuid: "test", name: "watched", status: "passed" }, { readerId: "test" });
      await expect(readFile(join(output, "awesome", "index.html"), "utf8")).resolves.toContain("<html");
      await report.done();

      const restored = new AllureReport(await resolveConfig({}, { plugins: {} }));
      await restored.restoreState([`${dump}.zip`]);
      expect(await restored.store.allTestResults()).toMatchObject([{ name: "watched" }]);
      expect(probe.plugin.update).toHaveBeenCalled();
      expect(probe.plugin.prepare).not.toHaveBeenCalled();
      expect(probe.plugin.done).not.toHaveBeenCalled();
      expect(probe.plugin.info).not.toHaveBeenCalled();
    });

    it("runs only enabled plugins that support dumps in phase order", async ({ onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), "allure3-dump-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const output = join(dir, "report");
      const config = await resolveConfig({
        output,
        historyPath: join(dir, "history.jsonl"),
        allureService: allureServiceConfig(),
      });
      const a = createDumpPlugin("a", true, { publish: true });
      const b = createDumpPlugin("b");
      const plugins = [a, createPlugin("ordinary"), createDumpPlugin("disabled", false), b];
      const entered = createSignal();
      const release = createSignal();
      const events: string[] = [];
      let names: string[] = [];
      for (const { id, plugin } of plugins) {
        plugin.start.mockImplementation(async ({ reportFiles }) => {
          events.push(`start:${id}`);
          if (id === "a") {
            await reportFiles.addFile("seed.txt", Buffer.from("seed"));
          }
        });
        plugin.prepare.mockImplementation(async () => {
          events.push(`prepare:${id}`);
        });
        plugin.done.mockImplementation(async (_, store) => {
          events.push(`done:${id}`);
          names = (await store.allTestResults()).map(({ name }) => name);
        });
        plugin.info.mockImplementation(async () => {
          events.push(`info:${id}`);
          if (id === "b") {
            entered.resolve();
            await release.promise;
          }
          return undefined;
        });
      }
      const report = new AllureReport({ ...config, dump: join(dir, "shard"), plugins });
      const appendHistory = vi.spyOn(report.store, "appendHistory");

      await report.start();
      await report.store.visitTestResult({ uuid: "test", name: "collected", status: "passed" }, { readerId: "test" });
      let completed = false;
      const completion = report.done().then(() => {
        completed = true;
      });
      try {
        await Promise.race([entered.promise, completion]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(completed).toBe(false);
      } finally {
        release.resolve();
        await completion;
      }

      expect(events).toEqual(["start:a", "start:b", "prepare:a", "prepare:b", "done:a", "done:b", "info:a", "info:b"]);
      for (const { plugin } of plugins) {
        expect(plugin.update).not.toHaveBeenCalled();
      }
      for (const hook of [a.plugin.prepare, a.plugin.done, a.plugin.info]) {
        const [[context, store]] = hook.mock.calls;
        expect(context.state).toBe(a.plugin.start.mock.calls[0][0].state);
        expect(store).toBe(report.store);
      }
      expect(names).toEqual(["collected"]);
      expect(createReportCiContext).not.toHaveBeenCalled();
      expect(AllureServiceClientMock.prototype.createReport).not.toHaveBeenCalled();
      expect(appendHistory).not.toHaveBeenCalled();
      expect(await readdir(output)).toEqual(["a"]);
      expect(await readdir(join(output, "a"))).toEqual(["seed.txt"]);
    });

    it("finalizes TestOps and preserves the ZIP error even if preparation also fails", async ({ onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), "allure3-dump-error-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const dump = join(dir, "shard");
      await mkdir(`${dump}.zip`);
      (detect as Mock).mockReturnValue({ type: "github" });
      vi.stubEnv("ALLURE_CI_ENV", undefined);
      vi.stubEnv("ALLURE_JOB_RUN_ID", undefined);
      const { startUploadRequest, stopUploadRequest } = mockRequests();
      vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });
      const config = await resolveConfig({
        dump,
        output: join(dir, "report"),
        testops: { enabled: true, accessToken: "test", endpoint: "http://example.com", projectId: "12345" },
      });
      const failing = createDumpPlugin("failing");
      failing.plugin.prepare.mockRejectedValue(new PluginFatalError("push failed"));
      const report = new AllureReport({ ...config, plugins: [...config.plugins!, failing] });

      await report.start();
      await expect(report.done()).rejects.toMatchObject({ syscall: "rename", dest: `${dump}.zip` });

      expect(startUploadRequest).toHaveBeenCalledOnce();
      expect(stopUploadRequest).toHaveBeenCalledOnce();
      expect(failing.plugin.prepare).toHaveBeenCalledOnce();
      expect(failing.plugin.info).toHaveBeenCalledOnce();
    });

    it("records fatal preparation before dump consumers and rejects after info", async ({ onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), "allure3-dump-fatal-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const dump = join(dir, "shard");
      const config = await resolveConfig({ dump, output: join(dir, "report") });
      const other = createDumpPlugin("other");
      const failing = createDumpPlugin("failing");
      const report = new AllureReport({ ...config, plugins: [other, failing] });
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        consoleError.mockRestore();
      });
      failing.plugin.prepare.mockRejectedValue(new PluginFatalError("push failed"));
      let seen: { exitCode?: ExitCode; errors: TestError[] } | undefined;
      let archive: Buffer | undefined;
      other.plugin.done.mockImplementation(async (_, store) => {
        seen = { exitCode: await store.globalExitCode(), errors: await store.allGlobalErrors() };
        archive = await readFile(`${dump}.zip`);
      });

      await report.start();
      report.realtimeDispatcher.sendGlobalExitCode({ original: 0, actual: 0 });
      await expect(report.done()).rejects.toThrow(KnownError);

      expect(seen).toEqual({
        exitCode: { original: 0, actual: 1 },
        errors: [expect.objectContaining({ message: 'Plugin "failing" failed the report generation: push failed' })],
      });
      expect(failing.plugin.info).toHaveBeenCalledOnce();
      expect(archive?.subarray(0, 2).toString()).toBe("PK");
    });
  });

  it("rejects duplicate plugin IDs in a programmatic configuration", async () => {
    const config = await resolveConfig({}, { plugins: {} });
    config.plugins = [createPlugin("site"), createPlugin("site")];
    expect(() => new AllureReport(config)).toThrow('Duplicate plugin ID "site"');
  });

  describe("plugin errors on done", () => {
    it("records the surviving page when a second report fails", async ({ onTestFinished }) => {
      const cwd = await mkdtemp(join(tmpdir(), "allure3-surviving-page-"));
      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      const output = join(cwd, "report");
      const historyPath = join(cwd, "history.jsonl");
      const config = await resolveConfig({ output, historyPath, historyBaseUrl: "https://example.test/run/" });
      const other = createPlugin("other");
      other.plugin.done.mockImplementation(async ({ reportFiles }) => {
        await reportFiles.addFile("index.html", Buffer.from("current"));
      });
      config.plugins = [{ id: "site", enabled: true, options: {}, plugin: new AwesomePlugin({}) }, other];
      await mkdir(join(output, "site", "data"), { recursive: true });
      await writeFile(join(output, "site", "data", "test-results"), "blocked");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const report = new AllureReport(config);
      await report.start();
      await report.store.visitTestResult(
        { uuid: "one", name: "Login", status: "passed" },
        { readerId: "report.test.ts" },
      );
      await expect(report.done()).resolves.toEqual({ failed: true });
      expect(await readHistoryEntries(historyPath)).toMatchObject([
        { url: "https://example.test/run/other/index.html" },
      ]);
      expect(await readFile(join(output, "test-results.json"), "utf8")).toContain("Login");
    });

    it.for([true, false])(
      "does not move a failed plugin's old page (existing root: %s)",
      async (existing, { onTestFinished }) => {
        const output = await mkdtemp(join(tmpdir(), "allure3-stale-page-"));
        onTestFinished(() => rm(output, { recursive: true, force: true }));
        const root = join(output, "index.html");
        const nested = join(output, "site", "index.html");
        await mkdir(join(output, "site"));
        await writeFile(nested, "previous report");
        if (existing) {
          await writeFile(root, "landing page");
        }

        const plugin = createPlugin("site");
        plugin.plugin.done.mockRejectedValue(new Error("render failed"));
        vi.spyOn(console, "error").mockImplementation(() => {});
        const report = new AllureReport({ ...(await resolveConfig({ output })), plugins: [plugin] });
        await report.start();
        await expect(report.done()).resolves.toEqual({ failed: true });
        await expect(readFile(nested, "utf8")).resolves.toBe("previous report");
        if (existing) {
          await expect(readFile(root, "utf8")).resolves.toBe("landing page");
        } else {
          await expect(readFile(root)).rejects.toMatchObject({ code: "ENOENT" });
        }
      },
    );

    it("reports a plugin failure after finishing the other reports", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-plugin-error-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      const failing = createPlugin("failing");
      const other = createPlugin("other");
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      failing.plugin.done.mockRejectedValue(new Error("render failed"));
      config.plugins = [failing, other];

      const allureReport = new AllureReport(config);

      await allureReport.start();
      await expect(allureReport.done()).resolves.toEqual({ failed: true });

      expect(other.plugin.done).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith("plugin failing error", expect.any(Error));
    });

    it("should record a fatal prepare error in the store before any plugin renders its report", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-plugin-fatal-prepare-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      const other = createPlugin("other");
      const failing = createPlugin("failing");
      let globalsSeenByOther: { exitCode?: ExitCode; errors: TestError[] } | undefined;

      vi.spyOn(console, "error").mockImplementation(() => {});
      // the failing plugin goes last, the other one still has to see the failure when it renders its report
      failing.plugin.prepare.mockRejectedValue(new PluginFatalError("push failed"));
      other.plugin.done.mockImplementation(async (_context, store) => {
        globalsSeenByOther = { exitCode: await store.globalExitCode(), errors: await store.allGlobalErrors() };
      });
      config.plugins = [other, failing];

      const allureReport = new AllureReport(config);

      await allureReport.start();
      allureReport.realtimeDispatcher.sendGlobalExitCode({ original: 0, actual: 0 });

      await expect(allureReport.done()).rejects.toThrow('Plugin "failing" failed the report generation: push failed');
      expect(globalsSeenByOther).toEqual({
        exitCode: { original: 0, actual: 1 },
        errors: [expect.objectContaining({ message: 'Plugin "failing" failed the report generation: push failed' })],
      });
    });

    it.each([
      { original: 130, actual: 130, expected: 130 },
      { original: 7, actual: undefined, expected: 7 },
      { original: 7, actual: 0, expected: 1 },
    ])(
      "applies fatal prepare errors to the effective exit code (original $original, actual $actual)",
      async ({ original, actual, expected }) => {
        const output = await mkdtemp(join(tmpdir(), "allure3-plugin-fatal-interrupted-"));
        const config = await resolveConfig({ name: "Allure Report", output });
        const failing = createPlugin("failing");

        vi.spyOn(console, "error").mockImplementation(() => {});
        failing.plugin.prepare.mockRejectedValue(new PluginFatalError("push failed"));
        config.plugins = [failing];

        const allureReport = new AllureReport(config);

        await allureReport.start();
        allureReport.realtimeDispatcher.sendGlobalExitCode({ original, actual });

        await expect(allureReport.done()).rejects.toThrow(KnownError);
        const code = await allureReport.store.globalExitCode();
        expect(code?.original).toBe(original);
        expect(code?.actual ?? code?.original).toBe(expected);
      },
    );

    it("reports a late plugin failure without rewriting the recorded test outcome", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-plugin-fatal-done-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      const failing = createPlugin("failing");
      const other = createPlugin("other");
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      failing.plugin.done.mockRejectedValue(new PluginFatalError("push failed"));
      config.plugins = [other, failing];

      const allureReport = new AllureReport(config);

      await allureReport.start();
      allureReport.realtimeDispatcher.sendGlobalExitCode({ original: 0, actual: 0 });

      await expect(allureReport.done()).resolves.toEqual({ failed: true });
      expect(consoleError).toHaveBeenCalledWith("plugin failing error", expect.any(PluginFatalError));
      await expect(allureReport.store.globalExitCode()).resolves.toEqual({ original: 0, actual: 0 });
      await expect(allureReport.store.allGlobalErrors()).resolves.toEqual([]);
    });

    it("should fail the report generation when a metrics push fails with failOnPushError", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-metrics-fail-on-push-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      const fetchMock = vi.fn().mockRejectedValue(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        }),
      );

      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(console, "error").mockImplementation(() => {});
      config.plugins = [
        {
          id: "metrics",
          enabled: true,
          options: {},
          plugin: new MetricsPlugin({
            prometheus: { pushgateway: { url: "http://127.0.0.1:9091" } },
            failOnPushError: true,
          }),
        },
      ];

      try {
        const allureReport = new AllureReport(config);

        await allureReport.start();

        await expect(allureReport.done()).rejects.toThrow(
          'Plugin "metrics" failed the report generation: Failed to push metrics to http://127.0.0.1:9091/metrics/job/allure: request failed (ECONNREFUSED)',
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
        // the export file is written before the push, so it is kept even though the generation fails
        await expect(readFile(join(output, "export", "prometheusData.txt"), "utf8")).resolves.toContain(
          "launch_status_",
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("should only warn when a metrics push fails without failOnPushError", async () => {
      const output = await mkdtemp(join(tmpdir(), "allure3-metrics-warn-on-push-"));
      const config = await resolveConfig({ name: "Allure Report", output });
      // the plugin writes to the global console, while this file and the core use the one from `node:console`
      const consoleWarn = vi.spyOn(globalThis.console, "warn").mockImplementation(() => {});

      vi.stubGlobal(
        "fetch",
        vi.fn().mockRejectedValue(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
          }),
        ),
      );
      config.plugins = [
        {
          id: "metrics",
          enabled: true,
          options: {},
          plugin: new MetricsPlugin({ prometheus: { pushgateway: { url: "http://127.0.0.1:9091" } } }),
        },
      ];

      try {
        const allureReport = new AllureReport(config);

        await allureReport.start();

        await expect(allureReport.done()).resolves.toEqual({ failed: false });
        expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("ECONNREFUSED"));
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("keeps an unreadable directory incomplete until the same directory can be listed", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-incomplete-directory-"));
    try {
      const config = await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd, plugins: {} });
      const report = new AllureReport(config);
      const validate = async () => (await report.validate({ trs: await report.store.allTestResults() })).results;
      const first = join(cwd, "first", "shard-17");
      const second = join(cwd, "second", "shard-17");
      await mkdir(first, { recursive: true });
      await writeFile(join(first, "ok-result.json"), JSON.stringify({ name: "ok", status: "passed" }));

      await report.start();
      await report.readDirectory(second);
      await report.readDirectory(second);
      await report.readDirectory(first);
      const incomplete = await validate();
      await mkdir(second, { recursive: true });
      await report.readDirectory(second);
      const complete = await validate();
      await report.done();

      expect(incomplete).toMatchObject([
        { key: "maxFailures", status: "passed" },
        {
          key: "incompleteResults",
          status: "failed",
          details: { actual: 1, message: expect.stringContaining("shard-17") },
        },
      ]);
      expect(incomplete[1].details?.message).not.toContain(cwd);
      expect(complete).toMatchObject([{ key: "maxFailures", status: "passed" }]);
      expect(await report.store.allTestResults()).toMatchObject([{ status: "passed" }]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("fails a metrics-only gate after restoring a dump with an unreadable directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-directory-dump-"));
    try {
      const dump = join(cwd, "state");
      const producer = new AllureReport(await resolveConfig({ dump }, { cwd, plugins: {} }));
      await producer.start();
      const metrics = [{ key: "time", id: "one", value: 1, start: 1, stop: 2 }];
      await producer.readResult(new BufferResultFile(Buffer.from(JSON.stringify(metrics)), "ok-metric.json"));
      await producer.readDirectory(join(cwd, "lost"));
      await producer.done();

      const qualityGate = { rules: [{ metricMax: { key: "time", value: 5 } }] };
      const consumer = new AllureReport(await resolveConfig({ qualityGate }, { cwd, plugins: {} }));
      await consumer.start();
      await consumer.restoreState([dump + ".zip"]);
      const { results } = await consumer.validate({ trs: [] });
      await consumer.done();

      expect(results).toMatchObject([
        { key: "metricMax", status: "passed", details: { actual: { value: 1 } } },
        { key: "incompleteResults", status: "failed", details: { message: expect.stringContaining("lost") } },
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("clears a read failure only when the same result path is successfully read", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-incomplete-input-"));
    try {
      const config = await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd, plugins: {} });
      const report = new AllureReport(config);
      const validate = async () => report.validate({ trs: await report.store.allTestResults() });
      const dir = join(cwd, "other");
      await mkdir(dir);
      const file = join(cwd, "test-result.json");
      const passed = JSON.stringify({ name: "first", fullName: "first", status: "passed" });
      await writeFile(file, passed.slice(0, -1));
      await writeFile(join(dir, "test-result.json"), JSON.stringify({ name: "other", status: "passed" }));

      await report.start();
      await report.readFile(file);
      await report.readDirectory(dir);
      const incremental = await report.validate({
        trs: await report.store.allTestResults(),
        state: new QualityGateState(),
      });
      const incomplete = await validate();
      await writeFile(file, "null");
      await report.readFile(file);
      const invalid = await validate();
      await writeFile(file, passed);
      await report.readFile(file);
      const complete = await validate();
      await report.done();

      expect(incremental.results).toMatchObject([{ key: "maxFailures", status: "passed" }]);
      expect(incomplete.results).toContainEqual(
        expect.objectContaining({
          status: "failed",
          key: "incompleteResults",
          details: expect.objectContaining({ message: expect.stringContaining("test-result.json") }),
        }),
      );
      expect(invalid.results).toEqual(incomplete.results);
      expect(complete.results).toMatchObject([{ key: "maxFailures", status: "passed" }]);
      expect(await report.store.allTestResults()).toHaveLength(2);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each([
    { full: true, rewrite: false, expected: [] },
    { full: true, rewrite: true, expected: ["maxFailures"] },
    { full: false, rewrite: true, expected: ["maxFailures", "incompleteResults"] },
  ])("isolates a failed path across reruns (full=$full, rewrite=$rewrite)", async ({ full, rewrite, expected }) => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-input-rerun-"));
    try {
      const file = join(cwd, "one-result.json");
      const config = await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd, plugins: {} });
      const report = new AllureReport(config);
      await report.start();
      await writeFile(file, '{"name":"first"');
      await report.readFile(file);
      await report.store.inputFailures.retryUnreadable(report.readResult);
      await report.store.inputFailures.beginRerun(full);
      if (rewrite) {
        await writeFile(file, JSON.stringify({ name: "second", status: "failed" }));
      }
      await report.store.inputFailures.retryUnreadable(report.readResult);
      const { results } = await report.validate({ trs: await report.store.allTestResults() });
      await report.done();
      expect(results.filter(({ status }) => status === "failed").map(({ key }) => key)).toEqual(expected);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("does not replay metrics after a visit has already changed the store", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-rejected-"));
    try {
      const qualityGate = { rules: [{ metricMax: { key: "time", value: 10 } }] };
      const report = new AllureReport(await resolveConfig({ qualityGate }, { cwd, plugins: {} }));
      const file = join(cwd, "run-metric.json");
      await writeFile(file, JSON.stringify([{ key: "time", value: 3, id: "one", start: 1, stop: 2 }]));
      await report.start();
      const visit = report.store.visitMetrics.bind(report.store);
      vi.spyOn(report.store, "visitMetrics").mockImplementationOnce(async (...args) => {
        await visit(...args);
        throw new Error("aborted after writing");
      });
      await report.readFile(file);
      await report.store.inputFailures.retryUnreadable(report.readResult);
      const validation = await report.validate({ trs: [] });
      await report.done();
      expect(await report.store.allMetrics()).toHaveLength(1);
      expect(validation.results).toMatchObject([
        { key: "metricMax", status: "passed" },
        { key: "incompleteResults", status: "failed" },
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("accepts an empty Cucumber shard completed after the first read", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-empty-shard-"));
    try {
      const report = new AllureReport(
        await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd, plugins: {} }),
      );
      const file = join(cwd, "cucumber-result.json");
      await report.start();
      await writeFile(file, "[");
      await report.readFile(file);
      await writeFile(file, "[]");
      await report.store.inputFailures.retryUnreadable(report.readResult);
      const trs = await report.store.allTestResults();
      const { results } = await report.validate({ trs });
      await report.done();
      expect(trs).toEqual([]);
      expect(results).toMatchObject([{ key: "maxFailures", status: "passed" }]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each([true, false])("keeps a linked JSON array as an attachment (file first: %s)", async (fileFirst) => {
    const report = new AllureReport(
      await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { plugins: {} }),
    );
    const source = "api-result.json";
    const content = '[{"ok":true}]';
    const owner = { name: "owner", status: "passed", attachments: [{ name: "response", source }] };
    const result = new BufferResultFile(Buffer.from(JSON.stringify(owner)), "owner-result.json");
    const attachment = new BufferResultFile(Buffer.from(content), source);
    await report.start();
    await report.readResult(fileFirst ? attachment : result);
    await report.readResult(fileFirst ? result : attachment);
    const trs = await report.store.allTestResults();
    const { results } = await report.validate({ trs });
    const [link] = await report.store.attachmentsByTrId(trs[0].id);
    const file = await report.store.attachmentContentById(link.id);
    await report.store.inputFailures.beginRerun(false);
    const rerun = await report.validate({ trs });
    await report.done();
    expect(trs).toMatchObject([{ name: "owner" }]);
    expect(await file?.asUtf8String()).toBe(content);
    expect(results).toMatchObject([{ key: "maxFailures", status: "passed" }]);
    expect(rerun.results).toEqual(results);
  });

  it("reports an invalid result even when a linked JSON array has the same name", async () => {
    const report = new AllureReport(
      await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { plugins: {} }),
    );
    const source = "api-result.json";
    const owner = { name: "owner", status: "passed", attachments: [{ name: "response", source }] };
    await report.start();
    await report.readResult(new BufferResultFile(Buffer.from('[{"unexpected":true}]'), source));
    await report.readResult(new BufferResultFile(Buffer.from('[{"ok":true}]'), source));
    await report.readResult(new BufferResultFile(Buffer.from(JSON.stringify(owner)), "owner-result.json"));
    const { results } = await report.validate({ trs: await report.store.allTestResults() });
    await report.done();
    expect(results).toContainEqual(
      expect.objectContaining({
        key: "incompleteResults",
        status: "failed",
        details: expect.objectContaining({ actual: 1 }),
      }),
    );
  });

  it("accepts Cucumber JSON recognized after a result file name match", async () => {
    const report = new AllureReport(
      await resolveConfig({ qualityGate: { rules: [{ minTestsCount: 1 }] } }, { plugins: {} }),
    );
    const features = [
      {
        keyword: "Feature",
        uri: "orders.feature",
        elements: [{ keyword: "Scenario", type: "scenario", name: "order", steps: [] }],
      },
    ];
    await report.start();
    await report.readResult(new BufferResultFile(Buffer.from(JSON.stringify(features)), "orders-result.json"));
    const trs = await report.store.allTestResults();
    const validation = await report.validate({ trs });
    await report.done();
    expect(trs).toMatchObject([{ name: "order" }]);
    expect(validation.results).toMatchObject([{ key: "minTestsCount", status: "passed" }]);
  });

  it("does not replay a partly consumed Cucumber file after an Allure 2 name match", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-input-cucumber-"));
    try {
      const report = new AllureReport(
        await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd, plugins: {} }),
      );
      const file = join(cwd, "orders-result.json");
      const elements = [
        { type: "scenario", name: "ok", steps: [] },
        { type: "scenario", name: "interrupted", steps: [] },
      ];
      await writeFile(file, JSON.stringify([{ keyword: "Feature", uri: "orders.feature", elements }]));
      await report.start();
      const visit = report.store.visitTestResult.bind(report.store);
      vi.spyOn(report.store, "visitTestResult").mockImplementation(async (result, context) => {
        if (result.name === "interrupted") throw new Error("interrupted import");
        await visit(result, context);
      });
      await report.readFile(file);
      await report.store.inputFailures.retryUnreadable(report.readResult);
      const trs = await report.store.allTestResults({ includeRetries: true });
      const { results } = await report.validate({ trs });
      await report.done();
      expect(trs).toMatchObject([{ name: "ok" }]);
      expect(results).toContainEqual(expect.objectContaining({ key: "incompleteResults", status: "failed" }));
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each([false, true])("keeps incomplete inputs across dumps with producer gate %s", async (enabled) => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-incomplete-dump-"));
    const qualityGate = { rules: [{ maxFailures: 0 }] };
    try {
      const archive = join(cwd, "first");
      const producer = new AllureReport(
        await resolveConfig({ dump: archive, ...(enabled ? { qualityGate } : {}) }, { cwd, plugins: {} }),
      );
      await producer.start();
      await producer.readResult(new BufferResultFile(Buffer.from('{"name":"ok","status":"passed"}'), "ok-result.json"));
      await producer.readResult(new BufferResultFile(Buffer.from('{"status":"failed"'), "lost-result.json"));
      if (enabled) {
        const validation = await producer.validate({ trs: await producer.store.allTestResults() });
        producer.realtimeDispatcher.sendQualityGateResults(validation.results);
      }
      await producer.done();

      const consumer = new AllureReport(await resolveConfig({ qualityGate }, { cwd, plugins: {} }));
      await consumer.start();
      await consumer.restoreState([archive + ".zip"]);
      const trs = await consumer.store.allTestResults();
      const validation = await consumer.validate({ trs });
      await consumer.done();

      expect(trs).toMatchObject([{ status: "passed" }]);
      expect(validation.results).toMatchObject([
        { key: "maxFailures", status: "passed" },
        {
          key: "incompleteResults",
          status: "failed",
          details: { actual: 1, message: expect.stringContaining("lost-result.json") },
        },
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("checks only the inputs used by the selected validators", async () => {
    const validate = async (qualityGate: QualityGateConfigInput) => {
      const report = new AllureReport(await resolveConfig({ qualityGate }, { plugins: {} }));
      await report.start();
      await report.readResult(new BufferResultFile(Buffer.from("{}"), "broken-metric.json"));
      const { results } = await report.validate({ trs: [] });
      await report.done();
      return results.map(({ key }) => key);
    };

    expect(await validate({ rules: [] })).toEqual([]);
    expect(await validate({ rules: [{ maxFailures: 0 }] })).toEqual(["maxFailures"]);
    expect(await validate({ rules: [{ metricMax: { key: "time", value: 5 } }] })).toContain("incompleteResults");
    const custom: QualityGateRule = {
      rule: "maxFailures",
      validate: async () => ({ success: true, actual: 0, testResults: [] }),
      message: () => "custom",
    };
    expect(await validate({ use: [custom], rules: [{ maxFailures: 0 }] })).toContain("incompleteResults");
  });

  it("leaves disabled quality gates inactive during report generation", async () => {
    const config = await resolveConfig({ qualityGate: { enabled: false } }, { plugins: {} });

    const report = new AllureReport(config);

    expect(report.hasQualityGate).toBe(false);
  });

  it("should write stored quality gate results without a configured rule set", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-quality-gate-resolved-"));
    const config = await resolveConfig({
      name: "Allure Report",
      output,
    });
    const allureReport = new AllureReport(config);

    await allureReport.start();
    const testResultId = "result-1";
    const qualityGateResult = {
      status: "failed" as const,
      key: "maxFailures",
      source: { type: "rule" as const },
      details: {
        expected: 0,
        actual: 1,
        message: "Failed tests exceed threshold",
        testResults: [testResultId],
      },
    };

    allureReport.realtimeDispatcher.sendQualityGateResults([qualityGateResult]);
    await allureReport.done();

    const qualityGateResults = JSON.parse(await readFile(join(output, "quality-gate.json"), "utf8"));

    expect(qualityGateResults).toEqual([qualityGateResult]);
  });

  it("should not allow call done() before start()", async () => {
    const config = await resolveConfig({
      name: "Allure Report",
    });

    const allureReport = new AllureReport(config);
    await expect(() => allureReport.done()).rejects.toThrowError(
      "report is not initialised. Call the start() method first",
    );
  });

  it("should not allow to readDirectory() before start()", async () => {
    const config = await resolveConfig({
      name: "Allure Report",
    });

    const allureReport = new AllureReport(config);
    await expect(() => allureReport.readDirectory("any")).rejects.toThrowError(
      "report is not initialised. Call the start() method first",
    );
  });

  it("should not allow to readFile() before start()", async () => {
    const config = await resolveConfig({
      name: "Allure Report",
    });

    const allureReport = new AllureReport(config);
    await expect(() => allureReport.readFile("any")).rejects.toThrowError(
      "report is not initialised. Call the start() method first",
    );
  });

  it("should not allow to readResult() before start()", async () => {
    const config = await resolveConfig({
      name: "Allure Report",
    });

    const allureReport = new AllureReport(config);
    const resultFile = new BufferResultFile(Buffer.from("some content", "utf-8"), "some-name.txt");
    await expect(() => allureReport.readResult(resultFile)).rejects.toThrowError(
      "report is not initialised. Call the start() method first",
    );
  });

  it("should not write known issues file when no active known issues path exists", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-known-policy-disabled-"));
    const config = await resolveConfig(
      {
        name: "Allure Report",
        output: join(cwd, "out"),
      },
      { plugins: {} },
    );

    process.chdir(cwd);

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitTestResult(
      {
        name: "failed test",
        status: "failed",
        historyId: "history-1",
      },
      { readerId: "report.test.ts" },
    );
    await allureReport.done();

    await expect(readFile(join(cwd, "known-issues.json"), "utf-8")).rejects.toThrow();
  });

  it("should write known issues file when active known issues policy derives default path", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-known-policy-active-"));

    process.chdir(cwd);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output: join(cwd, "out"),
        resolutions: {
          links: { jira: { urlTemplate: "https://example.org/%s" } },
          rules: [
            {
              resolution: "issue",
              issue: { id: "issue-1", type: "jira" },
              testCaseId: [md5("tc-1")],
            },
          ],
        },
      },
      { plugins: {} },
    );
    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitTestResult(
      {
        name: "failed test",
        status: "failed",
        testId: "tc-1",
      },
      { readerId: "report.test.ts" },
    );
    await allureReport.done();

    const content = await readFile(join(cwd, "known-issues.json"), "utf-8");

    expect(content.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(content);
    expect(parsed).toMatchObject({
      resolutionIssues: [
        {
          id: "issue-1",
          type: "jira",
        },
      ],
    });
    expect(parsed.resolutionIssues[0].testResults).toEqual({
      [`${md5("tc-1")}.${md5("")}`]: expect.objectContaining({ name: "failed test", status: "failed" }),
    });
  });

  it("should skip readers whose matcher rejects the result file", async () => {
    const config = await resolveConfig({
      name: "Allure Report",
    });
    const rejectedReader: ResultsReader = {
      matches: vi.fn().mockReturnValue(false),
      read: vi.fn().mockResolvedValue(true),
      readerId: () => "rejected",
    };
    const acceptedReader: ResultsReader = {
      matches: vi.fn().mockReturnValue(true),
      read: vi.fn().mockResolvedValue(true),
      readerId: () => "accepted",
    };
    const allureReport = new AllureReport({
      ...config,
      readers: [rejectedReader, acceptedReader],
    });
    const resultFile = new BufferResultFile(Buffer.from("some content", "utf-8"), "some-name.txt");

    await allureReport.start();
    await allureReport.readResult(resultFile);

    expect(rejectedReader.matches).toHaveBeenCalledWith(resultFile);
    expect(rejectedReader.read).not.toHaveBeenCalled();
    expect(acceptedReader.read).toHaveBeenCalledWith(allureReport.store, resultFile);
  });

  it("should serialize earlier attempt statuses in history retries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "allure3-history-retries-"));
    const historyPath = join(directory, "history.jsonl");
    const existingEntry = {
      uuid: "existing",
      name: "Existing run",
      timestamp: 1,
      knownTestCaseIds: [],
      metrics: {},
      url: "",
      testResults: {
        "existing-retry-hash": {
          id: "existing-result",
          name: "existing test",
          status: "passed",
          retryHash: "existing-retry-hash",
          url: "",
        },
      },
    };

    try {
      await writeFile(historyPath, `${JSON.stringify(existingEntry)}\n`, "utf-8");
      const config = await resolveConfig(
        { name: "Allure Report", output: join(directory, "report"), historyPath },
        { plugins: {} },
      );
      const allureReport = new AllureReport(config);
      const attempts = [
        { status: "failed", start: 100 },
        { status: "passed", start: 300 },
        { status: "broken", start: 200 },
      ] as const;

      await allureReport.start();
      await step("ingest attempts for one retryHash group", async () => {
        for (const [index, attempt] of attempts.entries()) {
          await allureReport.store.visitTestResult(
            {
              uuid: `attempt-${index}`,
              testId: "retried-test",
              name: `attempt ${index}`,
              fullName: "suite.retried-test",
              ...attempt,
            },
            { readerId: "test" },
          );
        }
      });
      await allureReport.done();

      await step("verify history retries in the serialized file", async () => {
        const [historicalPoint, currentPoint] = await readHistoryEntries(historyPath);
        const historyTestResults = Object.values(currentPoint.testResults);

        expect(historicalPoint).toEqual(existingEntry);
        expect(historyTestResults).toHaveLength(1);
        expect(historyTestResults[0]).toEqual(
          expect.objectContaining({
            name: "attempt 1",
            fullName: "suite.retried-test",
            status: "passed",
            retries: ["failed", "broken"],
          }),
        );
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("should not touch the history file when appendHistory is false", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-append-history-"));
    const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-append-history-data-")), "history.jsonl");
    const initialHistoryContent = `${JSON.stringify({ uuid: "existing", name: "Existing run", timestamp: 1, knownTestCaseIds: [], metrics: {}, testResults: {} })}\n`;

    await writeFile(historyPath, initialHistoryContent, "utf-8");

    const config = await resolveConfig({
      name: "Allure Report",
      output,
      historyPath,
      appendHistory: false,
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.done();

    expect(await readFile(historyPath, "utf-8")).toEqual(initialHistoryContent);
  });

  it("should append to the history file when appendHistory is true", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-append-history-"));
    const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-append-history-data-")), "history.jsonl");
    const initialHistoryContent = `${JSON.stringify({ uuid: "existing", name: "Existing run", timestamp: 1, knownTestCaseIds: [], metrics: {}, testResults: {} })}\n`;

    await writeFile(historyPath, initialHistoryContent, "utf-8");

    const config = await resolveConfig({
      name: "Allure Report",
      output,
      historyPath,
      appendHistory: true,
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.done();

    const historyContent = await readFile(historyPath, "utf-8");

    expect(historyContent).not.toEqual(initialHistoryContent);
    expect(historyContent.startsWith(initialHistoryContent)).toBe(true);
  });

  it("should populate appended history urls from allure2 executor reportUrl", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-executor-history-url-"));
    const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-executor-history-url-data-")), "history.jsonl");
    const reportUrl = "https://jenkins.example/job/demo/42/allure";
    const config = await resolveConfig({
      name: "Allure Report",
      output,
      historyPath,
      appendHistory: true,
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitMetadata({
      allure2_executor: {
        reportUrl,
      },
    });
    await allureReport.store.visitTestResult(
      {
        uuid: "executor-history-url-result",
        name: "AdditionWorks",
        testId: "addition-works",
        status: "passed",
      },
      { readerId: "test" },
    );
    await allureReport.done();

    const [historyPoint] = await readHistoryEntries(historyPath);
    const [historyTestResult] = Object.values(historyPoint.testResults);

    expect(allureReport.reportUrl).toBe(reportUrl);
    expect(historyPoint.url).toBe(reportUrl);
    expect(historyTestResult).toEqual(expect.objectContaining({ url: reportUrl }));
  });

  it("should prefer plugin reportUrl over allure2 executor reportUrl for appended history", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-plugin-history-url-"));
    const historyPath = join(await mkdtemp(join(tmpdir(), "allure3-plugin-history-url-data-")), "history.jsonl");
    const pluginReportUrl = "https://allure.example/reports/plugin";
    const executorReportUrl = "https://jenkins.example/job/demo/42/allure";
    const p1 = createPlugin("p1");
    const config = await resolveConfig({
      name: "Allure Report",
      output,
      historyPath,
      appendHistory: true,
    });

    (p1.plugin.start as Mock).mockImplementation(async (context) => {
      context.reportUrl = pluginReportUrl;
    });
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });
    config.plugins = [p1];

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitMetadata({
      allure2_executor: {
        reportUrl: executorReportUrl,
      },
    });
    await allureReport.store.visitTestResult(
      {
        uuid: "plugin-history-url-result",
        name: "AdditionWorks",
        testId: "addition-works",
        status: "passed",
      },
      { readerId: "test" },
    );
    await allureReport.done();

    const [historyPoint] = await readHistoryEntries(historyPath);
    const [historyTestResult] = Object.values(historyPoint.testResults);

    expect(allureReport.reportUrl).toBe(pluginReportUrl);
    expect(historyPoint.url).toBe(pluginReportUrl);
    expect(historyTestResult).toEqual(expect.objectContaining({ url: pluginReportUrl }));
  });

  it("should expose allure2 executor reportUrl to plugin done hooks when no plugin overrides it", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-plugin-context-executor-url-"));
    const reportUrl = "https://jenkins.example/job/demo/42/allure";
    const p1 = createPlugin("p1");
    const config = await resolveConfig({
      name: "Allure Report",
      output,
    });
    let pluginDoneReportUrl: string | undefined;

    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      pluginDoneReportUrl = context.reportUrl;
    });
    config.plugins = [p1];

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.store.visitMetadata({
      allure2_executor: {
        reportUrl,
      },
    });
    await allureReport.done();

    expect(pluginDoneReportUrl).toBe(reportUrl);
    expect(allureReport.reportUrl).toBe(reportUrl);
  });

  it("should validate historyBaseUrl only for the effective local provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "allure3-history-url-base-validation-"));

    try {
      const localConfig = await resolveConfig(
        { output: join(root, "local"), historyPath: join(root, "history.jsonl") },
        { plugins: {} },
      );
      const noHistoryConfig = await resolveConfig({ output: join(root, "none") }, { plugins: {} });
      const serviceConfig = await resolveConfig(
        {
          output: join(root, "service"),
          historyPath: join(root, "ignored-history.jsonl"),
          allureService: allureServiceConfig(),
        },
        { plugins: {} },
      );

      expect(() => new AllureReport({ ...localConfig, historyBaseUrl: "relative/path" })).toThrow(
        /Invalid historyBaseUrl.*absolute URL/u,
      );
      expect(
        () => new AllureReport({ ...localConfig, historyBaseUrl: "https://bucket.example/runs/42#current" }),
      ).toThrow(/Invalid historyBaseUrl.*fragment/u);
      expect(() => new AllureReport({ ...localConfig, historyBaseUrl: "https://bucket.example/runs/42#" })).toThrow(
        /Invalid historyBaseUrl.*fragment/u,
      );
      expect(() => new AllureReport({ ...noHistoryConfig, historyBaseUrl: "relative/path" })).not.toThrow();
      expect(() => new AllureReport({ ...serviceConfig, historyBaseUrl: "relative/path" })).not.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should read result directory files with bounded concurrency", async () => {
    const previousConcurrency = process.env.ALLURE_READ_CONCURRENCY;
    const resultsDir = await mkdtemp(join(tmpdir(), "allure3-read-directory-"));
    const config = await resolveConfig({
      name: "Allure Report",
    });
    const readFiles: string[] = [];
    let activeReads = 0;
    let maxActiveReads = 0;
    const reader: ResultsReader = {
      matches: vi.fn().mockReturnValue(true),
      read: vi.fn(async (_visitor, data) => {
        readFiles.push(data.getOriginalFileName());
        activeReads++;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        await setTimeout(20);
        activeReads--;

        return true;
      }),
      readerId: () => "bounded",
    };

    process.env.ALLURE_READ_CONCURRENCY = "2";

    try {
      await writeFile(join(resultsDir, "b-result.json"), "{}");
      await writeFile(join(resultsDir, "a-result.json"), "{}");
      await writeFile(join(resultsDir, "c-result.json"), "{}");

      const allureReport = new AllureReport({
        ...config,
        readers: [reader],
      });

      await allureReport.start();
      await allureReport.readDirectory(resultsDir);

      expect([...readFiles].sort()).toEqual(["a-result.json", "b-result.json", "c-result.json"]);
      expect(maxActiveReads).toBe(2);
    } finally {
      if (previousConcurrency === undefined) {
        delete process.env.ALLURE_READ_CONCURRENCY;
      } else {
        process.env.ALLURE_READ_CONCURRENCY = previousConcurrency;
      }
    }
  });

  it("should ignore .tmp files when reading result directory", async () => {
    const resultsDir = await mkdtemp(join(tmpdir(), "allure3-read-directory-tmp-"));
    const config = await resolveConfig({
      name: "Allure Report",
    });
    const readFiles: string[] = [];
    const reader: ResultsReader = {
      matches: vi.fn().mockReturnValue(true),
      read: vi.fn(async (_visitor, data) => {
        readFiles.push(data.getOriginalFileName());

        return true;
      }),
      readerId: () => "tmp-filter",
    };

    await writeFile(join(resultsDir, "result.json"), "{}");
    await writeFile(join(resultsDir, "result.json.abc123.tmp"), "{}");

    const allureReport = new AllureReport({
      ...config,
      readers: [reader],
    });

    await allureReport.start();
    await allureReport.readDirectory(resultsDir);

    expect(readFiles).toEqual(["result.json"]);
  });

  it("links only included results to their environments in a filtered Awesome report", async ({ onTestFinished }) => {
    const output = await mkdtemp(join(tmpdir(), "allure3-filtered-groups-"));

    onTestFinished(() => rm(output, { recursive: true, force: true }));

    const config = await resolveConfig({ output, plugins: {}, dynamicEnvironments: { label: "browser" } });
    const plugin = new AwesomePlugin({ filter: (tr) => tr.status === "passed" });
    const report = new AllureReport({ ...config, plugins: [{ id: "awesome", enabled: true, options: {}, plugin }] });

    await report.start();
    for (const [uuid, status, browser, start] of [
      ["first", "passed", "Chrome", 1],
      ["visible", "passed", "Chrome", 2],
      ["hidden-retry", "failed", "Chrome", 3],
      ["hidden-environment", "failed", "Firefox", 4],
    ] as const) {
      const raw = {
        uuid,
        name: "Login",
        fullName: "suite.Login",
        status,
        start,
        labels: [{ name: "browser", value: browser }],
      };

      await report.readResult(new BufferResultFile(Buffer.from(JSON.stringify(raw)), `${uuid}-result.json`));
    }
    await report.done();

    const file = join(output, "data", "test-env-groups", `${md5("suite.Login")}.${md5("")}.json`);
    const { testResultsByEnv } = JSON.parse(await readFile(file, "utf8"));

    expect(testResultsByEnv).toEqual({ Chrome: md5("visible") });

    const card = join(output, "data", "test-results", `${testResultsByEnv.Chrome}.json`);

    expect(JSON.parse(await readFile(card, "utf8")).id).toBe(md5("visible"));
  });

  it("should generate awesome metrics widget from performance result files", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-perf-awesome-"));
    const resultsDir = await mkdtemp(join(tmpdir(), "allure3-perf-results-"));
    const config = await resolveConfig({
      name: "Allure Report",
      output,
      metrics: {
        groups: {
          report: {
            title: "Report generation",
          },
        },
        metrics: {
          "generate.total.avgMs": {
            title: "Generate report",
            unit: "ms",
            better: "lower",
            group: "report",
          },
        },
      },
    });

    await writeFile(
      join(resultsDir, "generate-total-perf.json"),
      JSON.stringify([
        {
          id: "generate-total",
          key: "generate.total.avgMs",
          value: 123.45,
          start: 0,
          stop: 123.45,
        },
      ]),
    );

    config.plugins = [
      {
        id: "awesome",
        enabled: true,
        options: {},
        plugin: new AwesomePlugin({}),
      },
    ];

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.readDirectory(resultsDir);
    await allureReport.done();

    const widget = JSON.parse(await readFile(join(output, "widgets", "metrics.json"), "utf8"));

    expect(widget.current).toEqual([
      {
        key: "generate.total.avgMs",
        value: 123.45,
        title: "Generate report",
        unit: "ms",
        group: "report",
        groupTitle: "Report generation",
        source: "generate-total-perf.json",
        better: "lower",
        id: "generate-total",
        start: 0,
        stop: 123.45,
      },
    ]);
    expect(widget.display).toBeUndefined();
    expect(widget.history).toEqual([]);
  });

  it.each([undefined, "forced"])(
    "generates reports using expression matchers (forced environment: %s)",
    async (environment) => {
      const output = await mkdtemp(join(tmpdir(), "allure3-expression-report-"));
      const resultsDir = await mkdtemp(join(tmpdir(), "allure3-expression-results-"));
      const config = await resolveConfig({
        output,
        plugins: {},
        environment,
        allowedEnvironments: ["alice", "forced"],
        environments: {
          alice: { name: "Alice", matcher: "${{ labels.exists(l, l.name == 'owner' && l.value == 'alice') }}" },
          forced: { name: "Forced", matcher: "${{ false }}" },
        },
        hideLabels: ["${{ name.startsWith('internal_') }}"],
        categories: [
          {
            name: "Connections",
            matchers:
              "${{ has(data.message) && data.message.matches('connection.*refused') && data.labels.exists(l, l.name == 'owner' && l.value == 'alice') }}",
          },
        ],
      });
      config.plugins = [{ id: "awesome", enabled: true, options: {}, plugin: new AwesomePlugin({}) }];
      for (const owner of ["alice", "bob"]) {
        await writeFile(
          join(resultsDir, `${owner}-result.json`),
          JSON.stringify({
            uuid: owner,
            name: owner,
            fullName: `connection.${owner}`,
            status: "failed",
            statusDetails: { message: "connection refused" },
            start: 1000,
            stop: 1100,
            labels: [
              { name: "owner", value: owner },
              { name: "internal_token", value: "secret" },
            ],
          }),
        );
      }
      const report = new AllureReport(config);

      await report.start();
      await report.readDirectory(resultsDir);
      await report.done();
      const tests = await report.store.allTestResults();
      const cases = await Promise.all(
        tests.map(async ({ id }) =>
          JSON.parse(await readFile(join(output, "data", "test-results", `${id}.json`), "utf8")),
        ),
      );

      expect(cases).toHaveLength(2);
      expect(tests.find((test) => test.name === "alice")?.environment).toBe(environment ?? "alice");
      expect(tests.find((test) => test.name === "bob")?.environment).toBe(environment ?? "default");
      expect(cases.find((test) => test.name === "alice").environment).toBe(environment ?? "alice");
      expect(cases.find((test) => test.name === "bob").environment).toBe(environment ?? "default");
      expect(cases.map((test) => test.labels.some(({ name }: { name: string }) => name === "internal_token"))).toEqual([
        false,
        false,
      ]);
      expect(cases.find((test) => test.name === "alice").categories).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "Connections" })]),
      );
      expect(cases.find((test) => test.name === "bob").categories).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "Connections" })]),
      );
    },
  );

  it("should call plugins in specified order on start()", async () => {
    const p1 = createPlugin("p1");
    const p2 = createPlugin("p2");
    const p3 = createPlugin("p3");
    const config = await resolveConfig({
      name: "Allure Report",
    });
    config.plugins?.push(p1, p2, p3);

    const allureReport = new AllureReport(config);
    await allureReport.start();

    expect(p1.plugin.start).toBeCalledTimes(1);
    expect(p2.plugin.start).toBeCalledTimes(1);
    expect(p3.plugin.start).toBeCalledTimes(1);

    expect(p1.plugin.start.mock.invocationCallOrder[0]).toBeLessThan(p2.plugin.start.mock.invocationCallOrder[0]);
    expect(p2.plugin.start.mock.invocationCallOrder[0]).toBeLessThan(p3.plugin.start.mock.invocationCallOrder[0]);
  });

  it("allows plugin.start to update reportUrl", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const p2 = createPlugin("p2");
    const config = await resolveConfig({
      name: "Allure Report",
    });

    (p1.plugin.start as Mock).mockImplementation(async (context) => {
      context.reportUrl = "https://remote/report";
    });
    (p2.plugin.info as Mock).mockResolvedValue({
      name: "P2",
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      status: "passed",
      duration: 0,
    });
    config.plugins = [p1, p2];

    const allureReport = new AllureReport(config);
    await allureReport.start();
    await allureReport.done();

    expect(allureReport.reportUrl).toEqual("https://remote/report");
  });

  it("should not call disabled plugins on start()", async () => {
    const p1 = createPlugin("p1");
    const p2 = createPlugin("p2", false);
    const p3 = createPlugin("p3");
    const config = await resolveConfig({
      name: "Allure Report",
    });
    config.plugins?.push(p1, p2, p3);

    const allureReport = new AllureReport(config);
    await allureReport.start();

    expect(p1.plugin.start).toBeCalledTimes(1);
    expect(p2.plugin.start).toBeCalledTimes(0);
    expect(p3.plugin.start).toBeCalledTimes(1);

    expect(p1.plugin.start.mock.invocationCallOrder[0]).toBeLessThan(p3.plugin.start.mock.invocationCallOrder[0]);
  });

  it("should call plugins in specified order on done()", async () => {
    const p1 = createPlugin("p1");
    const p2 = createPlugin("p2");
    const p3 = createPlugin("p3");
    const config = await resolveConfig({
      name: "Allure Report",
    });
    config.plugins?.push(p1, p2, p3);

    const allureReport = new AllureReport(config);
    await allureReport.start();
    await allureReport.done();

    expect(p1.plugin.done).toBeCalledTimes(1);
    expect(p2.plugin.done).toBeCalledTimes(1);
    expect(p3.plugin.done).toBeCalledTimes(1);

    expect(p1.plugin.done.mock.invocationCallOrder[0]).toBeLessThan(p2.plugin.done.mock.invocationCallOrder[0]);
    expect(p2.plugin.done.mock.invocationCallOrder[0]).toBeLessThan(p3.plugin.done.mock.invocationCallOrder[0]);
  });

  it("should not call disabled plugins on done()", async () => {
    const p1 = createPlugin("p1");
    const p2 = createPlugin("p2", false);
    const p3 = createPlugin("p3");
    const config = await resolveConfig({
      name: "Allure Report",
    });
    config.plugins?.push(p1, p2, p3);

    const allureReport = new AllureReport(config);
    await allureReport.start();
    await allureReport.done();

    expect(p1.plugin.done).toBeCalledTimes(1);
    expect(p2.plugin.done).toBeCalledTimes(0);
    expect(p3.plugin.done).toBeCalledTimes(1);

    expect(p1.plugin.done.mock.invocationCallOrder[0]).toBeLessThan(p3.plugin.done.mock.invocationCallOrder[0]);
  });

  it("should upload report files only for plugins with options.publish", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const p2 = createPlugin("p2", true, { publish: false });
    const p3 = createPlugin("p3", true);
    const reportUrl = "https://allure.example/reports/published";
    const config = await resolveConfig({
      name: "Allure Report",
    });

    config.plugins = [p1, p2, p3];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("p1"));
    });
    (p2.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("p2"));
    });
    (p3.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("p3"));
    });
    p1.plugin.info.mockImplementation(async (context) => {
      context.reportUrl = reportUrl;
      return undefined;
    });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.store.visitTestResult(
      { uuid: "published-result", name: "Published test", testId: "published-test", status: "passed" },
      { readerId: "test" },
    );
    await allureReport.done();

    expect(AllureServiceClientMock.prototype.createReport).toBeCalledTimes(1);
    expect(AllureServiceClientMock.prototype.uploadReport).toBeCalledTimes(2);
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "p1",
        files: expect.objectContaining({ "index.html": expect.any(String) }),
      }),
    );
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({
        files: { "test-results.json": expect.any(String) },
      }),
    );
    expect(AllureServiceClientMock.prototype.completeReport).toBeCalledTimes(1);
    expect(AllureServiceClientMock.prototype.completeReport).toHaveBeenCalledWith({
      reportUuid: allureReport.reportUuid,
      historyPoint: expect.objectContaining({ uuid: allureReport.reportUuid, url: reportUrl }),
    });
    const { historyPoint } = (AllureServiceClientMock.prototype.completeReport as Mock).mock.calls[0][0];
    expect(Object.values(historyPoint.testResults)).toEqual([
      expect.objectContaining({ name: "Published test", status: "passed", url: reportUrl }),
    ]);
  });

  it("should read remote history from targetBranch on PR CI while creating report on jobRunBranch", async () => {
    (detect as Mock).mockReturnValue({
      repoName: "allure3",
      jobRunBranch: "feature/pr-branch",
      targetBranch: "main",
    });
    (AllureServiceClientMock.prototype.downloadHistory as Mock).mockResolvedValue([]);

    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("p1"));
    });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    expect(AllureServiceClientMock.prototype.downloadHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "allure3",
        branch: "main",
      }),
    );
    expect(AllureServiceClientMock.prototype.createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "allure3",
        branch: "feature/pr-branch",
      }),
    );
  });

  it("should read remote history from jobRunBranch when targetBranch is absent", async () => {
    (detect as Mock).mockReturnValue({
      repoName: "allure3",
      jobRunBranch: "main",
    });
    (AllureServiceClientMock.prototype.downloadHistory as Mock).mockResolvedValue([]);

    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("p1"));
    });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    expect(AllureServiceClientMock.prototype.downloadHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "allure3",
        branch: "main",
      }),
    );
    expect(AllureServiceClientMock.prototype.createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "allure3",
        branch: "main",
      }),
    );
  });

  it("should skip publish in realtime mode", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({
      name: "Allure Report",
    });

    config.plugins = [p1];

    const allureReport = new AllureReport({
      ...config,
      realTime: true,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    expect(AllureServiceClientMock.prototype.completeReport).toBeCalledTimes(0);
    expect(AllureServiceClientMock.prototype.createReport).toBeCalledTimes(0);
    expect(AllureServiceClientMock.prototype.uploadReport).toBeCalledTimes(0);
  });

  it("should still write summary files in realtime mode", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-realtime-summary-"));
    const p1 = createPlugin("p1", true, { publish: true });
    const p2 = createPlugin("p2", true, { publish: true });
    const config = await resolveConfig({
      name: "Allure Report",
      output,
    });
    const summary = {
      name: "Plugin summary",
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      status: "passed" as const,
      duration: 0,
    };

    config.plugins = [p1, p2];
    (p1.plugin.info as Mock).mockResolvedValue(summary);
    (p2.plugin.info as Mock).mockResolvedValue(summary);

    const allureReport = new AllureReport({
      ...config,
      realTime: true,
    });

    await allureReport.start();
    await allureReport.done();

    const p1Summary = JSON.parse(await readFile(join(output, "p1", "summary.json"), "utf8"));

    expect(p1Summary.name).toEqual("Plugin summary");
  });

  it("should upload plugin report files via uploadReport", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
      await context.reportFiles.addFile("widgets/summary.json", Buffer.from("widget"));
      await context.reportFiles.addFile("app.js", Buffer.from("asset"));
    });
    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledTimes(2);
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "p1",
        files: expect.objectContaining({
          "index.html": expect.any(String),
          "widgets/summary.json": expect.any(String),
          "app.js": expect.any(String),
        }),
      }),
    );
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({ files: { "test-results.json": expect.any(String) } }),
    );
  });

  it("should keep quality gate results local and omit them from remote root uploads", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-quality-gate-local-only-"));
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({
      name: "Allure Report",
      output,
      qualityGate: {
        rules: [],
      },
    });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    allureReport.realtimeDispatcher.sendQualityGateResults([
      {
        status: "failed",
        key: "maxFailures",
        source: { type: "rule" },
        details: {
          expected: 0,
          actual: 1,
          message: "Failed tests exceed threshold",
          testResults: [],
        },
      },
    ]);
    await allureReport.done();

    const qualityGateResults = JSON.parse(await readFile(join(output, "quality-gate.json"), "utf8"));
    const uploadedRootFiles = (AllureServiceClientMock.prototype.uploadReport as Mock).mock.calls
      .map(([options]) => options as { pluginId?: string; files: Record<string, string> })
      .filter(({ pluginId }) => pluginId === undefined)
      .map(({ files }) => files);

    expect(qualityGateResults).toEqual([
      {
        status: "failed",
        key: "maxFailures",
        source: { type: "rule" },
        details: {
          expected: 0,
          actual: 1,
          message: "Failed tests exceed threshold",
          testResults: [],
        },
      },
    ]);
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({
        files: { "test-results.json": expect.any(String) },
      }),
    );
    expect(uploadedRootFiles).toEqual([{ "test-results.json": expect.any(String) }]);
  });

  it("should keep the local artifacts manifest out of remote report uploads", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-artifacts-manifest-upload-"));
    const output = join(cwd, "report");
    const attachment = join(cwd, "workflow.log");
    const p1 = createPlugin("p1", true, { publish: true });

    await writeFile(attachment, "workflow");
    process.chdir(cwd);

    const config = await resolveConfig({ name: "Allure Report", output, globalAttachments: ["*.log"] });

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([{ name: "workflow.log", path: "workflow.log" }]);
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalled();
    for (const [params] of (AllureServiceClientMock.prototype.uploadReport as Mock).mock.calls) {
      expect(params.files).not.toHaveProperty(ARTIFACTS_MANIFEST_FILENAME);
    }
  });

  it("should not write an empty local artifacts manifest", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-empty-artifacts-manifest-"));
    const p1 = createPlugin("p1");
    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
      },
      { plugins: {} },
    );

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.done();

    await expect(readFile(join(output, ARTIFACTS_MANIFEST_FILENAME), "utf8")).rejects.toThrow();
  });

  const verifyUploadOptionsForwarding = async (uploadConcurrency?: number) => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });
    const fileCount = 5;

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      for (let index = 0; index < fileCount; index++) {
        await context.reportFiles.addFile(`data/file-${index}.json`, Buffer.from(`file-${index}`));
      }
    });
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockResolvedValue({ hrefs: {} });

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(uploadConcurrency === undefined ? {} : { uploadConcurrency }),
    });

    await allureReport.start();
    await allureReport.done();

    expect(AllureServiceClientMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadConcurrency,
      }),
    );
    expect(AllureServiceClientMock.prototype.completeReport).toHaveBeenCalledTimes(1);
  };

  it("should forward configured uploadConcurrency to service client", async () => {
    await verifyUploadOptionsForwarding(75);
  });

  it("should forward optional uploadConcurrency to service client", async () => {
    await verifyUploadOptionsForwarding();
  });

  it("keeps the service inactive for a guarded missing token without using ALLURE_TOKEN", async () => {
    vi.stubEnv("ALLURE_MISSING_SERVICE_TOKEN", undefined);
    vi.stubEnv("ALLURE_TOKEN", validAccessToken);
    const config = await resolveConfig(
      {
        allureService: {
          accessToken: "${{ has(env.ALLURE_MISSING_SERVICE_TOKEN) ? env.ALLURE_MISSING_SERVICE_TOKEN : '' }}",
        },
      },
      { plugins: {} },
    );

    new AllureReport(config);

    expect(config.allureService).toEqual({
      accessToken: "",
      private: undefined,
      uploadMaxAttempts: undefined,
      uploadMaxSimultaneousFailures: undefined,
    });
    expect(AllureServiceClientMock).not.toHaveBeenCalled();
    expect(AllureTestOpsClientMock).not.toHaveBeenCalled();
  });

  it("should forward optional uploadConcurrency to TestOps client", async () => {
    const config = await resolveConfig({
      allureService: {
        accessToken: "ato1.token",
      },
    });

    new AllureReport(config);

    expect(AllureTestOpsClientMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadConcurrency: undefined,
      }),
    );
  });

  it("should normalize invalid uploadConcurrency for each client", async () => {
    const storageConfig = await resolveConfig({
      allureService: {
        accessToken: validAccessToken,
      },
    });
    const testOpsConfig = await resolveConfig({
      allureService: {
        accessToken: "ato1.token",
      },
    });

    new AllureReport({
      ...storageConfig,
      allureService: {
        ...storageConfig.allureService!,
        uploadConcurrency: -1,
      },
    });
    new AllureReport({
      ...testOpsConfig,
      allureService: {
        ...testOpsConfig.allureService!,
        uploadConcurrency: Number.POSITIVE_INFINITY,
      },
    });

    expect(AllureServiceClientMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadConcurrency: undefined,
      }),
    );
    expect(AllureTestOpsClientMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadConcurrency: undefined,
      }),
    );
  });

  it("should forward configured uploadConcurrency to TestOps client", async () => {
    const config = await resolveConfig({
      allureService: {
        accessToken: "ato1.token",
        uploadConcurrency: 250,
      },
    });

    new AllureReport(config);

    expect(AllureTestOpsClientMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadConcurrency: 250,
      }),
    );
  });

  it("should write published plugin links to summary files", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-publish-summary-"));
    const p1 = createPlugin("p1", true, { publish: true });
    const p2 = createPlugin("p2");
    const config = await resolveConfig({ name: "Allure Report", output });
    const summary = {
      name: "Plugin summary",
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      status: "passed" as const,
      duration: 0,
    };

    const ci = {
      repoName: "allure3",
      jobRunBranch: "main",
      commitSha: "1234567890abcdef",
      commitUrl: "https://github.com/org/repo/commit/1234567890abcdef",
      jobRunUrl: "https://ci.example.com/run/42",
      jobRunName: "Publish report #42",
      pipelineRunName: "All tests",
      pipelineRunUrl: "https://ci.example.com/pipelines/42",
    };
    (detect as Mock).mockReturnValue(ci);
    config.plugins = [p1, p2];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });
    (p1.plugin.info as Mock).mockResolvedValue(summary);
    (p2.plugin.info as Mock).mockResolvedValue(summary);
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockImplementation(
      ({ pluginId, files }: { pluginId?: string; files: Record<string, string> }) => ({
        indexHref: pluginId === "p1" && files["index.html"] ? "https://example.org/p1/index.html" : undefined,
        hrefs: {},
      }),
    );

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    await allureReport.start();
    await allureReport.done();

    const p1Summary = JSON.parse(await readFile(join(output, "p1", "summary.json"), "utf8"));

    const p2Summary = JSON.parse(await readFile(join(output, "p2", "summary.json"), "utf8"));
    const savedContext = {
      commitSha: ci.commitSha,
      commitHref: ci.commitUrl,
      jobHref: ci.jobRunUrl,
      ciRunName: ci.pipelineRunName,
      ciRunHref: ci.pipelineRunUrl,
    };

    expect(p1Summary.remoteHref).toEqual("https://example.org/p1/index.html");
    expect(p1Summary).toMatchObject(savedContext);
    expect(p2Summary).toMatchObject(savedContext);
    expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
      expect.objectContaining({ pluginId: "p1", files: { "summary.json": expect.any(String) } }),
    );
  });

  it("should restore summaries when remote publish fails after links were resolved", async () => {
    const output = await mkdtemp(join(tmpdir(), "allure3-publish-failed-summary-"));
    const p1 = createPlugin("p1", true, { publish: true });
    const p2 = createPlugin("p2");
    const config = await resolveConfig({ name: "Allure Report", output });
    const summary = {
      name: "Plugin summary",
      stats: { total: 0, passed: 0, failed: 0, broken: 0, skipped: 0, unknown: 0 },
      status: "passed" as const,
      duration: 0,
    };

    config.plugins = [p1, p2];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });
    (p1.plugin.info as Mock).mockResolvedValue(summary);
    (p2.plugin.info as Mock).mockResolvedValue(summary);
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockImplementation(
      ({ files }: { files: Record<string, string> }) => {
        if (files["summary.json"]) {
          throw new Error("summary upload failed");
        }

        return {
          indexHref: files["index.html"] ? "https://example.org/p1/index.html" : undefined,
          hrefs: {},
        };
      },
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    try {
      await allureReport.start();
      await allureReport.done();

      const p1Summary = JSON.parse(await readFile(join(output, "p1", "summary.json"), "utf8"));

      expect(p1Summary.remoteHref).toBeUndefined();
      expect(AllureServiceClientMock.prototype.deleteReport).toHaveBeenCalledWith({
        reportUuid: allureReport.reportUuid,
      });
      expect(AllureServiceClientMock.prototype.completeReport).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("should log known publish errors as readable messages", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const publishError = new KnownError(
      "Allure service request failed: POST /api/test-report/report-uuid/upload responded with 401 Unauthorized: API token is expired",
      401,
    );

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockRejectedValue(publishError);

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig(),
    });

    try {
      await allureReport.start();
      await allureReport.done();
      expect(consoleError).toHaveBeenCalledWith('Plugin "p1" upload has failed, the plugin won\'t be published');
      expect(consoleError).toHaveBeenCalledWith(publishError.message);
      expect(consoleError).not.toHaveBeenCalledWith(publishError);
      expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledTimes(1);
      expect(AllureServiceClientMock.prototype.deleteReport).toHaveBeenCalledWith({
        reportUuid: allureReport.reportUuid,
      });
      expect(AllureServiceClientMock.prototype.completeReport).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("should pass configured uploadMaxAttempts to service client", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockRejectedValue(new Error("upload failed"));

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig({ uploadMaxAttempts: 2 }),
    });

    try {
      await allureReport.start();
      await allureReport.done();

      expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledTimes(1);
      expect(AllureServiceClientMock).toHaveBeenCalledWith(
        expect.objectContaining({
          uploadMaxAttempts: 2,
        }),
      );
      expect(AllureServiceClientMock.prototype.deleteReport).toHaveBeenCalledWith({
        reportUuid: allureReport.reportUuid,
      });
      expect(AllureServiceClientMock.prototype.completeReport).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("should pass uploadMaxSimultaneousFailures=0 to service client", async () => {
    const p1 = createPlugin("p1", true, { publish: true });
    const config = await resolveConfig({ name: "Allure Report" });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
      await context.reportFiles.addFile("widgets/summary.json", Buffer.from("summary"));
    });
    (AllureServiceClientMock.prototype.uploadReport as Mock).mockRejectedValue(new Error("upload failed"));

    const allureReport = new AllureReport({
      ...config,
      allureService: allureServiceConfig({
        uploadConcurrency: 1,
        uploadMaxAttempts: 10,
        uploadMaxSimultaneousFailures: 0,
      }),
    });

    try {
      await allureReport.start();
      await allureReport.done();

      expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledTimes(1);
      expect(AllureServiceClientMock.prototype.uploadReport).toHaveBeenCalledWith(
        expect.objectContaining({
          files: expect.objectContaining({ "index.html": expect.any(String) }),
        }),
      );
      expect(AllureServiceClientMock).toHaveBeenCalledWith(
        expect.objectContaining({
          uploadConcurrency: 1,
          uploadMaxAttempts: 10,
          uploadMaxSimultaneousFailures: 0,
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("should resolve configured environment ids to display names for quality gate results", async () => {
    const mockRule: QualityGateRule<number> = {
      rule: "mockRule",
      message: ({ actual, expected }) => `Mock rule failed with ${actual} vs ${expected}`,
      validate: vi.fn().mockResolvedValue({
        success: false,
        actual: 5,
        expected: 3,
        testResults: [],
      }),
    };
    const config = await resolveConfig({
      name: "Allure Report",
      environment: "qa",
      environments: {
        qa: {
          name: "QA",
          matcher: () => true,
        },
      },
      qualityGate: {
        rules: [{ mockRule: 3 }],
        use: [mockRule],
      },
    });

    const allureReport = new AllureReport(config);
    const { results } = await allureReport.validate({
      trs: [
        {
          id: "1",
          name: "Test 1",
          status: "failed",
        } as TestResult,
      ],
      environment: config.environment,
    });

    expect(results).toEqual([
      expect.objectContaining({
        environment: "QA",
      }),
    ]);
    expect(mockRule.validate).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: "QA",
      }),
    );
  });

  it("should attach global attachments matched by glob patterns from working directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-global-attachments-"));
    const first = join(cwd, "global.log");
    const second = join(cwd, "artifacts", "nested.txt");

    await writeFile(first, "first");
    await mkdir(join(cwd, "artifacts"), { recursive: true });
    await writeFile(second, "second");

    process.chdir(cwd);

    const config = await resolveConfig({
      name: "Allure Report",
      globalAttachments: ["*.log", "artifacts/**/*.txt"],
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();

    const attachments = await allureReport.store.allGlobalAttachments();
    const names = attachments.map((a) => (a as unknown as Attachment).name).sort();

    expect(names).toEqual(["global.log", "nested.txt"]);
  });

  it("should deduplicate global attachments matched by multiple glob patterns", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-global-attachments-dedup-"));
    const file = join(cwd, "duplicated.log");

    await writeFile(file, "dup");

    process.chdir(cwd);

    const config = await resolveConfig({
      name: "Allure Report",
      globalAttachments: ["*.log", "**/*.log", "duplicated.log"],
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();

    const attachments = await allureReport.store.allGlobalAttachments();

    expect(attachments).toHaveLength(1);
    expect((attachments[0] as unknown as Attachment)?.name).toBe("duplicated.log");
  });

  it("should attach absolute global attachments outside working directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-global-attachments-cwd-"));
    const outsideDir = await mkdtemp(join(tmpdir(), "allure3-global-attachments-outside-"));
    const insideFile = join(cwd, "inside.log");
    const outsideFile = join(outsideDir, "outside.log");

    await writeFile(insideFile, "inside");
    await writeFile(outsideFile, "outside");

    process.chdir(cwd);

    const config = await resolveConfig({
      name: "Allure Report",
      globalAttachments: [outsideFile, "*.log"],
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();

    const attachments = await allureReport.store.allGlobalAttachments();
    const names = attachments.map((a) => (a as unknown as Attachment).name).sort();

    expect(names).toEqual(["inside.log", "outside.log"]);
  });

  it("should attach explicitly configured files outside working directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-global-attachments-sensitive-cwd-"));
    const outsideRoot = await mkdtemp(join(tmpdir(), "allure3-global-attachments-sensitive-outside-"));
    const insideFile = join(cwd, "artifacts", "safe.txt");
    const sensitiveFile = join(outsideRoot, "secrets", "token.txt");

    await mkdir(join(cwd, "artifacts"), { recursive: true });
    await mkdir(join(outsideRoot, "secrets"), { recursive: true });
    await writeFile(insideFile, "safe");
    await writeFile(sensitiveFile, "super-secret");

    process.chdir(cwd);

    const config = await resolveConfig({
      name: "Allure Report",
      globalAttachments: ["**/*.txt", sensitiveFile],
    });

    const allureReport = new AllureReport(config);

    await allureReport.start();

    const attachments = await allureReport.store.allGlobalAttachments();
    const names = attachments.map((a) => (a as unknown as Attachment).name).sort();

    expect(names).toEqual(["safe.txt", "token.txt"]);
  });

  it("should write global attachments to the local artifacts manifest", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-global-attachments-manifest-"));
    const outsideRoot = await mkdtemp(join(tmpdir(), "allure3-global-attachments-manifest-outside-"));
    const output = join(cwd, "report");
    const first = join(cwd, "global.log");
    const second = join(cwd, "artifacts", "nested.txt");
    const outsideFile = join(outsideRoot, "outside.log");
    const globalAttachments = ["*.log", "**/*.log", "artifacts/**/*.txt", outsideFile];

    await writeFile(first, "first");
    await mkdir(join(cwd, "artifacts"), { recursive: true });
    await writeFile(second, "second");
    await writeFile(outsideFile, "outside");

    process.chdir(cwd);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
        globalAttachments,
      },
      { cwd, plugins: {} },
    );
    const allureReport = new AllureReport(config);

    await allureReport.start();
    await allureReport.done();

    const manifest = await readArtifactsManifest(output);

    expect(manifest.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      {
        name: "outside.log",
        path: manifestPath(cwd, outsideFile),
      },
      {
        name: "nested.txt",
        path: "artifacts/nested.txt",
      },
      {
        name: "global.log",
        path: "global.log",
      },
    ]);
  });

  it("should not fail when the local artifacts manifest cannot be written", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "allure3-artifacts-manifest-write-failure-"));
    const output = join(cwd, "report");
    const attachment = join(cwd, "workflow.log");
    const p1 = createPlugin("p1");
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await writeFile(attachment, "workflow");
    process.chdir(cwd);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
        globalAttachments: ["*.log"],
      },
      { plugins: {} },
    );

    config.plugins = [p1];
    (p1.plugin.done as Mock).mockImplementation(async (context) => {
      await mkdir(join(output, ARTIFACTS_MANIFEST_FILENAME), { recursive: true });
      await context.reportFiles.addFile("index.html", Buffer.from("index"));
    });

    const allureReport = new AllureReport(config);

    try {
      await allureReport.start();
      await expect(allureReport.done()).resolves.toEqual({ failed: false });
      expect(consoleErrorSpy).toHaveBeenCalledWith("Failed to write Allure artifacts manifest", expect.any(Error));
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("should coalesce realtime updates without dropping events", { timeout: 10000 }, async () => {
    const p1 = createPlugin("p1");
    const config = await resolveConfig({
      name: "Allure Report",
    });

    const blockUpdate = createSignal();
    const firstUpdateStarted = createSignal();
    const secondUpdateStarted = createSignal();
    config.plugins?.push(p1);

    const allureReport = new AllureReport({
      ...config,
      realTime: true,
    });

    await allureReport.start();

    (p1.plugin.update as Mock)
      .mockReset()
      .mockImplementationOnce(async () => {
        firstUpdateStarted.resolve();
        await blockUpdate.promise;
      })
      .mockImplementationOnce(async () => {
        secondUpdateStarted.resolve();
      })
      .mockResolvedValue(undefined);

    allureReport.realtimeDispatcher.sendTestResult("tr-1");
    await firstUpdateStarted.promise;

    expect(p1.plugin.update).toBeCalledTimes(1);

    allureReport.realtimeDispatcher.sendTestResult("tr-2");
    allureReport.realtimeDispatcher.sendTestResult("tr-3");
    await setTimeout(150);

    expect(p1.plugin.update).toBeCalledTimes(1);

    blockUpdate.resolve();
    await secondUpdateStarted.promise;

    expect(p1.plugin.update).toBeCalledTimes(2);
    await allureReport.done();
  });

  it("should shutdown cleanly when no realtime events occurred after start", async () => {
    const p1 = createPlugin("p1");
    const config = await resolveConfig({
      name: "Allure Report",
    });

    config.plugins?.push(p1);

    const allureReport = new AllureReport({
      ...config,
      realTime: true,
    });

    await allureReport.start();
    await allureReport.done();

    expect(p1.plugin.update).toBeCalledTimes(1);
    expect(p1.plugin.done).toBeCalledTimes(1);
  });

  it(
    "should not schedule extra updates for realtime events before scheduled update starts",
    { timeout: 10000 },
    async () => {
      const p1 = createPlugin("p1");
      const config = await resolveConfig({
        name: "Allure Report",
      });

      config.plugins?.push(p1);

      const allureReport = new AllureReport({
        ...config,
        realTime: true,
      });

      await allureReport.start();

      (p1.plugin.update as Mock).mockReset().mockResolvedValue(undefined);

      allureReport.realtimeDispatcher.sendTestResult("tr-1");
      allureReport.realtimeDispatcher.sendTestFixtureResult("tfr-1");
      allureReport.realtimeDispatcher.sendAttachmentFile("af-1");

      await allureReport.done();

      expect(p1.plugin.update).toBeCalledTimes(1);
    },
  );

  it("should wait for active realtime update before plugin done", { timeout: 10000 }, async () => {
    const p1 = createPlugin("p1");
    const config = await resolveConfig({
      name: "Allure Report",
    });

    config.plugins?.push(p1);

    const allureReport = new AllureReport({
      ...config,
      realTime: true,
    });

    await allureReport.start();

    const blockUpdate = createSignal();
    const updateStarted = createSignal();
    let doneResolved = false;

    (p1.plugin.update as Mock)
      .mockReset()
      .mockImplementationOnce(async () => {
        updateStarted.resolve();
        await blockUpdate.promise;
      })
      .mockResolvedValue(undefined);
    (p1.plugin.done as Mock).mockReset().mockResolvedValue(undefined);

    allureReport.realtimeDispatcher.sendTestResult("tr-1");
    await updateStarted.promise;

    expect(p1.plugin.update).toBeCalledTimes(1);

    const donePromise = allureReport.done().then(() => {
      doneResolved = true;
    });
    await setTimeout(100);

    expect(doneResolved).toBe(false);
    expect(p1.plugin.done).not.toBeCalled();

    blockUpdate.resolve();
    await donePromise;

    expect(p1.plugin.done).toBeCalledTimes(1);
    expect((p1.plugin.update as Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (p1.plugin.done as Mock).mock.invocationCallOrder[0],
    );
  });

  it(
    "should finish plugin done when active realtime plugin update fails during shutdown",
    { timeout: 10000 },
    async () => {
      const p1 = createPlugin("p1");
      const config = await resolveConfig({
        name: "Allure Report",
      });
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const updateError = new Error("update failed");
      const releaseUpdate = createSignal();
      const updateStarted = createSignal();

      config.plugins?.push(p1);

      const allureReport = new AllureReport({
        ...config,
        realTime: true,
      });

      await allureReport.start();

      (p1.plugin.update as Mock).mockReset().mockImplementationOnce(async () => {
        updateStarted.resolve();
        await releaseUpdate.promise;
        throw updateError;
      });
      (p1.plugin.done as Mock).mockReset().mockResolvedValue(undefined);

      allureReport.realtimeDispatcher.sendTestResult("tr-1");
      await updateStarted.promise;

      const donePromise = allureReport.done();
      await setTimeout(100);

      expect(p1.plugin.done).not.toBeCalled();

      releaseUpdate.resolve();
      await donePromise;

      const pluginErrorCalls = consoleError.mock.calls.filter(([message]) => message === "plugin p1 error");

      expect(pluginErrorCalls).toHaveLength(1);
      expect(pluginErrorCalls[0][1]).toBe(updateError);
      expect(p1.plugin.done).toBeCalledTimes(1);

      consoleError.mockRestore();
    },
  );
});
