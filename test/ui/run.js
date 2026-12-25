// Drives the real app from the first page to the last, with a made-up export.
// Usage: npm run test:ui [path to a packaged app]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { jpegWithDate, makeZip, sidecar, tmp, tree } from '../helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
await fs.mkdir(shots, { recursive: true });
const home = await tmp();
const profile = path.join(home, 'profile');
const downloads = path.join(home, 'Downloads');
const pictures = path.join(home, 'Pictures');
await fs.mkdir(downloads); await fs.mkdir(pictures);

const part = (n) => path.join(downloads, `takeout-20260102T030405Z-00${n}.zip`);
const files = { 'Beach/metadata.json': { title: 'Beach' } };
for (let y = 2016; y < 2024; y += 1) {
  for (let i = 0; i < 30; i += 1) {
    const n = `IMG_${y}_${i}.jpg`;
    files[`Photos from ${y}/${n}`] = jpegWithDate(`${y}:06:01 10:20:30`, `${n}${'x'.repeat(40000)}`);
    files[`Photos from ${y}/${n}.supplemental-metadata.json`] = sidecar(n, `${y}-06-01T10:20:30Z`);
  }
}
files['Beach/IMG_2019_1.jpg'] = files['Photos from 2019/IMG_2019_1.jpg'];
await makeZip(part(1), files);
await makeZip(part(2), { 'Photos from 2024/last.mp4': Buffer.alloc(3e6, 7), 'Photos from 2024/last.mp4.supplemental-metadata.json': sidecar('last.mp4', '2024-02-03T10:00:00Z') });

const packaged = process.argv[2];
const root = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
const launch = async () => {
  const app = await _electron.launch({
    ...(packaged ? { executablePath: packaged, args: root } : { args: [...root, path.join(here, '../..')] }),
    env: { ...process.env, GPE_TEST_HOME: home },
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { console.error(e); process.exitCode = 1; });
  page.on('console', (m) => { if (m.type() === 'error') { console.error(m.text()); process.exitCode = 1; } });
  await page.locator('h1').waitFor();
  return { app, page };
};
let { app, page } = await launch();
const heading = (t) => page.getByRole('heading', { level: 1, name: t }).waitFor({ timeout: 60000 });
const click = (t) => page.locator('main').getByRole('button', { name: t, exact: true }).click();
let shot = 0;
const snap = (name) => page.screenshot({ path: path.join(shots, `${++shot}-${name}.png`) });

await heading('Bring your Google Photos home'); await snap('welcome');
await click('Start');
await heading('Ask Google for your photos'); await snap('ask');
await click('I have downloaded the files');
await click('Find them in Downloads');
await page.getByText('takeout-20260102T030405Z-002.zip').waitFor();
await page.getByLabel('Number of files Google lists').fill('3'); await snap('files');
await click('Next');
await heading('Where should your photos go?');
await page.getByText('free on this disk').waitFor(); await snap('where');

// One file too few: the app must refuse to lead on to deleting.
await click('Copy my photos');
await heading('Some photos are missing'); await snap('missing');
await page.getByRole('navigation').getByRole('button', { name: 'Free up space' }).click();
await heading('Not yet');

await page.getByRole('navigation').getByRole('button', { name: 'Add downloads' }).click();
await page.getByLabel('Number of files Google lists').fill('2');
await click('Next');
await click('Copy my photos');
await heading('Your photos are on this computer'); await snap('done');

// Closing and opening the app keeps the place.
await app.close();
({ app, page } = await launch());
await heading('Your photos are on this computer');
await click('Next: free up space');
await heading('Free up space in Google Photos');
assert.equal(await page.getByText('How to delete').isVisible(), false);
for (const c of await page.getByRole('checkbox').all()) await c.check();
await page.getByText('How to delete').waitFor(); await snap('free');
await page.getByText('How to delete').scrollIntoViewIfNeeded(); await snap('free-guide');
await click('Check my copies again');
await page.getByText('241 photos were read again').waitFor({ timeout: 60000 });
await app.close();

const out = await tree(path.join(pictures, 'Google Photos'));
assert.equal(out.filter((f) => f.startsWith('Photos by date/')).length, 241);
assert.ok(out.includes('Albums/Beach/IMG_2019_1.jpg'));
assert.equal((await fs.readdir(downloads)).length, 2, 'the downloads are untouched');
console.log('The app works from start to finish.');
