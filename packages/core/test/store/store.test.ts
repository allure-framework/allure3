/* eslint-disable max-lines */
import {
  type AllureHistory,
  type AllureQualityGateResult,
  type TestResult,
  type AttachmentLinkLinked,
  ExpressionError,
  calculateEnvironmentHash,
  calculateParametersHash,
  calculateRetryHash,
  type HistoryDataPoint,
  type HistoryTestResult,
  fallbackTestCaseIdLabelName,
  getRealEnvsCount,
} from "@allurereport/core-api";
import { type AllureStoreDump, md5 } from "@allurereport/plugin-api";
import type { RawFixtureResult, RawGlobals, RawTestAttachment, RawTestResult } from "@allurereport/reader-api";
import { BufferResultFile } from "@allurereport/reader-api";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DefaultAllureStore, mapToObject, updateMapWithRecord } from "../../src/store/store.js";
import { createDynamicEnvironmentResolver } from "../../src/utils/environment.js";
import { RealtimeChannel } from "../../src/utils/realtimeChannel.js";

class AllureTestHistory implements AllureHistory {
  readonly appended: HistoryDataPoint[] = [];

  constructor(readonly history: HistoryDataPoint[]) {}

  async readHistory(): Promise<HistoryDataPoint[]> {
    return this.history;
  }

  async appendHistory(history: HistoryDataPoint): Promise<void> {
    this.appended.push(history);
  }
}

const readerId = "store.test.ts";
const qualityGateResult = (
  status: AllureQualityGateResult["status"],
  key: string,
  details: NonNullable<AllureQualityGateResult["details"]>,
  environment?: string,
): AllureQualityGateResult => ({
  status,
  key,
  source: { type: "rule" },
  details,
  ...(environment ? { environment } : {}),
});

