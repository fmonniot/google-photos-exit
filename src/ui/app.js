const { api } = window;
const $main = document.getElementById('main');

const STEPS = [['welcome', 'Start'], ['signin', 'Sign in'], ['where', 'Choose a folder'], ['copy', 'Download'], ['free', 'Free up space']];
const SAMPLE = 20;
const DAY = 24 * 60 * 60 * 1000;
const state = { step: 'welcome', found: null, dest: null, albums: true, result: null, checks: [], busy: null, progress: null, error: null, hasBrowser: true };

// ---- small helpers -------------------------------------------------------

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n) n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}
const p = (...c) => el('p', {}, ...c);
const soft = (...c) => el('p', { className: 'soft' }, ...c);
const b = (t) => el('strong', {}, t);
const btn = (text, onclick, primary, disabled) => el('button', { className: `btn${primary ? ' primary' : ''}`, onclick, disabled: Boolean(disabled) }, text);
const link = (text, onclick) => el('button', { className: 'link', onclick }, text);
const note = (kind, ...c) => el('div', { className: `note ${kind}`, role: kind === 'bad' ? 'alert' : 'note' }, ...c);
const row = (...c) => el('div', { className: 'row' }, ...c);
const steps = (...items) => el('ol', { className: 'do' }, items.map((i) => el('li', {}, ...[i].flat())));
const num = (n) => n.toLocaleString('en');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
function size(bytes) {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;
}
const list = (items, max = 6) => el('ul', {}, items.slice(0, max).map((i) => el('li', {}, i)), items.length > max && el('li', {}, `and ${num(items.length - max)} more, listed in the full report`));

function persist() {
  const { step, dest, albums, result, checks, found } = state;
  api.save({ step: step === 'copy' && !result ? 'where' : step, dest, albums, result, checks, found });
}
function go(step) {
  state.step = step; state.error = null;
  persist(); render();
  $main.scrollTop = 0; $main.focus();
}
function allowed(step) {
  if (state.busy) return step === state.step;
  if (step === 'where') return Boolean(state.found);
  if (step === 'copy' || step === 'free') return Boolean(state.result);
  return true;
}
const problem = () => state.error && note('bad', p(state.error));

// ---- pages ---------------------------------------------------------------

