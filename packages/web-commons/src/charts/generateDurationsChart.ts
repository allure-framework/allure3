import {
  type AllureChartsStoreData,
  ChartType,
  type DurationsChartData,
  type DurationsChartOptions,
} from "@allurereport/charts-api";
import type { TestResult } from "@allurereport/core-api";

import { createHashStorage } from "./utils.js";

type Bucket = DurationsChartData["data"][number];

const MAX_BUCKETS = 5;

const getLayer = (tr: TestResult) => tr.labels?.find((label) => label.name === "layer")?.value;

const getDuration = (tr: TestResult) => {
  if (tr.duration !== undefined && Number.isFinite(tr.duration)) {
    return tr.duration;
  }

  const elapsed = (tr.stop ?? 0) - (tr.start ?? 0);
  return Number.isFinite(elapsed) ? elapsed : 0;
};

const getBucketStarts = (min: number, max: number, size: number) => {
  const starts = [min];

  for (let i = 1; i < MAX_BUCKETS; i++) {
    const start = min + i * size;
    if (start > max) {
      break;
    }
    starts.push(start);
  }

  return starts;
};

export const generateDurationsChart = (props: {
  options: DurationsChartOptions;
  storeData: AllureChartsStoreData;
}): DurationsChartData => {
  const { options, storeData } = props;
  const { groupBy = "none", title } = options;
  const testResults = storeData.allTestResults ?? storeData.testResults;
  const hashes = createHashStorage();
  const keys: DurationsChartData["keys"] = {};
  const totalKey = groupBy === "none" ? hashes.get("none") : undefined;

  if (totalKey) {
    keys[totalKey] = "none";
  }

  let min = Infinity;
  let max = -Infinity;
  for (const tr of testResults) {
    if (groupBy === "layer" && !getLayer(tr)) {
      continue;
    }
    const duration = getDuration(tr);
    min = Math.min(min, duration);
    max = Math.max(max, duration);
  }

  if (min > max) {
    return { data: [], type: ChartType.Durations, title, keys, groupBy };
  }

  const size = Math.max(1, Math.ceil((max - min + 1) / MAX_BUCKETS));
  const starts = getBucketStarts(min, max, size);
  const buckets: Bucket[] = [];

  for (const tr of testResults) {
    let key = totalKey;
    if (!key) {
      const layer = getLayer(tr);
      if (!layer) {
        continue;
      }
      key = hashes.get(layer);
      keys[key] = layer;
    }

    const duration = getDuration(tr);
    // Subtracting the minimum can move a duration below its own bucket start (4.1 - 0.1 < 4).
    let index = starts.length - 1;
    while (duration < starts[index]) {
      index--;
    }

    let bucket = buckets[index];
    if (!bucket) {
      const from = starts[index];
      const next = starts[index + 1] ?? Infinity;
      const to = Math.min(from + (size - 1), max);
      bucket = { from, to: to < next ? to : duration };
      buckets[index] = bucket;
    }

    // A fractional duration can fall between the last whole millisecond and the next bucket.
    bucket.to = Math.max(bucket.to, duration);
    bucket[key] = (bucket[key] ?? 0) + 1;
  }

  return {
    data: buckets.filter(Boolean),
    type: ChartType.Durations,
    title,
    keys,
    groupBy,
  };
};
