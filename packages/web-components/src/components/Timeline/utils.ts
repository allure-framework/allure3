import { type Axis, axisBottom, axisLeft, axisTop } from "d3-axis";
import { type ScaleLinear, scaleUtc } from "d3-scale";
import { useEffect, useRef, useState } from "preact/hooks";

import type { FixtureLabels, TimelineChartData, TimelineData, TimelineDataGroup } from "./types";

type ZoomEventProps = {
  zoomX: [number | null, number | null] | null;
  zoomY: [number | null, number | null] | null;
  redraw?: boolean;
};

export class ZoomEvent extends CustomEvent<ZoomEventProps> {
  constructor(props: ZoomEventProps) {
    super("zoom", {
      detail: props,
    });
  }
}

/**
 * Picks time axis ticks so that neighbouring labels are at least `minSpacing` pixels apart.
 * Starts from `preferredCount` and asks the scale for fewer ticks until they fit its range.
 */
export const fitTimeTicks = (
  scale: Pick<ScaleLinear<number, number>, "domain" | "range">,
  preferredCount: number,
  minSpacing?: number,
): number[] => {
  const [start, stop] = scale.domain();
  // Only the axis labels use whole-millisecond UTC ticks. Bar and brush coordinates retain the exact domain.
  const first = Math.ceil(start);
  const last = Math.floor(stop);

  if (first > last) {
    return [start];
  }

  const utc = scaleUtc().domain([first, last]);
  const ticks = (count: number) => utc.ticks(count).map(Number);

  if (!minSpacing || minSpacing <= 0) {
    return ticks(preferredCount);
  }

  const [rangeStart, rangeEnd] = scale.range();
  const maxCount = Math.max(1, Math.floor(Math.abs(rangeEnd - rangeStart) / minSpacing) + 1);

  for (let count = Math.min(preferredCount, maxCount); count > 1; count--) {
    const values = ticks(count);

    if (values.length <= maxCount) {
      return values;
    }
  }

  return ticks(1).slice(0, maxCount);
};

export const d3AxisBottom = <T>(): Axis<T> => {
  // @ts-expect-error axis functions can be called without scale initially
  return axisBottom();
};

export const d3AxisTop = <T>(): Axis<T> => {
  // @ts-expect-error axis functions can be called without scale initially
  return axisTop();
};

export const d3AxisLeft = <T>(): Axis<T> => {
  // @ts-expect-error axis functions can be called without scale initially
  return axisLeft();
};

export type ZoomRange = readonly [number | null, number | null] | null;

export const isZoomEqual = (a: ZoomRange, b: ZoomRange) =>
  a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1]);

/**
 * Exports state value to ref to use in closures
 */
export const useStateRef = <T>(initialValue: T | (() => T), onRefChange: (ref: T) => void = noop) => {
  const [value, setValue] = useState<T>(initialValue);
  const ref = useRef<T>(value);
  const onRefChangeRef = useRef(onRefChange);

  useEffect(() => {
    onRefChangeRef.current = onRefChange;
  }, [onRefChange]);

  useEffect(() => {
    ref.current = value;
    onRefChangeRef.current(ref.current);
  }, [value]);

  return [ref, value, setValue] as const;
};

export const noop = () => {};

export const toTimelineData = (
  timelineData: TimelineChartData,
  dataId: string,
  labels: FixtureLabels = { before: "Set up", after: "Tear down", unknown: "Unknown" },
): TimelineData => {
  const threads = new Map<string, Map<string, TimelineDataGroup>>();

  for (const item of timelineData) {
    const { host, thread, fixture, start, duration, name } = item;
    const stop = start! + duration!;
    const threadId = JSON.stringify([dataId, host, thread]);
    const rows = threads.get(threadId) ?? new Map<string, TimelineDataGroup>();

    threads.set(threadId, rows);

    const groupId = fixture ? JSON.stringify([threadId, fixture.type, fixture.lane]) : threadId;
    let group = rows.get(groupId);

    if (!group) {
      const rowName = fixture ? `${labels[fixture.type]} · ${thread || labels.unknown}` : thread;
      group = {
        id: groupId,
        name: rowName,
        axisLabel: fixture && rows.has(threadId) ? labels[fixture.type] : undefined,
        segments: [],
      };

      rows.set(groupId, group);
    }

    const segments = group.segments;
    const id = fixture ? `fixture/${item.id}` : item.id;

    // Fixture IDs are already unique across all owners in the generated timeline.
    if (!fixture && segments.some((segment) => segment.id === id)) {
      continue;
    }

    const coincident = !fixture && segments.find(({ timeRange }) => timeRange[0] === start && timeRange[1] === stop);

    if (coincident) {
      coincident.labelGroup.push(name);
      continue;
    }

    segments.push({
      id,
      label: name,
      labelGroup: [name],
      timeRange: [start!, stop],
      val: duration!,
      status: item.status,
      isRetry: fixture ? false : item.isRetry,
      testResultId: fixture ? fixture.owners[0].id : item.id,
      fixture,
    });
  }

  return [...threads.values()].flatMap((rows) => [...rows.values()]);
};

export const minPositive = (value: number | undefined) => {
  if (!value) {
    return 0;
  }

  return value < 0 ? 0 : value;
};
