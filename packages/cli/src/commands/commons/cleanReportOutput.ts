import { lstatSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { cwd as processCwd } from "node:process";

import type { FullConfig } from "@allurereport/core";
import { findMatching } from "@allurereport/directory-watcher";
import { UsageError } from "clipanion";
import { hasMagic } from "glob";

import { cleanOutputDirectory, realResolve } from "../../utils/cleanOutput.js";
import { findDirectoriesByGlobs, findFilesByGlobs } from "../../utils/fileSystem.js";

export const cleanReportOutput = async (
  cwd: string,
  config: FullConfig,
  resultsDirs: string[],
  inputs: (string | undefined)[],
) => {
  // Match the base and glob options used by AllureReport.start().
  const globalAttachments = await findFilesByGlobs(config.cwd ?? processCwd(), config.globalAttachments ?? [], {
    dot: false,
    windowsPathsNoEscape: false,
  });

  await cleanOutputDirectory({
    output: config.output,
    cwd,
    resultsDirs,
    inputs: [config.historyPath, config.configPath, ...inputs, ...globalAttachments].filter(
      (path): path is string => !!path,
    ),
  });
};

const liveResultsDirectories = async (cwd: string, patterns: string[]) => {
  if (patterns.length) {
    // Even patterns without magic can be transformed by glob, e.g. "[r]esults".
    const dirs = new Set(await findDirectoriesByGlobs(cwd, patterns, { includeSymlinks: true }));
    for (const pattern of patterns) {
      if (!hasMagic(pattern, { magicalBraces: true, windowsPathsNoEscape: true })) {
        // Protect explicitly named directories even before the child creates them.
        dirs.add(resolve(cwd, pattern.replaceAll("\\", "/")));
      }
    }
    return [...dirs];
  }

  // Match the name-based watcher's depth and directory exclusions.
  const results = new Set<string>();
  const complete = await findMatching(cwd, results, (entry) => entry.isDirectory() && entry.name === "allure-results");
  if (!complete) {
    throw new Error("Refusing to clean the output directory because results discovery did not finish");
  }
  return [...results];
};

export const cleanLiveOutput = async (
  cwd: string,
  config: FullConfig,
  patterns: string[],
  childEnv?: { ALLURE_TESTPLAN_PATH?: string; ALLURE_RESULTS_DIR?: string },
) => {
  try {
    // A fresh site cannot contain existing results. Avoid scanning the whole workspace
    // unless the output itself could land in an automatically discovered results directory.
    if (
      !patterns.length &&
      !childEnv?.ALLURE_RESULTS_DIR &&
      !lstatSync(config.output, { throwIfNoEntry: false }) &&
      !(await realResolve(config.output)).split(sep).includes("allure-results")
    ) {
      return;
    }
    const dirs = await liveResultsDirectories(cwd, patterns);
    if (childEnv?.ALLURE_RESULTS_DIR) {
      dirs.push(childEnv.ALLURE_RESULTS_DIR);
    }

    const inputs = [childEnv?.ALLURE_TESTPLAN_PATH];
    if (config.dump) {
      // Watch writes its archive relative to the process, even with --cwd. Preserve ".." like AllureReport.
      const archive = `${config.dump}.zip`;
      inputs.push(isAbsolute(archive) ? archive : `${processCwd()}${sep}${archive}`);
    }
    await cleanReportOutput(cwd, config, dirs, inputs);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};
