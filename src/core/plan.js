// Reads every zip and works out what each file is, before anything is copied.
import path from 'node:path';
import { Archive } from './archive.js';
import { SidecarMatcher, isPhotosRootName, knownYearFolder, parseArchiveName, specialFolder, yearInName } from './names.js';

const throwIfAborted = (signal) => signal?.throwIfAborted();

export function takenDate(sidecar) {
  const t = sidecar?.photoTakenTime?.timestamp;
  if (t === undefined || t === null || String(t).trim() === '' || Number(t) === 0) return null;
  const d = new Date(Number(t) * 1000);
  const y = d.getFullYear();
  return y >= 1800 && y <= new Date().getFullYear() + 1 ? d : null;
}

const isPhotoSidecar = (j) => Boolean(j && typeof j === 'object' && j.photoTakenTime);
const albumTitle = (j) => {
  if (!j || typeof j !== 'object' || j.photoTakenTime) return null;
  const a = j.albumData ?? j;
  return typeof a.title === 'string' ? a.title : null;
};

/** Which numbered parts are missing between 1 and the highest one we have. */
export function findMissingParts(names) {
  const sets = new Map();
  for (const n of names) {
    const p = parseArchiveName(n);
    if (!p) continue;
    if (!sets.has(p.set)) sets.set(p.set, new Set());
    sets.get(p.set).add(p.part);
  }
  const missing = [];
  for (const [set, parts] of sets) {
    for (let i = 1; i < Math.max(...parts); i += 1) {
      if (!parts.has(i)) missing.push(`takeout-${set}-${String(i).padStart(3, '0')}.zip`);
    }
  }
  return missing;
}

/** The number of different parts, so that the same part downloaded twice counts once. */
export function countParts(names) {
  return new Set(names.map((n) => { const p = parseArchiveName(n); return p ? `${p.set}-${p.part}` : n; })).size;
}

export async function buildPlan(files, { signal, onProgress = () => {} } = {}) {
  const archives = [];
  const badArchives = [];
  for (const [i, file] of files.entries()) {
    throwIfAborted(signal);
    onProgress({ phase: 'opening', done: i, total: files.length });
    try {
      archives.push(await Archive.open(file));
    } catch (e) {
      badArchives.push({ file, name: path.basename(file), reason: e.reason ?? 'unreadable', message: e.message });
    }
  }
  try {
    return await analyse(archives, badArchives, files, signal, onProgress);
  } catch (e) {
    archives.forEach((a) => a.close());
    throw e;
  }
}

