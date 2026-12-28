import type { BarCustomLayerProps, BarDatum, BarSvgProps, ComputedBarDatum } from "@nivo/bar";
import { useMotionConfig } from "@nivo/core";
import { animated, useSpring } from "@react-spring/web";
import toNumber from "lodash/toNumber.js";
import { createContext, createElement } from "preact";
import { createPortal } from "preact/compat";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo } from "preact/hooks";

import { useTooltip } from "@/components/Charts/hooks/useTooltip";

import type { LegendItemValue } from "../Legend/LegendItem/types.js";
import { useBarChartState } from "./context.js";

import styles from "./styles.scss";

export interface BarChartTooltipProps<T extends BarDatum> {
  value: T;
}

const BORDER_RADIUS = 4;
const BORDER_WIDTH = 1;

const BAR_SIZE_WIDTH = {
  s: 16,
  m: 24,
  l: 32,
};

export const getBarSize = (size: number, barSize: "s" | "m" | "l") => {
  return Math.min(size, BAR_SIZE_WIDTH[barSize]);
};

export const getRadius = (size: number) => {
  if (size <= BORDER_RADIUS) {
    return 0;
  }

  if (size <= BAR_SIZE_WIDTH.s / 3) {
    return 1;
  }

  if (size <= BAR_SIZE_WIDTH.s / 2) {
    return 1.5;
  }

  if (size < BAR_SIZE_WIDTH.s) {
    return 2;
  }

  if (size >= BAR_SIZE_WIDTH.s && size < BAR_SIZE_WIDTH.m) {
    return 4;
  }

  if (size >= BAR_SIZE_WIDTH.m) {
    return 6;
  }

  return 0;
};

// A keyboard-focused comparison and a pointer over a different chart share one visible tooltip.
let dismissActiveBarTooltip: (() => void) | undefined;
let focusedBarTooltip: { target: Element; dismiss: () => void; restore: () => void } | undefined;

const activateBarTooltip = (dismiss: () => void) => {
  if (dismissActiveBarTooltip !== dismiss) {
    dismissActiveBarTooltip?.();
    dismissActiveBarTooltip = dismiss;
  }
};

export const BarChartItemHoverLayer = <T extends BarDatum>(
  props: Omit<BarCustomLayerProps<T>, "tooltip"> & {
    tooltip: (props: BarChartTooltipProps<T>) => any;
    indexBy: Extract<keyof T, string>;
    hasValueFn?: (data: T) => boolean;
    inspectionLabel?: (data: T) => string;
    layout?: "vertical" | "horizontal";
    onBarClick?: (value: { data: T }) => void;
  },
): any => {
  const {
    isInteractive,
    isFocusable,
    innerHeight,
    innerWidth,
    tooltip,
    indexBy,
    layout = "vertical",
    onBarClick,
    inspectionLabel,
    bars: allBars,
    hasValueFn = (item: T) =>
      Object.entries(item)
        .filter(([key]) => key !== props.indexBy)
        .reduce((acc, [, val]) => acc + toNumber(val ?? 0), 0) > 0,
  } = props;
  const tooltipId = useId();
  const isInverted = layout === "horizontal";
  const { handleShowTooltip, isVisible, handleHideTooltip, tooltipRef, data } = useTooltip<T>(
    isInverted ? "bottom" : "left",
  );
  const [, setHoverState] = useBarChartState();
  const dismiss = useCallback(() => {
    handleHideTooltip();
    setHoverState(undefined);
  }, [handleHideTooltip, setHoverState]);
  const show = (target: Element, value: T) => {
    activateBarTooltip(dismiss);
    void handleShowTooltip(target, value);
  };
  // Escape can arrive as soon as focus reveals the tooltip, before a passive effect runs.
  useLayoutEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissActiveBarTooltip === dismiss) {
        focusedBarTooltip = undefined;
        dismiss();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [dismiss, isVisible]);
  useEffect(
    () => () => {
      if (dismissActiveBarTooltip === dismiss) dismissActiveBarTooltip = undefined;
      if (focusedBarTooltip?.dismiss === dismiss) focusedBarTooltip = undefined;
    },
    [dismiss],
  );
  const restoreFocusedRun = () => {
    if (focusedBarTooltip?.target === document.activeElement) focusedBarTooltip.restore();
  };
  const { animate, config: motionConfig } = useMotionConfig();

  const { opacity: tooltipOpacity } = useSpring({
    opacity: isVisible ? 1 : 0,
    config: { ...motionConfig, duration: 75 },
    immediate: !animate,
  });

  if (!isInteractive) {
    return null;
  }

  const barsCount = Math.max(...allBars.map((bar) => bar.data.index + 1));

  const bars = allBars.slice(0, barsCount);

  if (bars.length <= 0) {
    return null;
  }

  const [firstBar, secondBar] = bars;

  if (!firstBar) {
    return null;
  }

  const width = secondBar?.x ? secondBar.x - firstBar.x : firstBar.width;
  const diff = width - firstBar.width;
  const height = secondBar?.y ? firstBar.y - secondBar.y : firstBar.height;
  const heightDiff = height - firstBar.height;

  return (
    <animated.g data-testid="hover-layer" onMouseLeave={restoreFocusedRun}>
      {bars.map((bar, index) => {
        const x = bar.x - diff / 2;
        const y = bar.y - heightDiff / 2;

        const hasValue = hasValueFn(bar.data.data);

        if (!hasValue) {
          return null;
        }

        return (
          <BarChartItemHoverArea
            key={index}
            x={isInverted ? 0 : x}
            y={isInverted ? y : 0}
            width={isInverted ? innerWidth : width}
            height={isInverted ? height : innerHeight}
            value={bar.data.data}
            indexBy={indexBy}
            isInteractive={isInteractive}
            isFocusable={isFocusable || !!inspectionLabel}
            tooltipLabel={inspectionLabel?.(bar.data.data)}
            describedBy={isVisible && data === bar.data.data ? tooltipId : undefined}
            onInspectionFocus={
              inspectionLabel
                ? (target) => {
                    if (target) {
                      focusedBarTooltip = {
                        target,
                        dismiss,
                        restore: () => {
                          setHoverState(String(bar.data.data[indexBy]));
                          show(target, bar.data.data);
                        },
                      };
                    } else if (focusedBarTooltip?.dismiss === dismiss) {
                      focusedBarTooltip = undefined;
                    }
                  }
                : undefined
            }
            onTooltipShow={show}
            onTooltipHide={handleHideTooltip}
            onClick={onBarClick}
          />
        );
      })}
      {createPortal(
        <animated.div
          ref={tooltipRef}
          className={styles.tooltipPositioner}
          id={inspectionLabel && isVisible ? tooltipId : undefined}
          role={inspectionLabel && isVisible ? "tooltip" : undefined}
          style={{ display: tooltipOpacity ? "block" : "none", opacity: tooltipOpacity }}
        >
          {isVisible && data && createElement(tooltip, { value: data })}
        </animated.div>,
        document.body,
      )}
    </animated.g>
  );
};

