const { api } = window;
const $main = document.getElementById('main');

const STEPS = [['welcome', 'Start'], ['ask', 'Ask Google'], ['files', 'Add downloads'], ['where', 'Choose a folder'], ['copy', 'Copy'], ['free', 'Free up space']];
const state = { step: 'welcome', files: [], count: null, unsure: false, dest: null, albums: true, result: null, checks: [], busy: null, progress: null, error: null };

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
  const { step, dest, albums, result, count, unsure, checks } = state;
  api.save({ step: step === 'copy' && !result ? 'where' : step, dest, albums, result, count, unsure, checks, files: state.files.map((f) => f.file) });
}
function go(step) {
  state.step = step; state.error = null;
  persist(); render();
  $main.scrollTop = 0; $main.focus();
}
function allowed(step) {
  if (state.busy) return step === state.step;
  if (step === 'where') return state.files.length > 0;
  if (step === 'copy' || step === 'free') return Boolean(state.result);
  return true;
}

// ---- pages ---------------------------------------------------------------

const pages = {
  welcome: () => [
    el('h1', {}, 'Bring your Google Photos home'),
    p('This app copies your photos and videos from Google Photos to a folder on this computer. Afterwards you can remove them from Google to get your storage back.'),
    steps(
      [b('You ask Google for a copy of your photos.'), ' It takes five minutes. Google then needs a few hours, sometimes a few days, to prepare it.'],
      [b('You download it, and this app sorts it.'), ' Photos are arranged by year and month, with their dates and albums.'],
      [b('You free up space in Google Photos.'), ' The app checks every copy first, then shows you how.'],
    ),
    note('', p(b('This app never deletes anything.'), ' It does not need your Google password, and your photos never leave this computer.')),
    row(btn('Start', () => go('ask'), true), link('I already downloaded my photos from Google', () => go('files'))),
    state.result && p(link('See my last copy', () => go('copy'))),
  ],

  ask: () => [
    el('h1', {}, 'Ask Google for your photos'),
    p('Google has a page called Takeout that gives you a copy of your own data. Open it, then follow these steps.'),
    row(btn('Open Google Takeout', () => api.openLink('takeout'), true), el('span', { className: 'soft' }, 'Opens in your web browser')),
    steps(
      'Sign in with the Google account that has your photos.',
      ['Click ', b('Deselect all'), ', near the top of the list.'],
      ['Scroll down to ', b('Google Photos'), ' and tick its box. Tick nothing else.'],
      ['Scroll to the bottom and click ', b('Next step'), '.'],
      ['Choose ', b('Send download link via email'), ' and ', b('Export once'), '.'],
      ['Choose file type ', b('.zip'), ' and size ', b('10 GB'), '. If you have more than 200 GB of photos, choose 50 GB.'],
      ['Click ', b('Create export'), '.'],
    ),
    p('You can close this app now. When the email from Google arrives, click its link and download ', b('every file'), ' in the list. Then open this app again.'),
    note('warn', p(b('Download the files within a week.'), ' Google removes them after about 7 days. If that happens, just ask for a new copy.')),
    row(btn('I have downloaded the files', () => go('files'), true), link('Show my Google downloads', () => api.openLink('manage'))),
  ],

  files: () => {
    const sum = state.files.reduce((s, f) => s + f.size, 0);
    const ready = state.files.length > 0 && (state.unsure || state.count > 0);
    const next = btn('Next', () => go('where'), true, !ready);
    return [
      el('h1', {}, 'Add the files from Google'),
      p('Their names start with “takeout”. There is no need to open or unzip them.'),
      el('div', { className: 'drop' }, p('Drop the files here, or'), row(btn('Find them in Downloads', scan, !state.files.length), btn('Choose files…', async () => add(await api.chooseFiles())))),
      state.scanNote && note('warn', p(state.scanNote)),
      state.files.length > 0 && [
        el('ul', { className: 'files' }, state.files.map((f) => el('li', {}, el('span', { className: 'n' }, f.name), el('span', { className: 'soft' }, size(f.size)),
          el('button', { className: 'link', 'aria-label': `Remove ${f.name} from this list`, onclick: () => { state.files = state.files.filter((x) => x !== f); persist(); render(); } }, 'Remove')))),
        soft(`${plural(state.files.length, 'file')}, ${size(sum)}`),
        el('h2', {}, 'How many files does Google list?'),
        p('Look at the page where you downloaded them. This is how the app can tell if one is missing.'),
        row(el('input', { type: 'number', min: 1, 'aria-label': 'Number of files Google lists', value: state.count ?? '', disabled: state.unsure,
          oninput: (e) => { const n = Number(e.target.value); state.count = Number.isInteger(n) && n > 0 ? n : null; persist(); next.disabled = !(state.count > 0); } }),
        el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: state.unsure, onchange: (e) => { state.unsure = e.target.checked; persist(); render(); } }), 'I’m not sure')),
        row(next),
      ],
    ];
  },

  where: () => {
    const needed = state.files.reduce((s, f) => s + f.size, 0);
    const info = state.folderInfo;
    return [
      el('h1', {}, 'Where should your photos go?'),
      p('An external drive works too. Keep it plugged in until the copy is finished.'),
      el('div', { className: 'path' }, state.dest),
      row(btn('Choose another folder…', async () => { const d = await api.chooseFolder(); if (d) { if (d !== state.dest) state.result = null; state.dest = d; persist(); await loadFolder(); } })),
      info?.syncedBy && note('warn', p(b(`This folder is copied to ${info.syncedBy}.`), ' Your photos would fill up your online storage there. A folder outside it is a better choice.')),
      info && info.free !== null && (info.free < needed
        ? note('warn', p(b('This disk may be too small.'), ` The photos need up to ${size(needed)} and ${size(info.free)} is free. Choose another disk, such as an external drive.`))
        : soft(`${size(info.free)} free on this disk. Your photos need up to ${size(needed)}.`)),
      el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: state.albums, onchange: (e) => { state.albums = e.target.checked; persist(); } }), el('span', {}, 'Recreate my albums as folders')),
      state.error && note('bad', p(state.error)),
      row(btn('Copy my photos', copy, true), btn('Back', () => go('files'))),
    ];
  },

  copy: () => (state.busy ? working() : finished()),

  free: () => {
    const r = state.result;
    if (r.verdict === 'problems') {
      return [
        el('h1', {}, 'Not yet'),
        note('bad', p(b('Please don’t delete anything from Google Photos.'), ' Some photos are not safely on this computer yet.')),
        row(btn('See what is missing', () => go('copy'), true)),
      ];
    }
    const checks = [
      r.verdict === 'unconfirmed' && 'I went back to Google’s download page and I have every file it lists.',
      'I opened the folder and looked at photos from several different years.',
      'My photos are in a second place too, such as an external drive. Computers break, and after this Google no longer has a copy.',
    ].filter(Boolean);
    const guide = el('div', { hidden: !checks.every((_, i) => state.checks[i]) }, freeGuide(r));
    return [
      el('h1', {}, 'Free up space in Google Photos'),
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
      p('Photos you delete also disappear from albums you shared with other people.')),
    el('h2', {}, 'What to delete'),
    p('Start with one year and see how it goes. This is what each year holds:'),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Year'), el('th', {}, 'Photos and videos'), el('th', {}, 'Size'))),
      el('tbody', {}, r.years.map((y) => el('tr', {}, el('td', {}, y.year === null ? 'Unknown date' : String(y.year)), el('td', {}, num(y.count)), el('td', {}, size(y.bytes)))))),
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

