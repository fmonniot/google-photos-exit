// A signed-in Google Photos website, in a browser window that this app opened.
// The requests are the ones the website makes itself, one at a time and at a calm pace.
// Nothing here hides that the browser is controlled by an app: if Google says no, we stop.
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, launch } from './browser.js';
import { PhotosError, stop } from './errors.js';
import * as shapes from './shapes.js';

const test = Boolean(process.env.GPE_TEST_HOME);
export const SITE = (test && process.env.GPE_TEST_SITE) || 'https://photos.google.com';
const PAUSE = test ? 0 : 400; // between two requests, in milliseconds
const RETRY = test ? [50, 100, 200] : [5000, 20000, 60000];
const STALLED = test ? 5000 : 120000;
const NO_START = test ? 1500 : 45000; // after the Download command of the website

// These two run inside the web page.
function pageState() {
  const w = window.WIZ_global_data;
  return { url: location.href, ready: document.readyState, signedIn: Boolean(w?.SNlM0e), account: w?.oPEP7c ?? null };
}
async function pageRequest(id, payload) {
  const w = window.WIZ_global_data;
  const query = new URLSearchParams({ rpcids: id, 'source-path': location.pathname, 'f.sid': w.FdrFJe, bl: w.cfb2h, pageId: 'none', rt: 'c' });
  const body = new URLSearchParams({ 'f.req': JSON.stringify([[[id, JSON.stringify(payload), null, 'generic']]]), at: w.SNlM0e });
  try {
    const r = await fetch(`${w.eptZe}data/batchexecute?${query}`, { method: 'POST', body, credentials: 'include', signal: AbortSignal.timeout(60000) });
    return { status: r.status, url: r.url, body: await r.text() };
  } catch (e) { return { error: String(e) }; }
}

const header = (headers, name) => headers?.find((h) => h.name.toLowerCase() === name)?.value ?? null;

