import type {
  CategoriesConfig,
  DynamicEnvironmentResolver,
  EnvironmentsConfig,
  LabelMatcher,
  ResolvedAllureServiceConfig,
} from "@allurereport/core-api";
import type { Plugin, ReportFiles, Config, QualityGateConfig } from "@allurereport/plugin-api";
import type { ResultsReader } from "@allurereport/reader-api";
import type { TestOpsConfig } from "@allurereport/service/testops";

export interface AllureConfig extends Config {
  testops?: TestOpsConfig;
}

export interface PluginInstance {
  id: string;
  enabled: boolean;
  plugin: Plugin;
  options: Record<string, any>;
}

type FullConfigRequiredFromConfig = Required<Pick<Config, "name" | "output" | "open">>;

export interface FullConfig
  extends
    Omit<
      Config,
      | "name"
      | "output"
      | "open"
      | "allureService"
      | "plugins"
      | "port"
      | "resultsDir"
      | "dynamicEnvironments"
      | "hideLabels"
      | "categories"
      | "environments"
      | "qualityGate"
    >,
    FullConfigRequiredFromConfig {
  /** Absolute path of the configuration file selected by readConfig, including automatic discovery. */
  configPath?: string;
  port: Config["port"] | undefined;
  allowedEnvironments?: Config["allowedEnvironments"];
  dynamicEnvironments?: DynamicEnvironmentResolver;
  reportFiles: ReportFiles;
  readers?: ResultsReader[];
  plugins?: PluginInstance[];
  realTime?: any;
  qualityGate?: QualityGateConfig;
  allureService?: ResolvedAllureServiceConfig;
  hideLabels?: LabelMatcher[];
  categories?: CategoriesConfig;
  environments?: EnvironmentsConfig;
  globalAttachments?: string[];
  /**
   * Working directory used for resolving input patterns and local artifact paths.
   */
  cwd?: string;
  /**
   * Normalized results directory patterns from config (unset when empty / only empty-string entries).
   */
  resultsDir?: string[];
}