const BarChartItemHoverArea = <T extends BarDatum>({
  x,
  y,
  width,
  height,
  value,
  isInteractive = true,
  isFocusable = true,
  tooltipLabel,
  describedBy,
  onInspectionFocus,
  indexBy,
  onTooltipShow,
  onTooltipHide,
  onClick,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  value: T;
  isInteractive?: boolean;
  isFocusable?: boolean;
  tooltipLabel?: string;
  describedBy?: string;
  onInspectionFocus?: (target: Element | null) => void;
  indexBy: Extract<keyof T, string>;
  onTooltipShow: (target: Element, data: T) => void;
  onTooltipHide: (target?: Element) => void;
  onClick?: (value: { data: T }) => void;
}) => {
  const [hoverState, setHoverState] = useBarChartState();
  const { animate, config: motionConfig } = useMotionConfig();

  const indexByValue = value[indexBy];
  const isHovered = hoverState === String(indexByValue);

  const { fill: animatedFill } = useSpring({
    from: { fill: "#ffffff00" },
    to: { fill: "var(--color-control-bg-ghost-hover)" },
    config: { ...motionConfig, duration: 150 },
    reverse: !isHovered,
    immediate: !animate,
  });

  const handleTooltip = useCallback(
    (event: MouseEvent) => {
      onTooltipShow(event.target as Element, value);
    },
    [onTooltipShow, value],
  );

  const handleMouseEnter = useCallback(
    (event: MouseEvent) => {
      onTooltipShow(event.target as Element, value);
      setHoverState(String(indexByValue));
    },
    [onTooltipShow, value, setHoverState, indexByValue],
  );

  const handleMouseLeave = useCallback(
    (event: MouseEvent) => {
      const target = event.currentTarget as Element;
      if (tooltipLabel && target === document.activeElement) {
        return;
      }

      onTooltipHide(target);
      setHoverState(undefined);
    },
    [onTooltipHide, setHoverState, tooltipLabel],
  );

  const handleFocus = useCallback(
    (event: FocusEvent) => {
      const target = event.currentTarget as Element;
      onInspectionFocus?.(target);
      onTooltipShow(target, value);
      setHoverState(String(indexByValue));
    },
    [onInspectionFocus, onTooltipShow, value, setHoverState, indexByValue],
  );

  const handleBlur = useCallback(
    (event: FocusEvent) => {
      onInspectionFocus?.(null);
      onTooltipHide(event.currentTarget as Element);
      setHoverState(undefined);
    },
    [onInspectionFocus, onTooltipHide, setHoverState],
  );

  const handleClick = useCallback(
    (event: MouseEvent) => {
      if (tooltipLabel) {
        const target = event.currentTarget as SVGElement;
        target.focus();
        onInspectionFocus?.(target);
        onTooltipShow(target, value);
        setHoverState(String(indexByValue));
      }
      onClick?.({ data: value });
    },
    [indexByValue, onClick, onInspectionFocus, onTooltipShow, setHoverState, tooltipLabel, value],
  );

  return (
    <animated.rect
      x={x}
      y={y}
      data-testid="hover-rect"
      width={width}
      height={height}
      fill={animatedFill}
      style={onClick ? { cursor: "pointer" } : undefined}
      onMouseMove={isInteractive && !tooltipLabel ? handleTooltip : undefined}
      onMouseEnter={isInteractive ? handleMouseEnter : undefined}
      onMouseLeave={isInteractive ? handleMouseLeave : undefined}
      tabindex={isInteractive && tooltipLabel ? 0 : undefined}
      aria-label={tooltipLabel}
      aria-describedby={tooltipLabel ? describedBy : undefined}
      onClick={isInteractive && (onClick || tooltipLabel) ? handleClick : undefined}
      onFocus={isInteractive && isFocusable ? handleFocus : undefined}
      onBlur={isInteractive && isFocusable ? handleBlur : undefined}
    />
  );
};

