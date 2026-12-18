import nodeConsole from "node:console";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { getGlobalLogLevel, setGlobalLogLevel } from "@allurereport/cli-commons";
import { calculateParametersHash } from "@allurereport/core-api";
import { AllureStoreDumpFiles, md5 } from "@allurereport/plugin-api";
import { PathResultFile, type RawTestResult } from "@allurereport/reader-api";
import { attachment, epic, feature, label, step, story } from "allure-js-commons";
import ZipReadStream from "node-stream-zip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import ZipWriteStream from "zip-stream";

import { resolveConfig } from "../src/index.js";
import { AllureReport } from "../src/report.js";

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

  it("restores a dump when attachment entry names are safe", async () => {
    const zipPath = tempZipPath();
    await step("write dump archive with a safe attachment entry", async () => {
      await writeDumpZip(zipPath, [{ name: "safe-attachment-id-1", data: Buffer.from("hello") }]);
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump with a safe attachment entry", async () => {
      await expect(report.restoreState([zipPath])).resolves.toBeUndefined();
    });
  });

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

  it("writes a local artifacts manifest for restored dump files", async () => {
    const dir = await tempDir();
    const zipPath = join(dir, "state.zip");
    const output = join(dir, "report");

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

    await report.restoreState([zipPath]);
    await report.start();
    await report.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([
      {
        name: "state.zip",
        path: "state.zip",
      },
    ]);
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

  it("records nested dump archives in the local artifacts manifest", async () => {
    const dir = await tempDir();
    const nestedZipPath = join(dir, "nested.zip");
    const outerZipPath = join(dir, "artifact.zip");
    const output = join(dir, "report");
    const nestedEntryName = "allure-results-macos-latest.zip";

    await writeDumpZip(nestedZipPath, []);
    await writeZip(outerZipPath, [
      {
        name: nestedEntryName,
        data: await readFile(nestedZipPath),
      },
    ]);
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
    await report.start();
    await report.done();

    await expect(readArtifactsManifest(output)).resolves.toEqual([
      {
        name: "artifact.zip",
        path: manifestPath(dir, outerZipPath),
      },
    ]);
  });

  it("closes the dump archive after restore", async () => {
    const zipPath = tempZipPath();
    const closeSpy = vi.spyOn(ZipReadStream.async.prototype, "close");
    await writeDumpZip(zipPath, [{ name: "safe-attachment-id-1", data: Buffer.from("hello") }]);

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump and release the archive handle", async () => {
      await expect(report.restoreState([zipPath])).resolves.toBeUndefined();

      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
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

    await writeDumpZip(zipPath, [], {
      [AllureStoreDumpFiles.CheckResults]: undefined,
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump archive without check-results.json", async () => {
      await report.restoreState([zipPath]);

      await expect(report.store.qualityGateResults()).resolves.toEqual([]);
    });
  });

  it("restores a dump nested inside a downloaded artifact archive", async () => {
    const nestedZipPath = tempZipPath();
    const outerZipPath = tempZipPath();

    await writeDumpZip(nestedZipPath, [], {
      [AllureStoreDumpFiles.CheckResults]: undefined,
    });
    await writeZip(outerZipPath, [
      {
        name: "allure-results-macos-latest.zip",
        data: await readFile(nestedZipPath),
      },
    ]);

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump from a nested artifact zip", async () => {
      await report.restoreState([outerZipPath]);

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
      await report.restoreState([zipPath]);

      const restoredAttachmentContent = await report.store.attachmentContentById(attachmentId);

      expect(restoredAttachmentContent).toBeDefined();
      await expect(restoredAttachmentContent!.asBuffer()).resolves.toEqual(Buffer.from("hello"));
    });
  });

  it("does not restore attachment payload entries marked missed in dump metadata", async () => {
    const zipPath = tempZipPath();
    const attachmentId = "missed-attachment-id";
    await writeDumpZip(zipPath, [{ name: attachmentId, data: Buffer.from("stale payload") }], {
      [AllureStoreDumpFiles.Attachments]: JSON.stringify({
        [attachmentId]: {
          id: attachmentId,
          originalFileName: "missing-attachment.txt",
          contentType: "text/plain",
          ext: ".txt",
          missed: true,
          used: true,
        },
      }),
    });

    const config = await resolveConfig({ name: "Allure Report" });
    const report = new AllureReport(config);

    await step("restore a dump with a stale payload for a missed attachment", async () => {
      await expect(report.restoreState([zipPath])).resolves.toBeUndefined();

      const restoredAttachment = await report.store.attachmentById(attachmentId);
      const restoredAttachmentContent = await report.store.attachmentContentById(attachmentId);

      expect(restoredAttachment).toMatchObject({
        id: attachmentId,
        originalFileName: "missing-attachment.txt",
        missed: true,
        used: true,
      });
      expect(restoredAttachmentContent).toBeUndefined();
    });
  });

  it("finalizes a dump when an indexed attachment source disappears before dump writing", async () => {
    const dir = await tempDir();
    const dumpPath = join(dir, "dump");
    const attachmentFileName = "7bd0d1b7-0211-4c1a-84a0-944694ce1d89-attachment.txt";
    const attachmentPath = join(dir, attachmentFileName);
    const attachmentId = md5(attachmentFileName);
    const config = await resolveConfig({
      name: "Allure Report",
      output: join(dir, "report"),
    });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
    });

    await step("prepare a linked attachment source", async () => {
      await writeFile(attachmentPath, JSON.stringify({ uuid: "nested-test-result" }), "utf8");
      await report.start();
      await report.store.visitAttachmentFile(new PathResultFile(attachmentPath, attachmentFileName));
      await report.store.visitTestResult(
        {
          uuid: "test-result-id",
          name: "test result with disappearing attachment",
          fullName: "test result with disappearing attachment",
          status: "passed",
          steps: [
            {
              name: "nested test result",
              originalFileName: attachmentFileName,
              contentType: "text/plain",
              type: "attachment",
            },
          ],
        },
        { readerId: "report.dumpRestore.test.ts" },
      );
      await attachment(
        "indexed attachment before removal",
        JSON.stringify(
          {
            attachmentId,
            attachmentFileName,
            attachmentPath,
          },
          null,
          2,
        ),
        "application/json",
      );
      await unlink(attachmentPath);
    });

    await step("write the dump after the attachment source is removed", async () => {
      await expect(report.done()).resolves.toBeUndefined();
    });

    const restoredReport = new AllureReport(config);

    await step("restore the finalized dump and verify missed attachment metadata", async () => {
      await expect(restoredReport.restoreState([`${dumpPath}.zip`])).resolves.toBeUndefined();

      const restoredAttachment = await restoredReport.store.attachmentById(attachmentId);
      const restoredAttachmentContent = await restoredReport.store.attachmentContentById(attachmentId);

      expect(restoredAttachment).toMatchObject({
        id: attachmentId,
        originalFileName: attachmentFileName,
        missed: true,
        used: true,
      });
      expect(restoredAttachment).not.toHaveProperty("contentLength");
      expect(restoredAttachmentContent).toBeUndefined();
      await attachment(
        "restored missed attachment metadata",
        JSON.stringify(
          {
            restoredAttachment,
            hasContent: restoredAttachmentContent !== undefined,
          },
          null,
          2,
        ),
        "application/json",
      );
    });
  });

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

  it("finalizes a dump when adding an attachment entry fails", async () => {
    const dir = await tempDir();
    const dumpPath = join(dir, "dump");
    const attachmentFileName = "attachment-entry-write-error.txt";
    const attachmentPath = join(dir, attachmentFileName);
    const attachmentId = md5(attachmentFileName);
    const config = await resolveConfig({
      name: "Allure Report",
      output: join(dir, "report"),
    });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
    });
    const originalEntry = ZipWriteStream.prototype.entry;

    vi.spyOn(ZipWriteStream.prototype, "entry").mockImplementation(function (
      this: ZipWriteStream,
      source: Parameters<typeof originalEntry>[0],
      data: Parameters<typeof originalEntry>[1],
      callback: Parameters<typeof originalEntry>[2],
    ) {
      if (data?.name === attachmentId) {
        callback?.(new Error("zip entry write failed"));
        return this;
      }

      return originalEntry.call(this, source, data, callback);
    });

    await step("prepare a linked attachment source", async () => {
      await writeFile(attachmentPath, "attachment body", "utf8");
      await report.start();
      await report.store.visitAttachmentFile(new PathResultFile(attachmentPath, attachmentFileName));
      await report.store.visitTestResult(
        {
          uuid: "test-result-with-entry-error",
          name: "test result with attachment entry write error",
          fullName: "test result with attachment entry write error",
          status: "passed",
          steps: [
            {
              name: "attachment with failed dump entry",
              originalFileName: attachmentFileName,
              contentType: "text/plain",
              type: "attachment",
            },
          ],
        },
        { readerId: "report.dumpRestore.test.ts" },
      );
      await attachment(
        "attachment entry failure setup",
        JSON.stringify(
          {
            attachmentId,
            attachmentFileName,
            attachmentPath,
          },
          null,
          2,
        ),
        "application/json",
      );
    });

    await step("write and restore the dump", async () => {
      await expect(report.done()).resolves.toBeUndefined();

      const restoredReport = new AllureReport(config);

      await expect(restoredReport.restoreState([`${dumpPath}.zip`])).resolves.toBeUndefined();

      const restoredAttachment = await restoredReport.store.attachmentById(attachmentId);
      const restoredAttachmentContent = await restoredReport.store.attachmentContentById(attachmentId);

      expect(restoredAttachment).toMatchObject({
        id: attachmentId,
        originalFileName: attachmentFileName,
        missed: true,
        used: true,
      });
      expect(restoredAttachment).not.toHaveProperty("contentLength");
      expect(restoredAttachmentContent).toBeUndefined();
    });
  });

  it("does not leave the final dump file when a required metadata entry fails", async () => {
    const dir = await tempDir();
    const dumpPath = join(dir, "dump");
    const config = await resolveConfig({
      name: "Allure Report",
      output: join(dir, "report"),
    });
    const report = new AllureReport({
      ...config,
      dump: dumpPath,
    });
    const originalEntry = ZipWriteStream.prototype.entry;

    vi.spyOn(ZipWriteStream.prototype, "entry").mockImplementation(function (
      this: ZipWriteStream,
      source: Parameters<typeof originalEntry>[0],
      data: Parameters<typeof originalEntry>[1],
      callback: Parameters<typeof originalEntry>[2],
    ) {
      if (data?.name === AllureStoreDumpFiles.TestResults) {
        callback?.(new Error("metadata entry write failed"));
        return this;
      }

      return originalEntry.call(this, source, data, callback);
    });

    await report.start();

    await step("reject the dump without publishing the final zip", async () => {
      await expect(report.done()).rejects.toThrow(
        `Failed to write dump entry "${AllureStoreDumpFiles.TestResults}": metadata entry write failed`,
      );
      expect(existsSync(`${dumpPath}.zip`)).toBe(false);
    });
  });

  it("keeps a restored gate with its test when another environment takes its display name", async () => {
    const dump = join(await tempDir(), "shard");
    const worker = new AllureReport(
      await resolveConfig({ dump, environments: { linux: { name: "linux", matcher: () => true } } }),
    );
    const aggregate = new AllureReport(
      await resolveConfig({
        environments: {
          linux: { name: "Linux ARM", matcher: () => true },
          linux_x64: { name: "linux", matcher: () => false },
        },
      }),
    );
    const gate = { key: "maxFailures", status: "failed", source: { type: "rule" }, environment: "linux" } as const;

    await worker.start();
    await worker.store.visitTestResult({ uuid: "test", name: "test", status: "failed" }, { readerId: "test" });
    await worker.store.addQualityGateResult(gate);
    await worker.done();
    await aggregate.restoreState([`${dump}.zip`]);

    expect(await aggregate.store.allTestResults()).toMatchObject([{ environment: "linux" }]);
    expect(await aggregate.store.qualityGateResults()).toEqual([{ ...gate, environment: "Linux ARM" }]);
    expect(await aggregate.store.qualityGateResultsByEnvironmentId()).toEqual({
      linux: [{ ...gate, environment: "Linux ARM" }],
    });
  });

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