export class Session {
  static async open(profile, signal) {
    const s = new Session();
    s.signal = signal;
    s.lastRequest = 0;
    s.browser = new Connection(launch(profile, ['about:blank'], { pipe: true }));
    try {
      await s.browser.send('Browser.getVersion');
      s.main = await s.#tab();
      s.downloads = await s.#tab();
      s.browser.on('Fetch.requestPaused', (e, id) => { if (id === s.downloads) s.#answer(e).catch(() => {}); });
      await s.browser.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] }, s.downloads);
      await s.#load();
      return s;
    } catch (e) { await s.close(); throw e; }
  }

  get alive() { return this.browser.open; }
  close() { return this.browser.close(); }

  async #tab() {
    const { targetId } = await this.browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.browser.send('Target.attachToTarget', { targetId, flatten: true });
    await this.browser.send('Page.enable', {}, sessionId);
    return sessionId;
  }

  async #inPage(fn, ...args) {
    const r = await this.browser.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true }, this.main);
    if (r.exceptionDetails) throw new PhotosError('network', 'the page did not answer', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** Opens Google Photos and makes sure that somebody is signed in. */
  async #load() {
    const { errorText } = await this.browser.send('Page.navigate', { url: `${SITE}/` }, this.main);
    if (errorText) throw stop('offline', errorText);
    for (let i = 0; i < 120; i += 1) {
      this.signal?.throwIfAborted();
      const s = await this.#inPage(pageState).catch((e) => { if (e.kind === 'closed') throw e; return null; });
      if (s?.ready === 'complete' || s?.signedIn) {
        const at = new URL(s.url);
        if (at.pathname.startsWith('/sorry')) throw stop('blocked', 'traffic page');
        if (at.origin === new URL(SITE).origin && s.signedIn) { this.account = s.account; return; }
        // Leave time for a last redirect before deciding.
        if (i > 6) throw stop('signed-out', at.origin + at.pathname);
      }
      await sleep(500);
    }
    throw stop('offline', 'the page did not load');
  }

  /** Resolves if Google Photos still answers, and otherwise says what is wrong. */
  check() { return this.#load(); }

  async #pace() {
    this.signal?.throwIfAborted();
    const wait = this.lastRequest + PAUSE - Date.now();
    if (wait > 0) await sleep(wait, undefined, { signal: this.signal });
    this.lastRequest = Date.now();
  }

  /** Repeats what failed because of the network, and gives up for good if Google asks us to slow down. */
  async #retrying(fn) {
    for (let i = 0; ; i += 1) {
      try { await this.#pace(); return await fn(i); } catch (e) {
        if (e.kind !== 'network' && e.kind !== 'busy') throw e;
        if (i >= RETRY.length) throw e.kind === 'busy' ? stop('blocked', e.detail) : stop('offline', e.detail || e.message);
        await sleep(RETRY[i], undefined, { signal: this.signal });
      }
    }
  }

  #request([id, payload]) {
    let reloaded = false;
    return this.#retrying(async () => {
      const r = await this.#inPage(pageRequest, id, payload);
      if (r.error) throw new PhotosError('network', 'no answer', r.error);
      if (r.status === 429) throw new PhotosError('busy', 'too many requests', `${id} 429`);
      if (r.status >= 500) throw new PhotosError('network', 'server error', `${id} ${r.status}`);
      const answer = r.status === 200 ? shapes.unwrap(r.body, id) : null;
      if (!answer) {
        // The page's own pass expires after a while. A fresh page has a new one, or shows we are signed out.
        if (reloaded) throw stop('changed', `${id} ${r.status}`);
        reloaded = true;
        await this.#load();
        throw new PhotosError('network', 'page reloaded', `${id} ${r.status}`);
      }
      if ('refused' in answer) throw new PhotosError('item', 'Google refused this request', `${id} refused ${answer.refused}`);
      return answer.data;
    });
  }

  async #pages(request, read, onPage = () => {}) {
    const items = [];
    const seen = new Set();
    let next = null;
    do {
      const page = read(await this.#request(request(next)));
      // An empty page without a mark, after a page that promised more, means that something was cut off.
      if (next && !page.next && !page.items.length) throw stop('changed', 'list cut off');
      if (page.next && seen.has(page.next)) throw stop('changed', 'list repeats');
      seen.add(page.next);
      items.push(...page.items);
      onPage(items.length);
      next = page.next;
    } while (next);
    return items;
  }

  /** Everything in the library and the archive, with names and sizes. */
  async list(onProgress = () => {}) {
    const all = await this.#pages(shapes.requests.library, shapes.libraryPage, (n) => onProgress({ phase: 'listing', found: n }));
    const items = [...new Map(all.map((i) => [i.key, i])).values()];
    for (let i = 0; i < items.length; i += 200) {
      const part = items.slice(i, i + 200);
      const found = shapes.details(await this.#request(shapes.requests.details(part.map((x) => x.key))));
      for (const x of part) Object.assign(x, found.get(x.key) ?? { name: null, size: null, description: null });
      onProgress({ phase: 'listing', found: items.length });
    }
    return items;
  }

  async albums() {
    const all = await this.#pages(shapes.requests.albums, shapes.albumsPage);
    return all.filter((a) => a.title);
  }

  albumItems(album) {
    return this.#pages((next) => shapes.requests.album(album.key, next, album.auth), shapes.albumPage);
  }

  async links(key) { return shapes.downloadLinks(await this.#request(shapes.requests.downloadLinks(key))); }

  /** Where the browser puts its downloads. */
  async saveTo(dir) {
    this.dir = dir;
    await this.browser.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });
  }

  /** Decides what to do with the first bytes of an answer: save it, or say why not. */
  async #answer(e) {
    const send = (method, params = {}) => this.browser.send(`Fetch.${method}`, { requestId: e.requestId, ...params }, this.downloads);
    const status = e.responseStatusCode;
    if (e.responseErrorReason || !status || (status >= 300 && status < 400)) { await send('continueRequest'); return; }
    const refuse = async (error) => { this.current?.fail(error); await send('failRequest', { errorReason: 'Aborted' }); };
    const type = header(e.responseHeaders, 'content-type') ?? '';
    const length = Number(header(e.responseHeaders, 'content-length')) || null;
    if (status === 429) await refuse(new PhotosError('busy', 'too many requests', 'download 429'));
    else if (status >= 500) await refuse(new PhotosError('network', 'server error', `download ${status}`));
    else if (status !== 200) await refuse(new PhotosError('item', 'Google did not give this file', `download ${status}`));
    else if (/^(text\/|application\/(json|xhtml))/i.test(type)) {
      await refuse(new URL(e.request.url).pathname.startsWith('/sorry') ? stop('blocked', 'traffic page') : new PhotosError('item', 'Google sent a web page instead of the photo', 'download html'));
    } else if (this.current?.unlessSize && length === this.current.unlessSize) await refuse(null);
    else {
      // Without this, the browser would show some files instead of saving them.
      const headers = e.responseHeaders.filter((h) => h.name.toLowerCase() !== 'content-disposition');
      const disposition = header(e.responseHeaders, 'content-disposition');
      headers.push({ name: 'Content-Disposition', value: disposition ? disposition.replace(/^\s*inline/i, 'attachment') : 'attachment' });
      await send('continueResponse', { responseCode: 200, responseHeaders: headers });
    }
  }

  /** Runs `start`, which must make the browser download one file, and waits for that file. */
  async #receive(start, { unlessSize = null, onBytes = () => {}, mayNotStart = false } = {}) {
    const b = this.browser;
    let timer; let guid; let clean = () => {};
    try {
      return await new Promise((resolve, reject) => {
        const touch = () => {
          clearTimeout(timer);
          timer = setTimeout(() => reject(new PhotosError('network', 'the download stopped moving')), STALLED);
        };
        let name = null;
        const begin = (e) => { if (!guid) { guid = e.guid; name = e.suggestedFilename || null; touch(); } };
        const progress = (e) => {
          if (e.guid !== guid) return;
          touch();
          onBytes(e.receivedBytes);
          if (e.state === 'completed') { guid = null; resolve({ file: path.join(this.dir, e.guid), name }); }
          if (e.state === 'canceled') { guid = null; reject(new PhotosError('network', 'the download was interrupted')); }
        };
        const lost = () => reject(stop('closed'));
        const aborted = () => reject(this.signal.reason);
        b.on('Browser.downloadWillBegin', begin); b.on('Browser.downloadProgress', progress); b.on('lost', lost);
        this.signal?.addEventListener('abort', aborted);
        clean = () => {
          b.off('Browser.downloadWillBegin', begin); b.off('Browser.downloadProgress', progress); b.off('lost', lost);
          this.signal?.removeEventListener('abort', aborted);
        };
        this.current = { unlessSize, fail: (e) => (e ? reject(e) : resolve(null)) };
        touch();
        if (mayNotStart) { clearTimeout(timer); timer = setTimeout(() => reject(new PhotosError('item', 'Google did not give this file', 'no download')), NO_START); }
        start().catch(reject);
      });
    } finally {
      clearTimeout(timer); clean();
      this.current = null;
      if (guid) await b.send('Browser.cancelDownload', { guid }).catch(() => {});
    }
  }

  /** Saves one file. Gives null if the file turns out to have exactly the size `unlessSize`. */
  download(url, options) {
    return this.#retrying(() => this.#receive(async () => {
      const r = await this.browser.send('Page.navigate', { url }, this.downloads);
      // "Aborted" only means that the page became a download.
      if (r.errorText && !/ABORTED/.test(r.errorText)) throw new PhotosError('network', 'no answer', r.errorText);
    }, options));
  }

  /** The website's own Download command, for when the direct way does not work. */
  downloadFromPage(key, options) {
    return this.#retrying(async () => {
      const b = this.browser;
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
      try {
        const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
        await b.send('Page.enable', {}, sessionId);
        await b.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
        const loaded = new Promise((r) => { b.on('Page.loadEventFired', function on(_e, id) { if (id === sessionId) { b.off('Page.loadEventFired', on); r(); } }); });
        await b.send('Page.navigate', { url: `${SITE}/photo/${encodeURIComponent(key)}` }, sessionId);
        await Promise.race([loaded, sleep(30000, undefined, { ref: false })]);
        await sleep(test ? 50 : 1500); // the page listens to the keyboard a moment after it has loaded
        return await this.#receive(async () => {
          const d = { key: 'D', code: 'KeyD', windowsVirtualKeyCode: 68, modifiers: 8 };
          await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...d }, sessionId);
          await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...d }, sessionId);
        }, { ...options, mayNotStart: true });
      } finally { await b.send('Target.closeTarget', { targetId }).catch(() => {}); }
    });
  }
}

/** Opens an ordinary browser window where the person signs in. The app cannot see what happens in it. */
export const signInWindow = (profile) => launch(profile, ['--new-window', `${SITE}/login`]);
export const forget = (profile) => fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
