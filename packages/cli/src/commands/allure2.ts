import * as console from "node:console";
import { realpath } from "node:fs/promises";
import process, { exit } from "node:process";

import { AllureReport, readConfig } from "@allurereport/core";
import Allure2Plugin, { type Allure2PluginOptions } from "@allurereport/plugin-allure2";
import { Command, Option } from "clipanion";
import { red } from "yoctocolors";

import { logGenerationResult } from "../utils/logs.js";
import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

export class Allure2Command extends Command {
  static paths = [["allure2"]];

  static usage = Command.Usage({
    category: "Reports",
    description: "Generates Allure Classic report based on provided Allure Results",
    details: "This command generates an Allure Classic report from the provided Allure Results directory.",
    examples: [
      ["allure2 ./allure-results", "Generate a report from the ./allure-results directory"],
      [
        "allure2 ./allure-results --output custom-report",
        "Generate a report from the ./allure-results directory to the custom-report directory",
      ],
      [
        "allure2 ./packages/*/allure-results",
        "Generate a report from all Allure result directories matching the pattern",
      ],
      [
        "allure2 ./packages/foo/allure-results ./packages/bar/allure-results",
        "Generate a report from two Allure result directories",
      ],
    ],
  });

  resultsDir = Option.Rest({
    name: "Patterns to match test results directories. Overrides config.resultsDir. Defaults to ./**/allure-results when neither is set.",
  });

  config = Option.String("--config,-c", {
    description: "The path to Allure config file",
  });

  cwd = Option.String("--cwd", {
    description: "The working directory for the command to run (default: current working directory)",
  });

  output = Option.String("--output,-o", {
    description: "The output directory name. Absolute paths are accepted as well",
  });

  reportName = Option.String("--report-name,--name", {
    description: "The report name",
  });

  reportLanguage = Option.String("--report-language,--lang", {
    description: "Default language of the report (default: OS language)",
  });

  singleFile = Option.Boolean("--single-file", {
    description: "Generate single file report",
  });

  historyPath = Option.String("--history-path,-h", {
    description: "The path to history file",
  });

  historyBaseUrl = Option.String("--history-base-url", {
    description: "The public base URL of the generated report directory",
  });

  knownIssues = Option.String("--known-issues", {
    description: "Path to known issues file",
  });

  async execute() {
    const cwd = await realpath(this.cwd ?? process.cwd());
    const startedAt = Date.now();
    const defaultAllure2Options = {
      singleFile: this.singleFile ?? false,
      reportLanguage: this.reportLanguage,
    } as Allure2PluginOptions;
    const config = await readConfig(cwd, this.config, {
      plugins: {},
      output: this.output,
      name: this.reportName,
      resolutions: { knownIssuesPath: this.knownIssues },
      historyPath: this.historyPath,
      ...(this.historyBaseUrl !== undefined ? { historyBaseUrl: this.historyBaseUrl } : {}),
    });
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, config.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns}`));
      exit(1);
      return;
    }

    config.plugins = [
      {
        id: "allure2",
        enabled: true,
        options: defaultAllure2Options,
        plugin: new Allure2Plugin(defaultAllure2Options),
      },
    ];

    const allureReport = new AllureReport(config);

    await allureReport.start();

    for (const directory of resultDirectories) {
      await allureReport.readDirectory(directory);
    }

    const { failed } = await allureReport.done();
    if (failed) {
      return 1;
    }

    logGenerationResult(config.dump, startedAt);
  }
}
