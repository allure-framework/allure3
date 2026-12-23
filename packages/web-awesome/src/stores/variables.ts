import { errorMessageFromUnknown, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "@/stores/types";

export type Variables = Record<string, any>;

export const variables = signal<StoreSignalState<Record<string, Variables>>>({
  loading: false,
  error: undefined,
  data: undefined,
});

let latestRequest = 0;

export const fetchVariables = async (env: string = "default") => {
  const requestId = ++latestRequest;

  variables.value = {
    ...variables.peek(),
    loading: true,
    error: undefined,
  };

  let next: StoreSignalState<Record<string, Variables>>;

  try {
    const res = await fetchReportJsonData<Variables>(env ? `widgets/${env}/variables.json` : "widgets/variables.json", {
      bustCache: true,
    });

    next = {
      data: {
        ...variables.peek().data,
        [env]: res,
      },
      error: undefined,
      loading: false,
    };
  } catch (e) {
    next = {
      ...variables.peek(),
      error: errorMessageFromUnknown(e),
      loading: false,
    };
  }

  if (requestId === latestRequest) {
    variables.value = next;
  }
};
