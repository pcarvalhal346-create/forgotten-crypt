// Registers the site service worker (sw.js) on every secure page load. It provides offline play and updates, and on
// static hosts that cannot send headers it also serves play.html with COOP/COEP. When the page is not yet
// cross-origin isolated (first visit on such a host), it reloads once so the page comes back isolated.
if ('serviceWorker' in navigator && self.isSecureContext) {
  navigator.serviceWorker.register(new URL('sw.js', location.href)).then(() => navigator.serviceWorker.ready).then(() => {
    if (!self.crossOriginIsolated && !sessionStorage.getItem('coi-reloaded')) { sessionStorage.setItem('coi-reloaded', '1'); location.reload(); }
  }).catch((e) => console.warn('service worker registration failed', e));
}
