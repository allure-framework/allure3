import { env } from "node:process";

/* eslint max-lines: off */
import { detect } from "@allurereport/ci";
import { setGlobalLogLevel } from "@allurereport/cli-commons";
import type { AttachmentLink, CategoryDefinition, CiDescriptor, TestResult } from "@allurereport/core-api";
import type { AllureStore, PluginContext } from "@allurereport/plugin-api";
import type { TestOpsClient } from "@allurereport/service/testops";
import { epic, feature, label, story } from "allure-js-commons";
import type { Mock } from "vite-plus/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Logger } from "../../src/testops/logger.js";
import type { TestOpsPluginOptions } from "../../src/testops/model.js";
import { TestOpsPlugin } from "../../src/testops/plugin.js";
import { resolvePluginOptions } from "../../src/testops/utils/options.js";
import { AllureStoreMock, TestOpsClientMock } from "./utils.js";

vi.mock("@allurereport/ci", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@allurereport/ci")>();

  return {
    ...actual,
    detect: vi.fn(),
  };
});

vi.mock("@allurereport/git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@allurereport/git")>();

  return {
    ...actual,
    collectGitFacts: vi.fn(() => undefined),
    isGitAvailable: vi.fn(() => true),
  };
});

vi.mock("@allurereport/service/testops", async (importOriginal) => {
  const utils = await import("./utils.js");

  return {
    ...(await importOriginal()),
    TestOpsClient: utils.TestOpsClientMock,
  };
});

vi.mock("../../src/testops/utils/options.js", async (importOriginal) => {
  return {
    ...(await importOriginal()),
    resolvePluginOptions: vi.fn(),
  };
});

const fixtures = {
  accessToken: "test",
  endpoint: "http://example.com",
  projectId: "12345",
  attachmentContent: {
    asBuffer: async () => Buffer.from("test"),
  },
  testResults: [
    {
      id: "0-0-0-0",
      name: "Test 0",
      steps: [
        {
          name: "step without attachments",
        },
      ],
    },
    {
      id: "0-0-0-1",
      name: "Test 1",
      steps: [
        {
          name: "step with attachments",
          type: "attachment",
          link: {
            id: "0-0-1-0",
            originalFileName: "attachment.txt",
            contentType: "text/plain",
          },
        },
      ],
    },
  ] as TestResult[],
  attachments: [
    {
      id: "0-0-1-0",
      originalFileName: "attachment.txt",
      contentType: "text/plain",
    },
  ] as AttachmentLink[],
  launchTags: ["tag1", "tag2", "tag3"],
  launchUrl: "http://allurereport.org/launch/123",
  pluginSummary: {
    name: "Allure Report",
    remoteHref: "http://allurereport.org/launch/123",
    stats: { total: 2, passed: 1, failed: 1 },
    status: "failed",
    duration: 2000,
    createdAt: 1000,
    plugin: "TestOps",
    newTests: [],
    flakyTests: [],
    retryTests: [],
    meta: { reportUuid: "test-uuid" },
  },
};

const uploadOptions = {
  accessToken: fixtures.accessToken,
  endpoint: fixtures.endpoint,
  projectId: fixtures.projectId,
  launchName: "Allure Report",
  launchTags: fixtures.launchTags,
} satisfies TestOpsPluginOptions;

function assertDefined<T>(value: T): asserts value is NonNullable<T> {
  expect(value).toBeDefined();
}

