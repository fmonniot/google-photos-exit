import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell, utilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncedBy } from './core/cloud.js';
import { DETAILS, TIMELINE } from './core/library.js';
import { parseArchiveName } from './core/names.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// The only web pages this app can open.
const LINKS = {
  takeout: 'https://takeout.google.com/',
  manage: 'https://takeout.google.com/manage',
  photos: 'https://photos.google.com/',
  storage: 'https://one.google.com/storage',
};

let win;
let worker;
let running = false;
let quitting = false;
const waiting = new Map();
let nextId = 1;

// The automatic test uses folders of its own instead of the user's.
const testHome = process.env.GPE_TEST_HOME;
if (testHome) {
  for (const [name, folder] of [['userData', 'profile'], ['downloads', 'Downloads'], ['pictures', 'Pictures']]) app.setPath(name, path.join(testHome, folder));
}

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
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
  worker = utilityProcess.fork(path.join(here, 'worker.js'), [], { serviceName: 'Photo copier' });
  worker.on('message', (m) => {
    if (m.progress) { win?.webContents.send('progress', m.progress); return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.reject(new Error(m.error)); else w?.resolve(m.value);
  });
  worker.on('exit', () => {
    worker = null;
    for (const w of waiting.values()) w.reject(new Error('The copy stopped unexpectedly. Start it again: it continues where it stopped.'));
    waiting.clear();
  });
}

function ask(job, args) {
  if (!worker) startWorker();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, job, args });
  });
}

async function longJob(job, args) {
  if (running) return { error: 'Already busy.' };
  running = true;
  const awake = powerSaveBlocker.start('prevent-app-suspension');
  try { return { value: await ask(job, args) }; } catch (e) { return { error: e.message }; } finally {
    running = false;
    powerSaveBlocker.stop(awake);
    win?.setProgressBar(-1);
  }
}

const isZip = (f) => /\.(zip|tgz|tar\.gz)$/i.test(f);
async function describe(files) {
  const out = [];
  for (const file of new Set(files)) {
    const st = await fs.stat(file).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      const names = await fs.readdir(file).catch(() => []);
      out.push(...await describe(names.filter((n) => parseArchiveName(n)).map((n) => path.join(file, n))));
    } else if (isZip(file)) {
      out.push({ file, name: path.basename(file), size: st.size, takeout: Boolean(parseArchiveName(path.basename(file))) });
    }
  }
  return out;
}

function handlers() {
  const handle = (name, fn) => ipcMain.handle(name, (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame) throw new Error('refused');
    return fn(...args);
  });
  handle('settings', async () => ({ ...await readSettings(), defaultDest: defaultFolder() }));
  handle('save', (s) => saveSettings(s));
  handle('open-link', (key) => (Object.hasOwn(LINKS, key) ? shell.openExternal(LINKS[key]) : null));
  handle('scan-downloads', async () => {
    const dir = app.getPath('downloads');
    const names = await fs.readdir(dir).catch(() => []);
    return {
      found: await describe(names.filter((n) => parseArchiveName(n)).map((n) => path.join(dir, n))),
      unfinished: names.filter((n) => /takeout-.*\.(crdownload|part|download|partial)$/i.test(n)).length,
    };
  });
  handle('describe', (files) => describe(files.map(String)));
  handle('choose-files', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the files you downloaded from Google', defaultPath: app.getPath('downloads'), properties: ['openFile', 'multiSelections'], filters: [{ name: 'Google downloads', extensions: ['zip', 'tgz', 'gz'] }] });
    return describe(r.filePaths);
  });
  handle('choose-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose where to keep your photos', properties: ['openDirectory', 'createDirectory'] });
    if (!r.filePaths[0]) return null;
    // Choosing "Pictures" should not scatter folders all over it.
    const picked = r.filePaths[0];
    const already = await fs.access(path.join(picked, DETAILS)).then(() => true, () => false);
    return already || path.basename(picked) === 'Google Photos' ? picked : path.join(picked, 'Google Photos');
  });
  handle('folder-info', async (dest) => ({ syncedBy: syncedBy(dest), ...await ask('space', { dest }).catch(() => ({ free: null })) }));
  handle('import', (args) => longJob('import', args));
  handle('verify', (args) => longJob('verify', args));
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
    if (!running || quitting) return;
    e.preventDefault();
    dialog.showMessageBox(win, {
      type: 'question', buttons: ['Keep copying', 'Stop and quit'], defaultId: 0, cancelId: 0,
      message: 'Your photos are still being copied.', detail: 'If you quit now, you can continue later from where it stopped.',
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
