import {
  type AllureQualityGateResult,
  type MetricSample,
  type TestError,
  type TestResult,
} from "@allurereport/core-api";
import type { InputFailure, QualityGateConfig, QualityGateMetricHistoryPoint } from "@allurereport/plugin-api";
import { bold, gray, red } from "yoctocolors";

import { isIgnoredFailure } from "../resolutions.js";
import { qualityGateDefaultRules, ruleInput } from "./rules.js";

/**
 * Validation results contain every evaluated rule, no matter whether it has been passed or not.
 * Use it whenever only the failed ones matter, e.g. to calculate an exit code or to print an error.
 */
export const filterFailedQualityGateResults = (results: AllureQualityGateResult[]) =>
  results.filter(({ status }) => status === "failed");

const formatQualityGateValue = (value: any) => (Array.isArray(value) ? value.join(", ") : String(value));

const qualityGateResultMessage = (result: AllureQualityGateResult) =>
  result.details?.message ?? result.details?.stderr ?? result.details?.stdout ?? "No message provided";

/**
 * Fallback message for the rules which don't provide their own `successMessage`.
 */
const defaultSuccessMessage = ({ actual, expected }: { actual: any; expected: any }) =>
  `The rule has been passed; actual ${bold(formatQualityGateValue(actual))}, expected ${bold(formatQualityGateValue(expected))}`;

/**
 * Converts quality gate results to a terminal-friendly string.
 * Passed rules are omitted, only failures are reported.
 */
export const stringifyQualityGateResults = (results: AllureQualityGateResult[]) => {
  const failedResults = filterFailedQualityGateResults(results);

  if (failedResults.length === 0) {
    return "";
  }

  const lines = [red("Quality Gate failed with following issues:")];
  const messages = failedResults.map(qualityGateResultMessage);
  const maxMessageLength = Math.max(...messages.map((message) => message.length));

  lines.push("");

  failedResults.forEach((result, index) => {
    lines.push(` ${red("⨯")} ${messages[index].padEnd(maxMessageLength, " ")}    ${gray(result.key)}`);
  });

  lines.push("");
  lines.push(red(`${failedResults.length} quality gate checks have failed.`));

  return lines.join("\n");
};

/**
 * Converts quality gate results into test errors which can be send to the report and rendered.
 * Passed rules don't produce any error.
 */
export const convertQualityGateResultsToTestErrors = (results: AllureQualityGateResult[]): TestError[] => {
  return filterFailedQualityGateResults(results).map((result) => ({
    message: `Quality Gate (${result.key}): ${qualityGateResultMessage(result)}`,
    actual: result.details?.actual,
    expected: result.details?.expected,
  }));
};

export class QualityGateState {
  #state: Record<string, { result: unknown; testResults: string[] }> = {};
  #processedTestResultIds = new Set<string>();

