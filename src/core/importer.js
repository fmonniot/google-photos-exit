// Copies the planned photos into the library, checking every byte.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import exifr from 'exifr';
import { ALBUMS, LOCKED, Library, TIMELINE, TRASHED, hashFile, withSuffix } from './library.js';
import { dateFromName, isImageName, safeName } from './names.js';
import { takenDate } from './plan.js';

// Errors about the whole disk rather than one photo: carrying on would fail every photo.
const FATAL = new Set(['ENOSPC', 'EROFS', 'EIO', 'ENXIO', 'ENODEV', 'EDQUOT']);

export class DiskError extends Error {
  constructor(cause) {
    super({
      ENOSPC: 'The disk is full.', EDQUOT: 'The disk is full.', EROFS: 'This disk cannot be written to.',
    }[cause.code] ?? 'The disk stopped responding. Was it unplugged?');
    this.code = cause.code;
    this.name = 'DiskError';
  }
}

class CopyError extends Error {}

async function writeChecked(copy, target, signal, onBytes) {
  const { entry } = copy;
  const sha = createHash('sha256');
  let crc = 0;
  let size = 0;
  const out = await fs.open(target, 'w');
  try {
    let stream;
    try { stream = await entry.archive.stream(entry); } catch (e) { throw new CopyError(e.message); }
    const it = stream[Symbol.asyncIterator]();
    try {
      for (;;) {
        signal?.throwIfAborted();
        let step;
        // Failures to read belong to this download; failures to write belong to the disk.
        try { step = await it.next(); } catch (e) { throw new CopyError(e.message); }
        if (step.done) break;
        const chunk = step.value;
        crc = crc32(chunk, crc);
        sha.update(chunk);
        size += chunk.length;
        for (let off = 0; off < chunk.length;) off += (await out.write(chunk, off)).bytesWritten;
        onBytes(chunk.length);
      }
    } finally { stream.destroy(); }
    if ((crc >>> 0) !== entry.crc || size !== entry.size) throw new CopyError('damaged inside the download');
    await out.sync();
  } finally { await out.close(); }
  const digest = sha.digest('hex');
  if (await hashFile(target, signal) !== digest) throw new CopyError('the copy did not match the original');
  return digest;
}

async function hashEntry(entry, signal) {
  const sha = createHash('sha256');
  for await (const c of await entry.archive.stream(entry)) { signal?.throwIfAborted(); sha.update(c); }
  return sha.digest('hex');
}

async function findDate(copies, file) {
  for (const c of copies) { const d = takenDate(c.sidecar); if (d) return { date: d, from: 'google' }; }
  if (isImageName(copies[0].base)) {
    try {
      // Read the file ourselves: exifr leaves files open, and Windows then refuses to move them.
      const { size } = await fs.stat(file);
      const x = size > 100 * 1024 * 1024 ? null : await exifr.parse(await fs.readFile(file), ['DateTimeOriginal', 'CreateDate']);
      const d = x?.DateTimeOriginal ?? x?.CreateDate;
      if (d instanceof Date && !Number.isNaN(+d) && d.getFullYear() > 1800) return { date: d, from: 'photo' };
    } catch { /* no readable date inside this file */ }
  }
  for (const c of copies) { const d = dateFromName(c.base); if (d) return { date: d, from: 'name' }; }
  const year = copies.find((c) => c.folder.year)?.folder.year;
  if (year) return { date: new Date(year, 0, 1, 12), from: 'year' };
  return { date: null, from: 'unknown' };
}

