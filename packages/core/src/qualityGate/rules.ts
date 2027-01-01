import {
  averageMetricSamples,
  filterIncludedInSuccessRate,
  filterSuccessful,
  filterUnsuccessful,
  getSuccessRate,
  metricChange,
  type MetricSample,
} from "@allurereport/core-api";
import { type QualityGateMetricHistoryPoint, type QualityGateRule } from "@allurereport/plugin-api";
import { bold } from "yoctocolors";

type SuccessRateState = {
  totalCount: number;
  passedCount: number;
};

type MetricRuleConfig = {
  key: string;
  value: number;
  title?: string;
  unit?: string;
};

type MetricRuleActual = MetricRuleConfig & { mixedUnits?: true };
type MetricRule = QualityGateRule<MetricRuleConfig, MetricRuleActual>;

const numberStateValue = (value: unknown): number => (Number.isFinite(value) ? Number(value) : 0);

const stringArrayStateValue = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const successRateStateValue = (value: unknown): SuccessRateState => {
  if (typeof value !== "object" || value === null) {
    return { totalCount: 0, passedCount: 0 };
  }

  const state = value as Partial<SuccessRateState>;

  return {
    totalCount: numberStateValue(state.totalCount),
    passedCount: numberStateValue(state.passedCount),
  };
};

const currentMetric = (
  metrics: MetricSample[],
  key: string,
): { actual: MetricRuleActual; better?: MetricSample["better"] } => {
  const { groups, averages, mixedUnits } = averageMetricSamples(metrics.filter((sample) => sample.key === key));
  const samples = groups.get(key) ?? [];
  const sample = samples[0];

  if (mixedUnits.has(key)) {
    const title = sample?.title && samples.every((item) => item.title === sample.title) ? sample.title : key;

    // CEL messages that read actual.title or actual.unit fail if the field is absent.
    return { actual: { key, value: Number.NaN, mixedUnits: true, title, unit: "" } };
  }

  return {
    actual: {
      key,
      value: averages.get(key) ?? Number.NaN,
      ...(sample?.title ? { title: sample.title } : {}),
      ...(sample?.unit ? { unit: sample.unit } : {}),
    },
    better: sample?.better,
  };
};

const previousMetricValue = (history: QualityGateMetricHistoryPoint[], key: string): number | undefined => {
  const previousHistory = [...history].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

  for (const historyPoint of previousHistory) {
    const value = historyPoint.metrics?.[key];

    if (Number.isFinite(value)) {
      return value;
    }
  }

  return undefined;
};

const formatQualityGateNumber = (value: number) => {
  if (!Number.isFinite(value)) {
    return String(value);
  }

  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
};

const formatMetricValues = (
  actual: MetricRuleConfig,
  expected: MetricRuleConfig,
  unit = actual.unit ?? expected.unit,
) => {
  const measured = Math.abs(actual.value);
  const limit = Math.abs(expected.value);
  const precise = measured !== limit && formatQualityGateNumber(measured) === formatQualityGateNumber(limit);
  const format = (value: number) => {
    if (!Number.isFinite(value)) return bold("n/a");

    const rounded = formatQualityGateNumber(value);
    const label = precise || rounded === "0" ? String(value) : rounded;
    return bold(unit ? `${label} ${unit}` : label);
  };

  return { value: format(actual.value), threshold: format(expected.value) };
};

const metricRuleTitle = (actual: MetricRuleConfig) => actual.title ?? actual.key;

const mixedUnitsMessage = (actual: MetricRuleActual) =>
  actual.mixedUnits
    ? `Cannot compare measurements for ${bold(actual.key)} because the units are incompatible`
    : undefined;

const metricRuleResult = (success: boolean, actual: MetricRuleActual) => ({
  success,
  actual,
  testResults: [],
});

const metricDeltaWithinThreshold = (
  delta: number,
  threshold: number,
  better?: MetricSample["better"],
  tolerance = 0,
) => {
  const regression = better === "lower" ? delta : better === "higher" ? -delta : Math.abs(delta);
  return regression - threshold <= tolerance;
};

export const maxFailuresRule: QualityGateRule<number> = {
  rule: "maxFailures",
  message: ({ actual, expected }) =>
    `The number of failed tests ${bold(String(actual))} exceeds the allowed threshold value ${bold(String(expected))}`,
  successMessage: ({ actual, expected }) =>
    `The number of failed tests ${bold(String(actual))} is within the allowed threshold value ${bold(String(expected))}`,
  validate: async ({ trs, expected, state }) => {
    const previous = numberStateValue(state.getResult());
    const failedTrs = trs.filter(filterUnsuccessful);
    const testResults = failedTrs.map((tr) => tr.id);
    const actual = previous + failedTrs.length;

    state.setResult(actual, testResults);

    return {
      success: actual <= expected,
      actual,
      testResults,
    };
  },
};

