import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vite-plus/test";

import { createZip, readZip } from "../../src/utils/zip.js";

describe("createZip / readZip round-trip", () => {
  it("recovers a single text file", () => {
    const original = Buffer.from("hello world");
    const zip = createZip({ "hello.txt": original });
    const result = readZip(zip);
    expect(result["hello.txt"]).toEqual(original);
  });

  it("recovers multiple files", () => {
    const entries = {
      "a.txt": Buffer.from("aaa"),
      "b.json": Buffer.from('{"x":1}'),
      "c.bin": Buffer.from([0x00, 0x01, 0x02, 0xff]),
    };
    const result = readZip(createZip(entries));
    for (const [name, data] of Object.entries(entries)) {
      expect(result[name]).toEqual(data);
    }
  });

  it("recovers an empty file", () => {
    const zip = createZip({ "empty.txt": Buffer.alloc(0) });
    const result = readZip(zip);
    expect(result["empty.txt"]).toEqual(Buffer.alloc(0));
  });

  it("handles unicode filenames", () => {
    const data = Buffer.from("content");
    const zip = createZip({ "日本語.txt": data });
    const result = readZip(zip);
    expect(result["日本語.txt"]).toEqual(data);
  });

  it("handles filenames with path separators", () => {
    const data = Buffer.from("nested");
    const zip = createZip({ "dir/sub/file.txt": data });
    const result = readZip(zip);
    expect(result["dir/sub/file.txt"]).toEqual(data);
  });
});

describe("createZip compression behaviour", () => {
  it("uses DEFLATE for compressible data (method byte 8 in local header)", () => {
    // Highly compressible: 1000 repeated bytes
    const data = Buffer.alloc(1000, 0x41);
    const zip = createZip({ "big.txt": data });
    // Local file header compression method is at offset 8 (uint16le)
    expect(zip.readUInt16LE(8)).toBe(8);
  });

  it("uses STORE for incompressible data (method byte 0 in local header)", () => {
    // Already-compressed random-ish data: use deflateRawSync output directly
    const incompressible = deflateRawSync(Buffer.from("x".repeat(100)));
    const zip = createZip({ "data.bin": incompressible });
    expect(zip.readUInt16LE(8)).toBe(0);
  });

  it("produces a smaller archive for compressible data than raw size", () => {
    const data = Buffer.alloc(10_000, 0x61);
    const zip = createZip({ "big.txt": data });
    expect(zip.length).toBeLessThan(data.length);
  });
});

describe("readZip", () => {
  it("skips directory entries (trailing slash)", () => {
    // Build a zip with a directory entry manually by using createZip then verifying
    // the directory entry is not in the output — createZip never writes them,
    // so test against a zip that has one (constructed by naming a key with /)
    const zip = createZip({ "dir/": Buffer.alloc(0), "dir/file.txt": Buffer.from("hi") });
    const result = readZip(zip);
    expect("dir/" in result).toBe(false);
    expect(result["dir/file.txt"]).toEqual(Buffer.from("hi"));
  });

  it("throws on a buffer that is not a ZIP", () => {
    expect(() => readZip(Buffer.from("not a zip"))).toThrow("Not a valid ZIP file: EOCD record not found");
  });

  it("throws on a buffer that is too short to contain an EOCD", () => {
    expect(() => readZip(Buffer.alloc(10))).toThrow("Not a valid ZIP file: EOCD record not found");
  });

  it("returns an empty object for an empty archive", () => {
    const zip = createZip({});
    const result = readZip(zip);
    expect(result).toEqual({});
  });
});
