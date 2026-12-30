import process from "node:process";

import { isSupportedConfigPath, readRawConfig } from "@allurereport/core";
import { resolveStopRunTarget } from "@allurereport/core/testops";
import { StopRunError, TestOpsClient, type TestOpsLaunchStatus, stopTestOpsRun } from "@allurereport/service/testops";
import { Command, Option } from "clipanion";

const statuses = new Map<string, TestOpsLaunchStatus>([
  ["passed", "passed"],
  ["success", "passed"],
  ["failed", "failed"],
  ["failure", "failed"],
  ["cancelled", "cancelled"],
  ["canceled", "cancelled"],
  ["unknown", "unknown"],
  ["skipped", "unknown"],
]);

export class TestOpsStopRunCommand extends Command {
  static paths = [["testops", "stop-run"]];

  static usage = Command.Usage({
    category: "TestOps",
    description: "Stops one existing TestOps job run",
    details:
      "Run after all workers have finished. Select a run by --job-run-id, ALLURE_JOB_RUN_ID or the CI pipeline identity, in that order. Closing a launch can interrupt other runs in it.",
  });

  config = Option.String("--config,-c", { description: "Path to the Allure configuration" });
  jobRunId = Option.String("--job-run-id", { description: "Numeric TestOps job run ID" });
  status = Option.String("--status", {
    required: true,
    description:
      "Required run outcome: passed, failed, cancelled or unknown (aliases: success, failure, canceled, skipped)",
  });
  closeLaunch = Option.Boolean("--close-launch", false, {
    description: "Request launch closure after stopping the run. This can interrupt other runs in the launch.",
  });

  async execute(): Promise<number> {
    const status = statuses.get(this.status);
    if (!status) {
      this.context.stderr.write(
        "Invalid status. Expected passed, failed, cancelled, unknown, success, failure, canceled or skipped.\n",
      );
      return 1;
    }

    if (this.config !== undefined && !isSupportedConfigPath(this.config)) {
      this.context.stderr.write("Invalid configuration path. Use a JSON, YAML, JavaScript or TypeScript file.\n");
      return 1;
    }

    try {
      const { testops } = await readRawConfig(process.cwd(), this.config);
      const resolved = resolveStopRunTarget(testops, this.jobRunId);
      if ("missing" in resolved) {
        for (const setting of resolved.missing) {
          this.context.stderr.write(`Warning: Allure TestOps ${setting} is missing. Skipping stop-run.\n`);
        }
        return 0;
      }

      const { target, params } = resolved;
      const result = await stopTestOpsRun(new TestOpsClient(params), target, status, this.closeLaunch);
      const closure = result.closeRequested ? "; launch closure requested" : "";
      this.context.stdout.write(`TestOps job run ${result.jobRunId} stopped${closure}. Launch: ${result.launchUrl}\n`);
      return 0;
    } catch (error) {
      const message =
        error instanceof StopRunError
          ? error.message
          : "Unable to stop TestOps job run. Check the configuration and connection.";
      this.context.stderr.write(`${message}\n`);
      return 1;
    }
  }
}
