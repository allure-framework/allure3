import { ReportFetchError, errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { computed, signal } from "@preact/signals";

import { type ReportTestResult } from "../../types";
import { getFinalTestResultId } from "../utils/attempts";
import { currentEnvironment } from "./env";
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

/** The open result as the tree and the navigation know it: for an earlier attempt it's the final one. */
export const currentFinalTrId = computed(() => {
  const testResultId = currentTrId.value;

  return testResultId && (getFinalTestResultId(testResultStore.value.data?.[testResultId]) ?? testResultId);
});

export const testResultNavStore = signal<StoreSignalState<TrNavStoreState>>({
  loading: true,
  error: undefined,
  data: undefined,
});

let latestNavRequest: { env: string; controller: AbortController; data: Promise<TrNavStoreState> } | undefined;

// A previous request must not keep the live server waiting after the user leaves its scope.
export const cancelTestResultNav = () => latestNavRequest?.controller.abort();

export const fetchTestResultNav = async (env = "") => {
  cancelTestResultNav();
  if (latestNavRequest?.env !== env) {
    testResultNavStore.value = { loading: true };
  }

  const path = env ? `widgets/${env}/nav.json` : "widgets/nav.json";
  const controller = new AbortController();
  const request = {
    env,
    controller,
    data: fetchReportJsonData<TrNavStoreState>(path, { bustCache: true, signal: controller.signal }),
  };
  latestNavRequest = request;

  let next: StoreSignalState<TrNavStoreState>;
  try {
    next = { data: await request.data, loading: false };
  } catch (err) {
    next = { ...testResultNavStore.peek(), error: errorMessageFromUnknown(err), loading: false };
  }

  if (request === latestNavRequest) {
    testResultNavStore.value = controller.signal.aborted ? { ...testResultNavStore.peek(), loading: false } : next;
  }
};

export const refreshTestResultNav = async (environments: Promise<void>) => {
  // The report-wide path is known before the list resolves. A stored selection may be migrated.
  const initialEnv = currentEnvironment.peek();
  const early = initialEnv ? undefined : fetchTestResultNav();
  const initialRequest = latestNavRequest;

  await environments;
  if (!currentTrId.peek()) {
    return;
  }

  const env = currentEnvironment.peek();
  const selection = latestNavRequest;

  if (initialEnv === env && initialRequest === selection) {
    return early ?? fetchTestResultNav(env);
  }

  // The selection effect owns any changes, including switching away and back to All.
  if (selection?.env !== env) {
    return;
  }

  try {
    await selection.data;
  } catch {
    if (!selection.controller.signal.aborted && currentEnvironment.peek() === env) {
      await fetchTestResultNav(env);
    }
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