beforeEach(async () => {
  await epic("coverage");
  await feature("report-engine");
  await story("store");
  await label("coverage", "report-engine");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("test results", () => {
  it("preserves index arrays, ingest order, empty attachment entries, and restored shared test cases", async () => {
    const store = new DefaultAllureStore();
    await store.visitTestResult({ uuid: "first", name: "first", testId: "shared", start: 1 }, { readerId });
    const [first] = await store.allTestResults({ includeRetries: true });
    const indexed = store.indexTestResultByTestCase.get(first.testCase!.id);
    await store.visitTestResult({ uuid: "second", name: "second", testId: "shared", start: 2 }, { readerId });
    const results = await store.allTestResults({ includeRetries: true });
    expect(store.indexTestResultByTestCase.get(first.testCase!.id)).toBe(indexed);
    expect(indexed?.map(({ name }) => name)).toEqual(["first", "second"]);
    expect(store.indexTestResultByRetryHash.get(first.retryHash!)?.map(({ name }) => name)).toEqual([
      "first",
      "second",
    ]);
    expect(results[0].testCase).toBe(results[1].testCase);
    const dump = store.dumpState();
    expect(dump.indexAttachmentByTestResult).toEqual(Object.fromEntries(results.map(({ id }) => [id, []])));
    const restored = new DefaultAllureStore();
    await restored.restoreState(JSON.parse(JSON.stringify(dump)));
    const restoredResults = await restored.allTestResults({ includeRetries: true });
    expect(restoredResults[0].testCase).toBe(restoredResults[1].testCase);
    expect(restored.dumpState().indexTestResultByTestCase).toEqual(dump.indexTestResultByTestCase);
    expect(restored.dumpState().indexTestResultByRetryHash).toEqual(dump.indexTestResultByRetryHash);
    await expect(restored.attachmentsByTrId(first.id)).resolves.toEqual([]);
  });

  it("should return all test results", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
    };
    const tr2: RawTestResult = {
      name: "test result 2",
    };
    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults();

    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
        }),
        expect.objectContaining({
          name: "test result 2",
        }),
      ]),
    );
  });

  it("should return all test results except retries", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "foo",
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      fullName: "foo",
    };
    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults({ includeRetries: false });

    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 2",
        }),
      ]),
    );
  });

  it("orders retries without start by ingest order (last visit is latest)", async () => {
    const store = new DefaultAllureStore();
    await store.visitTestResult({ name: "a", fullName: "fn" }, { readerId });
    await store.visitTestResult({ name: "b", fullName: "fn" }, { readerId });

    const all = await store.allTestResults({ includeRetries: true });
    const a = all.find((t) => t.name === "a");
    const b = all.find((t) => t.name === "b");

    const dump = store.dumpState();

    expect(dump.testResultIdsIngestOrder.indexOf(a!.id)).toBeLessThan(dump.testResultIdsIngestOrder.indexOf(b!.id));
    expect(b?.isRetry).toBe(false);
    expect(a?.isRetry).toBe(true);
  });

  it("restores ingest order and continues next index after restore", async () => {
    const source = new DefaultAllureStore();
    await source.visitTestResult({ name: "a", fullName: "fn" }, { readerId });
    await source.visitTestResult({ name: "b", fullName: "fn" }, { readerId });

    const dump = source.dumpState();
    const target = new DefaultAllureStore();

    await target.restoreState(dump);

    await target.visitTestResult({ name: "c", fullName: "fn" }, { readerId });

    const restoredDump = target.dumpState();
    const c = (await target.allTestResults({ includeRetries: true })).find((t) => t.name === "c");

    expect(restoredDump.testResultIdsIngestOrder).toHaveLength(3);
    expect(restoredDump.testResultIdsIngestOrder.indexOf(c!.id)).toBe(2);
    expect(c?.isRetry).toBe(false);
  });

  it("replaces ingest order on restore instead of merging with existing order", async () => {
    const source = new DefaultAllureStore();
    await source.visitTestResult({ name: "first", fullName: "fn" }, { readerId });
    await source.visitTestResult({ name: "second", fullName: "fn" }, { readerId });

    const dump = source.dumpState();
    const [first, second] = (await source.allTestResults({ includeRetries: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    dump.testResultIdsIngestOrder = [second.id, first.id];

    const target = new DefaultAllureStore();

    await target.restoreState(dump);

    const restored = await target.allTestResults({ includeRetries: true });
    const restoredFirst = restored.find((tr) => tr.id === first.id);
    const restoredSecond = restored.find((tr) => tr.id === second.id);

    expect(restoredFirst?.isRetry).toBe(false);
    expect(restoredSecond?.isRetry).toBe(true);
  });

  it("should return all test results include retries", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "foo",
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      fullName: "foo",
    };
    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults({ includeRetries: true });

    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
        }),
        expect.objectContaining({
          name: "test result 2",
        }),
      ]),
    );
  });

  it("should add test results", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr1-source2.xml",
              contentType: "application/xml",
            },
          ],
        },
      ],
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr2-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr2-source2.json",
              contentType: "application/json",
            },
          ],
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults();

    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
        }),
        expect.objectContaining({
          name: "test result 2",
        }),
      ]),
    );
  });

  it("should calculate canonical hashes for test results", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      testId: "some",
    };
    await store.visitTestResult(tr1, { readerId });

    const [tr] = await store.allTestResults();
    expect(tr).toMatchObject({
      testCaseHash: md5("some"),
      parametersHash: md5(""),
      retryHash: `${md5("some")}.${md5("")}`,
    });
    expect(tr).not.toHaveProperty("historyId");
  });

  it("should accept known failed results when no resolution rule matches", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "known failed", status: "failed", known: true }, { readerId });

    const [tr] = await store.allTestResults();
    const blockingFailed = await store.blockingFailedTestResults();

    expect(tr).toMatchObject({
      known: true,
      muted: false,
      resolution: "accepted",
      resolutionComment: "Accepted from result (known)",
    });
    expect(blockingFailed).toEqual([]);
  });

  it("should mute muted failed results when no resolution rule matches", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "muted failed", status: "failed", muted: true }, { readerId });

    const [tr] = await store.allTestResults();
    const blockingFailed = await store.blockingFailedTestResults();

    expect(tr).toMatchObject({
      muted: true,
      resolution: "muted",
      resolutionComment: "Muted from result",
    });
    expect(blockingFailed).toEqual([]);
  });

  it("should let result muted beat result known", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "muted and known", status: "failed", muted: true, known: true }, { readerId });

    const [tr] = await store.allTestResults();

    expect(tr).toMatchObject({
      muted: true,
      known: true,
      resolution: "muted",
      resolutionComment: "Muted from result",
    });
  });

  it("should accept known broken results when no resolution rule matches", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "known broken", status: "broken", known: true }, { readerId });

    const [tr] = await store.allTestResults();

    expect(tr).toMatchObject({
      known: true,
      resolution: "accepted",
      resolutionComment: "Accepted from result (known)",
    });
  });

  it("should not accept known passed results", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "known passed", status: "passed", known: true }, { readerId });

    const [tr] = await store.allTestResults();

    expect(tr.known).toBe(true);
    expect(tr.resolution).toBeUndefined();
    expect(tr.resolutionComment).toBeUndefined();
  });

  it("should let known beat matching muted resolution rule", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "would mute if not known",
            testCaseId: [md5("tc-known")],
          },
        ],
      },
    });

    await store.visitTestResult(
      { name: "known failed", status: "failed", known: true, testId: "tc-known" },
      { readerId },
    );

    const [tr] = await store.allTestResults();
    const blockingFailed = await store.blockingFailedTestResults();

    expect(tr).toMatchObject({
      known: true,
      resolution: "accepted",
      resolutionComment: "Accepted from result (known)",
    });
    expect(blockingFailed).toEqual([]);
  });

  it("should let result muted beat matching accepted resolution rule", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "accepted",
            comment: "would accept if not muted",
            testCaseId: [md5("tc-muted")],
          },
        ],
      },
    });

    await store.visitTestResult(
      { name: "muted failed", status: "failed", muted: true, testId: "tc-muted" },
      { readerId },
    );

    const [tr] = await store.allTestResults();
    const blockingFailed = await store.blockingFailedTestResults();

    expect(tr).toMatchObject({
      muted: true,
      resolution: "muted",
      resolutionComment: "Muted from result",
    });
    expect(blockingFailed).toEqual([]);
  });

  it("should let matching issue rule beat result muted", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-1", type: "jira" },
            testCaseId: [md5("tc-muted")],
          },
        ],
      },
    });

    await store.visitTestResult(
      { name: "muted failed", status: "failed", muted: true, testId: "tc-muted" },
      { readerId },
    );

    const [tr] = await store.allTestResults();

    expect(tr).toMatchObject({
      muted: true,
      resolution: "issue",
    });
    await expect(store.resolutionIssueByTestResultId(tr.id)).resolves.toEqual({
      id: "SHOP-1",
      type: "jira",
      link: {
        name: "Jira SHOP-1",
        url: "https://example.org/SHOP-1",
        type: "jira",
      },
    });
  });

  it("should let matching issue rule beat result known", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-2", type: "jira" },
            testCaseId: [md5("tc-known")],
          },
        ],
      },
    });

    await store.visitTestResult(
      { name: "known failed", status: "failed", known: true, testId: "tc-known" },
      { readerId },
    );

    const [tr] = await store.allTestResults();

    expect(tr).toMatchObject({
      known: true,
      resolution: "issue",
    });
    await expect(store.resolutionIssueByTestResultId(tr.id)).resolves.toEqual({
      id: "SHOP-2",
      type: "jira",
      link: {
        name: "Jira SHOP-2",
        url: "https://example.org/SHOP-2",
        type: "jira",
      },
    });
  });

  it("should keep known accepted after dump restore even with matching muted rule", async () => {
    const source = new DefaultAllureStore();

    await source.visitTestResult(
      { name: "known failed", status: "failed", known: true, testId: "tc-known" },
      { readerId },
    );

    const dump = source.dumpState();
    const target = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "rule would mute",
            testCaseId: [md5("tc-known")],
          },
        ],
      },
    });

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();
    const blockingFailed = await target.blockingFailedTestResults();

    expect(tr).toMatchObject({
      known: true,
      resolution: "accepted",
      resolutionComment: "Accepted from result (known)",
    });
    expect(blockingFailed).toEqual([]);
  });

  it("should clear dumped resolution when restore rules no longer match", async () => {
    const source = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "noise",
            testCaseId: [md5("tc-stale")],
          },
        ],
      },
    });

    await source.visitTestResult({ name: "stale muted", status: "failed", testId: "tc-stale" }, { readerId });

    const dump = source.dumpState();
    const target = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "other test only",
            testCaseId: [md5("tc-other")],
          },
        ],
      },
    });

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();
    const blockingFailed = await target.blockingFailedTestResults();

    expect(tr.resolution).toBeUndefined();
    expect(tr.resolutionComment).toBeUndefined();
    expect(blockingFailed).toEqual([tr]);
  });

  it("should clear stale issue associations when no current rule matches", async () => {
    const source = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-KEEP", type: "jira" },
            comment: "tracked forever",
            testCaseId: [md5("tc-issue-keep")],
          },
        ],
      },
    });

    await source.visitTestResult({ name: "issue failed", status: "failed", testId: "tc-issue-keep" }, { readerId });

    const dump = source.dumpState();
    const target = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "other test only",
            testCaseId: [md5("tc-other")],
          },
        ],
      },
    });

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();

    expect(tr.resolution).toBeUndefined();
    expect(tr.resolutionComment).toBeUndefined();
    await expect(target.resolutionIssueByTestResultId(tr.id)).resolves.toBeUndefined();
  });

  it("should overwrite dumped resolution when restore rules match a new resolution", async () => {
    const source = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "noise",
            testCaseId: [md5("tc-overwrite")],
          },
        ],
      },
    });

    await source.visitTestResult({ name: "will overwrite", status: "failed", testId: "tc-overwrite" }, { readerId });

    const dump = source.dumpState();
    const target = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-9", type: "jira" },
            comment: "tracked",
            testCaseId: [md5("tc-overwrite")],
          },
        ],
      },
    });

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();

    expect(tr).toMatchObject({
      resolution: "issue",
      resolutionComment: "tracked",
    });
    await expect(target.resolutionIssueByTestResultId(tr.id)).resolves.toEqual({
      id: "SHOP-9",
      type: "jira",
      comment: "tracked",
      link: {
        name: "Jira SHOP-9",
        url: "https://example.org/SHOP-9",
        type: "jira",
      },
    });
  });

  it("should classify result muted on restore without resolutionsConfig", async () => {
    const source = new DefaultAllureStore();

    await source.visitTestResult({ name: "muted failed", status: "failed", muted: true }, { readerId });

    const dump = source.dumpState();
    const [dumpedId, dumpedTr] = Object.entries(dump.testResults)[0]!;

    dump.testResults[dumpedId] = {
      ...dumpedTr,
      resolution: undefined,
      resolutionComment: undefined,
    };

    const target = new DefaultAllureStore();

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();

    expect(tr).toMatchObject({
      muted: true,
      resolution: "muted",
      resolutionComment: "Muted from result",
    });
  });

  it("should overwrite issue with result muted on restore and clear association", async () => {
    const source = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-MUTE", type: "jira" },
            comment: "tracked",
            testCaseId: [md5("tc-issue-mute")],
          },
        ],
      },
    });

    await source.visitTestResult({ name: "issue failed", status: "failed", testId: "tc-issue-mute" }, { readerId });

    const dump = source.dumpState();
    const [dumpedId, dumpedTr] = Object.entries(dump.testResults)[0]!;

    dump.testResults[dumpedId] = {
      ...dumpedTr,
      muted: true,
      known: false,
    };

    const target = new DefaultAllureStore();

    await target.restoreState(dump);

    const [tr] = await target.allTestResults();

    expect(tr).toMatchObject({
      muted: true,
      resolution: "muted",
      resolutionComment: "Muted from result",
    });
    await expect(target.resolutionIssueByTestResultId(tr.id)).resolves.toBeUndefined();
  });

  it("should classify failures by resolution rules and leave passed tests unclassified", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { nameTemplate: "Jira %s", urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "accepted",
            comment: "Accepted risk",
            testCaseId: [md5("tc-1"), md5("tc-2"), md5("tc-3")],
          },
          {
            resolution: "muted",
            comment: "noise",
            testCaseId: [md5("tc-1"), md5("tc-2")],
          },
          {
            resolution: "issue",
            issue: { id: "SHOP-1", type: "jira" },
            comment: "Tracked defect",
            testCaseId: [md5("tc-1")],
            messageRegexp: "tracked defect",
          },
        ],
      },
    });

    await store.visitTestResult(
      {
        name: "issue by rule",
        status: "failed",
        testId: "tc-1",
        message: "tracked defect reproduced",
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "muted by rule",
        status: "broken",
        testId: "tc-2",
      },
      { readerId },
    );
    await store.visitTestResult({ name: "passed", status: "passed", testId: "tc-2" }, { readerId });
    await store.visitTestResult({ name: "accepted by rule", status: "failed", testId: "tc-3" }, { readerId });

    const testResults = await store.allTestResults({ includeRetries: true });
    const resolutionIssues = await store.allResolutionIssues();
    const blockingFailed = await store.blockingFailedTestResults();
    const issueResult = testResults.find((tr) => tr.name === "issue by rule")!;

    expect(issueResult.resolution).toBe("issue");
    expect(issueResult.resolutionComment).toBe("Tracked defect");
    expect(issueResult.links).toEqual([]);
    expect(testResults.find((tr) => tr.name === "muted by rule")).toMatchObject({
      resolution: "muted",
      resolutionComment: "noise",
    });
    expect(testResults.find((tr) => tr.name === "accepted by rule")).toMatchObject({
      resolution: "accepted",
      resolutionComment: "Accepted risk",
    });
    expect(testResults.find((tr) => tr.name === "passed")?.resolution).toBeUndefined();
    expect(blockingFailed).toEqual([issueResult]);
    expect(resolutionIssues).toEqual([
      {
        id: "SHOP-1",
        type: "jira",
        comment: "Tracked defect",
        link: {
          name: "Jira SHOP-1",
          url: "https://example.org/SHOP-1",
          type: "jira",
        },
      },
    ]);
    await expect(store.resolutionIssueByTestResultId(issueResult.id)).resolves.toEqual(resolutionIssues[0]);
    await expect(store.testResultsByResolutionIssueId("SHOP-1")).resolves.toEqual([issueResult]);
  });

  it("should block outdated muted failures and keep active or permanent muted failures ignored", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        rules: [
          {
            resolution: "muted",
            comment: "Temporary mute",
            expiresAt: "2999-01-01T00:00:00Z",
            testCaseId: [md5("tc-active-muted")],
          },
          {
            resolution: "muted",
            comment: "Expired mute",
            expiresAt: "2000-01-01T00:00:00Z",
            testCaseId: [md5("tc-outdated-muted")],
          },
          {
            resolution: "muted",
            comment: "Permanent mute",
            testCaseId: [md5("tc-permanent-muted")],
          },
          {
            resolution: "muted",
            comment: "Malformed mute",
            expiresAt: "",
            testCaseId: [md5("tc-malformed-muted")],
          },
        ],
      },
    });

    await store.visitTestResult({ name: "active muted", status: "failed", testId: "tc-active-muted" }, { readerId });
    await store.visitTestResult(
      { name: "outdated muted", status: "broken", testId: "tc-outdated-muted" },
      { readerId },
    );
    await store.visitTestResult(
      { name: "permanent muted", status: "failed", testId: "tc-permanent-muted" },
      { readerId },
    );
    await store.visitTestResult(
      { name: "malformed muted", status: "failed", testId: "tc-malformed-muted" },
      { readerId },
    );

    const testResults = await store.allTestResults();
    const active = testResults.find(({ name }) => name === "active muted");
    const outdated = testResults.find(({ name }) => name === "outdated muted");
    const permanent = testResults.find(({ name }) => name === "permanent muted");
    const malformed = testResults.find(({ name }) => name === "malformed muted");

    expect(active).toMatchObject({
      resolution: "muted",
      resolutionComment: "Temporary mute",
      resolutionExpiresAt: "2999-01-01T00:00:00Z",
    });
    expect(outdated).toMatchObject({
      resolution: "muted",
      resolutionComment: "Expired mute",
      resolutionExpiresAt: "2000-01-01T00:00:00Z",
    });
    expect(permanent).toMatchObject({
      resolution: "muted",
      resolutionComment: "Permanent mute",
    });
    expect(permanent).not.toHaveProperty("resolutionExpiresAt");
    expect(malformed).toMatchObject({
      resolution: "muted",
      resolutionComment: "Malformed mute",
      resolutionExpiresAt: "",
    });
    await expect(store.blockingFailedTestResults()).resolves.toEqual([outdated, malformed]);
  });

  it("should recompute muted expirations when restoring state", async () => {
    const resolutionsConfig = (expiresAt?: string) => ({
      rules: [
        {
          resolution: "muted" as const,
          comment: "Temporary mute",
          testCaseId: [md5("tc-restored-muted")],
          ...(expiresAt === undefined ? {} : { expiresAt }),
        },
      ],
    });
    const source = new DefaultAllureStore({
      resolutionsConfig: resolutionsConfig("2999-01-01T00:00:00Z"),
    });

    await source.visitTestResult(
      { name: "restored muted", status: "failed", testId: "tc-restored-muted" },
      { readerId },
    );

    const dump = source.dumpState();
    const restoreWith = async (expiresAt: string | undefined, configured = true) => {
      const target = new DefaultAllureStore(
        configured ? { resolutionsConfig: resolutionsConfig(expiresAt) } : undefined,
      );

      await target.restoreState(structuredClone(dump));

      return { target, testResult: (await target.allTestResults())[0]! };
    };
    const active = await restoreWith("2999-01-01T00:00:00Z");
    const outdated = await restoreWith("2000-01-01T00:00:00Z");
    const permanent = await restoreWith(undefined);
    const unconfigured = await restoreWith(undefined, false);

    expect(active.testResult.resolutionExpiresAt).toBe("2999-01-01T00:00:00Z");
    await expect(active.target.blockingFailedTestResults()).resolves.toEqual([]);
    expect(outdated.testResult.resolutionExpiresAt).toBe("2000-01-01T00:00:00Z");
    await expect(outdated.target.blockingFailedTestResults()).resolves.toEqual([outdated.testResult]);
    expect(permanent.testResult.resolution).toBe("muted");
    expect(permanent.testResult).not.toHaveProperty("resolutionExpiresAt");
    await expect(permanent.target.blockingFailedTestResults()).resolves.toEqual([]);
    expect(unconfigured.testResult.resolution).toBeUndefined();
    expect(unconfigured.testResult).not.toHaveProperty("resolutionExpiresAt");
    await expect(unconfigured.target.blockingFailedTestResults()).resolves.toEqual([unconfigured.testResult]);
  });

  it("should ignore stale resolution issue associations from the dump index", async () => {
    const resolutionsConfig = {
      links: { jira: { urlTemplate: "https://example.org/%s" } },
      rules: [
        {
          resolution: "issue" as const,
          issue: { id: "SHOP-1", type: "jira" },
          testCaseId: [md5("tc-1")],
        },
      ],
    };
    const source = new DefaultAllureStore({ resolutionsConfig });
    await source.visitTestResult({ name: "failed", status: "failed", testId: "tc-1" }, { readerId });
    const dump = source.dumpState();
    const target = new DefaultAllureStore();

    expect(dump.indexTestResultByResolutionIssue).toEqual({ "SHOP-1": [expect.any(String)] });

    await target.restoreState(dump);
    const [restored] = await target.allTestResults();

    expect(restored.resolution).toBeUndefined();
    expect(restored.resolutionComment).toBeUndefined();
    await expect(target.resolutionIssueByTestResultId(restored.id)).resolves.toBeUndefined();
    await expect(target.testResultsByResolutionIssueId("SHOP-1")).resolves.toEqual([]);
  });

  it("should include resolution counters in test statistics", async () => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { urlTemplate: "https://example.org/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-1", type: "jira" },
            testCaseId: [md5("tc-issue")],
          },
          {
            resolution: "muted",
            comment: "muted failure",
            testCaseId: [md5("tc-muted")],
          },
          {
            resolution: "accepted",
            comment: "accepted failure",
            testCaseId: [md5("tc-accepted")],
          },
        ],
      },
    });

    await store.visitTestResult(
      { name: "issue latest", status: "failed", testId: "tc-issue", start: 1000 },
      { readerId },
    );
    await store.visitTestResult({ name: "issue retry", status: "failed", testId: "tc-issue", start: 0 }, { readerId });
    await store.visitTestResult({ name: "muted", status: "broken", testId: "tc-muted" }, { readerId });
    await store.visitTestResult({ name: "accepted", status: "failed", testId: "tc-accepted" }, { readerId });
    await store.visitTestResult({ name: "passed", status: "passed", testId: "tc-passed" }, { readerId });

    await expect(store.testsStatistic()).resolves.toMatchObject({
      total: 4,
      failed: 2,
      broken: 1,
      passed: 1,
      resolutions: {
        issues: 1,
        muted: 1,
        accepted: 1,
      },
    });
    await expect(store.testsStatistic((tr) => tr.status === "failed")).resolves.toMatchObject({
      total: 2,
      failed: 2,
      resolutions: {
        issues: 1,
        accepted: 1,
      },
    });
  });

  it.each(["issue", "muted", "accepted"] as const)(
    "should reclassify restored results as %s using canonical retry hashes",
    async (resolution) => {
      const source = new DefaultAllureStore({
        resolutionsConfig: {
          rules: [{ resolution: "issue", issue: { id: "OLD-1", type: "jira" }, messageRegexp: "defect" }],
        },
      });

      for (const [testId, status] of [
        ["stale", "failed"],
        ["current", "broken"],
        ["passed", "passed"],
      ] as const) {
        await source.visitTestResult({ name: testId, testId, status, message: "defect" }, { readerId });
      }

      const dump = source.dumpState();

      for (const result of Object.values(dump.testResults)) {
        result.retryHash = "stale-retry-hash";
        result.testCase!.id = "stale-test-case-id";
      }

      const currentRetryHash = `${md5("current")}.${md5("")}`;
      const retryHash = [currentRetryHash, `${md5("passed")}.${md5("")}`];
      const target = new DefaultAllureStore({
        resolutionsConfig: {
          rules: [
            resolution === "issue"
              ? { resolution, issue: { id: "NEW-1", type: "jira" }, retryHash }
              : { resolution, comment: "Current decision", retryHash },
          ],
        },
      });

      await target.restoreState(dump);

      const results = await target.allTestResults();
      const current = results.find(({ name }) => name === "current")!;

      expect(current).toMatchObject({ resolution, retryHash: currentRetryHash, testCase: { id: md5("current") } });
      expect(results.find(({ name }) => name === "stale")?.resolution).toBeUndefined();
      expect(results.find(({ name }) => name === "passed")?.resolution).toBeUndefined();
      expect(target.dumpState().indexTestResultByRetryHash[currentRetryHash]).toEqual([current.id]);
      await expect(target.testResultsByResolutionIssueId("OLD-1")).resolves.toEqual([]);
      await expect(target.resolutionIssueByTestResultId(current.id)).resolves.toEqual(
        resolution === "issue" ? { id: "NEW-1", type: "jira" } : undefined,
      );
      expect((await target.blockingFailedTestResults()).map(({ name }) => name).sort()).toEqual(
        resolution === "issue" ? ["current", "stale"] : ["stale"],
      );
    },
  );

  it("should mark retries as isRetry", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "sample test",
      start: 1000,
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      fullName: "sample test",
      start: 0,
    };

    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults();

    expect(testResults).toHaveLength(1);
    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
          isRetry: false,
        }),
      ]),
    );
  });

  it("should count retried tests whose significant status changed independently from all retried tests", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "changed", status: "failed", testId: "tc-changed", start: 100 }, { readerId });
    await store.visitTestResult({ name: "changed", status: "passed", testId: "tc-changed", start: 200 }, { readerId });
    await store.visitTestResult(
      { name: "unchanged", status: "failed", testId: "tc-unchanged", start: 100 },
      { readerId },
    );
    await store.visitTestResult(
      { name: "unchanged", status: "failed", testId: "tc-unchanged", start: 200 },
      { readerId },
    );
    await store.visitTestResult({ name: "ignored", status: "skipped", testId: "tc-ignored", start: 100 }, { readerId });
    await store.visitTestResult({ name: "ignored", status: "passed", testId: "tc-ignored", start: 200 }, { readerId });

    await expect(store.testsStatistic()).resolves.toMatchObject({
      total: 3,
      retries: 3,
      retriesStatusChange: 1,
      passed: 2,
      failed: 1,
    });
    await expect(store.testsStatistic((tr) => tr.status === "passed")).resolves.toMatchObject({
      total: 2,
      retries: 2,
      retriesStatusChange: 1,
      passed: 2,
    });
  });

  it("should not group class-level fixture failures with AS_ID placeholder as retries", async () => {
    const store = new DefaultAllureStore();
    const testA: RawTestResult = {
      uuid: "test-a-result",
      name: "TestA",
      fullName: "org.example.TestA",
      testId: "[engine:junit-jupiter]/[class:org.example.TestA]",
      historyId: "test-a-history",
      status: "broken",
      message: "setup failed in TestA",
      labels: [
        { name: "junit.platform.uniqueid", value: "[engine:junit-jupiter]/[class:org.example.TestA]" },
        { name: "suite", value: "org.example.TestA" },
        { name: "AS_ID", value: "-1" },
      ],
    };
    const testB: RawTestResult = {
      uuid: "test-b-result",
      name: "TestB",
      fullName: "org.example.TestB",
      testId: "[engine:junit-jupiter]/[class:org.example.TestB]",
      historyId: "test-b-history",
      status: "broken",
      message: "setup failed in TestB",
      labels: [
        { name: "junit.platform.uniqueid", value: "[engine:junit-jupiter]/[class:org.example.TestB]" },
        { name: "suite", value: "org.example.TestB" },
        { name: "AS_ID", value: "-1" },
      ],
    };

    await store.visitTestResult(testA, { readerId });
    await store.visitTestResult(testB, { readerId });

    const testResults = await store.allTestResults();
    const statistic = await store.testsStatistic();

    expect(testResults.map(({ name }) => name).sort()).toEqual(["TestA", "TestB"]);
    expect(testResults.every(({ isRetry }) => !isRetry)).toBe(true);
    expect(statistic).toMatchObject({
      total: 2,
      broken: 2,
    });
    expect(statistic.retries).toBeUndefined();
  });

  it("should not mark latest environment test result as retry", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "sample test",
      labels: [],
    };
    const tr2: RawTestResult = {
      name: "test result 1",
      fullName: "sample test",
      labels: [{ name: "env", value: "foo" }],
    };

    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults();

    expect(testResults).toHaveLength(2);
    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
          isRetry: false,
          environment: "default",
        }),
        expect.objectContaining({
          name: "test result 1",
          isRetry: false,
          environment: "foo",
        }),
      ]),
    );
  });

  it("should mark retries as isRetry for test result with different environments", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "sample test",
      labels: [],
      start: 1000,
    };
    const tr2: RawTestResult = {
      name: "test result 1 retry",
      fullName: "sample test",
      labels: [],
      start: 0,
    };
    const tr3: RawTestResult = {
      name: "test result 2",
      fullName: "sample test",
      labels: [{ name: "env", value: "foo" }],
      start: 1000,
    };
    const tr4: RawTestResult = {
      name: "test result 2 retry",
      fullName: "sample test",
      labels: [{ name: "env", value: "foo" }],
      start: 0,
    };

    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });
    await store.visitTestResult(tr3, { readerId });
    await store.visitTestResult(tr4, { readerId });

    const testResults = await store.allTestResults();

    expect(testResults).toHaveLength(2);
    expect(testResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "test result 1",
          isRetry: false,
          environment: "default",
        }),
        expect.objectContaining({
          name: "test result 2",
          isRetry: false,
          environment: "foo",
        }),
      ]),
    );
  });

  it("should return retries in descending start order", async () => {
    const store = new DefaultAllureStore();
    const latest: RawTestResult = {
      name: "test result latest",
      fullName: "sample test",
      start: 3000,
    };
    const retryOld: RawTestResult = {
      name: "test result retry old",
      fullName: "sample test",
      start: 1000,
    };
    const retryNew: RawTestResult = {
      name: "test result retry new",
      fullName: "sample test",
      start: 2000,
    };

    await store.visitTestResult(latest, { readerId });
    await store.visitTestResult(retryOld, { readerId });
    await store.visitTestResult(retryNew, { readerId });

    const allTestResults = await store.allTestResults();
    const latestResult = allTestResults.find((tr) => tr.name === latest.name);
    const retries = latestResult ? await store.retriesByTrId(latestResult.id) : [];

    expect(retries.map(({ name }) => name)).toEqual([retryNew.name, retryOld.name]);
  });

  it("orders retries by ingest index when start timestamps are equal", async () => {
    const store = new DefaultAllureStore();
    const retryFirst: RawTestResult = {
      name: "retry first",
      fullName: "sample test",
      start: 1000,
    };
    const retrySecond: RawTestResult = {
      name: "retry second",
      fullName: "sample test",
      start: 1000,
    };
    const latest: RawTestResult = {
      name: "latest",
      fullName: "sample test",
      start: 1000,
    };

    await store.visitTestResult(retryFirst, { readerId });
    await store.visitTestResult(retrySecond, { readerId });
    await store.visitTestResult(latest, { readerId });

    const latestResult = (await store.allTestResults()).find((tr) => tr.name === latest.name);
    const retries = latestResult ? await store.retriesByTrId(latestResult.id) : [];

    expect(retries.map(({ name }) => name)).toEqual([retrySecond.name, retryFirst.name]);
  });

  it("should return retries only for the same retryHash and environment", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          name: "Foo",
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const defaultLatest: RawTestResult = {
      name: "default latest",
      fullName: "sample test",
      labels: [],
      start: 3000,
    };
    const defaultRetry: RawTestResult = {
      name: "default retry",
      fullName: "sample test",
      labels: [],
      start: 1000,
    };
    const fooLatest: RawTestResult = {
      name: "foo latest",
      fullName: "sample test",
      labels: [{ name: "env", value: "foo" }],
      start: 4000,
    };
    const fooRetry: RawTestResult = {
      name: "foo retry",
      fullName: "sample test",
      labels: [{ name: "env", value: "foo" }],
      start: 2000,
    };

    await store.visitTestResult(defaultLatest, { readerId });
    await store.visitTestResult(defaultRetry, { readerId });
    await store.visitTestResult(fooLatest, { readerId });
    await store.visitTestResult(fooRetry, { readerId });

    const allTestResults = await store.allTestResults();
    const defaultResult = allTestResults.find((tr) => tr.name === defaultLatest.name);
    const fooResult = allTestResults.find((tr) => tr.name === fooLatest.name);

    expect(defaultResult).toEqual(
      expect.objectContaining({
        environment: "default",
        retryHash: expect.any(String),
      }),
    );
    expect(fooResult).toEqual(
      expect.objectContaining({
        environment: "foo",
        retryHash: expect.any(String),
      }),
    );

    const defaultParametersHash = calculateParametersHash(defaultResult!.parameters);
    const fooParametersHash = calculateParametersHash(fooResult!.parameters);

    expect(defaultResult!.retryHash).toEqual(
      calculateRetryHash({ testCaseHash: defaultResult!.testCaseHash, parametersHash: defaultParametersHash }),
    );
    expect(fooResult!.retryHash).toEqual(
      calculateRetryHash({
        testCaseHash: fooResult!.testCaseHash,
        parametersHash: fooParametersHash,
        environmentHash: calculateEnvironmentHash("foo"),
      }),
    );
    expect(fooResult!.retryHash).not.toEqual(
      calculateRetryHash({
        testCaseHash: fooResult!.testCaseHash,
        parametersHash: fooParametersHash,
        environmentHash: calculateEnvironmentHash("Foo"),
      }),
    );

    const defaultRetries = defaultResult ? await store.retriesByTrId(defaultResult.id) : [];
    const fooRetries = fooResult ? await store.retriesByTrId(fooResult.id) : [];

    expect(defaultRetries.map(({ name }) => name)).toEqual([defaultRetry.name]);
    expect(fooRetries.map(({ name }) => name)).toEqual([fooRetry.name]);
  });

  it("should calculate retryHash from parameters when parametersHash is missing", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult(
      {
        name: "latest",
        fullName: "sample test",
        start: 3000,
        parameters: [
          { name: "z", value: "2", excluded: false },
          { name: "a", value: "1", excluded: false },
          { name: "ignored", value: "x", excluded: true },
        ],
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "retry",
        fullName: "sample test",
        start: 1000,
        parameters: [
          { name: "a", value: "1", excluded: false },
          { name: "z", value: "2", excluded: false },
        ],
      },
      { readerId },
    );

    const [latest] = await store.allTestResults();
    const retries = await store.retriesByTrId(latest.id);

    expect(latest.retryHash).toBeDefined();
    expect(retries.map(({ name }) => name)).toEqual(["retry"]);
  });

  it("should ignore a shared adapter parametersHash when parameters differ", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult(
      {
        name: "latest",
        fullName: "sample test",
        start: 3000,
        parametersHash: "same-hash",
        parameters: [{ name: "a", value: "1", excluded: false }],
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "retry",
        fullName: "sample test",
        start: 1000,
        parametersHash: "same-hash",
        parameters: [{ name: "a", value: "different", excluded: false }],
      },
      { readerId },
    );

    const [latest] = await store.allTestResults();
    const retries = await store.retriesByTrId(latest.id);

    expect(retries).toEqual([]);
  });

  it("should ignore different adapter parametersHash values when parameters match", async () => {
    const store = new DefaultAllureStore();
    const sharedParameters = [{ name: "a", value: "1", excluded: false }];

    await store.visitTestResult(
      {
        name: "latest",
        fullName: "sample test",
        start: 3000,
        parametersHash: "hash-a",
        parameters: sharedParameters,
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "other",
        fullName: "sample test",
        start: 1000,
        parametersHash: "hash-b",
        parameters: sharedParameters,
      },
      { readerId },
    );

    const allTestResults = await store.allTestResults({ includeRetries: true });
    const latest = allTestResults.find((tr) => tr.name === "latest");
    const other = allTestResults.find((tr) => tr.name === "other");

    expect(latest?.retryHash).toBeDefined();
    expect(other?.retryHash).toBeDefined();
    expect(latest?.retryHash).toEqual(other?.retryHash);

    const latestRetries = latest ? await store.retriesByTrId(latest.id) : [];
    const otherRetries = other ? await store.retriesByTrId(other.id) : [];

    expect(latestRetries).toEqual([expect.objectContaining({ name: "other" })]);
    expect(otherRetries).toEqual([expect.objectContaining({ name: "latest" })]);
    expect(latest?.isRetry).toBe(false);
    expect(other?.isRetry).toBe(true);
  });
});

