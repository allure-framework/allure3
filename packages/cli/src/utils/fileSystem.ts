import { glob } from "glob";

export const findFilesByGlobs = async (
  basePath: string,
  patterns: readonly string[],
  { dot = true, windowsPathsNoEscape = true }: { dot?: boolean; windowsPathsNoEscape?: boolean } = {},
) => {
  const files: string[] = [];

  for (const pattern of patterns) {
    const searchResults = await glob(pattern, {
      nodir: true,
      dot,
      absolute: true,
      windowsPathsNoEscape,
      cwd: basePath,
    });

    files.push(...searchResults);
  }

  return files;
};

export const findDirectoriesByGlobs = async (
  basePath: string,
  patterns: readonly string[],
  { includeSymlinks = false } = {},
) => {
  const directories: string[] = [];

  for (const pattern of patterns) {
    const options = { dot: true, windowsPathsNoEscape: true, cwd: basePath };
    if (includeSymlinks) {
      const entries = await glob(pattern, { ...options, withFileTypes: true });
      for (const entry of entries) {
        const target = entry.isSymbolicLink() ? await entry.realpath() : undefined;
        if (entry.isDirectory() || (target && (await target.lstat())?.isDirectory())) {
          directories.push(entry.fullpath());
        }
      }
      continue;
    }

    const searchResults = await glob(pattern, { ...options, absolute: true, mark: true, nodir: false });
    const matchedDirs = searchResults.filter((p) => /(\/|\\)$/.test(p));

    directories.push(...matchedDirs);
  }

  return directories;
};

export const findAllureResultDirectories = async (basePath: string, patterns: readonly string[]) => {
  const resolvedPatterns = patterns.length ? patterns : ["./**/allure-results"];
  const resultDirectories = await findDirectoriesByGlobs(basePath, resolvedPatterns);
  return { patterns: resolvedPatterns, resultDirectories };
};
