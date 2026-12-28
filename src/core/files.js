// Looks at downloaded files: what they are, and whether they are complete.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { crc32 } from 'node:zlib';
import exifr from 'exifr';
import yauzl from 'yauzl';
import { PhotosError } from './errors.js';

export async function startOf(file) {
  const fh = await fs.open(file, 'r');
  try { const { buffer, bytesRead } = await fh.read(Buffer.alloc(64), 0, 64, 0); return buffer.subarray(0, bytesRead); } finally { await fh.close(); }
}

export const isZip = (head) => head.length > 4 && head.readUInt32LE(0) === 0x04034b50;
/** Whether this is text, such as an error page, instead of a photo or video. */
export const isText = (head) => /^(?:\uFEFF|\s)*(<!doctype|<html|<\?xml|<head|\{|\)\]\}')/i.test(head.toString('utf8'));

/** The ending that fits the content, for the rare photo whose name Google does not tell us. */
export function extensionOf(head) {
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg';
  if (head.toString('latin1', 1, 4) === 'PNG') return '.png';
  if (head.toString('latin1', 0, 3) === 'GIF') return '.gif';
  if (head.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  if (head.toString('latin1', 4, 8) === 'ftyp') {
    const brand = head.toString('latin1', 8, 12);
    if (/^(hei|mif1|msf1)/.test(brand)) return '.heic';
    if (brand === 'avif') return '.avif';
    return brand === 'qt  ' ? '.mov' : '.mp4';
  }
  return '';
}

/** Whether a photo has its location inside the file. Null when this kind of file cannot be read. */
export async function hasLocation(file) {
  try {
    // Read the file ourselves: exifr leaves files open, and Windows then refuses to move them.
    const { size } = await fs.stat(file);
    if (size > 100 * 1024 * 1024) return null;
    const gps = await exifr.gps(await fs.readFile(file));
    return Number.isFinite(gps?.latitude) && Number.isFinite(gps?.longitude);
  } catch { return null; }
}

/** Unpacks a zip next to itself, checking every byte. Gives [{ file, name }]. */
export async function unzip(file, signal) {
  const damaged = (e) => new PhotosError('item', 'the download was damaged', `zip ${e?.message ?? e}`);
  let zip;
  try { zip = await yauzl.openPromise(file); } catch (e) { throw damaged(e); }
  const out = [];
  try {
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const name = entry.fileName.split(/[\\/]/).pop();
      if (!name || entry.fileName.startsWith('__MACOSX/')) continue;
      const target = `${file}-${out.length}`;
      let crc = 0; let size = 0;
      const check = new Transform({ transform(c, _e, done) { crc = crc32(c, crc); size += c.length; done(null, c); } });
      await pipeline(await zip.openReadStreamPromise(entry), check, createWriteStream(target), { signal });
      if (crc >>> 0 !== entry.crc32 || size !== entry.uncompressedSize) throw damaged('checksum');
      out.push({ file: target, name: path.posix.basename(name) });
    }
  } catch (e) {
    if (signal?.aborted || e.kind || ['ENOSPC', 'EDQUOT', 'EIO'].includes(e.code)) throw e;
    throw damaged(e);
  } finally { zip.close(); }
  if (!out.length) throw damaged('empty');
  return out;
}
