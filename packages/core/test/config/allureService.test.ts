import type { Config } from "@allurereport/plugin-api";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveConfig } from "../../src/config.js";

const resolve = (allureService: Config["allureService"]) => resolveConfig({ allureService }, { plugins: {} });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Allure Service configuration", () => {
  it("resolves an environment expression and preserves service settings", async () => {
    vi.stubEnv("REPORT_TOKEN", "token-from-env");

    const config = await resolve({
      accessToken: "${{ env.REPORT_TOKEN }}",
      private: true,
      uploadConcurrency: 2,
      uploadMaxAttempts: 3,
    });

    expect(config.allureService).toEqual({
      accessToken: "token-from-env",
      private: true,
      uploadConcurrency: 2,
      uploadMaxAttempts: 3,
      uploadMaxSimultaneousFailures: undefined,
    });
  });

  it("reports a missing environment key during token evaluation at the service path", async () => {
    vi.stubEnv("ALLURE_MISSING_SERVICE_TOKEN", undefined);

    const resolution = resolve({ accessToken: "${{ env.ALLURE_MISSING_SERVICE_TOKEN }}" });

    await expect(resolution).rejects.toThrow(/allureService\.accessToken.*No such key.*ALLURE_MISSING_SERVICE_TOKEN/);
  });

  it.each(["literal-token", "", undefined])("preserves literal access token %j", async (accessToken) => {
    const config = await resolve({ accessToken });

    expect(config.allureService).toMatchObject({
      accessToken,
      uploadMaxAttempts: undefined,
      uploadMaxSimultaneousFailures: undefined,
    });
  });

  it.each(["${{ unknown }}", "${{ true }}"])("reports invalid token expression %s at its path", async (accessToken) => {
    const resolution = resolve({ accessToken });

    await expect(resolution).rejects.toThrow("allureService.accessToken");
  });

  it.each([
    { live: true, interval: 5_000 },
    { live: {}, interval: 5_000 },
    { live: { interval: 10_000 }, interval: 10_000 },
    { live: { interval: 10 }, interval: 5_000 },
    { live: { interval: Number.MAX_SAFE_INTEGER }, interval: 2_147_483_647 },
  ])("resolves live publishing $live to the interval $interval", async ({ live, interval }) => {
    const config = await resolve({ accessToken: "literal-token", live });

    expect(config.allureService?.live).toEqual({ interval });
  });

  it.each([false, undefined, null, "false", "${{ env.LIVE }}"])("keeps live publishing off for %j", async (live) => {
    const config = await resolve({ accessToken: "literal-token", live: live as boolean | undefined });

    expect(config.allureService).not.toHaveProperty("live");
  });
});