const pages = {
  welcome: () => [
    el('h1', {}, 'Bring your Google Photos home'),
    p('This app downloads your photos and videos from Google Photos to a folder on this computer. Afterwards you can remove them from Google to get your storage back.'),
    steps(
      [b('You sign in to Google Photos'), ' in a browser window that this app opens.'],
      [b('The app downloads everything,'), ' sorted by year and month, with your albums. This can take several hours, and you can stop and continue whenever you like.'],
      [b('You free up space in Google Photos.'), ' The app shows you how, once everything is safely on this computer.'],
    ),
    note('', p(b('This app never deletes anything.'), ' It never sees your Google password, and your photos go straight from Google to this computer.')),
    soft('Google does not offer an official way for apps to do this. This app uses the Google Photos website, one photo at a time. Google might ask you to confirm that it is you, or in rare cases limit an account that downloads a lot.'),
    row(btn('Start', () => go('signin'), true), state.result && link('See my last download', () => go('copy'))),
    state.found && p(link('Sign out and forget my Google account', signOut)),
  ],

  signin: () => {
    if (!state.hasBrowser) {
      return [
        el('h1', {}, 'You need Chrome or Edge'),
        p('This app uses Google Chrome or Microsoft Edge to open Google Photos, and neither was found on this computer. Chrome is free.'),
        row(btn('Get Google Chrome', () => api.openLink('chrome'), true), btn('I have installed it', async () => { state.hasBrowser = await api.hasBrowser(); render(); })),
      ];
    }
    return [
      el('h1', {}, 'Sign in to Google Photos'),
      state.found && note('', p(`Signed in${state.found.account ? ' as ' : ''}`, state.found.account && b(state.found.account), '.')),
      p('A new browser window will open on the Google Photos page. It is separate from your usual browser, so you have to sign in even if you are already signed in there.'),
      steps(
        'Sign in with the Google account that has your photos.',
        'Wait until you can see your photos.',
        ['Come back to this window and click ', b('I can see my photos'), '.'],
      ),
      problem(),
      row(btn(state.found ? 'Sign in again' : 'Open Google Photos', signIn, !state.found), state.found && btn('Next', () => go('where'), true)),
      state.found && p(link('Use another Google account', signOut)),
    ];
  },

  where: () => {
    const f = state.found;
    const info = state.folderInfo;
    const needed = f.bytes;
    return [
      el('h1', {}, 'Where should your photos go?'),
      note('', p(b(`${plural(f.count, 'photo or video', 'photos and videos')}, ${size(f.bytes)}`), f.account ? ` in the Google Photos of ${f.account}.` : ' in your Google Photos.')),
      p('An external drive works too. Keep it plugged in until the download is finished.'),
      el('div', { className: 'path' }, state.dest),
      row(btn('Choose another folder…', async () => { const d = await api.chooseFolder(); if (d) { if (d !== state.dest) state.result = null; state.dest = d; persist(); await loadFolder(); } })),
      info?.syncedBy && note('warn', p(b(`This folder is copied to ${info.syncedBy}.`), ' Your photos would fill up your online storage there. A folder outside it is a better choice.')),
      info && info.free !== null && (info.free < needed
        ? note('warn', p(b('This disk may be too small.'), ` The photos need up to ${size(needed)} and ${size(info.free)} is free. Choose another disk, such as an external drive.`))
        : soft(`${size(info.free)} free on this disk.`)),
      el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: state.albums, onchange: (e) => { state.albums = e.target.checked; persist(); } }), el('span', {}, 'Recreate my albums as folders')),
      problem(),
      row(btn('Download all my photos', () => copy(null), true), f.count > SAMPLE && btn(`Try with ${SAMPLE} photos first`, () => copy(SAMPLE))),
      soft('Photos that are already in this folder are not downloaded again.'),
    ];
  },

  copy: () => (state.busy ? working() : finished()),

  free: () => {
    const r = state.result;
    if (r.verdict !== 'complete') {
      return [
        el('h1', {}, 'Not yet'),
        note('bad', p(b('Please don’t delete anything from Google Photos.'), r.verdict === 'sample' ? ' So far only a few photos were downloaded, to try the app.' : ' Some photos are not safely on this computer yet.')),
        row(r.verdict === 'sample' ? btn('Download all my photos', () => go('where'), true) : btn('See what is missing', () => go('copy'), true)),
      ];
    }
    const checks = [
      'I opened the folder and looked at photos and videos from several different years.',
      'My photos are in a second place too, such as an external drive. Computers break, and after this Google no longer has a copy.',
    ];
    const guide = el('div', { hidden: !checks.every((_, i) => state.checks[i]) }, freeGuide(r));
    return [
      el('h1', {}, 'Free up space in Google Photos'),
      Date.now() - r.at > DAY && note('warn', p(b(`This download is from ${new Date(r.at).toLocaleDateString()}.`), ' Photos you took since then are not in it. Download again before you delete anything: it only takes what is new.'), row(btn('Download what is new', () => copy(null)))),
      p('Before you delete anything, tick these boxes. Take your time: there is no rush.'),
      checks.map((c, i) => el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: Boolean(state.checks[i]), onchange: (e) => { state.checks[i] = e.target.checked; persist(); guide.hidden = !checks.every((_, j) => state.checks[j]); } }), el('span', {}, c))),
      row(btn('Open my photos', () => api.showFolder(state.dest)), btn('Check my copies again', recheck)),
      verifyNote(),
      guide,
    ];
  },
};

function freeGuide(r) {
  return [
    note('warn',
      p(b('Deleting in Google Photos also deletes from phones and tablets.'), ' On every phone that uses this account, first open Google Photos, tap your picture, then turn off Backup in the settings. The photos then stay on the phone.'),
      p('Photos you delete also disappear from albums you shared with other people.'),
      p('The Locked Folder, the bin and photos that only other people have in shared albums are not part of this download.')),
    el('h2', {}, 'What to delete'),
    p('Start with one year and see how it goes. This is what each year holds:'),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Year'), el('th', {}, 'Photos and videos'), el('th', {}, 'Size'))),
      el('tbody', {}, r.years.map((y) => el('tr', {}, el('td', {}, String(y.year)), el('td', {}, num(y.count)), el('td', {}, size(y.bytes)))))),
    soft('Some photos saved before June 2021 never counted towards your storage, so deleting those may free nothing.'),
    el('h2', {}, 'How to delete'),
    steps(
      ['Open Google Photos on this computer. ', link('Open Google Photos', () => api.openLink('photos'))],
      'Point at the first photo you want to remove and click the tick in its corner.',
      ['Scroll to the last one, hold ', b('Shift'), ' and click it. Everything in between is selected.'],
      ['Click the ', b('bin'), ' at the top right.'],
      ['Your space comes back when the bin is emptied. Google does that by itself after 30 days. Until then you can still ', b('restore'), ' photos from the bin.'],
    ),
    p(link('See how much Google storage I use', () => api.openLink('storage'))),
  ];
}

