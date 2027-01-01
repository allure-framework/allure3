import type { AllureMetricResult, AllureQualityGateResult } from "@allurereport/core-api";
import type { InputFailure, ResultFile } from "@allurereport/plugin-api";

import type { RawFixtureResult, RawGlobals, RawMetadata, RawTestResult } from "./model.js";

export interface ReaderContext {
  readerId: string;
  metadata?: RawMetadata;
}

export interface ResultsVisitor {
  /** Only a read failure can be retried. Other readers may already have consumed a different format. */
  recordInputFailure?(file: ResultFile, kind: InputFailure["kind"], stage: "read" | "format" | "visit"): void;
  visitTestResult(result: RawTestResult, context: ReaderContext): Promise<void>;
  visitQualityGateResult(result: AllureQualityGateResult, context: ReaderContext): Promise<void>;
  visitMetrics(metrics: AllureMetricResult[], context: ReaderContext): Promise<void>;
  visitTestFixtureResult(result: RawFixtureResult, context: ReaderContext): Promise<void>;
  visitAttachmentFile(result: ResultFile, context: ReaderContext): Promise<void>;
  visitMetadata(metadata: RawMetadata, context: ReaderContext): Promise<void>;
  visitGlobals(globals: RawGlobals, context: ReaderContext): Promise<void>;
}

export interface ResultsReader {
  matches?(data: ResultFile): boolean | Promise<boolean>;
  read(visitor: ResultsVisitor, data: ResultFile): Promise<boolean>;
  readerId(): string;
}
