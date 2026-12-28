import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell, utilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncedBy } from './core/cloud.js';
import { DETAILS, TIMELINE } from './core/library.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// The only web pages this app can open in the person's own browser.
const LINKS = {
  photos: 'https://photos.google.com/',
  storage: 'https://one.google.com/storage',
  chrome: 'https://www.google.com/chrome/',
};

let win;
let worker;
let running = null;
let quitting = false;
const waiting = new Map();
let nextId = 1;

// The automatic test uses folders of its own instead of the person's.
const testHome = process.env.GPE_TEST_HOME;
if (testHome) {
  for (const [name, folder] of [['userData', 'profile'], ['pictures', 'Pictures']]) app.setPath(name, path.join(testHome, folder));
}

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
// Holds the Google sign-in, like any browser profile does. "Sign out" deletes it.
const browserProfile = () => path.join(app.getPath('userData'), 'google-photos-browser');

async function readSettings() {
  try { return JSON.parse(await fs.readFile(settingsFile(), 'utf8')); } catch { return {}; }
}
let saving = Promise.resolve();
const saveSettings = (s) => {
  saving = saving.catch(() => {}).then(() => fs.writeFile(settingsFile(), JSON.stringify(s)));
  return saving;
};

function defaultFolder() {
  const pictures = path.join(app.getPath('pictures'), 'Google Photos');
  // On many Windows computers "Pictures" is itself copied to OneDrive.
  return syncedBy(pictures) ? path.join(app.getPath('home'), 'Google Photos') : pictures;
}

function startWorker() {
  worker = utilityProcess.fork(path.join(here, 'worker.js'), [], { serviceName: 'Photo downloader' });
  worker.on('message', (m) => {
    if (m.progress) { win?.webContents.send('progress', m.progress); return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.reject(Object.assign(new Error(m.error.message), { kind: m.error.kind })); else w?.resolve(m.value);
  });
  worker.on('exit', () => {
    worker = null;
    for (const w of waiting.values()) w.reject(new Error('The download stopped unexpectedly. Start it again: it continues where it stopped.'));
    waiting.clear();
  });
}

function ask(job, args = {}) {
  if (!worker) startWorker();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, job, args });
  });
}

/** One job at a time, with the computer kept awake. */
async function longJob(job, args) {
  if (running) return { error: { kind: 'other', message: 'Already busy.' } };
  running = job;
  const awake = powerSaveBlocker.start('prevent-app-suspension');
  try { return { value: await ask(job, { ...args, profile: browserProfile() }) }; } catch (e) { return { error: { kind: e.kind ?? 'other', message: e.message } }; } finally {
    running = null;
    powerSaveBlocker.stop(awake);
    win?.setProgressBar(-1);
    if (win && !quitting) win.show();
  }
}

function handlers() {
  const handle = (name, fn) => ipcMain.handle(name, (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame) throw new Error('refused');
    return fn(...args);
  });
  handle('settings', async () => ({ ...await readSettings(), defaultDest: defaultFolder(), hasBrowser: await ask('browser') }));
  handle('has-browser', () => ask('browser'));
  handle('save', (s) => saveSettings(s));
  handle('open-link', (key) => (Object.hasOwn(LINKS, key) ? shell.openExternal(LINKS[key]) : null));
  handle('choose-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose where to keep your photos', properties: ['openDirectory', 'createDirectory'] });
    if (!r.filePaths[0]) return null;
    // Choosing "Pictures" should not scatter folders all over it.
    const picked = r.filePaths[0];
    const already = await fs.access(path.join(picked, DETAILS)).then(() => true, () => false);
    return already || path.basename(picked) === 'Google Photos' ? picked : path.join(picked, 'Google Photos');
  });
  handle('folder-info', async (dest) => ({ syncedBy: syncedBy(dest), ...await ask('space', { dest }).catch(() => ({ free: null })) }));
  handle('sign-in', () => longJob('signin'));
  handle('signed-in', () => worker?.postMessage({ signedIn: true }));
  handle('look', () => longJob('look'));
  handle('export', ({ dest, albums, sample }) => longJob('export', { dest, albums, sample }));
  handle('sign-out', () => longJob('forget'));
  handle('verify', ({ dest }) => longJob('verify', { dest }));
  handle('cancel', () => worker?.postMessage({ cancel: true }));
  handle('taskbar', (fraction) => win.setProgressBar(fraction));
  handle('show-folder', async (dest) => {
    const inner = path.join(dest, TIMELINE);
    return shell.openPath(await fs.access(inner).then(() => inner, () => dest));
  });
  handle('show-report', (dest) => shell.openPath(path.join(dest, DETAILS, 'last report.txt')));
}

function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 740, minWidth: 640, minHeight: 560, title: 'Google Photos Exit', backgroundColor: '#f6f4ef',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (quitting) return;
    if (running === 'signin') {
      // Let the browser save the sign-in before the app goes away.
      e.preventDefault(); quitting = true;
      worker?.postMessage({ signedIn: true });
      setTimeout(() => app.quit(), 1500);
      return;
    }
    if (!running) return;
    e.preventDefault();
    dialog.showMessageBox(win, {
      type: 'question', buttons: ['Keep going', 'Stop and quit'], defaultId: 0, cancelId: 0,
      message: 'Your photos are still being downloaded.', detail: 'If you quit now, you can continue later from where it stopped.',
    }).then(({ response }) => { if (response === 1) { quitting = true; app.quit(); } });
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(here, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    handlers();
    createWindow();
  });
}
