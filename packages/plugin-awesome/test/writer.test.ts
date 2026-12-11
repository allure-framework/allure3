import { gunzipSync, gzipSync } from "node:zlib";

import { gzipReportDataPrefix } from "@allurereport/core-api";
import type { ResultFile } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { InMemoryReportDataWriter } from "../src/writer.js";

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

    const names = writer.reportFiles().map((file) => file.name);

    expect(names).toContain("data/history/entry.json");
    expect(names).toContain("widgets/allure_environment.json");
    expect(names).toContain("widgets/default/tree.json");
    expect(names).toContain("data/test-results/tr-1.json");
    expect(names).toContain("data/attachments/foo/bar.txt");
  });

  it("keeps a text attachment in base64 when the gzip marker would make it larger", async () => {
    const writer = new InMemoryReportDataWriter();
    const content = Buffer.alloc(25, "a");
    const raw = content.toString("base64");
    const gzip = gzipSync(content, { level: 1 }).toString("base64");
    expect(gzip.length).toBeLessThan(raw.length);
    expect(gzip.length + gzipReportDataPrefix.length).toBeGreaterThan(raw.length);

    await writer.writeAttachment("boundary.txt", attachmentWithContent(content));

    expect(writer.reportFiles()).toEqual([{ name: "data/attachments/boundary.txt", value: raw }]);
  });

  it("compresses a repetitive text attachment without encoding the original bytes", async () => {
    const writer = new InMemoryReportDataWriter();
    const content = Buffer.from("request completed\n".repeat(128));
    const encodeOriginal = vi.spyOn(content, "toString");
    await writer.writeAttachment("repetitive.txt", attachmentWithContent(content));

    const [{ name, value }] = writer.reportFiles();

    expect(name).toBe("data/attachments/repetitive.txt");
    expect(value.startsWith(gzipReportDataPrefix)).toBe(true);
    expect(gunzipSync(Buffer.from(value.slice(gzipReportDataPrefix.length), "base64"))).toEqual(Buffer.from(content));
    expect(encodeOriginal).not.toHaveBeenCalledWith("base64");
  });
});
