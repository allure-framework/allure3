import { gzipReportDataPrefix } from "@allurereport/core-api";

import { normalizeAttachmentContentType } from "./contentTypes.js";
import { fetchReportAttachment } from "./data.js";

type AttachmentImageData = {
  img: string;
  id?: string;
};

type AttachmentTextData = {
  text: string;
};

type AttachmentVideoData = {
  src: string;
  id?: string;
  contentType?: string;
};

type AttachmentImageDiffData = {
  diff: {
    actual?: string;
    expected?: string;
    diff?: string;
  };
};

type AttachmentHttpData = {
  http: unknown;
};

export type AttachmentData =
  | AttachmentImageData
  | AttachmentTextData
  | AttachmentVideoData
  | AttachmentImageDiffData
  | AttachmentHttpData;

type AttachmentPayload = { id?: string; ext?: string; contentType?: string };

const PLAYWRIGHT_TRACE_CONTENT_TYPE = "application/vnd.allure.playwright-trace";
const PLAYWRIGHT_TRACE_DOWNLOAD_CONTENT_TYPE = "application/zip";

const downloadContentType = (contentType?: string) => {
  return normalizeAttachmentContentType(contentType) === PLAYWRIGHT_TRACE_CONTENT_TYPE
    ? PLAYWRIGHT_TRACE_DOWNLOAD_CONTENT_TYPE
    : contentType;
};

const attachmentPath = (id?: string, ext?: string) => `data/attachments/${id || "-"}${ext || ""}`;

export const fetchFromUrl = async ({ id, ext, contentType }: AttachmentPayload) =>
  fetchReportAttachment(`${attachmentPath(id, ext)}?attachment`, contentType);

export const fetchAttachment = async (
  id: string,
  ext: string,
  contentType?: string,
): Promise<AttachmentData | null> => {
  if (!id && !ext) {
    return null;
  }
  const response = await fetchFromUrl({ id, ext, contentType });
  const fileType = attachmentType(contentType);

  if (!response.ok) {
    throw new Error("Failed to fetch");
  }

  switch (fileType) {
    case "svg":
    case "image": {
      const blob = await response.blob();
      const img = URL.createObjectURL(blob);
      return { img, id };
    }
    case "uri":
    case "code":
    case "html":
    case "markdown":
    case "mermaid":
    case "table":
    case "text": {
      const text = await response.text();
      return { text };
    }
    case "video": {
      const blob = await response.blob();
      const src = URL.createObjectURL(blob);
      return { src, id, contentType };
    }
    case "image-diff": {
      const json = await response.json();
      return { diff: json };
    }
    case "http": {
      const json = await response.json();
      return { http: json };
    }
    default:
      return null;
  }
};

export const blobAttachment = async (id: string, ext: string, contentType?: string) => {
  const type = downloadContentType(contentType) ?? "application/octet-stream";
  const path = attachmentPath(id, ext);
  const value = globalThis.allureReportDataReady && globalThis.allureReportData?.[path];
  const { fromBase64 } = Uint8Array as typeof Uint8Array & {
    fromBase64?: (base64: string) => Uint8Array<ArrayBuffer>;
  };

  if (
    fromBase64 &&
    typeof value === "string" &&
    value.length >= 1024 * 1024 &&
    !value.startsWith(gzipReportDataPrefix) &&
    !path.includes("?") &&
    /^[\w.+-]+\/[\w.+-]+$/.test(type)
  ) {
    // Keep the browser's data URL policy check without parsing a multi-megabyte URL.
    await fetch(`data:${type};base64,`);
    try {
      return new Blob([fromBase64(value)], { type });
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
      // The data URL reader can also interpret percent-escaped base64.
    }
  }

  const response = await fetchFromUrl({ id, ext, contentType: type });
  return await response.blob();
};

export const downloadAttachment = async (id: string, ext: string, contentType?: string) => {
  if (!id && !ext) {
    return;
  }

  const fileName = `${id}${ext}`;
  const blob = await blobAttachment(id, ext, contentType);
  const linkUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = linkUrl;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(linkUrl);
};

export const openAttachmentInNewTab = async (id: string, ext: string, contentType?: string) => {
  if (!id && !ext) {
    return;
  }
  const blob = await blobAttachment(id, ext, contentType);
  const linkUrl = URL.createObjectURL(blob);
  globalThis.open(linkUrl, "_blank");
};

export type AttachmentType =
  | "css"
  | "json"
  | "image"
  | "svg"
  | "code"
  | "text"
  | "markdown"
  | "html"
  | "table"
  | "video"
  | "uri"
  | "archive"
  | "image-diff"
  | "http"
  | "mermaid";

export const MERMAID_CONTENT_TYPE = "application/vnd.allure.diagrams.mermaid";

export const PREVIEWABLE_CONTENT_TYPES = [
  MERMAID_CONTENT_TYPE,
  "text/html",
  "text/csv",
  "text/markdown",
  "text/tab-separated-values",
  "text/uri-list",
] as const;

export const isPreviewableContentType = (type?: string): boolean =>
  !!type && (PREVIEWABLE_CONTENT_TYPES as readonly string[]).includes(normalizeAttachmentContentType(type));

