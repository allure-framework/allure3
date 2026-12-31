import { type Axis, axisBottom, axisLeft, axisTop } from "d3-axis";
import { type ScaleLinear, scaleUtc } from "d3-scale";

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

type TimelineThread = {
  id: string;
  rows: Map<string, TimelineDataGroup>;
  testIds: Set<string>;
  labelsByRange: Map<string, string[]>;
};

export const toTimelineData = (
  timelineData: TimelineChartData,
  dataId: string,
  labels: FixtureLabels = { before: "Set up", after: "Tear down", unknown: "Unknown" },
): TimelineData => {
  const hosts = new Map<string, Map<string, TimelineThread>>();
  const orderedThreads: TimelineThread[] = [];

  for (const item of timelineData) {
    const { host, thread, fixture, start, duration, name } = item;
    const stop = start! + duration!;
    let threads = hosts.get(host);
    if (!threads) {
      threads = new Map();
      hosts.set(host, threads);
    }

    let current = threads.get(thread);
    if (!current) {
      current = {
        id: JSON.stringify([dataId, host, thread]),
        rows: new Map(),
        testIds: new Set(),
        labelsByRange: new Map(),
      };
      threads.set(thread, current);
      orderedThreads.push(current);
    }

    const { rows, id: threadId } = current;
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

    const labelGroup = [name];
    if (!fixture) {
      if (current.testIds.has(item.id)) {
        continue;
      }

      // Missing timestamps produce NaN, which never matched an interval in the original equality check.
      if (!Number.isNaN(stop)) {
        const range = `${start}:${stop}`;
        const coincident = current.labelsByRange.get(range);
        if (coincident) {
          coincident.push(name);
          continue;
        }
        current.labelsByRange.set(range, labelGroup);
      }

      // Only the first attempt for an interval owns a segment and its link.
      current.testIds.add(item.id);
    }

    group.segments.push({
      id: fixture ? `fixture/${item.id}` : item.id,
      label: name,
      labelGroup,
      timeRange: [start!, stop],
      val: duration!,
      status: item.status,
      isRetry: fixture ? false : item.isRetry,
      testResultId: fixture ? fixture.owners[0].id : item.id,
      fixture,
    });
  }

  return orderedThreads.flatMap(({ rows }) => [...rows.values()]);
};

export const minPositive = (value: number | undefined) => {
  if (!value) {
    return 0;
  }

  return value < 0 ? 0 : value;
};
