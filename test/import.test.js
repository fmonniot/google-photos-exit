import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { importPlan } from '../src/core/importer.js';
import { DETAILS, Library } from '../src/core/library.js';
import { buildPlan, findMissingParts } from '../src/core/plan.js';
import { jpegWithDate, makeZip, sidecar, tmp, tree } from './helpers.js';

const B = (s) => Buffer.from(s);
const T1 = 'takeout-20260102T030405Z-001.zip';
const T2 = 'takeout-20260102T030405Z-002.zip';
const photos = async (dir) => (await tree(dir)).filter((f) => !f.startsWith(DETAILS));

async function run(files, dest, opts = {}) {
  const plan = await buildPlan(files);
  try { return await importPlan(plan, dest, { expectedParts: files.length, ...opts }); } finally { plan.close(); }
}

test('a whole export: dates, live photos, albums, duplicates, sidecars in another part', async () => {
  const d = await tmp();
  const a = await makeZip(path.join(d, T1), {
    'Photos from 2019/IMG_1.HEIC': B('still'), 'Photos from 2019/IMG_1.MP4': B('moving'),
    'Photos from 2019/IMG_1-edited.HEIC': B('edited'), 'Photos from 2019/IMG_2.jpg': B('two'),
    'Photos from 2015/scan.jpg': jpegWithDate('2015:03:04 10:20:30'),
    'Photos from 2001/old.jpg': B('no date at all'),
    'Beach/metadata.json': { title: 'Beach: day?' }, 'Beach/IMG_2.jpg': B('two'), 'Beach/IMG_2.jpg.json': sidecar('IMG_2.jpg', '2019-08-10T12:00:00Z'),
  });
  const b = await makeZip(path.join(d, T2), {
    'Photos from 2019/IMG_1.HEIC.supplemental-metadata.json': sidecar('IMG_1.HEIC', '2019-07-04T12:00:00Z', { description: 'Hello' }),
    'Photos from 2019/IMG_2.jpg.supplemental-metadata.json': sidecar('IMG_2.jpg', '2019-08-10T12:00:00Z'),
  });
  const dest = path.join(d, 'out');
  const r = await run([a, b], dest);
  assert.deepEqual(await photos(dest), [
    'Albums/Beach_ day_/IMG_2.jpg',
    'Photos by date/2001/2001 (month unknown)/old.jpg',
    'Photos by date/2015/2015-03/scan.jpg',
    'Photos by date/2019/2019-07/IMG_1-edited.HEIC',
    'Photos by date/2019/2019-07/IMG_1.HEIC',
    'Photos by date/2019/2019-07/IMG_1.MP4',
    'Photos by date/2019/2019-08/IMG_2.jpg',
  ]);
  assert.equal(r.verdict, 'complete');
  assert.equal(r.copied, 6);
  const st = await fs.stat(path.join(dest, 'Photos by date/2019/2019-07/IMG_1.MP4'));
  assert.equal(st.mtime.toISOString(), '2019-07-04T12:00:00.000Z');
  assert.equal(await fs.readFile(path.join(dest, 'Photos by date/2019/2019-08/IMG_2.jpg'), 'utf8'), 'two');
  assert.match(await fs.readFile(path.join(dest, DETAILS, 'photos.jsonl'), 'utf8'), /"description":"Hello"/);

  const before = await tree(dest);
  const again = await run([a, b], dest);
  assert.equal(again.copied, 0);
  assert.equal(again.already, 6);
  assert.deepEqual(await tree(dest), before);
});

test('different photos with the same name are both kept, and a live pair stays together', async () => {
  const d = await tmp();
  const s = (t) => sidecar(t, '2020-05-05T12:00:00Z');
  const z = await makeZip(path.join(d, T1), {
    'Photos from 2020/IMG_1.HEIC': B('a'), 'Photos from 2020/IMG_1.HEIC.json': s('IMG_1.HEIC'),
    'Trip/IMG_1.HEIC': B('b'), 'Trip/IMG_1.MP4': B('b-video'), 'Trip/IMG_1.HEIC.json': s('IMG_1.HEIC'),
  });
  const dest = path.join(d, 'out');
  await run([z], dest, { albums: false });
  assert.deepEqual(await photos(dest), ['IMG_1 (2).HEIC', 'IMG_1 (2).MP4', 'IMG_1.HEIC'].map((n) => `Photos by date/2020/2020-05/${n}`));
  assert.equal(await fs.readFile(path.join(dest, 'Photos by date/2020/2020-05/IMG_1 (2).HEIC'), 'utf8'), 'b');
});

