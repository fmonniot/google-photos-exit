// Brings the photos from a signed-in Google Photos session into the library folder.
import fs from 'node:fs/promises';
import path from 'node:path';
import { PhotosError, stop } from './errors.js';
import { extensionOf, hasLocation, isText, isZip, startOf, unzip } from './files.js';
import { ALBUMS, DETAILS, Library, TIMELINE, hashFile } from './library.js';
import { isVideoName, safeName, withSuffix } from './names.js';

// Errors about the whole disk rather than one photo: carrying on would fail every photo.
const DISK = {
  ENOSPC: 'The disk is full.', EDQUOT: 'The disk is full.', EROFS: 'This disk cannot be written to.',
  EIO: 'The disk stopped responding. Was it unplugged?', ENXIO: 'The disk stopped responding. Was it unplugged?', ENODEV: 'The disk stopped responding. Was it unplugged?',
};
// So many failures in a row mean that something is wrong with all of them. Do not keep asking Google.
const TOO_MANY = 8;

const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);

/** The day a photo was taken, as the clock showed it where it was taken. */
const localDate = (item) => new Date(item.taken + item.offset);

/** A few photos of every kind, spread over the years, to see whether everything works. */
export function pickSample(items, count) {
  const chosen = new Set();
  const spread = (list, n) => { for (let i = 0; i < Math.min(n, list.length); i += 1) chosen.add(list[Math.floor((i * list.length) / Math.min(n, list.length))]); };
  const quarter = Math.ceil(count / 4);
  // Short videos test the same thing as long ones.
  spread(items.filter((i) => i.video).sort((a, b) => (a.size ?? 0) - (b.size ?? 0)).slice(0, quarter), quarter);
  spread(items.filter((i) => i.live && !i.video), quarter);
  spread(items.filter((i) => i.place && !i.video && !chosen.has(i)), quarter);
  spread(items.filter((i) => !chosen.has(i)), count - chosen.size);
  return items.filter((i) => chosen.has(i));
}

/** Whether this disk can show one file in two folders without using twice the space. */
async function canLink(dir) {
  const a = path.join(dir, 'link-test');
  try {
    await fs.writeFile(a, 'x');
    await fs.link(a, `${a}-2`);
    return true;
  } catch { return false; } finally {
    for (const f of [a, `${a}-2`]) await fs.rm(f, { force: true }).catch(() => {});
  }
}

class Exporter {
  constructor(session, library, { signal, onProgress }) {
    Object.assign(this, { session, library, signal, onProgress });
    this.result = {
      downloaded: 0, already: 0, bytes: 0, albumLinks: 0, failed: [], albumsFailed: [], notMine: 0,
      // Numbers without names or places, for whoever has to find out why something does not work.
      technical: { direct: 0, page: 0, zips: 0, sizeEqual: 0, sizeLarger: 0, sizeUnknown: 0, sizeSmaller: 0, edited: 0, clips: 0, locationKept: 0, locationOnlyAtGoogle: 0, errors: {} },
    };
  }

  countError(detail) {
    const e = this.result.technical.errors;
    e[detail] = (e[detail] ?? 0) + 1;
  }

  /** Google's file, unpacked if needed, and refused if it is not the full-size original. */
  async accept(got, item) {
    const head = await startOf(got.file);
    if (!head.length || isText(head)) throw new PhotosError('item', 'Google sent something that is not a photo', 'not media');
    const zipped = isZip(head);
    const parts = zipped ? await unzip(got.file, this.signal) : [{ file: got.file, name: got.name }];
    for (const p of parts) p.size = (await fs.stat(p.file)).size;
    const size = sum(parts, (p) => p.size);
    const t = this.result.technical;
    if (item.size && size < item.size) {
      t.sizeSmaller += 1;
      throw new PhotosError('item', 'Google sent a smaller version than the original', 'smaller');
    }
    if (zipped) { t.zips += 1; await fs.rm(got.file, { force: true }); }
    if (!item.size) t.sizeUnknown += 1; else if (size === item.size) t.sizeEqual += 1; else t.sizeLarger += 1;
    // The photo first, then its moving part.
    return { zipped, parts: parts.sort((a, b) => isVideoName(a.name ?? '') - isVideoName(b.name ?? '')) };
  }

