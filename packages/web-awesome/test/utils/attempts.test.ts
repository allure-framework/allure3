import type { ReportTestResult } from "types";
import { describe, expect, it } from "vite-plus/test";

import { getAttempts, getFinalTestResultId } from "@/utils/attempts";

const result = (id: string, others: string[], attempt?: number) =>
  ({
    id,
    attempt,
    isRetry: Boolean(attempt && attempt <= others.length),
    retries: others.map((other) => ({ id: other })),
  }) as ReportTestResult;

const numbers = (testResult: ReportTestResult) =>
  getAttempts(testResult).map(({ attempt, testResult: { id } }) => `${attempt}:${id}`);

describe("utils > attempts", () => {
  it("should number attempts the same way on every attempt", () => {
    const expected = ["3:final", "2:second", "1:first"];

    expect(numbers(result("final", ["second", "first"], 3))).toEqual(expected);
    expect(numbers(result("second", ["final", "first"], 2))).toEqual(expected);
    expect(numbers(result("first", ["final", "second"], 1))).toEqual(expected);
  });

  it("should return no attempts for a test that was not retried", () => {
    expect(getAttempts(result("only", []))).toEqual([]);
    expect(getAttempts(undefined)).toEqual([]);
  });

  it("should resolve the final result of an earlier attempt", () => {
    expect(getFinalTestResultId(result("first", ["final", "second"], 1))).toBe("final");
    expect(getFinalTestResultId(result("final", ["second", "first"], 3))).toBe("final");
    expect(getFinalTestResultId(undefined)).toBeUndefined();
  });
});
