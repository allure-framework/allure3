import { computed } from "@preact/signals";
import { expect, it, vi } from "vite-plus/test";

import { currentEnvironment, environmentNameById, environmentsStore, testEnvGroupId } from "../../src/stores/env.js";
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

it("skips group lookup only when the report explicitly omits groups", ({ onTestFinished }) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const result = { testCaseHash: "test-case-hash", parametersHash: "parameters-hash" };

  vi.stubGlobal("allureReportOptions", {});
  expect(testEnvGroupId(result)).toBe("test-case-hash.parameters-hash");

  vi.stubGlobal("allureReportOptions", { hasEnvGroups: true });
  expect(testEnvGroupId(result)).toBe("test-case-hash.parameters-hash");

  vi.stubGlobal("allureReportOptions", { hasEnvGroups: false });
  expect(testEnvGroupId(result)).toBeUndefined();
});

it("does not treat an inherited property as quality gate results", ({ onTestFinished }) => {
  const previous = currentEnvironment.value;

  onTestFinished(() => {
    currentEnvironment.value = previous;
  });
  currentEnvironment.value = "constructor";

  expect(currentQualityGateResults.value).toEqual([]);
});

it("updates a visible environment name when the list arrives after its result", ({ onTestFinished }) => {
  const previous = environmentsStore.value;
  onTestFinished(() => {
    environmentsStore.value = previous;
  });

  environmentsStore.value = { data: [], loading: true };
  const name = computed(() => environmentNameById("srv1_example_com"));
  expect(name.value).toBe("srv1_example_com");

  environmentsStore.value = { data: [{ id: "srv1_example_com", name: "srv1.example.com" }], loading: false };
  expect(name.value).toBe("srv1.example.com");
});
