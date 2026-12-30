import * as reportData from "@allurereport/web-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { fetchEnvStats, statsByEnvStore } from "../../src/stores";
import { collapsedEnvironments, currentEnvironment, environmentsStore } from "../../src/stores/env";
import { flatTree, treeFocusId } from "../../src/stores/keyboard";
import { collapseAllChildrenFromFocus, expandAllChildrenFromFocus } from "../../src/stores/keyboardActions";
import { searchIndexesStore } from "../../src/stores/search";
import {
  allTreesCollapsed,
  allTreesExpanded,
  canResetTreesToDefault,
  collapsedTrees,
  expandedTrees,
  fetchEnvTreesData,
  filteredTree,
  hasCollapsibleTrees,
  isTreeOpened,
  resetTreesToDefault,
  setAllTreesOpened,
  setSubtreeState,
  treeStore,
} from "../../src/stores/tree";
import type { ReportTree, ReportTreeLeaf } from "../../types";

const makeLeaf = (id: string, status: "passed" | "failed" = "passed"): ReportTreeLeaf =>
  ({
    nodeId: id,
    id,
    name: `Test ${id}`,
    status,
    duration: 100,
    start: 0,
    groupOrder: 0,
    flaky: false,
    transition: undefined,
    retry: false,
    retriesCount: 0,
  }) as ReportTreeLeaf;

const passedStatistic = { total: 1, passed: 1 };
const failedStatistic = { total: 1, failed: 1 };

const makeEnvTree = (prefix: string): ReportTree =>
  ({
    root: { groups: [`${prefix}-passed`, `${prefix}-failed`], leaves: [] },
    leavesById: {
      [`${prefix}-leaf-1`]: makeLeaf(`${prefix}-leaf-1`),
      [`${prefix}-leaf-2`]: makeLeaf(`${prefix}-leaf-2`, "failed"),
      [`${prefix}-leaf-3`]: makeLeaf(`${prefix}-leaf-3`),
    },
    groupsById: {
      [`${prefix}-passed`]: {
        nodeId: `${prefix}-passed`,
        name: "passed suite",
        statistic: passedStatistic,
        leaves: [`${prefix}-leaf-1`],
      },
      [`${prefix}-failed`]: {
        nodeId: `${prefix}-failed`,
        name: "failed suite",
        statistic: { total: 2, passed: 1, failed: 1 },
        groups: [`${prefix}-nested`],
        leaves: [`${prefix}-leaf-3`],
      },
      [`${prefix}-nested`]: {
        nodeId: `${prefix}-nested`,
        name: "nested suite",
        statistic: failedStatistic,
        leaves: [`${prefix}-leaf-2`],
      },
    },
  }) as unknown as ReportTree;

const setEnvironments = (ids: string[]) => {
  environmentsStore.value = {
    loading: false,
    error: undefined,
    data: ids.map((id) => ({ id, name: id })),
  };
  treeStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(ids.map((id) => [id, makeEnvTree(id)])),
  };
  statsByEnvStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(ids.map((id) => [id, { total: 3, passed: 2, failed: 1 }])),
  };
};

beforeEach(() => {
  collapsedTrees.value = new Set();
  expandedTrees.value = new Set();
  collapsedEnvironments.value = [];
  currentEnvironment.value = "";
});

describe("focused tree shortcuts", () => {
  it("saves collapsed descendants together and keeps the focused environment open", ({ onTestFinished }) => {
    setEnvironments(["env-a", "env-b"]);
    treeFocusId.value = "env:env-a";
    const write = vi.spyOn(Storage.prototype, "setItem");
    onTestFinished(() => write.mockRestore());

    collapseAllChildrenFromFocus();

    expect(collapsedEnvironments.value).toEqual([]);
    expect(collapsedTrees.value).toEqual(new Set(["env-a:env-a-failed", "env-a:env-a-nested"]));
    expect(write.mock.calls.filter(([key]) => key.endsWith(":collapsedTrees"))).toHaveLength(1);
  });

  it("opens the focused environment before expanding only the descendants it reveals", () => {
    setEnvironments(["env-a", "env-b"]);
    collapsedEnvironments.value = ["env-a", "env-b"];
    collapsedTrees.value = new Set(["env-a:env-a-failed", "env-a:env-a-nested"]);
    treeFocusId.value = "env:env-a";

    expandAllChildrenFromFocus();

    expect(collapsedEnvironments.value).toEqual(["env-b"]);
    expect(expandedTrees.value).toEqual(new Set(["env-a:env-a-passed"]));
    expect(collapsedTrees.value).toEqual(new Set(["env-a:env-a-nested"]));
  });
});

