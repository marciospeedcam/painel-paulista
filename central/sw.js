// Serviço da Central: guarda os arquivos para abrir sem internet e libera vários núcleos do processador para o motor.
const VERSAO = 'central-0.14.4';
const PESADO = 'central-pesado-1';       // motor e modelo (115 MB): guarda à parte, para não baixar de novo a cada versão da página
const ehPesado = caminho => /\/(ort|modelo)\//.test(caminho);

// A versão nova já guarda a página inteira ao ser instalada: abre sem internet mesmo se só foi aberta uma vez.
const LEVES = ['./', './central.js', './fotos.js', './motor.js', './motor-worker.js', './motor.json', './publicar.js', './planta.js', './rodada.js', './observacao.js', './segunda.js', './georef.json', './mapa_base.json', './manifest.json'];
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(VERSAO).then(c => Promise.all(LEVES.map(async a => {
    const r = await fetch(a, { cache: 'no-store' });
    if (r.ok) await c.put(new URL(a, location.href).href, r);
  }))).catch(() => {}));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  const pesado = await caches.open(PESADO);
  for (const k of await caches.keys()) {
    if (k === VERSAO || k === PESADO) continue;
    try {                                  // aproveita o motor que a versão anterior já tinha baixado
      const velho = await caches.open(k);
      for (const pedido of await velho.keys()) {
        if (!ehPesado(new URL(pedido.url).pathname) || await pesado.match(pedido)) continue;
        const r = await velho.match(pedido);
        if (r) await pesado.put(pedido, r);
      }
    } catch (erro) { /* se não der para aproveitar, baixa de novo */ }
    await caches.delete(k);
  }
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const pedido = e.request, url = new URL(pedido.url);
  if (pedido.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const pesado = ehPesado(url.pathname);                        // motor e modelo: só mudam quando o nome da guarda mudar
    const guarda = await caches.open(pesado ? PESADO : VERSAO);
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
