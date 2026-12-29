import { Readable } from "node:stream";

import { isLocalCiDescriptor } from "@allurereport/ci";
import { createProgressLogger, type Logger } from "@allurereport/cli-commons";
import type {
  AllureQualityGateResult,
  AttachmentLink,
  CiDescriptor,
  EnvironmentIdentity,
  GlobalAttachmentLink,
  TestError,
  TestStatus,
} from "@allurereport/core-api";
import { chunk, uniqBy } from "lodash-es";
import pLimit from "p-limit";
import { bold } from "yoctocolors";

import { KnownError } from "../utils/http.js";
import type { TestOpsClient } from "./client.js";
import { classifyError, isClosedLaunchError, responseStatus } from "./errors.js";
import type { LaunchGitContextDto } from "./gitContext.js";
import type {
  AttachmentForUpload,
  AttachmentsResolver,
  ExternalRunStartResponse,
  FixtureResolver,
  LaunchCategoryBulkItem,
  LaunchCategoryBulkResult,
  TestOpsLaunch,
  TestOpsNamedEnv,
  TestOpsSession,
  TestOpsUploadTestResult,
  UploadProgress,
  WorkflowLaunch,
} from "./model.js";
import { UploadQueue } from "./uploadQueue.js";
import { externalParameters } from "./utils/jobParameters.js";
import { normalizeTestStepsResults } from "./utils/testResults.js";
import { validateExecutableName, validateUploadLimit } from "./utils/validation.js";

const CHUNK_SIZE = 100;
const CATEGORY_BATCH_SIZE = 1000;
const LAUNCH_PROGRESS_POLL_DELAY_MS = 500;
const LAUNCH_PROGRESS_ATTEMPTS_LIMIT = 10;
const JOB_RUN_ASSOCIATION_CONFLICT = "Job run is already associated with another launch";

type WorkflowBinding = Required<ExternalRunStartResponse>;
type Workflow = {
  key: Pick<CiDescriptor, "jobUid" | "jobRunUid">;
  jobId?: number;
  binding?: WorkflowBinding;
  launchPinned?: boolean;
  recovery?: Promise<void> | "spent";
};

const isPositiveId = (id: number | undefined): id is number => id !== undefined && Number.isSafeInteger(id) && id > 0;

/** Manages one TestOps launch with a dedicated client. */
export class TestOpsUploader {
  static readonly #usedClients = new WeakSet<TestOpsClient>();

  #uploadedTestResultsIds = new Set<string>();
  #uploadedGlobalAttachmentIds = new Set<string>();
  #uploadedGlobalErrors = new Set<TestError>();
  #skippedUploadCycle = false;
  #namedEnvs = new Map<string, TestOpsNamedEnv>();
  #started = false;
  #pendingCloseLaunchId?: number;
  #launchId?: number;
  #launchUrl?: string;
  #jobRunId?: number;
  #workflow?: Workflow;
  #baseSession?: TestOpsSession;
  #environmentSessions = new Map<string, TestOpsSession>();
  #uploadQueue = new UploadQueue();

  constructor(
    private readonly client: TestOpsClient,
    private readonly logger: Pick<Logger, "debug" | "error" | "info" | "verbose" | "warn">,
    private readonly reopenClosedLaunch: boolean,
    private readonly limit: number = 1,
  ) {
    validateUploadLimit(limit);
  }

  get started() {
    return this.#started;
  }

  get launchId() {
    return this.#launchId;
  }

  get launchUrl() {
    return this.#launchUrl;
  }

  hasUploadedTestResult(id: string): boolean {
    return this.#uploadedTestResultsIds.has(id);
  }

