import { Blob as NodeBlob } from "node:buffer";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { attachmentType, blobAttachment, isPreviewableContentType } from "../src/attachments.js";

describe("attachmentType", () => {
  it("maps text/markdown to markdown", () => {
    expect(attachmentType("text/markdown")).toBe("markdown");
  });

  it("keeps text/plain as text", () => {
    expect(attachmentType("text/plain")).toBe("text");
  });

  it("maps text/html to html", () => {
    expect(attachmentType("text/html")).toBe("html");
  });

  it("recognizes HTTP Exchange attachments", () => {
    expect(attachmentType("application/vnd.allure.http+json")).toBe("http");
    expect(attachmentType("application/vnd.allure.http+json; charset=utf-8")).toBe("http");
  });

  it("recognizes Mermaid diagram attachments", () => {
    expect(attachmentType("application/vnd.allure.diagrams.mermaid")).toBe("mermaid");
    expect(attachmentType("application/vnd.allure.diagrams.mermaid; charset=utf-8")).toBe("mermaid");
  });

  it("recognizes Playwright trace attachments as archives", () => {
    expect(attachmentType("application/vnd.allure.playwright-trace")).toBe("archive");
  });

  it("recognizes image attachments including webp", () => {
    expect(attachmentType("image/webp")).toBe("image");
  });
});

describe("isPreviewableContentType", () => {
  it("allows Mermaid diagrams in preview and source views", () => {
    expect(isPreviewableContentType("application/vnd.allure.diagrams.mermaid")).toBe(true);
    expect(isPreviewableContentType("application/vnd.allure.diagrams.mermaid; charset=utf-8")).toBe(true);
  });
});

describe("blobAttachment", () => {
  afterEach(() => {
    delete (globalThis as any).allureReportDataReady;
    delete (globalThis as any).allureReportData;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("preserves the bytes and MIME type of a large embedded trace", async () => {
    const trace = Buffer.alloc(1024 * 1024, 0xff);
    const fetch = vi.spyOn(globalThis, "fetch");

    trace.set([0x50, 0x4b, 0x03, 0x04]);
    Object.assign(globalThis, {
      allureReportDataReady: true,
      allureReportData: { "data/attachments/trace.zip": trace.toString("base64") },
    });
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal(
      "Uint8Array",
      class extends Uint8Array {
        static fromBase64(value: string) {
          return new Uint8Array(Buffer.from(value, "base64"));
        }
      },
    );

    const blob = await blobAttachment("trace", ".zip", "application/vnd.allure.playwright-trace");

    expect(blob.type).toBe("application/zip");
    expect(blob.size).toBe(trace.length);
    expect(Buffer.from(await blob.arrayBuffer()).equals(trace)).toBe(true);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("data:application/zip;base64,");
  });

  it.each(["application/vnd.allure.playwright-trace", " Application/Vnd.Allure.Playwright-Trace ; version=1"])(
    "downloads %s with zip content type without changing bytes",
    async (contentType) => {
      const content = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff]);
      const blob = { type: "application/zip" } as Blob;
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        blob: vi.fn().mockResolvedValue(blob),
      } as unknown as Response);

      (globalThis as any).allureReportDataReady = true;
      (globalThis as any).allureReportData = {
        "data/attachments/trace-id.zip": content.toString("base64"),
      };

      const result = await blobAttachment("trace-id", ".zip", contentType);

      expect(result).toBe(blob);
      expect(fetch).toHaveBeenCalledWith(`data:application/zip;base64,${content.toString("base64")}`);
    },
  );
});
