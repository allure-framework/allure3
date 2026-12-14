import * as console from "node:console";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { epic, feature, story } from "allure-js-commons";
import { run } from "clipanion";
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ResultsPackCommand } from "../../src/commands/results/pack.js";

vi.mock("node:console", async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn(),
  error: vi.fn(),
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readdir: vi.fn(),
  stat: vi.fn(),
  readFile: vi.fn(),
}));
vi.mock("@allurereport/core", () => ({ readRawConfig: vi.fn().mockResolvedValue({}) }));
vi.mock("../../src/utils/resultsPatterns.js", () => ({ resolveAndFindResultsDirs: vi.fn() }));

import { readRawConfig } from "@allurereport/core";

import { resolveAndFindResultsDirs } from "../../src/utils/resultsPatterns.js";

let tmpDir: string;

const realFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

beforeEach(async () => {
  await epic("coverage");
  await feature("results-pack");
  await story("ResultsPackCommand");
  tmpDir = await realFs.mkdtemp(join(tmpdir(), "allure-pack-test-"));
  vi.clearAllMocks();
  (readRawConfig as Mock).mockResolvedValue({});
  // Default: delegate to real implementations
  (fs.readdir as Mock).mockImplementation(realFs.readdir as any);
  (fs.stat as Mock).mockImplementation(realFs.stat as any);
  (fs.readFile as Mock).mockImplementation(realFs.readFile as any);
});

afterEach(async () => {
  await realFs.rm(tmpDir, { recursive: true, force: true });
});

describe("ResultsPackCommand — parent directory creation", () => {
  it("creates a missing parent directory before writing the archive", async () => {
    const resultsDir = join(tmpDir, "allure-results");
    await realFs.mkdir(resultsDir, { recursive: true });
    await realFs.writeFile(join(resultsDir, "test-result.json"), "{}");

    const archivePath = join(tmpDir, "artifacts", "out.zip");

    (resolveAndFindResultsDirs as Mock).mockResolvedValue({
      resultDirectories: [resultsDir],
      patterns: ["allure-results"],
    });

    await run(ResultsPackCommand, ["results", "pack", "--cwd", tmpDir, "--name", "artifacts/out.zip"]);

    const stat = await realFs.stat(archivePath);
    expect(stat.isFile()).toBe(true);
  });
});

describe("ResultsPackCommand — ZIP entry limit", () => {
  it("fails clearly when the entry count reaches the ZIP format limit", async () => {
    const resultsDir = join(tmpDir, "allure-results");
    await realFs.mkdir(resultsDir, { recursive: true });

    const fakeNames = Array.from({ length: 65535 }, (_, i) => `r${i}.json`);
    (fs.readdir as Mock).mockResolvedValueOnce(fakeNames as any);
    (fs.stat as Mock).mockResolvedValue({ isFile: () => true } as any);
    (fs.readFile as Mock).mockResolvedValue(Buffer.from("{}") as any);

    (resolveAndFindResultsDirs as Mock).mockResolvedValue({
      resultDirectories: [resultsDir],
      patterns: ["allure-results"],
    });

    await run(ResultsPackCommand, ["results", "pack", "--cwd", tmpDir]);

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("65534-entry limit"));
    await expect(realFs.access(join(tmpDir, "allure-results.zip"))).rejects.toThrow();
  });
});
