import { createDictionary } from "@allurereport/core-api";
import {
  applySubtreeToggleState,
  buildFilterPredicate,
  collectExpandableSubtreeNodes,
  errorMessageFromUnknown,
  fetchReportJsonData,
  getReportStorageKey,
  loadFromLocalStorage,
  readLocalStorage,
  type SubtreeNodeState,
  type SubtreeToggleState,
  writeLocalStorage,
} from "@allurereport/web-commons";
import { batch, computed, effect, signal } from "@preact/signals";
import type { ReportRecursiveTree as RecursiveTree } from "types";
import type { ReportTree, ReportTreeGroup } from "types";

import type { StoreSignalState } from "@/stores/types";
import { getResolutionStatus, summarizeTestResults } from "@/utils/statuses";
import { compactTreeGroups } from "@/utils/tree";
import { createRecursiveTree, isRecursiveTreeEmpty } from "@/utils/treeFilters";

import { collapsedEnvironments, currentEnvironment, environmentsStore } from "./env";
import { fetchEnvSearchIndexes, resetSearchIndexes, searchIndexesStore, searchNodeIds } from "./search";
import { reportStatsStore, statsByEnvStore } from "./stats";
import { treeNonQueryFilters, treeQueryFilterValue } from "./treeFilters/store";
import { sortBy } from "./treeSort";

export const treeStore = signal<StoreSignalState<Record<string, ReportTree>>>({
  loading: true,
  error: undefined,
  data: undefined,
});

export const currentResultSummary = computed(() => {
  const env = currentEnvironment.value;
  const stats = env ? statsByEnvStore.value.data[env] : reportStatsStore.value.data;

  if (!stats) {
    return undefined;
  }

  return summarizeTestResults(
    stats,
    treeStore.value.data,
    env,
    environmentsStore.value.data.map(({ id }) => id),
  );
});

export const noTests = computed(() => {
  return Object.values(treeStore?.value?.data ?? {}).every(
    ({ leavesById }) => !leavesById || !Object.keys(leavesById).length,
  );
});

export const collapsedTrees = signal(
  new Set(loadFromLocalStorage<string[]>(getReportStorageKey("collapsedTrees"), [])),
);
export const expandedTrees = signal(new Set(loadFromLocalStorage<string[]>(getReportStorageKey("expandedTrees"), [])));

const savedSubtreeSets = new WeakSet<Set<string>>();
const saveTreeIds = (key: "expandedTrees" | "collapsedTrees", ids: Iterable<string>) =>
  writeLocalStorage(getReportStorageKey(key), JSON.stringify([...ids]));

effect(() => {
  const ids = collapsedTrees.value;
  if (!savedSubtreeSets.delete(ids)) {
    saveTreeIds("collapsedTrees", ids);
  }
});

effect(() => {
  const ids = expandedTrees.value;
  if (!savedSubtreeSets.delete(ids)) {
    saveTreeIds("expandedTrees", ids);
  }
});

export const isTreeOpened = (id: string, openedByDefault = true): boolean => {
  if (openedByDefault) {
    return !collapsedTrees.value.has(id);
  }

  return expandedTrees.value.has(id);
};

const setTreeStoredState = (id: string, shouldBeOpened: boolean, openedByDefault: boolean) => {
  if (openedByDefault) {
    const nextCollapsedTrees = new Set(collapsedTrees.value);
    if (shouldBeOpened) {
      nextCollapsedTrees.delete(id);
    } else {
      nextCollapsedTrees.add(id);
    }
    collapsedTrees.value = nextCollapsedTrees;
    return;
  }

  const nextExpandedTrees = new Set(expandedTrees.value);
  if (shouldBeOpened) {
    nextExpandedTrees.add(id);
  } else {
    nextExpandedTrees.delete(id);
  }
  expandedTrees.value = nextExpandedTrees;
};

export const toggleTree = (id: string, openedByDefault = true) => {
  setTreeStoredState(id, !isTreeOpened(id, openedByDefault), openedByDefault);
};

export const setTreeOpened = (id: string, shouldBeOpened: boolean, openedByDefault = true) => {
  setTreeStoredState(id, shouldBeOpened, openedByDefault);
};

