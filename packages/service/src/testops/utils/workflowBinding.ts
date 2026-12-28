import type { ExternalRunStartResponse } from "../model.js";

export const isPositiveId = (id: number | undefined): id is number =>
  id !== undefined && Number.isSafeInteger(id) && id > 0;

export const validateWorkflowBinding = (
  data: ExternalRunStartResponse | undefined,
  projectId: number,
  expected?: Partial<Required<ExternalRunStartResponse>>,
): Required<ExternalRunStartResponse> => {
  const { jobId, jobRunId, launchId } = data ?? {};
  if (
    !isPositiveId(projectId) ||
    data?.projectId !== projectId ||
    !isPositiveId(jobId) ||
    !isPositiveId(jobRunId) ||
    !isPositiveId(launchId) ||
    (expected?.projectId !== undefined && expected.projectId !== projectId) ||
    (expected?.jobId !== undefined && expected.jobId !== jobId) ||
    (expected?.jobRunId !== undefined && expected.jobRunId !== jobRunId) ||
    (expected?.launchId !== undefined && expected.launchId !== launchId)
  ) {
    throw new Error("Invalid TestOps workflow binding");
  }
  return { projectId, jobId, jobRunId, launchId };
};
