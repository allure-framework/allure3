import console from "node:console";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

import { KnownError } from "@allurereport/service";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { FileSystemReportFiles } from "../../src/plugin.js";
import { LivePublisher, type LivePublisherOptions } from "../../src/utils/livePublisher.js";

type UploadRequest = Parameters<LivePublisherOptions["client"]["uploadReport"]>[0];

const PLUGIN_ID = "awesome";

let outputDir: string;
let publisher: LivePublisher | undefined;

// the machine can be busy with other tests
const waitFor = (assertion: () => void) => vi.waitFor(assertion, { timeout: 4_000 });

const fileNames = ({ files }: UploadRequest) => Object.keys(files);

/** A request that never gets an answer and ends only when the client gives up. */
const hang = (signal?: AbortSignal) =>
  new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));

const createPublisher = (options: {
  render: (
    addFile: (name: string, content: string) => Promise<string>,
    update: number,
    pluginId: string,
  ) => Promise<void>;
  upload?: (request: UploadRequest) => Promise<void>;
  createReport?: LivePublisherOptions["client"]["createReport"];
  interval?: number;
  requestTimeout?: number;
  stopTimeout?: number;
}) => {
  const uploads: string[] = [];
  let updates = 0;
  const created = new LivePublisher({
    client: {
      createReport: options.createReport ?? (async () => new URL("https://storage.example")),
      uploadReport: async (request) => {
        await options.upload?.(request);
        uploads.push(...fileNames(request));
        return { hrefs: {} };
      },
    },
    report: { reportUuid: "uuid", reportName: "Live" },
    interval: options.interval ?? 10,
    concurrency: 2,
    requestTimeout: options.requestTimeout,
    stopTimeout: options.stopTimeout,
    render: async (pluginId) => {
      updates += 1;
      await options.render(
        (name, content) => reportFiles(pluginId).addFile(name, Buffer.from(content)),
        updates,
        pluginId,
      );
      return true;
    },
  });
  const reportFiles = (pluginId: string) =>
    created.reportFiles(pluginId, new FileSystemReportFiles(join(outputDir, pluginId)));

  publisher = created;
  return { publisher: created, files: reportFiles(PLUGIN_ID), reportFiles, uploads };
};

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("live-publish");
  await label("coverage", "report-engine");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  outputDir = await mkdtemp(join(tmpdir(), "allure-live-publisher-"));
});

afterEach(async () => {
  await publisher?.stop();
  publisher = undefined;
  vi.restoreAllMocks();
  await rm(outputDir, { recursive: true, force: true });
});

