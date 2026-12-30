import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { environmentsStore } from "../../../src/stores/env";
import { activePane, treeFocusId } from "../../../src/stores/keyboard";
import {
  applyTestResultOverviewNavigation,
  applyTreeNavigation,
  getHotkeyScope,
  goToNextTestResult,
  goToPrevTestResult,
  goToTestResultTab,
  navigateDownInTestResultPane,
  navigateUpInTestResultPane,
  openTestResultFromTree,
  toggleMetadataSection,
} from "../../../src/stores/keyboardActions";
import { layoutStore } from "../../../src/stores/layout";
import { testResultFocusId } from "../../../src/stores/testResultOverviewNav";
import { testResultNavStore, testResultStore } from "../../../src/stores/testResults";
import { TEST_RESULT_TAB } from "../../../src/stores/testResultTabs";
import { collapsedTrees, treeStore } from "../../../src/stores/tree";
import type { ReportTestResult, ReportTree, ReportTreeLeaf } from "../../../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const setHash = (hash: string) => {
  window.history.pushState(null, "", hash ? `#${hash}` : "/");
  window.dispatchEvent(new Event("pushState"));
};

const setNav = (ids: string[]) => {
  testResultNavStore.value = { loading: false, error: undefined, data: ids };
};

const setTestResults = (results: Record<string, Partial<ReportTestResult>>) => {
  testResultStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(
      Object.entries(results).map(([id, result]) => [
        id,
        {
          id,
          nodeId: id,
          name: `Test ${id}`,
          status: "passed",
          setup: [],
          teardown: [],
          steps: [],
          labels: [],
          groupedLabels: {},
          links: [],
          parameters: [],
          breadcrumbs: [],
          history: [],
          ...result,
        } as ReportTestResult,
      ]),
    ),
  };
};

const makeLeaf = (id: string, order = 0): ReportTreeLeaf => ({
  nodeId: id,
  id,
  name: `Test ${id}`,
  status: "passed",
  duration: 100,
  start: order * 1000,
  groupOrder: order,
  flaky: false,
  transition: undefined,
  retry: false,
  retriesCount: 0,
});

const setupTree = (leafIds: string[], leafOverrides: Record<string, Partial<ReportTreeLeaf>> = {}) => {
  environmentsStore.value = {
    loading: false,
    error: undefined,
    data: [{ id: "default", name: "default" }],
  };
  treeStore.value = {
    loading: false,
    error: undefined,
    data: {
      default: {
        root: { groups: [], leaves: leafIds },
        leavesById: Object.fromEntries(leafIds.map((id, i) => [id, { ...makeLeaf(id, i), ...leafOverrides[id] }])),
        groupsById: {},
      } as ReportTree,
    },
  };
};

const resetAll = () => {
  setHash("");
  activePane.value = "tree";
  layoutStore.value = "base";
  treeFocusId.value = undefined;
  testResultFocusId.value = undefined;
  testResultNavStore.value = { loading: true, error: undefined, data: undefined };
  testResultStore.value = { loading: true, error: undefined, data: undefined };
  treeStore.value = { loading: true, error: undefined, data: undefined };
  environmentsStore.value = { loading: false, error: undefined, data: [] };
};

describe("focus during live updates", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("updates tree focus without blurring the current tab until the route changes", () => {
    setupTree(["tr-1"]);
    setHash("testresult/tr-1/environments");
    const tab = document.createElement("button");
    document.body.append(tab);
    try {
      tab.focus();
      setupTree(["tr-2"]);
      expect(treeFocusId.value).toBe("tr-2");
      expect(document.activeElement).toBe(tab);

      setHash("testresult/tr-2");
      expect(document.activeElement).not.toBe(tab);
    } finally {
      tab.remove();
    }
  });
});

// ---------------------------------------------------------------------------
// goToNextTestResult
// ---------------------------------------------------------------------------

