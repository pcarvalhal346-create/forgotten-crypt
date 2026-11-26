/*
 * The Forgotten Crypt — service worker (PWA, offline play, cross-origin isolation).
 *
 * Versions. `version.json` (written by scripts/build-pwa.mjs at build time) names one consistent release:
 *   app, engine (wasm sha), content (pk3 sha), assets (manifest sha), saveFormat, buildId, and every file to cache
 *   with its byte size and sha256. Engine and content are never mixed across releases: a release is only used when
 *   ALL its files are cached and verified.
 *
 * Caches (never IndexedDB — saves live in IndexedDB through the engine's IDBFS mount and are never touched here):
 *   crypt-release-<buildId>   every file of one release (shell, engine, content, UI art)
 *   crypt-meta                /__crypt/state.json  { active, pending }  (which complete release to serve)
 *   crypt-runtime-v3          opportunistic cache for the rest of the site (Three.js game, assets)
 *
 * Flow.
 *   prepare  (message from the page) download every file of the network's version.json into a staging cache,
 *            verify size + sha256, then record it as `pending` (or `active` if there is none). Failures delete
 *            the staging cache — an incomplete engine is never served.
 *   activate a `pending` release becomes `active` only when the shell asks ("apply-update"), which it does from the
 *            launcher before any engine is loaded — never under a running engine; then older releases are deleted.
 *   fetch    play.html, engine/, game/ and the shell assets of the active release come from its cache (so they always
 *            match); other pages network-first, other static files cache-first. play.html, engine/ and game/ always
 *            get COOP/COEP/CORP headers.
 */
const META = 'crypt-meta';
const RUNTIME = 'crypt-runtime-v3';
const STATE_URL = '/__crypt/state.json';
const SCOPE = new URL(self.registration.scope).pathname; // e.g. "/" or "/Game3/"

const isolate = (r) => {
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
};
const rel = (url) => { const p = new URL(url).pathname; return p.startsWith(SCOPE) ? p.slice(SCOPE.length) : p.replace(/^\//, ''); };
const NEEDS_ISOLATION = (path) => path === 'play.html' || path.startsWith('engine/') || path.startsWith('game/');

async function getState() {
  const r = await (await caches.open(META)).match(STATE_URL);
  return r ? r.json() : { active: null, pending: null };
}
async function setState(s) { await (await caches.open(META)).put(STATE_URL, new Response(JSON.stringify(s), { headers: { 'Content-Type': 'application/json' } })); }

async function broadcast(msg) { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg); }

async function sha256(buf) { const d = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); }