  /** Everything that belongs to one photo, as files in the incoming folder. */
  async fetch(item) {
    const { session, result: { technical: t } } = this;
    const before = this.doneBytes;
    const options = { onBytes: (n) => { this.doneBytes = before + Math.min(n, item.size ?? n); this.report('downloading'); } };
    const links = await session.links(item.key);
    const direct = links.original ?? links.current ?? (item.video ? links.video : null);
    let main; let problem;
    if (direct) {
      try {
        main = await this.accept(await session.download(direct, options), item);
        t.direct += 1;
      } catch (e) {
        if (e.kind !== 'item') throw e;
        problem = e;
        this.countError(`direct: ${e.detail}`);
      }
    }
    let fromPage = false;
    if (!main) {
      try {
        main = await this.accept(await session.downloadFromPage(item.key, options), item);
        fromPage = true;
        t.page += 1;
      } catch (e) {
        // The first reason says more than "the button did not work either".
        if (problem && (e.kind === 'item' || e.kind === 'offline')) { this.countError(`page: ${e.detail || e.message}`); throw problem; }
        throw e;
      }
    }
    const { parts, zipped } = main;
    const stem = item.name ?? parts[0].name ?? `${item.key.slice(-12)}${extensionOf(await startOf(parts[0].file))}`;
    if (!zipped) parts[0].name = stem;
    const beside = (ending, file, size) => {
      const ext = ending ?? path.extname(stem);
      return { file, size, name: `${stem.slice(0, stem.length - path.extname(stem).length)}${ext}` };
    };
    if (item.live && !zipped) {
      if (!links.clip) throw new PhotosError('item', 'the moving part of this photo is missing', 'no clip');
      const clip = await session.download(links.clip);
      const head = await startOf(clip.file);
      if (!head.length || isText(head)) throw new PhotosError('item', 'the moving part of this photo is missing', 'bad clip');
      parts.push(beside(extensionOf(head) === '.mp4' ? '.mp4' : '.mov', clip.file, (await fs.stat(clip.file)).size));
      t.clips += 1;
    }
    // Google keeps the original next to a photo that was edited. Its size shows whether this is one.
    if (!fromPage && links.original && links.current && links.current !== links.original && !zipped) {
      const edited = await session.download(links.current, { unlessSize: parts[0].size });
      if (edited) {
        const head = await startOf(edited.file);
        if (!head.length || isText(head)) throw new PhotosError('item', 'the edited version of this photo is missing', 'bad edit');
        const extra = isZip(head) ? await unzip(edited.file, this.signal) : [edited];
        for (const [i, x] of extra.entries()) {
          const part = beside(null, x.file, (await fs.stat(x.file)).size);
          part.name = withSuffix(i ? x.name : `${path.basename(part.name, path.extname(part.name))}${extensionOf(await startOf(x.file)) || path.extname(part.name)}`, '-edited');
          parts.push(part);
        }
        t.edited += 1;
      }
    }
    return parts;
  }

