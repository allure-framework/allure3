import console from "node:console";
import { EventEmitter } from "node:events";
import { setTimeout } from "node:timers/promises";

import type { AllureQualityGateResult } from "@allurereport/core-api";
import type {
  BatchOptions,
  ExitCode,
  PluginGlobalError,
  RealtimeEventsDispatcher as RealtimeEventsDispatcherType,
  RealtimeListenerResult,
  RealtimeSubscriber as RealtimeSubscriberType,
  ResultFile,
} from "@allurereport/plugin-api";

export enum RealtimeEvents {
  TestResult = "testResult",
  TestFixtureResult = "testFixtureResult",
  AttachmentFile = "attachmentFile",
  QualityGateResults = "qualityGateResults",
  GlobalAttachment = "globalAttachment",
  GlobalError = "globalError",
  ProcessGlobalAttachment = "processGlobalAttachment",
  ProcessGlobalError = "processGlobalError",
  ProcessGlobalsReset = "processGlobalsReset",
  GlobalExitCode = "globalExitCode",
}

export interface AllureStoreEvents {
  [RealtimeEvents.QualityGateResults]: [AllureQualityGateResult[]];
  [RealtimeEvents.TestResult]: [string];
  [RealtimeEvents.TestFixtureResult]: [string];
  [RealtimeEvents.AttachmentFile]: [string];
  [RealtimeEvents.GlobalAttachment]: [{ attachment: ResultFile; fileName?: string; environment?: string }];
  [RealtimeEvents.ProcessGlobalAttachment]: [{ attachment: ResultFile; fileName?: string; environment?: string }];
  [RealtimeEvents.GlobalExitCode]: [ExitCode];
  [RealtimeEvents.GlobalError]: [PluginGlobalError];
  [RealtimeEvents.ProcessGlobalError]: [PluginGlobalError];
  [RealtimeEvents.ProcessGlobalsReset]: [];
}

type RealtimeListener<T extends unknown[]> = (...args: T) => RealtimeListenerResult;
type BatchedRealtimeListener = (args: string[]) => RealtimeListenerResult;

interface BatchHandler {
  buffer: string[];
  cycle?: Promise<void>;
  abortController?: AbortController;
  closed: boolean;
}

/**
 * Publishes store changes to realtime subscribers.
 */
export class RealtimeEventsDispatcher implements RealtimeEventsDispatcherType {
  readonly #emitter: EventEmitter<AllureStoreEvents>;

  constructor(emitter: EventEmitter<AllureStoreEvents>) {
    this.#emitter = emitter;
  }

  sendGlobalAttachment(attachment: ResultFile, fileName?: string, environment?: string) {
    this.#emitter.emit(RealtimeEvents.GlobalAttachment, { attachment, fileName, environment });
  }

  sendProcessGlobalAttachment(attachment: ResultFile, fileName?: string, environment?: string) {
    this.#emitter.emit(RealtimeEvents.ProcessGlobalAttachment, { attachment, fileName, environment });
  }

  sendGlobalExitCode(codes: ExitCode) {
    this.#emitter.emit(RealtimeEvents.GlobalExitCode, codes);
  }

  sendGlobalError(error: PluginGlobalError) {
    this.#emitter.emit(RealtimeEvents.GlobalError, error);
  }

  sendProcessGlobalError(error: PluginGlobalError) {
    this.#emitter.emit(RealtimeEvents.ProcessGlobalError, error);
  }

  sendProcessGlobalsReset() {
    this.#emitter.emit(RealtimeEvents.ProcessGlobalsReset);
  }

  sendQualityGateResults(payload: AllureQualityGateResult[]) {
    this.#emitter.emit(RealtimeEvents.QualityGateResults, payload ?? []);
  }

  sendTestResult(trId: string) {
    this.#emitter.emit(RealtimeEvents.TestResult, trId);
  }

  sendTestFixtureResult(tfrId: string) {
    this.#emitter.emit(RealtimeEvents.TestFixtureResult, tfrId);
  }

  sendAttachmentFile(afId: string) {
    this.#emitter.emit(RealtimeEvents.AttachmentFile, afId);
  }
}

/**
 * Subscriptions used by plugins and core code that react to realtime store changes.
 *
 * Result-like events are batched by id. Global events are delivered immediately.
 */
export class RealtimeSubscriber implements RealtimeSubscriberType {
  readonly #emitter: EventEmitter<AllureStoreEvents>;
  readonly #beforeTestResults?: () => void;
  readonly #startListener?: (waitForDump: boolean) => () => void;
  readonly #isClosed?: () => boolean;
  #handlers: BatchHandler[] = [];

  constructor(
    emitter: EventEmitter<AllureStoreEvents>,
    beforeTestResults?: () => void,
    startListener?: (waitForDump: boolean) => () => void,
    isClosed?: () => boolean,
  ) {
    this.#emitter = emitter;
    this.#beforeTestResults = beforeTestResults;
    this.#startListener = startListener;
    this.#isClosed = isClosed;
  }

  onGlobalAttachment(
    listener: (payload: { attachment: ResultFile; fileName?: string; environment?: string }) => RealtimeListenerResult,
  ) {
    return this.#onEvent(RealtimeEvents.GlobalAttachment, listener);
  }

  onProcessGlobalAttachment(
    listener: (payload: { attachment: ResultFile; fileName?: string; environment?: string }) => RealtimeListenerResult,
  ) {
    return this.#onEvent(RealtimeEvents.ProcessGlobalAttachment, listener);
  }

