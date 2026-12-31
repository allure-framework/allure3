import { randomUUID } from "node:crypto";

import { defaultChartsConfig } from "@allurereport/charts-api";
import type { TestResult } from "@allurereport/core-api";
import {
  createBaseUrlScript,
  createFontLinkTag,
  injectReportDataScript,
  reportDataScriptPlaceholder,
  stringifyForInlineScript,
  createScriptTag,
  createStylesLinkTag,
} from "@allurereport/core-api";
import { type AllureStore, type ReportOptions, type PluginContext, type ReportFiles } from "@allurereport/plugin-api";
import {
  createSingleFileScripts,
  copyReportStaticAssets,
  getReportStaticAsset,
  readReportStaticAssets,
  selectReportStaticFiles,
} from "@allurereport/plugin-api/static-assets";
import { generateCharts } from "@allurereport/web-commons";
import Handlebars from "handlebars";

import type { DashboardOptions, DashboardPluginOptions } from "./model.js";
import type { DashboardDataWriter, ReportFile } from "./writer.js";

const reportStaticArchive = new URL("../dist/static/report.tar", import.meta.url);

const template = `<!DOCTYPE html>
<html dir="ltr" lang="en">
<head>
    <meta charset="utf-8">
    <title> {{ reportName }} </title>
    <link rel="icon" href="favicon.ico">
    {{{ headTags }}}
    <script>
      window.allureReportOptions = {{{ reportOptions }}}
    </script>
</head>
<body>
    <div id="app"></div>
    ${createBaseUrlScript()}
    <script>
      window.allure = window.allure || {};
    </script>
    {{{ bodyTags }}}
    {{#if analyticsEnable}}
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-LNDJ3J7WT0"></script>
    <script>
        window.dataLayer = window.dataLayer || [];
        function gtag(){dataLayer.push(arguments);}
        gtag('js', new Date());
        gtag('config', 'G-LNDJ3J7WT0', {
          "report": "dashboard",
          "allureVersion": "{{ allureVersion }}",
          "reportUuid": "{{ reportUuid }}",
          "single_file": "{{singleFile}}"
        });
    </script>
    {{/if}}
    {{{ reportFilesScript }}}
</body>
</html>
`;

export const generateAllCharts = async (
  writer: DashboardDataWriter,
  store: AllureStore,
  options: DashboardPluginOptions,
  context: PluginContext,
  filter?: (testResult: TestResult) => boolean,
): Promise<void> => {
  const { layout = defaultChartsConfig } = options;

  const generatedChartsData = await generateCharts(
    layout,
    store,
    context.reportName,
    randomUUID,
    filter,
    context.categories,
  );

  // The frontend requests this widget even when the layout contains no charts.
  await writer.writeWidget("charts.json", generatedChartsData);
};

export const generateEnvirontmentsList = async (writer: DashboardDataWriter, store: AllureStore) => {
  const environments = await store.allEnvironmentIdentities();

  await writer.writeWidget("environments.json", environments);
};

export const generateStaticFiles = async (
  payload: DashboardOptions & {
    allureVersion: string;
    reportFiles: ReportFiles;
    reportDataFiles: ReportFile[];
    requiredAssetFeatures?: readonly string[];
    reportUuid: string;
    reportName: string;
    overviewHref?: string;
  },
) => {
  const {
    reportName = "Allure Report",
    reportLanguage = "en",
    logo = "",
    theme = "light",
    reportFiles,
    reportDataFiles,
    reportUuid,
    allureVersion,
    overviewHref,
  } = payload;
  const compile = Handlebars.compile(template);
  const staticAssets = await readReportStaticAssets(reportStaticArchive);
  const { manifest } = staticAssets;
  const selectedFiles = selectReportStaticFiles(staticAssets, payload.requiredAssetFeatures);
  const headTags: string[] = [];
  const bodyTags: string[] = [];

  if (!payload.singleFile) {
    for (const key in manifest) {
      const fileName = manifest[key];
      if (!selectedFiles.has(fileName)) continue;

      if (key.includes(".woff")) {
        headTags.push(createFontLinkTag(fileName));
      }

      if (key === "main.css") {
        headTags.push(createStylesLinkTag(fileName));
      }
      if (key === "main.js") {
        bodyTags.push(createScriptTag(fileName));
      }
    }

    await copyReportStaticAssets({ ...staticAssets, files: selectedFiles }, reportFiles);
  } else {
    const mainJs = manifest["main.js"];
    const mainCss = manifest["main.css"];

    if (mainCss) {
      const mainCssContent = getReportStaticAsset(staticAssets, mainCss);

      headTags.push(createStylesLinkTag(`data:text/css;base64,${mainCssContent.toString("base64")}`));
    }

    // Dashboard previously embedded uncompressed scripts. Keep that browser
    // compatibility while sharing the async chunk loader with Awesome.
    bodyTags.push(
      createSingleFileScripts(selectedFiles, mainJs, {
        compress: false,
      }),
    );
  }

  const reportOptions: ReportOptions = {
    reportName,
    logo,
    theme,
    reportLanguage,
    createdAt: Date.now(),
    reportUuid,
    allureVersion,
    overviewHref,
  };

  let index: Buffer;
  try {
    const html = compile({
      headTags: headTags.join("\n"),
      bodyTags: bodyTags.join("\n"),
      reportFilesScript: reportDataScriptPlaceholder,
      reportOptions: stringifyForInlineScript(reportOptions),
      analyticsEnable: true,
      allureVersion,
      reportUuid,
      reportName,
      singleFile: payload.singleFile,
    });

    index = injectReportDataScript(html, reportDataFiles);
  } catch (err) {
    if (payload.singleFile && err instanceof RangeError) {
      throw new Error("The report is too large to be generated in the single file mode!", { cause: err });
    }

    throw err;
  }

  await reportFiles.addFile("index.html", index);
};
