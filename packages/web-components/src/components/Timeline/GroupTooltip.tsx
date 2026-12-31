import { formatTimelineOffset } from "@allurereport/core-api";
import type { FunctionalComponent } from "preact";
import { useMemo } from "preact/hooks";

import type { FlatDataItem } from "./types";

import styles from "./styles.scss";

export const GroupTooltip: FunctionalComponent<{
  segments: FlatDataItem[];
  groupId: string;
  groupName: string;
  offsetTime: number;
}> = (props) => {
  const { segments, groupId, groupName, offsetTime } = props;

  const [start, stop] = useMemo(() => {
    let groupStart = Infinity;
    let groupStop = -Infinity;
    const groupSegments = segments.filter((d) => d.groupId === groupId);

    for (const segment of groupSegments) {
      groupStart = Math.min(groupStart, segment.timeRange[0]);
      groupStop = Math.max(groupStop, segment.timeRange[1]);
    }

    return [groupStart, groupStop] as const;
  }, [segments, groupId]);

  return (
    <div className={styles.tooltipContent}>
      <div>{groupName}</div>
      <div>
        {formatTimelineOffset(start - offsetTime)}&nbsp;&mdash;&nbsp;{formatTimelineOffset(stop - offsetTime)}
      </div>
    </div>
  );
};