export const setSubtreeState = (
  nodes: SubtreeNodeState[],
  state: SubtreeToggleState,
  toScopedId: (id: string) => string,
) => {
  // In first-level mode the root opens before its descendants close. That first write can change the space left.
  const root = nodes[0];
  if (state === "first" && root?.isRoot) {
    const id = toScopedId(root.id);
    if (!isTreeOpened(id, root.openedByDefault)) {
      setTreeOpened(id, true, root.openedByDefault);
    }
  }

  let collapsed: Set<string> | undefined;
  let expanded: Set<string> | undefined;
  let firstRemoval: { id: string; prefixSize: number } | undefined;

  applySubtreeToggleState(nodes, state, {
    toScopedId,
    isOpened: (id, openedByDefault) =>
      openedByDefault ? !(collapsed ?? collapsedTrees.peek()).has(id) : (expanded ?? expandedTrees.peek()).has(id),
    setOpened: (id, shouldOpen, openedByDefault) => {
      const overrides = openedByDefault
        ? (collapsed ??= new Set(collapsedTrees.peek()))
        : (expanded ??= new Set(expandedTrees.peek()));

      if (shouldOpen === openedByDefault) {
        firstRemoval ??= { id, prefixSize: (openedByDefault ? expanded : collapsed)?.size ?? 0 };
        overrides.delete(id);
      } else {
        overrides.add(id);
      }
    },
  });

  const growing = state === "all" ? expanded : collapsed;
  if (growing) {
    const growingKey = state === "all" ? "expandedTrees" : "collapsedTrees";
    const shrinkingKey = state === "all" ? "collapsedTrees" : "expandedTrees";
    const previous = state === "all" ? collapsedTrees.peek() : expandedTrees.peek();

    // After a failed save or a change in another tab, the first removal can take more space
    // than the stored set. Save through that removal in order. Every later removal frees space.
    let saved = true;
    if (firstRemoval && readLocalStorage(getReportStorageKey(shrinkingKey)) !== JSON.stringify([...previous])) {
      const { id, prefixSize } = firstRemoval;
      saved =
        (!prefixSize || saveTreeIds(growingKey, [...growing].slice(0, prefixSize))) &&
        saveTreeIds(
          shrinkingKey,
          [...previous].filter((item) => item !== id),
        );
    }

    if (!saved || !saveTreeIds(growingKey, growing)) {
      applySubtreeToggleState(nodes, state, { toScopedId, isOpened: isTreeOpened, setOpened: setTreeOpened });
      return;
    }
    savedSubtreeSets.add(growing);
  }

  batch(() => {
    if (collapsed) {
      collapsedTrees.value = collapsed;
    }
    if (expanded) {
      expandedTrees.value = expanded;
    }
  });
};

let latestTreeRequest = 0;

export const fetchEnvTreesData = async (envs: string[], options?: { force?: boolean }) => {
  const requestId = ++latestTreeRequest;
  const previous = treeStore.peek();
  const cached = options?.force ? undefined : previous.data;
  const envsToFetch = envs.filter((env) => !cached?.[env]);

  if (options?.force) {
    // Inactive environments will load their new trees and indexes on selection.
    resetSearchIndexes();
  }

  if (envsToFetch.length === 0) {
    if (previous.loading || previous.error || options?.force) {
      treeStore.value = { data: cached, loading: false };
    }
    return;
  }

  treeStore.value = { data: cached, loading: true };

  try {
    const data = await Promise.all(
      envsToFetch.map(async (env) => {
        const tree = await fetchReportJsonData<ReportTree>(`widgets/${env}/tree.json`, { bustCache: true });

        // Older reports have no resolutionStatus field for the Results filters.
        for (const leaf of Object.values(tree.leavesById ?? {})) {
          const resolutionStatus = getResolutionStatus(leaf);

          if (resolutionStatus !== leaf.resolutionStatus) {
            leaf.resolutionStatus = resolutionStatus;
          }
        }

        return tree;
      }),
    );

    if (requestId !== latestTreeRequest) {
      return;
    }

    const byEnv = Object.assign(createDictionary<ReportTree>(), cached);

    envsToFetch.forEach((env, index) => {
      byEnv[env] = data[index];
    });

    treeStore.value = {
      data: byEnv,
      loading: false,
      error: undefined,
    };
  } catch (e) {
    if (requestId !== latestTreeRequest) {
      return;
    }

    treeStore.value = {
      ...treeStore.peek(),
      error: errorMessageFromUnknown(e),
      loading: false,
    };
  }
};

