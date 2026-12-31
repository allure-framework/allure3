import { ReportFetchError, errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "./types";

export const createCategoryWidget = <T>(filename: string, emptyData: T) => {
  const store = signal<StoreSignalState<T>>({ loading: true });
  const reportData = signal<T>();
  let reportRequest: Promise<StoreSignalState<T>> | undefined;
  let selectedEnv: string | undefined;
  let requestId = 0;

  const read = async (env: string): Promise<StoreSignalState<T>> => {
    try {
      const path = env ? `widgets/${env}/${filename}` : `widgets/${filename}`;
      const data = await fetchReportJsonData<T>(path);

      return { data, loading: false };
    } catch (error) {
      if (error instanceof ReportFetchError && error.response.status === 404) {
        return { data: emptyData, loading: false };
      }

      return { error: errorMessageFromUnknown(error), loading: false };
    }
  };

  const fetchData = async (env = "", options?: { force?: boolean }) => {
    if (!options?.force && env === selectedEnv && store.peek().data && reportData.peek()) {
      return;
    }

    const currentRequest = ++requestId;

    selectedEnv = env;
    store.value = { loading: true };

    // The full widget determines tab visibility even when a report opens in a saved environment.
    if (!reportRequest || options?.force) {
      reportRequest = read("");
    }

    const [report, scoped] = await Promise.all([reportRequest, env ? read(env) : undefined]);

    if (currentRequest !== requestId) {
      return;
    }

    if (report.error) {
      reportRequest = undefined;
    }

    reportData.value = report.data;
    store.value = scoped ?? report;
  };

  return { store, reportData, fetchData };
};
