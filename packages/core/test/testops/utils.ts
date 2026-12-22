import { vi } from "vite-plus/test";

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export const TestOpsClientMock = vi.fn(function () {});

TestOpsClientMock.prototype = {
  uploadTestResult: vi.fn(),
  createLaunch: vi.fn(),
  attachToLaunch: vi.fn(),
  createSession: vi.fn().mockResolvedValue({ id: 1 }),
  ensureLaunchOpen: vi.fn(),
  createSessionInOpenLaunch: vi.fn().mockResolvedValue({ id: 2 }),
  createNamedEnvs: vi
    .fn()
    .mockImplementation(async (_launchId: number, environments: { id: string }[]) =>
      environments.map(({ id }, index) => ({ externalId: id, id: index + 1 })),
    ),
  postQualityGateResults: vi.fn(),
  postTestResultsChunk: vi
    .fn()
    .mockImplementation(
      async (_sessionId: number, trs: { id: string }[]) => new Map(trs.map(({ id }, i) => [id, i + 1])),
    ),
  postAttachments: vi.fn(),
  postFixtures: vi.fn(),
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
  attachmentsByTrId: vi.fn().mockResolvedValue([]),
  attachmentById: vi.fn(),
  attachmentContentById: vi.fn(),
  fixturesByTrId: vi.fn().mockResolvedValue([]),
  metadataByKey: vi.fn(),
  testsStatistic: vi.fn(),
  retriesByTr: vi.fn().mockResolvedValue([]),
  qualityGateResults: vi.fn().mockResolvedValue([]),
};
