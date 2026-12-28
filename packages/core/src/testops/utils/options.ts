import { env } from "node:process";

import { type CiDescriptor, CiType } from "@allurereport/core-api";

import { parseEnvBool } from "../gitFlow/options.js";
import type { TestOpsPluginOptions, TestOpsUploaderOptions } from "../model.js";

export const toPositiveInteger = (value: string | number | undefined): number | undefined => {
  if (value === undefined || value === "") {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const defaultLaunchName = (ci?: CiDescriptor): string => {
  if (!ci?.detected || ci.type === CiType.Local) {
    return "Allure Report";
  }

  const title = (ci.pullRequestTitle ?? ci.pullRequestName)?.trim();
  const name = title || ci.pipelineName?.trim();
  if (name) {
    return name;
  }

  const id = ci.pipelineIdentity?.runUid?.trim() || ci.jobRunUid?.trim();

  return id && id !== "_" ? `${ci.type} run ${id}` : "Allure Report";
};

export const resolvePluginOptions = (
  options: TestOpsPluginOptions,
  ci?: CiDescriptor,
): Omit<TestOpsUploaderOptions, "filter"> => {
  const { ALLURE_TOKEN, ALLURE_ENDPOINT, ALLURE_PROJECT_ID, ALLURE_LAUNCH_TAGS, ALLURE_LAUNCH_NAME, ALLURE_LAUNCH_ID } =
    env;
  const {
    accessToken = ALLURE_TOKEN,
    endpoint = ALLURE_ENDPOINT,
    projectId = ALLURE_PROJECT_ID,
    launchTags = ALLURE_LAUNCH_TAGS,
    launchName = ALLURE_LAUNCH_NAME,
    launchId = toPositiveInteger(ALLURE_LAUNCH_ID),
    autocloseLaunch,
    uploadRateLimit,
    reopenClosedLaunch = parseEnvBool(env.ALLURE_REOPEN_CLOSED_LAUNCH) ?? false,
  } = options;
  const tags = !launchTags
    ? []
    : Array.isArray(launchTags)
      ? launchTags
      : launchTags.split(",").map((tag) => tag.trim());
  const resolvedLaunchId = toPositiveInteger(launchId);

  return {
    launchName: launchName || defaultLaunchName(ci),
    launchTags: tags,
    accessToken: accessToken || "",
    endpoint: endpoint || "",
    projectId: projectId || "",
    ...(autocloseLaunch !== undefined ? { autocloseLaunch } : {}),
    ...(uploadRateLimit !== undefined ? { uploadRateLimit } : {}),
    ...(resolvedLaunchId !== undefined ? { launchId: resolvedLaunchId } : {}),
    reopenClosedLaunch,
  };
};
