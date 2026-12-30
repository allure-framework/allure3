import type { ClientRequest } from "http";

import { Logger } from "@allurereport/cli-commons";
import type {
  AllureQualityGateResult,
  CiDescriptor,
  EnvironmentIdentity,
  TestError,
  TestStatus,
} from "@allurereport/core-api";
import { AxiosError, isAxiosError, type AxiosResponse } from "axios";
import FormData from "form-data";
import { bold } from "yoctocolors";

import { KnownError, createServiceHttpClient } from "../utils/http.js";
import type { LaunchGitContextDto } from "./gitContext.js";
import type {
  AttachmentForUpload,
  ExternalRunStartResponse,
  LaunchCategoryBulkItem,
  LaunchCategoryBulkResult,
  RunKey,
  TestOpsJobDetails,
  TestOpsRunDetails,
  TestOpsLaunchStatus,
  TestOpsClientParams,
  TestOpsFixtureResult,
  TestOpsJob,
  TestOpsLaunch,
  TestOpsLaunchQualityGate,
  TestOpsNamedEnv,
  TestOpsSession,
  TestOpsUploadTestResult,
  UploadProgress,
  UploadResultsDto,
  UploadResultsResponseDto,
  WorkflowLaunch,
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
const directWrite = {
  maxRedirects: 0,
  validateStatus: (status: number) => status >= 200 && status < 300,
};

const MAX_LAUNCH_NAME_LENGTH = 255;

export class TestOpsClient {
  #baseUrl: string;
  #logger = new Logger("TestOpsClient");
  #accessToken: string;
  #projectId: string;
  #client: ReturnType<typeof createServiceHttpClient>;

  #uploadPacer: UploadPacer;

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

  get projectId(): string {
    return this.#projectId;
  }

  isTestOpsClientError(error: unknown): error is TestOpsClientError {
    return (
      isAxiosError(error) &&
      typeof error.response?.data.status === "number" &&
      typeof error.response?.data.message === "string"
    );
  }

  launchUrlFor(launchId: number): string {
    return new URL(`launch/${launchId}`, this.#baseUrl).toString();
  }

  async closeLaunch(launchId: number, options?: { rejectRedirects: boolean }): Promise<void> {
    this.#logger.verbose("Closing launch…");
    await this.#client.post(`/api/launch/${launchId}/close`, options?.rejectRedirects ? directWrite : undefined);
    this.#logger.verbose("Launch closure requested");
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
    const body = { launchId, items };
    this.#logger.debug(`POST /api/launch/category/bulk request (items: ${items.length})`);
    this.#logger.debug(body);
    const data = await this.#client.post<LaunchCategoryBulkResult[]>("/api/launch/category/bulk", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    return Array.isArray(data) ? data : [];
  }

  async getExistingJob(ci: CiDescriptor): Promise<TestOpsJob | undefined> {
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

  async getJobRunDetails(id: number): Promise<TestOpsRunDetails> {
    return retryRequest(() => this.#client.get<TestOpsRunDetails>(`/api/rs/jobrun/${id}`));
  }

  async getJobDetails(id: number): Promise<TestOpsJobDetails> {
    return retryRequest(() => this.#client.get<TestOpsJobDetails>(`/api/rs/job/${id}`));
  }

  async getJobRunByUid({ jobUid, jobRunUid }: RunKey): Promise<ExternalRunStartResponse | undefined> {
    try {
      return await retryRequest(() =>
        this.#client.get<ExternalRunStartResponse>("/api/upload/jobrun", {
          params: { projectId: this.#projectId, jobUid, jobRunUid },
        }),
      );
    } catch (error) {
      if (error instanceof KnownError && error.status === 404) {
        return undefined;
      }

      throw error;
    }
  }

  async registerJobRun(
    ci: CiDescriptor,
    {
      launchId,
      jobRunId,
      job: existingJob,
      launch,
      parameters = externalParameters(ci, existingJob?.parameters),
    }: {
      launchId?: number;
      jobRunId?: number;
      job?: TestOpsJob;
      launch?: WorkflowLaunch;
      parameters?: ReturnType<typeof externalParameters>;
    },
  ): Promise<ExternalRunStartResponse | undefined> {
    const endpoint = ciEndpoint(ci);

    const jobPayload = {
      name: ci.jobName || ci.jobUid,
      uid: ci.jobUid,
      ...(existingJob?.id ? { id: existingJob.id } : {}),
      ...(ci.jobUrl ? { url: ci.jobUrl } : {}),
      ...(parameters.job.length ? { parameters: parameters.job } : {}),
    };
    const jobRunPayload = {
      ...(jobRunId !== undefined ? { id: jobRunId } : {}),
      uid: ci.jobRunUid,
      ...(ci.jobRunName ? { name: ci.jobRunName } : {}),
      ...(ci.jobRunUrl ? { url: ci.jobRunUrl } : {}),
      ...(parameters.jobRun.length ? { parameters: parameters.jobRun } : {}),
    };

    const launchPayload = launch
      ? {
          name: launch.name.slice(0, MAX_LAUNCH_NAME_LENGTH),
          tags: launch.tags,
          autoclose: launch.autoclose,
          ...(launch.gitContext ? { gitContext: launch.gitContext } : {}),
        }
      : launchId !== undefined
        ? { id: launchId }
        : undefined;

    this.#logger.verbose(`Starting CI upload (${ci.type})…`);
    return retryRequest(() =>
      this.#client.post<ExternalRunStartResponse>("/api/upload/start", {
        body: {
          projectId: this.#projectId,
          ci: {
            type: TESTOPS_CI_TYPE[ci.type] ?? ci.type,
            ...(endpoint ? { endpoint } : {}),
          },
          job: jobPayload,
          jobRun: jobRunPayload,
          ...(launchPayload ? { launch: launchPayload } : {}),
        },
      }),
    );
  }

  async stopJobRun(
    { jobUid, jobRunUid }: RunKey,
    status: TestOpsLaunchStatus,
    { rejectRedirects } = { rejectRedirects: true },
  ): Promise<ExternalRunStartResponse> {
    return this.#client.post<ExternalRunStartResponse>("/api/upload/stop", {
      ...(rejectRedirects ? directWrite : {}),
      body: { jobUid, jobRunUid, projectId: this.#projectId, status },
    });
  }

  async completeJobRun(ci: CiDescriptor, status: TestStatus): Promise<void> {
    await this.stopJobRun(ci, testStatusToLaunchStatus(status), { rejectRedirects: false });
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

    this.#logger.debug(`Launch created: id=${bold(data.id.toString())}`);
    return data;
  }

  async checkLaunchProgress(launchId: number): Promise<boolean> {
    this.#logger.verbose("Retrieving launch progress status…");
    const data = await retryRequest(() => this.#client.get<{ ready: boolean }>(`/api/launch/${launchId}/progress`));

    return data.ready;
  }

  async getLaunch(launchId: number): Promise<TestOpsLaunch> {
    return retryRequest(() => this.#client.get<TestOpsLaunch>(`/api/launch/${launchId}`));
  }

  async createSession(
    binding: { launchId: number } | { jobRunId: number },
    environment: Record<string, unknown>,
  ): Promise<TestOpsSession> {
    const sessionEnvironment = Object.entries(environment).map(([key, value]) => ({
      key,
      value: String(value),
    }));

    if ("jobRunId" in binding && binding.jobRunId !== undefined) {
      return this.#client.post<TestOpsSession>("/api/upload/session", {
        body: { jobRunId: binding.jobRunId, environment: sessionEnvironment },
      });
    }

    if (!("launchId" in binding)) throw new Error("Missing TestOps session binding");
    return this.#client.post<TestOpsSession>("/api/upload/session", {
      body: { launchId: binding.launchId, environment: sessionEnvironment },
      params: { manual: "true" },
    });
  }

  async createNamedEnvs(
    launchId: number,
    environments: EnvironmentIdentity[],
    onProgress?: UploadProgress,
  ): Promise<Pick<TestOpsNamedEnv, "id" | "externalId">[]> {
    return this.#client.post<Pick<TestOpsNamedEnv, "id" | "externalId">[]>("/api/launch/named-env/bulk", {
      body: {
        launchId,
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
  }

  async postGlobalAttachments(
    launchId: number,
    jobRunId: number | undefined,
    files: AttachmentForUpload[],
    fileCount: number,
    onProgress?: UploadProgress,
  ): Promise<void> {
    const formData = new FormData();
    let totalBytes = 0;
    for (const file of files) {
      totalBytes += attachmentByteLength(file);
      formData.append("file", file.content, {
        filename: file.originalFileName,
        contentType: file.contentType,
      });
    }
    await this.#uploadPacer.wait({ requests: 1, files: fileCount, bytes: totalBytes });

    // FormData consumes its streams when sent and cannot be replayed safely by retryRequest.
    await this.#client.post("/api/launch/attachment", {
      body: formData,
      onUploadProgress(progressEvent) {
        const total = progressEvent.total ?? 100;
        const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;

        onProgress?.(percent, total);
      },
      params: { launchId, ...(jobRunId ? { jobRunId } : {}) },
      headers: formData.getHeaders(),
    });
  }

  async postGlobalErrors(
    launchId: number,
    jobRunId: number | undefined,
    errors: TestError[],
    onProgress?: UploadProgress,
  ): Promise<void> {
    await this.#uploadPacer.wait({ requests: 1 });

    await this.#client.post("/api/launch/error/bulk", {
      body: {
        launchId,
        ...(jobRunId ? { jobRunId } : {}),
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

  async postQualityGateResults(
    launchId: number,
    results: (AllureQualityGateResult & { namedEnvId?: number })[],
    onProgress?: UploadProgress,
  ): Promise<void> {
    const items: Omit<TestOpsLaunchQualityGate, "id" | "launchId">[] = results.map((result) => {
      const message = result.details?.message ?? result.details?.stderr ?? result.details?.stdout;
      return {
        name: result.key,
        ...(message !== undefined ? { message } : {}),
        ...(typeof result.namedEnvId === "number" ? { namedEnvId: result.namedEnvId } : {}),
      };
    });

    await this.#uploadPacer.wait({ requests: 1 });
    await this.#client.post("/api/launch/quality-gate/bulk", {
      body: { launchId, items },
      onUploadProgress(progressEvent) {
        const total = progressEvent.total ?? 100;
        const percent = total > 0 ? Math.min(100, Math.max(0, (progressEvent.loaded / total) * 100)) : 0;
        onProgress?.(percent, total);
      },
    });
  }
}