  pendingGlobalAttachments(attachments: GlobalAttachmentLink[]): GlobalAttachmentLink[] {
    return attachments.filter((attachment) => !this.#uploadedGlobalAttachmentIds.has(attachment.id));
  }

  pendingGlobalErrors(errors: TestError[]): TestError[] {
    return errors.filter((error) => !this.#uploadedGlobalErrors.has(error));
  }

  /**
   * Creates or attaches to the launch and starts the CI upload session. Operational failures are logged and return
   * false. A start attempt reserves the client even if CI registration fails after the launch has been created.
   */
  async startUpload(
    ci: CiDescriptor,
    options: {
      jobRunId?: number;
      launchId?: number;
      launchName: string;
      launchTags: string[];
      gitContext?: () => LaunchGitContextDto | undefined;
      workflow?: { autoclose: boolean };
    },
  ): Promise<boolean> {
    if (TestOpsUploader.#usedClients.has(this.client)) {
      throw new Error("Use a new TestOpsUploader and TestOpsClient for each launch");
    }

    TestOpsUploader.#usedClients.add(this.client);

    const { jobRunId, launchName, launchTags, gitContext, workflow } = options;

    try {
      let launchId = jobRunId === undefined ? options.launchId : undefined;
      let registeredJobRunId: number | undefined;
      if (workflow) {
        if (jobRunId !== undefined || launchId !== undefined) throw new Error("Conflicting workflow targets");
        const binding = await this.#registerWorkflow(
          { ...ci },
          {
            name: launchName,
            tags: [...launchTags],
            autoclose: workflow.autoclose,
            gitContext: gitContext?.(),
          },
        );
        launchId = binding.launchId;
        registeredJobRunId = binding.jobRunId;
      } else {
        if (jobRunId === undefined && launchId === undefined) {
          launchId = (await this.client.createLaunch(launchName, launchTags, gitContext?.())).id;
        }
        if (jobRunId !== undefined || !isLocalCiDescriptor(ci)) {
          const job = await this.client.getExistingJob(ci);
          const response = await this.client.registerJobRun(ci, { launchId, jobRunId, job });
          if (jobRunId !== undefined) launchId = response?.launchId;
          registeredJobRunId = response?.jobRunId ?? jobRunId;
        }
      }

      if (typeof launchId !== "number") {
        throw new Error("TestOps didn't return a launch id for the job run");
      }

      this.#launchUrl = this.client.launchUrlFor(launchId);
      this.#launchId = launchId;
      this.#jobRunId = registeredJobRunId;
      this.#started = true;
      return true;
    } catch (error) {
      const msg = workflow ? "Failed to join TestOps workflow launch" : "Failed to create TestOps launch";
      if (this.client.isTestOpsClientError(error)) {
        this.logger.error(`${msg}: ${error.response.data.message}`);
        this.logger.debug(error.response?.data);
      } else if (error instanceof Error) {
        this.logger.error(`${msg}: ${error.message}`);
      } else {
        this.logger.error(msg);
      }
    }

    return false;
  }

  async #registerWorkflow(ci: CiDescriptor, launch: WorkflowLaunch): Promise<WorkflowBinding> {
    const job = await this.client.getExistingJob(ci);
    if (job !== undefined && (job.externalId !== ci.jobUid || !isPositiveId(job.id))) {
      throw new Error("Unexpected TestOps workflow job");
    }
    this.#workflow = { key: { jobUid: ci.jobUid, jobRunUid: ci.jobRunUid }, jobId: job?.id };

    const parameters = externalParameters(ci, job?.parameters);
    let retriedConflict = false;
    for (;;) {
      try {
        const response = await this.client.registerJobRun(ci, { job, launch, parameters });
        this.#workflow.binding = this.#validateWorkflowBinding(response);
        return this.#workflow.binding;
      } catch (error) {
        if (error instanceof KnownError && error.status === 409) {
          if (retriedConflict || error.details?.responseMessage !== JOB_RUN_ASSOCIATION_CONFLICT) throw error;
          retriedConflict = true;
        } else if (isClosedLaunchError(error)) {
          await this.#recoverWorkflow(error);
        } else {
          throw error;
        }
      }
    }
  }