describe("environments", () => {
  it("should not validate allowedEnvironments during live store construction", () => {
    expect(
      () =>
        new DefaultAllureStore({
          allowedEnvironments: ["foo"],
          environmentsConfig: {
            bar: {
              matcher: () => true,
            },
          },
        }),
    ).not.toThrow();
  });
});
describe("allNewTestResults", () => {
  const retryHash = `${md5("test1")}.${md5("")}`;
  const createHistoryDataPoint = (testResultKeys: string[]): HistoryDataPoint => ({
    uuid: "dp-1",
    name: "history point",
    timestamp: 1,
    knownTestCaseIds: [],
    testResults: Object.fromEntries(
      testResultKeys.map((key) => [key, { id: key, name: key, status: "passed" as const, url: "", retryHash: key }]),
    ),
    metrics: {},
    url: "",
  });

  it("should return empty array when no history exists", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults();

    expect(result).toEqual([]);
  });

  it("should return all test results when history exists but is empty", async () => {
    const store = new DefaultAllureStore({ history: new AllureTestHistory([]) });

    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults();

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should return empty array when test result exists in history", async () => {
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([createHistoryDataPoint([retryHash])]),
    });

    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults();

    expect(result).toEqual([]);
  });

  it("should treat a migrated test as new when history exists only for fallback testCaseId", async () => {
    const fallbackTestCaseId = "legacy-test-case-id";
    const fallbackRetryHash = `${md5(fallbackTestCaseId)}.${md5("")}`;
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([createHistoryDataPoint([fallbackRetryHash])]),
    });

    await store.readHistory();
    await store.visitTestResult(
      {
        name: "tr1",
        testId: "new-test-case-id",
        labels: [{ name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId }],
      },
      { readerId },
    );

    const result = await store.allNewTestResults();

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should return test result when it is not in history", async () => {
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([createHistoryDataPoint(["other-history-id"])]),
    });
    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults();

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should use provided history argument over stored history", async () => {
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([createHistoryDataPoint([retryHash])]),
    });
    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults(undefined, []);

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should handle provided history data points without test results", async () => {
    const store = new DefaultAllureStore({ history: new AllureTestHistory([]) });
    const history = [
      {
        uuid: "malformed-dp",
        name: "history point",
        timestamp: 1,
        knownTestCaseIds: [],
        metrics: {},
        url: "",
      } as unknown as HistoryDataPoint,
    ];

    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults(undefined, history);

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should return all test results when no filter is given", async () => {
    const store = new DefaultAllureStore({ history: new AllureTestHistory([]) });

    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const result = await store.allNewTestResults();

    expect(result).toEqual([expect.objectContaining({ name: "tr1" })]);
  });

  it("should apply filter when given", async () => {
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([createHistoryDataPoint(["other-history-id"])]),
    });

    await store.readHistory();
    await store.visitTestResult({ name: "tr1", testId: "test1" }, { readerId });

    const noMatch = await store.allNewTestResults((tr) => tr.name === "no match");
    const match = await store.allNewTestResults((tr) => tr.name === "tr1");

    expect(noMatch).toEqual([]);
    expect(match).toEqual([expect.objectContaining({ name: "tr1" })]);
  });
});

describe("attachments", () => {
  it("should index test result attachments", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr1-source2.xml",
              contentType: "application/xml",
            },
          ],
        },
      ],
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr2-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr2-source2.json",
              contentType: "application/json",
            },
          ],
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const testResults = await store.allTestResults();
    const r1 = testResults.find((tr) => tr.name === "test result 1")!;

    const r1a = await store.attachmentsByTrId(r1.id);
    expect(r1a).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "text/plain",
          originalFileName: "tr1-source1.txt",
        }),
        expect.objectContaining({
          name: "attachment 2",
          contentType: "application/xml",
          originalFileName: "tr1-source2.xml",
        }),
      ]),
    );
  });

  it("should index test result attachments when file already exists", async () => {
    const store = new DefaultAllureStore();

    const buffer1 = Buffer.from("some content", "utf-8");
    const buffer2 = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + "<test/>\n", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    const rf2 = new BufferResultFile(buffer2, "tr1-source2.xml");
    await store.visitAttachmentFile(rf1);
    await store.visitAttachmentFile(rf2);

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr1-source2.xml",
              contentType: "application/xml",
            },
          ],
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const [r1] = await store.allTestResults();

    const r1a = await store.attachmentsByTrId(r1.id);
    expect(r1a).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "text/plain",
          originalFileName: "tr1-source1.txt",
        }),
        expect.objectContaining({
          name: "attachment 2",
          contentType: "application/xml",
          originalFileName: "tr1-source2.xml",
        }),
      ]),
    );

    const a1 = r1a.find((r) => r.used && r.name === "attachment 1")!;
    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);

    const a2 = r1a.find((r) => r.used && r.name === "attachment 2")!;
    const a2Content = await store.attachmentContentById(a2.id);
    expect(a2Content).toEqual(rf2);
  });

  it("should ignore attachments not linked to test results", async () => {
    const store = new DefaultAllureStore();

    const buffer1 = Buffer.from("some content", "utf-8");
    const buffer2 = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + "<test/>\n", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    const rf2 = new BufferResultFile(buffer2, "tr1-invalid.xml");
    await store.visitAttachmentFile(rf1);
    await store.visitAttachmentFile(rf2);

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr1-source2.xml",
              contentType: "application/xml",
            },
          ],
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const [r1] = await store.allTestResults();

    const r1a = await store.attachmentsByTrId(r1.id);
    expect(r1a).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "text/plain",
          originalFileName: "tr1-source1.txt",
        }),
        expect.objectContaining({
          name: "attachment 2",
          contentType: "application/xml",
          originalFileName: "tr1-source2.xml",
        }),
      ]),
    );

    const a1 = r1a.find((r) => r.used && r.name === "attachment 1")!;
    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);

    const a2 = r1a.find((r) => r.used && r.name === "attachment 2")!;
    const a2Content = await store.attachmentContentById(a2.id);
    expect(a2Content).toBeUndefined();
  });

  it("should mark used and missed attachments", async () => {
    const store = new DefaultAllureStore();

    const buffer1 = Buffer.from("some content", "utf-8");
    const buffer2 = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + "<test/>\n", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    const rf2 = new BufferResultFile(buffer2, "tr1-invalid.xml");
    await store.visitAttachmentFile(rf1);
    await store.visitAttachmentFile(rf2);

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "step 1",
          type: "step",
        },
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "text/plain",
        },
        {
          name: "step 2",
          type: "step",
          steps: [
            {
              name: "attachment 2",
              type: "attachment",
              originalFileName: "tr1-source2.xml",
              contentType: "application/xml",
            },
          ],
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const allAttachments = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(allAttachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "text/plain",
          originalFileName: "tr1-source1.txt",
          used: true,
          missed: false,
        }),
        expect.objectContaining({
          name: "attachment 2",
          contentType: "application/xml",
          originalFileName: "tr1-source2.xml",
          missed: true,
          used: true,
        }),
        expect.objectContaining({
          contentType: "application/xml",
          originalFileName: "tr1-invalid.xml",
          used: false,
          missed: false,
        }),
      ]),
    );

    const a1 = allAttachments.find((r) => r.used && r.name === "attachment 1")!;
    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);

    const a2 = allAttachments.find((r) => r.used && r.name === "attachment 2")!;
    const a2Content = await store.attachmentContentById(a2.id);
    expect(a2Content).toBeUndefined();

    const a3 = allAttachments.find((r) => !r.used)!;
    const a3Content = await store.attachmentContentById(a3.id);
    expect(a3Content).toEqual(rf2);
  });

  it("should detect content type for visited result files", async () => {
    const store = new DefaultAllureStore();

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        contentType: "text/plain",
        originalFileName: "tr1-source1.txt",
        used: false,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);
  });

  it("should store specified content type in link", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: true,
      }),
    );
  });

  it("should not override content type for existing links when processing file", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);
  });

  it("should override content type for existing attachment files when processing link", async () => {
    const store = new DefaultAllureStore();

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);
  });

  it("should override file on second processing", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    const rf2 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);
    await store.visitAttachmentFile(rf2);

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        contentLength: rf2.getContentLength(),
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf2);
  });

  it("should ignore duplicate attachment links", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const tr2: RawTestResult = {
      name: "test result 2",
      steps: [
        {
          name: "other attachment",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.x-test",
        },
      ],
    };
    await store.visitTestResult(tr2, { readerId });

    const [a1] = await store.allAttachments({ includeUnused: true, includeMissed: true });
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        contentLength: rf1.getContentLength(),
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);

    const allTr = await store.allTestResults();
    const r1 = allTr.find((tr) => tr.name === "test result 2")!;
    expect(r1.steps).toEqual(
      expect.arrayContaining([
        {
          type: "attachment",
          link: expect.objectContaining({
            id: expect.any(String),
            used: true,
            missed: true,
            contentType: "application/vnd.allure.x-test",
            name: "other attachment",
            originalFileName: undefined,
            ext: "",
          }),
        },
      ]),
    );
  });

  it("should not return unused or missed attachments by default", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
        {
          name: "attachment 2",
          type: "attachment",
          originalFileName: "tr1-missed.xml",
          contentType: "application/xml",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const rf2 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf2);

    const [a1] = await store.allAttachments();
    expect(a1).toEqual(
      expect.objectContaining({
        name: "attachment 1",
        contentType: "application/vnd.allure.test",
        originalFileName: "tr1-source1.txt",
        used: true,
        missed: false,
      }),
    );

    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);
  });

  it("should return unused attachments if specified", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
        {
          name: "attachment 2",
          type: "attachment",
          originalFileName: "tr1-missed.xml",
          contentType: "application/xml",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const rf2 = new BufferResultFile(buffer1, "other.xml");
    await store.visitAttachmentFile(rf2);

    const attachments = await store.allAttachments({ includeUnused: true });
    expect(attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "application/vnd.allure.test",
          originalFileName: "tr1-source1.txt",
          ext: ".txt",
          used: true,
          missed: false,
        }),
        expect.objectContaining({
          contentType: "application/xml",
          originalFileName: "other.xml",
          ext: ".xml",
          used: false,
          missed: false,
        }),
      ]),
    );

    const a1 = attachments.find((r) => r.used && r.name === "attachment 1")!;
    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);

    const a2 = attachments.find((r) => !r.used)!;
    const a2Content = await store.attachmentContentById(a2.id);
    expect(a2Content).toEqual(rf2);
  });

  it("should return missed attachments if specified", async () => {
    const store = new DefaultAllureStore();

    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
        {
          name: "attachment 2",
          type: "attachment",
          originalFileName: "tr1-missed.xml",
          contentType: "application/xml",
        },
      ],
    };
    await store.visitTestResult(tr1, { readerId });

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const rf2 = new BufferResultFile(buffer1, "other.xml");
    await store.visitAttachmentFile(rf2);

    const attachments = await store.allAttachments({ includeMissed: true });
    expect(attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "attachment 1",
          contentType: "application/vnd.allure.test",
          originalFileName: "tr1-source1.txt",
          ext: ".txt",
          used: true,
          missed: false,
        }),
        expect.objectContaining({
          name: "attachment 2",
          contentType: "application/xml",
          originalFileName: "tr1-missed.xml",
          ext: ".xml",
          used: true,
          missed: true,
        }),
      ]),
    );

    const a1 = attachments.find((r) => r.used && r.name === "attachment 1")!;
    const a1Content = await store.attachmentContentById(a1.id);
    expect(a1Content).toEqual(rf1);
  });

  it("should use content type detected from file in case no type specified in link", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
        },
      ],
    };

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1.txt",
      contentType: "text/plain",
    });
  });

  it("should use content type from link if specified", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentType: "application/vnd.allure.test",
        },
      ],
    };

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1.txt",
      contentType: "application/vnd.allure.test",
    });
  });

  it("should use content length from linked file", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
          contentLength: 12345,
        },
      ],
    };

    const buffer1 = Buffer.from("some content", "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1.txt",
      contentType: "text/plain",
      contentLength: buffer1.length,
    });
  });

  it("should update link in steps when attachment file arrives second", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
        },
      ],
    };

    const buffer1 = Buffer.from("some content", "utf-8");
    await store.visitTestResult(tr1, { readerId });

    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);

    const [tr] = await store.allTestResults();
    const [step] = tr.steps;

    expect(step).toEqual({
      link: expect.objectContaining({
        id: md5("tr1-source1.txt"),
        name: "attachment 1",
        originalFileName: "tr1-source1.txt",
        contentType: "text/plain",
        contentLength: buffer1.length,
        ext: ".txt",
        missed: false,
        used: true,
      }),
      type: "attachment",
    });
  });

  it("should use extension from original file name if any (link first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitTestResult(tr1, { readerId });
    await store.visitAttachmentFile(rf1);

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1.txt",
      ext: ".txt",
    });
  });

  it("should use extension from original file name if any (file first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1.txt",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1.txt");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1.txt",
      ext: ".txt",
    });
  });

  it("should use extension based on content type specified in link if file without extension (link first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1",
          contentType: "text/plain",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1");
    await store.visitTestResult(tr1, { readerId });
    await store.visitAttachmentFile(rf1);

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1",
      ext: ".txt",
    });
  });

  it("should use extension based on content type specified in link if file without extension (file first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1",
          contentType: "text/plain",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1",
      ext: ".txt",
    });
  });

  it("should use extension based on detected content type if no extension and content type specified in link (link first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1");
    await store.visitTestResult(tr1, { readerId });
    await store.visitAttachmentFile(rf1);

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1",
      contentType: "image/svg+xml",
      ext: ".svg",
    });
  });

  it("should use extension based on detected content type if no extension and content type specified in link (file first)", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      steps: [
        {
          name: "attachment 1",
          type: "attachment",
          originalFileName: "tr1-source1",
        },
      ],
    };

    const buffer1 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8");
    const rf1 = new BufferResultFile(buffer1, "tr1-source1");
    await store.visitAttachmentFile(rf1);
    await store.visitTestResult(tr1, { readerId });

    const [attachment] = await store.allAttachments();

    expect(attachment).toMatchObject({
      name: "attachment 1",
      originalFileName: "tr1-source1",
      contentType: "image/svg+xml",
      ext: ".svg",
    });
  });
});