test('files the user put there are never overwritten', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('google'), 'Photos from 2020/A.jpg.json': sidecar('A.jpg', '2020-05-05T12:00:00Z') });
  const mine = path.join(d, 'out/Photos by date/2020/2020-05/A.jpg');
  await fs.mkdir(path.dirname(mine), { recursive: true });
  await fs.writeFile(mine, 'mine');
  await run([z], path.join(d, 'out'));
  assert.equal(await fs.readFile(mine, 'utf8'), 'mine');
  assert.equal(await fs.readFile(mine.replace('A.jpg', 'A (2).jpg'), 'utf8'), 'google');
});

test('a photo damaged inside the zip is reported and the rest is copied', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('AAAAAAAA-damage-me'), 'Photos from 2020/B.jpg': B('fine') });
  const bytes = await fs.readFile(z);
  bytes[bytes.indexOf('damage-me')] ^= 0xff;
  await fs.writeFile(z, bytes);
  const r = await run([z], path.join(d, 'out'));
  assert.equal(r.verdict, 'problems');
  assert.deepEqual(r.failed.map((f) => f.name), ['A.jpg']);
  assert.equal(r.copied, 1);
  assert.equal((await tree(path.join(d, 'out'))).some((f) => f.endsWith('.part')), false);
});

test('an unfinished download is reported, not ignored', async () => {
  const d = await tmp();
  const a = await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('a') });
  const b = await makeZip(path.join(d, T2), { 'Photos from 2020/B.jpg': Buffer.alloc(5000, 1) });
  await fs.truncate(b, 3000);
  const r = await run([a, b], path.join(d, 'out'));
  assert.equal(r.verdict, 'problems');
  assert.equal(r.badArchives[0].name, T2);
  assert.equal(r.copied, 1);
});

test('missing downloads are noticed', async () => {
  assert.deepEqual(findMissingParts(['takeout-20260102T030405Z-001.zip', 'takeout-20260102T030405Z-003.zip']), ['takeout-20260102T030405Z-002.zip']);
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('a') });
  assert.equal((await run([z], path.join(d, 'o1'), { expectedParts: 2 })).verdict, 'problems');
  assert.equal((await run([z], path.join(d, 'o2'), { expectedParts: null })).verdict, 'unconfirmed');
});

test('a photo Google described but did not include is reported', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), {
    'Photos from 2020/A.jpg': B('a'), 'Photos from 2020/A.jpg.json': sidecar('A.jpg', '2020-05-05T12:00:00Z'),
    'Photos from 2020/LOST.jpg.json': sidecar('LOST.jpg', '2020-05-06T12:00:00Z'),
    // Only the description is repeated in the album; the photo itself is above.
    'Trip/metadata.json': { title: 'Trip' }, 'Trip/A.jpg.json': sidecar('A.jpg', '2020-05-05T12:00:00Z'),
  });
  const r = await run([z], path.join(d, 'out'));
  assert.deepEqual(r.missing.map((m) => m.title), ['LOST.jpg']);
  assert.equal(r.verdict, 'problems');
  assert.ok((await photos(path.join(d, 'out'))).includes('Albums/Trip/A.jpg'));
});

test('a later export only adds what is new', async () => {
  const d = await tmp();
  const dest = path.join(d, 'out');
  const s = sidecar('A.jpg', '2020-05-05T12:00:00Z');
  await run([await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('a'), 'Photos from 2020/A.jpg.json': s })], dest);
  const r = await run([await makeZip(path.join(d, 'takeout-20260302T030405Z-001.zip'), {
    'Photos from 2020/A.jpg': B('a'), 'Photos from 2020/A.jpg.json': s,
    'Photos from 2026/N.jpg': B('new'), 'Photos from 2026/N.jpg.json': sidecar('N.jpg', '2026-02-05T12:00:00Z'),
  })], dest);
  assert.equal(r.copied, 1);
  assert.equal(r.already, 1);
  assert.equal(r.total, 2);
});

