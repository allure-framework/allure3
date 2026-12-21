import { ReportFetchError, errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import { type ReportTestResult } from "../../types";
import { currentTrId } from "./testResult";
import { type StoreSignalState } from "./types";

export type TrStoreState = Record<string, ReportTestResult>;

export type TrNavStoreState = string[];

export type TestResultLoadError = { message: string; status?: number };

export const testResultStore = signal<StoreSignalState<TrStoreState>>({
  loading: true,
  error: undefined,
  data: undefined,
});

export const testResultNavStore = signal<StoreSignalState<TrNavStoreState>>({
  loading: true,
  error: undefined,
  data: undefined,
});

let latestNavRequest = 0;

export const fetchTestResultNav = async (env?: string) => {
  const requestId = ++latestNavRequest;
  let next: StoreSignalState<TrNavStoreState>;

  try {
    const data = await fetchReportJsonData<string[]>(env ? `widgets/${env}/nav.json` : "widgets/nav.json", {
      bustCache: true,
    });

    next = { data, loading: false };
  } catch (err) {
    next = { ...testResultNavStore.peek(), error: errorMessageFromUnknown(err), loading: false };
  }

  if (requestId === latestNavRequest) {
    testResultNavStore.value = next;
  }
};

// The Environments tab loads different results in parallel.
const pendingResults = new Map<string, Promise<ReportTestResult>>();

export const fetchTestResult = async (testResultId: string, options?: { force?: boolean }) => {
  if (!testResultId) {
    return;
  }

  const state = testResultStore.peek();
  const cached = state.data?.[testResultId];
  const isCurrent = () => !currentTrId.peek() || currentTrId.peek() === testResultId;

  if (cached && !options?.force) {
    if (isCurrent() && (state.loading || state.error)) {
      testResultStore.value = { data: state.data, loading: false };
    }
    return;
  }

  if (!cached && isCurrent()) {
    testResultStore.value = { ...state, loading: true, error: undefined };
  }

  const request = fetchReportJsonData<ReportTestResult>(`data/test-results/${testResultId}.json`, {
    bustCache: true,
  });

  pendingResults.set(testResultId, request);

  let data: ReportTestResult | undefined;
  let error: TestResultLoadError | undefined;

  try {
    data = await request;
  } catch (err) {
    error = {
      message: errorMessageFromUnknown(err),
      status: err instanceof ReportFetchError ? err.response.status : undefined,
    };
  }

  if (pendingResults.get(testResultId) !== request) {
    return;
  }

  pendingResults.delete(testResultId);

  const previous = testResultStore.peek();
  const results = data ? { ...previous.data, [testResultId]: data } : previous.data;

  // Other environments may populate the cache, but only the open result owns the loader and error.
  if (isCurrent()) {
    testResultStore.value = { data: results, error: error?.message, loading: false };
  } else if (data) {
    testResultStore.value = { ...previous, data: results };
  }

  return error;
};
