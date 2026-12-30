import type { AllureQualityGateResult, CiDescriptor } from "@allurereport/core-api";
import { TestResult } from "@allurereport/core-api";
import type { AllureStore, PluginContext, PluginState } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";

import { TestOpsPlugin } from "../../../src/testops/plugin.js";
import { handleBeforeEach, mockAllureStore, mockRequests } from "./helpers.js";

vi.mock("@allurereport/ci", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@allurereport/ci")>();

  return {
    ...actual,
    detect: vi.fn(() => ({ type: "github" }) as CiDescriptor),
  };
});

beforeEach(async () => {
  await epic("coverage");
  await feature("quality-gates");
  await story("quality-gate");
  await label("coverage", "quality-gates");
  handleBeforeEach();
});

describe("Quality Gate upload", () => {
  test.each([false, true])(
    "returns before reading gates without eligible tests (global error: %s)",
    async (hasGlobalError) => {
      const { createSessionRequest, uploadGlobalErrorsRequest, uploadQualityGateResultsRequest } = mockRequests();
      const plugin = new TestOpsPlugin({
        accessToken: "test",
        endpoint: "http://example.com",
        projectId: "12345",
        launchName: "Test Launch",
      });
      const store = mockAllureStore();
      store.allGlobalErrors.mockResolvedValue(hasGlobalError ? [{ message: "global error" }] : []);
      store.qualityGateResults.mockResolvedValue([{ key: "coverage", status: "failed", source: { type: "rule" } }]);

      await plugin.start({} as PluginContext, store as unknown as AllureStore);

      expect(createSessionRequest).toHaveBeenCalledTimes(hasGlobalError ? 1 : 0);
      expect(uploadGlobalErrorsRequest).toHaveBeenCalledTimes(hasGlobalError ? 1 : 0);
      expect(store.qualityGateResults).not.toHaveBeenCalled();
      expect(uploadQualityGateResultsRequest).not.toHaveBeenCalled();
    },
  );

  test("should upload only failed and unique quality gate results", async () => {
    const { uploadQualityGateResultsRequest } = mockRequests();
    const plugin = new TestOpsPlugin({
      accessToken: "test",
      endpoint: "http://example.com",
      projectId: "12345",
      launchName: "Test Launch",
      launchTags: [],
      autocloseLaunch: true,
      filter: () => true,
    });

    const store = mockAllureStore();

    store.allTestResults.mockResolvedValue([
      {
        id: "tr-1",
        name: "Sample test",
        fullName: "suite Sample test",
        status: "failed",
        stage: "finished",
        start: 1,
        stop: 2,
        steps: [],
      } as unknown as TestResult,
    ]);

    store.allGlobalAttachments.mockResolvedValue([]);
    store.allGlobalErrors.mockResolvedValue([]);
    store.allEnvironmentIdentities.mockResolvedValue([]);
    store.environmentIdByTrId.mockResolvedValue(undefined);
    store.attachmentsByTrId.mockResolvedValue([]);
    store.fixturesByTrId.mockResolvedValue([]);
    store.qualityGateResults.mockResolvedValue([
      {
        key: "coverage",
        status: "failed",
        source: { type: "rule" },
        environment: "Chrome",
        details: { message: "Coverage below threshold" },
      } as AllureQualityGateResult,
      {
        key: "coverage",
        status: "failed",
        source: { type: "rule" },
        environment: "Chrome",
        details: { message: "Coverage below threshold (duplicate)" },
      } as AllureQualityGateResult,
      {
        key: "critical-tests",
        status: "failed",
        source: { type: "rule" },
        details: { message: "Critical tests failed" },
      } as AllureQualityGateResult,
      {
        key: "flake-rate",
        status: "passed",
        source: { type: "rule" },
        details: { message: "Flake rate is acceptable" },
      } as AllureQualityGateResult,
    ]);

    await plugin.start(
      {
        allureVersion: "3.0.0",
        reportUuid: "test-uuid",
        reportName: "Test Report",
        output: "/tmp/out",
        categories: [],
        publish: true,
        id: "test",
        reportFiles: [] as any,
        state: {} as PluginState,
      },
      store as unknown as AllureStore,
    );

    expect(uploadQualityGateResultsRequest).toHaveBeenCalledTimes(1);
    expect(uploadQualityGateResultsRequest).toHaveBeenCalledWith(
      "/api/launch/quality-gate/bulk",
      {
        launchId: 100500,
        items: [
          {
            name: "coverage",
            message: "Coverage below threshold",
          },
          {
            name: "critical-tests",
            message: "Critical tests failed",
          },
        ],
      },
      expect.any(Object),
    );
  });

  test("should not upload quality gate when there are no failed results", async () => {
    const { uploadQualityGateResultsRequest } = mockRequests();
    const plugin = new TestOpsPlugin({
      accessToken: "test",
      endpoint: "http://example.com",
      projectId: "12345",
      launchName: "Test Launch",
      launchTags: [],
      autocloseLaunch: true,
      filter: () => true,
    });

    const store = mockAllureStore();

    store.allTestResults.mockResolvedValue([
      {
        id: "tr-1",
        name: "Sample test",
        fullName: "suite Sample test",
        status: "passed",
        stage: "finished",
        start: 1,
        stop: 2,
        steps: [],
      } as unknown as TestResult,
    ]);
    store.qualityGateResults.mockResolvedValue([
      {
        key: "coverage",
        status: "passed",
        source: { type: "rule" },
        details: { message: "Coverage is OK" },
      } as AllureQualityGateResult,
    ]);

    await plugin.start(
      {
        allureVersion: "3.0.0",
        reportUuid: "test-uuid",
        reportName: "Test Report",
        output: "/tmp/out",
        categories: [],
        publish: true,
        id: "test",
        reportFiles: [] as any,
        state: {} as PluginState,
      },
      store as unknown as AllureStore,
    );

    expect(uploadQualityGateResultsRequest).not.toHaveBeenCalled();
  });

  test("retries quality gate upload once after a transient failure", async () => {
    const { uploadQualityGateResultsRequest } = mockRequests();

    uploadQualityGateResultsRequest.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 503, data: {} },
    });

    const plugin = new TestOpsPlugin({
      accessToken: "test",
      endpoint: "http://example.com",
      projectId: "12345",
      launchName: "Test Launch",
      launchTags: [],
      autocloseLaunch: true,
      filter: () => true,
    });

    const store = mockAllureStore();

    store.allTestResults.mockResolvedValue([
      {
        id: "tr-1",
        name: "Sample test",
        fullName: "suite Sample test",
        status: "passed",
        stage: "finished",
        start: 1,
        stop: 2,
        steps: [],
      } as unknown as TestResult,
    ]);
    store.qualityGateResults.mockResolvedValue([
      {
        key: "coverage",
        status: "failed",
        source: { type: "rule" },
        details: { message: "Coverage below threshold" },
      } as AllureQualityGateResult,
    ]);

    await plugin.start(
      {
        allureVersion: "3.0.0",
        reportUuid: "test-uuid",
        reportName: "Test Report",
        output: "/tmp/out",
        categories: [],
        publish: true,
        id: "test",
        reportFiles: [] as any,
        state: {} as PluginState,
      },
      store as unknown as AllureStore,
    );

    expect(uploadQualityGateResultsRequest).toHaveBeenCalledTimes(2);
  });
});
