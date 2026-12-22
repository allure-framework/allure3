import { expect, it } from "vite-plus/test";

import { currentEnvironment, testEnvGroupId } from "../../src/stores/env.js";
import { currentQualityGateResults } from "../../src/stores/qualityGate.js";

it("builds environment-neutral group ids from canonical components", () => {
  expect(
    testEnvGroupId({
      testCaseHash: "test-case-hash",
      parametersHash: "parameters-hash",
    }),
  ).toBe("test-case-hash.parameters-hash");
  expect(
    testEnvGroupId({
      testCaseHash: null,
      parametersHash: "parameters-hash",
    }),
  ).toBeNull();
});

it("does not treat an inherited property as quality gate results", ({ onTestFinished }) => {
  const previous = currentEnvironment.value;

  onTestFinished(() => {
    currentEnvironment.value = previous;
  });
  currentEnvironment.value = "constructor";

  expect(currentQualityGateResults.value).toEqual([]);
});
