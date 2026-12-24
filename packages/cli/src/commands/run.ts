import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { applyAllureCiEnv, readAllureCiEnv } from "@allurereport/ci";
import { Logger } from "@allurereport/cli-commons";
import { AllureReport, readConfig } from "@allurereport/core";
import { formatDuration, type TestPlan } from "@allurereport/core-api";
import Awesome from "@allurereport/plugin-awesome";
import { AllureTestOpsClient } from "@allurereport/service";
import { serve } from "@allurereport/static-server";
import { Command, Option, UsageError } from "clipanion";

import {
  environmentNameOption,
  environmentOption,
  normalizeCommandEnvironmentOptions,
  resolveCommandEnvironment,
} from "../utils/environment.js";
import { createChildAllureCliEnvironment, getActiveAllureCliCommand } from "../utils/execution-context.js";
import { parseRunCommand, resolveResultsPatterns } from "../utils/resultsPatterns.js";
import { serverOptionsFromConfig } from "../utils/serverOptions.js";
import { isQuiet } from "../utils/verbosity.js";
import { cleanLiveOutput } from "./commons/cleanReportOutput.js";
import { executeAllureRun, executeNestedAllureCommand } from "./commons/run.js";

const missingRunCommandUsageError = () =>
  new UsageError("expecting command to be specified after --, e.g. allure run -- npm run test");

const runLogger = new Logger("AllureRun");
const env = process.env;

export class RunCommand extends Command {
  static paths = [["run"]];

  static usage = Command.Usage({
    description: "Run specified command",
    details:
      "This command runs the specified command and collects Allure results. " +
      "Override results discovery with repeated `--results-dir` (CLI overrides `config.resultsDir`). " +
      "When neither is set, directories named `allure-results` are discovered dynamically. " +
      "Quote globs in the shell so they are not expanded early.\n\n" +
      "Global flags: `--verbose`/`-v` prints verbose Allure messages, `--quiet`/`-q` prints errors only. " +
      "They cannot be combined and must come before `--`. " +
      "`--quiet` also implies `--silent`: the test process output is not printed, but is still attached to the report " +
      "unless `--ignore-logs` is set. `--verbose` does not change `--silent` or `--ignore-logs`. " +
      "Without either flag the log level comes from `ALLURE_LOG_LEVEL` (default: info).",
    examples: [
      ["run -- npm run test", "Run npm run test and collect Allure results"],
      ["run --rerun 3 -- npm run test", "Run npm run test and rerun failed tests up to 3 times"],
      [
        "run --dump=my-dump -- npm run test",
        "Run npm run test and pack inner report state into my-dump.zip archive to restore the state in the next run",
      ],
      ["run --quiet -- npm run test", "Print only errors and hide the test process output"],
      ["run --verbose -- npm run test", "Print verbose Allure messages while running the tests"],
      [
        "run --results-dir './artifacts/**/allure-results' -- npm test",
        "Override results discovery with a quoted glob",
      ],
    ],
  });

  config = Option.String("--config,-c", {
    description: "The path to Allure config file",
  });

  cwd = Option.String("--cwd", {
    description: "The working directory for the command to run (default: current working directory)",
  });

  output = Option.String("--output,-o", {
    description: "Report directory to clear before running tests. Ignored in dump mode (default: ./allure-report)",
  });

  open = Option.Boolean("--open", {
    description: "Open the report in the default browser after generation. Ignored in dump mode (default: false)",
  });

  port = Option.String("--port", {
    description: "The port to serve the reports on. If not set, the server starts on a random port",
  });

  host = Option.String("--host", {
    description:
      "The host (network interface) to serve the reports on, e.g. 127.0.0.1 or 0.0.0.0 (default: all interfaces)",
  });

  reportName = Option.String("--report-name,--name", {
    description: "The report name (default: Allure Report)",
  });

  rerun = Option.String("--rerun", {
    description: "The maximum number of reruns for failed tests and Quality Gate fast-fails (default: 0)",
  });

  skipMutedTests = Option.Boolean("--skip-muted-tests", {
    description: "Skip TestOps-muted tests through an adapter-supported test plan (default: false)",
  });

  silent = Option.Boolean("--silent", {
    description: "Don't pipe the process output logs to console (default: 0)",
  });

