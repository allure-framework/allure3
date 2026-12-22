import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { promisify } from "node:util";
import { crc32, inflateRaw } from "node:zlib";

import ZipReadStream from "node-stream-zip";

const inflate = promisify(inflateRaw);
const localHeaderSize = 30;

// node-stream-zip pipes deflated entries into zlib without forwarding errors
// from its file stream. Use its directory and local header parser, but own the
// file reads so an I/O error rejects the operation instead of crashing Node.
const readEntry = async (zip: ZipReadStream, fd: number, size: number, id: string) => {
  const entry = zip.entry(id);
  if (!entry) {
    throw new Error(`Missing dump entry "${id}"`);
  }
  const { crc, method, compressedSize } = entry;
  await new Promise<void>((resolve, reject) => {
    zip.openEntry(entry, (err) => (err ? reject(err) : resolve()), false);
  });

  // openEntry fills in the lengths from the local file header. They can
  // differ from the central directory, notably for ZIP64 entries.
  const { fnameLen, extraLen } = entry as ZipReadStream.ZipEntry & { fnameLen: number; extraLen: number };
  const start = entry.offset + localHeaderSize + fnameLen + extraLen;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(compressedSize) ||
    start + compressedSize > size ||
    entry.method !== method ||
    entry.crc !== crc ||
    (method !== 0 && method !== 8)
  ) {
    throw new Error(`Invalid dump entry "${id}"`);
  }

  const data = Buffer.allocUnsafe(compressedSize);
  let offset = 0;
  while (offset < compressedSize) {
    const count = await new Promise<number>((resolve, reject) => {
      fs.read(fd, data, offset, compressedSize - offset, start + offset, (err, n) => (err ? reject(err) : resolve(n)));
    });
    if (count === 0) {
      throw new Error(`Unexpected end of dump entry "${id}"`);
    }
    offset += count;
  }
  const bytes = method === 8 ? await inflate(data, { maxOutputLength: Math.max(1, entry.size) }) : data;
  if (bytes.length !== entry.size || crc32(bytes) !== crc) {
    throw new Error(`Invalid size or checksum for dump entry "${id}"`);
  }
  return bytes;
};

export type DumpInput = { path: string; stats: fs.Stats };

export const isDumpUnchanged = async ({ path, stats }: DumpInput) => {
  const current = await fsPromises.stat(path).catch(() => undefined);
  return (
    current?.dev === stats.dev &&
    current.ino === stats.ino &&
    current.size === stats.size &&
    current.mtimeMs === stats.mtimeMs &&
    current.ctimeMs === stats.ctimeMs
  );
};

export const openDumpArchive = async (path: string) => {
  // A publisher can atomically replace the ZIP. Check the file we actually opened.
  // Nonblocking open also lets us reject a FIFO without waiting for a writer.
  const handle = await fsPromises.open(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new Error(`Expected a dump file at "${path}"`);
    }
    const zip = new ZipReadStream({ fd: handle.fd });
    await new Promise<void>((resolve, reject) => {
      zip.on("ready", resolve);
      zip.on("error", reject);
    });

    return {
      input: { path, stats },
      entries: zip.entries(),
      entryData: (id: string) => readEntry(zip, handle.fd, stats.size, id),
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

export type DumpArchive = Awaited<ReturnType<typeof openDumpArchive>>;
