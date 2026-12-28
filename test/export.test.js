// Runs the real browser on this computer against a stand-in for Google Photos.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeGoogle } from './fake-google.js';
import { jpeg, tmp, tree, video, zipOf } from './helpers.js';

process.env.GPE_TEST_HOME = await tmp();
process.env.GPE_TEST_BROWSER_ARGS ??= { linux: '--headless=new --no-sandbox', win32: '' }[process.platform] ?? '--headless=new'; // Windows closes a program through its window, so there has to be one

const at = (iso) => Date.parse(iso);
const edited = jpeg('cropped');
const clip = video('moving part');
const still = jpeg('live still');
const big = video(randomBytes(3e6));
const photos = [
  { key: 'plain', name: 'IMG_1.jpg', taken: at('2019-07-04T10:00:00Z'), data: jpeg('one', { gps: true }), place: [488566000, 23522000] },
  { key: 'samename', name: 'IMG_1.jpg', taken: at('2019-07-05T10:00:00Z'), data: jpeg('two'), place: [488566000, 23522000] },
  { key: 'newyear', name: 'IMG_2.jpg', taken: at('2020-01-01T03:00:00Z'), offset: -5 * 3600000, data: jpeg('still 2019 in New York') },
  { key: 'edit', name: 'IMG_3.HEIC', taken: at('2020-02-01T10:00:00Z'), data: jpeg('uncropped original'), edited },
  { key: 'live', name: 'IMG_4.HEIC', taken: at('2020-02-02T10:00:00Z'), data: still, live: true, clip },
  { key: 'livezip', name: 'IMG_5.HEIC', taken: at('2020-02-03T10:00:00Z'), data: jpeg('zipped still'), live: true, direct: await zipOf({ 'IMG_5.MOV': clip, 'IMG_5.HEIC': jpeg('zipped still') }), type: 'application/zip' },
  { key: 'video', name: 'VID_1.MOV', taken: at('2021-03-01T10:00:00Z'), data: big, video: true, small: video('only a preview') },
  { key: 'noname', name: '', taken: at('2021-03-02T10:00:00Z'), data: jpeg('no name'), archived: true },
  { key: 'nasty', name: '../../a:b?.jpg', taken: at('1965-03-02T10:00:00Z'), data: jpeg('nasty') },
];
const albums = [
  { key: 'a1', title: 'Beach: 2019', items: [{ photo: 'plain' }, { photo: 'live', key: 'live-in-album' }, { other: 'someone-else' }] },
  { key: 'a2', title: 'Empty', items: [] },
  { key: 'a3', title: 'Trip', items: [{ photo: 'plain' }] },
];

let google; let core; let session; let dest;
const profile = path.join(process.env.GPE_TEST_HOME, 'browser');
const open = async (signal) => { session = await core.Session.open(profile, signal); return session; };
const run = async (options = {}) => {
  const s = await open(options.signal);
  try { return await core.exportPhotos(s, await s.list(), dest, options); } finally { await s.close(); }
};
const read = (rel) => fs.readFile(path.join(dest, ...rel.split('/')));

before(async () => {
  google = await fakeGoogle({ photos: [...photos], albums });
  process.env.GPE_TEST_SITE = google.url;
  core = { ...await import('../src/core/session.js'), ...await import('../src/core/exporter.js'), ...await import('../src/core/browser.js'), ...await import('../src/core/library.js') };
});
after(() => google.close());
beforeEach(async () => { dest = path.join(await tmp(), 'Google Photos'); google.limit = null; google.breakAt = null; google.log.requests = []; google.log.downloads = []; });

test('without a sign-in it says so, and an ordinary window provides one', async () => {
  await assert.rejects(open(), { kind: 'signed-out' });
  const child = core.signInWindow(profile);
  await sleep(4000);
  await core.quit(child);
  const s = await open();
  assert.equal(s.account, 'someone@example.com');
  await s.close();
});

