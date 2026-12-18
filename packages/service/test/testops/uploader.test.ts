import { Logger } from "@allurereport/cli-commons";
import { type AttachmentLink, CiType, type CiDescriptor, type GlobalAttachmentLink } from "@allurereport/core-api";
import { describe, expect, it, vi } from "vite-plus/test";

import { TestOpsClient, TestOpsUploader } from "../../src/testops/index.js";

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

describe("TestOpsUploader", () => {
  it("deduplicates failed gates by the exact key and environment pair", async () => {
    const client = createClient();
    const uploader = createUploader(client);
    const upload = vi.spyOn(client, "uploadQualityGateResults").mockResolvedValue(undefined);
    const first = { key: "latency", environment: "api-linux", status: "failed", source: { type: "rule" } } as const;
    const second = { ...first, key: "latency-api", environment: "linux" };

    await uploader.uploadQualityGateResults([first, second, { ...first }]);

    expect(upload).toHaveBeenCalledWith([first, second], expect.any(Function));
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