describe("subtree expansion", () => {
  const nodes = [
    { id: "root", isRoot: true, openedByDefault: true },
    { id: "passed", isRoot: false, openedByDefault: false },
    { id: "nested", isRoot: false, openedByDefault: false },
    { id: "failed", isRoot: false, openedByDefault: true },
  ];
  const scope = (id: string) => `env-a:${id}`;

  it("saves only the final state of each changed set and leaves unrelated IDs alone", ({ onTestFinished }) => {
    collapsedTrees.value = new Set(["step", "env-a:root", "env-a:failed"]);
    expandedTrees.value = new Set(["env-b:passed", "env-a:filtered"]);
    const write = vi.spyOn(Storage.prototype, "setItem");
    onTestFinished(() => write.mockRestore());
    const treeWrites = () =>
      write.mock.calls.filter(([key]) => key.endsWith(":expandedTrees") || key.endsWith(":collapsedTrees"));

    setSubtreeState(nodes, "all", scope);
    expect([...collapsedTrees.value]).toEqual(["step"]);
    expect([...expandedTrees.value]).toEqual(["env-b:passed", "env-a:filtered", "env-a:passed", "env-a:nested"]);
    expect(treeWrites()).toHaveLength(2);

    write.mockClear();
    setSubtreeState(nodes, "all", scope);
    expect(treeWrites()).toHaveLength(0);

    setSubtreeState(nodes, "first", scope);
    expect([...collapsedTrees.value]).toEqual(["step", "env-a:failed"]);
    expect([...expandedTrees.value]).toEqual(["env-b:passed", "env-a:filtered"]);
    expect(treeWrites()).toHaveLength(2);

    write.mockClear();
    setSubtreeState(nodes, "none", scope);
    expect([...collapsedTrees.value]).toEqual(["step", "env-a:failed", "env-a:root"]);
    expect(treeWrites()).toHaveLength(1);
  });

  const limitTreeStorage = (limit: number) => {
    const expandedKey = reportData.getReportStorageKey("expandedTrees");
    const collapsedKey = reportData.getReportStorageKey("collapsedTrees");
    const save = localStorage.setItem.bind(localStorage);
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      const otherKey = key === expandedKey ? collapsedKey : expandedKey;
      if (value.length + (localStorage.getItem(otherKey)?.length ?? 0) > limit) {
        throw new DOMException("Storage full", "QuotaExceededError");
      }
      save(key, value);
    });
  };

  it("keeps the last prefix saved before a later removal frees space", ({ onTestFinished }) => {
    const expandedKey = reportData.getReportStorageKey("expandedTrees");
    const collapsedKey = reportData.getReportStorageKey("collapsedTrees");
    const storedPrefix = JSON.stringify(["fixture", scope("passed")]);
    const limit = storedPrefix.length + JSON.stringify([scope("failed")]).length;

    expandedTrees.value = new Set(["fixture"]);
    collapsedTrees.value = new Set([scope("root"), scope("failed")]);
    const write = limitTreeStorage(limit);
    onTestFinished(() => write.mockRestore());

    setSubtreeState(nodes, "all", scope);

    expect([...expandedTrees.value]).toEqual(["fixture", scope("passed"), scope("nested")]);
    expect(localStorage.getItem(expandedKey)).toBe(storedPrefix);
    expect(localStorage.getItem(collapsedKey)).toBe("[]");
  });

  it.for(["a failed save", "a change in another tab"])(
    "preserves the save order when storage is out of sync after %s",
    (reason, { onTestFinished }) => {
      const expandedKey = reportData.getReportStorageKey("expandedTrees");
      const collapsedKey = reportData.getReportStorageKey("collapsedTrees");
      const unrelated = JSON.stringify(["B", "C"]);
      const limit = unrelated.length + "[]".length;

      if (reason === "a change in another tab") {
        expandedTrees.value = new Set(["A", "B", "C"]);
        localStorage.setItem(expandedKey, JSON.stringify(["A"]));
      }

      const write = limitTreeStorage(limit);
      onTestFinished(() => write.mockRestore());
      if (reason === "a failed save") {
        collapsedTrees.value = new Set(["X"]);
        expandedTrees.value = new Set(["A"]);
        expandedTrees.value = new Set(["A", "B", "C"]);
        collapsedTrees.value = new Set();
      }
      expect(localStorage.getItem(expandedKey)).toBe(JSON.stringify(["A"]));

      setSubtreeState(
        [
          { id: "A", isRoot: false, openedByDefault: false },
          { id: "D", isRoot: false, openedByDefault: true },
        ],
        "none",
        (id) => id,
      );

      expect(localStorage.getItem(expandedKey)).toBe(unrelated);
      expect(localStorage.getItem(collapsedKey)).toBe("[]");
      expect(collapsedTrees.value).toEqual(new Set(["D"]));
    },
  );

  it.for([
    { order: ["A", "D", "B"], saved: [] },
    { order: ["D", "A", "B"], saved: ["D"] },
  ])("preserves partial saves when closing groups in order $order", ({ order, saved }, { onTestFinished }) => {
    const expandedKey = reportData.getReportStorageKey("expandedTrees");
    const collapsedKey = reportData.getReportStorageKey("collapsedTrees");
    expandedTrees.value = new Set(["A", "B", "C"]);
    localStorage.setItem(expandedKey, JSON.stringify(["A"]));
    // D fits alongside A, but not alongside B and C after removing A.
    const write = limitTreeStorage(JSON.stringify(["B", "C"]).length + "[]".length);
    onTestFinished(() => write.mockRestore());

    setSubtreeState(
      order.map((id) => ({ id, isRoot: false, openedByDefault: id === "D" })),
      "none",
      (id) => id,
    );

    expect(localStorage.getItem(expandedKey)).toBe(JSON.stringify(["C"]));
    expect(localStorage.getItem(collapsedKey)).toBe(JSON.stringify(saved));
    expect(collapsedTrees.value).toEqual(new Set(["D"]));
  });

  it("still opens every group when storage refuses a write", ({ onTestFinished }) => {
    expandedTrees.value = new Set(["fixture"]);
    const key = reportData.getReportStorageKey("expandedTrees");
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    onTestFinished(() => write.mockRestore());

    setSubtreeState(nodes, "all", scope);
    expect([...expandedTrees.value]).toEqual(["fixture", "env-a:passed", "env-a:nested"]);
    expect(localStorage.getItem(key)).toBe(JSON.stringify(["fixture"]));
  });
});

