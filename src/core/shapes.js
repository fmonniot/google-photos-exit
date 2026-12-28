// How to read the answers of the Google Photos website. Google does not document them: the positions
// below come from Google-Photos-Toolkit (https://github.com/xob0t/Google-Photos-Toolkit, MIT licence).
// Anything unexpected must be an error here. A photo that is silently skipped could later be deleted.
import { stop } from './errors.js';

const isKey = (v) => typeof v === 'string' && v.length > 0;
const text = (v) => (typeof v === 'string' && v ? v : null);
const number = (v) => (Number.isFinite(v) ? v : null);

function need(ok, what) { if (!ok) throw stop('changed', what); }

/** Extra facts about an item sit in an object whose place in the list varies. */
const extrasOf = (row) => row.findLast((x) => x && typeof x === 'object' && !Array.isArray(x)) ?? {};

function item(row) {
  need(Array.isArray(row) && isKey(row[0]), 'item without a key');
  need(number(row[2]) !== null, 'item without a date');
  const extra = extrasOf(row);
  const place = extra['129168200']?.[1]?.[0];
  return {
    key: row[0], dedup: text(row[3]), taken: row[2], offset: number(row[4]) ?? 0,
    video: '76647426' in extra, live: Boolean(extra['146008172']), archived: row[13] === true,
    place: Array.isArray(place) && place.length === 2 ? place.map((n) => n / 1e7) : null,
  };
}

function page(rows, next, what, read) {
  need(rows === null || rows === undefined || Array.isArray(rows), `${what}: not a list`);
  need(next === null || next === undefined || typeof next === 'string', `${what}: unknown page mark`);
  return { items: (rows ?? []).map(read), next: next || null };
}

export function libraryPage(d) {
  need(Array.isArray(d), 'library: no answer');
  return page(d[0], d[1], 'library', item);
}

export function albumsPage(d) {
  need(Array.isArray(d), 'albums: no answer');
  return page(d[0], d[1], 'albums', (row) => {
    need(Array.isArray(row) && isKey(row[0]), 'album without a key');
    const a = row.at(-1)?.['72930366'] ?? [];
    return { key: row[0], title: text(a[1]), auth: text(a[5]) };
  });
}

export function albumPage(d) {
  need(Array.isArray(d), 'album: no answer');
  return page(d[1], d[2], 'album', (row) => {
    need(Array.isArray(row) && isKey(row[0]), 'album item without a key');
    return { key: row[0], dedup: text(row[3]) };
  });
}

export function details(d) {
  const rows = d?.[0]?.[1];
  need(Array.isArray(rows), 'details: no answer');
  return new Map(rows.filter((r) => isKey(r?.[0]) && Array.isArray(r[1])).map((r) => [r[0], {
    description: text(r[1][2]), name: text(r[1][3]), size: number(r[1][9]),
  }]));
}

export function downloadLinks(d) {
  need(Array.isArray(d) && Array.isArray(d[0]), 'download links: no answer');
  const url = (v) => (typeof v === 'string' && /^https?:\/\//.test(v) ? v : null);
  const extra = extrasOf(d[0]);
  const base = url(d[0][1]?.[0]);
  return {
    original: url(d[7]), current: url(d[1]),
    // "=dv" is what the website itself adds to get a video, or the moving part of a live photo.
    video: base && `${base}=dv`, clip: url(extra['146008172']?.[3]) ?? (base && `${base}=dv`),
  };
}

export const requests = {
  library: (next) => ['lcxiM', [next, null, 500, null, 1, 3]], // 3: the main view and the archive
  albums: (next) => ['Z5xsfc', [next, null, null, null, 1, null, null, 100, [2], 5]],
  album: (key, next, auth) => ['snAcKc', [key, next, null, auth]],
  details: (keys) => ['EWgK9e', [[[keys.map((k) => [k])], [[...Array(24).fill(null), [], ...Array(10).fill(null), []]]]]],
  downloadLinks: (key) => ['VrseUb', [key, null, null, null, null]],
};

/** Takes the answer to one request out of the envelope Google wraps it in. */
export function unwrap(body, id) {
  for (const line of body.split('\n')) {
    if (!line.includes('wrb.fr')) continue;
    let rows;
    try { rows = JSON.parse(line); } catch { continue; }
    const row = Array.isArray(rows) && rows.find((r) => r?.[0] === 'wrb.fr' && r[1] === id);
    if (!row) continue;
    if (typeof row[2] === 'string' && row[2]) return { data: JSON.parse(row[2]) };
    return { refused: Array.isArray(row[5]) ? row[5][0] : row[5] ?? 'no answer' };
  }
  return null;
}
