import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { parse } from "yaml";

import {
  clearProbeContext,
  describeProbeInputs,
  finishProbe,
  inspectProbeInputs,
  readProbeProfile,
  readProbeRestores,
  writeProbeInputs,
} from "./inputs.js";

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "probe-inputs-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cwd, { force: true, recursive: true });
});

test("keeps the expected ZIP names in sync with the Validate job matrices", async () => {
  const workflow = await readFile(new URL("../../../../.github/workflows/validate.yml", import.meta.url), "utf8");
  const { jobs } = parse(workflow);
  const osNames: string[] = jobs["test-packages"].strategy.matrix.os;
  const { shard, shardTotal }: { shard: number[]; shardTotal: number[] } = jobs["test-e2e"].strategy.matrix;
  const step = jobs.measurements.steps.find(({ id }: { id?: string }) => id === "perf");
  const profile = readProbeProfile(step.env.ALLURE_PROBE_PROFILE, step.env.ALLURE_PROBE_EXPECTED);

  expect(shardTotal).toEqual([shard.length]);
  expect([...shard].sort((a, b) => a - b)).toEqual(Array.from({ length: shardTotal[0] }, (_, index) => index + 1));
  expect(profile).toEqual({
    name: "validate-flat-v1",
    expected: [
      ...osNames.map((os) => `allure-results-tests-packages-${os}.zip`),
      ...shard.map((index) => `allure-results-tests-e2e-ubuntu-${index}.zip`),
    ],
  });
});

test("retains repeated paths and symlinks but treats a physical copy as a separate input", async () => {
  const original = join(cwd, "original");
  const link = join(cwd, "symlink");
  const local = join(original, "a.zip");
  const alias = join(link, "a.zip");
  const copy = join(cwd, "z-copy", "c.zip");
  await mkdir(original);
  await mkdir(join(cwd, "z-copy"));
  await writeFile(local, "fixture");
  await symlink(original, link, "junction");
  await copyFile(local, copy);

  const files = await inspectProbeInputs([copy, alias, local, local], cwd);
  const restored = new Map([
    ["original/a.zip", "a.zip"],
    ["z-copy/c.zip", "c.zip"],
  ]);
  const { context, summary } = describeProbeInputs(files, restored, null, null);
  expect(context).toEqual({
    v: 1,
    profile: null,
    inputs: [
      { name: "a.zip", bytes: 7, restored: true },
      { name: "a.zip", bytes: 7, restored: false },
      { name: "a.zip", bytes: 7, restored: false },
      { name: "c.zip", bytes: 7, restored: true },
    ],
    missing: null,
    attempts: null,
    visible: null,
    environments: null,
    coverage: "unknown",
  });
  expect(summary).toContain("Downloaded — 4 ZIPs, 28 bytes");
  expect(summary).toContain("Passed to restore after path deduplication — 14 bytes");
  expect(summary).toContain("Duplicate paths or symlinks — <code>a.zip</code>, <code>a.zip</code>");
  expect(summary).not.toContain(cwd);
});

test("matches archive name and normalized relative path, and reports duplicate and unexpected roles", async () => {
  const paths = [join(cwd, "a", "one.zip"), join(cwd, "b", "one.zip"), join(cwd, "b", "extra.zip")];
  for (const dir of ["a", "b"]) {
    await mkdir(join(cwd, dir));
  }
  await Promise.all(paths.map((path) => writeFile(path, "zip")));
  const files = await inspectProbeInputs(paths, cwd);
  const restored = new Map([
    ["a/one.zip", "one.zip"],
    ["b/one.zip", "other.zip"],
    ["elsewhere/extra.zip", "extra.zip"],
  ]);
  const profile = { name: "test", expected: ["one.zip", "two.zip"] };
  const { context, summary } = describeProbeInputs(files, restored, profile, {
    attempts: 2,
    visible: 1,
    environments: 1,
  });

  expect(context.inputs.map(({ restored: confirmed }) => confirmed)).toEqual([true, false, false]);
  expect(context.missing).toEqual(["two.zip"]);
  expect(context.coverage).toBe("partial");
  expect(summary).toContain("Restored — 1 ZIPs, 3 bytes");
  expect(summary).toContain("Unexpected — <code>extra.zip</code>. Duplicate names — <code>one.zip</code>");
});

test("matches the manifest path produced from Windows separators", async () => {
  vi.resetModules();
  vi.doMock("node:path", async (importOriginal) => {
    const { win32 } = await importOriginal<typeof import("node:path")>();
    return win32;
  });
  try {
    const { normalizeArtifactPath } = await import("../../src/utils/artifacts.js");
    const path = normalizeArtifactPath("C:\\checkout\\test-dumps\\a.zip", "C:\\checkout");
    const manifest = new Map([["test-dumps/a.zip", "a.zip"]]);
    const { context } = describeProbeInputs(
      [{ name: "a.zip", path, bytes: 3, duplicatePath: false }],
      manifest,
      null,
      null,
    );
    expect(context.inputs).toEqual([{ name: "a.zip", bytes: 3, restored: true }]);
  } finally {
    vi.doUnmock("node:path");
    vi.resetModules();
  }
});