test('downloads every kind of photo and links the albums', async () => {
  const r = await run();
  assert.deepEqual(r.failed, []);
  assert.equal(r.verdict, 'complete');
  assert.equal(r.downloaded, photos.length);
  const files = (await tree(dest)).filter((f) => !f.startsWith('Photo details'));
  assert.deepEqual(files, [
    'Albums/Beach_ 2019/IMG_1.jpg', 'Albums/Beach_ 2019/IMG_4.HEIC', 'Albums/Beach_ 2019/IMG_4.mov', 'Albums/Trip/IMG_1.jpg',
    'Photos by date/1965/1965-03/_.._.._a_b_.jpg',
    'Photos by date/2019/2019-07/IMG_1.jpg', 'Photos by date/2019/2019-07/IMG_1 (2).jpg', 'Photos by date/2019/2019-12/IMG_2.jpg',
    'Photos by date/2020/2020-02/IMG_3-edited.jpg', 'Photos by date/2020/2020-02/IMG_3.HEIC', 'Photos by date/2020/2020-02/IMG_4.HEIC', 'Photos by date/2020/2020-02/IMG_4.mov',
    'Photos by date/2020/2020-02/IMG_5.HEIC', 'Photos by date/2020/2020-02/IMG_5.MOV',
    'Photos by date/2021/2021-03/VID_1.MOV', files.at(-1),
  ].sort());
  assert.match(files.at(-1), /2021-03\/noname\.jpe?g$/);
  assert.deepEqual(await read('Photos by date/2021/2021-03/VID_1.MOV'), big, 'the preview must not replace the original video');
  assert.deepEqual(await read('Photos by date/2020/2020-02/IMG_3-edited.jpg'), edited);
  assert.deepEqual(await read('Photos by date/2020/2020-02/IMG_4.mov'), clip);
  assert.equal((await fs.stat(path.join(dest, 'Photos by date/2019/2019-07/IMG_1.jpg'))).mtimeMs, photos[0].taken);
  assert.equal(r.notMine, 1);
  assert.equal(r.technical.locationKept, 1);
  assert.equal(r.technical.locationOnlyAtGoogle, 1);
  assert.equal(r.technical.page, 1);

  google.log.downloads = [];
  const again = await run();
  assert.equal(again.already, photos.length);
  assert.deepEqual(google.log.downloads, [], 'nothing is downloaded twice');

  await fs.rm(path.join(dest, 'Photos by date/2020/2020-02/IMG_4.mov'));
  const repaired = await run();
  assert.equal(repaired.downloaded, 1);
  assert.equal(repaired.verdict, 'complete');
  assert.deepEqual((await tree(dest)).filter((f) => !f.startsWith('Photo details')), files, 'only the missing file comes back');

  const library = await core.Library.open(dest);
  assert.deepEqual((await library.verify()).problems, []);
  await fs.writeFile(path.join(dest, 'Photos by date/2019/2019-07/IMG_1.jpg'), 'x');
  assert.equal((await library.verify()).problems[0].state, 'changed');
  await library.close();
});

test('a photo that Google will not give is reported, and the rest still arrives', async () => {
  photos[1].status = 404; photos[1].noPage = true;
  photos[2].size = photos[2].data.length + 1; // only a smaller version is offered
  try {
    const r = await run();
    assert.equal(r.verdict, 'problems');
    assert.deepEqual(r.failed.map((f) => f.name), ['IMG_1.jpg', 'IMG_2.jpg']);
    assert.equal(r.downloaded, photos.length - 2);
    const report = await fs.readFile(path.join(dest, core.DETAILS, 'last report.txt'), 'utf8');
    const technical = report.slice(report.indexOf('Technical details'));
    assert.doesNotMatch(technical, /IMG|example|Beach/);
  } finally { delete photos[1].status; delete photos[1].noPage; delete photos[2].size; }
  const r = await run();
  assert.equal(r.verdict, 'complete');
  assert.equal(r.downloaded, 2);
});

test('an album that cannot be read is a problem, not a silent loss', async () => {
  albums[2].refused = true;
  try {
    const r = await run();
    assert.deepEqual([r.verdict, r.albumsFailed], ['problems', ['Trip']]);
  } finally { delete albums[2].refused; }
});

test('a try-out never counts as complete', async () => {
  const r = await run({ sample: 4 });
  assert.deepEqual([r.verdict, r.downloaded, r.found], ['sample', 4, photos.length]);
});

test('stops when Google asks for a pause, and continues later', async () => {
  let n = 0;
  google.limit = (id) => id === 'VrseUb' && ++n > 3;
  await assert.rejects(run(), { kind: 'blocked' });
  assert.ok(google.log.requests.length < 20, 'it must not keep asking');
  google.limit = null;
  const r = await run();
  assert.deepEqual([r.verdict, r.already, r.downloaded], ['complete', 3, photos.length - 3]);
});

test('a website that changed is an error, never an empty library', async () => {
  for (const id of ['lcxiM', 'EWgK9e', 'VrseUb', 'Z5xsfc']) {
    google.breakAt = id;
    await assert.rejects(run(), { kind: 'changed' }, id);
  }
});

test('refreshes the pass of the page when it expires', async () => {
  const s = await open();
  try {
    google.token = 'pass-2';
    assert.equal((await s.list()).length, photos.length);
    assert.equal(google.log.expired, 1);
  } finally { await s.close(); google.token = 'pass-1'; }
});

test('can be stopped, and notices a closed browser', async () => {
  const c = new AbortController();
  const stopped = run({ signal: c.signal, onProgress: (p) => { if (p.doneFiles === 2) c.abort(); } });
  await assert.rejects(stopped, { name: 'AbortError' });
  const closed = run({ onProgress: (p) => { if (p.doneFiles === 4) session.browser.child.kill('SIGKILL'); } });
  await assert.rejects(closed, { kind: 'closed' });
  assert.equal((await run()).verdict, 'complete');
});

test('hundreds of downloads in a row need no permission', async () => {
  const many = Array.from({ length: 150 }, (_, i) => ({ key: `m${i}`, name: 'same.jpg', taken: at('2022-01-01T00:00:00Z') + i * 1000, data: jpeg(`number ${i}`) }));
  const other = await fakeGoogle({ photos: many, pageSize: 100 });
  try {
    const s = await open();
    try {
      await s.saveTo(await fs.mkdir(dest, { recursive: true }).then(() => dest));
      for (const p of many) {
        const { file } = await s.download(`${other.url}/dl/original/${p.key}?go=1`).catch((e) => { throw new Error(`${p.key}: ${e.message} ${e.detail}`); });
        assert.deepEqual(await fs.readFile(file), p.data);
      }
    } finally { await s.close(); }
  } finally { other.close(); }
});
