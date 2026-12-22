// Serviço da Central: guarda os arquivos para abrir sem internet e libera vários núcleos do processador para o motor.
const VERSAO = 'central-0.3.1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== VERSAO) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const pedido = e.request, url = new URL(pedido.url);
  if (pedido.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const guarda = await caches.open(VERSAO);
    const pesado = /\/(ort|modelo)\//.test(url.pathname);        // motor e modelo: não mudam dentro da mesma versão
    let resp = pesado ? await guarda.match(url.href) : null;
    if (!resp) {
      try {
        // Página e programas: pede sempre a versão mais nova, sem passar pela cópia guardada da rede do GitHub.
        const alvo = pesado ? url.href : url.href + (url.search ? '&' : '?') + '_=' + Date.now();
        resp = await fetch(alvo, { cache: pesado ? 'default' : 'no-store', credentials: 'same-origin' });
        if (resp.ok) guarda.put(url.href, resp.clone());
      } catch (erro) {
        resp = await guarda.match(url.href);                      // sem internet: usa o que está guardado
        if (!resp) throw erro;
      }
    }
    const cab = new Headers(resp.headers);
    cab.set('Cross-Origin-Opener-Policy', 'same-origin');
    cab.set('Cross-Origin-Embedder-Policy', 'require-corp');
    cab.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: cab });
  })());
});
