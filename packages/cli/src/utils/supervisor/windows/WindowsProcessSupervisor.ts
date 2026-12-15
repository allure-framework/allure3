import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createServer, type Socket, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  type Unknown,
  type ShallowKnown,
  isObject,
  ensureBoolean,
  ensureInt,
  ensureLiteral,
  isBoolean,
  isString,
  ensureString,
} from "@allurereport/reader-api";
import { KnownError } from "@allurereport/service";

import { supervisorDiagnosticsEnabled } from "../diagnostics.js";
import type { JobMonitor, SupervisedCommandOptions, ProcessCompletion, ProcessStartupInfo } from "../model.js";
import { ProcessSupervisorBase } from "../ProcessSupervisorBase.js";
import { ProcessHostOperationError } from "./error.js";
import { completionReasons } from "./model.js";
import type {
  HostResultType,
  HostRequestResult,
  HostError,
  HostRequest,
  HostResponse,
  HostTargetCompletedEvent,
  HostTargetStartedEvent,
} from "./model.js";

type PendingRequest = {
  expectedType: HostResultType;
  resolve: () => void;
  reject: (error: Error) => void;
};

const MAX_MESSAGE_BYTES = 1048576;
const START_TIMEOUT = 30_000;
const REQUEST_RESPONSE_TIMEOUT = 3_000;

const processHostPath = fileURLToPath(new URL("./process-host.exe", import.meta.url));

const encode = (message: HostRequest): Buffer => {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  if (!payload.length || payload.length > MAX_MESSAGE_BYTES) {
    throw new Error("Invalid frame size.");
  }

  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);

  return Buffer.concat([header, payload]);
};

const decode = (socket: Socket, onMessage: (message: ShallowKnown<HostResponse>) => void) => {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    try {
      if (typeof chunk === "string") {
        throw new Error("Expected binary frame data.");
      }

      pending = Buffer.concat([pending, chunk]);

      while (pending.length >= 4) {
        const size = pending.readUInt32LE(0);
        if (!size || size > MAX_MESSAGE_BYTES) {
          throw new Error("Invalid frame size.");
        }

        if (pending.length < size + 4) {
          break;
        }

        const text = new TextDecoder("utf-8", { fatal: true }).decode(pending.subarray(4, size + 4));

        pending = pending.subarray(size + 4);

        const message: Unknown<HostResponse> = JSON.parse(text);
        if (isObject(message)) {
          onMessage(message);
        } else {
          throw new Error("The message is not an object.");
        }
      }
    } catch (error) {
      socket.destroy(error as Error);
    }
  });
  socket.on("end", () => {
    if (pending.length) {
      socket.destroy(new Error("Truncated frame."));
    }
  });
};

export class WindowsProcessSupervisor extends ProcessSupervisorBase {
  protected readonly shell: boolean = false;
  protected readonly detached: boolean = false;

  protected readonly monitor: JobMonitor;

  #server: Server | undefined;
  #control: Socket | undefined;
  #wrapper: ChildProcess | undefined;
  #failed: boolean = false;
  #failure: unknown;

  #started: boolean = false;
  #startupInfo: ProcessStartupInfo | undefined;
  #startedPromise: Promise<number>;
  #resolveStartedPromise!: (value: number) => void;
  #rejectStartedPromise!: (reason: unknown) => void;

  #completed: boolean = false;
  #jobCompletion: Promise<ProcessCompletion>;
  #resolveJobCompletion!: (value: ProcessCompletion) => void;
  #rejectJobCompletion!: (reason: unknown) => void;

  #pipePath: string;

  #pendingRequests = new Map<string, PendingRequest>();

  #diagnosticFilePath: string;

