// Finds the Chrome or Edge that is already on this computer, and opens it with a profile of its own.
// The person's normal browser windows, bookmarks and sign-ins are never touched.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stop } from './errors.js';

function candidates() {
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    return [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']]
      .flatMap((parts) => roots.map((r) => path.join(r, ...parts)));
  }
  if (process.platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
      .flatMap((n) => ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => `${d}/${n}.app/Contents/MacOS/${n}`));
  }
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'chromium', 'chromium-browser']
    .flatMap((n) => dirs.map((d) => path.join(d, n)));
}

function usable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'linux') return true;
    // Snap browsers are not allowed to use our profile folder or an external drive.
    if (fs.realpathSync(file).startsWith('/snap/') || file.startsWith('/snap/') || fs.realpathSync(file) === '/usr/bin/snap') return false;
    const head = Buffer.alloc(4096);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    return !(head.toString('latin1', 0, 2) === '#!' && head.includes('/snap/'));
  } catch { return false; }
}

export const findBrowser = () => candidates().find(usable) ?? null;

export function launch(profile, args, { pipe = false } = {}) {
  const file = findBrowser();
  if (!file) throw stop('no-browser');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const env = { ...process.env };
  // The AppImage points this at its own libraries, which would break the browser.
  if (env.APPIMAGE) delete env.LD_LIBRARY_PATH;
  const extra = process.env.GPE_TEST_BROWSER_ARGS?.split(' ').filter(Boolean) ?? [];
  const child = spawn(file, [
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...(pipe ? ['--remote-debugging-pipe'] : []), ...extra, ...args,
  ], { env, stdio: pipe ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore' });
  child.exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  return child;
}

async function waitFor(promise, ms) {
  let timer;
  try { return await Promise.race([promise.then(() => true), new Promise((r) => { timer = setTimeout(r, ms, false); })]); } finally { clearTimeout(timer); }
}

/** Asks the browser to quit, as closing its last window would, so that it saves the sign-in. */
export async function quit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') await new Promise((r) => { execFile('taskkill', ['/PID', String(child.pid)], r); });
  else child.kill('SIGTERM');
  // A browser that does not listen still writes the sign-in to disk every 30 seconds. Do not cut that off.
  if (!await waitFor(child.exited, 40000)) { child.kill('SIGKILL'); await waitFor(child.exited, 5000); }
}

/** Talks to a browser over the private pipe it was started with. No network port is opened. */
export class Connection extends EventEmitter {
  constructor(child) {
    super();
    this.setMaxListeners(0);
    this.child = child;
    this.open = true;
    this.waiting = new Map();
    this.nextId = 1;
    let parts = [];
    const [out, input] = [child.stdio[3], child.stdio[4]];
    input.on('data', (chunk) => {
      let from = 0;
      for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, from)) {
        parts.push(chunk.subarray(from, end));
        this.#receive(JSON.parse(Buffer.concat(parts).toString('utf8')));
        parts = [];
        from = end + 1;
      }
      if (from < chunk.length) parts.push(chunk.subarray(from));
    });
    const lost = () => this.#lost();
    input.on('close', lost); input.on('error', lost); out.on('error', lost);
    child.once('exit', lost); child.once('error', lost);
  }

  #lost() {
    if (!this.open) return;
    this.open = false;
    for (const w of this.waiting.values()) w.reject(stop('closed'));
    this.waiting.clear();
    this.emit('lost');
  }

  #receive(m) {
    if (m.id === undefined) { this.emit(m.method, m.params, m.sessionId); return; }
    const w = this.waiting.get(m.id);
    this.waiting.delete(m.id);
    if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`)); else w?.resolve(m.result);
  }

  send(method, params = {}, sessionId = undefined) {
    if (!this.open) return Promise.reject(stop('closed'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject, method });
      this.child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  async close() {
    if (this.open) this.send('Browser.close').catch(() => {});
    if (!await waitFor(this.child.exited, 8000)) await quit(this.child);
  }
}
