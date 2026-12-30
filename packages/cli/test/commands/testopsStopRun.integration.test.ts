import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { describe, expect, it } from "vite-plus/test";

import { cliPath, runCommandWithExitCode, writeJson } from "./fixtures/cli.js";
import { runWorker, workflowEnv } from "./fixtures/testopsWorker.js";
import { startTestOpsWorkflow } from "./fixtures/testopsWorkflow.js";

describe("testops stop-run integration", () => {
  it.each(["github", "circle"] as const)(
    "stops the workers' execution from a separate cleanup job (%s)",
    async (provider) => {
      const tempDir = await mkdtemp(join(tmpdir(), "allure-stop-run-"));
      const server = await startTestOpsWorkflow("shared");
      try {
        await Promise.all([
          runWorker(tempDir, server.endpoint, provider, "early"),
          runWorker(tempDir, server.endpoint, provider, "slow"),
        ]);
        await runWorker(tempDir, server.endpoint, provider, "late");
        await runWorker(tempDir, server.endpoint, provider, "late", { next: true });
        const { startAttempts } = server.calls;
        expect(server.registeredLaunchIds).toContain(988);

        const cwd = await mkdtemp(join(tempDir, "cleanup-"));
        const config = join(cwd, "cleanup.json");
        await writeJson(config, {
          testops: { endpoint: server.endpoint, accessToken: "test-token", projectId: "42" },
        });
        const args = [cliPath, "testops", "stop-run", "-c", config, "--status", "cancelled"];
        const env = workflowEnv(provider, "cleanup");
        const cleanup = await runCommandWithExitCode(process.execPath, args, { cwd, env });

        expect(cleanup.exitCode).toBe(0);
        expect(server.stopEvents).toEqual(["lookup:456", "stop:456:cancelled"]);

        const retry = await runCommandWithExitCode(
          process.execPath,
          [...args, "--job-run-id", "456", "--close-launch"],
          {
            cwd,
            env: workflowEnv("local", "retry"),
          },
        );

        expect(retry.exitCode).toBe(0);
        expect(retry.stdout).toContain(`${server.endpoint}/launch/987`);
        expect(retry.stdout).toContain("closure requested");
        expect(server.stopEvents.slice(2)).toEqual([
          "run:456",
          "job:12",
          "lookup:456",
          "stop:456:cancelled",
          "close:987",
        ]);

        const missing = await runCommandWithExitCode(process.execPath, args, {
          cwd,
          env: { ...env, ALLURE_JOB_RUN_UID: "missing" },
        });

        expect(missing.exitCode).toBe(1);
        expect(server.stopEvents.slice(7)).toEqual(["lookup:missing"]);
        expect(server.calls.startAttempts).toBe(startAttempts);
        expect(server.unexpected).toEqual([]);
      } finally {
        await server.close();
        await rm(tempDir, { recursive: true, force: true });
      }
    },
    100_000,
  );
});