function working() {
  const g = state.progress ?? {};
  const verifying = state.busy === 'verify';
  const known = g.totalBytes > 0;
  const bar = el('progress', { max: 1, 'aria-label': 'Progress' });
  if (known) bar.value = Math.min(1, g.doneBytes / g.totalBytes);
  const text = known ? `${num(g.doneFiles)} of ${num(g.totalFiles)} photos and videos, ${size(g.doneBytes)} of ${size(g.totalBytes)}` : 'Reading the files from Google…';
  return [
    el('h1', {}, verifying ? 'Checking your photos' : 'Copying your photos'),
    p('This can take a few hours for a big collection. You can use your computer for other things, but leave this app open.'),
    bar,
    soft(text, g.timeLeft ? `. ${g.timeLeft}` : ''),
    row(btn(state.stopping ? 'Stopping…' : 'Stop', () => { state.stopping = true; api.cancel(); render(); }, false, state.stopping)),
    soft('If you stop, you can continue later from the same place.'),
  ];
}

function finished() {
  const r = state.result;
  const again = btn('Add files and try again', () => go('files'), true);
  const looks = [btn('Open my photos', () => api.showFolder(state.dest)), link('Full report', () => api.showReport(state.dest))];
  const summary = p(`${plural(r.copied, 'new photo or video', 'new photos and videos')} copied`, r.already > 0 && `, ${num(r.already)} already there`, `. Your folder now has ${num(r.total)} (${size(r.years.reduce((s, y) => s + y.bytes, 0))}).`);
  if (r.verdict !== 'problems') {
    return [
      el('h1', {}, 'Your photos are on this computer'),
      note('', p(b('Everything in the files you added was copied and checked.')), summary),
      r.verdict === 'unconfirmed' && note('warn', p('You were not sure how many files Google lists. Check that before you delete anything from Google Photos.')),
      r.unknownDates + r.guessedDates > 0 && soft(`${plural(r.unknownDates + r.guessedDates, 'item')} had no exact date. They are in the closest year, or in “Unknown date”.`),
      el('div', { className: 'path' }, state.dest),
      row(btn('Next: free up space', () => go('free'), true), ...looks),
      soft('You no longer need the “takeout” files in your Downloads. You can delete them after you have looked at your photos.'),
    ];
  }
  return [
    el('h1', {}, 'Some photos are missing'),
    note('bad', p(b('Please don’t delete anything from Google Photos yet.')), summary),
    r.found === 0 && p('There were no photos in these files. In Google Takeout, make sure that Google Photos is ticked.'),
    r.badArchives.length > 0 && [el('h2', {}, 'Files that did not download completely'), p('Download these again from Google:'), list(r.badArchives.map((a) => a.name))],
    r.missingParts.length > 0 && [el('h2', {}, 'Files you still need to download'), list(r.missingParts)],
    r.expectedParts !== null && r.expectedParts !== r.partCount && r.badArchives.length + r.missingParts.length === 0
      && [el('h2', {}, 'The number of files does not match'), p(`You said Google lists ${r.expectedParts}, and ${plural(r.partCount, 'different file was', 'different files were')} read. Check Google’s download page.`)],
    r.failed.length > 0 && [el('h2', {}, 'Photos that could not be copied'), p('The file they are in is probably damaged. Download it again:'), list(r.failed.map((f) => `${f.name}, in ${f.archive}`))],
    r.missing.length > 0 && [el('h2', {}, 'Photos Google left out'), p('Google mentions these but did not include them. Adding every file usually fixes it. If not, download them one by one from Google Photos:'), list(r.missing.map((m) => m.title))],
    r.badSidecars > 0 && p(`${plural(r.badSidecars, 'description')} from Google could not be read, so some dates may be wrong.`),
    row(again, btn('Show my Google downloads', () => api.openLink('manage')), ...looks),
  ];
}

