import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { gzipReportDataPrefix, joinPosixPath } from "@allurereport/core-api";
import type { ReportTestResult, ReportFiles, ResultFile } from "@allurereport/plugin-api";

export interface ReportFile {
  name: string;
  value: string;
}

export interface AwesomeDataWriter {
  writeData(fileName: string, data: any): Promise<void>;

  writeWidget(fileName: string, data: any): Promise<void>;

  writeTestCase(test: ReportTestResult): Promise<void>;

  writeAttachment(source: string, file: ResultFile): Promise<void>;
}

export class FileSystemReportDataWriter implements AwesomeDataWriter {
  readonly #dataDir: string;
  readonly #widgetsDir: string;
  readonly #testResultsDir: string;
  readonly #attachmentsDir: string;
  readonly #dataDirReady: Promise<string | undefined>;
  readonly #widgetsDirReady: Promise<string | undefined>;
  readonly #testResultsDirReady: Promise<string | undefined>;
  readonly #attachmentsDirReady: Promise<string | undefined>;

  constructor(private readonly output: string) {
    this.#dataDir = resolve(this.output, "data");
    this.#widgetsDir = resolve(this.output, "widgets");
    this.#testResultsDir = resolve(this.output, "data", "test-results");
    this.#attachmentsDir = resolve(this.output, "data", "attachments");
    this.#dataDirReady = mkdir(this.#dataDir, { recursive: true });
    this.#widgetsDirReady = mkdir(this.#widgetsDir, { recursive: true });
    this.#testResultsDirReady = mkdir(this.#testResultsDir, { recursive: true });
    this.#attachmentsDirReady = mkdir(this.#attachmentsDir, { recursive: true });
  }

  async writeData(fileName: string, data: any): Promise<void> {
    await this.#dataDirReady;
    await writeFile(resolve(this.#dataDir, fileName), JSON.stringify(data), { encoding: "utf-8" });
  }

  async writeWidget(fileName: string, data: any): Promise<void> {
    await this.#widgetsDirReady;
    await writeFile(resolve(this.#widgetsDir, fileName), JSON.stringify(data), { encoding: "utf-8" });
  }

  async writeTestCase(test: ReportTestResult): Promise<void> {
    await this.#testResultsDirReady;
    await writeFile(resolve(this.#testResultsDir, `${test.id}.json`), JSON.stringify(test), { encoding: "utf-8" });
  }

  async writeAttachment(source: string, file: ResultFile): Promise<void> {
    await this.#attachmentsDirReady;
    await file.writeTo(resolve(this.#attachmentsDir, source));
  }
}

const gzipAsync = promisify(gzip);
const gzipConcurrency = 4;

const base64Length = (byteLength: number) => 4 * Math.ceil(byteLength / 3);

const encodeReportFile = async (name: string, content: Buffer): Promise<ReportFile> => {
  if (/\.(json|log|txt)$/i.test(name)) {
    const compressed = await gzipAsync(content, { level: 1 });
    if (base64Length(compressed.length) + gzipReportDataPrefix.length < base64Length(content.length)) {
      return { name, value: gzipReportDataPrefix + compressed.toString("base64") };
    }
  }

  return { name, value: content.toString("base64") };
};

export class InMemoryReportDataWriter implements AwesomeDataWriter {
  #data: Record<string, Buffer> = {};

  async writeData(fileName: string, data: any): Promise<void> {
    const dist = joinPosixPath("data", fileName);

    this.#data[dist] = Buffer.from(JSON.stringify(data), "utf-8");
  }

  async writeWidget(fileName: string, data: any): Promise<void> {
    const dist = joinPosixPath("widgets", fileName);

    this.#data[dist] = Buffer.from(JSON.stringify(data), "utf-8");
  }

  async writeTestCase(test: ReportTestResult): Promise<void> {
    const dist = joinPosixPath("data", "test-results", `${test.id}.json`);

    this.#data[dist] = Buffer.from(JSON.stringify(test), "utf-8");
  }

  async writeAttachment(fileName: string, file: ResultFile): Promise<void> {
    const dist = joinPosixPath("data", "attachments", fileName);

    const content = await file.asBuffer();
    if (content) {
      this.#data[dist] = content;
    }
  }

  async reportFiles(): Promise<ReportFile[]> {
    const entries = Object.entries(this.#data);
    const pending = entries.entries();
    const files: ReportFile[] = [];

    const encodePending = async () => {
      for (const [index, [name, content]] of pending) {
        files[index] = await encodeReportFile(name, content);
      }
    };

    await Promise.all(Array.from({ length: Math.min(entries.length, gzipConcurrency) }, encodePending));
    return files;
  }
}

export class ReportFileDataWriter implements AwesomeDataWriter {
  constructor(readonly reportFiles: ReportFiles) {}

  async writeData(fileName: string, data: any): Promise<void> {
    await this.reportFiles.addFile(joinPosixPath("data", fileName), Buffer.from(JSON.stringify(data), "utf-8"));
  }

  async writeWidget(fileName: string, data: any): Promise<void> {
    await this.reportFiles.addFile(joinPosixPath("widgets", fileName), Buffer.from(JSON.stringify(data), "utf-8"));
  }

  async writeAttachment(source: string, file: ResultFile): Promise<void> {
    const contentBuffer = await file.asBuffer();

    if (!contentBuffer) {
      // simply ignore missing files
      return;
    }

    await this.reportFiles.addFile(joinPosixPath("data", "attachments", source), contentBuffer);
  }

  async writeTestCase(test: ReportTestResult): Promise<void> {
    await this.reportFiles.addFile(
      joinPosixPath("data", "test-results", `${test.id}.json`),
      Buffer.from(JSON.stringify(test), "utf8"),
    );
  }
}
