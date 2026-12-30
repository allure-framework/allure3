import {
  type HistoryTestResult,
  type FlakyDetectionConfig,
  type TestResult,
  getTestFlakiness,
} from "@allurereport/core-api";

export const supportsFlakyDetection = (status: TestResult["status"], includePassedTests = false) =>
  status === "failed" || status === "broken" || (includePassedTests && status === "passed");

export const createFlakyDetector =
  ({ includePassedTests = false, historyDepth, stabilizationPeriod, ...scoringOptions }: FlakyDetectionConfig = {}) =>
  (tr: TestResult, history: (HistoryTestResult | undefined)[]): boolean => {
    if (!supportsFlakyDetection(tr.status, includePassedTests)) {
      return false;
    }
    return getTestFlakiness(tr, history, { historyDepth, stabilizationPeriod, ...scoringOptions }) === true;
  };