describe("history", () => {
  it("should return history data points sorted by timestamp", async () => {
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: 123,
        testResults: {},
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp2",
        name: "Allure Report",
        timestamp: 41834521,
        testResults: {},
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp3",
        name: "Allure Report",
        timestamp: 21,
        testResults: {},
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const historyDataPoints = await store.allHistoryDataPoints();

    expect(historyDataPoints).toEqual([
      expect.objectContaining({
        uuid: "hp2",
      }),
      expect.objectContaining({
        uuid: "hp1",
      }),
      expect.objectContaining({
        uuid: "hp3",
      }),
    ]);
  });

  it("should return empty history data if no history is provided", async () => {
    const history: HistoryDataPoint[] = [];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const historyDataPoints = await store.allHistoryDataPoints();

    expect(historyDataPoints).toHaveLength(0);
  });

  it("should normalize history data points without test results", async () => {
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: 123,
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const historyDataPoints = await store.allHistoryDataPoints();

    expect(historyDataPoints).toEqual([
      expect.objectContaining({
        testResults: {},
        knownTestCaseIds: [],
        metrics: {},
        url: "",
      }),
    ]);
  });

  it("should return empty history for test result if no history data is found", async () => {
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: 123,
        testResults: {
          other: {
            id: "some-id",
            name: "some-name",
            status: "passed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const tr1: RawTestResult = {
      name: "test result 1",
      historyId: "some",
    };

    await store.visitTestResult(tr1, { readerId });

    const [tr] = await store.allTestResults();
    const historyTestResults = await store.historyByTrId(tr.id);

    expect(historyTestResults).toHaveLength(0);
  });

  it("should return history for test result", async () => {
    const testId = "some-test-id";
    const historyId = `${md5(testId)}.${md5("")}`;
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: 123,
        testResults: {
          [historyId]: {
            id: "some-id",
            name: "some-name",
            status: "passed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const tr1: RawTestResult = {
      name: "test result 1",
      testId,
    };

    await store.visitTestResult(tr1, { readerId });

    const [tr] = await store.allTestResults();
    const historyTestResults = await store.historyByTrId(tr.id);

    expect(historyTestResults).toEqual([
      expect.objectContaining({
        id: "some-id",
        name: "some-name",
        status: "passed",
      }),
    ]);
  });

  it("should read mixed legacy and canonical history without rewriting points", async () => {
    const legacyHistoryId = "legacy-history-id";
    const canonicalRetryHash = `${md5("test-case-id")}.${md5("")}`;
    const historyPoint: HistoryDataPoint = {
      uuid: "hp1",
      name: "Allure Report",
      timestamp: 123,
      testResults: {
        [legacyHistoryId]: {
          id: "historical-result",
          name: "historical test",
          status: "passed",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const canonicalHistoryPoint: HistoryDataPoint = {
      uuid: "hp2",
      name: "Newer Allure Report",
      timestamp: 456,
      testResults: {
        [canonicalRetryHash]: {
          id: "newer-historical-result",
          name: "newer historical test",
          status: "failed",
          url: "",
        },
        [legacyHistoryId]: {
          id: "shadowed-legacy-result",
          name: "legacy test shadowed by canonical identity",
          status: "broken",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const testHistory = new AllureTestHistory([historyPoint, canonicalHistoryPoint]);
    const store = new DefaultAllureStore({ history: testHistory });
    const rawTestResult: RawTestResult = {
      name: "current test",
      testId: "test-case-id",
      historyId: legacyHistoryId,
    };
    const originalHistoryPoint = structuredClone({
      ...historyPoint,
      testResults: {
        ...historyPoint.testResults,
        [legacyHistoryId]: {
          ...historyPoint.testResults[legacyHistoryId],
          retryHash: legacyHistoryId,
        },
      },
    });

    await store.readHistory();
    await store.visitTestResult(rawTestResult, { readerId });

    const [testResult] = await store.allTestResults();
    const history = await store.historyByTrId(testResult.id);
    const storedHistoryPoints = await store.allHistoryDataPoints();
    const storedLegacyHistoryPoint = storedHistoryPoints.find(({ uuid }) => uuid === "hp1")!;
    expect(history).toEqual([
      expect.objectContaining({
        id: "newer-historical-result",
        retryHash: testResult.retryHash,
      }),
      expect.objectContaining({
        id: "historical-result",
        retryHash: legacyHistoryId,
      }),
    ]);
    expect(history).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "shadowed-legacy-result" })]));
    expect(testResult.sourceMetadata).toMatchObject({
      legacyHistoryId,
    });
    expect(rawTestResult.historyId).toBe(legacyHistoryId);
    expect(storedLegacyHistoryPoint).toEqual(originalHistoryPoint);
    expect(await store.allNewTestResults()).toEqual([]);
  });

  it("should use a legacy history ID only for the default environment", async () => {
    const legacyHistoryId = "legacy-history-id";
    const historyPoint: HistoryDataPoint = {
      uuid: "hp1",
      name: "Allure Report",
      timestamp: 123,
      testResults: {
        [legacyHistoryId]: {
          id: "historical-result",
          name: "historical test",
          status: "passed",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([historyPoint]),
      environmentsConfig: {
        qa: {
          matcher: () => true,
        },
      },
    });

    await store.readHistory();
    await store.visitTestResult(
      {
        name: "current test",
        testId: "test-case-id",
        historyId: legacyHistoryId,
      },
      { readerId },
    );

    const [testResult] = await store.allTestResults();
    const [storedHistoryPoint] = await store.allHistoryDataPoints();

    expect(await store.historyByTrId(testResult.id)).toEqual([]);
    expect(storedHistoryPoint.testResults).toHaveProperty(legacyHistoryId);
    expect(storedHistoryPoint.testResults).not.toHaveProperty(testResult.retryHash!);
  });

  it("should silently skip an ambiguous legacy history ID", async () => {
    const legacyHistoryId = "legacy-history-id";
    const firstRetryHash = `${md5("first-test-case-id")}.${md5("")}`;
    const historyPoint: HistoryDataPoint = {
      uuid: "hp1",
      name: "Allure Report",
      timestamp: 123,
      testResults: {
        [legacyHistoryId]: {
          id: "historical-result",
          name: "historical test",
          status: "passed",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const canonicalHistoryPoint: HistoryDataPoint = {
      uuid: "hp2",
      name: "Newer Allure Report",
      timestamp: 456,
      testResults: {
        [firstRetryHash]: {
          id: "canonical-historical-result",
          name: "canonical historical test",
          status: "failed",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([historyPoint, canonicalHistoryPoint]),
    });

    await store.readHistory();
    await store.visitTestResult(
      { name: "first current test", testId: "first-test-case-id", historyId: legacyHistoryId },
      { readerId },
    );
    await store.visitTestResult(
      { name: "second current test", testId: "second-test-case-id", historyId: legacyHistoryId },
      { readerId },
    );

    const storedHistoryPoint = (await store.allHistoryDataPoints()).find(({ uuid }) => uuid === "hp1")!;

    await expect(store.historyByTrId((await store.allTestResults())[0]!.id)).resolves.toEqual([
      expect.objectContaining({ id: "canonical-historical-result", retryHash: firstRetryHash }),
    ]);
    await expect(store.historyByTrId((await store.allTestResults())[1]!.id)).resolves.toEqual([]);
    expect(storedHistoryPoint.testResults).toHaveProperty(legacyHistoryId);
    expect(warn).not.toHaveBeenCalled();
  });

  it("should skip a legacy history ID that collides with a canonical retry hash", async () => {
    const canonicalRetryHash = `${md5("canonical-test-case-id")}.${md5("")}`;
    const historyPoint: HistoryDataPoint = {
      uuid: "hp1",
      name: "Allure Report",
      timestamp: 123,
      testResults: {
        [canonicalRetryHash]: {
          id: "canonical-historical-result",
          name: "canonical historical test",
          status: "passed",
          url: "",
        },
      },
      knownTestCaseIds: [],
      metrics: {},
      url: "",
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = new DefaultAllureStore({ history: new AllureTestHistory([historyPoint]) });

    await store.readHistory();
    await store.visitTestResult({ name: "canonical current test", testId: "canonical-test-case-id" }, { readerId });
    await store.visitTestResult(
      { name: "alias current test", testId: "alias-test-case-id", historyId: canonicalRetryHash },
      { readerId },
    );

    const [canonicalResult, aliasResult] = await store.allTestResults();
    const storedHistoryPoint = (await store.allHistoryDataPoints())[0];

    expect(await store.historyByTrId(canonicalResult.id)).toEqual([
      expect.objectContaining({ id: "canonical-historical-result" }),
    ]);
    expect(await store.historyByTrId(aliasResult.id)).toEqual([]);
    expect(storedHistoryPoint.testResults).toHaveProperty(canonicalRetryHash);
    expect(warn).not.toHaveBeenCalled();
  });

  it("should ignore fallback testCaseId when resolving history without a catalog", async () => {
    const testId = "new-test-id";
    const fallbackTestCaseId = "legacy-test-case-id";
    const fallbackRetryHash = `${md5(fallbackTestCaseId)}.${md5("")}`;
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: 123,
        testResults: {
          [fallbackRetryHash]: {
            id: "legacy-id",
            name: "legacy-name",
            status: "passed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    await store.visitTestResult(
      {
        name: "test result 1",
        testId,
        labels: [{ name: fallbackTestCaseIdLabelName, value: fallbackTestCaseId }],
      },
      { readerId },
    );

    const [tr] = await store.allTestResults();
    const historyTestResults = await store.historyByTrId(tr.id);

    expect(historyTestResults).toEqual([]);
  });

  it("should return history for test result sorted by timestamp desc", async () => {
    const testId = "some-test-id";
    const historyId = `${md5(testId)}.${md5("")}`;
    const now = Date.now();
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: now - 10000,
        testResults: {
          [historyId]: {
            id: "some-id1",
            name: "some-name",
            status: "broken",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp3",
        name: "Allure Report",
        timestamp: now,
        testResults: {
          [historyId]: {
            id: "some-id3",
            name: "some-name",
            status: "passed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp2",
        name: "Allure Report",
        timestamp: now - 1000,
        testResults: {
          [historyId]: {
            id: "some-id2",
            name: "some-name",
            status: "failed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const tr1: RawTestResult = {
      name: "test result 1",
      testId,
    };
    await store.visitTestResult(tr1, { readerId });

    const [tr] = await store.allTestResults();

    const historyTestResults = await store.historyByTrId(tr.id);

    expect(historyTestResults).toEqual([
      expect.objectContaining({
        id: "some-id3",
        name: "some-name",
        status: "passed",
      }),
      expect.objectContaining({
        id: "some-id2",
        name: "some-name",
        status: "failed",
      }),
      expect.objectContaining({
        id: "some-id1",
        name: "some-name",
        status: "broken",
      }),
    ]);
  });

  it("should return history for test result ignoring missed history data points", async () => {
    const testId = "some-test-id";
    const historyId = `${md5(testId)}.${md5("")}`;
    const now = Date.now();
    const history = [
      {
        uuid: "hp1",
        name: "Allure Report",
        timestamp: now - 10000,
        testResults: {
          [historyId]: {
            id: "some-id1",
            name: "some-name",
            status: "broken",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp3",
        name: "Allure Report",
        timestamp: now,
        testResults: {
          [historyId]: {
            id: "some-id3",
            name: "some-name",
            status: "passed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
      {
        uuid: "hp2",
        name: "Allure Report",
        timestamp: now - 1000,
        testResults: {
          other: {
            id: "some-id2",
            name: "some-name",
            status: "failed",
          },
        },
        knownTestCaseIds: [],
        metrics: {},
      },
    ] as unknown as HistoryDataPoint[];
    const testHistory = new AllureTestHistory(history);
    const store = new DefaultAllureStore({
      history: testHistory,
    });

    await store.readHistory();

    const tr1: RawTestResult = {
      name: "test result 1",
      testId,
    };
    await store.visitTestResult(tr1, { readerId });

    const [tr] = await store.allTestResults();

    const historyTestResults = await store.historyByTrId(tr.id);

    expect(historyTestResults).toEqual([
      expect.objectContaining({
        id: "some-id3",
        name: "some-name",
        status: "passed",
      }),
      expect.objectContaining({
        id: "some-id1",
        name: "some-name",
        status: "broken",
      }),
    ]);
  });
});

describe("environments", () => {
  it("should reject invalid forced environment id in constructor", () => {
    expect(() => new DefaultAllureStore({ environment: "" })).toThrow(
      "store constructor: environment id must not be empty",
    );
  });

  it("should reject invalid environment config key in constructor", () => {
    expect(
      () =>
        new DefaultAllureStore({
          environmentsConfig: {
            "foo\nbar": {
              matcher: () => true,
            },
          },
        }),
    ).toThrow('environmentsConfig["foo\\nbar"]: id must contain only latin letters, digits, underscores, and hyphens');
  });

  it("should reject invalid environment ids in constructor", () => {
    expect(
      () =>
        new DefaultAllureStore({
          environmentsConfig: {
            "foo/bar": {
              matcher: () => true,
            },
          },
        }),
    ).toThrow('environmentsConfig["foo/bar"]: id must contain only latin letters, digits, underscores, and hyphens');
  });

  it("should set environment to test result on visit when they are specified", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => !!labels.find(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const rawTr1: RawTestResult = {
      name: "test result 1",
      labels: [
        {
          name: "env",
          value: "foo",
        },
      ],
    };
    const rawTr2: RawTestResult = {
      name: "test result 2",
      labels: [
        {
          name: "env",
          value: "bar",
        },
      ],
    };

    await store.visitTestResult(rawTr1, { readerId });
    await store.visitTestResult(rawTr2, { readerId });

    const [tr1, tr2] = await store.allTestResults();

    expect(tr1).toMatchObject({
      name: rawTr1.name,
      environment: "foo",
    });
    expect(tr2).toMatchObject({
      name: rawTr2.name,
      environment: "default",
    });
  });

  it.each(["ALLURE_ID", "AS_ID", fallbackTestCaseIdLabelName])(
    "should not match environments by the %s identity label",
    async (labelName) => {
      const store = new DefaultAllureStore({
        environmentsConfig: {
          qa: {
            matcher: ({ labels }) =>
              labels.some(({ name }) => name === "ALLURE_ID" || name === fallbackTestCaseIdLabelName),
          },
        },
      });

      await store.visitTestResult(
        {
          name: "identity label test",
          testId: "identity-label-test",
          labels: [{ name: labelName, value: "123" }],
        },
        { readerId },
      );

      const [result] = await store.allTestResults();

      expect(result).toMatchObject({
        environment: "default",
        environmentHash: null,
        retryHash: `${md5("identity-label-test")}.${md5("")}`,
      });
      expect(result.labels).toContainEqual({
        name: labelName === "AS_ID" ? "ALLURE_ID" : labelName,
        value: "123",
      });
    },
  );

  it("should set default environment event when environments are not specified", async () => {
    const store = new DefaultAllureStore();
    const rawTr1: RawTestResult = {
      name: "test result 1",
    };
    const rawTr2: RawTestResult = {
      name: "test result 2",
    };

    await store.visitTestResult(rawTr1, { readerId });
    await store.visitTestResult(rawTr2, { readerId });

    const [tr1, tr2] = await store.allTestResults();

    expect(tr1).toMatchObject({
      name: rawTr1.name,
      environment: "default",
    });
    expect(tr2).toMatchObject({
      name: rawTr2.name,
      environment: "default",
    });
  });

  it.each([
    [
      "forced default",
      {
        environment: "default",
        environmentsConfig: {
          qa: {
            matcher: () => {
              throw new Error("Forced environments must bypass matchers");
            },
          },
        },
      },
    ],
    ["configured default matcher", { environmentsConfig: { default: { matcher: () => true } } }],
  ])("should preserve %s environment identities through restore", async (_name, options) => {
    const source = new DefaultAllureStore(options);

    await source.visitTestResult(
      { name: "default environment test", testId: "default-environment-test" },
      { readerId },
    );

    const beforeRestore = structuredClone(await source.allTestResults({ includeRetries: true }));
    const target = new DefaultAllureStore(options);
    await target.restoreState(JSON.parse(JSON.stringify(source.dumpState())));

    expect(await target.allTestResults({ includeRetries: true })).toEqual(beforeRestore);
    expect(beforeRestore[0]).toMatchObject({ environment: "default", environmentHash: null });
    expect(beforeRestore[0].retryHash).toBe(`${md5("default-environment-test")}.${md5("")}`);
  });

  it("should rebuild environment indexes from the final restored results", async () => {
    const environmentsConfig = {
      foo: { matcher: () => false },
      bar: { matcher: () => false },
    };
    const createDump = async (environment: "foo" | "bar") => {
      const store = new DefaultAllureStore({ environment, environmentsConfig });

      await store.visitTestResult(
        { uuid: "shared-result-id", name: "restored test", testId: "restored-test" },
        { readerId },
      );

      return JSON.parse(JSON.stringify(store.dumpState()));
    };
    const target = new DefaultAllureStore({ environmentsConfig });

    await target.restoreState(await createDump("foo"));
    await target.restoreState(await createDump("bar"));

    const [result] = await target.allTestResults();

    expect(result.environment).toBe("bar");
    await expect(target.testResultsByEnvironmentId("foo")).resolves.toEqual([]);
    await expect(target.testResultsByEnvironmentId("bar")).resolves.toEqual([result]);
  });

  it("should keep the first nonempty explicit Allure ID across restored dumps", async () => {
    const createDump = async (allureId?: string) => {
      const store = new DefaultAllureStore();

      await store.visitTestResult(
        {
          uuid: `result-${allureId ?? "none"}`,
          name: "restored test",
          testId: "restored-test",
          labels: allureId ? [{ name: "ALLURE_ID", value: allureId }] : [],
        },
        { readerId },
      );

      return JSON.parse(JSON.stringify(store.dumpState()));
    };
    const target = new DefaultAllureStore();

    await target.restoreState(await createDump());
    await target.restoreState(await createDump("123"));
    await target.restoreState(await createDump("456"));

    await expect(target.allTestCases()).resolves.toEqual([
      expect.objectContaining({ id: md5("restored-test"), allureId: "123" }),
    ]);
    expect((await target.allTestResults()).every(({ testCase }) => testCase?.allureId === "123")).toBe(true);
  });

  it("should return all environments", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: () => true,
        },
      },
    });
    const result = await store.allEnvironments();

    expect(result).toEqual(["default", "foo"]);
  });

  describe("dynamicEnvironments", () => {
    const hostResolver = ({ labels }: { labels: { name: string; value?: string }[] }) =>
      labels.find(({ name }) => name === "host")?.value;
    const raw = (fullName: string, host?: string): RawTestResult => ({
      name: fullName,
      fullName,
      labels: host ? [{ name: "host", value: host }] : [],
    });

    it("should create environments as results with new label values arrive", async () => {
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      expect(await store.allEnvironments()).toEqual(["default"]);

      await store.visitTestResult(raw("a", "alpha"), { readerId });
      await store.visitTestResult(raw("b", "beta"), { readerId });
      await store.visitTestResult(raw("c"), { readerId });

      expect(await store.allEnvironments()).toEqual(expect.arrayContaining(["default", "alpha", "beta"]));
      expect(await store.allEnvironments()).toHaveLength(3);
      expect((await store.testResultsByEnvironmentId("alpha")).map(({ name }) => name)).toEqual(["a"]);
      expect((await store.testResultsByEnvironmentId("beta")).map(({ name }) => name)).toEqual(["b"]);
    });

    it("keeps environment IDs that collide with object prototype keys in the serialized group", async () => {
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await store.visitTestResult({ ...raw("login"), uuid: "first" }, { readerId });
      await store.visitTestResult({ ...raw("login", "__proto__"), uuid: "second" }, { readerId });

      const [group] = await store.allTestEnvGroups();

      expect(JSON.parse(JSON.stringify(group.testResultsByEnv))).toEqual({
        default: md5("first"),
        ["__proto__"]: md5("second"),
      });
      expect(getRealEnvsCount(group)).toBe(2);
    });

    it("should use the display name returned by the resolver", async () => {
      const store = new DefaultAllureStore({
        dynamicEnvironments: ({ labels }) => {
          const host = labels.find(({ name }) => name === "host")?.value;

          return host ? { id: host, name: `Host ${host}` } : undefined;
        },
      });

      await store.visitTestResult(raw("a", "alpha"), { readerId });

      expect(await store.allEnvironmentIdentities()).toEqual(
        expect.arrayContaining([{ id: "alpha", name: "Host alpha" }]),
      );
    });

    it("should prefer statically configured environments and the forced environment", async () => {
      const configured = new DefaultAllureStore({
        environmentsConfig: { static: { matcher: ({ labels }) => labels.some(({ value }) => value === "alpha") } },
        dynamicEnvironments: hostResolver,
      });
      const forced = new DefaultAllureStore({ environment: "forced", dynamicEnvironments: hostResolver });

      await configured.visitTestResult(raw("a", "alpha"), { readerId });
      await forced.visitTestResult(raw("a", "alpha"), { readerId });

      expect((await configured.allTestResults())[0].environment).toBe("static");
      expect((await forced.allTestResults())[0].environment).toBe("forced");
    });

    it("should reject dynamic environments which are not listed in allowedEnvironments", async () => {
      const store = new DefaultAllureStore({
        allowedEnvironments: ["alpha"],
        dynamicEnvironments: hostResolver,
      });

      await store.visitTestResult(raw("a", "alpha"), { readerId });
      await expect(store.visitTestResult(raw("g", "gamma"), { readerId })).rejects.toThrow(
        /environment id "gamma" is not listed in allowedEnvironments/,
      );
      expect(await store.allTestResults()).toHaveLength(1);
    });

    it("rejects expression failures while rebuilding restored dynamic environments", async () => {
      const source = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const failure = new ExpressionError('Invalid expression at environments["firefox"].matcher');
      const target = new DefaultAllureStore({
        dynamicEnvironments: hostResolver,
        environmentsConfig: {
          firefox: {
            matcher: () => {
              throw failure;
            },
          },
        },
      });
      await source.visitTestResult(raw("restored test", "alpha"), { readerId });

      const before = structuredClone(target.dumpState());
      const restoration = target.restoreState(source.dumpState());

      await expect(restoration).rejects.toThrow(failure.message);
      expect(target.dumpState()).toEqual(before);
    });

    it("should keep dynamic environments and their names after dump and restore", async () => {
      const resolver = ({ labels }: { labels: { name: string; value?: string }[] }) => {
        const host = labels.find(({ name }) => name === "host")?.value;

        return host ? { id: host, name: `Host ${host}` } : undefined;
      };
      const source = new DefaultAllureStore({ dynamicEnvironments: resolver });
      const target = new DefaultAllureStore({ dynamicEnvironments: resolver });

      await source.visitTestResult(raw("a", "alpha"), { readerId });
      await target.restoreState(source.dumpState());

      expect((await target.allTestResults())[0].environment).toBe("alpha");
      expect(await target.allEnvironmentIdentities()).toEqual(
        expect.arrayContaining([{ id: "alpha", name: "Host alpha" }]),
      );
    });

    it("should normalize unsupported characters in the id and keep the original value as the name", async () => {
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await store.visitTestResult(raw("a", "srv1.example.com"), { readerId });

      expect((await store.allTestResults())[0].environment).toBe("srv1_example_com");
      expect(await store.allEnvironmentIdentities()).toEqual(
        expect.arrayContaining([{ id: "srv1_example_com", name: "srv1.example.com" }]),
      );
    });

    it("should reject different values which are normalized to the same id", async () => {
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await store.visitTestResult(raw("a", "a.b"), { readerId });
      await store.visitTestResult(raw("same", "a.b"), { readerId });
      await expect(store.visitTestResult(raw("c", "a b"), { readerId })).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );
    });

    it("should reject colliding values in both directions, including already valid ids", async () => {
      const valid = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const reversed = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await valid.visitTestResult(raw("a", "a_b"), { readerId });
      await expect(valid.visitTestResult(raw("b", "a.b"), { readerId })).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );

      await reversed.visitTestResult(raw("a", "a.b"), { readerId });
      await expect(reversed.visitTestResult(raw("b", "a_b"), { readerId })).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );
    });

    it("should reject colliding values for an id which is declared in environments", async () => {
      const store = new DefaultAllureStore({
        environmentsConfig: { a_b: { name: "Configured", matcher: () => false } },
        dynamicEnvironments: hostResolver,
      });

      await store.visitTestResult(raw("a", "a_b"), { readerId });
      await expect(store.visitTestResult(raw("b", "a.b"), { readerId })).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );
      expect((await store.allTestResults())[0].environment).toBe("a_b");
    });

    it("should reject colliding values which come from different restored dumps", async () => {
      const first = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const second = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const target = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await first.visitTestResult(raw("a", "a.b"), { readerId });
      await second.visitTestResult(raw("new host", "c.d"), { readerId });
      await second.visitTestResult(raw("b", "a b"), { readerId });
      await target.restoreState(first.dumpState());
      const before = structuredClone(target.dumpState());

      await expect(target.restoreState(second.dumpState())).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );
      expect(target.dumpState()).toEqual(before);

      await target.visitTestResult(raw("later", "c_d"), { readerId });
      expect(await target.allTestResults()).toContainEqual(
        expect.objectContaining({ name: "later", environment: "c_d" }),
      );
    });

    it.each([
      { existing: ["replaced"], error: ExpressionError },
      { existing: ["replaced", "conflict"], error: ExpressionError },
      { existing: ["conflict", "replaced"], error: /both normalized to the environment id "ci_01"/ },
    ])("checks dynamic environment errors in Store order for $existing", async ({ existing, error }) => {
      const target = new DefaultAllureStore({
        dynamicEnvironments: ({ labels }) => {
          const host = hostResolver({ labels });

          if (!host) {
            throw new ExpressionError("Missing host");
          }

          return host;
        },
      });
      const source = new DefaultAllureStore({ environment: "ci_01" });

      for (const uuid of existing) {
        await target.visitTestResult({ ...raw(uuid, "ci.01"), uuid }, { readerId });
      }
      await source.visitTestResult({ ...raw("conflict", "ci_01"), uuid: "conflict" }, { readerId });
      await source.visitTestResult({ ...raw("replaced"), uuid: "replaced" }, { readerId });
      const before = structuredClone(target.dumpState());

      await expect(target.restoreState(source.dumpState())).rejects.toThrow(error);
      expect(target.dumpState()).toEqual(before);
    });

    it("preserves a failed result when a conflicting dump reuses its UUID", async () => {
      const target = new DefaultAllureStore({ dynamicEnvironments: hostResolver, allowedEnvironments: ["ci_01"] });
      const source = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      await target.visitTestResult({ ...raw("original", "ci.01"), uuid: "shared", status: "failed" }, { readerId });
      await source.visitTestResult({ ...raw("replacement", "ci_01"), uuid: "shared", status: "passed" }, { readerId });

      await expect(target.restoreState(source.dumpState())).rejects.toThrow(
        /both normalized to the environment id "ci_01"/,
      );
      expect(await target.allTestResults()).toMatchObject([{ name: "original", status: "failed" }]);
    });

    it("rejects colliding dynamic values within a single dump before adding either result", async () => {
      const source = new DefaultAllureStore({ environment: "ci_01" });
      const target = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      await source.visitTestResult(raw("first", "ci.01"), { readerId });
      await source.visitTestResult(raw("second", "ci_01"), { readerId });

      await expect(target.restoreState(source.dumpState())).rejects.toThrow(
        /both normalized to the environment id "ci_01"/,
      );
      expect(await target.allTestResults()).toEqual([]);
    });

    it("should accept the same value restored from several dumps", async () => {
      const first = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const second = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const target = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await first.visitTestResult(raw("a", "a.b"), { readerId });
      await second.visitTestResult(raw("b", "a.b"), { readerId });
      await target.restoreState(first.dumpState());
      await target.restoreState(second.dumpState());

      expect(await target.allTestResults()).toHaveLength(2);
    });

    it("should reserve the unresolved id for the dynamic environments fallback", () => {
      expect(
        () =>
          new DefaultAllureStore({
            environmentsConfig: { unresolved: { matcher: () => false } },
            dynamicEnvironments: hostResolver,
          }),
      ).toThrow(/"unresolved" is reserved/);
      expect(() => new DefaultAllureStore({ environment: "unresolved", dynamicEnvironments: hostResolver })).toThrow(
        /"unresolved" is reserved/,
      );
      expect(
        () => new DefaultAllureStore({ environmentsConfig: { unresolved: { matcher: () => false } } }),
      ).not.toThrow();
    });

    it("should still check unresolved against allowedEnvironments when it is not the fallback", async () => {
      const store = new DefaultAllureStore({
        allowedEnvironments: ["alpha"],
        environmentsConfig: { alpha: { matcher: () => false } },
      });

      await expect(
        store.restoreState({ ...store.dumpState(), environments: [{ id: "unresolved", name: "Unresolved" }] }),
      ).rejects.toThrow(/not listed in allowedEnvironments/);
    });

    it("should not merge a later unusable value into an environment explicitly named unresolved", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      try {
        await expect(store.visitTestResult(raw("a", "unresolved"), { readerId })).rejects.toThrow(
          /reserved environment id "unresolved"/,
        );
        await store.visitTestResult(raw("b", "!!!"), { readerId });

        expect((await store.allTestResults()).map(({ environment }) => environment)).toEqual(["unresolved"]);
      } finally {
        warn.mockRestore();
      }
    });

    it("should not treat results matched by a static matcher as dynamic after restore", async () => {
      const config = {
        environmentsConfig: {
          a_b: {
            matcher: ({ labels }: { labels: { name: string; value?: string }[] }) =>
              labels.some(({ value }) => value === "a_b"),
          },
        },
        dynamicEnvironments: hostResolver,
      };
      const source = new DefaultAllureStore(config);
      const target = new DefaultAllureStore(config);

      await source.visitTestResult(raw("a", "a_b"), { readerId });
      await target.restoreState(source.dumpState());
      await target.visitTestResult(raw("b", "a.b"), { readerId });

      const byName = Object.fromEntries((await target.allTestResults()).map((tr) => [tr.name, tr.environment]));

      expect(byName).toEqual({ a: "a_b", b: "a_b" });
    });

    it("should keep rejecting colliding values after dump and restore", async () => {
      const source = new DefaultAllureStore({ dynamicEnvironments: hostResolver });
      const target = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      await source.visitTestResult(raw("a", "a.b"), { readerId });
      await target.restoreState(source.dumpState());

      await expect(target.visitTestResult(raw("b", "a b"), { readerId })).rejects.toThrow(
        /both normalized to the environment id "a_b"/,
      );
      await target.visitTestResult(raw("c", "a.b"), { readerId });

      expect(await target.allTestResults()).toHaveLength(2);
    });

    it("should put a value which can not be turned into an id into unresolved and warn once per value", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      try {
        await store.visitTestResult(raw("a", "!!!"), { readerId });
        await store.visitTestResult(raw("b", "!!!"), { readerId });
        await store.visitTestResult(raw("c", "???"), { readerId });

        const results = await store.allTestResults();

        expect(results.map(({ environment }) => environment)).toEqual(["unresolved", "unresolved", "unresolved"]);
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls[0][0]).toContain('"!!!"');
        expect(warn.mock.calls[1][0]).toContain('"???"');
      } finally {
        warn.mockRestore();
      }
    });

    it("should keep results without the label in default and put a label with a non-matching pattern into unresolved", async () => {
      const store = new DefaultAllureStore({
        dynamicEnvironments: createDynamicEnvironmentResolver({ label: "host", pattern: /^srv\d+/ }),
      });

      await store.visitTestResult(raw("a", "srv1.example.com"), { readerId });
      await store.visitTestResult(raw("b", "db1.example.com"), { readerId });
      await store.visitTestResult(raw("c"), { readerId });

      const byName = Object.fromEntries((await store.allTestResults()).map((tr) => [tr.name, tr.environment]));

      expect(byName).toEqual({ a: "srv1", b: "unresolved", c: "default" });
    });

    it("should not require unresolved to be listed in allowedEnvironments", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const store = new DefaultAllureStore({ allowedEnvironments: ["alpha"], dynamicEnvironments: hostResolver });

      try {
        await store.visitTestResult(raw("a", "!!!"), { readerId });

        expect((await store.allTestResults())[0].environment).toBe("unresolved");
      } finally {
        warn.mockRestore();
      }
    });

    it("should reject a resolver which returns a non-string id", async () => {
      const store = new DefaultAllureStore({ dynamicEnvironments: () => 42 as unknown as string });

      await expect(store.visitTestResult(raw("a"), { readerId })).rejects.toThrow(
        /dynamic environment resolver returned an invalid environment id/,
      );
    });

    it("should warn once when too many dynamic environments are created", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const store = new DefaultAllureStore({ dynamicEnvironments: hostResolver });

      try {
        for (let i = 0; i <= 52; i++) {
          await store.visitTestResult(raw(`t${i}`, `host${i}`), { readerId });
        }

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain("more than 50 dynamic environments");
      } finally {
        warn.mockRestore();
      }
    });
  });

  it("should return test results for given environment", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => !!labels.find(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const rawTr1: RawTestResult = {
      name: "test result 1",
      labels: [
        {
          name: "env",
          value: "foo",
        },
      ],
    };
    const rawTr2: RawTestResult = {
      name: "test result 2",
      labels: [
        {
          name: "env",
          value: "bar",
        },
      ],
    };

    await store.visitTestResult(rawTr1, { readerId });
    await store.visitTestResult(rawTr2, { readerId });

    expect(await store.testResultsByEnvironment("foo")).toEqual([
      expect.objectContaining({
        name: rawTr1.name,
      }),
    ]);
    expect(await store.testResultsByEnvironment("default")).toEqual([
      expect.objectContaining({
        name: rawTr2.name,
      }),
    ]);
    expect(await store.testResultsByEnvironment("  default  ")).toEqual([
      expect.objectContaining({
        name: rawTr2.name,
      }),
    ]);
  });

  it("should return an empty array for unknown environment", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: () => true,
        },
      },
    });
    const result = await store.testResultsByEnvironment("unknown");

    expect(result).toEqual([]);
  });

  it("should return all test env groups", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => !!labels.find(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const rawTr1: RawTestResult = {
      name: "test result 1",
      fullName: "test result 1",
      status: "passed",
      testId: "test result id 1",
      labels: [
        {
          name: "env",
          value: "foo",
        },
      ],
    };
    const rawTr2: RawTestResult = {
      name: "test result 1",
      fullName: "test result 1",
      status: "failed",
      testId: "test result id 1",
      labels: [],
    };
    const rawTr3: RawTestResult = {
      name: "test result 2",
      fullName: "test result 2",
      testId: "test result id 2",
      status: "passed",
      labels: [
        {
          name: "env",
          value: "bar",
        },
      ],
    };

    await store.visitTestResult(rawTr1, { readerId });
    await store.visitTestResult(rawTr2, { readerId });
    await store.visitTestResult(rawTr3, { readerId });
    await store.visitTestResult({ name: "without a test case ID or full name" }, { readerId });

    const [tr1, tr2, tr3] = await store.allTestResults({ includeRetries: true });
    const result = await store.allTestEnvGroups();

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: calculateRetryHash({ testCaseHash: tr1.testCaseHash, parametersHash: tr1.parametersHash }),
      testResultsByEnv: {
        foo: tr1.id,
        default: tr2.id,
      },
    });
    expect(result[1]).toEqual({
      id: calculateRetryHash({ testCaseHash: tr3.testCaseHash, parametersHash: tr3.parametersHash }),
      testResultsByEnv: {
        default: tr3.id,
      },
    });
  });

  it("should link each environment to its latest attempt whatever order the results come in", async () => {
    const store = new DefaultAllureStore({
      dynamicEnvironments: createDynamicEnvironmentResolver({ label: "browser" }),
    });
    const attempt = (uuid: string, browser: string, start: number): RawTestResult => ({
      uuid,
      name: "login",
      fullName: "suite.login",
      start,
      labels: [{ name: "browser", value: browser }],
    });

    await store.visitTestResult(attempt("chrome", "chrome", 1500), { readerId });
    await store.visitTestResult(attempt("latest", "firefox", 2000), { readerId });
    await store.visitTestResult(attempt("old", "firefox", 1000), { readerId });

    const [group] = await store.allTestEnvGroups();

    expect({ ...group.testResultsByEnv }).toEqual({ chrome: md5("chrome"), firefox: md5("latest") });

    const testResults = await store.allTestResults({
      includeRetries: true,
      filter: ({ id }) => id !== md5("latest"),
    });
    const [filteredGroup] = await store.allTestEnvGroups(testResults);

    expect({ ...filteredGroup.testResultsByEnv }).toEqual({ chrome: md5("chrome"), firefox: md5("old") });
  });

  it("should link the current attempt when restored attempts tie on start time and have no ingest order", async () => {
    const source = new DefaultAllureStore();

    await source.visitTestResult({ uuid: "first", name: "login", fullName: "suite.login", start: 1000 }, { readerId });
    await source.visitTestResult({ uuid: "second", name: "login", fullName: "suite.login", start: 1000 }, { readerId });

    const store = new DefaultAllureStore();

    await store.restoreState({ ...source.dumpState(), testResultIdsIngestOrder: [] });

    const [current] = await store.allTestResults();
    const [group] = await store.allTestEnvGroups();

    expect({ ...group.testResultsByEnv }).toEqual({ default: current.id });
  });

  it("should link the latest attempt among results that another store holds", async () => {
    const source = new DefaultAllureStore();

    await source.visitTestResult({ uuid: "latest", name: "login", fullName: "suite.login", start: 2000 }, { readerId });
    await source.visitTestResult({ uuid: "old", name: "login", fullName: "suite.login", start: 1000 }, { readerId });

    const testResults = await source.allTestResults({ includeRetries: true });
    const [group] = await new DefaultAllureStore().allTestEnvGroups(testResults);

    expect({ ...group.testResultsByEnv }).toEqual({ default: md5("latest") });
  });

  it("should keep parameter variants in separate environment-neutral groups", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        foo: {
          matcher: ({ labels }) => labels.some(({ name, value }) => name === "env" && value === "foo"),
        },
      },
    });
    const testResult = (parameter: string, environment: "default" | "foo"): RawTestResult => ({
      name: "parameterized test",
      fullName: "parameterized test",
      status: "passed",
      testId: "parameterized-test",
      parameters: [{ name: "browser", value: parameter }],
      labels: environment === "foo" ? [{ name: "env", value: "foo" }] : [],
    });

    await store.visitTestResult(testResult("chrome", "default"), { readerId });
    await store.visitTestResult(testResult("chrome", "foo"), { readerId });
    await store.visitTestResult(testResult("firefox", "default"), { readerId });
    await store.visitTestResult(testResult("firefox", "foo"), { readerId });

    const results = await store.allTestResults({ includeRetries: true });
    const resultByParameterAndEnvironment = new Map(
      results.map((result) => [`${result.parameters[0]?.value}-${result.environment ?? "default"}`, result]),
    );
    const groups = await store.allTestEnvGroups();

    expect(groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: calculateRetryHash({
            testCaseHash: resultByParameterAndEnvironment.get("chrome-default")?.testCaseHash,
            parametersHash: calculateParametersHash([{ name: "browser", value: "chrome" }]),
          }),
          testResultsByEnv: {
            default: resultByParameterAndEnvironment.get("chrome-default")?.id,
            foo: resultByParameterAndEnvironment.get("chrome-foo")?.id,
          },
        }),
        expect.objectContaining({
          id: calculateRetryHash({
            testCaseHash: resultByParameterAndEnvironment.get("firefox-default")?.testCaseHash,
            parametersHash: calculateParametersHash([{ name: "browser", value: "firefox" }]),
          }),
          testResultsByEnv: {
            default: resultByParameterAndEnvironment.get("firefox-default")?.id,
            foo: resultByParameterAndEnvironment.get("firefox-foo")?.id,
          },
        }),
      ]),
    );
    expect(groups).toHaveLength(2);
  });
});

