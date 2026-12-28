import type { ReportRetry, ReportTestResult } from "types";

export type TestResultAttempt = {
  testResult: ReportRetry;
  attempt: number;
};

/**
 * All attempts of a retried test, the final one first. `retries` holds every attempt except the given one,
 * so it goes back to its own place and the numbers are the same whichever attempt is open.
 */
export const getAttempts = (testResult?: ReportTestResult): TestResultAttempt[] => {
  const attempts: ReportRetry[] = [...(testResult?.retries ?? [])];

  if (!testResult || !attempts.length) {
    return [];
  }

  const total = attempts.length + 1;

  attempts.splice(total - (testResult.attempt ?? total), 0, testResult);

  return attempts.map((item, index) => ({ testResult: item, attempt: total - index }));
};

/** Only the final attempt is listed in the tree and in the navigation. */
export const getFinalTestResultId = (testResult?: ReportTestResult): string | undefined =>
  (testResult?.isRetry && testResult.retries?.[0]?.id) || testResult?.id;
