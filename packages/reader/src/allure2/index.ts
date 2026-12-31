import * as console from "node:console";
import { randomUUID } from "node:crypto";

import { type AllureMetricResult, ExpressionError, normalizeQualityGateResult, notNull } from "@allurereport/core-api";
import type {
  RawGlobalAttachment,
  RawGlobalError,
  RawFixtureResult,
  RawStep,
  RawTestAttachment,
  RawError,
  RawTestLabel,
  RawTestLink,
  RawTestParameter,
  RawTestResult,
  RawTestStatus,
  ResultsReader,
  ResultsVisitor,
} from "@allurereport/reader-api";
import { XMLParser } from "fast-xml-parser";

import type { Category, ExecutorInfo } from "../model.js";
import { parseProperties } from "../properties.js";
import { ensureArray, ensureBoolean, ensureInt, ensureString } from "../utils.js";
import { cleanBadXmlCharacters, isStringAnyRecord, isStringAnyRecordArray } from "../xml-utils.js";
import type {
  Attachment,
  FixtureResult,
  GlobalAttachment,
  GlobalStatusDetails,
  Globals,
  Label,
  Link,
  Parameter,
  Status,
  StatusDetails,
  StepResult,
  TestResult,
  TestResultContainer,
} from "./model.js";
import { ParameterMode } from "./model.js";

const arrayTags: Set<string> = new Set(["environment.parameter"]);

const xmlParser = new XMLParser({
  parseTagValue: false,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  allowBooleanAttributes: true,
  processEntities: false,
  isArray: (tagName, jPath) => arrayTags.has(jPath.toString()),
});

const readerId = "allure2";

const historyMetadataKeys: Record<string, string> = {
  "history.json": "allure2_history",
  "history-trend.json": "allure2_history_trend",
  "duration-trend.json": "allure2_duration_trend",
  "retry-trend.json": "allure2_retry_trend",
  "categories-trend.json": "allure2_categories_trend",
};

type AssertionDiff = Pick<RawTestResult, "actual" | "expected">;

const stripAnsi = (value: string) =>
  // eslint-disable-next-line no-control-regex
  value.replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, "");

