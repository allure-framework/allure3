import console from "node:console";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AllureStore, Plugin, PluginContext } from "@allurereport/plugin-api";
import AwesomePlugin from "@allurereport/plugin-awesome";
import { BufferResultFile } from "@allurereport/reader-api";
import { epic, feature, label, step, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { FullConfig, PluginInstance } from "../src/api.js";
import { resolveConfig } from "../src/config.js";
import { AllureReport } from "../src/report.js";
import { AllureServiceClientMock, AllureTestOpsClientMock } from "./utils.js";

vi.mock("@allurereport/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@allurereport/service")>()),
  AllureServiceClient: (await import("./utils.js")).AllureServiceClientMock,
  AllureTestOpsClient: (await import("./utils.js")).AllureTestOpsClientMock,
}));
vi.mock("@allurereport/ci", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@allurereport/ci")>()),
  detect: () => ({ repoName: "allure3", jobRunBranch: "main" }),
}));

const REPORT_URL = "https://storage.example";

type UploadRequest = { reportUuid: string; pluginId?: string; files: Record<string, string> };

/** Keeps what a person who opens the report link would see. */
class StorageState {
  status: "absent" | "draft" | "completed" | "deleted" = "absent";
  readonly files = new Map<string, string>();
  uploads: string[] = [];

  readonly create = async () => {
    this.status = "draft";
    return new URL(REPORT_URL);
  };

  readonly upload = async ({ reportUuid, pluginId, files }: UploadRequest) => {
    if (this.status !== "draft") {
      throw new Error("report not found");
    }

    for (const [name, path] of Object.entries(files)) {
      const remotePath = pluginId ? `${pluginId}/${name}` : name;
      this.files.set(remotePath, await readFile(path, "utf8"));
      this.uploads.push(remotePath);
    }
    return {
      indexHref: files["index.html"] ? `${REPORT_URL}/${reportUuid}/${pluginId}/index.html` : undefined,
      hrefs: {},
    };
  };

  readonly complete = async () => {
    this.status = "completed";
  };

  readonly delete = async () => {
    this.status = "deleted";
    this.files.clear();
  };
}

const tempDirs: string[] = [];
let storage: StorageState;
let output: string;

const renderResults = async (context: PluginContext, store: AllureStore) => {
  const results = await store.allTestResults();

  await context.reportFiles.addFile("index.html", Buffer.from("page"));
  await context.reportFiles.addFile("widgets/total.json", Buffer.from(String(results.length)));
  for (const { name } of results) {
    await context.reportFiles.addFile(`data/${name}.json`, Buffer.from(name));
  }
};

const resultsPlugin = (id: string, overrides: Partial<Plugin> = {}, options: PluginInstance["options"] = {}) => ({
  id,
  enabled: true,
  options: { publish: true, ...options },
  plugin: { update: renderResults, done: renderResults, ...overrides } satisfies Plugin,
});

const createReport = async (plugins: PluginInstance[], overrides: Partial<FullConfig> = {}) => {
  const config = await resolveConfig({ name: "Live", output, allureService: { accessToken: "ars1.test", live: true } });

  return new AllureReport({ ...config, plugins, livePublish: { interval: 10 }, ...overrides });
};

const addResult = (report: AllureReport, name: string) =>
  report.store.visitTestResult({ uuid: name, name, testId: name, status: "passed" }, { readerId: "test" });

// the machine can be busy with other tests
const waitFor = (assertion: () => void) => vi.waitFor(assertion, { timeout: 4_000 });

const waitForLiveTotal = (total: string, pluginId = "awesome") =>
  step(`wait until the live report shows ${total} test result(s)`, () =>
    waitFor(() => expect(storage.files.get(`${pluginId}/widgets/total.json`)).toBe(total)),
  );

