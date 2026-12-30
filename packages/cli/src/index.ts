import type { AllureConfig } from "@allurereport/core";
import { defineConfig as definePluginConfig } from "@allurereport/plugin-api";

export type { AllureConfig } from "@allurereport/core";
export const defineConfig: (config: AllureConfig) => AllureConfig = definePluginConfig;
export { defaultChartsConfig } from "@allurereport/charts-api";