it("refreshes cached totals and reloads inactive trees on the next selection", async ({ onTestFinished }) => {
  const ids = ["chrome", "constructor", "__proto__"];

  setEnvironments(ids);
  searchIndexesStore.value = { loading: false, data: { chrome: { documents: [] } } };

  const fetchData = vi.spyOn(reportData, "fetchReportJsonData").mockImplementation(async (path) => {
    if (path.endsWith("/statistic.json")) {
      return { total: 4 };
    }

    return path.endsWith("/tree.json") ? makeEnvTree("updated") : [];
  });

  onTestFinished(() => fetchData.mockRestore());

  await fetchEnvTreesData(["chrome"], { force: true });
  await fetchEnvStats(ids, { force: true });

  expect(statsByEnvStore.value.data["__proto__"].total).toBe(4);
  expect(searchIndexesStore.value.data?.chrome).toBeUndefined();
  expect(Object.keys(treeStore.value.data ?? {})).toEqual(["chrome"]);

  await fetchEnvTreesData(ids);

  expect(treeStore.value.data?.["constructor"]?.leavesById).toHaveProperty("updated-leaf-1");
  expect(Object.keys(filteredTree.value)).toEqual(ids);
});

it.for(["success", "error"])("ignores an earlier tree %s after a live reload", async (outcome, { onTestFinished }) => {
  treeStore.value = { loading: false };

  const old = Promise.withResolvers<ReportTree>();
  const fetchData = vi
    .spyOn(reportData, "fetchReportJsonData")
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(makeEnvTree("updated"));

  onTestFinished(() => fetchData.mockRestore());

  const pending = fetchEnvTreesData(["chrome"]);

  await fetchEnvTreesData(["chrome"], { force: true });
  if (outcome === "success") {
    old.resolve(makeEnvTree("old"));
  } else {
    old.reject(new Error("old request failed"));
  }
  await pending;

  expect(treeStore.value.error).toBeUndefined();
  expect(treeStore.value.data?.chrome?.leavesById).toHaveProperty("updated-leaf-1");
});

it("keeps a newly selected tree when the previous environment fails late", async ({ onTestFinished }) => {
  const old = Promise.withResolvers<ReportTree>();
  const fetchData = vi
    .spyOn(reportData, "fetchReportJsonData")
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(makeEnvTree("firefox"));

  onTestFinished(() => fetchData.mockRestore());

  const pending = fetchEnvTreesData(["chrome"], { force: true });

  await fetchEnvTreesData(["firefox"]);
  old.reject(new Error("old request failed"));
  await pending;

  expect(treeStore.value.error).toBeUndefined();
  expect(treeStore.value.data?.firefox?.leavesById).toHaveProperty("firefox-leaf-1");
});

