import type { ResolutionCategory, TestStatus, TestStatusTransition } from "@allurereport/core-api";
import clsx from "clsx";
import type { FunctionComponent } from "preact";

import { TreeItemIcon } from "@/components/Tree/TreeItemIcon";
import { TreeItemInfo } from "@/components/Tree/TreeItemInfo";
import { Code, Text } from "@/components/Typography";

import styles from "./styles.scss";

interface TreeItemProps {
  name: string;
  status?: TestStatus;
  duration?: number;
  retriesCount?: number;
  retriesStatusChange?: boolean;
  flaky?: boolean;
  resolution?: ResolutionCategory;
  transition?: TestStatusTransition;
  transitionTooltip?: string;
  id: string;
  /** Unique id for keyboard focus highlighting; defaults to `id`. */
  focusNodeId?: string;
  groupOrder: number;
  marked?: boolean;
  focused?: boolean;
  navigateTo: (id: string) => void;
  tooltips?: Partial<Record<string, string>>;
  /** Formats the duration tooltip on demand, only while the tooltip is visible. */
  getDurationTooltip?: () => string | undefined;
  parameters?: string[];
}

export const TreeItem: FunctionComponent<TreeItemProps> = ({
  name,
  groupOrder,
  status,
  duration,
  retriesCount,
  retriesStatusChange,
  flaky,
  resolution,
  transition,
  transitionTooltip,
  id,
  focusNodeId,
  marked,
  focused,
  navigateTo,
  tooltips,
  getDurationTooltip,
  parameters,
  ...rest
}) => {
  const treeNodeId = focusNodeId ?? id;
  const handleClick = () => navigateTo(id);
  const parameterText = parameters?.join(",");

  return (
    <button
      {...rest}
      type="button"
      className={clsx(
        styles["tree-item"],
        marked ? styles["tree-item-marked"] : "",
        focused ? styles["tree-item-focused"] : "",
      )}
      onClick={handleClick}
      id={id}
      data-tree-node-id={treeNodeId}
      aria-current={focused ? "true" : undefined}
    >
      <TreeItemIcon status={status} />
      <Code data-testid="tree-leaf-order" size={"s"} className={styles.order}>
        {groupOrder}
      </Code>
      <div className={styles["item-text"]}>
        <Text data-testid="tree-leaf-title" className={styles["item-title"]}>
          {name}
        </Text>
        {parameterText && (
          <Text data-testid="tree-leaf-parameters" className={styles["item-parameters"]} title={parameterText}>
            {parameterText}
          </Text>
        )}
      </div>
      <TreeItemInfo
        data-testid="tree-leaf-info"
        duration={duration}
        flaky={flaky}
        resolution={resolution}
        retriesCount={retriesCount}
        retriesStatusChange={retriesStatusChange}
        transition={transition}
        transitionTooltip={transitionTooltip}
        tooltips={tooltips}
        getDurationTooltip={getDurationTooltip}
      />
    </button>
  );
};
