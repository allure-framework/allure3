import { ErrorKind, type RetryOptions, classifyError, shouldRetryUpload, withUploadRetry } from "./errors.js";

export type UploadRunResult<T> = { deferred: false; value: T } | { deferred: true };

const isSuspendingError = (error: unknown): boolean => classifyError(error) === ErrorKind.ResourceRecoverable;

export class UploadQueue {
  #pending = new Map<string | symbol, { name: string; task: () => Promise<unknown> }>();
  // names whose latest run failed with an error that is not retried
  #failed = new Set<string>();
  #suspended = false;

  get pendingNames(): string[] {
    return [...this.#pending.values()].map(({ name }) => name);
  }

  get failedNames(): string[] {
    return [...this.#failed];
  }

  async run<T>(
    name: string,
    task: () => Promise<T>,
    options: RetryOptions & { independentBatch?: boolean; onDeferred?: (error?: unknown) => void } = {},
  ): Promise<UploadRunResult<T>> {
    const { independentBatch, onDeferred, ...retryOptions } = options;
    // A snapshot supersedes older calls with the same name. An independent batch only contains its own items.
    const key = independentBatch ? Symbol(name) : name;

    if (this.#suspended) {
      this.#pending.set(key, { name, task });
      this.#failed.delete(name);
      onDeferred?.();
      return { deferred: true };
    }

    try {
      const value = await withUploadRetry(task, retryOptions);
      this.#pending.delete(key);
      this.#failed.delete(name);
      return { deferred: false, value };
    } catch (error) {
      if (!shouldRetryUpload(error)) {
        // an older pending task of the same name stays for flush(), so its content still has a chance
        this.#failed.add(name);
        throw error;
      }

      this.#pending.set(key, { name, task });
      this.#failed.delete(name);
      this.#suspended = isSuspendingError(error);
      onDeferred?.(error);
      return { deferred: true };
    }
  }

  async flush(retryOptions: RetryOptions = {}): Promise<string[]> {
    for (const [key, entry] of this.#pending) {
      try {
        await withUploadRetry(entry.task, retryOptions);
        if (this.#pending.get(key) === entry) {
          this.#pending.delete(key);
        }
      } catch {
        continue;
      }
    }

    this.#suspended = this.#pending.size > 0;

    return this.pendingNames;
  }
}