type BarGroup<T extends BarDatum> = {
  id: string;
  bars: ComputedBarDatum<T>[];
  x: number;
  y: number;
  width: number;
  height: number;
};

const splitBarsIntoGroups = <T extends BarDatum>(props: {
  bars: readonly ComputedBarDatum<T>[];
  indexBy: Extract<keyof T, string>;
  layout: "vertical" | "horizontal";
  groupMode: "grouped" | "stacked";
}) => {
  const { bars, indexBy, layout, groupMode } = props;
  const groups = new Map<string, BarGroup<T>>();

  for (const bar of bars) {
    const groupId = bar.data.data[indexBy] as string;

    if (!groups.has(groupId)) {
      groups.set(groupId, {
        id: groupId,
        bars: [],
        x: Infinity,
        y: Infinity,
        width: 0,
        height: 0,
      });
    }

    const group = groups.get(groupId)!;

    group.bars.push(bar);

    group.x = Math.min(group.x, bar.x);
    group.y = Math.min(group.y, bar.y);

    let groupWidth = group.width + bar.width;
    let groupHeight = group.height + bar.height;

    if (layout === "vertical") {
      groupWidth = Math.max(group.width, bar.width);

      if (groupMode === "grouped") {
        groupHeight = Math.max(group.height, bar.height);
      }
    }

    if (layout === "horizontal") {
      groupHeight = Math.max(group.height, bar.height);

      if (groupMode === "grouped") {
        groupWidth = Math.max(group.width, bar.width);
      }
    }

    group.width = groupWidth;
    group.height = groupHeight;
  }

  return Array.from(groups.values());
};

const BarGroupsContext = createContext<{
  barSize: "s" | "m" | "l";
  layout: "vertical" | "horizontal";
  groupMode: "grouped" | "stacked";
} | null>(null);

const useBarGroupsContext = () => {
  const context = useContext(BarGroupsContext);

  if (!context) {
    throw new Error("useBarContext must be used within a BarContext");
  }

  return context;
};

export const BarChartBars = <T extends BarDatum>(
  props: BarCustomLayerProps<T> &
    Pick<BarSvgProps<T>, "layout" | "groupMode"> & {
      legend: LegendItemValue<T>[];
      indexBy: Extract<keyof T, string>;
      barSize: "s" | "m" | "l";
    },
) => {
  const { bars, indexBy, layout = "vertical", barSize, groupMode = "stacked" } = props;

  const groups = useMemo(
    () => splitBarsIntoGroups<T>({ bars, indexBy, layout, groupMode }),
    [bars, indexBy, layout, groupMode],
  );
  const offsetY = Math.min(...groups.map((group) => group.y));
  const offsetX = Math.min(...groups.map((group) => group.x));

  return (
    <BarGroupsContext.Provider value={{ barSize, layout, groupMode }}>
      <animated.g data-testid="bars" pointerEvents="none">
        {groups.map((group) => (
          <Group key={group.id} group={group} offsetY={offsetY} offsetX={offsetX} />
        ))}
      </animated.g>
    </BarGroupsContext.Provider>
  );
};

