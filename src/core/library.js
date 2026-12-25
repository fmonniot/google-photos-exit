// The folder on the user's computer, and the record of what we put in it.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const TIMELINE = 'Photos by date';
export const ALBUMS = 'Albums';
export const TRASHED = 'Deleted in Google Photos';
export const LOCKED = 'Locked folder';
export const DETAILS = 'Photo details (keep)';
const RECORDS = 'photos.jsonl';

export async function hashFile(file, signal) {
  const h = createHash('sha256');
  for await (const c of createReadStream(file, { highWaterMark: 1 << 20, signal })) h.update(c);
  return h.digest('hex');
}

const exists = (p) => fs.lstat(p).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });

export class Library {
  static async open(root) {
    const lib = new Library(root);
    await fs.mkdir(lib.detailsDir, { recursive: true });
    await fs.rm(lib.incoming, { force: true });
    let text = '';
    try { text = await fs.readFile(lib.recordsFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of text.split('\n')) {
      let r;
      // A crash can leave half a line at the end; that photo is simply copied again.
      try { r = JSON.parse(line); } catch { continue; }
      if (r.type === 'photo') lib.photos.set(r.key, r);
      else if (r.type === 'album') lib.albumLinks.set(`${r.album}|${r.key}`, r);
    }
    lib.log = await fs.open(lib.recordsFile, 'a');
    if (text && !text.endsWith('\n')) await lib.log.write('\n');
    return lib;
  }

  constructor(root) {
    this.root = root;
    this.detailsDir = path.join(root, DETAILS);
    this.recordsFile = path.join(this.detailsDir, RECORDS);
    this.incoming = path.join(this.detailsDir, 'incoming.part');
    this.photos = new Map();
    this.albumLinks = new Map();
  }

  abs(rel) { return path.join(this.root, ...rel.split('/')); }

  /** The record of a photo we already have, if its file is still there with the right size. */
  async find(key) {
    const r = this.photos.get(key);
    if (!r) return null;
    const st = await fs.stat(this.abs(r.path)).catch(() => null);
    return st?.isFile() && st.size === r.size ? r : null;
  }

  async record(r) {
    await this.log.write(`${JSON.stringify(r)}\n`);
    if (r.type === 'photo') this.photos.set(r.key, r);
    else this.albumLinks.set(`${r.album}|${r.key}`, r);
  }

  /** Adds " (2)", " (3)"... to every name of a group until none of them is taken. */
  async freeSuffix(dir, names) {
    for (let n = 1; ; n += 1) {
      const suffix = n === 1 ? '' : ` (${n})`;
      const taken = await Promise.all(names.map((x) => exists(path.join(dir, withSuffix(x, suffix)))));
      if (!taken.includes(true)) return suffix;
    }
  }

  async totalsByYear() {
    const years = new Map();
    for (const r of this.photos.values()) {
      const y = r.taken ? new Date(r.taken).getFullYear() : null;
      const t = years.get(y) ?? { year: y, count: 0, bytes: 0 };
      t.count += 1; t.bytes += r.size;
      years.set(y, t);
    }
    return [...years.values()].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
  }

  /** Reads every photo again and compares it with the fingerprint taken when it was copied. */
  async verify({ signal, onProgress = () => {} } = {}) {
    const all = [...this.photos.values()];
    const total = all.reduce((s, r) => s + r.size, 0);
    const problems = [];
    let done = 0;
    for (const [i, r] of all.entries()) {
      signal?.throwIfAborted();
      let state = 'ok';
      try {
        if (await hashFile(this.abs(r.path), signal) !== r.sha256) state = 'changed';
      } catch (e) {
        if (signal?.aborted) throw e;
        state = e.code === 'ENOENT' ? 'missing' : 'unreadable';
      }
      if (state !== 'ok') problems.push({ path: r.path, state });
      done += r.size;
      onProgress({ phase: 'verifying', doneBytes: done, totalBytes: total, doneFiles: i + 1, totalFiles: all.length });
    }
    return { checked: all.length, problems };
  }

  async close() {
    await this.log.sync().catch(() => {});
    await this.log.close();
  }
}

export function withSuffix(name, suffix) {
  const ext = path.extname(name);
  return name.slice(0, name.length - ext.length) + suffix + ext;
}
