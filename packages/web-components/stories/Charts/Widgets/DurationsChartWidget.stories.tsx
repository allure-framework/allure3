import type { Meta, StoryObj } from "@storybook/preact-vite";

import { DurationsChartWidget } from "@/components/Charts/DurationsChartWidget";

import { chartI18n } from "../mocks";

const meta: Meta<typeof DurationsChartWidget> = {
  title: "Charts/DurationsChartWidget",
  component: DurationsChartWidget,
  parameters: { layout: "padded" },
  args: {
    title: "Durations",
    i18n: chartI18n,
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const ByLayer: Story = {
  args: {
    groupBy: "layer",
    keys: { unit: "Unit", api: "API", e2e: "E2E" },
    data: [
      { from: 0, to: 1000, unit: 120, api: 30, e2e: 2 },
      { from: 1000, to: 5000, unit: 40, api: 60, e2e: 8 },
      { from: 5000, to: 30000, unit: 5, api: 25, e2e: 30 },
      { from: 30000, to: 120000, unit: 0, api: 4, e2e: 22 },
    ],
  },
};

export const Ungrouped: Story = {
  args: {
    groupBy: "none",
    keys: { total: "Total" },
    data: [
      { from: 0, to: 1000, total: 152 },
      { from: 1000, to: 5000, total: 108 },
      { from: 5000, to: 30000, total: 60 },
      { from: 30000, to: 120000, total: 26 },
    ],
  },
};

// Layout example only: the generator buckets durations in steps of at least 1 ms.
export const SubMillisecondRanges: Story = {
  args: {
    groupBy: "none",
    keys: { total: "Total" },
    data: [
      { from: 0, to: 0.25, total: 18 },
      { from: 0.25, to: 0.5, total: 64 },
      { from: 0.5, to: 0.75, total: 41 },
      { from: 0.75, to: 1, total: 12 },
    ],
  },
};

// Bucketed as generateDurationsChart does it: 1 ms steps starting at the shortest duration.
export const FractionalBoundariesByLayer: Story = {
  args: {
    groupBy: "layer",
    keys: { unit: "Unit", api: "API", e2e: "E2E" },
    data: [
      { from: 0.2, to: 1.15, unit: 96, api: 4, e2e: 0 },
      { from: 1.2, to: 2.1, unit: 52, api: 31, e2e: 1 },
      { from: 2.2, to: 3.05, unit: 9, api: 47, e2e: 14 },
      { from: 3.2, to: 4.05, unit: 0, api: 6, e2e: 27 },
    ],
  },
};

export const SingleSample: Story = {
  args: {
    groupBy: "none",
    keys: { total: "Total" },
    data: [{ from: 0.4, to: 0.4, total: 1 }],
  },
};

export const Empty: Story = {
  args: { groupBy: "none", keys: { total: "Total" }, data: [] },
};
