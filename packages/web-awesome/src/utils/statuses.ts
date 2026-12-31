import { statusesList, type Statistic, type TestStatus } from "@allurereport/core-api";
import type { ReportTree, ReportTreeLeaf } from "types";

const failureStatuses = new Set<TestStatus>(["failed", "broken"]);

export const getResolutionStatus = (leaf: ReportTreeLeaf) =>
  leaf.resolutionStatus ?? leaf.resolution ?? (failureStatuses.has(leaf.status) ? "none" : undefined);

const getRawStatusCounts = (stats: Statistic): Partial<Record<TestStatus, number>> =>
  statusesList.reduce<Partial<Record<TestStatus, number>>>((acc, status) => {
    acc[status] = stats[status];
    return acc;
  }, {});

export const summarizeTestResults = (
  stats: Statistic,
  trees: Record<string, ReportTree> | undefined,
  environmentId?: string,
  allEnvironmentIds: string[] = [],
) => {
  if (!trees) {
    return { statusCounts: getRawStatusCounts(stats), unresolvedIds: undefined };
  }

  // Every status gets an explicit count, so a status whose results are all resolved reads as 0
  // instead of being absent and making callers fall back to the raw stats.
  const counts: Partial<Record<TestStatus, number>> = Object.fromEntries(statusesList.map((status) => [status, 0]));
  // Without a selected environment the counts cover every environment of the report, not only
  // the trees loaded so far, so a missing tree falls back to the raw stats instead of reading as 0.
  const envIds = environmentId ? [environmentId] : allEnvironmentIds.length ? allEnvironmentIds : Object.keys(trees);

  if (envIds.some((envId) => !trees[envId])) {
    return { statusCounts: getRawStatusCounts(stats), unresolvedIds: undefined };
  }

  const unresolvedIds = new Set<string>();

  for (const envId of envIds) {
    for (const leaf of Object.values(trees[envId]?.leavesById ?? {})) {
      const isFailure = failureStatuses.has(leaf.status);

      if (isFailure && getResolutionStatus(leaf) !== "none" && leaf.resolutionState !== "outdated") {
        continue;
      }

      if (isFailure) {
        unresolvedIds.add(leaf.nodeId);
      }

      counts[leaf.status] = (counts[leaf.status] ?? 0) + 1;
    }
  }

  return { statusCounts: counts, unresolvedIds };
};
