import { error, log } from "node:console";
import { readFile, rm, writeFile } from "node:fs/promises";
import { exit } from "node:process";
import { PassThrough } from "node:stream";

import { epic, feature, label, story } from "allure-js-commons";
import { Cli, run } from "clipanion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { TestOpsPlanCommand } from "../../src/commands/testops/plan.js";
import { LegacyTestOpsPlanCommand } from "../../src/commands/testopsPlan.js";

const fixtures = {
  jobRunId: "491277",
  endpoint: "http://testops.example.com",
  token: "test-token",
  output: "./.tmp-testops-plan.json",
};

const getPlanMock = vi.hoisted(() => vi.fn());

vi.mock("node:console", async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn(),
  error: vi.fn(),
}));
vi.mock("node:process", async (importOriginal) => ({
  ...(await importOriginal()),
  exit: vi.fn(),
}));
vi.mock("@allurereport/service", () => ({
  getTestOpsTestPlan: getPlanMock,
}));

beforeEach(async () => {
  await epic("coverage");
  await feature("cli-commands");
  await story("testops-plan");
  await label("coverage", "cli-commands");
  vi.clearAllMocks();
  vi.stubEnv("ALLURE_CI_ENV", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(fixtures.output, { force: true });
});

describe("testops plan command", () => {
  it("warns on stderr and forwards the legacy output option to testops plan", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", fixtures.endpoint);
    vi.stubEnv("ALLURE_TOKEN", fixtures.token);
    getPlanMock.mockResolvedValueOnce([{ id: 123 }]);
    const stderr = new PassThrough();
    const cli = Cli.from([TestOpsPlanCommand, LegacyTestOpsPlanCommand]);

    const code = await cli.run(["testops-plan", "-o", fixtures.output], { stderr });

    expect(code).toBe(0);
    expect(String(stderr.read())).toMatch(/testops-plan.*deprecated.*allure testops plan/i);
    expect(JSON.parse(await readFile(fixtures.output, "utf-8")).tests).toEqual([{ id: "123" }]);
  });

  it("should skip generation when ALLURE_JOB_RUN_ID isn't set", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", "");

    await run(TestOpsPlanCommand, ["testops", "plan"]);

    expect(log).toHaveBeenCalledWith(expect.stringContaining("ALLURE_JOB_RUN_ID isn't set"));
    expect(getPlanMock).not.toHaveBeenCalled();
  });

  it("should exit with code 1 when TestOps credentials are missing", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", "");
    vi.stubEnv("ALLURE_TOKEN", "");

    await run(TestOpsPlanCommand, ["testops", "plan"]);

    expect(exit).toHaveBeenCalledWith(1);
    expect(getPlanMock).not.toHaveBeenCalled();
  });

  it("should fetch the job run's test plan and write testplan.json", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", fixtures.endpoint);
    vi.stubEnv("ALLURE_TOKEN", fixtures.token);
    getPlanMock.mockResolvedValueOnce([
      { id: 123, selector: "suite.spec.ts#test one" },
      { id: 456, selector: "suite.spec.ts#test two" },
    ]);

    await run(TestOpsPlanCommand, ["testops", "plan", "--output", fixtures.output]);

    expect(getPlanMock).toHaveBeenCalledWith({
      endpoint: fixtures.endpoint,
      accessToken: fixtures.token,
      jobRunId: Number(fixtures.jobRunId),
    });

    const written = JSON.parse(await readFile(fixtures.output, "utf-8"));

    expect(written).toEqual({
      version: "1.0",
      excludedTests: [],
      tests: [
        { id: "123", selector: "suite.spec.ts#test one" },
        { id: "456", selector: "suite.spec.ts#test two" },
      ],
    });
  });

  it("should continue without a test plan when the TestOps request fails", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", fixtures.endpoint);
    vi.stubEnv("ALLURE_TOKEN", fixtures.token);
    getPlanMock.mockRejectedValueOnce(new Error("network error"));

    await run(TestOpsPlanCommand, ["testops", "plan", "--output", fixtures.output]);

    expect(error).toHaveBeenCalledWith(expect.stringContaining("Could not fetch the test plan"));
    expect(exit).not.toHaveBeenCalled();
    await expect(readFile(fixtures.output, "utf-8")).rejects.toThrow();
  });

  it("should remove a stale test plan left over from an earlier run when the request fails", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", fixtures.endpoint);
    vi.stubEnv("ALLURE_TOKEN", fixtures.token);
    await writeFile(fixtures.output, JSON.stringify({ version: "1.0", tests: [{ id: "stale" }] }), "utf-8");
    getPlanMock.mockRejectedValueOnce(new Error("network error"));

    await run(TestOpsPlanCommand, ["testops", "plan", "--output", fixtures.output]);

    await expect(readFile(fixtures.output, "utf-8")).rejects.toThrow();
  });

  it("should write an empty test plan when the job run has no selected tests", async () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", fixtures.jobRunId);
    vi.stubEnv("ALLURE_ENDPOINT", fixtures.endpoint);
    vi.stubEnv("ALLURE_TOKEN", fixtures.token);
    getPlanMock.mockResolvedValueOnce([]);

    await run(TestOpsPlanCommand, ["testops", "plan", "--output", fixtures.output]);

    const written = JSON.parse(await readFile(fixtures.output, "utf-8"));

    expect(written).toEqual({ version: "1.0", tests: [], excludedTests: [] });
  });
});
