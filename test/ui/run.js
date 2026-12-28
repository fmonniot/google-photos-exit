// Drives the real app from the first page to the last, with a stand-in for Google Photos.
// Usage: npm run test:ui [path to a packaged app]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { fakeGoogle } from '../fake-google.js';
import { jpeg, tmp, tree, video } from '../helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
await fs.mkdir(shots, { recursive: true });
const home = await tmp();
const pictures = path.join(home, 'Pictures');
await fs.mkdir(pictures);

const photos = [];
for (let y = 2018; y < 2024; y += 1) {
  for (let i = 0; i < 10; i += 1) {
    const isVideo = i === 9;
    const name = isVideo ? `VID_${y}.mov` : `IMG_${y}_${i}.jpg`;
    photos.push({ key: name, name, taken: Date.UTC(y, 5, i + 1, 10), video: isVideo, data: isVideo ? video('v'.repeat(3e5) + y) : jpeg(name + 'x'.repeat(40000), { gps: true }), place: [1e8, 1e8] });
  }
}
const google = await fakeGoogle({ photos, pageSize: 25, albums: [{ key: 'a', title: 'Beach', items: [{ photo: 'IMG_2019_1.jpg' }] }] });

const packaged = process.argv[2];
const root = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
const launch = async () => {
  const app = await _electron.launch({
    ...(packaged ? { executablePath: packaged, args: root } : { args: [...root, path.join(here, '../..')] }),
    env: { ...process.env, GPE_TEST_HOME: home, GPE_TEST_SITE: google.url, GPE_TEST_BROWSER_ARGS: process.platform === 'linux' ? '--no-sandbox' : '' },
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { console.error(e); process.exitCode = 1; });
  page.on('console', (m) => { if (m.type() === 'error') { console.error(m.text()); process.exitCode = 1; } });
  await page.locator('h1').waitFor();
  return { app, page };
};
let { app, page } = await launch();
const heading = async (t) => {
  try { await page.getByRole('heading', { level: 1, name: t }).waitFor({ timeout: 60000 }); } catch (e) {
    await page.screenshot({ path: path.join(shots, 'failed.png') });
    console.error(`Waiting for "${t}", but the page says:\n${await page.locator('main').innerText()}`);
    throw e;
  }
};
const click = (t) => page.locator('main').getByRole('button', { name: t, exact: true }).click();
const step = (t) => page.getByRole('navigation').getByRole('button', { name: t }).click();
let shot = 0;
const snap = (name) => page.screenshot({ path: path.join(shots, `${++shot}-${name}.png`) });

await heading('Bring your Google Photos home'); await snap('welcome');
await click('Start');
await heading('Sign in to Google Photos'); await snap('sign-in');
await click('Open Google Photos');
await page.getByRole('button', { name: 'I can see my photos' }).waitFor(); await snap('signing-in');
await new Promise((r) => { setTimeout(r, 6000); }); // a person looks at the browser window
await click('I can see my photos');
await heading('Where should your photos go?');
await page.getByText('free on this disk').waitFor();
await page.getByText('someone@example.com').waitFor(); await snap('where');

// A try-out must not lead on to deleting.
await click('Try with 20 photos first');
await heading('The try-out worked'); await snap('try-out');
await step('Free up space');
await heading('Not yet');

// Neither may a download with something missing.
photos[3].status = 404; photos[3].noPage = true;
await click('Download all my photos');
await click('Download all my photos');
await heading('Some photos are missing'); await snap('missing');
await step('Free up space');
await heading('Not yet');
delete photos[3].status; delete photos[3].noPage;
await click('See what is missing');
await click('Try again');
await heading('Your photos are on this computer'); await snap('done');

// Closing and opening the app keeps the place.
await app.close();
({ app, page } = await launch());
await heading('Your photos are on this computer');
await click('Next: free up space');
await heading('Free up space in Google Photos');
assert.equal(await page.getByRole('heading', { name: 'What to delete' }).isVisible(), false);
for (const box of await page.getByRole('checkbox').all()) await box.check();
await page.getByRole('heading', { name: 'What to delete' }).waitFor();
await click('Check my copies again');
await page.getByText('All good.').waitFor(); await snap('free');

const dest = path.join(pictures, 'Google Photos');
const files = await tree(dest);
assert.equal(files.filter((f) => f.startsWith('Photos by date/')).length, photos.length);
assert.ok(files.includes('Albums/Beach/IMG_2019_1.jpg'));

await step('Start');
await click('Sign out and forget my Google account');
await heading('Sign in to Google Photos');
await assert.rejects(fs.access(path.join(home, 'profile', 'google-photos-browser')), 'signing out deletes the sign-in');
await app.close();
google.close();
console.log(process.exitCode ? 'The app showed errors.' : 'The app works from start to finish.');
process.exit();
