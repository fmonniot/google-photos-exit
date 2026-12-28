// Runs the browser and the downloads outside the window's process, so that the window never freezes.
import fs from 'node:fs/promises';
import path from 'node:path';
import { findBrowser, quit } from './core/browser.js';
import { exportPhotos } from './core/exporter.js';
import { DETAILS, Library } from './core/library.js';
import { Session, forget, signInWindow } from './core/session.js';

const port = process.parentPort;
let abort = null;
let signingIn = null;
let session = null;

function throttled(send) {
  let last = 0;
  let phase;
  return (p) => {
    const now = Date.now();
    if (now - last < 150 && p.phase === phase) return;
    last = now; phase = p.phase;
    send(p);
  };
}

async function nearestExisting(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (await fs.stat(d).then(() => true, () => false)) return d;
    if (path.dirname(d) === d) return d;
  }
}

async function closeSession() {
  const s = session;
  session = null;
  await s?.close();
}

/** Opens Google Photos for one job. The browser window closes when the job ends, whatever happens. */
async function withSession({ profile }, { signal }, fn) {
  await closeSession();
  try {
    session = await Session.open(profile, signal);
    return await fn(session);
  } finally { await closeSession(); }
}

const jobs = {
  browser: async () => Boolean(findBrowser()),

  /** Ends when the person closes the sign-in window or says that they are done. */
  async signin({ profile }) {
    await closeSession();
    signingIn = signInWindow(profile);
    try { await signingIn.exited; } finally { signingIn = null; }
    return true;
  },

  look: (args, ctx) => withSession(args, ctx, async (s) => {
    const items = await s.list(ctx.onProgress);
    return {
      account: s.account, count: items.length, videos: items.filter((i) => i.video).length,
      bytes: items.reduce((n, i) => n + (i.size ?? 0), 0), at: Date.now(),
    };
  }),

  export: (args, ctx) => withSession(args, ctx, async (s) => {
    const items = await s.list(ctx.onProgress);
    const r = await exportPhotos(s, items, args.dest, { albums: args.albums, sample: args.sample, ...ctx });
    return { ...r, account: s.account, at: Date.now() };
  }),

  async forget({ profile }) { await closeSession(); await forget(profile); },

  async verify({ dest }, ctx) {
    // Opening a library creates its folder, so check first that there is one.
    await fs.access(path.join(dest, DETAILS));
    const library = await Library.open(dest);
    try { return await library.verify(ctx); } finally { await library.close(); }
  },

  async space({ dest }) {
    const s = await fs.statfs(await nearestExisting(dest));
    return { free: s.bavail * s.bsize };
  },
};

port.on('message', async ({ data }) => {
  if (data.cancel) { abort?.abort(); return; }
  if (data.signedIn) { if (signingIn) await quit(signingIn); return; }
  const { id, job, args } = data;
  const controller = new AbortController();
  if (job !== 'space' && job !== 'browser') abort = controller;
  try {
    const value = await jobs[job](args, { signal: controller.signal, onProgress: throttled((progress) => port.postMessage({ progress })) });
    port.postMessage({ id, value });
  } catch (e) {
    port.postMessage({ id, error: controller.signal.aborted ? { kind: 'cancelled' } : { kind: e.kind ?? 'other', message: e.kind ? e.message : friendly(e) } });
  }
});

function friendly(e) {
  if (e.code === 'EACCES' || e.code === 'EPERM') return 'This computer does not allow writing to that folder. Please choose another one.';
  if (e.code === 'ENOENT') return 'The folder could not be found. If it is on an external drive, check that the drive is plugged in.';
  if (e.code === 'ENOSPC') return 'The disk is full.';
  return `Something unexpected went wrong: ${e.message}`;
}
