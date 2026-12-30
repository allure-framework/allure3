import { readConfig } from "@allurereport/core";
import { ExpressionError } from "@allurereport/core-api";
import { serve } from "@allurereport/static-server";
import { epic, feature, label, story } from "allure-js-commons";
import { run } from "clipanion";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { WatchCommand } from "../../src/commands/watch.js";

const { exitMock, discoveryUpdateHandlers, newFilesInDirectoryWatcherMock, nameWatcherMock, globWatcherMock } =
  vi.hoisted(() => {
    return {
      exitMock: vi.fn(),
      discoveryUpdateHandlers: [] as ((newDirs: Set<string>, deletedDirs: Set<string>) => Promise<void>)[],
      newFilesInDirectoryWatcherMock: vi.fn(() => ({
        initialScan: vi.fn().mockResolvedValue(undefined),
        abort: vi.fn().mockResolvedValue(undefined),
      })),
      nameWatcherMock: vi.fn(
        (_cwd: string, update: (newDirs: Set<string>, deletedDirs: Set<string>) => Promise<void>) => {
          discoveryUpdateHandlers.push(update);

          return {
            initialScan: vi.fn().mockResolvedValue(undefined),
            abort: vi.fn().mockResolvedValue(undefined),
          };
        },
      ),
      globWatcherMock: vi.fn(
        (
          _cwd: string,
          _patterns: readonly string[],
          update: (newDirs: Set<string>, deletedDirs: Set<string>) => Promise<void>,
        ) => {
          discoveryUpdateHandlers.push(update);

          return {
            initialScan: vi.fn().mockResolvedValue(undefined),
            abort: vi.fn().mockResolvedValue(undefined),
          };
        },
      ),
    };
  });

