import type { ClientRequest } from "http";

import { isLocalCiDescriptor } from "@allurereport/ci";
import { Logger } from "@allurereport/cli-commons";
import type {
  AttachmentLink,
  AllureQualityGateResult,
  CiDescriptor,
  EnvironmentIdentity,
  TestError,
  TestStatus,
} from "@allurereport/core-api";
import { AxiosError, isAxiosError, type AxiosResponse } from "axios";
import FormData from "form-data";
import { chunk } from "lodash-es";
import { bold } from "yoctocolors";

import { KnownError, createServiceHttpClient } from "../utils/http.js";
import type { LaunchGitContextDto } from "./gitContext.js";
import type {
  AttachmentForUpload,
  ExternalRunStartResponse,
  LaunchCategoryBulkItem,
  LaunchCategoryBulkResult,
  TestOpsClientParams,
  TestOpsFixtureResult,
  TestOpsJob,
  TestOpsLaunch,
  TestOpsLaunchQualityGate,
  TestOpsNamedEnv,
  TestOpsSession,
  TestOpsUploadTestResult,
  UploadResultsDto,
  UploadResultsResponseDto,
} from "./model.js";
import { UploadPacer } from "./uploadPacer.js";
import { toUploadFixturesResultsDto } from "./utils/fixtures.js";
import { attachmentByteLength, retryRequest } from "./utils/httpRetry.js";
import { TESTOPS_CI_TYPE, ciEndpoint, externalParameters } from "./utils/jobParameters.js";
import { testStatusToLaunchStatus } from "./utils/launches.js";
import { toUploadResultsDto } from "./utils/testResults.js";

class TestOpsClientError extends AxiosError<{
  message: string;
  timestamp: number;
  status: number;
}> {
  // @ts-expect-error this is for types
  response: AxiosResponse<{
    message: string;
    timestamp: number;
    status: number;
  }>;

  // @ts-expect-error this is for types
  request: ClientRequest;
}

const UNKNOWN_ERROR_MESSAGE = "Unknown error";
const MAX_LAUNCH_NAME_LENGTH = 255;
const BULK_UPLOAD_CHUNK_SIZE = 1000;

export class TestOpsClient {
  #baseUrl: string;
  #logger = new Logger("TestOpsClient");
  #accessToken: string;
  #projectId: string;
  #client: ReturnType<typeof createServiceHttpClient>;
  #launch?: TestOpsLaunch;
  #jobRunId?: number;
  #session?: TestOpsSession;
  #uploadInProgress: boolean = false;
  #uploadPacer: UploadPacer;
  #namedEnvsIdsByEnv: Map<string, TestOpsNamedEnv> = new Map();

