import { type Statistic, createDictionary } from "@allurereport/core-api";
import { errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "@/stores/types";

export const reportStatsStore = signal<StoreSignalState<Statistic> & { data: Statistic }>({
  loading: true,
  error: undefined,
  data: {
    total: 0,
  },
});

export const statsByEnvStore = signal<
  StoreSignalState<Record<string, Statistic>> & { data: Record<string, Statistic> }
>({
  loading: true,
  error: undefined,
  data: createDictionary<Statistic>(),
});

export const fetchReportStats = async () => {
  reportStatsStore.value = {
    ...reportStatsStore.peek(),
    loading: true,
    error: undefined,
  };

  try {
    const res = await fetchReportJsonData<Statistic>("widgets/statistic.json", { bustCache: true });

    reportStatsStore.value = {
      data: res,
      error: undefined,
      loading: false,
    };
  } catch (err) {
    reportStatsStore.value = {
      data: { total: 0 },
      error: errorMessageFromUnknown(err),
      loading: false,
    };
  }
};

export const fetchEnvStats = async (envs: string[], options?: { force?: boolean }) => {
  const envsToFetch = options?.force ? envs : envs.filter((env) => !statsByEnvStore.peek().data?.[env]);

  // all envs have already been fetched
  if (envsToFetch.length === 0) {
    return;
  }

  statsByEnvStore.value = {
    ...statsByEnvStore.peek(),
    loading: true,
    error: undefined,
  };

  try {
    const data = await Promise.all(
      envsToFetch.map((env) => fetchReportJsonData<Statistic>(`widgets/${env}/statistic.json`, { bustCache: true })),
    );
    const byEnv = Object.assign(createDictionary<Statistic>(), statsByEnvStore.peek().data);

    envsToFetch.forEach((env, index) => {
      byEnv[env] = data[index];
    });

    statsByEnvStore.value = {
      data: byEnv,
      loading: false,
      error: undefined,
    };
  } catch (err) {
    statsByEnvStore.value = {
      ...statsByEnvStore.peek(),
      error: errorMessageFromUnknown(err),
      loading: false,
    };
  }
};
