// Everything that depends on how Google Takeout names files and folders.
import path from 'node:path';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jpe', '.png', '.gif', '.webp', '.heic', '.heif', '.avif', '.bmp', '.tif', '.tiff', '.jxl', '.dng', '.cr2', '.cr3', '.nef', '.nrw', '.arw', '.orf', '.raf', '.rw2', '.pef', '.srw', '.raw']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.3gp', '.3g2', '.mpg', '.mpeg', '.mts', '.m2ts', '.wmv', '.webm', '.mp', '.mv', '.mod', '.tod', '.divx', '.asf']);

export const isImageName = (name) => IMAGE_EXT.has(path.posix.extname(name).toLowerCase());
export const isVideoName = (name) => VIDEO_EXT.has(path.posix.extname(name).toLowerCase());

/**
 * "takeout-20260102T030405Z-1-002.zip" -> which export it belongs to and its part number.
 * Browsers add " (1)" when the same file is downloaded twice.
 */
export function parseArchiveName(name) {
  const m = /^takeout-(\d{8}T\d{6}Z)(?:-(\d{1,2}))?-(\d{3,})(?: ?\(\d+\))?\.(zip|tgz|tar\.gz)$/i.exec(name);
  if (!m) return null;
  return { set: m[2] ? `${m[1]}-${m[2]}` : m[1], exportId: m[1], part: Number(m[3]) };
}

const SUFFIX = 'supplemental-metadata';
// Google cuts sidecar names to 46 characters (before ".json" and any "(1)").
const CUT_AT = 44;

function takeIndex(stem) {
  const m = /^(.*)\((\d+)\)$/s.exec(stem);
  return m ? { stem: m[1], index: m[2] } : { stem, index: '' };
}

/** "IMG_1.HEIC.supplemental-metadata(1).json" -> { base: "IMG_1.HEIC", index: "1", cut: false } */
export function parseSidecarName(jsonName) {
  const { stem, index } = takeIndex(jsonName.replace(/\.json$/i, ''));
  const dot = stem.lastIndexOf('.');
  const last = stem.slice(dot + 1);
  const cut = Math.max(stem.length, Buffer.byteLength(stem)) >= CUT_AT;
  // A shortened suffix is only believable after a photo's extension, or when the whole name was cut.
  const before = stem.slice(0, Math.max(dot, 0));
  const hasSuffix = dot > 0 && (last === SUFFIX
    || (SUFFIX.startsWith(last) && (cut || isImageName(before) || isVideoName(before))));
  return { base: hasSuffix ? stem.slice(0, dot) : stem, index, cut };
}

function parseMediaName(name) {
  const ext = path.posix.extname(name);
  const { stem, index } = takeIndex(name.slice(0, name.length - ext.length));
  return { plain: stem + ext, stem, ext, index };
}

/** Finds the sidecar that describes each file, among the sidecars of one Takeout folder. */
export class SidecarMatcher {
  constructor(jsonNames) {
    this.exact = new Map(); // "base|index" -> json name
    this.byStem = new Map(); // same, image extension removed, for Live Photo videos
    this.cut = [];
    for (const jsonName of jsonNames) {
      const p = parseSidecarName(jsonName);
      this.exact.set(`${p.base}|${p.index}`, jsonName);
      if (isImageName(p.base)) {
        const ext = path.posix.extname(p.base);
        this.byStem.set(`${p.base.slice(0, -ext.length)}|${p.index}`, jsonName);
      }
      if (p.cut) this.cut.push({ ...p, jsonName });
    }
  }

  match(name) {
    const direct = this.#lookup(name);
    if (direct) return direct;
    // "IMG_1-edited.jpg", in whatever language, has no sidecar of its own.
    const { stem, ext, index } = parseMediaName(name);
    const edited = /^(.+)-[\p{L}\p{M}]+$/su.exec(stem);
    if (!edited) return null;
    const suffix = index ? `(${index})` : '';
    return this.#lookup(`${edited[1]}${suffix}${ext}`) ?? this.byStem.get(`${edited[1]}|${index}`)
      ?? this.exact.get(`${edited[1]}|${index}`) ?? null;
  }

