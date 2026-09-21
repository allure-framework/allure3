import { joinPosixPath } from "@allurereport/core-api";
import { ATTACHMENTS_DIR, type ReportFiles, type ResultFile } from "@allurereport/plugin-api";

import type { Allure2TestResult } from "./model.js";

export interface ReportFile {
  name: string;
  value: string;
}

export interface Allure2DataWriter {
  writeData(fileName: string, data: any): Promise<void>;

  writeWidget(fileName: string, data: any): Promise<void>;

  writeTestCase(test: Allure2TestResult): Promise<void>;

  writeAttachment(source: string, file: ResultFile): Promise<void>;
}

export class InMemoryReportDataWriter implements Allure2DataWriter {
  #data: Record<string, Buffer> = {};

  async writeData(fileName: string, data: any): Promise<void> {
    const dist = joinPosixPath("data", fileName);

    this.#data[dist] = Buffer.from(JSON.stringify(data), "utf-8");
  }

  async writeWidget(fileName: string, data: any): Promise<void> {
    const dist = joinPosixPath("widgets", fileName);

    this.#data[dist] = Buffer.from(JSON.stringify(data), "utf-8");
  }

  async writeTestCase(test: Allure2TestResult): Promise<void> {
    const dist = joinPosixPath("data", "test-cases", `${test.uid}.json`);

    this.#data[dist] = Buffer.from(JSON.stringify(test), "utf-8");
  }

  async writeAttachment(fileName: string, file: ResultFile): Promise<void> {
    const dist = joinPosixPath("data", "attachments", fileName);

    const content = await file.asBuffer();
    if (content) {
      this.#data[dist] = content;
    }
  }

  reportFiles(): ReportFile[] {
    return Object.keys(this.#data).map((key) => ({
      name: key,
      value: this.#data[key].toString("base64"),
    }));
  }
}

export class ReportFileDataWriter implements Allure2DataWriter {
  constructor(
    readonly reportFiles: ReportFiles,
    readonly sharedReportFiles?: ReportFiles,
  ) {}

  async writeData(fileName: string, data: any): Promise<void> {
    await this.reportFiles.addFile(joinPosixPath("data", fileName), Buffer.from(JSON.stringify(data), "utf-8"));
  }

  async writeWidget(fileName: string, data: any): Promise<void> {
    await this.reportFiles.addFile(joinPosixPath("widgets", fileName), Buffer.from(JSON.stringify(data), "utf-8"));
  }

  async writeAttachment(source: string, file: ResultFile): Promise<void> {
    const contentBuffer = await file.asBuffer();

    if (!contentBuffer) {
      return;
    }

    const target = this.sharedReportFiles ?? this.reportFiles;

    await target.addFile(joinPosixPath(ATTACHMENTS_DIR, source), contentBuffer);
  }

  async writeTestCase(test: Allure2TestResult): Promise<void> {
    await this.reportFiles.addFile(
      joinPosixPath("data", "test-cases", `${test.uid}.json`),
      Buffer.from(JSON.stringify(test), "utf8"),
    );
  }
}
