import { stat } from "node:fs/promises";
import { resolve, win32 } from "node:path";

import type { InputFailure, ResultFile } from "@allurereport/plugin-api";
import { PathResultFile, type ResultsVisitor } from "@allurereport/reader-api";

import { isFileNotFoundError } from "../utils/misc.js";

const fileKey = (file: ResultFile) => (file instanceof PathResultFile ? resolve(file.path) : file);

const revision = async (path: string) => {
  try {
    const { ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
    return `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  } catch (error) {
    if (!isFileNotFoundError(error)) {
      throw error;
    }
    return undefined;
  }
};

export class InputFailures {
  readonly #local = new Map<string | ResultFile, InputFailure>();
  readonly #previous: InputFailure[] = [];
  readonly #restored: InputFailure[] = [];
  readonly #retries = new Map<string, PathResultFile>();
  readonly #existing = new Map<string, string>();

  record: NonNullable<ResultsVisitor["recordInputFailure"]> = (file, kind, stage) => {
    const key = fileKey(file);
    this.#local.set(key, { kind, name: win32.basename(file.getOriginalFileName()) });
    if (typeof key === "string") {
      this.#existing.delete(key);
      if (stage === "read") {
        this.#retries.set(key, new PathResultFile(key, file.getOriginalFileName()));
      } else {
        this.#retries.delete(key);
      }
    }
  };

  accept(file: ResultFile) {
    if (!this.#local.size && !this.#existing.size) {
      return;
    }
    const key = fileKey(file);
    this.#local.delete(key);
    if (typeof key === "string") {
      this.#retries.delete(key);
      this.#existing.delete(key);
    }
  }

  async beginRerun(full: boolean) {
    if (full) {
      this.#previous.length = 0;
    }
    for (const [key, failure] of this.#local) {
      if (!full) {
        this.#previous.push(failure);
      }
      // Watchers skip paths present at startup. Only a rewrite belongs to the next attempt.
      if (typeof key === "string") {
        const before = await revision(key);
        if (before) this.#existing.set(key, before);
      }
    }
    this.#local.clear();
  }

  async retryUnreadable(read: (file: ResultFile) => Promise<void>) {
    for (const file of this.#retries.values()) {
      await read(file);
    }
    for (const [path, before] of this.#existing) {
      const after = await revision(path);
      if (after && after !== before) {
        await read(new PathResultFile(path));
      }
    }
    this.#retries.clear();
  }

  restore(failures: InputFailure[]) {
    for (const failure of failures) {
      this.#restored.push(failure);
    }
  }

  snapshot() {
    return [...this.#restored, ...this.#previous, ...this.#local.values()];
  }
}