const Group = <T extends BarDatum>(props: { group: BarGroup<T>; offsetY: number; offsetX: number }) => {
  const { group } = props;
  const { barSize, layout } = useBarGroupsContext();
  const { animate, config: motionConfig } = useMotionConfig();
  const id = useId();
  const useHeightAsSizeGuide = layout === "horizontal";

  const groupSizeBasedOnHeight = getBarSize(group.height, barSize);
  const groupSizeBasedOnWidth = getBarSize(group.width, barSize);

  const widthDiff = group.width - groupSizeBasedOnWidth;
  const heightDiff = group.height - groupSizeBasedOnHeight;

  // When layout is horizontal, the X coordinate is the same as the group X coordinate.
  const groupX = useHeightAsSizeGuide ? group.x : group.x + widthDiff / 2;
  // When layout is vertical, the Y coordinate is the same as the group Y coordinate.
  const groupY = useHeightAsSizeGuide ? group.y + heightDiff / 2 : group.y;
  const groupWidth = useHeightAsSizeGuide ? group.width : groupSizeBasedOnWidth;
  const groupHeight = useHeightAsSizeGuide ? groupSizeBasedOnHeight : group.height;
  const borderRadius = getRadius(useHeightAsSizeGuide ? groupSizeBasedOnHeight : groupSizeBasedOnWidth);

  const { transform } = useSpring({
    transform: `translate(${groupX}, ${groupY})`,
    config: motionConfig,
    immediate: !animate,
  });

  const bars = useMemo(() => {
    // Do not render empty bars
    const filteredBars = group.bars.filter((bar) => bar.width > 0 && bar.height > 0);

    // When layout is horizontal, sort bars by X coordinate
    if (layout === "horizontal") {
      return filteredBars.sort((a, b) => a.x - b.x);
    }

    // When layout is vertical, sort bars by Y coordinate
    return filteredBars.sort((a, b) => a.y - b.y);
  }, [group.bars, layout]);

  const noClip = layout === "horizontal" ? groupWidth < borderRadius * 2 : groupHeight < borderRadius * 2;

  return (
    <animated.g
      clipPath={noClip ? undefined : `url(#clip-${id})`}
      transform={transform}
      data-testid="group"
      data-id={group.id}
    >
      {!noClip && (
        <defs>
          <clipPath id={`clip-${id}`}>
            <animated.rect x={0} y={0} width={groupWidth} height={groupHeight} rx={borderRadius} ry={borderRadius} />
          </clipPath>
        </defs>
      )}
      {bars.map((bar, index) => (
        <Bar
          id={bar.data.id}
          key={bar.data.id}
          x={useHeightAsSizeGuide ? bar.x - groupX : 0}
          y={useHeightAsSizeGuide ? 0 : bar.y - groupY}
          width={useHeightAsSizeGuide ? bar.width : groupWidth}
          height={useHeightAsSizeGuide ? groupHeight : bar.height}
          fill={bar.color}
          isFirst={index === 0}
          isLast={index === bars.length - 1}
        />
      ))}
    </animated.g>
  );
};

const Bar = (props: {
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  isFirst: boolean;
  isLast: boolean;
  id: string | number;
}) => {
  const { isFirst, isLast, id, ...styleProps } = props;
  const { layout } = useBarGroupsContext();
  const { animate, config: motionConfig } = useMotionConfig();
  const size = layout === "horizontal" ? styleProps.width : styleProps.height;
  const borderWidth = BORDER_WIDTH;

  const hasGapStart = !isFirst && size > borderWidth * 2;
  const hasGapEnd = !isLast && size > borderWidth * 2;

  let width = styleProps.width;
  let height = styleProps.height;
  let x = styleProps.x;
  let y = styleProps.y;

  if (layout === "horizontal") {
    if (hasGapStart && hasGapEnd) {
      x += borderWidth / 2;
      width -= borderWidth / 2;
    }

    if (hasGapEnd) {
      width -= borderWidth / 2;
    }
  }

  if (layout === "vertical") {
    if (hasGapStart) {
      y += borderWidth / 2;
      height -= borderWidth / 2;
    }
    if (hasGapEnd) {
      height -= borderWidth / 2;
    }
  }

  const animatedProps = useSpring({
    x,
    y,
    width,
    height,
    config: motionConfig,
    immediate: !animate,
  });
  return <animated.rect {...animatedProps} fill={styleProps.fill} data-testid="bar" data-id={id} />;
};
