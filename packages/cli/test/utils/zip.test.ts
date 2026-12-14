import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { epic, feature, story } from "allure-js-commons";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { extractZip } from "../../src/utils/zip.js";

let tmpDir: string;

beforeEach(async () => {
  await epic("security");
  await feature("results-unpack");
  await story("extractZip");
  tmpDir = await fs.mkdtemp(join(tmpdir(), "allure-unpack-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function makeZip(entries: Record<string, Uint8Array>): Uint8Array {
  return zipSync(entries);
}

function corruptCrc(buf: Uint8Array, filename: string): Uint8Array {
  // Find the central directory entry for this file and flip the stored CRC.
  // Central directory entries start with 0x02014b50.
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const name = new TextEncoder().encode(filename);

  for (let i = 0; i < buf.length - 46; i++) {
    if (view.getUint32(i, true) !== 0x02014b50) continue;
    const nameLen = view.getUint16(i + 28, true);
    if (nameLen !== name.length) continue;
    const entryName = buf.subarray(i + 46, i + 46 + nameLen);
    if (entryName.every((b, idx) => b === name[idx])) {
      // Flip the stored CRC at offset 16 within the central dir entry
      const corrupted = new Uint8Array(buf);
      const dv = new DataView(corrupted.buffer);
      dv.setUint32(i + 16, view.getUint32(i + 16, true) ^ 0xffffffff, true);
      return corrupted;
    }
  }
  throw new Error(`Entry ${filename} not found in central directory`);
}

describe("extractZip — happy path", () => {
  it("extracts a flat file", async () => {
    const zip = makeZip({ "result.json": new TextEncoder().encode('{"ok":true}') });
    await extractZip(zip, tmpDir);
    const content = await fs.readFile(join(tmpDir, "result.json"), "utf8");
    expect(content).toBe('{"ok":true}');
  });

  it("extracts files in subdirectories", async () => {
    const zip = makeZip({ "sub/data.xml": new TextEncoder().encode("<r/>") });
    await extractZip(zip, tmpDir);
    const content = await fs.readFile(join(tmpDir, "sub", "data.xml"), "utf8");
    expect(content).toBe("<r/>");
  });

  it("skips directory entries without error", async () => {
    const zip = makeZip({
      "logs/": new Uint8Array(0),
      "logs/test.log": new TextEncoder().encode("logdata"),
    });
    await extractZip(zip, tmpDir);
    const content = await fs.readFile(join(tmpDir, "logs", "test.log"), "utf8");
    expect(content).toBe("logdata");
  });

  it("extracts multiple files", async () => {
    const zip = makeZip({
      "a.txt": new TextEncoder().encode("aaa"),
      "b.txt": new TextEncoder().encode("bbb"),
    });
    await extractZip(zip, tmpDir);
    expect(await fs.readFile(join(tmpDir, "a.txt"), "utf8")).toBe("aaa");
    expect(await fs.readFile(join(tmpDir, "b.txt"), "utf8")).toBe("bbb");
  });
});

describe("extractZip — path traversal (zip-slip)", () => {
  it("rejects entries with ../ traversal", async () => {
    const zip = makeZip({ "../evil.txt": new TextEncoder().encode("pwned") });
    await expect(extractZip(zip, tmpDir)).rejects.toThrow(/Refusing to write outside output directory/);
    await expect(fs.access(join(tmpDir, "..", "evil.txt"))).rejects.toThrow();
  });

  it("rejects entries with null bytes", async () => {
    const zip = makeZip({ "foo\0bar.txt": new TextEncoder().encode("x") });
    await expect(extractZip(zip, tmpDir)).rejects.toThrow(/Refusing to write outside output directory/);
  });

  it("rejects deeply nested traversal", async () => {
    const zip = makeZip({ "sub/../../escape.txt": new TextEncoder().encode("x") });
    await expect(extractZip(zip, tmpDir)).rejects.toThrow(/Refusing to write outside output directory/);
  });
});

describe("extractZip — symlink protection", () => {
  it("refuses to overwrite an existing symlink at the destination", async () => {
    const target = join(tmpDir, "real.txt");
    const link = join(tmpDir, "link.txt");
    await fs.writeFile(target, "original");
    await fs.symlink(target, link);

    const zip = makeZip({ "link.txt": new TextEncoder().encode("overwrite") });
    await expect(extractZip(zip, tmpDir)).rejects.toThrow(/Refusing to overwrite symlink/);

    // Original file through the symlink target must be unchanged
    expect(await fs.readFile(target, "utf8")).toBe("original");
  });
});

describe("extractZip — CRC validation", () => {
  it("rejects an entry with a corrupted CRC", async () => {
    const zip = makeZip({ "data.bin": new Uint8Array([1, 2, 3, 4]) });
    const corrupt = corruptCrc(zip, "data.bin");
    await expect(extractZip(corrupt, tmpDir)).rejects.toThrow(/CRC mismatch/);
    await expect(fs.access(join(tmpDir, "data.bin"))).rejects.toThrow();
  });

  it("accepts an entry with a correct CRC", async () => {
    const zip = makeZip({ "ok.txt": new TextEncoder().encode("valid") });
    await extractZip(zip, tmpDir);
    expect(await fs.readFile(join(tmpDir, "ok.txt"), "utf8")).toBe("valid");
  });
});
