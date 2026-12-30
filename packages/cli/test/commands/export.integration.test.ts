import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run } from "clipanion";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { CsvCommand } from "../../src/commands/csv.js";
import { SlackCommand } from "../../src/commands/slack.js";
import { logGenerationResult } from "../../src/utils/logs.js";

vi.mock("../../src/utils/logs.js", () => ({ logGenerationResult: vi.fn() }));

let cwd: string;

beforeEach(async () => {
  vi.clearAllMocks();
  cwd = await mkdtemp(join(tmpdir(), "allure-export-"));
  await mkdir(join(cwd, "results"));
  await writeFile(
    join(cwd, "results", "one-result.json"),
    JSON.stringify({ uuid: "one", name: "First test", fullName: "First test", status: "passed", start: 1, stop: 2 }),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

it("fails when the CSV destination is a directory", async () => {
  const exportCsv = (output: string) => run(CsvCommand, ["csv", "--cwd", cwd, "results", "-o", output]);

  expect(await exportCsv("report.csv")).toBe(0);
  expect(await readFile(join(cwd, "report.csv"), "utf8")).toContain("First test");
  expect(logGenerationResult).toHaveBeenCalledOnce();

  await mkdir(join(cwd, "directory"));
  expect(await exportCsv("directory")).toBe(1);
  expect(logGenerationResult).toHaveBeenCalledOnce();
});

it("fails when the Slack webhook rejects the report", async () => {
  const post = () => run(SlackCommand, ["slack", "--cwd", cwd, "results", "--webhook", "https://example.test/hook"]);
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("ok"))
    .mockResolvedValue(new Response("invalid_payload", { status: 400 }));

  expect(await post()).toBe(0);
  expect(logGenerationResult).toHaveBeenCalledOnce();
  expect(await post()).toBe(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(logGenerationResult).toHaveBeenCalledOnce();
});