  #lookup(name) {
    const m = parseMediaName(name);
    const whole = name.slice(0, name.length - m.ext.length);
    const hit = this.exact.get(`${name}|`) ?? this.exact.get(`${m.plain}|${m.index}`);
    if (hit) return hit;
    if (isVideoName(name)) {
      const still = this.byStem.get(`${whole}|`) ?? this.byStem.get(`${m.stem}|${m.index}`)
        ?? this.byStem.get(`${name}|`); // "PXL_1.MP" next to "PXL_1.MP.jpg"
      if (still) return still;
    }
    const candidates = this.cut.filter((s) => (s.index === m.index && m.plain.startsWith(s.base))
      || (s.index === '' && name.startsWith(s.base)));
    // Two long names can share their first 46 characters. Guessing would give a wrong date.
    const longest = Math.max(0, ...candidates.map((s) => s.base.length));
    const best = candidates.filter((s) => s.base.length === longest);
    return best.length === 1 && longest >= 20 ? best[0].jsonName : null;
  }
}

const YEAR_PREFIXES = ['photos from', 'photos de', 'fotos von', 'fotos aus', 'fotos de', 'fotos del', 'foto da', 'foto del', "foto's uit", 'foto_s uit', "foto's van", 'foto_s van', 'zdjęcia z', 'foton från', 'bilder fra', 'billeder fra'];

/** The year when a folder is one of Google's own "Photos from 2019" folders, by its name alone. */
export function knownYearFolder(folder) {
  const m = /^(.*?)\s+(\d{4})$/u.exec(folder.normalize('NFC'));
  return m && YEAR_PREFIXES.includes(m[1].toLowerCase().replace(/\s+/gu, ' ')) ? Number(m[2]) : null;
}

export const yearInName = (folder) => {
  const m = /(?<!\d)((?:18|19|20)\d{2})(?!\d)/.exec(folder);
  return m ? Number(m[1]) : null;
};

const SPECIAL = {
  trash: ['trash', 'bin', 'corbeille', 'papierkorb', 'papelera', 'cestino', 'lixeira', 'lixo', 'prullenbak'],
  archive: ['archive', 'archives', 'archiv', 'archivo', 'archivio', 'arquivo', 'archief'],
  locked: ['locked folder', 'dossier verrouillé', 'gesperrter ordner', 'carpeta privada', 'cartella bloccata', 'pasta trancada', 'pasta com bloqueio', 'vergrendelde map'],
};

export function specialFolder(folder) {
  const f = folder.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();
  return Object.keys(SPECIAL).find((k) => SPECIAL[k].includes(f)) ?? null;
}

const PHOTO_ROOTS = /^Google\s?(Photos?|Fotos?|Foto's|Foto_s|Фото|フォト|포토|相簿|相册|Zdjęcia|Foton|Bilder)$/iu;
export const isPhotosRootName = (name) => PHOTO_ROOTS.test(name.normalize('NFC'));

/** Reads a date out of names such as "IMG_20190704_153012.jpg" or "IMG-20190704-WA0001.jpg". */
export function dateFromName(name) {
  const m = /(?<!\d)((?:19|20)\d{2})([-_.]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?:[-_ T.]*(?:at )?([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?/.exec(name);
  if (!m) return null;
  const [, y, , mo, d, h = 12, mi = 0, s = 0] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return date.getDate() === +d ? date : null;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** A name that Windows, macOS and Linux all accept, and that can never leave its folder. */
export function safeName(name) {
  let n = name.normalize('NFC').replace(/[\u0000-\u001f<>:"/\\|?*\u007f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n) n = 'unnamed';
  if (RESERVED.test(n) || n.startsWith('.')) n = `_${n}`;
  const ext = path.posix.extname(n).slice(0, 12);
  const chars = [...n.slice(0, n.length - ext.length)];
  // Most disks allow 255 bytes per name; leave room for " (12)".
  while (Buffer.byteLength(chars.join('')) > 180) chars.pop();
  return chars.join('').trimEnd() + ext;
}
