import { randomUUID } from "node:crypto";
import { createWriteStream, type ReadStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

import ZipWriteStream from "zip-stream";

import { closeStream } from "./streams.js";

type AddEntry = (data: Buffer | ReadStream, name: string) => Promise<Error | null>;

export const writeDumpArchive = async (path: string, populate: (addEntry: AddEntry) => Promise<void>) => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const archive = new ZipWriteStream({ zlib: { level: 5 } });
  let outputError: Error | undefined;
  let rejectEntry: ((error: Error) => void) | undefined;

  // zip-stream processes one entry at a time. If the destination stops reading,
  // backpressure can prevent its entry callback from ever firing.
  const written = pipeline(archive, createWriteStream(temporary)).catch((error: Error) => {
    outputError = error;
    rejectEntry?.(error);
  });

  const addEntry: AddEntry = async (data, name) => {
    try {
      if (outputError) {
        throw outputError;
      }
      // A failure of this entry alone can be handled as a missing attachment.
      return await new Promise<Error | null>((resolve, reject) => {
        rejectEntry = reject;
        try {
          archive.entry(data, { name }, resolve);
        } catch (error) {
          resolve(error instanceof Error ? error : new Error(String(error)));
        }
      });
    } finally {
      rejectEntry = undefined;
      if (!Buffer.isBuffer(data)) {
        await closeStream(data);
      }
    }
  };

  try {
    await populate(addEntry);
    archive.finalize();
    await written;
    if (outputError) {
      throw outputError;
    }
    await rename(temporary, path);
  } catch (error) {
    archive.destroy();
    await written;
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
};