describe("goToNextTestResult", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("[base] does nothing when no test result is open", () => {
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("");
  });

  it("[base] does nothing when nav list is empty", () => {
    setHash("tr-1");
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-1");
  });

  it("[base] does nothing when current result is last in the list", () => {
    setHash("tr-3");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-3");
  });

  it("[base] navigates to next test result", () => {
    setHash("tr-1");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-2");
  });

  it("[base] navigates to next test result from middle of list", () => {
    setHash("tr-2");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-3");
  });

  it("[base] preserves non-overview tab when navigating", () => {
    setHash("tr-1/history");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-2/history");
  });

  it("[base] moves from the final result when an earlier attempt is open", () => {
    setHash("retry");
    setNav(["tr-1", "tr-2", "tr-3"]);
    setTestResults({ retry: { isRetry: true, retries: [{ id: "tr-2", status: "passed" }] } });
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-3");
  });

  it("[base] resets resolution categories tab when the next result has no resolution", () => {
    setHash("tr-1/resolutionCategories");
    setNav(["tr-1", "tr-2"]);
    setTestResults({ "tr-1": { resolution: "issue" }, "tr-2": {} });

    goToNextTestResult();

    expect(window.location.hash).toBe("#tr-2");
  });

  it("[base] preserves resolution categories tab when the next result has resolution", () => {
    setHash("tr-1/resolutionCategories");
    setNav(["tr-1", "tr-2"]);
    setTestResults({ "tr-1": { resolution: "issue" }, "tr-2": { resolution: "accepted" } });

    goToNextTestResult();

    expect(window.location.hash).toBe("#tr-2/resolutionCategories");
  });

  it("[base] keeps the resolution tab for a new result until its card or tree is available", () => {
    setHash("tr-1/resolutionCategories");
    setNav(["tr-1", "tr-2"]);
    setTestResults({ "tr-1": { resolution: "issue" } });

    goToNextTestResult();

    expect(window.location.hash).toBe("#tr-2/resolutionCategories");
  });

  it("[base] clears treeFocusId after navigating", () => {
    setHash("tr-1");
    setNav(["tr-1", "tr-2"]);
    treeFocusId.value = "tr-1";
    goToNextTestResult();
    expect(treeFocusId.value).toBeUndefined();
  });

  it("[base] does not clear treeFocusId when no-op (last in list)", () => {
    setHash("tr-3");
    setNav(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    goToNextTestResult();
    expect(treeFocusId.value).toBe("tr-3");
  });

  it("[split] does nothing when no test result is open", () => {
    layoutStore.value = "split";
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("");
  });

  it("[split] does nothing when current result is not in visible tree", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-99");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-99");
  });

  it("[split] navigates to next test result in tree order", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-1");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-2");
  });

  it("[split] does nothing when current result is last visible", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-3");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToNextTestResult();
    expect(window.location.hash).toBe("#tr-3");
  });
});

// ---------------------------------------------------------------------------
// goToPrevTestResult
// ---------------------------------------------------------------------------

describe("goToPrevTestResult", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("[base] does nothing when no test result is open", () => {
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("");
  });

  it("[base] does nothing when current result is first in the list", () => {
    setHash("tr-1");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-1");
  });

  it("[base] navigates to previous test result", () => {
    setHash("tr-3");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-2");
  });

  it("[base] navigates to previous test result from middle of list", () => {
    setHash("tr-2");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-1");
  });

  it("[base] preserves non-overview tab when navigating", () => {
    setHash("tr-3/retries");
    setNav(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-2/retries");
  });

  it("[base] resets resolution categories tab when the previous result has no resolution", () => {
    setHash("tr-2/resolutionCategories");
    setNav(["tr-1", "tr-2"]);
    setTestResults({ "tr-1": {}, "tr-2": { resolution: "issue" } });

    goToPrevTestResult();

    expect(window.location.hash).toBe("#tr-1");
  });

  it("[base] clears treeFocusId after navigating", () => {
    setHash("tr-3");
    setNav(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    goToPrevTestResult();
    expect(treeFocusId.value).toBeUndefined();
  });

  it("[base] does not clear treeFocusId when no-op (first in list)", () => {
    setHash("tr-1");
    setNav(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    goToPrevTestResult();
    expect(treeFocusId.value).toBe("tr-1");
  });

  it("[split] navigates to previous test result in tree order", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-3");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-2");
  });

  it("[split] does nothing when current result is first visible", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-1");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    goToPrevTestResult();
    expect(window.location.hash).toBe("#tr-1");
  });
});