  constructor(params: TestOpsClientParams) {
    if (!params.accessToken) {
      throw new Error("accessToken is required");
    }

    if (!params.projectId) {
      throw new Error("projectId is required");
    }

    if (!params.baseUrl) {
      throw new Error("baseUrl is required");
    }

    this.#baseUrl = params.baseUrl;
    this.#accessToken = params.accessToken;
    this.#projectId = params.projectId;

    this.#client = createServiceHttpClient(params.baseUrl, {
      apiToken: this.#accessToken,
    });

    this.#uploadPacer = new UploadPacer(params.uploadRateLimit);
  }

  isTestOpsClientError(error: unknown): error is TestOpsClientError {
    return (
      isAxiosError(error) &&
      typeof error.response?.data.status === "number" &&
      typeof error.response?.data.message === "string"
    );
  }

  get launchUrl() {
    if (!this.#launch) {
      return undefined;
    }

    return new URL(`launch/${this.#launch.id}`, this.#baseUrl).toString();
  }

  get launchId() {
    return this.#launch?.id;
  }

  async closeLaunch(launchId: number): Promise<void> {
    this.#logger.verbose("Closing launch…");
    await this.#client.post(`/api/launch/${launchId}/close`);
    this.#logger.verbose("Launch closed");
  }

  async reopenLaunch(launchId: number): Promise<void> {
    this.#logger.verbose(`Reopening launch ${launchId}…`);
    await this.#client.post(`/api/launch/${launchId}/reopen`);
    this.#logger.verbose("Launch reopened");
  }

  async createLaunchCategoriesBulk(
    launchId: number,
    items: LaunchCategoryBulkItem[],
  ): Promise<LaunchCategoryBulkResult[]> {
    if (items.length === 0) {
      return [];
    }

    const results: LaunchCategoryBulkResult[] = [];

    const uploadChunk = async (chunk: LaunchCategoryBulkItem[], currentRequestIndex: number, totalChunks: number) => {
      const body = { launchId, items: chunk };

      if (totalChunks === 1) {
        this.#logger.debug(`POST /api/launch/category/bulk request (items: ${chunk.length})`);
      } else {
        this.#logger.debug(
          `POST /api/launch/category/bulk request (${currentRequestIndex + 1}/${totalChunks}, items: ${chunk.length})`,
        );
      }

      this.#logger.debug(body);

      const data = await this.#client.post<LaunchCategoryBulkResult[]>("/api/launch/category/bulk", {
        headers: { "Content-Type": "application/json" },
        body,
      });

      if (Array.isArray(data)) {
        results.push(...data);
      }
    };

    if (items.length <= BULK_UPLOAD_CHUNK_SIZE) {
      this.#logger.verbose(`Creating ${bold(items.length.toString())} launch categories…`);
      await uploadChunk(items, 0, 1);
    } else {
      const chunks = chunk(items, BULK_UPLOAD_CHUNK_SIZE);
      this.#logger.verbose(
        `Creating ${bold(items.length.toString())} launch categories in ${bold(chunks.length.toString())} request(s)…`,
      );

      for (let i = 0; i < chunks.length; i += 1) {
        await uploadChunk(chunks[i], i, chunks.length);
      }
    }

    return results;
  }

  async #getExistingJob(ci: CiDescriptor): Promise<TestOpsJob | undefined> {
    try {
      return await retryRequest(() =>
        this.#client.get<TestOpsJob>("/api/rs/job", {
          params: { projectId: this.#projectId, externalId: ci.jobUid },
        }),
      );
    } catch (error) {
      if (error instanceof KnownError && error.status === 404) {
        return undefined;
      }

      throw error;
    }
  }

  async startUpload(ci: CiDescriptor, jobRunId?: number) {
    if (!jobRunId && !this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    if (!jobRunId && isLocalCiDescriptor(ci)) {
      this.#uploadInProgress = true;
      this.#logger.verbose("CI upload started (manual, no CI detected)");
      return;
    }

    const endpoint = ciEndpoint(ci);
    const existingJob = await this.#getExistingJob(ci);
    const parameters = externalParameters(ci, existingJob?.parameters);

    const jobPayload = {
      name: ci.jobName || ci.jobUid,
      uid: ci.jobUid,
      ...(existingJob?.id ? { id: existingJob.id } : {}),
      ...(ci.jobUrl ? { url: ci.jobUrl } : {}),
      ...(parameters.job.length ? { parameters: parameters.job } : {}),
    };
    const jobRunPayload = {
      ...(jobRunId ? { id: jobRunId } : {}),
      uid: ci.jobRunUid,
      ...(ci.jobRunName ? { name: ci.jobRunName } : {}),
      ...(ci.jobRunUrl ? { url: ci.jobRunUrl } : {}),
      ...(parameters.jobRun.length ? { parameters: parameters.jobRun } : {}),
    };

    this.#logger.verbose(`Starting CI upload (${ci.type})…`);
    const data = await retryRequest(() =>
      this.#client.post<ExternalRunStartResponse>("/api/upload/start", {
        body: {
          projectId: this.#projectId,
          ci: {
            type: TESTOPS_CI_TYPE[ci.type] ?? ci.type,
            ...(endpoint ? { endpoint } : {}),
          },
          job: jobPayload,
          jobRun: jobRunPayload,
          ...(this.#launch ? { launch: { id: this.#launch.id } } : {}),
        },
      }),
    );

    this.#jobRunId = data?.jobRunId ?? jobRunId;

    if (jobRunId) {
      if (typeof data?.launchId !== "number") {
        throw new Error("TestOps didn't return a launch id for the job run");
      }

      this.#launch = { id: data.launchId } as TestOpsLaunch;
    }

    this.#uploadInProgress = true;
    this.#logger.verbose("CI upload started");
  }

  async stopUpload(ci: CiDescriptor, status: TestStatus) {
    if (!this.#uploadInProgress) {
      throw new Error("Upload isn't started! Call startUpload first");
    }

    if (!isLocalCiDescriptor(ci)) {
      await this.#client.post("/api/upload/stop", {
        body: {
          jobRunUid: ci.jobRunUid,
          jobUid: ci.jobUid,
          projectId: this.#projectId,
          status: testStatusToLaunchStatus(status),
        },
      });
    }

    this.#uploadInProgress = false;
    this.#logger.verbose(`CI upload stopped (status: ${status})`);
  }

  async createLaunch(launchName: string, launchTags: string[], gitContext?: LaunchGitContextDto) {
    this.#logger.verbose("Creating launch…");
    const data = await this.#client.post<TestOpsLaunch>("/api/launch", {
      body: {
        name: launchName.slice(0, MAX_LAUNCH_NAME_LENGTH),
        projectId: this.#projectId,
        autoclose: true,
        external: true,
        tags: launchTags.map((tag) => ({ name: tag })),
        ...(gitContext ? { gitContext } : {}),
      },
    });

    this.#launch = data;
    this.#logger.debug(`Launch created: id=${bold(data.id.toString())}`);
  }

  attachToLaunch(launchId: number): void {
    this.#launch = { id: launchId } as TestOpsLaunch;
  }

  async checkLaunchProgress(): Promise<boolean> {
    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    this.#logger.verbose("Retrieving launch progress status…");
    const data = await retryRequest(() =>
      this.#client.get<{ ready: boolean }>(`/api/launch/${this.#launch!.id}/progress`),
    );

    return data.ready;
  }

  /**
   * Makes sure the launch accepts uploads: reopens a closed launch when allowed, otherwise throws.
   */
  async ensureLaunchOpen(reopenClosedLaunch = false) {
    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const currentLaunch = await retryRequest(() => this.#client.get<TestOpsLaunch>(`/api/launch/${this.#launch!.id}`));

    if (currentLaunch.closed) {
      if (!reopenClosedLaunch) {
        throw new Error(`Launch ${this.#launch.id} is closed`);
      }

      await this.reopenLaunch(this.#launch.id);
    }
  }

  async createSession(environment: Record<string, unknown> = {}, reopenClosedLaunch = false): Promise<TestOpsSession> {
    await this.ensureLaunchOpen(reopenClosedLaunch);

    return this.createSessionInOpenLaunch(environment);
  }

  /**
   * Creates a session without checking the launch first, for callers that already did it in the same upload cycle.
   */
  async createSessionInOpenLaunch(environment: Record<string, unknown> = {}): Promise<TestOpsSession> {
    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const sessionEnvironment = Object.entries(environment).map(([key, value]) => ({
      key,
      value: String(value),
    }));

    const data = this.#jobRunId
      ? await this.#client.post<TestOpsSession>("/api/upload/session", {
          body: { jobRunId: this.#jobRunId, environment: sessionEnvironment },
        })
      : await this.#client.post<TestOpsSession>("/api/upload/session", {
          body: { launchId: this.#launch.id, environment: sessionEnvironment },
          params: { manual: "true" },
        });

    this.#session = data;

    return data;
  }

  getNamedEnvFor(id: string) {
    return this.#namedEnvsIdsByEnv.get(id);
  }

  #namedEnvByIdOrName(environment: string) {
    return (
      this.#namedEnvsIdsByEnv.get(environment) ??
      [...this.#namedEnvsIdsByEnv.values()].find(({ name }) => name === environment)
    );
  }

  async createNamedEnvs(environments: EnvironmentIdentity[], onProgress?: (percent: number, total: number) => void) {
    if (!this.#session) {
      throw new Error("Session isn't created! Call createSession first");
    }

    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const data = await this.#client.post<Pick<TestOpsNamedEnv, "id" | "externalId">[]>("/api/launch/named-env/bulk", {
      body: {
        launchId: this.#launch.id,
        items: environments.map(({ id, name }) => ({
          externalId: id,
          name,
        })),
      },
      headers: {
        "Content-Type": "application/json",
      },
      onUploadProgress(progressEvent) {
        const total = progressEvent.total ?? 100;
        const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;
        onProgress?.(percent, total);
      },
    });

    const namesById = new Map(environments.map(({ id, name }) => [id, name]));

    data.forEach((env) => {
      this.#namedEnvsIdsByEnv.set(env.externalId, {
        ...env,
        name: namesById.get(env.externalId) ?? env.externalId,
      });
    });
  }

  async uploadGlobalAttachments(params: {
    attachments: AttachmentLink[];
    attachmentsResolver: (attachment: AttachmentLink) => Promise<AttachmentForUpload | undefined>;
    onProgress?: (percent: number, total: number) => void;
  }) {
    const { attachments, attachmentsResolver, onProgress } = params;

    if (!this.#session) {
      throw new Error("Session isn't created! Call createSession first");
    }

    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const launchId = this.#launch.id;
    const formData = new FormData();
    let hasResolvedAttachments = false;
    let totalBytes = 0;

    for (const attachmentLink of attachments) {
      const attachment = await attachmentsResolver(attachmentLink);

      if (!attachment) {
        continue;
      }

      totalBytes += attachmentByteLength(attachment);

      formData.append("file", attachment.content, {
        filename: "name" in attachmentLink && attachmentLink.name ? attachmentLink.name : attachment.originalFileName,
        contentType: attachment.contentType,
      });
      hasResolvedAttachments = true;
    }

    if (!hasResolvedAttachments) {
      return;
    }

    await this.#uploadPacer.wait({ requests: 1, files: attachments.length, bytes: totalBytes });

    // FormData consumes its streams when sent and cannot be replayed safely by retryRequest.
    await this.#client.post("/api/launch/attachment", {
      body: formData,
      onUploadProgress(progressEvent) {
        const total = progressEvent.total ?? 100;
        const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;

        onProgress?.(percent, total);
      },
      params: { launchId, ...(this.#session.jobRunId ? { jobRunId: this.#session.jobRunId } : {}) },
      headers: formData.getHeaders(),
    });
  }

  async uploadGlobalErrors(errors: TestError[], onProgress?: (percent: number, total: number) => void) {
    if (!this.#session) {
      throw new Error("Session isn't created! Call createSession first");
    }

    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const launchId = this.#launch.id;

    await this.#uploadPacer.wait({ requests: 1 });

    await this.#client.post("/api/launch/error/bulk", {
      body: {
        launchId,
        ...(this.#session.jobRunId ? { jobRunId: this.#session.jobRunId } : {}),
        items: errors.map(({ message, trace }) => ({ message: message?.trim() || UNKNOWN_ERROR_MESSAGE, trace })),
      },
      onUploadProgress(progressEvent) {
        const total = progressEvent.total ?? 100;
        const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;

        onProgress?.(percent, total);
      },
    });
  }

  async postTestResultsChunk(sessionId: number, trs: TestOpsUploadTestResult[]): Promise<Map<string, number>> {
    const results = trs.map((tr) => ({
      ...tr,
      ...(typeof tr.error?.message === "string" ? { message: tr.error.message } : {}),
      ...(typeof tr.error?.trace === "string" ? { trace: tr.error.trace } : {}),
    }));
    const body: UploadResultsDto = toUploadResultsDto(sessionId, results);

    await this.#uploadPacer.wait({ requests: 1, files: trs.length });
    const data = await this.#client.post<UploadResultsResponseDto>("/api/upload/test-result", {
      body,
      headers: { "Content-Type": "application/json" },
    });
    const reportIdsToTestOpsIds = new Map<string, number>();

    for (const { id, uuid } of data.results ?? []) {
      if (typeof uuid === "string" && typeof id === "number") {
        reportIdsToTestOpsIds.set(uuid, id);
      }
    }

    return reportIdsToTestOpsIds;
  }

  async postAttachments(resultId: number, files: AttachmentForUpload[]): Promise<void> {
    const formData = new FormData();
    let bytes = 0;

    for (const file of files) {
      bytes += attachmentByteLength(file);
      formData.append("file", file.content, {
        filename: file.originalFileName,
        contentType: file.contentType,
      });
    }

    // FormData consumes its streams when sent and cannot be replayed safely by retryRequest.
    await this.#uploadPacer.wait({ requests: 1, files: files.length, bytes });
    await this.#client.post(`/api/upload/test-result/${resultId}/attachment`, {
      body: formData,
      headers: formData.getHeaders(),
    });
  }

  async postFixtures(resultId: number, fixtures: TestOpsFixtureResult[]): Promise<void> {
    const body = toUploadFixturesResultsDto(fixtures);

    await this.#uploadPacer.wait({ requests: 1 });

    await retryRequest(() =>
      this.#client.post(`/api/upload/test-result/${resultId}/test-fixture-result`, {
        body,
      }),
    );
  }

  async uploadQualityGateResults(
    results: AllureQualityGateResult[],
    onProgress?: (percent: number, total: number) => void,
  ) {
    if (!this.#launch) {
      throw new Error("Launch isn't created! Call createLaunch first");
    }

    const launchId = this.#launch.id;
    const items: Omit<TestOpsLaunchQualityGate, "id" | "launchId">[] = results.map((result) => {
      const message = result.details?.message ?? result.details?.stderr ?? result.details?.stdout;
      const item: Omit<TestOpsLaunchQualityGate, "id" | "launchId"> = {
        name: result.key,
        ...(message !== undefined ? { message } : {}),
      };

      // core reports quality gate results by environment name, named envs are keyed by environment id
      const namedEnvId = !!result.environment && this.#namedEnvByIdOrName(result.environment)?.id;

      if (typeof namedEnvId === "number") {
        item.namedEnvId = namedEnvId;
      }

      return item;
    });

    await this.#uploadPacer.wait({ requests: 1 });

    await retryRequest(() =>
      this.#client.post("/api/launch/quality-gate/bulk", {
        body: {
          launchId,
          items,
        },
        onUploadProgress(progressEvent) {
          const total = progressEvent.total ?? 100;
          const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;
          onProgress?.(percent, total);
        },
      }),
    );
  }
}
