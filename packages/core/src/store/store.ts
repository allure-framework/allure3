import { extname } from "node:path";

/* eslint max-lines: off */
import {
  type AllureHistory,
  type AllureMetricResult,
  type AllureQualityGateResult,
  type AttachmentLink,
  type AttachmentLinkLinked,
  type DefaultLabelsConfig,
  DEFAULT_ENVIRONMENT,
  ExpressionError,
  DEFAULT_ENVIRONMENT_IDENTITY,
  UNRESOLVED_ENVIRONMENT,
  type DynamicEnvironmentResolver,
  type EnvironmentIdentity,
  type EnvironmentsConfig,
  type FlakyDetectionConfig,
  type GlobalAttachmentLink,
  type HistoryDataPoint,
  type HistoryTestResult,
  type ResolutionIssue,
  type ResolutionsConfig,
  type MetricSample,
  type MetricsConfig,
  type ReportVariables,
  type Statistic,
  type TestCase,
  type TestEnvGroup,
  type TestError,
  type TestFixtureResult,
  type TestResult,
  type TestStepResult,
  calculateEnvironmentHash,
  calculateParametersHash,
  calculateRetryHash,
  calculateTestCaseHash,
  compareBy,
  createDictionary,
  fallbackTestCaseIdLabelName,
  createHistoryTestResultLookup,
  hasRetriesStatusChange,
  normalizeHistoryDataPoint,
  ordinal,
  reverse,
  resolveMetricSamples,
  resolveMetricUnit,
  validateMetricsConfig,
  validateEnvironmentId,
  validateEnvironmentName,
} from "@allurereport/core-api";
import {
  type AllureStore,
  type AllureStoreDump,
  type ExitCode,
  type PluginGlobalError,
  type RealtimeEventsDispatcher,
  type RealtimeSubscriber,
  type ResultFile,
  type TestResultFilter,
  md5,
} from "@allurereport/plugin-api";
import type {
  RawFixtureResult,
  RawGlobals,
  RawMetadata,
  RawTestResult,
  ReaderContext,
  ResultsVisitor,
} from "@allurereport/reader-api";

import { createResolutionIssue, getResolutionByRules, isIgnoredFailure } from "../resolutions.js";
import {
  environmentIdentityById,
  normalizeEnvironmentDescriptorMap,
  resolveDynamicEnvironmentIdentity,
  type DynamicEnvironmentIdentity,
  resolveEnvironmentIdentity,
  resolveStoredEnvironmentIdentity,
  validateAllowedEnvironmentId,
} from "../utils/environment.js";
import { createFlakyDetector, supportsFlakyDetection } from "../utils/flaky.js";
import { getStatusTransition, hasSignificantStatus } from "../utils/new.js";
import { testFixtureResultRawToState, testResultRawToState } from "./convert.js";
import { InputFailures } from "./inputFailures.js";
import { appendRestoredIndex, prepareStoreDump } from "./restore.js";
import { RetrySubstore } from "./retrySubstore.js";

const DYNAMIC_ENVIRONMENTS_WARN_THRESHOLD = 50;

const index = <T>(indexMap: Map<string, T[]>, key: string | null | undefined, ...items: T[]) => {
  if (key) {
    let current = indexMap.get(key);
    if (!current) {
      current = [];
      indexMap.set(key, current);
    }

    current.push(...items);
  }
};

export const mapToObject = <K extends string | number | symbol, T = any>(map: Map<K, T>): Record<K, T> => {
  const result: Record<string | number | symbol, T> = {};

  map.forEach((value, key) => {
    result[key] = value;
  });

  return result;
};

export const updateMapWithRecord = <K extends string | number | symbol, T = any>(
  map: Map<K, T>,
  record: Record<K, T>,
): Map<K, T> => {
  Object.entries(record).forEach(([key, value]) => {
    map.set(key as K, value as T);
  });

  return map;
};

export const markAttachmentLinkMissed = (attachment: AttachmentLink) => {
  attachment.missed = true;
  if ("contentLength" in attachment) {
    delete attachment.contentLength;
  }
};

const relinkAttachmentSteps = (steps: TestStepResult[] = [], attachments: Map<string, AttachmentLink>) => {
  steps.forEach((step) => {
    if (step.type === "attachment") {
      const restoredLink = attachments.get(step.link.id);

      if (restoredLink && restoredLink.used) {
        step.link = restoredLink;
      }
      return;
    }

    relinkAttachmentSteps(step.steps, attachments);
  });
};

export class DefaultAllureStore implements AllureStore, ResultsVisitor {
  readonly #testResults: Map<string, TestResult>;
  readonly #restoredAttachmentIds = new Set<string>();
  readonly #attachments: Map<string, AttachmentLink>;
  readonly #attachmentContents: Map<string, ResultFile>;
  readonly #testCases: Map<string, TestCase>;
  readonly #metadata: Map<string, any>;
  readonly #history: AllureHistory | undefined;
  readonly #includePassedTests: boolean;
  readonly #detectFlaky: (tr: TestResult, history: (HistoryTestResult | undefined)[]) => boolean;
  readonly #resolutionsConfig: ResolutionsConfig | undefined;
  readonly #resolutionIssues: Map<string, ResolutionIssue> = new Map();
  readonly #testResultIdsByResolutionIssueId: Map<string, Set<string>> = new Map();
  readonly #resolutionIssueIdByTestResultId: Map<string, string> = new Map();
  readonly #fixtures: Map<string, TestFixtureResult>;
  readonly #defaultLabels: DefaultLabelsConfig = {};
  readonly #environment: EnvironmentIdentity | undefined;
  readonly #environmentsConfig: EnvironmentsConfig = {};
  readonly #dynamicEnvironments: DynamicEnvironmentResolver | undefined;
  // the original values of the dynamic environments by id, to reject different values normalized to the same id
  readonly #dynamicEnvironmentSources: Map<string, string> = new Map();
  readonly #dynamicEnvironmentIds: Set<string> = new Set();
  readonly #unusableDynamicEnvironmentValues: Set<string> = new Set();
  #dynamicEnvironmentsWarned = false;
  readonly #reportVariables: ReportVariables = {};
  readonly #realtimeDispatcher?: RealtimeEventsDispatcher;
  readonly #realtimeSubscriber?: RealtimeSubscriber;
  readonly #allowedEnvironmentIds: Set<string>;
  readonly #retrySubstore: RetrySubstore;
  readonly #testResultIdsByEnvironmentId: Map<string, Set<string>> = new Map();

  readonly indexTestResultByTestCase: Map<string, TestResult[]> = new Map<string, TestResult[]>();
  readonly indexTestResultByEnvironmentId: Map<string, TestResult[]> = new Map<string, TestResult[]>();
  readonly indexTestResultByRetryHash: Map<string, TestResult[]> = new Map<string, TestResult[]>();
  readonly indexAttachmentByTestResult: Map<string, AttachmentLink[]> = new Map<string, AttachmentLink[]>();
  readonly indexAttachmentByFixture: Map<string, AttachmentLink[]> = new Map<string, AttachmentLink[]>();
  readonly indexFixturesByTestResult: Map<string, TestFixtureResult[]> = new Map<string, TestFixtureResult[]>();

  #globalAttachmentIds: string[] = [];
  #globalAttachmentIdsByEnv: Map<string, string[]> = new Map();
  #globalErrors: PluginGlobalError[] = [];
  #globalErrorsByEnv: Map<string, PluginGlobalError[]> = new Map();
  #processGlobalAttachmentIds: string[] = [];
  #processGlobalAttachmentIdsByEnv: Map<string, string[]> = new Map();
  #processGlobalErrors: PluginGlobalError[] = [];
  #processGlobalErrorsByEnv: Map<string, PluginGlobalError[]> = new Map();
  #globalExitCode: ExitCode | undefined;
  #qualityGateResults: AllureQualityGateResult[] = [];
  readonly inputFailures = new InputFailures((file) => {
    const id = this.#readerAttachmentId(file.getOriginalFileName());
    return this.#attachments.get(id)?.used === true && this.#attachmentContents.get(id) === file;
  });
  readonly recordInputFailure = this.inputFailures.record;
  #metrics: MetricSample[] = [];
  #metricsConfig: MetricsConfig = {};
  #historyPoints: HistoryDataPoint[] = [];
  #historyLookup?: ReturnType<typeof createHistoryTestResultLookup>;
  #environments: EnvironmentIdentity[] = [];