describe("visitGlobals", () => {
  it("should add global errors", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [
        { message: "Setup failed", trace: "Error at setup.js:10" },
        { message: "Teardown failed", trace: "Error at teardown.js:5" },
      ],
      attachments: [],
    };

    await store.visitGlobals(globals);

    const errors = await store.allGlobalErrors();

    expect(errors).toHaveLength(2);
    expect(errors).toEqual([
      { message: "Setup failed", trace: "Error at setup.js:10", environment: "default" },
      { message: "Teardown failed", trace: "Error at teardown.js:5", environment: "default" },
    ]);
    expect(await store.allGlobalErrorsByEnv()).toEqual({
      default: [
        { message: "Setup failed", trace: "Error at setup.js:10", environment: "default" },
        { message: "Teardown failed", trace: "Error at teardown.js:5", environment: "default" },
      ],
    });
  });

  it("should add global attachments", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [],
      attachments: [
        { name: "log file", originalFileName: "global-log.txt", contentType: "text/plain" } as RawTestAttachment,
        { name: "screenshot", originalFileName: "global-screen.png", contentType: "image/png" } as RawTestAttachment,
      ],
    };

    await store.visitGlobals(globals);

    const attachments = await store.allGlobalAttachments();

    expect(attachments).toHaveLength(2);
    expect(attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: md5("default:global-log.txt"),
          name: "log file",
          originalFileName: "global-log.txt",
          ext: ".txt",
          contentType: "text/plain",
          used: true,
          missed: true,
          environment: "default",
        }),
        expect.objectContaining({
          id: md5("default:global-screen.png"),
          name: "screenshot",
          originalFileName: "global-screen.png",
          ext: ".png",
          contentType: "image/png",
          used: true,
          missed: true,
          environment: "default",
        }),
      ]),
    );
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      default: expect.arrayContaining([
        expect.objectContaining({ originalFileName: "global-log.txt", environment: "default" }),
        expect.objectContaining({ originalFileName: "global-screen.png", environment: "default" }),
      ]),
    });
  });

  it("should use originalFileName as name when name is not provided", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [],
      attachments: [{ originalFileName: "output.log" } as RawTestAttachment],
    };

    await store.visitGlobals(globals);

    const [attachment] = await store.allGlobalAttachments();

    expect(attachment).toMatchObject({
      name: "output.log",
      originalFileName: "output.log",
    });
  });

  it("should add both errors and attachments at the same time", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [{ message: "Something went wrong" }],
      attachments: [
        { name: "debug log", originalFileName: "debug.txt", contentType: "text/plain" } as RawTestAttachment,
      ],
    };

    await store.visitGlobals(globals);

    const errors = await store.allGlobalErrors();
    const attachments = await store.allGlobalAttachments();

    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual({ message: "Something went wrong", environment: "default" });
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      name: "debug log",
      originalFileName: "debug.txt",
      environment: "default",
    });
  });

  it("should accumulate globals across multiple calls", async () => {
    const store = new DefaultAllureStore();

    await store.visitGlobals({
      errors: [{ message: "Error 1" }],
      attachments: [{ originalFileName: "file1.txt" } as RawTestAttachment],
    });
    await store.visitGlobals({
      errors: [{ message: "Error 2" }],
      attachments: [{ originalFileName: "file2.txt" } as RawTestAttachment],
    });

    const errors = await store.allGlobalErrors();
    const attachments = await store.allGlobalAttachments();

    expect(errors).toHaveLength(2);
    expect(errors[0]).toEqual({ message: "Error 1", environment: "default" });
    expect(errors[1]).toEqual({ message: "Error 2", environment: "default" });
    expect(attachments).toHaveLength(2);
  });

  it("should handle empty globals", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [],
      attachments: [],
    };

    await store.visitGlobals(globals);

    const errors = await store.allGlobalErrors();
    const attachments = await store.allGlobalAttachments();

    expect(errors).toHaveLength(0);
    expect(attachments).toHaveLength(0);
  });

  it("should reset process globals without removing reader or runtime globals", async () => {
    const realtime = new RealtimeChannel();
    const store = new DefaultAllureStore({
      realtimeSubscriber: realtime.subscriber,
      realtimeDispatcher: realtime.dispatcher,
    });
    const runtimeAttachment = new BufferResultFile(Buffer.from("runtime"), "runtime.txt");
    const processAttachment = new BufferResultFile(Buffer.from("stderr"), "stderr.txt");

    await store.visitGlobals({
      errors: [{ message: "Reader error" }],
      attachments: [],
    });
    realtime.dispatcher.sendGlobalAttachment(runtimeAttachment, "Runtime attachment");
    realtime.dispatcher.sendProcessGlobalError({ message: "Process error" });
    realtime.dispatcher.sendProcessGlobalAttachment(processAttachment, "stderr");

    const processAttachmentLink = (await store.allGlobalAttachments()).find(({ name }) => name === "stderr");

    expect(await store.allGlobalErrors()).toEqual([
      { message: "Reader error", environment: "default" },
      { message: "Process error", environment: "default" },
    ]);
    expect(await store.allGlobalAttachments()).toHaveLength(2);
    expect(await store.allGlobalErrorsByEnv()).toEqual({
      default: [
        { message: "Reader error", environment: "default" },
        { message: "Process error", environment: "default" },
      ],
    });

    realtime.dispatcher.sendProcessGlobalsReset();

    expect(await store.allGlobalErrors()).toEqual([{ message: "Reader error", environment: "default" }]);
    expect(await store.allGlobalAttachments()).toEqual([
      expect.objectContaining({
        name: "Runtime attachment",
        originalFileName: "runtime.txt",
      }),
    ]);
    expect(await store.allGlobalErrorsByEnv()).toEqual({
      default: [{ message: "Reader error", environment: "default" }],
    });
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      default: [
        expect.objectContaining({
          name: "Runtime attachment",
          originalFileName: "runtime.txt",
        }),
      ],
    });
    expect(await store.attachmentContentById(processAttachmentLink!.id)).toBeUndefined();
  });

  it("should make global attachments available in allAttachments", async () => {
    const store = new DefaultAllureStore();
    const globals: RawGlobals = {
      errors: [],
      attachments: [
        { name: "global log", originalFileName: "global.txt", contentType: "text/plain" } as RawTestAttachment,
      ],
    };

    await store.visitGlobals(globals);

    const allAttachments = await store.allAttachments({ includeUnused: true, includeMissed: true });

    expect(allAttachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "global log",
          originalFileName: "global.txt",
          used: true,
        }),
      ]),
    );
  });

  it("should include global attachments and errors in dump state", async () => {
    const store = new DefaultAllureStore();

    await store.visitGlobals({
      errors: [{ message: "Global error" }],
      attachments: [{ name: "log", originalFileName: "global.log", contentType: "text/plain" } as RawTestAttachment],
    });

    const dump = store.dumpState();

    expect(dump.globalAttachmentIds).toHaveLength(1);
    expect(dump.globalErrors).toHaveLength(1);
    expect(dump.globalErrors[0]).toEqual({ message: "Global error", environment: "default" });

    const attachmentId = dump.globalAttachmentIds[0];

    expect(dump.attachments[attachmentId]).toMatchObject({
      name: "log",
      originalFileName: "global.log",
      environment: "default",
    });
  });

  it("should preserve explicit global environments and group globals by environment id", async () => {
    const store = new DefaultAllureStore({
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => true,
        },
      },
      allowedEnvironments: ["qa_env"],
    });

    await store.visitGlobals({
      errors: [{ message: "Global error", environment: "qa_env" }],
      attachments: [
        {
          name: "log",
          originalFileName: "global.log",
          contentType: "text/plain",
          environment: "QA",
          type: "attachment",
        },
      ],
    });

    expect(await store.allGlobalErrors()).toEqual([{ message: "Global error", environment: "QA" }]);
    expect(await store.allGlobalErrorsByEnv()).toEqual({
      qa_env: [{ message: "Global error", environment: "QA" }],
    });
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      qa_env: [
        expect.objectContaining({
          originalFileName: "global.log",
          environment: "QA",
        }),
      ],
    });
  });

  it("should keep global attachments with the same file name distinct across environments", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => false,
        },
        prod_env: {
          name: "Prod",
          matcher: () => false,
        },
      },
      allowedEnvironments: ["qa_env", "prod_env"],
    });
    const qaAttachmentFile = {
      getOriginalFileName: () => "global.log",
      getExtension: () => ".log",
      getContentType: () => "text/plain",
      getContentLength: () => 101,
    };
    const prodAttachmentFile = {
      getOriginalFileName: () => "global.log",
      getExtension: () => ".log",
      getContentType: () => "text/plain",
      getContentLength: () => 202,
    };
    const onGlobalAttachmentCallback = mockRealtimeSubscriber.onGlobalAttachment.mock.calls[0][0];

    await onGlobalAttachmentCallback({ attachment: qaAttachmentFile, environment: "qa_env" });
    await onGlobalAttachmentCallback({ attachment: prodAttachmentFile, environment: "prod_env" });

    const attachmentsByEnv = await store.allGlobalAttachmentsByEnv();
    const qaAttachment = attachmentsByEnv.qa_env[0];
    const prodAttachment = attachmentsByEnv.prod_env[0];

    expect(qaAttachment.id).toBe(md5("qa_env:global.log"));
    expect(prodAttachment.id).toBe(md5("prod_env:global.log"));
    expect(qaAttachment.id).not.toBe(prodAttachment.id);
    expect(await store.attachmentContentById(qaAttachment.id)).toBe(qaAttachmentFile);
    expect(await store.attachmentContentById(prodAttachment.id)).toBe(prodAttachmentFile);
  });

  it("should link existing attachment content when globals are visited after files", async () => {
    const store = new DefaultAllureStore();
    const resultFile = {
      getOriginalFileName: () => "global.log",
      getExtension: () => ".log",
      getContentType: () => "text/plain",
      getContentLength: () => 123,
    };

    await store.visitAttachmentFile(resultFile as any);
    await store.visitGlobals({
      errors: [],
      attachments: [{ originalFileName: "global.log", name: "global", type: "attachment" }],
    });

    const [attachment] = await store.allGlobalAttachments();

    expect(attachment.missed).toBe(false);
    expect(await store.attachmentContentById(attachment.id)).toBe(resultFile);
  });

  it("should link existing global attachments when files are visited after globals", async () => {
    const store = new DefaultAllureStore();
    const resultFile = {
      getOriginalFileName: () => "global.log",
      getExtension: () => ".log",
      getContentType: () => "text/plain",
      getContentLength: () => 123,
    };

    await store.visitGlobals({
      errors: [],
      attachments: [{ originalFileName: "global.log", name: "global", type: "attachment" }],
    });
    await store.visitAttachmentFile(resultFile as any);

    const [attachment] = await store.allGlobalAttachments();

    expect(attachment.missed).toBe(false);
    expect(await store.attachmentContentById(attachment.id)).toBe(resultFile);
  });

  it("should inherit forced environment for globals without explicit environment", async () => {
    const store = new DefaultAllureStore({
      environment: "qa_env",
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => true,
        },
      },
      allowedEnvironments: ["qa_env"],
    });

    await store.visitGlobals({
      errors: [{ message: "Global error" }],
      attachments: [{ originalFileName: "global.log", type: "attachment" }],
    });

    expect(await store.allGlobalErrorsByEnv()).toEqual({
      qa_env: [{ message: "Global error", environment: "QA" }],
    });
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      qa_env: [
        expect.objectContaining({
          originalFileName: "global.log",
          environment: "QA",
        }),
      ],
    });
  });

  it("should not validate globals assigned to environments outside allowedEnvironments during live ingestion", async () => {
    const store = new DefaultAllureStore({
      allowedEnvironments: ["qa_env"],
    });

    await expect(
      store.visitGlobals({
        errors: [{ message: "Global error", environment: "prod_env" }],
        attachments: [{ originalFileName: "global.log", type: "attachment", environment: "prod_env" }],
      }),
    ).resolves.toBeUndefined();

    expect(await store.allGlobalErrorsByEnv()).toEqual({
      prod_env: [{ message: "Global error", environment: "prod_env" }],
    });
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      prod_env: [expect.objectContaining({ originalFileName: "global.log", environment: "prod_env" })],
    });
  });

  it("should fall back invalid explicit global environments to default", async () => {
    const store = new DefaultAllureStore();

    await store.visitGlobals({
      errors: [{ message: "Global error", environment: "" }],
      attachments: [{ originalFileName: "global.log", type: "attachment", environment: "" }],
    });

    expect(await store.allGlobalErrors()).toEqual([{ message: "Global error", environment: "default" }]);
    expect(await store.allGlobalErrorsByEnv()).toEqual({
      default: [{ message: "Global error", environment: "default" }],
    });
    expect(await store.allGlobalAttachments()).toEqual([
      expect.objectContaining({
        originalFileName: "global.log",
        environment: "default",
      }),
    ]);
    expect(await store.allGlobalAttachmentsByEnv()).toEqual({
      default: [expect.objectContaining({ originalFileName: "global.log", environment: "default" })],
    });
  });
});