async function analyse(archives, badArchives, files, signal, onProgress) {
  // Takeout/<product>/<folder>/<file>. A folder can be spread over several parts of one export.
  const folders = new Map();
  const located = [];
  for (const archive of archives) {
    const exportId = parseArchiveName(archive.name)?.exportId ?? 'other';
    for (const entry of archive.entries) {
      const parts = entry.name.split('/').filter((p) => p && p !== '.');
      if (parts.length < 3) continue;
      const [, root, ...rest] = parts;
      located.push({ entry, exportId, root, folder: rest.slice(0, -1).join('/'), base: rest.at(-1) });
    }
  }

  const jsons = located.filter((l) => /\.json$/i.test(l.base));
  const photoRoots = new Set(located.filter((l) => isPhotosRootName(l.root)).map((l) => l.root));
  // A language we don't know: accept the product whose folders hold Google's photo descriptions.
  const readAll = photoRoots.size === 0;
  const badSidecars = [];
  let n = 0;
  for (const l of jsons) {
    if (n++ % 200 === 0) { throwIfAborted(signal); onProgress({ phase: 'reading', done: n, total: jsons.length }); }
    if (!readAll && !photoRoots.has(l.root)) continue;
    try {
      l.json = JSON.parse((await l.entry.archive.readSmall(l.entry)).toString('utf8'));
    } catch {
      badSidecars.push(l.entry.name);
    }
    if (readAll && !/drive/i.test(l.root) && isPhotoSidecar(l.json)) photoRoots.add(l.root);
  }

  let otherFiles = 0;
  for (const l of located) {
    if (!photoRoots.has(l.root)) { otherFiles += 1; continue; }
    if (!l.folder) { if (!/\.(json|html)$/i.test(l.base)) l.folder = 'Google Photos'; else continue; }
    const key = `${l.exportId}|${l.root}|${l.folder}`;
    let f = folders.get(key);
    if (!f) folders.set(key, f = { key, name: l.folder, exportId: l.exportId, media: [], sidecars: new Map(), title: null });
    if (/\.json$/i.test(l.base) && (isPhotoSidecar(l.json) || albumTitle(l.json) !== null || l.json === undefined)) {
      if (isPhotoSidecar(l.json)) f.sidecars.set(l.base, l.json);
      else f.title ??= albumTitle(l.json);
    } else if (!/\.json$/i.test(l.base)) {
      f.media.push(l);
    }
  }

  const items = new Map(); // "crc-size" -> one photo or video, however many folders it is in
  const matchedKeys = new Set();
  const orphans = [];
  const albumNames = new Map();
  const albumOnly = []; // sidecars in an album folder whose file sits in a year folder
  const byIdentity = new Map();
  const identity = (s) => `${s.title}|${s.photoTakenTime?.timestamp}`;

  for (const f of folders.values()) {
    f.year = knownYearFolder(f.name);
    if (f.year === null && f.title === null && !specialFolder(f.name)) {
      const y = yearInName(f.name);
      const dates = [...f.sidecars.values()].map(takenDate).filter(Boolean);
      if (y && dates.length && dates.every((d) => Math.abs(d - Math.min(Math.max(d, Date.UTC(y, 0, 1)), Date.UTC(y + 1, 0, 1))) < 864e5)) f.year = y;
    }
    f.special = f.year === null && f.title === null ? specialFolder(f.name) : null;
    f.album = null;
    if (f.year === null && !f.special) {
      const title = f.title?.trim() || f.name;
      const owner = albumNames.get(title);
      f.album = owner === undefined || owner === f.name ? title : f.name;
      if (owner === undefined) albumNames.set(title, f.name);
    }

    const matcher = new SidecarMatcher(f.sidecars.keys());
    const used = new Set();
    for (const l of f.media) {
      const jsonName = matcher.match(l.base);
      const sidecar = jsonName ? f.sidecars.get(jsonName) : null;
      if (jsonName) used.add(jsonName);
      const key = `${l.entry.crc}-${l.entry.size}`;
      const copy = { entry: l.entry, base: l.base, sidecar, folder: f, group: `${f.key}|${jsonName ?? l.base}` };
      if (!items.has(key)) items.set(key, { key, size: l.entry.size, copies: [] });
      items.get(key).copies.push(copy);
      if (sidecar) {
        matchedKeys.add(identity(sidecar));
        if (!byIdentity.has(identity(sidecar))) byIdentity.set(identity(sidecar), new Set());
        byIdentity.get(identity(sidecar)).add(key);
      }
    }
    for (const [jsonName, s] of f.sidecars) if (!used.has(jsonName)) orphans.push({ f, s });
  }

  const missing = new Map();
  for (const { f, s } of orphans) {
    if (!matchedKeys.has(identity(s))) {
      missing.set(identity(s), { title: s.title ?? '(no name)', date: takenDate(s)?.toISOString() ?? null, folder: f.name, url: typeof s.url === 'string' ? s.url : null });
    } else if (f.album) {
      for (const key of byIdentity.get(identity(s))) albumOnly.push({ key, album: f.album });
    }
  }

  // Prefer the copy in a year folder, then one Google described.
  const rank = (c) => (c.folder.special === 'locked' ? -4 : 0) + (c.sidecar ? 0 : 2) + (c.folder.year !== null ? 0 : 1);
  for (const item of items.values()) {
    item.copies.sort((a, b) => rank(a) - rank(b));
    item.albums = [...new Set(item.copies.map((c) => c.folder.album).filter(Boolean))];
  }
  for (const { key, album } of albumOnly) {
    const item = items.get(key);
    if (!item.albums.includes(album)) item.albums.push(album);
  }

  const groups = new Map();
  for (const item of items.values()) {
    const g = item.copies[0].group;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(item.copies[0].base);
  }

  const names = files.map((f) => path.basename(f));
  return {
    archives,
    badArchives,
    missingParts: findMissingParts(names),
    partCount: countParts(archives.map((a) => a.name)),
    items: [...items.values()],
    groups,
    missing: [...missing.values()],
    badSidecars,
    otherFiles,
    albumCount: new Set([...folders.values()].map((f) => f.album).filter(Boolean)).size,
    totalBytes: [...items.values()].reduce((s, i) => s + i.size, 0),
    close() { archives.forEach((a) => a.close()); },
  };
}