const PHASES = {
  signin: ['Sign in to Google Photos', 'Sign in in the browser window that has just opened. When you can see your photos there, click the button below.'],
  looking: ['Looking at your Google Photos', 'A browser window opens for this. Leave it open: it closes by itself.'],
  downloading: ['Downloading your photos', 'This can take several hours for a big collection. You can use your computer for other things, but leave this app and the Google Photos browser window open. You can minimise both.'],
  albums: ['Recreating your albums', 'Almost done.'],
  verifying: ['Checking your photos', 'This reads every photo again.'],
  forget: ['Signing out', ''],
};

function working() {
  const g = state.progress ?? {};
  const phase = state.busy === 'signin' || state.busy === 'forget' ? state.busy : state.busy === 'verify' ? 'verifying' : PHASES[g.phase] ? g.phase : 'looking';
  const [title, explanation] = PHASES[phase];
  if (phase === 'signin') return [el('h1', {}, title), p(explanation), row(btn(state.stopping ? 'One moment…' : 'I can see my photos', () => { state.stopping = true; api.signedIn(); render(); }, true, state.stopping))];
  const known = g.totalBytes > 0;
  const bar = el('progress', { max: 1, 'aria-label': 'Progress' });
  if (known) bar.value = Math.min(1, g.doneBytes / g.totalBytes);
  const text = known ? `${num(g.doneFiles)} of ${num(g.totalFiles)} photos and videos, ${size(g.doneBytes)} of ${size(g.totalBytes)}`
    : g.found ? `${plural(g.found, 'photo or video', 'photos and videos')} found so far` : 'One moment…';
  return [
    el('h1', {}, title), p(explanation), bar,
    soft(text, g.timeLeft ? `. ${g.timeLeft}` : ''),
    phase !== 'forget' && row(btn(state.stopping ? 'Stopping…' : 'Stop', () => { state.stopping = true; api.cancel(); render(); }, false, state.stopping)),
    phase === 'downloading' && soft('If you stop, you can continue later from the same place.'),
  ];
}

function finished() {
  const r = state.result;
  const looks = [btn('Open my photos', () => api.showFolder(state.dest)), link('Full report', () => api.showReport(state.dest))];
  const summary = p(`${plural(r.downloaded, 'photo or video', 'photos and videos')} downloaded`, r.already > 0 && `, ${num(r.already)} already there`, `. Your folder now has ${num(r.total)} (${size(r.years.reduce((s, y) => s + y.bytes, 0))}).`);
  if (r.verdict === 'sample') {
    return [
      el('h1', {}, 'The try-out worked'),
      note('', p(b(`${plural(r.tried, 'photo or video', 'photos and videos')} of ${num(r.found)} downloaded and checked.`), ' They are a mix from different years.')),
      p('Have a look at them. If they are fine, download the rest.'),
      el('div', { className: 'path' }, state.dest),
      row(btn('Download all my photos', () => copy(null), true), ...looks),
    ];
  }
  if (r.verdict === 'complete') {
    return [
      el('h1', {}, 'Your photos are on this computer'),
      note('', p(b('Everything in your Google Photos was downloaded and checked.')), summary),
      r.notMine > 0 && soft('Your shared albums also contain photos that other people added. Those are not in your own library, so they were not downloaded.'),
      el('div', { className: 'path' }, state.dest),
      row(btn('Next: free up space', () => go('free'), true), ...looks),
      p(link('Sign out and forget my Google account', signOut)),
    ];
  }
  return [
    el('h1', {}, r.found === 0 ? 'No photos were found' : 'Some photos are missing'),
    note('bad', p(b('Please don’t delete anything from Google Photos yet.')), r.found > 0 && summary),
    r.found === 0 && p('There are no photos in this Google account. Did you sign in with the right one?'),
    r.failed.length > 0 && [el('h2', {}, 'Photos that could not be downloaded'), p('Trying again often helps. If it does not, open the full report: it has a link to each of these photos, so you can download them one by one.'), list(r.failed.map((f) => `${f.name}, ${new Date(f.taken).toLocaleDateString()}`))],
    r.albumsFailed.length > 0 && [el('h2', {}, 'Albums that could not be read'), list(r.albumsFailed)],
    row(r.found === 0 ? btn('Sign in again', () => go('signin'), true) : btn('Try again', () => copy(r.sample ? SAMPLE : null), true), ...looks),
  ];
}

