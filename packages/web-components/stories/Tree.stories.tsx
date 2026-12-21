import type { TestStatus } from "@allurereport/core-api";
import type { Meta, StoryObj } from "@storybook/preact-vite";
import { useState } from "preact/hooks";

import { Tree, TreeItem, TreeItemIcon, TreeStatusBar } from "@/components/Tree";
import { Text } from "@/components/Typography";

import type { RecursiveTree, Status } from "../global";

const statuses: TestStatus[] = ["passed", "failed", "broken", "skipped", "unknown"];

const leaf = (id: string, status: TestStatus, duration = 1200) => ({
  id,
  nodeId: id,
  name: `Test ${id}`,
  status,
  duration,
  groupOrder: 0,
});

const suite = (nodeId: string, leaves: ReturnType<typeof leaf>[], trees: RecursiveTree[] = []): RecursiveTree => {
  const failed = leaves.filter((item) => item.status === "failed").length;
  const passed = leaves.filter((item) => item.status === "passed").length;
  const skipped = leaves.filter((item) => item.status === "skipped").length;
  const nested = trees.reduce((sum, tree) => sum + (tree.statistic?.total ?? 0), 0);

  return {
    nodeId,
    name: nodeId,
    statistic: { total: leaves.length + nested, failed, passed, skipped },
    leaves,
    trees,
  } as RecursiveTree;
};

const tree = suite(
  "Checkout",
  [leaf("pay-with-card", "passed"), leaf("pay-with-invalid-card", "failed")],
  [
    suite("Cart", [leaf("add-item", "passed"), leaf("remove-item", "passed"), leaf("apply-coupon", "skipped")]),
    suite("Delivery", [leaf("choose-courier", "failed"), leaf("choose-pickup", "passed")]),
  ],
);

const meta: Meta<typeof Tree> = {
  title: "Components/Tree",
  component: Tree,
  parameters: { layout: "padded" },
};

export default meta;
type Story = StoryObj<typeof meta>;

const StatefulTree = ({
  data,
  initiallyCollapsed = [],
  statusFilter,
}: {
  data: RecursiveTree;
  initiallyCollapsed?: string[];
  statusFilter?: Status;
}) => {
  const [collapsedTrees, setCollapsedTrees] = useState<Set<string>>(new Set(initiallyCollapsed));
  const toggleTree = (id: string) => {
    const next = new Set(collapsedTrees);

    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }

    setCollapsedTrees(next);
  };

  return (
    <div style={{ width: "640px" }}>
      <Tree
        root
        name={data.name}
        tree={data}
        statistic={data.statistic}
        reportStatistic={data.statistic}
        statusFilter={statusFilter}
        collapsedTrees={collapsedTrees}
        toggleTree={toggleTree}
        navigateTo={() => {}}
        subtreeToggleLabels={{
          "expand-first-level": "Expand first level",
          "collapse-to-first-level": "Collapse to first level",
          "expand-all": "Expand all",
          "collapse-all": "Collapse all",
        }}
      />
    </div>
  );
};

export const Default: Story = {
  render: () => <StatefulTree data={tree} />,
};

// both subtrees are collapsed, only the header with the status bar is visible
export const Collapsed: Story = {
  render: () => <StatefulTree data={tree} initiallyCollapsed={["Cart", "Delivery"]} />,
};

export const StatusFiltered: Story = {
  render: () => <StatefulTree data={tree} statusFilter="failed" />,
};

// a tree without leaves and subtrees renders nothing
export const Empty: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <Text type="ui" size="m">
        The tree below has no leaves and no subtrees, nothing is rendered:
      </Text>
      <StatefulTree data={suite("Empty", [])} />
    </div>
  ),
};

// more leaves than one page (30), the rest is loaded by "Show more"
export const ShowMore: Story = {
  render: () => (
    <StatefulTree
      data={suite(
        "Many results",
        Array.from({ length: 45 }, (_, index) => leaf(`result-${index + 1}`, index % 7 === 0 ? "failed" : "passed")),
      )}
    />
  ),
};

