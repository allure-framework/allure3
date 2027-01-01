import {
  type AllureServiceConfig,
  type LivePublishConfig,
  type ResolvedAllureServiceConfig,
  parseIntegerConfigValue,
} from "@allurereport/core-api";
import { compileExpression, isExpression } from "@allurereport/core-api/expression";

const DEFAULT_LIVE_INTERVAL_MS = 5_000;
const MIN_LIVE_INTERVAL_MS = 1_000;
// a longer timer overflows and fires immediately
const MAX_LIVE_INTERVAL_MS = 2 ** 31 - 1;

const resolveLive = (live: AllureServiceConfig["live"]): LivePublishConfig | undefined => {
  if (live === true) {
    return { interval: DEFAULT_LIVE_INTERVAL_MS };
  }

  if (!live || typeof live !== "object") {
    return undefined;
  }

  const interval = parseIntegerConfigValue(live.interval, MIN_LIVE_INTERVAL_MS) ?? DEFAULT_LIVE_INTERVAL_MS;

  return { interval: Math.min(interval, MAX_LIVE_INTERVAL_MS) };
};

export const resolveAllureService = (
  config: AllureServiceConfig | undefined,
  env: Record<string, string>,
): ResolvedAllureServiceConfig | undefined => {
  if (!config) {
    return undefined;
  }

  const token = config.accessToken;
  const accessToken =
    token !== undefined && isExpression(token)
      ? (compileExpression(
          token,
          "allureService.accessToken",
          { env: "map" },
          { resultType: "string" },
        )({ env }) as string)
      : token;
  const uploadConcurrency = parseIntegerConfigValue(config.uploadConcurrency, 1);
  const live = resolveLive(config.live);

  return {
    accessToken,
    private: config.private,
    ...(uploadConcurrency === undefined ? {} : { uploadConcurrency }),
    uploadMaxAttempts: parseIntegerConfigValue(config.uploadMaxAttempts, 1),
    uploadMaxSimultaneousFailures: parseIntegerConfigValue(config.uploadMaxSimultaneousFailures, 0),
    ...(live ? { live } : {}),
  };
};
