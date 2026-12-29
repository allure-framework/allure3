import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import type { PluginSummary } from "@allurereport/plugin-api";

import { resolvePathUnderOutputRoot } from "./safeOutputPath.js";

const statIfPresent = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });

type RootAssets = { files: string[]; legacyUntil?: number };
type RootReport = { assets: RootAssets; manifest?: string; publishedAt: number };

const manifestPath = (output: string, reportId: string) => join(output, `.allure-${reportId}.json`);

export const writeRootAssets = async (output: string, reportId: string, assets: RootAssets) => {
  const path = manifestPath(output, reportId);

  await writeFile(path, JSON.stringify(assets), { flag: "wx" });

  return path;
};

export const readRootReport = async (output: string, pluginId: string): Promise<RootReport | undefined> => {
  const path = join(output, "summary.json");
  const stats = await statIfPresent(path);

  if (!stats?.isFile()) {
    return;
  }

  const summary = await readFile(path, "utf8");
  let previous: PluginSummary;

  try {
    previous = JSON.parse(summary);
  } catch {
    return;
  }

  const reportId = previous?.meta?.reportId;

  if (previous?.pluginId !== pluginId || typeof reportId !== "string" || !/^[a-f0-9-]{36}$/i.test(reportId)) {
    return;
  }

  // The summary can outlive the page. Look for the same run in the report options or Allure 2 meta tag
  // without loading an entire single-file report into memory.
  const markers = [`"reportUuid":${JSON.stringify(reportId)}`, `name="allure-report-uuid" content="${reportId}"`];
  const overlap = Math.max(...markers.map((marker) => marker.length)) - 1;
  let tail = "";

  for await (const chunk of createReadStream(join(output, "index.html"), { encoding: "utf8" })) {
    const text = tail + chunk;

    if (markers.some((marker) => text.includes(marker))) {
      const manifest = manifestPath(output, reportId);

      if ((await statIfPresent(manifest))?.isFile()) {
        const assets: RootAssets = JSON.parse(await readFile(manifest, "utf8"));

        return { assets, manifest, publishedAt: stats.mtimeMs };
      }

      // Older reports lack an inventory. A single-file report never owned any external assets.
      return {
        assets: { files: [], legacyUntil: previous.meta?.singleFile ? undefined : stats.ctimeMs },
        publishedAt: stats.mtimeMs,
      };
    }
    tail = text.slice(-overlap);
  }
};

// Only move files written by this generation. Both directories can contain unrelated files.
export const refreshRootReport = async (
  output: string,
  pluginId: string,
  previous: RootReport,
  assets: string[],
  reportId: string,
) => {
  const source = join(output, pluginId);
  const directories = new Set<string>();
  const ensureDirectory = async (dir: string): Promise<void> => {
    if (!dir || dir === "." || directories.has(dir)) {
      return;
    }

    await ensureDirectory(dirname(dir));
    const path = join(output, dir);
    const stats = await statIfPresent(path);

    if (!stats) {
      await mkdir(path);
    } else if (!stats.isDirectory()) {
      throw new Error(`Cannot move report files into ${path}: expected a directory`);
    }
    directories.add(dir);
  };

  const owned = new Set(previous.assets.files);
  const replacements = new Set(["summary.json"]);

  for (const file of assets) {
    const target = resolvePathUnderOutputRoot(output, file);
    await ensureDirectory(relative(output, dirname(target)));
    const stats = await statIfPresent(target);

    if (!stats) {
      continue;
    }

    // A path can be reused by the user while a widget is absent. Copying a file can preserve its mtime.
    const tracked = owned.has(file);
    const lastWrite = tracked ? Math.max(stats.mtimeMs, stats.birthtimeMs) : stats.ctimeMs;
    const cutoff = tracked ? previous.publishedAt : previous.assets.legacyUntil;

    if (cutoff === undefined || lastWrite > cutoff || !stats.isFile()) {
      throw new Error(`Cannot replace existing path with a report file: ${target}`);
    }
    replacements.add(file);
  }

  for (const file of assets) {
    owned.add(file);
  }

  const manifest = await writeRootAssets(output, reportId, {
    files: [...owned],
    legacyUntil: previous.assets.legacyUntil,
  });
  // Keep replaced files until index.html is in place. A failed refresh must be safe to retry.
  const backup = await mkdtemp(join(source, ".previous-"));
  const moved: string[] = [];
  const saved = new Map<string, string>();

  try {
    for (const file of [...assets, "summary.json"]) {
      const target = join(output, file);

      if (replacements.has(file)) {
        const copy = join(backup, String(saved.size));

        await rename(target, copy);
        saved.set(target, copy);
      }
      await rename(resolvePathUnderOutputRoot(source, file), target);
      moved.push(file);
    }
    await rename(join(source, "index.html"), join(output, "index.html"));
  } catch (error) {
    for (const file of moved) {
      await rename(join(output, file), join(source, file));
    }
    for (const [target, copy] of saved) {
      await rename(copy, target);
    }
    await rmdir(backup);
    await unlink(manifest);
    throw error;
  }

  await rm(backup, { recursive: true });
  if (previous.manifest) {
    await unlink(previous.manifest);
  }

  for (const dir of [...directories].reverse().concat(".")) {
    await rmdir(join(source, dir)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY") {
        throw error;
      }
    });
  }
};