function folderFor(copies, date, from) {
  const inBin = copies[0].folder.special === 'trash' || copies.some((c) => c.sidecar?.trashed === true);
  if (copies[0].folder.special === 'locked') return LOCKED;
  if (inBin) return TRASHED;
  if (!date) return `${TIMELINE}/Unknown date`;
  const y = String(date.getFullYear());
  return from === 'year' ? `${TIMELINE}/${y}/${y} (month unknown)` : `${TIMELINE}/${y}/${y}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** Whether this disk can show one file in two folders without using twice the space. */
export async function canLink(dir) {
  const a = path.join(dir, `.link-test-${process.pid}`);
  const b = `${a}-b`;
  try {
    await fs.writeFile(a, 'x');
    await fs.link(a, b);
    return true;
  } catch { return false; } finally {
    await fs.rm(a, { force: true }).catch(() => {});
    await fs.rm(b, { force: true }).catch(() => {});
  }
}

/** Bytes still to be written, given what the library already holds. */
export async function spaceNeeded(plan, library, albums) {
  const linkable = !albums || await canLink(library.detailsDir);
  let bytes = 0;
  for (const item of plan.items) {
    if (!await library.find(item.key)) bytes += item.size;
    if (!linkable) bytes += item.size * item.albums.filter((a) => !library.albumLinks.has(`${a}|${item.key}`)).length;
  }
  return bytes;
}

export async function importPlan(plan, root, { albums = true, expectedParts = null, signal, onProgress = () => {} } = {}) {
  const library = await Library.open(root);
  const result = { copied: 0, already: 0, copiedBytes: 0, albumLinks: 0, failed: [], guessedDates: 0, unknownDates: 0 };
  const suffixes = new Map();
  let doneBytes = 0;
  let doneFiles = 0;
  const report = (current) => onProgress({ phase: 'copying', doneBytes, totalBytes: plan.totalBytes, doneFiles, totalFiles: plan.items.length, current });

  const place = async (relDir, wanted, groupKey, groupNames) => {
    const dir = library.abs(relDir);
    await fs.mkdir(dir, { recursive: true });
    const sk = `${groupKey}|${relDir}`;
    // Photo, video and edited version of one shot keep matching names.
    if (!suffixes.has(sk)) suffixes.set(sk, await library.freeSuffix(dir, groupNames));
    let name = withSuffix(wanted, suffixes.get(sk));
    if (await library.freeSuffix(dir, [name]) !== '') name = withSuffix(wanted, await library.freeSuffix(dir, [wanted]));
    return `${relDir}/${name}`;
  };

  const importOne = async (item, copies, key) => {
    const known = await library.find(key);
    if (known) {
      if (copies.some((c) => c.base === known.name) || await hashEntry(copies[0].entry, signal) === known.sha256) {
        result.already += 1;
        doneBytes += item.size;
        return known;
      }
      return importOne(item, copies, `${key}-${await hashEntry(copies[0].entry, signal)}`);
    }
    const before = doneBytes;
    let sha256;
    let error;
    for (const copy of copies) {
      doneBytes = before;
      try {
        sha256 = await writeChecked(copy, library.incoming, signal, (n) => { doneBytes += n; report(copy.base); });
        break;
      } catch (e) {
        if (!(e instanceof CopyError)) throw e;
        error = e;
      }
    }
    if (!sha256) throw error;
    const { date, from } = await findDate(copies, library.incoming);
    const main = copies[0];
    const relDir = folderFor(copies, date, from);
    const names = (plan.groups.get(main.group) ?? [main.base]).map(safeName);
    const rel = await place(relDir, safeName(main.base), main.group, names);
    if (date) await fs.utimes(library.incoming, date, date).catch(() => {}); // some disks refuse dates before 1970
    await fs.rename(library.incoming, library.abs(rel));
    const r = {
      type: 'photo', key, path: rel, name: main.base, size: item.size, sha256, taken: date?.toISOString() ?? null, dateFrom: from,
      google: copies.find((c) => c.sidecar)?.sidecar ?? null,
    };
    await library.record(r);
    result.copied += 1;
    result.copiedBytes += item.size;
    if (from === 'unknown') result.unknownDates += 1;
    else if (from !== 'google' && from !== 'photo') result.guessedDates += 1;
    return r;
  };

  const addToAlbums = async (item, r, names) => {
    for (const album of names) {
      if (library.albumLinks.has(`${album}|${r.key}`)) continue;
      const dir = `${ALBUMS}/${safeName(album)}`;
      const main = item.copies[0];
      const rel = await place(dir, safeName(main.base), main.group, (plan.groups.get(main.group) ?? [main.base]).map(safeName));
      const from = library.abs(r.path);
      try {
        await fs.link(from, library.abs(rel));
      } catch (e) {
        if (FATAL.has(e.code)) throw e;
        await fs.copyFile(from, library.abs(rel), fs.constants.COPYFILE_EXCL);
        const st = await fs.stat(from);
        await fs.utimes(library.abs(rel), st.atime, st.mtime).catch(() => {});
      }
      await library.record({ type: 'album', key: r.key, album, path: rel });
      result.albumLinks += 1;
    }
  };

  try {
    // Reading each zip from start to end is much faster on ordinary disks.
    const order = new Map(plan.archives.map((a, i) => [a, i]));
    const items = [...plan.items].sort((a, b) => {
      const x = a.copies[0].entry; const y = b.copies[0].entry;
      return order.get(x.archive) - order.get(y.archive) || x.raw.relativeOffsetOfLocalHeader - y.raw.relativeOffsetOfLocalHeader;
    });
    for (const item of items) {
      signal?.throwIfAborted();
      report(item.copies[0].base);
      try {
        const r = await importOne(item, item.copies, item.key);
        // Same size and checksum is almost certainly the same photo. Almost is not enough here.
        for (const c of item.copies) {
          if (c.base === r.name || c.sidecar?.title === r.google?.title) continue;
          let h = r.sha256;
          try { h = await hashEntry(c.entry, signal); } catch (e) { if (signal?.aborted) throw e; }
          if (h !== r.sha256) await importOne(item, [c], `${item.key}-${h}`);
        }
        if (albums && !r.path.startsWith(LOCKED) && !r.path.startsWith(TRASHED)) await addToAlbums(item, r, item.albums);
      } catch (e) {
        if (signal?.aborted) throw e;
        const gone = await fs.stat(library.detailsDir).then(() => false, () => true);
        if (FATAL.has(e.code) || gone) throw new DiskError(e);
        result.failed.push({ name: item.copies[0].base, archive: item.copies[0].entry.archive.name, message: e.message });
      }
      doneFiles += 1;
    }

    Object.assign(result, {
      missing: plan.missing, badArchives: plan.badArchives.map(({ name, message }) => ({ name, message })), missingParts: plan.missingParts,
      badSidecars: plan.badSidecars.length, partCount: plan.partCount, expectedParts,
      found: plan.items.length, total: library.photos.size, years: await library.totalsByYear(),
    });
    result.verdict = verdict(result);
    await writeReport(library, result);
    return result;
  } finally {
    await fs.rm(library.incoming, { force: true }).catch(() => {});
    await library.close().catch(() => {});
  }
}

/** "complete" only if nothing at all suggests that a photo is missing. */
export function verdict(r) {
  if (r.failed.length || r.missing.length || r.badArchives.length || r.missingParts.length || r.badSidecars) return 'problems';
  if (r.found === 0) return 'problems';
  if (r.expectedParts === null) return 'unconfirmed';
  return r.expectedParts === r.partCount ? 'complete' : 'problems';
}

async function writeReport(library, r) {
  const lines = [
    `Google Photos Exit, ${new Date().toLocaleString()}`, '',
    `New photos and videos copied: ${r.copied}`, `Already in this folder: ${r.already}`, `Total in this folder: ${r.total}`,
    `Google downloads read: ${r.partCount}${r.expectedParts === null ? '' : ` of ${r.expectedParts}`}`, '',
  ];
  const list = (title, rows) => { if (rows.length) lines.push(title, ...rows.map((x) => `  ${x}`), ''); };
  list('Downloads that could not be read:', r.badArchives.map((a) => `${a.name}: ${a.message}`));
  list('Downloads that are missing:', r.missingParts);
  list('Photos that could not be copied:', r.failed.map((f) => `${f.name} in ${f.archive}: ${f.message}`));
  list('Photos Google described but did not include:', r.missing.map((m) => `${m.title} (${m.folder})${m.url ? ` ${m.url}` : ''}`));
  if (r.badSidecars) lines.push(`Descriptions from Google that could not be read: ${r.badSidecars}`, '');
  if (r.verdict === 'complete') lines.push('Everything in the downloads was copied and checked.');
  await fs.writeFile(path.join(library.detailsDir, 'last report.txt'), `${lines.join('\n')}\n`);
}