test("requires both a readable report entry page and its valid manifest", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const manifest = join(cwd, "artifacts.json");
  await writeFile(manifest, '[{"path":"child/a.zip","name":"a.zip"}]');
  expect(await readProbeRestores(cwd)).toBeNull();

  await writeFile(join(cwd, "index.html"), "<html>");
  expect(await readProbeRestores(cwd)).toEqual(new Map([["child/a.zip", "a.zip"]]));
  await writeFile(manifest, '[{"path":"child/a.zip"}]');
  expect(await readProbeRestores(cwd)).toBeNull();
  await rm(manifest);

  const files = await inspectProbeInputs([join(cwd, "missing.zip")], cwd);
  const profile = { name: "test", expected: ["missing.zip"] };
  const { context, summary } = describeProbeInputs(files, await readProbeRestores(cwd), profile, null);
  expect(context.inputs).toEqual([{ name: "missing.zip", bytes: null, restored: null }]);
  expect(context.coverage).toBe("unknown");
  expect(summary).toContain("Restored — unknown ZIPs");
  expect(warn).toHaveBeenCalledTimes(4);
});

test("refreshes context and writes the summary even if JSON cannot be written", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const contextPath = join(cwd, "context.json");
  const summaryPath = join(cwd, "summary.md");
  const data = describeProbeInputs([], null, { name: "test", expected: ["a.zip"] }, null);
  await writeFile(contextPath, "old context");
  await clearProbeContext(contextPath);
  await writeProbeInputs(data, contextPath);
  expect(await readFile(contextPath, "utf8")).toBe(JSON.stringify(data.context));

  const concurrent = describeProbeInputs([], null, { name: "another-run", expected: ["b.zip"] }, null);
  await writeProbeInputs(concurrent, contextPath);
  expect(await readFile(contextPath, "utf8")).toBe(JSON.stringify(data.context));

  await writeProbeInputs(data, join(cwd, "absent", "context.json"), summaryPath);
  expect(await readFile(summaryPath, "utf8")).toBe(data.summary);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenNthCalledWith(1, "Could not write performance probe input JSON");
  expect(warn).toHaveBeenNthCalledWith(2, "Could not write performance probe input JSON");
});

test("reports unknown ZIP bytes for a matched directory", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const path = join(cwd, "folder.zip");
  await mkdir(path);

  const files = await inspectProbeInputs([path], cwd);
  const { context, summary } = describeProbeInputs(files, new Map(), null, null);
  expect(context.inputs).toEqual([{ name: "folder.zip", bytes: null, restored: false }]);
  expect(summary).toContain("Downloaded — 1 ZIPs, unknown bytes");
  expect(warn).toHaveBeenCalledTimes(1);
});

test("keeps a partial context write out of the published JSON path", async () => {
  vi.resetModules();
  vi.doMock("node:fs/promises", async (importOriginal) => {
    const fs = await importOriginal<typeof import("node:fs/promises")>();
    return {
      ...fs,
      writeFile: async (path: string, data: string) => {
        await fs.writeFile(path, data.slice(0, 1));
        throw new Error("Injected partial context write");
      },
    };
  });
  try {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const contextPath = join(cwd, "context.json");
    const summaryPath = join(cwd, "summary.md");
    const data = describeProbeInputs([], null, { name: "test", expected: ["a.zip"] }, null);
    const { writeProbeInputs: writeWithPartialFailure } = await import("./inputs.js");

    await writeWithPartialFailure(data, contextPath, summaryPath);

    expect(await readdir(cwd)).toEqual(["summary.md"]);
    expect(await readFile(summaryPath, "utf8")).toBe(data.summary);
    expect(warn).toHaveBeenCalledExactlyOnceWith("Could not write performance probe input JSON");
  } finally {
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  }
});

const createStop = () =>
  Object.assign(vi.fn().mockResolvedValue(undefined), { discard: vi.fn().mockResolvedValue(undefined) });

test("rejects an unsupported profile even with a valid ZIP list", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(readProbeProfile("unknown", '["linux.zip"]')).toBeNull();
});

test("publishes a fresh measurement only after the missing dump is restored", async () => {
  const profile = readProbeProfile("validate-flat-v1", '["linux.zip","mac.zip"]');
  const paths = ["linux.zip", "mac.zip"].map((name) => join(cwd, name));
  await Promise.all(paths.map((path) => writeFile(path, "zip")));
  const files = await inspectProbeInputs(paths, cwd);
  const restored = new Map([["linux.zip", "linux.zip"]]);

  for (const complete of [false, true]) {
    if (complete) {
      restored.set("mac.zip", "mac.zip");
    }
    const { context } = describeProbeInputs(files, restored, profile, null);
    const stop = createStop();

    await finishProbe(stop, { succeeded: true, checkCoverage: true, coverage: context.coverage });

    expect(stop).toHaveBeenCalledTimes(complete ? 1 : 0);
    expect(stop.discard).toHaveBeenCalledTimes(complete ? 0 : 1);
  }
});

test.each([
  { succeeded: false, checkCoverage: true, coverage: "complete", publish: false },
  { succeeded: false, checkCoverage: false, coverage: "unknown", publish: false },
  { succeeded: true, checkCoverage: true, coverage: "unknown", publish: false },
  { succeeded: true, checkCoverage: false, coverage: "unknown", publish: true },
] as const)(
  "finishes with success=$succeeded, checkCoverage=$checkCoverage and coverage=$coverage",
  async ({ publish, ...outcome }) => {
    const stop = createStop();

    await finishProbe(stop, outcome);

    expect(stop).toHaveBeenCalledTimes(publish ? 1 : 0);
    expect(stop.discard).toHaveBeenCalledTimes(publish ? 0 : 1);
  },
);
