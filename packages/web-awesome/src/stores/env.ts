import {
  type EnvironmentIdentity,
  type TestEnvGroupData,
  type TestResult,
  calculateRetryHash,
} from "@allurereport/core-api";
import {
  environmentNameById as resolveEnvironmentNameById,
  errorMessageFromUnknown,
  fetchReportJsonData,
  getReportOptions,
  getReportStorageKey,
  loadFromLocalStorage,
  migrateStoredEnvironmentSelection,
  normalizeEnvironmentsWidget,
  writeLocalStorage,
} from "@allurereport/web-commons";
import { type Signal, effect, signal } from "@preact/signals";
import type { ReportOptions } from "types";

import type { StoreSignalState } from "@/stores/types";

export const environmentsStore = signal<StoreSignalState<EnvironmentIdentity[]> & { data: EnvironmentIdentity[] }>({
  loading: false,
  error: undefined,
  data: [],
});

type GroupState = StoreSignalState<TestEnvGroupData> & { revision?: number };

const groups = new Map<string, Signal<GroupState>>();
const emptyGroup = signal<GroupState>({ loading: false });

export const testEnvGroupStore = (id?: string | null) => {
  if (!id) {
    return emptyGroup;
  }

  let group = groups.get(id);
  if (!group) {
    group = signal<GroupState>({ loading: true });
    groups.set(id, group);
  }
  return group;
};

export const collapsedEnvironments = signal<string[]>(
  loadFromLocalStorage<string[]>(getReportStorageKey("collapsedEnvironments"), []),
);

export const currentEnvironment = signal<string>(
  loadFromLocalStorage<string>(getReportStorageKey("currentEnvironment"), ""),
);

export const setCurrentEnvironment = (env: string) => {
  currentEnvironment.value = env;
};

export const environmentNameById = (environmentId: string) =>
  resolveEnvironmentNameById(environmentsStore.value.data, environmentId);

export const testEnvGroupId = (testResult?: Pick<TestResult, "testCaseHash" | "parametersHash">) => {
  if (!testResult || getReportOptions<ReportOptions>()?.hasEnvGroups === false) {
    return undefined;
  }

  return calculateRetryHash({
    testCaseHash: testResult.testCaseHash,
    parametersHash: testResult.parametersHash,
  });
};

export const fetchEnvironments = async () => {
  environmentsStore.value = {
    ...environmentsStore.peek(),
    loading: true,
    error: undefined,
  };

  try {
    const raw = await fetchReportJsonData<unknown>("widgets/environments.json", { bustCache: true });
    const res = normalizeEnvironmentsWidget(raw);

    environmentsStore.value = {
      data: res,
      error: undefined,
      loading: false,
    };

    currentEnvironment.value = migrateStoredEnvironmentSelection(currentEnvironment.value, res);
  } catch (e) {
    environmentsStore.value = {
      ...environmentsStore.peek(),
      error: errorMessageFromUnknown(e),
      loading: false,
    };
  }
};

let groupRevision = 0;

// Groups also depend on results that can arrive in other environments.
export const invalidateTestEnvGroups = () => {
  groupRevision++;
};

export const fetchTestEnvGroup = async (id: string) => {
  const group = testEnvGroupStore(id);
  const previous = group.peek();
  const revision = groupRevision;
  if (previous.revision === revision) {
    return;
  }

  // Keep expanded rows mounted while refreshing a group we already displayed.
  group.value = { revision, data: previous.data, loading: !previous.data };

  try {
    const data = await fetchReportJsonData<TestEnvGroupData>(`data/test-env-groups/${id}.json`);

    if (revision === groupRevision) {
      group.value = { revision, data, loading: false };
    }
  } catch (e) {
    if (revision === groupRevision) {
      group.value = { error: errorMessageFromUnknown(e), loading: false };
    }
  }
};

effect(() => {
  writeLocalStorage(getReportStorageKey("currentEnvironment"), JSON.stringify(currentEnvironment.value));
});

effect(() => {
  writeLocalStorage(getReportStorageKey("collapsedEnvironments"), JSON.stringify([...collapsedEnvironments.value]));
});
