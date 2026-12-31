import console from "node:console";
import { createHash, hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import type { PluginSummary } from "@allurereport/plugin-api";
import { mapConcurrently } from "@allurereport/plugin-api/internal/report";

import { resolvePathUnderOutputRoot } from "./safeOutputPath.js";

type Fingerprints = Record<string, string>;
type Move = { file: string; action: "add" | "replace" | "retire"; children?: string[]; sourceDir?: string };

export const TEST_RESULTS_REGISTRY_FILENAME = "test-results.json";

const concurrency = 32;
const manifestPath = (output: string, reportId: string) => join(output, `allure-${reportId}.json`);

const statIfPresent = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });

export const fileFingerprint = (data: Buffer) => `${data.length}:${hash("sha256", data, "base64")}`;

const matchesFingerprint = async (path: string, size: number, expected: string) => {
  if (!expected.startsWith(`${size}:`)) {
    return false;
  }

  // A single-file report or an attachment may be too large to buffer during verification.
  if (size < 1024 * 1024) {
    return fileFingerprint(await readFile(path)) === expected;
  }

  const digest = createHash("sha256");

  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }

  return `${size}:${digest.digest("base64")}` === expected;
};

export const writeRootAssets = async (output: string, reportId: string, files: Fingerprints) => {
  const path = manifestPath(output, reportId);

  await writeFile(path, JSON.stringify(files), { flag: "wx" });

  return path;
};

const readJson = async (path: string) => {
  if (!(await statIfPresent(path))?.isFile()) {
    return;
  }

  const text = await readFile(path, "utf8");

  try {
    return JSON.parse(text);
  } catch {
    return;
  }
};

const groupMoves = async (output: string, source: string, moves: Move[], directories: Set<string>) => {
  const result: Move[] = [];

  for (const [dir, group] of Map.groupBy(moves, ({ file }) => dirname(file))) {
    // Either directory can contain user files. Only swap two directories made up entirely of replacements.
    if (dir !== "." && group.length > concurrency && group.every(({ action }) => action === "replace")) {
      const names = new Set(group.map(({ file }) => basename(file)));
      const [current, staged] = await Promise.all([readdir(join(output, dir)), readdir(join(source, dir))]);
      const matches = (entries: string[]) => names.size === entries.length && entries.every((name) => names.has(name));

      if (matches(current) && matches(staged)) {
        result.push({ file: dir, action: "replace", children: current });
        directories.delete(dir);
        continue;
      }
    }
    for (const move of group) {
      result.push(move);
    }
  }

  return result;
};

const installReport = async (output: string, source: string, moves: Move[], reportId: string, files: Fingerprints) => {
  const backup = await mkdtemp(join(source, ".previous-"));
  const moved: Move[] = [];
  const saved = new Map<Move, string>();
  let backupIndex = 0;
  let manifest: string | undefined;

  try {
    manifest = await writeRootAssets(output, reportId, files);
    // mapConcurrently waits for all started moves before rollback. The old page stays until the last rename.
    await mapConcurrently(
      moves,
      async (move) => {
        const target = join(output, move.file);

        if (move.action !== "add") {
          const copy = join(backup, String(backupIndex++));

          await rename(target, copy);
          saved.set(move, copy);
        }
        if (move.action !== "retire") {
          await rename(join(move.sourceDir ?? source, move.file), target);
          moved.push(move);
        }
      },
      concurrency,
    );
    await rename(join(source, "index.html"), join(output, "index.html"));
  } catch (error) {
    for (const { file, sourceDir } of moved) {
      await rename(join(output, file), join(sourceDir ?? source, file));
    }
    for (const [move, copy] of saved) {
      await rename(copy, join(output, move.file));
    }
    await rmdir(backup);
    if (manifest) {
      await unlink(manifest);
    }
    throw error;
  }

  const copies: string[] = [];

  for (const [{ children }, copy] of saved) {
    if (children) {
      await mapConcurrently(children, (child) => unlink(join(copy, child)), concurrency);
      await rmdir(copy);
    } else {
      copies.push(copy);
    }
  }
  await mapConcurrently(copies, unlink, concurrency);
  await rmdir(backup);
};

