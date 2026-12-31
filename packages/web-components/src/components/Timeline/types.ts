import type { TimelineFixture, TimelineItem } from "@allurereport/core-api";

export type TimlineTr = TimelineItem;

export type FixtureLabels = { before: string; after: string; unknown: string };

export type TimelineSegment = {
  timeRange: [number, number];
  val: number;
  status: "failed" | "broken" | "passed" | "skipped" | "unknown";
  isRetry?: boolean;
  label: string;
  labelGroup: string[]; // used to group segments by labels
  id: string;
  testResultId: string;
  fixture?: TimelineFixture["fixture"];
};

export type TimelineDataGroup = {
  id: string;
  axisLabel?: string;
  name: string;
  segments: TimelineSegment[];
};

export type TimelineData = TimelineDataGroup[];

export type FlatDataItem = {
  groupId: string;
  groupName: string;
  label: string;
  labelGroup: string[]; // used to group segments by labels
  id: string;
  timeRange: [number, number];
  isRetry?: boolean;
  val: number;
  labelVal: number;
  segment: TimelineSegment;
};

export type TimelineChartData = TimlineTr[];
