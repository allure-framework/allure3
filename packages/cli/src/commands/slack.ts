import * as console from "node:console";
import { realpath } from "node:fs/promises";
import process, { exit } from "node:process";

import { AllureReport, readConfig } from "@allurereport/core";
import SlackPlugin, { type SlackPluginOptions } from "@allurereport/plugin-slack";
import { Command, Option, UsageError } from "clipanion";
import { red } from "yoctocolors";

import { logGenerationResult } from "../utils/logs.js";
import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

export class SlackCommand extends Command {
  static paths = [["slack"]];

  static usage = Command.Usage({
    category: "Reports",
    description: "Posts test results into Slack Channel",
    details: "This command posts test results from the provided Allure Results directory to a Slack channel.",
    examples: [
      [
        "slack ./allure-results --token xoxb-token --channel C12345",
        "Post test results from the ./allure-results directory to the specified Slack channel",
      ],
      [
        "slack ./allure-results --webhook https://hooks.slack.com/services/...",
        "Post test results using a Slack incoming webhook",
      ],
      [
        "slack ./packages/*/allure-results --token xoxb-token --channel C12345",
        "Post test results from all Allure result directories matching the pattern",
      ],
      [
        "slack ./packages/foo/allure-results ./packages/bar/allure-results --token xoxb-token --channel C12345",
        "Post test results from two Allure result directories",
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

  token = Option.String("--token,-t", {
    description: "Slack Bot User OAuth Token (default: ALLURE_SLACK_TOKEN environment variable)",
    env: "ALLURE_SLACK_TOKEN",
  });

  channel = Option.String("--channel", {
    description: "Slack channelId (default: ALLURE_SLACK_CHANNEL environment variable)",
    env: "ALLURE_SLACK_CHANNEL",
  });

  webhook = Option.String("--webhook", {
    description: "Slack incoming webhook URL (default: ALLURE_SLACK_WEBHOOK environment variable)",
    env: "ALLURE_SLACK_WEBHOOK",
  });

  async execute() {
    if (!this.webhook && (!this.token || !this.channel)) {
      throw new UsageError("Provide either --webhook or both --token and --channel");
    }

    const cwd = await realpath(this.cwd ?? process.cwd());
    const startedAt = Date.now();
    const defaultSlackOptions = {
      token: this.token,
      channel: this.channel,
      webhook: this.webhook,
    } as SlackPluginOptions;
    const config = await readConfig(cwd, this.config, { plugins: {} });
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, config.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns}`));
      exit(1);
      return;
    }

    config.plugins = [
      {
        id: "slack",
        enabled: true,
        options: defaultSlackOptions,
        plugin: new SlackPlugin(defaultSlackOptions),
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
