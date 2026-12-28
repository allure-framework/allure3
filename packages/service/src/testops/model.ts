import type { Readable } from "node:stream";

import type { CiDescriptor, TestFixtureResult, TestResult } from "@allurereport/core-api";

import type { LaunchGitContextDto } from "./gitContext.js";

export type UploadCategoryGrouping = {
  key: string;
  value?: string;
  name?: string;
  type?: string;
};

export type UploadCategory = {
  externalId: string;
  name?: string;
  grouping?: UploadCategoryGrouping[];
  expand?: boolean;
  hide?: boolean;
};

export type UploadTestStatus = "failed" | "broken" | "passed" | "skipped" | "unknown";

export type UploadTestResultCategoryGroupingDto = {
  key?: string;
  value?: string;
  name?: string;
};

export type UploadTestResultCategoryDto = {
  id?: number;
  externalId?: string;
  grouping?: UploadTestResultCategoryGroupingDto[];
};

export type UploadTestResultNamedEnvDto = {
  id?: number;
  externalId?: string;
};

export type UploadAttachmentDto = {
  name?: string;
  originalFileName?: string;
  contentType?: string;
  contentLength?: number;
  optional?: boolean;
};

export type UploadParameterDto = {
  name?: string;
  value?: string;
  hidden?: boolean;
  excluded?: boolean;
  masked?: boolean;
};

export type UploadLinkDto = {
  name?: string;
  url?: string;
  type?: string;
};

export type UploadLabelDto = {
  name?: string;
  value?: string;
};

export type UploadTestResultBodyStepDto = {
  type: "body";
  body: string;
  bodyJson?: unknown;
  status?: UploadTestStatus;
  start?: number;
  stop?: number;
  duration?: number;
  message?: string;
  trace?: string;
  parameters?: UploadParameterDto[];
  steps?: UploadTestResultStepDto[];
  expectedResultSteps?: UploadTestResultStepDto[];
};

export type UploadTestResultExpectedBodyStepDto = {
  type: "expected_body";
  body?: string;
  bodyJson?: unknown;
  status?: UploadTestStatus;
  start?: number;
  stop?: number;
  duration?: number;
  message?: string;
};

export type UploadTestResultAttachmentStepDto = {
  type: "attachment";
  attachment?: UploadAttachmentDto;
  status?: UploadTestStatus;
  start?: number;
  stop?: number;
  duration?: number;
};

export type UploadTestResultUnknownStepDto = {
  type?: string;
};

export type UploadTestResultStepDto =
  | UploadTestResultBodyStepDto
  | UploadTestResultExpectedBodyStepDto
  | UploadTestResultAttachmentStepDto
  | UploadTestResultUnknownStepDto;

export type UploadTestResultDto = {
  uuid?: string;
  historyId?: string;
  testCaseId?: string;
  name: string;
  fullName?: string;
  description?: string;
  descriptionHtml?: string;
  precondition?: string;
  preconditionHtml?: string;
  expectedResult?: string;
  expectedResultHtml?: string;
  start?: number;
  stop?: number;
  duration?: number;
  status?: UploadTestStatus;
  message?: string;
  trace?: string;
  hostId?: string;
  threadId?: string;
  category?: UploadTestResultCategoryDto;
  namedEnv?: UploadTestResultNamedEnvDto;
  steps?: UploadTestResultStepDto[];
  attachments?: UploadAttachmentDto[];
  parameters?: UploadParameterDto[];
  links?: UploadLinkDto[];
  labels?: UploadLabelDto[];
};

export type UploadResultsDto = {
  testSessionId: number;
  results?: UploadTestResultDto[];
};

export type UploadTestResultResponseDto = {
  id?: number;
  uuid?: string;
};

export type UploadResultsResponseDto = {
  results?: UploadTestResultResponseDto[];
};

export type UploadTestFixtureType = "BEFORE" | "AFTER";

export type UploadTestFixtureResultDto = {
  type?: UploadTestFixtureType;
  uuid?: string;
  name: string;
  start?: number;
  stop?: number;
  duration?: number;
  status?: UploadTestStatus;
  message?: string;
  trace?: string;
  steps?: UploadTestResultStepDto[];
};

export type UploadFixturesResultsDto = {
  fixtures?: UploadTestFixtureResultDto[];
};

