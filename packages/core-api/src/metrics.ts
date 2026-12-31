export type MetricBetter = "lower" | "higher" | "neutral";

export interface MetricGroupConfig {
  title: string;
}

export interface MetricDefinition {
  title: string;
  /** Unit for raw values without a label and target unit for time measurements. */
  unit: string;
  better: Exclude<MetricBetter, "neutral">;
  group?: string;
  /** Exact metric key of the configured parent; not a relationship between individual calls. */
  parent?: string;
  /** Set to false to hide this metric’s measurements from Timeline. */
  timeline?: boolean;
}

export interface MetricsConfig {
  groups?: Record<string, MetricGroupConfig>;
  metrics?: Record<string, MetricDefinition>;
}

export interface AllureMetricResult {
  /**
   * Stable result identifier used to preserve metric history across reports.
   */
  id: string;
  key: string;
  value: any;
  unit?: string;
  start: number;
  stop: number;
}

/** @deprecated Use MetricGroupConfig. */
export type PerformanceGroupConfig = MetricGroupConfig;
/** @deprecated Use MetricDefinition. */
export type PerformanceMetricConfig = MetricDefinition;
/** @deprecated Use MetricsConfig. */
export type PerformanceConfig = MetricsConfig;
/** @deprecated Use AllureMetricResult. */
export type AllurePerformanceResult = AllureMetricResult;

export interface MetricSample extends AllureMetricResult {
  value: number;
  source?: string;
  title?: string;
  /** The sample cannot be expressed in the report's configured unit. */
  unitMismatch?: true;
  group?: string;
  groupTitle?: string;
  better?: MetricBetter;
}

const nanosecondsPerUnit = new Map([
  ["h", 3_600_000_000_000],
  ["min", 60_000_000_000],
  ["s", 1_000_000_000],
  ["ms", 1_000_000],
  ["µs", 1_000],
  ["μs", 1_000],
  ["us", 1_000],
  ["ns", 1],
]);

// Only use integer arithmetic when it preserves the input, including sub-nanosecond precision.
const exactTimeTicks = (value: number, scale: number) => {
  const ticks = Math.round(value * scale);
  return Number.isSafeInteger(ticks) && ticks / scale === value ? ticks : Number.NaN;
};

// A fractional nanosecond needs a finer scale for both conversion and addition.
const scaleTime = (value: number, scale: number) => {
  let factor = 1;
  let ticks = exactTimeTicks(value, scale);
  while (Number.isNaN(ticks) && Number.isSafeInteger(scale * factor * 10)) {
    factor *= 10;
    ticks = exactTimeTicks(value, scale * factor);
  }
  return { ticks, factor };
};

const metricAverage = (samples: readonly MetricSample[], unit: string) => {
  if (samples.length === 1) return samples[0].value;

  let scale = nanosecondsPerUnit.get(unit);
  if (scale) {
    let totalTicks = 0;
    for (const { value } of samples) {
      const { ticks, factor } = scaleTime(value, scale);
      scale *= factor;
      totalTicks *= factor;
      if (!Number.isSafeInteger(totalTicks)) break;
      totalTicks += ticks;
      if (!Number.isSafeInteger(totalTicks)) break;
    }
    if (Number.isSafeInteger(totalTicks)) {
      const divisor = samples.length * scale;
      return Number.isSafeInteger(divisor) ? totalTicks / divisor : totalTicks / samples.length / scale;
    }
  }

  const total = samples.reduce((sum, { value }) => sum + value, 0);
  if (Number.isFinite(total)) return total / samples.length;

  // Individual measurements can be finite even when their sum overflows.
  const largest = samples.reduce((max, { value }) => Math.max(max, Math.abs(value)), 0);
  return (samples.reduce((sum, { value }) => sum + value / largest, 0) / samples.length) * largest;
};

const timeChangePercent = (delta: number, base: number) => {
  if (base === 0) return Number.NaN;
  const scaled = delta * 100;
  if (Number.isSafeInteger(scaled)) return scaled / base;

  // Multiplying long durations by 100 can round a change past an inclusive limit.
  const numerator = BigInt(delta) * 100n;
  const denominator = BigInt(base);
  return Number(numerator / denominator) + Number(numerator % denominator) / base;
};

