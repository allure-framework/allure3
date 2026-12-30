import * as console from "node:console";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { format, parse } from "node:path";
import { cwd as processCwd, exit } from "node:process";

import { AllureReport, readRawConfig } from "@allurereport/core";
import { type TestPlan, createFilteredTestPlan } from "@allurereport/core-api";
import { Command, Option } from "clipanion";
import { red } from "yoctocolors";

import { resolveAndFindResultsDirs } from "../utils/resultsPatterns.js";

const writeTestPlan = async (output: string, plan: TestPlan) => {
  // Keep ".." intact so the filesystem follows any preceding directory symlinks first.
  const { dir, root } = parse(output);
  if (dir) {
    await mkdir(dir, { recursive: true });
  }

  const temporary = format({ dir, root, base: `.allure-testplan-${randomUUID()}.tmp` });
  const content = JSON.stringify(plan);
  const file = await open(temporary, "wx");

  try {
    await file.writeFile(content).finally(() => file.close());
    await rename(temporary, output);
  } catch (error) {
    await rm(temporary, { force: true }).catch((cleanupError) => console.warn(cleanupError));
    throw error;
  }
};

export class TestPlanCommand extends Command {
  static paths = [["testplan"]];

  static usage = Command.Usage({
    description: "Generates testplan.json based on provided Allure Results",
    details: "This command generates a testplan.json file from the provided Allure Results directory.",
    examples: [
      ["testplan ./allure-results", "Generate a testplan.json file from the ./allure-results directory"],
      ["testplan ./allure-results --muted-only", "Generate a testplan.json file containing only muted tests"],
      [
        "testplan ./allure-results --output custom-testplan.json",
        "Generate a custom-testplan.json file from the ./allure-results directory",
      ],
      [
        "testplan ./packages/*/allure-results",
        "Generate a testplan.json file from all Allure result directories matching the pattern",
      ],
      [
        "testplan ./packages/foo/allure-results ./packages/bar/allure-results",
        "Generate a testplan.json file from two Allure result directories",
      ],
    ],
  });

  resultsDir = Option.Rest({
    name: "Patterns to match test results directories. Overrides config.resultsDir. Defaults to ./**/allure-results when neither is set.",
  });

  output = Option.String("--output,-o", {
    description: "The output file name. Absolute paths are accepted as well",
  });

  mutedOnly = Option.Boolean("--muted-only", false, {
    description: "Generate a test plan containing only muted tests. Skip generation when there are none",
  });

  async execute() {
    const cwd = processCwd();
    const rawConfig = await readRawConfig(cwd);
    const { resultDirectories, patterns } = await resolveAndFindResultsDirs(cwd, this.resultsDir, rawConfig.resultsDir);

    if (!resultDirectories.length) {
      console.error(red(`No test results directories found matching pattern: ${patterns.join(", ")}`));
      exit(1);
      return;
    }

    const output = this.output ?? "testplan.json";
    const results = await AllureReport.readTestResults(resultDirectories);
    const plan = createFilteredTestPlan(results, { mutedOnly: this.mutedOnly });

    if (!plan) {
      const msg = this.mutedOnly ? "no muted tests found" : "no tests included in test plan";
      console.log(`${msg}, skipping the generation`);
      return;
    }

    try {
      await writeTestPlan(output, plan);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(red(`Could not write test plan to ${output}: ${message}`));
      return 1;
    }

    console.log(`test plan written to ${output}`);
  }
}
