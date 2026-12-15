import type { ChartOptions } from "@allurereport/charts-api";
import type { CiDescriptor, EnvironmentsConfig, TestResult } from "@allurereport/core-api";
import type { IdeaLinksOptions, ReportRootTabId, StepTreeExpansion } from "@allurereport/plugin-api";

export type { IdeaLinksOptions };

export type AwesomeOptions = {
  reportName?: string;
  singleFile?: boolean;
  logo?: string;
  theme?: "light" | "dark" | "auto";
  reportLanguage?: string;
  groupBy?: string[];
  layout?: "base" | "split";
  environments?: Record<string, EnvironmentsConfig>;
  ci?: CiDescriptor;
  filter?: (testResult: TestResult) => boolean;
  charts?: ChartOptions[];
  timeline?: {
    minDuration?: number;
  };
  sections?: string[];
  defaultSection?: string;
  defaultTab?: ReportRootTabId;
  publish?: boolean;
  appendTitlePath?: boolean;
  stepTreeExpansion?: StepTreeExpansion;
  defaultSortBy?: string;
  /**
   * Adds an "Open in IDEA" link to every test that has a `testClass` label.
   * Uses the IntelliJ IDEA built-in server (`http://localhost:<port>/api/file`). Disabled by default.
   */
  ideaLinks?: boolean | IdeaLinksOptions;
};

export type AwesomePluginOptions = AwesomeOptions;
