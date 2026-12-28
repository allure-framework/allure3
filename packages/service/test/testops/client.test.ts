import { performance } from "node:perf_hooks";
import { Readable } from "node:stream";

import { Logger } from "@allurereport/cli-commons";
import type {
  AttachmentLink,
  CiDescriptor,
  TestError,
  TestResult,
  TestStatus,
  TestStepResult,
} from "@allurereport/core-api";
import { epic, feature, label, story } from "allure-js-commons";
import FormData from "form-data";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

beforeEach(async () => {
  await epic("coverage");
  await feature("testops-integration");
  await story("client");
  await label("coverage", "testops-integration");
});

import { TestOpsClient } from "../../src/testops/client.js";
import type { TestOpsLaunch, TestOpsNamedEnv } from "../../src/testops/model.js";
import { TestOpsUploader } from "../../src/testops/uploader.js";
import { AxiosCreateMock, AxiosMock } from "./utils.js";

const fixtures = {
  accessToken: "test",
  endpoint: "http://example.com",
  projectId: "12345",
  launch: {
    id: 123,
  } as TestOpsLaunch,
  launchName: "Test Launch",
  launchTags: [] as string[],
  ci: {
    type: "github",
    jobName: "job",
    jobRunName: "run",
    jobUid: "job-uid",
    jobRunUid: "job-run-uid",
    jobUrl: "https://ci.example.com/job/1",
    jobRunUrl: "https://ci.example.com/job/1/run/2",
  } as unknown as CiDescriptor,
  uploadStatus: "broken" as TestStatus,
  testResults: [
    { id: "0-0-0-0", name: "Test 0" } as TestResult,
    { id: "1-1-1-1", name: "Test 1" } as TestResult,
    { id: "2-2-2-2", name: "Test 2" } as TestResult,
  ],
  testOpsResults: [
    { id: 1, uuid: "0-0-0-0" },
    { id: 2, uuid: "1-1-1-1" },
    { id: 3, uuid: "2-2-2-2" },
  ],
  attachments: [
    {
      originalFileName: "test.txt",
      contentType: "text/plain",
    } as AttachmentLink,
  ],
};

const axiosError = (status?: number, retryAfter?: string, code?: string) =>
  Object.assign(new Error("request failed"), {
    isAxiosError: true,
    code,
    response:
      status === undefined
        ? undefined
        : {
            status,
            statusText: "Request failed",
            data: {},
            headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
          },
  });