// Decide where history should point before uploading. Publication can still rewrite summary.json.
export const planRootRefresh = async (output: string, pluginId: string, files: Fingerprints, reportId: string) => {
  const source = join(output, pluginId);
  const keepNested = (path: string) => {
    console.warn(`Cannot verify ownership of ${path}. The new report is at ${join(source, "index.html")}.`);
  };
  const summaryPath = join(output, "summary.json");
  const summary: PluginSummary | undefined = await readJson(summaryPath);
  const previousId = summary?.meta?.reportId;

  if (summary?.pluginId !== pluginId || typeof previousId !== "string" || !/^[a-f0-9-]{36}$/i.test(previousId)) {
    return keepNested(summaryPath);
  }

  const manifest = manifestPath(output, previousId);
  const previous: Fingerprints | undefined = await readJson(manifest);

  if (!previous || typeof previous["index.html"] !== "string" || typeof previous["summary.json"] !== "string") {
    return keepNested(manifest);
  }

  const directories = new Set<string>();
  const addDirectory = (dir: string) => {
    if (dir === "." || directories.has(dir)) {
      return;
    }
    addDirectory(dirname(dir));
    directories.add(dir);
  };
  const addPath = (key: string) => {
    const file = relative(output, resolvePathUnderOutputRoot(output, key));
    addDirectory(dirname(file));
    return { file, key };
  };
  const paths = Object.keys(files).map(addPath);
  const required = new Set(directories);
  const retained: Fingerprints = Object.create(null);
  for (const key of Object.keys(previous)) {
    if (Object.hasOwn(files, key)) {
      continue;
    }
    // Readers can request old cards and widgets directly. Static assets stay until --clean.
    if (
      key.endsWith(".json") &&
      (key.startsWith("data/test-results/") || key.startsWith("widgets/")) &&
      !key.includes("\\") &&
      !key.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      paths.push(addPath(key));
    } else {
      retained[key] = previous[key];
    }
  }
  const missing: string[] = [];

  for (const dir of directories) {
    const path = join(output, dir);
    const stats = await statIfPresent(path);

    if (!stats && required.has(dir)) {
      missing.push(path);
    } else if (stats && !stats.isDirectory()) {
      return keepNested(path);
    }
  }

  const unchanged: string[] = [];
  const moves: Move[] = [];
  const conflicts = await mapConcurrently(
    paths,
    async ({ file, key }) => {
      const target = join(output, file);
      const stats = await statIfPresent(target);

      const retire = !Object.hasOwn(files, key);
      if (retire && !stats) {
        return;
      }
      if (stats) {
        const expected = previous[key];
        if (
          !stats.isFile() ||
          typeof expected !== "string" ||
          !(await matchesFingerprint(target, stats.size, expected))
        ) {
          return retire ? undefined : target;
        }
        if (key !== "index.html" && key !== "summary.json" && files[key] === expected) {
          unchanged.push(file);
          return;
        }
      }
      if (retire) {
        moves.push({ file, action: "retire" });
      } else if (key !== "index.html") {
        moves.push({ file, action: stats ? "replace" : "add" });
      }
    },
    concurrency,
  );
  const conflict = conflicts.find(Boolean);

  if (conflict) {
    return keepNested(conflict);
  }

  const grouped = await groupMoves(output, source, moves, directories);

  return async (registryDir: string) => {
    const registry = await statIfPresent(join(output, TEST_RESULTS_REGISTRY_FILENAME));
    if (registry && !registry.isFile()) {
      throw new Error(`Cannot replace ${join(output, TEST_RESULTS_REGISTRY_FILENAME)} with a test result registry`);
    }
    grouped.push({
      file: TEST_RESULTS_REGISTRY_FILENAME,
      sourceDir: registryDir,
      action: registry ? "replace" : "add",
    });
    for (const path of missing) {
      await mkdir(path);
    }
    await installReport(output, source, grouped, reportId, { ...retained, ...files });
    await unlink(manifest);
    await mapConcurrently(unchanged, (file) => unlink(join(source, file)), concurrency);

    for (const dir of [...directories]
      .filter((dir) => required.has(dir))
      .reverse()
      .concat(".")) {
      await rmdir(join(source, dir)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOTEMPTY") {
          throw error;
        }
      });
    }
  };
};
