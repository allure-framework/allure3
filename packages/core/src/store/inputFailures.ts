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
  readonly #local = new Map<string | ResultFile, { failure: InputFailure; possibleAttachment?: ResultFile }>();
  readonly #directories = new Set<string>();
  readonly #isLinkedAttachment: (file: ResultFile) => boolean;
  readonly #previous: InputFailure[] = [];
  readonly #restored: InputFailure[] = [];
  readonly #retries = new Map<string, PathResultFile>();
  readonly #existing = new Map<string, string>();

  constructor(isLinkedAttachment: (file: ResultFile) => boolean) {
    this.#isLinkedAttachment = isLinkedAttachment;
  }

  record: NonNullable<ResultsVisitor["recordInputFailure"]> = (file, kind, stage) => {
    const key = fileKey(file);
    this.#local.set(key, {
      failure: { kind, name: win32.basename(file.getOriginalFileName()) },
      possibleAttachment: kind === "result" && stage === "format" ? file : undefined,
    });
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

  recordDirectory(path: string) {
    this.#directories.add(path);
  }

  acceptDirectory(path: string) {
    this.#directories.delete(path);
  }

  *#localFailures(): Generator<InputFailure> {
    // A failed listing can hide either input kind. Keep both visible to existing dump readers.
    for (const path of this.#directories) {
      const name = win32.basename(path);
      yield { kind: "result", name: `test results in directory ${name}` };
      yield { kind: "metric", name: `metrics in directory ${name}` };
    }
    // A test may link a JSON attachment after its contents have already been read.
    for (const { failure, possibleAttachment } of this.#local.values()) {
      if (!possibleAttachment || !this.#isLinkedAttachment(possibleAttachment)) {
        yield failure;
      }
    }
  }

  async beginRerun(full: boolean) {
    if (full) {
      this.#previous.length = 0;
    } else {
      for (const failure of this.#localFailures()) {
        this.#previous.push(failure);
      }
    }
    for (const key of this.#local.keys()) {
      // Watchers skip paths present at startup. Only a rewrite belongs to the next attempt.
      if (typeof key === "string") {
        const before = await revision(key);
        if (before) this.#existing.set(key, before);
      }
    }
    this.#directories.clear();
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
    return [...this.#restored, ...this.#previous, ...this.#localFailures()];
  }
}