const loggedText = (method: "info" | "warn" | "error") =>
  vi
    .mocked(console[method])
    .mock.calls.map((args) => args.join(" "))
    .join("\n");

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("live-publish");
  await label("coverage", "report-engine");
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  storage = new StorageState();
  output = await mkdtemp(join(tmpdir(), "allure-live-publish-"));
  tempDirs.push(output);
  AllureServiceClientMock.prototype.config = { uploadConcurrency: 2 };
  for (const { prototype } of [AllureServiceClientMock, AllureTestOpsClientMock]) {
    prototype.createReport = vi.fn(storage.create);
    prototype.uploadReport = vi.fn(storage.upload);
    prototype.completeReport = vi.fn(storage.complete);
    prototype.deleteReport = vi.fn(storage.delete);
    prototype.downloadHistory = vi.fn().mockResolvedValue([]);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("live publishing", () => {
  it("shows results in the draft while tests are running and completes the same report", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await waitForLiveTotal("0");
    await addResult(report, "first");
    await waitForLiveTotal("1");
    await addResult(report, "second");
    await waitForLiveTotal("2");
    expect(storage.status).toBe("draft");
    expect(loggedText("info")).toContain(`${REPORT_URL}/${report.reportUuid}/awesome/index.html`);

    await step("finish the run", () => report.done());

    expect(storage.status).toBe("completed");
    expect(storage.files.get("awesome/widgets/total.json")).toBe("2");
    for (const [request] of AllureServiceClientMock.prototype.createReport.mock.calls) {
      expect(request).toMatchObject({
        reportUuid: report.reportUuid,
        reportName: "Live",
        repo: "allure3",
        branch: "main",
      });
    }
    expect(AllureServiceClientMock.prototype.completeReport).toHaveBeenCalledWith(
      expect.objectContaining({ reportUuid: report.reportUuid }),
    );
  });

  it("sends only the files that changed since the last upload", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");
    await waitFor(() => expect(storage.uploads).toContain("awesome/data/first.json"));
    storage.uploads = [];
    await addResult(report, "second");
    await waitFor(() => expect(storage.uploads).toHaveLength(2));

    expect(storage.uploads.sort()).toEqual(["awesome/data/second.json", "awesome/widgets/total.json"]);
    await report.done();
  });

  it("publishes only after the end unless the caller turns live publishing on", async () => {
    const update = vi.fn(renderResults);
    const report = await createReport([resultsPlugin("awesome", { update })], { livePublish: undefined });

    await report.start();
    await addResult(report, "first");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(storage.status).toBe("absent");

    await report.done();
    expect(update).not.toHaveBeenCalled();
    expect(storage.status).toBe("completed");
  });

  it("updates only the plugins that are published", async () => {
    const localUpdate = vi.fn(renderResults);
    const report = await createReport([
      resultsPlugin("awesome"),
      resultsPlugin("local", { update: localUpdate }, { publish: false }),
    ]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");
    await report.done();

    expect(localUpdate).not.toHaveBeenCalled();
    expect([...storage.files.keys()].filter((path) => path.startsWith("local/"))).toEqual([]);
  });

  it.each([
    { reason: "it has no updates", plugin: resultsPlugin("csv", { update: undefined }) },
    { reason: "a too large single file ends the process", plugin: resultsPlugin("single", {}, { singleFile: true }) },
  ])("does not create a draft for a plugin when $reason", async ({ plugin }) => {
    const report = await createReport([plugin]);

    await report.start();
    await addResult(report, "first");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(storage.status).toBe("absent");
    expect(loggedText("warn")).toContain("Live publishing is skipped");

    await report.done();
    expect(storage.status).toBe("completed");
  });

  it("does not leave a draft behind in dump mode", async () => {
    class DumpPlugin {
      static readonly supportsDump = true;
      update = renderResults;
      done = renderResults;
    }
    const dumpDir = await mkdtemp(join(tmpdir(), "allure-live-publish-dump-"));
    tempDirs.push(dumpDir);
    const report = await createReport([{ ...resultsPlugin("awesome"), plugin: new DumpPlugin() }], {
      dump: join(dumpDir, "part"),
    });

    await report.start();
    await addResult(report, "first");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await report.done();

    expect(storage.status).toBe("absent");
    expect(loggedText("warn")).toContain("not available with --dump");
  });

  it("does not use TestOps as a live storage", async () => {
    const report = await createReport([resultsPlugin("awesome")], { allureService: { accessToken: "ato1.test" } });

    await report.start();
    await addResult(report, "first");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(storage.status).toBe("absent");
    expect(loggedText("warn")).toContain("requires an Allure Report Storage access token");

    await report.done();
    expect(storage.status).toBe("completed");
  });

  it("stays silent when the service is not configured", async () => {
    const report = await createReport([resultsPlugin("awesome")], { allureService: undefined });

    await report.start();
    await addResult(report, "first");
    await report.done();

    expect(storage.status).toBe("absent");
    expect(loggedText("warn")).not.toContain("Live publishing");
  });

  it("sends the files written before the first update", async () => {
    const start = async (context: PluginContext) => {
      await context.reportFiles.addFile("data/static.json", Buffer.from("static"));
    };
    const report = await createReport([resultsPlugin("awesome", { start })]);

    await report.start();
    await waitForLiveTotal("0");

    expect(storage.files.get("awesome/data/static.json")).toBe("static");
    await report.done();
  });

  it("starts the run without waiting for the storage", async () => {
    const { promise: storageReady, resolve: releaseStorage } = Promise.withResolvers<void>();
    AllureServiceClientMock.prototype.createReport.mockImplementation(async () => {
      await storageReady;
      return storage.create();
    });
    const report = await createReport([resultsPlugin("awesome")]);

    await step("start while the storage does not answer", () => report.start());
    await addResult(report, "first");
    expect(storage.status).toBe("absent");

    releaseStorage();
    await waitForLiveTotal("1");
    await report.done();
    expect(storage.status).toBe("completed");
  });

  it("recovers from a storage outage during the run and warns once", async () => {
    AllureServiceClientMock.prototype.createReport
      .mockRejectedValueOnce(new Error("storage is down"))
      .mockRejectedValueOnce(new Error("storage is down"))
      .mockRejectedValueOnce(new Error("storage is down"));
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");

    expect(loggedText("warn").match(/storage is down/g)).toHaveLength(1);
    await report.done();
    expect(storage.status).toBe("completed");
  });

  it("sends a file again when its upload failed", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await waitForLiveTotal("0");
    AllureServiceClientMock.prototype.uploadReport.mockRejectedValueOnce(new Error("connection reset"));
    await addResult(report, "first");
    await waitForLiveTotal("1");

    expect(storage.files.get("awesome/data/first.json")).toBe("first");
    await report.done();
  });

  it("does not upload the files of a failed update", async () => {
    const update = vi.fn(renderResults);
    const report = await createReport([resultsPlugin("awesome", { update })]);

    await report.start();
    await waitForLiveTotal("0");
    update.mockImplementationOnce(async (context) => {
      await context.reportFiles.addFile("widgets/total.json", Buffer.from("partial"));
      throw new Error("render failure");
    });
    await addResult(report, "first");
    await waitFor(() => expect(loggedText("error")).toContain("render failure"));
    expect(storage.files.get("awesome/widgets/total.json")).toBe("0");

    await addResult(report, "second");
    await waitForLiveTotal("2");
    await report.done();
  });

  it("finishes the running live upload before the final one", async () => {
    const report = await createReport([resultsPlugin("awesome")]);
    const { promise: uploadReady, resolve: releaseUpload } = Promise.withResolvers<void>();
    const { promise: uploadStarted, resolve: onUpload } = Promise.withResolvers<void>();

    await report.start();
    await waitForLiveTotal("0");
    await addResult(report, "first");
    await waitForLiveTotal("1");
    AllureServiceClientMock.prototype.uploadReport.mockImplementation(async (request: UploadRequest) => {
      onUpload();
      await uploadReady;
      return storage.upload(request);
    });
    storage.uploads = [];
    await addResult(report, "second");
    await uploadStarted;
    await addResult(report, "third");
    const requestsBefore = AllureServiceClientMock.prototype.uploadReport.mock.calls.length;
    const done = report.done();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(AllureServiceClientMock.prototype.uploadReport.mock.calls.length).toBe(requestsBefore);

    releaseUpload();
    await done;
    expect(storage.status).toBe("completed");
    expect(storage.files.get("awesome/widgets/total.json")).toBe("3");
  });

  it("keeps the output directory untouched until the end", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");
    expect(await readdir(output)).toEqual([]);

    await step("the test command removes the directory with the report", () => rm(output, { recursive: true }));
    await addResult(report, "second");
    await waitForLiveTotal("2");
    await report.done();

    expect(storage.status).toBe("completed");
    expect(await readdir(join(output, "data"))).toEqual(["first.json", "second.json"]);
    expect(await readFile(join(output, "widgets", "total.json"), "utf8")).toBe("2");
  });

  it("publishes a complete Awesome report after live updates", async () => {
    const awesome: PluginInstance = {
      id: "awesome",
      enabled: true,
      options: { publish: true },
      plugin: new AwesomePlugin({}),
    };
    const statistic = () => JSON.parse(storage.files.get("awesome/widgets/statistic.json") ?? "{}");
    const report = await createReport([awesome]);

    await report.start();
    await report.store.visitAttachmentFile(new BufferResultFile(Buffer.from("log line"), "log.txt"));
    await report.store.visitTestResult(
      {
        uuid: "first",
        name: "first",
        testId: "first",
        status: "passed",
        steps: [{ type: "attachment", name: "log", originalFileName: "log.txt", contentType: "text/plain" }],
      },
      { readerId: "test" },
    );
    await waitFor(() => expect(statistic()).toMatchObject({ total: 1 }));
    await addResult(report, "second");
    await waitFor(() => expect(statistic()).toMatchObject({ total: 2 }));
    await report.done();

    expect(storage.status).toBe("completed");
    for (const directory of ["test-results", "attachments"]) {
      const local = await readdir(join(output, "data", directory));
      const remote = [...storage.files.keys()].filter((path) => path.startsWith(`awesome/data/${directory}/`));

      expect(local).toHaveLength(directory === "test-results" ? 2 : 1);
      expect(remote.sort()).toEqual(local.map((name) => `awesome/data/${directory}/${name}`).sort());
    }
  });

  it("marks a test as flaky when its earlier attempt arrives later", async () => {
    AllureServiceClientMock.prototype.downloadHistory.mockResolvedValue([
      { uuid: "old", name: "old", timestamp: 1, knownTestCaseIds: [], testResults: {}, metrics: {}, url: "" },
    ]);
    const update = async (context: PluginContext, store: AllureStore) => {
      const flaky = (await store.allTestResults()).map((result) => result.flaky);
      await context.reportFiles.addFile("widgets/total.json", Buffer.from(flaky.join()));
    };
    const attempt = { name: "test", testId: "test", historyId: "test" };
    const report = await createReport([resultsPlugin("awesome", { update })], {
      flakyDetection: { algorithm: "retry-failure-rate", includePassedTests: true },
    });

    await report.start();
    await report.store.visitTestResult(
      { ...attempt, uuid: "second", status: "passed", start: 2_000, stop: 2_100 },
      { readerId: "test" },
    );
    await waitForLiveTotal("false");
    await report.store.visitTestResult(
      { ...attempt, uuid: "first", status: "failed", start: 1_000, stop: 1_100 },
      { readerId: "test" },
    );
    await waitForLiveTotal("true");
    await report.done();
  });

  it("does not repeat errors of a plugin that failed to start", async () => {
    const start = async () => {
      throw new Error("start failure");
    };
    const report = await createReport([
      resultsPlugin("broken", { start }, { publish: false }),
      resultsPlugin("awesome"),
    ]);

    await report.start();
    await waitForLiveTotal("0");
    vi.mocked(console.error).mockClear();
    await addResult(report, "first");
    await waitForLiveTotal("1");

    expect(console.error).not.toHaveBeenCalled();
    await report.done();
  });

  it("keeps the live report when the final upload fails", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");
    AllureServiceClientMock.prototype.uploadReport.mockRejectedValue(new Error("final upload failed"));
    await report.done();

    expect(storage.status).toBe("draft");
    expect(storage.files.get("awesome/data/first.json")).toBe("first");
    expect(loggedText("error")).toContain("final upload failed");
    expect(loggedText("warn")).toContain(`${REPORT_URL}/${report.reportUuid}/awesome/index.html`);
  });

  it("keeps the live report when the final generation fails", async () => {
    const done = async () => {
      throw new Error("generation failure");
    };
    const report = await createReport([resultsPlugin("awesome", { done })]);

    await report.start();
    await addResult(report, "first");
    await waitForLiveTotal("1");
    await report.done();

    expect(storage.status).toBe("draft");
    expect(loggedText("warn")).toContain(`${REPORT_URL}/${report.reportUuid}/awesome/index.html`);
  });

  it("warns about a live report that was left without the final results", async () => {
    const done = async () => {
      throw new Error("generation failure");
    };
    const report = await createReport([resultsPlugin("first", { done }), resultsPlugin("second")]);

    await report.start();
    await addResult(report, "result");
    await waitForLiveTotal("1", "first");
    await waitForLiveTotal("1", "second");
    await report.done();

    expect(storage.status).toBe("completed");
    expect(loggedText("warn")).toContain(`${REPORT_URL}/${report.reportUuid}/first/index.html`);
    expect(loggedText("warn")).not.toContain(`${REPORT_URL}/${report.reportUuid}/second/index.html`);
  });

  it("publishes the final report when the draft was deleted during the run", async () => {
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await waitForLiveTotal("0");
    await storage.delete();
    await addResult(report, "first");
    await waitFor(() => expect(loggedText("warn")).toContain("report not found"));
    await report.done();

    expect(storage.status).toBe("completed");
    expect(storage.files.get("awesome/widgets/total.json")).toBe("1");
  });

  it("deletes an empty draft when the final upload fails", async () => {
    AllureServiceClientMock.prototype.uploadReport.mockRejectedValue(new Error("upload failed"));
    const report = await createReport([resultsPlugin("awesome")]);

    await report.start();
    await waitFor(() => expect(loggedText("warn")).toContain("upload failed"));
    await report.done();

    expect(storage.status).toBe("deleted");
  });
});
