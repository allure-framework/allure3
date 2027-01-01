import { execFile } from "node:child_process";
import nodeConsole from "node:console";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import fsPromises, { mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { getGlobalLogLevel, setGlobalLogLevel } from "@allurereport/cli-commons";
import { ExpressionError, type TestResult, calculateParametersHash } from "@allurereport/core-api";
import { type AllureStore, AllureStoreDumpFiles, type PluginContext, md5 } from "@allurereport/plugin-api";
import { PathResultFile, type RawTestResult } from "@allurereport/reader-api";
import { attachment, epic, feature, label, step, story } from "allure-js-commons";
import ZipReadStream from "node-stream-zip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import ZipWriteStream from "zip-stream";

import { type AllureConfig, resolveConfig } from "../src/index.js";
import { AllureReport } from "../src/report.js";
import { RealtimeUpdateScheduler } from "../src/utils/realtimeUpdateScheduler.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS_MANIFEST_FILENAME = "artifacts.json";

const manifestPath = (cwd: string, filePath: string): string => relative(cwd, filePath).split(sep).join("/");

const readArtifactsManifest = async (output: string) => {
  return JSON.parse(await readFile(join(output, ARTIFACTS_MANIFEST_FILENAME), "utf8")) as {
    name: string;
    path: string;
  }[];
};

const minimalDumpJsonFiles = (overrides: Partial<Record<string, string | undefined>> = {}): Record<string, string> => {
  const files: Record<string, string> = {
    [AllureStoreDumpFiles.TestResults]: "{}",
    [AllureStoreDumpFiles.TestCases]: "{}",
    [AllureStoreDumpFiles.Fixtures]: "{}",
    [AllureStoreDumpFiles.Attachments]: "{}",
    [AllureStoreDumpFiles.CheckResults]: "[]",
    [AllureStoreDumpFiles.Environments]: "[]",
    [AllureStoreDumpFiles.ReportVariables]: "{}",
    [AllureStoreDumpFiles.ResolutionIssues]: "{}",
    [AllureStoreDumpFiles.GlobalAttachments]: "[]",
    [AllureStoreDumpFiles.GlobalErrors]: "[]",
    [AllureStoreDumpFiles.IndexAttachmentsByTestResults]: "{}",
    [AllureStoreDumpFiles.IndexTestResultsByRetryHash]: "{}",
    [AllureStoreDumpFiles.IndexTestResultsByTestCase]: "{}",
    [AllureStoreDumpFiles.IndexTestResultsByResolutionIssue]: "{}",
    [AllureStoreDumpFiles.IndexAttachmentsByFixture]: "{}",
    [AllureStoreDumpFiles.IndexFixturesByTestResult]: "{}",
    [AllureStoreDumpFiles.QualityGateResults]: "[]",
    [AllureStoreDumpFiles.TestResultIngestOrder]: "[]",
  };

  Object.entries(overrides).forEach(([name, value]) => {
    if (value === undefined) {
      delete files[name];
      return;
    }

    files[name] = value;
  });

  return files;
};

const writeZip = async (filePath: string, entries: { name: string; data: Buffer }[]): Promise<void> => {
  const archive = new ZipWriteStream({
    zlib: { level: 5 },
  });
  const stream = createWriteStream(filePath);
  const finished = new Promise<void>((resolvePromise, reject) => {
    archive.on("error", reject);
    stream.on("finish", () => resolvePromise());
    stream.on("error", reject);
  });
  archive.pipe(stream);
  const addEntry = promisify(archive.entry.bind(archive));

  for (const { name, data } of entries) {
    await addEntry(data, { name });
  }

  archive.finalize();
  await finished;
};

const writeDumpZip = async (
  filePath: string,
  attachmentEntries: { name: string; data: Buffer }[],
  jsonFiles: Partial<Record<string, string | undefined>> = {},
): Promise<void> => {
  await writeZip(filePath, [
    ...Object.entries(minimalDumpJsonFiles(jsonFiles)).map(([name, body]) => ({
      name,
      data: Buffer.from(body, "utf8"),
    })),
    ...attachmentEntries,
  ]);
};

const corruptEntryCrc = async (path: string, name: string) => {
  const zip = await readFile(path);
  // The central directory header precedes the name. Leave the data and all other entries intact.
  const header = zip.lastIndexOf(name) - 46;
  expect(zip.readUInt32LE(header)).toBe(0x02014b50);
  zip[header + 16] ^= 1;
  await writeFile(path, zip);
};

const writeAttachmentDump = (path: string, id: string, text: string, originalFileName = `${id}.txt`) =>
  writeDumpZip(path, [{ name: id, data: Buffer.from(text) }], {
    [AllureStoreDumpFiles.Attachments]: JSON.stringify({
      [id]: { id, originalFileName, ext: ".txt", used: true },
    }),
    [AllureStoreDumpFiles.CheckResults]: undefined,
  });

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("report.dumpRestore");
  await label("coverage", "report-engine");
});

