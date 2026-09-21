import { defaultChartsConfig } from "@allurereport/charts-api";
import {
  type AllureStore,
  type Plugin,
  type PluginExpressionFields,
  type PluginContext,
  type PluginSummary,
  createPluginSummary,
} from "@allurereport/plugin-api";
import { collectChartAssetFeatures, validateChartsOptions } from "@allurereport/web-commons";

import { generateAllCharts, generateEnvirontmentsList, generateStaticFiles } from "./generators.js";
import type { DashboardPluginOptions } from "./model.js";
import { type DashboardDataWriter, InMemoryDashboardDataWriter, ReportFileDashboardDataWriter } from "./writer.js";

export class DashboardPlugin implements Plugin {
  static readonly configExpressions = {
    filter: "testFilter",
    reportName: "name",
    layout: { items: { title: "name" } },
  } as const satisfies PluginExpressionFields;

  // Updating runs retain all assets through done; only start resets this policy.
  #retainAllAssets = false;

  #writer: DashboardDataWriter | undefined;

  constructor(readonly options: DashboardPluginOptions = {}) {
    validateChartsOptions(options.layout ?? []);
  }

  #generateAfterStart = async (context: PluginContext, store: AllureStore) => {
    if (!this.#writer) {
      throw new Error("call start first");
    }

    await this.#generate(context, store);
  };

  #generate = async (context: PluginContext, store: AllureStore) => {
    await generateAllCharts(this.#writer!, store, this.options, context, this.options.filter);
    await generateEnvirontmentsList(this.#writer!, store);

    const reportDataFiles = this.options.singleFile ? (this.#writer! as InMemoryDashboardDataWriter).reportFiles() : [];

    await generateStaticFiles({
      ...this.options,
      allureVersion: context.allureVersion,
      reportFiles: context.reportFiles,
      sharedReportFiles: context.sharedReportFiles,
      reportDataFiles,
      requiredAssetFeatures: !this.#retainAllAssets
        ? collectChartAssetFeatures(this.options.layout ?? defaultChartsConfig)
        : undefined,
      reportUuid: context.reportUuid,
      reportName: context.reportName,
      overviewHref: context.overviewHref,
    });
  };

  start = async (context: PluginContext): Promise<void> => {
    this.#retainAllAssets = context.realTime === true;
    if (this.options.singleFile) {
      this.#writer = new InMemoryDashboardDataWriter();
    } else {
      this.#writer = new ReportFileDashboardDataWriter(context.reportFiles);
    }
  };

  update = async (context: PluginContext, store: AllureStore) => {
    this.#retainAllAssets = true;
    await this.#generateAfterStart(context, store);
  };

  done = async (context: PluginContext, store: AllureStore) => {
    await this.#generateAfterStart(context, store);
  };

  async info(context: PluginContext, store: AllureStore): Promise<PluginSummary> {
    return createPluginSummary({
      name: this.options.reportName || context.reportName,
      plugin: "Dashboard",
      meta: {
        reportId: context.reportUuid,
        singleFile: this.options.singleFile ?? false,
      },
      filter: this.options.filter,
      history: context.history,
      ci: context.ci,
      store,
    });
  }
}