  // `--verbose`/`--quiet` are consumed before clipanion parses the arguments (see utils/verbosity.ts);
  // they are declared here only so that they show up in `allure run --help`.
  verbose = Option.Boolean("--verbose,-v", {
    description: "Print verbose Allure messages (global flag, cannot be combined with --quiet)",
  });

  quiet = Option.Boolean("--quiet,-q", {
    description: "Print errors only and hide the test process output, implies --silent (global flag)",
  });

  ignoreLogs = Option.Boolean("--ignore-logs", {
    description: "Prevent logs attaching to the report (default: false)",
  });

  dump = Option.String("--dump", {
    description:
      "Runs tests in dump mode to collect results to a dump archive with the provided name (default: empty string)",
  });

  environment = environmentOption();

  environmentName = environmentNameOption();

  historyLimit = Option.String("--history-limit", {
    description: "Limits the number of history entries to keep (default: unlimited)",
  });

  historyBaseUrl = Option.String("--history-base-url", {
    description: "The public base URL of the generated report directory",
  });

  hideLabels = Option.Array("--hide-labels", {
    description: "Hide labels by exact name in generated reports. Repeat the option for multiple labels",
  });

  knownIssues = Option.String("--known-issues", {
    description: "Path to known issues file",
  });

  resultsDir = Option.Array("--results-dir", {
    description:
      "Glob pattern or path for Allure results directories (repeatable). Overrides config.resultsDir. Quote globs in the shell",
  });

  /**
   * Nested test command after `--`. Nested `--` inside the command argv are preserved when present.
   */
  commandToRun = Option.Rest();

  /** `--quiet` implies `--silent` for the spawned test process. */
  get silentOutput() {
    return !!(this.silent || this.quiet) || isQuiet();
  }

  get logs() {
    if (this.silentOutput) {
      return this.ignoreLogs ? "ignore" : "pipe";
    }

    return this.ignoreLogs ? "inherit" : "pipe";
  }

