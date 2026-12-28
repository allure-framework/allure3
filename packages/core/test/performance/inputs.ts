import { appendFile, link, mkdtemp, open, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { PerformanceInstrumentation } from "allure-node-performance";

import { ARTIFACTS_MANIFEST_FILENAME, normalizeArtifactPath } from "../../src/utils/artifacts.js";

export type ProbeCoverage = "complete" | "partial" | "unknown";
type ProbeProfile = { name: string; expected: string[] };
type ProbeInput = { name: string; path: string; bytes: number | null; duplicatePath: boolean };
type ProbeVolume = { attempts: number; visible: number; environments: number };

export const readProbeProfile = (name?: string, expectedJson?: string): ProbeProfile | null => {
  if (name === undefined && expectedJson === undefined) {
    return null;
  }
  try {
    const expected: unknown = JSON.parse(expectedJson ?? "null");
    if (
      name === "validate-flat-v1" &&
      Array.isArray(expected) &&
      expected.length > 0 &&
      expected.every((value) => typeof value === "string" && /^[a-zA-Z0-9._-]+\.zip$/.test(value)) &&
      new Set(expected).size === expected.length
    ) {
      return { name, expected };
    }
  } catch {
    // Report malformed JSON the same way as an invalid roster.
  }
  console.warn("Performance probe input profile or expected ZIP list is invalid");
  return null;
};

export const inspectProbeInputs = async (dumps: string[], cwd: string): Promise<ProbeInput[]> => {
  // Keep one row per match and mark which aliases Core will skip in the sorted restore batch.
  const files = await Promise.all(
    [...dumps].sort().map(async (dump) => {
      const [size, canonical] = await Promise.allSettled([stat(dump), realpath(dump)]);
      const bytes = size.status === "fulfilled" && size.value.isFile() ? size.value.size : null;
      return {
        name: basename(dump),
        path: normalizeArtifactPath(dump, cwd),
        bytes,
        canonical: canonical.status === "fulfilled" ? canonical.value : dump,
        incomplete: bytes === null || canonical.status === "rejected",
      };
    }),
  );
  const seen = new Set<string>();
  if (files.some(({ incomplete }) => incomplete)) {
    console.warn("Could not determine the ZIP size or path identity of every performance probe input");
  }
  return files.map(({ name, path, bytes, canonical }) => {
    const duplicatePath = seen.has(canonical);
    seen.add(canonical);
    return { name, path, bytes, duplicatePath };
  });
};

export const readProbeRestores = async (output: string): Promise<ReadonlyMap<string, string> | null> => {
  try {
    // The caller owns a fresh directory. Check the entry page without loading its HTML into memory.
    const index = await open(join(output, "index.html"));
    try {
      const { bytesRead } = await index.read(Buffer.alloc(1), 0, 1, 0);
      if (bytesRead === 0) {
        throw new Error("Empty report entry page");
      }
    } finally {
      await index.close();
    }
    const entries: unknown = JSON.parse(await readFile(join(output, ARTIFACTS_MANIFEST_FILENAME), "utf8"));
    const restored = new Map<string, string>();
    if (!Array.isArray(entries)) {
      throw new TypeError("Invalid artifact manifest");
    }
    for (const entry of entries) {
      if (typeof entry?.path !== "string" || typeof entry?.name !== "string" || restored.has(entry.path)) {
        throw new TypeError("Invalid artifact manifest entry");
      }
      restored.set(entry.path, entry.name);
    }
    return restored;
  } catch {
    console.warn("Could not verify performance probe restores from the generated report");
    return null;
  }
};

export const describeProbeInputs = (
  files: ProbeInput[],
  restoredPaths: ReadonlyMap<string, string> | null,
  profile: ProbeProfile | null,
  volume: ProbeVolume | null,
) => {
  const names = new Map<string, number>();
  const inputs = files.map(({ name, path, bytes, duplicatePath }) => {
    names.set(name, (names.get(name) ?? 0) + 1);
    return { name, bytes, restored: restoredPaths && !duplicatePath && restoredPaths.get(path) === name };
  });
  const restored = restoredPaths ? inputs.filter((input) => input.restored) : null;
  const missing = profile?.expected.filter((name) => !names.has(name)) ?? null;
  const unexpected = profile && [...names.keys()].filter((name) => !profile.expected.includes(name));
  const duplicates = [...names].filter(([, count]) => count > 1).map(([name]) => name);
  const aliases = files.filter(({ duplicatePath }) => duplicatePath).map(({ name }) => name);
  const coverage: ProbeCoverage =
    !profile || !restored || !missing || !unexpected
      ? "unknown"
      : missing.length || unexpected.length || duplicates.length || aliases.length || restored.length !== inputs.length
        ? "partial"
        : "complete";
  const context = {
    v: 1,
    profile: profile?.name ?? null,
    inputs,
    missing,
    attempts: volume?.attempts ?? null,
    visible: volume?.visible ?? null,
    environments: volume?.environments ?? null,
    coverage,
  };

  const displayName = (value: string) =>
    `<code>${value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("|", "&#124;")
      .replace(/[\r\n]/g, " ")}</code>`;
  const list = (values: string[] | null) => values?.map(displayName).join(", ") || (values ? "none" : "unknown");
  const bytes = (rows: ProbeInput[] | typeof inputs | null) =>
    rows && rows.every((input) => input.bytes !== null)
      ? rows.reduce((sum, input) => sum + (input.bytes ?? 0), 0)
      : "unknown";
  const summary = [
    "### Performance probe ZIP inputs",
    "",
    `Expected (${profile?.expected.length ?? "unknown"}) — ${list(profile?.expected ?? null)}`,
    "",
    `Downloaded — ${inputs.length} ZIPs, ${bytes(inputs)} bytes. Passed to restore after path deduplication — ${bytes(files.filter((file) => !file.duplicatePath))} bytes.`,
    "",
    `Restored — ${restored?.length ?? "unknown"} ZIPs, ${bytes(restored)} bytes. Path coverage — ${coverage}.`,
    "",
    `Missing — ${list(missing)}. Unexpected — ${list(unexpected)}. Duplicate names — ${list(duplicates)}. Duplicate paths or symlinks — ${list(aliases)}.`,
    "",
    `Test results — ${context.attempts ?? "unknown"} attempts, ${context.visible ?? "unknown"} visible, ${context.environments ?? "unknown"} environments.`,
    "",
    "| ZIP | Bytes | Restored |",
    "| --- | ---: | --- |",
    ...inputs.map(
      (input) =>
        `| ${displayName(input.name)} | ${input.bytes ?? "unknown"} | ${input.restored === null ? "unknown" : input.restored ? "yes" : "no"} |`,
    ),
    "",
  ].join("\n");
  return { context, summary };
};

export const clearProbeContext = async (path: string): Promise<void> => {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      console.warn("Could not clear the previous performance probe input JSON");
    }
  });
};

export const writeProbeInputs = async (
  { context, summary }: ReturnType<typeof describeProbeInputs>,
  contextPath?: string,
  summaryPath?: string,
): Promise<void> => {
  if (contextPath) {
    try {
      const staging = await mkdtemp(join(dirname(contextPath), ".probe-inputs-"));
      try {
        const file = join(staging, "context.json");
        await writeFile(file, JSON.stringify(context));
        // Publish the complete file without replacing another writer's context.
        await link(file, contextPath);
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() =>
          console.warn("Could not remove temporary performance probe input JSON"),
        );
      }
    } catch {
      console.warn("Could not write performance probe input JSON");
    }
  }
  if (summaryPath) {
    await appendFile(summaryPath, summary).catch(() => console.warn("Could not write performance probe job summary"));
  }
};

export const finishProbe = (
  stop: PerformanceInstrumentation,
  { succeeded, checkCoverage, coverage }: { succeeded: boolean; checkCoverage: boolean; coverage: ProbeCoverage },
) => (succeeded && (!checkCoverage || coverage === "complete") ? stop() : stop.discard());
