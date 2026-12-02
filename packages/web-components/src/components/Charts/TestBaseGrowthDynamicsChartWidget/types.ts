import type { TestBaseGrowthDynamicsChartData } from "@allurereport/charts-api";
import type { TestStatus } from "@allurereport/core-api";

import type { TrendDetailsKey } from "../BarChart/BarChart.js";

type I18nKeys =
  | `statuses:${TestStatus}`
  | `status.new${TestStatus}`
  | `status.removed${TestStatus}`
  | "legend.cumulativeTrend"
  | "legend.diffTrend"
  | TrendDetailsKey
  | "no-history"
  | "ticks.current"
  | "ticks.history"
  | "tooltips.current"
  | "tooltips.history"
  | "tooltips.newTests"
  | "tooltips.removedTests"
  | "tooltips.number"
  | "tooltips.statusCount";

export type I18nProp = (key: I18nKeys, props?: Record<string, unknown>) => string;

export type Props = Omit<TestBaseGrowthDynamicsChartData, "type"> & {
  i18n: I18nProp;
};

export type StatusWithPrefix = `new:${TestStatus}` | `removed:${TestStatus}`;
