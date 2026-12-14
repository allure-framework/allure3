import * as fs from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

export function safeDestPath(outputDir: string, entryName: string): string {
  if (entryName.includes("\0"))
    throw new Error(`Refusing to write outside output directory: ${JSON.stringify(entryName)}`);
  const root = resolve(outputDir);
  const target = resolve(root, entryName);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (target !== root && !target.startsWith(prefix)) {
    throw new Error(`Refusing to write outside output directory: ${JSON.stringify(entryName)}`);
  }
  return target;
}

const CRC_TABLE = new Uint32Array(256).map((_, i) => {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of data) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function extractStoredCrcs(buf: Uint8Array): Map<string, number> {
  const crcs = new Map<string, number>();
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Find EOCD signature scanning backwards
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return crcs;

  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);

  for (let i = 0; i < count; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const storedCrc = view.getUint32(pos + 16, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const name = new TextDecoder().decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    crcs.set(name, storedCrc);
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return crcs;
}

export async function extractZip(buf: Uint8Array, outputDir: string): Promise<void> {
  const storedCrcs = extractStoredCrcs(buf);

  await new Promise<void>((resolvePromise, reject) => {
    const unzip = new Unzip();
    unzip.register(UnzipInflate);
    unzip.register(UnzipPassThrough);

    const pending: Promise<void>[] = [];

    unzip.onfile = (file) => {
      // Skip directory entries
      if (file.name.endsWith("/")) return;

      const chunks: Uint8Array[] = [];

      file.ondata = (err, chunk, final) => {
        if (err) {
          reject(err);
          return;
        }
        chunks.push(chunk);

        if (final) {
          const fileData =
            chunks.length === 1
              ? chunks[0]
              : (() => {
                  const total = chunks.reduce((n, c) => n + c.length, 0);
                  const out = new Uint8Array(total);
                  let off = 0;
                  for (const c of chunks) {
                    out.set(c, off);
                    off += c.length;
                  }
                  return out;
                })();

          const storedCrc = storedCrcs.get(file.name);
          if (storedCrc !== undefined && crc32(fileData) !== storedCrc) {
            reject(new Error(`CRC mismatch for ${file.name}: file may be corrupt`));
            return;
          }

          let destPath: string;
          try {
            destPath = safeDestPath(outputDir, file.name);
          } catch (e) {
            reject(e);
            return;
          }

          const p = (async () => {
            await fs.mkdir(dirname(destPath), { recursive: true });
            const stat = await fs.lstat(destPath).catch(() => null);
            if (stat?.isSymbolicLink()) {
              throw new Error(`Refusing to overwrite symlink at ${destPath}`);
            }
            await fs.writeFile(destPath, fileData);
          })();
          pending.push(p);
          p.catch(reject);
        }
      };

      file.start();
    };

    // Push the full buffer in one shot, then settle all pending writes
    try {
      unzip.push(buf, true);
    } catch (e) {
      reject(e);
      return;
    }

    Promise.all(pending)
      .then(() => resolvePromise())
      .catch(reject);
  });
}
