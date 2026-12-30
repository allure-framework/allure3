import { env } from "node:process";

import { applyAllureCiEnv, detect } from "@allurereport/ci";
import {
  StopRunError,
  type StopRunTarget,
  type TestOpsClientParams,
  type TestOpsConfig,
} from "@allurereport/service/testops";

import { applyCiOverrides } from "./ciOverrides.js";
import { resolvePluginOptions } from "./options.js";
import { resolvePipelineIdentity } from "./workflow.js";

const parseId = (value: string, name: string): number => {
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id <= 0) {
    throw new StopRunError(`Invalid ${name}: expected a positive decimal integer`);
  }
  return id;
};

export const resolveStopRunTarget = (
  config: TestOpsConfig | undefined,
  jobRunId?: string,
): { target: StopRunTarget; params: TestOpsClientParams } | { missing: string[] } => {
  applyAllureCiEnv();
  const { endpoint, accessToken, projectId } = resolvePluginOptions({
    endpoint: config?.endpoint,
    accessToken: config?.accessToken,
    projectId: config?.projectId,
  });
  const missing: string[] = [];
  if (!accessToken.trim()) missing.push("access token");
  if (!endpoint.trim()) missing.push("endpoint");
  if (!String(projectId).trim()) missing.push("project ID");
  if (missing.length) return { missing };

  const url = URL.parse(endpoint);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new StopRunError("Invalid TestOps endpoint");
  }
  parseId(projectId, "TestOps project ID");
  // Resolve launch links relative to the deployment directory, not its parent.
  const baseUrl = url.pathname.endsWith("/") ? endpoint : `${url.origin}${url.pathname}/`;
  const params = { baseUrl, accessToken, projectId };
  const id = jobRunId ?? env.ALLURE_JOB_RUN_ID;
  if (id !== undefined) return { target: { jobRunId: parseId(id, "job run ID") }, params };

  const target = resolvePipelineIdentity(applyCiOverrides(detect()));
  if (!target) throw new StopRunError("No job run ID provided and no CI pipeline identity detected");
  return { target, params };
};
