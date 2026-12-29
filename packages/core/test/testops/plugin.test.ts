import { env } from "node:process";
import { Readable } from "node:stream";

/* eslint max-lines: off */
import { detect } from "@allurereport/ci";
import { setGlobalLogLevel } from "@allurereport/cli-commons";
import { CiType } from "@allurereport/core-api";
import type { AttachmentLink, CategoryDefinition, CiDescriptor, TestResult } from "@allurereport/core-api";
import type { AllureStore, PluginContext } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import type { Mock } from "vite-plus/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Logger } from "../../src/testops/logger.js";
import type { TestOpsPluginOptions } from "../../src/testops/model.js";
import { TestOpsPlugin } from "../../src/testops/plugin.js";
import { resolvePluginOptions } from "../../src/testops/utils/options.js";
import { resolveWorkflowWorker } from "../../src/testops/utils/workflow.js";
import { AllureStoreMock, TestOpsClientMock, workerBinding } from "./utils.js";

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
    readContent: async (read: (stream: Readable) => Promise<Readable>) => read(Readable.from([Buffer.from("test")])),
    getContentLength: () => 4,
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

const expectedGlobalFile = (originalFileName: string) => ({
  originalFileName,
  contentType: "text/plain",
  content: expect.any(Readable),
  contentLength: 4,
});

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

  beforeEach(() => {
    store = new AllureStoreMock() as unknown as AllureStore;
    AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
  });

  describe("pipeline launch sharing", () => {
    const client = TestOpsClientMock.prototype;
    const context = {} as PluginContext;
    const ci = {
      type: CiType.Github,
      detected: true,
      jobUid: "job",
      jobRunUid: "job-run",
      jobRunName: "build",
      jobRunUrl: "https://example.com/job",
      commitSha: "a".repeat(40),
      pipelineIdentity: { uid: "github:scope", runUid: "0007" },
    } as CiDescriptor;
    const options = { ...uploadOptions, projectId: "42", shareLaunchPerPipeline: true };
    const closedLaunch = { id: 987, projectId: 42, closed: true };

    describe("read-only summary", () => {
      beforeEach(() => {
        plugin = new TestOpsPlugin(options, { upload: false });
        AllureStoreMock.prototype.allNewTestResults.mockResolvedValue([]);
      });

      it("links local results to the worker binding without starting an upload", async () => {
        vi.stubEnv("ALLURE_JOB_UID", "custom");
        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults);

        await plugin.start(context, store);
        await plugin.update(context, store);
        await plugin.done(context, store);
        const summary = await plugin.info(context, store);

        expect(client.getJobRunByUid).toHaveBeenCalledExactlyOnceWith({ jobUid: "custom", jobRunUid: "0007" });
        expect(client.launchUrlFor).toHaveBeenCalledWith(workerBinding.launchId);
        expect(client.registerJobRun).not.toHaveBeenCalled();
        expect(client.createSession).not.toHaveBeenCalled();
        expect(summary).toMatchObject({ name: options.launchName, remoteHref: fixtures.launchUrl });
      });

      it("uses an explicit launch without starting a standalone upload", async () => {
        vi.stubEnv("ALLURE_LAUNCH_ID", "567");

        await plugin.start(context, store);

        expect(client.launchUrlFor).toHaveBeenCalledWith(567);
        expect(client.registerJobRun).not.toHaveBeenCalled();
      });

      it.each(["missing", "invalid", "error", "no identity", "explicit job run"])(
        "warns and omits the summary for an unresolved launch: %s",
        async (reason) => {
          if (reason === "missing") client.getJobRunByUid.mockResolvedValueOnce(undefined);
          if (reason === "invalid") client.getJobRunByUid.mockResolvedValueOnce({ ...workerBinding, projectId: 43 });
          if (reason === "error") client.getJobRunByUid.mockRejectedValueOnce(new Error("unavailable"));
          if (reason === "no identity") vi.mocked(detect).mockReturnValue({ ...ci, pipelineIdentity: undefined });
          if (reason === "explicit job run") vi.stubEnv("ALLURE_JOB_RUN_ID", "123");
          const warn = vi.spyOn(Logger.prototype, "warn");

          try {
            await plugin.start(context, store);
            const summary = await plugin.info(context, store);

            expect(warn).toHaveBeenCalledWith(expect.stringContaining("summary"));
            expect(client.createLaunch).not.toHaveBeenCalled();
            expect(client.registerJobRun).not.toHaveBeenCalled();
            expect(summary).toBeUndefined();
          } finally {
            warn.mockRestore();
          }
        },
      );
    });

    const run = async (overrides: TestOpsPluginOptions = {}) => {
      plugin = new TestOpsPlugin({ ...options, ...overrides });
      await plugin.start(context, store);
      await plugin.done(context, store);
    };

    beforeEach(async () => {
      for (const key of [
        "ALLURE_LAUNCH_ID",
        "ALLURE_JOB_UID",
        "ALLURE_JOB_RUN_UID",
        "ALLURE_JOB_RUN_NAME",
        "ALLURE_JOB_URL",
        "ALLURE_JOB_RUN_URL",
        "ALLURE_REOPEN_CLOSED_LAUNCH",
      ]) {
        vi.stubEnv(key, undefined);
      }
      const actual = await vi.importActual<typeof import("../../src/testops/utils/options.js")>(
        "../../src/testops/utils/options.js",
      );
      vi.mocked(resolvePluginOptions).mockImplementation(actual.resolvePluginOptions);
      vi.mocked(detect).mockReturnValue(ci);
    });

    afterEach(() => {
      client.getLaunch.mockReset();
    });

    it.each([
      { metadata: { pullRequestName: "Fix login", pipelineName: "Validate" }, expected: "Fix login" },
      {
        metadata: { pullRequestName: "Pull request #7", pullRequestTitle: "", pipelineName: "Validate" },
        expected: "Validate",
      },
      { metadata: { pipelineRunName: "0007" }, expected: "github run 0007" },
      { metadata: { pipelineIdentity: undefined }, expected: "github run job-run" },
    ])("names standalone launches from CI: $expected", async ({ metadata, expected }) => {
      vi.stubEnv("ALLURE_LAUNCH_NAME", undefined);
      vi.mocked(detect).mockReturnValue({ ...ci, ...metadata });

      await run({ shareLaunchPerPipeline: false, launchName: undefined });

      expect(client.createLaunch.mock.calls[0][0]).toBe(expected);
    });

    it.each([
      { launchName: undefined, envName: undefined, expected: "Fix login" },
      { launchName: undefined, envName: "Nightly", expected: "Nightly" },
      { launchName: "Release", envName: "Nightly", expected: "Release" },
    ])("names shared launches $expected", async ({ launchName, envName, expected }) => {
      vi.stubEnv("ALLURE_LAUNCH_NAME", envName);
      vi.mocked(detect).mockReturnValue({ ...ci, pullRequestName: "Pull request #7", pullRequestTitle: "Fix login" });

      await run({ launchName });

      expect(client.registerJobRun.mock.calls[0][1].launch.name).toBe(expected);
    });

    it.each([undefined, false, "true"])(
      "creates a launch per invocation unless explicitly opted in (%s)",
      async (value) => {
        vi.stubEnv("ALLURE_JOB_UID", "custom");
        vi.stubEnv("ALLURE_JOB_RUN_UID", "0007");
        client.createLaunch.mockResolvedValueOnce({ id: 987 }).mockResolvedValueOnce({ id: 988 });
        const config =
          value === undefined ? uploadOptions : { ...uploadOptions, shareLaunchPerPipeline: value as boolean };

        for (let i = 0; i < 2; i++) {
          plugin = new TestOpsPlugin(config);
          await plugin.start(context, store);
          await plugin.done(context, store);
        }

        const createdLaunchIds = client.launchUrlFor.mock.calls.map(([id]: [number]) => id);
        const registrations: { launchId: number }[] = client.registerJobRun.mock.calls.map(
          ([, registration]: [CiDescriptor, { launchId: number }]) => registration,
        );
        expect(client.createLaunch).toHaveBeenCalledTimes(2);
        expect(createdLaunchIds).toEqual([987, 988]);
        expect(registrations.map((r) => r.launchId)).toEqual([987, 988]);
        expect(client.completeJobRun).toHaveBeenCalledTimes(2);
      },
    );

    it.each([CiType.Github, CiType.Gitlab, CiType.Circle])("groups by pipeline rather than job (%s)", async (type) => {
      const scope = `${type}:scope`;
      for (const [index, runUid] of ["0007", "0007", "0008"].entries()) {
        vi.mocked(detect).mockReturnValue({
          ...ci,
          type,
          jobUid: `job-${index}`,
          jobRunUid: `step-${index}`,
          pipelineIdentity: { uid: scope, runUid },
          pipelineRunName: type === CiType.Circle ? runUid : "Validate",
        });
        await run();
      }

      const keys = client.registerJobRun.mock.calls.map(([registeredCi]: [CiDescriptor]) => [
        registeredCi.jobUid,
        registeredCi.jobRunUid,
      ]);
      expect(keys).toEqual([
        [scope, "0007"],
        [scope, "0007"],
        [scope, "0008"],
      ]);
      expect(client.registerJobRun.mock.calls[0][0].jobRunName).toBe(
        type === CiType.Circle ? "0007" : "Validate #0007",
      );
      expect(client.createLaunch).not.toHaveBeenCalled();
      expect(client.completeJobRun).not.toHaveBeenCalled();
    });

    it.each([undefined, "https://example.com/override"])(
      "uses effective overrides through late recovery (URL: %s)",
      async (overriddenUrl) => {
        const pipelineRunUrl = "https://example.com/workflow";
        vi.mocked(detect).mockReturnValue({
          ...ci,
          type: CiType.Circle,
          pipelineRunUrl,
          pipelineRunName: "wf-1",
          pipelineIdentity: { uid: "circle:scope", runUid: "wf-1" },
        });
        vi.stubEnv(
          "ALLURE_CI_ENV",
          Buffer.from(JSON.stringify({ ALLURE_JOB_UID: " custom ", ALLURE_JOB_RUN_UID: " 0007 " })).toString("base64"),
        );
        vi.stubEnv("ALLURE_JOB_RUN_NAME", " chosen ");
        vi.stubEnv("ALLURE_JOB_URL", "https://example.com/project");
        vi.stubEnv("ALLURE_JOB_RUN_URL", overriddenUrl);
        plugin = new TestOpsPlugin(options);
        await plugin.start(context, store);
        vi.stubEnv("ALLURE_JOB_RUN_UID", "changed");
        vi.stubEnv("ALLURE_JOB_UID", "changed");
        AllureStoreMock.prototype.allTestResults.mockResolvedValueOnce(fixtures.testResults.slice(0, 1));
        client.getLaunch.mockResolvedValue(closedLaunch);

        await plugin.update(context, store);

        const registeredCi = client.registerJobRun.mock.calls[0][0];
        expect(registeredCi).toMatchObject({
          jobUid: "custom",
          jobRunUid: "0007",
          jobRunName: "chosen",
          jobUrl: "https://example.com/project",
        });
        expect(registeredCi.jobRunUrl).toBe(overriddenUrl ?? pipelineRunUrl);
        expect(client.getJobRunByUid).toHaveBeenCalledWith({ jobUid: "custom", jobRunUid: "0007" });
        expect(client.reopenLaunch).toHaveBeenCalledWith(987);
      },
    );

    it("uses the effective key when the pipeline has no label", async () => {
      vi.mocked(detect).mockReturnValue({ ...ci, pipelineIdentity: { uid: "scope", runUid: "0007" } });
      vi.stubEnv("ALLURE_JOB_UID", "custom");
      await run();
      expect(client.registerJobRun.mock.calls[0][0].jobRunName).toBe("custom #0007");
    });

    it("fills only the missing CodePipeline execution UID", async () => {
      const pipelineScope = "amazon:account:region:pipeline:build";
      vi.mocked(detect).mockReturnValue({ ...ci, type: CiType.Amazon, pipelineIdentity: { uid: pipelineScope } });
      vi.stubEnv("ALLURE_JOB_RUN_UID", "0007");
      await run();
      expect(client.registerJobRun.mock.calls[0][0]).toMatchObject({ jobUid: pipelineScope, jobRunUid: "0007" });
      expect(client.createLaunch).not.toHaveBeenCalled();
    });

    it("keeps project bindings separate", async () => {
      client.registerJobRun
        .mockResolvedValueOnce(workerBinding)
        .mockResolvedValueOnce({ ...workerBinding, projectId: 43, launchId: 988, jobRunId: 457, jobId: 13 });

      await run({ projectId: "42" });
      await run({ projectId: "43" });

      const projectIds = (method: Mock) =>
        method.mock.contexts.map((instance) => Number((instance as { projectId: string }).projectId));
      const projectAndLaunchIds = projectIds(client.launchUrlFor).map((id, i) => [
        id,
        client.launchUrlFor.mock.calls[i][0],
      ]);
      expect(projectAndLaunchIds).toEqual([
        [42, 987],
        [43, 988],
      ]);
      expect(projectIds(client.getExistingJob)).toEqual([42, 43]);
      expect(projectIds(client.registerJobRun)).toEqual([42, 43]);
      expect(client.createLaunch).not.toHaveBeenCalled();
    });

    it.each([
      { config: {}, reopenEnv: undefined, expected: [true, 1] },
      { config: { autocloseLaunch: false, reopenClosedLaunch: false }, reopenEnv: "true", expected: [false, 0] },
      { config: {}, reopenEnv: "false", expected: [true, 0] },
    ])("applies worker defaults and explicit opt-outs ($expected)", async ({ config, reopenEnv, expected }) => {
      vi.stubEnv("ALLURE_REOPEN_CLOSED_LAUNCH", reopenEnv);
      AllureStoreMock.prototype.allTestResults.mockResolvedValueOnce(fixtures.testResults.slice(0, 1));
      client.getLaunch.mockResolvedValue(closedLaunch);

      await run(config);

      const registration = client.registerJobRun.mock.calls[0][1];
      expect([registration.launch.autoclose, client.reopenLaunch.mock.calls.length]).toEqual(expected);
    });

    it.each([
      { jobRunId: "456", launchId: "987", config: {}, expected: { jobRunId: 456, launchId: undefined } },
      { jobRunId: undefined, launchId: "987", config: {}, expected: { launchId: 987 } },
      { jobRunId: undefined, launchId: undefined, config: { launchId: 987 }, expected: { launchId: 987 } },
    ])("keeps explicit targets standalone ($expected)", async ({ jobRunId, launchId, config, expected }) => {
      vi.stubEnv("ALLURE_JOB_RUN_ID", jobRunId);
      vi.stubEnv("ALLURE_LAUNCH_ID", launchId);

      await run(config);

      expect(client.registerJobRun).toHaveBeenCalledWith(ci, expect.objectContaining(expected));
      expect(client.createLaunch).not.toHaveBeenCalled();
      expect(client.completeJobRun).toHaveBeenCalledOnce();
    });

    it.each([
      { type: CiType.Local, pipelineIdentity: undefined },
      { type: CiType.Circle, pipelineIdentity: undefined },
      { type: CiType.Circle, pipelineIdentity: { runUid: "0007" } },
      { type: CiType.Circle, pipelineIdentity: { uid: "scope" } },
      { type: CiType.Circle, pipelineIdentity: { uid: "  ", runUid: "0007" } },
      { type: CiType.Circle, pipelineIdentity: { uid: "scope", runUid: "_" } },
    ])(
      "keeps local or incomplete targets standalone ($type: $pipelineIdentity)",
      async ({ type, pipelineIdentity }) => {
        vi.mocked(detect).mockReturnValue({ ...ci, type, pipelineIdentity });
        if (type === CiType.Local) {
          vi.stubEnv("ALLURE_JOB_UID", "custom");
          vi.stubEnv("ALLURE_JOB_RUN_UID", "0007");
        }
        const diagnostics: string[] = [];
        const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation((message) => {
          if (typeof message === "string") diagnostics.push(message);
        });
        try {
          await run();
        } finally {
          warn.mockRestore();
        }

        expect(client.createLaunch).toHaveBeenCalledOnce();
        expect(diagnostics).toContainEqual(expect.stringContaining("pipeline identity"));
      },
    );

    it.each([undefined, "gitlab:custom"])(
      "handles a placeholder GitLab server with scope override %s",
      async (scope) => {
        for (const key of [
          "CODEBUILD_BUILD_ARN",
          "SYSTEM_DEFINITIONID",
          "BITBUCKET_PIPELINE_UUID",
          "CIRCLECI",
          "DRONE_SYSTEM_HOST",
          "GITHUB_ACTIONS",
        ]) {
          vi.stubEnv(key, undefined);
        }
        vi.stubEnv("GITLAB_CI", "true");
        vi.stubEnv("CI_SERVER_URL", "_");
        vi.stubEnv("CI_PROJECT_ID", "77");
        vi.stubEnv("CI_PIPELINE_ID", "123");
        vi.stubEnv("ALLURE_JOB_UID", scope);
        const actualCi = await vi.importActual<typeof import("@allurereport/ci")>("@allurereport/ci");
        vi.mocked(detect).mockImplementation(actualCi.detect);
        const warn = vi.spyOn(Logger.prototype, "warn");
        try {
          await run();

          expect(client.registerJobRun.mock.calls[0][0]).toMatchObject({
            type: CiType.Gitlab,
            jobUid: scope ?? "77",
            jobRunUid: "123",
          });
          expect(client.createLaunch).toHaveBeenCalledTimes(scope ? 0 : 1);
          expect(client.completeJobRun).toHaveBeenCalledTimes(scope ? 0 : 1);
          if (scope) {
            expect(client.launchUrlFor).toHaveBeenCalledWith(987);
          } else {
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("pipeline identity"));
          }
        } finally {
          warn.mockRestore();
        }
      },
    );

    it("does not snapshot unrelated CI fields for an incomplete pipeline", () => {
      const incomplete = {
        ...ci,
        pipelineIdentity: { runUid: "123" },
        get jobArtifactsUrlBase(): never {
          throw new Error("Unexpected access to job artifacts");
        },
      };

      const worker = resolveWorkflowWorker(incomplete, options);

      expect(worker).toBeUndefined();
    });

    it("binds a failed gate after its environment results", async () => {
      const events: string[] = [];
      const result = { ...fixtures.testResults[0], environment: "chrome" };
      AllureStoreMock.prototype.allTestResults.mockResolvedValueOnce([result]);
      AllureStoreMock.prototype.allEnvironmentIdentities.mockResolvedValue([{ id: "chrome", name: "Chrome" }]);
      AllureStoreMock.prototype.qualityGateResults.mockResolvedValueOnce([
        { key: "coverage", status: "failed", source: { type: "rule" }, environment: "chrome" },
      ]);
      client.createNamedEnvs.mockImplementationOnce(async () => {
        events.push("named-env");
        return [{ externalId: "chrome", id: 8 }];
      });
      client.postTestResultsChunk.mockImplementationOnce(async () => {
        events.push("results");
        return new Map([[result.id, 1]]);
      });
      client.postQualityGateResults.mockImplementationOnce(async () => {
        events.push("gates");
      });

      await run();
      await plugin.done(context, store);

      expect(events).toEqual(["named-env", "results", "gates"]);
      expect(client.postQualityGateResults).toHaveBeenCalledWith(
        987,
        [expect.objectContaining({ namedEnvId: 8 })],
        expect.any(Function),
      );
      expect(client.completeJobRun).not.toHaveBeenCalled();
    });
  });

  describe("initialization", () => {
    it("skips upload concurrency validation when explicitly disabled", () => {
      const options = { ...uploadOptions, limit: 0 };

      const disabled = new TestOpsPlugin(options, { enabled: false });

      expect(disabled.options).toBe(options);
    });

    it("rejects invalid upload concurrency during configuration", () => {
      expect(() => new TestOpsPlugin({ ...uploadOptions, limit: 0 }, { enabled: true })).toThrow(
        new RangeError("limit must be an integer from 1 to 5"),
      );
    });

    it("clears the previous launch on a disabled second start", async () => {
      vi.mocked(resolvePluginOptions).mockReturnValue(uploadOptions);
      AllureStoreMock.prototype.allNewTestResults.mockResolvedValue([]);
      plugin = new TestOpsPlugin(uploadOptions);
      const context = {} as PluginContext;
      await plugin.start(context, store);
      await plugin.done(context, store);

      const firstSummary = await plugin.info(context, store);
      vi.stubEnv("ALLURE_TESTOPS_ENABLED", "false");
      await plugin.start(context, store);
      await plugin.done(context, store);

      const secondSummary = await plugin.info(context, store);
      expect(firstSummary?.remoteHref).toBe(fixtures.launchUrl);
      expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledTimes(1);
      expect(secondSummary).toBeUndefined();
    });

    it("applies CI overrides and creates the client only at start", async () => {
      vi.stubEnv("ALLURE_PROJECT_ID", "original");
      vi.stubEnv("ALLURE_CI_ENV", Buffer.from(JSON.stringify({ ALLURE_PROJECT_ID: "changed" })).toString("base64"));
      vi.mocked(resolvePluginOptions).mockReturnValue(uploadOptions);
      const options = { ...uploadOptions, limit: 3 };

      plugin = new TestOpsPlugin(options);

      expect(env.ALLURE_PROJECT_ID).toBe("original");
      expect(detect).not.toHaveBeenCalled();
      expect(TestOpsClientMock).not.toHaveBeenCalled();

      await plugin.start({} as PluginContext, store);

      expect(env.ALLURE_PROJECT_ID).toBe("changed");
      expect(resolvePluginOptions).toHaveBeenCalledWith(options, expect.objectContaining({ type: "github" }));
      expect(TestOpsClientMock).toHaveBeenCalledWith({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
      });
    });

    it.each(["accessToken", "endpoint", "projectId"])("skips upload when %s is missing", async (key) => {
      vi.mocked(resolvePluginOptions).mockReturnValue({ ...uploadOptions, [key]: "" });
      plugin = new TestOpsPlugin(uploadOptions);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock).not.toHaveBeenCalled();
    });
  });

  describe("upload activation", () => {
    it.each([
      { type: "github", ci: undefined, jobRunId: undefined, launchId: undefined },
      { type: "local", ci: undefined, jobRunId: "42", launchId: undefined },
      { type: "local", ci: "true", jobRunId: undefined, launchId: 42 },
    ])(
      "honors the environment opt-out with $type, job $jobRunId, launch $launchId",
      async ({ type, ci, jobRunId, launchId }) => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "false");
        vi.stubEnv("ALLURE_JOB_RUN_ID", jobRunId);
        vi.stubEnv("CI", ci);
        vi.mocked(detect).mockReturnValue({ type } as CiDescriptor);
        const options = { ...uploadOptions, ...(launchId === undefined ? {} : { launchId }) };
        vi.mocked(resolvePluginOptions).mockClear().mockReturnValue(options);

        const disabled = new TestOpsPlugin(options);

        await disabled.start({} as PluginContext, store);

        expect(TestOpsClientMock).not.toHaveBeenCalled();
        expect(resolvePluginOptions).not.toHaveBeenCalled();
      },
    );
  });

  describe("start", () => {
    describe("ci mode", () => {
      it("should start upload when ci is detected (non-local)", async () => {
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

        store = new AllureStoreMock() as unknown as AllureStore;

        AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        plugin = new TestOpsPlugin({} as TestOpsPluginOptions);

        await plugin.start({ reportUuid: "test-uuid" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.registerJobRun).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.registerJobRun).toHaveBeenCalledWith({ type: "github" }, { launchId: 123 });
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
        expect(TestOpsClientMock.prototype.registerJobRun).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.registerJobRun).toHaveBeenCalledWith(
          { type: "azure", jobRunUid: "1234" },
          { jobRunId: 491277 },
        );

        vi.unstubAllEnvs();
      });
    });

    describe("outside ci mode", () => {
      beforeEach(() => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", "");
        vi.stubEnv("CI", "");
      });

      it("joins an explicit job run outside CI", async () => {
        vi.stubEnv("ALLURE_JOB_RUN_ID", "491277");
        vi.mocked(detect).mockReturnValue({ type: "local" } as CiDescriptor);
        vi.mocked(resolvePluginOptions).mockReturnValue(uploadOptions);
        plugin = new TestOpsPlugin(uploadOptions);

        await plugin.start({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.registerJobRun).toHaveBeenCalledWith(
          { type: "local" },
          { jobRunId: 491277 },
        );
      });

      it.each([
        { flag: "false", enabled: true },
        { flag: "true", enabled: undefined },
        { flag: "1", enabled: undefined },
      ])("enables local uploads with config $enabled and flag $flag", async ({ flag, enabled }) => {
        vi.stubEnv("ALLURE_TESTOPS_ENABLED", flag);
        (detect as unknown as Mock).mockReturnValue({ type: "local" } as CiDescriptor);
        vi.mocked(resolvePluginOptions).mockClear().mockReturnValue(uploadOptions);

        plugin = new TestOpsPlugin(uploadOptions, enabled === undefined ? {} : { enabled });

        await plugin.start({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledOnce();
        expect(TestOpsClientMock.prototype.registerJobRun).not.toHaveBeenCalled();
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

        expect(TestOpsClientMock.prototype.registerJobRun).not.toHaveBeenCalled();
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

    it("should create launch and session", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({ reportName: "Test Launch" } as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledWith("Allure Report", [], undefined);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith({ jobRunId: 7 }, env);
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

      expect(TestOpsClientMock.prototype.launchUrlFor).toHaveBeenCalledWith(555);
      expect(TestOpsClientMock.prototype.createLaunch).not.toHaveBeenCalled();
    });

    it("should create direct-token upload session when called from start", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith({ jobRunId: 7 }, env);
    });

    it("should upload all test results from the store", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(
        1,
        fixtures.testResults.slice(0, 1),
      );
    });

    it("should map linked steps attachments before upload test results", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(1, 2));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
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
      ]);
    });

    it("should not upload test results when store is empty", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createLaunch).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(0);
      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(0);
    });

    it("should exclude invalid-only results before upload side effects", async () => {
      const invalidResult = { id: "invalid", name: "bad\u0000name" } as TestResult;
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        [invalidResult].filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
    });

    it("should retain valid results when mixed with invalid results", async () => {
      const invalidResult = { id: "invalid", name: "bad\u0000name" } as TestResult;
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        [fixtures.testResults[0], invalidResult].filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [fixtures.testResults[0]]);
    });

    it("should call attachmentsResolver for each test result", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      for (const { id } of fixtures.testResults) {
        expect(AllureStoreMock.prototype.attachmentsByTrId).toHaveBeenCalledWith(id);
      }
      expect(TestOpsClientMock.prototype.postAttachments).toHaveBeenCalledWith(2, [
        expect.objectContaining({ contentLength: 4 }),
      ]);
    });

    it("should call fixturesResolver for each test result", async () => {
      AllureStoreMock.prototype.allTestResults.mockImplementation(async (options: any = {}) =>
        fixtures.testResults.filter(options.filter ?? (() => true)),
      );
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      for (const { id } of fixtures.testResults) {
        expect(
          AllureStoreMock.prototype.fixturesByTrId.mock.calls.filter(([trId]: [string]) => trId === id),
        ).toHaveLength(2);
      }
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

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [fixtures.testResults[0]]);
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

      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledWith(
        123,
        undefined,
        [expectedGlobalFile("attachment.txt")],
        1,
        expect.any(Function),
      );
    });

    it("should not upload global attachments when they are empty", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalAttachments).not.toHaveBeenCalled();
    });

    it("should upload global errors when they exist", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        globalErrors,
        expect.any(Function),
      );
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

      expect(TestOpsClientMock.prototype.postGlobalErrors).not.toHaveBeenCalled();
    });

    it("should upload global errors and attachments without test results outside real-time mode", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith({ jobRunId: 7 }, env);
      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        globalErrors,
        expect.any(Function),
      );
      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledWith(
        123,
        undefined,
        [expectedGlobalFile("attachment.txt")],
        1,
        expect.any(Function),
      );
      expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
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

      expect(TestOpsClientMock.prototype.createNamedEnvs).toHaveBeenCalledWith(123, [{ id: "qa", name: "QA" }]);
      expect(storeFacingResult.environment).toBe("QA");
      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
        expect.objectContaining({ id: storeFacingResult.id, environment: "qa" }),
      ]);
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

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).toHaveBeenCalledWith(123, [
          { externalId: "product-errors", name: "Product errors", hide: false, expand: true },
        ]);
        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
          expect.objectContaining({
            id: failedTr.id,
            category: expect.objectContaining({
              externalId: "product-errors",
              name: "Product errors",
              hide: false,
              expand: true,
            }),
          }),
        ]);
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

        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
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
        ]);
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

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).toHaveBeenCalledWith(123, [
          { externalId: "product-errors", name: "Product errors", hide: false, expand: true },
        ]);
        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
          expect.objectContaining({
            category: expect.objectContaining({
              externalId: "product-errors",
              name: "Product errors",
              grouping: [{ key: "owner", value: "alice", name: "owner: alice" }],
              hide: false,
              expand: true,
            }),
          }),
        ]);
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

        const uploadCall = TestOpsClientMock.prototype.postTestResultsChunk.mock.calls[0][1];
        expect(uploadCall[0].category).toEqual({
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

        const uploadCall = TestOpsClientMock.prototype.postTestResultsChunk.mock.calls[0][1];
        expect(uploadCall[0].category?.grouping).toEqual([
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

        expect(TestOpsClientMock.prototype.createLaunchCategoriesBulk).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
          expect.not.objectContaining({ category: expect.anything() }),
        ]);
      });

      it("should continue upload when createLaunchCategoriesBulk fails", async () => {
        const failedTr = { ...fixtures.testResults[0], status: "failed" as const };
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([failedTr]);
        AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

        TestOpsClientMock.prototype.createLaunchCategoriesBulk.mockRejectedValue(new Error("Network error"));

        await plugin.start({ categories: [categoryProductErrors] } as PluginContext, store);

        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(1);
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
        TestOpsClientMock.prototype.postTestResultsChunk.mockRejectedValueOnce(closedLaunchError);

        await plugin.start({ reportName: "Test Launch" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.reopenLaunch).toHaveBeenCalledWith(123);
        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(2);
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
        TestOpsClientMock.prototype.postTestResultsChunk.mockRejectedValueOnce(closedLaunchError);

        await plugin.start({ reportName: "Test Launch" } as PluginContext, store);

        expect(TestOpsClientMock.prototype.reopenLaunch).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(2);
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
      expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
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

      expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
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

      expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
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
      // nothing to upload during start(), so the test result isn't marked as already uploaded
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith({ jobRunId: 7 }, env);
    });

    it("should upload test results", async () => {
      // nothing to upload during start(), so the test result isn't marked as already uploaded
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(
        1,
        fixtures.testResults.slice(0, 1),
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

      vi.clearAllMocks();

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(0);
      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(0);
    });

    it("should upload only new test results on subsequent calls", async () => {
      const firstResult = fixtures.testResults.slice(0, 1);
      const allResults = fixtures.testResults;

      AllureStoreMock.prototype.allTestResults.mockResolvedValueOnce(firstResult);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(
        1,
        expect.arrayContaining([expect.objectContaining({ id: firstResult[0].id })]),
      );

      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(allResults);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(
        1,
        expect.arrayContaining([expect.objectContaining({ id: allResults[1].id })]),
      );
    });

    it("should announce newly found test results before uploading them", async () => {
      // nothing to upload during start(), so the test results aren't marked as already uploaded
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

      expect(TestOpsClientMock.prototype.postGlobalErrors).not.toHaveBeenCalled();
      expect(TestOpsClientMock.prototype.postGlobalAttachments).not.toHaveBeenCalled();

      await plugin.done({ realTime: true } as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        globalErrors,
        expect.any(Function),
      );
      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledWith(
        123,
        undefined,
        [expectedGlobalFile("attachment.txt")],
        1,
        expect.any(Function),
      );
    });

    it("should not re-upload the same global attachment on subsequent update calls", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalAttachments).not.toHaveBeenCalled();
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

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue([...fixtures.attachments, secondAttachment]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledWith(
        123,
        undefined,
        [expectedGlobalFile("second.txt")],
        1,
        expect.any(Function),
      );
    });

    it("should retry a global attachment on a later update after upload failure", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
      TestOpsClientMock.prototype.postGlobalAttachments.mockRejectedValueOnce(new Error("upload failed"));

      await plugin.start({} as PluginContext, store);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalAttachments).toHaveBeenCalledTimes(2);
    });

    it("should not re-upload the same global errors on subsequent update calls", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).not.toHaveBeenCalled();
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

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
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

      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([firstError, secondError]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        [secondError],
        expect.any(Function),
      );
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

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        [errorA],
        expect.any(Function),
      );

      // two new errors land before the next update — neither should be dropped
      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([errorA, errorB, errorC]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        [errorB, errorC],
        expect.any(Function),
      );

      // another update with no new errors — nothing already uploaded should repeat
      vi.clearAllMocks();

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).not.toHaveBeenCalled();

      // one more new error on top of the earlier three
      vi.clearAllMocks();
      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 3));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([errorA, errorB, errorC, errorD]);

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledWith(
        123,
        undefined,
        [errorD],
        expect.any(Function),
      );
    });

    it("should retry global errors on a later update after upload failure", async () => {
      const globalErrors = [{ message: "Something went wrong" }];

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue(globalErrors);
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);
      TestOpsClientMock.prototype.postGlobalErrors.mockRejectedValueOnce(new Error("upload failed"));

      await plugin.start({} as PluginContext, store);

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 2));

      await plugin.update({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postGlobalErrors).toHaveBeenCalledTimes(2);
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

      // nothing to upload during start(), so the target result isn't marked as already uploaded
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

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [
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
      ]);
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

        expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledWith({ type: "github" }, "unknown");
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

        expect(TestOpsClientMock.prototype.completeJobRun).not.toHaveBeenCalled();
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
      // nothing to upload during start(), so the test result isn't marked as already uploaded
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledWith({ jobRunId: 7 }, env);
    });

    it("should upload test results", async () => {
      // nothing to upload during start(), so the test result isn't marked as already uploaded
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

      await plugin.done({} as PluginContext, store);

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(
        1,
        fixtures.testResults.slice(0, 1),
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

        TestOpsClientMock.prototype.postTestResultsChunk
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockRejectedValueOnce(serviceDownError)
          .mockResolvedValueOnce(new Map([[fixtures.testResults[0].id, 1]]));

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(5);
      }, 15_000);

      it.each([null, { id: "invalid" }])("keeps a globals-only launch open for invalid session %j", async (session) => {
        AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
        await plugin.start({} as PluginContext, store);
        AllureStoreMock.prototype.allGlobalErrors.mockResolvedValue([{ message: "Something went wrong" }]);
        AllureStoreMock.prototype.allGlobalAttachments.mockResolvedValue(fixtures.attachments);
        AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
        TestOpsClientMock.prototype.createSession.mockResolvedValueOnce(session);

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.createSession).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.postGlobalAttachments).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.postGlobalErrors).not.toHaveBeenCalled();
        expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.closeLaunch).not.toHaveBeenCalled();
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

        expect(TestOpsClientMock.prototype.postTestResultsChunk).not.toHaveBeenCalled();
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
          TestOpsClientMock.prototype.postTestResultsChunk.mockRejectedValueOnce(serviceDownError);
        }

        await plugin.done({} as PluginContext, store);

        expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledTimes(8);
        expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledTimes(1);
        expect(TestOpsClientMock.prototype.closeLaunch).not.toHaveBeenCalled();
      }, 15_000);
    });

    it("resumes finalization after a progress failure without repeating uploads or CI completion", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);
      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();
      const serviceDownError = new Error("progress unavailable");
      TestOpsClientMock.prototype.checkLaunchProgress
        .mockRejectedValueOnce(serviceDownError)
        .mockResolvedValueOnce(true);

      await expect(plugin.done({} as PluginContext, store)).rejects.toBe(serviceDownError);
      await plugin.done({} as PluginContext, store);

      expect(AllureStoreMock.prototype.allGlobalErrors).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.completeJobRun).toHaveBeenCalledTimes(1);
      expect(TestOpsClientMock.prototype.closeLaunch).toHaveBeenCalledWith(123);
    });

    it("should call closeLaunch when launchId is set", async () => {
      AllureStoreMock.prototype.allTestResults.mockResolvedValue([]);

      await plugin.start({} as PluginContext, store);
      vi.clearAllMocks();

      AllureStoreMock.prototype.allTestResults.mockResolvedValue(fixtures.testResults.slice(0, 1));
      AllureStoreMock.prototype.attachmentsByTrId.mockResolvedValue([]);
      AllureStoreMock.prototype.attachmentContentById.mockResolvedValue(fixtures.attachmentContent);
      AllureStoreMock.prototype.fixturesByTrId.mockResolvedValue([]);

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

      // nothing to upload during start(), so the target result isn't marked as already uploaded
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

      expect(TestOpsClientMock.prototype.postTestResultsChunk).toHaveBeenCalledWith(1, [fixtures.testResults[0]]);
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
      await plugin.start({} as PluginContext, store);
      const result = await plugin.info({} as PluginContext, store);

      expect(result).toBeUndefined();
    });

    it("should return plugin summary with correct remoteHref", async () => {
      await plugin.start({} as PluginContext, store);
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
      await plugin.start({} as PluginContext, store);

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
