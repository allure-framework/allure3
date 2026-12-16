import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { GlobalAttachmentLink, TestResult } from "@allurereport/core-api";
import type { AllureStore, PluginContext, ReportFiles, ResultFile } from "@allurereport/plugin-api";
import { readReportStaticAssets } from "@allurereport/plugin-api/static-assets";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Allure2Plugin } from "../src/plugin.js";

beforeEach(async () => {
  await epic("coverage");
  await feature("plugin-allure2");
  await story("index");
  await label("coverage", "plugin-allure2");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const presentAttachment: GlobalAttachmentLink = {
  id: "global-log",
  name: "run.log",
  originalFileName: "run.log",
  ext: ".txt",
  used: true,
  missed: false,
  contentType: "text/plain",
  contentLength: 10,
};

const missingAttachment: GlobalAttachmentLink = {
  id: "missing-log",
  name: "missing.log",
  originalFileName: "missing.log",
  ext: ".txt",
  used: true,
  missed: false,
  contentType: "text/plain",
  contentLength: 7,
};

const attachmentFile = {
  asBuffer: vi.fn().mockResolvedValue(Buffer.from("global log")),
  writeTo: vi.fn(),
  getOriginalFileName: vi.fn().mockReturnValue("run.log"),
  getExtension: vi.fn().mockReturnValue(".txt"),
  getContentType: vi.fn().mockReturnValue("text/plain"),
  getContentLength: vi.fn().mockReturnValue(10),
} as unknown as ResultFile;

const createTestResult = (overrides: Partial<TestResult> = {}): TestResult =>
  ({
    id: "test-result",
    name: "test",
    status: "passed",
    parametersHash: "parameters-hash",
    flaky: false,
    muted: false,
    known: false,
    isRetry: false,
    labels: [],
    parameters: [],
    links: [],
    steps: [],
    sourceMetadata: {
      readerId: "test",
      metadata: {},
    },
    ...overrides,
  }) as TestResult;

const createStore = (overrides: Partial<AllureStore> = {}): AllureStore =>
  ({
    allAttachments: vi.fn().mockResolvedValue([presentAttachment, missingAttachment]),
    attachmentContentById: vi.fn(async (id: string) => (id === presentAttachment.id ? attachmentFile : undefined)),
    allGlobalErrors: vi.fn().mockResolvedValue([
      {
        message: "Global setup failed",
        trace: "Error: Global setup failed",
        actual: "failed",
        expected: "passed",
      },
    ]),
    allGlobalAttachments: vi.fn().mockResolvedValue([presentAttachment, missingAttachment]),
    globalExitCode: vi.fn().mockResolvedValue(undefined),
    metadataByKey: vi.fn().mockResolvedValue(undefined),
    allTestResults: vi.fn().mockResolvedValue([]),
    relatedByTestResultIds: vi.fn().mockResolvedValue({
      attachmentsByTrId: new Map(),
      fixturesByTrId: new Map(),
      historyByTrId: new Map(),
      retriesByTrId: new Map(),
    }),
    allHistoryDataPoints: vi.fn().mockResolvedValue([]),
    ...overrides,
  }) as unknown as AllureStore;

const createContext = () => {
  const files = new Map<string, Buffer>();
  const reportFiles: ReportFiles = {
    addFile: vi.fn(async (path: string, data: Buffer) => {
      files.set(path, data);
      return path;
    }),
  };
  const context = {
    id: "allure2",
    publish: true,
    allureVersion: "3.16.0",
    reportUuid: "report-uuid",
    reportName: "Allure 2 Report",
    reportFiles,
    output: "out",
  } as PluginContext;

  return { context, files };
};

const reportStaticArchive = join(dirname(fileURLToPath(import.meta.url)), "../dist/static/report.tar");

describe("Allure2Plugin", () => {
  it("groups a test and its fixture together when host and thread come from default labels", async () => {
    const { context, files } = createContext();
    const test = createTestResult({
      labels: [
        { name: "host", value: "ci-host" },
        { name: "thread", value: "worker" },
      ],
      start: 10,
      stop: 20,
    });
    const setup = {
      id: "setup",
      type: "before",
      name: "prepare",
      status: "passed",
      start: 8,
      stop: 10,
      testResultIds: [test.id],
      steps: [],
      sourceMetadata: test.sourceMetadata,
    };
    const store = createStore({
      allTestResults: vi.fn().mockResolvedValue([test]),
      relatedByTestResultIds: vi.fn().mockResolvedValue({
        fixturesByTrId: new Map([[test.id, [setup]]]),
        retriesByTrId: new Map(),
        historyByTrId: new Map(),
      }),
    });

    await new Allure2Plugin().done(context, store);

    const timeline = JSON.parse(files.get("data/timeline.json")!.toString());

    expect(timeline.children).toMatchObject([
      { name: "ci-host", children: [{ name: "worker", children: [{ uid: "fixture/setup" }, { uid: test.id }] }] },
    ]);
  });

  it("ships all-base feature metadata for the production UI", async () => {
    const assets = await readReportStaticAssets(reportStaticArchive);

    expect(assets.featureAssets).toEqual({
      version: 1,
      initial: Object.values(assets.manifest).sort(),
      base: [...assets.files.keys()].sort(),
      features: {},
    });
    expect(assets.files.has("feature-assets.json")).toBe(false);
  });

  it("should generate the Allure 2.46 UI and run-level data", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en" });

    await plugin.done(context, createStore());

    const mainAsset = [...files.keys()].find((name) => /^assets\/index-[\w-]+\.js$/u.test(name));

    const assets = await readReportStaticAssets(reportStaticArchive);
    for (const [file, content] of assets.files) {
      expect(files.get(file)?.equals(content), `Static asset ${file} matches the archive`).toBe(true);
    }
    expect(files.has("feature-assets.json")).toBe(false);
    expect(mainAsset).toBeDefined();
    expect(files.get(mainAsset!)?.toString()).toContain("data:image/x-icon;base64,");
    expect(files.get("data/attachments/global-log.txt")?.toString()).toBe("global log");

    const index = files.get("index.html")?.toString();
    expect(index).toContain('<meta name="allure-report-uuid" content="report-uuid">');
    expect(index).toContain(`src="${mainAsset}"`);
    expect(index).not.toContain("favicon.ico");
    expect(index).not.toContain("window.allureReportData");
    expect(index).not.toContain("feature-assets.json");

    const globals = JSON.parse(files.get("widgets/globals.json")!.toString());
    expect(globals).toEqual({
      errors: [
        {
          message: "Global setup failed",
          trace: "Error: Global setup failed",
          actual: "failed",
          expected: "passed",
        },
      ],
      attachments: [
        {
          uid: "global-log",
          name: "run.log",
          source: "global-log.txt",
          type: "text/plain",
          size: 10,
        },
      ],
    });
    expect(globals).not.toHaveProperty("exitCode");
  });

  it("should include exitCode in widgets/globals.json when the store has one", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en" });
    const exitCode = { original: 1, actual: 1 };

    await plugin.done(
      context,
      createStore({
        globalExitCode: vi.fn().mockResolvedValue(exitCode),
      }),
    );

    const globals = JSON.parse(files.get("widgets/globals.json")!.toString());
    expect(globals.exitCode).toEqual(exitCode);
  });

  it("should omit exitCode from widgets/globals.json when the store has none", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en" });

    await plugin.done(
      context,
      createStore({
        allGlobalErrors: vi.fn().mockResolvedValue([]),
        allGlobalAttachments: vi.fn().mockResolvedValue([]),
        allAttachments: vi.fn().mockResolvedValue([]),
      }),
    );

    const globals = JSON.parse(files.get("widgets/globals.json")!.toString());
    expect(globals).toEqual({
      errors: [],
      attachments: [],
    });
  });

  it("should embed the latest UI and report data in single-file mode", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en", singleFile: true });

    await plugin.done(context, createStore());

    expect([...files.keys()]).toEqual(["index.html"]);

    const index = files.get("index.html")!.toString();
    const assets = await readReportStaticAssets(reportStaticArchive);
    const embeddedJs = index.match(/src="data:text\/javascript;base64,([^"\s]+)"/)![1];
    expect(Buffer.from(embeddedJs, "base64").equals(assets.files.get(assets.manifest["main.js"])!)).toBe(true);
    expect(index).toContain("window.reportData = window.reportData || {};");
    expect(index).toContain('d("widgets/globals.json"');
    expect(index).not.toContain("window.allureReportData");
    expect(index).not.toContain("feature-assets.json");
  });

  it("should assemble single-file report data from separate buffers", async () => {
    const concatSpy = vi.spyOn(Buffer, "concat");
    const { context } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en", singleFile: true });

    await plugin.done(context, createStore());

    const reportDataChunks = concatSpy.mock.calls.find(([chunks]) =>
      chunks.some((chunk) => Buffer.from(chunk).includes("window.reportDataReady = false;")),
    )?.[0];

    expect(reportDataChunks).toBeDefined();
    expect(reportDataChunks!.length).toBeGreaterThan(3);
    expect(reportDataChunks!.every((chunk) => Buffer.isBuffer(chunk))).toBe(true);
  });

  it("should prefer legacy history stored by canonical retry hash", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en" });
    const testResult = createTestResult({
      retryHash: "retry-hash",
      sourceMetadata: {
        readerId: "test",
        metadata: {},
        legacyHistoryId: "legacy-history-id",
      },
    });
    const metadataByKey = vi.fn(async (key: string) =>
      key === "allure2_history"
        ? {
            "retry-hash": {
              statistic: { failed: 1, total: 1 },
              items: [{ uid: "canonical", status: "failed", time: { duration: 10 } }],
            },
            "legacy-history-id": {
              statistic: { broken: 1, total: 1 },
              items: [{ uid: "legacy", status: "broken", time: { duration: 20 } }],
            },
          }
        : undefined,
    ) as unknown as AllureStore["metadataByKey"];
    const store = createStore({
      metadataByKey,
      allTestResults: vi.fn().mockResolvedValue([testResult]),
    });

    await plugin.done(context, store);

    const generatedTestResult = JSON.parse(files.get(`data/test-cases/${testResult.id}.json`)!.toString());

    expect(generatedTestResult.retryHash).toBe("retry-hash");
    expect(generatedTestResult).not.toHaveProperty("historyId");
    expect(generatedTestResult.extra.history.items).toEqual([
      {
        uid: "canonical",
        status: "failed",
        time: { duration: 10 },
      },
    ]);
  });

  it("should ignore legacy source history IDs", async () => {
    const { context, files } = createContext();
    const plugin = new Allure2Plugin({ reportLanguage: "en" });
    const testResult = createTestResult({
      retryHash: "retry-hash",
      sourceMetadata: {
        readerId: "test",
        metadata: {},
        legacyHistoryId: "legacy-history-id",
      },
    });
    const metadataByKey = vi.fn(async (key: string) =>
      key === "allure2_history"
        ? {
            "legacy-history-id": {
              statistic: { failed: 1, total: 1 },
              items: [{ uid: "previous", status: "failed", time: { duration: 10 } }],
            },
          }
        : undefined,
    ) as unknown as AllureStore["metadataByKey"];
    const store = createStore({
      metadataByKey,
      allTestResults: vi.fn().mockResolvedValue([testResult]),
    });

    await plugin.done(context, store);

    const generatedTestResult = JSON.parse(files.get(`data/test-cases/${testResult.id}.json`)!.toString());

    expect(generatedTestResult.extra.history.items).toEqual([]);
  });
});
