import * as reportData from "@allurereport/web-commons";
import { expect, it, vi } from "vite-plus/test";

import { fetchPieChartData, pieChartStore } from "../../src/stores/chart";

it.for(["success", "error"])(
  "ignores a late pie chart %s after switching environments",
  async (outcome, { onTestFinished }) => {
    const old = Promise.withResolvers<unknown>();
    const current = { percentage: 100, slices: [] };
    const fetchData = vi
      .spyOn(reportData, "fetchReportJsonData")
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(current);

    onTestFinished(() => fetchData.mockRestore());

    const pending = fetchPieChartData("chrome");

    await fetchPieChartData("firefox");
    if (outcome === "success") {
      old.resolve({ percentage: 50, slices: [] });
    } else {
      old.reject(new Error("old request failed"));
    }
    await pending;

    expect(pieChartStore.value).toEqual({ loading: false, error: undefined, data: current });
  },
);
