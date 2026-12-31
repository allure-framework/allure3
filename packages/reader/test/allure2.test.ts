import { randomUUID } from "node:crypto";

import { BufferResultFile } from "@allurereport/reader-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { allure2 } from "../src/index.js";
import { attachResultFile, mockVisitor, readResults } from "./utils.js";

const generateTestResultName = () => `${randomUUID()}-result.json`;
const generateCheckResultName = () => `${randomUUID()}-check.json`;
const generateQualityGateResultName = () => `${randomUUID()}-quality-gate.json`;
const generateGlobalsName = () => `${randomUUID()}-globals.json`;

const SIMPLE_ATTACHMENT_JSON = {
  name: "Passed test",
  fullName: "Simple Tests > Passed test",
  status: "passed",
  start: 1566219149481,
  stop: 1566219149485,
};

beforeEach(async () => {
  await epic("coverage");
  await feature("reading");
  await story("allure2");
  await label("coverage", "reading");
});

describe("allure2 reader", () => {
  it("should parse check result", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/check.json": generateCheckResultName(),
    });

    expect(visitor.visitQualityGateResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult).not.toHaveBeenCalled();
    expect(visitor.visitQualityGateResult.mock.calls[0][0]).toEqual({
      key: "Lint",
      status: "passed",
      tags: ["ci", "linux"],
      source: { type: "command", command: "npm run lint" },
      details: {
        stdout: "lint ok",
      },
    });
  });

  it("should preserve details of a unified command result", async () => {
    const visitor = mockVisitor();
    const result = {
      status: "failed",
      key: "Lint",
      environment: "Linux",
      source: { type: "command", command: "npm run lint" },
      details: {
        message: "Lint quality gate failed",
        expected: 0,
        actual: 2,
        testResults: ["test-1"],
        stdout: "checking",
        stderr: "lint failed",
      },
    };
    const file = new BufferResultFile(Buffer.from(JSON.stringify(result)), generateQualityGateResultName());

    expect(await allure2.read(visitor, file)).toBe(true);
    expect(visitor.visitQualityGateResult).toHaveBeenCalledWith(result, expect.anything());
  });

  it("should match attachment files so they keep the allure2 reader context", async () => {
    const attachment = new BufferResultFile(Buffer.from("content"), `${randomUUID()}-attachment.txt`);

    expect(await allure2.matches?.(attachment)).toBe(true);
  });

  it("should match check result files", async () => {
    const checkResult = new BufferResultFile(Buffer.from("{}"), `${randomUUID()}-check.json`);

    expect(await allure2.matches?.(checkResult)).toBe(true);
  });

  it("should match quality gate result files", async () => {
    const qualityGateResult = new BufferResultFile(Buffer.from("{}"), generateQualityGateResultName());

    expect(await allure2.matches?.(qualityGateResult)).toBe(true);
  });

  it("should parse simple result", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Passed test",
      status: "passed",
      fullName: "Simple Tests > Passed test",
      start: 1566219149481,
      stop: 1566219149485,
    });
  });

  it("should not confuse a test result with the deprecated quality gate result filename proposal", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": `${randomUUID()}-quality-gate-result.json`,
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitQualityGateResult).not.toHaveBeenCalled();
  });

  it("should parse fullName", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/fullName.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Full Name test",
      fullName: "Units > Some test full name",
    });
  });

  it("should parse description", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/description.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Description test",
      description: "some test description",
    });
  });

  it("should parse description html", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/description-html.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Description HTML test",
      descriptionHtml: "some test HTML description",
    });
  });

  it("should preserve preconditions and expected results in both formats", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/rich-text.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult.mock.calls).toHaveLength(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      precondition: "User is **signed out**.\n\nAn account exists.",
      preconditionHtml: "<p>User is <strong>signed out</strong>.</p>",
      expectedResult: "The **dashboard** opens.",
      expectedResultHtml: "<p>The <strong>dashboard</strong> opens.</p>",
    });
  });

  it.each([undefined, null, 42, ""])("should normalize rich-text fields with value %s", async (value) => {
    const fields = {
      precondition: value,
      preconditionHtml: value,
      expectedResult: value,
      expectedResultHtml: value,
    };
    const file = new BufferResultFile(Buffer.from(JSON.stringify(fields)), generateTestResultName());
    const visitor = mockVisitor();
    await attachResultFile(file);

    expect(await allure2.read(visitor, file)).toBe(true);
    expect(visitor.visitTestResult.mock.calls).toHaveLength(1);
    const expected = value === "" ? "" : undefined;
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      precondition: expected,
      preconditionHtml: expected,
      expectedResult: expected,
      expectedResultHtml: expected,
    });
  });

  it("should parse start", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/timings-start.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Start test",
      start: 1566219149481,
    });
  });

  it("should parse stop", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/timings-stop.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "Stop test",
      stop: 1566219149481,
    });
  });

  it("should parse historyId", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/historyId.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "HistoryId test",
      historyId: "some-history-id",
    });
  });

  it("should parse testId", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/testCaseId.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "TestCaseId test",
      testId: "some-test-case-id",
    });
  });

  it("should parse uuid", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/uuid.json": generateTestResultName(),
    });
    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
      name: "UUID test",
      uuid: "some-id",
    });
  });

  it("should parse labels", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/labels.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];
    expect(tr.labels).toEqual(
      expect.arrayContaining([
        {
          name: "first",
          value: "first value",
        },
        {
          name: "second",
          value: "second value",
        },
        {
          name: "duplicate",
          value: "duplicate value",
        },
        {
          name: "without value",
        },
        {
          value: "only value",
        },
        {
          name: "AS_ID",
          value: "123",
        },
        {
          name: "boolean",
          value: "false",
        },
        {
          name: "null",
        },
      ]),
    );
  });

  it("should parse links", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/links.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];
    expect(tr.links).toEqual(
      expect.arrayContaining([
        {
          name: "Default link",
          url: "https://example.org/",
        },
        {
          url: "https://example.org/without-name",
        },
        {
          type: "issue",
          name: "Issue link",
          url: "https://example.org/issue",
        },
        {
          type: "tms",
          name: "Tms link",
          url: "https://example.org/tms",
        },
        {
          type: "custom",
          name: "Custom link",
          url: "https://example.org/custom",
        },
        {
          name: "https://example.org/name-as-url",
        },
      ]),
    );
    expect(visitor.visitTestResult.mock.calls[0][1]).toMatchObject({
      readerId: "allure2",
      metadata: {
        allure2_links: [
          { name: "Default link", url: "https://example.org/" },
          { url: "https://example.org/without-name" },
          { type: "issue", name: "Issue link", url: "https://example.org/issue" },
          { type: "tms", name: "Tms link", url: "https://example.org/tms" },
          { type: "custom", name: "Custom link", url: "https://example.org/custom" },
          { name: "https://example.org/name-as-url" },
        ],
      },
    });
  });

  it("should parse parameters", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/parameters.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr.parameters).toEqual(
      expect.arrayContaining([
        {
          name: "param 1",
          value: "value 1",
          hidden: true,
          masked: false,
          excluded: true,
        },
        {
          name: "param 2",
          value: "value 2",
          hidden: true,
          masked: false,
          excluded: false,
        },
        {
          name: "param 3",
          value: "value 3",
          hidden: false,
          masked: false,
        },
        {
          name: "param 4",
          value: "value 4",
          hidden: true,
          masked: false,
        },
        {
          name: "param 5",
          value: "value 5",
          hidden: false,
          masked: false,
          excluded: true,
        },
        {
          name: "param 6",
          value: "value 6",
          hidden: false,
          masked: false,
        },
        {
          name: "param 7",
          value: "value 7",
          hidden: false,
          masked: true,
        },
      ]),
    );
  });

  it("should parse steps", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Step 1",
          status: "passed",
        }),
        expect.objectContaining({
          name: "Step 2",
          status: "passed",
          steps: expect.arrayContaining([
            expect.objectContaining({
              name: "Step 2.1",
              status: "passed",
            }),
            expect.objectContaining({
              name: "Step 2.2",
              status: "passed",
              steps: expect.arrayContaining([
                expect.objectContaining({
                  name: "Step 2.2.1",
                  status: "passed",
                }),
              ]),
            }),
          ]),
        }),
        expect.objectContaining({
          name: "Step 3",
          status: "passed",
        }),
      ]),
    });
  });

  it("should parse step statuses", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps-status.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Step 1",
          status: "failed",
        }),
        expect.objectContaining({
          name: "Step 2",
          status: "broken",
          steps: expect.arrayContaining([
            expect.objectContaining({
              name: "Step 2.1",
              status: "passed",
            }),
            expect.objectContaining({
              name: "Step 2.2",
              status: "skipped",
              steps: expect.arrayContaining([
                expect.objectContaining({
                  name: "Step 2.2.1",
                  status: "skipped",
                }),
              ]),
            }),
          ]),
        }),
        expect.objectContaining({
          name: "Step 3",
          status: "unknown",
        }),
      ]),
    });
  });

  it("should parse step status details", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps-status-details.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Step 1",
          status: "failed",
        }),
        expect.objectContaining({
          name: "Step 2",
          status: "broken",
          message: "some message",
          steps: expect.arrayContaining([
            expect.objectContaining({
              name: "Step 2.1",
              status: "passed",
            }),
            expect.objectContaining({
              name: "Step 2.2",
              status: "skipped",
              steps: expect.arrayContaining([
                expect.objectContaining({
                  name: "Step 2.2.1",
                  status: "skipped",
                  trace: "some trace",
                }),
              ]),
            }),
          ]),
        }),
        expect.objectContaining({
          name: "Step 3",
          status: "unknown",
          message: "other message",
          trace: "other trace",
        }),
      ]),
    });
  });

  it("should parse step timings", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps-timings.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Step 1",
          start: 1566219149481,
          stop: 1566219149485,
        }),
        expect.objectContaining({
          name: "Step 2",
          start: 1566219249481,
          stop: 1566219169485,
        }),
        expect.objectContaining({
          name: "Step 3",
          start: 1566218149481,
          stop: 1566219249485,
        }),
      ]),
    });
  });

  it("should parse step parameters", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps-parameters.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    const step = tr.steps?.find((item) => "parameters" in item && item.name === "Some step with parameters");

    expect(step && "parameters" in step ? step.parameters : undefined).toEqual(
      expect.arrayContaining([
        {
          name: "param 1",
          value: "value 1",
          hidden: true,
          masked: false,
          excluded: true,
        },
        {
          name: "param 2",
          value: "value 2",
          hidden: true,
          masked: false,
          excluded: false,
        },
        {
          name: "param 3",
          value: "value 3",
          hidden: false,
          masked: false,
        },
        {
          name: "param 4",
          value: "value 4",
          hidden: true,
          masked: false,
        },
        {
          name: "param 5",
          value: "value 5",
          hidden: false,
          masked: false,
          excluded: true,
        },
        {
          name: "param 6",
          value: "value 6",
          hidden: false,
          masked: false,
        },
        {
          name: "param 7",
          value: "value 7",
          hidden: false,
          masked: true,
        },
      ]),
    );
  });

  it("should parse step attachments", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/steps-attachments.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Step 1",
          status: "passed",
          steps: expect.arrayContaining([
            expect.objectContaining({
              name: "some name",
              originalFileName: "some-source.ext",
              contentType: "some/type",
              type: "attachment",
            }),
          ]),
        }),
        expect.objectContaining({
          name: "Step 2",
          status: "passed",
          steps: expect.arrayContaining([
            expect.objectContaining({
              name: "Step 2.1",
              status: "passed",
              steps: expect.arrayContaining([
                expect.objectContaining({
                  originalFileName: "some-source-without-name.ext",
                  contentType: "some/type",
                  type: "attachment",
                }),
                expect.objectContaining({
                  name: "without type",
                  originalFileName: "some-source-without-type.ext",
                  type: "attachment",
                }),
                expect.objectContaining({
                  originalFileName: "some-source-only.ext",
                  type: "attachment",
                }),
              ]),
            }),
            expect.objectContaining({
              name: "Step 2.2",
              status: "passed",
              steps: expect.arrayContaining([
                expect.objectContaining({
                  name: "Step 2.2.1",
                  status: "passed",
                }),
              ]),
            }),
          ]),
        }),
        expect.objectContaining({
          name: "Step 3",
          status: "passed",
        }),
      ]),
    });
  });

  it("should parse attachments", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/attachments.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "some name",
          originalFileName: "some-source.ext",
          contentType: "some/type",
          type: "attachment",
        }),
        expect.objectContaining({
          originalFileName: "some-source-without-name.ext",
          contentType: "some/type",
          type: "attachment",
        }),
        expect.objectContaining({
          name: "without type",
          originalFileName: "some-source-without-type.ext",
          type: "attachment",
        }),
        expect.objectContaining({
          originalFileName: "some-source-only.ext",
          type: "attachment",
        }),
      ]),
    });
    expect(visitor.visitTestResult.mock.calls[0][1]).toMatchObject({
      metadata: {
        allure2_top_level_attachment_count: 4,
      },
    });
  });

  it("should expose legacy history metadata", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/legacy-history.json": "history.json",
    });

    expect(visitor.visitMetadata).toHaveBeenCalledWith(
      {
        allure2_history: {
          "history-id": {
            statistic: { failed: 1, passed: 2, total: 3 },
            items: [{ uid: "previous", status: "passed", time: { duration: 10 } }],
          },
        },
      },
      { readerId: "allure2" },
    );
  });

  it.each([
    ["history-trend.json", "allure2_history_trend"],
    ["duration-trend.json", "allure2_duration_trend"],
    ["retry-trend.json", "allure2_retry_trend"],
    ["categories-trend.json", "allure2_categories_trend"],
  ])("should expose %s metadata", async (fileName, metadataKey) => {
    const visitor = await readResults(allure2, {
      "allure2data/legacy-trend.json": fileName,
    });

    expect(visitor.visitMetadata).toHaveBeenCalledWith(
      {
        [metadataKey]: [{ buildOrder: 12, data: { total: 3 } }],
      },
      { readerId: "allure2" },
    );
  });

  it("should parse null status", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-null.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      status: "unknown",
    });
  });

  it("should parse empty status", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-not-set.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      status: "unknown",
    });
  });

  it("should parse invalid status", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-invalid.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      status: "unknown",
    });
  });

  it("should parse status case insensitive", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-case-insensitive.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      status: "passed",
    });
  });

  it("should parse message", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-message.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      message: "some message",
    });
  });

  it("should parse trace", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-trace.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      trace: "some trace",
    });
  });

  it("should parse actual", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-actual.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      actual: "some actual",
    });
  });

  it("should parse expected", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-expected.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      expected: "some expected",
    });
  });

  it("should parse multiple status detail errors", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-errors.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      errors: [
        {
          message: "first assertion",
          trace: "first trace",
          actual: "1",
          expected: "2",
        },
        {
          message: "second assertion",
          trace: "second trace",
        },
      ],
    });
  });

  it("should infer assertion diff from Playwright-style expected and received lines", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-playwright-diff.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      actual: "actual id",
      expected: "expected id",
    });
  });

  it("should infer assertion diff from Pytest rewritten equality assertions", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-pytest-diff.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const tr = visitor.visitTestResult.mock.calls[0][0];

    expect(tr).toMatchObject({
      actual: "{'id': 'actual'}",
      expected: "{'id': 'expected'}",
    });
  });

  it("should parse flaky status detail", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/status-details-flaky.json": generateTestResultName(),
      "allure2data/status-details-flaky-false.json": generateTestResultName(),
      "allure2data/status-details-flaky-not-set.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(3);

    const tr1 = visitor.visitTestResult.mock.calls[0][0];
    const tr2 = visitor.visitTestResult.mock.calls[1][0];
    const tr3 = visitor.visitTestResult.mock.calls[2][0];

    expect(tr1).toMatchObject({
      name: "flaky test",
      flaky: true,
    });

    expect(tr2).toMatchObject({
      name: "not flaky test",
      flaky: false,
    });

    expect(tr3).toMatchObject({
      name: "default not flaky test",
    });
  });

  it("should specify correct readerId", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": generateTestResultName(),
    });

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
    const { readerId } = visitor.visitTestResult.mock.calls[0][1];

    expect(readerId).eq("allure2");
  });

  it("leaves a JSON array in a result file for other readers", async () => {
    const visitor = await readResults(
      allure2,
      {
        "allure2data/invalid.json": generateTestResultName(),
      },
      false,
    );

    expect(visitor.visitTestResult).toHaveBeenCalledTimes(0);
  });

  it("should add attachments with extension", async () => {
    const fileName = `${randomUUID()}-attachment.json`;
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": fileName,
    });

    expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
    const [file, { readerId }] = visitor.visitAttachmentFile.mock.calls[0];
    expect(readerId).eq("allure2");
    expect(file.getOriginalFileName()).eq(fileName);
    expect(JSON.parse((await file.asUtf8String()) as string)).toEqual(SIMPLE_ATTACHMENT_JSON);
  });

  it("should add attachments without extension", async () => {
    const fileName = `${randomUUID()}-attachment`;
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": fileName,
    });

    expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
    const [file, { readerId }] = visitor.visitAttachmentFile.mock.calls[0];
    expect(readerId).eq("allure2");
    expect(file.getOriginalFileName()).eq(fileName);
    expect(JSON.parse((await file.asUtf8String()) as string)).toEqual(SIMPLE_ATTACHMENT_JSON);
  });

  it("should add attachments with complex extension", async () => {
    const fileName = `${randomUUID()}-attachment.tar.gz`;
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": fileName,
    });

    expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
    const [file, { readerId }] = visitor.visitAttachmentFile.mock.calls[0];
    expect(readerId).eq("allure2");
    expect(file.getOriginalFileName()).eq(fileName);
    expect(JSON.parse((await file.asUtf8String()) as string)).toEqual(SIMPLE_ATTACHMENT_JSON);
  });

  it("should parse environment.properties", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/allure2-env.properties": "environment.properties",
    });

    expect(visitor.visitMetadata).toHaveBeenCalledTimes(1);

    const metadata = visitor.visitMetadata.mock.calls[0][0];

    expect(metadata).toEqual({
      allure_environment: expect.arrayContaining([
        {
          name: "browser",
          values: ["chrome"],
        },
        {
          name: "url",
          values: ["https://allurereport.org/"],
        },
      ]),
    });
  });

  it("should parse environment.xml", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/allure2-env.xml": "environment.xml",
    });

    expect(visitor.visitMetadata).toHaveBeenCalledTimes(1);

    const metadata = visitor.visitMetadata.mock.calls[0][0];

    expect(metadata).toEqual({
      allure_environment: expect.arrayContaining([
        {
          name: "browser",
          values: ["chrome"],
        },
        {
          name: "host",
          values: ["https://allurereport.org"],
        },
        {
          name: "os.name",
          values: ["linux"],
        },
      ]),
    });
  });

  it("should parse globals with errors", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-with-errors.json": generateGlobalsName(),
    });

    expect(visitor.visitGlobals).toHaveBeenCalledTimes(1);

    const [globals] = visitor.visitGlobals.mock.calls[0];

    expect(globals.errors).toHaveLength(2);
    expect(globals.errors).toEqual([
      {
        message: "Global setup failed",
        trace: "Error: Global setup failed\n    at setup.js:10:5",
      },
      {
        message: "Teardown error",
      },
    ]);
    expect(globals.attachments).toHaveLength(0);
  });

  it("should parse globals with attachments", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-with-attachments.json": generateGlobalsName(),
    });

    expect(visitor.visitGlobals).toHaveBeenCalledTimes(1);

    const [globals] = visitor.visitGlobals.mock.calls[0];

    expect(globals.attachments).toHaveLength(2);
    expect(globals.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "Global log",
          contentType: "text/plain",
          originalFileName: "global-log.txt",
          type: "attachment",
        }),
        expect.objectContaining({
          name: "Global screenshot",
          contentType: "image/png",
          originalFileName: "global-screenshot.png",
          type: "attachment",
        }),
      ]),
    );
    expect(globals.errors).toHaveLength(0);
    expect(visitor.visitMetadata).toHaveBeenCalledWith(
      {
        allure2_global_attachment_timestamps: {
          "global-log.txt": 1724662800000,
        },
        allure2_global_error_timestamps: [],
      },
      { readerId: "allure2" },
    );
  });

  it("should parse globals with both errors and attachments", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-full.json": generateGlobalsName(),
    });

    expect(visitor.visitGlobals).toHaveBeenCalledTimes(1);

    const [globals] = visitor.visitGlobals.mock.calls[0];

    expect(globals.attachments).toHaveLength(1);
    expect(globals.attachments[0]).toMatchObject({
      name: "Setup log",
      contentType: "text/plain",
      originalFileName: "setup-log.txt",
      type: "attachment",
    });
    expect(globals.errors).toHaveLength(1);
    expect(globals.errors[0]).toEqual({
      message: "Configuration warning",
      trace: "Warning at config.js:42",
    });
  });

  it("should parse empty globals", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-empty.json": generateGlobalsName(),
    });

    expect(visitor.visitGlobals).toHaveBeenCalledTimes(1);

    const [globals] = visitor.visitGlobals.mock.calls[0];

    expect(globals.attachments).toHaveLength(0);
    expect(globals.errors).toHaveLength(0);
  });

  it("should parse globals environments", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-with-environments.json": generateGlobalsName(),
    });

    expect(visitor.visitGlobals).toHaveBeenCalledTimes(1);

    const [globals] = visitor.visitGlobals.mock.calls[0];

    expect(globals.errors).toEqual([
      {
        message: "Global setup failed",
        environment: "qa_env",
      },
    ]);
    expect(globals.attachments).toEqual([
      {
        name: "Global log",
        contentType: "text/plain",
        originalFileName: "global-log.txt",
        type: "attachment",
        environment: "qa_env",
      },
    ]);
  });

  it("should read attachment files referenced by globals", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/globals-with-attachments.json": generateGlobalsName(),
      "allure2data/global-log.txt": "global-log.txt",
      "allure2data/global-screenshot.png": "global-screenshot.png",
    });

    expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(2);
    expect(visitor.visitAttachmentFile.mock.calls.map(([file]) => file.getOriginalFileName())).toEqual([
      "global-log.txt",
      "global-screenshot.png",
    ]);
  });

  it("should not call visitGlobals for non-globals json files", async () => {
    const visitor = await readResults(allure2, {
      "allure2data/simple.json": generateTestResultName(),
    });

    expect(visitor.visitGlobals).not.toHaveBeenCalled();
  });
});