let preparing = null;
async function prepare() {
  const res = await fetch(`${SCOPE}version.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`version.json: HTTP ${res.status}`);
  const v = await res.json();
  const state = await getState();
  if (state.active?.buildId === v.buildId || state.pending?.buildId === v.buildId) { await broadcast({ type: 'offline', phase: 'ready', version: v, already: true }); return v; }
  const name = `crypt-release-${v.buildId}`;
  const staging = `${name}-staging`;
  await caches.delete(staging);
  const cache = await caches.open(staging);
  const total = v.files.reduce((a, f) => a + f.bytes, 0);
  let done = 0;
  try {
    for (const f of v.files) {
      let ok = false, lastErr = '';
      for (let attempt = 1; attempt <= 3 && !ok; attempt++) { // bounded retry for flaky networks
        try {
          const r = await fetch(`${SCOPE}${f.path}`, { cache: 'no-store' });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const buf = await r.arrayBuffer();
          if (buf.byteLength !== f.bytes) throw new Error(`size ${buf.byteLength} ≠ ${f.bytes}`);
          if (f.sha256 && (await sha256(buf)) !== f.sha256) throw new Error('sha256 mismatch');
          const h = new Headers({ 'Content-Type': r.headers.get('Content-Type') || 'application/octet-stream', 'Content-Length': String(buf.byteLength) });
          await cache.put(`${SCOPE}${f.path}`, new Response(buf, { status: 200, headers: h }));
          ok = true;
        } catch (e) { lastErr = String(e.message || e); if (attempt < 3) await new Promise((r) => setTimeout(r, 800 * attempt)); }
      }
      if (!ok) throw new Error(`${f.path}: ${lastErr}`);
      done += f.bytes;
      await broadcast({ type: 'offline', phase: 'progress', done, total, file: f.path });
    }
    // atomic promotion: copy staging → release cache, then record it
    await caches.delete(name);
    const final = await caches.open(name);
    for (const req of await cache.keys()) await final.put(req, await cache.match(req));
    await caches.delete(staging);
    const fresh = await getState();
    if (!fresh.active) fresh.active = { buildId: v.buildId, version: v };
    else fresh.pending = { buildId: v.buildId, version: v };
    await setState(fresh);
    await broadcast({ type: 'offline', phase: 'ready', version: v, pending: !!fresh.pending && fresh.pending.buildId === v.buildId });
    return v;
  } catch (e) {
    await caches.delete(staging);
    await broadcast({ type: 'offline', phase: 'error', error: String(e.message || e) });
    throw e;
  }
}

/** a pending release becomes active only when no page is running the engine */
async function promotePending() {
  const s = await getState();
  if (!s.pending) return s;
  s.active = s.pending; s.pending = null;
  await setState(s);
  await cleanup(s);
  return s;
}
async function cleanup(s) {
  const keep = new Set([s.active && `crypt-release-${s.active.buildId}`, s.pending && `crypt-release-${s.pending.buildId}`].filter(Boolean));
  for (const k of await caches.keys()) if (k.startsWith('crypt-release-') && !keep.has(k)) await caches.delete(k);
  // caches of earlier service worker versions (crypt-v1, crypt-v2): runtime only, safe to drop
  for (const k of await caches.keys()) if (/^crypt-v\d+$/.test(k)) await caches.delete(k);
}

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(RUNTIME).then((c) => c.addAll(['./', './manifest.webmanifest', './play.webmanifest']).catch(() => {}))); });
self.addEventListener('activate', (e) => { e.waitUntil(getState().then(cleanup).then(() => self.clients.claim())); });

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'prepare-offline') { preparing ??= prepare().catch(() => null).finally(() => { preparing = null; }); }
  else if (d.type === 'state') getState().then((s) => e.source?.postMessage({ type: 'state', state: s }));
  else if (d.type === 'apply-update') promotePending().then((s) => e.source?.postMessage({ type: 'state', state: s }));
  else if (d.type === 'forget-offline') {
    // remove downloaded releases (game files only — never saves)
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('crypt-release-')).map((k) => caches.delete(k)))).then(() => setState({ active: null, pending: null })).then(() => e.source?.postMessage({ type: 'state', state: { active: null, pending: null } }));
  }
});

async function fromActive(request) {
  const s = await getState();
  if (!s.active) return null;
  const c = await caches.open(`crypt-release-${s.active.buildId}`);
  return c.match(request.url.split('?')[0].replace(/#.*$/, ''), { ignoreSearch: true });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin || (req.method !== 'GET' && req.method !== 'HEAD')) return;
  const path = rel(req.url);
  if (path === 'version.json' || path.startsWith('__crypt/')) return; // always network

  // engine + content: the active verified release first, else the network; always isolated
  if (path.startsWith('engine/') || path.startsWith('game/')) {
    e.respondWith((async () => {
      const hit = await fromActive(req);
      if (hit) return isolate(req.method === 'HEAD' ? new Response(null, { status: 200, headers: hit.headers }) : hit);
      return isolate(await fetch(req));
    })());
    return;
  }

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      // play.html of the active release is served from its cache, so shell code, engine and content always match;
      // the page itself checks the network's version.json and offers the update (applied at the next start)
      const hit = await fromActive(req);
      if (hit && path === 'play.html') return isolate(hit);
      try {
        const r = await fetch(req);
        if (r.ok) { const copy = r.clone(); caches.open(RUNTIME).then((c) => c.put(url.pathname, copy)); }
        return NEEDS_ISOLATION(path) ? isolate(r) : r;
      } catch {
        const cached = hit || (await caches.match(url.pathname)) || (await caches.match('./'));
        if (!cached) return new Response('Offline and this page is not cached yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        return NEEDS_ISOLATION(path) ? isolate(cached) : cached;
      }
    })());
    return;
  }

  // other static files: the active release, then the runtime cache, then the network (and remember it)
  e.respondWith((async () => {
    const hit = (await fromActive(req)) || (await caches.match(req));
    if (hit) return req.method === 'HEAD' ? new Response(null, { status: 200, headers: hit.headers }) : hit;
    const r = await fetch(req);
    if (req.method === 'GET' && r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(RUNTIME).then((c) => c.put(req, copy)); }
    return r;
  })());
});
