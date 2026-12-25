import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';

export const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'gpe-test-'));

/** files: { "Photos from 2019/IMG.jpg": Buffer | string | object(JSON) } */
export async function makeZip(file, files, { root = 'Takeout/Google Photos' } = {}) {
  const zip = new yazl.ZipFile();
  for (const [name, body] of Object.entries(files)) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    zip.addBuffer(data, name.startsWith('Takeout/') ? name : `${root}/${name}`, { compress: !Buffer.isBuffer(body) });
  }
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(file));
  return file;
}

export const sidecar = (title, iso, extra = {}) => ({
  title, description: '', photoTakenTime: { timestamp: String(Date.parse(iso) / 1000) }, url: `https://photos.google.com/photo/${title}`, ...extra,
});

/** The smallest JPEG header that carries a DateTimeOriginal, e.g. "2015:03:04 10:20:30". */
export function jpegWithDate(date, filler = '') {
  const t = Buffer.alloc(8 + 18 + 18 + 20);
  t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(1, 8); t.writeUInt16LE(0x8769, 10); t.writeUInt16LE(4, 12); t.writeUInt32LE(1, 14); t.writeUInt32LE(26, 18);
  t.writeUInt16LE(1, 26); t.writeUInt16LE(0x9003, 28); t.writeUInt16LE(2, 30); t.writeUInt32LE(20, 32); t.writeUInt32LE(44, 36);
  t.write(`${date}\0`, 44, 'latin1');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, body, Buffer.from([0xff, 0xd9]), Buffer.from(filler)]);
}

export async function tree(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await tree(p, base)); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}