  constructor(command: string, options: SupervisedCommandOptions = {}) {
    const pipeName = `win-supervisor-${randomUUID()}`;
    const pipePath = `\\\\.\\pipe\\${pipeName}`;

    const diagnosticFilePath = path.join(os.tmpdir(), `allure-process-host-diagnostics-${randomUUID()}.log`);

    super(processHostPath, {
      ...options,
      arguments: ["run", pipeName, command, ...(options.arguments ?? [])],
      environmentVariables: {
        ...options.environmentVariables,
        __ALLURE_PROCESS_HOST_DIAGNOSTICS__:
          options.logger?.debugEnabled && supervisorDiagnosticsEnabled()
            ? (process.env.__ALLURE_PROCESS_HOST_DIAGNOSTICS__ ?? "1")
            : "0",
        __ALLURE_PROCESS_HOST_DIAGNOSTICS_FILE__: diagnosticFilePath,
      },
    });

    this.#pipePath = pipePath;
    this.#diagnosticFilePath = diagnosticFilePath;

    this.monitor = {
      wait: async ({ code: hostExitCode, signal: hostSignal }: ProcessCompletion) => {
        if (hostExitCode !== 0 || hostSignal !== null) {
          if (this.#failed) {
            throw this.#failure;
          }

          throw await this.#buildHostFailure(hostExitCode, hostSignal);
        }

        return await this.#jobCompletion;
      },
      dispose: async () => {
        this.diagnostic("disposing Windows supervisor control connection");
        this.#disposeControl();

        try {
          await fs.unlink(this.#diagnosticFilePath);
        } catch {}

        // Use the default Node.js SIGINT handler from now on.
        this.stopListeningForSigint();
      },
    };

    this.#startedPromise = new Promise<number>((resolve, reject) => {
      this.#resolveStartedPromise = resolve;
      this.#rejectStartedPromise = reject;
    });

