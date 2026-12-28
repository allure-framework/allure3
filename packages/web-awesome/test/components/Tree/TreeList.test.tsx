import { act, cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { attachment, step } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { TreeList } from "@/components/Tree";
import { reportStatsStore, statsByEnvStore, waitForI18next } from "@/stores";
import { collapsedEnvironments, currentEnvironment, environmentsStore } from "@/stores/env";
import { flatTree } from "@/stores/keyboard";
import { collapsedTrees, expandedTrees, treeStore } from "@/stores/tree";

import type { ReportTree, ReportTreeLeaf } from "../../../types";

const makeLeaf = (id: string, overrides: Partial<ReportTreeLeaf> = {}): ReportTreeLeaf =>
  ({
    nodeId: id,
    id,
    name: id,
    status: "failed",
    duration: 1,
    start: 0,
    groupOrder: 0,
    flaky: false,
    retriesCount: 0,
    ...overrides,
  }) as ReportTreeLeaf;

const makeTree = (
  envId: string,
  leafCount: number,
  overrides: Record<string, Partial<ReportTreeLeaf>> = {},
): ReportTree => {
  const leafIds = Array.from({ length: leafCount }, (_, index) => `${envId}-leaf-${index}`);

  return {
    root: { groups: [`${envId}-suite`], leaves: [] },
    leavesById: Object.fromEntries(leafIds.map((id) => [id, makeLeaf(id, overrides[id])])),
    groupsById: {
      [`${envId}-suite`]: {
        nodeId: `${envId}-suite`,
        name: `${envId} suite`,
        statistic: { total: leafCount, failed: leafCount },
        leaves: leafIds,
      },
    },
  } as unknown as ReportTree;
};

const setReport = (
  envs: Array<{ id: string; leafCount: number; overrides?: Record<string, Partial<ReportTreeLeaf>> }>,
) => {
  environmentsStore.value = {
    loading: false,
    error: undefined,
    data: envs.map(({ id }) => ({ id, name: id })),
  };
  treeStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(envs.map(({ id, leafCount, overrides }) => [id, makeTree(id, leafCount, overrides)])),
  };
  statsByEnvStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(envs.map(({ id, leafCount }) => [id, { total: leafCount, failed: leafCount }])),
  };
  reportStatsStore.value = {
    loading: false,
    error: undefined,
    data: { total: 10, failed: 10 },
  };
};

beforeEach(async () => {
  collapsedTrees.value = new Set();
  expandedTrees.value = new Set();
  collapsedEnvironments.value = [];
  currentEnvironment.value = "";
  await waitForI18next;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const visibleLeafIds = () => screen.queryAllByTestId("tree-leaf").map((node) => node.id);

describe("TreeList timestamps", () => {
  it("renders valid and out-of-range timestamps in the same report", async () => {
    vi.useFakeTimers();
    const start = 1779887536194;
    const stop = 1779887537802;
    const invalid = 1779887537802000000;

    setReport([
      {
        id: "env-a",
        leafCount: 2,
        overrides: {
          "env-a-leaf-0": { start, stop, duration: stop - start },
          "env-a-leaf-1": { start: invalid, stop: invalid, duration: 1000 },
        },
      },
    ]);

    render(<TreeList />);

    const leaves = screen.getAllByTestId("tree-leaf");

    expect(leaves).toHaveLength(2);
    expect(screen.getByText("1s 0ms")).toBeTruthy();

    const validLeaf = document.getElementById("env-a-leaf-0")!;
    const validDuration = validLeaf.querySelector('[data-testid="tree-leaf-duration"]')!;
    const validTrigger = validDuration.parentElement!.parentElement!;

    await act(async () => {
      validTrigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      validTrigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(screen.getByTestId("tree-leaf-duration-tooltip").textContent).toContain("Start:");

    fireEvent.mouseLeave(validTrigger);

    const invalidLeaf = document.getElementById("env-a-leaf-1")!;
    const invalidDuration = invalidLeaf.querySelector('[data-testid="tree-leaf-duration"]')!;
    const invalidTrigger = invalidDuration.parentElement!.parentElement!;

    await act(async () => {
      invalidTrigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      invalidTrigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(screen.queryByTestId("tree-leaf-duration-tooltip")).toBeNull();
  });
});

describe("TreeList environments", () => {
  it.each([
    {
      name: "environment ids are numeric",
      reportOrder: ["default", "20", "22"],
      loadedOrder: ["default", "20", "22"],
    },
    {
      name: "a selected environment was loaded first",
      reportOrder: ["default", "dev", "staging", "prod"],
      loadedOrder: ["prod", "default", "dev", "staging"],
    },
  ])("should list environments in the report's order when $name", ({ reportOrder, loadedOrder }) => {
    setReport(reportOrder.map((id) => ({ id, leafCount: 1 })));
    treeStore.value = {
      loading: false,
      error: undefined,
      data: Object.fromEntries(loadedOrder.map((id) => [id, makeTree(id, 1)])),
    };

    render(<TreeList />);

    const leafIds = reportOrder.map((id) => `${id}-leaf-0`);

    expect(visibleLeafIds()).toEqual(leafIds);
    expect(flatTree.value.filter(({ kind }) => kind === "leaf").map(({ testResultId }) => testResultId)).toEqual(
      leafIds,
    );
  });

  it("paginates each environment on its own and drops a collapsed environment from the document", async () => {
    setReport([
      { id: "env-a", leafCount: 31 },
      { id: "env-b", leafCount: 1 },
    ]);

    render(<TreeList />);

    await step("both environments render their own first page", async () => {
      const visible = visibleLeafIds();

      await attachment("visible leaves", visible.join("\n"), "text/plain");

      const envA = visible.filter((id) => id.startsWith("env-a-"));

      expect(envA).toHaveLength(30);
      expect(visible).toContain("env-b-leaf-0");
      expect(screen.getAllByTestId("tree-show-more")).toHaveLength(1);
      expect(screen.getAllByTestId("tree-section-env-button")).toHaveLength(2);
    });

    await step("collapse the second environment", async () => {
      const sections = screen.getAllByTestId("tree-section-env-button");

      fireEvent.click(sections[1]!);
    });

    const visible = visibleLeafIds();

    await attachment("visible leaves after collapse", visible.join("\n"), "text/plain");

    expect(visible.some((id) => id.startsWith("env-b-"))).toBe(false);
    expect(visible.filter((id) => id.startsWith("env-a-"))).toHaveLength(30);
    expect(screen.getAllByTestId("tree-show-more")).toHaveLength(1);
    expect(screen.queryByTestId("tree-section-env-content")).toBeTruthy();
  });
});
