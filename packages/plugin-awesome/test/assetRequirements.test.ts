import type {
  AttachmentTestStepResult,
  GlobalAttachmentLink,
  TestFixtureResult,
  TestResult,
  TestStepResult,
} from "@allurereport/core-api";
import type { AllureStore, PluginGlobals, ReportTestResult, TestResultRelatedData } from "@allurereport/plugin-api";
import { feature, story } from "allure-js-commons";
import { beforeEach, expect, it } from "vite-plus/test";

import { collectViewerAssetFeatures, viewerAssetSources } from "../src/assetRequirements.js";
import { generateTestResults } from "../src/generators.js";
import type { AwesomeDataWriter } from "../src/writer.js";

beforeEach(async () => {
  await feature("selective-single-file-assets");
  await story("attachment-requirements");
});
const attachment = (contentType: string): TestStepResult => ({
  type: "attachment",
  link: {
    id: "attachment",
    name: "attachment",
    ext: ".txt",
    originalFileName: "attachment.txt",
    used: true,
    missed: false,
    contentType,
  },
});
const empty = { setup: [], teardown: [], steps: [], history: [], attachments: [] } as unknown as ReportTestResult;
const globals: PluginGlobals = { errors: [], attachments: [] };
it("retains source viewers and nested/fixture/retry attachments", () => {
  const test = {
    ...empty,
    steps: [{ type: "step", name: "nested", status: "passed", parameters: [], steps: [attachment("text/markdown")] }],
    setup: [{ id: "setup", name: "setup", type: "before", status: "passed", steps: [attachment("text/html")] }],
    teardown: [{ id: "teardown", name: "teardown", type: "after", status: "passed", steps: [attachment("text/csv")] }],
    retries: [
      {
        ...empty,
        sourceMetadata: { readerId: "test", metadata: {} },
        steps: [attachment("application/vnd.allure.diagrams.mermaid")],
      },
    ],
  } satisfies ReportTestResult;
  expect(collectViewerAssetFeatures([test], [{ contentType: "application/vnd.allure.http+json" }], globals)).toEqual([
    "attachment-code",
    "attachment-html",
    "attachment-http",
    "attachment-markdown",
    "attachment-mermaid",
    "attachment-table",
  ]);
});
it("preserves image-diff previews from environment globals and omits download-only/ordinary images", () => {
  const link: GlobalAttachmentLink = {
    id: "global",
    ext: ".json",
    name: "global",
    contentType: "application/vnd.allure.image.diff",
    originalFileName: "global.json",
    used: true,
    missed: false,
  };
  expect(
    collectViewerAssetFeatures([empty], [{ contentType: "application/zip" }, { contentType: "image/png" }], {
      ...globals,
      attachmentsByEnv: { staging: [link] },
    }),
  ).toEqual(["attachment-image-diff"]);
  expect(collectViewerAssetFeatures([empty], [], globals)).toEqual([]);
});

const comparison = { expected: "old value", actual: "new value" };
it.each([
  ["test error", { error: comparison }],
  ["additional error", { errors: [comparison] }],
  [
    "nested step error",
    {
      steps: [
        {
          type: "step",
          steps: [{ type: "step", steps: [], error: comparison }],
        },
      ],
    },
  ],
  ["setup error", { setup: [{ steps: [], error: comparison }] }],
  ["teardown error", { teardown: [{ steps: [], error: comparison }] }],
  ["retry error", { retries: [{ steps: [], error: comparison }] }],
  ["historical error", { history: [{ error: comparison }] }],
])("retains comparison assets when only %s requires them", (_name, result) => {
  const test = { ...empty, ...result } as ReportTestResult;
  expect(collectViewerAssetFeatures([test], [], globals)).toEqual(["error-diff"]);
});

it.each([
  ["global error", { errors: [comparison], attachments: [] }],
  ["environment error", { errors: [], attachments: [], errorsByEnv: { prod: [comparison] } }],
])("retains comparison assets when only %s requires them", (_name, globals) => {
  expect(collectViewerAssetFeatures([empty], [], globals)).toEqual(["error-diff"]);
});

it("finds the same features in the store data as in the converted results it becomes", async () => {
  const fixture = (type: TestFixtureResult["type"], contentType: string): TestFixtureResult => ({
    id: `fixture-${type}`,
    testResultIds: ["tr-1"],
    type,
    name: type,
    status: "passed",
    steps: [attachment(contentType)],
    sourceMetadata: { readerId: "test", metadata: {} },
  });
  const testResult = {
    id: "tr-1",
    name: "test",
    status: "failed",
    labels: [],
    links: [],
    parameters: [],
    steps: [{ type: "step", name: "nested", status: "passed", parameters: [], steps: [attachment("text/markdown")] }],
    sourceMetadata: { readerId: "test", metadata: {} },
  } as unknown as TestResult;
  const retry = {
    ...testResult,
    id: "tr-0",
    steps: [attachment("application/vnd.allure.diagrams.mermaid")],
  } as unknown as TestResult;
  const related: TestResultRelatedData = {
    attachmentsByTrId: new Map([
      ["tr-1", [(attachment("application/vnd.allure.http+json") as AttachmentTestStepResult).link]],
    ]),
    fixturesByTrId: new Map([["tr-1", [fixture("before", "text/html"), fixture("after", "text/csv")]]]),
    historyByTrId: new Map([["tr-1", [{ id: "old", name: "test", status: "failed", url: "", error: comparison }]]]),
    resolutionIssuesByTrId: new Map(),
    retriesByTrId: new Map([["tr-1", [retry]]]),
  };
  const converted = await generateTestResults({} as AwesomeDataWriter, {} as AllureStore, [testResult], {
    pluginId: "awesome",
    related,
  });
  const fromStore = collectViewerAssetFeatures(viewerAssetSources([testResult], related), [], globals);

  // one feature from each part: nested step, setup, teardown, retry, test attachments and history
  expect(fromStore).toEqual([
    "attachment-code",
    "attachment-html",
    "attachment-http",
    "attachment-markdown",
    "attachment-mermaid",
    "attachment-table",
    "error-diff",
  ]);
  expect(collectViewerAssetFeatures(converted, [], globals)).toEqual(fromStore);
});