  /** Moves the files of one photo to their place, under matching names. */
  async store(item, parts) {
    const { library } = this;
    const date = localDate(item);
    const year = date.getUTCFullYear();
    const relDir = `${TIMELINE}/${year}/${year}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    const unique = [];
    for (const p of parts) {
      const fh = await fs.open(p.file, 'r+');
      try { await fh.sync(); } finally { await fh.close(); }
      p.sha256 = await hashFile(p.file, this.signal);
      if (!unique.some((u) => u.sha256 === p.sha256)) unique.push(p);
      else await fs.rm(p.file, { force: true });
    }
    const located = isVideoName(unique[0].name) ? null : await hasLocation(unique[0].file);
    if (located) this.result.technical.locationKept += 1;
    else if (located === false && item.place) this.result.technical.locationOnlyAtGoogle += 1;
    const dir = library.abs(relDir);
    await fs.mkdir(dir, { recursive: true });
    const names = unique.map((p) => safeName(p.name));
    names.forEach((n, i) => { while (names.findIndex((x) => x.toLowerCase() === names[i].toLowerCase()) < i) names[i] = withSuffix(names[i], '_'); });
    const suffix = await library.freeSuffix(dir, names);
    // The same photo can be in Google Photos twice. One copy here is enough, if all of its files are the same.
    const twin = await library.twin(item.key, unique.map((p) => p.sha256));
    const stored = twin ? [...twin] : [];
    // When a file went missing, only that one goes back, to the place where it was.
    const old = library.photos.get(item.key)?.parts ?? [];
    for (const [i, p] of twin ? [] : unique.entries()) {
      const was = old.find((o) => o.sha256 === p.sha256);
      if (was && await library.isThere(was)) { stored.push(was); continue; }
      const free = was && !await fs.lstat(library.abs(was.path)).catch(() => null);
      const rel = free ? was.path : `${relDir}/${withSuffix(names[i], suffix)}`;
      const when = new Date(item.taken);
      await fs.utimes(p.file, when, when).catch(() => {}); // some disks refuse dates before 1970
      await fs.mkdir(path.dirname(library.abs(rel)), { recursive: true });
      await fs.rename(p.file, library.abs(rel));
      stored.push({ path: rel, size: p.size, sha256: p.sha256 });
    }
    const r = {
      type: 'photo', key: item.key, dedup: item.dedup, taken: new Date(item.taken).toISOString(), year, parts: stored,
      google: { name: item.name, description: item.description, place: item.place, archived: item.archived, offset: item.offset },
    };
    await library.record(r);
    this.result.downloaded += 1;
    this.result.bytes += sum(stored, (p) => p.size);
  }

  report(phase, extra) {
    this.onProgress({ phase, doneBytes: this.doneBytes, totalBytes: this.totalBytes, doneFiles: this.doneFiles, totalFiles: this.totalFiles, ...extra });
  }

  /** Turns errors that end the whole run into clear ones. */
  async fatal(e) {
    if (this.signal?.aborted || (e.kind && e.kind !== 'item')) return e;
    if (DISK[e.code]) return new PhotosError('disk', DISK[e.code], e.code);
    const there = await fs.stat(this.library.detailsDir).then(() => true, () => false);
    return there ? null : new PhotosError('disk', 'The disk stopped responding. Was it unplugged?', e.code);
  }

  async photos(items) {
    this.doneBytes = 0; this.doneFiles = 0;
    this.totalBytes = sum(items, (i) => i.size ?? 0); this.totalFiles = items.length;
    let inARow = 0;
    // The oldest first: what is new since last time then comes at the end, as people expect.
    for (const item of [...items].sort((a, b) => a.taken - b.taken)) {
      this.signal?.throwIfAborted();
      const before = this.doneBytes;
      try {
        if (await this.library.find(item.key)) this.result.already += 1;
        else { await this.store(item, await this.fetch(item)); inARow = 0; }
      } catch (e) {
        let error = e;
        if (e.kind === 'offline') {
          // Perhaps only this one photo is unavailable. If the website does not answer either, this throws.
          await this.session.check();
          error = new PhotosError('item', 'Google did not send this file', e.detail || 'gave up');
        }
        const end = await this.fatal(error);
        if (end) throw end;
        this.countError(error.detail || error.code || error.message);
        this.result.failed.push({ name: item.name ?? 'Unnamed photo', taken: new Date(item.taken).toISOString(), message: error.message, url: `https://photos.google.com/photo/${item.key}` });
        inARow += 1;
        if (inARow >= TOO_MANY) throw stop('changed', error.detail || error.message);
      } finally {
        for (const f of await fs.readdir(this.library.incoming).catch(() => [])) await fs.rm(path.join(this.library.incoming, f), { force: true }).catch(() => {});
      }
      this.doneBytes = before + (item.size ?? 0);
      this.doneFiles += 1;
      this.report('downloading');
    }
  }

  async albums() {
    const { library, session, result } = this;
    // The same photo can have a different key inside an album.
    const byDedup = new Map([...library.photos.values()].filter((r) => r.dedup).map((r) => [r.dedup, r]));
    const albums = await session.albums();
    for (const [i, album] of albums.entries()) {
      this.onProgress({ phase: 'albums', doneFiles: i, totalFiles: albums.length });
      let items;
      try { items = await session.albumItems(album); } catch (e) {
        if (e.kind !== 'item') throw e;
        this.countError(`album: ${e.detail}`);
        result.albumsFailed.push(album.title);
        continue;
      }
      for (const x of items) {
        const r = library.photos.get(x.key) ?? byDedup.get(x.dedup);
        if (!r) { result.notMine += 1; continue; }
        if (!library.albumLinks.has(`${album.title}|${r.key}`)) await this.link(album.title, r);
      }
    }
  }

  async link(album, r) {
    const { library } = this;
    const rel = `${ALBUMS}/${safeName(album)}`;
    const dir = library.abs(rel);
    await fs.mkdir(dir, { recursive: true });
    const names = r.parts.map((p) => path.posix.basename(p.path));
    const suffix = await library.freeSuffix(dir, names);
    const paths = [];
    for (const [i, p] of r.parts.entries()) {
      const from = library.abs(p.path);
      const to = `${rel}/${withSuffix(names[i], suffix)}`;
      try { await fs.link(from, library.abs(to)); } catch (e) {
        if (DISK[e.code]) throw e;
        await fs.copyFile(from, library.abs(to), fs.constants.COPYFILE_EXCL);
        const st = await fs.stat(from);
        await fs.utimes(library.abs(to), st.atime, st.mtime).catch(() => {});
      }
      paths.push(to);
    }
    await library.record({ type: 'album', album, key: r.key, paths });
    this.result.albumLinks += 1;
  }
}

