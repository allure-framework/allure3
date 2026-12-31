import type { TimelineItem } from "@allurereport/core-api";
import { fetchReportJsonData, errorMessageFromUnknown } from "@allurereport/web-commons";
import { signal } from "@preact/signals";

import type { StoreSignalState } from "@/stores/types";

export type TimelineTr = TimelineItem;

export const timelineStore = signal<StoreSignalState<TimelineTr[]>>({
  loading: true,
  error: undefined,
  data: undefined,
});

export const fetchTimelineData = async () => {
  timelineStore.value = {
    ...timelineStore.peek(),
    loading: true,
    error: undefined,
  };

  try {
    const res = await fetchReportJsonData<TimelineTr[]>("widgets/timeline.json", { bustCache: true });

    timelineStore.value = {
      data: res,
      error: undefined,
      loading: false,
    };
  } catch (err) {
    timelineStore.value = {
      data: undefined,
      error: errorMessageFromUnknown(err),
      loading: false,
    };
  }
};
