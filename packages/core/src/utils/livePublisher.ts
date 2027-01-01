import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Logger } from "@allurereport/cli-commons";
import type { ReportFiles } from "@allurereport/plugin-api";
import { type AllureServiceClient, KnownError } from "@allurereport/service";
import pLimit from "p-limit";

import { FileSystemReportFiles } from "../plugin.js";
import { cleanupDumpDirectoriesOnExit } from "./dumpCleanup.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
// the live report runs next to the tests, so rendering may take at most about 20% of the time
const RENDER_PAUSE_FACTOR = 4;
// the storage works, but will never accept this file
const REJECTED_FILE_STATUSES = new Set([400, 413, 415, 422]);
const ATTACHMENTS_PATH = "data/attachments/";

type LiveFile = {
  path: string;
  /** Only for files of live updates. */
  hash?: string;
  /** Uploaded or given up: there is nothing to do until the content changes. */
  settled: boolean;
  timedOut?: boolean;
  /** Any version of the file is in the storage. */
  published?: boolean;
};

type LiveUpload = {
  pluginId: string;
  name: string;
  file: LiveFile;
};

export interface LivePublisherOptions {
  client: Pick<AllureServiceClient, "createReport" | "uploadReport">;
  report: { reportUuid: string; reportName: string; repo?: string; branch?: string };
  /** Minimum time between two updates in milliseconds. */
  interval: number;
  /** Maximum number of files uploaded at the same time. */
  concurrency: number;
  /** Renders the current results with the given plugin. Resolves to false when the plugin has failed. */
  render: (pluginId: string) => Promise<boolean>;
  /** Time limit in milliseconds to create the draft or to upload one file. */
  requestTimeout?: number;
  /** Time in milliseconds given to running requests after `stop()`. */
  stopTimeout?: number;
}

const logger = new Logger("AllureLivePublish");

