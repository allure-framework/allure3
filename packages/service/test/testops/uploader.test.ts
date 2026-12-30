import { PassThrough, Readable } from "node:stream";
import { text } from "node:stream/consumers";

import { Logger } from "@allurereport/cli-commons";
import {
  type AttachmentLink,
  CiType,
  type CiDescriptor,
  type GlobalAttachmentLink,
  type TestResult,
} from "@allurereport/core-api";
import { describe, expect, it, vi } from "vite-plus/test";

import { shouldRetryUpload } from "../../src/testops/errors.js";
import {
  TestOpsClient,
  type TestOpsFixtureResult,
  type TestOpsLaunch,
  TestOpsUploader,
} from "../../src/testops/index.js";
import { KnownError } from "../../src/utils/http.js";

const ci: CiDescriptor = {
  type: CiType.Local,
  detected: false,
  repoName: "",
  jobUid: "",
  jobUrl: "",
  jobName: "",
  jobRunUid: "",
  jobRunUrl: "",
  jobRunName: "",
  jobRunBranch: "",
  pullRequestName: "",
  pullRequestUrl: "",
};

const github: CiDescriptor = { ...ci, type: CiType.Github, detected: true };
const createClient = () => {
  const client = new TestOpsClient({ baseUrl: "https://example.com", accessToken: "test", projectId: "1" });
  vi.spyOn(client, "getLaunch").mockResolvedValue({ id: 1, closed: false } as TestOpsLaunch);
  return client;
};

const createUploader = (client: TestOpsClient) =>
  new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false);
const launch = { launchId: 1, launchName: "First launch", launchTags: [] };
const nextLaunch = { launchId: 2, launchName: "Second launch", launchTags: [] };
const reuseError = "Use a new TestOpsUploader and TestOpsClient for each launch";

const attachment = (id: string): GlobalAttachmentLink => ({
  id,
  name: id,
  originalFileName: id,
  ext: "",
  used: false,
  missed: false,
});

const result = (id: string) => ({ id, name: id }) as TestResult;
const baseSession = { id: 1, jobId: 2, jobRunId: 7, launchId: launch.launchId, projectId: 1 };
const resultOptions = () => ({
  queueName: "results",
  session: vi.fn(async () => ({ id: 1, jobId: 2, jobRunId: 3, launchId: 4, projectId: 5 })),
  attachmentsResolver: vi.fn(async () => []),
  fixturesResolver: vi.fn(async () => []),
});

