import { formatDuration } from "@allurereport/core-api";
import type { AxisTickProps } from "@nivo/axes";
import type { BarDatum } from "@nivo/bar";
import type { FunctionalComponent } from "preact";
import { useMemo } from "preact/hooks";

import { EmptyView } from "@/components/EmptyView";
import { allureIcons } from "@/components/SvgIcon";
import { Widget } from "@/components/Widget";

import { BarChart } from "../BarChart/BarChart.js";
import { formatNumber } from "../Legend/LegendItem/index.js";
import type { LegendItemValue } from "../Legend/LegendItem/types.js";
import type { Props } from "./types.js";

const needsMillisecondLabels = (data: Props["data"]) => {
  const ranges = new Set<string>();

  for (const { from, to } of data) {
    // Rounding a sub-millisecond range can change its width or hide the exact value of a single sample.
    if (to - from < 1 && (!Number.isInteger(from) || !Number.isInteger(to))) {
      return true;
    }

    const start = formatDuration(Math.round(from));
    const end = formatDuration(Math.round(to));
    const range = `${start} - ${end}`;

    // Adjacent ranges can share a formatted boundary and still be distinct.
    if ((from !== to && start === end) || ranges.has(range)) {
      return true;
    }
    ranges.add(range);
  }

  return false;
};

const getTickValue = (bounds: number[]) => {
  // Keep whole milliseconds and increase precision only when rounding would merge distinct boundaries.
  const wholeDigits = Math.max(...bounds.map((ms) => Math.trunc(Math.abs(ms)).toString().length));
  for (let digits = Math.max(8, wholeDigits + 1); digits < 17; digits++) {
    const round = (ms: number) => Number(ms.toPrecision(digits));
    if (new Set(bounds.map(round)).size === bounds.length) {
      return round;
    }
  }

  return (ms: number) => ms;
};

const DurationTick = ({ x, y, value, format, theme }: AxisTickProps<number | string>) => {
  const label = String(format?.(value) ?? value);
  const separator = label.indexOf(" - ");

  return (
    <text x={x} y={y + 15} textAnchor="middle" fontSize={theme.text.fontSize} fill={theme.text.fill}>
      {separator < 0 ? (
        label
      ) : (
        <>
          {label.slice(0, separator + 2)}
          <tspan x={x} dy="1.25em">
            {label.slice(separator + 2)}
          </tspan>
        </>
      )}
    </text>
  );
};

const COLORS = [
  "var(--color-chart-categorical-1)",
  "var(--color-chart-categorical-2)",
  "var(--color-chart-categorical-3)",
  "var(--color-chart-categorical-4)",
  "var(--color-chart-categorical-5)",
  "var(--color-chart-categorical-6)",
  "var(--color-chart-categorical-7)",
  "var(--color-chart-categorical-8)",
  "var(--color-chart-categorical-9)",
  "var(--color-chart-categorical-10)",
  "var(--color-chart-categorical-11)",
  "var(--color-chart-categorical-12)",
  "var(--color-chart-categorical-13)",
  "var(--color-chart-categorical-14)",
];

const getColorsForKeys = (keys: string[]): Record<string, string> => {
  return keys.reduce(
    (acc, key, index) => {
      let color = COLORS[index];

      if (!color) {
        // If we don't have a color for the key,
        // start from the top of the colors array
        // I hope this will rarely happen
        color = COLORS[index - COLORS.length];
      }

      acc[key] = color;
      return acc;
    },
    {} as Record<string, string>,
  );
};

export const DurationsChartWidget: FunctionalComponent<Props> = (props) => {
  const { title, data, i18n, groupBy, keys } = props;

  const colors = useMemo(() => getColorsForKeys(Object.keys(keys)), [keys]);
  const totalLabel = i18n("legend.total");
  const bounds = [...new Set(data.flatMap(({ from, to }) => [from, to]))];
  const durationInMilliseconds = needsMillisecondLabels(data);
  const tooltipValue = (ms = 0) => (durationInMilliseconds ? ms : Math.round(ms));
  const tickValue = durationInMilliseconds ? getTickValue(bounds) : tooltipValue;
  const minBottomTickSpacing = durationInMilliseconds
    ? Math.max(112, ...bounds.map((ms) => tickValue(ms).toString().length * 8 + 32))
    : 80;

  const legend: LegendItemValue<BarDatum>[] = useMemo(
    () =>
      Object.entries(keys).map(([id, label]) => ({
        id,
        label: groupBy === "none" ? totalLabel : label,
        color: colors[id],
      })),
    [keys, colors, groupBy, totalLabel],
  );

  const chartData = useMemo(
    () =>
      data.map((item) => ({
        // create a unique id for the item
        id: `${item.from}-${item.to}`,
        ...item,
      })),
    [data],
  );

  const maxValue = useMemo(() => {
    if (chartData.length === 0) {
      return 0;
    }

    const keyIds = Object.keys(keys);
    return Math.max(
      ...chartData.map((item) => {
        let summ = 0;

        for (const key of keyIds) {
          summ += (item as unknown as Record<string, number>)[key] ?? 0;
        }

        return summ;
      }),
    );
  }, [chartData, keys]);

  const headroomedMaxValue = maxValue * 1.01;

  const isChartEmpty = chartData.length === 0;

  // No data at all
  if (isChartEmpty) {
    return (
      <Widget title={title}>
        <EmptyView title={i18n("no-results")} icon={allureIcons.lineChartsBarChartSquare} />
      </Widget>
    );
  }

  return (
    <Widget title={title}>
      <BarChart
        groupMode="stacked"
        data={chartData}
        legend={legend}
        indexBy="id"
        hasValueFn={(item) =>
          Object.keys(keys).some((key) => {
            const value = (item as any)[key] as number;
            return value > 0;
          })
        }
        formatIndexBy={(item) =>
          // Nivo removes zero-valued fields from the data passed to the tooltip and accessible name.
          i18n("tooltips.durationRange", {
            from: tooltipValue(item.from),
            to: tooltipValue(item.to),
            durationInMilliseconds,
          })
        }
        formatBottomTick={(_, item) =>
          i18n("ticks.durationRange", {
            from: tickValue(item.from),
            to: tickValue(item.to),
            durationInMilliseconds,
          })
        }
        minBottomTickSpacing={minBottomTickSpacing}
        renderBottomTick={DurationTick}
        bottomTickSize={chartData.length > 4 ? 10 : 12}
        formatLegendValue={({ value }) => {
          // Don't show zero values in legend
          if (!value || Number(value) === 0) {
            return undefined;
          }

          return i18n("legend.value", { value });
        }}
        noLegend
        formatLeftTick={(value) => {
          const numberedValue = Math.abs(Number(value));

          // Do not show half values on the left axis
          if (!Number.isInteger(numberedValue)) {
            return "";
          }

          return formatNumber(Math.abs(Number(value)));
        }}
        maxValue={headroomedMaxValue}
      />
    </Widget>
  );
};
