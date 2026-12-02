// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Minimal STORE-only (uncompressed) ZIP writer. Its inputs are images and PDFs,
 * which are already compressed, so deflate would cost CPU for ~0 gain. Entries
 * are kept as Blob parts (the browser may page them to disk), so a 300-page
 * export never needs one giant contiguous buffer. Dependency-free.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

interface Entry { name: Uint8Array; crc: number; size: number; offset: number }

/** Make each name unique inside the archive (`a.png`, `a (2).png`, …). */
function uniqueName(name: string, taken: Set<string>): string {
  let n = name;
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = name.replace(/(\.[^.]*)?$/, (ext) => ` (${i})${ext ?? ''}`);
  taken.add(n.toLowerCase());
  return n;
}

export class ZipStoreWriter {
  private parts: BlobPart[] = [];
  private entries: Entry[] = [];
  private offset = 0;
  private taken = new Set<string>();
  private dosTime: number;
  private dosDate: number;

  constructor(now = new Date()) {
    this.dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    this.dosDate = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  }

  get count(): number { return this.entries.length; }

  add(fileName: string, data: Uint8Array): void {
    if (this.offset + data.length > 0xfffffff0) throw new Error('The ZIP would be larger than 4 GB. Export fewer pages at a time.');
    const name = new TextEncoder().encode(uniqueName(fileName, this.taken));
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true); // version needed
    h.setUint16(6, 0x0800, true); // UTF-8 names
    h.setUint16(8, 0, true); // STORE
    h.setUint16(10, this.dosTime, true);
    h.setUint16(12, this.dosDate, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true);
    h.setUint16(28, 0, true);
    this.parts.push(h.buffer, name.slice().buffer, data.slice().buffer);
    this.entries.push({ name, crc, size: data.length, offset: this.offset });
    this.offset += 30 + name.length + data.length;
  }

  finish(): Blob {
    const start = this.offset;
    let cdSize = 0;
    for (const e of this.entries) {
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true);
      c.setUint16(12, this.dosTime, true);
      c.setUint16(14, this.dosDate, true);
      c.setUint32(16, e.crc, true);
      c.setUint32(20, e.size, true);
      c.setUint32(24, e.size, true);
      c.setUint16(28, e.name.length, true);
      c.setUint32(42, e.offset, true);
      this.parts.push(c.buffer, e.name.slice().buffer);
      cdSize += 46 + e.name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.entries.length, true);
    end.setUint16(10, this.entries.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, start, true);
    this.parts.push(end.buffer);
    const blob = new Blob(this.parts, { type: 'application/zip' });
    this.parts = [];
    return blob;
  }
}