  setResult(rule: string, value: unknown, testResults: string[] = []) {
    const previousTestResults = this.#state[rule]?.testResults ?? [];

    this.#state[rule] = {
      result: value,
      testResults: [...new Set([...previousTestResults, ...testResults])],
    };
  }

  getResult(rule: string) {
    return this.#state[rule]?.result;
  }

  getTestResults(rule: string) {
    return [...(this.#state[rule]?.testResults ?? [])];
  }

  markTestResultsProcessed(testResults: TestResult[]) {
    testResults.forEach(({ id }) => this.#processedTestResultIds.add(id));
  }

  isTestResultProcessed(trId: string) {
    return this.#processedTestResultIds.has(trId);
  }
}

export class QualityGate {
  constructor(private readonly config: QualityGateConfig) {}

  async validate(payload: {
    state?: QualityGateState;
    trs: TestResult[];
    metrics?: MetricSample[];
    inputFailures?: InputFailure[];
    previousHistory?: QualityGateMetricHistoryPoint[];
    environment?: string;
  }): Promise<{ fastFailed: boolean; results: AllureQualityGateResult[] }> {
    const { state, trs, metrics = [], previousHistory = [], environment } = payload;
    const trsToValidateById = new Map<string, TestResult>();
    const ignoredTrsById = new Map<string, TestResult>();
    const resolutionEvaluatedAt = Date.now();

    for (const tr of trs) {
      if (tr.isRetry || state?.isTestResultProcessed(tr.id)) {
        continue;
      }

      if (isIgnoredFailure(tr, resolutionEvaluatedAt)) {
        ignoredTrsById.set(tr.id, tr);
        continue;
      }

      trsToValidateById.set(tr.id, tr);
    }

    const trsToValidate = [...trsToValidateById.values()];
    const { rules, use = [...qualityGateDefaultRules] as NonNullable<QualityGateConfig["use"]> } = this.config;
    const results: AllureQualityGateResult[] = [];
    let fastFailed = false;

    if (!rules?.length) {
      return {
        fastFailed: false,
        results,
      };
    }

    const missing = payload.inputFailures;
    const needed = new Set<InputFailure["kind"]>();
    for (const ruleset of rules) {
      if (fastFailed) {
        break;
      }

      const filteredTrs = ruleset.filter ? trsToValidate.filter(ruleset.filter) : trsToValidate;
      const filteredTrsSet = new Set(filteredTrs);
      const excludedTrs = [...ignoredTrsById.values(), ...trsToValidate.filter((tr) => !filteredTrsSet.has(tr))];

      for (const [key, expected] of Object.entries(ruleset)) {
        // reserved rules configuration keys
        if (key === "filter" || key === "id" || key === "fastFail") {
          continue;
        }

        const rule = use.filter((r) => r.rule === key).pop();

        if (!rule) {
          throw new Error(
            `Rule ${key} is not provided. Make sure you have provided it in the "use" field of the quality gate config!`,
          );
        }

        if (missing?.length) {
          const input = ruleInput(rule.validate);
          if (input !== "metric") needed.add("result");
          if (input !== "result") needed.add("metric");
        }

        const ruleId = ruleset.id ? [ruleset.id, rule.rule].join("/") : rule.rule;
        const result = await rule.validate({
          trs: filteredTrs,
          excluded: excludedTrs,
          state: {
            getResult: () => state?.getResult?.(ruleId),
            setResult: (value: unknown, testResults: string[]) => state?.setResult?.(ruleId, value, testResults),
          },
          expected,
          metrics,
          previousHistory,
          environment,
        });

        const messagePayload = {
          actual: result.actual,
          expected,
        };

        results.push({
          status: result.success ? "passed" : "failed",
          key: ruleId,
          ...(environment ? { environment } : {}),
          source: {
            type: "rule",
          },
          details: {
            message: result.success
              ? (rule.successMessage ?? defaultSuccessMessage)(messagePayload)
              : rule.message(messagePayload),
            expected,
            actual: result.actual,
            testResults: [...new Set([...(state?.getTestResults(ruleId) ?? []), ...result.testResults])],
          },
        });

        if (!result.success && ruleset.fastFail) {
          fastFailed = true;
          break;
        }
      }
    }

    const files = missing
      ?.filter(({ kind }) => needed.has(kind))
      .map(({ name }) => name)
      .sort();
    if (files?.length) {
      const names = files
        .slice(0, 3)
        .map((name) => JSON.stringify(name))
        .join(", ");
      const remaining = files.length > 3 ? ` and ${files.length - 3} more` : "";
      results.push({
        key: "incompleteResults",
        status: "failed",
        source: { type: "rule" },
        ...(environment ? { environment } : {}),
        details: {
          message: `Incomplete results. Could not read ${names}${remaining}`,
          actual: files.length,
          expected: 0,
        },
      });
    }
    state?.markTestResultsProcessed(trsToValidate);

    return {
      fastFailed,
      results,
    };
  }
}