  private async fetchMutedTests(useCiEnv: boolean) {
    let testPlanPath: string | undefined;
    let mutedPlanDirectory: string | undefined;

    const cleanupMutedPlan = async () => {
      if (!mutedPlanDirectory) return;
      const directory = mutedPlanDirectory;
      mutedPlanDirectory = undefined;
      try {
        await rm(directory, { recursive: true, force: true });
      } catch (error) {
        runLogger.warn(`Could not clean muted test plan: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    if (useCiEnv) {
      try {
        applyAllureCiEnv();
        const accessToken = env.ALLURE_TOKEN;
        const projectId = env.ALLURE_PROJECT_ID;
        const url = env.ALLURE_ENDPOINT;
        // rerun check in case test plan is set via allure ci env file
        const testPlanNotSet = env.ALLURE_TESTPLAN_PATH === undefined;
        if (testPlanNotSet && accessToken) {
          runLogger.info("Fetching muted test list from TestOps instance");
          const client = new AllureTestOpsClient({ accessToken, projectId, url }, runLogger);
          const mutedTests = await client.getMutedTests();
          const testPlan: TestPlan = { version: "1.0", tests: [], excludedTests: mutedTests };

          if (mutedTests.length > 0) {
            mutedPlanDirectory = await mkdtemp(join(tmpdir(), "allure-run-muted-"));
            const path = join(mutedPlanDirectory, "testplan.json");
            await writeFile(path, JSON.stringify(testPlan), "utf-8");
            testPlanPath = path;
            runLogger.info("Successfully created test plan with excluded test list");
          } else {
            runLogger.info("No muted tests to skip found!");
          }
        } else if (testPlanNotSet) {
          runLogger.warn(
            "--skip-muted-tests requires a functional Allure TestOps instance: set ALLURE_TOKEN and, for a user token, ALLURE_ENDPOINT and ALLURE_PROJECT_ID. Continuing without a muted test plan.",
          );
        }
      } catch (error) {
        runLogger.warn(
          `Could not prepare muted test plan, continuing without one: ${error instanceof Error ? error.message : String(error)}`,
        );
        await cleanupMutedPlan();
      }
    }

    return { testPlanPath, cleanupMutedPlan };
  }

  async execute() {
    const { command, commandArgs } = parseRunCommand(this.commandToRun as string[]);

    if (!command) {
      throw missingRunCommandUsageError();
    }

    const before = new Date().getTime();

    const cwd = await realpath(this.cwd ?? process.cwd());
    const hideLabels = this.hideLabels?.length ? this.hideLabels : undefined;

    if (getActiveAllureCliCommand()) {
      runLogger.info(`Running nested command: ${[command, ...commandArgs].join(" ")}`);

      const exitCode = await executeNestedAllureCommand({
        command,
        commandArgs,
        cwd,
        silent: this.silentOutput,
      });

      return exitCode ?? -1;
    }

    const environmentOptions = {
      environment: this.environment,
      environmentName: this.environmentName,
    };

    normalizeCommandEnvironmentOptions(environmentOptions);

    const maxRerun = this.rerun ? parseInt(this.rerun, 10) : 0;
    const config = await readConfig(cwd, this.config, {
      output: this.output,
      dump: this.dump,
      name: this.reportName,
      open: this.open,
      port: this.port,
      host: this.host,
      hideLabels,
      historyLimit: this.historyLimit !== undefined ? parseInt(this.historyLimit, 10) : undefined,
      ...(this.historyBaseUrl !== undefined ? { historyBaseUrl: this.historyBaseUrl } : {}),
      resolutions: { knownIssuesPath: this.knownIssues },
    });
    const resultsPatterns = resolveResultsPatterns(this.resultsDir ?? [], config.resultsDir);

    const resolvedEnvironment = resolveCommandEnvironment(config, environmentOptions);
    const withQualityGate = !!config.qualityGate && config.qualityGate.enabled !== false;

    const ciEnv = readAllureCiEnv();
    const skipEnabled =
      this.skipMutedTests ?? (ciEnv.ALLURE_SKIP_MUTED_TESTS ?? env.ALLURE_SKIP_MUTED_TESTS) === "true";
    const useCiEnv = skipEnabled && env.ALLURE_TESTPLAN_PATH === undefined;

    // Dump mode does not generate a site. Leave any existing report in place.
    if (!config.dump) {
      await cleanLiveOutput(cwd, config, resultsPatterns, {
        ALLURE_TESTPLAN_PATH: useCiEnv ? ciEnv.ALLURE_TESTPLAN_PATH : env.ALLURE_TESTPLAN_PATH,
        ALLURE_RESULTS_DIR: (useCiEnv ? ciEnv.ALLURE_RESULTS_DIR : undefined) ?? env.ALLURE_RESULTS_DIR,
      });
    }

    const allureReport = new AllureReport({
      ...config,
      environment: resolvedEnvironment?.id,
      qualityGate: withQualityGate ? config.qualityGate : undefined,
      realTime: false,
      plugins: [
        ...(config.dump || config.plugins?.length
          ? (config.plugins ?? [])
          : [
              {
                id: "awesome",
                enabled: true,
                options: {},
                plugin: new Awesome({
                  reportName: config.name,
                }),
              },
            ]),
      ],
    });
    const environmentVariables = createChildAllureCliEnvironment("run");
    const { testPlanPath, cleanupMutedPlan } = await this.fetchMutedTests(useCiEnv);
    if (testPlanPath) {
      environmentVariables.ALLURE_TESTPLAN_PATH = testPlanPath;
    }

    let finalExitCode: number;
    try {
      const { globalExitCode } = await executeAllureRun({
        allureReport,
        cwd,
        command,
        commandArgs,
        environmentVariables,
        environment: resolvedEnvironment?.id,
        withQualityGate,
        writingDump: !!config.dump,
        logs: this.logs,
        silent: this.silentOutput,
        ignoreLogs: this.ignoreLogs,
        maxRerun,
        resultsPatterns,
      });
      finalExitCode = globalExitCode.actual ?? globalExitCode.original;
    } finally {
      await cleanupMutedPlan();
    }

    runLogger.info(`Completed with exit code ${finalExitCode} after ${formatDuration(Date.now() - before)}`);

    if (config.open && !config.dump) {
      await serve({
        ...serverOptionsFromConfig(config),
        servePath: config.output,
        open: true,
      });
    } else {
      return finalExitCode;
    }
  }
}