  onGlobalExitCode(listener: (payload: ExitCode) => RealtimeListenerResult) {
    return this.#onEvent(RealtimeEvents.GlobalExitCode, listener);
  }

  onGlobalError(listener: (error: PluginGlobalError) => RealtimeListenerResult) {
    return this.#onEvent(RealtimeEvents.GlobalError, listener);
  }

  onProcessGlobalError(listener: (error: PluginGlobalError) => RealtimeListenerResult) {
    return this.#onEvent(RealtimeEvents.ProcessGlobalError, listener);
  }

  onProcessGlobalsReset(listener: () => RealtimeListenerResult) {
    return this.#onEvent(RealtimeEvents.ProcessGlobalsReset, listener);
  }

  onQualityGateResults(listener: (payload: AllureQualityGateResult[]) => RealtimeListenerResult) {
    return this.#onEvent(RealtimeEvents.QualityGateResults, listener);
  }

  /**
   * Subscribe to test result ids.
   *
   * Ids are collected for up to `maxTimeout` ms. A subscriber is never called twice
   * at the same time; ids received while the listener is running are sent in the
   * next batch.
   */
  onTestResults(listener: (trIds: string[]) => RealtimeListenerResult, options: BatchOptions = {}) {
    return this.#onBatchedEvent(
      RealtimeEvents.TestResult,
      (trIds) => {
        this.#beforeTestResults?.();

        return listener(trIds);
      },
      options,
    );
  }

  /**
   * Subscribe to test fixture result ids.
   *
   * @see {@link onTestResults} for batching semantics.
   */
  onTestFixtureResults(listener: (tfrIds: string[]) => RealtimeListenerResult, options: BatchOptions = {}) {
    return this.#onBatchedEvent(RealtimeEvents.TestFixtureResult, listener, options);
  }

  /**
   * Subscribe to attachment file ids.
   *
   * @see {@link onTestResults} for batching semantics.
   */
  onAttachmentFiles(listener: (afIds: string[]) => RealtimeListenerResult, options: BatchOptions = {}) {
    return this.#onBatchedEvent(RealtimeEvents.AttachmentFile, listener, options);
  }

  async #runListener<T extends unknown[]>(listener: RealtimeListener<T>, args: T, waitForDump = false): Promise<void> {
    const finish = this.#startListener?.(waitForDump);
    try {
      await listener(...args);
    } catch (err) {
      console.error("can't execute listener", err);
    } finally {
      finish?.();
    }
  }

  #onEvent(event: keyof AllureStoreEvents, listener: (...args: any[]) => RealtimeListenerResult) {
    if (this.#isClosed?.()) {
      return () => {};
    }
    const handler = (...args: any[]) => {
      void this.#runListener(listener, args);
    };

    this.#emitter.on(event, handler);

    return () => {
      this.#emitter.off(event, handler);
    };
  }

  #onBatchedEvent(
    event: RealtimeEvents.TestResult | RealtimeEvents.TestFixtureResult | RealtimeEvents.AttachmentFile,
    listener: BatchedRealtimeListener,
    { maxTimeout, waitForCompletionOnDump }: BatchOptions,
  ) {
    if (this.#isClosed?.()) {
      return () => {};
    }
    const { dispose, eventHandler } = this.#createBatchHandler({ maxTimeout, waitForCompletionOnDump }, listener);

    this.#emitter.on(event, eventHandler);

    return () => {
      this.#emitter.off(event, eventHandler);
      dispose();
    };
  }

  offAll(): void {
    this.#emitter.removeAllListeners();

    for (const handler of this.#handlers) {
      this.#disposeBatchHandler(handler);
    }

    this.#handlers = [];
  }

  /**
   * Creates one batching queue for one subscription.
   *
   * The listener may be sync or async. Either way, the next batch waits until the
   * current listener call settles, so slow subscribers do not overlap with themselves.
   */
  #createBatchHandler(options: BatchOptions, listener: BatchedRealtimeListener) {
    const handler: BatchHandler = {
      buffer: [],
      closed: false,
    };

    this.#handlers.push(handler);

    const eventHandler = (trId: string) => {
      if (handler.closed) {
        return;
      }

      handler.buffer.push(trId);

      // A delivery cycle is already scheduled or running.
      if (handler.cycle) {
        return;
      }

      handler.cycle = this.#runBatchHandler(handler, options, listener);
    };

    return {
      dispose: () => this.#disposeBatchHandler(handler),
      eventHandler,
    };
  }

  async #runBatchHandler(
    handler: BatchHandler,
    { maxTimeout = 100, waitForCompletionOnDump }: BatchOptions,
    listener: BatchedRealtimeListener,
  ) {
    try {
      while (!handler.closed && handler.buffer.length > 0) {
        handler.abortController = new AbortController();
        await setTimeout<void>(maxTimeout, undefined, { signal: handler.abortController.signal });
        handler.abortController = undefined;

        if (handler.closed) {
          return;
        }

        const bufferCopy = [...handler.buffer];

        handler.buffer = [];

        await this.#runListener(listener, [bufferCopy], waitForCompletionOnDump);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        return;
      }

      handler.buffer = [];
      console.error("can't execute listener", err);
    } finally {
      handler.abortController = undefined;
      handler.cycle = undefined;
    }
  }

  #disposeBatchHandler(handler: BatchHandler) {
    handler.closed = true;
    handler.abortController?.abort();
    handler.abortController = undefined;
    handler.buffer = [];
    handler.cycle = undefined;
    this.#handlers = this.#handlers.filter((registeredHandler) => registeredHandler !== handler);
  }
}