function verifyNote() {
  const v = state.verified;
  if (!v) return null;
  if (v.error) return v.error === 'cancelled' ? null : note('bad', p(v.error));
  if (!v.problems.length) return note('', p(b('All good.'), ` ${plural(v.checked, 'photo was', 'photos were')} read again and none has changed.`));
  return note('bad', p(b(`${plural(v.problems.length, 'photo has', 'photos have')} changed or gone missing since the copy.`), ' If you edited or moved them yourself, that is fine. If not, copy again before you delete anything.'), list(v.problems.map((x) => x.path), 5));
}

// ---- actions -------------------------------------------------------------

function add(files) {
  const have = new Set(state.files.map((f) => f.file));
  // An earlier "all copied" says nothing about files that were added since.
  if (files.some((f) => !have.has(f.file))) state.result = null;
  state.files = [...state.files, ...files.filter((f) => !have.has(f.file))].sort((a, x) => a.name.localeCompare(x.name, 'en', { numeric: true }));
  if (files.length) state.scanNote = null;
  persist(); render();
}

async function scan() {
  const { found, unfinished } = await api.scanDownloads();
  add(found);
  if (unfinished) state.scanNote = `${plural(unfinished, 'file is', 'files are')} still downloading. Wait until your browser has finished, then look again.`;
  else if (!found.length) state.scanNote = 'No files from Google were found in your Downloads folder. If you saved them somewhere else, use “Choose files”.';
  render();
}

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

