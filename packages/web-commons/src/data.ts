import { gzipReportDataPrefix, toPosixPath } from "@allurereport/core-api";

import { readLocalStorage } from "./storage.js";

/**
 * Hash which attaches to any report file to prevent caching
 */
export const ALLURE_LIVE_RELOAD_HASH_STORAGE_KEY = "__allure_report_live_reload_hash__";

export const ensureReportDataReady = () =>
  new Promise((resolve) => {
    const waitForReady = () => {
      if (globalThis.allureReportDataReady) {
        return resolve(true);
      }

      setTimeout(waitForReady, 30);
    };

    waitForReady();
  });

const readEmbeddedEntry = async (name: string): Promise<string> => {
  await ensureReportDataReady();

  return new Promise((resolve, reject) => {
    const dataByName = globalThis.allureReportData ?? {};

    if (name in dataByName) {
      return resolve(dataByName[name] as string);
    }

    const posixKey = toPosixPath(name);

    if (posixKey in dataByName) {
      return resolve(dataByName[posixKey] as string);
    }

    const legacyBackslashKey = posixKey.replace(/\//g, "\\");

    if (legacyBackslashKey in dataByName) {
      return resolve(dataByName[legacyBackslashKey] as string);
    }

    return reject(new Error(`Data "${name}" not found!`));
  });
};

type ReportDataSource = { url: string; compressed?: boolean };

const embeddedDataSource = (value: string, contentType: string): ReportDataSource => {
  const compressed = value.startsWith(gzipReportDataPrefix);
  const base64 = compressed ? value.slice(gzipReportDataPrefix.length) : value;
  return { url: `data:${contentType};base64,${base64}`, compressed };
};

const resolveReportData = async (
  path: string,
  contentType: string = "application/octet-stream",
  params?: { bustCache: boolean },
): Promise<ReportDataSource> => {
  if (globalThis.allureReportData) {
    const [dataKey] = path.split("?");
    return embeddedDataSource(await readEmbeddedEntry(dataKey), contentType);
  }

  const baseEl = globalThis.document.head.querySelector("base")?.href ?? "https://localhost";
  const url = new URL(path, baseEl);
  const liveReloadHash = readLocalStorage(ALLURE_LIVE_RELOAD_HASH_STORAGE_KEY);
  const cacheKey = getReportOptions<{ cacheKey?: string }>()?.cacheKey;

  if (liveReloadHash) {
    url.searchParams.set("live_reload_hash", liveReloadHash);
  }

  if (params?.bustCache && cacheKey) {
    url.searchParams.set("v", cacheKey);
  }

  return { url: url.toString() };
};

const fetchReportData = async ({ url, compressed }: ReportDataSource, signal?: AbortSignal) => {
  const response = signal ? await globalThis.fetch(url, { signal }) : await globalThis.fetch(url);
  if (!compressed || !response.body) {
    return response;
  }

  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream, { headers: response.headers });
};

const toReportDataUrl = async (source: ReportDataSource) => {
  if (!source.compressed) {
    return source.url;
  }

  const blob = await (await fetchReportData(source)).blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};

export const loadReportData = async (name: string): Promise<string> => {
  const value = await readEmbeddedEntry(name);
  if (!value.startsWith(gzipReportDataPrefix)) {
    return value;
  }

  const url = await toReportDataUrl(embeddedDataSource(value, "application/octet-stream"));
  return url.slice(url.indexOf(",") + 1);
};

export const reportDataUrl = async (path: string, contentType?: string, params?: { bustCache: boolean }) =>
  toReportDataUrl(await resolveReportData(path, contentType, params));

export class ReportFetchError extends Error {
  constructor(
    message: string,
    public readonly response: Response,
  ) {
    super(message);
  }
}

export const errorMessageFromUnknown = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const fetchReportJsonData = async <T>(path: string, params?: { bustCache: boolean; signal?: AbortSignal }) => {
  let source: ReportDataSource;

  try {
    source = await resolveReportData(path, undefined, params);
  } catch {
    // In single-file mode readEmbeddedEntry throws a plain Error when a key is absent.
    // Convert to ReportFetchError(404) so callers behave the same as in multi-file mode.
    throw new ReportFetchError(
      `Failed to fetch ${path}: data not found`,
      new Response(null, { status: 404, statusText: "Not Found" }),
    );
  }

  const res = await fetchReportData(source, params?.signal);

  if (!res.ok) {
    throw new ReportFetchError(`Failed to fetch ${source.url}, response status: ${res.status}`, res);
  }

  const data = res.json();

  return data as T;
};

export const fetchReportAttachment = async (path: string, contentType?: string) => {
  return fetchReportData(await resolveReportData(path, contentType));
};

export const getReportOptions = <T>() => {
  return globalThis.allureReportOptions as Readonly<T>;
};
