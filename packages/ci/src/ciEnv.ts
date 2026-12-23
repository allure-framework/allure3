import { env } from "node:process";

export const readAllureCiEnv = (): Record<string, string> => {
  const encoded = env.ALLURE_CI_ENV;

  if (!encoded) {
    return {};
  }

  try {
    const decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Record<string, string>;

    return Object.fromEntries(Object.entries(decoded).filter(([name]) => name.startsWith("ALLURE_")));
  } catch {
    return {};
  }
};

export const applyAllureCiEnv = (): void => {
  Object.assign(env, readAllureCiEnv());
};