async function copy() {
  state.step = 'copy';
  state.result = null;
  persist();
  const files = state.files.map((f) => f.file);
  const { value, error } = await long('import', () => api.startImport({ files, dest: state.dest, albums: state.albums, expectedParts: state.unsure ? null : state.count }));
  const back = (message) => { go('where'); state.error = message; render(); };
  if (error === 'cancelled') return back('Stopped. Click “Copy my photos” to continue where it stopped.');
  if (error) return back(error);
  if (value.kind === 'space') return back(`There is not enough room on this disk. ${size(value.need)} is needed and ${size(value.free)} is free.`);
  state.checks = []; state.verified = null;
  state.result = value.kind === 'nothing'
    ? { verdict: 'problems', found: 0, copied: 0, already: 0, total: 0, years: [], badArchives: value.badArchives, missingParts: [], failed: [], missing: [], badSidecars: 0, expectedParts: null, partCount: 0, unknownDates: 0, guessedDates: 0 }
    : value;
  // The saved copy only needs what the pages show.
  for (const k of ['missing', 'failed']) state.result[k] = state.result[k].slice(0, 200);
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
  const active = document.activeElement?.matches?.('main button, main input') ? [...$main.querySelectorAll('button, input')].indexOf(document.activeElement) : -1;
  const now = STEPS.findIndex(([k]) => k === page);
  document.getElementById('steps').replaceChildren(...STEPS.map(([k, label], i) => {
    const button = el('button', { onclick: () => go(k), disabled: !allowed(k) }, el('span', {}, i < now ? '✓' : String(i + 1)), el('b', {}, label));
    if (k === page) button.setAttribute('aria-current', 'step');
    return el('li', {}, button);
  }));
  $main.replaceChildren(...pages[page]().flat(3).filter(Boolean));
  if (active >= 0) $main.querySelectorAll('button, input')[active]?.focus({ preventScroll: true });
  if (page === 'where' && state.folderInfo === undefined) loadFolder();
}

for (const type of ['dragover', 'drop', 'dragleave']) {
  document.addEventListener(type, async (e) => {
    e.preventDefault();
    document.body.classList.toggle('dragging', type === 'dragover');
    if (type === 'drop' && state.step === 'files' && !state.busy && e.dataTransfer.files.length) {
      const files = await api.describeDropped(e.dataTransfer.files);
      add(files);
      if (!files.length) { state.scanNote = 'Those are not files from Google Takeout. Look for names that start with “takeout”.'; render(); }
    }
  });
}

const saved = await api.settings();
Object.assign(state, {
  step: STEPS.some(([k]) => k === saved.step) ? saved.step : 'welcome', dest: saved.dest ?? saved.defaultDest, albums: saved.albums ?? true,
  result: saved.result ?? null, count: saved.count ?? null, unsure: saved.unsure ?? false, checks: saved.checks ?? [], files: saved.files?.length ? await api.describeFiles(saved.files) : [],
});
if (!allowed(state.step)) state.step = 'files';
render();
