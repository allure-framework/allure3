import type { ReportRetry, ReportTestResult } from "types";

export type TestResultAttempt = {
  testResult: ReportRetry;
  attempt: number;
};

// `retries` holds every attempt except the given one, the latest first
export const getAttempts = (testResult?: ReportTestResult): TestResultAttempt[] => {
  const attempts: ReportRetry[] = [...(testResult?.retries ?? [])];

  if (!testResult || !attempts.length) {
    return [];
  }

  const total = attempts.length + 1;

  attempts.splice(total - (testResult.attempt ?? total), 0, testResult);

  return attempts.map((item, index) => ({ testResult: item, attempt: total - index }));
};

export const getFinalTestResultId = (testResult?: ReportTestResult): string | undefined =>
  (testResult?.isRetry && testResult.retries?.[0]?.id) || testResult?.id;
