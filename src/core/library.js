// The folder on the person's computer, and the record of what we put in it.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withSuffix } from './names.js';

export const TIMELINE = 'Photos by date';
export const ALBUMS = 'Albums';
export const DETAILS = 'Photo details (keep)';
const RECORDS = 'photos.jsonl';

export async function hashFile(file, signal) {
  const h = createHash('sha256');
  for await (const c of createReadStream(file, { highWaterMark: 1 << 20, signal })) h.update(c);
  return h.digest('hex');
}

const exists = (p) => fs.lstat(p).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });

/**
 * One line of the record is either
 * { type: 'photo', key, dedup, taken, year, parts: [{ path, size, sha256 }], google } or
 * { type: 'album', album, key, paths }.
 * A photo has several parts when it is a live photo or was edited in Google Photos.
 */
export class Library {
  static async open(root) {
    const lib = new Library(root);
    await fs.rm(lib.incoming, { recursive: true, force: true });
    await fs.mkdir(lib.incoming, { recursive: true });
    let text = '';
    try { text = await fs.readFile(lib.recordsFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of text.split('\n')) {
      let r;
      // A crash can leave half a line at the end; that photo is simply downloaded again.
      try { r = JSON.parse(line); } catch { continue; }
      if (r.type === 'photo' && Array.isArray(r.parts)) lib.#remember(r);
      else if (r.type === 'album' && Array.isArray(r.paths)) lib.albumLinks.set(`${r.album}|${r.key}`, r);
    }
    lib.log = await fs.open(lib.recordsFile, 'a');
    if (text && !text.endsWith('\n')) await lib.log.write('\n');
    return lib;
  }

  constructor(root) {
    this.root = root;
    this.detailsDir = path.join(root, DETAILS);
    this.recordsFile = path.join(this.detailsDir, RECORDS);
    this.incoming = path.join(this.detailsDir, 'incoming');
    this.photos = new Map();
    this.byContent = new Map();
    this.albumLinks = new Map();
  }

  #remember(r) {
    this.photos.set(r.key, r);
    for (const p of r.parts) this.byContent.set(p.sha256, r);
  }

  abs(rel) { return path.join(this.root, ...rel.split('/')); }

  async isThere(part) {
    const st = await fs.stat(this.abs(part.path)).catch(() => null);
    return Boolean(st?.isFile() && st.size === part.size);
  }

  /** The record of a photo we already have, if all its files are still there with the right size. */
  async find(key) {
    const r = this.photos.get(key);
    if (!r) return null;
    for (const p of r.parts) if (!await this.isThere(p)) return null;
    return r;
  }

  /** The files of another photo with exactly this content, if we already have one. */
  async twin(key, hashes) {
    const r = this.byContent.get(hashes[0]);
    if (!r || r.key === key || !hashes.every((h) => r.parts.some((p) => p.sha256 === h))) return null;
    return (await this.find(r.key))?.parts ?? null;
  }

  async record(r) {
    await this.log.write(`${JSON.stringify(r)}\n`);
    if (r.type === 'photo') this.#remember(r);
    else this.albumLinks.set(`${r.album}|${r.key}`, r);
  }

  /** Finds an ending, "" or " (2)" and so on, with which none of these names is taken in this folder. */
  async freeSuffix(dir, names) {
    for (let n = 1; ; n += 1) {
      const suffix = n === 1 ? '' : ` (${n})`;
      const taken = await Promise.all(names.map((x) => exists(path.join(dir, withSuffix(x, suffix)))));
      if (!taken.includes(true)) return suffix;
    }
  }

  totalsByYear() {
    const years = new Map();
    for (const r of this.photos.values()) {
      const t = years.get(r.year) ?? { year: r.year, count: 0, bytes: 0 };
      t.count += 1;
      t.bytes += r.parts.reduce((s, p) => s + p.size, 0);
      years.set(r.year, t);
    }
    return [...years.values()].sort((a, b) => a.year - b.year);
  }

  /** Reads every file again and compares it with the fingerprint taken when it was downloaded. */
  async verify({ signal, onProgress = () => {} } = {}) {
    const all = [...new Map([...this.photos.values()].flatMap((r) => r.parts).map((p) => [p.path, p])).values()];
    const total = all.reduce((s, p) => s + p.size, 0);
    const problems = [];
    let done = 0;
    for (const [i, p] of all.entries()) {
      signal?.throwIfAborted();
      let state = 'ok';
      try {
        if (await hashFile(this.abs(p.path), signal) !== p.sha256) state = 'changed';
      } catch (e) {
        if (signal?.aborted) throw e;
        state = e.code === 'ENOENT' ? 'missing' : 'unreadable';
      }
      if (state !== 'ok') problems.push({ path: p.path, state });
      done += p.size;
      onProgress({ phase: 'verifying', doneBytes: done, totalBytes: total, doneFiles: i + 1, totalFiles: all.length });
    }
    return { checked: all.length, problems };
  }

  async close() {
    await fs.rm(this.incoming, { recursive: true, force: true }).catch(() => {});
    await this.log.sync().catch(() => {});
    await this.log.close().catch(() => {});
  }
}
