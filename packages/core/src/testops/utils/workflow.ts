import { env } from "node:process";

import { isLocalCiDescriptor } from "@allurereport/ci";
import type { CiDescriptor } from "@allurereport/core-api";

import { parseEnvBool } from "../gitFlow/options.js";
import type { TestOpsPluginOptions } from "../model.js";

export const resolveWorkflowWorker = (
  ci: CiDescriptor,
  options: TestOpsPluginOptions,
  jobRunId?: number,
  launchId?: number,
): { ci: CiDescriptor; reopenClosedLaunch: boolean } | undefined => {
  if (
    options.shareLaunchPerPipeline !== true ||
    jobRunId !== undefined ||
    launchId !== undefined ||
    !ci.detected ||
    isLocalCiDescriptor(ci)
  ) {
    return undefined;
  }

  // Ordinary job IDs can identify a single shard rather than the enclosing pipeline.
  const { pipelineIdentity } = ci;
  const jobUid = env.ALLURE_JOB_UID?.trim() || pipelineIdentity?.uid?.trim();
  const jobRunUid = env.ALLURE_JOB_RUN_UID?.trim() || pipelineIdentity?.runUid?.trim();
  if (!jobUid || jobUid === "_" || !jobRunUid || jobRunUid === "_") {
    return undefined;
  }

  const workerCi = { ...ci, jobUid, jobRunUid };
  const pipelineName = workerCi.pipelineRunName?.trim() || jobUid;
  workerCi.jobRunName =
    env.ALLURE_JOB_RUN_NAME?.trim() || (pipelineName === jobRunUid ? jobRunUid : `${pipelineName} #${jobRunUid}`);
  workerCi.jobRunUrl = env.ALLURE_JOB_RUN_URL?.trim() || workerCi.pipelineRunUrl || workerCi.jobRunUrl;

  return {
    ci: workerCi,
    reopenClosedLaunch: options.reopenClosedLaunch ?? parseEnvBool(env.ALLURE_REOPEN_CLOSED_LAUNCH) ?? true,
  };
};
