import { Logger } from "@allurereport/cli-commons";
import {
  type AttachmentLink,
  CiType,
  type CiDescriptor,
  type GlobalAttachmentLink,
  type TestResult,
} from "@allurereport/core-api";
import { describe, expect, it, vi } from "vite-plus/test";

import { TestOpsClient, type TestOpsFixtureResult, TestOpsUploader } from "../../src/testops/index.js";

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

const createClient = () => new TestOpsClient({ baseUrl: "https://example.com", accessToken: "test", projectId: "1" });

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
const resultOptions = () => ({
  queueName: "results",
  session: vi.fn(async () => ({ id: 1, jobId: 2, jobRunId: 3, launchId: 4, projectId: 5 })),
  attachmentsResolver: vi.fn(async () => []),
  fixturesResolver: vi.fn(async () => []),
});

describe("TestOpsUploader", () => {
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
      vi.spyOn(client, "uploadGlobalErrors").mockImplementation(async (errors) => {
        if (!available) {
          throw failure;
        }
        events.push(...errors.map((error) => `error: ${error.message}`));
      });
      vi.spyOn(client, "uploadGlobalAttachments").mockImplementation(async ({ attachments, attachmentsResolver }) => {
        if (!available) {
          throw failure;
        }
        const files = await Promise.all(attachments.map(attachmentsResolver));
        events.push(...files.map((file) => `attachment: ${file?.originalFileName}`));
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
    vi.spyOn(client, "uploadGlobalErrors").mockResolvedValue(undefined);

    await uploader.uploadGlobalErrors([{ message: "error" }]);

    expect(info.mock.calls).toEqual([
      ["Uploading global errors: 0/1 request uploaded"],
      ["Uploading global errors: 1/1 request uploaded"],
    ]);
  });

  it("rejects a concurrent start without replacing the first launch", async () => {
    const client = createClient();
    const uploader = createUploader(client);

    const firstStart = uploader.startUpload(ci, launch);
    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);

    await expect(firstStart).resolves.toBe(true);
    expect(client.launchId).toBe(launch.launchId);
  });

  it("rejects reuse of the uploader or its client after finalization", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    await expect(uploader.startUpload(ci, launch)).resolves.toBe(true);
    await uploader.finishUpload(ci, "passed", false);

    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    await expect(createUploader(client).startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    expect(client.launchId).toBe(launch.launchId);

    const nextClient = createClient();
    await expect(createUploader(nextClient).startUpload(ci, nextLaunch)).resolves.toBe(true);
    expect(nextClient.launchId).toBe(nextLaunch.launchId);
  });

  it("requires a fresh client after a start fails during registration", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    vi.spyOn(client, "startUpload").mockRejectedValueOnce(new Error("Registration unavailable"));

    await expect(uploader.startUpload(ci, launch)).resolves.toBe(false);
    await expect(uploader.startUpload(ci, nextLaunch)).rejects.toThrow(reuseError);
    expect(client.launchId).toBe(launch.launchId);
  });
});