describe("variables", () => {
  it("should return all report variables", async () => {
    const fixture = {
      foo: "bar",
    };
    const store = new DefaultAllureStore({
      reportVariables: fixture,
    });
    const result = await store.allVariables();

    expect(result).toEqual(fixture);
  });

  it("should return empty object when variables aren't provided", async () => {
    const store = new DefaultAllureStore();
    const result = await store.allVariables();

    expect(result).toEqual({});
  });

  it("should return variables for a specific environment, including report-wide variables", async () => {
    const fixtures = {
      report: {
        foo: "bar",
      },
      env: {
        bar: "baz",
      },
    };
    const store = new DefaultAllureStore({
      reportVariables: fixtures.report,
      environmentsConfig: {
        foo: {
          variables: fixtures.env,
          matcher: () => true,
        },
      },
    });
    const result = await store.envVariables("foo");

    expect(result).toEqual({
      ...fixtures.report,
      ...fixtures.env,
    });
  });

  it("should return report-wide variables for the default environment", async () => {
    const fixture = {
      foo: "bar",
    };
    const store = new DefaultAllureStore({
      reportVariables: fixture,
    });
    const result = await store.envVariables("default");

    expect(result).toEqual(fixture);
  });
});

describe("dump state", () => {
  const incoming = { id: "incoming", name: "incoming", fullName: "suite.incoming", status: "passed" };
  const withResult = (fields: object) => ({ testResults: { incoming: { ...incoming, ...fields } } });

  it.each([
    ["parameters", withResult({ parameters: {} })],
    ["ingest order", { testResultIdsIngestOrder: {} }],
    ["test attachments", { indexAttachmentByTestResult: { incoming: {} } }],
    ["fixture attachments", { indexAttachmentByFixture: { fixture: {} } }],
    ["fixture index", { indexFixturesByTestResult: { incoming: {} } }],
    ["metadata", { metadata: null }],
    ["attachment", { attachments: { file: null } }],
    ["environments", { environments: [null] }],
    ["test case ID", { testCases: { incoming: { fullName: incoming.fullName, allureId: 123 } } }],
    ["inline test case ID", withResult({ testCase: { allureId: 123 } })],
    ["inline test case", withResult({ testCase: "case" })],
    ["external ID", withResult({ testCase: { externalId: ["case"] } })],
    ["test result", { testResults: { incoming: "test" } }],
    ["global attachment IDs", { globalAttachmentIds: {} }],
    ["global errors", { globalErrors: null }],
    ["global error entry", { globalErrors: [null] }],
    ["fixtures", { fixtures: null }],
    ["fixture entry", { fixtures: { setup: null } }],
    ["fixture steps", { fixtures: { setup: { steps: {} } } }],
    ["nested steps", withResult({ steps: [{ type: "step", steps: [null] }] })],
    ["attachment step", withResult({ steps: [{ type: "attachment" }] })],
  ] as const)("preserves accepted results and their issue links after a dump with malformed %s", async (_, fields) => {
    const store = new DefaultAllureStore({
      resolutionsConfig: {
        links: { jira: { urlTemplate: "https://example.org/%s" } },
        rules: [{ resolution: "issue", issue: { id: "SHOP-1", type: "jira" }, testCaseId: [md5("existing")] }],
      },
    });
    await store.visitTestResult({ name: "existing", testId: "existing", status: "failed" }, { readerId });
    const [existing] = await store.allTestResults();
    const before = structuredClone(store.dumpState());
    const dump = { ...new DefaultAllureStore().dumpState(), testResults: { incoming }, ...fields };

    await expect(store.restoreState(dump as unknown as AllureStoreDump)).rejects.toThrow(TypeError);

    expect(store.dumpState()).toEqual(before);
    await expect(store.resolutionIssueByTestResultId(existing.id)).resolves.toMatchObject({ id: "SHOP-1" });
    await expect(store.testResultsByResolutionIssueId("SHOP-1")).resolves.toEqual([existing]);
  });

  it("keeps the original attachment and results when reading a restored file fails", async () => {
    const store = new DefaultAllureStore();
    const file = new BufferResultFile(Buffer.from("original"), "note.txt");
    const attachment: RawTestAttachment = { type: "attachment", originalFileName: file.getOriginalFileName() };
    const id = md5(file.getOriginalFileName());
    await store.visitAttachmentFile(file);
    await store.visitTestResult({ name: "first", steps: [attachment] }, { readerId });
    const before = structuredClone(store.dumpState());

    const source = new DefaultAllureStore();
    await source.visitTestResult({ name: "second", steps: [attachment] }, { readerId });
    const replacement = new BufferResultFile(Buffer.from("replacement"), "note.txt");
    vi.spyOn(replacement, "getContentLength").mockImplementation(() => {
      throw new Error("cannot stat restored file");
    });

    await expect(store.restoreState(source.dumpState(), { [id]: replacement })).rejects.toThrow(
      "cannot stat restored file",
    );
    expect(store.dumpState()).toEqual(before);
    await expect(store.attachmentContentById(id)).resolves.toBe(file);
  });

  it("appends large restored indexes in order and skips unknown references", async () => {
    const store = new DefaultAllureStore();
    const attachment = (originalFileName: string): RawTestAttachment => ({ type: "attachment", originalFileName });
    await store.visitTestResult({ uuid: "same", steps: [attachment("first")] }, { readerId });
    const source = new DefaultAllureStore();
    await source.visitTestResult({ uuid: "same", steps: [attachment("second"), attachment("last")] }, { readerId });
    const dump = source.dumpState();
    const id = md5("same");
    const [second, last] = dump.indexAttachmentByTestResult[id];
    dump.indexAttachmentByTestResult[id] = [...Array<string>(150_000).fill(second), "unknown", last];

    await store.restoreState(dump);

    const links = await store.attachmentsByTrId(id);
    expect(links).toHaveLength(150_002);
    expect(links[0].id).toBe(md5("first"));
    expect(links.slice(1, -1).every((link) => link.id === second)).toBe(true);
    expect(links.at(-1)?.id).toBe(last);
  });

  it("should allow to dump store state", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "full test result 1",
      status: "passed",
      testId: "test-id-1",
    };
    const tr2: RawTestResult = {
      name: "test result 2",
      fullName: "full test result 2",
      status: "failed",
      testId: "test-id-2",
    };

    await store.visitTestResult(tr1, { readerId });
    await store.visitTestResult(tr2, { readerId });

    const attachmentFile = new BufferResultFile(Buffer.from("test content"), "attachment.txt");
    const attachmentId = md5(attachmentFile.getOriginalFileName());

    await store.visitAttachmentFile(attachmentFile);

    const testResults = await store.allTestResults();
    const attachments = await store.allAttachments({
      includeMissed: false,
      includeUnused: true,
    });
    const dump = store.dumpState();

    testResults.forEach((tr) => {
      dump.testResults[tr.id] = tr;
    });
    attachments.forEach((attachment) => {
      dump.attachments[attachment.id] = attachment;
    });

    expect(dump).toBeDefined();
    expect(Object.keys(dump.testResults).length).toBe(2);
    expect(Object.keys(dump.attachments).length).toBe(1);
    expect(dump.attachments[attachmentId]).toBeDefined();
    expect(dump.environments).toContainEqual({ id: "default", name: "default" });
    expect(dump.reportVariables).toEqual({});
    expect(dump.indexAttachmentByTestResult).toBeDefined();
    expect(dump.indexTestResultByRetryHash).toBeDefined();
    expect(dump.indexTestResultByTestCase).toBeDefined();
    expect(dump.indexTestResultByResolutionIssue).toBeDefined();
    expect(dump.indexAttachmentByFixture).toBeDefined();
    expect(dump.indexFixturesByTestResult).toBeDefined();
    expect(dump.resolutionIssues).toBeDefined();
    expect(dump.qualityGateResults).toEqual([]);
  });

  it("should include globalAttachments and globalErrors in dump state", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const tr1: RawTestResult = {
      name: "test result 1",
      fullName: "full test result 1",
      status: "passed",
      testId: "test-id-1",
    };

    await store.visitTestResult(tr1, { readerId });

    const globalError1 = {
      message: "Global setup error",
      trace: "Error stack trace 1",
      environment: "default",
    };
    const globalError2 = {
      message: "Global teardown error",
      trace: "Error stack trace 2",
      environment: "default",
    };
    const onGlobalErrorCallback = mockRealtimeSubscriber.onGlobalError.mock.calls[0][0];

    await onGlobalErrorCallback(globalError1);
    await onGlobalErrorCallback(globalError2);

    const mockGlobalAttachmentFile1 = {
      getOriginalFileName: () => "global-log.txt",
      getExtension: () => ".txt",
      getContentType: () => "text/plain",
      getContentLength: () => 100,
    };
    const mockGlobalAttachmentFile2 = {
      getOriginalFileName: () => "global-screenshot.png",
      getExtension: () => ".png",
      getContentType: () => "image/png",
      getContentLength: () => 2048,
    };
    const onGlobalAttachmentCallback = mockRealtimeSubscriber.onGlobalAttachment.mock.calls[0][0];

    await onGlobalAttachmentCallback({ attachment: mockGlobalAttachmentFile1 });
    await onGlobalAttachmentCallback({ attachment: mockGlobalAttachmentFile2 });

    const dump = store.dumpState();

    expect(dump.globalAttachmentIds).toHaveLength(2);
    expect((dump.attachments[dump.globalAttachmentIds[0]] as AttachmentLinkLinked).name).toBe("global-log.txt");
    expect((dump.attachments[dump.globalAttachmentIds[1]] as AttachmentLinkLinked).name).toBe("global-screenshot.png");
    expect(dump.globalErrors).toHaveLength(2);
    expect(dump.globalErrors).toEqual([globalError1, globalError2]);
    expect(dump.qualityGateResults).toEqual([]);
  });

  it("should include qualityGateResults in dump state", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const qualityGateResult1 = qualityGateResult(
      "passed",
      "failed",
      { expected: 0, actual: 0, message: "No failed tests" },
      "default",
    );
    const qualityGateResult2 = qualityGateResult(
      "failed",
      "coverage",
      { expected: 100, actual: 80, message: "Coverage is below threshold" },
      "staging",
    );

    const onQualityGateResultsCallback = mockRealtimeSubscriber.onQualityGateResults.mock.calls[0][0];

    await onQualityGateResultsCallback([qualityGateResult1, qualityGateResult2]);

    const dump = store.dumpState();

    expect(dump.qualityGateResults).toHaveLength(2);
    expect(dump.qualityGateResults).toEqual([qualityGateResult1, qualityGateResult2]);
  });

  it("should include empty arrays for globalAttachments and globalErrors when none exist", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      status: "passed",
    };

    await store.visitTestResult(tr1, { readerId });

    const dump = store.dumpState();

    expect(dump.globalAttachmentIds).toEqual([]);
    expect(dump.globalErrors).toEqual([]);
    expect(dump.qualityGateResults).toEqual([]);
    expect(dump.indexAttachmentByTestResult).toBeDefined();
    expect(dump.indexTestResultByRetryHash).toBeDefined();
    expect(dump.indexTestResultByTestCase).toBeDefined();
    expect(dump.indexTestResultByResolutionIssue).toBeDefined();
    expect(dump.indexAttachmentByFixture).toBeDefined();
    expect(dump.indexFixturesByTestResult).toBeDefined();
    expect(dump.resolutionIssues).toBeDefined();
  });

  it("should restore globalAttachments and globalErrors from dump", async () => {
    const globalAttachment1 = {
      id: "global-attachment-1",
      originalFileName: "global-log.txt",
      contentType: "text/plain",
      ext: ".txt",
      used: false,
      missed: false,
      contentLength: 100,
      environment: "default",
    };
    const globalAttachment2 = {
      id: "global-attachment-2",
      originalFileName: "global-screenshot.png",
      contentType: "image/png",
      ext: ".png",
      used: false,
      missed: false,
      contentLength: 2048,
      environment: "default",
    };
    const globalError1 = {
      message: "Global setup error",
      trace: "Error stack trace 1",
    };
    const globalError2 = {
      message: "Global teardown error",
      trace: "Error stack trace 2",
    };
    const testResult = {
      id: "test-result-id",
      name: "test result",
      fullName: "test result",
      status: "passed",
    };
    const dump = {
      testResults: {
        "test-result-id": testResult,
      },
      attachments: {
        [globalAttachment1.id]: globalAttachment1,
        [globalAttachment2.id]: globalAttachment2,
      },
      testCases: {},
      fixtures: {},
      environments: ["default"],
      reportVariables: {},
      globalAttachmentIds: [globalAttachment1.id, globalAttachment2.id],
      globalErrors: [globalError1, globalError2],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    const store = new DefaultAllureStore();

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const restoredGlobalAttachments = await store.allGlobalAttachments();
    const restoredGlobalErrors = await store.allGlobalErrors();
    const restoredQualityGateResults = await store.qualityGateResults();
    const testResults = await store.allTestResults();

    expect(restoredGlobalAttachments).toHaveLength(2);
    expect(restoredGlobalAttachments).toEqual([globalAttachment1, globalAttachment2]);
    expect(restoredGlobalErrors).toHaveLength(2);
    expect(restoredGlobalErrors).toEqual([globalError1, globalError2]);
    expect(restoredQualityGateResults).toEqual([]);
    expect(testResults).toHaveLength(1);
  });

  it("should relink restored test body attachment steps to restored attachment content", async () => {
    const attachmentId = md5("datatable.tsv");
    const staleStepLink = {
      id: attachmentId,
      originalFileName: "datatable.tsv",
      name: "Data table",
      contentType: "text/tab-separated-values",
      ext: ".tsv",
      used: true,
      missed: true,
    };
    const dumpAttachment = {
      ...staleStepLink,
      contentLength: undefined,
    };
    const dump = {
      testResults: {
        "test-result-id": {
          id: "test-result-id",
          name: "test result",
          fullName: "test result",
          status: "passed",
          steps: [
            {
              name: "Given I have following user details",
              status: "passed",
              parameters: [],
              steps: [
                {
                  type: "attachment",
                  link: staleStepLink,
                },
              ],
              type: "step",
            },
          ],
        },
      },
      attachments: {
        [attachmentId]: dumpAttachment,
      },
      testCases: {},
      fixtures: {},
      environments: ["default"],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [],
      indexAttachmentByTestResult: {
        "test-result-id": [attachmentId],
      },
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };
    const attachmentContent = new BufferResultFile(Buffer.from("name\tvalue", "utf-8"), "datatable.tsv");
    const store = new DefaultAllureStore();

    await store.restoreState(dump as unknown as AllureStoreDump, {
      [attachmentId]: attachmentContent,
    });

    const [testResult] = await store.allTestResults();
    const [indexedAttachment] = await store.attachmentsByTrId("test-result-id");
    const [step] = testResult.steps;
    const [attachmentStep] = step.type === "step" ? step.steps : [];

    expect(indexedAttachment).toMatchObject({
      missed: false,
      contentLength: 10,
    });
    expect(attachmentStep).toMatchObject({
      link: {
        missed: false,
        contentLength: 10,
      },
      type: "attachment",
    });
    expect(attachmentStep.type === "attachment" ? attachmentStep.link : undefined).toBe(indexedAttachment);
    expect(await store.attachmentContentById(attachmentId)).toBe(attachmentContent);
  });

  it("should append globalAttachments and globalErrors when restoring to existing store", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const initialError = {
      message: "Initial error",
      trace: "Initial stack trace",
      environment: "default",
    };
    const mockInitialAttachmentFile = {
      getOriginalFileName: () => "initial.log",
      getExtension: () => ".log",
      getContentType: () => "text/plain",
      getContentLength: () => 50,
    };
    const onGlobalErrorCallback = mockRealtimeSubscriber.onGlobalError.mock.calls[0][0];
    const onGlobalAttachmentCallback = mockRealtimeSubscriber.onGlobalAttachment.mock.calls[0][0];

    await onGlobalErrorCallback(initialError);
    await onGlobalAttachmentCallback({ attachment: mockInitialAttachmentFile });

    const dumpAttachment = {
      id: "dump-attachment",
      originalFileName: "dump.log",
      contentType: "text/plain",
      ext: ".log",
      used: false,
      missed: false,
      contentLength: 75,
    };
    const dumpError = {
      message: "Dump error",
      trace: "Dump stack trace",
      environment: "default",
    };
    const dump = {
      testResults: {},
      attachments: {
        [dumpAttachment.id]: dumpAttachment,
      },
      testCases: {},
      fixtures: {},
      environments: ["default"],
      reportVariables: {},
      globalAttachmentIds: [dumpAttachment.id],
      globalErrors: [dumpError],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const allGlobalAttachments = await store.allGlobalAttachments();
    const allGlobalErrors = await store.allGlobalErrors();

    expect(allGlobalAttachments).toHaveLength(2);
    expect(allGlobalAttachments.some((att) => att.name === "initial.log")).toBe(true);
    expect(allGlobalAttachments.some((att) => att.originalFileName === "dump.log")).toBe(true);
    expect(allGlobalErrors).toHaveLength(2);
    expect(allGlobalErrors).toContainEqual(initialError);
    expect(allGlobalErrors).toContainEqual(dumpError);
    expect(allGlobalErrors.find((error) => error.message === "Initial error")).toEqual(initialError);
    expect(allGlobalErrors.find((error) => error.message === "Dump error")).toEqual(dumpError);
  });

  it("should handle restoreState with missing globalAttachments and globalErrors gracefully", async () => {
    const dump = {
      testResults: {
        "test-result-id": {
          id: "test-result-id",
          name: "test result 1",
          status: "passed",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      environments: ["default"],
      reportVariables: {},
    };

    const store = new DefaultAllureStore();

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const restoredGlobalAttachments = await store.allGlobalAttachments();
    const restoredGlobalErrors = await store.allGlobalErrors();

    expect(restoredGlobalAttachments).toEqual([]);
    expect(restoredGlobalErrors).toEqual([]);

    const testResults = await store.allTestResults();

    expect(testResults).toHaveLength(1);
    expect(testResults[0].id).toBe("test-result-id");
  });

  it("should handle restoreState with missing index properties gracefully", async () => {
    const dump = {
      testResults: {
        "test-result-id": {
          id: "test-result-id",
          name: "test result 1",
          status: "passed",
          historyId: "history-1",
          testCase: { id: "test-case-1", name: "Test Case 1" },
          environment: "default",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      globalAttachments: [],
      globalErrors: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      // Missing new index properties to test graceful handling
      environments: ["default"],
      reportVariables: {},
    };

    const store = new DefaultAllureStore();

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const testResults = await store.allTestResults();

    expect(testResults).toHaveLength(1);
    expect(testResults[0] as TestResult & { historyId: string }).toMatchObject({
      id: "test-result-id",
      historyId: "history-1",
      testCaseHash: null,
      parametersHash: md5(""),
      environmentHash: null,
      retryHash: null,
    });

    const testResultsByTestCase = await store.testResultsByTcId("test-case-1");

    expect(testResultsByTestCase).toBeDefined();
  });

  it("should serialize absent canonical identity components as null", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult({ uuid: "dynamic-result", name: "dynamic result" }, { readerId });

    const [result] = await store.allTestResults();
    const serialized = JSON.parse(JSON.stringify(store.dumpState())).testResults[result.id];

    expect(serialized).toMatchObject({
      testCaseHash: null,
      parametersHash: md5(""),
      environmentHash: null,
      retryHash: null,
    });
  });

  it("should dump and restore index properties with actual data", async () => {
    const store = new DefaultAllureStore();
    const tr1: RawTestResult = {
      name: "test result 1",
      status: "passed",
      testId: "test-id-1",
      historyId: "history-1",
    };

    await store.visitTestResult(tr1, { readerId });

    const dump = store.dumpState();

    expect(dump.indexAttachmentByTestResult).toBeDefined();
    expect(dump.indexTestResultByRetryHash).toBeDefined();
    expect(dump.indexTestResultByTestCase).toBeDefined();
    expect(dump.indexAttachmentByFixture).toBeDefined();
    expect(dump.indexFixturesByTestResult).toBeDefined();
    expect(dump.resolutionIssues).toBeDefined();

    const newStore = new DefaultAllureStore();

    await newStore.restoreState(dump, {});

    const allTestResults = await newStore.allTestResults();

    expect(allTestResults).toHaveLength(1);
  });

  it("should recompute all identity hashes when restoring a dump", async () => {
    const sourceStore = new DefaultAllureStore();

    await sourceStore.visitTestResult(
      {
        name: "test result",
        testId: "test-case-id",
        parameters: [{ name: "argument", value: "value" }],
      },
      { readerId },
    );

    const dump = sourceStore.dumpState();
    const [dumpedTestResult] = Object.values(dump.testResults);

    dumpedTestResult.testCaseHash = "adapter-test-case-hash";
    dumpedTestResult.parametersHash = "adapter-parameters-hash";
    dumpedTestResult.environmentHash = "adapter-environment-hash";
    dumpedTestResult.retryHash = "adapter-retry-hash";

    const restoredStore = new DefaultAllureStore();

    await restoredStore.restoreState(dump, {});

    const [restoredTestResult] = await restoredStore.allTestResults();
    const testCaseHash = md5("test-case-id");
    const parametersHash = md5("argument:value");

    expect(restoredTestResult).toMatchObject({
      testCaseHash,
      parametersHash,
      retryHash: `${testCaseHash}.${parametersHash}`,
    });
    expect(restoredTestResult.environmentHash).toBeNull();
  });

  it.each([
    {
      name: "absent parameters",
      parameters: undefined,
    },
    {
      name: "invalid names, null values, and exclusions",
      parameters: [
        null,
        { name: null, value: "ignored" },
        { name: "", value: "ignored" },
        { name: "missing", value: null },
        { name: "excluded", value: "ignored", excluded: true },
      ],
    },
    {
      name: "hidden and masked raw values",
      parameters: [
        { name: "hidden", value: "hidden-value", hidden: true },
        { name: "masked", value: "masked-value", masked: true },
      ],
    },
    {
      name: "duplicate and same-name parameters",
      parameters: [
        { name: "argument", value: "second" },
        { name: "argument", value: "first" },
        { name: "argument", value: "first" },
      ],
    },
    {
      name: "UTF-8 parameter ordering",
      parameters: [
        { name: "😀", value: "value" },
        { name: "", value: "value" },
      ],
    },
  ])("should preserve canonical hashes through dump restore for $name", async ({ parameters }) => {
    const sourceStore = new DefaultAllureStore();

    await sourceStore.visitTestResult(
      {
        name: "test result",
        testId: "test-case-id",
        parameters: parameters as RawTestResult["parameters"],
        parametersHash: "adapter-parameters-hash",
      },
      { readerId },
    );

    const [sourceTestResult] = await sourceStore.allTestResults();
    const dump = sourceStore.dumpState();
    const [dumpedTestResult] = Object.values(dump.testResults);
    const restoredStore = new DefaultAllureStore();

    await restoredStore.restoreState(dump, {});

    const [restoredTestResult] = await restoredStore.allTestResults();

    expect(dumpedTestResult.parametersHash).toBe(sourceTestResult.parametersHash);
    expect(dumpedTestResult.retryHash).toBe(sourceTestResult.retryHash);
    expect(restoredTestResult.parametersHash).toBe(sourceTestResult.parametersHash);
    expect(restoredTestResult.retryHash).toBe(sourceTestResult.retryHash);
    expect(restoredTestResult.parametersHash).not.toBe("adapter-parameters-hash");
  });

  it("should rebuild retries per environment without a retry index", async () => {
    const dump = {
      testResults: {
        "tr-default-1": {
          id: "tr-default-1",
          name: "default old attempt",
          fullName: "default test",
          status: "failed",
          isRetry: true,
          testCase: { id: "tc-default", externalId: "tc-default", fullName: "default test" },
          parameters: [],
          environment: "default",
        },
        "tr-default-2": {
          id: "tr-default-2",
          name: "default latest attempt",
          fullName: "default test",
          status: "passed",
          testCase: { id: "tc-default", externalId: "tc-default", fullName: "default test" },
          parameters: [],
          environment: "default",
        },
        "tr-qa-1": {
          id: "tr-qa-1",
          name: "qa old attempt",
          fullName: "qa test",
          status: "failed",
          isRetry: true,
          testCase: { id: "tc-qa", externalId: "tc-qa", fullName: "qa test" },
          parameters: [],
          environment: "qa",
        },
        "tr-qa-2": {
          id: "tr-qa-2",
          name: "qa latest attempt",
          fullName: "qa test",
          status: "passed",
          testCase: { id: "tc-qa", externalId: "tc-qa", fullName: "qa test" },
          parameters: [],
          environment: "qa",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [
        { id: "default", name: "default" },
        { id: "qa", name: "QA" },
      ],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByRetryHash: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    const store = new DefaultAllureStore({
      environmentsConfig: {
        qa: {
          name: "QA",
          matcher: () => false,
        },
      },
    });

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    expect(await store.testResultsByEnvironmentId("default", { includeRetries: true })).toEqual([
      expect.objectContaining({ id: "tr-default-1" }),
      expect.objectContaining({ id: "tr-default-2" }),
    ]);
    expect(await store.testResultsByEnvironmentId("qa", { includeRetries: true })).toEqual([
      expect.objectContaining({ id: "tr-qa-1" }),
      expect.objectContaining({ id: "tr-qa-2" }),
    ]);
  });

  it("should preserve continuity for explicit ids after display name rename", async () => {
    const legacyHistoryResult = {
      id: "history-result-1",
      name: "qa history result",
      historyId: "history-1",
      status: "passed",
      environment: "qa",
      labels: [],
      reportLinks: [],
      url: "",
    } satisfies HistoryTestResult & { historyId: string };
    const history = new AllureTestHistory([
      {
        uuid: "history-point-1",
        name: "Old report",
        timestamp: 1,
        knownTestCaseIds: ["tc-1"],
        metrics: {},
        url: "",
        testResults: {
          "history-1": legacyHistoryResult,
        },
      },
    ]);
    const store = new DefaultAllureStore({
      history,
      environmentsConfig: {
        qa: {
          name: "New QA",
          matcher: () => false,
          variables: {
            region: "eu",
          },
        },
      },
    });
    const dump = {
      testResults: {
        "tr-qa-1": {
          id: "tr-qa-1",
          name: "qa old attempt",
          fullName: "qa test",
          status: "failed",
          isRetry: true,
          historyId: "history-1",
          testCase: {
            id: "tc-1",
            externalId: "tc-1",
            fullName: "qa test",
          },
          environment: "qa",
        },
        "tr-qa-2": {
          id: "tr-qa-2",
          name: "qa latest attempt",
          fullName: "qa test",
          status: "passed",
          historyId: "history-1",
          testCase: {
            id: "tc-1",
            externalId: "tc-1",
            fullName: "qa test",
          },
          environment: "qa",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [{ id: "qa", name: "Old QA" }],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [qualityGateResult("failed", "maxFailures", { message: "qa gate failure" }, "qa")],
      indexAttachmentByTestResult: {},
      indexTestResultByRetryHash: {},
      indexTestResultByTestCase: {
        "tc-1": ["tr-qa-1", "tr-qa-2"],
      },
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await store.restoreState(dump as unknown as AllureStoreDump, {});
    await store.readHistory();

    expect(await store.testResultsByEnvironmentId("qa", { includeRetries: true })).toEqual([
      expect.objectContaining({ id: "tr-qa-1", environment: "qa" }),
      expect.objectContaining({ id: "tr-qa-2", environment: "qa" }),
    ]);
    expect(await store.envVariablesByEnvironmentId("qa")).toEqual({
      region: "eu",
    });
    expect(await store.qualityGateResultsByEnvironmentId()).toEqual({
      qa: [
        expect.objectContaining({
          details: expect.objectContaining({ message: "qa gate failure" }),
          environment: "qa",
        }),
      ],
    });
    expect(await store.qualityGateResultsByEnv()).toEqual({
      "New QA": [
        expect.objectContaining({
          details: expect.objectContaining({ message: "qa gate failure" }),
        }),
      ],
    });
    expect(await store.allHistoryDataPointsByEnvironmentId("qa")).toEqual([
      expect.objectContaining({
        testResults: {
          "history-1": expect.objectContaining({
            environment: "qa",
          }),
        },
      }),
    ]);
    // The two tie on start time and have no ingest order, so the first one is the current attempt.
    expect((await store.allTestResults()).map(({ id }) => id)).toEqual(["tr-qa-1"]);
    expect(await store.allTestEnvGroups()).toEqual([
      expect.objectContaining({
        testResultsByEnv: {
          qa: "tr-qa-1",
        },
      }),
    ]);
    expect(await store.allEnvironmentIdentities()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "qa",
          name: "New QA",
        }),
      ]),
    );
  });

  it.each([
    { metrics: {}, error: /metrics must be an array/ },
    { metrics: [{ id: "valid", key: "time", unit: "s", value: 0.014, start: 0, stop: 14 }, null], error: /metric key/ },
  ])("keeps rejected dumps out of the store for malformed metrics ($error)", async ({ metrics, error }) => {
    const store = new DefaultAllureStore();
    await store.visitTestResult({ name: "existing", status: "failed", muted: true }, { readerId });
    const before = structuredClone(store.dumpState());
    const incoming = new DefaultAllureStore();

    await incoming.visitTestResult({ name: "incoming", status: "passed" }, { readerId });
    const dump = { ...incoming.dumpState(), metrics } as unknown as AllureStoreDump;

    await expect(store.restoreState(dump)).rejects.toThrow(error);
    expect(store.dumpState()).toEqual(before);
  });

  it("restores the store's own dump without revisiting appended metrics", async () => {
    const store = new DefaultAllureStore();
    const sample = { id: "one", key: "latency", value: 7, start: 0, stop: 1 };
    await store.visitMetrics([sample]);
    const dump = store.dumpState();
    const metrics = dump.metrics!;

    // Stop a runaway self-append before it exhausts the test process.
    const append = metrics.push.bind(metrics);
    vi.spyOn(metrics, "push").mockImplementation((...incoming) => {
      expect(metrics.length + incoming.length).toBeLessThanOrEqual(2);
      return append(...incoming);
    });

    await store.restoreState(dump);
    expect(await store.allMetrics()).toEqual([sample, sample]);
  });

  it("restores a large metrics array without losing samples", async () => {
    const store = new DefaultAllureStore();
    const metrics = Array.from({ length: 150_000 }, (_, value) => ({
      id: String(value),
      key: "latency",
      value,
      start: 0,
      stop: 1,
    }));

    await store.restoreState({ ...new DefaultAllureStore().dumpState(), metrics });

    const restored = await store.allMetrics();
    expect(restored).toHaveLength(metrics.length);
    expect(restored.every((sample, i) => sample.id === String(i) && sample.value === i)).toBe(true);
  });

  it("should dump and restore qualityGateResults", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const qualityGateResults = [
      qualityGateResult("passed", "failed", { expected: 0, actual: 0, message: "No failed tests" }, "default"),
      qualityGateResult(
        "failed",
        "coverage",
        { expected: 100, actual: 80, message: "Coverage is below threshold" },
        "staging",
      ),
    ];

    const onQualityGateResultsCallback = mockRealtimeSubscriber.onQualityGateResults.mock.calls[0][0];

    await onQualityGateResultsCallback(qualityGateResults);

    const dump = store.dumpState();

    expect(dump.qualityGateResults).toEqual(qualityGateResults);

    const newStore = new DefaultAllureStore();

    await newStore.restoreState(dump, {});

    const restoredResults = await newStore.qualityGateResults();

    expect(restoredResults).toEqual(qualityGateResults);
  });

  it("should persist the resolved environment for directly and realtime-ingested quality gate results", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
      environment: "linux",
      environmentsConfig: {
        linux: {
          name: "Linux",
          matcher: () => false,
        },
      },
    });
    const directResult: AllureQualityGateResult = {
      status: "passed",
      key: "lint",
      source: { type: "command", command: "npm run lint" },
    };
    const realtimeResult: AllureQualityGateResult = {
      status: "passed",
      key: "approval",
      source: { type: "manual" },
    };

    await store.addQualityGateResult(directResult);
    await mockRealtimeSubscriber.onQualityGateResults.mock.calls[0][0]([realtimeResult]);

    const dump = store.dumpState();

    expect(dump.qualityGateResults).toEqual([
      { ...directResult, environment: "Linux" },
      { ...realtimeResult, environment: "Linux" },
    ]);

    const restoredStore = new DefaultAllureStore();

    await restoredStore.restoreState(dump, {});

    expect(await restoredStore.qualityGateResultsByEnvironmentId()).toEqual({
      linux: [
        { ...directResult, environment: "Linux" },
        { ...realtimeResult, environment: "Linux" },
      ],
    });
  });

  it("should isolate nested quality gate result values from callers", async () => {
    const store = new DefaultAllureStore();
    const result: AllureQualityGateResult = {
      status: "failed",
      key: "metricMax",
      source: { type: "rule" },
      details: {
        expected: { value: 100 },
        actual: [80],
        testResults: ["test-1"],
      },
    };

    await store.addQualityGateResult(result);

    (result.details!.expected as { value: number }).value = 50;
    (result.details!.actual as number[]).push(90);
    result.details!.testResults!.push("test-2");

    const [storedResult] = await store.qualityGateResults();

    expect(storedResult.details).toEqual({
      expected: { value: 100 },
      actual: [80],
      testResults: ["test-1"],
    });

    (storedResult.details!.expected as { value: number }).value = 25;
    (storedResult.details!.actual as number[]).push(70);

    const byEnvironment = await store.qualityGateResultsByEnvironmentId();

    (byEnvironment.default[0].details!.actual as number[]).push(60);

    expect((await store.qualityGateResults())[0].details).toEqual({
      expected: { value: 100 },
      actual: [80],
      testResults: ["test-1"],
    });
  });

  it("should append qualityGateResults when restoring to existing store", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const initialResult = qualityGateResult("passed", "failed", {
      expected: 0,
      actual: 0,
      message: "No failed tests",
    });
    const onQualityGateResultsCallback = mockRealtimeSubscriber.onQualityGateResults.mock.calls[0][0];

    await onQualityGateResultsCallback([initialResult]);

    const dumpResult = qualityGateResult("failed", "coverage", {
      expected: 100,
      actual: 80,
      message: "Coverage is below threshold",
    });
    const dump = {
      testResults: {},
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: ["default"],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [dumpResult],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const results = await store.qualityGateResults();

    expect(results).toHaveLength(2);
    expect(results).toContainEqual(initialResult);
    expect(results).toContainEqual(dumpResult);
  });

  it.each(["environments", "testResults", "globalAttachments", "globalErrors", "qualityGateResults"])(
    "preserves Store contents after a rejected dump with a forbidden environment in %s",
    async (field) => {
      const store = new DefaultAllureStore({
        allowedEnvironments: ["qa"],
        resolutionsConfig: {
          links: { jira: { urlTemplate: "https://example.org/%s" } },
          rules: [{ resolution: "issue", issue: { id: "SHOP-1", type: "jira" }, testCaseId: [md5("existing")] }],
        },
      });
      await store.visitTestResult({ name: "existing", testId: "existing", status: "failed" }, { readerId });
      const [existing] = await store.allTestResults();
      const before = structuredClone(store.dumpState());

      const incoming = new DefaultAllureStore({ environment: field === "testResults" ? "other" : "qa" });
      await incoming.visitTestResult({ name: "incoming", status: "passed" }, { readerId });
      await incoming.visitGlobals({
        attachments: [
          {
            type: "attachment",
            originalFileName: "log.txt",
            environment: field === "globalAttachments" ? "other" : "qa",
          },
        ],
        errors: [{ message: "error", environment: field === "globalErrors" ? "other" : "qa" }],
      });
      const dump = incoming.dumpState();
      dump.environments = [field === "environments" ? "other" : "qa"];
      dump.qualityGateResults = [
        qualityGateResult("passed", "first", {}, "qa"),
        qualityGateResult("failed", "second", {}, field === "qualityGateResults" ? "other" : "qa"),
      ];

      await expect(store.restoreState(dump)).rejects.toThrow(
        new RegExp(`restored ${field}.*not listed in allowedEnvironments`),
      );
      expect(store.dumpState()).toEqual(before);
      await expect(store.resolutionIssueByTestResultId(existing.id)).resolves.toMatchObject({ id: "SHOP-1" });
      await expect(store.testResultsByResolutionIssueId("SHOP-1")).resolves.toEqual([existing]);
    },
  );

  it("should reject restored test results assigned to environments outside allowedEnvironments", async () => {
    const store = new DefaultAllureStore({
      allowedEnvironments: ["qa_env"],
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => false,
        },
        prod_env: {
          name: "Prod",
          matcher: () => false,
        },
      },
    });
    const dump = {
      testResults: {
        "tr-1": {
          id: "tr-1",
          name: "prod result",
          status: "passed",
          environment: "prod_env",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [{ id: "qa_env", name: "QA" }],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await expect(store.restoreState(dump as unknown as AllureStoreDump, {})).rejects.toThrow(
      'restored testResults["tr-1"]: environment id "prod_env" is not listed in allowedEnvironments',
    );
  });

  it("should reject restored global errors assigned to environments outside allowedEnvironments", async () => {
    const store = new DefaultAllureStore({
      allowedEnvironments: ["qa_env"],
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => false,
        },
        prod_env: {
          name: "Prod",
          matcher: () => false,
        },
      },
    });
    const dump = {
      testResults: {},
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [{ message: "prod global error", environment: "Prod" }],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await expect(store.restoreState(dump as unknown as AllureStoreDump, {})).rejects.toThrow(
      'restored globalErrors[0]: environment id "prod_env" is not listed in allowedEnvironments',
    );
  });

  it("should reject restored quality gate results assigned to environments outside allowedEnvironments", async () => {
    const store = new DefaultAllureStore({
      allowedEnvironments: ["qa_env"],
      environmentsConfig: {
        qa_env: {
          name: "QA",
          matcher: () => false,
        },
        prod_env: {
          name: "Prod",
          matcher: () => false,
        },
      },
    });
    const dump = {
      testResults: {},
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [qualityGateResult("failed", "maxFailures", { message: "prod qg" }, "Prod")],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await expect(store.restoreState(dump as unknown as AllureStoreDump, {})).rejects.toThrow(
      'restored qualityGateResults[0]: environment id "prod_env" is not listed in allowedEnvironments',
    );
  });

  it("should ignore restored latest-attempt indices outside allowedEnvironments", async () => {
    const store = new DefaultAllureStore({
      allowedEnvironments: ["qa_env"],
    });
    const dump = {
      testResults: {},
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    await expect(store.restoreState(dump as unknown as AllureStoreDump, {})).resolves.toBeUndefined();
  });

  it("should exclude malformed restored environment ids from environment indexes", async () => {
    const dump = {
      testResults: {
        "invalid-env-result": {
          id: "invalid-env-result",
          name: "invalid env result",
          status: "passed",
          environment: "foo\rbar",
        },
        "compat-env-result": {
          id: "compat-env-result",
          name: "compat env result",
          status: "passed",
          environment: "compat_env",
        },
      },
      attachments: {},
      testCases: {},
      fixtures: {},
      environments: [{ id: "compat_env", name: "compatEnv" }],
      reportVariables: {},
      globalAttachmentIds: [],
      globalErrors: [],
      qualityGateResults: [],
      indexAttachmentByTestResult: {},
      indexTestResultByHistoryId: {},
      indexTestResultByTestCase: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: {},
    };

    const store = new DefaultAllureStore();

    await store.restoreState(dump as unknown as AllureStoreDump, {});

    const byDefault = await store.testResultsByEnvironment("default");
    const byCompatEnv = await store.testResultsByEnvironmentId("compat_env");
    const allResults = await store.allTestResults();

    expect(byDefault).toEqual([]);
    expect(byCompatEnv).toEqual([
      expect.objectContaining({
        id: "compat-env-result",
        environment: "compat_env",
      }),
    ]);
    expect(allResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "invalid-env-result",
          environment: "foo\rbar",
        }),
        expect.objectContaining({
          id: "compat-env-result",
          environment: "compat_env",
        }),
      ]),
    );
  });

  it("should not duplicate env indexing after repeated environment lookups", async () => {
    const store = new DefaultAllureStore({
      environment: "qa",
      environmentsConfig: {
        qa: {
          name: "QA",
          matcher: () => false,
        },
      },
    });

    const qaResult = {
      name: "qa result",
      fullName: "suite qa result",
      testCase: {
        id: "tc-qa",
        name: "qa result",
        fullName: "suite qa result",
      },
    };
    await store.visitTestResult(qaResult, { readerId });

    const trId = (await store.allTestResults())[0]?.id;

    expect(trId).toBeDefined();

    expect(await store.environmentIdByTrId(trId!)).toBe("qa");
    expect(await store.environmentIdByTrId(trId!)).toBe("qa");
    expect(await store.allTestEnvGroups()).toEqual([
      expect.objectContaining({
        testResultsByEnv: {
          qa: trId,
        },
      }),
    ]);
    expect(await store.allTestEnvGroups()).toEqual([
      expect.objectContaining({
        testResultsByEnv: {
          qa: trId,
        },
      }),
    ]);
    expect(await store.testResultsByEnvironmentId("qa", { includeRetries: true })).toEqual([
      expect.objectContaining({
        id: trId,
        environment: "qa",
      }),
    ]);
  });

  it("should merge two dumps with different envs", async () => {
    let ndumps = 1;

    const generateDump = async (env: string) => {
      const store = new DefaultAllureStore({ environment: env });
      const trs = [1, 2].flatMap((t) =>
        [1, 2].map(
          (a) =>
            ({
              name: `Env ${env}, test ${t}, attempt ${a}`,
              status: "passed",
              testId: `test-${t}`,
              historyId: `test-${t}`,
              start: ndumps * 1000 + t * 100 + a * 10,
            }) as RawTestResult,
        ),
      );
      for (const tr of trs) {
        await store.visitTestResult(tr, { readerId });
      }
      ndumps++;
      return store.dumpState();
    };

    const targetStore = new DefaultAllureStore();
    const dump1 = await generateDump("1");
    const dump2 = await generateDump("2");

    await targetStore.restoreState(dump1);
    await targetStore.restoreState(dump2);

    const allTrs = await targetStore.allTestResults();
    const env1Test1Id = allTrs.find(({ name }) => name === "Env 1, test 1, attempt 2")?.id;
    const env1Test2Id = allTrs.find(({ name }) => name === "Env 1, test 2, attempt 2")?.id;
    const env2Test1Id = allTrs.find(({ name }) => name === "Env 2, test 1, attempt 2")?.id;
    const env2Test2Id = allTrs.find(({ name }) => name === "Env 2, test 2, attempt 2")?.id;
    const env1Test1Retries = env1Test1Id ? await targetStore.retriesByTrId(env1Test1Id) : [];
    const env1Test2Retries = env1Test2Id ? await targetStore.retriesByTrId(env1Test2Id) : [];
    const env2Test1Retries = env2Test1Id ? await targetStore.retriesByTrId(env2Test1Id) : [];
    const env2Test2Retries = env2Test2Id ? await targetStore.retriesByTrId(env2Test2Id) : [];

    expect(allTrs.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "Env 1, test 1, attempt 2",
        "Env 1, test 2, attempt 2",
        "Env 2, test 1, attempt 2",
        "Env 2, test 2, attempt 2",
      ]),
    );
    expect(env1Test1Retries.map(({ name }) => name)).toEqual(["Env 1, test 1, attempt 1"]);
    expect(env1Test2Retries.map(({ name }) => name)).toEqual(["Env 1, test 2, attempt 1"]);
    expect(env2Test1Retries.map(({ name }) => name)).toEqual(["Env 2, test 1, attempt 1"]);
    expect(env2Test2Retries.map(({ name }) => name)).toEqual(["Env 2, test 2, attempt 1"]);
  });

  it("should not duplicate environment test results when restoring the same dump repeatedly", async () => {
    const sourceStore = new DefaultAllureStore({
      environment: "qa",
      environmentsConfig: {
        qa: {
          name: "QA",
          matcher: () => false,
        },
      },
    });
    const rawTr = {
      name: "restored env test",
      fullName: "suite restored env test",
      status: "passed" as const,
      testCase: {
        id: "restored-env-test",
        externalId: "restored-env-test",
        fullName: "suite restored env test",
      },
      environment: "qa",
    };

    await sourceStore.visitTestResult(rawTr, { readerId });

    const targetStore = new DefaultAllureStore();
    const dump = sourceStore.dumpState();

    await targetStore.restoreState(dump);
    await targetStore.restoreState(dump);

    const restoredResults = await targetStore.testResultsByEnvironmentId("qa");

    expect(restoredResults).toEqual([expect.objectContaining({ name: "restored env test", environment: "qa" })]);
  });

  it("should merge two dumps with no envs", async () => {
    let ndumps = 1;

    const generateDump = async () => {
      const store = new DefaultAllureStore();
      const trs = [1, 2].flatMap((t) =>
        [1, 2].map(
          (a) =>
            ({
              name: `Dump ${ndumps}, test ${t}, attempt ${a}`,
              status: "passed",
              testId: `test-${t}`,
              historyId: `test-${t}`,
              start: ndumps * 1000 + t * 100 + a * 10,
            }) as RawTestResult,
        ),
      );
      for (const tr of trs) {
        await store.visitTestResult(tr, { readerId });
      }
      ndumps++;
      return store.dumpState();
    };

    const targetStore = new DefaultAllureStore();

    // dump 2 contains retries for the same set of tests
    const dump1 = await generateDump();
    const dump2 = await generateDump();

    await targetStore.restoreState(dump1);
    await targetStore.restoreState(dump2);

    const allTrs = await targetStore.allTestResults();
    const test1Id = allTrs.find(({ name }) => name === "Dump 2, test 1, attempt 2")?.id;
    const test2Id = allTrs.find(({ name }) => name === "Dump 2, test 2, attempt 2")?.id;
    const test1Retries = test1Id ? await targetStore.retriesByTrId(test1Id) : [];
    const test2Retries = test2Id ? await targetStore.retriesByTrId(test2Id) : [];

    expect(allTrs.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["Dump 2, test 1, attempt 2", "Dump 2, test 2, attempt 2"]),
    );
    expect(test1Retries.map(({ name }) => name)).toEqual([
      "Dump 2, test 1, attempt 1",
      "Dump 1, test 1, attempt 2",
      "Dump 1, test 1, attempt 1",
    ]);
    expect(test2Retries.map(({ name }) => name)).toEqual([
      "Dump 2, test 2, attempt 1",
      "Dump 1, test 2, attempt 2",
      "Dump 1, test 2, attempt 1",
    ]);
  });
});

