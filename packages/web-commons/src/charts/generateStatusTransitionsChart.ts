import {
  type AllureChartsStoreData,
  ChartType,
  DEFAULT_CHART_HISTORY_LIMIT,
  type StatusTransitionsChartData,
  type StatusTransitionsChartOptions,
} from "@allurereport/charts-api";
import {
  createHistoryTestResultLookup,
  type HistoryTestResult,
  type TestResult,
  type TestStatus,
} from "@allurereport/core-api";

import { limitHistoryDataPoints } from "./chart-utils.js";

const transitionByStatus: Partial<Record<TestStatus, "fixed" | "regressed" | "malfunctioned">> = {
  passed: "fixed",
  failed: "regressed",
  broken: "malfunctioned",
};

type DataItem = {
  id: string;
  timestamp: number;
  prevItemTimestamp: number;
  /**
   * A previously "failed" or "broken" test that is now "passed"
   */
  fixed: number;
  /**
   * A previously "passed" or "broken" test that is now "failed"
   */
  regressed: number;
  /**
   * A previously "passed" or "failed" test that is now "broken"
   */
  malfunctioned: number;
};

export const generateStatusTransitionsChart = (props: {
  options: StatusTransitionsChartOptions;
  storeData: AllureChartsStoreData;
}): StatusTransitionsChartData => {
  const { options, storeData } = props;
  const { limit = DEFAULT_CHART_HISTORY_LIMIT } = options;
  const { testResults } = storeData;
  const historyDataPoints = [...storeData.historyDataPoints].sort((a, b) => b.timestamp - a.timestamp);
  const lookupHistoryTestResult = createHistoryTestResultLookup(storeData.allTestResults ?? testResults);

  const limitedHdps = limitHistoryDataPoints(historyDataPoints, limit).reverse();

  const currentReportTimestamp = testResults.reduce((acc, testResult) => Math.max(acc, testResult.stop ?? 0), 0);

  if (limitedHdps.length === 0) {
    return {
      type: ChartType.StatusTransitions,
      title: options.title,
      data: [],
    };
  }

  const data: DataItem[] = [];

  [
    ...limitedHdps.slice(1),
    {
      testResults: testResults.reduce(
        (acc, testResult) => {
          acc[testResult.retryHash ?? testResult.id] = testResult;
          return acc;
        },
        {} as Record<string, TestResult>,
      ),
      uuid: "current",
      timestamp: currentReportTimestamp,
    },
  ].forEach(({ testResults: trs, uuid, timestamp }, index) => {
    const previousRunIndex = limitedHdps.length - 1 - index;

    const newDataItem: DataItem = {
      id: uuid,
      timestamp,
      prevItemTimestamp: historyDataPoints[previousRunIndex].timestamp,
      fixed: 0,
      regressed: 0,
      malfunctioned: 0,
    };

    data.push(newDataItem);

    const cTrs: (TestResult | HistoryTestResult)[] = Object.values(trs).filter((tr) => {
      const selected = lookupHistoryTestResult<TestResult | HistoryTestResult>({ testResults: trs }, tr);
      return !selected || selected === tr;
    });

    for (const cTr of cTrs) {
      if (cTr.transition) {
        if (cTr.transition !== "new") newDataItem[cTr.transition]++;
        continue;
      }

      const transition = transitionByStatus[cTr.status];
      if (!transition) continue;
      // The display limit does not truncate the history used to classify a legacy result.
      for (let i = previousRunIndex; i < historyDataPoints.length; i++) {
        const previous = lookupHistoryTestResult<TestResult | HistoryTestResult>(historyDataPoints[i], cTr);
        if (!previous || !transitionByStatus[previous.status]) continue;
        if (previous.status !== cTr.status) newDataItem[transition]++;
        break;
      }
    }
  });

  return {
    type: ChartType.StatusTransitions,
    title: options.title,
    data,
  };
};