const treeEntries = computed(() => (treeStore.value.data ? Object.entries(treeStore.value.data) : []));

const alwaysTruePredicate = () => true;
let searchIndexPrefetchTimer: ReturnType<typeof setTimeout> | undefined;

const filterPredicate = computed(() => {
  if (treeNonQueryFilters.value.length === 0) {
    return alwaysTruePredicate;
  }

  return buildFilterPredicate(treeNonQueryFilters.value);
});

effect(() => {
  if (!treeQueryFilterValue.value?.trim()) {
    return;
  }

  const treeEnvIds = Object.keys(treeStore.value.data ?? {});
  const envsToFetch = currentEnvironment.value ? [currentEnvironment.value] : treeEnvIds;

  if (envsToFetch.length === 0) {
    return;
  }

  fetchEnvSearchIndexes(envsToFetch);
});

effect(() => {
  const treeEnvIds = Object.keys(treeStore.value.data ?? {});

  if (treeEnvIds.length === 0 || searchIndexPrefetchTimer) {
    return;
  }

  searchIndexPrefetchTimer = setTimeout(() => {
    searchIndexPrefetchTimer = undefined;
    fetchEnvSearchIndexes(treeEnvIds);
  }, 0);
});

const searchFilterPredicate = (env: string) => {
  const query = treeQueryFilterValue.value?.trim();

  if (!query) {
    return alwaysTruePredicate;
  }

  const searchIndex = searchIndexesStore.value.data?.[env];

  if (!searchIndex) {
    fetchEnvSearchIndexes([env]);

    return alwaysTruePredicate;
  }

  const matchingNodeIds = searchNodeIds(searchIndex, query);

  return (leaf: { nodeId: string }) => matchingNodeIds.has(leaf.nodeId);
};

export const filteredTree = computed(() => {
  return treeEntries.value.reduce((acc, [key, value]) => {
    if (!value) {
      return acc;
    }

    const { root, leavesById, groupsById } = value;
    const envSearchFilterPredicate = searchFilterPredicate(key);

    const tree = createRecursiveTree({
      group: root as ReportTreeGroup,
      leavesById,
      groupsById,
      filterPredicate: (leaf) => filterPredicate.value(leaf) && envSearchFilterPredicate(leaf),
      sortBy: sortBy.value,
    });

    acc[key] = compactTreeGroups(tree, groupsById);
    return acc;
  }, createDictionary<RecursiveTree>());
});

/**
 * Trees in the report's environment order. Object keys can't keep it: they follow the loading order, integers first.
 */
export const orderedEnvTrees = computed(() => {
  const order = new Map(environmentsStore.value.data.map(({ id }, index) => [id, index]));
  const position = (id: string) => order.get(id) ?? order.size;

  return Object.entries(filteredTree.value).sort(([a], [b]) => position(a) - position(b));
});

export const noTestsFound = computed(
  () => !Object.values(filteredTree.value).some((tree) => !isRecursiveTreeEmpty(tree)),
);

type TreeBreadcrumb = {
  environmentId: string;
  nodeId: string;
  name: string;
};

const findBreadcrumbs = (
  tree: RecursiveTree,
  leafNodeId: string,
  environmentId: string,
  path: TreeBreadcrumb[],
): TreeBreadcrumb[] | undefined => {
  if (tree.leaves.some((leaf) => leaf.nodeId === leafNodeId)) {
    return path;
  }

  for (const subTree of tree.trees) {
    const found = findBreadcrumbs(subTree, leafNodeId, environmentId, [
      ...path,
      { environmentId, nodeId: subTree.nodeId, name: subTree.name },
    ]);

    if (found) {
      return found;
    }
  }

  return undefined;
};

/**
 * Path of the test result through the tree the user is looking at, filters and search included,
 * so every segment points to a node that's actually there.
 */
export const getTreeBreadcrumbs = (testResultId?: string): TreeBreadcrumb[] => {
  if (!testResultId) {
    return [];
  }

  const trees = filteredTree.value;
  const selectedEnv = currentEnvironment.value;
  const selectedTree = trees[selectedEnv];

  if (selectedTree) {
    return findBreadcrumbs(selectedTree, testResultId, selectedEnv, []) ?? [];
  }

  for (const [environmentId, tree] of Object.entries(trees)) {
    const path = findBreadcrumbs(tree, testResultId, environmentId, []);

    if (path) {
      return path;
    }
  }

  return [];
};