describe("dictionary safety", () => {
  it("groups test results by prototype-like label values", async () => {
    const store = new DefaultAllureStore();

    await store.visitTestResult(
      {
        name: "proto test",
        labels: [{ name: "suite", value: "__proto__" }],
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "constructor test",
        labels: [{ name: "suite", value: "constructor" }],
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "toString test",
        labels: [{ name: "suite", value: "toString" }],
      },
      { readerId },
    );
    await store.visitTestResult(
      {
        name: "no suite label",
      },
      { readerId },
    );

    const byLabel = await store.testResultsByLabel("suite");

    expect(Object.getPrototypeOf(byLabel)).toBeNull();
    expect(byLabel.__proto__.map((tr) => tr.name)).toEqual(["proto test"]);
    expect(byLabel[String("constructor")].map((tr) => tr.name)).toEqual(["constructor test"]);
    expect(byLabel[String("toString")].map((tr) => tr.name)).toEqual(["toString test"]);
    expect(byLabel._.map((tr) => tr.name)).toEqual(["no suite label"]);
  });

  it("groups quality gate results by prototype-like environment names", async () => {
    const mockRealtimeSubscriber = {
      onQualityGateResults: vi.fn(),
      onGlobalExitCode: vi.fn(),
      onGlobalError: vi.fn(),
      onGlobalAttachment: vi.fn(),
    };
    const store = new DefaultAllureStore({
      realtimeSubscriber: mockRealtimeSubscriber as any,
    });
    const onQualityGateResultsCallback = mockRealtimeSubscriber.onQualityGateResults.mock.calls[0][0];

    await onQualityGateResultsCallback([
      qualityGateResult("passed", "failed", { expected: 0, actual: 0, message: "No failed tests" }, "__proto__"),
      qualityGateResult("failed", "failed", { expected: 0, actual: 1, message: "Failed tests" }, "constructor"),
      qualityGateResult("failed", "failed", { expected: 0, actual: 1, message: "Failed tests" }, "toString"),
    ]);

    const byEnv = await store.qualityGateResultsByEnv();

    expect(Object.getPrototypeOf(byEnv)).toBeNull();
    expect(byEnv["__proto__"]).toHaveLength(1);
    expect(byEnv["constructor"]).toHaveLength(1);
    expect(byEnv["toString"]).toHaveLength(1);
  });
});

