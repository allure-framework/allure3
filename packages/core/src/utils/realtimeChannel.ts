import { EventEmitter } from "node:events";

import { AllureStoreEvents, RealtimeEvents, RealtimeEventsDispatcher, RealtimeSubscriber } from "./event.js";

/**
 * Owns the event bus used by realtime report generation.
 *
 * Store and CLI code publish through `dispatcher`; plugins subscribe through
 * `subscriber`. Full-report updates use `onResultLikeChanged` as a cheap invalidation
 * signal and let `RealtimeUpdateScheduler` decide when the rebuild should run.
 */
export class RealtimeChannel {
  readonly #emitter = new EventEmitter<AllureStoreEvents>();
  readonly #active = new Set<Promise<void>>();
  readonly #beforeDump = new Set<Promise<void>>();
  #closed = false;

  readonly dispatcher = new RealtimeEventsDispatcher(this.#emitter);
  readonly subscriber: RealtimeSubscriber;

  constructor(beforeTestResults?: () => void) {
    this.subscriber = new RealtimeSubscriber(this.#emitter, beforeTestResults, this.#startListener, () => this.#closed);
  }

  #startListener = (waitForDump: boolean) => {
    // Register before invoking the listener. It can itself call report.done().
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#active.add(promise);
    if (waitForDump) {
      this.#beforeDump.add(promise);
    }
    return () => {
      this.#active.delete(promise);
      this.#beforeDump.delete(promise);
      resolve();
    };
  };

  /**
   * Runs the listener synchronously when results, fixtures, or attachments change.
   *
   * Keep this callback cheap. It is meant to mark the report as dirty, not to rebuild
   * the report inline.
   */
  onResultLikeChanged(listener: () => void) {
    if (this.#closed) {
      return () => {};
    }
    this.#emitter.on(RealtimeEvents.TestResult, listener);
    this.#emitter.on(RealtimeEvents.TestFixtureResult, listener);
    this.#emitter.on(RealtimeEvents.AttachmentFile, listener);

    return () => {
      this.#emitter.off(RealtimeEvents.TestResult, listener);
      this.#emitter.off(RealtimeEvents.TestFixtureResult, listener);
      this.#emitter.off(RealtimeEvents.AttachmentFile, listener);
    };
  }

  close(): void {
    // Unlike offAll(), closing is terminal. No new listener can start during cleanup.
    this.#closed = true;
    this.subscriber.offAll();
  }

  async waitForDumpListeners(): Promise<void> {
    await Promise.all(this.#beforeDump);
  }

  // Regular listeners can await report.done() or a plugin hook. Keep their files
  // alive without making finalization wait for those listeners in turn.
  cleanupWhenIdle(cleanup: () => Promise<void>): Promise<void> | void {
    if (!this.#active.size) {
      return cleanup();
    }
    void Promise.all(this.#active).then(cleanup);
  }
}