test('stopping half way and starting again loses and doubles nothing', async () => {
  const d = await tmp();
  const files = {};
  for (let i = 0; i < 40; i += 1) { files[`Photos from 2020/P${i}.jpg`] = B(`photo ${i}`); files[`Photos from 2020/P${i}.jpg.json`] = sidecar(`P${i}.jpg`, '2020-05-05T12:00:00Z'); }
  const z = await makeZip(path.join(d, T1), files);
  const dest = path.join(d, 'out');
  const ac = new AbortController();
  await assert.rejects(run([z], dest, { signal: ac.signal, onProgress: (p) => { if (p.doneFiles === 15) ac.abort(); } }));
  await fs.appendFile(path.join(dest, DETAILS, 'photos.jsonl'), '{"type":"pho'); // as after a power cut
  const r = await run([z], dest);
  assert.equal(r.copied + r.already, 40);
  assert.ok(r.already >= 14);
  assert.equal((await photos(dest)).length, 40);
});

test('the later check notices changed and deleted photos', async () => {
  const d = await tmp();
  const dest = path.join(d, 'out');
  await run([await makeZip(path.join(d, T1), { 'Photos from 2020/A.jpg': B('a'), 'Photos from 2020/B.jpg': B('b'), 'Photos from 2020/C.jpg': B('c') })], dest);
  const dir = path.join(dest, 'Photos by date/2020/2020 (month unknown)');
  await fs.writeFile(path.join(dir, 'A.jpg'), 'x');
  await fs.rm(path.join(dir, 'B.jpg'));
  const lib = await Library.open(dest);
  const v = await lib.verify();
  await lib.close();
  assert.equal(v.checked, 3);
  assert.deepEqual(v.problems.map((p) => p.state).sort(), ['changed', 'missing']);
});

test('trash and locked folder stay out of the timeline and albums; other Google data is ignored', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), {
    'Trash/T.jpg': B('t'), 'Trash/T.jpg.json': sidecar('T.jpg', '2020-05-05T12:00:00Z', { trashed: true }),
    'Locked Folder/L.jpg': B('l'), 'Photos from 2020/A.jpg': B('a'),
    'Takeout/Drive/Tax/form.pdf': B('pdf'),
  });
  const dest = path.join(d, 'out');
  await run([z], dest);
  assert.deepEqual(await photos(dest), ['Deleted in Google Photos/T.jpg', 'Locked folder/L.jpg', 'Photos by date/2020/2020 (month unknown)/A.jpg']);
});

test('an export in a language we do not know still works', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), {
    'Kuvat 2019/A.jpg': B('a'), 'Kuvat 2019/A.jpg.supplemental-metadata.json': sidecar('A.jpg', '2019-05-05T12:00:00Z'),
  }, { root: 'Takeout/Google Kuvat' });
  await run([z], path.join(d, 'out'));
  assert.deepEqual(await photos(path.join(d, 'out')), ['Photos by date/2019/2019-05/A.jpg']);
});

test('photos from before 1970 keep their date', async () => {
  const d = await tmp();
  const z = await makeZip(path.join(d, T1), { 'Photos from 1955/G.jpg': B('g'), 'Photos from 1955/G.jpg.json': sidecar('G.jpg', '1955-06-07T12:00:00Z') });
  await run([z], path.join(d, 'out'));
  assert.deepEqual(await photos(path.join(d, 'out')), ['Photos by date/1955/1955-06/G.jpg']);
});

test('a zip without photos is not called a success', async () => {
  const d = await tmp();
  const r = await run([await makeZip(path.join(d, T1), { 'Takeout/Drive/Tax/form.pdf': B('pdf') })], path.join(d, 'out'));
  assert.equal(r.verdict, 'problems');
});