// Older reports added floating-point values directly. Recover a whole nanosecond
// only when the previous value agrees to 15 significant digits and cannot be
// represented at the same precision as the current average.
const storedTimeAverage = (previous: number, current: number, scale: number) => {
  const ticks = Math.round(previous * scale);
  const rounded = ticks / scale;
  if (!Number.isSafeInteger(ticks) || previous === rounded || Number(previous.toPrecision(15)) !== rounded) {
    return previous;
  }

  const { ticks: currentTicks, factor } = scaleTime(current, scale);
  return Number.isSafeInteger(currentTicks) && Number.isNaN(exactTimeTicks(previous, scale * factor))
    ? rounded
    : previous;
};

/** Compare a current average with history in the same unit. */
export const metricChange = (current: number, stored: number, unit?: string) => {
  const scale = nanosecondsPerUnit.get(unit ?? "");
  const previous = scale ? storedTimeAverage(stored, current, scale) : stored;
  if (scale) {
    const previousNs = exactTimeTicks(previous, scale);
    const changeNs = exactTimeTicks(current, scale) - previousNs;
    if (Number.isSafeInteger(changeNs)) {
      return { delta: changeNs / scale, percent: timeChangePercent(changeNs, Math.abs(previousNs)) };
    }
  }

  const delta = current - previous;
  const percent = previous === 0 ? Number.NaN : (delta / Math.abs(previous)) * 100;
  if (!scale || previous === 0) return { delta, percent };

  // Subtracting rounded averages can leave a residual even at an inclusive limit.
  const deltaTolerance = Number.EPSILON * Math.max(Math.abs(current), Math.abs(previous));
  if (Math.abs(delta) <= deltaTolerance) return { delta: 0, percent: 0 };

  const percentTolerance = (deltaTolerance / Math.abs(previous)) * 100 + Number.EPSILON * Math.abs(percent);
  return { delta, percent, deltaTolerance, percentTolerance };
};

export const hasMetricValue = (sample: MetricSample) =>
  typeof sample?.key === "string" && sample.key !== "" && Number.isFinite(sample.value);

/**
 * Averages finite samples per key, excluding units that conflict with each other or the configuration.
 * Missing and empty units both mean that no unit was specified.
 */
export const averageMetricSamples = (samples: readonly MetricSample[]) => {
  const groups = new Map<string, MetricSample[]>();
  for (const sample of samples) {
    if (!hasMetricValue(sample)) continue;

    const group = groups.get(sample.key);
    if (group) group.push(sample);
    else groups.set(sample.key, [sample]);
  }

  const averages = new Map<string, number>();
  const mixedUnits = new Set<string>();
  for (const [key, group] of groups) {
    const unit = group[0].unit ?? "";
    if (group.some((sample) => sample.unitMismatch || (sample.unit ?? "") !== unit)) {
      mixedUnits.add(key);
    } else {
      averages.set(key, metricAverage(group, unit));
    }
  }

  return { groups, averages, mixedUnits };
};

/** A hierarchy of metric keys, without interpreting or aggregating their values. */
export interface MetricHierarchyNode {
  key: string;
  children: MetricHierarchyNode[];
  timeline?: false;
}

