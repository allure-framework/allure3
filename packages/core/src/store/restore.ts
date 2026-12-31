import type { TestCase, TestStepResult } from "@allurereport/core-api";
import type { AllureStoreDump, ResultFile } from "@allurereport/plugin-api";

import { type AttachmentRestoreState, isolateDumpAttachments } from "./restoreAttachments.js";

const assertDumpObject = (value: unknown, name: string) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`restored ${name} must be an object`);
  }
};

const assertDumpArray = (value: unknown, name: string) => {
  if (!Array.isArray(value)) {
    throw new TypeError(`restored ${name} must be an array`);
  }
};

const assertOptionalString = (value: unknown, name: string) => {
  if (value != null && typeof value !== "string") {
    throw new TypeError(`restored ${name} must be a string`);
  }
};

const validateRestoredTestCase = (testCase: TestCase) => {
  assertDumpObject(testCase, "test case");
  assertOptionalString(testCase.allureId, "test case allureId");
  assertOptionalString(testCase.externalId, "test case externalId");
  assertOptionalString(testCase.fullName, "test case fullName");
};

const validateRestoredSteps = (steps: TestStepResult[] | undefined) => {
  if (steps === undefined) {
    return;
  }
  assertDumpArray(steps, "steps");
  for (const step of steps) {
    assertDumpObject(step, "step");
    if (step.type === "attachment") {
      assertDumpObject(step.link, "attachment step link");
    } else {
      validateRestoredSteps(step.steps);
    }
  }
};

const restoredIndexEntries = (index: Record<string, string[]> = {}, name: string) => {
  assertDumpObject(index, name);
  const entries = Object.entries(index);

  for (const [key, ids] of entries) {
    if (!Array.isArray(ids)) {
      throw new TypeError(`restored ${name}[${JSON.stringify(key)}] must be an array`);
    }
  }

  return entries;
};

export const appendRestoredIndex = <T>(
  target: Map<string, T[]>,
  entries: [string, string[]][],
  values: ReadonlyMap<string, T>,
) => {
  for (const [key, ids] of entries) {
    let items = target.get(key);
    for (const id of ids) {
      const item = values.get(id);
      if (!item) {
        continue;
      }
      if (!items) {
        items = [];
        target.set(key, items);
      }
      items.push(item);
    }
  }
};

const readList = <T>(value: T[] = [], name: string) => {
  assertDumpArray(value, name);
  return value;
};

// The report skips a rejected ZIP and continues with the same store. Finish reading the dump and files before merging them.
export const prepareStoreDump = (
  dump: AllureStoreDump,
  files: Record<string, ResultFile>,
  existing: AttachmentRestoreState,
) => {
  const { metadata = {} } = dump;
  assertDumpObject(metadata, "metadata");
  assertDumpObject(dump.testCases, "testCases");
  assertDumpObject(dump.testResults, "testResults");
  assertDumpObject(dump.attachments, "attachments");
  assertDumpObject(dump.fixtures, "fixtures");
  assertDumpArray(dump.environments, "environments");
  for (const environment of dump.environments) {
    if (typeof environment !== "string") {
      assertDumpObject(environment, "environment");
    }
  }

  const globalErrors = readList(dump.globalErrors, "globalErrors");
  for (const error of globalErrors) {
    assertDumpObject(error, "global error");
  }
  const inputFailures = readList(dump.inputFailures, "inputFailures").map((failure) => {
    assertDumpObject(failure, "input failure");
    if (
      (failure.kind !== "result" && failure.kind !== "metric") ||
      typeof failure.name !== "string" ||
      /[\\/]/.test(failure.name)
    ) {
      throw new TypeError("Invalid restored input failure");
    }
    return { kind: failure.kind, name: failure.name };
  });
  const qualityGateResults = readList(dump.qualityGateResults, "qualityGateResults").map((result) => {
    assertDumpObject(result, "quality gate result");
    return structuredClone(result);
  });
  const testCases = Object.values(dump.testCases);
  testCases.forEach(validateRestoredTestCase);
  const testResults = Object.values(dump.testResults);
  for (const result of testResults) {
    assertDumpObject(result, "test result");
    assertOptionalString(result.fullName, "test result fullName");
    if (result.parameters != null) {
      assertDumpArray(result.parameters, "test result parameters");
    }
    if (result.testCase != null) {
      validateRestoredTestCase(result.testCase);
    }
    validateRestoredSteps(result.steps);
  }
  const fixtures = Object.entries(dump.fixtures);
  for (const [, fixture] of fixtures) {
    assertDumpObject(fixture, "fixture");
    validateRestoredSteps(fixture.steps);
  }
  const attachments = Object.entries(dump.attachments);
  for (const [, attachment] of attachments) {
    assertDumpObject(attachment, "attachment");
  }

  const testAttachments = restoredIndexEntries(dump.indexAttachmentByTestResult, "indexAttachmentByTestResult");
  const fixtureAttachments = restoredIndexEntries(dump.indexAttachmentByFixture, "indexAttachmentByFixture");
  const testFixtures = restoredIndexEntries(dump.indexFixturesByTestResult, "indexFixturesByTestResult");
  const globals = readList(dump.globalAttachmentIds, "globalAttachmentIds");
  const { dump: stateDump, files: bodies } = isolateDumpAttachments(dump, files, existing);

  const contents = Object.entries(bodies).map(([id, content]) => {
    const link = Object.hasOwn(stateDump.attachments, id) ? stateDump.attachments[id] : existing.attachments.get(id);
    if (!link) {
      return { id, content };
    }
    const details = {
      missed: false,
      contentType: link.contentType ?? content.getContentType(),
      contentLength: content.getContentLength(),
      ext: link.ext || content.getExtension(),
    };
    return { id, content, link, details };
  });

  return {
    stateDump,
    metadata,
    testCases,
    testResults: stateDump.testResults === dump.testResults ? testResults : Object.values(stateDump.testResults),
    fixtures: stateDump.fixtures === dump.fixtures ? fixtures : Object.entries(stateDump.fixtures),
    attachments: stateDump.attachments === dump.attachments ? attachments : Object.entries(stateDump.attachments),
    contents,
    globalErrors,
    qualityGateResults,
    inputFailures,
    globalAttachmentIds: stateDump.globalAttachmentIds ?? globals,
    ingestOrder: readList(dump.testResultIdsIngestOrder ?? [], "testResultIdsIngestOrder"),
    testAttachments:
      stateDump.indexAttachmentByTestResult === dump.indexAttachmentByTestResult
        ? testAttachments
        : Object.entries(stateDump.indexAttachmentByTestResult),
    fixtureAttachments:
      stateDump.indexAttachmentByFixture === dump.indexAttachmentByFixture
        ? fixtureAttachments
        : Object.entries(stateDump.indexAttachmentByFixture),
    testFixtures:
      stateDump.indexFixturesByTestResult === dump.indexFixturesByTestResult
        ? testFixtures
        : Object.entries(stateDump.indexFixturesByTestResult),
  };
};
