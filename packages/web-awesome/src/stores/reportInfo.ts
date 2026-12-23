import { ReportFetchError, fetchReportJsonData, getReportOptions } from "@allurereport/web-commons";
import { signal } from "@preact/signals";
import type { ReportOptions } from "types";

type ReportInfo = Pick<
  ReportOptions,
  "reportUuid" | "createdAt" | "sections" | "runSummary" | "runSummaryByEnv" | "executor" | "git" | "ci"
>;

const liveReportInfo = signal<ReportInfo>();

export const getReportInfo = (): Readonly<ReportInfo> => liveReportInfo.value ?? getReportOptions<ReportOptions>();

export const fetchLiveReportInfo = async (reportUuid: string) => {
  try {
    const info = await fetchReportJsonData<ReportInfo>("widgets/live.json", { bustCache: true });

    if (info.reportUuid === reportUuid) {
      liveReportInfo.value = info;
      return info;
    }
  } catch (error) {
    if (!(error instanceof ReportFetchError && error.response.status === 404)) {
      // eslint-disable-next-line no-console
      console.error("Failed to fetch live report information:", error);
    }

    // Known sections can still load their own data when live.json is unavailable.
    return getReportInfo();
  }
};
