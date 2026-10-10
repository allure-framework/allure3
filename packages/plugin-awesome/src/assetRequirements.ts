import type { TestError, TestResult, TestStepResult } from "@allurereport/core-api";
import type { PluginGlobals, TestResultRelatedData } from "@allurereport/plugin-api";
import { attachmentAssetFeatures, attachmentType, hasErrorDiff } from "@allurereport/web-commons";

type ViewerAssetBody = { error?: TestError; errors?: TestError[]; steps?: readonly TestStepResult[] };

/**
 * The parts of an emitted test result that decide which viewer assets the report needs: errors, attachments, and
 * the steps, fixtures, retries and history items that hold more of them. A converted test result provides them.
 */
export type ViewerAssetSource = ViewerAssetBody & {
  attachments?: readonly { link: { contentType?: string } }[];
  setup: readonly ViewerAssetBody[];
  teardown: readonly ViewerAssetBody[];
  retries?: readonly ViewerAssetBody[];
  history: readonly { error?: TestError }[];
};

/**
 * The same parts read from the store data the converted test results are built from.
 *
 * Converting a result keeps its errors and attachment links as they are, so these sources yield the same features.
 * The converted results compute their steps, fixtures and history when read, so scanning them would convert every
 * one of those a second time.
 */
export const viewerAssetSources = (
  testResults: readonly TestResult[],
  related: Pick<TestResultRelatedData, "attachmentsByTrId" | "fixturesByTrId" | "historyByTrId" | "retriesByTrId">,
): ViewerAssetSource[] =>
  testResults.map((tr) => {
    const fixtures = related.fixturesByTrId.get(tr.id) ?? [];

    return {
      error: tr.error,
      errors: tr.errors,
      steps: tr.steps,
      attachments: (related.attachmentsByTrId.get(tr.id) ?? []).map((link) => ({ link })),
      setup: fixtures.filter(({ type }) => type === "before"),
      teardown: fixtures.filter(({ type }) => type === "after"),
      retries: related.retriesByTrId.get(tr.id) ?? [],
      history: related.historyByTrId.get(tr.id) ?? [],
    };
  });

export const collectViewerAssetFeatures = (
  tests: readonly ViewerAssetSource[],
  attachments: readonly { contentType?: string }[],
  globals: PluginGlobals,
): string[] => {
  const features = new Set<string>();
  const collectAttachment = (link: { contentType?: string }) => {
    const type = attachmentType(link.contentType);
    if (type) for (const feature of attachmentAssetFeatures[type]) features.add(feature);
  };
  const collectError = (value?: TestError) => {
    if (hasErrorDiff(value)) features.add("error-diff");
  };
  const collectBody = (value: ViewerAssetBody) => {
    collectError(value.error);
    value.errors?.forEach(collectError);
    const steps = [...(value.steps ?? [])];
    while (steps.length) {
      const step = steps.pop()!;
      if (step.type === "attachment") collectAttachment(step.link);
      else {
        collectError(step.error);
        steps.push(...step.steps);
      }
    }
  };
  // Inspect emitted results, including fixtures, retries and embedded historical errors.
  for (const test of tests) {
    collectBody(test);
    test.attachments?.forEach((item) => collectAttachment(item.link));
    test.setup.forEach(collectBody);
    test.teardown.forEach(collectBody);
    test.retries?.forEach(collectBody);
    test.history.forEach((item) => collectError(item.error));
  }
  // The complete attachment inventory conservatively covers links outside the filtered test tree.
  attachments.forEach(collectAttachment);
  globals.attachments.forEach(collectAttachment);
  Object.values(globals.attachmentsByEnv ?? {})
    .flat()
    .forEach(collectAttachment);
  globals.errors.forEach(collectError);
  Object.values(globals.errorsByEnv ?? {})
    .flat()
    .forEach(collectError);
  return [...features].sort();
};