export const minTestsCountRule: QualityGateRule<number> = {
  rule: "minTestsCount",
  message: ({ actual, expected }) =>
    `The total number of tests ${bold(String(actual))} is less than the expected threshold value ${bold(String(expected))}`,
  successMessage: ({ actual, expected }) =>
    `The total number of tests ${bold(String(actual))} meets the expected threshold value ${bold(String(expected))}`,
  validate: async ({ trs, expected, state }) => {
    const actual = trs.length + numberStateValue(state.getResult());

    state.setResult(actual, []);

    return {
      success: actual >= expected,
      actual,
      testResults: [],
    };
  },
};

export const newTestsRule: QualityGateRule<boolean, number> = {
  rule: "newTests",
  message: ({ actual, expected }) =>
    expected
      ? `No new tests were found; expected at least one new test`
      : `The number of new tests ${bold(String(actual))} does not match the expected policy`,
  successMessage: ({ actual }) => `New tests were found: ${bold(String(actual))}`,
  validate: async ({ trs, expected, state }) => {
    const previous = numberStateValue(state.getResult());
    const newTrs = trs.filter((tr) => tr.transition === "new");
    const testResults = newTrs.map((tr) => tr.id);
    const actual = previous + newTrs.length;

    state.setResult(actual, testResults);

    return {
      success: !expected || actual > 0,
      actual,
      testResults,
    };
  },
};

export const successRateRule: QualityGateRule<number> = {
  rule: "successRate",
  message: ({ actual, expected }) =>
    `Success rate ${bold(formatQualityGateNumber(actual))} is less, than expected ${bold(formatQualityGateNumber(expected))}`,
  successMessage: ({ actual, expected }) =>
    `Success rate ${bold(formatQualityGateNumber(actual))} is not less, than expected ${bold(formatQualityGateNumber(expected))}`,
  validate: async ({ trs, expected, state }) => {
    const previous = successRateStateValue(state.getResult());
    const eligibleTrs = trs.filter(filterIncludedInSuccessRate);
    const passedTrs = eligibleTrs.filter(filterSuccessful);
    const notPassedTrs = eligibleTrs.filter(filterUnsuccessful);
    const totalCount = previous.totalCount + eligibleTrs.length;
    const passedCount = previous.passedCount + passedTrs.length;
    const testResults = notPassedTrs.map((tr) => tr.id);
    const rate = getSuccessRate({ passed: passedCount, failed: totalCount - passedCount });

    state.setResult({ totalCount, passedCount }, testResults);

    return {
      success: rate >= expected,
      actual: rate,
      testResults,
    };
  },
};

export const maxDurationRule: QualityGateRule<number> = {
  rule: "maxDuration",
  message: ({ actual, expected }) =>
    `Maximum duration of some tests exceed the defined limit; actual ${bold(String(actual))}, expected ${bold(String(expected))}`,
  successMessage: ({ actual, expected }) =>
    `Maximum duration of the tests is within the defined limit; actual ${bold(String(actual))}, expected ${bold(String(expected))}`,
  validate: async ({ trs, expected, state }) => {
    const previous = numberStateValue(state.getResult());
    const actual = Math.max(previous, ...trs.map((tr) => tr.duration ?? 0));
    const tooLongTrs = trs.filter((tr) => (tr.duration ?? 0) > expected);
    const testResults = tooLongTrs.map((tr) => tr.id);

    state.setResult(actual, testResults);

    return {
      success: actual <= expected,
      actual,
      testResults,
    };
  },
};

/**
 * Fails if any test in the run does not have the given environment.
 * Expected: environment name (string).
 */
export const allTestsContainEnvRule: QualityGateRule<string, number> = {
  rule: "allTestsContainEnv",
  message: ({ actual, expected }) =>
    `Not all tests contain the required "${bold(expected)}" environment, ${bold(String(actual))} tests have different or missing environment`,
  successMessage: ({ expected }) => `All tests contain the required "${bold(expected)}" environment`,
  validate: async ({ trs, expected, state }) => {
    const previous = numberStateValue(state.getResult());
    const testsWithoutEnv = trs.filter((tr) => (tr.environment ?? "") !== expected);
    const testResults = testsWithoutEnv.map((tr) => tr.id);
    const actual = testsWithoutEnv.length + previous;

    state.setResult(actual, testResults);

    return {
      success: actual === 0,
      actual,
      testResults,
    };
  },
};

/**
 * Fails if the run does not contain at least one test for each of the given environments.
 * Expected: array of environment names (string[]).
 */
