import type { PieChartValues } from "@allurereport/charts-api";
import type { ChartsResponse, UIChartsDataWithEnvs } from "@allurereport/web-commons";
import { errorMessageFromUnknown, createChartsWithEnvs, fetchReportJsonData } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "@/stores/types";

export const pieChartStore = signal<StoreSignalState<PieChartValues>>({
  loading: true,
  error: undefined,
  data: undefined,
});

let latestPieChartRequest = 0;

export const fetchPieChartData = async (env: string) => {
  const requestId = ++latestPieChartRequest;

  pieChartStore.value = {
    ...pieChartStore.peek(),
    loading: true,
    error: undefined,
  };

  let next: StoreSignalState<PieChartValues>;

  try {
    const res = await fetchReportJsonData<PieChartValues>(
      env ? `widgets/${env}/pie_chart.json` : "widgets/pie_chart.json",
      {
        bustCache: true,
      },
    );

    next = { data: res, loading: false };
  } catch (err) {
    next = { error: errorMessageFromUnknown(err), loading: false };
  }

  if (requestId === latestPieChartRequest) {
    pieChartStore.value = next;
  }
};

export const chartsStore = signal<StoreSignalState<UIChartsDataWithEnvs>>({
  loading: true,
  error: undefined,
  data: undefined,
});

export const fetchChartsData = async () => {
  chartsStore.value = {
    ...chartsStore.peek(),
    loading: true,
    error: undefined,
  };

  try {
    const res = await fetchReportJsonData<ChartsResponse>("widgets/charts.json", { bustCache: true });

    chartsStore.value = {
      data: createChartsWithEnvs(res),
      error: undefined,
      loading: false,
    };
  } catch (err) {
    chartsStore.value = {
      data: undefined,
      error: errorMessageFromUnknown(err),
      loading: false,
    };
  }
};