    this.#jobCompletion = new Promise<ProcessCompletion>((resolve, reject) => {
      this.#resolveJobCompletion = resolve;
      this.#rejectJobCompletion = reject;
    });

    // These promises can reject before startup/completion callers subscribe.
    // Observe them immediately without replacing the original rejecting promises.
    void this.#startedPromise.catch(() => {});
    void this.#jobCompletion.catch(() => {});
  }

  override async start() {
    if (this.#server) {
      throw new Error("The controller has already been started.");
    }

    this.listenForSigint();

    this.#server = createServer((socket) => {
      if (this.#control || this.#failed) {
        socket.destroy();
        return;
      }

      this.#control = socket;

      socket.on("error", (error) => {
        this.#fail(error);
      });

      decode(socket, (message) => {
        const { type } = message;
        switch (type) {
          case "diagnostics": {
            const stage = ensureString(message.stage);
            const hostPid = ensureInt(message.hostPid);
            const timestamp = ensureString(message.timestamp);
            if (stage !== undefined && hostPid !== undefined && timestamp !== undefined && isObject(message.details)) {
              this.diagnostic("Windows process host: " + stage, { hostPid, timestamp, details: message.details });
            }
            break;
          }

          case "completed":
            this.#handleCompletedMessage(message);
            break;

          case "started":
            this.#handleStartedMessage(message);
            break;

          case "stopResult":
          case "terminationResult":
            this.#handleRequestResultMessage(type, message);
            break;

          case "error":
            this.#handleErrorMessage(message);
            break;
        }
      });

      socket.on("close", () => {
        this.diagnostic("control connection closed", { started: this.#started, completed: this.#completed });
        if (!this.#completed || !this.#started) {
          this.#fail(new Error("Control connection closed before startup or completion."));
        }

        this.#disposeControl();
      });
    });

    this.#server.on("error", (error) => this.#fail(error));

    try {
      await new Promise<void>((resolve, reject) => {
        this.#server!.once("error", reject);
        this.#server!.listen(this.#pipePath, resolve);
      });

      // Cancellation while the pipe was being opened must not launch a wrapper.
      if (this.#failed) {
        this.#disposeControl();
        throw this.#failure;
      }

      // Base startup creates the child and completion promise synchronously.
      const startup = super.start();
      if (this.started) {
        this.#wrapper = this.process;
        void this.completion.catch((error: unknown) => this.#fail(error));
        this.#wrapper.once("error", (error) => this.#fail(error));
        this.#wrapper.once("close", (code, signal) => {
          // An established socket must drain: its completed frame may arrive
          // after the wrapper closes. Without a connection no frame can arrive.
          if (!this.#control) {
            this.#fail(new Error(`Process host exited before connecting (code ${code}, signal ${signal}).`));
          }
        });
      }

      await startup;
      await this.#waitForStartReport();
    } catch (error) {
      this.#fail(error);
      throw error;
    }
  }

  protected override getStartupInfo(): ProcessStartupInfo | undefined {
    return this.#startupInfo;
  }

  protected override interceptSigint() {
    if (this.#started) {
      return false;
    }

    // The target may not exist yet and cannot reliably receive this interrupt.
    // Abort startup without depending on the control connection being ready.
    this.#fail(new KnownError("Allure run startup cancelled by Ctrl+C."));
    return true;
  }

  protected override handleGracefulStopError(error: unknown) {
    this.#reportHostError("Unable to gracefully stop the process. Press CTRL+C again to force termination.", error);
  }

  protected override handleForcedTerminationError(error: unknown) {
    this.#fail(error);
  }

  protected override async requestGracefulStop(signal: AbortSignal) {
    const control = this.#getRequestControl();
    if (!control) {
      return;
    }

    let onAbort!: () => void;

    signal.throwIfAborted();

    const requestId = randomUUID();
    const response = new Promise<void>((resolve, reject) => {
      this.#pendingRequests.set(requestId, { resolve, reject, expectedType: "stopResult" });
    });

    // Follow the graceful stop timeout policy defined by the base class.
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      const message = encode({ type: "stop", requestId });
      control.write(message);
      if (signal.aborted) {
        return;
      }

      await Promise.race([response, aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.#pendingRequests.delete(requestId);
    }
  }

  protected override async requestForcedTermination() {
    const control = this.#getRequestControl();
    if (!control) {
      return;
    }

    const abortController = new AbortController();
    const { signal } = abortController;
    const requestId = randomUUID();
    const response = new Promise<void>((resolve, reject) => {
      this.#pendingRequests.set(requestId, { resolve, reject, expectedType: "terminationResult" });
    });
    try {
      control.write(encode({ type: "terminate", requestId }));
      await Promise.race([
        response,
        delay(REQUEST_RESPONSE_TIMEOUT, undefined, { signal }).then(() => {
          throw new KnownError(`Timed out waiting for the terminate request to complete.`);
        }),
      ]);
    } catch (error) {
      this.#fail(error);
      throw error;
    } finally {
      this.#pendingRequests.delete(requestId);
      abortController.abort();
    }
  }

  async #buildHostFailure(code: number | null, signal: NodeJS.Signals | null) {
    const message = signal
      ? `Windows process host was terminated by signal ${signal}.`
      : code !== null
        ? `Windows process host exited with code ${code}.`
        : "Windows process host exited unexpectedly.";

    try {
      const content = (await fs.readFile(this.#diagnosticFilePath, "utf-8")).trim();
      return new Error(
        content ? `${message}\nHost diagnostics:\n${content}` : `${message}\nThe host diagnostic file was empty.`,
      );
    } catch (e) {
      const readError = e instanceof Error ? e.message : String(e);
      return new Error(`${message}\nFailed to read the host diagnostic file: ${readError}`);
    }
  }

  #handleCompletedMessage(message: ShallowKnown<HostTargetCompletedEvent>) {
    this.diagnostic("completed frame received", { rootExitCode: String(message.rootExitCode), reason: message.reason });

    const exitCode = ensureInt(message.rootExitCode);

    if (exitCode === undefined) {
      this.#fail(new Error("Root exit code is undefined."));
    } else {
      this.#completed = true;
      for (const pendingRequest of this.#pendingRequests.values()) {
        pendingRequest.resolve();
      }
      const reason = ensureLiteral(message.reason, completionReasons);
      this.#resolveJobCompletion({ code: reason === "terminated" ? 1 : exitCode, signal: null });
    }
  }

  #handleStartedMessage(message: ShallowKnown<HostTargetStartedEvent>) {
    const rootPid = ensureInt(message.rootPid);
    if (rootPid === undefined) {
      this.#fail(new Error("Root PID is undefined."));
    } else {
      this.#started = true;
      this.#resolveStartedPromise(rootPid);
      this.#startupInfo = { pid: rootPid };
    }
  }

  #handleRequestResultMessage(type: string, message: ShallowKnown<HostRequestResult>) {
    const { requestId, success } = message;

    if (!isString(requestId) || !requestId.trim() || !isBoolean(success)) {
      this.#fail(new Error(`Invalid ${type} message from the process host.`));
      return;
    }

    const pendingRequest = this.#pendingRequests.get(requestId);
    if (!pendingRequest) {
      // A response can arrive after the request has been retired during shutdown.
      this.#reportHostError(`No pending ${type} request found for requestId ${requestId}.`);
      return;
    }

    if (pendingRequest.expectedType !== type) {
      this.#fail(
        new Error(`Expected ${pendingRequest.expectedType} for requestId ${requestId}, but received ${type}.`),
      );
      return;
    }

    if (success) {
      pendingRequest.resolve();
    } else {
      const { error } = message;
      if (!isObject(error)) {
        this.#fail(new Error(`Invalid error object in ${type} message from the process host.`));
        return;
      }

      const hostError = this.#createHostError(error);
      pendingRequest.reject(hostError);
    }
  }

  #handleErrorMessage(message: ShallowKnown<HostError>) {
    const hostError = this.#createHostError(message);

    const { requestId } = message;
    if (isString(requestId)) {
      const pendingRequest = this.#pendingRequests.get(requestId);
      if (pendingRequest) {
        pendingRequest.reject(hostError);
      }
    }

    if (hostError.fatal) {
      this.#fail(hostError);
      return;
    }

    this.#reportHostError(hostError.message, hostError);
  }

  #createHostError(data: ShallowKnown<HostError>) {
    const message = ensureString(data.message) || "The process host signaled an error.";
    const isFatal = ensureBoolean(data.fatal) ?? false;
    const operation = ensureString(data.operation);
    const win32Error = ensureInt(data.win32Error);

    return new ProcessHostOperationError(message, isFatal, operation, win32Error);
  }

  #disposeControl() {
    this.#control?.destroy();
    if (this.#server?.listening) {
      this.#server.close();
    }
  }

  #reportHostError(logMessage: string, errorMessage?: unknown) {
    const reason = errorMessage ? `: ${errorMessage instanceof Error ? errorMessage.message : errorMessage}` : "";
    const message = `${logMessage}${reason}`;
    this.error(
      message,
      errorMessage
        ? errorMessage instanceof Error
          ? errorMessage
          : new Error(String(errorMessage))
        : new Error(logMessage),
    );
  }

  #fail(error: unknown) {
    if (this.#failed) {
      return;
    }
    this.#failed = true;
    this.#failure = error;
    this.#rejectStartedPromise(error);
    this.#rejectJobCompletion(error);
    this.#disposeControl();

    this.stopListeningForSigint();

    for (const pendingRequest of this.#pendingRequests.values()) {
      pendingRequest.reject(error instanceof Error ? error : new Error(String(error)));
    }

    // Do not wait for the control protocol on failure. Killing the wrapper
    // closes its owning job handle, which also terminates any launched children.
    const wrapper = this.#wrapper;
    if (wrapper && wrapper.exitCode === null && wrapper.signalCode === null) {
      try {
        if (!wrapper.kill("SIGKILL")) {
          this.error("Unable to terminate the process host.", new Error("The kill request was not delivered."));
        }
      } catch (killError) {
        this.error(
          "Unable to terminate the process host.",
          killError instanceof Error ? killError : new Error(String(killError)),
        );
      }
    }
  }

  async #waitForStartReport() {
    const controller = new AbortController();
    const { signal } = controller;

    try {
      return await Promise.race([
        this.#startedPromise,
        delay(START_TIMEOUT, undefined, { signal }).then(() => {
          throw new KnownError("Timed out waiting for the process to start.");
        }),
      ]);
    } finally {
      controller.abort();
    }
  }

  #getRequestControl(): Socket | undefined {
    if (this.#failed) {
      throw this.#failure;
    }
    if (this.#completed) {
      return undefined;
    }

    const control = this.#control;
    if (!control || control.destroyed || !control.writable || control.writableEnded || control.readableEnded) {
      const error = new Error("The process host control connection is unavailable.");
      this.#fail(error);
      throw error;
    }
    return control;
  }
}