  constructor(params?: {
    history?: AllureHistory;
    flakyDetection?: FlakyDetectionConfig;
    resolutionsConfig?: ResolutionsConfig;
    realtimeDispatcher?: RealtimeEventsDispatcher;
    realtimeSubscriber?: RealtimeSubscriber;
    defaultLabels?: DefaultLabelsConfig;
    environment?: string;
    allowedEnvironments?: string[];
    environmentsConfig?: EnvironmentsConfig;
    dynamicEnvironments?: DynamicEnvironmentResolver;
    reportVariables?: ReportVariables;
    metrics?: MetricsConfig;
    /** @deprecated Use metrics. */
    performance?: MetricsConfig;
  }) {
    const {
      history,
      flakyDetection,
      resolutionsConfig,
      realtimeDispatcher,
      realtimeSubscriber,
      defaultLabels = {},
      environment,
      allowedEnvironments,
      environmentsConfig = {},
      dynamicEnvironments,
      reportVariables = {},
      metrics: metricsConfig = params?.performance ?? {},
    } = params ?? {};
    const errors: string[] = [];
    const {
      normalized: normalizedEnvironmentsConfig,
      identities,
      errors: configErrors,
    } = normalizeEnvironmentDescriptorMap(environmentsConfig, "environmentsConfig");

    errors.push(...configErrors);

    const forcedEnvironment = resolveEnvironmentIdentity(
      {
        environment,
      },
      normalizedEnvironmentsConfig,
      "store constructor",
    );

    errors.push(...forcedEnvironment.errors);

    if (
      dynamicEnvironments &&
      (UNRESOLVED_ENVIRONMENT in normalizedEnvironmentsConfig ||
        forcedEnvironment.identity?.id === UNRESOLVED_ENVIRONMENT)
    ) {
      errors.push(
        `the environment id ${JSON.stringify(UNRESOLVED_ENVIRONMENT)} is reserved for the dynamic environments fallback`,
      );
    }

    const resolvedEnvironment = forcedEnvironment.identity;

    if (errors.length > 0) {
      throw new Error(errors.join("; "));
    }

    const environments = [...identities];

    if (resolvedEnvironment) {
      environments.push(resolvedEnvironment);
    }

    this.#testResults = new Map<string, TestResult>();
    this.#attachments = new Map<string, AttachmentLink>();
    this.#attachmentContents = new Map<string, ResultFile>();
    this.#testCases = new Map<string, TestCase>();
    this.#metadata = new Map<string, any>();
    this.#fixtures = new Map<string, TestFixtureResult>();
    this.#history = history;
    this.#includePassedTests = flakyDetection?.includePassedTests ?? false;
    this.#detectFlaky = createFlakyDetector(flakyDetection);
    this.#resolutionsConfig = resolutionsConfig;
    validateMetricsConfig(metricsConfig);
    this.#metricsConfig = metricsConfig;

    this.#realtimeDispatcher = realtimeDispatcher;
    this.#realtimeSubscriber = realtimeSubscriber;
    this.#defaultLabels = defaultLabels;
    this.#environmentsConfig = normalizedEnvironmentsConfig;
    this.#dynamicEnvironments = dynamicEnvironments;
    this.#environment = resolvedEnvironment;
    this.#reportVariables = reportVariables;
    this.#allowedEnvironmentIds = new Set(allowedEnvironments ?? []);
    this.#retrySubstore = new RetrySubstore();

    this.#addEnvironments(environments);

    this.#realtimeSubscriber?.onQualityGateResults((results: AllureQualityGateResult[]) => {
      const normalizedResults = results.map((result) => this.#normalizeQualityGateResult(result));

      this.#qualityGateResults.push(...normalizedResults);
      this.#addQualityGateEnvironments(normalizedResults);
    });
    this.#realtimeSubscriber?.onGlobalExitCode((exitCode: ExitCode) => {
      this.#globalExitCode = exitCode;
    });
    this.#realtimeSubscriber?.onGlobalError((error: PluginGlobalError) => {
      const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(error.environment);

      this.#addGlobalError({
        ...error,
        environment: resolvedEnvironment.id,
      });
    });
    this.#realtimeSubscriber?.onGlobalAttachment(({ attachment, fileName, environment }) => {
      const originalFileName = attachment.getOriginalFileName();
      const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(environment);
      const attachmentLink: GlobalAttachmentLink = {
        id: this.#globalAttachmentId(originalFileName, resolvedEnvironment.id),
        name: fileName || originalFileName,
        missed: false,
        used: true,
        ext: attachment.getExtension(),
        contentType: attachment.getContentType(),
        contentLength: attachment.getContentLength(),
        originalFileName,
        environment: resolvedEnvironment.id,
      };

      this.#addGlobalAttachment(attachmentLink, attachment);
    });
    this.#realtimeSubscriber?.onProcessGlobalError?.((error: PluginGlobalError) => {
      const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(error.environment);

      this.#addGlobalError(
        {
          ...error,
          environment: resolvedEnvironment.id,
        },
        this.#processGlobalErrors,
        this.#processGlobalErrorsByEnv,
      );
    });
    this.#realtimeSubscriber?.onProcessGlobalAttachment?.(({ attachment, fileName, environment }) => {
      const originalFileName = attachment.getOriginalFileName();
      const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(environment);
      const attachmentLink: GlobalAttachmentLink = {
        id: this.#processGlobalAttachmentId(originalFileName, resolvedEnvironment.id),
        name: fileName || originalFileName,
        missed: false,
        used: true,
        ext: attachment.getExtension(),
        contentType: attachment.getContentType(),
        contentLength: attachment.getContentLength(),
        originalFileName,
        environment: resolvedEnvironment.id,
      };

      this.#addGlobalAttachment(
        attachmentLink,
        attachment,
        this.#processGlobalAttachmentIds,
        this.#processGlobalAttachmentIdsByEnv,
      );
    });
    this.#realtimeSubscriber?.onProcessGlobalsReset?.(() => {
      this.#resetProcessGlobals();
    });
  }

  #mergeEnvironmentIdentity(
    existingEnvironment: EnvironmentIdentity | undefined,
    incomingEnvironment: EnvironmentIdentity,
  ): EnvironmentIdentity {
    const configuredEnvironment = environmentIdentityById(this.#environmentsConfig, incomingEnvironment.id);

    if (configuredEnvironment) {
      return configuredEnvironment;
    }

    if (existingEnvironment) {
      const existingNameValidation = validateEnvironmentName(existingEnvironment.name);

      if (existingNameValidation.valid) {
        return {
          id: existingEnvironment.id,
          name: existingNameValidation.normalized,
        };
      }
    }

    const incomingNameValidation = validateEnvironmentName(incomingEnvironment.name);

    if (incomingNameValidation.valid) {
      return {
        id: incomingEnvironment.id,
        name: incomingNameValidation.normalized,
      };
    }

    return {
      id: incomingEnvironment.id,
      name: incomingEnvironment.id,
    };
  }

  #environmentIdForLookup(environmentKey: string) {
    const environmentIdValidation = validateEnvironmentId(environmentKey);

    return environmentIdValidation.valid ? environmentIdValidation.normalized : undefined;
  }

  #environmentIdByName(environmentName: string): string | undefined {
    return (
      this.#environments.find(({ id }) => id === environmentName)?.id ??
      this.#environments.find(({ name }) => name === environmentName)?.id ??
      this.#environmentIdForLookup(environmentName)
    );
  }

  #warnUnusableDynamicEnvironmentValue(value: string) {
    if (this.#unusableDynamicEnvironmentValues.has(value)) {
      return;
    }

    this.#unusableDynamicEnvironmentValues.add(value);
    // eslint-disable-next-line no-console
    console.warn(
      `Allure: dynamic environment value ${JSON.stringify(value)} can not be used as an environment id, ` +
        `the results with this value are put into the ${UNRESOLVED_ENVIRONMENT} environment`,
    );
  }

  #restoredResultsInStoreOrder(testResults: TestResult[]) {
    if (testResults.length < 2 || !testResults.some(({ id }) => this.#testResults.has(id))) {
      return testResults;
    }

    // Map.set keeps a replaced result in its original position. A later collision must not hide its matcher error.
    const pending = new Map(testResults.map((result) => [result.id, result]));
    const replacements: TestResult[] = [];

    for (const id of this.#testResults.keys()) {
      const replacement = pending.get(id);

      if (replacement) {
        replacements.push(replacement);
        pending.delete(id);
      }
    }

    return [...replacements, ...pending.values()];
  }

  #prepareDynamicEnvironmentSources(testResults: TestResult[]) {
    if (!this.#dynamicEnvironments || this.#environment) {
      return;
    }

    // Recover source values from labels without reserving IDs for a dump that may still be rejected.
    const sources = new Map<string, string>();

    for (const testResult of this.#restoredResultsInStoreOrder(testResults)) {
      const environmentId = this.#environmentIdByTestResult(testResult);

      if (!environmentId) {
        continue;
      }

      let dynamic: DynamicEnvironmentIdentity | undefined;

      try {
        const labels = testResult.labels.filter(
          ({ name }) => name !== "ALLURE_ID" && name !== fallbackTestCaseIdLabelName,
        );

        // the same precedence as on ingest: a result matched by a static matcher was not assigned dynamically
        if (Object.values(this.#environmentsConfig).some(({ matcher }) => matcher({ labels }))) {
          continue;
        }

        dynamic = resolveDynamicEnvironmentIdentity(this.#dynamicEnvironments, { labels }, this.#environmentsConfig);
      } catch (error) {
        if (error instanceof ExpressionError) {
          throw new ExpressionError(`${error.message} (restored test result ${JSON.stringify(testResult.id)})`, {
            cause: error,
          });
        }
        // the resolver can not handle this result anymore, there is nothing to rebuild from it
        continue;
      }

      if (dynamic?.source === undefined || dynamic.id !== environmentId || dynamic.id === UNRESOLVED_ENVIRONMENT) {
        continue;
      }

      this.#assertDynamicEnvironmentSource(dynamic.id, dynamic.source, sources);
      sources.set(dynamic.id, dynamic.source);
    }

    return sources;
  }

  #assertDynamicEnvironmentSource(id: string, source: string, pending?: ReadonlyMap<string, string>) {
    const knownSource = this.#dynamicEnvironmentSources.get(id) ?? pending?.get(id);

    if (knownSource !== undefined && knownSource !== source) {
      throw new Error(
        `dynamic environment values ${JSON.stringify(knownSource)} and ${JSON.stringify(source)} are both normalized to the environment id ${JSON.stringify(id)}`,
      );
    }
  }

  #registerDynamicEnvironment(dynamic: DynamicEnvironmentIdentity): EnvironmentIdentity {
    const { source, ...identity } = dynamic;

    if (source !== undefined) {
      this.#assertDynamicEnvironmentSource(identity.id, source);
      this.#dynamicEnvironmentSources.set(identity.id, source);
    }

    this.#dynamicEnvironmentIds.add(identity.id);

    if (!this.#dynamicEnvironmentsWarned && this.#dynamicEnvironmentIds.size > DYNAMIC_ENVIRONMENTS_WARN_THRESHOLD) {
      this.#dynamicEnvironmentsWarned = true;
      // eslint-disable-next-line no-console
      console.warn(
        `Allure: more than ${DYNAMIC_ENVIRONMENTS_WARN_THRESHOLD} dynamic environments were created. ` +
          "Make sure dynamicEnvironments returns stable values with a small set of variants (not ids, timestamps or hostnames of short-lived agents)",
      );
    }

    return identity;
  }

  #addEnvironments(envs: EnvironmentIdentity[]) {
    if (this.#environments.length === 0) {
      this.#environments.push(DEFAULT_ENVIRONMENT_IDENTITY);
    }

    const nextById = new Map(this.#environments.map((environment) => [environment.id, environment]));

    envs.forEach((environment) => {
      nextById.set(environment.id, this.#mergeEnvironmentIdentity(nextById.get(environment.id), environment));
    });

    this.#environments = Array.from(nextById.values());
  }

  #setTestResultEnvironmentId(testResult: TestResult, environmentId: string | undefined) {
    if (!environmentId) {
      return;
    }

    const ids = this.#testResultIdsByEnvironmentId.get(environmentId);
    if (ids?.has(testResult.id)) {
      return;
    }

    if (!ids) {
      this.#testResultIdsByEnvironmentId.set(environmentId, new Set([testResult.id]));
    } else {
      ids.add(testResult.id);
    }

    index(this.indexTestResultByEnvironmentId, environmentId, testResult);
  }

  #assertAllowedEnvironmentId(environmentId: string | undefined, sourcePath: string) {
    if (!environmentId) {
      return;
    }

    // the fallback environment of the dynamic environments is technical, like default
    if (this.#dynamicEnvironments && environmentId === UNRESOLVED_ENVIRONMENT) {
      return;
    }

    const error = validateAllowedEnvironmentId(environmentId, this.#allowedEnvironmentIds, sourcePath);

    if (error) {
      throw new Error(error);
    }
  }

  #resolveRestoredEnvironment(params: { environment?: unknown; environmentName?: unknown }, sourcePath: string) {
    const identity = resolveStoredEnvironmentIdentity(params, this.#environmentsConfig, { fallbackToMatch: false });
    const environmentKey =
      identity?.id ??
      (typeof params.environment === "string" ? params.environment : undefined) ??
      (typeof params.environmentName === "string" ? params.environmentName : undefined);

    this.#assertAllowedEnvironmentId(environmentKey, sourcePath);
    return identity;
  }

  #environmentIdByTestResult(testResult: TestResult) {
    const environment = typeof testResult.environment === "string" ? testResult.environment : undefined;
    const validation = environment === undefined ? undefined : validateEnvironmentId(environment);

    return validation?.valid ? validation.normalized : undefined;
  }

  #assignIdentityHashes(testResult: TestResult) {
    const environmentId = this.#environmentIdByTestResult(testResult);
    const testCaseHash = calculateTestCaseHash(testResult.testCase?.externalId, testResult.fullName);
    const parametersHash = calculateParametersHash(testResult.parameters);
    const environmentHash = calculateEnvironmentHash(
      environmentId && environmentId !== DEFAULT_ENVIRONMENT ? environmentId : undefined,
    );

    testResult.testCaseHash = testCaseHash;
    testResult.parametersHash = parametersHash;
    testResult.environmentHash = environmentHash;
    testResult.retryHash = calculateRetryHash({ testCaseHash, parametersHash, environmentHash });

    if (testResult.testCase && testCaseHash) {
      testResult.testCase.id = testCaseHash;
    }
  }

  #classifyResolution(testResult: TestResult) {
    const rule = getResolutionByRules(testResult, this.#resolutionsConfig);

    // Keep existing resolution when nothing new matches (dump/restore preserve).
    if (!rule?.resolution) {
      return;
    }

    this.#removeResolutionIssueAssociation(testResult.id);

    testResult.resolution = rule.resolution;
    testResult.resolutionComment = rule.comment;
    delete testResult.resolutionExpiresAt;

    if (rule.resolution === "muted" && rule.expiresAt !== undefined) {
      testResult.resolutionExpiresAt = rule.expiresAt;
    }

    if (rule.resolution === "issue") {
      this.#associateResolutionIssue(createResolutionIssue(rule, this.#resolutionsConfig), testResult.id);
    }
  }

  #associateResolutionIssue(resolutionIssue: ResolutionIssue, testResultId: string) {
    this.#removeResolutionIssueAssociation(testResultId);
    this.#resolutionIssues.set(resolutionIssue.id, resolutionIssue);

    const testResultIds = this.#testResultIdsByResolutionIssueId.get(resolutionIssue.id) ?? new Set<string>();

    testResultIds.add(testResultId);

    this.#testResultIdsByResolutionIssueId.set(resolutionIssue.id, testResultIds);
    this.#resolutionIssueIdByTestResultId.set(testResultId, resolutionIssue.id);
  }

  #removeResolutionIssueAssociation(testResultId: string) {
    const resolutionIssueId = this.#resolutionIssueIdByTestResultId.get(testResultId);

    if (!resolutionIssueId) {
      return;
    }

    this.#resolutionIssueIdByTestResultId.delete(testResultId);

    const testResultIds = this.#testResultIdsByResolutionIssueId.get(resolutionIssueId);

    testResultIds?.delete(testResultId);

    if (testResultIds?.size) {
      return;
    }

    this.#testResultIdsByResolutionIssueId.delete(resolutionIssueId);
    this.#resolutionIssues.delete(resolutionIssueId);
  }

  #rebuildRetrySubstore() {
    this.#retrySubstore.reset();

    for (const [, testResult] of this.#testResults) {
      if (!testResult.retryHash) {
        this.#assignIdentityHashes(testResult);
      }

      this.#retrySubstore.upsert(testResult);
    }
  }

  #rebuildIdentityIndexes() {
    this.indexTestResultByTestCase.clear();
    this.indexTestResultByRetryHash.clear();

    for (const testResult of this.#testResults.values()) {
      index(this.indexTestResultByTestCase, testResult.testCase?.id, testResult);
      index(this.indexTestResultByRetryHash, testResult.retryHash, testResult);
    }
  }

  #rebuildEnvironmentIndexes() {
    this.#testResultIdsByEnvironmentId.clear();
    this.indexTestResultByEnvironmentId.clear();

    for (const testResult of this.#testResults.values()) {
      this.#setTestResultEnvironmentId(testResult, this.#environmentIdByTestResult(testResult));
    }
  }

  #resolveGlobalEnvironmentIdentity(environment?: string): EnvironmentIdentity {
    if (environment !== undefined) {
      const resolvedEnvironment = resolveStoredEnvironmentIdentity(
        {
          environment,
          environmentName: environment,
        },
        this.#environmentsConfig,
        {
          fallbackToMatch: false,
        },
      );

      if (resolvedEnvironment) {
        return resolvedEnvironment;
      }
    }

    if (this.#environment) {
      return this.#environment;
    }

    return DEFAULT_ENVIRONMENT_IDENTITY;
  }

  #globalAttachmentId(originalFileName: string, environmentId?: string) {
    return md5(environmentId ? `${environmentId}:${originalFileName}` : originalFileName);
  }

  #processGlobalAttachmentId(originalFileName: string, environmentId: string) {
    return md5(`process:${environmentId}:${originalFileName}`);
  }

  #indexGlobalError(error: PluginGlobalError, errorsByEnv = this.#globalErrorsByEnv) {
    const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(error.environment);

    if (!resolvedEnvironment) {
      return error;
    }

    error.environment = resolvedEnvironment.name;
    this.#addEnvironments([resolvedEnvironment]);
    index(errorsByEnv, resolvedEnvironment.id, error);

    return error;
  }

  #addGlobalError(error: PluginGlobalError, errors = this.#globalErrors, errorsByEnv = this.#globalErrorsByEnv) {
    errors.push(this.#indexGlobalError(error, errorsByEnv));
  }

  #indexGlobalAttachment(
    attachmentLink: GlobalAttachmentLink,
    attachmentIdsByEnv = this.#globalAttachmentIdsByEnv,
  ): GlobalAttachmentLink {
    const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(attachmentLink.environment);
    attachmentLink.environment = resolvedEnvironment.name;
    this.#addEnvironments([resolvedEnvironment]);
    index(attachmentIdsByEnv, resolvedEnvironment.id, attachmentLink.id);

    return attachmentLink as GlobalAttachmentLink;
  }

  #addGlobalAttachment(
    attachmentLink: GlobalAttachmentLink,
    attachment?: ResultFile,
    attachmentIds = this.#globalAttachmentIds,
    attachmentIdsByEnv = this.#globalAttachmentIdsByEnv,
  ) {
    const id = this.#localAttachmentId(attachmentLink.id);
    const indexedAttachment = this.#indexGlobalAttachment({ ...attachmentLink, id }, attachmentIdsByEnv);

    this.#attachments.set(indexedAttachment.id, indexedAttachment);

    if (attachment) {
      this.#attachmentContents.set(indexedAttachment.id, attachment);
    } else {
      this.#attachmentContents.delete(indexedAttachment.id);
    }

    attachmentIds.push(indexedAttachment.id);
  }

  #resetProcessGlobals() {
    for (const id of this.#processGlobalAttachmentIds) {
      this.#attachments.delete(id);
      this.#attachmentContents.delete(id);
    }

    this.#processGlobalAttachmentIds.length = 0;
    this.#processGlobalAttachmentIdsByEnv.clear();
    this.#processGlobalErrors.length = 0;
    this.#processGlobalErrorsByEnv.clear();
  }

  // history state

  async readHistory(): Promise<HistoryDataPoint[]> {
    if (!this.#history) {
      return [];
    }

    this.#historyLookup = undefined;
    this.#historyPoints = ((await this.#history.readHistory()) ?? [])
      .filter(
        (historyPoint): historyPoint is HistoryDataPoint => typeof historyPoint === "object" && historyPoint !== null,
      )
      .map(normalizeHistoryDataPoint);
    this.#historyPoints.sort(compareBy("timestamp", reverse(ordinal())));

    return this.#historyPoints;
  }

  // Ingestion and history loading invalidate this read-only selection cache.
  #getHistoryLookup(): ReturnType<typeof createHistoryTestResultLookup> {
    return (this.#historyLookup ??= createHistoryTestResultLookup(this.#testResults.values()));
  }

  #historyFor(
    result: TestResult,
    lookup: ReturnType<typeof createHistoryTestResultLookup>,
  ): (HistoryTestResult | undefined)[] {
    return this.#historyPoints.map((point) => lookup(point, result));
  }

  #applyHistoryFlags(result: TestResult, lookup: ReturnType<typeof createHistoryTestResultLookup>): void {
    const reported = result.sourceMetadata?.reportedFlaky === true;
    if (reported || !supportsFlakyDetection(result.status, this.#includePassedTests)) {
      let previous: HistoryTestResult | undefined;
      for (const point of this.#historyPoints) {
        const item = lookup(point, result);
        if (item) {
          previous = item;
          if (hasSignificantStatus(item)) {
            break;
          }
        }
      }
      result.flaky = reported;
      result.transition = getStatusTransition(result, previous ? [previous] : []);
      return;
    }

    const history = this.#historyFor(result, lookup);
    const current = { ...result, retries: this.#retriesByTr(result) };
    result.flaky = this.#detectFlaky(current, history);
    const resolvedHistory = history.filter((entry): entry is HistoryTestResult => entry !== undefined);
    result.transition = getStatusTransition(result, resolvedHistory);
  }

  /**
   * Recomputes result flags at input-batch and report-generation boundaries.
   * Canonical and explicit legacy history participate in the same chronological
   * sequence. Historical points themselves remain unchanged.
   */
  updateHistoryFlags(testResults: Iterable<TestResult> = this.#testResults.values()): void {
    if (!this.#history) {
      return;
    }

    const lookup = this.#getHistoryLookup();

    for (const result of testResults) {
      this.#applyHistoryFlags(result, lookup);
    }
  }

  async appendHistory(history: HistoryDataPoint): Promise<void> {
    if (!this.#history) {
      return;
    }

    this.#historyPoints.push(history);

    await this.#history.appendHistory(history);
  }

  // quality gate data

  #resolveQualityGateEnvironment(result: AllureQualityGateResult): EnvironmentIdentity | undefined {
    const aliasedEnvironmentId =
      typeof result.environment === "string" ? this.#environmentIdByName(result.environment) : undefined;

    if (aliasedEnvironmentId) {
      return {
        id: aliasedEnvironmentId,
        name: this.#environments.find(({ id }) => id === aliasedEnvironmentId)?.name ?? aliasedEnvironmentId,
      };
    }

    return resolveStoredEnvironmentIdentity(
      {
        environmentName: result.environment,
        labels: [],
      },
      this.#environmentsConfig,
      {
        forcedEnvironment: this.#environment,
      },
    );
  }

  #normalizeQualityGateResult(result: AllureQualityGateResult): AllureQualityGateResult {
    const normalizedResult = structuredClone(result);

    if (normalizedResult.environment !== undefined) {
      return normalizedResult;
    }

    const environment = this.#resolveQualityGateEnvironment(normalizedResult);

    if (environment && environment.id !== DEFAULT_ENVIRONMENT) {
      normalizedResult.environment = environment.name;
    }

    return normalizedResult;
  }

  #addQualityGateEnvironments(results: AllureQualityGateResult[]) {
    this.#addEnvironments(
      results.map((result) => this.#resolveQualityGateEnvironment(result)).filter(Boolean) as EnvironmentIdentity[],
    );
  }

  async addQualityGateResult(result: AllureQualityGateResult): Promise<void> {
    const normalizedResult = this.#normalizeQualityGateResult(result);

    this.#qualityGateResults.push(normalizedResult);
    this.#addQualityGateEnvironments([normalizedResult]);
  }

  async qualityGateResults(): Promise<AllureQualityGateResult[]> {
    return this.#qualityGateResults.map((result) => structuredClone(result));
  }

  async qualityGateResultsByEnv(): Promise<Record<string, AllureQualityGateResult[]>> {
    const resultsById = await this.qualityGateResultsByEnvironmentId();
    const resultsByEnv = createDictionary<AllureQualityGateResult[]>();

    Object.entries(resultsById).forEach(([environmentId, results]) => {
      const environmentName = this.#environments.find(({ id }) => id === environmentId)?.name ?? environmentId;

      resultsByEnv[environmentName] = results;
    });

    return resultsByEnv;
  }

  async qualityGateResultsByEnvironmentId(): Promise<Record<string, AllureQualityGateResult[]>> {
    const resultsById = createDictionary<AllureQualityGateResult[]>();

    for (const result of await this.qualityGateResults()) {
      const aliasedEnvironmentId =
        typeof result.environment === "string" ? this.#environmentIdByName(result.environment) : undefined;
      const envIdentity =
        aliasedEnvironmentId !== undefined
          ? {
              id: aliasedEnvironmentId,
              name: this.#environments.find(({ id }) => id === aliasedEnvironmentId)?.name ?? aliasedEnvironmentId,
            }
          : resolveStoredEnvironmentIdentity(
              {
                environmentName: result.environment,
                labels: [],
              },
              this.#environmentsConfig,
              {
                forcedEnvironment: this.#environment,
              },
            );

      if (!envIdentity) {
        continue;
      }

      if (!resultsById[envIdentity.id]) {
        resultsById[envIdentity.id] = [];
      }

      resultsById[envIdentity.id].push(result);
    }

    return resultsById;
  }

  // global data

  async globalExitCode(): Promise<ExitCode | undefined> {
    return this.#globalExitCode;
  }

  /**
   * Records an error that fails the report generation, e.g. a fatal plugin error: it becomes a global error and makes
   * the stored exit code non-zero, so every report and summary written afterwards shows the failure
   */
  addFatalError(error: PluginGlobalError): void {
    this.#addGlobalError(error);

    if (this.#globalExitCode && (this.#globalExitCode.actual ?? this.#globalExitCode.original) === 0) {
      this.#globalExitCode = { ...this.#globalExitCode, actual: 1 };
    }
  }

  async allGlobalErrors(): Promise<TestError[]> {
    return [...this.#globalErrors, ...this.#processGlobalErrors];
  }

  async allGlobalErrorsByEnv(): Promise<Record<string, PluginGlobalError[]>> {
    const result: Record<string, PluginGlobalError[]> = {};

    for (const errorsByEnv of [this.#globalErrorsByEnv, this.#processGlobalErrorsByEnv]) {
      errorsByEnv.forEach((errors, environmentId) => {
        result[environmentId] = [...(result[environmentId] ?? []), ...errors];
      });
    }

    return result;
  }

  async allGlobalAttachments(): Promise<GlobalAttachmentLink[]> {
    return [...this.#globalAttachmentIds, ...this.#processGlobalAttachmentIds].reduce((acc, id) => {
      const attachment = this.#attachments.get(id) as GlobalAttachmentLink | undefined;

      if (!attachment) {
        return acc;
      }

      acc.push(attachment);

      return acc;
    }, [] as GlobalAttachmentLink[]);
  }

  async allGlobalAttachmentsByEnv(): Promise<Record<string, GlobalAttachmentLink[]>> {
    const result: Record<string, GlobalAttachmentLink[]> = {};

    for (const attachmentIdsByEnv of [this.#globalAttachmentIdsByEnv, this.#processGlobalAttachmentIdsByEnv]) {
      attachmentIdsByEnv.forEach((attachmentIds, environmentId) => {
        const attachments = attachmentIds.reduce((acc, id) => {
          const attachment = this.#attachments.get(id) as GlobalAttachmentLink | undefined;

          if (!attachment) {
            return acc;
          }

          acc.push(attachment);

          return acc;
        }, [] as GlobalAttachmentLink[]);

        result[environmentId] = [...(result[environmentId] ?? []), ...attachments];
      });
    }

    return result;
  }

  // test methods

  // visitor API

  async visitQualityGateResult(result: AllureQualityGateResult): Promise<void> {
    await this.addQualityGateResult(result);
  }

  async visitMetrics(metrics: AllureMetricResult[], context: ReaderContext = { readerId: "api" }): Promise<void> {
    const source = context.metadata?.originalFileName;
    const samples = resolveMetricSamples(
      metrics.map((metric) => ({
        ...metric,
        ...(source ? { source } : {}),
      })),
      this.#metricsConfig,
    );

    for (const sample of samples) {
      this.#metrics.push(sample);
    }
  }

  /**
   * Process a raw test result into the store.
   *
   * Time complexity: O(k) where k is the number of labels and attachments.
   * Environment matching is O(m) where m is the number of configured
   * environments (typically < 10).
   * History resolution is skipped entirely when no history is configured.
   */
  async visitTestResult(raw: RawTestResult, context: ReaderContext): Promise<void> {
    const attachmentLinks: AttachmentLink[] = [];
    const testResult = testResultRawToState(
      {
        testCases: this.#testCases,
        attachments: this.#attachments,
        readerAttachmentId: this.#readerAttachmentId,
        visitAttachmentLink: (link) => attachmentLinks.push(link),
      },
      raw,
      context,
    );
    const defaultLabelsNames = Object.keys(this.#defaultLabels);
    if (defaultLabelsNames.length) {
      defaultLabelsNames.forEach((labelName) => {
        if (!testResult.labels.find((label) => label.name === labelName)) {
          const defaultLabelValue = this.#defaultLabels[labelName];

          ([] as string[]).concat(defaultLabelValue as string[]).forEach((labelValue) => {
            testResult.labels.push({
              name: labelName,
              value: labelValue,
            });
          });
        }
      });
    }

    const environmentMatcherLabels = testResult.labels.filter(
      ({ name }) => name !== "ALLURE_ID" && name !== fallbackTestCaseIdLabelName,
    );
    const environmentMatch = this.#environment
      ? undefined
      : Object.entries(this.#environmentsConfig).find(([, { matcher }]) =>
          matcher({ labels: environmentMatcherLabels }),
        );
    let namedEnvironmentIdentity: EnvironmentIdentity | undefined;

    if (this.#environment) {
      namedEnvironmentIdentity = this.#environment;
    } else if (environmentMatch) {
      namedEnvironmentIdentity = {
        id: environmentMatch[0],
        name: environmentMatch[1].name ?? environmentMatch[0],
      };
    } else {
      const dynamic = resolveDynamicEnvironmentIdentity(
        this.#dynamicEnvironments,
        { labels: environmentMatcherLabels },
        this.#environmentsConfig,
        (value) => this.#warnUnusableDynamicEnvironmentValue(value),
      );

      if (dynamic) {
        this.#assertAllowedEnvironmentId(dynamic.id, "dynamic environment");

        namedEnvironmentIdentity = this.#registerDynamicEnvironment(dynamic);
      }
    }
    const environmentIdentity = namedEnvironmentIdentity ?? DEFAULT_ENVIRONMENT_IDENTITY;
    testResult.environment = environmentIdentity.id;
    this.#addEnvironments([environmentIdentity]);

    testResult.environmentHash = calculateEnvironmentHash(environmentIdentity.id);
    testResult.retryHash = calculateRetryHash({
      testCaseHash: testResult.testCaseHash,
      parametersHash: testResult.parametersHash,
      environmentHash: testResult.environmentHash,
    });

    if (this.#history) {
      const lookup = createHistoryTestResultLookup([testResult]);
      this.#applyHistoryFlags(testResult, lookup);
    }

    this.#classifyResolution(testResult);

    this.#testResults.set(testResult.id, testResult);
    this.#historyLookup = undefined;
    this.#setTestResultEnvironmentId(testResult, environmentIdentity.id);
    this.#retrySubstore.recordIngestOrder(testResult.id);
    this.#retrySubstore.upsert(testResult);
    index(this.indexTestResultByTestCase, testResult.testCase?.id, testResult);
    index(this.indexTestResultByRetryHash, testResult.retryHash, testResult);
    index(this.indexAttachmentByTestResult, testResult.id, ...attachmentLinks);

    this.#realtimeDispatcher?.sendTestResult(testResult.id);
  }

  async visitTestFixtureResult(result: RawFixtureResult, context: ReaderContext): Promise<void> {
    const attachmentLinks: AttachmentLink[] = [];
    const testFixtureResult = testFixtureResultRawToState(
      {
        attachments: this.#attachments,
        readerAttachmentId: this.#readerAttachmentId,
        visitAttachmentLink: (link) => attachmentLinks.push(link),
      },
      result,
      context,
    );

    this.#fixtures.set(testFixtureResult.id, testFixtureResult);

    testFixtureResult.testResultIds.forEach((trId) => {
      index(this.indexFixturesByTestResult, trId, testFixtureResult);
    });
    index(this.indexAttachmentByFixture, testFixtureResult.id, ...attachmentLinks);
    this.#realtimeDispatcher?.sendTestFixtureResult(testFixtureResult.id);
  }

  // The file and its link can arrive in either order. Neither may claim a restored ID.
  #readerAttachmentId = (originalFileName: string) => this.#localAttachmentId(md5(originalFileName));

  #localAttachmentId(id: string) {
    let candidate = id;
    let attempt = 0;
    while (this.#restoredAttachmentIds.has(candidate)) {
      // A file name cannot contain NUL.
      candidate = md5(`\0reader:${id}:${attempt++}`);
    }
    return candidate;
  }

  async visitAttachmentFile(resultFile: ResultFile): Promise<void> {
    const originalFileName = resultFile.getOriginalFileName();
    const id = this.#readerAttachmentId(originalFileName);
    this.#attachmentContents.set(id, resultFile);
    const maybeLink = this.#attachments.get(id);
    if (maybeLink) {
      const link = maybeLink as AttachmentLinkLinked;

      link.missed = false;
      link.ext = link.ext === undefined || link.ext === "" ? resultFile.getExtension() : link.ext;
      link.contentType = link.contentType ?? resultFile.getContentType();
      link.contentLength = resultFile.getContentLength();
    } else {
      this.#attachments.set(id, {
        used: false,
        missed: false,
        id,
        originalFileName,
        ext: resultFile.getExtension(),
        contentType: resultFile.getContentType(),
        contentLength: resultFile.getContentLength(),
      });
    }

    for (const globalAttachmentId of [...this.#globalAttachmentIds, ...this.#processGlobalAttachmentIds]) {
      if (this.#restoredAttachmentIds.has(globalAttachmentId)) {
        continue;
      }
      const globalAttachment = this.#attachments.get(globalAttachmentId);

      if (!globalAttachment || globalAttachment.originalFileName !== originalFileName) {
        continue;
      }

      const linkedGlobalAttachment = globalAttachment as AttachmentLinkLinked;

      linkedGlobalAttachment.missed = false;
      linkedGlobalAttachment.ext =
        linkedGlobalAttachment.ext === undefined || linkedGlobalAttachment.ext === ""
          ? resultFile.getExtension()
          : linkedGlobalAttachment.ext;
      linkedGlobalAttachment.contentType = linkedGlobalAttachment.contentType ?? resultFile.getContentType();
      linkedGlobalAttachment.contentLength = resultFile.getContentLength();
      this.#attachmentContents.set(globalAttachmentId, resultFile);
      this.#realtimeDispatcher?.sendAttachmentFile(globalAttachmentId);
    }

    this.#realtimeDispatcher?.sendAttachmentFile(id);
  }

  async visitMetadata(metadata: RawMetadata): Promise<void> {
    Object.keys(metadata).forEach((key) => {
      this.#metadata.set(key, metadata[key]);
    });
  }

  async visitGlobals(globals: RawGlobals): Promise<void> {
    const { errors, attachments } = globals;

    errors.forEach((error) => {
      this.#addGlobalError(error);
    });

    attachments.forEach((attachment) => {
      const originalFileName = attachment.originalFileName!;
      const resolvedEnvironment = this.#resolveGlobalEnvironmentIdentity(attachment.environment);
      const localId = this.#readerAttachmentId(originalFileName);
      // A global link can refer to a restored file when no local file was supplied.
      const sourceId = this.#attachmentContents.has(localId) ? localId : md5(originalFileName);
      const linkedAttachment = this.#attachments.get(sourceId) as AttachmentLinkLinked | undefined;
      const attachmentContent = this.#attachmentContents.get(sourceId);
      const attachmentLink: GlobalAttachmentLink = {
        id: this.#globalAttachmentId(originalFileName, resolvedEnvironment.id),
        name: attachment?.name || originalFileName,
        originalFileName,
        ext: extname(originalFileName),
        used: true,
        missed: !attachmentContent,
        contentType: attachment?.contentType ?? linkedAttachment?.contentType,
        contentLength: linkedAttachment?.contentLength,
        environment: resolvedEnvironment.name,
      };

      this.#addGlobalAttachment(attachmentLink, attachmentContent);
    });
  }

  // state access API

  async allTestCases(): Promise<TestCase[]> {
    return Array.from(this.#testCases.values());
  }

  async allTestResults(
    options: {
      includeRetries?: boolean;
      filter?: TestResultFilter;
    } = { includeRetries: false },
  ): Promise<TestResult[]> {
    const { includeRetries = false, filter } = options;
    const result: TestResult[] = [];

    for (const [, tr] of this.#testResults) {
      if (!includeRetries && tr.isRetry) {
        continue;
      }

      if (typeof filter === "function" && !filter(tr)) {
        continue;
      }

      result.push(tr);
    }

    return result;
  }

  async allAttachments(
    options: {
      includeMissed?: boolean;
      includeUnused?: boolean;
    } = {},
  ): Promise<AttachmentLink[]> {
    const { includeMissed = false, includeUnused = false } = options;
    const filteredAttachments: AttachmentLink[] = [];

    for (const [, attachment] of this.#attachments) {
      if (!includeMissed && attachment.missed) {
        continue;
      }

      if (!includeUnused && !attachment.used) {
        continue;
      }

      filteredAttachments.push(attachment);
    }

    return filteredAttachments;
  }

  async allMetadata(): Promise<Record<string, any>> {
    const result: Record<string, any> = {};
    this.#metadata.forEach((value, key) => (result[key] = value));
    return result;
  }

  async allFixtures(): Promise<TestFixtureResult[]> {
    return Array.from(this.#fixtures.values());
  }

  async allHistoryDataPoints(): Promise<HistoryDataPoint[]> {
    return this.#historyPoints;
  }

  async allHistoryDataPointsByEnvironment(environment: string): Promise<HistoryDataPoint[]> {
    const environmentNameValidation = validateEnvironmentName(environment);

    if (!environmentNameValidation.valid) {
      return [];
    }

    const environmentId = this.#environmentIdByName(environmentNameValidation.normalized);

    if (!environmentId) {
      return [];
    }

    return this.allHistoryDataPointsByEnvironmentId(environmentId);
  }

  async allHistoryDataPointsByEnvironmentId(environmentId: string): Promise<HistoryDataPoint[]> {
    const normalizedEnvironmentId = this.#environmentIdForLookup(environmentId);

    if (!normalizedEnvironmentId) {
      const validation = validateEnvironmentId(environmentId);
      const reason = validation.valid ? "unknown environment id" : validation.reason;

      throw new Error(`Invalid environmentId ${JSON.stringify(environmentId)}: ${reason}`);
    }

    return this.#historyPoints.reduce((result, dp) => {
      const filteredTestResults: HistoryTestResult[] = [];

      for (const tr of Object.values(dp.testResults ?? {})) {
        const trEnvId = tr.environment ?? DEFAULT_ENVIRONMENT;

        if (trEnvId === normalizedEnvironmentId) {
          filteredTestResults.push(tr);
        }
      }
      const hasNoEnvironmentTestResults = filteredTestResults.length === 0;

      result.push({
        ...dp,
        testResults: hasNoEnvironmentTestResults
          ? {}
          : filteredTestResults.reduce(
              (acc, tr) => {
                acc[tr.retryHash!] = tr;
                return acc;
              },
              {} as Record<string, HistoryTestResult>,
            ),
        knownTestCaseIds: hasNoEnvironmentTestResults ? [] : filteredTestResults.map((tr) => tr.id),
      });

      return result;
    }, [] as HistoryDataPoint[]);
  }

  async allResolutionIssues(): Promise<ResolutionIssue[]> {
    return [...this.#resolutionIssues.values()];
  }

  async resolutionIssueByTestResultId(trId: string): Promise<ResolutionIssue | undefined> {
    const issueId = this.#resolutionIssueIdByTestResultId.get(trId);

    return issueId ? this.#resolutionIssues.get(issueId) : undefined;
  }

  async testResultsByResolutionIssueId(resolutionIssueId: string): Promise<TestResult[]> {
    const testResultIds = this.#testResultIdsByResolutionIssueId.get(resolutionIssueId);

    if (!testResultIds) {
      return [];
    }

    return [...testResultIds]
      .map((testResultId) => this.#testResults.get(testResultId))
      .filter(Boolean) as TestResult[];
  }

  async allMetrics(): Promise<MetricSample[]> {
    return [...this.#metrics];
  }

  async allNewTestResults(filter?: TestResultFilter, history?: HistoryDataPoint[]): Promise<TestResult[]> {
    // when history doesn't exist we can't treat tests as new
    if (!this.#history && !history) {
      return [];
    }

    const allHistoryDps = history ?? (await this.allHistoryDataPoints());

    // when history exists, but it's empty – all tests can be treated as new
    if (allHistoryDps.length === 0) {
      return Array.from(this.#testResults.values());
    }

    const lookup = this.#getHistoryLookup();
    const newTrs: TestResult[] = [];

    for (const [, tr] of this.#testResults) {
      if (tr.isRetry) {
        continue;
      }

      if (typeof filter === "function" && !filter(tr)) {
        continue;
      }

      if (!allHistoryDps.some((point) => lookup(point, tr))) {
        newTrs.push(tr);
      }
    }

    return newTrs;
  }

  // search api

  async testCaseById(tcId: string): Promise<TestCase | undefined> {
    return this.#testCases.get(tcId);
  }

  async testResultById(trId: string): Promise<TestResult | undefined> {
    return this.#testResults.get(trId);
  }

  async attachmentById(attachmentId: string): Promise<AttachmentLink | undefined> {
    return this.#attachments.get(attachmentId);
  }

  async attachmentContentById(attachmentId: string): Promise<ResultFile | undefined> {
    return this.#attachmentContents.get(attachmentId);
  }

  markAttachmentMissed(attachmentId: string) {
    const attachment = this.#attachments.get(attachmentId);

    if (!attachment) {
      return;
    }

    markAttachmentLinkMissed(attachment);
    this.#attachmentContents.delete(attachmentId);
    this.#relinkRestoredAttachmentSteps();
  }

  #relinkRestoredAttachmentSteps() {
    this.#testResults.forEach(({ steps }) => {
      relinkAttachmentSteps(steps, this.#attachments);
    });
    // A reader may reuse a fixture UUID. Earlier test cards still own their original steps.
    const fixtures = new Set(this.#fixtures.values());
    this.indexFixturesByTestResult.forEach((indexed) => {
      indexed.forEach((fixture) => fixtures.add(fixture));
    });
    fixtures.forEach(({ steps }) => relinkAttachmentSteps(steps, this.#attachments));
  }

  async metadataByKey<T>(key: string): Promise<T | undefined> {
    return this.#metadata.get(key);
  }

  async testResultsByTcId(tcId: string): Promise<TestResult[]> {
    return this.indexTestResultByTestCase.get(tcId) ?? [];
  }

  async environmentIdByTrId(trId: string): Promise<string | undefined> {
    const testResult = this.#testResults.get(trId);

    return testResult ? this.#environmentIdByTestResult(testResult) : undefined;
  }

  async attachmentsByTrId(trId: string): Promise<AttachmentLink[]> {
    return this.indexAttachmentByTestResult.get(trId) ?? [];
  }

  #retriesByTr(tr?: TestResult): TestResult[] {
    if (!tr) {
      return [];
    }

    return this.#retrySubstore.retriesByTr(tr);
  }

  async retriesByTr(tr?: TestResult): Promise<TestResult[]> {
    return this.#retriesByTr(tr);
  }

  async retriesByTrId(trId: string): Promise<TestResult[]> {
    const tr = this.#testResults.get(trId);

    return this.#retriesByTr(tr);
  }

  resetIngestOrder() {
    this.#retrySubstore.resetIngestOrder();
  }

  #historyByTr(tr: TestResult): HistoryTestResult[] | undefined {
    if (!this.#history) {
      return undefined;
    }

    if (!tr.retryHash) {
      return [];
    }

    const lookup = this.#getHistoryLookup();
    return this.#historyPoints.flatMap((point) => {
      const historical = lookup(point, tr);
      return historical ? [historical] : [];
    });
  }

  /**
   * Get historical test results for a given test result.
   *
   * Returns `undefined` when no history source is configured.
   * Returns an empty array when history is configured but no matching
   * history ID candidates are found.
   *
   * This method is async for API compatibility, but the underlying
   * lookup is synchronous.
   */
  async historyByTr(tr: TestResult): Promise<HistoryTestResult[] | undefined> {
    return this.#historyByTr(tr);
  }

  async historyByTrId(trId: string): Promise<HistoryTestResult[] | undefined> {
    const tr = this.#testResults.get(trId);

    if (!tr) {
      return undefined;
    }

    return this.#historyByTr(tr);
  }

  async fixturesByTrId(trId: string): Promise<TestFixtureResult[]> {
    return this.indexFixturesByTestResult.get(trId) ?? [];
  }

  async relatedByTestResultIds(trIds: readonly string[]) {
    const attachmentsByTrId = new Map<string, AttachmentLink[]>();
    const fixturesByTrId = new Map<string, TestFixtureResult[]>();
    const historyByTrId = new Map<string, HistoryTestResult[] | undefined>();
    const resolutionIssuesByTrId = new Map<string, ResolutionIssue | undefined>();
    const retriesByTrId = new Map<string, TestResult[]>();

    for (const trId of trIds) {
      const tr = this.#testResults.get(trId);
      const resolutionIssueId = this.#resolutionIssueIdByTestResultId.get(trId);

      attachmentsByTrId.set(trId, this.indexAttachmentByTestResult.get(trId) ?? []);
      fixturesByTrId.set(trId, this.indexFixturesByTestResult.get(trId) ?? []);
      resolutionIssuesByTrId.set(trId, resolutionIssueId ? this.#resolutionIssues.get(resolutionIssueId) : undefined);
      retriesByTrId.set(trId, this.#retriesByTr(tr));
      historyByTrId.set(trId, tr ? this.#historyByTr(tr) : undefined);
    }

    return {
      attachmentsByTrId,
      fixturesByTrId,
      historyByTrId,
      resolutionIssuesByTrId,
      retriesByTrId,
    };
  }

  // aggregate API

  async failedTestResults() {
    const failedTrs: TestResult[] = [];

    for (const [, tr] of this.#testResults) {
      if (tr.isRetry) {
        continue;
      }

      if (tr.status === "failed" || tr.status === "broken") {
        failedTrs.push(tr);
      }
    }

    return failedTrs;
  }

  async blockingFailedTestResults() {
    const failedTestResults = await this.failedTestResults();
    const resolutionEvaluatedAt = Date.now();

    return failedTestResults.filter((tr) => !isIgnoredFailure(tr, resolutionEvaluatedAt));
  }

  async unknownFailedTestResults() {
    return this.blockingFailedTestResults();
  }

  async testResultsByLabel(labelName: string): Promise<{ _: TestResult[]; [x: string]: TestResult[] }> {
    const results = createDictionary<TestResult[]>() as { _: TestResult[]; [x: string]: TestResult[] };
    results._ = [];

    for (const [, test] of this.#testResults) {
      if (test.isRetry) {
        continue;
      }

      const targetLabels = (test.labels ?? []).filter((label) => label.name === labelName);

      if (targetLabels.length === 0) {
        results._.push(test);
        continue;
      }

      targetLabels.forEach((label) => {
        if (!results[label.value!]) {
          results[label.value!] = [];
        }

        results[label.value!].push(test);
      });
    }

    return results;
  }

  async testsStatistic(filter?: TestResultFilter) {
    const statistic: Statistic = { total: 0 };
    const incrementResolution = (tr: TestResult) => {
      if (tr.resolution === "issue") {
        statistic.resolutions ??= {};
        statistic.resolutions.issues = (statistic.resolutions.issues ?? 0) + 1;
      }

      if (tr.resolution === "muted") {
        statistic.resolutions ??= {};
        statistic.resolutions.muted = (statistic.resolutions.muted ?? 0) + 1;
      }

      if (tr.resolution === "accepted") {
        statistic.resolutions ??= {};
        statistic.resolutions.accepted = (statistic.resolutions.accepted ?? 0) + 1;
      }
    };

    for (const [, tr] of this.#testResults) {
      if (tr.isRetry) {
        continue;
      }

      if (filter && !filter(tr)) {
        continue;
      }

      statistic.total++;

      const retries = this.#retriesByTr(tr);

      if (retries.length > 0) {
        statistic.retries = (statistic.retries ?? 0) + 1;
      }

      if (hasRetriesStatusChange(tr, retries)) {
        statistic.retriesStatusChange = (statistic.retriesStatusChange ?? 0) + 1;
      }

      if (tr.flaky) {
        statistic.flaky = (statistic.flaky ?? 0) + 1;
      }

      if (tr.transition === "new") {
        statistic.new = (statistic.new ?? 0) + 1;
      }

      incrementResolution(tr);

      if (!statistic[tr.status]) {
        statistic[tr.status] = 0;
      }

      statistic[tr.status]!++;
    }

    return statistic;
  }

  // environments

  async allEnvironments() {
    return this.#environments.map(({ name }) => name);
  }

  async allEnvironmentIdentities() {
    return this.#environments;
  }

  async testResultsByEnvironment(
    env: string,
    options: {
      includeRetries?: boolean;
    } = { includeRetries: false },
  ) {
    const environmentNameValidation = validateEnvironmentName(env);

    if (!environmentNameValidation.valid) {
      return [];
    }

    const environmentId = this.#environmentIdByName(environmentNameValidation.normalized);

    if (!environmentId) {
      return [];
    }

    return this.testResultsByEnvironmentId(environmentId, options);
  }

  async testResultsByEnvironmentId(
    envId: string,
    options: {
      includeRetries?: boolean;
    } = { includeRetries: false },
  ) {
    const normalizedEnvId = this.#environmentIdForLookup(envId);

    if (!normalizedEnvId) {
      const validation = validateEnvironmentId(envId);
      const reason = validation.valid ? "unknown environment id" : validation.reason;

      throw new Error(`Invalid environmentId ${JSON.stringify(envId)}: ${reason}`);
    }
    const trs = this.indexTestResultByEnvironmentId.get(normalizedEnvId) ?? [];

    return options.includeRetries ? [...trs] : trs.filter((tr) => !tr.isRetry);
  }

  async allTestEnvGroups(testResults: Iterable<TestResult> = this.#testResults.values()) {
    const groups = new Map<string, TestEnvGroup>();
    // Kept here rather than looked up by id: the given results may not be held by this store.
    const linkedResults = new Map<string, TestResult>();

    for (const tr of testResults) {
      const id = calculateRetryHash({
        testCaseHash: tr.testCaseHash,
        parametersHash: tr.parametersHash,
      });

      if (!id) {
        continue;
      }

      let group = groups.get(id);
      if (!group) {
        group = { id, testResultsByEnv: createDictionary<string>() };
        groups.set(id, group);
      }

      const env = this.#environmentIdByTestResult(tr) ?? DEFAULT_ENVIRONMENT;
      const key = JSON.stringify([id, env]);
      const linked = linkedResults.get(key);

      // Not `isRetry`: a filter can leave only earlier attempts, and one of them still has to be linked.
      // A tie keeps the first one, as the stable sort of retries does.
      if (!linked || this.#retrySubstore.compareAttempts(tr, linked) < 0) {
        linkedResults.set(key, tr);
        group.testResultsByEnv[env] = tr.id;
      }
    }

    return Array.from(groups.values());
  }

  // variables

  async allVariables() {
    return this.#reportVariables;
  }

  async envVariables(env: string) {
    const environmentNameValidation = validateEnvironmentName(env);

    if (!environmentNameValidation.valid) {
      return {
        ...this.#reportVariables,
      };
    }

    const environmentId = this.#environmentIdByName(environmentNameValidation.normalized);

    if (!environmentId) {
      return {
        ...this.#reportVariables,
      };
    }

    return this.envVariablesByEnvironmentId(environmentId);
  }

  async envVariablesByEnvironmentId(envId: string) {
    const normalizedEnvId = this.#environmentIdForLookup(envId);

    if (!normalizedEnvId) {
      const validation = validateEnvironmentId(envId);
      const reason = validation.valid ? "unknown environment id" : validation.reason;

      throw new Error(`Invalid environmentId ${JSON.stringify(envId)}: ${reason}`);
    }
    const envDescriptor = Object.prototype.hasOwnProperty.call(this.#environmentsConfig, normalizedEnvId)
      ? this.#environmentsConfig[normalizedEnvId]
      : undefined;

    return {
      ...this.#reportVariables,
      ...(envDescriptor?.variables ?? {}),
    };
  }

  dumpState(): AllureStoreDump {
    const inputFailures = this.inputFailures.snapshot();
    const storeDump: AllureStoreDump = {
      ...(inputFailures.length ? { inputFailures } : {}),
      testResults: mapToObject(this.#testResults),
      attachments: mapToObject(this.#attachments),
      testCases: mapToObject(this.#testCases),
      fixtures: mapToObject(this.#fixtures),
      environments: this.#environments,
      reportVariables: this.#reportVariables,
      metadata: mapToObject(this.#metadata),
      globalAttachmentIds: [...this.#globalAttachmentIds, ...this.#processGlobalAttachmentIds],
      globalErrors: [...this.#globalErrors, ...this.#processGlobalErrors],
      indexAttachmentByTestResult: {},
      indexTestResultByRetryHash: {},
      indexTestResultByTestCase: {},
      indexTestResultByResolutionIssue: {},
      indexAttachmentByFixture: {},
      indexFixturesByTestResult: {},
      resolutionIssues: mapToObject(this.#resolutionIssues),
      qualityGateResults: this.#qualityGateResults,
      metrics: this.#metrics,
      testResultIdsIngestOrder: this.#retrySubstore.ingestOrderIdsForDump(),
    };

    this.indexAttachmentByFixture.forEach((link, fxId) => {
      storeDump.indexAttachmentByFixture[fxId] = link.map((l) => l.id);
    });
    this.indexAttachmentByTestResult.forEach((links, trId) => {
      storeDump.indexAttachmentByTestResult[trId] = links.map((l) => l.id);
    });
    this.indexTestResultByRetryHash.forEach((trs, retryHash) => {
      storeDump.indexTestResultByRetryHash[retryHash] = trs.map((tr) => tr.id);
    });
    this.indexTestResultByTestCase.forEach((trs, tcId) => {
      storeDump.indexTestResultByTestCase[tcId] = trs.map((tr) => tr.id);
    });
    this.#testResultIdsByResolutionIssueId.forEach((trIds, resolutionIssueId) => {
      storeDump.indexTestResultByResolutionIssue[resolutionIssueId] = [...trIds];
    });
    this.indexFixturesByTestResult.forEach((fixtures, trId) => {
      storeDump.indexFixturesByTestResult[trId] = fixtures.map((f) => f.id);
    });
    return storeDump;
  }

  async restoreState(dump: AllureStoreDump, files: Record<string, ResultFile> = {}) {
    const restored = prepareStoreDump(dump, files, {
      attachments: this.#attachments,
      restoredIds: this.#restoredAttachmentIds,
      globalIds: this.#globalAttachmentIds,
      testAttachments: this.indexAttachmentByTestResult,
      fixtureAttachments: this.indexAttachmentByFixture,
      fixtures: this.#fixtures,
    });
    const { stateDump } = restored;
    const { attachments } = stateDump;
    const normalizedEnvironments = stateDump.environments
      .map((value, index) =>
        this.#resolveRestoredEnvironment(
          typeof value === "string"
            ? { environmentName: value }
            : { environment: value.id, environmentName: value.name },
          `restored environments[${index}]`,
        ),
      )
      .filter((environment) => environment !== undefined);

    if (this.#allowedEnvironmentIds.size > 0) {
      for (const testResult of restored.testResults) {
        this.#assertAllowedEnvironmentId(
          this.#environmentIdByTestResult(testResult),
          `restored testResults[${JSON.stringify(testResult.id)}]`,
        );
      }

      for (const id of restored.globalAttachmentIds) {
        const attachment = Object.hasOwn(attachments, id) ? attachments[id] : this.#attachments.get(id);

        if (attachment) {
          this.#resolveRestoredEnvironment(
            { environment: (attachment as GlobalAttachmentLink).environment },
            `restored globalAttachments[${JSON.stringify(id)}]`,
          );
        }
      }
      restored.globalErrors.forEach(({ environment }, index) =>
        this.#resolveRestoredEnvironment({ environment }, `restored globalErrors[${index}]`),
      );
    }

    // Rejecting a stored gate first would hide a fatal ExpressionError from a matcher.
    const dynamicSources = this.#prepareDynamicEnvironmentSources(restored.testResults);

    if (this.#allowedEnvironmentIds.size > 0) {
      restored.qualityGateResults.forEach(({ environment }, index) =>
        this.#resolveRestoredEnvironment({ environment }, `restored qualityGateResults[${index}]`),
      );
    }

    this.#applyDump(stateDump, normalizedEnvironments, restored);

    dynamicSources?.forEach((source, id) => {
      this.#dynamicEnvironmentSources.set(id, source);
      this.#dynamicEnvironmentIds.add(id);
    });
  }

  #applyDump(
    stateDump: AllureStoreDump,
    normalizedEnvironments: EnvironmentIdentity[],
    restored: ReturnType<typeof prepareStoreDump>,
  ) {
    const { reportVariables, metrics = [] } = stateDump;

    if (!Array.isArray(metrics)) {
      throw new TypeError("restored metrics must be an array");
    }

    const definitions = this.#metricsConfig.metrics ?? {};
    const restoredMetrics = metrics.map((metric) => {
      if (typeof metric?.key !== "string") {
        throw new TypeError("restored metric key must be a string");
      }

      const unit = Object.hasOwn(definitions, metric.key) ? definitions[metric.key]?.unit : undefined;
      return resolveMetricUnit(metric, unit);
    });

    this.#historyLookup = undefined;
    this.#resolutionIssues.clear();
    this.#testResultIdsByResolutionIssueId.clear();
    this.#resolutionIssueIdByTestResultId.clear();
    for (const testResult of this.#testResults.values()) {
      delete testResult.resolution;
      delete testResult.resolutionComment;
      delete testResult.resolutionExpiresAt;
    }

    this.#addEnvironments(normalizedEnvironments);

    restored.testCases.forEach((testCase) => {
      const testCaseHash = calculateTestCaseHash(testCase.externalId, testCase.fullName);

      if (!testCaseHash) {
        return;
      }

      const existingTestCase = this.#testCases.get(testCaseHash);

      if (!existingTestCase) {
        this.#testCases.set(testCaseHash, {
          ...testCase,
          id: testCaseHash,
          allureId: testCase.allureId?.trim() || undefined,
        });
      } else if (!existingTestCase.allureId?.trim()) {
        existingTestCase.allureId = testCase.allureId?.trim() || undefined;
      }
    });

    restored.testResults.forEach((testResult) => {
      this.#removeResolutionIssueAssociation(testResult.id);
      delete testResult.resolution;
      delete testResult.resolutionComment;
      delete testResult.resolutionExpiresAt;
      this.#testResults.set(testResult.id, testResult);
      this.#assignIdentityHashes(testResult);

      if (!testResult.testCaseHash) {
        testResult.testCase = undefined;
      } else if (testResult.testCase) {
        const restoredTestCase = this.#testCases.get(testResult.testCaseHash);

        if (restoredTestCase) {
          if (!restoredTestCase.allureId?.trim()) {
            restoredTestCase.allureId = testResult.testCase.allureId?.trim() || undefined;
          }

          testResult.testCase = restoredTestCase;
        } else {
          testResult.testCase.id = testResult.testCaseHash;
          testResult.testCase.allureId = testResult.testCase.allureId?.trim() || undefined;
          this.#testCases.set(testResult.testCaseHash, testResult.testCase);
        }
      }
    });

    this.#retrySubstore.restoreIngestOrder(restored.ingestOrder, (id) => this.#testResults.has(id));

    let replacesAttachments = false;
    for (const [id, attachment] of restored.attachments) {
      replacesAttachments ||= this.#attachments.has(id);
      this.#restoredAttachmentIds.add(id);
      this.#attachments.set(id, attachment);
      // A missing payload in this dump must not expose an older file with the same id.
      if (attachment.missed) {
        this.#attachmentContents.delete(id);
      }
    }

    // Indexes from earlier dumps hold links by reference, just like attachment steps.
    if (replacesAttachments) {
      const relink = (links: AttachmentLink[]) => {
        links.forEach((link, index) => {
          const replacement = stateDump.attachments[link.id];
          if (replacement?.used) {
            links[index] = replacement;
          }
        });
      };
      this.indexAttachmentByTestResult.forEach(relink);
      this.indexAttachmentByFixture.forEach(relink);
    }

    for (const [id, fixture] of restored.fixtures) {
      this.#fixtures.set(id, fixture);
    }

    for (const { id, content, link, details } of restored.contents) {
      this.#attachmentContents.set(id, content);
      if (link) {
        Object.assign(link, details);
      }
    }

    this.#relinkRestoredAttachmentSteps();

    restored.globalAttachmentIds.forEach((id) => {
      const attachment = this.#attachments.get(id);

      if (!attachment) {
        return;
      }

      this.#globalAttachmentIds.push(id);
      this.#indexGlobalAttachment(attachment as GlobalAttachmentLink);
    });
    restored.globalErrors.forEach((error) => {
      this.#globalErrors.push(this.#indexGlobalError(error));
    });

    Object.assign(this.#reportVariables, reportVariables);
    updateMapWithRecord(this.#metadata, restored.metadata);
    appendRestoredIndex(this.indexAttachmentByTestResult, restored.testAttachments, this.#attachments);
    appendRestoredIndex(this.indexAttachmentByFixture, restored.fixtureAttachments, this.#attachments);
    for (const [trId, fixtureIds] of restored.testFixtures) {
      const incoming = fixtureIds.map((id) => this.#fixtures.get(id)).filter((fixture) => fixture !== undefined);
      if (!incoming.length) {
        continue;
      }
      const previous = this.indexFixturesByTestResult.get(trId);
      if (!previous) {
        this.indexFixturesByTestResult.set(trId, incoming);
        continue;
      }
      const updated = new Set(fixtureIds);
      this.indexFixturesByTestResult.set(trId, [
        ...previous.filter((fixture) => !updated.has(fixture.id)),
        ...incoming,
      ]);
    }
    this.#rebuildIdentityIndexes();
    this.#rebuildEnvironmentIndexes();
    this.#rebuildRetrySubstore();

    for (const testResult of this.#testResults.values()) {
      this.#classifyResolution(testResult);
    }

    this.inputFailures.restore(restored.inputFailures);
    restored.qualityGateResults.forEach((result) => {
      this.#qualityGateResults.push(result);
    });
    for (const metric of restoredMetrics) {
      this.#metrics.push(metric);
    }
  }
}
