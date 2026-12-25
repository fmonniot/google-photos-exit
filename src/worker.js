// Runs the copying outside the window's process, so that the window never freezes.
import fs from 'node:fs/promises';
import path from 'node:path';
import { importPlan, spaceNeeded } from './core/importer.js';
import { DETAILS, Library } from './core/library.js';
import { buildPlan } from './core/plan.js';

const port = process.parentPort;
let abort = null;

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

async function start({ files, dest, albums, expectedParts }, ctx) {
  const plan = await buildPlan(files, ctx);
  try {
    if (!plan.items.length) {
      return { kind: 'nothing', badArchives: plan.badArchives.map(({ name, message }) => ({ name, message })), otherFiles: plan.otherFiles };
    }
    const library = await Library.open(dest);
    let need;
    try { need = await spaceNeeded(plan, library, albums); } finally { await library.close(); }
    const s = await fs.statfs(dest);
    const free = s.bavail * s.bsize;
    if (need + 200e6 > free) return { kind: 'space', need, free };
    return { kind: 'done', ...await importPlan(plan, dest, { albums, expectedParts, ...ctx }) };
  } finally { plan.close(); }
}

const jobs = {
  import: start,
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
  const { id, job, args } = data;
  const controller = new AbortController();
  if (job !== 'space') abort = controller;
  try {
    const value = await jobs[job](args, { signal: controller.signal, onProgress: throttled((progress) => port.postMessage({ progress })) });
    port.postMessage({ id, value });
  } catch (e) {
    port.postMessage({ id, error: controller.signal.aborted ? 'cancelled' : (e.name === 'DiskError' ? e.message : friendly(e)) });
  }
});

function friendly(e) {
  if (e.code === 'EACCES' || e.code === 'EPERM') return 'This computer does not allow writing to that folder. Please choose another one.';
  if (e.code === 'ENOENT') return 'The folder could not be found. If it is on an external drive, check that the drive is plugged in.';
  if (e.code === 'ENOSPC') return 'The disk is full.';
  return `Something unexpected went wrong: ${e.message}`;
}
