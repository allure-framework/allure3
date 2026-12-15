import type { AllureQualityGateResult, CiDescriptor } from "@allurereport/core-api";
import { TestResult } from "@allurereport/core-api";
import type { PluginState } from "@allurereport/plugin-api";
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

const context = {
  allureVersion: "3.0.0",
  reportUuid: "test-uuid",
  reportName: "Test Report",
  output: "/tmp/out",
  categories: [],
  publish: true,
  id: "test",
  reportFiles: [] as any,
  state: {} as PluginState,
};

describe("Quality Gate upload", () => {
  const options = {
    accessToken: "test",
    endpoint: "http://example.com",
    projectId: "12345",
    launchName: "Test Launch",
    launchTags: [],
  };

  test("skips initialization when both uploads are disabled", async () => {
    const { startUploadRequest, createLaunchRequest } = mockRequests();
    const plugin = new TestOpsPlugin({ ...options, uploadTestResults: false, uploadQualityGateResults: false });
    const store = mockAllureStore();

    await plugin.start(context, store);

    expect(plugin.enabled).toBe(false);
    expect(startUploadRequest).not.toHaveBeenCalled();
    expect(createLaunchRequest).not.toHaveBeenCalled();
  });

  test("uploads only gates when test uploads are disabled", async () => {
    const requests = mockRequests();
    const plugin = new TestOpsPlugin({ ...options, uploadTestResults: false });
    const store = mockAllureStore();
    store.allTestResults.mockResolvedValue([{ id: "tr-1", status: "passed", steps: [] } as unknown as TestResult]);
    store.allGlobalErrors.mockResolvedValue([{ message: "global error" }]);
    store.allGlobalAttachments.mockResolvedValue([
      { id: "attachment", name: "log", originalFileName: "log.txt", ext: "txt", missed: false, used: false },
    ]);
    store.qualityGateResults.mockResolvedValue([{ key: "coverage", status: "failed" } as AllureQualityGateResult]);

    await plugin.start(context, store);
    await plugin.update(context, store);
    await plugin.done(context, store);

    expect(store.allTestResults).toHaveBeenCalled();
    expect(requests.uploadTestResultsRequest).not.toHaveBeenCalled();
    expect(store.allGlobalErrors).not.toHaveBeenCalled();
    expect(store.allGlobalAttachments).not.toHaveBeenCalled();
    expect(requests.uploadQualityGateResultsRequest).toHaveBeenCalledTimes(1);
    expect(requests.stopUploadRequest).toHaveBeenCalledTimes(1);
  });

  test("disables gate uploads independently of test result uploads", async () => {
    const { uploadQualityGateResultsRequest, uploadTestResultsRequest } = mockRequests();
    const plugin = new TestOpsPlugin({
      ...options,
      uploadQualityGateResults: false,
    });
    const store = mockAllureStore();
    store.allTestResults.mockResolvedValue([{ id: "tr-1", status: "passed", steps: [] } as unknown as TestResult]);
    store.qualityGateResults.mockResolvedValue([{ key: "coverage", status: "failed" } as AllureQualityGateResult]);

    await plugin.start(context, store);
    expect(store.allTestResults).not.toHaveBeenCalled();

    await plugin.done(context, store);

    expect(uploadTestResultsRequest).toHaveBeenCalled();
    expect(store.qualityGateResults).not.toHaveBeenCalled();
    expect(uploadQualityGateResultsRequest).not.toHaveBeenCalled();
  });

  test("should upload only failed and unique quality gate results", async () => {
    const { uploadQualityGateResultsRequest } = mockRequests();
    const plugin = new TestOpsPlugin(options);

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

    await plugin.start(context, store);
    expect(store.qualityGateResults).not.toHaveBeenCalled();

    await plugin.done(context, store);

    expect(uploadQualityGateResultsRequest).toHaveBeenCalledTimes(1);
    expect(uploadQualityGateResultsRequest).toHaveBeenCalledWith(
      "/api/launch/quality-gate/bulk",
      {
        launchId: 100500,
        items: [
          {
            name: "coverage",
            message: "Coverage below threshold (duplicate)",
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
    const plugin = new TestOpsPlugin(options);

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

    await plugin.start(context, store);
    await plugin.done(context, store);

    expect(uploadQualityGateResultsRequest).not.toHaveBeenCalled();
  });

  test("retries quality gate upload once after a transient failure", async () => {
    const { uploadQualityGateResultsRequest } = mockRequests();

    uploadQualityGateResultsRequest.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 503, data: {} },
    });

    const plugin = new TestOpsPlugin(options);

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

    await plugin.start(context, store);
    await plugin.done(context, store);

    expect(uploadQualityGateResultsRequest).toHaveBeenCalledTimes(2);
  });
});
