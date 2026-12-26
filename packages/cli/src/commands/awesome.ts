import * as console from "node:console";
import { realpath } from "node:fs/promises";
import process, { exit } from "node:process";

import { AllureReport, getPluginInstance, readConfig } from "@allurereport/core";
import { default as AwesomePlugin, type AwesomePluginOptions } from "@allurereport/plugin-awesome";
import { Command, Option } from "clipanion";
import { red } from "yoctocolors";

import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

export class AwesomeCommand extends Command {
  static paths = [["awesome"]];

  static usage = Command.Usage({
    category: "Reports",
    description: "Generates Allure Awesome report based on provided Allure Results",
    details: "This command generates an Allure Awesome report from the provided Allure Results directory.",
    examples: [
      ["awesome ./allure-results", "Generate a report from the ./allure-results directory"],
      [
        "awesome ./allure-results --output custom-report",
        "Generate a report from the ./allure-results directory to the custom-report directory",
      ],
      [
        "awesome ./packages/*/allure-results",
        "Generate a report from all Allure result directories matching the pattern",
      ],
      [
        "awesome ./packages/foo/allure-results ./packages/bar/allure-results",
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

  historyPath = Option.String("--history-path,-h", {
    description: "The path to history file",
  });

  historyBaseUrl = Option.String("--history-base-url", {
    description: "The public base URL of the generated report directory",
  });

  knownIssues = Option.String("--known-issues", {
    description: "Path to known issues file",
  });

  groupBy = Option.String("--group-by,-g", {
    description: "Group test results by labels. The labels should be separated by commas",
  });

  hideLabels = Option.Array("--hide-labels", {
    description: "Hide labels by exact name in generated reports. Repeat the option for multiple labels",
  });

  async execute() {
    const cwd = await realpath(this.cwd ?? process.cwd());
    const before = new Date().getTime();
    const hideLabels = this.hideLabels?.length ? this.hideLabels : undefined;
    const config = await readConfig(cwd, this.config, {
      plugins: {},
      output: this.output,
      name: this.reportName,
      resolutions: { knownIssuesPath: this.knownIssues },
      historyPath: this.historyPath,
      ...(this.historyBaseUrl !== undefined ? { historyBaseUrl: this.historyBaseUrl } : {}),
      hideLabels,
    });
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, config.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns}`));
      exit(1);
      return;
    }

    const configuredAwesome = getPluginInstance(
      config,
      ({ enabled, plugin }) => enabled && AwesomePlugin.isAwesome(plugin),
    );
    const defaultAwesomeOptions = {
      defaultTab: configuredAwesome?.options.defaultTab,
      singleFile: this.singleFile ?? false,
      logo: this.logo,
      theme: this.theme,
      reportLanguage: this.reportLanguage,
      groupBy: this.groupBy?.split?.(",") ?? ["parentSuite", "suite", "subSuite"],
    } as AwesomePluginOptions;

    config.plugins = [
      {
        id: "awesome",
        enabled: true,
        options: defaultAwesomeOptions,
        plugin: new AwesomePlugin(defaultAwesomeOptions),
      },
    ];

    const allureReport = new AllureReport(config);

    await allureReport.start();

    for (const directory of resultDirectories) {
      await allureReport.readDirectory(directory);
    }

    await allureReport.done();
    if (allureReport.hasFailedPlugin(AwesomePlugin.isAwesome)) {
      return 1;
    }

    const after = new Date().getTime();

    console.log(`the report successfully generated (${after - before}ms)`);
  }
}