vi.mock("axios", async (importOriginal) => {
  const utils = await import("./utils.js");
  const original = await importOriginal<typeof import("axios")>();

  return {
    ...original,
    default: {
      ...original.default,
      create: utils.AxiosCreateMock,
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  AxiosMock.postForm.mockImplementation((...args) => AxiosMock.post(...args));
  AxiosMock.get.mockResolvedValue({ data: { closed: false } });
});

describe("testops http client", () => {
  describe("request retries", () => {
    const createClient = () =>
      new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

    it("should retry a safe request after Retry-After seconds", async () => {
      const client = createClient();

      AxiosMock.get.mockRejectedValueOnce(axiosError(429, "0")).mockResolvedValueOnce({ data: { ready: true } });

      await expect(client.checkLaunchProgress(fixtures.launch.id)).resolves.toBe(true);
      expect(AxiosMock.get).toHaveBeenCalledTimes(2);
    });

    it("should retry a safe request after a Retry-After date", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-08-13T10:00:00.000Z"));

      try {
        const client = createClient();
        const retryAt = new Date(Date.now() + 1_000).toUTCString();

        AxiosMock.get.mockRejectedValueOnce(axiosError(503, retryAt)).mockResolvedValueOnce({ data: { ready: true } });

        const result = client.checkLaunchProgress(fixtures.launch.id);

        await vi.advanceTimersByTimeAsync(1_000);
        await expect(result).resolves.toBe(true);
        expect(AxiosMock.get).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should use exponential fallback delays and stop after three retries", async () => {
      vi.useFakeTimers();

      try {
        const client = createClient();

        AxiosMock.get.mockRejectedValue(axiosError(503));

        const result = client.checkLaunchProgress(fixtures.launch.id);
        const rejection = expect(result).rejects.toThrow("Allure service request failed");

        await vi.advanceTimersByTimeAsync(500);
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(2_000);
        await rejection;
        expect(AxiosMock.get).toHaveBeenCalledTimes(4);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should use fallback delay for a network failure with an invalid Retry-After header", async () => {
      vi.useFakeTimers();

      try {
        const client = createClient();

        AxiosMock.get
          .mockRejectedValueOnce(axiosError(undefined, "invalid"))
          .mockResolvedValueOnce({ data: { ready: true } });

        const result = client.checkLaunchProgress(fixtures.launch.id);

        await vi.advanceTimersByTimeAsync(499);
        expect(AxiosMock.get).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        await expect(result).resolves.toBe(true);
        expect(AxiosMock.get).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should not retry terminal or canceled requests", async () => {
      const client = createClient();

      AxiosMock.get.mockRejectedValueOnce(axiosError(401));
      await expect(client.checkLaunchProgress(fixtures.launch.id)).rejects.toThrow("Allure service request failed");

      AxiosMock.get.mockRejectedValueOnce(axiosError(undefined, undefined, "ERR_CANCELED"));
      await expect(client.checkLaunchProgress(fixtures.launch.id)).rejects.toThrow("Allure service request failed");

      expect(AxiosMock.get).toHaveBeenCalledTimes(2);
    });

    it("should not retry global error uploads", async () => {
      const client = createClient();

      AxiosMock.post.mockRejectedValueOnce(axiosError(503));

      await expect(client.postGlobalErrors(fixtures.launch.id, undefined, [{ message: "failed" }])).rejects.toThrow(
        "Allure service request failed",
      );

      expect(AxiosMock.post.mock.calls.filter(([url]) => url === "/api/launch/error/bulk")).toHaveLength(1);
    });

    it("bounds result requests across submission and final flush", async () => {
      const client = new TestOpsClient({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
      });
      const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
      const results = Array.from({ length: 101 }, (_, i) => ({ id: `tr-${i}`, name: `Test ${i}` }) as TestResult);
      AxiosMock.get.mockResolvedValue({ data: { closed: false, ready: true } });
      AxiosMock.post.mockImplementation(async (url: string, body: any) => {
        if (url === "/api/upload/start") return { data: { jobRunId: 7 } };
        if (url === "/api/upload/session") return { data: { id: 1 } };
        if (url === "/api/upload/test-result") {
          if (body.results[0].uuid === "tr-100") throw axiosError(503, "0");
          return {
            data: { results: body.results.map(({ uuid }: { uuid: string }, i: number) => ({ uuid, id: i + 1 })) },
          };
        }
        return { data: {} };
      });
      const posts = (uuid: string) =>
        AxiosMock.post.mock.calls.filter(
          ([url, body]) => url === "/api/upload/test-result" && body.results[0].uuid === uuid,
        );
      await uploader.startUpload(fixtures.ci, {
        launchId: fixtures.launch.id,
        launchName: fixtures.launchName,
        launchTags: [],
      });
      const prepared = await uploader.prepareUploadSession({}, true);
      if (!prepared.ready || !prepared.session) throw new Error("Missing session");
      const session = prepared.session;

      await uploader.uploadTestResults(results, [], {
        queueName: "results",
        session: async () => session,
        attachmentsResolver: async () => [],
        fixturesResolver: async () => [],
      });
      const attemptsAtSubmission = posts("tr-100").length;
      await uploader.finishUpload(fixtures.ci, "failed", true);

      expect(attemptsAtSubmission).toBe(4);
      expect(posts("tr-100")).toHaveLength(8);
      expect(posts("tr-0")).toHaveLength(1);
      expect(AxiosMock.post.mock.calls.filter(([url]) => url === "/api/upload/stop")).toHaveLength(1);
      expect(
        AxiosMock.post.mock.calls.filter(([url]) => url === `/api/launch/${fixtures.launch.id}/close`),
      ).toHaveLength(0);
    });
  });

  describe("constructor", () => {
    it("should throw an error when accessToken is not provided", () => {
      expect(
        () =>
          new TestOpsClient({
            accessToken: "",
            projectId: fixtures.projectId,
            baseUrl: fixtures.endpoint,
          }),
      ).toThrow();
    });

    it("should throw an error when projectId is not provided", () => {
      expect(
        () =>
          new TestOpsClient({
            accessToken: fixtures.accessToken,
            projectId: "",
            baseUrl: fixtures.endpoint,
          }),
      ).toThrow();
    });

    it("should throw an error when baseUrl is not provided", () => {
      expect(
        () =>
          new TestOpsClient({
            accessToken: fixtures.accessToken,
            projectId: fixtures.projectId,
            baseUrl: "",
          }),
      ).toThrow();
    });

    it("should set authorization header from access token in request config", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.closeLaunch(fixtures.launch.id);

      expect(AxiosCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          baseURL: fixtures.endpoint,
          validateStatus: expect.any(Function),
        }),
      );
      expect(AxiosMock.post).toHaveBeenCalledWith(
        `/api/launch/${fixtures.launch.id}/close`,
        undefined,
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
  });

  describe("reopenLaunch", () => {
    it("should post to /api/launch/{id}/reopen", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.reopenLaunch(fixtures.launch.id);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        `/api/launch/${fixtures.launch.id}/reopen`,
        undefined,
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
  });

  it("builds the URL for an explicit launch", () => {
    const client = new TestOpsClient({
      accessToken: fixtures.accessToken,
      projectId: fixtures.projectId,
      baseUrl: fixtures.endpoint,
    });
    expect(client.launchUrlFor(fixtures.launch.id)).toBe(`${fixtures.endpoint}/launch/${fixtures.launch.id}`);
  });
  it("reads run and job details and returns the binding when cancelling", async () => {
    const client = new TestOpsClient({
      baseUrl: fixtures.endpoint,
      accessToken: fixtures.accessToken,
      projectId: "42",
    });
    const run = { id: 456, externalId: "run", job: { id: 17 }, launchId: 987 };
    const job = { id: 17, projectId: 42, externalId: "pipeline" };
    const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
    AxiosMock.get.mockResolvedValueOnce({ data: run }).mockResolvedValueOnce({ data: job });
    AxiosMock.post.mockResolvedValueOnce({ data: binding });

    const details = await client.getJobRunDetails(456);
    const parent = await client.getJobDetails(17);
    const response = await client.stopJobRun({ jobUid: "pipeline", jobRunUid: "run" }, "cancelled");

    expect(AxiosMock.get.mock.calls.map(([url]) => url)).toEqual(["/api/rs/jobrun/456", "/api/rs/job/17"]);
    expect(details).toEqual(run);
    expect(parent).toEqual(job);
    expect(AxiosMock.post).toHaveBeenCalledWith(
      "/api/upload/stop",
      {
        projectId: "42",
        jobUid: "pipeline",
        jobRunUid: "run",
        status: "cancelled",
      },
      expect.anything(),
    );
    expect(response).toEqual(binding);
  });

  describe("getJobRunByUid", () => {
    const key = { jobUid: "github:https%3A%2F%2Fgithub.com:owner%2Frepo:Validate", jobRunUid: "12345" };
    const createClient = () =>
      new TestOpsClient({ baseUrl: fixtures.endpoint, accessToken: fixtures.accessToken, projectId: "42" });

    it("looks up the exact workflow run", async () => {
      const client = createClient();
      const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
      AxiosMock.get.mockRejectedValueOnce(axiosError(503, "0")).mockResolvedValueOnce({ data: binding });

      const response = await client.getJobRunByUid({ ...fixtures.ci, ...key });
      const [url, lookup] = AxiosMock.get.mock.calls[0];

      expect(url).toBe("/api/upload/jobrun");
      expect(lookup.params).toEqual({
        projectId: "42",
        jobUid: "github:https%3A%2F%2Fgithub.com:owner%2Frepo:Validate",
        jobRunUid: "12345",
      });
      expect(AxiosMock.get.mock.calls[1]).toEqual([url, lookup]);
      expect(response).toEqual(binding);
    });

    it("returns undefined only for a missing run", async () => {
      const client = createClient();
      AxiosMock.get.mockRejectedValueOnce(axiosError(404)).mockRejectedValueOnce(axiosError(403));

      const missing = await client.getJobRunByUid(key);
      const forbidden = client.getJobRunByUid(key);

      expect(missing).toBeUndefined();
      await expect(forbidden).rejects.toThrow("403");
    });
  });

  describe("registerJobRun", () => {
    it.each([false, true])("sends workflow metadata without forcing a launch (existing job: %s)", async (existing) => {
      const client = new TestOpsClient({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: "42",
      });
      const ci = {
        ...fixtures.ci,
        jobUid: "github:https%3A%2F%2Fgithub.com:owner%2Frepo:Validate",
        jobRunUid: "12345",
        jobRunName: "Validate #37",
      };
      const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
      const parameters = [{ name: "Environment", defaultValue: "prod" }];
      const gitContext = {
        contextType: "branch" as const,
        repository: { providerType: "github" as const, name: "owner/repo" },
        commit: { hash: "a".repeat(40) },
      };
      if (existing) {
        AxiosMock.get.mockResolvedValueOnce({ data: { id: 17, externalId: ci.jobUid, parameters } });
      } else {
        AxiosMock.get.mockRejectedValueOnce(axiosError(404));
      }
      AxiosMock.post.mockResolvedValueOnce({ data: binding });

      const job = await client.getExistingJob(ci);
      const response = await client.registerJobRun(ci, {
        job,
        launch: { name: "Validate", tags: ["ci"], autoclose: true, gitContext },
      });
      const [url, start] = AxiosMock.post.mock.calls[0];

      expect(client.projectId).toBe("42");
      expect(url).toBe("/api/upload/start");
      expect(start.projectId).toBe("42");
      expect(start.job.uid).toBe("github:https%3A%2F%2Fgithub.com:owner%2Frepo:Validate");
      expect(start.job.id).toBe(existing ? 17 : undefined);
      expect(start.job.parameters).toEqual(existing ? parameters : undefined);
      expect(start.jobRun).toMatchObject({ uid: "12345", name: "Validate #37" });
      expect(start.jobRun.id).toBeUndefined();
      expect(start.launch).toEqual({ name: "Validate", tags: ["ci"], autoclose: true, gitContext });
      expect(response).toEqual(binding);
    });

    it("retries a workflow association conflict with the original job run parameters", async ({ onTestFinished }) => {
      const client = new TestOpsClient({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: "42",
      });
      const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
      const parameters = [{ name: "Environment", defaultValue: "prod" }];
      const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
      vi.stubEnv("Environment", "staging");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      AxiosMock.get.mockResolvedValueOnce({ data: { id: 17, externalId: fixtures.ci.jobUid, parameters } });
      AxiosMock.post
        .mockImplementationOnce(async () => {
          vi.stubEnv("Environment", "changed");
          const conflict = axiosError(409);
          Object.assign(conflict.response!.data, { message: "Job run is already associated with another launch" });
          throw conflict;
        })
        .mockResolvedValueOnce({ data: binding });

      const started = await uploader.startUpload(fixtures.ci, {
        launchName: "Validate",
        launchTags: ["ci"],
        workflow: { autoclose: true },
      });
      const starts = AxiosMock.post.mock.calls.filter(([url]) => url === "/api/upload/start").map(([, body]) => body);

      expect(started).toBe(true);
      expect(starts).toHaveLength(2);
      expect(starts[0].jobRun.parameters).toEqual([{ name: "Environment", value: "staging" }]);
      expect(starts[1]).toStrictEqual(starts[0]);
    });

    it("truncates the workflow launch name and omits absent Git context", async () => {
      const client = new TestOpsClient({
        baseUrl: fixtures.endpoint,
        accessToken: fixtures.accessToken,
        projectId: "42",
      });
      AxiosMock.post.mockResolvedValueOnce({ data: {} });

      await client.registerJobRun(fixtures.ci, { launch: { name: "x".repeat(256), tags: [], autoclose: false } });

      expect(AxiosMock.post.mock.calls[0][1].launch).toStrictEqual({
        name: "x".repeat(255),
        tags: [],
        autoclose: false,
      });
    });

    it("should call /api/upload/start with ci metadata", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, { launchId: fixtures.launch.id });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        {
          projectId: fixtures.projectId,
          ci: { type: fixtures.ci.type, endpoint: "https://ci.example.com" },
          job: { name: fixtures.ci.jobName, uid: fixtures.ci.jobUid, url: fixtures.ci.jobUrl },
          jobRun: { uid: fixtures.ci.jobRunUid, name: fixtures.ci.jobRunName, url: fixtures.ci.jobRunUrl },
          launch: { id: fixtures.launch.id },
        },
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
    it("should send the integration type name TestOps knows for renamed providers", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun({ ...fixtures.ci, type: "circle" } as unknown as CiDescriptor, {
        launchId: fixtures.launch.id,
      });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({ ci: { type: "circleci", endpoint: "https://ci.example.com" } }),
        expect.anything(),
      );
    });

    it("should send Branch as a job and job run parameter when the CI reports one", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun({ ...fixtures.ci, jobRunBranch: "feature/x" } as unknown as CiDescriptor, {
        launchId: fixtures.launch.id,
      });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          job: expect.objectContaining({ parameters: [{ name: "Branch", defaultValue: "feature/x" }] }),
          jobRun: expect.objectContaining({ parameters: [{ name: "Branch", value: "feature/x" }] }),
        }),
        expect.anything(),
      );
    });

    it("should not send a parameters field when the CI reports no branch", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, { launchId: fixtures.launch.id });

      const call = AxiosMock.post.mock.calls.find(([url]) => url === "/api/upload/start");
      expect(call?.[1].job).not.toHaveProperty("parameters");
      expect(call?.[1].jobRun).not.toHaveProperty("parameters");
    });

    it("should send CustomName for Bitbucket when the env var is set", async () => {
      vi.stubEnv("CustomName", "nightly run");
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun({ ...fixtures.ci, type: "bitbucket" } as unknown as CiDescriptor, {
        launchId: fixtures.launch.id,
      });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          job: expect.objectContaining({ parameters: [{ name: "CustomName", defaultValue: "nightly run" }] }),
          jobRun: expect.objectContaining({ parameters: [{ name: "CustomName", value: "nightly run" }] }),
        }),
        expect.anything(),
      );

      vi.unstubAllEnvs();
    });

    it("should not send CustomName for providers other than Bitbucket", async () => {
      vi.stubEnv("CustomName", "nightly run");
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, { launchId: fixtures.launch.id });

      const call = AxiosMock.post.mock.calls.find(([url]) => url === "/api/upload/start");
      expect(call?.[1].job).not.toHaveProperty("parameters");

      vi.unstubAllEnvs();
    });

    it("should restate the job's already-configured parameters so TestOps doesn't drop them", async () => {
      AxiosMock.get.mockResolvedValue({
        data: { id: 1, externalId: fixtures.ci.jobUid, parameters: [{ name: "Environment", defaultValue: "prod" }] },
      });
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, {
        launchId: fixtures.launch.id,
        job: await client.getExistingJob(fixtures.ci),
      });

      expect(AxiosMock.get).toHaveBeenCalledWith(
        "/api/rs/job",
        expect.objectContaining({ params: { projectId: fixtures.projectId, externalId: fixtures.ci.jobUid } }),
      );
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          job: expect.objectContaining({ parameters: [{ name: "Environment", defaultValue: "prod" }] }),
        }),
        expect.anything(),
      );

      const call = AxiosMock.post.mock.calls.find(([url]) => url === "/api/upload/start");
      expect(call?.[1].jobRun).not.toHaveProperty("parameters");
    });

    it("should include the job's numeric id when it already exists", async () => {
      AxiosMock.get.mockResolvedValue({
        data: { id: 42, externalId: fixtures.ci.jobUid, parameters: [] },
      });
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, {
        launchId: fixtures.launch.id,
        job: await client.getExistingJob(fixtures.ci),
      });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          job: expect.objectContaining({ id: 42 }),
        }),
        expect.anything(),
      );
    });

    it("should forward an existing job parameter's value from the environment into the job run", async () => {
      vi.stubEnv("Environment", "staging");
      AxiosMock.get.mockResolvedValue({
        data: { id: 1, externalId: fixtures.ci.jobUid, parameters: [{ name: "Environment", defaultValue: "prod" }] },
      });
      AxiosMock.post.mockResolvedValue({ data: {} });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.registerJobRun(fixtures.ci, {
        launchId: fixtures.launch.id,
        job: await client.getExistingJob(fixtures.ci),
      });

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          jobRun: expect.objectContaining({ parameters: [{ name: "Environment", value: "staging" }] }),
        }),
        expect.anything(),
      );

      vi.unstubAllEnvs();
    });

    it("returns undefined for a missing job", async () => {
      AxiosMock.get.mockRejectedValue(axiosError(404));
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      await expect(client.getExistingJob(fixtures.ci)).resolves.toBeUndefined();
    });
    it("should not treat a non-404 failure to fetch the job as 'job doesn't exist'", async () => {
      AxiosMock.get.mockRejectedValue(axiosError(401));
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      await expect(client.getExistingJob(fixtures.ci)).rejects.toThrow();
    });
    it("sends the job run ID without a launch and returns the binding", async () => {
      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/upload/start") {
          return Promise.resolve({ data: { projectId: 1, launchId: 777, jobId: 2, jobRunId: 491277 } });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const response = await client.registerJobRun(fixtures.ci, { jobRunId: 491277 });
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/start",
        expect.objectContaining({
          jobRun: {
            id: 491277,
            uid: fixtures.ci.jobRunUid,
            name: fixtures.ci.jobRunName,
            url: fixtures.ci.jobRunUrl,
          },
        }),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
      expect(response?.launchId).toBe(777);
      expect(AxiosMock.post.mock.calls[0][1]).not.toHaveProperty("launch");
    });
  });
  it("maps the status and CI identifiers for /api/upload/stop", async () => {
    AxiosMock.post.mockResolvedValue({ data: {} });
    const client = new TestOpsClient({
      accessToken: fixtures.accessToken,
      projectId: fixtures.projectId,
      baseUrl: fixtures.endpoint,
    });
    await client.completeJobRun(fixtures.ci, fixtures.uploadStatus);
    expect(AxiosMock.post).toHaveBeenCalledWith(
      "/api/upload/stop",
      {
        jobRunUid: fixtures.ci.jobRunUid,
        jobUid: fixtures.ci.jobUid,
        projectId: fixtures.projectId,
        status: "failed",
      },
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
      }),
    );
  });

  describe("createLaunch", () => {
    it("should create launch using direct access token auth", async () => {
      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/launch") {
          return Promise.resolve({ data: fixtures.launch });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.createLaunch(fixtures.launchName, fixtures.launchTags);

      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
      expect(AxiosMock.post).toHaveBeenNthCalledWith(
        1,
        "/api/launch",
        {
          name: fixtures.launchName,
          projectId: fixtures.projectId,
          autoclose: true,
          external: true,
          tags: fixtures.launchTags.map((tag) => ({ name: tag })),
        },
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });

    it("should trim launch names longer than the 255 chars the server accepts", async () => {
      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/launch") {
          return Promise.resolve({ data: fixtures.launch });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.createLaunch("a".repeat(300), []);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch",
        expect.objectContaining({ name: "a".repeat(255) }),
        expect.anything(),
      );
    });

    it("should include gitContext on /api/launch when provided", async () => {
      const gitContext = {
        contextType: "standalone" as const,
        repository: { providerType: "github" as const, name: "org/repo" },
        commit: { hash: "a".repeat(40) },
      };

      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/launch") {
          return Promise.resolve({ data: fixtures.launch });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.createLaunch(fixtures.launchName, fixtures.launchTags, gitContext);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch",
        expect.objectContaining({
          name: fixtures.launchName,
          projectId: fixtures.projectId,
          autoclose: true,
          external: true,
          tags: fixtures.launchTags.map((tag) => ({ name: tag })),
          gitContext,
        }),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
  });

  describe("createSession", () => {
    it("creates a manual session with string environment values", async () => {
      AxiosMock.post.mockResolvedValue({ data: { id: 42 } });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const environment = { NODE_ENV: "test", CI: "true", BUILD_NUMBER: 42 };
      const session = await client.createSession({ launchId: fixtures.launch.id }, environment);
      expect(session).toEqual({ id: 42 });
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/session",
        {
          launchId: fixtures.launch.id,
          environment: [
            { key: "NODE_ENV", value: "test" },
            { key: "CI", value: "true" },
            { key: "BUILD_NUMBER", value: "42" },
          ],
        },
        expect.objectContaining({
          params: {
            manual: "true",
          },
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
    it("binds a job session without the manual query", async () => {
      AxiosMock.post.mockResolvedValue({ data: { id: 42 } });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const registration = { projectId: 12345, launchId: fixtures.launch.id, jobRunId: 491277 };

      await client.createSession(registration, {});

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/session",
        { jobRunId: 491277, environment: [] },
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
      const sessionCall = AxiosMock.post.mock.calls.find(([url]) => url === "/api/upload/session");
      expect(sessionCall?.[2]?.params).toBeUndefined();
    });
  });

  describe("createNamedEnvs", () => {
    it("should post environments to /api/launch/named-env/bulk", async () => {
      const namedEnvs: TestOpsNamedEnv[] = [
        { id: 10, name: "chrome", externalId: "chrome", jobRunId: 1, launchId: fixtures.launch.id },
        {
          id: 11,
          name: "firefox",
          externalId: "firefox",
          jobRunId: 1,
          launchId: fixtures.launch.id,
        },
      ];
      AxiosMock.post.mockResolvedValue({ data: namedEnvs });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      const response = await client.createNamedEnvs(fixtures.launch.id, [
        { id: "chrome", name: "Chrome" },
        { id: "firefox", name: "Firefox" },
      ]);

      expect(response).toEqual(namedEnvs);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/named-env/bulk",
        {
          launchId: fixtures.launch.id,
          items: [
            { externalId: "chrome", name: "Chrome" },
            { externalId: "firefox", name: "Firefox" },
          ],
        },
        expect.objectContaining({
          headers: expect.objectContaining({
            "Authorization": `api-token ${fixtures.accessToken}`,
            "Content-Type": "application/json",
          }),
          onUploadProgress: expect.any(Function),
        }),
      );
    });
  });

  describe("postGlobalAttachments", () => {
    it("posts resolved files as multipart data", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const files = ["stdout.txt", "stderr.txt"].map((originalFileName) => ({
        originalFileName,
        contentType: "text/plain",
        content: Buffer.from(originalFileName),
      }));

      await client.postGlobalAttachments(fixtures.launch.id, undefined, files, files.length);

      const upload = AxiosMock.post.mock.calls.find(([url]) => url === "/api/launch/attachment");
      const formData = upload![1] as FormData;
      const multipart = formData.getBuffer().toString("utf8");
      expect(multipart.match(/name="file";/g)).toHaveLength(files.length);
      for (const file of files) {
        expect(multipart).toContain(
          `Content-Disposition: form-data; name="file"; filename="${file.originalFileName}"\r\n` +
            `Content-Type: text/plain\r\n\r\n${file.originalFileName}\r\n`,
        );
      }
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/attachment",
        expect.any(FormData),
        expect.objectContaining({
          params: { launchId: fixtures.launch.id },
          onUploadProgress: expect.any(Function),
        }),
      );
    });

    it.each([
      { kind: "buffer", body: () => ({ content: Buffer.from("more than one byte of content") }) },
      {
        kind: "stream with contentLength",
        body: () => ({ content: Readable.from(["stream content"]), contentLength: 30 }),
      },
    ])("paces uploads by byte size for a $kind", async ({ body }) => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const windowMs = 100;
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
        uploadRateLimit: { windowMs, maxBytesPerWindow: 1 },
      });
      const upload = () =>
        client.postGlobalAttachments(
          fixtures.launch.id,
          undefined,
          [{ originalFileName: "file.txt", contentType: "text/plain", ...body() }],
          1,
        );

      await upload();
      const start = performance.now();
      await upload();

      expect(performance.now() - start).toBeGreaterThanOrEqual(windowMs - 15);
    });

    it("includes the supplied job run ID", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const file = { originalFileName: "file.txt", contentType: "text/plain", content: Buffer.from("test") };

      await client.postGlobalAttachments(777, 491277, [file], 1);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/attachment",
        expect.any(FormData),
        expect.objectContaining({
          params: { launchId: 777, jobRunId: 491277 },
        }),
      );
    });
  });

  describe("postGlobalErrors", () => {
    it("should post errors to /api/launch/error/bulk", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const errors = [{ message: "Something went wrong" } as TestError, { message: "Another error" } as TestError];

      await client.postGlobalErrors(fixtures.launch.id, undefined, errors);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/error/bulk",
        {
          launchId: fixtures.launch.id,
          items: errors,
        },
        expect.objectContaining({
          onUploadProgress: expect.any(Function),
        }),
      );
    });

    it("includes the supplied job run ID", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const errors = [{ message: "Something went wrong" } as TestError];

      await client.postGlobalErrors(777, 491277, errors);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/error/bulk",
        {
          launchId: 777,
          jobRunId: 491277,
          items: [{ message: "Something went wrong", trace: undefined }],
        },
        expect.objectContaining({
          onUploadProgress: expect.any(Function),
        }),
      );
    });

    it("should replace blank error messages so the batch isn't rejected", async () => {
      AxiosMock.post.mockResolvedValue({ data: {} });
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      await client.postGlobalErrors(fixtures.launch.id, undefined, [
        { trace: "at foo.ts:1" } as TestError,
        { message: "   ", trace: "at bar.ts:2" } as TestError,
        { message: "Something went wrong" } as TestError,
      ]);

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/error/bulk",
        {
          launchId: fixtures.launch.id,
          items: [
            { message: "Unknown error", trace: "at foo.ts:1" },
            { message: "Unknown error", trace: "at bar.ts:2" },
            { message: "Something went wrong", trace: undefined },
          ],
        },
        expect.objectContaining({
          onUploadProgress: expect.any(Function),
        }),
      );
    });
  });

  describe("result requests", () => {
    const createClient = () =>
      new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

    it("maps only complete UUID and remote ID pairs from a single result POST", async () => {
      const client = createClient();
      AxiosMock.post.mockResolvedValueOnce({
        data: { results: [{ uuid: "a", id: 12 }, { uuid: "b" }, { id: 13 }] },
      });

      const ids = await client.postTestResultsChunk(77, [
        { ...fixtures.testResults[0], id: "a", namedEnv: { id: 9 }, error: { message: "failed", trace: "stack" } },
        { ...fixtures.testResults[1], id: "b" },
      ]);

      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/test-result",
        {
          testSessionId: 77,
          results: [
            expect.objectContaining({ uuid: "a", namedEnv: { id: 9 }, message: "failed", trace: "stack" }),
            expect.objectContaining({ uuid: "b" }),
          ],
        },
        expect.any(Object),
      );
      expect([...ids]).toEqual([["a", 12]]);
    });

    it("propagates a transient result POST failure after one request", async () => {
      const client = createClient();
      AxiosMock.post.mockRejectedValueOnce(axiosError(503, "0"));

      await expect(client.postTestResultsChunk(77, fixtures.testResults)).rejects.toThrow();
      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
    });

    it("posts a multipart attachment batch to the specified result", async () => {
      const client = createClient();
      AxiosMock.post.mockResolvedValueOnce({ data: {} });

      await client.postAttachments(12, [
        { originalFileName: "log.txt", contentType: "text/plain", content: Buffer.from("run log") },
      ]);

      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
      const [url, form, config] = AxiosMock.post.mock.calls[0];
      expect(url).toBe("/api/upload/test-result/12/attachment");
      expect(config.headers["content-type"]).toBe(`multipart/form-data; boundary=${form.getBoundary()}`);
      expect(form.getBuffer().toString()).toContain('filename="log.txt"');
    });

    it("posts fixture DTOs to the specified result", async () => {
      const client = createClient();
      AxiosMock.post.mockResolvedValueOnce({ data: {} });

      await client.postFixtures(12, [
        {
          id: "setup",
          testResultIds: ["a"],
          name: "before hook",
          type: "BEFORE",
          status: "passed",
          steps: [],
          sourceMetadata: { readerId: "test", metadata: {} },
        },
      ]);

      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/test-result/12/test-fixture-result",
        { fixtures: [{ uuid: "setup", name: "before hook", type: "BEFORE", status: "passed", steps: [] }] },
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: `api-token ${fixtures.accessToken}` }),
        }),
      );
    });
  });

  describe("uploadTestResults", () => {
    it("should upload test results into the given session", async () => {
      let sessionId = 0;

      AxiosMock.post.mockImplementation((url: string, data: any) => {
        if (url === "/api/upload/session") {
          sessionId += 1;
          return Promise.resolve({ data: { id: sessionId } });
        }

        if (url === "/api/upload/test-result") {
          return Promise.resolve({
            data: { results: data.results.map((r: { uuid: string }, idx: number) => ({ id: idx + 1, uuid: r.uuid })) },
          });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      const firstSession = await client.createSession({ launchId: fixtures.launch.id }, {});
      await client.createSession({ launchId: fixtures.launch.id }, {});

      await client.postTestResultsChunk(firstSession.id, [
        { ...fixtures.testResults[0], id: "tr-1", status: "passed", steps: [] },
      ]);

      const uploadCall = AxiosMock.post.mock.calls.find((call: any[]) => call[0] === "/api/upload/test-result");

      expect((uploadCall![1] as any).testSessionId).toBe(1);
    });

    it("should omit non-string step names from JSON and upload linked attachments as multipart", async () => {
      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/upload/session") {
          return Promise.resolve({ data: { id: 1 } });
        }

        if (url === "/api/launch/named-env/bulk") {
          return Promise.resolve({ data: [{ id: 10, externalId: "chrome" }] });
        }

        if (url === "/api/upload/test-result") {
          return Promise.resolve({ data: { results: [{ id: 1, uuid: "tr-1" }] } });
        }

        return Promise.resolve({ data: {} });
      });

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      const session = await client.createSession({ launchId: fixtures.launch.id }, {});

      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x80]);
      const malformedPngString = pngBytes.toString("utf8");
      const tr = {
        id: "tr-1",
        name: "Test",
        status: "passed",
        environment: "chrome",
        category: {
          externalId: 123,
          grouping: [{ key: "status", value: "passed", name: "status: passed" }],
        },
        steps: [
          {
            type: "step",
            name: "Do something",
            status: "passed",
            parameters: [],
            steps: [],
          },
          {
            type: "step",
            name: malformedPngString,
            status: "passed",
            parameters: [],
            steps: [],
          },
        ] as TestStepResult[],
        someUnknownField: "nope",
      } as any as TestResult;

      const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
      await uploader.startUpload({ ...fixtures.ci, type: "local" } as CiDescriptor, {
        launchId: fixtures.launch.id,
        launchName: fixtures.launchName,
        launchTags: [],
      });
      await uploader.uploadTestResults([tr], [{ id: "chrome", name: "Chrome" }], {
        queueName: "results",
        session: async () => session,
        attachmentsResolver: () =>
          Promise.resolve([
            {
              originalFileName: "screenshot.png",
              contentType: "image/png",
              content: pngBytes,
            },
          ]),
        fixturesResolver: () => Promise.resolve([]),
      });

      const uploadCall = AxiosMock.post.mock.calls.find((call: any[]) => call[0] === "/api/upload/test-result");
      expect(uploadCall).toBeTruthy();

      const body = uploadCall?.[1] as any;
      expect(body.testSessionId).toBe(1);
      expect(body.results).toHaveLength(1);
      expect(body.results[0]).toEqual(
        expect.objectContaining({
          uuid: "tr-1",
          name: "Test",
          status: "passed",
          category: {
            externalId: "123",
            grouping: [{ key: "status", value: "passed", name: "status: passed" }],
          },
          namedEnv: { id: 10 },
          steps: [
            expect.objectContaining({
              type: "body",
              body: "Do something",
            }),
          ],
        }),
      );

      expect(body.results[0].id).toBeUndefined();
      expect(body.results[0].someUnknownField).toBeUndefined();
      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/test-result/1/attachment",
        expect.any(FormData),
        expect.anything(),
      );

      const attachmentUploadCall = AxiosMock.post.mock.calls.find(
        (call: any[]) => call[0] === "/api/upload/test-result/1/attachment",
      );
      expect(attachmentUploadCall).toBeDefined();
      const multipartBody = (attachmentUploadCall![1] as FormData).getBuffer();
      const multipartText = multipartBody.toString("latin1");
      const contentStart = multipartBody.indexOf(Buffer.from("\r\n\r\n")) + 4;
      const contentEnd = multipartBody.indexOf(Buffer.from("\r\n--"), contentStart);

      expect(multipartText).toContain('filename="screenshot.png"');
      expect(multipartText).toContain("Content-Type: image/png");
      expect(multipartBody.subarray(contentStart, contentEnd)).toEqual(pngBytes);
    });

    it("should create named environments for test results with environment ids and display names", async () => {
      const namedEnvs: TestOpsNamedEnv[] = [
        { id: 10, name: "Chrome", externalId: "chrome", jobRunId: 1, launchId: fixtures.launch.id },
        {
          id: 11,
          name: "Firefox",
          externalId: "firefox",
          jobRunId: 1,
          launchId: fixtures.launch.id,
        },
      ];

      AxiosMock.post.mockImplementation((url: string) => {
        if (url === "/api/upload/session") {
          return Promise.resolve({ data: { id: 1 } });
        }

        if (url === "/api/launch/named-env/bulk") {
          return Promise.resolve({ data: namedEnvs });
        }

        if (url === "/api/upload/test-result") {
          return Promise.resolve({ data: { results: fixtures.testOpsResults.slice(0, 2) } });
        }

        return Promise.resolve({ data: {} });
      });

      const trsWithEnv = [
        { ...fixtures.testResults[0], environment: "chrome" } as TestResult,
        { ...fixtures.testResults[1], environment: "firefox" } as TestResult,
      ];

      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });

      const session = await client.createSession({ launchId: fixtures.launch.id }, {});
      const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
      await uploader.startUpload({ ...fixtures.ci, type: "local" } as CiDescriptor, {
        launchId: fixtures.launch.id,
        launchName: fixtures.launchName,
        launchTags: [],
      });
      await uploader.uploadTestResults(
        trsWithEnv,
        [
          { id: "chrome", name: "Chrome" },
          { id: "firefox", name: "Firefox" },
        ],
        {
          queueName: "results",
          session: async () => session,
          attachmentsResolver: () => Promise.resolve([]),
          fixturesResolver: () => Promise.resolve([]),
        },
      );

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/launch/named-env/bulk",
        {
          launchId: fixtures.launch.id,
          items: [
            { externalId: "chrome", name: "Chrome" },
            { externalId: "firefox", name: "Firefox" },
          ],
        },
        expect.objectContaining({
          headers: expect.objectContaining({
            "Authorization": `api-token ${fixtures.accessToken}`,
            "Content-Type": "application/json",
          }),
          onUploadProgress: expect.any(Function),
        }),
      );

      expect(AxiosMock.post).toHaveBeenCalledWith(
        "/api/upload/test-result",
        expect.objectContaining({
          results: expect.arrayContaining([
            expect.objectContaining({
              uuid: "0-0-0-0",
              namedEnv: { id: 10 },
            }),
            expect.objectContaining({
              uuid: "1-1-1-1",
              namedEnv: { id: 11 },
            }),
          ]),
        }),
        expect.anything(),
      );

      const uploadCall = AxiosMock.post.mock.calls.find((call: any[]) => call[0] === "/api/upload/test-result");
      expect(uploadCall).toBeTruthy();
      const uploadBody = uploadCall?.[1] as any;
      expect(uploadBody.testSessionId).toBe(1);
      expect(uploadBody.results?.[0]).not.toHaveProperty("environment");
    });
  });

  describe("postQualityGateResults", () => {
    it("prefers an external ID over a display name and omits unmatched gate IDs", async () => {
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
      await uploader.startUpload({ ...fixtures.ci, type: "local" } as CiDescriptor, {
        launchId: fixtures.launch.id,
        launchName: fixtures.launchName,
        launchTags: [],
      });
      const staleBinding = { environment: "Unknown", namedEnvId: 99 };
      const environments = [
        { id: "chrome", name: "Chrome" },
        { id: "Chrome", name: "Other" },
      ];
      AxiosMock.post.mockImplementation(async (url: string) => {
        if (url === "/api/launch/named-env/bulk")
          return {
            data: [
              { id: 41, externalId: "chrome" },
              { id: 42, externalId: "Chrome" },
            ],
          };
        if (url === "/api/upload/session") return { data: { id: 1 } };
        if (url === "/api/upload/test-result") return { data: { results: fixtures.testOpsResults.slice(0, 2) } };
        return { data: {} };
      });
      const session = await client.createSession({ launchId: fixtures.launch.id }, {});

      await uploader.uploadTestResults(
        environments.map(({ id }, i) => ({ ...fixtures.testResults[i], environment: id })),
        environments,
        {
          queueName: "results",
          session: async () => session,
          attachmentsResolver: async () => [],
          fixturesResolver: async () => [],
        },
      );
      await uploader.uploadQualityGateResults([
        {
          key: "maxFailures",
          status: "failed",
          source: { type: "rule" },
          details: { message: "too many failures" },
          environment: "Chrome",
        },
        {
          key: "lint",
          status: "failed",
          source: { type: "command", command: "lint" },
          details: { stderr: "lint failure", stdout: "output" },
          environment: "Other",
        },
        {
          key: "check",
          status: "failed",
          source: { type: "command", command: "check" },
          details: { stdout: "failed" },
          ...staleBinding,
        },
      ]);

      const gate = AxiosMock.post.mock.calls.find(([url]) => url === "/api/launch/quality-gate/bulk");
      expect(gate?.[1]).toEqual({
        launchId: fixtures.launch.id,
        items: [
          { name: "maxFailures", message: "too many failures", namedEnvId: 42 },
          { name: "lint", message: "lint failure", namedEnvId: 42 },
          { name: "check", message: "failed" },
        ],
      });
      expect(gate?.[1].items[2]).not.toHaveProperty("namedEnvId");
      expect(AxiosMock.post.mock.calls.filter(([url]) => url === "/api/launch/named-env/bulk")).toHaveLength(1);
    });

    it("surfaces a failed gate batch to the queue after one POST", async () => {
      const client = new TestOpsClient({
        accessToken: fixtures.accessToken,
        projectId: fixtures.projectId,
        baseUrl: fixtures.endpoint,
      });
      AxiosMock.post.mockRejectedValue(axiosError(503, "0"));

      await expect(
        client.postQualityGateResults(123, [{ key: "limit", status: "failed", source: { type: "rule" } }]),
      ).rejects.toThrow();

      expect(AxiosMock.post).toHaveBeenCalledTimes(1);
    });
  });
});
