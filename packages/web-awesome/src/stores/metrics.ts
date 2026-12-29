import type { MetricHierarchyNode, MetricSample } from "@allurereport/core-api";
import { ReportFetchError, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "@/stores/types";

export type MetricsHistoryPoint = {
  uuid: string;
  name: string;
  timestamp: number;
  url?: string;
  metrics: Record<string, number>;
};

export type MetricsWidgetData = {
  current: MetricSample[];
  history: MetricsHistoryPoint[];
  hierarchy?: readonly MetricHierarchyNode[];
};

export type MetricRow = MetricSample & {
  samples: MetricSample[];
  sourceCount?: number;
  mixedUnits: boolean;
  mixedDirections: boolean;
  count: number;
  total: number;
  min: number;
  max: number;
  previousValue?: number;
  delta?: number;
  trend: number[];
};

export type MetricSummaryRow = {
  key: string;
  group?: string;
  groupTitle?: string;
  title?: string;
  unit?: string;
  better?: MetricSample["better"];
  count?: number;
  totalMs?: number;
  avgMs?: number;
  minMs?: number;
  maxMs?: number;
  source?: string;
  delta?: number;
  trend: number[];
};

export type MetricHistoryRow = {
  uuid: string;
  name: string;
  timestamp: number;
  url?: string;
  value: number;
  delta?: number;
};

const metricNamespace = (key: string): string | undefined => {
  const [namespace] = key.split(".");

  return namespace || undefined;
};

export const metricsStore = signal<StoreSignalState<MetricsWidgetData>>({
  loading: true,
  error: undefined,
  data: undefined,
});

const sortedHistory = (history: MetricsHistoryPoint[]) => [...history].sort((a, b) => a.timestamp - b.timestamp);

export const metricSource = (source: unknown) => (typeof source === "string" && source.trim() ? source : undefined);

const historyForKey = (history: MetricsHistoryPoint[], key: string) =>
  history.filter(({ metrics }) => Number.isFinite(metrics[key]));

export const metricRows = (data: MetricsWidgetData): MetricRow[] => {
  const history = sortedHistory(data.history);
  const byKey = new Map<string, MetricSample[]>();

  data.current.forEach((metric) => {
    const samples = byKey.get(metric.key);
    if (samples) samples.push(metric);
    else byKey.set(metric.key, [metric]);
  });

  return [...byKey.entries()]
    .map(([key, samples]) => {
      const metric = samples.at(-1)!;
      const sources = new Set<string>();
      const units = new Set<string>();
      const directions = new Set<MetricSample["better"]>();
      let missingSource = false;
      let total = 0;
      let min = Infinity;
      let max = -Infinity;
      for (const sample of samples) {
        const source = metricSource(sample.source);
        if (source) sources.add(source);
        else missingSource = true;
        units.add(sample.unit || "");
        if (sample.better) directions.add(sample.better);
        total += sample.value;
        min = Math.min(min, sample.value);
        max = Math.max(max, sample.value);
      }

      const mixedUnits = units.size > 1;
      const mixedDirections = directions.size > 1;
      const value = total / samples.length;
      const trend = mixedUnits ? [] : historyForKey(history, key).map(({ metrics }) => metrics[key]);
      const previousValue = trend.at(-1);
      if (!mixedUnits) trend.push(value);

      return {
        ...metric,
        samples,
        source: !missingSource && sources.size === 1 ? metric.source : undefined,
        sourceCount: missingSource ? undefined : sources.size,
        mixedUnits,
        mixedDirections,
        better: mixedDirections ? ("neutral" as const) : metric.better,
        value,
        count: samples.length,
        total,
        min,
        max,
        previousValue,
        delta: previousValue === undefined ? undefined : value - previousValue,
        trend,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
};

export const metricSummaryRows = (rows: MetricRow[]): MetricSummaryRow[] => {
  return rows.map((row) => ({
    key: row.key,
    title: row.title,
    group: row.group ?? metricNamespace(row.key),
    groupTitle: row.groupTitle,
    unit: row.unit,
    better: row.better,
    source: row.source,
    count: row.count,
    totalMs: row.mixedUnits ? undefined : row.total,
    avgMs: row.mixedUnits ? undefined : row.value,
    minMs: row.mixedUnits ? undefined : row.min,
    maxMs: row.mixedUnits ? undefined : row.max,
    delta: row.delta,
    trend: row.trend,
  }));
};

export const metricHistoryRows = (data: MetricsWidgetData, key: string): MetricHistoryRow[] => {
  const rows = historyForKey(sortedHistory(data.history), key).map((point) => ({
    uuid: point.uuid,
    name: point.name,
    timestamp: point.timestamp,
    ...(point.url ? { url: point.url } : {}),
    value: point.metrics[key],
  }));

  return rows.map((row, index) => {
    const previousValue = rows[index - 1]?.value;

    return {
      ...row,
      delta: Number.isFinite(previousValue) ? row.value - previousValue : undefined,
    };
  });
};

export const fetchMetricsData = async () => {
  metricsStore.value = {
    ...metricsStore.value,
    loading: true,
    error: undefined,
  };

  try {
    const res = await fetchReportJsonData<MetricsWidgetData>("widgets/metrics.json", { bustCache: true });

    metricsStore.value = {
      data: res,
      error: undefined,
      loading: false,
    };
  } catch (err) {
    if (err instanceof ReportFetchError && err.response.status === 404) {
      metricsStore.value = {
        data: undefined,
        error: undefined,
        loading: false,
      };
      return;
    }

    metricsStore.value = {
      data: undefined,
      error: err instanceof Error ? err.message : String(err),
      loading: false,
    };
  }
};
