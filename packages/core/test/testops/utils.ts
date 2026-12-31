import { vi } from "vite-plus/test";

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export const TestOpsClientMock = vi.fn(function () {});

TestOpsClientMock.prototype = {
  createLaunch: vi.fn().mockResolvedValue({ id: 123 }),
  getLaunch: vi.fn().mockResolvedValue({ id: 123, closed: false }),
  createSession: vi.fn().mockResolvedValue({ id: 1 }),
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
  postGlobalAttachments: vi.fn(),
  postGlobalErrors: vi.fn(),
  isTestOpsClientError: vi.fn().mockReturnValue(false),
  checkLaunchProgress: vi.fn().mockResolvedValue(true),
  launchUrlFor: vi.fn().mockReturnValue("http://allurereport.org/launch/123"),
  getExistingJob: vi.fn(),
  registerJobRun: vi.fn().mockResolvedValue({ launchId: 123, jobRunId: 7 }),
  completeJobRun: vi.fn(),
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