describe("relatedByTestResultIds", () => {
  it("should return batch data equivalent to single-result store lookups", async () => {
    const testHistoryId = `${md5("case-id")}.${md5("")}`;
    const retryResultId = md5("retry-result");
    const latestResultId = md5("latest-result");
    const legacyHistoryResult = {
      id: "history-result",
      name: "historical test",
      status: "failed",
      url: "https://example.com/history/history-result",
      historyId: testHistoryId,
    } satisfies HistoryTestResult & { historyId: string };
    const store = new DefaultAllureStore({
      history: new AllureTestHistory([
        {
          uuid: "history-point",
          name: "History Point",
          timestamp: 1,
          knownTestCaseIds: [],
          metrics: {},
          url: "https://example.com/history",
          testResults: {
            "history-result": legacyHistoryResult,
          },
        },
      ]),
    });
    const attachment: RawTestAttachment = {
      type: "attachment",
      name: "stdout",
      originalFileName: "stdout.txt",
    };
    const retryResult: RawTestResult = {
      uuid: "retry-result",
      name: "retry",
      fullName: "sample test",
      testId: "case-id",
      status: "failed",
      start: 1,
    };
    const latestResult: RawTestResult = {
      uuid: "latest-result",
      name: "latest",
      fullName: "sample test",
      testId: "case-id",
      status: "passed",
      start: 2,
      steps: [attachment],
    };
    const fixture: RawFixtureResult = {
      uuid: "fixture-id",
      type: "before",
      name: "setup",
      testResults: ["latest-result"],
      status: "passed",
    };

    await store.readHistory();
    await store.visitTestResult(retryResult, { readerId });
    await store.visitTestResult(latestResult, { readerId });
    await store.visitTestFixtureResult(fixture, { readerId });

    const related = await store.relatedByTestResultIds([latestResultId, retryResultId]);

    expect(related.attachmentsByTrId.get(latestResultId)).toEqual(await store.attachmentsByTrId(latestResultId));
    expect(related.fixturesByTrId.get(latestResultId)).toEqual(await store.fixturesByTrId(latestResultId));
    expect(related.historyByTrId.get(latestResultId)).toEqual(await store.historyByTrId(latestResultId));
    expect(related.resolutionIssuesByTrId.get(latestResultId)).toEqual(
      await store.resolutionIssueByTestResultId(latestResultId),
    );
    expect(related.retriesByTrId.get(latestResultId)).toEqual(await store.retriesByTrId(latestResultId));
    expect(related.retriesByTrId.get(latestResultId)).toEqual([
      expect.objectContaining({
        id: retryResultId,
        isRetry: true,
      }),
    ]);
  });
});

describe("updateMapWithRecord", () => {
  it("should update a map with a record", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
    ]);
    const record = { b: 3, c: 4 };
    const result = updateMapWithRecord(map, record);

    expect(result).toBe(map);
    expect(Array.from(result.entries())).toEqual([
      ["a", 1],
      ["b", 3],
      ["c", 4],
    ]);
  });

  it("should handle empty record and map", () => {
    const map = new Map();
    const record = {};
    const result = updateMapWithRecord(map, record);

    expect(result.size).toBe(0);
  });
});

describe("mapToObject", () => {
  it("should convert a map with string keys to an object", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
    ]);
    const obj = mapToObject(map);

    expect(obj).toEqual({ a: 1, b: 2 });
  });

  it("should convert a map with number keys to an object", () => {
    const map = new Map<number, string>([
      [1, "one"],
      [2, "two"],
    ]);
    const obj = mapToObject(map);

    expect(obj).toEqual({ 1: "one", 2: "two" });
  });

  it("should convert a map with symbol keys to an object", () => {
    const symA = Symbol("a");
    const symB = Symbol("b");
    const map = new Map<symbol, string>([
      [symA, "A"],
      [symB, "B"],
    ]);
    const obj = mapToObject(map);

    expect(obj[symA]).toBe("A");
    expect(obj[symB]).toBe("B");
  });

  it("should return an empty object for an empty map", () => {
    const map = new Map();
    const obj = mapToObject(map);

    expect(obj).toEqual({});
  });
});
