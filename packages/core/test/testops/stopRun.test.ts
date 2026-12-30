import { detect } from "@allurereport/ci";
import { type CiDescriptor, CiType } from "@allurereport/core-api";
import { TestOpsClient } from "@allurereport/service/testops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveStopRunTarget } from "../../src/testops/utils/stopRun.js";

vi.mock("@allurereport/ci", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@allurereport/ci")>()),
  detect: vi.fn(),
}));

const config = { endpoint: "https://testops.example", accessToken: "token", projectId: "42", launchId: 123 };
const ci = {
  detected: true,
  type: CiType.Circle,
  jobUid: "cleanup",
  jobRunUid: "shard",
  pipelineIdentity: { uid: "pipeline", runUid: "run" },
} as CiDescriptor;

beforeEach(() => {
  for (const name of ["CI_ENV", "JOB_UID", "JOB_RUN_UID", "JOB_RUN_ID", "TOKEN", "ENDPOINT", "PROJECT_ID"]) {
    vi.stubEnv(`ALLURE_${name}`, undefined);
  }
  vi.stubEnv("ALLURE_LAUNCH_ID", "999");
  vi.mocked(detect).mockReturnValue(ci);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("resolveStopRunTarget", () => {
  it.each(["https://example.org/testops", "https://example.org/testops/"])(
    "preserves the deployment directory for %s",
    (endpoint) => {
      const result = resolveStopRunTarget({ ...config, endpoint }, "456");
      if ("missing" in result) throw new Error("Expected complete TestOps settings");

      const link = new TestOpsClient(result.params).launchUrlFor(987);

      expect(link).toBe("https://example.org/testops/launch/987");
    },
  );

  it("uses explicit ID and configured credentials without CI detection", () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", "457");
    vi.stubEnv("ALLURE_TOKEN", "stale");
    vi.stubEnv("ALLURE_ENDPOINT", "https://other.example");
    vi.stubEnv("ALLURE_PROJECT_ID", "43");

    const result = resolveStopRunTarget(config, "456");

    expect(detect).not.toHaveBeenCalled();
    expect(result).toEqual({
      target: { jobRunId: 456 },
      params: { baseUrl: config.endpoint, accessToken: "token", projectId: "42" },
    });
  });

  it("resolves environment credentials and run outside CI", () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", "457");
    vi.stubEnv("ALLURE_TOKEN", "token");
    vi.stubEnv("ALLURE_ENDPOINT", config.endpoint);
    vi.stubEnv("ALLURE_PROJECT_ID", "42");

    const result = resolveStopRunTarget(undefined);

    expect(detect).not.toHaveBeenCalled();
    expect(result).toEqual({
      target: { jobRunId: 457 },
      params: { baseUrl: config.endpoint, accessToken: "token", projectId: "42" },
    });
  });

  it.each(["", " ", "0", "1.5", "1e2", "9007199254740992"])("rejects %j without falling back", (id) => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", "457");

    const resolve = () => resolveStopRunTarget(config, id);

    expect(resolve).toThrow(/job run id/i);
  });

  it("does not replace a blank environment ID with pipeline identity", () => {
    vi.stubEnv("ALLURE_JOB_RUN_ID", "");

    const resolve = () => resolveStopRunTarget(config);

    expect(resolve).toThrow(/job run id/i);
  });

  it.each([{ endpoint: "https://user:secret@example.org" }, { projectId: "0" }, { projectId: "1.5" }])(
    "rejects invalid credentials %j",
    (change) => {
      const resolve = () => resolveStopRunTarget({ ...config, ...change }, "456");

      expect(resolve).toThrow(/endpoint|token|project/i);
    },
  );

  it("reports all missing settings before attempting CI detection", () => {
    const result = resolveStopRunTarget({ endpoint: " " });

    expect(detect).not.toHaveBeenCalled();
    expect(result).toEqual({ missing: ["access token", "endpoint", "project ID"] });
  });

  it.each([undefined, false])("selects pipeline not shard with sharing %s", (shareLaunchPerPipeline) => {
    const options = { ...config, enabled: false, shareLaunchPerPipeline };

    const result = resolveStopRunTarget(options);

    expect(result).toMatchObject({ target: { jobUid: "pipeline", jobRunUid: "run" } });
  });

  it("applies encoded UID overrides before resolving identity", () => {
    const encoded = Buffer.from(JSON.stringify({ ALLURE_JOB_UID: " custom ", ALLURE_JOB_RUN_UID: " 0007 " })).toString(
      "base64",
    );
    vi.stubEnv("ALLURE_CI_ENV", encoded);

    const result = resolveStopRunTarget(config);

    expect(result).toMatchObject({ target: { jobUid: "custom", jobRunUid: "0007" } });
  });

  it.each([
    { type: CiType.Local },
    { detected: false },
    { pipelineIdentity: { uid: "scope" } },
    { pipelineIdentity: { uid: "_", runUid: "run" } },
  ])("rejects absent pipeline identity %j", (change) => {
    vi.mocked(detect).mockReturnValue({ ...ci, ...change });

    const resolve = () => resolveStopRunTarget(config);

    expect(resolve).toThrow("No job run ID provided and no CI pipeline identity detected");
  });
});
