import { ReportFetchError, errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { computed, signal } from "@preact/signals";
import type { ReportQualityGateResults } from "types";

import { currentEnvironment } from "./env";
import { type StoreSignalState } from "./types";

export const qualityGateStore = signal<StoreSignalState<ReportQualityGateResults>>({
  loading: true,
  error: undefined,
  data: undefined,
});

export const showQualityGateTab = computed(
  () =>
    Boolean(qualityGateStore.value.error) ||
    Object.values(qualityGateStore.value.data ?? {}).some((results) => results.length > 0),
);

export const currentQualityGateResults = computed(() => {
  const results = qualityGateStore.value.data ?? {};
  const env = currentEnvironment.value;

  if (!env) {
    return Object.values(results).flat();
  }

  return Object.hasOwn(results, env) ? results[env] : [];
});

export const fetchQualityGateResults = async () => {
  try {
    const data = await fetchReportJsonData<ReportQualityGateResults>("widgets/quality-gate.json");

    qualityGateStore.value = {
      data,
      error: undefined,
      loading: false,
    };
  } catch (err) {
    qualityGateStore.value =
      err instanceof ReportFetchError && err.response.status === 404
        ? { data: {}, loading: false }
        : { error: errorMessageFromUnknown(err), loading: false };
  }
};
