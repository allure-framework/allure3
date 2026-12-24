import { lstat, readdir, readlink, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { cwd as processCwd } from "node:process";

export type CleanOutputParams = {
  output: string;
  cwd: string;
  /** Directories with test results; the output must neither contain nor be located inside them */
  resultsDirs?: string[];
  protectDefaultResults?: boolean;
  /** Other files the report reads (dumps, history, known issues); the output must not contain them */
  inputs?: string[];
};

const isSameOrInside = (parent: string, child: string) => {
  const rel = relative(parent, child);

  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** Resolves symlinks of the longest existing part of the path, so the checks can't be fooled by links or casing */
export const realResolve = async (absolute: string): Promise<string> => {
  try {
    return await realpath(absolute);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
    const parent = dirname(absolute);

    return parent === absolute ? absolute : join(await realResolve(parent), basename(absolute));
  }
};

const lstatIfExists = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });

const defaultResultsName = "allure-results";

const isDefaultResultsDirectory = async (parent: string, name: string) => {
  if (name === defaultResultsName) {
    return true;
  }
  if (name.toLowerCase() !== defaultResultsName) {
    return false;
  }

  // A case variant can name a separate directory or the same one, depending on the volume.
  const canonical = await lstatIfExists(join(parent, defaultResultsName));
  if (!canonical) {
    return false;
  }
  const actual = await lstatIfExists(join(parent, name));
  return actual?.dev === canonical.dev && actual.ino === canonical.ino;
};

export const isDefaultResultsPath = async (cwd: string, output: string) => {
  // An ancestor of the workspace itself is outside the discovery scope.
  let parent = cwd;
  for (const name of relative(cwd, output).split(sep)) {
    if (await isDefaultResultsDirectory(parent, name)) {
      return true;
    }
    parent = resolve(parent, name);
  }
  return false;
};

// Recursive removal also reaches hidden directories and paths beyond the watcher's depth limit.
const findDefaultResults = async (output: string): Promise<string | undefined> => {
  const pending = [output];
  while (pending.length) {
    const dir = pending.pop()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const path = join(dir, entry.name);
      if (await isDefaultResultsDirectory(dir, entry.name)) {
        return path;
      }
      pending.push(path);
    }
  }
  return undefined;
};

/** Returns the reason why the output directory must not be removed, or undefined when it is safe to remove */
export const getUnsafeCleanReason = async (params: CleanOutputParams): Promise<string | undefined> => {
  const cwd = resolve(params.cwd);
  const outputPath = resolve(cwd, params.output);
  const output = await realResolve(outputPath);

  if (output === parse(output).root) {
    return "it is a filesystem root";
  }

  // `--output package.json --clean` must not delete an unrelated file
  if ((await stat(output).catch(() => undefined))?.isDirectory() === false) {
    return "it is not a directory";
  }

  // POSIX resolves links before "..". Keep the path the child or dump writer actually opens.
  const fromCwd = (path: string) => (isAbsolute(path) ? path : `${cwd}${sep}${path}`);
  const mustSurvive: [label: string, path: string, directory?: boolean][] = [
    ["the working directory", cwd],
    ["the process working directory", processCwd()],
    ["the home directory", homedir()],
  ];
  for (const dir of params.resultsDirs ?? []) {
    mustSurvive.push(["a results directory", fromCwd(dir), true]);
  }
  for (const file of params.inputs ?? []) {
    mustSurvive.push(["an input file", fromCwd(file)]);
  }

  // realpath gives only the final target. Reaching it can also require a link
  // or a directory before ".." that would disappear with the report.
  const checked = new Set<string>();
  const dependsOnOutput = async (path: string, target: string): Promise<boolean> => {
    if (isSameOrInside(outputPath, path) || isSameOrInside(output, target)) {
      return true;
    }
    if (path === target || checked.has(path)) {
      return false;
    }
    checked.add(path);

    const parent = dirname(path);
    const realParent = await realResolve(parent);
    if (await dependsOnOutput(parent, realParent)) {
      return true;
    }

    const entry = await lstatIfExists(path);
    if (!entry?.isSymbolicLink()) {
      return false;
    }
    const link = await readlink(path);
    const next = isAbsolute(link) ? link : `${realParent}${sep}${link}`;
    return dependsOnOutput(next, await realResolve(next));
  };

  for (const [label, path, resultsDir] of mustSurvive) {
    const target = await realResolve(path);
    if (await dependsOnOutput(path, target)) {
      return `it is or contains a path required by ${label} (${path})`;
    }
    if (resultsDir && isSameOrInside(target, output)) {
      return `it is located inside a results directory (${path})`;
    }
  }

  if (params.protectDefaultResults) {
    if (
      (await isDefaultResultsPath(cwd, outputPath)) ||
      (output !== outputPath && (await isDefaultResultsPath(cwd, output)))
    ) {
      return "it matches or lies inside a results directory";
    }
    const entry = await lstatIfExists(outputPath);
    // Replacing a link to a local directory would also hide results reached through that link.
    const localDirectoryLink =
      entry?.isSymbolicLink() && isSameOrInside(cwd, output) && (await lstatIfExists(output))?.isDirectory();
    if (entry?.isDirectory() || localDirectoryLink) {
      const results = await findDefaultResults(output);
      if (results) {
        return `it contains a results directory (${results})`;
      }
    }
  }

  return undefined;
};

/** Removes the report output directory. Throws when the path is considered dangerous; a missing directory is fine */
export const cleanOutputDirectory = async (params: CleanOutputParams) => {
  const output = resolve(params.cwd, params.output);
  const reason = await getUnsafeCleanReason(params);

  if (reason) {
    throw new Error(`Refusing to clean the output directory ${output}: ${reason}`);
  }

  await rm(output, { recursive: true, force: true });
};

/** Checks whether the output directory already contains files, e.g. a report generated by a previous run */
export const isOutputDirectoryNotEmpty = async (cwd: string, output: string): Promise<boolean> => {
  try {
    return (await readdir(resolve(cwd, output))).length > 0;
  } catch {
    return false;
  }
};