describe("AllureReport.restoreState (dump zip)", () => {
  const zipPaths: string[] = [];
  const tempDirs: string[] = [];
  let previousCwd: string;

  beforeEach(() => {
    previousCwd = process.cwd();
  });

  afterEach(async () => {
    process.chdir(previousCwd);
    vi.restoreAllMocks();
    await Promise.all(zipPaths.splice(0).map((p) => unlink(p).catch(() => {})));
    await Promise.all(tempDirs.splice(0).map((p) => rm(p, { recursive: true, force: true, maxRetries: 3 })));
  });

  const tempZipPath = (): string => {
    const p = join(tmpdir(), `allure-dump-restore-${randomBytes(8).toString("hex")}.zip`);
    zipPaths.push(p);
    return p;
  };

  const tempDir = async (): Promise<string> => {
    const p = await mkdtemp(join(tmpdir(), "allure-dump-restore-"));
    tempDirs.push(p);
    return p;
  };

  const withDumpTempDir = async (action: () => Promise<unknown>) => {
    const dir = await tempDir();

    vi.stubEnv("TMPDIR", dir);
    vi.stubEnv("TEMP", dir);
    try {
      await action();
    } finally {
      vi.unstubAllEnvs();
    }
    return dir;
  };

  const restoreInTempDir = async (report: AllureReport, dumps: string[]) => {
    const dir = await withDumpTempDir(() => report.restoreState(dumps));
    expect(await readdir(dir)).not.toHaveLength(0);
    return dir;
  };

  const createAttachmentDump = async () => {
    const dir = await tempDir();
    const input = join(dir, "input");
    const source = "1-attachment.txt";

    await step("create a dump from a test with a text attachment", async () => {
      await writeFile(join(dir, source), "restored");
      await writeFile(
        join(dir, "old-result.json"),
        JSON.stringify({
          uuid: "old",
          name: "original",
          status: "passed",
          attachments: [{ name: "evidence", source, type: "text/plain" }],
        }),
      );
      const producer = new AllureReport(await resolveConfig({ dump: input }, { plugins: {} }));
      await producer.start();
      await producer.readDirectory(dir);
      await producer.done();
      await unlink(join(dir, source));
    });

    return { dir, input: `${input}.zip`, source };
  };

  const startRestoredReport = async ({
    agentOutputDir,
    dumpDir,
  }: { agentOutputDir?: string; dumpDir?: string } = {}) => {
    const { dir, input, source } = await createAttachmentDump();
    const dump = join(dumpDir ?? dir, "merged");
    const config = await resolveConfig(
      {},
      {
        plugins: agentOutputDir ? { agent: { options: { outputDir: agentOutputDir } } } : {},
      },
    );
    const report = new AllureReport({ ...config, dump, realTime: !!agentOutputDir });
    const restoreDir = await restoreInTempDir(report, [input]);
    await report.start();
    return { report, dir, dump, source, input, restoreDir, attachmentId: md5(source) };
  };

  const addGlobalAttachment = async (report: AllureReport, dir: string, source: string) => {
    const globals = join(dir, "extra-globals.json");
    await writeFile(globals, JSON.stringify({ attachments: [{ name: "global", source, type: "text/plain" }] }));
    await report.readFile(globals);
    const [global] = await report.store.allGlobalAttachments();
    expect(global.id).not.toBe(md5(source));
    return global.id;
  };

  const restoreWithCorruptAttachment = async (report: AllureReport, path: string, id: string) => {
    await corruptEntryCrc(path, id);
    const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    await report.restoreState([path]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining(`checksum for dump entry "${id}"`));
    errors.mockRestore();
  };

  const expectDumpAttachment = async (path: string, id: string, expected: string) => {
    const zip = new ZipReadStream.async({ file: path });
    try {
      const metadata = JSON.parse((await zip.entryData(AllureStoreDumpFiles.Attachments)).toString());
      expect(metadata[id].missed).not.toBe(true);
      await expect(zip.entryData(id)).resolves.toEqual(Buffer.from(expected));
    } finally {
      await zip.close();
    }
  };

  it.each([
    { name: "a malformed retry index", index: AllureStoreDumpFiles.IndexTestResultsByRetryHash, value: "{invalid" },
    { name: "a missing retry index", index: AllureStoreDumpFiles.IndexTestResultsByRetryHash, value: undefined },
    { name: "a malformed test-case index", index: AllureStoreDumpFiles.IndexTestResultsByTestCase, value: "{invalid" },
    { name: "a missing test-case index", index: AllureStoreDumpFiles.IndexTestResultsByTestCase, value: undefined },
  ])("rebuilds derived identity indexes from restored results with $name", async ({ index, value }) => {
    const zipPath = tempZipPath();
    const testResult = {
      id: "restored-test-result",
      name: "restored test",
      fullName: "suite restored test",
      status: "passed",
      environment: "default",
      parameters: [],
      testCase: {
        id: "restored-test-case",
        externalId: "restored-test-case",
        fullName: "suite restored test",
      },
    };
    const testCaseHash = md5(testResult.testCase.externalId);
    const retryHash = `${testCaseHash}.${md5("")}`;

    await writeDumpZip(zipPath, [], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify({ [testResult.id]: testResult }),
      [index]: value,
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await expect(report.restoreState([zipPath])).resolves.toBeUndefined();
    await expect(report.store.allTestResults()).resolves.toEqual([
      expect.objectContaining({
        ...testResult,
        testCase: expect.objectContaining({
          externalId: testResult.testCase.externalId,
          fullName: testResult.testCase.fullName,
          id: testCaseHash,
        }),
        testCaseHash,
        retryHash,
      }),
    ]);
    await expect(report.store.retriesByTrId(testResult.id)).resolves.toEqual([]);
    expect(report.store.dumpState()).toMatchObject({
      indexTestResultByRetryHash: { [retryHash]: [testResult.id] },
      indexTestResultByTestCase: { [testCaseHash]: [testResult.id] },
    });
  });

  it("resolves relative dumps and records their manifest from the cwd at restore time", async () => {
    const dir = await tempDir();
    const other = await tempDir();
    const output = join(dir, "report");
    await writeAttachmentDump(join(dir, "state.zip"), "proof", "requested");
    await writeAttachmentDump(join(other, "state.zip"), "proof", "other");
    const config = await resolveConfig({ output }, { plugins: {} });
    const report = new AllureReport({ ...config, cwd: undefined });

    process.chdir(dir);
    const restoring = report.restoreState(["state.zip"]);
    process.chdir(other);
    await restoring;
    const proof = await report.store.attachmentContentById("proof");
    expect(await proof?.asUtf8String()).toBe("requested");
    await report.start();
    await report.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([
      {
        name: "state.zip",
        path: "state.zip",
      },
    ]);
  });

  it("pins relative outputs to the calling directory and can retry from an earlier dump", async () => {
    const other = await tempDir();
    const input = join(other, "state.zip");
    await writeAttachmentDump(input, "proof", "independent");
    const original = await readFile(input);
    const report = new AllureReport(await resolveConfig({ dump: "state" }, { plugins: {} }));
    await report.restoreState([input]);
    await report.start();

    const writeInNewDir = async (write: () => Promise<unknown>) => {
      const dir = await tempDir();
      process.chdir(dir);
      const writing = write();
      process.chdir(other);
      await writing;
      await expect(readFile(input)).resolves.toEqual(original);
      await expectDumpAttachment(join(dir, "state.zip"), "proof", "independent");
      return dir;
    };
    await writeInNewDir(report.dumpState);
    const final = await writeInNewDir(report.done);
    await unlink(input);
    process.chdir(final);
    await unlink("state.zip");
    await report.dumpState();
    await expectDumpAttachment("state.zip", "proof", "independent");
  });

  it.skipIf(process.platform === "win32")("resolves .. after following a symlink in the dump path", async () => {
    const dir = await tempDir();
    process.chdir(dir);
    await writeAttachmentDump("state.zip", "other", "untouched");
    const report = new AllureReport(await resolveConfig({ dump: "link/../state" }, { plugins: {} }));
    await report.start();
    await expect(report.dumpState()).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir("actual/deep", { recursive: true });
    await fsPromises.symlink("actual/deep", "link");
    await report.done();

    await expectDumpAttachment("state.zip", "other", "untouched");
    expect(existsSync("actual/state.zip")).toBe(true);
  });

  it("finishes the pending restore and dump plugin before reporting a missing working directory", async () => {
    const input = tempZipPath();
    await writeAttachmentDump(input, "proof", "ready");
    class DumpPlugin {
      static readonly supportsDump = true;
      content?: string;

      async done(_: PluginContext, store: AllureStore) {
        const file = await store.attachmentContentById("proof");
        this.content = await file?.asUtf8String();
      }
    }
    const plugin = new DumpPlugin();
    const config = await resolveConfig({ dump: "state" }, { plugins: {} });
    const report = new AllureReport({ ...config, plugins: [{ id: "consumer", enabled: true, options: {}, plugin }] });
    await report.start();
    const error = new Error("working directory was removed");
    const dir = await withDumpTempDir(async () => {
      const restoring = report.restoreState([input]);
      vi.spyOn(process, "cwd").mockImplementationOnce(() => {
        throw error;
      });
      await expect(report.done()).rejects.toBe(error);
      await restoring;
    });
    expect(plugin.content).toBe("ready");
    expect(await readdir(dir)).toEqual([]);
  });

  it("writes dump paths outside the generation cwd as relative paths", async () => {
    const cwd = await tempDir();
    const outsideDir = await tempDir();
    const zipPath = join(outsideDir, "state.zip");
    const output = join(cwd, "report");

    await writeDumpZip(zipPath, []);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
      },
      { cwd, plugins: {} },
    );
    const report = new AllureReport(config);

    await report.restoreState([zipPath]);
    await report.start();
    await report.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([
      {
        name: "state.zip",
        path: manifestPath(cwd, zipPath),
      },
    ]);
  });

  it("deduplicates dump files before restoring them", async () => {
    const dir = await tempDir();
    const zipPath = join(dir, "state.zip");
    const output = join(dir, "report");
    const consoleInfoSpy = vi.spyOn(nodeConsole, "info").mockImplementation(() => {});

    await writeDumpZip(zipPath, []);
    process.chdir(dir);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
      },
      { cwd: dir, plugins: {} },
    );
    const report = new AllureReport(config);

    try {
      await report.restoreState([zipPath, zipPath]);
      await report.start();
      await report.done();

      await expect(readArtifactsManifest(output)).resolves.toEqual([
        {
          name: "state.zip",
          path: "state.zip",
        },
      ]);
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
    } finally {
      consoleInfoSpy.mockRestore();
    }
  });

  const writeResultDump = async (dir: string, result: RawTestResult & { name: string }, config: AllureConfig) => {
    const dump = join(dir, result.name);
    await step(`write a dump for ${result.name}`, async () => {
      const file = `${dump}-result.json`;
      await writeFile(file, JSON.stringify({ uuid: result.name, ...result }));
      const producer = new AllureReport(await resolveConfig({ ...config, dump }, { plugins: {} }));
      await producer.start();
      await producer.readFile(file);
      await producer.done();
    });
    return `${dump}.zip`;
  };

  it.each([{ order: ["qa"] }, { order: ["other", "qa"] }, { order: ["qa", "other"] }])(
    "keeps the gate independent of a rejected dump in $order",
    async ({ order }) => {
      const dir = await tempDir();
      const output = join(dir, "report");
      const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});

      const dumps: string[] = [];
      for (const environment of order) {
        const status = environment === "qa" ? "failed" : "passed";
        dumps.push(await writeResultDump(dir, { name: environment, status }, { environment }));
      }

      const report = new AllureReport(
        await resolveConfig(
          {
            output,
            allowedEnvironments: ["qa"],
            resolutions: {
              knownIssuesPath: join(dir, "known-issues.json"),
              rules: [{ resolution: "muted", environment: ["qa"], comment: "Known failure" }],
            },
            qualityGate: { rules: [{ maxFailures: 0 }, { minTestsCount: 1 }] },
          },
          { cwd: dir, plugins: {} },
        ),
      );

      await report.restoreState(dumps);
      await report.start();
      const trs = await report.store.allTestResults();
      const { results } = await report.validate({ trs });
      await report.done();

      if (order.includes("other")) {
        expect(errors).toHaveBeenCalledWith(
          expect.stringContaining('environment id "other" is not listed in allowedEnvironments'),
        );
      }
      await expect(readArtifactsManifest(output)).resolves.toEqual([expect.objectContaining({ name: "qa.zip" })]);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "maxFailures", status: "passed" }),
          expect.objectContaining({ key: "minTestsCount", status: "failed" }),
        ]),
      );
      expect(trs).toMatchObject([
        { name: "qa", status: "failed", resolution: "muted", resolutionComment: "Known failure" },
      ]);
    },
  );

  it("propagates a matcher error before rejecting a stored quality gate environment", async () => {
    const dir = await tempDir();
    const dump = join(dir, "producer");
    const producer = new AllureReport(
      await resolveConfig(
        { dump, environment: "qa", environments: { qa: { name: "QA West", matcher: () => true } } },
        { cwd: dir, plugins: {} },
      ),
    );
    await writeFile(join(dir, "test-result.json"), JSON.stringify({ uuid: "test", name: "test", status: "passed" }));
    await writeFile(
      join(dir, "check-quality-gate.json"),
      JSON.stringify({ key: "check", status: "passed", source: { type: "manual" } }),
    );
    await producer.start();
    await producer.readDirectory(dir);
    await producer.done();
    expect(await producer.store.qualityGateResults()).toMatchObject([{ environment: "QA West" }]);

    const report = new AllureReport(
      await resolveConfig(
        {
          allowedEnvironments: ["qa"],
          environments: { qa: { matcher: "${{ labels[0].value == 'chrome' }}" } },
          dynamicEnvironments: { label: "host" },
        },
        { cwd: dir, plugins: {} },
      ),
    );
    const before = structuredClone(report.store.dumpState());
    const restoration = report.restoreState([`${dump}.zip`]);

    await expect(restoration).rejects.toThrow(ExpressionError);
    await expect(restoration).rejects.toThrow('Invalid expression at environments["qa"].matcher');
    expect(report.store.dumpState()).toEqual(before);
  });

  it("skips a conflicting dynamic environment without affecting the gate or the next dump", async () => {
    const dir = await tempDir();
    const output = join(dir, "report");
    const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    const dynamicEnvironments = { label: "host" };
    const dump = (name: string, host: string, status: "passed" | "failed") =>
      writeResultDump(dir, { name, status, labels: [{ name: "host", value: host }] }, { dynamicEnvironments });
    const first = await dump("first", "ci.01", "passed");
    const conflict = await dump("conflict", "ci_01", "failed");
    const last = await dump("last", "ci.01", "passed");
    const report = new AllureReport(
      await resolveConfig(
        {
          output,
          dynamicEnvironments,
          qualityGate: { rules: [{ maxFailures: 0 }, { minTestsCount: 3 }] },
        },
        { cwd: dir, plugins: {} },
      ),
    );

    await report.restoreState([first, conflict, last]);
    await report.start();
    const trs = await report.store.allTestResults({ includeRetries: false });
    const { results } = await report.validate({ trs });
    await report.done();

    expect(errors).toHaveBeenCalledWith(expect.stringContaining('both normalized to the environment id "ci_01"'));
    expect((await readArtifactsManifest(output)).map(({ name }) => name)).toEqual(["first.zip", "last.zip"]);
    expect(trs.map(({ name }) => name)).toEqual(["first", "last"]);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "maxFailures", status: "passed" }),
        expect.objectContaining({ key: "minTestsCount", status: "failed" }),
      ]),
    );
  });

  it("omits missing and failed dump restore attempts from the local artifacts manifest", async () => {
    const dir = await tempDir();
    const missingZipPath = join(dir, "missing.zip");
    const brokenZipPath = join(dir, "broken.zip");
    const validZipPath = join(dir, "valid.zip");
    const output = join(dir, "report");
    const consoleErrorSpy = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});

    await writeZip(brokenZipPath, [
      {
        name: AllureStoreDumpFiles.TestResults,
        data: Buffer.from("{}", "utf8"),
      },
    ]);
    await writeDumpZip(validZipPath, []);
    process.chdir(dir);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
      },
      { cwd: dir, plugins: {} },
    );
    const report = new AllureReport(config);

    try {
      await report.restoreState([missingZipPath, brokenZipPath, validZipPath]);
      await report.start();
      await report.done();

      const manifest = await readArtifactsManifest(output);

      expect(manifest).toEqual([
        {
          name: "valid.zip",
          path: "valid.zip",
        },
      ]);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("restores and records a nested dump even when the next ZIP fails its checksum", async () => {
    const dir = await tempDir();
    const nestedZipPath = join(dir, "nested.zip");
    const outerZipPath = join(dir, "artifact.zip");
    const output = join(dir, "report");
    const nestedEntryName = "allure-results-macos-latest.zip";

    await writeAttachmentDump(nestedZipPath, "nested", "inside");
    const data = await readFile(nestedZipPath);
    await writeZip(outerZipPath, [
      { name: nestedEntryName, data },
      { name: "broken.zip", data },
    ]);
    await corruptEntryCrc(outerZipPath, "broken.zip");
    const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    process.chdir(dir);

    const config = await resolveConfig(
      {
        name: "Allure Report",
        output,
      },
      { cwd: dir, plugins: {} },
    );
    const report = new AllureReport(config);

    await report.restoreState([outerZipPath]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('checksum for dump entry "broken.zip"'));
    await expect(report.store.qualityGateResults()).resolves.toEqual([]);
    const nested = await report.store.attachmentContentById("nested");
    expect(await nested?.asUtf8String()).toBe("inside");
    await report.start();
    await report.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([
      {
        name: "artifact.zip",
        path: manifestPath(dir, outerZipPath),
      },
    ]);
  });

  it("excludes a skipped dump from minTestsCount and restores the next dump", async () => {
    const dir = await tempDir();
    const output = join(dir, "report");
    const invalid = join(dir, "invalid.zip");
    const valid = join(dir, "valid.zip");
    const results = (id: string) => JSON.stringify({ [id]: { id, name: id, status: "passed" } });
    await writeDumpZip(invalid, [], {
      [AllureStoreDumpFiles.TestResults]: results("skipped"),
      [AllureStoreDumpFiles.Metadata]: "null",
    });
    await writeDumpZip(valid, [], {
      [AllureStoreDumpFiles.TestResults]: results("accepted"),
      [AllureStoreDumpFiles.TestResultIngestOrder]: undefined,
    });
    const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    const config = await resolveConfig(
      { output, qualityGate: { rules: [{ minTestsCount: 2 }] } },
      { cwd: dir, plugins: {} },
    );
    const report = new AllureReport(config);

    await report.restoreState([invalid, valid]);
    await report.start();
    const trs = await report.store.allTestResults({ includeRetries: false });
    const gate = await report.validate({ trs });
    await report.done();

    expect(errors).toHaveBeenCalledWith(expect.stringContaining(`Failed to restore state from "${invalid}"`));
    expect(trs.map(({ id }) => id)).toEqual(["accepted"]);
    expect(gate.results).toMatchObject([{ key: "minTestsCount", status: "failed", details: { actual: 1 } }]);
    expect((await readArtifactsManifest(output)).map(({ name }) => name)).toEqual(["valid.zip"]);
  });

  it("reads and closes the same archive when the dump is replaced just before opening", async () => {
    const zipPath = tempZipPath();
    const replacement = tempZipPath();
    const body = Array.from({ length: 2048 }, (_, i) => i).join(",");
    await writeAttachmentDump(zipPath, "proof", "old");
    await writeAttachmentDump(replacement, "proof", body);
    const report = new AllureReport(await resolveConfig({ name: "Allure Report" }));

    const open = fsPromises.open;
    const opened = vi.spyOn(fsPromises, "open").mockImplementation(async (path, ...args) => {
      if (path === zipPath) {
        await rename(replacement, zipPath);
      }
      return open(path, ...args);
    });

    await restoreInTempDir(report, [zipPath]);
    const index = opened.mock.calls.findIndex(([path]) => path === zipPath);
    expect(index).toBeGreaterThanOrEqual(0);
    expect((await opened.mock.results[index].value).fd).toBe(-1);
    const proof = await report.store.attachmentContentById("proof");
    expect(await proof?.asUtf8String()).toBe(body);
  });

  it("continues restoring remaining dumps when one dump is broken", async () => {
    const brokenZipPath = tempZipPath();
    const validZipPath = tempZipPath();
    const consoleErrorSpy = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(nodeConsole, "info").mockImplementation(() => {});
    const checkResults = [
      {
        id: "check-result-id-1",
        name: "Lint",
        status: "passed",
        details: {
          command: "npm run lint",
        },
      },
    ];
    const expectedQualityGateResults = [
      {
        status: "passed",
        key: "Lint",
        source: { type: "command", command: "npm run lint" },
      },
    ];

    await writeZip(brokenZipPath, [
      {
        name: AllureStoreDumpFiles.TestResults,
        data: Buffer.from("{}", "utf8"),
      },
    ]);
    await writeDumpZip(validZipPath, [], {
      [AllureStoreDumpFiles.CheckResults]: JSON.stringify({
        [checkResults[0].id]: checkResults[0],
      }),
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore valid dumps after a broken dump", async () => {
      await expect(report.restoreState([brokenZipPath, validZipPath])).resolves.toBeUndefined();

      await expect(report.store.qualityGateResults()).resolves.toEqual(expectedQualityGateResults);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Failed to restore state from "${brokenZipPath}", continuing without it`),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Missing required dump entry "${AllureStoreDumpFiles.TestCases}"`),
      );
      expect(consoleInfoSpy).toHaveBeenCalledWith(`Successfully restored state from "${validZipPath}"`);
    });
  });

  it("restores check results from a dump", async () => {
    const zipPath = tempZipPath();
    const checkResults = [
      {
        id: "check-result-id-2",
        name: "Lint",
        status: "passed",
        tags: ["ci"],
        details: {
          command: "npm run lint",
          message: "lint ok",
        },
      },
    ];
    const expectedQualityGateResults = [
      {
        status: "passed",
        key: "Lint",
        tags: ["ci"],
        source: { type: "command", command: "npm run lint" },
        details: { stdout: "lint ok" },
      },
    ];

    await writeDumpZip(zipPath, [], {
      [AllureStoreDumpFiles.CheckResults]: JSON.stringify({
        [checkResults[0].id]: checkResults[0],
      }),
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore check results from a dump archive", async () => {
      await report.restoreState([zipPath]);

      const [restoredResult] = await report.store.qualityGateResults();

      expect(restoredResult).toEqual(expectedQualityGateResults[0]);

      restoredResult.details!.stdout = "changed";

      await expect(report.store.qualityGateResults()).resolves.toEqual(expectedQualityGateResults);
    });
  });

  it("restores legacy dumps without check results metadata", async () => {
    const zipPath = tempZipPath();

    await writeAttachmentDump(zipPath, "legacy", "payload");

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump archive without check-results.json", async () => {
      await restoreInTempDir(report, [zipPath]);
      await expect((await report.store.attachmentContentById("legacy"))!.asUtf8String()).resolves.toBe("payload");
      await expect(report.store.qualityGateResults()).resolves.toEqual([]);
    });
  });

  it("ignores archive entries that are not declared as attachments", async () => {
    const zipPath = tempZipPath();
    const attachmentId = "safe-attachment-id-1";

    await writeDumpZip(
      zipPath,
      [
        { name: `__MACOSX/._${attachmentId}`, data: Buffer.from("resource fork") },
        { name: attachmentId, data: Buffer.from("hello") },
      ],
      {
        [AllureStoreDumpFiles.Attachments]: JSON.stringify({
          [attachmentId]: {
            id: attachmentId,
            originalFileName: "attachment.txt",
            contentType: "text/plain",
            ext: ".txt",
            used: true,
          },
        }),
      },
    );

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore only declared attachment entries", async () => {
      await restoreInTempDir(report, [zipPath]);
      await expect(report.store.attachmentContentById(`__MACOSX/._${attachmentId}`)).resolves.toBeUndefined();

      const restoredAttachmentContent = await report.store.attachmentContentById(attachmentId);

      expect(restoredAttachmentContent).toBeDefined();
      await expect(restoredAttachmentContent!.asBuffer()).resolves.toEqual(Buffer.from("hello"));
    });
  });

  it("does not restore attachment payload entries marked missed in dump metadata", async () => {
    const zipPath = tempZipPath();
    const id = "missed-attachment-id";
    const link = {
      id,
      originalFileName: "missing-attachment.txt",
      contentType: "text/plain",
      ext: ".txt",
      missed: true,
      used: true,
    };
    const unused = { id: "unused", originalFileName: "unused.txt", used: false, missed: false, contentLength: 5 };
    const absent = { ...link, id: "absent", originalFileName: "absent.txt", missed: false };
    await writeDumpZip(zipPath, [{ name: id, data: Buffer.from("stale payload") }], {
      [AllureStoreDumpFiles.Attachments]: JSON.stringify({ [id]: link, unused, absent }),
    });

    const report = new AllureReport(await resolveConfig({ name: "Allure Report" }));
    await step("restore a dump with a stale payload for a missed attachment", async () => {
      await restoreInTempDir(report, [zipPath]);
      await expect(report.store.attachmentById(id)).resolves.toMatchObject(link);
      await expect(report.store.attachmentContentById(id)).resolves.toBeUndefined();
      await expect(report.store.attachmentById("absent")).resolves.toMatchObject({ missed: true });
      await expect(report.store.attachmentById("unused")).resolves.toEqual(unused);
    });
  });

  it("replaces stale contents and keeps valid siblings when one attachment fails its checksum", async () => {
    const { report, dir, dump, attachmentId, source } = await startRestoredReport();
    const globalId = await addGlobalAttachment(report, dir, source);
    const update = join(dir, "update.zip");
    await writeDumpZip(
      update,
      [
        { name: attachmentId, data: Buffer.from("new") },
        { name: "other", data: Buffer.from("healthy") },
      ],
      {
        [AllureStoreDumpFiles.Attachments]: JSON.stringify({
          [attachmentId]: { id: attachmentId, originalFileName: source, used: true, contentLength: 3 },
          other: { id: "other", originalFileName: "other.txt", used: true },
        }),
      },
    );
    await restoreWithCorruptAttachment(report, update, attachmentId);

    await expect(report.store.attachmentContentById(attachmentId)).resolves.toBeUndefined();
    const link = await report.store.attachmentById(attachmentId);
    expect(link).toMatchObject({ missed: true });
    expect(link).not.toHaveProperty("contentLength");
    const [original] = await report.store.allTestResults();
    await expect(report.store.attachmentsByTrId(original.id)).resolves.toEqual([link]);
    const global = await report.store.attachmentContentById(globalId);
    expect(await global?.asUtf8String()).toBe("restored");
    expect(await addGlobalAttachment(report, dir, source)).toBe(globalId);
    await expect(report.store.attachmentById(globalId)).resolves.toMatchObject({ missed: true });
    await expect(report.store.attachmentContentById(globalId)).resolves.toBeUndefined();
    await report.done();
    await expectDumpAttachment(`${dump}.zip`, "other", "healthy");
  });

  it("uses the latest attachment link for each restored fixture in the test card", async () => {
    const { report, dump } = await startRestoredReport();
    const dir = await tempDir();
    const source = "setup-attachment.txt";
    const setup = { name: "setup", attachments: [{ name: "proof", source }] };
    await writeFile(join(dir, source), "ok");
    await writeFile(
      join(dir, "suite-container.json"),
      JSON.stringify({ uuid: "suite", children: ["old"], befores: [setup] }),
    );
    await report.readDirectory(dir);
    await report.dumpState();

    const [test] = await report.store.allTestResults();
    const checkSetup = async (missed: boolean) => {
      const related = await report.store.relatedByTestResultIds([test.id]);
      const fixtures = related.fixturesByTrId.get(test.id)!;
      expect(fixtures.length).toBeGreaterThan(0);
      for (const fixture of fixtures) {
        expect(fixture.steps).toMatchObject([{ link: { id: md5(source), missed } }]);
      }
    };
    await checkSetup(false);
    await restoreWithCorruptAttachment(report, `${dump}.zip`, md5(source));
    await checkSetup(true);
    await report.done();
  });

  it.each(["before restore", "before the result", "after the result"])(
    "keeps a restored attachment separate from a new test using the same source (file %s)",
    async (order) => {
      const { dir, input, source } = await createAttachmentDump();
      const dump = join(dir, "merged");
      const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
      const file = join(dir, source);
      const result = join(dir, "new-result.json");
      await writeFile(file, "local");
      await writeFile(
        result,
        JSON.stringify({
          uuid: "new",
          name: "new",
          status: "passed",
          attachments: [{ name: "proof", source }],
        }),
      );
      await report.start();
      if (order === "before restore") {
        await report.readFile(file);
      }
      await report.restoreState([input]);
      if (order === "before the result") {
        await report.readFile(file);
      }
      await report.readFile(result);
      if (order === "after the result") {
        const [pending] = await report.store.attachmentsByTrId(md5("new"));
        expect(pending).toMatchObject({ missed: true });
        expect(await report.store.attachmentContentById(pending.id)).toBeUndefined();
        await report.readFile(file);
      }

      const [original] = await report.store.attachmentsByTrId(md5("old"));
      const [local] = await report.store.attachmentsByTrId(md5("new"));
      expect(original).toMatchObject({ missed: false, contentLength: 8 });
      expect(local).toMatchObject({ missed: false, contentLength: 5 });
      expect((await report.store.testResultById(md5("new")))?.steps).toMatchObject([
        { link: { id: local.id, missed: false } },
      ]);
      const globalId = await addGlobalAttachment(report, dir, source);
      await report.done();
      await expectDumpAttachment(`${dump}.zip`, original.id, "restored");
      await expectDumpAttachment(`${dump}.zip`, local.id, "local");
      await expectDumpAttachment(`${dump}.zip`, globalId, "local");
    },
  );

  it("keeps a fixture attachment from a results directory separate from the restored test", async () => {
    const { report, source } = await startRestoredReport();
    const input = await tempDir();
    await writeFile(join(input, source), "setup");
    await writeFile(join(input, "new-result.json"), JSON.stringify({ uuid: "new", name: "new", status: "passed" }));
    await writeFile(
      join(input, "new-container.json"),
      JSON.stringify({
        uuid: "container",
        children: ["new"],
        befores: [{ name: "setup", attachments: [{ name: "proof", source }] }],
      }),
    );
    await report.readDirectory(input);

    const state = report.store.dumpState();
    const [fixture] = state.indexFixturesByTestResult[md5("new")];
    const [local] = state.indexAttachmentByFixture[fixture];
    expect(state.fixtures[fixture].steps).toMatchObject([{ link: { id: local, missed: false } }]);
    const [original] = await report.store.attachmentsByTrId(md5("old"));
    expect(await (await report.store.attachmentContentById(original.id))?.asUtf8String()).toBe("restored");
    expect(await (await report.store.attachmentContentById(local))?.asUtf8String()).toBe("setup");
    await report.done();
  });

  it.each(["unused first", "unused last"])(
    "resolves a global link when another dump has only unused metadata (%s)",
    async (order) => {
      const { dir, input, source } = await createAttachmentDump();
      const unused = join(dir, "unused");
      const producer = new AllureReport(await resolveConfig({ dump: unused }, { plugins: {} }));
      await producer.start();
      await writeFile(join(dir, source), "unused");
      await producer.readFile(join(dir, source));
      await producer.done();
      await unlink(join(dir, source));

      const report = new AllureReport(await resolveConfig({}, { plugins: {} }));
      await report.restoreState(order === "unused first" ? [`${unused}.zip`, input] : [input, `${unused}.zip`]);
      await report.start();
      const globalId = await addGlobalAttachment(report, dir, source);
      const content = await report.store.attachmentContentById(globalId);
      expect(await content?.asUtf8String()).toBe("restored");
      await report.done();
    },
  );

  it.each([true, false])(
    "does not fill a legacy global without a body from another dump (legacy first: %s)",
    async (legacyFirst) => {
      const { dir, input, source } = await createAttachmentDump();
      const legacy = join(dir, "legacy.zip");
      const current = join(dir, "current.zip");
      const id = md5(source);
      for (const path of [legacy, current]) {
        const used = path === current;
        const log = { id, originalFileName: source, name: used ? "current" : "legacy", used, missed: false };
        await writeDumpZip(path, used ? [{ name: id, data: Buffer.from("current") }] : [], {
          [AllureStoreDumpFiles.GlobalAttachments]: JSON.stringify([id]),
          [AllureStoreDumpFiles.Attachments]: JSON.stringify({ [id]: log }),
        });
      }
      const report = new AllureReport(await resolveConfig({}, { plugins: {} }));
      await report.restoreState(legacyFirst ? [legacy, current, input] : [input, current, legacy]);
      await report.start();
      const [test] = await report.store.allTestResults();
      const [attachment] = await report.store.attachmentsByTrId(test.id);
      const body = await report.store.attachmentContentById(attachment.id);
      expect(await body?.asUtf8String()).toBe("restored");

      const logs = await report.store.allGlobalAttachments();
      expect(logs.map(({ name }) => name).sort()).toEqual(["current", "legacy"]);
      for (const log of logs) {
        const file = await report.store.attachmentContentById(log.id);
        expect(await file?.asUtf8String()).toBe(log.name === "current" ? "current" : undefined);
      }
      await report.done();
    },
  );

  it("keeps global logs separate across dumps, local files and a second restore", async () => {
    const dir = await tempDir();
    const source = "log-attachment.txt";
    const addLog = async (report: AllureReport, name: string) => {
      const input = await tempDir();
      await writeFile(join(input, source), name);
      await writeFile(
        join(input, "logs-globals.json"),
        JSON.stringify({ attachments: [{ name, source, type: "text/plain" }] }),
      );
      await report.readDirectory(input);
    };
    for (const name of ["alpha", "beta"]) {
      const producer = new AllureReport(await resolveConfig({ dump: join(dir, name) }, { plugins: {} }));
      await producer.start();
      await addLog(producer, name);
      await producer.done();
    }

    const checkLogs = async (report: AllureReport, names: string[]) => {
      const logs = await report.store.allGlobalAttachments();
      expect(logs.map(({ name }) => name)).toEqual(names);
      expect(new Set(logs.map(({ id }) => id)).size).toBe(names.length);
      for (const log of logs) {
        const file = await report.store.attachmentContentById(log.id);
        expect(await file?.asUtf8String()).toBe(log.name);
      }
    };

    const merged = new AllureReport(await resolveConfig({ dump: join(dir, "merged") }, { plugins: {} }));
    await merged.restoreState([join(dir, "alpha.zip"), join(dir, "beta.zip")]);
    await merged.start();
    await checkLogs(merged, ["alpha", "beta"]);
    await addLog(merged, "local");
    await checkLogs(merged, ["alpha", "beta", "local"]);
    await merged.done();

    const restored = new AllureReport(await resolveConfig({}, { plugins: {} }));
    await restored.start();
    await addLog(restored, "first");
    await restored.restoreState([join(dir, "merged.zip")]);
    await checkLogs(restored, ["first", "alpha", "beta", "local"]);
    await restored.done();
  });

  it("keeps each test and fixture attachment when separate dumps use the same source names", async () => {
    const dir = await tempDir();
    const names = ["alpha", "beta"];
    const proof = { name: "proof", source: "proof-attachment.txt" };
    const setup = { name: "setup", source: "setup-attachment.txt" };
    for (const [name, body] of [
      ["alpha", "alpha"],
      ["beta", "beta"],
      ["beta", "old"],
    ] as const) {
      const input = await tempDir();
      await writeFile(join(input, proof.source), body);
      await writeFile(join(input, setup.source), `setup ${body}`);
      await writeFile(
        join(input, "test-result.json"),
        JSON.stringify({ uuid: name, name, status: "passed", steps: [{ name: "step", attachments: [proof] }] }),
      );
      const producer = new AllureReport(await resolveConfig({ dump: join(dir, body) }, { plugins: {} }));
      await producer.start();
      await producer.readDirectory(input);
      await producer.store.visitTestFixtureResult(
        {
          uuid: "setup",
          type: "before",
          name,
          testResults: [name],
          steps: [{ type: "attachment", name: setup.name, originalFileName: setup.source }],
        },
        { readerId: "fixture-reader" },
      );
      await producer.done();
    }

    const unused = join(dir, "unused.zip");
    const id = md5(setup.source);
    const lost = md5(proof.source);
    await writeDumpZip(unused, [], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify({ lost: { id: "lost", name: "lost", steps: [] } }),
      [AllureStoreDumpFiles.IndexAttachmentsByTestResults]: JSON.stringify({ lost: [lost] }),
      [AllureStoreDumpFiles.Attachments]: JSON.stringify({
        [id]: { id, originalFileName: setup.source, used: false },
        [lost]: { id: lost, originalFileName: proof.source, used: false },
      }),
    });
    const dump = join(dir, "merged");
    const merged = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    await merged.restoreState([...names.map((name) => join(dir, `${name}.zip`)), unused]);
    await merged.start();
    const [alias] = merged.store.dumpState().indexAttachmentByTestResult[md5("beta")];
    await merged.done();

    const restored = new AllureReport(await resolveConfig({}, { plugins: {} }));
    await restored.restoreState([join(dir, "old.zip"), `${dump}.zip`]);
    await restored.start();
    const { store } = restored;
    const state = store.dumpState();
    const missing = await store.attachmentsByTrId("lost");
    expect(missing).toMatchObject([{ missed: true }]);
    expect(await store.attachmentContentById(missing[0].id)).toBeUndefined();
    for (const name of names) {
      const testId = md5(name);
      const [proofId] = state.indexAttachmentByTestResult[testId];
      expect(state.indexAttachmentByTestResult[testId]).toHaveLength(1);
      expect(state.indexFixturesByTestResult[testId]).toHaveLength(1);
      const [fixtureId] = state.indexFixturesByTestResult[testId];
      expect(state.indexAttachmentByFixture[fixtureId]).toHaveLength(1);
      const [setupId] = state.indexAttachmentByFixture[fixtureId];
      expect(state.testResults[testId].steps).toMatchObject([{ steps: [{ link: { id: proofId } }] }]);
      expect(state.fixtures[fixtureId]).toMatchObject({
        name,
        testResultIds: [testId],
        steps: [{ link: { id: setupId } }],
      });
      const proofFile = await store.attachmentContentById(proofId);
      const setupFile = await store.attachmentContentById(setupId);
      expect(await proofFile?.asUtf8String()).toBe(name);
      expect(await setupFile?.asUtf8String()).toBe(`setup ${name}`);
    }
    await restoreWithCorruptAttachment(restored, `${dump}.zip`, alias);
    const updated = await store.attachmentsByTrId(md5("beta"));
    expect(updated).toMatchObject([{ missed: true }]);
    expect(await store.attachmentContentById(updated[0].id)).toBeUndefined();
    const [healthy] = await store.attachmentsByTrId(md5("alpha"));
    const file = await store.attachmentContentById(healthy.id);
    expect(await file?.asUtf8String()).toBe("alpha");
    await restored.done();
  });

  it("keeps legacy owners independent when an older writer shared one attachment ID", async () => {
    const { report, input, attachmentId: id } = await startRestoredReport();
    const { attachments, testResults } = report.store.dumpState();
    const old = testResults[md5("old")];
    const other = { ...old, id: "other" };
    const legacy = tempZipPath();
    await writeDumpZip(legacy, [{ name: id, data: Buffer.from("shared") }], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify({ other, [old.id]: old }),
      [AllureStoreDumpFiles.Attachments]: JSON.stringify(attachments),
      [AllureStoreDumpFiles.IndexAttachmentsByTestResults]: JSON.stringify({ other: [id], [old.id]: [id] }),
    });
    const body = async (store: AllureStore, owner: string) => {
      const links = await store.attachmentsByTrId(owner);
      expect(links).toHaveLength(1);
      return (await store.attachmentContentById(links[0].id))?.asUtf8String();
    };

    await report.restoreState([legacy]);
    expect(await body(report.store, old.id)).toBe("shared");
    await report.done();

    const fresh = new AllureReport(await resolveConfig({}, { plugins: {} }));
    await fresh.restoreState([legacy, input]);
    await fresh.start();
    expect(await body(fresh.store, old.id)).toBe("restored");
    expect(await body(fresh.store, other.id)).toBe("shared");
    await fresh.done();
  });

  it("rejects an array of test results before remapping colliding attachments", async () => {
    const { report, attachmentId, source } = await startRestoredReport();
    const invalid = tempZipPath();
    await writeDumpZip(invalid, [{ name: attachmentId, data: Buffer.from("other") }], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify([{ id: "other", name: "other", steps: [] }]),
      [AllureStoreDumpFiles.Attachments]: JSON.stringify({
        [attachmentId]: { id: attachmentId, originalFileName: source, used: true },
      }),
      [AllureStoreDumpFiles.IndexAttachmentsByTestResults]: JSON.stringify({ other: [attachmentId] }),
    });
    const errors = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    await report.restoreState([invalid]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("testResults must be an object"));
    expect(await report.store.allTestResults()).toMatchObject([{ id: md5("old") }]);
    await report.done();
  });

  it("keeps fixtures with their own tests when readers reuse a fixture UUID", async () => {
    const config = await resolveConfig({}, { plugins: {} });
    const merged = new AllureReport(config);
    const tests = ["one", "two"];
    for (const name of tests) {
      const { store } = new AllureReport(config);
      const reader = { readerId: name };
      await store.visitTestResult({ uuid: name, name, status: "passed" }, reader);
      await store.visitTestFixtureResult({ uuid: "setup", type: "before", name, testResults: [name] }, reader);
      await merged.store.restoreState(store.dumpState());
    }

    const related = await merged.store.relatedByTestResultIds(tests.map(md5));
    for (const name of tests) {
      expect(related.fixturesByTrId.get(md5(name))).toMatchObject([{ name, testResultIds: [md5(name)] }]);
    }
  });

  it("waits for an in-flight restore and keeps later restores available until a successful dump", async () => {
    const input = tempZipPath();
    const output = join(await tempDir(), "out");
    const dump = join(output, "merged");
    await mkdir(output);
    const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    await report.start();

    await step("finish a restore already in progress when done starts", async () => {
      await writeAttachmentDump(input, "evidence", "restored");
      const dir = await withDumpTempDir(() => Promise.all([report.restoreState([input]), report.done()]));
      await expectDumpAttachment(`${dump}.zip`, "evidence", "restored");
      expect(await readdir(dir)).toEqual([]);
    });

    await step("retry a failed dump with the only remaining copy of a late restore", async () => {
      await writeAttachmentDump(input, "evidence", "late");
      const dir = await restoreInTempDir(report, [input]);
      await unlink(input);
      await rm(output, { recursive: true });
      await expect(report.dumpState()).rejects.toMatchObject({ code: "ENOENT" });
      await mkdir(output);
      await report.dumpState();
      await expectDumpAttachment(`${dump}.zip`, "evidence", "late");
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it("finishes other plugins and cleans up restored attachments after a report plugin fails", async () => {
    const input = tempZipPath();
    await writeAttachmentDump(input, "proof", "ready");
    class FailingReport {
      async done() {
        throw new Error("report write failed");
      }
    }
    const config = await resolveConfig({ output: await tempDir() }, { plugins: {} });
    let content: string | undefined;
    const consumer = {
      async done(_: PluginContext, store: AllureStore) {
        const file = await store.attachmentContentById("proof");
        content = await file?.asUtf8String();
      },
    };
    const report = new AllureReport({
      ...config,
      plugins: [
        { id: "site", enabled: true, options: {}, plugin: new FailingReport() },
        { id: "consumer", enabled: true, options: {}, plugin: consumer },
      ],
    });
    const dir = await restoreInTempDir(report, [input]);
    await report.start();
    await expect(report.done()).resolves.toEqual({ failed: true });

    expect(content).toBe("ready");
    expect(await readdir(dir)).toEqual([]);
  });

  it("removes temporary files after writing a new dump from restored attachments", async () => {
    const dir = await tempDir();
    const dump = join(dir, "merged");
    const inputs = [join(dir, "first.zip"), join(dir, "second.zip")];

    for (const [index, path] of inputs.entries()) {
      await writeAttachmentDump(path, `attachment-${index}`, `content ${index}`);
    }

    const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    const restoreDir = await restoreInTempDir(report, inputs);
    await report.start();

    await step("keep restored attachments available after an intermediate dump", async () => {
      await report.dumpState();
      await unlink(`${dump}.zip`);
      const restored = await report.store.attachmentContentById("attachment-0");
      await expect(restored!.asUtf8String()).resolves.toBe("content 0");
    });

    await report.done();

    const verifyMerged = async () => {
      await expectDumpAttachment(`${dump}.zip`, "attachment-0", "content 0");
      await expectDumpAttachment(`${dump}.zip`, "attachment-1", "content 1");
    };
    await verifyMerged();
    expect(await readdir(restoreDir)).toEqual([]);

    await step("reuse the last successful dump once both inputs have been removed", async () => {
      await Promise.all(inputs.map((path) => unlink(path)));
      await report.dumpState();
      await verifyMerged();
    });
  });

  it.each(["updated first", "updated last"])(
    "recovers each attachment independently after a failed final dump (%s)",
    async (order) => {
      const dir = await tempDir();
      const dump = join(dir, "merged");
      const a = join(dir, "a.zip");
      const b = join(dir, "b.zip");
      const update = join(dir, "update.zip");
      await writeAttachmentDump(a, "a", "old");
      const source = "b-attachment.txt";
      const bId = md5(source);
      await writeAttachmentDump(b, bId, "only", source);
      await writeAttachmentDump(update, "a", "new");
      const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
      const restoreDir = await restoreInTempDir(report, order === "updated first" ? [a, b] : [b, a]);
      await report.start();
      await report.dumpState();
      await expectDumpAttachment(`${dump}.zip`, "a", "old");
      await expectDumpAttachment(`${dump}.zip`, bId, "only");
      const globalId = await addGlobalAttachment(report, dir, source);

      // Only the input has the new A. Only the previous dump still has B.
      const updateDir = await restoreInTempDir(report, [update]);
      await unlink(b);
      const entry = failDumpEntry(AllureStoreDumpFiles.TestResults, new Error("metadata error"));
      await expect(report.done()).rejects.toThrow("metadata error");
      entry.mockRestore();
      expect(await readdir(restoreDir)).toEqual([]);
      expect(await readdir(updateDir)).toEqual([]);

      await report.dumpState();
      await expectDumpAttachment(`${dump}.zip`, "a", "new");
      await expectDumpAttachment(`${dump}.zip`, bId, "only");
      await expectDumpAttachment(`${dump}.zip`, globalId, "only");
    },
  );

  it.each(["succeeds", "fails"])("publishes in-flight dumps in order when the final write %s", async (outcome) => {
    const { report, dir, dump, restoreDir, attachmentId } = await startRestoredReport();
    const release = Promise.withResolvers<() => void>();
    // Pause after serializing the old state, before publishing its ZIP.
    vi.spyOn(ZipWriteStream.prototype, "finalize").mockImplementationOnce(function (this: ZipWriteStream) {
      release.resolve(() => this.finalize());
    });
    const first = report.dumpState();
    const resume = await release.promise;
    const next = join(dir, "new-result.json");
    await writeFile(next, JSON.stringify({ uuid: "new", name: "additional", status: "passed" }));
    await report.readFile(next);

    const attachments = await report.store.allAttachments();
    const error = new Error("final dump failed");
    const publishedAtRead: string[][] = [];
    vi.spyOn(report.store, "allAttachments").mockImplementation(async () => {
      const previous = new ZipReadStream.async({ file: `${dump}.zip` });
      try {
        const results = JSON.parse((await previous.entryData(AllureStoreDumpFiles.TestResults)).toString());
        publishedAtRead.push(
          Object.values<TestResult>(results)
            .map((test) => test.name)
            .sort(),
        );
      } finally {
        await previous.close();
      }
      if (outcome === "fails" && publishedAtRead.length === 2) {
        throw error;
      }
      return attachments;
    });

    const second = report.dumpState();
    const done = report.done();
    resume();
    await Promise.all([first, second, outcome === "fails" ? expect(done).rejects.toBe(error) : done]);

    expect(publishedAtRead).toEqual([["original"], ["additional", "original"]]);
    const restored = new AllureReport(await resolveConfig({}, { plugins: {} }));
    await restoreInTempDir(restored, [`${dump}.zip`]);
    expect((await restored.store.allTestResults()).map((test) => test.name).sort()).toEqual(["additional", "original"]);
    await expect((await restored.store.attachmentContentById(attachmentId))!.asUtf8String()).resolves.toBe("restored");
    expect(await readdir(restoreDir)).toEqual([]);
  });

  it("rejects competing operations during finalization and allows a fresh dump after cleanup", async () => {
    const { report, dir, dump, source, input, attachmentId } = await startRestoredReport();
    const globalId = await addGlobalAttachment(report, dir, source);

    const [done, ...competing] = await Promise.allSettled([
      report.done(),
      report.done(),
      report.dumpState(),
      report.restoreState([input]),
    ]);
    expect(done.status).toBe("fulfilled");
    for (const attempt of competing) {
      expect(attempt).toMatchObject({
        status: "rejected",
        reason: expect.objectContaining({ message: expect.stringContaining("finalization") }),
      });
    }

    await unlink(`${dump}.zip`);
    await report.dumpState();
    await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
    await expectDumpAttachment(`${dump}.zip`, globalId, "restored");
  });

  it("can recover a nested dump after failed publication and cleanup", async () => {
    const dir = await tempDir();
    const nested = join(dir, "inner.zip");
    const input = join(dir, "artifact.zip");
    const dump = join(dir, "out");
    const path = `${dump}.zip`;
    const id = "nested-attachment";
    await writeAttachmentDump(nested, id, "inside");
    await writeZip(input, [{ name: "run/dump.zip", data: await readFile(nested) }]);
    await unlink(nested);
    const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    const restoreDir = await restoreInTempDir(report, [input]);
    await report.start();
    await mkdir(path);
    await expect(report.done()).rejects.toMatchObject({
      code: expect.stringMatching(/^(EISDIR|ENOTDIR|EEXIST|EPERM|EACCES)$/),
    });
    expect(await readdir(restoreDir)).toEqual([]);
    await rm(path, { recursive: true });
    vi.stubEnv("TMPDIR", restoreDir);
    vi.stubEnv("TEMP", restoreDir);
    try {
      const original = await readFile(input);
      await writeFile(input, "bad original ZIP");
      await expect(report.dumpState()).rejects.toThrow("Bad archive");
      expect(existsSync(path)).toBe(false);
      expect(await readdir(restoreDir)).toEqual([]);
      await writeFile(input, original);
      await report.dumpState();
    } finally {
      vi.unstubAllEnvs();
    }
    await expectDumpAttachment(path, id, "inside");
    expect(await readdir(restoreDir)).toEqual([]);
  });

  it("keeps both reports' attachments available to their exit listeners", async () => {
    const dir = await tempDir();
    await writeAttachmentDump(join(dir, "input.zip"), "evidence", "original");
    const script = `
import { copyFileSync } from "node:fs";
import { AllureReport, resolveConfig } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
for (const dump of ["first", "second"]) {
  const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
  await report.restoreState(["input.zip"]);
  await report.start();
  const file = await report.store.attachmentContentById("evidence");
  const ack = Promise.withResolvers();
  process.once("exit", () => {
    copyFileSync(file.path, dump);
    ack.resolve();
  });
  report.realtimeSubscriber.onGlobalExitCode(() => ack.promise);
  report.realtimeDispatcher.sendGlobalExitCode({ original: 0 });
  await report.done();
}
`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir },
      timeout: 10_000,
    });
    for (const name of ["first", "second"]) {
      expect(await readFile(join(dir, name), "utf8")).toBe("original");
    }
    expect((await readdir(dir)).filter((name) => name.startsWith("input"))).toEqual(["input.zip"]);
  }, 15_000);

  it("handles a disk error while rereading a deflated attachment without crashing the process", async () => {
    const dir = await tempDir();
    await writeAttachmentDump(join(dir, "input.zip"), "evidence", "original");

    // An unhandled error in the ZIP source stream terminates Node even inside try/catch.
    const script = `
import assert from "node:assert/strict";
import fs from "node:fs";
import { AllureReport, resolveConfig } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
const report = new AllureReport(await resolveConfig({ dump: "out" }, { plugins: {} }));
await report.restoreState(["input.zip"]);
await report.start();
await report.done();

const zip = fs.readFileSync("out.zip");
assert.equal(zip.readUInt16LE(8), 8);
const payload = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
const read = fs.read;
let errors = 0;
fs.read = function (fd, buffer, offset, length, position, callback) {
  if (position === payload) {
    errors++;
    return process.nextTick(callback, Object.assign(new Error("read failed"), { code: "EIO" }), 0, buffer);
  }
  return read.apply(this, arguments);
};
await report.dumpState(); // The original input still has a good copy.
assert.equal(errors, 1);
fs.renameSync("out.zip", "input.zip");
await assert.rejects(report.dumpState(), { code: "EIO" });
assert.equal(errors, 2);
`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, timeout: 10_000 });
    await expectDumpAttachment(join(dir, "input.zip"), "evidence", "original");
    expect(await readdir(dir)).toEqual(["input.zip"]);
  }, 15_000);

  it("rejects a changed input instead of publishing different bytes under the same attachment id", async () => {
    const { report, dir, dump, input, attachmentId } = await startRestoredReport();
    await report.done();
    const original = await readFile(input);
    await unlink(`${dump}.zip`);
    await writeDumpZip(input, [{ name: attachmentId, data: Buffer.from("replaced") }]);
    await expect(report.dumpState()).rejects.toThrow(attachmentId);
    expect(await report.store.attachmentById(attachmentId)).toMatchObject({ missed: false });
    expect(existsSync(`${dump}.zip`)).toBe(false);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await writeFile(input, original);
    await report.dumpState();
    await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
  });

  it.each(["direct", "after an await", "sibling", "batch"])(
    "keeps restored files until the listener that awaits done can finish (%s)",
    async (mode) => {
      const { report, restoreDir, attachmentId, dir } = await startRestoredReport();
      const file = (await report.store.attachmentContentById(attachmentId))!;
      const copy = join(dir, "copy.txt");
      const copied = Promise.withResolvers<void>();
      let finishing: ReturnType<typeof report.done> | undefined;
      if (mode === "sibling") {
        report.realtimeSubscriber.onGlobalExitCode(() => {
          finishing = report.done();
        });
      }

      const listener = async () => {
        try {
          if (mode === "after an await" || mode === "batch") {
            await report.store.allTestResults();
          }
          await (finishing ?? report.done());
          await file.writeTo(copy);
          copied.resolve();
        } catch (error) {
          copied.reject(error);
        }
      };
      if (mode === "batch") {
        report.realtimeSubscriber.onTestResults(listener, { maxTimeout: 0 });
        report.realtimeDispatcher.sendTestResult("additional");
      } else {
        report.realtimeSubscriber.onGlobalExitCode(listener);
        report.realtimeDispatcher.sendGlobalExitCode({ original: 0 });
      }
      await copied.promise;
      await expect(readFile(copy, "utf8")).resolves.toBe("restored");
      await vi.waitFor(async () => expect(await readdir(restoreDir)).toEqual([]));
    },
  );

  it("rejects a blocked checkpoint when the ZIP output fails and retries after the directory is created", async () => {
    const output = join(await tempDir(), "absent");
    const { report, dir, dump, restoreDir, attachmentId } = await startRestoredReport({ dumpDir: output });
    const result = join(dir, "large-result.json");
    // Exceed the ZIP stream's buffers even after compression.
    const description = randomBytes(256 * 1024).toString("hex");
    await writeFile(result, JSON.stringify({ uuid: "one", name: "large", status: "passed", description }));
    await report.readFile(result);
    await expect(report.dumpState()).rejects.toMatchObject({ code: "ENOENT" });
    await expect((await report.store.attachmentContentById(attachmentId))!.asUtf8String()).resolves.toBe("restored");
    await mkdir(output);
    await report.done();

    await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
    expect(await readdir(restoreDir)).toEqual([]);
    const zip = new ZipReadStream.async({ file: `${dump}.zip` });
    try {
      const data = await zip.entryData(AllureStoreDumpFiles.TestResults);
      const results = Object.values(JSON.parse(data.toString()));
      expect(results).toHaveLength(2);
      expect(results).toContainEqual(expect.objectContaining({ name: "large", description }));
    } finally {
      await zip.close();
    }
  });

  it("keeps a failed checkpoint separate from the final dump without marking the attachment missed", async () => {
    const { report, dump, attachmentId, restoreDir } = await startRestoredReport();
    const failure = new Error("archive failed during attachment");
    vi.spyOn(ZipWriteStream.prototype, "entry").mockImplementationOnce(function (this: ZipWriteStream) {
      this.destroy(failure);
      return this;
    });
    const checkpoint = report.dumpState();
    const done = report.done();
    await expect(checkpoint).rejects.toBe(failure);
    expect(await report.store.attachmentById(attachmentId)).toMatchObject({ missed: false });
    await done;
    await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
    expect(await readdir(restoreDir)).toEqual([]);
  });

  it("retries a failed publication from the original result directory", async () => {
    const dir = await tempDir();
    const dump = join(dir, "report");
    const source = "keep-attachment.txt";
    await writeFile(join(dir, source), "original");
    await writeFile(
      join(dir, "test-result.json"),
      JSON.stringify({
        uuid: "one",
        name: "one",
        status: "passed",
        attachments: [{ name: "evidence", source }],
      }),
    );
    const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    await report.start();
    await report.readDirectory(dir);
    const path = `${dump}.zip`;
    await mkdir(path);
    await expect(report.done()).rejects.toMatchObject({
      code: expect.stringMatching(/^(EISDIR|ENOTDIR|EEXIST|EPERM|EACCES)$/),
    });
    await rm(path, { recursive: true });
    await report.dumpState();
    await expectDumpAttachment(path, md5(source), "original");
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("finishes copying restored attachments for the live agent before writing the final dump", async () => {
    const outputDir = await tempDir();
    const { report, dir, restoreDir, attachmentId } = await startRestoredReport({ agentOutputDir: outputDir });

    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const file = (await report.store.attachmentContentById(attachmentId))!;
    const writeTo = file.writeTo.bind(file);
    const copied = vi.fn();
    vi.spyOn(file, "writeTo").mockImplementationOnce(async (path) => {
      started.resolve();
      await resume.promise;
      await writeTo(path);
      copied();
    });
    const next = join(dir, "new-result.json");
    await writeFile(next, JSON.stringify({ uuid: "new", name: "additional", status: "passed" }));
    await report.readFile(next);
    await started.promise;

    const readForDump = vi.spyOn(report.store, "attachmentContentById");
    const close = vi.spyOn(RealtimeUpdateScheduler.prototype, "close");
    const done = report.done();
    // Let the scheduled watch update finish before releasing the copy. Otherwise its delay hides a missing wait.
    await close.mock.results[0].value;
    await setImmediate();
    resume.resolve();
    await done;

    expect(readForDump).toHaveBeenCalledWith(attachmentId);
    expect(copied).toHaveBeenCalledBefore(readForDump);
    const pages = join(outputDir, "tests", "default");
    const names = (await readdir(pages)).filter((name) => name.endsWith(".md"));
    const markdown = await Promise.all(names.map((name) => readFile(join(pages, name), "utf8")));
    const link = markdown.join("\n").match(/\[evidence\]\(([^)]+)\)/)?.[1];
    expect(link).toBeDefined();
    await expect(readFile(join(pages, link!), "utf8")).resolves.toBe("restored");
    expect(await readdir(restoreDir)).toEqual([]);
  });

  const failDumpEntry = (name: string, error: Error) => {
    const originalEntry = ZipWriteStream.prototype.entry;
    return vi.spyOn(ZipWriteStream.prototype, "entry").mockImplementation(function (
      this: ZipWriteStream,
      source: Parameters<typeof originalEntry>[0],
      data: Parameters<typeof originalEntry>[1],
      callback: Parameters<typeof originalEntry>[2],
    ) {
      if (data?.name === name) {
        callback?.(error);
        return this;
      }
      return originalEntry.call(this, source, data, callback);
    });
  };

  it.each(["source disappears", "entry write fails"])(
    "marks only the indexed attachment missed when its %s",
    async (failure) => {
      const dir = await tempDir();
      const dump = join(dir, "dump");
      const source = "one-attachment.txt";
      const path = join(dir, source);
      const id = md5(source);
      const config = await resolveConfig({ name: "Allure Report", output: join(dir, "report") });
      const report = new AllureReport({ ...config, dump });

      await step("index a test with a readable attachment", async () => {
        await writeFile(path, "attachment body");
        await report.start();
        await report.store.visitAttachmentFile(new PathResultFile(path, source));
        await report.store.visitTestResult(
          {
            uuid: "one",
            name: "one",
            fullName: "one",
            status: "passed",
            steps: [{ type: "attachment", name: "evidence", originalFileName: source, contentType: "text/plain" }],
          },
          { readerId: "report.dumpRestore.test.ts" },
        );
        await expect((await report.store.attachmentContentById(id))!.asUtf8String()).resolves.toBe("attachment body");
        await attachment("indexed attachment", JSON.stringify({ id, source, failure }), "application/json");
      });

      if (failure === "source disappears") {
        await unlink(path);
      } else {
        failDumpEntry(id, new Error("zip entry write failed"));
      }
      await expect(report.done()).resolves.toEqual({ failed: false });
      await step("restore the dump and verify missed attachment metadata", async () => {
        const restored = new AllureReport(config);
        await restoreInTempDir(restored, [`${dump}.zip`]);
        const link = await restored.store.attachmentById(id);
        await attachment("restored attachment", JSON.stringify(link), "application/json");
        expect(link).toMatchObject({ id, originalFileName: source, missed: true, used: true });
        expect(link).not.toHaveProperty("contentLength");
        await expect(restored.store.attachmentContentById(id)).resolves.toBeUndefined();
      });
    },
  );

  it.each(["info", "verbose", "error"] as const)(
    "summarizes missing dump attachments at %s log level",
    async (level) => {
      const dir = await tempDir();
      const report = new AllureReport({
        ...(await resolveConfig({ name: "Allure Report", output: join(dir, "report") })),
        dump: join(dir, "dump"),
      });
      const warn = vi.spyOn(nodeConsole, "warn").mockImplementation(() => {});
      const debug = vi.spyOn(nodeConsole, "debug").mockImplementation(() => {});
      const previousLevel = getGlobalLogLevel();

      try {
        setGlobalLogLevel(level);
        await step("index twenty attachment paths whose source files are missing", async () => {
          await report.start();
          for (let index = 0; index < 20; index++) {
            await report.store.visitAttachmentFile(new PathResultFile(join(dir, `${index}-attachment.txt`)));
          }
          await report.store.visitTestResult(
            {
              name: "missing attachment sources",
              status: "passed",
              steps: Array.from({ length: 20 }, (_, index) => ({
                type: "attachment" as const,
                name: `attachment ${index}`,
                originalFileName: `${index}-attachment.txt`,
              })),
            },
            { readerId: "dump-logging" },
          );
        });

        await step("write a readable dump with bounded warnings and optional verbose details", async () => {
          await report.done();
          expect(warn).toHaveBeenCalledTimes(level === "error" ? 0 : 1);
          if (level !== "error") {
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("Skipped 20 attachments while writing dump"));
          }
          expect(debug).toHaveBeenCalledTimes(level === "verbose" ? 20 : 0);
          const restoredReport = new AllureReport(await resolveConfig({ name: "Allure Report" }));
          await restoredReport.restoreState([join(dir, "dump.zip")]);
          const attachments = await restoredReport.store.allAttachments({ includeMissed: true });
          expect(attachments).toHaveLength(20);
          expect(attachments.every((entry) => entry.missed)).toBe(true);
        });
      } finally {
        setGlobalLogLevel(previousLevel);
      }
    },
  );

  it.each(["first write", "lost checkpoint"])(
    "keeps the only copy for retry on metadata failure (%s)",
    async (mode) => {
      const { report, dump, input, restoreDir, attachmentId } = await startRestoredReport();
      const currentDir = await restoreInTempDir(report, [input]);
      if (mode === "lost checkpoint") {
        await report.dumpState();
        await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
        await unlink(`${dump}.zip`);
      }
      await unlink(input);
      const entry = failDumpEntry(AllureStoreDumpFiles.TestResults, new Error("metadata entry write failed"));

      await step("reject the dump without publishing the final zip", async () => {
        await expect(report.done()).rejects.toThrow(
          `Failed to write dump entry "${AllureStoreDumpFiles.TestResults}": metadata entry write failed`,
        );
        expect(existsSync(`${dump}.zip`)).toBe(false);
        expect(await readdir(restoreDir)).toEqual([]);
        const file = await report.store.attachmentContentById(attachmentId);
        await expect(file!.asUtf8String()).resolves.toBe("restored");
      });

      entry.mockRestore();
      await report.dumpState();
      await expectDumpAttachment(`${dump}.zip`, attachmentId, "restored");
      expect(await readdir(currentDir)).toEqual([]);
    },
  );

  it("writes external check results to the unified quality gate dump entry", async () => {
    const dumpPath = join(tmpdir(), `allure-check-dump-${randomBytes(8).toString("hex")}`);
    const zipPath = `${dumpPath}.zip`;
    const checkResult = {
      key: "Lint",
      status: "passed" as const,
      source: { type: "command" as const, command: "npm run lint" },
      details: {
        message: "lint ok",
      },
    };

    zipPaths.push(zipPath);

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
      plugins: [],
    });

    await report.start();
    await report.store.addQualityGateResult(checkResult);
    await report.done();

    const archive = new ZipReadStream.async({
      file: zipPath,
    });

    try {
      const qualityGateResultsEntry = await archive.entryData(AllureStoreDumpFiles.QualityGateResults);
      const resolutionIssueIndexEntry = await archive.entryData(AllureStoreDumpFiles.IndexTestResultsByResolutionIssue);

      expect(JSON.parse(qualityGateResultsEntry.toString("utf8"))).toEqual([checkResult]);
      expect(JSON.parse(resolutionIssueIndexEntry.toString("utf8"))).toEqual({});
    } finally {
      await archive.close();
    }
  });

  it("round-trips canonical parameter, retry, and test-case hashes through JSON dumps", async () => {
    const dumpPath = join(tmpdir(), `allure-parameter-dump-${randomBytes(8).toString("hex")}`);
    const zipPath = `${dumpPath}.zip`;
    zipPaths.push(zipPath);
    const parameterSets = [
      undefined,
      [],
      [{ name: "", value: null }],
      [{ name: 1, value: "nonstring name" }],
      [{ name: "empty", value: "" }],
      [{ name: "null", value: null }],
      [{ name: "excluded", value: "ignored", excluded: true }],
      [
        { name: "hidden", value: "hidden-value", hidden: true },
        { name: "masked", value: "masked-value", masked: true },
      ],
      [
        { name: "duplicate", value: "first" },
        { name: "duplicate", value: "second" },
      ],
      [
        { name: "utf8", value: "Привет 🌍" },
        { name: "order", value: "second" },
      ],
      [
        { name: "order", value: "second" },
        { name: "utf8", value: "Привет 🌍" },
      ],
      [{ name: "adapter", value: "override" }],
    ];
    const config = await resolveConfig({ name: "Allure Report" });
    const source = new AllureReport({ ...config, dump: dumpPath, plugins: [] });

    await source.start();
    for (const [index, parameters] of parameterSets.entries()) {
      await source.store.visitTestResult(
        {
          name: `parameters ${index}`,
          testId: `parameters-${index}`,
          parameters,
          ...(index === parameterSets.length - 1 ? { parametersHash: "adapter-override" } : {}),
        } as unknown as RawTestResult,
        { readerId: "report.dumpRestore.test.ts" },
      );
    }
    const beforeRestore = await source.store.allTestResults({ includeRetries: true });
    const expected = Object.fromEntries(
      parameterSets.map((parameters, index) => [
        `parameters ${index}`,
        {
          parametersHash: calculateParametersHash(parameters as never),
          testCaseHash: md5(`parameters-${index}`),
        },
      ]),
    );
    const expectedHashes = Object.fromEntries(
      Object.entries(expected).map(([name, hashes]) => [
        name,
        expect.objectContaining({ ...hashes, retryHash: `${hashes.testCaseHash}.${hashes.parametersHash}` }),
      ]),
    );

    expect(Object.fromEntries(beforeRestore.map((tr) => [tr.name, tr]))).toEqual(
      expect.objectContaining(expectedHashes),
    );
    await source.done();

    const archive = new ZipReadStream.async({ file: zipPath });
    let serializedTestResults: Record<
      string,
      { name: string; parametersHash: string; retryHash: string; testCaseHash: string }
    >;
    try {
      serializedTestResults = JSON.parse(
        (await archive.entryData(AllureStoreDumpFiles.TestResults)).toString("utf8"),
      ) as typeof serializedTestResults;
    } finally {
      await archive.close();
    }
    expect(Object.fromEntries(Object.values(serializedTestResults).map((tr) => [tr.name, tr]))).toEqual(
      expect.objectContaining(expectedHashes),
    );

    const restored = new AllureReport(config);
    await restored.restoreState([zipPath]);
    expect(await restored.store.allTestResults({ includeRetries: true })).toEqual(beforeRestore);
  });

  it("preserves metadata through dump and restore", async () => {
    const dumpPath = join(tmpdir(), `allure-metadata-dump-${randomBytes(8).toString("hex")}`);
    const zipPath = `${dumpPath}.zip`;
    const environment = [{ name: "browser", values: ["chrome"] }];

    zipPaths.push(zipPath);

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
      plugins: [],
    });

    await report.start();
    await report.store.visitMetadata({ allure_environment: environment });
    await report.done();

    const restoredReport = new AllureReport(config);

    await restoredReport.restoreState([zipPath]);

    expect(await restoredReport.store.metadataByKey("allure_environment")).toEqual(environment);
  });

  it("keeps ingest order across multiple dumps when resolving which retry attempt is primary", async () => {
    const makeTr = (id: string, status: "passed" | "failed", testCaseId: string) => ({
      id,
      name: "flaky test",
      status,
      flaky: false,
      muted: false,
      known: false,
      isRetry: false,
      labels: [],
      parameters: [],
      links: [],
      steps: [],
      sourceMetadata: { readerId: "system", metadata: {} },
      testCase: { id: testCaseId, externalId: testCaseId },
    });
    const firstAttempt = makeTr("yyyyyyyy-yyyy-yyyy-yyyy-yyyyyyyyyyyy", "failed", "tc-shared");
    const secondAttempt = makeTr("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "passed", "tc-shared");
    const unrelated = makeTr("wwwwwwww-wwww-wwww-wwww-wwwwwwwwwwww", "passed", "tc-unrelated");

    const flakyDumpPath = tempZipPath();
    const unrelatedDumpPath = tempZipPath();

    // firstAttempt is ingested (and listed) before secondAttempt within the same dump,
    // so secondAttempt is the later/primary attempt and firstAttempt is its retry.
    await writeDumpZip(flakyDumpPath, [], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify({
        [firstAttempt.id]: firstAttempt,
        [secondAttempt.id]: secondAttempt,
      }),
      [AllureStoreDumpFiles.TestResultIngestOrder]: JSON.stringify([firstAttempt.id, secondAttempt.id]),
    });
    await writeDumpZip(unrelatedDumpPath, [], {
      [AllureStoreDumpFiles.TestResults]: JSON.stringify({
        [unrelated.id]: unrelated,
      }),
      [AllureStoreDumpFiles.TestResultIngestOrder]: JSON.stringify([unrelated.id]),
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore the flaky-test dump followed by an unrelated dump", async () => {
      await report.restoreState([flakyDumpPath, unrelatedDumpPath]);
    });

    await step("secondAttempt (ingested later) stays primary regardless of the later unrelated dump", async () => {
      const allTrs = await report.store.allTestResults({ includeRetries: true });
      const primary = allTrs.find((tr) => tr.id === secondAttempt.id)!;
      const retry = allTrs.find((tr) => tr.id === firstAttempt.id)!;

      expect(primary.isRetry).toBe(false);
      expect(retry.isRetry).toBe(true);
      await expect(report.store.retriesByTr(primary)).resolves.toEqual([expect.objectContaining({ id: retry.id })]);

      const statistic = await report.store.testsStatistic();

      expect(statistic).toEqual(expect.objectContaining({ passed: 2, retries: 1 }));
      expect(statistic.failed).toBeUndefined();
    });
  });

  it("keeps the final failure in the quality gate when a later restore adds an unrelated test", async () => {
    const dir = await tempDir();
    const first = await writeResultDump(dir, { name: "first", fullName: "checkout", status: "passed" }, {});
    const last = await writeResultDump(dir, { name: "last", fullName: "checkout", status: "failed" }, {});
    const extra = await writeResultDump(dir, { name: "unrelated", status: "passed" }, {});
    const report = new AllureReport(
      await resolveConfig({ qualityGate: { rules: [{ maxFailures: 0 }] } }, { cwd: dir, plugins: {} }),
    );

    await report.restoreState([first, last]);
    await report.restoreState([extra]);
    await report.start();
    const trs = await report.store.allTestResults({ includeRetries: false });
    const gate = await report.validate({ trs });
    await report.done();

    expect(trs.map((tr) => tr.name).sort()).toEqual(["last", "unrelated"]);
    const primary = trs.find((tr) => tr.name === "last")!;
    await expect(report.store.retriesByTr(primary)).resolves.toMatchObject([{ name: "first" }]);
    expect(gate.results).toMatchObject([{ key: "maxFailures", status: "failed", details: { actual: 1 } }]);
  });

  it("preserves tied attempts in a new dump after an empty restore", async () => {
    const dir = await tempDir();
    const attempt = { fullName: "checkout", start: 100, stop: 110 };
    const first = await writeResultDump(dir, { ...attempt, name: "first", status: "failed" }, {});
    const last = await writeResultDump(dir, { ...attempt, name: "last", status: "passed" }, {});
    const dump = join(dir, "merged");
    const report = new AllureReport(await resolveConfig({ dump }, { plugins: {} }));
    await report.restoreState([first, last]);
    await report.restoreState([]);
    await report.start();
    await report.done();

    const reader = new AllureReport(await resolveConfig({}, { plugins: {} }));
    await withDumpTempDir(() => reader.restoreState([`${dump}.zip`]));
    await expect(reader.store.allTestResults({ includeRetries: false })).resolves.toMatchObject([
      { name: "last", status: "passed" },
    ]);
  });

  it("updates a repeated result ID without making it the latest attempt", async () => {
    const dir = await tempDir();
    const first = await writeResultDump(dir, { name: "first", fullName: "checkout", status: "failed" }, {});
    const last = await writeResultDump(dir, { name: "last", fullName: "checkout", status: "passed" }, {});
    const update = await writeResultDump(
      dir,
      { name: "updated", uuid: "first", fullName: "checkout", status: "broken" },
      {},
    );
    const report = new AllureReport(await resolveConfig({}, { plugins: {} }));

    await withDumpTempDir(() => Promise.all([report.restoreState([first, last]), report.restoreState([update])]));

    const primary = await report.store.allTestResults({ includeRetries: false });
    expect(primary).toMatchObject([{ name: "last" }]);
    await expect(report.store.retriesByTr(primary[0])).resolves.toMatchObject([{ name: "updated", status: "broken" }]);
  });

  it("writes and restores metrics from a dump", async () => {
    const dumpPath = join(tmpdir(), `allure-metrics-dump-${randomBytes(8).toString("hex")}`);
    const zipPath = `${dumpPath}.zip`;
    const metrics = [
      {
        id: "generate-total",
        key: "generate.total.avgMs",
        value: 128.5,
        start: 0,
        stop: 128.5,
      },
      {
        id: "browser-cold-load",
        key: "browser.coldLoadMs",
        value: 640,
        start: 200,
        stop: 840,
      },
    ];

    zipPaths.push(zipPath);

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
      plugins: [],
    });

    await step("write metrics to a dump archive", async () => {
      await report.start();
      await report.store.visitMetrics(metrics);
      await report.done();
    });

    const archive = new ZipReadStream.async({
      file: zipPath,
    });

    try {
      const metricsEntry = await archive.entryData(AllureStoreDumpFiles.Metrics);

      await attachment("dump metrics entry", metricsEntry.toString("utf8"), "application/json");
      expect(JSON.parse(metricsEntry.toString("utf8"))).toEqual(metrics);
    } finally {
      await archive.close();
    }

    const restoredReport = new AllureReport({
      ...config,
      plugins: [],
    });

    await step("restore metrics from the dump archive", async () => {
      await expect(restoredReport.restoreState([zipPath])).resolves.toBeUndefined();
      await expect(restoredReport.store.allMetrics()).resolves.toEqual(metrics);
    });
  });
});

describe("AllureReport.restoreState (zip path validation layers)", () => {
  it("logs and skips archives that contain path-traversal entry names (node-stream-zip)", async () => {
    const zipPath = join(__dirname, "fixtures", "dump-with-zip-slip-entry.zip");
    const consoleErrorSpy = vi.spyOn(nodeConsole, "error").mockImplementation(() => {});
    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a malicious dump archive", async () => {
      await expect(report.restoreState([zipPath])).resolves.toBeUndefined();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Failed to restore state from "${zipPath}", continuing without it`),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("Malicious entry"));
    });
  });
});
