const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

export const historyTimestamps = (count: number) =>
  Array.from({ length: count }, (_, index) => NOW - (count - index) * DAY);

export const formatTimestamp = (timestamp: unknown) =>
  new Date(timestamp as number).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const dictionary: Record<string, string> = {
  "no-results": "No results",
  "no-history": "No history yet",
  "ticks.current": "Current",
  "tooltips.current": "Current run",
  "legend.trend": "Trend",
  "legend.cumulativeTrend": "Cumulative trend",
  "legend.diffTrend": "Per-run change trend",
  "trendDetails.noChanges": "No changes",
  "trendDetails.growthRate.rising": "The test base is growing by {{value}} per run",
  "trendDetails.growthRate.falling": "The test base is shrinking by {{value}} per run",
  "trendDetails.growthRate.steady": "The test base size is stable",
  "trendDetails.growthShift.rising": "Net growth increases by {{value}} with each run",
  "trendDetails.growthShift.falling": "Net growth decreases by {{value}} with each run",
  "trendDetails.growthShift.steady": "The rate of change in test count is steady",
  "trendDetails.statusRate.rising": "The trend favors fixes ({{value}} per run)",
  "trendDetails.statusRate.falling": "The trend favors regressions and malfunctions ({{value}} per run)",
  "trendDetails.statusRate.steady": "The trend shows a stable balance between fixes and setbacks",
  "trendDetails.statusShift.rising": "The balance of fixes and setbacks improves by {{value}} with each run",
  "trendDetails.statusShift.falling": "The balance of fixes and setbacks worsens by {{value}} with each run",
  "trendDetails.statusShift.steady": "The balance of fixes and setbacks per run is steady",
  "trendDetails.netChange": "Net change this run",
  "trendDetails.cumulativeChange": "Cumulative net change",
  "trendDetails.observed": "Observed",
  "trendDetails.estimate": "Trend estimate",
  "legend.duration": "Duration",
  "legend.speedup": "Speedup",
  "legend.value": "Tests",
  "legend.total": "Total",
  "legend.stabilityRate": "Stability rate",
  "durations.sequential": "Sequential duration",
  "durations.duration": "Duration",
  "durations.speedup": "Speedup",
  "transitions.new": "New",
  "transitions.fixed": "Fixed",
  "transitions.regressed": "Regressed",
  "transitions.malfunctioned": "Malfunctioned",
  "status.passed": "Passed",
  "status.failed": "Failed",
  "status.broken": "Broken",
  "status.skipped": "Skipped",
  "status.unknown": "Unknown",
  "status.newpassed": "New passed",
  "status.newfailed": "New failed",
  "status.newbroken": "New broken",
  "status.newskipped": "New skipped",
  "status.newunknown": "New unknown",
  "status.removedpassed": "Removed passed",
  "status.removedfailed": "Removed failed",
  "status.removedbroken": "Removed broken",
  "status.removedskipped": "Removed skipped",
  "status.removedunknown": "Removed unknown",
  "severity.blocker": "Blocker",
  "severity.critical": "Critical",
  "severity.normal": "Normal",
  "severity.minor": "Minor",
  "severity.trivial": "Trivial",
  "severity.unset": "Unset",
};

export const chartI18n = (key: string, props?: Record<string, unknown>) => {
  if (key === "ticks.history") {
    return formatTimestamp(props?.timestamp);
  }

  if (key === "tooltips.history") {
    return `Run from ${formatTimestamp(props?.timestamp)}`;
  }

  if (key === "durations.range" || key === "ticks.durationRange" || key === "tooltips.durationRange") {
    return `${props?.from as string} - ${props?.to as string}`;
  }

  if (key === "trendDetails.number") {
    return new Intl.NumberFormat("en-US", {
      signDisplay: "exceptZero",
      maximumFractionDigits: 1,
    }).format(Number(props?.value));
  }

  if (key === "trendDetails.comparisonCount") {
    const count = Number(props?.count);
    return `Based on ${count} ${count === 1 ? "comparison" : "comparisons"}`;
  }

  return (dictionary[key] ?? key).replace(
    "{{value}}",
    Number(props?.value).toLocaleString("en-US", { maximumFractionDigits: 1 }),
  );
};