  #validateWorkflowBinding(
    response: ExternalRunStartResponse | undefined,
    expected = this.#workflow?.binding,
  ): WorkflowBinding {
    const { projectId, jobId, jobRunId, launchId } = response ?? {};
    const workflow = this.#workflow;
    if (
      !workflow ||
      !isPositiveId(projectId) ||
      !isPositiveId(jobId) ||
      !isPositiveId(jobRunId) ||
      !isPositiveId(launchId) ||
      projectId !== Number(this.client.projectId) ||
      (workflow.jobId !== undefined && jobId !== workflow.jobId) ||
      (expected &&
        (expected.projectId !== projectId ||
          expected.jobId !== jobId ||
          expected.jobRunId !== jobRunId ||
          expected.launchId !== launchId))
    ) {
      throw new Error("Invalid TestOps workflow binding");
    }
    return { projectId, jobId, jobRunId, launchId };
  }

  #validateWorkflowLaunch(launch: TestOpsLaunch) {
    const binding = this.#workflow?.binding;
    if (
      !binding ||
      launch.id !== binding.launchId ||
      launch.projectId !== binding.projectId ||
      typeof launch.closed !== "boolean"
    ) {
      throw new Error("Invalid TestOps workflow launch");
    }
  }

  async #verifyAndReopenWorkflow(workflow: Workflow): Promise<void> {
    const run = await this.client.getJobRunByUid(workflow.key);
    // Registration can fail before returning IDs. Its retry must match this candidate.
    workflow.binding = this.#validateWorkflowBinding(run);
    const { launchId } = workflow.binding;
    const launch = await this.client.getLaunch(launchId);
    this.#validateWorkflowLaunch(launch);
    if (launch.closed) await this.client.reopenLaunch(launchId);
  }

  async #recoverWorkflow(error?: unknown): Promise<void> {
    const status = responseStatus(error);
    if (status === 401 || status === 403 || status === 409) {
      throw new Error("TestOps authentication or conflict error cannot trigger workflow recovery", { cause: error });
    }

    const workflow = this.#workflow;
    if (!workflow || !this.reopenClosedLaunch || workflow.recovery === "spent") {
      throw new Error("TestOps workflow recovery is disabled or exhausted");
    }

    workflow.recovery ??= this.#verifyAndReopenWorkflow(workflow);
    try {
      await workflow.recovery;
    } catch (error) {
      // Even a transient verification failure must not put the original upload back in the queue.
      throw new Error("Failed to recover TestOps workflow launch", { cause: error });
    } finally {
      workflow.recovery = "spent";
    }
  }

  async #withWorkflowRecovery<T>(operation: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (!this.#workflow || !isClosedLaunchError(error)) throw error;
        await this.#recoverWorkflow(error);
      }
    }
  }

  #validateWorkflowSession(session: TestOpsSession, allowLaunchChange = false): void {
    if (!isPositiveId(session?.id)) throw new Error("TestOps didn't return a valid session id");
    const binding = this.#workflow?.binding;
    if (
      !binding ||
      session.projectId !== binding.projectId ||
      session.jobId !== binding.jobId ||
      session.jobRunId !== binding.jobRunId ||
      !isPositiveId(session.launchId) ||
      (!allowLaunchChange && session.launchId !== binding.launchId)
    ) {
      throw new Error("Invalid TestOps workflow binding");
    }
  }

  async #createSession(environment: Record<string, unknown>) {
    const binding = this.#jobRunId === undefined ? { launchId: this.#requireLaunchId() } : { jobRunId: this.#jobRunId };
    const session = await this.#withWorkflowRecovery(() => this.client.createSession(binding, environment));
    const workflow = this.#workflow;
    if (workflow) {
      const firstSession = !workflow.launchPinned;
      workflow.launchPinned = true;
      this.#validateWorkflowSession(session, firstSession);

      // Legacy TestOps can reassign the job run between concurrent starts.
      if (session.launchId !== this.#launchId) {
        const run = await this.client.getJobRunByUid(workflow.key);
        workflow.binding = this.#validateWorkflowBinding(run, session);
        this.#launchId = session.launchId;
        this.#launchUrl = this.client.launchUrlFor(session.launchId);
        this.logger.info(`TestOps job run moved to launch: ${this.#launchUrl}`);
      }
    } else if (!Number.isFinite(session?.id)) {
      throw new Error("TestOps didn't return a valid session id");
    }

    return session;
  }

  async prepareUploadSession(
    environment: Record<string, unknown>,
    needsBaseSession: boolean,
  ): Promise<{ ready: true; session: TestOpsSession | undefined } | { ready: false }> {
    this.#baseSession = undefined;

    try {
      const launchId = this.#requireLaunchId();
      const launch = await this.#withWorkflowRecovery(() => this.client.getLaunch(launchId));
      if (this.#workflow) {
        this.#validateWorkflowLaunch(launch);
        if (launch.closed) await this.#recoverWorkflow();
      } else if (launch.closed) {
        if (!this.reopenClosedLaunch) throw new Error(`Launch ${launchId} is closed`);
        await this.client.reopenLaunch(launchId);
      }
      if (needsBaseSession) this.#baseSession = await this.#createSession(environment);
    } catch (error) {
      this.#skippedUploadCycle = true;

      if (this.client.isTestOpsClientError(error)) {
        this.logger.error(`Failed to create TestOps session: ${error.response.data.message}`);
        this.logger.debug(error.response?.data);
      } else if (error instanceof Error) {
        this.logger.error(`Failed to create TestOps session: ${error.message}`);
      } else {
        this.logger.error("Failed to create TestOps session");
      }

      return { ready: false };
    }

    this.#skippedUploadCycle = false;

    return { ready: true, session: this.#baseSession };
  }

  /**
   * Returns the session of an environment with own variables, creating it on first use.
   * The launch has already been checked in the same upload cycle, so the session is created without checking it again.
   */
  async environmentSession(environmentId: string, environment: Record<string, unknown>) {
    const cached = this.#environmentSessions.get(environmentId);

    if (cached) {
      return cached;
    }

    const session = await this.#createSession(environment);

    this.#environmentSessions.set(environmentId, session);

    return session;
  }

  async #reopenLaunchIfClosed(error: unknown): Promise<void> {
    if (this.#workflow || !this.reopenClosedLaunch || !isClosedLaunchError(error)) {
      return;
    }

    const launchId = this.#launchId;

    if (launchId === undefined) {
      return;
    }

    try {
      this.logger.warn(`Launch ${launchId} was closed - reopening before retrying the upload…`);
      await this.client.reopenLaunch(launchId);
    } catch (reopenError) {
      this.logger.debug(`Failed to reopen launch ${launchId}: ${reopenError}`);
    }
  }

  #retryReason(error: unknown): string {
    // Session failures can echo the worker's environment in the server response.
    return this.#workflow ? classifyError(error) : String(error);
  }

  #logDeferredUpload(label: string, error?: unknown) {
    this.logger.warn(
      error
        ? `TestOps upload is unavailable; ${label} will be retried during finalization. Reason: ${this.#retryReason(error)}`
        : `TestOps upload is suspended; ${label} will be retried during finalization.`,
    );
  }

  #retryHooks(label: string) {
    return {
      recoverClosedLaunch: this.#workflow ? (error: unknown) => this.#recoverWorkflow(error) : undefined,
      onRetry: async (error: unknown, attempt: number) => {
        this.logger.debug(`Retrying ${label} upload (attempt ${attempt}): ${this.#retryReason(error)}`);
        await this.#reopenLaunchIfClosed(error);
      },
      onDeferred: (error?: unknown) => this.#logDeferredUpload(label, error),
    };
  }

  #logUploadFailure(label: string, error: unknown) {
    if (this.client.isTestOpsClientError(error)) {
      this.logger.error(`Failed to upload ${label}: ${error.response.data.message}`);
      this.logger.debug(error.response?.data);
    } else if (error instanceof Error) {
      this.logger.error(`Failed to upload ${label}: ${error.message}`);
    } else {
      this.logger.error(`Failed to upload ${label}`);
    }
  }

  async createLaunchCategories(items: LaunchCategoryBulkItem[]): Promise<LaunchCategoryBulkResult[]> {
    if (!items.length) return [];
    if (this.#workflow) this.#workflow.launchPinned = true;
    const launchId = this.#requireLaunchId();
    const batches = chunk(items, CATEGORY_BATCH_SIZE);
    this.logger.verbose(
      `Creating ${bold(items.length.toString())} launch categories in ${bold(batches.length.toString())} request(s)…`,
    );
    const created: LaunchCategoryBulkResult[] = [];
    for (const batch of batches) {
      created.push(...(await this.client.createLaunchCategoriesBulk(launchId, batch)));
    }
    return created;
  }

  #globalBinding() {
    if (!this.#baseSession) return undefined;
    if (this.#workflow) return this.#workflow.binding;
    return { launchId: this.#requireLaunchId(), jobRunId: this.#baseSession.jobRunId };
  }

  async #postGlobalBatch(
    launchId: number,
    jobRunId: number | undefined,
    pending: GlobalAttachmentLink[],
    resolve: (link: AttachmentLink) => Promise<AttachmentForUpload | undefined>,
    onProgress: UploadProgress,
  ) {
    const files: AttachmentForUpload[] = [];
    const resolvedIds: string[] = [];
    const streams = new Map<Readable, () => void>();
    // Earlier files can fail while the next resolver awaits I/O, before FormData owns them.
    let streamError: Error | undefined;
    const recordError = (error: Error) => {
      streamError ??= error;
    };

    try {
      for (const link of pending) {
        const file = await resolve(link);
        const content = file?.content;
        if (content instanceof Readable) {
          const stream = content;
          const release = () => {
            stream.off("error", recordError);
            stream.off("close", release);
            streams.delete(stream);
          };
          streams.set(stream, release);
          stream.on("error", recordError);
          stream.once("close", release);
          stream.pause();
          if (stream.errored) throw stream.errored;
        }
        if (streamError) throw streamError;
        if (!file || !content) continue;
        files.push({
          originalFileName: link.name || file.originalFileName,
          content,
          contentType: file.contentType,
          contentLength: file.contentLength,
        });
        resolvedIds.push(link.id);
      }
      if (!files.length) return;
      // destroy(error) sets errored before Node emits the error event.
      for (const stream of streams.keys()) {
        if (stream.errored) throw stream.errored;
      }
      await this.client.postGlobalAttachments(launchId, jobRunId, files, pending.length, onProgress);
      if (streamError) throw streamError;
    } catch (error) {
      for (const stream of streams.keys()) {
        // Keep the guard through any queued error event, even if destroy() already ran.
        stream.destroy();
      }
      throw error;
    }

    for (const release of streams.values()) {
      release();
    }
    resolvedIds.forEach((id) => this.#uploadedGlobalAttachmentIds.add(id));
  }

  async uploadGlobalAttachments(
    attachments: GlobalAttachmentLink[],
    attachmentsResolver: (attachment: AttachmentLink) => Promise<AttachmentForUpload | undefined>,
  ) {
    if (attachments.length === 0) {
      this.logger.debug("No new global attachments to upload");
      return;
    }

    const progressLogger = createProgressLogger({
      total: 1,
      message: "Uploading global attachments",
      unitLabel: "request uploaded",
      log: (message) => this.logger.info(message),
    });
    let completed = false;

    try {
      progressLogger.log(true);
      const binding = this.#globalBinding();
      const result = await this.#uploadQueue.run(
        "global-attachments",
        async () => {
          const pending = this.pendingGlobalAttachments(attachments);
          if (!pending.length) {
            return;
          }
          if (!binding) throw new Error("Prepare a base session before uploading globals");
          await this.#postGlobalBatch(binding.launchId, binding.jobRunId, pending, attachmentsResolver, (percent) => {
            if (!completed && percent >= 100) {
              completed = true;
              progressLogger.increment();
            }
          });
        },
        { ...this.#retryHooks("global attachments"), independentBatch: true },
      );

      if (result.deferred) {
        return;
      }

      if (!completed) {
        progressLogger.increment();
      }

      progressLogger.log(true);
    } catch (error) {
      this.#logUploadFailure("global attachments", error);
    } finally {
      progressLogger.cancel?.();
    }
  }

  async uploadGlobalErrors(results: TestError[]) {
    if (results.length === 0) {
      this.logger.verbose("No new global errors to upload");
      return;
    }

    const progressLogger = createProgressLogger({
      total: 1,
      message: "Uploading global errors",
      unitLabel: "request uploaded",
      log: (message) => this.logger.info(message),
    });
    let completed = false;

    try {
      progressLogger.log(true);
      const binding = this.#globalBinding();
      const result = await this.#uploadQueue.run(
        "global-errors",
        async () => {
          const pending = this.pendingGlobalErrors(results);
          if (!pending.length) {
            return;
          }
          if (!binding) throw new Error("Prepare a base session before uploading globals");
          await this.client.postGlobalErrors(binding.launchId, binding.jobRunId, pending, (percent) => {
            if (!completed && percent >= 100) {
              completed = true;
              progressLogger.increment();
            }
          });
          pending.forEach((error) => this.#uploadedGlobalErrors.add(error));
        },
        { ...this.#retryHooks("global errors"), independentBatch: true },
      );

      if (result.deferred) {
        return;
      }

      if (!completed) {
        progressLogger.increment();
      }

      progressLogger.log(true);
    } catch (error) {
      this.#logUploadFailure("global errors", error);
    } finally {
      progressLogger.cancel?.();
    }
  }

  async uploadTestResults(
    trsToUpload: TestOpsUploadTestResult[],
    environments: EnvironmentIdentity[],
    options: {
      attachmentsResolver: AttachmentsResolver;
      fixturesResolver: FixtureResolver;
      silent?: boolean;
      queueName: string;
      session: () => Promise<TestOpsSession>;
      environmentName?: string;
    },
  ) {
    const totalCount = trsToUpload.length;
    const forEnvironment = options.environmentName ? ` for environment ${options.environmentName}` : "";
    const label = `test results${forEnvironment}`;

    this.logger.verbose(
      `Preparing to upload ${bold(totalCount.toString())} ${totalCount > 1 ? "test results" : "test result"}${forEnvironment}`,
    );

    const progressLogger = createProgressLogger({
      total: totalCount,
      message: `Uploading ${label}`,
      unitLabel: totalCount === 1 ? "test result uploaded" : "test results uploaded",
      log: (message) => this.logger.info(message),
      silent: !!options.silent,
    });

    let uploadedCount = 0;
    let active = true;
    const limit = pLimit(this.limit);
    const names = new Map(environments.map(({ id, name }) => [id, name]));

    try {
      progressLogger.log(true);
      const result = await this.#uploadQueue.run(
        options.queueName,
        async () => {
          if (trsToUpload.every(({ id }) => this.hasUploadedTestResult(id))) return;

          const session = await options.session();
          if (this.#workflow) {
            this.#workflow.launchPinned = true;
            this.#validateWorkflowSession(session);
          }
          const pending = trsToUpload.filter(({ id }) => !this.hasUploadedTestResult(id));
          for (const batch of chunk(pending, CHUNK_SIZE)) {
            const projected = batch.map((tr) => ({
              ...tr,
              ...(tr.steps ? { steps: normalizeTestStepsResults(tr.steps) } : {}),
            }));
            await this.#ensureNamedEnvs(
              projected.flatMap(({ environment: id }) => (id ? [{ id, name: names.get(id) ?? id }] : [])),
            );
            const results = projected.map((tr) => {
              const namedEnv = tr.environment && this.#namedEnvs.get(tr.environment);
              return namedEnv ? { ...tr, namedEnv: { id: namedEnv.id } } : tr;
            });
            const ids = await this.client.postTestResultsChunk(session.id, results);
            const acknowledged = [];
            for (const tr of projected) {
              const id = ids.get(tr.id);
              if (id === undefined || this.hasUploadedTestResult(tr.id)) continue;
              this.#uploadedTestResultsIds.add(tr.id);
              acknowledged.push({ tr, id });
            }
            uploadedCount += acknowledged.length;
            await Promise.all(
              acknowledged.map(({ tr, id }) =>
                limit(async () => {
                  try {
                    await this.#uploadDetails(tr, id, options.attachmentsResolver, options.fixturesResolver);
                  } finally {
                    if (active) progressLogger.increment();
                  }
                }),
              ),
            );
          }

          const missing = pending.filter(({ id }) => !this.hasUploadedTestResult(id));
          if (missing.length) {
            this.logger.debug({ unacknowledgedResultIds: missing.map(({ id }) => id) });
            throw new Error(`TestOps did not acknowledge ${missing.length} of ${pending.length} test results`);
          }
        },
        this.#retryHooks(label),
      );

      if (result.deferred) return;

      progressLogger.log(true);

      if (uploadedCount === 0) {
        this.logger.verbose("No test results were uploaded");
        return;
      }

      this.logger.info(
        `Uploaded ${uploadedCount} ${uploadedCount > 1 ? "test results" : "test result"}${forEnvironment}`,
      );
    } catch (error) {
      this.#logUploadFailure(label, error);
    } finally {
      active = false;
      progressLogger.cancel?.();
    }
  }

  #requireLaunchId(): number {
    const launchId = this.#launchId;
    if (launchId === undefined) throw new Error("Launch isn't created! Call startUpload first");
    return launchId;
  }

  async #ensureNamedEnvs(environments: EnvironmentIdentity[]): Promise<void> {
    const missing = new Map<string, EnvironmentIdentity>();
    for (const environment of environments) {
      if (!this.#namedEnvs.has(environment.id)) missing.set(environment.id, environment);
    }
    if (!missing.size) return;

    const created = await this.client.createNamedEnvs(this.#requireLaunchId(), [...missing.values()]);
    for (const { id, externalId } of created) {
      const environment = missing.get(externalId);
      if (environment) this.#namedEnvs.set(externalId, { id, externalId, name: environment.name });
    }
  }

  #namedEnvByIdOrName(environment: string): TestOpsNamedEnv | undefined {
    return this.#namedEnvs.get(environment) ?? [...this.#namedEnvs.values()].find(({ name }) => name === environment);
  }

  async #uploadDetails(
    tr: TestOpsUploadTestResult,
    id: number,
    attachmentsResolver: AttachmentsResolver,
    fixturesResolver: FixtureResolver,
  ) {
    try {
      const attachments = await attachmentsResolver(tr);
      for (const files of chunk(Array.isArray(attachments) ? attachments : [attachments], CHUNK_SIZE)) {
        try {
          await this.client.postAttachments(id, files);
        } catch (error) {
          this.#logResultUploadFailure("attachments", id, error);
        }
      }
    } catch (error) {
      this.#logResultUploadFailure("attachments", id, error);
    }

    try {
      const fixtures = (await fixturesResolver(tr))
        .filter((fixture) => validateExecutableName(fixture.name))
        .map((fixture) => ({
          ...fixture,
          ...(fixture.steps ? { steps: normalizeTestStepsResults(fixture.steps) } : {}),
        }));
      if (fixtures.length) await this.client.postFixtures(id, fixtures);
    } catch (error) {
      this.#logResultUploadFailure("fixtures", id, error);
    }
  }

  #logResultUploadFailure(label: string, testOpsResultId: number, error: unknown): void {
    if (this.#workflow) {
      this.logger.error(`Failed to upload ${label} for result ${testOpsResultId}: ${classifyError(error)}`);
    } else if (this.client.isTestOpsClientError(error)) {
      this.logger.error(`Failed to upload ${label} for result ${testOpsResultId}: ${error.response?.data?.message}`);
    } else if (error instanceof Error) {
      this.logger.error(`Failed to upload ${label} for result ${testOpsResultId}: ${error.message}`);
    } else {
      this.logger.error(`Failed to upload ${label} for result ${testOpsResultId}`);
    }
  }

  async uploadQualityGateResults(results: AllureQualityGateResult[]) {
    const uniqueResults = uniqBy(
      results.filter(({ status }) => status === "failed"),
      ({ key, environment }) => JSON.stringify([key, environment]),
    );

    if (uniqueResults.length === 0) {
      this.logger.verbose("No quality gate results to upload");
      return;
    }

    const progressLogger = createProgressLogger({
      total: 1,
      message: "Uploading quality gate results",
      unitLabel: "request uploaded",
      log: (message) => this.logger.info(message),
    });
    let completed = false;

    try {
      progressLogger.log(true);

      const result = await this.#uploadQueue.run(
        "quality-gate",
        () => {
          const gates = uniqueResults.map((result) => {
            const namedEnv = result.environment ? this.#namedEnvByIdOrName(result.environment) : undefined;
            return {
              key: result.key,
              status: result.status,
              source: result.source,
              environment: result.environment,
              tags: result.tags,
              details: result.details,
              namedEnvId: namedEnv?.id,
            };
          });
          if (this.#workflow) this.#workflow.launchPinned = true;
          return this.client.postQualityGateResults(this.#requireLaunchId(), gates, (percent) => {
            if (!completed && percent >= 100) {
              completed = true;
              progressLogger.increment();
            }
          });
        },
        this.#retryHooks("quality gate results"),
      );

      if (result.deferred) {
        return;
      }

      if (!completed) {
        progressLogger.increment();
      }

      progressLogger.log(true);
    } catch (error) {
      this.#logUploadFailure("quality gate results", error);
    } finally {
      progressLogger.cancel?.();
    }
  }

  #reportFailedUploads(): boolean {
    const failedUploads = this.#uploadQueue.failedNames;
    if (!failedUploads.length) return false;
    this.logger.error(`${failedUploads.length} TestOps upload(s) failed: ${failedUploads.join(", ")}`);
    return true;
  }

  async finishUpload(ci: CiDescriptor, status: TestStatus, autocloseLaunch: boolean) {
    if (!this.#started) return this.resumePendingClosure();
    this.#started = false;
    const launchId = this.#requireLaunchId();

    const stillPending = await this.#uploadQueue.flush({
      recoverClosedLaunch: this.#workflow ? (error) => this.#recoverWorkflow(error) : undefined,
      onRetry: async (error, attempt) => {
        this.logger.debug(
          `Retrying deferred TestOps upload at finalization (attempt ${attempt}): ${this.#retryReason(error)}`,
        );
        await this.#reopenLaunchIfClosed(error);
      },
    });

    if (stillPending.length > 0) {
      this.logger.error(
        `${stillPending.length} TestOps upload(s) could not be completed after retrying at finalization: ${stillPending.join(", ")}`,
      );
    }

    if (this.#workflow) {
      this.#reportFailedUploads();
      this.logger.info(`Upload finished. Allure TestOps Launch: ${this.#launchUrl}`);
      return;
    }

    try {
      if (!isLocalCiDescriptor(ci)) await this.client.completeJobRun(ci, status);
    } catch (error) {
      if (this.client.isTestOpsClientError(error)) {
        this.logger.error(`Failed to stop TestOps upload: ${error.response.data.message}`);
        this.logger.debug(error.response?.data);
      } else if (error instanceof Error) {
        this.logger.error(`Failed to stop TestOps upload: ${error.message}`);
      } else {
        this.logger.error("Failed to stop TestOps upload");
      }
    }

    if (!autocloseLaunch) {
      this.logger.info(`Upload finished. Allure TestOps Launch: ${this.#launchUrl}`);
      return;
    }

    const hasFailedUploads = this.#reportFailedUploads();
    if (stillPending.length > 0 || hasFailedUploads || this.#skippedUploadCycle) {
      this.logger.warn(
        `Not closing launch ${launchId}: some uploads never made it to TestOps, closing now would report an incomplete launch as finished.`,
      );
      return;
    }

    this.#pendingCloseLaunchId = launchId;
    await this.resumePendingClosure();
  }

  /** Resume interrupted progress polling without replaying uploads or completing CI again. */
  async resumePendingClosure() {
    const launchId = this.#pendingCloseLaunchId;
    if (launchId === undefined) return;
    this.#pendingCloseLaunchId = undefined;

    let launchIsReady = false;

    for (let attempt = 0; attempt < LAUNCH_PROGRESS_ATTEMPTS_LIMIT; attempt += 1) {
      try {
        launchIsReady = await this.client.checkLaunchProgress(launchId);
      } catch (error) {
        this.#pendingCloseLaunchId = launchId;
        throw error;
      }

      if (launchIsReady) {
        break;
      }

      if (attempt < LAUNCH_PROGRESS_ATTEMPTS_LIMIT - 1) {
        await new Promise((resolve) => setTimeout(resolve, LAUNCH_PROGRESS_POLL_DELAY_MS));
      }
    }

    if (launchIsReady) {
      try {
        await this.client.closeLaunch(launchId);
      } catch (err) {
        if (err instanceof Error) {
          this.logger.debug(`Failed to close launch: ${err.message}`);
        } else {
          this.logger.debug("Failed to close launch");
        }
      }
    }

    this.logger.info(`Upload finished. Allure TestOps Launch: ${this.#launchUrl}`);
  }
}