/** Bytes still to be written, given what the folder already holds. */
export async function spaceNeeded(items, library, albums) {
  let bytes = 0;
  for (const i of items) if (!await library.find(i.key)) bytes += i.size ?? 0;
  // Without links, every album holds real copies. We only learn later how many, so be careful.
  return albums && bytes && !await canLink(library.detailsDir) ? bytes * 2 : bytes;
}

/** sample: how many photos to try, or null for all of them. */
export async function exportPhotos(session, items, dest, { albums = true, sample = null, signal, onProgress = () => {} } = {}) {
  const library = await Library.open(dest);
  try {
    const chosen = sample ? pickSample(items, sample) : items;
    const need = await spaceNeeded(chosen, library, albums && !sample);
    const s = await fs.statfs(dest);
    const free = s.bavail * s.bsize;
    if (need + 500e6 > free) return { kind: 'space', need: need + 500e6, free };

    await session.saveTo(library.incoming);
    const ex = new Exporter(session, library, { signal, onProgress });
    const { result } = ex;
    let error = null;
    try {
      await ex.photos(chosen);
      if (albums && !sample) await ex.albums();
    } catch (e) { error = await ex.fatal(e) ?? e; }
    const missing = [];
    if (!error) for (const i of chosen) if (!await library.find(i.key)) missing.push(i.key);
    Object.assign(result, {
      kind: 'done', found: items.length, tried: chosen.length, sample: Boolean(sample), total: library.photos.size, years: library.totalsByYear(),
      verdict: error || missing.length || result.failed.length || result.albumsFailed.length || !items.length ? 'problems' : sample ? 'sample' : 'complete',
    });
    await writeReport(library, result, error).catch(() => {});
    if (error) throw error;
    return result;
  } finally { await library.close(); }
}

async function writeReport(library, r, error) {
  const lines = [
    `Google Photos Exit, ${new Date().toLocaleString('en')}`, '',
    `Photos and videos in Google Photos: ${r.found}`, r.sample ? `This was a try with ${r.tried} of them.` : null,
    `Downloaded now: ${r.downloaded}`, `Already in this folder: ${r.already}`, `Total in this folder: ${r.total}`,
    r.notMine ? `Photos in albums that are not in your own library: ${r.notMine}` : null, '',
    error ? `Stopped early: ${error.message}\n` : null,
    r.verdict === 'complete' ? 'Everything was downloaded and checked.\n' : null,
  ];
  const list = (title, rows) => { if (rows.length) lines.push(title, ...rows.map((x) => `  ${x}`), ''); };
  list('Photos that could not be downloaded:', r.failed.map((f) => `${f.name} (${f.taken.slice(0, 10)}): ${f.message}. ${f.url}`));
  list('Albums that could not be read:', r.albumsFailed);
  const { errors, ...counts } = r.technical;
  if (error) errors[`stopped: ${error.kind ?? error.code ?? error.message} ${error.detail ?? ''}`.trim()] = 1;
  const technical = [
    'Technical details. There are no names, places or addresses in this part, so it is safe to share.',
    `  system: ${process.platform} ${process.arch}`, `  found: ${r.found}, tried: ${r.tried}, downloaded: ${r.downloaded}, failed: ${r.failed.length}`,
    ...Object.entries(counts).map(([k, v]) => `  ${k}: ${v}`), ...Object.entries(errors).map(([k, v]) => `  error ${v} x ${k}`),
  ];
  await fs.writeFile(path.join(library.detailsDir, 'last report.txt'), `${[...lines.filter((l) => l !== null), ...technical].join('\n')}\n`);
}

export { DETAILS };