export const Items: Story = {
  render: () => (
    <div style={{ width: "640px", display: "flex", flexDirection: "column" }}>
      <TreeItem id="passed" name="Passed test" status="passed" duration={1400} groupOrder={0} navigateTo={() => {}} />
      <TreeItem id="failed" name="Failed test" status="failed" duration={420} groupOrder={0} navigateTo={() => {}} />
      <TreeItem
        id="flaky"
        name="Flaky test with retries"
        status="passed"
        duration={5300}
        retriesCount={3}
        flaky
        groupOrder={0}
        navigateTo={() => {}}
      />
      <TreeItem
        id="regressed"
        name="Regressed test"
        status="failed"
        duration={800}
        transition="regressed"
        transitionTooltip="Regressed"
        groupOrder={0}
        navigateTo={() => {}}
      />
      <TreeItem id="focused" name="Focused test" status="broken" focused groupOrder={0} navigateTo={() => {}} />
    </div>
  ),
};

// hover the duration to see the start and stop timestamps; the text is formatted only while the tooltip is visible
export const ItemDurationTooltip: Story = {
  render: () => (
    <div style={{ width: "640px", display: "flex", flexDirection: "column" }}>
      <TreeItem
        id="with-tooltip"
        name="Duration with start and stop timestamps"
        status="passed"
        duration={2300}
        groupOrder={0}
        navigateTo={() => {}}
        getDurationTooltip={() => "Start: 2026-12-18 10:00:00\nStop: 2026-12-18 10:00:02"}
      />
      <TreeItem
        id="no-timestamps"
        name="Duration without timestamps, no tooltip"
        status="passed"
        duration={2300}
        groupOrder={1}
        navigateTo={() => {}}
        getDurationTooltip={() => undefined}
      />
      <TreeItem id="unknown" name="Unknown duration" status="unknown" groupOrder={2} navigateTo={() => {}} />
    </div>
  ),
};

export const ItemRetries: Story = {
  render: () => (
    <div style={{ width: "640px", display: "flex", flexDirection: "column" }}>
      <TreeItem
        id="retried"
        name="Passed after two retries"
        status="passed"
        duration={7400}
        retriesCount={2}
        groupOrder={0}
        navigateTo={() => {}}
        tooltips={{ retries: "2 retries" }}
      />
      <TreeItem
        id="retries-status-change"
        name="Retries changed the status"
        status="passed"
        duration={7400}
        retriesCount={3}
        retriesStatusChange
        groupOrder={1}
        navigateTo={() => {}}
        tooltips={{ retries: "3 retries", retriesStatusChange: "Status changed between retries" }}
      />
    </div>
  ),
};

export const ItemResolutionsAndParameters: Story = {
  render: () => (
    <div style={{ width: "640px", display: "flex", flexDirection: "column" }}>
      {(["issue", "muted", "accepted"] as const).map((resolution, index) => (
        <TreeItem
          key={resolution}
          id={resolution}
          name={`Test with ${resolution} resolution`}
          status="failed"
          duration={900}
          resolution={resolution}
          tooltips={{ resolution }}
          groupOrder={index}
          navigateTo={() => {}}
        />
      ))}
      <TreeItem
        id="parametrized"
        name="Parametrized test"
        status="passed"
        duration={300}
        parameters={["chrome", "1920x1080", "dark"]}
        groupOrder={3}
        navigateTo={() => {}}
      />
      <TreeItem
        id="marked"
        name="Test of the opened route"
        status="passed"
        duration={300}
        marked
        groupOrder={4}
        navigateTo={() => {}}
      />
    </div>
  ),
};

export const ItemIcons: Story = {
  render: () => (
    <div style={{ display: "flex", gap: "12px" }}>
      {statuses.map((status) => (
        <TreeItemIcon key={status} status={status} />
      ))}
    </div>
  ),
};

export const StatusBar: Story = {
  render: () => (
    <div style={{ width: "200px" }}>
      <TreeStatusBar
        statistic={{ total: 40, passed: 25, failed: 10, skipped: 5 }}
        reportStatistic={{ total: 100, passed: 70, failed: 20, skipped: 10 }}
      />
    </div>
  ),
};
