import { formatDuration } from "@allurereport/core-api";
import type { FunctionalComponent } from "preact";

import { Text } from "../Typography";
import type { FixtureLabels, FlatDataItem } from "./types";

import styles from "./styles.scss";

export const SegmentTooltip: FunctionalComponent<{
  segment: FlatDataItem;
  offsetTime: number;
  labels?: FixtureLabels;
}> = (props) => {
  const { segment, offsetTime } = props;

  if (!segment.id) {
    return null;
  }

  const { fixture } = segment.segment;
  const isGrouped = segment.labelGroup.length > 1;

  return (
    <div className={styles.tooltipContent}>
      {fixture && <div>{props.labels?.[fixture.type] ?? (fixture.type === "before" ? "Set up" : "Tear down")}</div>}
      {isGrouped ? (
        <div className={styles.labelGroup}>
          {segment.labelGroup.map((label, i) => (
            <Text type="ui" size="s" bold key={i}>
              {label}
            </Text>
          ))}
        </div>
      ) : (
        <Text type="ui" size="s" bold>
          {segment.label}
        </Text>
      )}

      {fixture && (
        <div>
          {fixture.owners
            .slice(0, 3)
            .map((owner) => owner.name)
            .join(", ")}
          {fixture.owners.length > 3 && ` +${fixture.owners.length - 3}`}
        </div>
      )}
      <div>
        {formatDuration(segment.timeRange[0].getTime() - offsetTime)}&nbsp;&mdash;&nbsp;
        {formatDuration(segment.timeRange[1].getTime() - offsetTime)}
      </div>
    </div>
  );
};
