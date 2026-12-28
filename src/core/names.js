// File and folder names that every computer accepts.
import path from 'node:path';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.3gp', '.3g2', '.mpg', '.mpeg', '.mts', '.m2ts', '.wmv', '.webm', '.mp', '.mv', '.mod', '.tod', '.divx', '.asf']);
export const isVideoName = (name) => VIDEO_EXT.has(path.posix.extname(name).toLowerCase());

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

/** Puts text before the extension: "a.jpg" and " (2)" give "a (2).jpg". */
export function withSuffix(name, suffix) {
  const ext = path.extname(name);
  return name.slice(0, name.length - ext.length) + suffix + ext;
}
