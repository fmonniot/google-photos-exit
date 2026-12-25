import path from 'node:path';
import yauzl from 'yauzl';

export class ArchiveError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
function decodeName(buf) {
  try { return utf8.decode(buf); } catch { return buf.toString('latin1'); }
}

/** One Takeout zip. Lists its files up front, then reads any of them on request. */
export class Archive {
  static async open(file) {
    if (/\.(tgz|tar\.gz)$/i.test(file)) throw new ArchiveError('tgz', 'This is a .tgz file. Ask Google for .zip files instead.');
    const zip = await new Promise((resolve, reject) => {
      yauzl.open(file, { lazyEntries: true, autoClose: false, decodeStrings: false }, (e, z) => (e ? reject(e) : resolve(z)));
    }).catch((e) => {
      if (e.code) throw new ArchiveError('unreadable', `This file could not be opened (${e.code}).`);
      throw new ArchiveError('incomplete', 'This download is incomplete or damaged. Please download it from Google again.');
    });
    const archive = new Archive(file, zip);
    try {
      archive.entries = await archive.#list();
    } catch {
      archive.close();
      throw new ArchiveError('incomplete', 'This download is incomplete or damaged. Please download it from Google again.');
    }
    return archive;
  }

  constructor(file, zip) {
    this.file = file;
    this.name = path.basename(file);
    this.zip = zip;
    this.entries = [];
  }

  #list() {
    return new Promise((resolve, reject) => {
      const out = [];
      this.zip.on('error', reject);
      this.zip.on('end', () => resolve(out));
      this.zip.on('entry', (raw) => {
        const name = decodeName(raw.fileName);
        if (!name.endsWith('/')) out.push({ archive: this, raw, name, size: raw.uncompressedSize, crc: raw.crc32 >>> 0 });
        this.zip.readEntry();
      });
      this.zip.readEntry();
    });
  }

  stream(entry) {
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(entry.raw, (e, s) => (e ? reject(e) : resolve(s)));
    });
  }

  async readSmall(entry, limit = 4 * 1024 * 1024) {
    if (entry.size > limit) throw new Error('too large');
    const chunks = [];
    for await (const c of await this.stream(entry)) chunks.push(c);
    return Buffer.concat(chunks);
  }

  close() { this.zip.close(); }
}