export interface TestOpsUploadTestResult extends TestResult {
  category?: UploadCategory & { id?: number };
  namedEnv?: {
    id: number;
  };
  message?: string;
  trace?: string;
  /**
   * The id of the test result in the Allure Report
   * Used to match the test result from TestOps with the report's one
   */
  uuid?: string;
}

export type LaunchCategoryBulkItem = {
  externalId: string;
  name: string;
  expand?: boolean;
  hide?: boolean;
};

export type LaunchCategoryBulkResult = {
  id: number;
  externalId: string;
};

export type UploadRateLimit = {
  windowMs: number;
  maxRequestsPerWindow?: number;
  maxFilesPerWindow?: number;
  maxBytesPerWindow?: number;
};

export type TestOpsUploadOptions = {
  endpoint: string;
  accessToken: string;
  projectId: string;
  launchName: string;
  launchTags: string[];
  /**
   * Share one launch per CI pipeline run unless a target ID is supplied. Default: false.
   * When true, `allure generate` and `allure gitlab` link to the launch without uploading results.
   */
  shareLaunchPerPipeline?: boolean;
  autocloseLaunch?: boolean;
  reopenClosedLaunch?: boolean;
  launchId?: number;
  /** When false, Git Flow metadata is never collected or sent. Default: false */
  gitFlow?: boolean;
  /** First-parent ancestor limit (server N). Default: 100 */
  ancestorLimit?: number;
  filter?: (testResult: TestResult) => boolean;
  limit?: number;
  uploadRateLimit?: UploadRateLimit | false;
};

/** TestOps options may be supplied by the environment; declarative filters use CEL. */
export type TestOpsConfig = Omit<Partial<TestOpsUploadOptions>, "filter"> & {
  enabled?: boolean;
  filter?: TestOpsUploadOptions["filter"] | string;
};

export type TestOpsClientParams = {
  baseUrl: string;
  projectId: string;
  accessToken: string;
  uploadRateLimit?: UploadRateLimit | false;
};

export type AttachmentForUpload = {
  originalFileName: string;
  contentType: string;
  content: Buffer | Blob | ReadableStream | Readable;
  contentLength?: number;
};

export type FixtureResolver = (tr: TestResult) => Promise<TestOpsFixtureResult[]>;
export type AttachmentsResolver = (tr: TestResult) => Promise<AttachmentForUpload[] | AttachmentForUpload>;

export interface TestOpsFixtureResult extends Omit<TestFixtureResult, "type"> {
  type: "BEFORE" | "AFTER";
}

export type TestOpsSession = {
  id: number;
  jobId: number;
  jobRunId: number;
  launchId: number;
  projectId: number;
};

export type WorkflowLaunch = {
  name: string;
  tags: string[];
  autoclose: boolean;
  gitContext?: LaunchGitContextDto;
};

export type RunKey = Pick<CiDescriptor, "jobUid" | "jobRunUid">;

export type TestOpsRunDetails = {
  id: number;
  externalId?: string | null;
  job?: { id: number };
  launchId: number;
};

export type TestOpsJobDetails = {
  id: number;
  projectId: number;
  externalId?: string | null;
};

export type ExternalRunStartResponse = {
  projectId: number;
  launchId: number;
  jobId?: number;
  jobRunId?: number;
};

export type TestOpsJobParameter = {
  name: string;
  defaultValue: string;
};

export type TestOpsJob = {
  id: number;
  externalId: string;
  parameters: TestOpsJobParameter[];
};

export type TestOpsLaunch = {
  id: number;
  name: string;
  closed: boolean;
  external: boolean;
  autoclose: boolean;
  projectId: number;
  tags: string[];
  links: [];
  issues: [];
  createdDate: number;
  lastModifiedDate: number;
};

export type TestOpsLaunchStatus = "passed" | "cancelled" | "unknown" | "failed";

export type UploadProgress = (percent: number, total: number) => void;

export type TestOpsNamedEnv = {
  id: number;
  name: string;
  externalId: string;
  jobRunId?: number;
  launchId?: number;
};

export type TestOpsLaunchQualityGate = {
  id: number;
  launchId: number;
  jobRunId?: number;
  namedEnvId?: number;
  name: string;
  message?: string;
};