const HIGHLIGHT_EXTS = new Set([
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "json",
  "html",
  "htm",
  "xml",
  "css",
  "csv",
  "tsv",
  "md",
  "markdown",
  "yaml",
  "yml",
  "java",
  "py",
  "rb",
  "go",
  "php",
  "sql",
  "kt",
  "swift",
  "rs",
  "c",
  "cpp",
  "cs",
  "scala",
  "dart",
  "lua",
  "haskell",
  "r",
  "perl",
]);

const NO_HIGHLIGHT_TYPES = new Set(["text/plain", "text/*", "text/uri-list"]);

const HIGHLIGHT_TYPES = new Set([
  "text/markdown",
  "text/html",
  "text/csv",
  "text/tab-separated-values",
  "text/xml",
  "text/json",
  "text/yaml",
  "text/javascript",
  "text/typescript",
  "text/ruby",
  "text/python",
  "text/php",
  "text/java",
  "text/csharp",
  "text/cpp",
  "text/c",
  "text/go",
  "text/rust",
  "text/swift",
  "text/kotlin",
  "text/scala",
  "text/perl",
  "text/r",
  "text/dart",
  "text/lua",
  "text/haskell",
  "text/sql",
  "text/x-yaml",
  "text/css",
  "application/yaml",
  "application/x-yaml",
  "application/xml",
  "application/json",
]);

export const extname = (str: string): string | undefined => {
  const i = str.lastIndexOf(".");
  if (i <= 0 || i === str.length - 1) return undefined;
  return str.slice(i);
};

export const isSyntaxHighlightSupported = (payload?: {
  contentType?: string;
  ext?: string;
  name?: string;
  originalFileName?: string;
}): boolean => {
  if (!payload) {
    return false;
  }

  const contentType = payload.contentType?.toLowerCase();
  let ext: string | undefined;
  for (const part of [payload.ext, payload.name, payload.originalFileName]) {
    if (!part) {
      continue;
    }
    const withDot = extname(part);
    const normalized = (withDot ?? part.replace(/^\./, "")).toLowerCase();
    const single = normalized.includes(".") ? normalized.split(".").pop() : normalized;
    if (single) {
      ext = single;
      break;
    }
  }

  if (contentType && NO_HIGHLIGHT_TYPES.has(contentType)) {
    return false;
  }
  if (contentType && HIGHLIGHT_TYPES.has(contentType)) {
    return true;
  }
  return !!ext && HIGHLIGHT_EXTS.has(ext);
};

export const attachmentType = (type?: string): AttachmentType | null => {
  const normalizedType = normalizeAttachmentContentType(type);

  switch (normalizedType) {
    case "image/bmp":
    case "image/gif":
    case "image/tiff":
    case "image/jpeg":
    case "image/jpg":
    case "image/png":
    case "image/webp":
    case "image/*":
      return "image";
    case "text/xml":
    case "text/json":
    case "text/yaml":
    case "text/javascript":
    case "text/typescript":
    case "text/ruby":
    case "text/python":
    case "text/php":
    case "text/java":
    case "text/csharp":
    case "text/cpp":
    case "text/c":
    case "text/go":
    case "text/rust":
    case "text/swift":
    case "text/kotlin":
    case "text/scala":
    case "text/perl":
    case "text/r":
    case "text/dart":
    case "text/lua":
    case "text/haskell":
    case "text/sql":
    case "text/x-yaml":
    case "text/css":
    case "application/yaml":
    case "application/x-yaml":
    case "application/xml":
    case "application/json":
      return "code";
    case "text/plain":
    case "text/*":
      return "text";
    case "text/markdown":
      return "markdown";
    case "text/html":
      return "html";
    case "text/csv":
    case "text/tab-separated-values":
      return "table";
    case "image/svg+xml":
      return "svg";
    case "video/mp4":
    case "video/ogg":
    case "video/webm":
      return "video";
    case "text/uri-list":
      return "uri";
    case "application/x-tar":
    case "application/x-gtar":
    case "application/x-bzip2":
    case "application/gzip":
    case "application/zip":
    case PLAYWRIGHT_TRACE_CONTENT_TYPE:
      return "archive";
    case "application/vnd.allure.image.diff":
      return "image-diff";
    case "application/vnd.allure.http+json":
      return "http";
    case MERMAID_CONTENT_TYPE:
      return "mermaid";
    default:
      return null;
  }
};
export const restrictedContentTypes = ["application/gzip"];

// Source/preview toggles can reach both code and preview renderers.
export const attachmentAssetFeatures: Record<AttachmentType, readonly string[]> = {
  "image": [],
  "svg": [],
  "video": [],
  "archive": [],
  "json": ["attachment-code"],
  "code": ["attachment-code"],
  "uri": ["attachment-code"],
  "css": ["attachment-code"],
  "text": ["attachment-code"],
  "html": ["attachment-code", "attachment-html"],
  "markdown": ["attachment-code", "attachment-markdown"],
  "mermaid": ["attachment-code", "attachment-mermaid"],
  "table": ["attachment-table"],
  "image-diff": ["attachment-image-diff"],
  "http": ["attachment-http"],
};
