import type {
  AllureServiceConfig,
  CategoryRule,
  Matcher,
  DefaultLabelsConfig,
  DynamicEnvironmentsConfig,
  EnvironmentDescriptor,
  FlakyDetectionConfig,
  MetricsConfig,
  ReportVariables,
  ResolutionsConfig,
} from "@allurereport/core-api";

import type { QualityGateConfigInput } from "./config/qualityGate.js";
import type { PluginDescriptor } from "./plugin.js";

export type CategoryRuleConfig = Omit<CategoryRule, "matchers"> & {
  matchers?: Matcher | string | readonly (Matcher | string)[];
};

export type CategoriesConfigInput = false | CategoryRuleConfig[] | { rules: CategoryRuleConfig[] };

export type EnvironmentDescriptorConfig = Omit<EnvironmentDescriptor, "matcher"> & {
  matcher: EnvironmentDescriptor["matcher"] | string;
};

export type EnvironmentsConfigInput = Record<string, EnvironmentDescriptorConfig>;

export interface Config {
  name?: string;
  output?: string;
  open?: boolean;
  port?: string;
  host?: string;
  hideLabels?: (string | RegExp)[];
  historyPath?: string;
  historyBaseUrl?: string;
  historyLimit?: number;
  flakyDetection?: FlakyDetectionConfig;
  resolutions?: ResolutionsConfig;
  defaultLabels?: DefaultLabelsConfig;
  /**
   * Signals that the report's plugins shouldn't be executed, but test results should be archived
   * Archived test results can be restored later
   */
  dump?: string;
  /**
   * Environment which will be assigned to all tests
   * Has higher priority than matched environment from the environments config field
   */
  environment?: string;
  allowedEnvironments?: string[];
  environments?: EnvironmentsConfigInput;
  /**
   * Derives an environment from test result labels as results arrive, so environments
   * don't have to be listed upfront. Statically configured `environments` take priority.
   * @example
   * ```js
   * dynamicEnvironments: ({ labels }) => labels.find(({ name }) => name === "host")?.value
   * // or declaratively
   * dynamicEnvironments: { label: "host", pattern: /^[\w-]+/ }
   * ```
   */
  dynamicEnvironments?: DynamicEnvironmentsConfig;
  variables?: ReportVariables;
  /**
   * You can specify plugins by their package name:
   * @example
   * ```json
   * {
   *   "plugins": {
   *     "@allurereport/classic": {
   *       options: {}
   *     }
   *   }
   * }
   * ```
   * Or use key as a plugin id and specify package name in the import field:
   * @example
   * ```json
   * {
   *   "plugins": {
   *     "my-custom-allure-id": {
   *       import: "@allurereport/classic",
   *       options: {}
   *     }
   *   }
   * }
   * ```
   * Both examples above will do the same thing
   */
  plugins?: Record<string, PluginDescriptor>;
  appendHistory?: boolean;
  qualityGate?: QualityGateConfigInput;
  metrics?: MetricsConfig;
  /** @deprecated Use metrics. */
  performance?: MetricsConfig;
  allureService?: AllureServiceConfig;
  categories?: CategoriesConfigInput;
  /**
   * Array of glob patterns or full paths to match files in the working directory which should be attached to allure report as global attachments
   */
  globalAttachments?: string[];
  /**
   * Glob patterns or paths used when reading Allure results directories.
   * Applies to generate-family and live commands when CLI patterns are omitted.
   * Empty string / empty array are treated as unset.
   */
  resultsDir?: string | string[];
  /**
   * Enable unified storage for attachments and static assets across plugins.
   * When enabled, files with the same content are stored once in the `_shared/` directory
   * and referenced by every plugin instead of being copied into each report.
   */
  unifiedStorage?: boolean;
}

export const SHARED_DIR = "_shared";

export const ATTACHMENTS_DIR = "data/attachments";

export const defineConfig = (allureConfig: Config): Config => {
  return allureConfig;
};
