import type {
  TestFixtureResult,
  TestResult,
  TimelineFixture,
  TimelineFixtureOwner,
  TimelineLocation,
  TimelineTest,
} from "@allurereport/core-api";
import { findByLabelName } from "@allurereport/core-api";

export type TimelineTr = TimelineTest;

export type TimelineOptions = {
  fixturesByTrId?: ReadonlyMap<string, TestFixtureResult[]>;
  /** Tests and fixtures shorter than this are skipped. Default: 1 */
  minDuration?: number;
  /**
   * Environment ids and names to write instead of the raw `environment` value.
   * Without it, items carry the result's own `environment` and no `environmentName`.
   */
  environments?: {
    idByTrId: Map<string, string>;
    nameById?: Map<string, string>;
  };
};

type TimelineWriter = {
  writeWidget(fileName: string, data: any): Promise<void>;
};

const DEFAULT_MIN_DURATION = 1;

const isFiniteTimestamp = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

export const getTimelineLocation = (test: TestResult) => ({
  host: findByLabelName(test.labels ?? [], "host") || test.hostId || undefined,
  thread: findByLabelName(test.labels ?? [], "thread") || test.threadId || undefined,
});

const commonLocation = (a: TimelineLocation, b: TimelineLocation): TimelineLocation => ({
  host: a.host === b.host ? a.host : "",
  thread: a.host === b.host && a.thread === b.thread ? a.thread : "",
});

const hasCompleteLocation = ({ host, thread }: TimelineLocation) => Boolean(host && thread);

/**
 * Builds timeline items grouped later in the UI by host and thread.
 * Tests without start/stop timestamps, host or thread labels, or shorter than `minDuration` are skipped.
 */
export const createTimelineData = (trs: TestResult[], options: TimelineOptions = {}): TimelineTr[] => {
  const { minDuration = DEFAULT_MIN_DURATION, environments } = options;
  const result: TimelineTr[] = [];

  for (const test of trs) {
    if (!isFiniteTimestamp(test.start) || !isFiniteTimestamp(test.stop)) {
      continue;
    }

    const duration = test.duration ?? test.stop - test.start;

    if (duration < minDuration) {
      continue;
    }

    const { host, thread } = getTimelineLocation(test);

    if (!host?.length || !thread?.length) {
      continue;
    }

    const item: TimelineTr = {
      id: test.id,
      retryHash: test.retryHash,
      name: test.name,
      status: test.status,
      flaky: test.flaky,
      isRetry: test.isRetry,
      environment: test.environment,
      host,
      thread,
      start: test.start,
      duration,
    };

    if (environments) {
      item.environment = environments.idByTrId.get(test.id) ?? test.environment;
      item.environmentName = environments.nameById?.get(test.environment ?? "") ?? test.environment;
    }

    result.push(item);
  }

  return result;
};

/** Resolve each fixture once, using only attempts included in this report. Empty location fields denote shared lanes. */
export const createTimelineFixtureData = (
  trs: TestResult[],
  { fixturesByTrId, minDuration = DEFAULT_MIN_DURATION, environments }: TimelineOptions,
  defaultLocation?: string,
): TimelineFixture[] => {
  if (!fixturesByTrId?.size) {
    return [];
  }

  const byId = new Map<string, TimelineFixture>();
  const ownersById = new Map<string, TimelineFixtureOwner[]>();
  const locationsByTrId = new Map<string, TimelineLocation>();
  for (const test of trs) {
    const fixtures = fixturesByTrId.get(test.id);

    if (!fixtures?.length) {
      continue;
    }

    const { host = defaultLocation ?? "", thread = defaultLocation ?? "" } = getTimelineLocation(test);
    const location = { host, thread };

    if (environments) {
      locationsByTrId.set(test.id, location);
    }

    const owner: TimelineFixtureOwner = {
      id: test.id,
      name: test.name,
      environment: environments?.idByTrId.get(test.id) ?? test.environment,
    };
    const seen = new Set<string>();

    for (const { id, name, status, type, start, stop } of fixtures) {
      if (seen.has(id) || !isFiniteTimestamp(start) || !isFiniteTimestamp(stop)) {
        continue;
      }
      seen.add(id);
      const length = stop - start;
      if (length < minDuration) {
        continue;
      }
      const owners = ownersById.get(id) ?? [];
      owners.push(owner);
      ownersById.set(id, owners);
      if (!hasCompleteLocation(location)) {
        continue;
      }
      const item = byId.get(id);
      if (item) {
        Object.assign(item, commonLocation(item, location));
      } else {
        byId.set(id, {
          id,
          name,
          status,
          start,
          duration: length,
          host,
          thread,
          fixture: { type, owners, lane: 0 },
        });
      }
    }
  }

  const items = [...byId.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const laneEnds = new Map<string, number[]>();
  const place = (item: TimelineFixture, location: TimelineLocation, environment?: string) => {
    const key = JSON.stringify([environment, location.host, location.thread, item.fixture.type]);
    const ends = laneEnds.get(key) ?? [];
    const freeLane = ends.findIndex((end) => end <= item.start);
    const lane = freeLane === -1 ? ends.length : freeLane;
    ends[lane] = item.start + (item.duration || 1);

    laneEnds.set(key, ends);
    return lane;
  };

  for (const item of items) {
    item.fixture.owners.sort((a, b) => a.id.localeCompare(b.id));
    item.fixture.lane = place(item, item);

    if (!environments) {
      continue;
    }

    const locationsByEnvironment = new Map<string, TimelineLocation[]>();

    for (const { id, environment } of item.fixture.owners) {
      if (environment === undefined) {
        continue;
      }

      const location = locationsByTrId.get(id)!;
      const locations = locationsByEnvironment.get(environment);
      if (locations) {
        locations.push(location);
      } else {
        locationsByEnvironment.set(environment, [location]);
      }
    }

    for (const [environment, locations] of locationsByEnvironment) {
      const complete = locations.filter(hasCompleteLocation);
      const location = (complete.length ? complete : locations).reduce(commonLocation);
      const lane = place(item, location, environment);

      if (location.host !== item.host || location.thread !== item.thread || lane !== item.fixture.lane) {
        const overrides = (item.fixture.locationsByEnvironment ??= Object.create(null));

        overrides[environment] = { ...location, lane };
      }
    }
  }

  return items;
};

export const generateTimeline = async (writer: TimelineWriter, trs: TestResult[], options: TimelineOptions = {}) => {
  await writer.writeWidget("timeline.json", [
    ...createTimelineData(trs, options),
    ...createTimelineFixtureData(trs, options),
  ]);
};
