// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/preact";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { TrEnvironmentsView } from "@/components/TestResult/TrEnvironmentsView";
import { environmentsStore, testEnvGroupId, testEnvGroupStore } from "@/stores/env";
import { testResultStore } from "@/stores/testResults";

import type { ReportTestResult } from "../../types";

beforeEach(async () => {
  await epic("coverage");
  await feature("ui-components");
  await story("TrEnvironmentsView");
  await label("coverage", "ui-components");
});

afterEach(cleanup);

const renderEnvironments = (reportOrder: string[], groupOrder: string[]) => {
  const results = groupOrder.map(
    (env) =>
      ({
        id: `tr-${env}`,
        name: "login",
        status: "passed",
        testCaseHash: "login",
        parametersHash: "none",
      }) as unknown as ReportTestResult,
  );
  const id = testEnvGroupId(results[0])!;

  environmentsStore.value = {
    loading: false,
    error: undefined,
    data: reportOrder.map((env) => ({ id: env, name: env })),
  };
  testResultStore.value = {
    loading: false,
    error: undefined,
    data: Object.fromEntries(results.map((result) => [result.id, result])),
  };
  testEnvGroupStore(id).value = {
    loading: false,
    data: { testResultsByEnv: Object.fromEntries(groupOrder.map((env) => [env, `tr-${env}`])) },
  };

  render(<TrEnvironmentsView testResult={results[0]} />);

  return screen.getAllByText(/^env_/).map((name) => name.textContent);
};

describe("components > TrEnvironmentsView", () => {
  it.each([
    { name: "alphabetical", reportOrder: ["env_chrome", "env_firefox", "env_safari"] },
    { name: "custom", reportOrder: ["env_dev", "env_staging", "env_prod"] },
  ])("should list environments in the report's $name order", ({ reportOrder }) => {
    const [first, second, third] = reportOrder;

    expect(renderEnvironments(["default", ...reportOrder], [second, third, first])).toEqual(reportOrder);
  });

  it("should list environments missing from the report last", () => {
    expect(renderEnvironments(["env_beta", "env_alpha"], ["env_unknown", "env_alpha", "env_beta"])).toEqual([
      "env_beta",
      "env_alpha",
      "env_unknown",
    ]);
  });
});
