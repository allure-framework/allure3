import { lstatSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { cwd as processCwd } from "node:process";

import type { FullConfig } from "@allurereport/core";
import { UsageError } from "clipanion";
import { hasMagic } from "glob";

import { cleanOutputDirectory, isDefaultResultsPath, realResolve } from "../../utils/cleanOutput.js";
import { findDirectoriesByGlobs, findFilesByGlobs } from "../../utils/fileSystem.js";

export const cleanReportOutput = async (
  cwd: string,
  config: FullConfig,
  {
    resultsDirs,
    inputs,
    protectDefaultResults,
  }: {
    resultsDirs: string[];
    inputs: (string | undefined)[];
    protectDefaultResults?: boolean;
  },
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
    protectDefaultResults,
    inputs: [config.historyPath, config.configPath, ...inputs, ...globalAttachments].filter(
      (path): path is string => !!path,
    ),
  });
};

const explicitResultsDirectories = async (cwd: string, patterns: string[]) => {
  // Even patterns without magic can be transformed by glob, e.g. "[r]esults".
  const dirs = new Set(await findDirectoriesByGlobs(cwd, patterns, { includeSymlinks: true }));
  for (const pattern of patterns) {
    if (!hasMagic(pattern, { magicalBraces: true, windowsPathsNoEscape: true })) {
      // Protect explicitly named directories even before the child creates them.
      dirs.add(resolve(cwd, pattern.replaceAll("\\", "/")));
    }
  }
  return [...dirs];
};

export const cleanLiveOutput = async (
  cwd: string,
  config: FullConfig,
  patterns: string[],
  childEnv?: { ALLURE_TESTPLAN_PATH?: string; ALLURE_RESULTS_DIR?: string },
) => {
  try {
    const protectDefaultResults = patterns.length === 0;
    if (
      protectDefaultResults &&
      !childEnv?.ALLURE_RESULTS_DIR &&
      !lstatSync(config.output, { throwIfNoEntry: false }) &&
      !(await isDefaultResultsPath(cwd, config.output)) &&
      !(await isDefaultResultsPath(cwd, await realResolve(config.output)))
    ) {
      return;
    }
    const resultsDirs = protectDefaultResults ? [] : await explicitResultsDirectories(cwd, patterns);
    if (childEnv?.ALLURE_RESULTS_DIR) {
      resultsDirs.push(childEnv.ALLURE_RESULTS_DIR);
    }

    const inputs = [childEnv?.ALLURE_TESTPLAN_PATH];
    if (config.dump) {
      // Watch writes its archive relative to the process, even with --cwd. Preserve ".." like AllureReport.
      const archive = `${config.dump}.zip`;
      inputs.push(isAbsolute(archive) ? archive : `${processCwd()}${sep}${archive}`);
    }
    await cleanReportOutput(cwd, config, { resultsDirs, inputs, protectDefaultResults });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};
