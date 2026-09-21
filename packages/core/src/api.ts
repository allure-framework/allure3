import type {
  CategoriesConfig,
  DynamicEnvironmentResolver,
  EnvironmentsConfig,
  LabelMatcher,
  ResolvedAllureServiceConfig,
} from "@allurereport/core-api";
import type { Plugin, ReportFiles, Config, QualityGateConfig } from "@allurereport/plugin-api";
import type { ResultsReader } from "@allurereport/reader-api";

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
  port: Config["port"] | undefined;
  allowedEnvironments?: Config["allowedEnvironments"];
  dynamicEnvironments?: DynamicEnvironmentResolver;
  reportFiles: ReportFiles;
  sharedReportFiles?: ReportFiles;
  sharedAssetsFiles?: ReportFiles;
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