// ---------------------------------------------------------------------------
// navigateDownInTestResultPane (ArrowDown / j)
// ---------------------------------------------------------------------------

describe("navigateDownInTestResultPane", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("does nothing when no test result is open", () => {
    setNav(["tr-1", "tr-2"]);
    navigateDownInTestResultPane();
    expect(window.location.hash).toBe("");
  });

  it("navigates to next test result on non-overview tab", () => {
    setHash("tr-1/history");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateDownInTestResultPane();
    expect(window.location.hash).toBe("#tr-2/history");
  });

  it("navigates to next test result on overview tab", () => {
    setHash("tr-1");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateDownInTestResultPane();
    expect(window.location.hash).toBe("#tr-2");
  });

  it("does nothing when current result is last in list", () => {
    setHash("tr-3/history");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateDownInTestResultPane();
    expect(window.location.hash).toBe("#tr-3/history");
  });
});

// ---------------------------------------------------------------------------
// navigateUpInTestResultPane (ArrowUp / k)
// ---------------------------------------------------------------------------

describe("navigateUpInTestResultPane", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("does nothing when no test result is open", () => {
    setNav(["tr-1", "tr-2"]);
    navigateUpInTestResultPane();
    expect(window.location.hash).toBe("");
  });

  it("navigates to previous test result on non-overview tab", () => {
    setHash("tr-3/history");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateUpInTestResultPane();
    expect(window.location.hash).toBe("#tr-2/history");
  });

  it("navigates to previous test result on overview tab", () => {
    setHash("tr-2");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateUpInTestResultPane();
    expect(window.location.hash).toBe("#tr-1");
  });

  it("does nothing when current result is first in list", () => {
    setHash("tr-1/history");
    setNav(["tr-1", "tr-2", "tr-3"]);
    navigateUpInTestResultPane();
    expect(window.location.hash).toBe("#tr-1/history");
  });
});

// ---------------------------------------------------------------------------
// goToTestResultTab
// ---------------------------------------------------------------------------

describe("goToTestResultTab", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("navigates to resolution categories tab for a resolved test result", () => {
    setHash("tr-1");
    setTestResults({ "tr-1": { resolution: "issue" } });

    goToTestResultTab(TEST_RESULT_TAB.ResolutionCategories);

    expect(window.location.hash).toBe("#tr-1/resolutionCategories");
  });

  it("does not navigate to resolution categories tab for an unresolved test result", () => {
    setHash("tr-1");
    setTestResults({ "tr-1": {} });

    goToTestResultTab(TEST_RESULT_TAB.ResolutionCategories);

    expect(window.location.hash).toBe("#tr-1");
  });
});

// ---------------------------------------------------------------------------
// openTestResultFromTree
// ---------------------------------------------------------------------------

describe("openTestResultFromTree", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("[split] resets resolution categories tab when the focused tree result has no resolution", () => {
    layoutStore.value = "split";
    activePane.value = "tree";
    setHash("tr-1/resolutionCategories");
    setupTree(["tr-2"]);
    treeFocusId.value = "tr-2";

    openTestResultFromTree();

    expect(window.location.hash).toBe("#tr-2");
  });

  it("[split] preserves resolution categories tab when the focused tree result has resolution", () => {
    layoutStore.value = "split";
    activePane.value = "tree";
    setHash("tr-1/resolutionCategories");
    setupTree(["tr-2"], { "tr-2": { resolution: "issue" } });
    treeFocusId.value = "tr-2";

    openTestResultFromTree();

    expect(window.location.hash).toBe("#tr-2/resolutionCategories");
  });
});