function verifyNote() {
  const v = state.verified;
  if (!v) return null;
  if (v.error) return v.error.kind === 'cancelled' ? null : note('bad', p(v.error.message));
  if (!v.problems.length) return note('', p(b('All good.'), ` ${plural(v.checked, 'file was', 'files were')} read again and none has changed.`));
  return note('bad', p(b(`${plural(v.problems.length, 'file has', 'files have')} changed or gone missing since the download.`), ' If you edited or moved them yourself, that is fine. If not, download again before you delete anything.'), list(v.problems.map((x) => x.path), 5));
}

// ---- actions -------------------------------------------------------------

async function loadFolder() {
  const dest = state.dest;
  state.folderInfo = null; render();
  const info = await api.folderInfo(dest);
  if (dest === state.dest) { state.folderInfo = info; if (state.step === 'where') render(); }
}

async function long(kind, fn) {
  Object.assign(state, { busy: kind, progress: null, stopping: false, error: null, began: null });
  render();
  try { return await fn(); } finally { state.busy = null; }
}

/** Goes to a page and shows there what went wrong. */
function back(step, message) { go(step); state.error = message; render(); }

async function signIn() {
  const opened = await long('signin', () => api.signIn());
  if (opened.error) return back('signin', opened.error.message);
  const { value, error } = await long('look', () => api.look());
  if (error) {
    return back('signin', error.kind === 'cancelled' ? null : error.kind === 'signed-out'
      ? 'It looks like nobody is signed in yet. Open Google Photos again, and wait until you see your photos before you come back here.' : error.message);
  }
  // An earlier "everything is here" says nothing about another account.
  if (state.found?.account !== value.account) state.result = null;
  state.found = value;
  return go('where');
}

async function signOut() {
  const { error } = await long('forget', () => api.signOut());
  if (!error) state.found = null;
  back('signin', error?.message);
}

async function copy(sample) {
  state.step = 'copy';
  state.result = null;
  persist();
  const { value, error } = await long('export', () => api.startExport({ dest: state.dest, albums: state.albums, sample }));
  if (error?.kind === 'cancelled') return back('where', 'Stopped. Click “Download all my photos” to continue where it stopped.');
  if (error) return back(error.kind === 'signed-out' ? 'signin' : 'where', error.message);
  if (value.kind === 'space') return back('where', `There is not enough room on this disk. ${size(value.need)} is needed and ${size(value.free)} is free.`);
  state.checks = []; state.verified = null;
  state.result = value;
  // The saved copy only needs what the pages show.
  state.result.failed = state.result.failed.slice(0, 200);
  return go('copy');
}

async function recheck() {
  const { value, error } = await long('verify', () => api.verify({ dest: state.dest }));
  state.verified = error ? { error } : value;
  render();
}

api.onProgress((g) => {
  if (!state.busy) return;
  if (g.totalBytes > 0) {
    const now = Date.now();
    state.began ??= { at: now, bytes: g.doneBytes };
    const speed = (g.doneBytes - state.began.bytes) / (now - state.began.at);
    if (now - state.began.at > 15000 && speed > 0) {
      const min = Math.ceil((g.totalBytes - g.doneBytes) / speed / 60000);
      g.timeLeft = min > 90 ? `About ${Math.round(min / 60)} hours left.` : `About ${plural(min, 'minute')} left.`;
    }
    api.taskbar(g.doneBytes / g.totalBytes);
  }
  state.progress = g;
  render();
});

// ---- drawing -------------------------------------------------------------

function render() {
  const page = state.busy ? 'copy' : state.step;
  const current = ['signin', 'look', 'forget'].includes(state.busy) ? 'signin' : page;
  const active = document.activeElement?.matches?.('main button, main input') ? [...$main.querySelectorAll('button, input')].indexOf(document.activeElement) : -1;
  const now = STEPS.findIndex(([k]) => k === current);
  document.getElementById('steps').replaceChildren(...STEPS.map(([k, label], i) => {
    const button = el('button', { onclick: () => go(k), disabled: !allowed(k) }, el('span', {}, i < now ? '✓' : String(i + 1)), el('b', {}, label));
    if (k === current) button.setAttribute('aria-current', 'step');
    return el('li', {}, button);
  }));
  $main.replaceChildren(...pages[page]().flat(3).filter(Boolean));
  if (active >= 0) $main.querySelectorAll('button, input')[active]?.focus({ preventScroll: true });
  if (page === 'where' && state.folderInfo === undefined) loadFolder();
}

const saved = await api.settings();
Object.assign(state, {
  step: STEPS.some(([k]) => k === saved.step) ? saved.step : 'welcome', dest: saved.dest ?? saved.defaultDest, albums: saved.albums ?? true,
  result: saved.result ?? null, checks: saved.checks ?? [], found: saved.found ?? null, hasBrowser: saved.hasBrowser,
});
if (!allowed(state.step)) state.step = 'signin';
render();