export const buildMetricHierarchy = (config: MetricsConfig = {}): MetricHierarchyNode[] => {
  const definitions = config.metrics ?? {};
  const metrics = Object.keys(definitions)
    .sort()
    .map((key) => ({ key, parent: definitions[key]?.parent, timeline: definitions[key]?.timeline }));
  for (const { key, parent, timeline } of metrics) {
    if (timeline !== undefined && typeof timeline !== "boolean") {
      throw new Error(`metrics.metrics[${JSON.stringify(key)}].timeline must be a boolean`);
    }
    if (parent === undefined) continue;
    if (typeof parent !== "string" || parent.length === 0) {
      throw new Error(`metrics.metrics[${JSON.stringify(key)}].parent must be a non-empty metric key`);
    }
    if (parent === key) {
      throw new Error(`Metric ${JSON.stringify(key)} cannot be its own parent`);
    }
    if (!Object.hasOwn(definitions, parent)) {
      throw new Error(`Unknown parent ${JSON.stringify(parent)} for metric ${JSON.stringify(key)}`);
    }
  }
  const nodes = new Map<string, MetricHierarchyNode>(
    metrics.map(({ key, timeline }) => [
      key,
      { key, children: [], ...(timeline === false ? { timeline: false } : {}) },
    ]),
  );
  const roots: MetricHierarchyNode[] = [];

  for (const { key, parent } of metrics) {
    const node = nodes.get(key)!;
    const parentNode = parent === undefined ? undefined : nodes.get(parent);
    if (parentNode) parentNode.children.push(node);
    else roots.push(node);
  }

  // Each key has at most one parent. Nodes unreachable from a root belong to a cyclic component.
  const reachable = [...roots];
  for (const node of reachable) {
    for (const child of node.children) reachable.push(child);
  }
  if (reachable.length !== nodes.size) {
    const visited = new Set(reachable.map(({ key }) => key));
    const cyclic = [...nodes.keys()].filter((key) => !visited.has(key));
    throw new Error(`Cyclic metric parents: ${cyclic.map((key) => JSON.stringify(key)).join(", ")}`);
  }

  return roots;
};

export const validateMetricsConfig = (config: MetricsConfig = {}): void => {
  buildMetricHierarchy(config);
};

/** @deprecated Use validateMetricsConfig. */
export const validatePerformanceConfig = validateMetricsConfig;

export type ResolvableMetric = AllureMetricResult &
  Partial<Pick<MetricSample, "source" | "title" | "group" | "groupTitle" | "better">>;

const isValidMetricResult = (metric: ResolvableMetric) =>
  typeof metric.id === "string" &&
  metric.id !== "" &&
  typeof metric.key === "string" &&
  metric.key !== "" &&
  Number.isFinite(metric.start) &&
  Number.isFinite(metric.stop);

/** Apply only the receiving report's unit to a sample, keeping its other metadata. */
export const resolveMetricUnit = (sample: MetricSample, unit?: string): MetricSample => {
  // A dump can be read under a different configuration.
  if (sample.unitMismatch) {
    sample = { ...sample };
    delete sample.unitMismatch;
  }

  if (!unit || !sample.unit || sample.unit === unit || !Number.isFinite(sample.value)) {
    return sample;
  }

  const from = nanosecondsPerUnit.get(sample.unit);
  const to = nanosecondsPerUnit.get(unit);
  if (from && to) {
    const { ticks, factor } = scaleTime(sample.value, from);
    const value = Number.isFinite(ticks)
      ? ticks / (to * factor)
      : from > to
        ? sample.value * (from / to)
        : sample.value / (to / from);

    if (Number.isFinite(value) && (value !== 0 || sample.value === 0)) {
      return { ...sample, unit, value };
    }
  }

  return { ...sample, unitMismatch: true };
};

export const resolveMetricSamples = (
  metrics: readonly ResolvableMetric[],
  config: MetricsConfig = {},
): MetricSample[] => {
  const metricsConfig = config.metrics ?? {};
  const groupsConfig = config.groups ?? {};

  return metrics.reduce<MetricSample[]>((acc, metric) => {
    const value = Number.isFinite(metric.value) ? Number(metric.value) : undefined;

    if (value === undefined || !isValidMetricResult(metric)) {
      return acc;
    }

    const metricConfig = Object.hasOwn(metricsConfig, metric.key) ? metricsConfig[metric.key] : undefined;
    const group = metricConfig?.group ?? metric.group;
    const groupConfig = group && Object.hasOwn(groupsConfig, group) ? groupsConfig[group] : undefined;

    const sample: MetricSample = {
      ...metric,
      value,
      ...(metricConfig?.title ? { title: metricConfig.title } : {}),
      ...(!metric.unit && metricConfig?.unit ? { unit: metricConfig.unit } : {}),
      ...(group ? { group } : {}),
      ...(groupConfig?.title ? { groupTitle: groupConfig.title } : {}),
      ...(metricConfig?.better ? { better: metricConfig.better } : {}),
    };
    acc.push(resolveMetricUnit(sample, metricConfig?.unit));

    return acc;
  }, []);
};
