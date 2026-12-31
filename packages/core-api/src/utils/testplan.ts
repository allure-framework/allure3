import { filterUnsuccessful } from "../constants.js";
import type { TestPlan, TestPlanTest, TestResult } from "../index.js";
import { findByLabelName } from "./label.js";

const createTestPlanTests = (testResults: TestResult[]): TestPlanTest[] => {
  const seenIds = new Set<string>();
  const seenSelectors = new Set<string>();

  return testResults
    .map((tr) => ({
      selector: tr.runSelector ?? tr.fullName,
      id: findByLabelName(tr.labels, "ALLURE_ID"),
    }))
    .filter(
      (value) =>
        (value.selector && (seenSelectors.has(value.selector) ? false : !!seenSelectors.add(value.selector))) ||
        (value.id && (seenIds.has(value.id) ? false : !!seenIds.add(value.id))),
    );
};

export const createTestPlan = (testResults: TestResult[], mutedTestResults: TestResult[] = []): TestPlan => ({
  version: "1.0",
  tests: createTestPlanTests(testResults),
  excludedTests: createTestPlanTests(mutedTestResults),
});

export interface TestPlanSelectionOptions {
  mutedOnly?: boolean;
  filter?: (result: TestResult) => boolean;
}

export const createFilteredTestPlan = (
  results: readonly TestResult[],
  { mutedOnly = false, filter = filterUnsuccessful }: TestPlanSelectionOptions = {},
): TestPlan | undefined => {
  const included = mutedOnly ? [] : results.filter(filter);
  const muted = results.filter((result) => result.muted === true);

  if (!included.length && !muted.length) {
    return undefined;
  }

  return createTestPlan(included, muted);
};
