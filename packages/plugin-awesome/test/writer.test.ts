import { setImmediate } from "node:timers/promises";
import { gunzipSync, gzip, gzipSync } from "node:zlib";

import { gzipReportDataPrefix } from "@allurereport/core-api";
import type { ResultFile } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { InMemoryReportDataWriter } from "../src/writer.js";

vi.mock("node:zlib", { spy: true });

const attachmentWithContent = (content: Buffer): ResultFile =>
  ({
    asBuffer: async () => content,
  }) as ResultFile;

beforeEach(async () => {
  await epic("coverage");
  await feature("report-output");
  await story("writer");
  await label("coverage", "report-output");
});

describe("InMemoryReportDataWriter", () => {
  it("should store normalized POSIX keys for report data", async () => {
    const writer = new InMemoryReportDataWriter();

    await writer.writeData("history\\entry.json", { id: 1 });
    await writer.writeWidget("allure_environment.json", []);
    await writer.writeWidget("default\\tree.json", { id: 2 });
    await writer.writeTestCase({ id: "tr-1" } as any);
    await writer.writeAttachment("foo\\bar.txt", attachmentWithContent(Buffer.from("attachment")));

    const names = (await writer.reportFiles()).map((file) => file.name);

    expect(names).toContain("data/history/entry.json");
    expect(names).toContain("widgets/allure_environment.json");
    expect(names).toContain("widgets/default/tree.json");
    expect(names).toContain("data/test-results/tr-1.json");
    expect(names).toContain("data/attachments/foo/bar.txt");
  });

  it("starts the fifth gzip when one of four busy slots becomes available", async () => {
    const writer = new InMemoryReportDataWriter();
    const names = ["a", "b", "c", "d", "e"];
    for (const name of names) {
      await writer.writeAttachment(`${name}.log`, attachmentWithContent(Buffer.from(name)));
    }

    const releases: (() => void)[] = [];
    await vi.mocked(gzip).withImplementation(
      (input, options, callback) => {
        releases.push(() => callback(null, gzipSync(input, options)));
      },
      async () => {
        const snapshot = writer.reportFiles();
        await setImmediate();
        expect(releases).toHaveLength(4);

        releases[2]();
        await setImmediate();
        expect(releases).toHaveLength(5);

        for (const index of [4, 3, 1, 0]) {
          releases[index]();
        }
        expect((await snapshot).map(({ name }) => name)).toEqual(names.map((name) => `data/attachments/${name}.log`));
      },
    );
  });

  it("lets the event loop process new results while compressing a snapshot", async () => {
    const writer = new InMemoryReportDataWriter();
    const content = Buffer.alloc(256 * 1024, "a");
    for (let i = 0; i < 16; i++) {
      await writer.writeAttachment(`${i}.log`, attachmentWithContent(content));
    }

    const update = setImmediate().then(() => writer.writeData("late.json", { arrived: true }));
    const snapshot = await writer.reportFiles();
    expect(snapshot).toHaveLength(16);
    const nextSnapshot = await writer.reportFiles();
    await update;

    expect(nextSnapshot).toHaveLength(17);
    expect(nextSnapshot.at(-1)).toEqual({
      name: "data/late.json",
      value: Buffer.from('{"arrived":true}').toString("base64"),
    });
  });

  it("keeps a text attachment in base64 when the gzip marker would make it larger", async () => {
    const writer = new InMemoryReportDataWriter();
    const content = Buffer.alloc(25, "a");
    const raw = content.toString("base64");
    const gzip = gzipSync(content, { level: 1 }).toString("base64");
    expect(gzip.length).toBeLessThan(raw.length);
    expect(gzip.length + gzipReportDataPrefix.length).toBeGreaterThan(raw.length);

    await writer.writeAttachment("boundary.txt", attachmentWithContent(content));

    expect(await writer.reportFiles()).toEqual([{ name: "data/attachments/boundary.txt", value: raw }]);
  });

  it("compresses a repetitive text attachment without encoding the original bytes", async () => {
    const writer = new InMemoryReportDataWriter();
    const content = Buffer.from("request completed\n".repeat(128));
    const encodeOriginal = vi.spyOn(content, "toString");
    await writer.writeAttachment("repetitive.txt", attachmentWithContent(content));

    const [{ name, value }] = await writer.reportFiles();

    expect(name).toBe("data/attachments/repetitive.txt");
    expect(value.startsWith(gzipReportDataPrefix)).toBe(true);
    expect(gunzipSync(Buffer.from(value.slice(gzipReportDataPrefix.length), "base64"))).toEqual(Buffer.from(content));
    expect(encodeOriginal).not.toHaveBeenCalledWith("base64");
  });
});
