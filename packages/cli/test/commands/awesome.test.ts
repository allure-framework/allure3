import * as console from "node:console";
import { exit } from "node:process";

import { AllureReport, readConfig } from "@allurereport/core";
import AwesomePlugin from "@allurereport/plugin-awesome";
import { epic, feature, label, story } from "allure-js-commons";
import { run } from "clipanion";
import { glob } from "glob";
import { type Mock, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { AwesomeCommand } from "../../src/commands/awesome.js";

const fixtures = {
  resultsDir: "foo/bar/allure-results",
  reportName: "Custom Allure Report",
  output: "./custom/output/path",
  knownIssues: "./custom/known/issues/path",
  historyPath: "./custom/history/path",
  reportLanguage: "es",
  singleFile: true,
  logo: "./custom/logo.png",
  config: "./custom/allurerc.mjs",
};

vi.mock("node:console", async (importOriginal) => ({
  ...(await importOriginal()),
  error: vi.fn(),
}));
vi.mock("node:process", async (importOriginal) => ({
  ...(await importOriginal()),
  exit: vi.fn(),
}));
vi.mock("@allurereport/core", async (importOriginal) => {
  const { AllureReportMock } = await import("../utils.js");

  return {
    ...(await importOriginal<typeof import("@allurereport/core")>()),
    readConfig: vi.fn(),
    AllureReport: AllureReportMock,
  };
});
vi.mock("glob", async () => {
  return {
    glob: vi.fn(),
  };
});

beforeEach(async () => {
  await epic("coverage");
  await feature("cli-commands");
  await story("awesome");
  await label("coverage", "cli-commands");
  vi.clearAllMocks();
});

describe("awesome command", () => {
  it("should exit with code 1 when resultsDir doesn't exist", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce([]);
    (readConfig as Mock).mockResolvedValueOnce({ plugins: [] });

    await run(AwesomeCommand, ["awesome", fixtures.resultsDir]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`No test results directories found matching pattern: ${fixtures.resultsDir}`),
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(AllureReport).not.toHaveBeenCalled();
  });

  it("should initialize allure report with default plugin options when config doesn't exist", async () => {
    (readConfig as Mock).mockResolvedValueOnce({
      plugins: [],
    });
    (glob as unknown as Mock).mockResolvedValueOnce([`${fixtures.resultsDir}/`]);

    await run(AwesomeCommand, ["awesome", fixtures.resultsDir]);

    expect(AllureReport).toHaveBeenCalledTimes(1);
    expect(AllureReport).toHaveBeenCalledWith({
      plugins: expect.arrayContaining([
        expect.objectContaining({
          id: "awesome",
          enabled: true,
          options: expect.objectContaining({
            groupBy: ["parentSuite", "suite", "subSuite"],
          }),
          plugin: expect.any(AwesomePlugin),
        }),
      ]),
    });
  });

  it.each([
    { firstEnabled: true, expectedTab: "qualityGate" },
    { firstEnabled: false, expectedTab: "results" },
  ])("uses $expectedTab when the first plugin has enabled=$firstEnabled", async ({ firstEnabled, expectedTab }) => {
    (readConfig as Mock).mockResolvedValueOnce({
      plugins: [
        {
          id: "my-awesome-plugin1",
          enabled: firstEnabled,
          options: { defaultTab: "qualityGate" },
          plugin: new AwesomePlugin({ defaultTab: "qualityGate" }),
        },
        {
          id: "my-awesome-plugin2",
          enabled: true,
          options: { defaultTab: "results" },
          plugin: new AwesomePlugin({ defaultTab: "results" }),
        },
      ],
    });
    (glob as unknown as Mock).mockResolvedValueOnce([`${fixtures.resultsDir}/`]);

    await run(AwesomeCommand, ["awesome", fixtures.resultsDir]);

    expect(AllureReport).toHaveBeenCalledTimes(1);
    expect(AllureReport).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: expect.arrayContaining([
          expect.objectContaining({
            id: "awesome",
            options: expect.objectContaining({ defaultTab: expectedTab }),
            plugin: expect.objectContaining({ options: expect.objectContaining({ defaultTab: expectedTab }) }),
          }),
        ]),
      }),
    );
  });

  it("should prefer CLI arguments over config and defaults", async () => {
    (readConfig as Mock).mockResolvedValueOnce({});
    (glob as unknown as Mock).mockResolvedValueOnce([`${fixtures.resultsDir}/`]);

    await run(AwesomeCommand, [
      "awesome",
      "--report-name",
      "foo",
      "--output",
      "bar",
      "--known-issues",
      "baz",
      "--history-path",
      "qux",
      "--history-base-url",
      "https://bucket.example/runs/42",
      "./allure-results",
    ]);

    expect(readConfig).toHaveBeenCalledTimes(1);
    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      plugins: {},
      name: "foo",
      output: "bar",
      resolutions: { knownIssuesPath: "baz" },
      historyPath: "qux",
      historyBaseUrl: "https://bucket.example/runs/42",
    });
  });

  it("should not overwrite readConfig values if no CLI arguments provided", async () => {
    (readConfig as Mock).mockResolvedValueOnce({});
    (glob as unknown as Mock).mockResolvedValueOnce([`${fixtures.resultsDir}/`]);

    await run(AwesomeCommand, ["awesome", "./allure-results"]);

    expect(readConfig).toHaveBeenCalledTimes(1);
    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      plugins: {},
      output: undefined,
      name: undefined,
      resolutions: { knownIssuesPath: undefined },
      historyPath: undefined,
      hideLabels: undefined,
    });
  });

  it("should pass hideLabels from CLI to awesome plugin options", async () => {
    (glob as unknown as Mock).mockResolvedValueOnce([`${fixtures.resultsDir}/`]);
    const config = {
      hideLabels: ["owner", "tag"],
    };
    (readConfig as Mock).mockResolvedValueOnce(config);

    await run(AwesomeCommand, ["awesome", "--hide-labels", "owner", "--hide-labels", "tag", "./allure-results"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      plugins: {},
      output: undefined,
      name: undefined,
      resolutions: { knownIssuesPath: undefined },
      historyPath: undefined,
      hideLabels: ["owner", "tag"],
    });
    const reportConfig = (AllureReport as Mock).mock.calls[0]?.[0];

    expect(reportConfig.plugins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "awesome",
          options: {
            singleFile: false,
            logo: undefined,
            theme: undefined,
            reportLanguage: undefined,
            groupBy: ["parentSuite", "suite", "subSuite"],
          },
        }),
      ]),
    );
  });

  it("should support multiple resultsDir", async () => {
    (readConfig as Mock).mockResolvedValueOnce({});
    (glob as unknown as Mock).mockResolvedValueOnce(["./foo/"]);
    (glob as unknown as Mock).mockResolvedValueOnce(["./bar/"]);

    await run(AwesomeCommand, ["awesome", "foo", "bar"]);

    expect(glob).toHaveBeenCalledTimes(2);
    expect(glob).toHaveBeenNthCalledWith(1, "foo", expect.any(Object));
    expect(glob).toHaveBeenNthCalledWith(2, "bar", expect.any(Object));

    expect(AllureReport.prototype.readDirectory).toHaveBeenCalledTimes(2);
    expect(AllureReport.prototype.readDirectory).toHaveBeenNthCalledWith(1, "./foo/");
    expect(AllureReport.prototype.readDirectory).toHaveBeenNthCalledWith(2, "./bar/");
  });
});
