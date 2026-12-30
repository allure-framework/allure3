import * as console from "node:console";
import { realpath } from "node:fs/promises";
import process, { exit } from "node:process";

import { AllureReport, readConfig } from "@allurereport/core";
import LogPlugin, { type LogPluginOptions } from "@allurereport/plugin-log";
import { Command, Option } from "clipanion";
import { red } from "yoctocolors";

import { resolveCommandEnvironment } from "../utils/environment.js";
import { logGenerationResult } from "../utils/logs.js";
import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

export class LogCommand extends Command {
  static paths = [["log"]];

  static usage = Command.Usage({
    category: "Reports",
    description: "Prints Allure Results to the console",
    details: "This command prints Allure Results to the console from the provided Allure Results directory.",
    examples: [
      ["log ./allure-results", "Print results from the ./allure-results directory"],
      [
        "log ./allure-results --all-steps --with-trace",
        "Print results with all steps and stack traces from the ./allure-results directory",
      ],
      ["log ./packages/*/allure-results", "Print results from all Allure result directories matching the pattern"],
      [
        "log ./packages/foo/allure-results ./packages/bar/allure-results",
        "Print results from two Allure result directories",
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

  groupBy = Option.String("--group-by", {
    description: "Group tests by type (none, suite, feature, package, etc.)",
  });

  allSteps = Option.Boolean("--all-steps", {
    description: "Show all steps. By default only failed steps are shown",
  });

  withTrace = Option.Boolean("--with-trace", {
    description: "Print stack trace for failed tests",
  });

  qualityGateResults = Option.Boolean("--quality-gate-results", true, {
    description:
      "Print quality gate validation results after tests (default: true). Pass --no-quality-gate-results to hide them",
  });

  allQualityGateResults = Option.Boolean("--all-quality-gate-results", false, {
    description: "Include successful quality gate validation results in addition to failures",
  });

  async execute() {
    const cwd = await realpath(this.cwd ?? process.cwd());
    const startedAt = Date.now();
    const defaultLogOptions = {
      allSteps: this.allSteps ?? false,
      withTrace: this.withTrace ?? false,
      groupBy: this.groupBy ?? "suite",
      qualityGateResults: this.qualityGateResults,
      qualityGateFilter: this.allQualityGateResults ? () => true : undefined,
    } as LogPluginOptions;
    const config = await readConfig(cwd, this.config, { plugins: {} });
    const resolvedEnvironment = resolveCommandEnvironment(config, {});
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, config.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns}`));
      exit(1);
      return;
    }

    config.plugins = [
      {
        id: "log",
        enabled: true,
        options: defaultLogOptions,
        plugin: new LogPlugin(defaultLogOptions),
      },
    ];

    const allureReport = new AllureReport({
      ...config,
      environment: resolvedEnvironment?.id,
    });

    await allureReport.start();

    for (const directory of resultDirectories) {
      await allureReport.readDirectory(directory);
    }

    if (this.qualityGateResults && allureReport.hasQualityGate) {
      const allTrs = await allureReport.store.allTestResults({ includeRetries: false });
      const validationResults = await allureReport.validate({ trs: allTrs, environment: resolvedEnvironment?.id });

      if (validationResults.results.length > 0) {
        allureReport.realtimeDispatcher.sendQualityGateResults(validationResults.results);
      }
    }

    const { failed } = await allureReport.done();
    if (failed) {
      return 1;
    }

    logGenerationResult(config.dump, startedAt);
  }
}
