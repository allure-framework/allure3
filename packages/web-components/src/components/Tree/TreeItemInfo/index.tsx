import { type ResolutionCategory, type TestStatusTransition, formatDuration } from "@allurereport/core-api";
import type { FunctionComponent } from "preact";

import { SvgIcon, allureIcons } from "@/components/SvgIcon";
import { Tooltip, TooltipWrapper } from "@/components/Tooltip";
import { Text } from "@/components/Typography";

import { TreeItemRetries } from "../TreeItemRetries";
import { transitionToIcon } from "./utils";

import styles from "./styles.scss";

export interface TreeItemInfoProps {
  duration?: number;
  retriesCount?: number;
  retriesStatusChange?: boolean;
  flaky?: boolean;
  resolution?: ResolutionCategory;
  transition?: TestStatusTransition;
  transitionTooltip?: string;
  tooltips?: Partial<Record<string, string>>;
  /** Formats the duration tooltip on demand, only while the tooltip is visible. */
  getDurationTooltip?: () => string | undefined;
  /** Render no duration instead of the "unknown" text when the duration is missing */
  hideUnknownDuration?: boolean;
}

const resolutionToIcon: Record<ResolutionCategory, string> = {
  issue: allureIcons.lineDevBug2,
  muted: allureIcons.lineGeneralEye,
  accepted: allureIcons.lineGeneralCheckCircle,
};

/**
 * Rendered by the tooltip only while it is visible, so the timestamps are formatted on hover rather
 * than for every leaf while the tree is built.
 */
const LazyTextTooltip: FunctionComponent<{
  "getText": () => string | undefined;
  "data-testid"?: string;
}> = ({ getText, "data-testid": dataTestId }) => {
  const text = getText();

  return text ? <Tooltip data-testid={dataTestId}>{text}</Tooltip> : null;
};

export const TreeItemInfo: FunctionComponent<TreeItemInfoProps> = ({
  duration,
  retriesCount,
  retriesStatusChange,
  flaky,
  resolution,
  transition,
  tooltips,
  getDurationTooltip,
  hideUnknownDuration = false,
}) => {
  const formattedDuration = typeof duration !== "number" && hideUnknownDuration ? undefined : formatDuration(duration);
  // Rendered only when the report carries the timestamps the duration was calculated from.
  const durationText = (
    <Text data-testid="tree-leaf-duration" type="ui" size={"m"} className={styles["item-info-time"]}>
      {formattedDuration}
    </Text>
  );

  return (
    <div className={styles["item-info"]}>
      {flaky && (
        <TooltipWrapper data-testid="tree-leaf-flaky-tooltip" tooltipText={tooltips?.flaky}>
          <SvgIcon data-testid="tree-leaf-flaky" id={allureIcons.lineIconBomb2} />
        </TooltipWrapper>
      )}
      {Boolean(retriesCount) && (
        <TooltipWrapper data-testid="tree-leaf-retries-tooltip" tooltipText={tooltips?.retries}>
          <TreeItemRetries retriesCount={retriesCount} />
        </TooltipWrapper>
      )}
      {retriesStatusChange && (
        <TooltipWrapper
          data-testid="tree-leaf-retries-status-change-tooltip"
          tooltipText={tooltips?.retriesStatusChange}
        >
          <SvgIcon data-testid="tree-leaf-retries-status-change" id={allureIcons.lineArrowsSwitchVertical1} />
        </TooltipWrapper>
      )}
      {resolution && (
        <TooltipWrapper data-testid="tree-leaf-resolution-tooltip" tooltipText={tooltips?.resolution}>
          <SvgIcon data-testid={`tree-leaf-resolution-${resolution}`} id={resolutionToIcon[resolution]} />
        </TooltipWrapper>
      )}
      {transition && (
        <TooltipWrapper data-testid="tree-leaf-transition-tooltip" tooltipText={tooltips?.transition}>
          <SvgIcon
            data-testid={`tree-leaf-transition-${transition}`}
            id={transitionToIcon(transition)}
            className={styles["item-info-transition"]}
          />
        </TooltipWrapper>
      )}
      {formattedDuration !== undefined &&
        (getDurationTooltip ? (
          <TooltipWrapper
            className={styles["item-info-time-wrapper"]}
            triggerClassName={styles["item-info-time-trigger"]}
            tooltipComponent={<LazyTextTooltip getText={getDurationTooltip} data-testid="tree-leaf-duration-tooltip" />}
          >
            {durationText}
          </TooltipWrapper>
        ) : (
          durationText
        ))}
    </div>
  );
};
