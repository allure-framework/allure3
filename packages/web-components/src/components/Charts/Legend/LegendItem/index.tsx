import clsx from "clsx";

import { Text } from "@/components/Typography";

import { LegendIndicator } from "../LegendIndicator";
import type { LegendItemProps } from "./types";

import styles from "./styles.scss";

export const isPresent = (value: number | string | undefined): value is number | string => {
  return (typeof value === "number" && !Number.isNaN(value)) || (typeof value === "string" && !!value);
};

export const formatNumber = (value: number | string | undefined, locale: string = "en-US") => {
  if (!isPresent(value)) {
    return "";
  }

  if (typeof value === "number") {
    return new Intl.NumberFormat(locale, {
      useGrouping: true,
    }).format(value);
  }

  return String(value);
};

export const TrendLineIndicator = ({
  color,
  lineStyle,
  width = 16,
}: {
  color: string;
  lineStyle?: "solid" | "dashed";
  width?: number;
}) => {
  const dashed = lineStyle === "dashed";

  return (
    <span className={styles.point} aria-hidden="true">
      <svg width={width} height="8" fill="none" xmlns="http://www.w3.org/2000/svg">
        <line
          x1="0"
          x2="100%"
          y1="4"
          y2="4"
          stroke={color}
          strokeWidth="2"
          strokeDasharray={dashed ? "4" : undefined}
          strokeDashoffset={dashed ? 2 : undefined}
        />
        {lineStyle !== "solid" && (
          <circle cx="50%" cy="4" r="3" fill="#FAFCFF" fillOpacity="0.98" stroke={color} strokeWidth="2" />
        )}
      </svg>
    </span>
  );
};

export const LegendItem = <T extends Record<string, number | string>>(props: LegendItemProps<T>) => {
  const { onClick, legend, mode = "default", hideOnEmptyValue = true } = props;
  const { color, border, label, link, value, lineStyle } = legend;

  const Tag = link ? "a" : "div";

  const type = legend.type ?? "default";

  if (hideOnEmptyValue && value === undefined) {
    return null;
  }

  return (
    <Tag
      href={link}
      className={clsx(styles.legendItem, lineStyle && styles.lineLegendItem, link && styles.legendItemLink)}
      onClick={
        typeof onClick === "function"
          ? () => {
              onClick(legend);
            }
          : undefined
      }
    >
      <div className={styles.legendName}>
        {type === "default" && <LegendIndicator color={color} border={border} />}
        {type === "point" && <TrendLineIndicator color={color} lineStyle={lineStyle} />}
        <Text type="ui" size="s" className={styles.legendLabel}>
          {label}
        </Text>
      </div>
      {isPresent(value) && (
        <>
          <div className={clsx(mode === "menu" ? styles.menuSpace : styles.space)} />
          <Text type="ui" size="s" className={styles.legendValue}>
            {value}
          </Text>
        </>
      )}
    </Tag>
  );
};
