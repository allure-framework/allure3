import { exit } from "node:process";

import { createReportContext, type ReportContext } from "@allurereport/ci";
import type { FullConfig } from "@allurereport/core";
import { AllureReport, readConfig, stringifyQualityGateResults } from "@allurereport/core";
import { KnownError } from "@allurereport/service";
import { epic, feature, label, story } from "allure-js-commons";
import { glob } from "glob";
import { type Mock, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { generate } from "../../../src/commands/commons/generate.js";
import { cleanOutputDirectory, isOutputDirectoryNotEmpty } from "../../../src/utils/cleanOutput.js";
import { logError } from "../../../src/utils/logs.js";
import { AllureReportMock } from "../../utils.js";

vi.mock("glob", () => ({
  glob: vi.fn(),
}));
vi.mock("@allurereport/core", async () => {
  const utils = await import("../../utils.js");

  return {
    AllureReport: utils.AllureReportMock,
    readConfig: vi.fn(),
    filterFailedQualityGateResults: vi.fn((results: { status: string }[]) =>
      results.filter(({ status }) => status === "failed"),
    ),
    stringifyQualityGateResults: vi.fn((results: { status: string }[]) =>
      results.some(({ status }) => status === "failed") ? "quality gate failed" : "",
    ),
  };
});
vi.mock("../../../src/utils/cleanOutput.js", () => ({
  cleanOutputDirectory: vi.fn(),
  isOutputDirectoryNotEmpty: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../../src/utils/logs.js", () => ({
  logError: vi.fn(),
}));
vi.mock("@allurereport/ci", () => ({
  createReportContext: vi.fn(),
}));
vi.mock("node:process", async (importOriginal) => ({
  ...(await importOriginal()),
  exit: vi.fn(),
}));

const summary: ReportContext = {
  reports: [],
  testResults: { byId: { one: { id: "one", name: "test", status: "passed", duration: 1 } } },
  totals: {
    duration: 1,
    stats: { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 },
    flags: { new: 0, flaky: 0, retry: 0 },
    resolutions: { issues: 0, muted: 0, accepted: 0 },
  },
  environments: [],
  artifacts: [],
};

beforeEach(async () => {
  await epic("coverage");
  await feature("cli-commands");
  await story("generate");
  await label("coverage", "cli-commands");
  vi.clearAllMocks();
  AllureReportMock.prototype.hasQualityGate = false;
  AllureReportMock.prototype.store.allTestResults.mockResolvedValue([]);
  vi.mocked(createReportContext).mockReset().mockResolvedValue(summary);
});

describe("generate function", () => {
  it("should clean the output directory before generation when clean is set", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);

    await generate({
      cwd: ".",
      config: { output: "/tmp/out" } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    expect(cleanOutputDirectory).toHaveBeenCalledWith({
      output: "/tmp/out",
      cwd: ".",
      resultsDirs: ["./allure-results/"],
      inputs: [],
    });
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
  });

  it("should protect the history and known issues files from cleaning", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);

    await generate({
      cwd: ".",
      config: {
        output: "/tmp/out",
        historyPath: "/tmp/out/history.jsonl",
        resolutions: { knownIssuesPath: "/tmp/known.json" },
      } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    expect(cleanOutputDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ inputs: ["/tmp/out/history.jsonl", "/tmp/known.json"] }),
    );
  });

  it("should protect the global attachments from cleaning", async () => {
    (glob as unknown as Mock).mockImplementation(async (pattern: string) =>
      pattern === "report/input.log" ? ["/work/report/input.log"] : ["./allure-results/"],
    );

    await generate({
      cwd: ".",
      config: { output: "/work/report", cwd: "/work", globalAttachments: ["report/input.log"] } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    expect(cleanOutputDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ inputs: expect.arrayContaining(["/work/report/input.log"]) }),
    );
  });

  it("should resolve the global attachments only against the config cwd", async () => {
    (glob as unknown as Mock).mockImplementation(async (pattern: string) =>
      pattern === "report/*.log" ? [] : ["./allure-results/"],
    );

    await generate({
      cwd: "/command-cwd",
      config: { output: "/work/report", cwd: "/work", globalAttachments: ["report/*.log"] } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    const attachmentCalls = (glob as unknown as Mock).mock.calls.filter(([pattern]) => pattern === "report/*.log");

    expect(attachmentCalls).toHaveLength(1);
    expect(attachmentCalls[0][1]).toEqual(expect.objectContaining({ cwd: "/work", dot: false }));
  });

  it("should not clean the output directory by default", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);

    await generate({ cwd: ".", config: {} as FullConfig, resultsDir: ["./allure-results"], dump: [] });

    expect(cleanOutputDirectory).not.toHaveBeenCalled();
  });

  it("should warn about a non-empty output directory when clean is not set", async () => {
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    vi.mocked(isOutputDirectoryNotEmpty).mockResolvedValueOnce(true);

    await generate({
      cwd: "/work",
      config: { output: "allure-report" } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
    });

    expect(isOutputDirectoryNotEmpty).toHaveBeenCalledWith("/work", "allure-report");
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining("--clean"));
    expect(AllureReportMock.prototype.start).toHaveBeenCalled();

    consoleWarnSpy.mockRestore();
  });

  it("should not warn about the output directory when it is empty or cleaned", async () => {
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValue(["./allure-results/"]);

    await generate({ cwd: ".", config: { output: "out" } as FullConfig, resultsDir: ["./allure-results"], dump: [] });
    vi.mocked(isOutputDirectoryNotEmpty).mockResolvedValue(true);
    await generate({
      cwd: ".",
      config: { output: "out" } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    expect(consoleWarnSpy).not.toHaveBeenCalled();

    vi.mocked(isOutputDirectoryNotEmpty).mockResolvedValue(false);
    consoleWarnSpy.mockRestore();
  });

  it("should exit with code 1 and not generate when cleaning is refused", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    vi.mocked(cleanOutputDirectory).mockRejectedValueOnce(new Error("Refusing to clean"));

    await generate({
      cwd: ".",
      config: { output: "." } as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
      clean: true,
    });

    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("Refusing to clean"));
    expect(exit).toHaveBeenCalledWith(1);
    expect(AllureReportMock.prototype.start).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("should do nothing when there are no results directory and dump files", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValue([]);
    (readConfig as Mock).mockResolvedValue({});

    await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./notfound"],
      dump: [],
    });

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("No test results directories found matching pattern: ./notfound"),
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(AllureReport).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("should initialize and run allure report when the results directory is provided", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    (readConfig as Mock).mockResolvedValue({});

    await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
    });

    expect(AllureReportMock).toHaveBeenCalled();

    expect(AllureReportMock.prototype.restoreState).toHaveBeenCalledWith([]);
    expect(AllureReportMock.prototype.start).toHaveBeenCalled();
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenCalledWith("./allure-results/");
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
  });

  it("should handle known errors and exit with code 1 without errors logging", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    (readConfig as Mock).mockResolvedValue({});
    const fence = new Promise<void>((r) => {
      AllureReportMock.prototype.start.mockImplementationOnce(async () => {
        r();
        throw new KnownError("known error");
      });
    });

    const promise = generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
    });

    await fence;
    await Promise.resolve();

    expect(async () => await promise).not.toThrow();
    expect(logError).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);

    consoleErrorSpy.mockRestore();
  });

  it("should handle unknown errors and exit with code 1 with errors logging", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    (readConfig as Mock).mockResolvedValue({});
    const fence = new Promise<void>((r) => {
      AllureReportMock.prototype.start.mockImplementationOnce(async () => {
        r();
        throw new Error("unknown error");
      });
    });

    const promise = generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./allure-results"],
      dump: [],
    });

    await fence;
    await Promise.resolve();
    await Promise.resolve();

    expect(async () => await promise).not.toThrow();
    expect(logError).toHaveBeenCalledWith(expect.stringContaining("Failed to generate report"), expect.any(Error));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("should restore state from state dump files when provided", async () => {
    vi.mocked(glob).mockReset();

    vi.mocked(glob).mockResolvedValueOnce(["dump1.zip"]);
    vi.mocked(glob).mockResolvedValueOnce(["dump2.zip"]);
    vi.mocked(glob).mockResolvedValueOnce([]);

    (readConfig as Mock).mockResolvedValue({});

    await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: [""],
      dump: ["dump1.zip", "dump2.zip"],
    });

    expect(AllureReportMock).toHaveBeenCalled();
    expect(AllureReportMock.prototype.restoreState).toHaveBeenCalledWith(["dump1.zip", "dump2.zip"]);
    expect(AllureReportMock.prototype.start).toHaveBeenCalled();
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
    expect(AllureReportMock.prototype.readDirectory).not.toHaveBeenCalled();
  });

  it("should still read config.resultsDir when dumps are present", async () => {
    vi.mocked(glob).mockReset();

    vi.mocked(glob).mockResolvedValueOnce(["dump1.zip"]);
    vi.mocked(glob).mockResolvedValueOnce(["./from-config/"]);

    await generate({
      cwd: ".",
      config: { resultsDir: ["./from-config"] } as FullConfig,
      resultsDir: [],
      dump: ["dump1.zip"],
    });

    expect(AllureReportMock.prototype.restoreState).toHaveBeenCalledWith(["dump1.zip"]);
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenCalledWith("./from-config/");
  });

  it("should restore state from both state dump files and results directories", async () => {
    vi.mocked(glob).mockReset();

    vi.mocked(glob).mockResolvedValueOnce(["dump1.zip"]);
    vi.mocked(glob).mockResolvedValueOnce(["dump2.zip"]);
    vi.mocked(glob).mockResolvedValueOnce(["./allure-results/"]);

    (readConfig as Mock).mockResolvedValue({});

    await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./allure-results"],
      dump: ["dump1.zip", "dump2.zip"],
    });

    expect(AllureReportMock).toHaveBeenCalled();
    expect(AllureReportMock.prototype.restoreState).toHaveBeenCalledWith(["dump1.zip", "dump2.zip"]);
    expect(AllureReportMock.prototype.start).toHaveBeenCalled();
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenCalledWith("./allure-results/");
  });

  it("should collect an optional context from finalized files after done succeeds", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    const events: string[] = [];
    AllureReportMock.prototype.readDirectory.mockImplementationOnce(async () => {
      events.push("readDirectory");
    });
    AllureReportMock.prototype.done.mockImplementationOnce(async function (this: { summaryFiles: string[] }) {
      this.summaryFiles = ["/report/summary.json"];
      events.push("done");
      return { failed: false };
    });
    vi.mocked(createReportContext).mockImplementationOnce(async () => {
      events.push("summary");
      return summary;
    });

    const result = await generate({
      cwd: ".",
      config: { name: "CLI report", output: "./report" } as FullConfig,
      resultsDir: ["./allure-results"],
      collectSummary: true,
    });

    expect(createReportContext).toHaveBeenCalledWith("./report", {
      summaryFiles: ["/report/summary.json"],
      onError: expect.any(Function),
    });
    expect(result).toEqual({ summary, exitCode: 0 });
    expect(events).toEqual(["readDirectory", "done", "summary"]);
  });

  it("should not collect summaries for default callers", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);

    const result = await generate({
      cwd: ".",
      config: { name: "CLI report" } as FullConfig,
      resultsDir: ["./allure-results"],
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(createReportContext).not.toHaveBeenCalled();
  });

  it("should warn without failing generation when optional summary collection fails", async () => {
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    vi.mocked(createReportContext).mockRejectedValueOnce(new Error("summary failed"));

    const result = await generate({
      cwd: ".",
      config: { name: "CLI report" } as FullConfig,
      resultsDir: ["./allure-results"],
      collectSummary: true,
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining("Report summary skipped"));
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    consoleWarnSpy.mockRestore();
  });

  it("should omit a context without a registry or plugin summaries", async () => {
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    vi.mocked(createReportContext).mockResolvedValueOnce({ ...summary, testResults: undefined });

    const result = await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["./allure-results"],
      collectSummary: true,
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining("Report summary skipped"));
    expect(exit).not.toHaveBeenCalled();
    consoleWarnSpy.mockRestore();
  });

  it("should not read a context when done fails", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    AllureReportMock.prototype.done.mockRejectedValueOnce(new KnownError("done failed"));

    const result = await generate({
      cwd: ".",
      config: { name: "CLI report" } as FullConfig,
      resultsDir: ["./allure-results"],
      collectSummary: true,
    });

    expect(result).toBeUndefined();
    expect(createReportContext).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("done failed"));
    expect(exit).toHaveBeenCalledWith(1);

    consoleErrorSpy.mockRestore();
  });

  it("should preserve a finalization error after a failed gate instead of returning its status", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const validationResults = [{ status: "failed", key: "maxFailures" }];

    try {
      (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
      AllureReportMock.prototype.hasQualityGate = true;
      AllureReportMock.prototype.validate.mockResolvedValueOnce({ results: validationResults, fastFailed: false });
      AllureReportMock.prototype.done.mockRejectedValueOnce(new KnownError("done failed"));
      const result = await generate({
        cwd: ".",
        config: {} as FullConfig,
        resultsDir: ["./allure-results"],
      });

      expect(AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults).toHaveBeenCalledWith(
        validationResults,
      );
      expect(AllureReportMock.prototype.done).toHaveBeenCalled();
      expect(result).toBeUndefined();
      expect(exit).toHaveBeenCalledWith(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("done failed"));
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("should support multiple result directories", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./foo1/", "./foo2/"]);
    (glob as unknown as Mock).mockResolvedValueOnce(["./bar1/", "./bar2/"]);
    (readConfig as Mock).mockResolvedValue({});

    await generate({
      cwd: ".",
      config: {} as FullConfig,
      resultsDir: ["foo", "bar"],
      dump: [],
    });

    expect(AllureReportMock).toHaveBeenCalled();

    expect(glob).toHaveBeenCalledTimes(2);
    expect(glob).toHaveBeenNthCalledWith(1, "foo", {
      mark: true,
      nodir: false,
      absolute: true,
      dot: true,
      windowsPathsNoEscape: true,
      cwd: ".",
    });
    expect(glob).toHaveBeenNthCalledWith(2, "bar", {
      mark: true,
      nodir: false,
      absolute: true,
      dot: true,
      windowsPathsNoEscape: true,
      cwd: ".",
    });
    expect(AllureReportMock.prototype.restoreState).toHaveBeenCalledWith([]);
    expect(AllureReportMock.prototype.start).toHaveBeenCalled();
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenCalledTimes(4);
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenNthCalledWith(1, "./foo1/");
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenNthCalledWith(2, "./foo2/");
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenNthCalledWith(3, "./bar1/");
    expect(AllureReportMock.prototype.readDirectory).toHaveBeenNthCalledWith(4, "./bar2/");
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
  });

  it("should not evaluate a quality gate when it is not configured", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);

    const result = await generate({
      cwd: ".",
      config: { environment: "linux" } as FullConfig,
      resultsDir: ["./allure-results"],
    });

    expect(AllureReportMock.prototype.store.allTestResults).not.toHaveBeenCalled();
    expect(AllureReportMock.prototype.validate).not.toHaveBeenCalled();
    expect(AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults).not.toHaveBeenCalled();
    expect(AllureReportMock.prototype.done).toHaveBeenCalled();
    expect(result).toEqual({ exitCode: 0 });
  });

  it("should publish passed quality gate results before finalizing", async () => {
    const testResults = [{ id: "passed", status: "passed" }];
    const validationResults = [
      {
        status: "passed",
        key: "maxFailures",
        source: { type: "rule" },
        details: { expected: 0, actual: 0, message: "No failed tests", testResults: [] },
        environment: "Linux",
      },
    ];
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    AllureReportMock.prototype.hasQualityGate = true;
    AllureReportMock.prototype.store.allTestResults.mockResolvedValueOnce(testResults);
    AllureReportMock.prototype.validate.mockResolvedValueOnce({ results: validationResults, fastFailed: false });

    const result = await generate({
      cwd: ".",
      config: { environment: "linux" } as FullConfig,
      resultsDir: ["./allure-results"],
    });

    expect(AllureReportMock.prototype.store.allTestResults).toHaveBeenCalledWith({ includeRetries: false });
    expect(AllureReportMock.prototype.validate).toHaveBeenCalledWith({
      trs: testResults,
      environment: "linux",
    });
    expect(AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults).toHaveBeenCalledWith(
      validationResults,
    );
    expect(
      AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults.mock.invocationCallOrder[0],
    ).toBeLessThan(AllureReportMock.prototype.done.mock.invocationCallOrder[0]);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ exitCode: 0 });

    consoleErrorSpy.mockRestore();
  });

  it("should finalize output before returning a failed quality gate status", async () => {
    const testResults = [{ id: "failed", status: "failed" }];
    const validationResults = [
      {
        status: "failed",
        key: "maxFailures",
        source: { type: "rule" },
        details: { expected: 0, actual: 1, message: "Too many failed tests", testResults: ["failed"] },
        environment: "Windows",
      },
    ];
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    (glob as unknown as Mock).mockResolvedValueOnce(["./allure-results/"]);
    AllureReportMock.prototype.hasQualityGate = true;
    AllureReportMock.prototype.store.allTestResults.mockResolvedValueOnce(testResults);
    AllureReportMock.prototype.validate.mockResolvedValueOnce({ results: validationResults, fastFailed: false });

    const result = await generate({
      cwd: ".",
      config: { environment: "windows", dump: "windows-results" } as FullConfig,
      resultsDir: ["./allure-results"],
    });

    expect(stringifyQualityGateResults).toHaveBeenCalledWith(validationResults);
    expect(consoleErrorSpy).toHaveBeenCalledWith("quality gate failed");
    expect(AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults).toHaveBeenCalledWith(
      validationResults,
    );
    expect(
      AllureReportMock.prototype.realtimeDispatcher.sendQualityGateResults.mock.invocationCallOrder[0],
    ).toBeLessThan(AllureReportMock.prototype.done.mock.invocationCallOrder[0]);
    expect(result).toEqual({ exitCode: 1 });

    consoleErrorSpy.mockRestore();
  });
});
