import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { StopRunError, stopTestOpsRun } from "@allurereport/service/testops";
import { Cli } from "clipanion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { TestOpsStopRunCommand } from "../../src/commands/testops/stopRun.js";

vi.mock("@allurereport/service/testops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@allurereport/service/testops")>()),
  stopTestOpsRun: vi.fn(),
}));

const execute = async (...args: string[]) => {
  const cli = Cli.from([TestOpsStopRunCommand]);
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const exitCode = await cli.run(["testops", "stop-run", "--job-run-id", "456", ...args], { stdout, stderr });
  return { exitCode, stdout: String(stdout.read() ?? ""), stderr: String(stderr.read() ?? "") };
};

beforeEach(() => {
  vi.stubEnv("ALLURE_CI_ENV", undefined);
  vi.stubEnv("ALLURE_TOKEN", "test-token");
  vi.stubEnv("ALLURE_ENDPOINT", "https://testops.example");
  vi.stubEnv("ALLURE_PROJECT_ID", "42");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("testops stop-run", () => {
  it.each([
    ["ALLURE_TOKEN", "access token"],
    ["ALLURE_ENDPOINT", "endpoint"],
    ["ALLURE_PROJECT_ID", "project ID"],
  ])("warns and skips when %s is missing", async (variable, setting) => {
    vi.stubEnv(variable, "");

    const { exitCode, stderr } = await execute("--status", "passed", "--close-launch");

    expect(stderr).toContain(`Allure TestOps ${setting} is missing`);
    expect(stopTestOpsRun).not.toHaveBeenCalled();
    expect(exitCode).toBe(0);
  });

  it.each(["", fileURLToPath(new URL("../../../core/README.md", import.meta.url))])(
    "rejects unsupported config %j before using ambient credentials",
    async (path) => {
      const { exitCode, stderr } = await execute("--status", "passed", "--config", path);

      expect(stopTestOpsRun).not.toHaveBeenCalled();
      expect(stderr).toMatch(/config/i);
      expect(exitCode).toBe(1);
    },
  );

  it.each([
    ["cancelled", "cancelled"],
    ["failure", "failed"],
  ])("reports %s as %s without closing", async (input, status) => {
    vi.mocked(stopTestOpsRun).mockResolvedValue({
      jobRunId: 456,
      launchUrl: "https://testops.example/launch/987",
      closeRequested: false,
    });

    const { exitCode, stdout } = await execute("--status", input);

    expect(stopTestOpsRun).toHaveBeenCalledWith(expect.anything(), { jobRunId: 456 }, status, false);
    expect(stdout).toContain("456");
    expect(stdout).toContain("https://testops.example/launch/987");
    expect(exitCode).toBe(0);
  });

  it.each([[], ["--status", "broken"]])("rejects missing or invalid status %#", async (...args) => {
    const { exitCode } = await execute(...args);

    expect(stopTestOpsRun).not.toHaveBeenCalled();
    expect(exitCode).not.toBe(0);
  });

  it("reports partial success when closure fails", async () => {
    vi.mocked(stopTestOpsRun).mockRejectedValue(
      new StopRunError("Job run 456 stopped, but launch closure request failed"),
    );

    const { exitCode, stderr } = await execute("--status", "failure", "--close-launch");

    expect(stopTestOpsRun).toHaveBeenCalledWith(expect.anything(), { jobRunId: 456 }, "failed", true);
    expect(stderr).toMatch(/job run 456 stopped.*closure request failed/i);
    expect(stderr).not.toContain("test-token");
    expect(exitCode).toBe(1);
  });

  it("does not print raw errors", async () => {
    vi.mocked(stopTestOpsRun).mockRejectedValue(new Error("Authorization: test-token"));

    const { exitCode, stderr } = await execute("--status", "passed");

    expect(stderr).not.toContain("test-token");
    expect(exitCode).toBe(1);
  });
});
