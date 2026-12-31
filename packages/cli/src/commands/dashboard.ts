import * as console from "node:console";
import { realpath } from "node:fs/promises";
import process, { exit } from "node:process";

import { AllureReport, readConfig } from "@allurereport/core";
import DashboardPlugin, { type DashboardPluginOptions } from "@allurereport/plugin-dashboard";
import { Command, Option } from "clipanion";
import { red } from "yoctocolors";

import { logGenerationResult } from "../utils/logs.js";
import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

export class DashboardCommand extends Command {
  static paths = [["dashboard"]];

  static usage = Command.Usage({
    category: "Reports",
    description: "Generates Allure Dashboard report based on provided Allure Results",
    details: "This command generates an Allure Dashboard report from the provided Allure Results directory.",
    examples: [
      ["dashboard ./allure-results", "Generate a report from the ./allure-results directory"],
      [
        "dashboard ./allure-results --output custom-report",
        "Generate a report from the ./allure-results directory to the custom-report directory",
      ],
      [
        "dashboard ./packages/*/allure-results",
        "Generate a report from all Allure result directories matching the pattern",
      ],
      [
        "dashboard ./packages/foo/allure-results ./packages/bar/allure-results",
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

  singleFile = Option.Boolean("--single-file", {
    description: "Generate single file report",
  });

  logo = Option.String("--logo", {
    description: "Path to the report logo which will be displayed in the header",
  });

  theme = Option.String("--theme", {
    description: "Default theme of the report (default: OS theme)",
  });

  reportLanguage = Option.String("--report-language,--lang", {
    description: "Default language of the report (default: OS language)",
  });

  async execute() {
    const cwd = await realpath(this.cwd ?? process.cwd());
    const startedAt = Date.now();
    const defaultDashboardOptions = {
      singleFile: this.singleFile ?? false,
      logo: this.logo,
      theme: this.theme,
      reportLanguage: this.reportLanguage ?? "en",
    } as DashboardPluginOptions;
    const config = await readConfig(cwd, this.config, {
      plugins: {},
      output: this.output,
      name: this.reportName,
    });
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, config.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns}`));
      exit(1);
      return;
    }

    config.plugins = [
      {
        id: "dashboard",
        enabled: true,
        options: defaultDashboardOptions,
        plugin: new DashboardPlugin(defaultDashboardOptions),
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
