import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';

export const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'gpe-test-'));

export async function zipOf(files) {
  const zip = new yazl.ZipFile();
  for (const [name, data] of Object.entries(files)) zip.addBuffer(data, name, { compress: false });
  zip.end();
  const chunks = [];
  for await (const c of zip.outputStream) chunks.push(c);
  return Buffer.concat(chunks);
}

/** A tiny JPEG header, with a location if asked. */
export function jpeg(filler = '', { gps = false } = {}) {
  const t = Buffer.alloc(8 + 18 + 54 + 48);
  t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(1, 8); t.writeUInt16LE(0x8825, 10); t.writeUInt16LE(4, 12); t.writeUInt32LE(1, 14); t.writeUInt32LE(26, 18);
  t.writeUInt16LE(4, 26);
  [[1, 2, 2, 0x4e], [2, 5, 3, 80], [3, 2, 2, 0x45], [4, 5, 3, 104]].forEach(([tag, type, count, value], i) => {
    const o = 28 + i * 12;
    t.writeUInt16LE(tag, o); t.writeUInt16LE(type, o + 2); t.writeUInt32LE(count, o + 4); t.writeUInt32LE(value, o + 8);
  });
  [48, 51, 24, 2, 21, 7].forEach((n, i) => { t.writeUInt32LE(n, 80 + i * 8); t.writeUInt32LE(1, 84 + i * 8); });
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), gps ? Buffer.concat([Buffer.from([0xff, 0xe1]), len, body]) : Buffer.alloc(0), Buffer.from([0xff, 0xd9]), Buffer.from(filler)]);
}
export const video = (filler) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypqt  '), Buffer.from(filler)]);

export async function tree(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await tree(p, base)); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}
