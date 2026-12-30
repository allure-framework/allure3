import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { cliPath, runCommandWithExitCode, writeJson } from "./cli.js";

export const workflowEnv = (provider: "github" | "circle" | "local", job: string, next = false) => {
  const sha = "a".repeat(40);
  const number = job === "early" ? "10" : job === "slow" ? "11" : "12";
  const ci =
    provider === "github"
      ? {
          GITHUB_ACTIONS: "true",
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_WORKFLOW: "Validate",
          GITHUB_RUN_ID: next ? "12346" : "12345",
          GITHUB_RUN_NUMBER: "37",
          GITHUB_JOB: job,
          GITHUB_SHA: sha,
        }
      : {
          CIRCLECI: "true",
          CIRCLE_WORKFLOW_ID: next ? "wf-8" : "wf-7",
          CIRCLE_WORKFLOW_JOB_ID: job,
          CIRCLE_BUILD_NUM: number,
          CIRCLE_BUILD_URL: `https://circleci.com/gh/owner/repo/${number}`,
          CIRCLE_SHA1: sha,
        };
  return {
    CODEBUILD_BUILD_ARN: undefined,
    SYSTEM_DEFINITIONID: undefined,
    BITBUCKET_PIPELINE_UUID: undefined,
    CIRCLECI: undefined,
    DRONE_SYSTEM_HOST: undefined,
    GITHUB_ACTIONS: undefined,
    GITHUB_EVENT_PATH: undefined,
    GITLAB_CI: undefined,
    JENKINS_URL: undefined,
    ...(provider === "local" ? {} : ci),
  };
};

export const runWorker = async (
  tempDir: string,
  endpoint: string,
  provider: "github" | "circle",
  job: string,
  { next = false, standalone = false, dump = false } = {},
) => {
  const cwd = await mkdtemp(join(tempDir, `${provider}-${job}-`));
  const config = join(cwd, "allurerc.json");
  const runner = join(cwd, "runner.mjs");
  await writeJson(config, {
    plugins: { log: {} },
    testops: standalone ? {} : { shareLaunchPerPipeline: true },
  });
  await writeFile(
    runner,
    `
    import { randomUUID } from "node:crypto";
    import { mkdir, writeFile } from "node:fs/promises";
    await mkdir("allure-results", { recursive: true });
    const name = ${JSON.stringify(job)};
    const failed = name === "early";
    await writeFile("allure-results/" + name + "-result.json", JSON.stringify({
      uuid: randomUUID(), name, fullName: "suite." + name, status: failed ? "failed" : "passed", start: 1, stop: 2,
    }));
    process.exitCode = failed ? 7 : 0;
  `,
  );
  const result = await runCommandWithExitCode(
    process.execPath,
    [
      cliPath,
      "run",
      "--config",
      config,
      "--results-dir",
      join(cwd, "allure-results"),
      ...(dump ? ["--dump=shard"] : []),
      "--",
      process.execPath,
      runner,
    ],
    {
      cwd,
      timeout: 30_000,
      env: {
        ...workflowEnv(provider, job, next),
        ALLURE_ENDPOINT: endpoint,
        ALLURE_TOKEN: "test-token",
        ALLURE_PROJECT_ID: "42",
      },
    },
  );
  return { exitCode: result.exitCode, zipPath: join(cwd, "shard.zip") };
};