const trimDiffValue = (value?: string) => value?.trim().replace(/^["'`](.*)["'`]$/s, "$1");

const findLabeledAssertionDiff = (text: string): AssertionDiff | undefined => {
  const expected = text.match(/^\s*Expected(?:\s+\w+)?:\s*(?<value>.+)\s*$/im)?.groups?.value;
  const actual = text.match(/^\s*(?:Received|Actual)(?:\s+\w+)?:\s*(?<value>.+)\s*$/im)?.groups?.value;

  const normalizedActual = trimDiffValue(actual);
  const normalizedExpected = trimDiffValue(expected);

  return normalizedActual && normalizedExpected
    ? { actual: normalizedActual, expected: normalizedExpected }
    : undefined;
};

const findPytestAssertionDiff = (text: string): AssertionDiff | undefined => {
  const lines = text.split(/\r?\n/).map((line) =>
    line
      .replace(/^\s*(?:E\s+|>\s*)/, "")
      .replace(/^AssertionError:\s*/, "")
      .trim(),
  );

  for (const line of lines) {
    const match = line.match(/^assert\s+(?<actual>.+?)\s+==\s+(?<expected>.+)$/);

    if (!match?.groups) {
      continue;
    }

    const actual = trimDiffValue(match.groups.actual);
    const expected = trimDiffValue(match.groups.expected);

    if (actual && expected) {
      return { actual, expected };
    }
  }

  return undefined;
};

const inferAssertionDiff = (message?: string, trace?: string, actual?: string, expected?: string): AssertionDiff => {
  if (actual || expected) {
    return { actual, expected };
  }

  const text = stripAnsi([message, trace].filter(Boolean).join("\n"));
  const inferredDiff = findLabeledAssertionDiff(text) ?? findPytestAssertionDiff(text);

  return inferredDiff ?? { actual, expected };
};

const isAllure2AttachmentFileName = (fileName: string): boolean => {
  const attachmentIdx = fileName.lastIndexOf("-attachment");

  if (attachmentIdx === -1) {
    return false;
  }

  const suffix = fileName.slice(attachmentIdx + "-attachment".length);

  return suffix === "" || suffix.startsWith(".");
};

const QUALITY_GATE_RESULT_FILE_SUFFIX = "-quality-gate.json";

/**
 * @deprecated Kept only for reading AllureCheckResult files created before unified quality gate results.
 */
const LEGACY_CHECK_RESULT_FILE_SUFFIX = "-check.json";

const isQualityGateResultFileName = (fileName: string): boolean =>
  fileName.endsWith(QUALITY_GATE_RESULT_FILE_SUFFIX) || fileName.endsWith(LEGACY_CHECK_RESULT_FILE_SUFFIX);

// Keep reading the deprecated -perf.json and performance.json result formats.
const isMetricResultFile = (fileName: string): boolean =>
  fileName.endsWith("-metric.json") || fileName.endsWith("-perf.json") || fileName === "performance.json";

const matchesAllure2File = (fileName: string): boolean => {
  if (isQualityGateResultFileName(fileName)) return true;
  if (fileName.endsWith("-result.json")) return true;
  if (isMetricResultFile(fileName)) return true;
  if (fileName.endsWith("-container.json")) return true;
  if (fileName.endsWith("-globals.json")) return true;
  if (isAllure2AttachmentFileName(fileName)) return true;
  if (fileName === "executor.json") return true;
  if (fileName === "categories.json") return true;
  if (fileName === "environment.properties") return true;
  if (fileName === "environment.xml") return true;
  if (fileName in historyMetadataKeys) return true;
  return false;
};

export const allure2: ResultsReader = {
  matches: (data) => matchesAllure2File(data.getOriginalFileName()),
  read: async (visitor, data) => {
    const originalFileName = data.getOriginalFileName();

    if (isQualityGateResultFileName(originalFileName)) {
      try {
        const parsed = await data.asJson<unknown>();

        if (parsed && isStringAnyRecord(parsed)) {
          await processQualityGateResult(
            visitor,
            parsed,
            originalFileName,
            originalFileName.endsWith(LEGACY_CHECK_RESULT_FILE_SUFFIX),
          );
        }

        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    const metric = isMetricResultFile(originalFileName);
    if (metric || originalFileName.endsWith("-result.json")) {
      const kind = metric ? "metric" : "result";
      let visiting = false;
      try {
        const parsed = await data.asJson<unknown>();
        if (metric && Array.isArray(parsed)) {
          visiting = true;
          await visitor.visitMetrics(parsed as AllureMetricResult[], { readerId, metadata: { originalFileName } });
        } else if (!metric && parsed && isStringAnyRecord(parsed)) {
          visiting = true;
          await processTestResult(visitor, parsed, originalFileName);
        } else if (!metric && Array.isArray(parsed) && parsed.length === 0) {
          // An empty Cucumber shard has no features to identify it. Keep the bytes for possible attachment links.
          visiting = true;
          await visitor.visitAttachmentFile(data, { readerId });
        } else {
          visitor.recordInputFailure?.(data, kind, parsed === undefined ? "read" : "format");
          return false;
        }
        return true;
      } catch (e) {
        if (e instanceof ExpressionError) {
          throw e;
        }
        visitor.recordInputFailure?.(data, kind, visiting ? "visit" : "read");
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    if (originalFileName.endsWith("-container.json")) {
      const parsed = await data.asJson<Partial<TestResultContainer>>();

      if (parsed) {
        await processTestResultContainer(visitor, parsed);
      }

      return true;
    }

    if (originalFileName.endsWith("-globals.json")) {
      const parsed = await data.asJson<Globals>();

      if (parsed) {
        await processGlobals(visitor, parsed);
      }

      return true;
    }

    const historyMetadataKey = historyMetadataKeys[originalFileName];
    if (historyMetadataKey) {
      try {
        const parsed = await data.asJson<unknown>();

        if (parsed && (isStringAnyRecord(parsed) || isStringAnyRecordArray(parsed))) {
          await visitor.visitMetadata({ [historyMetadataKey]: parsed }, { readerId });
        }

        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    if (originalFileName === "executor.json") {
      try {
        const parsed = await data.asJson<unknown>();
        if (parsed && isStringAnyRecord(parsed)) {
          await processExecutor(visitor, parsed);
        }
        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    if (originalFileName === "categories.json") {
      try {
        const parsed = await data.asJson<unknown>();
        if (parsed && isStringAnyRecordArray(parsed)) {
          await processCategories(visitor, parsed);
        }
        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    if (originalFileName === "environment.properties") {
      try {
        const raw = await data.asUtf8String();
        if (raw) {
          const parsed = parseProperties(raw);
          if (parsed && isStringAnyRecord(parsed)) {
            await processEnvironment(visitor, parsed);
          }
        }
        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    if (originalFileName === "environment.xml") {
      try {
        const asBuffer = await data.asBuffer();
        if (!asBuffer) {
          return false;
        }
        const content = cleanBadXmlCharacters(asBuffer).toString("utf-8");
        const parsed = xmlParser.parse(content);
        if (isStringAnyRecord(parsed)) {
          await processEnvironmentXml(visitor, parsed);
        }
        return true;
      } catch (e) {
        console.error("error parsing", originalFileName, e);
        return false;
      }
    }

    // This is essential in case we need to attach valid result files
    // e.g. like in allure2.test.ts. Under core dispatch, only files matched
    // by matchesAllure2File reach this fallback, so the remaining case is an
    // Allure 2 attachment.
    await visitor.visitAttachmentFile(data, { readerId });
    return true;
  },

  readerId: () => readerId,
};

const processTestResult = async (visitor: ResultsVisitor, result: Partial<TestResult>, originalFileName: string) => {
  const links = result?.links?.filter(notNull) ?? [];
  const topLevelAttachmentCount = result?.attachments?.filter(notNull).length ?? 0;
  const message = ensureString(result?.statusDetails?.message);
  const trace = ensureString(result?.statusDetails?.trace);
  const diff = inferAssertionDiff(
    message,
    trace,
    ensureString(result?.statusDetails?.actual, ""),
    ensureString(result?.statusDetails?.expected, ""),
  );
  const errors = ensureArray<StatusDetails>(result?.statusDetails?.errors)
    ?.filter(notNull)
    .map<RawError>((error) => {
      const errorMessage = ensureString(error.message);
      const errorTrace = ensureString(error.trace);
      const errorDiff = inferAssertionDiff(
        errorMessage,
        errorTrace,
        ensureString(error.actual, ""),
        ensureString(error.expected, ""),
      );

      return {
        message: errorMessage,
        trace: errorTrace,
        actual: errorDiff.actual,
        expected: errorDiff.expected,
      };
    });
  const dest: RawTestResult = {
    uuid: ensureString(result.uuid),
    titlePath: result?.titlePath?.length ? result.titlePath : [],
    fullName: ensureString(result.fullName),
    name: ensureString(result.name),
    testId: ensureString(result.testCaseId),
    historyId: ensureString(result.historyId),

    start: ensureInt(result.start),
    stop: ensureInt(result.stop),

    description: ensureString(result.description),
    descriptionHtml: ensureString(result.descriptionHtml),
    precondition: ensureString(result.precondition),
    preconditionHtml: ensureString(result.preconditionHtml),
    expectedResult: ensureString(result.expectedResult),
    expectedResultHtml: ensureString(result.expectedResultHtml),

    status: convertStatus(result.status),
    message,
    trace,
    actual: diff.actual,
    expected: diff.expected,
    errors,
    flaky: ensureBoolean(result?.statusDetails?.flaky),
    known: ensureBoolean(result?.statusDetails?.known),
    muted: ensureBoolean(result?.statusDetails?.muted),

    parameters: result?.parameters?.filter(notNull)?.map(convertParameter),
    steps: [
      ...(result?.steps?.filter(notNull)?.map(convertStep) ?? []),
      ...(result?.attachments?.filter(notNull)?.map(convertAttachment) ?? []),
    ],
    links: links.map(convertLink),
    labels: result.labels?.filter(notNull)?.map(convertLabel),
  };

  await visitor.visitTestResult(dest, {
    readerId,
    metadata: {
      originalFileName,
      allure2_links: links,
      allure2_top_level_attachment_count: topLevelAttachmentCount,
    },
  });
};

const processQualityGateResult = async (
  visitor: ResultsVisitor,
  result: Record<string, any>,
  originalFileName: string,
  legacy: boolean,
) => {
  const normalizedResult = normalizeQualityGateResult(result, {
    ...(legacy ? { legacyCheckFallbackKey: originalFileName.replace(/-check\.json$/, "") } : {}),
  });

  if (normalizedResult) {
    await visitor.visitQualityGateResult(normalizedResult, { readerId, metadata: { originalFileName } });
  }
};

const processExecutor = async (visitor: ResultsVisitor, result: Partial<ExecutorInfo>) => {
  await visitor.visitMetadata(
    {
      allure2_executor: {
        name: ensureString(result.name),
        type: ensureString(result.type),
        url: ensureString(result.url),
        buildOrder: ensureInt(result.buildOrder),
        buildName: ensureString(result.buildName),
        buildUrl: ensureString(result.buildUrl),
        reportName: ensureString(result.reportName),
        reportUrl: ensureString(result.reportUrl),
      },
    },
    { readerId },
  );
};

const processCategories = async (visitor: ResultsVisitor, result: Partial<Category>[]) => {
  const data = result.map((value) => ({
    name: ensureString(value.name),
    description: ensureString(value.description),
    descriptionHtml: ensureString(value.descriptionHtml),
    messageRegex: ensureString(value.messageRegex),
    traceRegex: ensureString(value.traceRegex),
    matchedStatuses: Array.isArray(value.matchedStatuses)
      ? value.matchedStatuses.map((v) => ensureString(v)).filter(notNull)
      : [],
    flaky: ensureBoolean(value.flaky),
  }));

  await visitor.visitMetadata(
    {
      allure2_categories: data,
    },
    { readerId },
  );
};

const processEnvironmentXml = async (visitor: ResultsVisitor, result: Record<string, any>) => {
  const { environment } = result;
  if (!isStringAnyRecord(environment)) {
    return;
  }
  const { parameter: parameters } = environment;
  if (!isStringAnyRecordArray(parameters)) {
    return;
  }
  const data: { name: string; values: string[] }[] = [];
  parameters.forEach((param) => {
    const { key, value } = param;
    const stringKey = ensureString(key);
    const stringValue = ensureString(value);
    if (stringKey && stringValue) {
      data.push({ name: stringKey, values: [stringValue] });
    }
  });

  await visitor.visitMetadata(
    {
      allure_environment: data,
    },
    {
      readerId,
    },
  );
};

const processEnvironment = async (visitor: ResultsVisitor, result: Record<string, any>) => {
  const data = Object.keys(result).map((key: string) => {
    const rawValue = result[key];
    const value = typeof rawValue === "string" ? rawValue : JSON.stringify(rawValue);
    return {
      name: key,
      values: [value],
    };
  });

  await visitor.visitMetadata(
    {
      allure_environment: data,
    },
    {
      readerId,
    },
  );
};

const processFixtures = async (
  visitor: ResultsVisitor,
  fixtures: FixtureResult[] | undefined,
  type: RawFixtureResult["type"],
  children: string[],
) => {
  if (fixtures) {
    for (const fixture of fixtures) {
      const dist = convertFixture(type, children, fixture);
      await visitor.visitTestFixtureResult(dist, {
        readerId,
        metadata: {
          allure2_top_level_attachment_count: fixture?.attachments?.filter(notNull).length ?? 0,
        },
      });
    }
  }
};

const processTestResultContainer = async (visitor: ResultsVisitor, result: Partial<TestResultContainer>) => {
  if (result.children && result.children.length > 0) {
    await processFixtures(visitor, result.befores, "before", result.children);
    await processFixtures(visitor, result.afters, "after", result.children);
  }
};

const processGlobals = async (visitor: ResultsVisitor, globals: Globals) => {
  const { attachments = [], errors = [] } = globals;
  const normalizedAttachments = Array.isArray(attachments) ? attachments : [];
  const normalizedErrors = isStringAnyRecordArray(errors) ? errors : [];
  const attachmentTimestamps = Object.fromEntries(
    normalizedAttachments
      .filter((attachment) => typeof attachment.timestamp === "number" && typeof attachment.source === "string")
      .map((attachment) => [attachment.source!, attachment.timestamp!]),
  );
  const errorTimestamps = normalizedErrors.map((error) => ensureInt(error.timestamp));

  await visitor.visitMetadata(
    {
      allure2_global_attachment_timestamps: attachmentTimestamps,
      allure2_global_error_timestamps: errorTimestamps,
    },
    { readerId },
  );

  await visitor.visitGlobals(
    {
      attachments: normalizedAttachments.map((attachment) => convertGlobalAttachment(attachment)),
      errors: normalizedErrors.map((error) => convertGlobalError(error)),
    },
    { readerId },
  );
};

const convertStatus = (status: Status | string | null | undefined): RawTestStatus => {
  switch ((status ?? "unknown").toLowerCase()) {
    case "failed":
      return "failed";
    case "broken":
      return "broken";
    case "passed":
      return "passed";
    case "skipped":
      return "skipped";
    default:
      return "unknown";
  }
};

const convertFixture = (type: "before" | "after", children: string[], fixture: FixtureResult): RawFixtureResult => {
  return {
    uuid: randomUUID(),
    testResults: children,
    type,
    name: fixture.name,
    start: ensureInt(fixture.start),
    stop: ensureInt(fixture.stop),
    status: convertStatus(fixture.status),
    message: ensureString(fixture?.statusDetails?.message),
    trace: ensureString(fixture?.statusDetails?.trace),
    steps: [
      ...(fixture?.steps?.filter(notNull)?.map(convertStep) ?? []),
      ...(fixture?.attachments?.filter(notNull)?.map(convertAttachment) ?? []),
    ],
  };
};

const convertStep = (step: StepResult): RawStep => {
  const steps = step?.steps ?? [];
  const attachments = step?.attachments ?? [];

  // support for attachment meta steps https://github.com/allure-framework/allure2/pull/2107
  if (steps.length === 0 && attachments.length === 1 && step.name === attachments[0].name) {
    return {
      ...convertAttachment(attachments[0]),
      start: step.start,
      stop: step.stop,
    };
  }

  return {
    name: ensureString(step.name),
    parameters: step?.parameters?.filter(notNull)?.map(convertParameter),
    status: convertStatus(step.status),
    message: ensureString(step?.statusDetails?.message),
    trace: ensureString(step?.statusDetails?.trace),
    steps: [
      ...(steps.filter(notNull)?.map(convertStep) ?? []),
      ...(attachments.filter(notNull)?.map(convertAttachment) ?? []),
    ],
    start: ensureInt(step.start),
    stop: ensureInt(step.stop),
    type: "step",
  };
};

const convertParameter = ({ mode, name, value, excluded }: Parameter): RawTestParameter => {
  return {
    name: ensureString(name),
    value: ensureString(value),
    excluded: ensureBoolean(excluded),
    hidden: mode === ParameterMode.HIDDEN,
    masked: mode === ParameterMode.MASKED,
  };
};

const convertAttachment = ({ name, type, source }: Attachment): RawTestAttachment => {
  return {
    name: ensureString(name),
    contentType: ensureString(type),
    originalFileName: ensureString(source),
    type: "attachment",
  };
};

const convertGlobalAttachment = ({ environment, ...attachment }: GlobalAttachment): RawGlobalAttachment => {
  return {
    ...convertAttachment(attachment),
    environment: ensureString(environment),
  };
};

const convertGlobalError = ({ environment, ...error }: GlobalStatusDetails): RawGlobalError => {
  return {
    message: ensureString(error.message),
    trace: ensureString(error.trace),
    expected: ensureString(error.expected),
    actual: ensureString(error.actual),
    environment: ensureString(environment),
  };
};

const convertLabel = ({ name, value }: Label): RawTestLabel => {
  return {
    name: ensureString(name),
    ...(value === undefined || value === null ? {} : { value: String(value) }),
  };
};

const convertLink = ({ name, url, type }: Link): RawTestLink => {
  return {
    name: ensureString(name),
    url: ensureString(url),
    type: ensureString(type),
  };
};
