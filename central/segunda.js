// Segunda opinião: manda UMA foto, a pedido do operador, para o contador público do SkyeBrowse e traz o número e a foto com os pontos.
// Usa a entrada pública que a demonstração deles publica (count_crowd). Pode sair do ar ou mudar sem aviso: a Central nunca depende dela.
const BASE = 'https://broyang-crowdcounter.hf.space/gradio_api';
export const SITE = 'https://app.skyebrowse.com/crowd-counter';
export const LIMIAR = 0.35;                       // o valor que o próprio site usa
const PRAZO = 90000;

export function lerResposta(txt) {                // a última mensagem "complete" ou "error" do que o serviço manda
  let ev = '', fim = null;
  for (const l of txt.split(/\r?\n/)) {
    if (l.startsWith('event:')) ev = l.slice(6).trim();
    else if (l.startsWith('data:') && (ev === 'complete' || ev === 'error')) fim = { ev, dado: l.slice(5).trim() };
  }
  if (!fim) throw new Error('resposta');
  if (fim.ev === 'error') throw new Error('recusou');
  const d = JSON.parse(fim.dado);
  if (/limit|sign in|log ?in/i.test(String(d[1] ?? ''))) throw new Error('limite');          // sem conta eles só deixam contar poucas fotos
  const m = typeof d[1] === 'number' ? String(d[1]) : (String(d[1] ?? '').match(/\d[\d.,\s]*/) || [''])[0], n = m.replace(/\D/g, '');
  if (n === '') throw new Error('resposta');
  return { n: Number(n), url: d[0] && typeof d[0].url === 'string' && d[0].url.startsWith(new URL(BASE).origin + '/') ? d[0].url : null };
}

export async function contarNoSkye(blob, passo = () => {}) {
  const ab = new AbortController(), t = setTimeout(() => ab.abort(), PRAZO), pede = async (u, o = {}) => {
    const r = await fetch(u, { ...o, signal: ab.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error(r.status === 429 ? 'limite' : 'fora');
    return r;
  };
  try {
    passo('Enviando a foto…');
    const fd = new FormData(); fd.append('files', blob, 'foto.jpg');
    const [path] = await (await pede(BASE + '/upload', { method: 'POST', body: fd })).json();
    if (typeof path !== 'string') throw new Error('resposta');
    passo('Contando no SkyeBrowse…');
    const { event_id } = await (await pede(BASE + '/call/count_crowd', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [{ path, orig_name: 'foto.jpg', mime_type: 'image/jpeg', meta: { _type: 'gradio.FileData' } }, LIMIAR] }) })).json();
    if (!event_id) throw new Error('resposta');
    const r = lerResposta(await (await pede(`${BASE}/call/count_crowd/${encodeURIComponent(event_id)}`)).text());
    let pontos = null;
    if (r.url) { passo('Trazendo os pontos…'); try { pontos = await (await pede(r.url)).blob(); } catch { /* o número vale mesmo sem a figura */ } }
    return { n: r.n, pontos };
  } catch (e) {
    const c = e && e.name === 'AbortError' ? 'demorou' : String(e && e.message);
    const erro = new Error({ demorou: 'O SkyeBrowse demorou demais para responder.', limite: 'O limite do SkyeBrowse sem conta acabou por agora.', recusou: 'O SkyeBrowse não conseguiu contar esta foto agora.' }[c]
      || (navigator.onLine === false ? 'Sem internet: a segunda opinião precisa dela.' : 'O SkyeBrowse não respondeu.'));
    erro.limite = c === 'limite'; throw erro;
  } finally { clearTimeout(t); }
}