// ---------------------------------------------------------------------------
// switching base → split: focus current test in tree
// ---------------------------------------------------------------------------

describe("switching to split mode focuses current test in tree", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("sets treeFocusId to current test result when test is visible in tree", () => {
    setHash("tr-2");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    // switch base → split
    layoutStore.value = "split";
    expect(treeFocusId.value).toBe("tr-2");
  });

  it("does nothing when no test result is open", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    layoutStore.value = "split";
    expect(treeFocusId.value).not.toBe("tr-2");
  });

  it("does not re-expand or re-focus when already in split mode", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-1");
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    layoutStore.value = "split";
    expect(treeFocusId.value).toBe("tr-3");
  });
});

// ---------------------------------------------------------------------------
// getHotkeyScope
// ---------------------------------------------------------------------------

describe("getHotkeyScope", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("returns 'tree' at root URL with tree pane active", () => {
    activePane.value = "tree";
    expect(getHotkeyScope()).toBe("tree");
  });

  it("returns 'tree' at root URL with testResult pane active (no open test result)", () => {
    activePane.value = "testResult";
    expect(getHotkeyScope()).toBe("tree");
  });

  it("returns 'testResult' when viewing a test result (non-split, testResult pane active)", () => {
    setHash("tr-1");
    activePane.value = "testResult";
    expect(getHotkeyScope()).toBe("testResult");
  });

  it("returns 'global' when viewing a test result with tree pane active (non-split)", () => {
    setHash("tr-1");
    activePane.value = "tree";
    expect(getHotkeyScope()).toBe("global");
  });

  it("returns 'tree' in split mode with tree pane active", () => {
    layoutStore.value = "split";
    activePane.value = "tree";
    expect(getHotkeyScope()).toBe("tree");
  });

  it("returns 'testResult' in split mode with testResult pane active", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    expect(getHotkeyScope()).toBe("testResult");
  });

  it("returns 'tree' in split mode regardless of open test result", () => {
    setHash("tr-1");
    layoutStore.value = "split";
    activePane.value = "tree";
    expect(getHotkeyScope()).toBe("tree");
  });
});

// ---------------------------------------------------------------------------
// applyTreeNavigation
// ---------------------------------------------------------------------------

describe("applyTreeNavigation", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("does nothing outside tree context (on test result route, non-split)", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    setHash("tr-1");
    applyTreeNavigation("down");
    expect(treeFocusId.value).toBe("tr-1");
  });

  it("moves focus down through tree leaves", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    applyTreeNavigation("down");
    expect(treeFocusId.value).toBe("tr-2");
  });

  it("moves focus down again to third leaf", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-2";
    applyTreeNavigation("down");
    expect(treeFocusId.value).toBe("tr-3");
  });

  it("stays on last leaf when moving down past end", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    applyTreeNavigation("down");
    expect(treeFocusId.value).toBe("tr-3");
  });

  it("moves focus up through tree leaves", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    applyTreeNavigation("up");
    expect(treeFocusId.value).toBe("tr-2");
  });

  it("stays on first leaf when moving up past start", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    applyTreeNavigation("up");
    expect(treeFocusId.value).toBe("tr-1");
  });

  it("moves focus to first leaf with 'home'", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-3";
    applyTreeNavigation("home");
    expect(treeFocusId.value).toBe("tr-1");
  });

  it("moves focus to last leaf with 'end'", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    applyTreeNavigation("end");
    expect(treeFocusId.value).toBe("tr-3");
  });

  it("moves focus to first leaf with 'firstLeaf'", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-2";
    applyTreeNavigation("firstLeaf");
    expect(treeFocusId.value).toBe("tr-1");
  });

  it("moves focus to last leaf with 'lastLeaf'", () => {
    setupTree(["tr-1", "tr-2", "tr-3"]);
    treeFocusId.value = "tr-1";
    applyTreeNavigation("lastLeaf");
    expect(treeFocusId.value).toBe("tr-3");
  });
});

