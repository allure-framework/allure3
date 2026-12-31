import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DumpArchive, openDumpArchive } from "./dumpReader.js";

export type DumpSource = string | { parent: DumpSource; entry: string };

export type RestoredAttachment = {
  source: DumpSource;
  entry: string;
  size: number;
  crc: number;
};

const readAttachment = async (archive: DumpArchive, id: string, expected: RestoredAttachment) => {
  const entry = archive.entries[id];
  if (!entry || entry.size !== expected.size || entry.crc !== expected.crc) {
    throw new Error(`Restored attachment "${id}" is missing or changed in the input dump`);
  }
  return archive.entryData(id);
};

/**
 * Reopen archives only for a dump requested after done() removed the
 * extracted files. Keep at most the previous output and one input open.
 */
export class DumpAttachmentReader {
  #current?: { source: DumpSource; archive: DumpArchive };
  #directory?: string;
  #previous?: { path: string; archive: DumpArchive };
  readonly #checkpoints: Set<string>;
  readonly #nested = new Map<DumpSource, string>();

  constructor(published: ReadonlySet<string>) {
    // Relative dump paths can have resolved to different files. Prefer the newest one.
    this.#checkpoints = new Set([...published].reverse());
  }

  async #path(source: DumpSource): Promise<string> {
    if (typeof source === "string") {
      return source;
    }
    const existing = this.#nested.get(source);
    if (existing) {
      return existing;
    }
    const parent = await this.#open(source.parent);
    this.#directory ??= await mkdtemp(join(tmpdir(), "allure-nested-"));
    const path = join(this.#directory, `${this.#nested.size}.zip`);
    await writeFile(path, await parent.entryData(source.entry));
    this.#nested.set(source, path);
    return path;
  }

  async #open(source: DumpSource): Promise<DumpArchive> {
    if (this.#current?.source === source) {
      return this.#current.archive;
    }
    const path = await this.#path(source);
    await this.#current?.archive.close();
    this.#current = undefined;
    const archive = await openDumpArchive(path);
    this.#current = { source, archive };
    return archive;
  }

  async read(id: string, attachment: RestoredAttachment): Promise<Buffer> {
    // A global link added after the checkpoint can reuse a file already saved under its original id.
    const candidates = id === attachment.entry ? [id] : [id, attachment.entry];
    for (const path of this.#checkpoints) {
      for (const candidate of candidates) {
        if (path === attachment.source && candidate === attachment.entry) {
          break;
        }
        if (this.#previous && this.#previous.path !== path) {
          await this.#previous.archive.close();
          this.#previous = undefined;
        }
        try {
          this.#previous ??= { path, archive: await openDumpArchive(path) };
          return await readAttachment(this.#previous.archive, candidate, attachment);
        } catch {
          // A checkpoint can be stale for just one entry. Only discard it if opening the archive failed.
          if (!this.#previous) {
            this.#checkpoints.delete(path);
            break;
          }
        }
      }
    }
    return readAttachment(await this.#open(attachment.source), attachment.entry, attachment);
  }

  async close() {
    try {
      await this.#previous?.archive.close();
    } finally {
      try {
        await this.#current?.archive.close();
      } finally {
        if (this.#directory) {
          await rm(this.#directory, { recursive: true, force: true });
        }
      }
    }
  }
}