describe("TestOpsUploader", () => {
  describe("workflow workers", () => {
    const workflowCi = {
      ...github,
      jobUid: "github:https%3A%2F%2Fgithub.com:owner%2Frepo:Validate",
      jobRunUid: "12345",
      jobRunName: "Validate #37",
    };
    const options = { launchName: "Validate", launchTags: ["ci"], workflow: { autoclose: true } };
    const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
    const job = { id: 17, externalId: workflowCi.jobUid, parameters: [] };
    const openLaunch = { id: 987, projectId: 42, closed: false } as TestOpsLaunch;
    const associationConflict = "Job run is already associated with another launch";
    const registrationError = (responseMessage: string, status = 409) =>
      new KnownError("Registration failed", status, {
        details: { method: "post", endpoint: "/api/upload/start", responseMessage },
      });
    const unavailable = { isAxiosError: true, response: { status: 503, headers: { "retry-after": "0" } } };
    const createWorker = (reopenClosedLaunch = false) => {
      const client = new TestOpsClient({ baseUrl: "https://example.com", accessToken: "test", projectId: "42" });
      const logger = new Logger("TestOpsUploader", "silent");
      const uploader = new TestOpsUploader(client, logger, reopenClosedLaunch);
      const createLaunch = vi.spyOn(client, "createLaunch").mockResolvedValue(openLaunch);
      const getExistingJob = vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
      const registerJobRun = vi.spyOn(client, "registerJobRun").mockResolvedValue(binding);
      const getLaunch = vi.spyOn(client, "getLaunch").mockResolvedValue(openLaunch);
      const createSession = vi.spyOn(client, "createSession").mockResolvedValue({ ...binding, id: 8 });
      return { client, logger, uploader, createLaunch, getExistingJob, registerJobRun, getLaunch, createSession };
    };

    const closedLaunch = { ...openLaunch, closed: true };
    const closed = new KnownError("Launch is closed", 400, {
      cause: { isAxiosError: true, response: { status: 400, headers: { "retry-after": "0" } } },
    });
    const recoveringWorker = (reopenClosedLaunch = true) => {
      const worker = createWorker(reopenClosedLaunch);
      const recovery: string[] = [];
      const lookup = vi.spyOn(worker.client, "getJobRunByUid").mockImplementation(async () => {
        recovery.push("lookup");
        return binding;
      });
      worker.getLaunch.mockImplementation(async (id) => {
        recovery.push(`get:${id}`);
        return closedLaunch;
      });
      const reopen = vi.spyOn(worker.client, "reopenLaunch").mockImplementation(async (id) => {
        recovery.push(`reopen:${id}`);
      });
      return { ...worker, recovery, lookup, reopen };
    };

    it.each(["none", "before", "after"])(
      "recovers before registration returns IDs (conflict: %s)",
      async (conflict) => {
        const { uploader, recovery, lookup, registerJobRun } = recoveringWorker();
        const descriptor = { ...workflowCi };
        const gitContext = vi.fn(() => undefined);
        if (conflict === "before") registerJobRun.mockRejectedValueOnce(registrationError(associationConflict));
        registerJobRun.mockImplementationOnce(async () => {
          descriptor.jobRunUid = "another-run";
          throw closed;
        });
        if (conflict === "after") registerJobRun.mockRejectedValueOnce(registrationError(associationConflict));
        registerJobRun.mockImplementationOnce(async () => {
          recovery.push("retry");
          return binding;
        });

        const started = await uploader.startUpload(descriptor, { ...options, gitContext });
        const [originalTarget, ...retries] = registerJobRun.mock.calls;

        expect(started).toBe(true);
        expect(lookup).toHaveBeenCalledExactlyOnceWith({ jobUid: workflowCi.jobUid, jobRunUid: workflowCi.jobRunUid });
        expect(gitContext).toHaveBeenCalledOnce();
        expect(recovery).toEqual(["lookup", "get:987", "reopen:987", "retry"]);
        expect(retries).toEqual(conflict === "none" ? [originalTarget] : [originalTarget, originalTarget]);
      },
    );

    it("checks registration against the recovered candidate", async () => {
      const { uploader, registerJobRun, createSession, reopen } = recoveringWorker();
      registerJobRun.mockRejectedValueOnce(closed).mockResolvedValueOnce({ ...binding, launchId: 321 });

      await uploader.startUpload(workflowCi, options);

      expect(reopen).toHaveBeenCalledExactlyOnceWith(987);
      expect(registerJobRun).toHaveBeenCalledTimes(2);
      expect(uploader.launchId).toBeUndefined();
      expect([uploader.started, createSession.mock.calls.length]).toEqual([false, 0]);
    });

    it("verifies a closed launch before preparing sessions", async () => {
      const { uploader, recovery, getLaunch, createSession } = recoveringWorker();
      getLaunch.mockResolvedValueOnce(closedLaunch);
      createSession.mockImplementationOnce(async () => {
        recovery.push("session");
        return { ...binding, id: 8 };
      });
      await uploader.startUpload(workflowCi, options);

      const prepared = await uploader.prepareUploadSession({}, true);

      expect(prepared.ready).toBe(true);
      expect(getLaunch.mock.calls).toEqual([[987], [987]]);
      expect(recovery).toEqual(["lookup", "get:987", "reopen:987", "session"]);
    });

    it.each(["base", "environment"])("recovers during %s session creation", async (kind) => {
      const { uploader, recovery, getLaunch, createSession } = recoveringWorker();
      const environment = { browser: "chrome" };
      getLaunch.mockResolvedValueOnce(openLaunch);
      createSession.mockRejectedValueOnce(closed).mockImplementationOnce(async () => {
        recovery.push("retry");
        return { ...binding, id: 8 };
      });
      await uploader.startUpload(workflowCi, options);

      const prepared = await uploader.prepareUploadSession(environment, kind === "base");
      if (kind === "environment") await uploader.environmentSession("qa", environment);
      const [originalTarget, retriedTarget] = createSession.mock.calls;

      expect(prepared.ready).toBe(true);
      expect(recovery).toEqual(["lookup", "get:987", "reopen:987", "retry"]);
      expect(originalTarget).toEqual([{ jobRunId: 456 }, environment]);
      expect(retriedTarget).toEqual(originalTarget);
    });

    it("makes a second closure during environment session creation non-retryable", async () => {
      const { uploader, createSession, reopen } = recoveringWorker();
      createSession.mockRejectedValue(closed);
      await uploader.startUpload(workflowCi, options);

      const failure = await uploader.environmentSession("qa", {}).catch((error: unknown) => error);

      expect(createSession).toHaveBeenCalledTimes(2);
      expect(reopen).toHaveBeenCalledOnce();
      expect(failure).toBeInstanceOf(Error);
      expect(shouldRetryUpload(failure)).toBe(false);
    });

    it.each([
      { phase: "queued upload", transientFailures: 0 },
      { phase: "deferred flush", transientFailures: 4 },
      { phase: "final flush attempt", transientFailures: 7 },
    ])("recovers during a $phase", async ({ transientFailures }) => {
      const { client, uploader, recovery } = recoveringWorker();
      const results = Array.from({ length: 101 }, (_, i) => result(`tr-${i}`));
      const post = vi
        .spyOn(client, "postTestResultsChunk")
        .mockImplementationOnce(async (_, batch) => new Map(batch.map(({ id }, index) => [id, index + 1])));
      for (let i = 0; i < transientFailures; i++) post.mockRejectedValueOnce(unavailable);
      post.mockRejectedValueOnce(closed).mockImplementationOnce(async () => {
        recovery.push("retry");
        return new Map([["tr-100", 101]]);
      });
      await uploader.startUpload(workflowCi, options);

      await uploader.uploadTestResults(results, [], {
        ...resultOptions(),
        session: async () => ({ ...binding, id: 8 }),
      });
      await uploader.finishUpload(workflowCi, "passed", true);
      const acknowledgedResultPosts = post.mock.calls.filter(([, batch]) => batch.some(({ id }) => id === "tr-0"));

      expect(recovery).toEqual(["lookup", "get:987", "reopen:987", "retry"]);
      expect(post.mock.calls.at(-1)).toEqual(post.mock.calls.at(-2));
      expect(acknowledgedResultPosts).toHaveLength(1);
      expect(uploader.hasUploadedTestResult("tr-100")).toBe(true);
    });

    it.each([401, 403, 409])(
      "refuses recovery on HTTP %i even when the response mentions a closed launch",
      async (status) => {
        const message = "Access denied for closed launch";
        const registration = recoveringWorker();
        registration.registerJobRun.mockRejectedValueOnce(new KnownError(message, status));
        const session = recoveringWorker();
        session.getLaunch.mockResolvedValueOnce(openLaunch);
        session.createSession.mockRejectedValueOnce(new KnownError(message, status));
        const upload = recoveringWorker();
        upload.getLaunch.mockResolvedValueOnce(openLaunch);
        const post = vi
          .spyOn(upload.client, "postGlobalErrors")
          .mockRejectedValueOnce({
            isAxiosError: true,
            response: { status, data: { message }, headers: { "retry-after": "0" } },
          })
          .mockResolvedValue(undefined);
        await session.uploader.startUpload(workflowCi, options);
        await upload.uploader.startUpload(workflowCi, options);
        await upload.uploader.prepareUploadSession({}, true);

        const started = await registration.uploader.startUpload(workflowCi, options);
        const prepared = await session.uploader.prepareUploadSession({}, true);
        await upload.uploader.uploadGlobalErrors([{ message: "error" }]);
        await upload.uploader.finishUpload(workflowCi, "failed", true);

        expect(started).toBe(false);
        expect(prepared.ready).toBe(false);
        expect(registration.registerJobRun).toHaveBeenCalledOnce();
        expect(session.createSession).toHaveBeenCalledOnce();
        expect(post).toHaveBeenCalledOnce();
        expect([...registration.recovery, ...session.recovery, ...upload.recovery]).toEqual([]);
      },
    );

    it.each([
      { reason: "missing lookup", run: undefined },
      { reason: "foreign project", run: { ...binding, projectId: 1 } },
      { reason: "foreign job", run: { ...binding, jobId: 1 } },
      { reason: "foreign run", run: { ...binding, jobRunId: 1 } },
      { reason: "foreign launch", run: { ...binding, launchId: 1 } },
      { reason: "wrong launch ID", launch: { ...closedLaunch, id: 1 } },
      { reason: "wrong launch project", launch: { ...closedLaunch, projectId: 1 } },
      { reason: "ambiguous state", launch: { ...closedLaunch, closed: undefined } },
      { reason: "auth failure", error: new KnownError("Forbidden", 403) },
      { reason: "transient lookup failure", error: unavailable },
      { reason: "opt-out", disabled: true },
    ])("refuses uncertain ownership: $reason", async (scenario) => {
      const { uploader, client, getLaunch, lookup, reopen, createLaunch } = recoveringWorker(!scenario.disabled);
      const post = vi.spyOn(client, "postGlobalErrors").mockRejectedValueOnce(closed).mockResolvedValue(undefined);
      getLaunch.mockResolvedValueOnce(openLaunch);
      if ("run" in scenario) lookup.mockResolvedValue(scenario.run);
      if (scenario.error) lookup.mockRejectedValue(scenario.error);
      if (scenario.launch) getLaunch.mockResolvedValue(scenario.launch as TestOpsLaunch);
      await uploader.startUpload(workflowCi, options);
      await uploader.prepareUploadSession({}, true);

      await uploader.uploadGlobalErrors([{ message: "error" }]);
      await uploader.finishUpload(workflowCi, "failed", true);

      expect(lookup).toHaveBeenCalledTimes(scenario.disabled ? 0 : 1);
      expect([reopen.mock.calls.length, createLaunch.mock.calls.length, post.mock.calls.length - 1]).toEqual([0, 0, 0]);
    });

    it("accepts a verified already-open launch", async () => {
      const { uploader, getLaunch, lookup, reopen, registerJobRun } = recoveringWorker();
      getLaunch.mockResolvedValue(openLaunch);
      registerJobRun.mockRejectedValueOnce(closed);

      const started = await uploader.startUpload(workflowCi, options);

      expect(started).toBe(true);
      expect(lookup).toHaveBeenCalledOnce();
      expect([reopen.mock.calls.length, registerJobRun.mock.calls.length - 1]).toEqual([0, 1]);
    });

    it.each(["success", "rejected reopen", "second closure"])("shares one recovery budget: %s", async (outcome) => {
      const { client, uploader, getLaunch, lookup, reopen } = recoveringWorker();
      const { promise, resolve } = Promise.withResolvers<void>();
      getLaunch.mockResolvedValueOnce(openLaunch);
      reopen.mockImplementation(async () => {
        await promise;
        if (outcome === "rejected reopen") throw unavailable;
      });
      const post = vi.spyOn(client, "postGlobalErrors").mockRejectedValueOnce(closed).mockRejectedValueOnce(closed);
      if (outcome === "second closure") post.mockRejectedValue(closed);
      else post.mockResolvedValue(undefined);
      const gates = vi.spyOn(client, "postQualityGateResults").mockRejectedValue(unavailable);
      await uploader.startUpload(workflowCi, options);
      await uploader.prepareUploadSession({}, true);
      await uploader.uploadQualityGateResults([{ key: "limit", status: "failed", source: { type: "rule" } }]);
      gates.mockClear().mockRejectedValue(closed);
      const errors = [{ message: "a" }, { message: "b" }];

      const uploads = errors.map((error) => uploader.uploadGlobalErrors([error]));
      await new Promise<void>((done) => setImmediate(done));
      resolve();
      await Promise.all(uploads);
      await uploader.finishUpload(workflowCi, "failed", true);

      expect(lookup).toHaveBeenCalledOnce();
      expect(reopen).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledTimes(outcome === "rejected reopen" ? 2 : 4);
      expect(gates).toHaveBeenCalledOnce();
      expect(uploader.pendingGlobalErrors(errors)).toEqual(outcome === "success" ? [] : errors);
    });

    it("does not bypass opt-out when the last queued attempt encounters a closed launch", async () => {
      const { client, uploader, getLaunch, lookup, reopen } = recoveringWorker(false);
      getLaunch.mockResolvedValueOnce(openLaunch);
      const post = vi.spyOn(client, "postGlobalErrors").mockResolvedValue(undefined);
      for (let i = 0; i < 3; i++) post.mockRejectedValueOnce(unavailable);
      post.mockRejectedValueOnce(closed);
      await uploader.startUpload(workflowCi, options);
      await uploader.prepareUploadSession({}, true);

      await uploader.uploadGlobalErrors([{ message: "error" }]);
      await uploader.finishUpload(workflowCi, "failed", true);

      expect(lookup).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledTimes(4);
    });

    it("joins the winner after one association conflict", async () => {
      const { client, uploader, createLaunch, getExistingJob, registerJobRun } = createWorker();
      const descriptor = { ...workflowCi };
      const tags = ["ci"];
      const context = {
        contextType: "branch" as const,
        repository: { providerType: "github" as const, name: "owner/repo" },
        commit: { hash: "a".repeat(40) },
      };
      const gitContext = vi.fn(() => context);
      getExistingJob.mockResolvedValue(job);
      registerJobRun.mockImplementationOnce(async () => {
        descriptor.jobRunUid = "another-run";
        tags.push("other");
        throw registrationError(associationConflict);
      });
      const first = [
        workflowCi,
        {
          job,
          launch: { name: "Validate", tags: ["ci"], autoclose: true, gitContext: context },
          parameters: { job: [], jobRun: [] },
        },
      ];

      const started = await uploader.startUpload(descriptor, { ...options, launchTags: tags, gitContext });
      const registrations = registerJobRun.mock.calls;

      expect(started).toBe(true);
      expect(createLaunch).not.toHaveBeenCalled();
      expect(getExistingJob).toHaveBeenCalledExactlyOnceWith(workflowCi);
      expect(registrations).toEqual([first, first]);
      expect(gitContext).toHaveBeenCalledTimes(1);
      expect(uploader.launchId).toBe(987);
      expect(uploader.launchUrl).toBe(client.launchUrlFor(987));
    });

    it.each([
      { reason: "explicit launch", target: { launchId: 987 }, expectedAttempts: 0 },
      { reason: "explicit run", target: { jobRunId: 456 }, expectedAttempts: 0 },
      { reason: "foreign job", existing: { ...job, externalId: "other" }, expectedAttempts: 0 },
      { reason: "invalid job", existing: { ...job, id: 0 }, expectedAttempts: 0 },
      { reason: "wrong project", response: { ...binding, projectId: 1 }, expectedAttempts: 1 },
      { reason: "wrong known job", existing: job, response: { ...binding, jobId: 18 }, expectedAttempts: 1 },
      { reason: "missing response", response: undefined, expectedAttempts: 1 },
      { reason: "missing job", response: { ...binding, jobId: undefined }, expectedAttempts: 1 },
      { reason: "missing run", response: { ...binding, jobRunId: undefined }, expectedAttempts: 1 },
      { reason: "zero launch", response: { ...binding, launchId: 0 }, expectedAttempts: 1 },
      { reason: "unsafe run", response: { ...binding, jobRunId: Number.MAX_SAFE_INTEGER + 1 }, expectedAttempts: 1 },
      { reason: "unrelated conflict", error: registrationError(`${associationConflict}!`), expectedAttempts: 1 },
      { reason: "wrong status", error: registrationError(associationConflict, 400), expectedAttempts: 1 },
      { reason: "repeated conflict", error: registrationError(associationConflict), expectedAttempts: 2 },
    ])("refuses an uncertain workflow start: $reason", async (scenario) => {
      const { uploader, createLaunch, getExistingJob, registerJobRun, logger } = createWorker();
      const log = vi.spyOn(logger, "error");
      const { existing, error, target, expectedAttempts } = scenario;
      getExistingJob.mockResolvedValue(existing);
      if ("response" in scenario) registerJobRun.mockResolvedValue(scenario.response);
      if (error) registerJobRun.mockRejectedValue(error);

      const started = await uploader.startUpload(workflowCi, { ...options, ...target });

      expect([started, uploader.started, uploader.launchId]).toEqual([false, false, undefined]);
      expect(uploader.launchUrl).toBeUndefined();
      expect(log).toHaveBeenCalled();
      expect(createLaunch).not.toHaveBeenCalled();
      expect(registerJobRun).toHaveBeenCalledTimes(expectedAttempts);
    });

    it("keeps global uploads bound to the verified workflow after the returned session is mutated", async () => {
      const { uploader, client } = createWorker();
      const errors = vi.spyOn(client, "postGlobalErrors").mockResolvedValue(undefined);
      const attachments = vi.spyOn(client, "postGlobalAttachments").mockResolvedValue(undefined);
      await uploader.startUpload(workflowCi, options);
      const prepared = await uploader.prepareUploadSession({}, true);
      if (!prepared.ready || !prepared.session) throw new Error("Expected a base session");
      prepared.session.jobRunId = 999;

      await uploader.uploadGlobalErrors([{ message: "error" }]);
      await uploader.uploadGlobalAttachments([attachment("log.txt")], async () => ({
        originalFileName: "log.txt",
        contentType: "text/plain",
        content: Buffer.from("log"),
      }));

      expect(errors.mock.calls[0]?.slice(0, 2)).toEqual([987, 456]);
      expect(attachments.mock.calls[0]?.slice(0, 2)).toEqual([987, 456]);
    });

    it("binds base and environment sessions to the shared run", async () => {
      const { uploader, client, createSession } = createWorker();
      createSession.mockResolvedValueOnce({ ...binding, id: 8 }).mockResolvedValueOnce({ ...binding, id: 9 });
      const post = vi.spyOn(client, "postGlobalErrors").mockResolvedValue(undefined);
      const postResults = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["a", 12]]));
      await uploader.startUpload(workflowCi, options);

      const prepared = await uploader.prepareUploadSession({}, true);
      const session = await uploader.environmentSession("qa", { browser: "chrome" });
      await uploader.uploadTestResults([result("a")], [], { ...resultOptions(), session: async () => session });
      await uploader.uploadGlobalErrors([{ message: "error" }]);
      const sessionBindings = createSession.mock.calls.map(([target]) => target);
      const globalTarget = post.mock.calls[0]?.slice(0, 2);

      expect(prepared).toEqual({ ready: true, session: { ...binding, id: 8 } });
      expect(session.id).toBe(9);
      expect(postResults).toHaveBeenCalledWith(9, [result("a")]);
      expect(sessionBindings).toEqual([{ jobRunId: 456 }, { jobRunId: 456 }]);
      expect(globalTarget).toEqual([987, 456]);
    });

    it.each([{ id: 1 }, { projectId: 1 }, { closed: undefined }, { closed: true }])(
      "refuses an unverified or closed launch: %j",
      async (override) => {
        const { uploader, client, getLaunch, createSession } = createWorker();
        const reopen = vi.spyOn(client, "reopenLaunch").mockResolvedValue(undefined);
        getLaunch.mockResolvedValue({ ...openLaunch, ...override } as TestOpsLaunch);
        await uploader.startUpload(workflowCi, options);

        const prepared = await uploader.prepareUploadSession({}, true);

        expect(prepared.ready).toBe(false);
        expect(reopen).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
      },
    );

    it("reuses the first session on a verified launch reassignment and uploads to the new launch", async () => {
      const { client, uploader, createSession } = createWorker();
      const moved = { ...binding, launchId: 321 };
      const lookup = vi.spyOn(client, "getJobRunByUid").mockResolvedValue(moved);
      const post = vi.spyOn(client, "postGlobalErrors").mockResolvedValue(undefined);
      const session = { ...moved, id: 8 };
      createSession.mockResolvedValue(session);
      await uploader.startUpload(workflowCi, options);

      const prepared = await uploader.prepareUploadSession({ os: "linux" }, true);
      await uploader.uploadGlobalErrors([{ message: "error" }]);

      expect(lookup).toHaveBeenCalledWith({ jobUid: workflowCi.jobUid, jobRunUid: workflowCi.jobRunUid });
      expect(createSession).toHaveBeenCalledOnce();
      expect(prepared).toEqual({ ready: true, session });
      expect(uploader.launchId).toBe(moved.launchId);
      expect(uploader.launchUrl).toBe(client.launchUrlFor(moved.launchId));
      expect(post).toHaveBeenCalledWith(moved.launchId, binding.jobRunId, expect.any(Array), expect.any(Function));
    });

    it("rejects a second launch change during first-session recovery", async () => {
      const { client, uploader, createSession } = createWorker();
      const moved = { ...binding, launchId: 321 };
      const lookup = vi.spyOn(client, "getJobRunByUid").mockResolvedValue({ ...binding, launchId: 654 });
      createSession.mockResolvedValue({ ...moved, id: 8 });
      await uploader.startUpload(workflowCi, options);

      await expect(uploader.environmentSession("qa", {})).rejects.toThrow("Invalid TestOps workflow binding");

      expect(lookup).toHaveBeenCalledOnce();
      expect(uploader.launchId).toBe(binding.launchId);
    });

    it("pins the launch after the first environment session", async () => {
      const { client, uploader, createSession } = createWorker();
      const moved = { ...binding, launchId: 321 };
      const lookup = vi.spyOn(client, "getJobRunByUid").mockResolvedValue(moved);
      await uploader.startUpload(workflowCi, options);
      await uploader.environmentSession("prod", {});
      createSession.mockResolvedValue({ ...moved, id: 9 });

      await expect(uploader.environmentSession("qa", {})).rejects.toThrow("Invalid TestOps workflow binding");

      expect(lookup).not.toHaveBeenCalled();
    });

    it("pins the launch when categories are written before the first environment session", async () => {
      const { client, uploader, createSession } = createWorker();
      const moved = { ...binding, launchId: 321 };
      vi.spyOn(client, "createLaunchCategoriesBulk").mockResolvedValue([]);
      const lookup = vi.spyOn(client, "getJobRunByUid").mockResolvedValue(moved);
      createSession.mockResolvedValue({ ...moved, id: 8 });
      await uploader.startUpload(workflowCi, options);
      await uploader.createLaunchCategories([{ externalId: "a", name: "A" }]);

      await expect(uploader.environmentSession("qa", {})).rejects.toThrow("Invalid TestOps workflow binding");

      expect(lookup).not.toHaveBeenCalled();
    });

    it.each([{ projectId: 1 }, { jobId: 1 }, { jobRunId: 1 }, { launchId: 0 }, { id: 0 }, { id: 1.5 }])(
      "rejects a foreign session: %j",
      async (override) => {
        const { client, uploader, createSession } = createWorker();
        const lookup = vi.spyOn(client, "getJobRunByUid").mockResolvedValue(binding);
        const foreign = { ...binding, launchId: 321, id: 8, ...override };
        createSession.mockResolvedValueOnce(foreign).mockResolvedValueOnce(foreign);
        await uploader.startUpload(workflowCi, options);

        const prepared = await uploader.prepareUploadSession({}, true);
        const environmentSession = uploader.environmentSession("qa", {});

        expect(prepared.ready).toBe(false);
        await expect(environmentSession).rejects.toThrow();
        expect(lookup).not.toHaveBeenCalled();
        await expect(uploader.environmentSession("qa", {})).resolves.toEqual({ ...binding, id: 8 });
      },
    );

    it.each([{ jobRunId: 123 }, { id: 0 }])(
      "rejects a foreign or invalid result callback session: %j",
      async (override) => {
        const { client, uploader } = createWorker();
        const post = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["a", 12]]));
        const session = vi.fn(async () => ({ ...binding, id: 8, ...override }));
        await uploader.startUpload(workflowCi, options);

        await uploader.uploadTestResults([result("a")], [], { ...resultOptions(), session });

        expect(session).toHaveBeenCalledOnce();
        expect(post).not.toHaveBeenCalled();
        expect(uploader.hasUploadedTestResult("a")).toBe(false);
      },
    );

    it.each([true, false])("flushes without stopping siblings (autoclose: %s)", async (autoclose) => {
      const { client, logger, uploader } = createWorker();
      const events: string[] = [];
      const info = vi.spyOn(logger, "info");
      const complete = vi.spyOn(client, "completeJobRun").mockResolvedValue(undefined);
      const poll = vi.spyOn(client, "checkLaunchProgress").mockResolvedValue(true);
      const close = vi.spyOn(client, "closeLaunch").mockResolvedValue(undefined);
      const post = vi.spyOn(client, "postGlobalErrors").mockRejectedValue(unavailable);
      await uploader.startUpload(workflowCi, { ...options, workflow: { autoclose } });
      await uploader.prepareUploadSession({}, true);
      await uploader.uploadGlobalErrors([{ message: "error" }]);
      const { promise, resolve } = Promise.withResolvers<void>();
      post.mockImplementationOnce(async () => {
        await promise;
        events.push("flushed");
      });

      const finish = uploader.finishUpload(workflowCi, "failed", autoclose).then(() => events.push("returned"));
      await new Promise<void>((done) => setImmediate(done));
      resolve();
      await finish;
      await uploader.finishUpload(workflowCi, "failed", autoclose);

      expect(events).toEqual(["flushed", "returned"]);
      expect(uploader.started).toBe(false);
      expect(info).toHaveBeenCalledWith(expect.stringContaining(client.launchUrlFor(987)));
      expect([complete.mock.calls.length, poll.mock.calls.length, close.mock.calls.length]).toEqual([0, 0, 0]);
    });

    it.each(["pending", "terminal"])("reports a %s upload at worker finish", async (failure) => {
      const { client, logger, uploader } = createWorker();
      const error = vi.spyOn(logger, "error");
      const queueName = "global-errors";
      vi.spyOn(client, "completeJobRun").mockResolvedValue(undefined);
      vi.spyOn(client, "postGlobalErrors").mockRejectedValue(
        failure === "pending" ? unavailable : new Error("terminal"),
      );
      await uploader.startUpload(workflowCi, options);
      await uploader.prepareUploadSession({}, true);
      await uploader.uploadGlobalErrors([{ message: "error" }]);
      error.mockClear();

      await uploader.finishUpload(workflowCi, "failed", false);
      const loggedErrors = error.mock.calls.map(([message]) => message);

      expect(loggedErrors).toContainEqual(expect.stringContaining(queueName));
    });
  });

  it("shares named IDs across a chunk retry and a gate without conflating display names", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const environments = ["a", "b"].map((id) => ({ id, name: "Shared" }));
    const results = environments.map(({ id }) => ({ ...result(id), environment: id }));
    const create = vi.spyOn(client, "createNamedEnvs").mockResolvedValue([
      { externalId: "b", id: 42 },
      { externalId: "a", id: 41 },
    ]);
    const post = vi
      .spyOn(client, "postTestResultsChunk")
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 503, headers: { "retry-after": "0" } } })
      .mockResolvedValue(
        new Map([
          ["a", 1],
          ["b", 2],
        ]),
      );
    const gates = vi.spyOn(client, "postQualityGateResults").mockResolvedValue(undefined);

    await uploader.startUpload(ci, launch);
    await uploader.uploadTestResults(results, environments, resultOptions());
    await uploader.uploadQualityGateResults([
      { key: "limit", status: "failed", source: { type: "rule" }, environment: "b" },
    ]);

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(launch.launchId, environments);
    expect(post.mock.calls[1][1].map((tr) => tr.namedEnv?.id)).toEqual([41, 42]);
    expect(gates.mock.calls[0][1][0].namedEnvId).toBe(42);
  });

  it("registers unlisted environments once across snapshots and skips results without an environment", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const create = vi.spyOn(client, "createNamedEnvs").mockResolvedValue([{ externalId: "qa", id: 7 }]);
    const post = vi
      .spyOn(client, "postTestResultsChunk")
      .mockImplementation(async (_, trs) => new Map(trs.map(({ id }, i) => [id, i + 1])));
    const qa = (id: string) => ({ ...result(id), environment: "qa" });

    await uploader.startUpload(ci, launch);
    await uploader.uploadTestResults([qa("a"), qa("b"), result("c")], [], resultOptions());
    await uploader.uploadTestResults([qa("d")], [], resultOptions());

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(launch.launchId, [{ id: "qa", name: "qa" }]);
    expect(post.mock.calls.flatMap(([, trs]) => trs.map((tr) => tr.namedEnv?.id))).toEqual([7, 7, undefined, 7]);
  });

  it("keeps distinct gate key and environment pairs containing hyphens", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const post = vi.spyOn(client, "postQualityGateResults").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);

    await uploader.uploadQualityGateResults([
      { key: "a-b", environment: "c", status: "failed", source: { type: "rule" } },
      { key: "a", environment: "b-c", status: "failed", source: { type: "rule" } },
    ]);

    expect(post.mock.calls[0][1]).toHaveLength(2);
  });

  it.each([0, -1, 1.5, 6, NaN, Infinity])("rejects invalid upload concurrency %s", (limit) => {
    expect(() => new TestOpsUploader(createClient(), new Logger("TestOpsUploader", "silent"), false, limit)).toThrow(
      "limit must be an integer from 1 to 5",
    );
  });

  it.each([undefined, 2, 5])("bounds concurrent detail jobs with limit %s", async (limit) => {
    const client = createClient();
    const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), false, limit);
    const results = Array.from({ length: 6 }, (_, i) => result(String(i)));
    vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map(results.map(({ id }, i) => [id, i + 1])));
    let active = 0;
    let peak = 0;
    const attachmentsResolver = async () => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return [];
    };

    await uploader.uploadTestResults(results, [], { ...resultOptions(), attachmentsResolver });

    expect(peak).toBe(limit ?? 1);
  });

  it("projects result and fixture steps without mutating the snapshot", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const post = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["a", 12]]));
    const fixtures = vi.spyOn(client, "postFixtures").mockResolvedValue(undefined);
    const kept = { type: "attachment", link: { id: "kept" } };
    const steps = [
      { type: "step", name: "bad\u0000step", steps: [{ type: "attachment", link: { id: "removed" } }] },
      kept,
    ];
    const tr = { ...result("a"), steps } as TestResult;
    const options = resultOptions();
    const fixturesResolver = async () =>
      [
        { id: "invalid", type: "BEFORE", name: "bad\u0000name" },
        { id: "valid", type: "AFTER", name: "teardown", steps },
      ] as TestOpsFixtureResult[];

    await uploader.uploadTestResults([tr], [], { ...options, fixturesResolver });

    expect(tr.steps).toHaveLength(2);
    expect(post).toHaveBeenCalledWith(1, [{ ...tr, steps: [kept] }]);
    expect(options.attachmentsResolver).toHaveBeenCalledWith({ ...tr, steps: [kept] });
    expect(fixtures).toHaveBeenCalledWith(12, [{ id: "valid", type: "AFTER", name: "teardown", steps: [kept] }]);
  });

  it("continues after a failed file batch and keeps the acknowledgement on fixture failure", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const post = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["a", 12]]));
    const attachments = vi
      .spyOn(client, "postAttachments")
      .mockRejectedValueOnce(new Error("file failure"))
      .mockResolvedValue(undefined);
    const fixtures = vi.spyOn(client, "postFixtures").mockRejectedValue(new Error("fixture failure"));
    const options = {
      ...resultOptions(),
      attachmentsResolver: async () =>
        Array.from({ length: 101 }, (_, i) => ({
          originalFileName: String(i),
          contentType: "text/plain",
          content: Buffer.from("data"),
        })),
      fixturesResolver: async () => [{ name: "setup", type: "BEFORE" } as TestOpsFixtureResult],
    };

    await uploader.uploadTestResults([result("a")], [], options);
    await uploader.uploadTestResults([result("a")], [], options);

    expect(attachments.mock.calls.map(([, files]) => files.length)).toEqual([100, 1]);
    expect(fixtures).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("logs resolver failures without retrying the acknowledged result", async () => {
    const client = createClient();
    const logger = new Logger("TestOpsUploader", "silent");
    const error = vi.spyOn(logger, "error");
    const uploader = new TestOpsUploader(client, logger, false);
    vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["a", 12]]));
    const options = resultOptions();
    options.attachmentsResolver.mockRejectedValue(new Error("attachment failure"));
    options.fixturesResolver.mockRejectedValue(new Error("fixture failure"));

    await uploader.uploadTestResults([result("a")], [], options);

    expect(error).toHaveBeenCalledWith("Failed to upload attachments for result 12: attachment failure");
    expect(error).toHaveBeenCalledWith("Failed to upload fixtures for result 12: fixture failure");
    expect(uploader.hasUploadedTestResult("a")).toBe(true);
  });

  it("excludes results acknowledged while acquiring a session", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const post = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(new Map([["shared", 1]]));
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = resultOptions();
    slow.session.mockImplementation(async () => {
      await waiting;
      return baseSession;
    });

    const first = uploader.uploadTestResults([result("shared"), result("other")], [], slow);
    await uploader.uploadTestResults([result("shared")], [], resultOptions());
    release();
    await first;

    expect(post.mock.calls.map(([, items]) => items.map(({ id }) => id))).toEqual([["shared"], ["other"]]);
  });

  it("counts each acknowledgement once across a later chunk retry", async () => {
    const client = createClient();
    const logger = new Logger("TestOpsUploader", "silent");
    const info = vi.spyOn(logger, "info");
    const uploader = new TestOpsUploader(client, logger, false);
    const options = resultOptions();
    const results = Array.from({ length: 101 }, (_, i) => result(`tr-${i}`));
    const chunks: string[][] = [];
    vi.spyOn(client, "postTestResultsChunk").mockImplementation(async (_, trs) => {
      chunks.push(trs.map(({ id }) => id));
      if (chunks.length === 2) throw { isAxiosError: true, response: { status: 503, headers: { "retry-after": "0" } } };
      return new Map(trs.map(({ id }, i) => [id, i + 1]));
    });

    await uploader.uploadTestResults(results, [], options);

    expect(chunks.map((ids) => ids.length)).toEqual([100, 1, 1]);
    expect(chunks.slice(1)).toEqual([["tr-100"], ["tr-100"]]);
    expect(options.session).toHaveBeenCalledTimes(2);
    expect(options.attachmentsResolver).toHaveBeenCalledTimes(101);
    expect(info).toHaveBeenCalledWith("Uploaded 101 test results");
  });

  it("reports incomplete acknowledgements and keeps the launch open without replaying the batch", async () => {
    const client = createClient();
    const logger = new Logger("TestOpsUploader", "silent");
    const error = vi.spyOn(logger, "error");
    const uploader = new TestOpsUploader(client, logger, false);
    const options = resultOptions();
    vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
    vi.spyOn(client, "registerJobRun").mockResolvedValue({ projectId: 1, launchId: 1, jobRunId: 7 });
    const post = vi.spyOn(client, "postTestResultsChunk").mockResolvedValue(
      new Map([
        ["a", 12],
        ["unknown", 99],
      ]),
    );
    const complete = vi.spyOn(client, "completeJobRun").mockResolvedValue(undefined);
    vi.spyOn(client, "checkLaunchProgress").mockResolvedValue(true);
    const close = vi.spyOn(client, "closeLaunch").mockResolvedValue(undefined);
    await uploader.startUpload(github, launch);

    await uploader.uploadTestResults([result("a"), result("b")], [], options);
    await uploader.finishUpload(github, "passed", true);

    expect(error).toHaveBeenCalledWith(
      "Failed to upload test results: TestOps did not acknowledge 1 of 2 test results",
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(options.attachmentsResolver).toHaveBeenCalledExactlyOnceWith(result("a"));
    expect(uploader.hasUploadedTestResult("a")).toBe(true);
    expect(uploader.hasUploadedTestResult("b")).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("retries only the result missing a remote ID on the next snapshot", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const results = [result("a"), result("b")];
    const post = vi
      .spyOn(client, "postTestResultsChunk")
      .mockResolvedValueOnce(
        new Map([
          ["a", 12],
          ["unknown", 99],
        ]),
      )
      .mockResolvedValueOnce(new Map([["b", 13]]));
    const details = vi.spyOn(client, "postAttachments").mockResolvedValue(undefined);
    const options = {
      ...resultOptions(),
      attachmentsResolver: async () => ({
        originalFileName: "file",
        contentType: "text/plain",
        content: Buffer.from("data"),
      }),
    };

    await uploader.uploadTestResults(results, [], options);
    await uploader.uploadTestResults(results, [], options);
    await uploader.uploadTestResults(results, [], options);

    expect(post.mock.calls.map(([, trs]) => trs.map(({ id }) => id))).toEqual([["a", "b"], ["b"]]);
    expect(options.session).toHaveBeenCalledTimes(2);
    expect(details.mock.calls.map(([id]) => id)).toEqual([12, 13]);
    expect(uploader.hasUploadedTestResult("unknown")).toBe(false);
    expect(uploader.hasUploadedTestResult("b")).toBe(true);
  });

  it.each(["errors", "attachments"])("keeps the launch open when global %s lack a base session", async (kind) => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "checkLaunchProgress").mockResolvedValue(true);
    const close = vi.spyOn(client, "closeLaunch").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, false);

    if (kind === "errors") {
      await uploader.uploadGlobalErrors([{ message: "failure" }]);
    } else {
      await uploader.uploadGlobalAttachments([attachment("file")], async () => ({
        originalFileName: "file",
        contentType: "text/plain",
        content: Buffer.from("data"),
      }));
    }
    await uploader.finishUpload(ci, "failed", true);

    expect(close).not.toHaveBeenCalled();
  });

  it("reads getter-backed global attachment fields", async () => {
    class File {
      originalFileName = "original";
      get content() {
        return Buffer.from("data");
      }
      get contentLength() {
        return 4;
      }
      get contentType() {
        return "text/plain";
      }
    }
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const post = vi.spyOn(client, "postGlobalAttachments").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);

    await uploader.uploadGlobalAttachments([attachment("file")], async () => new File());

    expect(post.mock.calls[0][2]).toEqual([
      {
        originalFileName: "file",
        content: Buffer.from("data"),
        contentLength: 4,
        contentType: "text/plain",
      },
    ]);
  });

  it("reads getter-backed quality gate fields", async () => {
    class Gate {
      status = "failed" as const;
      source = { type: "rule" as const };
      get key() {
        return "limit";
      }
      get details() {
        return { message: "failure" };
      }
    }
    const client = createClient();
    const uploader = createUploader(client);
    const post = vi.spyOn(client, "postQualityGateResults").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);

    await uploader.uploadQualityGateResults([new Gate()]);

    expect(post.mock.calls[0][1][0]).toMatchObject({ key: "limit", details: { message: "failure" } });
  });

  it("skips unresolved files and counts pending links for pacing", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const missing = attachment("missing");
    const unnamed = { ...attachment("file"), name: "" };
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const post = vi.spyOn(client, "postGlobalAttachments").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);
    const file = { originalFileName: "fallback.txt", contentType: "text/plain", content: Buffer.from("data") };
    const resolve = async (link: AttachmentLink) => (link.id === missing.id ? undefined : file);

    await uploader.uploadGlobalAttachments([missing], resolve);
    await uploader.uploadGlobalAttachments([missing, unnamed], resolve);

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(1, 7, [file], 2, expect.any(Function));
    expect(uploader.pendingGlobalAttachments([missing, unnamed])).toEqual([missing]);
  });

  it("preserves flowing stream bytes while resolving the next global attachment", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const links = [attachment("first"), attachment("second")];
    const stream = new PassThrough();
    stream.resume();
    let uploaded = "";
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    vi.spyOn(client, "postGlobalAttachments").mockImplementation(async (_launchId, _jobRunId, files) => {
      if (files[0].content instanceof Readable) uploaded = await text(files[0].content);
    });
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);

    await uploader.uploadGlobalAttachments(links, async (link) => {
      if (link === links[1]) {
        stream.end("payload");
        await new Promise<void>((resolve) => setImmediate(resolve));
        return undefined;
      }
      return { originalFileName: link.id, contentType: "text/plain", content: stream };
    });

    expect(uploaded).toBe("payload");
  });

  it("aborts a global batch when a stream fails while resolving the next attachment", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const links = [attachment("first"), attachment("second")];
    const streams = [Readable.from(["first"]), Readable.from(["second"])];
    const failure = new Error("file read failed");
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const post = vi.spyOn(client, "postGlobalAttachments").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);

    await uploader.uploadGlobalAttachments(links, async (link) => {
      if (link === links[1]) {
        streams[0].destroy(failure);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return {
        originalFileName: link.id,
        contentType: "text/plain",
        content: link === links[0] ? streams[0] : streams[1],
      };
    });

    expect(streams[0].errored).toBe(failure);
    expect(post).not.toHaveBeenCalled();
    expect(streams.every((stream) => stream.destroyed)).toBe(true);
    expect(uploader.pendingGlobalAttachments(links)).toEqual(links);
  });

  it("resolves fresh streams and keeps the base job on deferred global uploads", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const link = attachment("log.txt");
    vi.spyOn(client, "createSession")
      .mockResolvedValueOnce(baseSession)
      .mockResolvedValue({ ...baseSession, id: 2, jobRunId: 8 });
    const post = vi.spyOn(client, "postGlobalAttachments").mockImplementation(async () => {
      if (post.mock.calls.length <= 4)
        throw { isAxiosError: true, response: { status: 503, headers: { "retry-after": "0" } } };
    });
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);

    await uploader.uploadGlobalAttachments([link], async () => ({
      originalFileName: "raw",
      contentType: "text/plain",
      content: Readable.from(["log"]),
    }));
    await uploader.prepareUploadSession({}, false);
    await uploader.environmentSession("chrome", { browser: "chrome" });
    await uploader.finishUpload(ci, "passed", false);

    expect(new Set(post.mock.calls.map(([, , files]) => files[0].content)).size).toBe(5);
    expect(post.mock.calls.map(([, jobRunId]) => jobRunId)).toEqual([7, 7, 7, 7, 7]);
    expect(post).toHaveBeenLastCalledWith(
      1,
      7,
      [expect.objectContaining({ originalFileName: "log.txt" })],
      1,
      expect.any(Function),
    );
    expect(uploader.pendingGlobalAttachments([link])).toEqual([]);
  });

  it("keeps category order across the bulk boundary", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const items = Array.from({ length: 1001 }, (_, i) => ({ externalId: String(i), name: "category " + i }));
    const post = vi
      .spyOn(client, "createLaunchCategoriesBulk")
      .mockImplementation(async (_, batch) => batch.map(({ externalId }) => ({ externalId, id: Number(externalId) })));
    await uploader.startUpload(ci, launch);

    const created = await uploader.createLaunchCategories(items);

    expect(post.mock.calls.map(([, batch]) => batch.length)).toEqual([1000, 1]);
    expect(created.map((item) => item.externalId)).toEqual(items.map((item) => item.externalId));
  });

  it.each([503, 423])(
    "delivers deferred global errors and attachments before closing after HTTP %i",
    async (status) => {
      const client = createClient();
      const uploader = createUploader(client);
      const events: string[] = [];
      const firstError = { message: "first" };
      const secondError = { message: "second" };
      const firstAttachment = attachment("first.txt");
      const secondAttachment = attachment("second.txt");
      const failure = { isAxiosError: true, response: { status, headers: { "retry-after": "0" } } };
      let available = false;
      vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
      vi.spyOn(client, "postGlobalErrors").mockImplementation(async (_launchId, _jobRunId, errors) => {
        if (!available) {
          throw failure;
        }
        events.push(...errors.map((error) => `error: ${error.message}`));
      });
      vi.spyOn(client, "postGlobalAttachments").mockImplementation(async (_launchId, _jobRunId, files) => {
        if (!available) {
          throw failure;
        }
        events.push(...files.map((file) => `attachment: ${file.originalFileName}`));
      });
      vi.spyOn(client, "checkLaunchProgress").mockResolvedValue(true);
      vi.spyOn(client, "closeLaunch").mockImplementation(async () => {
        events.push("closed");
      });
      const resolveAttachment = async (link: AttachmentLink) => ({
        originalFileName: link.id,
        contentType: "text/plain",
        content: Buffer.from(link.id),
      });

      await uploader.startUpload(ci, launch);
      await uploader.prepareUploadSession({}, true);
      await uploader.uploadGlobalErrors([firstError]);
      await uploader.uploadGlobalAttachments([firstAttachment], resolveAttachment);
      available = true;
      await uploader.uploadGlobalErrors([secondError]);
      await uploader.uploadGlobalAttachments([secondAttachment], resolveAttachment);
      // A later store snapshot can include items submitted in a previous cycle.
      await uploader.uploadGlobalErrors([secondError]);
      await uploader.uploadGlobalAttachments([secondAttachment], resolveAttachment);
      await uploader.finishUpload(ci, "passed", true);

      expect(events.at(-1)).toBe("closed");
      expect(events.slice(0, -1).sort()).toEqual([
        "attachment: first.txt",
        "attachment: second.txt",
        "error: first",
        "error: second",
      ]);
      expect(uploader.pendingGlobalErrors([firstError, secondError])).toEqual([]);
      expect(uploader.pendingGlobalAttachments([firstAttachment, secondAttachment])).toEqual([]);
    },
  );

  it("reports upload progress through the supplied logger", async () => {
    const client = createClient();
    const logger = new Logger("caller", "silent");
    const info = vi.spyOn(logger, "info");
    const uploader = new TestOpsUploader(client, logger, false);
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    vi.spyOn(client, "postGlobalErrors").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);
    await uploader.prepareUploadSession({}, true);
    info.mockClear();

    await uploader.uploadGlobalErrors([{ message: "error" }]);

    expect(info.mock.calls).toEqual([
      ["Uploading global errors: 0/1 request uploaded"],
      ["Uploading global errors: 1/1 request uploaded"],
    ]);
  });

  it("binds a locally triggered job run to its returned launch and requested job", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
    vi.spyOn(client, "registerJobRun").mockResolvedValue({ projectId: 1, launchId: 123 });
    const createSession = vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const completeJobRun = vi.spyOn(client, "completeJobRun").mockResolvedValue(undefined);
    const getLaunch = vi.spyOn(client, "getLaunch");

    const started = await uploader.startUpload(ci, { ...launch, jobRunId: 7 });
    await uploader.prepareUploadSession({ Browser: "chrome" }, true);
    await uploader.finishUpload(ci, "passed", false);
    expect(started).toBe(true);
    expect(uploader.launchId).toBe(123);
    expect(getLaunch).toHaveBeenCalledWith(123);
    expect(createSession).toHaveBeenCalledWith({ jobRunId: 7 }, { Browser: "chrome" });
    expect(completeJobRun).not.toHaveBeenCalled();
    expect(uploader.started).toBe(false);
    expect(uploader.launchUrl).toBe("https://example.com/launch/123");
  });

  it("rejects job registration without a launch", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
    vi.spyOn(client, "registerJobRun").mockResolvedValue(undefined);
    const started = await uploader.startUpload(ci, { ...launch, jobRunId: 7 });
    expect(started).toBe(false);
    expect(uploader.launchId).toBeUndefined();
  });

  it.each([true, false])("checks a closed manual launch before environment sessions (reopen: %s)", async (reopen) => {
    const client = createClient();
    const uploader = new TestOpsUploader(client, new Logger("TestOpsUploader", "silent"), reopen);
    const getLaunch = vi.spyOn(client, "getLaunch").mockResolvedValue({ id: 1, closed: true } as TestOpsLaunch);
    const reopenLaunch = vi.spyOn(client, "reopenLaunch").mockResolvedValue(undefined);
    const createSession = vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const lookup = vi.spyOn(client, "getExistingJob");
    await uploader.startUpload(ci, launch);
    const prepared = await uploader.prepareUploadSession({}, false);
    if (prepared.ready) {
      await uploader.environmentSession("qa", {});
      await uploader.environmentSession("qa", {});
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(prepared.ready).toBe(reopen);
    expect(getLaunch).toHaveBeenCalledTimes(1);
    expect(reopenLaunch).toHaveBeenCalledTimes(Number(reopen));
    expect(createSession).toHaveBeenCalledTimes(Number(reopen));
  });

  it("resumes a failed progress check on a second finish call", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "checkLaunchProgress").mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
    const close = vi.spyOn(client, "closeLaunch").mockResolvedValue(undefined);
    await uploader.startUpload(ci, launch);

    await expect(uploader.finishUpload(ci, "passed", true)).rejects.toThrow("offline");
    await uploader.finishUpload(ci, "passed", true);
    await uploader.finishUpload(ci, "passed", true);

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("completes CI after flush and closes only a ready launch", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const events: string[] = [];
    vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
    vi.spyOn(client, "registerJobRun").mockResolvedValue({ projectId: 1, launchId: 1, jobRunId: 7 });
    vi.spyOn(client, "createSession").mockResolvedValue(baseSession);
    const post = vi.spyOn(client, "postGlobalErrors").mockImplementation(async () => {
      if (post.mock.calls.length <= 4)
        throw { isAxiosError: true, response: { status: 503, headers: { "retry-after": "0" } } };
      events.push("flushed");
    });
    vi.spyOn(client, "completeJobRun").mockImplementation(async () => {
      events.push("completed");
    });
    const checkLaunchProgress = vi.spyOn(client, "checkLaunchProgress").mockImplementation(async () => {
      events.push("progress");
      return true;
    });
    vi.spyOn(client, "closeLaunch").mockImplementation(async () => {
      events.push("closed");
    });
    await uploader.startUpload(github, launch);
    await uploader.prepareUploadSession({}, true);
    await uploader.uploadGlobalErrors([{ message: "error" }]);
    await uploader.finishUpload(github, "passed", true);
    await uploader.finishUpload(github, "passed", true);

    expect(checkLaunchProgress).toHaveBeenCalledWith(1);
    expect(events).toEqual(["flushed", "completed", "progress", "closed"]);
  });

  it("rejects a concurrent start without replacing the first launch", async () => {
    const client = createClient();
    const uploader = createUploader(client);

    const firstStart = uploader.startUpload(ci, launch);
    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);

    await expect(firstStart).resolves.toBe(true);
    expect(uploader.launchId).toBe(launch.launchId);
  });

  it("rejects reuse of the uploader or its client after finalization", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    await expect(uploader.startUpload(ci, launch)).resolves.toBe(true);
    await uploader.finishUpload(ci, "passed", false);

    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    await expect(createUploader(client).startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    expect(uploader.launchId).toBe(launch.launchId);

    const nextClient = createClient();
    const nextUploader = createUploader(nextClient);
    await expect(nextUploader.startUpload(ci, nextLaunch)).resolves.toBe(true);
    expect(nextUploader.launchId).toBe(nextLaunch.launchId);
  });

  it("requires a fresh client after a start fails during registration", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "getExistingJob").mockResolvedValue(undefined);
    vi.spyOn(client, "registerJobRun").mockRejectedValueOnce(new Error("Registration unavailable"));

    await expect(uploader.startUpload(github, launch)).resolves.toBe(false);
    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    expect(uploader.started).toBe(false);
    expect(uploader.launchUrl).toBeUndefined();
    expect(uploader.launchId).toBeUndefined();
  });
});
