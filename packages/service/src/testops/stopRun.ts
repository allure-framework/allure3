import type { TestOpsClient } from "./client.js";
import type { ExternalRunStartResponse, RunKey, TestOpsLaunchStatus } from "./model.js";
import { isPositiveId, validateWorkflowBinding } from "./utils/workflowBinding.js";

export type StopRunTarget = { jobRunId: number } | RunKey;
export type StopRunResult = { jobRunId: number; launchUrl: string; closeRequested: boolean };

export class StopRunError extends Error {}

const resolveRun = async (client: TestOpsClient, jobRunId: number) => {
  if (!isPositiveId(jobRunId)) throw new StopRunError("Invalid job run ID");
  const run = await client.getJobRunDetails(jobRunId).catch(() => {
    throw new StopRunError("Failed to fetch TestOps job run details");
  });
  if (
    run?.id !== jobRunId ||
    !isPositiveId(run.job?.id) ||
    !isPositiveId(run.launchId) ||
    typeof run.externalId !== "string" ||
    !run.externalId.trim()
  ) {
    throw new StopRunError("Invalid TestOps job run details or missing run UID");
  }

  const job = await client.getJobDetails(run.job.id).catch(() => {
    throw new StopRunError("Failed to fetch TestOps job details");
  });
  if (
    job?.id !== run.job.id ||
    job.projectId !== Number(client.projectId) ||
    typeof job.externalId !== "string" ||
    !job.externalId.trim()
  ) {
    throw new StopRunError("Invalid TestOps job details or missing job UID");
  }

  return {
    key: { jobUid: job.externalId, jobRunUid: run.externalId },
    expected: { projectId: job.projectId, jobId: job.id, jobRunId, launchId: run.launchId },
  };
};

export const stopTestOpsRun = async (
  client: TestOpsClient,
  target: StopRunTarget,
  status: TestOpsLaunchStatus,
  closeLaunch: boolean,
): Promise<StopRunResult> => {
  const { key, expected } =
    "jobRunId" in target
      ? await resolveRun(client, target.jobRunId)
      : {
          key: { jobUid: target.jobUid, jobRunUid: target.jobRunUid },
          expected: undefined,
        };
  if (!key.jobUid?.trim() || !key.jobRunUid?.trim()) throw new StopRunError("Missing job UID or job run UID");
  const projectId = Number(client.projectId);
  let binding: Required<ExternalRunStartResponse>;
  try {
    binding = validateWorkflowBinding(await client.getJobRunByUid(key), projectId, expected);
  } catch {
    throw new StopRunError("Failed to find or verify TestOps job run");
  }

  let stopped: Required<ExternalRunStartResponse>;
  try {
    stopped = validateWorkflowBinding(await client.stopJobRun(key, status), projectId, binding);
  } catch {
    throw new StopRunError(`Failed to confirm stop of TestOps job run ${binding.jobRunId}`);
  }

  const { jobRunId, launchId } = stopped;
  if (closeLaunch) {
    try {
      await client.closeLaunch(launchId, { rejectRedirects: true });
    } catch {
      throw new StopRunError(`TestOps job run ${jobRunId} stopped, but launch closure request failed`);
    }
  }
  return { jobRunId, launchUrl: client.launchUrlFor(launchId), closeRequested: closeLaunch };
};
