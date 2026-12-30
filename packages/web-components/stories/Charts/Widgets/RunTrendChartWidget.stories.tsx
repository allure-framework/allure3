import type { RunTrendPoint } from "@allurereport/charts-api";
import type { Meta, StoryObj } from "@storybook/preact-vite";

import { RunTrendChartWidget } from "@/components/Charts/RunTrendChartWidget";

const DAY = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 11, 1);

const points: RunTrendPoint[] = Array.from({ length: 8 }, (_, index) => ({
  id: `run-${index + 1}`,
  name: `Run #${index + 1}`,
  timestamp: start + index * DAY,
}));

const formatDate = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const meta: Meta<typeof RunTrendChartWidget> = {
  title: "Charts/RunTrendChartWidget",
  component: RunTrendChartWidget,
  parameters: { layout: "padded" },
  args: {
    title: "Tests per run",
    points,
    series: [
      { id: "passed", label: "Passed", color: "#4caf50", values: [120, 124, 130, 128, 135, 140, 138, 146] },
      { id: "failed", label: "Failed", color: "#e53935", values: [8, 6, 9, 12, 5, 4, 7, 3] },
      { id: "skipped", label: "Skipped", color: "#9e9e9e", values: [4, 4, 3, 3, 2, 2, 2, 1] },
    ],
    emptyLabel: "Not enough runs to show a trend",
    formatPoint: ({ name, timestamp }) => `${name}, ${formatDate(timestamp)}`,
    formatTick: ({ timestamp }) => formatDate(timestamp),
    integer: true,
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const SingleRun: Story = {
  args: {
    points: points.slice(0, 1),
    series: [{ id: "passed", label: "Passed", color: "#4caf50", values: [120] }],
  },
};

export const Empty: Story = {
  args: { points: [], series: [] },
};