const rootOpenedByDefault = (node: SubtreeNodeState): SubtreeNodeState =>
  node.isRoot ? { ...node, openedByDefault: true } : node;

const renderedEnvTrees = computed(() => {
  const trees = filteredTree.value;
  const environments = environmentsStore.value.data;
  const soleEnvironment = environments.length === 1 ? environments[0]?.id : currentEnvironment.value;
  const soleTree = soleEnvironment ? trees[soleEnvironment] : undefined;

  if (soleTree) {
    return [{ envId: soleEnvironment as string, tree: soleTree, hasSection: false }];
  }

  return Object.entries(trees).map(([envId, tree]) => ({ envId, tree, hasSection: true }));
});

const expandableTreeNodes = computed<SubtreeNodeState[]>(() =>
  renderedEnvTrees.value.flatMap(({ envId, tree, hasSection }) =>
    collectExpandableSubtreeNodes(tree).map((node) => ({
      ...rootOpenedByDefault(node),
      id: hasSection ? `${envId}:${node.id}` : node.id,
    })),
  ),
);

const environmentSectionIds = computed(() =>
  renderedEnvTrees.value.filter(({ hasSection }) => hasSection).map(({ envId }) => envId),
);

const collapsibleTreeNodes = computed(() => expandableTreeNodes.value.filter((node) => !node.isRoot));

export const hasCollapsibleTrees = computed(() => collapsibleTreeNodes.value.length > 0);

export const allTreesCollapsed = computed(() => {
  const everyEnvironmentCollapsed = environmentSectionIds.value.every((envId) =>
    collapsedEnvironments.value.includes(envId),
  );

  return (
    everyEnvironmentCollapsed &&
    collapsibleTreeNodes.value.every((node) => !isTreeOpened(node.id, node.openedByDefault))
  );
});

export const allTreesExpanded = computed(() => {
  const everyEnvironmentExpanded = environmentSectionIds.value.every(
    (envId) => !collapsedEnvironments.value.includes(envId),
  );

  return (
    everyEnvironmentExpanded && collapsibleTreeNodes.value.every((node) => isTreeOpened(node.id, node.openedByDefault))
  );
});

// when every group is opened by default, there is no default view to go back to, so it is the same as expanded
export const canResetTreesToDefault = computed(() => collapsibleTreeNodes.value.some((node) => !node.openedByDefault));

// only the nodes of the rendered trees are touched, the same sets keep the state of steps, fixtures and filtered out groups
export const resetTreesToDefault = () => {
  const nextCollapsedTrees = new Set(collapsedTrees.peek());
  const nextExpandedTrees = new Set(expandedTrees.peek());
  const sectionIds = new Set(environmentSectionIds.peek());

  expandableTreeNodes.peek().forEach(({ id }) => {
    nextCollapsedTrees.delete(id);
    nextExpandedTrees.delete(id);
  });

  batch(() => {
    collapsedTrees.value = nextCollapsedTrees;
    expandedTrees.value = nextExpandedTrees;
    collapsedEnvironments.value = collapsedEnvironments.peek().filter((envId) => !sectionIds.has(envId));
  });
};

export const setAllTreesOpened = (shouldBeOpened: boolean) => {
  const nextCollapsedTrees = new Set(collapsedTrees.peek());
  const nextExpandedTrees = new Set(expandedTrees.peek());

  expandableTreeNodes.peek().forEach(({ id, openedByDefault, isRoot }) => {
    const opened = shouldBeOpened || isRoot;

    if (openedByDefault) {
      if (opened) {
        nextCollapsedTrees.delete(id);
      } else {
        nextCollapsedTrees.add(id);
      }
      return;
    }

    if (opened) {
      nextExpandedTrees.add(id);
    } else {
      nextExpandedTrees.delete(id);
    }
  });

  batch(() => {
    collapsedTrees.value = nextCollapsedTrees;
    expandedTrees.value = nextExpandedTrees;
    collapsedEnvironments.value = shouldBeOpened ? [] : [...environmentSectionIds.peek()];
  });
};
