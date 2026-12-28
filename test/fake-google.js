// A stand-in for the Google Photos website, with the same requests and answers as the real one
// had in December 2026 according to Google-Photos-Toolkit. It cannot prove that Google still works this way.
import http from 'node:http';

/**
 * photos: [{ key, name, taken, data, type?, dedup?, offset?, edited?, live?, clip?, direct?, page?, video?, place?, size?, status? }]
 * direct is what the direct link gives, and page what the Download command gives, when that is not `data`.
 */
export async function fakeGoogle({ photos, albums = [], pageSize = 3 }) {
  const byKey = new Map(photos.map((p) => [p.key, p]));
  const log = { requests: [], downloads: [], expired: 0 };
  const state = { token: 'pass-1', limit: null, breakAt: null, log, photos, albums };

  const row = (p) => {
    const extra = {};
    if (p.video) extra['76647426'] = [2084, null, 1440, 1080];
    if (p.live) extra['146008172'] = [null, 1500, null, `${state.url}/dl/clip/${p.key}`];
    if (p.place) extra['129168200'] = [[], [p.place, null, null, false]];
    return [p.key, [`${state.url}/base/${p.key}`, 1440, 1080], p.taken, p.dedup ?? `d-${p.key}`, p.offset ?? 0, p.taken, null, [[1], [2]], 2, null, null, null, null, Boolean(p.archived), 53246, extra];
  };
  const pageOf = (list, next) => { const from = Number(next?.slice(1) ?? 0); return [list.slice(from, from + pageSize), from + pageSize < list.length ? `p${from + pageSize}` : null]; };
  const answers = {
    lcxiM: ([next]) => { const [items, more] = pageOf([...photos].sort((a, b) => b.taken - a.taken), next); return [items.map(row), more, '1']; },
    EWgK9e: ([[[keys]]]) => [[null, keys.map(([k]) => { const p = byKey.get(k); return [k, [null, null, '', p.name, null, null, p.taken, 0, p.taken, p.size ?? p.data.length]]; })]],
    Z5xsfc: ([next]) => { const [items, more] = pageOf(albums, next); return items.length ? [items.map((a) => [a.key, null, { 72930366: [1, a.title, [], a.items.length, false, 'auth'] }]), more] : []; },
    snAcKc: ([key, next]) => {
      const a = albums.find((x) => x.key === key);
      if (a.refused) return undefined;
      const [items, more] = pageOf(a.items, next);
      return [null, items.map((i) => (i.other ? [i.other, null, 1, `d-${i.other}`, 0, 1, {}] : row({ ...byKey.get(i.photo), key: i.key ?? i.photo, dedup: `d-${i.photo}` }))), more, []];
    },
    VrseUb: ([key]) => {
      const p = byKey.get(key);
      const out = [row(p)];
      if (!p.video || p.direct) { out[1] = `${state.url}/dl/${p.edited ? 'edited' : 'current'}/${key}`; out[7] = `${state.url}/dl/original/${key}`; }
      return out;
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, state.url);
    const signedIn = /(^|; )SID=yes/.test(req.headers.cookie ?? '');
    const send = (status, type, body, headers = {}) => { res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), ...headers }); res.end(body); };
    const file = (data, type, headers) => { log.downloads.push(url.pathname); send(200, type, data, headers); };
    if (url.pathname === '/login') return send(200, 'text/html', '<title>Google Photos</title>Here are your photos', { 'set-cookie': 'SID=yes; Max-Age=86400; Path=/' });
    if (url.pathname === '/about') return send(200, 'text/html', '<title>About Google Photos</title>');
    if (url.pathname === '/favicon.ico') return send(404, 'text/plain', '');
    if (!signedIn) { res.writeHead(302, { location: `http://localhost:${server.address().port}/about` }); return res.end(); }
    if (url.pathname === '/_/PhotosUi/data/batchexecute') {
      let body = '';
      for await (const c of req) body += c;
      const form = new URLSearchParams(body);
      const id = url.searchParams.get('rpcids');
      log.requests.push(id);
      if (state.limit?.(id)) return send(429, 'text/plain', 'slow down');
      if (form.get('at') !== state.token) { log.expired += 1; return send(400, 'text/plain', 'xsrf'); }
      const [[[, payload]]] = JSON.parse(form.get('f.req'));
      const answer = state.breakAt === id ? { surprise: true } : answers[id](JSON.parse(payload));
      const envelope = answer === undefined ? ['wrb.fr', id, null, null, null, [5], 'generic'] : ['wrb.fr', id, JSON.stringify(answer), null, null, null, 'generic'];
      return send(200, 'application/json', `)]}'\n\n120\n${JSON.stringify([envelope])}\n25\n${JSON.stringify([['di', 12]])}\n`);
    }
    const dl = /^\/dl\/(\w+)\/(.+)$/.exec(url.pathname);
    if (dl) {
      const p = byKey.get(dl[2]);
      if (p.status) return send(p.status, 'text/html', '<html>no');
      // Like the real thing: a redirect first, and photos that a browser would rather show than save.
      if (!url.searchParams.has('go')) { res.writeHead(302, { location: `${url.pathname}?go=1` }); return res.end(); }
      const data = { edited: p.edited, clip: p.clip, original: p.direct ?? p.data, current: p.direct ?? p.data }[dl[1]];
      return file(data, dl[1] === 'clip' ? 'video/mp4' : p.type ?? 'image/jpeg');
    }
    if (url.pathname.startsWith('/base/')) { const p = byKey.get(url.pathname.slice(6).replace(/=dv$/, '')); return file(p.small ?? p.data, 'video/mp4'); }
    if (url.pathname.startsWith('/attachment/')) { const p = byKey.get(url.pathname.slice(12)); return file(p.page ?? p.data, 'application/octet-stream', { 'content-disposition': `attachment; filename="${p.name}"` }); }
    const photo = /^\/photo\/(.+)$/.exec(url.pathname);
    if (photo && byKey.get(photo[1])?.noPage) return send(200, 'text/html', '<title>nothing here</title>');
    const script = photo ? `addEventListener('keydown', (e) => { if (e.shiftKey && e.code === 'KeyD') location.href = '/attachment/${photo[1]}'; });` : '';
    const wiz = { SNlM0e: state.token, FdrFJe: '-1', cfb2h: 'boq', eptZe: '/_/PhotosUi/', oPEP7c: 'someone@example.com' };
    return send(200, 'text/html', `<!doctype html><title>Google Photos</title><script>window.WIZ_global_data=${JSON.stringify(wiz)};${script}</script>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  state.url = `http://127.0.0.1:${server.address().port}`;
  state.close = () => { server.closeAllConnections(); server.close(); };
  return state;
}
