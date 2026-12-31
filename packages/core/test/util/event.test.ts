import console from "node:console";
import { EventEmitter } from "node:events";
import { setTimeout } from "node:timers/promises";

import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { AllureStoreEvents, RealtimeEvents, RealtimeSubscriber } from "../../src/utils/event.js";
import { RealtimeChannel } from "../../src/utils/realtimeChannel.js";

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("event");
  await label("coverage", "report-engine");
});

describe("Events", () => {
  it("delivers a single ordered batch to a synchronous listener by default", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const batches: string[][] = [];
    events.onTestResults((ids) => {
      batches.push(ids);
    });

    const ids = Array.from({ length: 9 }, (_, i) => `id${i}`);
    const send = (id: string) => emitter.emit(RealtimeEvents.TestResult, id);
    ids.slice(0, 4).forEach(send);
    await setTimeout(40);
    expect(batches).toEqual([]);
    ids.slice(4).forEach(send);
    await setTimeout(110); // Both turns fall within the default 100 ms window.
    expect(batches).toEqual([ids]);
  });

  it("sends consecutive batches to one subscriber", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const listener = vi.fn();
    events.onTestResults(listener, { maxTimeout: 0 });

    emitter.emit(RealtimeEvents.TestResult, "first");
    emitter.emit(RealtimeEvents.TestResult, "second");
    await setTimeout(0);
    emitter.emit(RealtimeEvents.TestResult, "third");
    emitter.emit(RealtimeEvents.TestResult, "fourth");
    await setTimeout(0);

    expect(listener.mock.calls).toEqual([[["first", "second"]], [["third", "fourth"]]]);
  });

  it("sends asynchronously emitted ids to every subscriber in order", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const first = vi.fn();
    const second = vi.fn();
    events.onTestResults(first, { maxTimeout: 0 });
    events.onTestResults(second, { maxTimeout: 0 });

    const ids = Array.from({ length: 9 }, (_, i) => `id${i}`);
    for (const id of ids) {
      await Promise.resolve();
      emitter.emit(RealtimeEvents.TestResult, id);
    }
    await setTimeout(0);

    for (const listener of [first, second]) {
      expect(listener.mock.calls).toEqual([[ids]]);
    }
  });

  it("cancels pending events and allows new subscriptions after offAll", async () => {
    const { subscriber, dispatcher } = new RealtimeChannel();
    const listener = vi.fn();
    subscriber.onTestResults(listener, { maxTimeout: 0 });
    dispatcher.sendTestResult("123");
    const result: void = subscriber.offAll();
    expect(result).toBeUndefined();
    await setTimeout(0);
    expect(listener).toBeCalledTimes(0);

    subscriber.onGlobalError(listener);
    dispatcher.sendGlobalError({ message: "after reset" });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("should abort pending batched events on unsubscribe", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const listener = vi.fn();
    const unsubscribe = events.onTestResults(listener, { maxTimeout: 0 });

    emitter.emit(RealtimeEvents.TestResult, "123");
    unsubscribe();

    await setTimeout(0);

    expect(listener).not.toBeCalled();
  });

  it("should log batched listener errors", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const error = new Error("listener failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    events.onTestResults(vi.fn().mockRejectedValue(error), { maxTimeout: 0 });
    emitter.emit(RealtimeEvents.TestResult, "123");

    await setTimeout(0);

    expect(consoleError).toBeCalledWith("can't execute listener", error);

    consoleError.mockRestore();
  });

  it("should wait for an active batched listener before delivering the next batch", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();
    const listener = vi.fn(([id]: string[]) => {
      if (id === "first") {
        started.resolve();
        return release.promise;
      }
      delivered.resolve();
    });

    events.onTestResults(listener, { maxTimeout: 0 });
    emitter.emit(RealtimeEvents.TestResult, "first");
    await started.promise;
    expect(listener).toHaveBeenCalledWith(["first"]);

    emitter.emit(RealtimeEvents.TestResult, "second");
    await setTimeout(0);
    expect(listener).toHaveBeenCalledTimes(1);

    release.resolve();
    await delivered.promise;
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(["second"]);
  });

  it("should start direct listeners synchronously", () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const listener = vi.fn(() => Promise.resolve());

    events.onGlobalError(listener);
    emitter.emit(RealtimeEvents.GlobalError, { message: "global failure" });

    expect(listener).toBeCalledWith({ message: "global failure" });
  });

  it("should dispatch process global events synchronously", () => {
    const channel = new RealtimeChannel();
    const attachmentListener = vi.fn();
    const errorListener = vi.fn();
    const resetListener = vi.fn();
    const attachment = {} as never;

    channel.subscriber.onProcessGlobalAttachment(attachmentListener);
    channel.subscriber.onProcessGlobalError(errorListener);
    channel.subscriber.onProcessGlobalsReset(resetListener);

    channel.dispatcher.sendProcessGlobalAttachment(attachment, "stderr.txt", "qa");
    channel.dispatcher.sendProcessGlobalError({ message: "process failed", environment: "qa" });
    channel.dispatcher.sendProcessGlobalsReset();

    expect(attachmentListener).toBeCalledWith({ attachment, fileName: "stderr.txt", environment: "qa" });
    expect(errorListener).toBeCalledWith({ message: "process failed", environment: "qa" });
    expect(resetListener).toBeCalledTimes(1);
  });

  it("should log direct listener sync throws", async () => {
    const emitter = new EventEmitter<AllureStoreEvents>();
    const events = new RealtimeSubscriber(emitter);
    const error = new Error("listener failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    events.onGlobalError(
      vi.fn((): Promise<void> => {
        throw error;
      }),
    );
    emitter.emit(RealtimeEvents.GlobalError, { message: "global failure" });

    await setTimeout(0);

    expect(consoleError).toBeCalledWith("can't execute listener", error);

    consoleError.mockRestore();
  });

  it.each(["unsubscribe", "close"])("stops synchronous result-like changes on %s", (action) => {
    const channel = new RealtimeChannel();
    const listener = vi.fn();
    const unsubscribe = channel.onResultLikeChanged(listener);
    const sendChanges = () => {
      channel.dispatcher.sendTestResult("tr-1");
      channel.dispatcher.sendTestFixtureResult("tfr-1");
      channel.dispatcher.sendAttachmentFile("af-1");
    };

    sendChanges();
    expect(listener).toHaveBeenCalledTimes(3);
    listener.mockClear();
    if (action === "close") {
      channel.close();
    } else {
      unsubscribe();
    }
    sendChanges();
    expect(listener).not.toHaveBeenCalled();
  });

  it("defers cleanup for an unsubscribed listener even if another listener fails", async () => {
    const channel = new RealtimeChannel();
    const resume = Promise.withResolvers<void>();
    const order: string[] = [];
    const error = new Error("listener failed");
    channel.subscriber.onGlobalError(vi.fn().mockRejectedValue(error));
    const unsubscribe = channel.subscriber.onGlobalError(async () => {
      await resume.promise;
      order.push("delivered");
    });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      channel.dispatcher.sendGlobalError({ message: "failure" });
      unsubscribe();
      channel.close();
      const cleaned = Promise.withResolvers<void>();
      await channel.cleanupWhenIdle(async () => {
        order.push("cleaned");
        cleaned.resolve();
      });
      resume.resolve();
      await cleaned.promise;

      expect(order).toEqual(["delivered", "cleaned"]);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith("can't execute listener", error);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("cancels queued events and stops new subscriptions when the channel closes", async () => {
    const channel = new RealtimeChannel();
    const listener = vi.fn();

    channel.subscriber.onTestResults(listener, { maxTimeout: 0 });
    channel.dispatcher.sendTestResult("tr-1");
    channel.close();

    const unsubscribe = channel.subscriber.onGlobalExitCode(listener);
    channel.subscriber.onTestResults(listener, { maxTimeout: 0 });
    channel.onResultLikeChanged(listener);
    channel.dispatcher.sendGlobalExitCode({ original: 0 });
    channel.dispatcher.sendTestResult("tr-2");
    await setTimeout(0);
    unsubscribe();

    expect(listener).not.toBeCalled();
  });
});
