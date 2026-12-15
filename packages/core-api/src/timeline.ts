import type { TestFixtureResult, TestResult } from "./model.js";

export type TimelineTest = Pick<
  TestResult,
  "id" | "name" | "status" | "flaky" | "isRetry" | "environment" | "start" | "duration" | "retryHash"
> & {
  host: string;
  thread: string;
  environmentName?: string;
  fixture?: never;
};

export type TimelineFixtureOwner = Pick<TestResult, "id" | "name" | "environment">;

export type TimelineFixture = Pick<TestFixtureResult, "id" | "name" | "status"> & {
  host: string;
  thread: string;
  start: number;
  duration: number;
  fixture: {
    type: TestFixtureResult["type"];
    owners: TimelineFixtureOwner[];
    lane: number;
  };
};

export type TimelineItem = TimelineTest | TimelineFixture;