describe("LivePublisher", () => {
  it("waits for the interval between updates", async () => {
    const startedAt: number[] = [];
    const { publisher: live } = createPublisher({
      interval: 200,
      render: async () => {
        startedAt.push(performance.now());
        live.request();
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(startedAt.length).toBeGreaterThanOrEqual(3));

    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(190);
    expect(startedAt[2] - startedAt[1]).toBeGreaterThanOrEqual(190);
  });

  it("leaves most of the time to the tests when rendering is slow", async () => {
    const startedAt: number[] = [];
    const { publisher: live } = createPublisher({
      interval: 10,
      render: async () => {
        startedAt.push(performance.now());
        live.request();
        await setTimeout(50);
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(startedAt.length).toBeGreaterThanOrEqual(2));

    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(240);
  });

  it("skips a file rejected by the storage and sends the others", async () => {
    let rejections = 0;
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile, update) => {
        await addFile("widgets/total.json", String(update));
        await addFile("data/attachments/huge.bin", "huge");
        await addFile("data/attachments/small.txt", "small");
        if (update < 4) {
          live.request();
        }
      },
      upload: async (request) => {
        if (fileNames(request).includes("data/attachments/huge.bin")) {
          rejections += 1;
          throw new KnownError("Payload Too Large", 413);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads.filter((name) => name === "widgets/total.json")).toHaveLength(4));

    expect(uploads).toContain("data/attachments/small.txt");
    expect(rejections).toBe(1);
  });

  it("skips a file that has disappeared and sends the others", async () => {
    let attempts = 0;
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile, update) => {
        await addFile("widgets/total.json", String(update));
        await addFile("data/attachments/lost.txt", "lost");
        if (update < 3) {
          live.request();
        }
      },
      upload: async (request) => {
        if (fileNames(request).includes("data/attachments/lost.txt")) {
          attempts += 1;
          throw Object.assign(new Error("no such file or directory"), { code: "ENOENT" });
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toHaveLength(3));

    expect(attempts).toBe(1);
  });

  it("does not let a slow attachment block the other reports", async () => {
    let attempts = 0;
    const { publisher: live, uploads } = createPublisher({
      requestTimeout: 200,
      render: async (addFile, update, pluginId) => {
        await addFile(`${pluginId}.json`, String(update));
        if (pluginId === "first") {
          await addFile("data/attachments/video.webm", "video");
        }
      },
      upload: async (request) => {
        if (fileNames(request).includes("data/attachments/video.webm")) {
          attempts += 1;
          await hang(request.signal);
        }
      },
    });
    const update = ["first.json", "second.json"];

    live.start(["first", "second"]);
    await waitFor(() => expect(attempts).toBe(1));
    // the data of both reports doesn't wait for the video
    expect(uploads).toEqual(update);
    await waitFor(() => expect(attempts).toBe(2));
    expect(uploads).toEqual([...update, ...update]);
    live.request();
    await waitFor(() => expect(uploads).toHaveLength(6));
    live.request();
    await waitFor(() => expect(uploads).toHaveLength(8));

    expect(attempts).toBe(2);
    expect(vi.mocked(console.warn).mock.calls.flat().join("\n")).toContain(
      "data/attachments/video.webm takes too long to upload",
    );
  });

  it("sends all attachments after the storage stops answering for a while", async () => {
    const attachments = Array.from({ length: 6 }, (_, index) => `data/attachments/${index}.txt`);
    let requests = 0;
    const { publisher: live, uploads } = createPublisher({
      requestTimeout: 100,
      render: async (addFile) => {
        for (const name of attachments) {
          await addFile(name, name);
        }
      },
      upload: async ({ signal }) => {
        requests += 1;
        if (requests <= 2) {
          await hang(signal);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect([...uploads].sort()).toEqual(attachments));

    expect(requests).toBe(attachments.length + 2);
  });

  it("sends new results before the remaining attachments", async () => {
    const attachments = Array.from({ length: 8 }, (_, index) => `data/attachments/${index}.txt`);
    const { publisher: live, uploads } = createPublisher({
      // enough for a half of the attachments
      interval: 40,
      render: async (addFile, update) => {
        await addFile("widgets/total.json", String(update));
        for (const name of attachments) {
          await addFile(name, name);
        }
        // results arrive all the time
        live.request();
      },
      upload: async (request) => {
        if (fileNames(request)[0].startsWith("data/attachments/")) {
          await setTimeout(30);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(new Set(uploads)).toEqual(new Set(["widgets/total.json", ...attachments])));

    expect(uploads.indexOf("widgets/total.json", 1)).toBeGreaterThan(0);
    expect(uploads.indexOf("widgets/total.json", 1)).toBeLessThan(attachments.length);
    expect(uploads.filter((name) => name !== "widgets/total.json")).toHaveLength(attachments.length);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("uploads several files at once but not more than allowed", async () => {
    let running = 0;
    let peak = 0;
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile) => {
        for (let index = 0; index < 6; index++) {
          await addFile(`data/${index}.json`, "{}");
        }
      },
      upload: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await setTimeout(10);
        running -= 1;
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toHaveLength(6));

    expect(peak).toBe(2);
  });

  it("does not send the remaining files to an unavailable storage", async () => {
    let requests = 0;
    const { publisher: live } = createPublisher({
      interval: 10_000,
      render: async (addFile) => {
        for (let index = 0; index < 6; index++) {
          await addFile(`data/${index}.json`, "{}");
        }
      },
      upload: async () => {
        requests += 1;
        throw new KnownError("Bad Gateway", 502);
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(console.warn).toHaveBeenCalled());

    // the two uploads allowed at the same time
    expect(requests).toBe(2);
  });

  it("does not send again the files uploaded before a failure", async () => {
    let failures = 0;
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile) => {
        await addFile("widgets/total.json", "1");
        await addFile("data/attachments/log.txt", "log");
      },
      upload: async (request) => {
        if (fileNames(request).includes("data/attachments/log.txt") && failures < 2) {
          failures += 1;
          throw new KnownError("Bad Gateway", 502);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toContain("data/attachments/log.txt"));

    expect(uploads).toEqual(["widgets/total.json", "data/attachments/log.txt"]);
  });

  it("sends new files before the files that can refer to them", async () => {
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile, update) => {
        await addFile("index.html", String(update));
        await addFile("widgets/tree.json", String(update));
        await addFile(`data/${update}.json`, "{}");
      },
      upload: async (request) => {
        if (fileNames(request)[0].startsWith("data/")) {
          await setTimeout(30);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toHaveLength(3));
    // the link is printed with this file, so the page must be complete
    expect(uploads.at(-1)).toBe("index.html");
    live.request();
    await waitFor(() => expect(uploads).toHaveLength(6));

    expect(uploads.slice(3)).toEqual(["data/2.json", "widgets/tree.json", "index.html"]);
  });

  it("sends attachments after the data that makes the report readable", async () => {
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile) => {
        await addFile("data/attachments/video.webm", "video");
        await addFile("index.html", "page");
        await addFile("widgets/total.json", "1");
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toHaveLength(3));

    expect(uploads.at(-1)).toBe("data/attachments/video.webm");
  });

  it("gives up on a request without an answer and tries again", async () => {
    let requests = 0;
    const { publisher: live, uploads } = createPublisher({
      requestTimeout: 50,
      render: (addFile) => addFile("widgets/total.json", "1").then(() => undefined),
      upload: async ({ signal, uploadMaxAttempts }) => {
        requests += 1;
        expect(uploadMaxAttempts).toBe(1);
        if (requests === 1) {
          await hang(signal);
        }
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toEqual(["widgets/total.json"]));

    expect(requests).toBe(2);
  });

  it.each(["createReport", "uploadReport"] as const)(
    "stops without waiting for the full timeout of a hanging %s request",
    async (method) => {
      const { promise: requested, resolve: onRequest } = Promise.withResolvers<void>();
      const { publisher: live } = createPublisher({
        requestTimeout: 60_000,
        stopTimeout: 50,
        createReport: async ({ signal }) => {
          if (method === "createReport") {
            onRequest();
            await hang(signal);
          }
          return new URL("https://storage.example");
        },
        render: (addFile) => addFile("widgets/total.json", "1").then(() => undefined),
        upload: async ({ signal }) => {
          onRequest();
          await hang(signal);
        },
      });

      live.start([PLUGIN_ID]);
      await requested;
      const startedAt = performance.now();
      await live.stop();

      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(console.warn).not.toHaveBeenCalled();
    },
  );

  it("starts no uploads after the stop request", async () => {
    const { promise: rendering, resolve: onRender } = Promise.withResolvers<void>();
    const { promise: canFinish, resolve: finishRender } = Promise.withResolvers<void>();
    const { publisher: live, uploads } = createPublisher({
      render: async (addFile) => {
        onRender();
        await canFinish;
        await addFile("widgets/total.json", "1");
      },
    });

    live.start([PLUGIN_ID]);
    await rendering;
    const stopped = live.stop();
    finishRender();
    await stopped;

    expect(uploads).toEqual([]);
  });

  it("writes files of an update outside of the output directory and removes them at the end", async () => {
    let livePath = "";
    const {
      publisher: live,
      files,
      uploads,
    } = createPublisher({
      render: async (addFile) => {
        livePath = await addFile("widgets/total.json", "live");
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(uploads).toEqual(["widgets/total.json"]));
    await expect(readFile(livePath, "utf8")).resolves.toBe("live");
    await expect(readFile(join(outputDir, PLUGIN_ID, "widgets/total.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    await live.stop();
    await expect(readFile(livePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const finalPath = await files.addFile("widgets/total.json", Buffer.from("final"));
    expect(finalPath).toBe(join(outputDir, PLUGIN_ID, "widgets/total.json"));
    await expect(readFile(finalPath, "utf8")).resolves.toBe("final");
  });

  it("keeps files written outside of an update in the output directory while an update is running", async () => {
    const { promise: rendering, resolve: onRender } = Promise.withResolvers<void>();
    const { promise: canFinish, resolve: finishRender } = Promise.withResolvers<void>();
    const { publisher: live, files } = createPublisher({
      render: async () => {
        onRender();
        await canFinish;
      },
    });

    live.start([PLUGIN_ID]);
    await rendering;
    const path = await files.addFile("events/first.json", Buffer.from("event"));
    finishRender();

    expect(path).toBe(join(outputDir, PLUGIN_ID, "events/first.json"));
  });

  it("does not write to the output directory when a write outlives its update", async () => {
    const { promise: canWrite, resolve: allowWrite } = Promise.withResolvers<void>();
    let lateWrite: Promise<string> | undefined;
    const { publisher: live, files } = createPublisher({
      render: async (addFile) => {
        lateWrite ??= canWrite.then(() => addFile("widgets/total.json", "live"));
      },
    });

    live.start([PLUGIN_ID]);
    await waitFor(() => expect(lateWrite).toBeDefined());
    await live.stop();
    const finalPath = await files.addFile("widgets/total.json", Buffer.from("final"));
    allowWrite();
    await lateWrite;

    await expect(readFile(finalPath, "utf8")).resolves.toBe("final");
  });

  it("does not mix files of the plugins", async () => {
    let path = "";
    const { publisher: live, reportFiles } = createPublisher({
      render: async () => {
        // for example, the second plugin handles an event sent by the update of the first one
        path = await reportFiles("second").addFile("events/first.json", Buffer.from("event"));
      },
    });

    live.start(["first"]);
    await waitFor(() => expect(path).not.toBe(""));

    expect(path).toBe(join(outputDir, "second", "events/first.json"));
  });
});