vi.mock("node:console", async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("node:process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:process") & { default: typeof import("node:process") }>();
  const exitFn = (...args: unknown[]) => exitMock(...args);
  const processProxy = new Proxy(actual.default, {
    get: (target, prop, receiver) => (prop === "exit" ? exitFn : Reflect.get(target, prop, receiver)),
  });

  return {
    ...actual,
    default: processProxy,
    exit: exitFn,
  };
});
vi.mock("../../src/utils/cleanOutput.js", () => ({ cleanOutputDirectory: vi.fn() }));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal()),
  realpath: vi.fn().mockResolvedValue("/cwd"),
  rm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@allurereport/core", async () => {
  const { AllureReportMock } = await import("../utils.js");

  return {
    AllureReport: AllureReportMock,
    readConfig: vi.fn(),
  };
});
vi.mock("@allurereport/static-server", () => ({
  serve: vi.fn().mockResolvedValue({
    url: "http://localhost:1234",
    open: vi.fn(),
    stop: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock("../../src/commands/commons/resultsDiscovery.js", () => ({
  allureResultsDirectoriesGlobWatcher: globWatcherMock,
}));
vi.mock("@allurereport/directory-watcher", () => ({
  allureResultsDirectoriesWatcher: nameWatcherMock,
  newFilesInDirectoryWatcher: newFilesInDirectoryWatcherMock,
  difference: vi.fn(),
  watch: vi.fn(() => ({
    initialScan: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
  })),
}));
vi.mock("../../src/utils/signals.js", () => ({
  notifySignals: vi.fn(() => ({
    signal: {},
    info: () => ({ signal: "SIGINT", code: 130 }),
    dispose: vi.fn(),
  })),
  waitForAbort: vi.fn().mockResolvedValue(undefined),
  boundedTerminationSignal: vi.fn(() => ({})),
}));

beforeEach(async () => {
  await epic("coverage");
  await feature("cli-run");
  await story("watch");
  await label("coverage", "cli-run");
  vi.clearAllMocks();
  discoveryUpdateHandlers.length = 0;

  (readConfig as ReturnType<typeof vi.fn>).mockResolvedValue({
    output: "./allure-report",
    open: false,
    plugins: [],
  });
});

describe("watch command --new-only with dynamic directory discovery", () => {
  it.each(["initial backlog", "shutdown"])("cleans up and rejects environment failures during %s", async (phase) => {
    const { AllureReportMock } = await import("../utils.js");
    const { notifySignals, waitForAbort } = await import("../../src/utils/signals.js");
    vi.mocked(waitForAbort)
      .mockReset()
      .mockResolvedValue(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise(() => {}));
    const error = new ExpressionError('Invalid expression at environments["firefox"].matcher');
    AllureReportMock.prototype.readResult.mockRejectedValueOnce(error);
    let processFile!: (path: string) => Promise<void>;
    const directoryAbort = vi.fn(async () => {
      if (phase === "shutdown") await processFile("test-result.json");
    });
    const discoveryAbort = vi.fn().mockResolvedValue(undefined);
    nameWatcherMock.mockImplementationOnce((_cwd, update) => ({
      initialScan: vi.fn(async () => update(new Set(["/cwd/allure-results"]), new Set())),
      abort: discoveryAbort,
    }));
    newFilesInDirectoryWatcherMock.mockImplementationOnce((...args: unknown[]) => ({
      initialScan: vi.fn(async () => {
        processFile = args[1] as (path: string) => Promise<void>;
        if (phase === "initial backlog") await processFile("test-result.json");
      }),
      abort: directoryAbort,
    }));
    const command = new WatchCommand();
    command.resultsDir = [];

    const result = await command.execute().catch((cause) => cause);

    expect(result).toBe(error);
    expect(directoryAbort).toHaveBeenCalledOnce();
    expect(discoveryAbort).toHaveBeenCalledOnce();
    const server = await vi.mocked(serve).mock.results.at(-1)?.value;
    expect(server?.stop).toHaveBeenCalled();
    expect(vi.mocked(notifySignals).mock.results.at(-1)?.value.dispose).toHaveBeenCalled();
  });
  it("requests real-time plugin selection when resolving the shared config", async () => {
    await run(WatchCommand, ["watch"]);

    expect(readConfig).toHaveBeenCalledWith("/cwd", undefined, expect.objectContaining({ realTime: true }));
  });

  it("keeps configured plugin IDs when they overlap with internal watch plugins", async () => {
    const { AllureReportMock } = await import("../utils.js");
    const ids = ["watch log", "watch log-2", "server reload"];
    const plugins = ids.map((id) => ({ id, enabled: true, options: {}, plugin: {} }));
    vi.mocked(readConfig, { partial: true }).mockResolvedValueOnce({ output: "./allure-report", plugins });

    await run(WatchCommand, ["watch"]);

    const config = AllureReportMock.mock.calls[0][0] as { plugins: typeof plugins };
    expect(config.plugins).toEqual(expect.arrayContaining(plugins));
    expect(new Set(config.plugins.map(({ id }) => id)).size).toBe(ids.length + 2);
  });

  it("opens the first enabled report requesting open", async () => {
    vi.mocked(readConfig, { partial: true }).mockResolvedValueOnce({
      output: "./allure-report",
      plugins: [
        { id: "disabled", enabled: false, options: { open: true }, plugin: {} },
        { id: "active", enabled: true, options: { open: true }, plugin: {} },
      ],
    });

    await run(WatchCommand, ["watch"]);

    const server = await vi.mocked(serve).mock.results.at(-1)?.value;
    expect(server.open).toHaveBeenCalledWith(expect.stringMatching(/active$/));
  });

  it("only skips the backlog for directories present at the initial scan, not ones discovered later", async () => {
    await run(WatchCommand, ["watch", "--new-only"]);

    // first discovery round: directory present from the start
    await discoveryUpdateHandlers[0](new Set(["/cwd/pkg-a/allure-results"]), new Set());
    // second discovery round: a directory created after watch started
    await discoveryUpdateHandlers[0](new Set(["/cwd/pkg-b/allure-results"]), new Set());

    expect(newFilesInDirectoryWatcherMock).toHaveBeenCalledWith(
      "/cwd/pkg-a/allure-results",
      expect.any(Function),
      expect.objectContaining({ ignoreInitial: true }),
    );
    expect(newFilesInDirectoryWatcherMock).toHaveBeenCalledWith(
      "/cwd/pkg-b/allure-results",
      expect.any(Function),
      expect.objectContaining({ ignoreInitial: false }),
    );
  });
});

describe("watch server host", () => {
  it("passes --host to the config and the server", async () => {
    (readConfig as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      output: "./allure-report",
      open: false,
      plugins: [],
      host: "127.0.0.1",
    });

    await run(WatchCommand, ["watch", "--host", "127.0.0.1"]);

    expect(readConfig).toHaveBeenCalledWith("/cwd", undefined, expect.objectContaining({ host: "127.0.0.1" }));
    expect(serve).toHaveBeenCalledWith(expect.objectContaining({ host: "127.0.0.1" }));
  });
});

describe("watch resultsDir discovery mode", () => {
  it("uses name-based discovery when CLI and config resultsDir are empty", async () => {
    await run(WatchCommand, ["watch"]);

    expect(nameWatcherMock).toHaveBeenCalled();
    expect(globWatcherMock).not.toHaveBeenCalled();
  });

  it("uses live re-glob for CLI Rest patterns", async () => {
    await run(WatchCommand, ["watch", "./packages/*/allure-results"]);

    expect(globWatcherMock).toHaveBeenCalledWith(
      "/cwd",
      ["./packages/*/allure-results"],
      expect.any(Function),
      expect.objectContaining({ indexDelay: 600 }),
    );
    expect(nameWatcherMock).not.toHaveBeenCalled();
  });

  it("uses live re-glob for config.resultsDir when Rest is empty", async () => {
    (readConfig as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      output: "./allure-report",
      open: false,
      plugins: [],
      resultsDir: ["./from-config/**/allure-results"],
    });

    await run(WatchCommand, ["watch"]);

    expect(globWatcherMock).toHaveBeenCalledWith(
      "/cwd",
      ["./from-config/**/allure-results"],
      expect.any(Function),
      expect.objectContaining({ indexDelay: 600 }),
    );
    expect(nameWatcherMock).not.toHaveBeenCalled();
  });

  it("prefers CLI Rest patterns over config.resultsDir", async () => {
    (readConfig as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      output: "./allure-report",
      open: false,
      plugins: [],
      resultsDir: ["./from-config"],
    });

    await run(WatchCommand, ["watch", "./cli-only/**/allure-results"]);

    expect(globWatcherMock).toHaveBeenCalledWith(
      "/cwd",
      ["./cli-only/**/allure-results"],
      expect.any(Function),
      expect.objectContaining({ indexDelay: 600 }),
    );
  });
});