beforeEach(async () => {
  await epic("coverage");
  await feature("testops-integration");
  await story("plugin");
  await label("coverage", "testops-integration");

  vi.stubEnv("ALLURE_LOG_LEVEL", "silent");
  vi.stubEnv("ALLURE_TESTOPS_ENABLED", "true");
  vi.stubEnv("ALLURE_CI_ENV", undefined);
  vi.stubEnv("ALLURE_JOB_RUN_ID", undefined);
  vi.clearAllMocks();
  (detect as unknown as Mock).mockReturnValue({ type: "github" } as CiDescriptor);
  AllureStoreMock.prototype.allEnvironmentIdentities.mockResolvedValue([]);
  AllureStoreMock.prototype.environmentIdByTrId.mockResolvedValue(undefined);
  AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([]);
  AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("testops plugin", () => {
  let plugin: TestOpsPlugin;
  let store: AllureStore;

  describe("constructor", () => {
    it("should call resolvePluginOptions with provided options", () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      const options = {
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
      } as TestOpsPluginOptions;

      new TestOpsPlugin(options);

      expect(resolvePluginOptions).toHaveBeenCalledWith(options);
    });

    it("should not initialize client when accessToken is missing", () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: "",
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      expect(plugin).toBeInstanceOf(TestOpsPlugin);
      expect(TestOpsClientMock).not.toHaveBeenCalled();
    });

    it("should not initialize client when endpoint is missing", () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: "",
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      expect(plugin).toBeInstanceOf(TestOpsPlugin);
      expect(TestOpsClientMock).not.toHaveBeenCalled();
    });

    it("should not initialize client when projectId is missing", () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: "",
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      expect(plugin).toBeInstanceOf(TestOpsPlugin);
      expect(TestOpsClientMock).not.toHaveBeenCalled();
    });

    it("should create a new instance and initialize testops client with the resolved options", () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({ limit: 3 } as TestOpsPluginOptions);

      expect(plugin).toBeInstanceOf(TestOpsPlugin);
      expect(TestOpsClientMock).toHaveBeenCalledWith({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        limit: 3,
      });
    });
  });

  describe("upload activation", () => {
    it.each([
      { type: "github", ci: undefined, jobRunId: undefined, launchId: undefined },
      { type: "local", ci: undefined, jobRunId: "42", launchId: undefined },
      { type: "local", ci: "true", jobRunId: undefined, launchId: 42 },
    ])(
      "honors the environment opt-out with $type, job $jobRunId, launch $launchId",
      ({ type, ci, jobRunId, launchId }) => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "false");
        vi.stubEnv("ALLURE_JOB_RUN_ID", jobRunId);
        vi.stubEnv("CI", ci);
        vi.mocked(detect).mockReturnValue({ type } as CiDescriptor);
        const options = { ...uploadOptions, ...(launchId === undefined ? {} : { launchId }) };
        vi.mocked(resolvePluginOptions).mockClear().mockReturnValue(options);

        const disabled = new TestOpsPlugin(options);

        expect(disabled.enabled).toBe(false);
        expect(resolvePluginOptions).not.toHaveBeenCalled();
      },
    );
  });

  describe("start", () => {
    describe("ci mode", () => {
      it("should enable uploads on detected CI without an explicit setting", () => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", undefined);
        vi.stubEnv("CI", undefined);
        (detect as unknown as Mock).mockReturnValue({ type: "github" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        expect(plugin.enabled).toBe(true);
      });

      it("should start upload when ci is detected (non-local)", async () => {
        (detect as unknown as Mock).mockReturnValue({ type: "github" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        store = new AllureStoreMock() as unknown as AllureStore;

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        await plugin.start({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.startUpload).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.startUpload).toHaveBeenCalledWith({ type: "github" }, undefined);
      });

      it("should attach to the existing job run instead of creating a launch when ALLURE_JOB_RUN_ID is set", async () => {
        vi.stubEnv("ALLURE_JOB_RUN_ID", "491277");

        (detect as unknown as Mock).mockReturnValue({ type: "azure", jobRunUid: "1234" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        store = new AllureStoreMock() as unknown as AllureStore;

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        await plugin.start({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.createLaunch).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.startUpload).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.startUpload).toHaveBeenCalledWith(
          { type: "azure", jobRunUid: "1234" },
          491277,
        );

        vi.unstubAllEnvs();
      });
    });

    describe("outside ci mode", () => {
      beforeEach(() => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "");
        vi.stubEnv("CI", "");
      });

      it("should return false from enabled getter when ci is local", () => {
        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        expect(plugin.enabled).toBe(false);
      });

      it("should return true from enabled getter when ci is local but ALLURE_JOB_RUN_ID is set", () => {
        vi.stubEnv("ALLURE_JOB_RUN_ID", "491277");

        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        expect(plugin.enabled).toBe(true);

        vi.unstubAllEnvs();
      });

      it.each([
        { flag: "false", enabled: true },
        { flag: "true", enabled: undefined },
        { flag: "1", enabled: undefined },
      ])("enables local uploads with config $enabled and flag $flag", ({ flag, enabled }) => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", flag);
        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        vi.mocked(resolvePluginOptions).mockClear().mockReturnValue(uploadOptions);

        plugin = new TestOpsPlugin(uploadOptions, enabled === undefined ? {} : { enabled });

        expect(resolvePluginOptions).toHaveBeenCalledTimes(1);
        expect(plugin.enabled).toBe(true);
      });

      it("disables uploads when config is false even with an explicit environment opt-in on CI", () => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "true");
        vi.stubEnv("ALLURE_PROJECT_ID", "original");
        vi.stubEnv("ALLURE_CI_ENV", Buffer.from(JSON.stringify({ ALLURE_PROJECT_ID: "changed" })).toString("base64"));
        (detect as unknown as Mock).mockReturnValue({ type: "github" } as CiDescriptor);
        TestOpsClientMock.mockClear();
        vi.mocked(resolvePluginOptions).mockClear().mockReturnValue(uploadOptions);

        plugin = new TestOpsPlugin(uploadOptions, { enabled: false });

        expect(process.env.ALLURE_PROJECT_ID).toBe("original");
        expect(plugin.enabled).toBe(false);
        expect(resolvePluginOptions).not.toHaveBeenCalled();
        expect(TestOpsClientMock).not.toHaveBeenCalled();
      });

      it("should not start upload when ci is local", async () => {
        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        store = new AllureStoreMock() as unknown as AllureStore;

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        await plugin.start({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.startUpload).not.toHaveBeenCalled();
      });
    });

    beforeEach(() => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;
    });

    it("should initialize the launch without an upload session", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({ reportName: "Test Launch" } as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledWith("Allure Report", [], undefined);
      expect(TestOpsClientMock.prototype.createSession).not.toHaveBeenCalled();
    });

    it("should pass launchTags to createLaunch", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Custom Launch",
        launchTags: fixtures.launchTags,
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledWith(
        "Custom Launch",
        fixtures.launchTags,
        undefined,
      );
    });

    it("should attach to an existing launch instead of creating one when launchId is set", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        launchId: 555,
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.attachToLaunch).toHaveBeenCalledWith(555);
      expect(TestOpsClientMock.prototype.createLaunch).not.toHaveBeenCalled();
    });
  });

  describe("upload", () => {
    beforeEach(() => {
      (resolvePluginOptions as Mock).mockReturnValue(uploadOptions);
      plugin = new TestOpsPlugin(uploadOptions);
      store = new AllureStoreMock() as unknown as AllureStore;
    });

    it("should create direct-token upload session on update", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith(env, false);
    });

    it("should upload all test results from the store", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: fixtures.testResults.slice(0, 1),
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });

    it("should map linked steps attachments before upload test results", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(1, 2));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: [
            {
              ...fixtures.testResults[1],
              steps: [
                {
                  ...fixtures.testResults[1].steps[0],
                  // @ts-expect-error
                  attachment: fixtures.testResults[1].steps[0].link,
                },
              ],
            },
          ],
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });

    it("should not upload test results when store is empty", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(0);
      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(0);
    });

    it("should exclude invalid-only results before upload side effects", async () => {
      const invalidResult = { id: "invalid", name: "bad\u0000name" } as TestResult;
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        [invalidResult].filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
    });

    it("should retain valid results when mixed with invalid results", async () => {
      const invalidResult = { id: "invalid", name: "bad\u0000name" } as TestResult;
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        [fixtures.testResults[0], invalidResult].filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({ trs: [fixtures.testResults[0]] }),
      );
    });

    it("should call attachmentsResolver for each test result", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      const uploadCall = TestOpsClientMock.prototype.uploadTestResults.mock.calls[0][0];

      await uploadCall.attachmentsResolver(fixtures.testResults[0]);

      expect(AllureStoreMock.prototype.attachmentsByTrId).toHaveBeenCalledWith(fixtures.testResults[0].id);
    });

    it("should call fixturesResolver for each test result", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      const uploadCall = TestOpsClientMock.prototype.uploadTestResults.mock.calls[0][0];

      await uploadCall.fixturesResolver(fixtures.testResults[0]);

      expect(AllureStoreMock.prototype.fixturesByTrId).toHaveBeenCalledWith(fixtures.testResults[0].id);
    });

    it("should apply filter when uploading test results", async () => {
      const filter = (tr: any) => tr.id === "0-0-0-0";

      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        filter,
      });

      plugin = new TestOpsPlugin({ filter } as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: [fixtures.testResults[0]],
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });

    it("should upload global attachments when they exist", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.slice(0, 1).filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledWith({
        attachments: fixtures.attachments,
        attachmentsResolver: expect.any(Function),
        onProgress: expect.any(Function),
      });
    });

    it("should not upload global attachments when they are empty", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).not.toHaveBeenCalled();
    });

    it("should upload global errors when they exist", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith(globalErrors, expect.any(Function));
    });

    it("should not upload global errors when they are empty", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.slice(0, 1).filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).not.toHaveBeenCalled();
    });

    it("should upload global errors and attachments without test results outside real-time mode", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith(env, false);
      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith(globalErrors, expect.any(Function));
      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: fixtures.attachments }),
      );
      expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
    });

    it("should call allEnvironmentIdentities from the store during upload", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allEnvironmentIdentities.mockResolvedValue([
        { id: "chrome", name: "Chrome" },
        { id: "firefox", name: "Firefox" },
      ]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(AllureStoreMock.prototype.allEnvironmentIdentities).toHaveBeenCalled();
    });

    it("should rewrite display-facing environments to environment ids only in upload payload", async () => {
      const storeFacingResult = { ...fixtures.testResults[0], environment: "QA" } as TestResult;

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([storeFacingResult]);
      AllureStoreMock.prototype.allEnvironmentIdentities.mockResolvedValue([
        {
          id: "qa",
          name: "QA",
        },
      ]);
      AllureStoreMock.prototype.environmentIdByTrId.mockResolvedValue("qa");
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          environments: [{ id: "qa", name: "QA" }],
          trs: [expect.objectContaining({ id: storeFacingResult.id, environment: "qa" })],
        }),
      );
    });

    describe("categories", () => {
      const categoryProductErrors: CategoryDefinition = {
        id: "product-errors",
        name: "Product errors",
        matchers: [{ statuses: ["failed"] }],
        groupBy: [],
        groupByMessage: false,
        index: 0,
      };

      it("should preserve categories order from context.categories in createLaunchCategoriesBulk payload", async () => {
        const failedTr = { ...fixtures.testResults[0], status: "failed" as const };
        const brokenTr = { ...fixtures.testResults[1], status: "broken" as const };

        // Encounter order: broken first, then failed
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([brokenTr, failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        const categoryBroken: CategoryDefinition = {
          id: "test-errors",
          name: "Test errors",
          matchers: [{ statuses: ["broken"] }],
          groupBy: [],
          groupByMessage: false,
          index: 1,
        };

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          { id: 1, externalId: "product-errors" },
          { id: 2, externalId: "test-errors" },
        ]);

        const context = {
          // Config order: failed category first, then broken category
          categories: [categoryProductErrors, categoryBroken],
        } as PluginContext;

        await plugin.start(context, store);
        await plugin.update(context, store);

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).toHaveBeenCalledWith(123, [
          { externalId: "product-errors", name: "Product errors" },
          { externalId: "test-errors", name: "Test errors" },
        ]);
      });

      it("should call createLaunchCategoriesBulk and attach category from context.categories when tr matches", async () => {
        const failedTr = { ...fixtures.testResults[0], status: "failed" as const };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          { id: 1, externalId: "product-errors" },
        ]);

        const context = {
          categories: [{ ...categoryProductErrors, hide: false, expand: true }],
        } as PluginContext;

        await plugin.start(context, store);
        await plugin.update(context, store);

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).toHaveBeenCalledWith(123, [
          { externalId: "product-errors", name: "Product errors", hide: false, expand: true },
        ]);
        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
          expect.objectContaining({
            trs: [
              expect.objectContaining({
                id: failedTr.id,
                category: expect.objectContaining({
                  externalId: "product-errors",
                  name: "Product errors",
                  hide: false,
                  expand: true,
                }),
              }),
            ],
          }),
        );
      });

      it("should attach category with grouping when context.categories has groupBy", async () => {
        const categoryWithGroupBy: CategoryDefinition = {
          ...categoryProductErrors,
          id: "layer-severity",
          name: "Layer / Severity",
          groupBy: ["severity", "layer"],
          groupByMessage: true,
          groupEnvironments: true,
        };
        const failedTr = {
          ...fixtures.testResults[0],
          status: "failed" as const,
          environment: "foo",
          error: { message: "boom from testops" },
          labels: [
            { name: "severity", value: "critical" },
            { name: "layer", value: "api" },
          ],
        };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          { id: 1, externalId: "layer-severity" },
        ]);

        const context = { categories: [categoryWithGroupBy] } as PluginContext;

        await plugin.start(context, store);
        await plugin.update(context, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
          expect.objectContaining({
            trs: [
              expect.objectContaining({
                category: expect.objectContaining({
                  externalId: "layer-severity",
                  name: "Layer / Severity",
                  grouping: [
                    { key: "severity", value: "critical", name: "severity: critical" },
                    { key: "layer", value: "api", name: "layer: api" },
                    {
                      key: "message",
                      value: "boom from testops",
                      name: "message: boom from testops",
                    },
                    { key: "historyId", value: failedTr.id, name: failedTr.name },
                    { key: "environment", value: "foo", name: "environment: foo" },
                  ],
                }),
              }),
            ],
          }),
        );
      });

      it("should use tr.categories when present (e.g. from awesome plugin)", async () => {
        const trWithCategories = {
          ...fixtures.testResults[0],
          categories: [
            {
              id: "product-errors",
              name: "Product errors",
              grouping: [{ key: "owner", value: "alice", name: "owner: alice" }],
              hide: false,
              expand: true,
            },
          ],
        };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([trWithCategories]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          {
            id: 2,
            externalId: "cat-1",
          },
        ]);

        await plugin.start({} as PluginContext, store);
        await plugin.update({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).toHaveBeenCalledWith(123, [
          { externalId: "product-errors", name: "Product errors", hide: false, expand: true },
        ]);
        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
          expect.objectContaining({
            trs: [
              expect.objectContaining({
                category: expect.objectContaining({
                  externalId: "product-errors",
                  name: "Product errors",
                  grouping: [{ key: "owner", value: "alice", name: "owner: alice" }],
                  hide: false,
                  expand: true,
                }),
              }),
            ],
          }),
        );
      });

      it("should keep deep grouping payload from tr.categories as-is", async () => {
        const trWithDeepCategories = {
          ...fixtures.testResults[0],
          categories: [
            {
              id: "deep-cat",
              name: "Deep category",
              grouping: [
                { key: "severity", value: "critical", name: "severity: critical" },
                { key: "layer", value: "api", name: "layer: api" },
                { key: "message", value: "assert failed", name: "message: assert failed" },
                { key: "historyId", value: "hist-1", name: "my flaky test" },
                { key: "environment", value: "prod", name: "environment: prod" },
              ],
            },
          ],
        };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([trWithDeepCategories]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          {
            id: 2,
            externalId: "deep-cat",
          },
        ]);

        await plugin.start({} as PluginContext, store);
        await plugin.update({} as PluginContext, store);

        const uploadCall = TestOpsClientMock.prototype.uploadTestResults.mock.calls[0][0];
        expect(uploadCall.trs[0].category).toEqual({
          id: 2,
          externalId: "deep-cat",
          name: "Deep category",
          grouping: [
            { key: "severity", value: "critical", name: "severity: critical" },
            { key: "layer", value: "api", name: "layer: api" },
            { key: "message", value: "assert failed", name: "message: assert failed" },
            { key: "historyId", value: "hist-1", name: "my flaky test" },
            { key: "environment", value: "prod", name: "environment: prod" },
          ],
        });
      });

      it("should include historyId but not duplicate environment when groupBy already has environment", async () => {
        const categoryWithEnvironmentGroup: CategoryDefinition = {
          ...categoryProductErrors,
          id: "env-in-group-by",
          name: "Environment first",
          groupBy: ["environment", "severity"],
          groupByMessage: true,
          groupEnvironments: true,
        };
        const failedTr = {
          ...fixtures.testResults[0],
          status: "failed" as const,
          testCase: { externalId: "test-id" },
          parameters: [],
          sourceMetadata: {
            readerId: "test",
            metadata: {},
            legacyTestCaseHash: "361dc45aacd2d2a1961554d12a2d666b",
          },
          name: "broken test name",
          environment: "stage",
          error: { message: "boom" },
          labels: [{ name: "severity", value: "critical" }],
        };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockResolvedValue([
          { id: 1, externalId: "env-in-group-by" },
        ]);

        await plugin.start({ categories: [categoryWithEnvironmentGroup] } as PluginContext, store);
        await plugin.update({ categories: [categoryWithEnvironmentGroup] } as PluginContext, store);

        const uploadCall = TestOpsClientMock.prototype.uploadTestResults.mock.calls[0][0];
        expect(uploadCall.trs[0].category?.grouping).toEqual([
          { key: "environment", value: "stage", name: "environment: stage" },
          { key: "severity", value: "critical", name: "severity: critical" },
          { key: "message", value: "boom", name: "message: boom" },
          {
            key: "historyId",
            value: "361dc45aacd2d2a1961554d12a2d666b.d41d8cd98f00b204e9800998ecf8427e",
            name: "broken test name",
          },
        ]);
      });

      it("should not call createLaunchCategoriesBulk when no test results have categories", async () => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        await plugin.start({ categories: [categoryProductErrors] } as PluginContext, store);
        await plugin.update({ categories: [categoryProductErrors] } as PluginContext, store);

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
          expect.objectContaining({
            trs: [expect.not.objectContaining({ category: expect.anything() })],
          }),
        );
      });

      it("should continue upload when createLaunchCategoriesBulk fails", async () => {
        const failedTr = { ...fixtures.testResults[0], status: "failed" as const };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockRejectedValue(new Error("Network error"));

        await plugin.start({ categories: [categoryProductErrors] } as PluginContext, store);
        await plugin.update({ categories: [categoryProductErrors] } as PluginContext, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(1);
      });
    });

    describe("reopenClosedLaunch", () => {
      const closedLaunchError = {
        isAxiosError: true,
        response: { status: 423, data: { message: "Launch is closed" } },
      };

      it("reopens the launch and retries when the option is enabled", async () => {
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: [],
          reopenClosedLaunch: true,
        });
        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
        TestOpsClientMock.prototype.uploadTestResults.mockRejectedValueOnce(closedLaunchError);

        await plugin.start({ reportName: "Test Launch" } as PluginContext, store);
        await plugin.update({ reportName: "Test Launch" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.reopenLaunch).toHaveBeenCalledWith(TestOpsClientMock.prototype.launchId);
        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(2);
      });

      it("does not reopen the launch when the option is disabled (default)", async () => {
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: [],
        });
        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
        TestOpsClientMock.prototype.uploadTestResults.mockRejectedValueOnce(closedLaunchError);

        await plugin.start({ reportName: "Test Launch" } as PluginContext, store);
        await plugin.update({ reportName: "Test Launch" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.reopenLaunch).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("when client is not initialized", () => {
    it("should return early from start when client is not initialized", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: "",
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.createSession).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
    });

    it("should return early from update when client is not initialized", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: "",
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
    });

    it("should return early from done when client is not initialized", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: "",
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    beforeEach(() => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;
    });

    it("should create new session", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith(env, false);
    });

    it("should upload test results", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: fixtures.testResults.slice(0, 1),
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });

    it("should not re-upload test results that were already uploaded", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.slice(0, 1).filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      vi.clearAllMocks();

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(0);
      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(0);
    });

    it("should upload only new test results on subsequent calls", async () => {
      const firstResult = fixtures.testResults.slice(0, 1);
      const allResults = fixtures.testResults;

      AllureStoreMock.prototype.allTestResults.mockResolvedValueOnce(firstResult);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: expect.arrayContaining([expect.objectContaining({ id: firstResult[0].id })]),
        }),
      );

      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(allResults);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: expect.arrayContaining([expect.objectContaining({ id: allResults[1].id })]),
        }),
      );
    });

    it("should announce newly found test results before uploading them", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      const verboseSpy = vi.spyOn(Logger.prototype, "verbose").mockImplementation(() => {});

      try {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        await plugin.update({} as PluginContext, store);

        expect(
          verboseSpy.mock.calls.some(([message]) => {
            const announcement = String(message);

            return (
              announcement.includes("Found") &&
              announcement.includes("2") &&
              announcement.includes("new test results") &&
              announcement.includes("uploading")
            );
          }),
        ).toBe(true);
      } finally {
        verboseSpy.mockRestore();
      }
    });

    it("should force the info log level in real-time mode unless a global log level is set", async () => {
      const setLogLevelSpy = vi.spyOn(Logger.prototype, "setLogLevel");

      try {
        await plugin.start({ realTime: true } as PluginContext, store);
        expect(setLogLevelSpy).toHaveBeenCalledWith("info");

        setLogLevelSpy.mockClear();
        setGlobalLogLevel("error");
        const pluginWithGlobalLogLevel = new TestOpsPlugin(plugin.options);
        await pluginWithGlobalLogLevel.start({ realTime: true } as PluginContext, store);
        expect(setLogLevelSpy).not.toHaveBeenCalled();
      } finally {
        setGlobalLogLevel(undefined);
        setLogLevelSpy.mockRestore();
      }
    });

    it("should defer global errors and attachments until done in real-time mode", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({ realTime: true } as PluginContext, store);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults);

      await plugin.update({ realTime: true } as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).not.toHaveBeenCalled();

      await plugin.done({ realTime: true } as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith(globalErrors, expect.any(Function));
      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: fixtures.attachments }),
      );
    });

    it("should not re-upload the same global attachment on subsequent update calls", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).not.toHaveBeenCalled();
    });

    it("should upload a newly added global attachment without re-uploading the earlier one", async () => {
      const secondAttachment: AttachmentLink = {
        id: "0-0-1-1",
        originalFileName: "second.txt",
        contentType: "text/plain",
      } as AttachmentLink;

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue([...fixtures.attachments, secondAttachment]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: [secondAttachment] }),
      );
    });

    it("should retry a global attachment on a later update after upload failure", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
      TestOpsClientMock.prototype.uploadGlobalAttachments.mockRejectedValueOnce(new Error("upload failed"));

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalAttachments).toHaveBeenCalledTimes(2);
    });

    it("should not re-upload the same global errors on subsequent update calls", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).not.toHaveBeenCalled();
    });

    it("should upload all pending global errors, not just the last one", async () => {
      const firstError = { message: "First error" };
      const lastError = { message: "Last error" };

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([firstError, lastError]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith(
        [firstError, lastError],
        expect.any(Function),
      );
    });

    it("should upload only newly added global errors on subsequent update calls", async () => {
      const firstError = { message: "First error" };
      const secondError = { message: "Second error" };

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([firstError]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([firstError, secondError]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith([secondError], expect.any(Function));
    });

    it("should not drop or duplicate errors when several arrive across multiple update cycles", async () => {
      const errorA = { message: "Error A" };
      const errorB = { message: "Error B" };
      const errorC = { message: "Error C" };
      const errorD = { message: "Error D" };

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([errorA]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith([errorA], expect.any(Function));

      // two new errors land before the next update — neither should be dropped
      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([errorA, errorB, errorC]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith(
        [errorB, errorC],
        expect.any(Function),
      );

      // another update with no new errors — nothing already uploaded should repeat
      vi.clearAllMocks();

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).not.toHaveBeenCalled();

      // one more new error on top of the earlier three
      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 3));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([errorA, errorB, errorC, errorD]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledWith([errorD], expect.any(Function));
    });

    it("should retry global errors on a later update after upload failure", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
      TestOpsClientMock.prototype.uploadGlobalErrors.mockRejectedValueOnce(new Error("upload failed"));

      await plugin.start({} as PluginContext, store);
      await plugin.update({} as PluginContext, store);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadGlobalErrors).toHaveBeenCalledTimes(2);
    });

    it("should not call createLaunch on update", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledTimes(0);
    });

    it("should apply filter when uploading test results", async () => {
      const filter = (tr: any) => tr.id === "0-0-0-1";

      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        filter,
      });

      plugin = new TestOpsPlugin({ filter } as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: [
            {
              ...fixtures.testResults[1],
              steps: [
                {
                  ...fixtures.testResults[1].steps[0],
                  // @ts-expect-error
                  attachment: fixtures.testResults[1].steps[0].link,
                },
              ],
            },
          ],
        }),
      );
    });
  });

  describe("done", () => {
    describe("ci mode", () => {
      it("should stop upload when ci is detected (non-local)", async () => {
        (detect as unknown as Mock).mockReturnValue({ type: "github" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        store = new AllureStoreMock() as unknown as AllureStore;
        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.start({} as PluginContext, store);
        vi.clearAllMocks();
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.done({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.stopUpload).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.stopUpload).toHaveBeenCalledWith({ type: "github" }, "unknown");
      });
    });

    describe("outside ci mode", () => {
      beforeEach(() => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "");
        vi.stubEnv("CI", "");
      });

      it("should not stop upload when ci is local", async () => {
        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        (resolvePluginOptions as Mock).mockReturnValue({
          accessToken: fixtures.accessToken,
          endpoint: fixtures.endpoint,
          projectId: fixtures.projectId,
          launchName: "Allure Report",
          launchTags: fixtures.launchTags,
        });

        store = new AllureStoreMock() as unknown as AllureStore;
        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        await plugin.done({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.stopUpload).not.toHaveBeenCalled();
      });
    });

    beforeEach(() => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;
    });

    it("should create new session", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith(env, false);
    });

    it("should upload test results", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: fixtures.testResults.slice(0, 1),
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });

    it("should not call createLaunch on done", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledTimes(0);
    });

    describe("finalization queue (long TestOps downtime)", () => {
      const serviceDownError = {
        isAxiosError: true,
        response: { status: 503, data: {} },
      };

      it("recovers a test results batch that exhausted the hot-retry budget by retrying it at finalization", async () => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.start({} as PluginContext, store);
        vi.clearAllMocks();

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.uploadTestResults
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockResolvedValueOnce([{ id: fixtures.testResults[0].id }]);

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(5);
      }, 15_000);

      it("does not resend a chunk already acknowledged by TestOps when a later chunk fails and the whole call is retried", async () => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.start({} as PluginContext, store);
        vi.clearAllMocks();

        const [firstTr, secondTr] = fixtures.testResults;

        AllureStoreMock.prototype.allTestResults.mockResolvedValue([firstTr, secondTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.uploadTestResults.mockImplementationOnce(
          async (params: Parameters<TestOpsClient["uploadTestResults"]>[0]) => {
            params.onChunkUploaded?.([firstTr]);
            throw serviceDownError;
          },
        );
        TestOpsClientMock.prototype.uploadTestResults.mockResolvedValueOnce([{ id: secondTr.id }]);

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(2);

        const secondCallTrs = TestOpsClientMock.prototype.uploadTestResults.mock.calls[1][0].trs;

        expect(secondCallTrs.map((tr: { id: string }) => tr.id)).toEqual([secondTr.id]);
      });

      it("does not close the launch when the finalization upload was skipped because the session could not be created", async () => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.start({} as PluginContext, store);
        vi.clearAllMocks();

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
        TestOpsClientMock.prototype.createSession.mockRejectedValueOnce(serviceDownError);

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.closeLaunch).not.toHaveBeenCalled();
      });

      it("reports the upload as still pending when it keeps failing through finalization too", async () => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

        await plugin.start({} as PluginContext, store);
        vi.clearAllMocks();

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
        for (let attempt = 0; attempt < 8; attempt += 1) {
          TestOpsClientMock.prototype.uploadTestResults.mockRejectedValueOnce(serviceDownError);
        }

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledTimes(8);
        expect(TestOpsClientMock.prototype.stopUpload).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.closeLaunch).not.toHaveBeenCalled();
      }, 15_000);
    });

    it("should call closeLaunch when launchId is set", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      TestOpsClientMock.prototype.launchId = 123;

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.checkLaunchProgress).toHaveBeenCalledTimes(1);
      const checkLaunchProgressOrder = TestOpsClientMock.prototype.checkLaunchProgress.mock.invocationCallOrder[0];
      const closeLaunchOrder = TestOpsClientMock.prototype.closeLaunch.mock.invocationCallOrder[0];

      assertDefined(checkLaunchProgressOrder);
      assertDefined(closeLaunchOrder);

      expect(checkLaunchProgressOrder).toBeLessThan(closeLaunchOrder);
      expect(TestOpsClientMock.prototype.closeLaunch).toHaveBeenCalledWith(123);
    });

    it("should retry launch progress polling before closing", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        callback: Parameters<typeof globalThis.setTimeout>[0],
      ) => {
        if (typeof callback === "function") {
          callback();
        }

        return 0 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof globalThis.setTimeout);

      try {
        TestOpsClientMock.prototype.checkLaunchProgress.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.checkLaunchProgress).toHaveBeenCalledTimes(2);
        expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 500);
        expect(TestOpsClientMock.prototype.closeLaunch).toHaveBeenCalledTimes(1);
      } finally {
        setTimeoutSpy.mockRestore();
      }
    });

    it("should not check progress or close when autocloseLaunch is false", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        autocloseLaunch: false,
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.checkLaunchProgress).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.closeLaunch).not.toHaveBeenCalled();
    });

    it("should apply filter when uploading test results", async () => {
      const filter = (tr: any) => tr.id === "0-0-0-0";

      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        filter,
      });

      plugin = new TestOpsPlugin({ filter } as TestOpsPluginOptions);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.uploadTestResults).toHaveBeenCalledWith(
        expect.objectContaining({
          trs: [fixtures.testResults[0]],
          environments: [],
          onProgress: expect.any(Function),
          attachmentsResolver: expect.any(Function),
          fixturesResolver: expect.any(Function),
        }),
      );
    });
  });

  describe("info", () => {
    beforeEach(() => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      store = new AllureStoreMock() as unknown as AllureStore;
    });

    it("should return undefined when client is not initialized", async () => {
      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: "",
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
      });

      plugin = new TestOpsPlugin({} as TestOpsPluginOptions);
      const result = await plugin.info({} as PluginContext, store);

      expect(result).toBeUndefined();
    });

    it("should return undefined when launchUrl is not available", async () => {
      TestOpsClientMock.prototype.launchUrl = undefined;

      const result = await plugin.info({} as PluginContext, store);

      expect(result).toBeUndefined();
    });

    it("should return plugin summary with correct remoteHref", async () => {
      TestOpsClientMock.prototype.launchUrl = fixtures.launchUrl;
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults);
      AllureStoreMock.prototype.allNewTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.testsStatistic.mockResolvedValue({
        total: 2,
        passed: 1,
        failed: 1,
      });

      const result = await plugin.info({} as PluginContext, store);

      expect(result).toBeDefined();
      expect(result?.plugin).toBe("TestOps");
      expect(result?.remoteHref).toBe(fixtures.launchUrl);
    });

    it("should apply filter when provided in options", async () => {
      const filter = (tr: any) => tr.id === "0-0-0-0";

      (resolvePluginOptions as Mock).mockReturnValue({
        accessToken: fixtures.accessToken,
        endpoint: fixtures.endpoint,
        projectId: fixtures.projectId,
        launchName: "Allure Report",
        launchTags: [],
        filter,
      });

      plugin = new TestOpsPlugin({ filter } as TestOpsPluginOptions);

      TestOpsClientMock.prototype.launchUrl = fixtures.launchUrl;
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults);
      AllureStoreMock.prototype.allNewTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.testsStatistic.mockResolvedValue({
        total: 1,
        passed: 1,
        failed: 0,
      });

      await plugin.info({} as PluginContext, store);

      expect(AllureStoreMock.prototype.testsStatistic).toHaveBeenCalledWith(filter);
    });
  });
});