// ---------------------------------------------------------------------------
// applyTestResultOverviewNavigation
// ---------------------------------------------------------------------------

describe("applyTestResultOverviewNavigation", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("does nothing when not on overview tab (history tab)", () => {
    setHash("tr-1/history");
    setNav(["tr-1", "tr-2"]);
    testResultFocusId.value = "step-1";
    applyTestResultOverviewNavigation("down");
    expect(testResultFocusId.value).toBe("step-1");
    expect(window.location.hash).toBe("#tr-1/history");
  });

  it("does nothing when not on overview tab (retries tab)", () => {
    setHash("tr-1/retries");
    testResultFocusId.value = "step-2";
    applyTestResultOverviewNavigation("up");
    expect(testResultFocusId.value).toBe("step-2");
    expect(window.location.hash).toBe("#tr-1/retries");
  });

  it("does nothing when no test result is open", () => {
    applyTestResultOverviewNavigation("down");
    expect(testResultFocusId.value).toBeUndefined();
  });

  it("on overview tab with no test data: focus stays undefined (empty flat overview)", () => {
    setHash("tr-1");
    testResultFocusId.value = undefined;
    applyTestResultOverviewNavigation("down");
    expect(testResultFocusId.value).toBeUndefined();
    expect(window.location.hash).toBe("#tr-1");
  });
});

// ---------------------------------------------------------------------------
// toggleMetadataSection (l / p / i in testResult scope)
// ---------------------------------------------------------------------------

describe("toggleMetadataSection", () => {
  beforeEach(() => {
    resetAll();
    collapsedTrees.value = new Set();
  });
  afterEach(() => {
    collapsedTrees.value = new Set();
    resetAll();
  });

  it("does nothing when no test result is open", () => {
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(false);
  });

  it("does nothing on a non-overview tab (history)", () => {
    setHash("tr-1/history");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(false);
  });

  it("does nothing on a non-overview tab (retries)", () => {
    setHash("tr-1/retries");
    toggleMetadataSection("links");
    expect(collapsedTrees.value.has("tr-1-links")).toBe(false);
  });

  it("collapses labels section on first toggle", () => {
    setHash("tr-1");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(true);
  });

  it("re-opens labels section on second toggle", () => {
    setHash("tr-1");
    toggleMetadataSection("labels");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(false);
  });

  it("collapses links section", () => {
    setHash("tr-1");
    toggleMetadataSection("links");
    expect(collapsedTrees.value.has("tr-1-links")).toBe(true);
  });

  it("collapses parameters section", () => {
    setHash("tr-1");
    toggleMetadataSection("parameters");
    expect(collapsedTrees.value.has("tr-1-parameters")).toBe(true);
  });

  it("does not affect a different section's state", () => {
    setHash("tr-1");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-links")).toBe(false);
    expect(collapsedTrees.value.has("tr-1-parameters")).toBe(false);
  });

  it("does nothing in split mode when testResult pane is not focused", () => {
    layoutStore.value = "split";
    activePane.value = "tree";
    setHash("tr-1");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(false);
  });

  it("toggles labels in split mode when testResult pane is focused", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-1");
    toggleMetadataSection("labels");
    expect(collapsedTrees.value.has("tr-1-labels")).toBe(true);
  });

  it("toggles links in split mode when testResult pane is focused", () => {
    layoutStore.value = "split";
    activePane.value = "testResult";
    setHash("tr-1");
    toggleMetadataSection("links");
    expect(collapsedTrees.value.has("tr-1-links")).toBe(true);
  });
});