const isAttachment = (name: string): boolean => name.startsWith(ATTACHMENTS_PATH);

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isFileRejected = (error: unknown): boolean =>
  error instanceof KnownError
    ? REJECTED_FILE_STATUSES.has(error.status ?? 0)
    : (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

/**
 * Publishes intermediate states of the report while its results are still arriving.
 *
 * The remote report stays a draft: the regular publication completes it under the same UUID, so the link doesn't
 * change. Updates never overlap and send only the files that have changed. A failed update doesn't affect the run:
 * the next one sends the missing files.
 */
export class LivePublisher {
  readonly #options: LivePublisherOptions;
  readonly #limit: ReturnType<typeof pLimit>;
  readonly #files = new Map<string, Map<string, LiveFile>>();
  readonly #hrefs = new Map<string, string>();
  readonly #stopping = new AbortController();
  readonly #requests = new AbortController();
  /** The plugin whose update runs the current code, including its asynchronous continuations. */
  readonly #renderingPluginId = new AsyncLocalStorage<string>();
  #created = false;
  #dirty = true;
  #failing = false;
  #directory?: Promise<string>;
  #updates?: Promise<void>;

  constructor(options: LivePublisherOptions) {
    this.#options = options;
    this.#limit = pLimit(options.concurrency);
  }

  /** Whether the draft exists in the storage. */
  get created(): boolean {
    return this.#created;
  }

  /** Links to the live reports that can already be opened, by plugin id. */
  get hrefs(): ReadonlyMap<string, string> {
    return this.#hrefs;
  }

  /**
   * Routes files of live updates to a temporary directory. The test command may clean the output directory at any
   * moment, so only the regular generation writes there.
   */
  reportFiles(pluginId: string, output: ReportFiles): ReportFiles {
    return {
      addFile: async (name, data) => {
        if (this.#renderingPluginId.getStore() === pluginId) {
          return this.#addTemporaryFile(pluginId, name, data);
        }

        const path = await output.addFile(name, data);

        if (!this.#stopping.signal.aborted) {
          this.#trackFile(pluginId, name, { path, settled: false });
        }

        return path;
      },
    };
  }

  /** Doesn't wait for the storage: a slow one must not delay the tests. */
  start(pluginIds: string[]): void {
    this.#updates ??= this.#runUpdates(pluginIds);
  }

  request(): void {
    this.#dirty = true;
  }

  /** Waits for the running requests, so that they can't overwrite files of the final report. */
  async stop(): Promise<void> {
    this.#stopping.abort();

    const timer = setTimeout(
      () => this.#requests.abort(new Error("The live publishing is stopped")),
      this.#options.stopTimeout ?? DEFAULT_STOP_TIMEOUT_MS,
    );

    await this.#updates;
    clearTimeout(timer);

    const directory = await this.#directory?.catch(() => undefined);

    if (directory) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  #trackFile = (pluginId: string, name: string, file: LiveFile): void => {
    const files = this.#files.get(pluginId) ?? new Map<string, LiveFile>();

    this.#files.set(pluginId, files);
    files.set(name, { ...file, published: files.get(name)?.published });
  };

  #createDirectory = async (): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), "allure-live-"));

    // the process can exit without stop(), for example when the run has failed
    cleanupDumpDirectoriesOnExit([directory]);

    return directory;
  };

  #addTemporaryFile = async (pluginId: string, name: string, data: Buffer): Promise<string> => {
    const hash = createHash("md5").update(data).digest("hex");
    const file = this.#files.get(pluginId)?.get(name);

    if (file?.hash === hash) {
      return file.path;
    }

    this.#directory ??= this.#createDirectory();

    const path = await new FileSystemReportFiles(join(await this.#directory, pluginId)).addFile(name, data);

    this.#trackFile(pluginId, name, { path, hash, settled: false });

    return path;
  };

  #runUpdates = async (pluginIds: string[]): Promise<void> => {
    const { signal } = this.#stopping;

    while (!signal.aborted) {
      const renderTime = this.#dirty ? await this.#update(pluginIds) : 0;

      await sleep(Math.max(this.#options.interval, renderTime * RENDER_PAUSE_FACTOR), undefined, {
        signal,
        ref: false,
      }).catch(() => undefined);
    }
  };

  /** Returns the time spent on rendering. */
  #update = async (pluginIds: string[]): Promise<number> => {
    const { signal } = this.#stopping;
    const renderedPluginIds: string[] = [];
    let renderTime = 0;

    this.#dirty = false;

    try {
      await this.#createDraft();

      for (const pluginId of pluginIds) {
        if (signal.aborted) {
          break;
        }

        const startedAt = performance.now();
        const rendered = await this.#renderingPluginId.run(pluginId, () => this.#options.render(pluginId));

        renderTime += performance.now() - startedAt;

        if (rendered) {
          renderedPluginIds.push(pluginId);
          await this.#uploadData(pluginId);
        }
      }

      await this.#uploadAttachments(renderedPluginIds);

      this.#failing = false;
    } catch (error) {
      this.#dirty = true;

      if (!this.#failing && !signal.aborted) {
        logger.warn(`Could not update the live report, the next update will try again: ${errorMessage(error)}`);
      }

      this.#failing = true;
    }

    return renderTime;
  };

  #requestTimeout = (): AbortSignal => AbortSignal.timeout(this.#options.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT_MS);

  #createDraft = async (): Promise<void> => {
    if (this.#created) {
      return;
    }

    await this.#options.client.createReport({
      ...this.#options.report,
      signal: AbortSignal.any([this.#requests.signal, this.#requestTimeout()]),
    });
    this.#created = true;
  };

  #changedFiles = (pluginId: string): [string, LiveFile][] =>
    [...(this.#files.get(pluginId) ?? [])].filter(([, { settled }]) => !settled);

  /**
   * The report can be opened at any moment, so new files go before the updated ones, which can refer to them: for
   * example, details of a test before the tree. The page goes last, because its link is printed when it's uploaded.
   */
  #uploadData = async (pluginId: string): Promise<void> => {
    const uploads = this.#changedFiles(pluginId)
      .filter(([name]) => !isAttachment(name))
      .map(([name, file]) => ({ pluginId, name, file }));
    const page = uploads.filter(({ name }) => name === "index.html");
    const data = uploads.filter(({ name }) => name !== "index.html");
    const newFiles = data.filter(({ file }) => !file.published);
    const updatedFiles = data.filter(({ file }) => file.published);

    await this.#uploadFiles(newFiles);
    await this.#uploadFiles(updatedFiles);
    await this.#uploadFiles(page);
  };

  /** Attachments can be big, so they go last and give way to new results: reports are readable without them. */
  #uploadAttachments = async (pluginIds: string[]): Promise<void> => {
    const uploads = pluginIds.flatMap((pluginId) =>
      this.#changedFiles(pluginId)
        .filter(([name]) => isAttachment(name))
        .map(([name, file]) => ({ pluginId, name, file })),
    );
    const startedAt = performance.now();

    await this.#uploadFiles(uploads, () => this.#dirty && performance.now() - startedAt >= this.#options.interval);
  };

  #uploadFiles = async (uploads: LiveUpload[], shouldPause: () => boolean = () => false): Promise<void> => {
    const failures: unknown[] = [];
    const skipped: string[] = [];

    const uploadFile = async ({ pluginId, name, file }: LiveUpload) => {
      // a failure means that the storage is unavailable, don't bother it with the remaining files
      if (failures.length > 0 || this.#stopping.signal.aborted || shouldPause()) {
        return;
      }

      const timeout = this.#requestTimeout();

      try {
        const { indexHref } = await this.#options.client.uploadReport({
          reportUuid: this.#options.report.reportUuid,
          pluginId,
          files: { [name]: file.path },
          // the next update is the retry
          uploadMaxAttempts: 1,
          signal: AbortSignal.any([this.#requests.signal, timeout]),
        });

        file.settled = true;
        file.published = true;

        if (indexHref && !this.#hrefs.has(pluginId)) {
          this.#hrefs.set(pluginId, indexHref);
          logger.info(`Live report "${pluginId}" is available: ${indexHref}`);
        }
      } catch (error) {
        if (isFileRejected(error)) {
          file.settled = true;
          skipped.push(errorMessage(error));
        } else if (timeout.aborted && isAttachment(name) && file.timedOut) {
          // the second time in a row: more likely the file is too big than the storage is unavailable
          file.settled = true;
          skipped.push(`${name} takes too long to upload`);
        } else {
          file.timedOut = timeout.aborted;
          failures.push(error);
        }
      }
    };

    await Promise.all(uploads.map((upload) => this.#limit(uploadFile, upload)));

    if (skipped.length > 0) {
      logger.warn(`The live report will miss ${skipped.length} file(s): ${skipped[0]}`);
    }

    if (failures.length > 0) {
      throw failures[0];
    }
  };
}
