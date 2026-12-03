import { type Mock, vi } from "vite-plus/test";

type AnyMock = Mock<(...args: any[]) => any>;

export const BASE_URL = "http://allurereport.org";

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export const TestOpsClientMock = vi.fn(function () {});

TestOpsClientMock.prototype = {
  uploadTestResult: vi.fn(),
  createLaunch: vi.fn(),
  attachToLaunch: vi.fn(),
  createSession: vi.fn(),
  ensureLaunchOpen: vi.fn(),
  createSessionInOpenLaunch: vi.fn(),
  createNamedEnvs: vi.fn(),
  uploadTestResults: vi.fn().mockImplementation(async ({ trs }) => trs),
  uploadGlobalAttachments: vi.fn(),
  uploadGlobalErrors: vi.fn(),
  isTestOpsClientError: vi.fn().mockReturnValue(false),
  checkLaunchProgress: vi.fn().mockResolvedValue(true),
  launchUrl: undefined,
  launchId: 123,
  startUpload: vi.fn(),
  stopUpload: vi.fn(),
  createLaunchCategoriesBulk: vi.fn().mockResolvedValue([]),
  closeLaunch: vi.fn(),
  reopenLaunch: vi.fn(),
  getNamedEnvFor: vi.fn().mockReturnValue(undefined),
};

export const AllureStoreMock = vi.fn(function () {});

AllureStoreMock.prototype = {
  allTestResults: vi.fn(),
  allNewTestResults: vi.fn(),
  allEnvironmentIdentities: vi.fn().mockResolvedValue([]),
  allVariables: vi.fn().mockResolvedValue({}),
  envVariablesByEnvironmentId: vi.fn().mockResolvedValue({}),
  environmentIdByTrId: vi.fn().mockResolvedValue(undefined),
  allGlobalErrors: vi.fn().mockResolvedValue([]),
  allGlobalAttachments: vi.fn().mockResolvedValue([]),
  globalExitCode: vi.fn().mockResolvedValue(undefined),
  attachmentsByTrId: vi.fn(),
  attachmentById: vi.fn(),
  attachmentContentById: vi.fn(),
  fixturesByTrId: vi.fn(),
  metadataByKey: vi.fn(),
  testsStatistic: vi.fn(),
  retriesByTr: vi.fn().mockResolvedValue([]),
  qualityGateResults: vi.fn().mockResolvedValue([]),
};

export const AxiosMock: {
  defaults: { baseURL: string };
  interceptors: { request: { use: AnyMock } };
  get: AnyMock;
  post: AnyMock;
  postForm: AnyMock;
  patch: AnyMock;
} = {
  defaults: {
    baseURL: BASE_URL,
  },
  interceptors: {
    request: {
      use: vi.fn(),
    },
  },
  get: vi.fn().mockResolvedValue({ data: { closed: false } }),
  post: vi.fn(),
  postForm: vi.fn(),
  patch: vi.fn(),
};

export const AxiosCreateMock: Mock<() => typeof AxiosMock> = vi.fn(() => AxiosMock);
