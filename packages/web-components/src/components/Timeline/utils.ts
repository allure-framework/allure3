import { type Axis, axisBottom, axisLeft, axisTop } from "d3-axis";
import type { ScaleTime } from "d3-scale";
import { useEffect, useRef, useState } from "preact/hooks";

import type { FixtureLabels, TimelineChartData, TimelineData, TimelineDataGroup } from "./types";

type ZoomEventProps = {
  zoomX: [Date | null, Date | null] | null;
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
 * Returns `null` when `minSpacing` is not set, so the axis keeps its own tick generation.
 */
export const fitTimeTicks = (
  scale: Pick<ScaleTime<number, number>, "range" | "ticks">,
  preferredCount: number,
  minSpacing?: number,
): Date[] | null => {
  if (!minSpacing || minSpacing <= 0) {
    return null;
  }

  const [rangeStart, rangeEnd] = scale.range();
  const maxCount = Math.max(1, Math.floor(Math.abs(rangeEnd - rangeStart) / minSpacing) + 1);

  for (let count = Math.min(preferredCount, maxCount); count > 1; count--) {
    const ticks = scale.ticks(count);

    if (ticks.length <= maxCount) {
      return ticks;
    }
  }

  return scale.ticks(1).slice(0, maxCount);
};

/**
 * Sets fitted tick values on the axis, or lets it generate its own ticks when there are none.
 */
export const setTickValues = <T>(axis: Axis<T>, values: T[] | null): Axis<T> =>
  values ? axis.tickValues(values) : axis.tickValues(null);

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

export type ZoomX =
  | readonly [Date, Date]
  | readonly [Date, null]
  | readonly [null, Date]
  | readonly [null, null]
  | null;
export type ZoomY =
  | readonly [number, number]
  | readonly [number, null]
  | readonly [null, number]
  | readonly [null, null]
  | null;

export const isZoomXEqual = (zoomA: ZoomX, zoomB: ZoomX) => {
  // If both are null
  if (!zoomA && !zoomB) {
    return true;
  }

  // some are null
  if (!zoomA && zoomB) {
    return false;
  }
  if (zoomA && !zoomB) {
    return false;
  }

  const zoomA0 = zoomA?.[0]?.getTime() ?? undefined;
  const zoomA1 = zoomA?.[1]?.getTime() ?? undefined;
  const zoomB0 = zoomB?.[0]?.getTime() ?? undefined;
  const zoomB1 = zoomB?.[1]?.getTime() ?? undefined;

  return zoomA0 === zoomB0 && zoomA1 === zoomB1;
};

export const isZoomYEqual = (zoomA: ZoomY, zoomB: ZoomY) => {
  // Both are null
  if (!zoomA && !zoomB) {
    return true;
  }

  // some are null
  if (!zoomA && zoomB) {
    return false;
  }
  if (zoomA && !zoomB) {
    return false;
  }

  const zoomA0 = zoomA?.[0] ?? undefined;
  const zoomA1 = zoomA?.[1] ?? undefined;
  const zoomB0 = zoomB?.[0] ?? undefined;
  const zoomB1 = zoomB?.[1] ?? undefined;

  return zoomA0 === zoomB0 && zoomA1 === zoomB1;
};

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

    const coincident =
      !fixture && segments.find(({ timeRange }) => timeRange[0].getTime() === start && timeRange[1].getTime() === stop);

    if (coincident) {
      coincident.labelGroup.push(name);
      continue;
    }

    segments.push({
      id,
      label: name,
      labelGroup: [name],
      timeRange: [new Date(start!), new Date(stop)],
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