export const environmentsTestedRule: QualityGateRule<string[]> = {
  rule: "environmentsTested",
  message: ({ actual, expected }) =>
    `The following environments were not tested: "${actual.join('", "')}"; expected all of: "${expected.join('", "')}"`,
  successMessage: ({ expected }) => `All expected environments were tested: "${expected.join('", "')}"`,
  validate: async ({ trs, expected, state }) => {
    const previouslyTested = new Set(stringArrayStateValue(state.getResult()));
    const batchTested = trs.map((tr) => tr.environment).filter((env): env is string => env != null && env !== "");

    const testedEnvs = new Set([...previouslyTested, ...batchTested]);

    state.setResult([...testedEnvs], []);

    const missing = expected.filter((env) => !testedEnvs.has(env));

    return {
      success: missing.length === 0,
      actual: missing,
      testResults: [],
    };
  },
};

export const metricMaxRule: MetricRule = {
  rule: "metricMax",
  message: ({ actual, expected }) => {
    if (Number.isNaN(actual.value)) {
      return (
        mixedUnitsMessage(actual) ?? `No measurement available for ${bold(expected.title ?? metricRuleTitle(actual))}`
      );
    }

    const { value, threshold } = formatMetricValues(actual, expected);
    return `${bold(metricRuleTitle(actual))} ${value} exceeds the allowed maximum ${threshold}`;
  },
  successMessage: ({ actual, expected }) => {
    const { value, threshold } = formatMetricValues(actual, expected);
    return `${bold(metricRuleTitle(actual))} ${value} is within the allowed maximum ${threshold}`;
  },
  validate: async ({ metrics = [], expected }) => {
    const { actual } = currentMetric(metrics, expected.key);

    return metricRuleResult(actual.value <= expected.value, actual);
  },
};

export const metricMinRule: MetricRule = {
  rule: "metricMin",
  message: ({ actual, expected }) => {
    const { value, threshold } = formatMetricValues(actual, expected);
    return (
      mixedUnitsMessage(actual) ??
      `${bold(metricRuleTitle(actual))} ${value} is below the required minimum ${threshold}`
    );
  },
  validate: async ({ metrics = [], expected }) => {
    const { actual } = currentMetric(metrics, expected.key);

    return metricRuleResult(actual.value >= expected.value, actual);
  },
};

export const metricMaxDeltaRule: MetricRule = {
  rule: "metricMaxDelta",
  message: ({ actual, expected }) => {
    const { value, threshold } = formatMetricValues(actual, expected);
    return (
      mixedUnitsMessage(actual) ?? `${bold(metricRuleTitle(actual))} changed by ${value}, which exceeds ${threshold}`
    );
  },
  validate: async ({ metrics = [], previousHistory = [], expected }) => {
    const { actual, better } = currentMetric(metrics, expected.key);

    if (Number.isNaN(actual.value)) {
      return metricRuleResult(false, actual);
    }

    const previous = previousMetricValue(previousHistory, expected.key);

    if (previous === undefined) {
      return metricRuleResult(true, { ...actual, value: 0 });
    }

    const { delta: value, deltaTolerance } = metricChange(actual.value, previous, actual.unit);

    return metricRuleResult(metricDeltaWithinThreshold(value, expected.value, better, deltaTolerance), {
      ...actual,
      value,
    });
  },
};

export const metricMaxDeltaPercentRule: MetricRule = {
  rule: "metricMaxDeltaPercent",
  message: ({ actual, expected }) => {
    const { value, threshold } = formatMetricValues(actual, expected, "%");
    return (
      mixedUnitsMessage(actual) ?? `${bold(metricRuleTitle(actual))} changed by ${value}, which exceeds ${threshold}`
    );
  },
  validate: async ({ metrics = [], previousHistory = [], expected }) => {
    const { actual, better } = currentMetric(metrics, expected.key);

    if (Number.isNaN(actual.value)) {
      return metricRuleResult(false, actual);
    }

    const previous = previousMetricValue(previousHistory, expected.key);

    if (previous === undefined) {
      return metricRuleResult(true, { ...actual, value: 0 });
    }

    const { percent: value, percentTolerance } = metricChange(actual.value, previous, actual.unit);

    return metricRuleResult(
      Number.isFinite(value) && metricDeltaWithinThreshold(value, expected.value, better, percentTolerance),
      {
        ...actual,
        value,
      },
    );
  },
};

const testRules = [
  maxFailuresRule,
  minTestsCountRule,
  newTestsRule,
  successRateRule,
  maxDurationRule,
  allTestsContainEnvRule,
  environmentsTestedRule,
];

const metricRules = [metricMaxRule, metricMinRule, metricMaxDeltaRule, metricMaxDeltaPercentRule];

export const qualityGateDefaultRules = [...testRules, ...metricRules];

export const ruleInput = (validate: QualityGateRule["validate"]) => {
  if (testRules.some((rule) => rule.validate === validate)) {
    return "result";
  }
  if (metricRules.some((rule) => rule.validate === validate)) {
    return "metric";
  }
  // Custom validators receive both datasets, even when they override a built-in name.
  return "both";
};