describe("stores > tree > collapse all", () => {
  it("has nothing to collapse when there are no groups", () => {
    environmentsStore.value = { loading: false, error: undefined, data: [{ id: "default", name: "default" }] };
    treeStore.value = {
      loading: false,
      error: undefined,
      data: {
        default: {
          root: { groups: [], leaves: ["leaf-1"] },
          leavesById: { "leaf-1": makeLeaf("leaf-1") },
          groupsById: {},
        } as ReportTree,
      },
    };

    expect(hasCollapsibleTrees.value).toBe(false);
  });

  it("collapses and expands every group of a single environment", () => {
    setEnvironments(["default"]);

    expect(hasCollapsibleTrees.value).toBe(true);
    // only the groups that are opened by default are expanded
    expect(allTreesCollapsed.value).toBe(false);
    expect(allTreesExpanded.value).toBe(false);

    setAllTreesOpened(false);

    expect(allTreesExpanded.value).toBe(false);
    expect(allTreesCollapsed.value).toBe(true);
    expect(isTreeOpened("default-passed", false)).toBe(false);
    expect(isTreeOpened("default-failed", true)).toBe(false);
    expect(isTreeOpened("default-nested", true)).toBe(false);

    setAllTreesOpened(true);

    expect(allTreesCollapsed.value).toBe(false);
    expect(allTreesExpanded.value).toBe(true);
    expect(isTreeOpened("default-passed", false)).toBe(true);
    expect(isTreeOpened("default-failed", true)).toBe(true);
    expect(isTreeOpened("default-nested", true)).toBe(true);
  });

  it("goes back to the groups that are opened by default", () => {
    setEnvironments(["default"]);

    expect(canResetTreesToDefault.value).toBe(true);

    setAllTreesOpened(true);
    resetTreesToDefault();

    expect(isTreeOpened("default-passed", false)).toBe(false);
    expect(isTreeOpened("default-failed", true)).toBe(true);
    expect(isTreeOpened("default-nested", true)).toBe(true);
    expect(allTreesCollapsed.value).toBe(false);
    expect(allTreesExpanded.value).toBe(false);

    setAllTreesOpened(false);
    resetTreesToDefault();

    expect(isTreeOpened("default-failed", true)).toBe(true);
  });

  it("keeps the state of the nodes that do not belong to the rendered trees when going back to the default view", () => {
    setEnvironments(["env-a", "env-b"]);
    collapsedTrees.value = new Set(["step-1", "env-a:env-a-failed"]);
    expandedTrees.value = new Set(["fixture-1", "env-a:env-a-passed"]);
    collapsedEnvironments.value = ["env-a", "other-env"];

    resetTreesToDefault();

    expect([...collapsedTrees.value]).toEqual(["step-1"]);
    expect([...expandedTrees.value]).toEqual(["fixture-1"]);
    expect(collapsedEnvironments.value).toEqual(["other-env"]);
  });

  it("keeps the headerless root opened so the tree never disappears", () => {
    setEnvironments(["default"]);
    setAllTreesOpened(false);

    expect(collapsedTrees.value.has("default")).toBe(false);
  });

  it("collapses groups of every environment and the environment sections themselves", () => {
    setEnvironments(["env-a", "env-b"]);

    setAllTreesOpened(false);

    expect(collapsedEnvironments.value).toEqual(["env-a", "env-b"]);
    expect(isTreeOpened("env-a:env-a-failed", true)).toBe(false);
    expect(isTreeOpened("env-b:env-b-nested", true)).toBe(false);
    expect(allTreesCollapsed.value).toBe(true);

    setAllTreesOpened(true);

    expect(collapsedEnvironments.value).toEqual([]);
    expect(isTreeOpened("env-a:env-a-passed", false)).toBe(true);
    expect(allTreesCollapsed.value).toBe(false);
  });

  it("writes unscoped ids and leaves environment sections alone when one environment is selected", () => {
    setEnvironments(["env-a", "env-b"]);
    currentEnvironment.value = "env-a";

    setAllTreesOpened(false);

    expect(collapsedEnvironments.value).toEqual([]);
    expect(isTreeOpened("env-a-failed", true)).toBe(false);
    expect(isTreeOpened("env-a:env-a-failed", true)).toBe(true);
    expect(allTreesCollapsed.value).toBe(true);
  });

  it.each([
    ["a single environment", ["default"], ""],
    ["a selected environment", ["env-a", "env-b"], "env-a"],
    ["all environments", ["env-a", "env-b"], ""],
    ["a selected environment with no tree", ["env-a", "env-b"], "env-missing"],
  ])("leaves no expanded group in the rendered rows: %s", (_name, envIds, selected) => {
    setEnvironments(envIds as string[]);
    currentEnvironment.value = selected as string;

    setAllTreesOpened(false);

    collapsedEnvironments.value = [];

    const expandedGroups = flatTree.value.filter((row) => row.kind === "group" && row.isExpanded).map((row) => row.id);

    expect(expandedGroups).toEqual([]);

    setAllTreesOpened(true);

    const collapsedGroups = flatTree.value
      .filter((row) => row.kind === "group" && !row.isExpanded)
      .map((row) => row.id);

    expect(collapsedGroups).toEqual([]);
  });
});
