// Central de operação (link do operador).
// Carrega o cartão do drone, lê os dados de dentro das fotos, conta as pessoas, encaixa cada foto na planta pelo GPS,
// calcula o público pelo método de Jacobs, confere os pontos da rota e publica a rodada no link de resultados.
import { lerFoto, distanciaKm } from './fotos.js';
import { Motor } from './motor.js';
import { temChave, guardarChave, testar, gravarJson, lerJson, gravarArquivos } from './publicar.js';
import { carregarPlanta, poseDaFoto, reduzir, projetar, tracosNaFoto, rotaSugerida, ondeFica } from './planta.js';
import { CONFIG, calcular, paraPainel, isoBrasilia } from './rodada.js';

const VERSAO = '0.4.1';
// Ponto de referência perto do MASP: só serve para avisar foto tirada longe da avenida.
const PAULISTA = { lat: -23.5614, lon: -46.6559 };
const INTERVALO_RODADA = 6 * 60000;          // mais de 6 minutos sem foto: começou outra rodada
const CELULAR = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const int = n => Math.round(n).toLocaleString('pt-BR');
const cem = n => n >= 10000 ? (Math.round(n / 100) * 100).toLocaleString('pt-BR') : n >= 1000 ? (Math.round(n / 10) * 10).toLocaleString('pt-BR') : int(n);   // mesmo arredondamento do link de resultados
const pct = x => (x >= 0.9995 ? '100' : (100 * x).toFixed(x < 0.995 ? 1 : 0).replace('.', ',')) + '%';
const dec = (x, casas = 1) => x.toFixed(casas).replace('.', ',');
const fuso = { timeZone: 'America/Sao_Paulo' };
const hora = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', ...fuso }).replace(':', 'h');
const horaSeg = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', ...fuso });
const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...fuso });
const mb = b => (b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: b < 10485760 ? 1 : 0 }) + ' MB';
const plural = (n, um, varios) => `${int(n)} ${n === 1 ? um : varios}`;

// ---------- o que fica guardado neste aparelho (ajustes, cadastro e histórico; nunca as fotos)
const PADRAO = {
  pontos: 18, empresa: 'MKAS Drone', evento: 'Réveillon na Paulista 2026-2027 · Av. Paulista, São Paulo', contratante: '',
  tipo: 'teste',                 // 'teste' ou 'oficial': vai junto com cada rodada publicada
  sozinho: false,                // publicar sozinho quando a rodada estiver completa
  altura_rota: 70,               // altura de voo usada na tabela de pontos sugeridos
  encaixe: { decolagem: 0, ao_longo: 0, atraves: 0, giro: 0, folga: 5 },
  equipe: [
    { funcao: 'Coordenador geral da operação', nome: '', obs: '' },
    { funcao: 'Piloto de RPA', nome: '', obs: '' }, { funcao: 'Piloto de RPA', nome: '', obs: '' },
    { funcao: 'Observador de voo', nome: '', obs: '' }, { funcao: 'Observador de voo', nome: '', obs: '' },
    { funcao: 'Analista de processamento', nome: '', obs: '' }, { funcao: 'Analista de processamento', nome: '', obs: '' },
  ],
  aeronaves: [
    { apelido: 'Drone A', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'principal, lado MASP' },
    { apelido: 'Drone B', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'principal, lado Al. Santos' },
    { apelido: 'Reserva', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'reserva técnica, pronta no local' },
  ],
};
const EVENTO_ANTIGO = 'Réveillon na Paulista 2026-2027';   // texto padrão das versões até a 0.3.1
const LIMITES = { decolagem: [-60, 60], ao_longo: [-60, 60], atraves: [-30, 30], giro: [-180, 180], folga: [0, 10] };
const numero = (v, [min, max], padrao) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : padrao; };
function ler(chave) { try { const v = JSON.parse(localStorage.getItem(chave) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function gravar(chave, valor) { try { localStorage.setItem(chave, JSON.stringify(valor)); return true; } catch { return false; } }
function arrumarCfg(c) {
  const n = JSON.parse(JSON.stringify(PADRAO));
  for (const k of ['empresa', 'evento', 'contratante']) if (typeof c[k] === 'string') n[k] = c[k];
  if (n.evento === EVENTO_ANTIGO) n.evento = PADRAO.evento;
  n.pontos = Math.max(1, Math.min(60, parseInt(c.pontos, 10) || 18));
  n.tipo = c.tipo === 'oficial' ? 'oficial' : 'teste';
  n.sozinho = c.sozinho === true;
  n.altura_rota = numero(c.altura_rota, [30, 120], 70);
  for (const k of Object.keys(LIMITES)) n.encaixe[k] = numero((c.encaixe || {})[k], LIMITES[k], PADRAO.encaixe[k]);
  n.equipe.forEach((p, i) => { const v = (c.equipe || [])[i] || {}; p.nome = String(v.nome || ''); p.obs = String(v.obs || ''); });
  n.aeronaves.forEach((a, i) => { const v = (c.aeronaves || [])[i] || {}; if (typeof v.modelo === 'string') a.modelo = v.modelo; a.serie = String(v.serie || ''); });
  return n;
}
const cfg = arrumarCfg(ler('central-cfg'));
const salvarCfg = () => gravar('central-cfg', cfg);

const guardado = ler('central-hist');
const lotes = Array.isArray(guardado.lotes) ? guardado.lotes : [];
const fotos = (Array.isArray(guardado.fotos) ? guardado.fotos : []).map(r => ({
  ...r, arq: null, mini: '', red: null, pose: null, semLugar: '', andamento: 0, ponto: null,
  situacao: typeof r.pessoas === 'number' ? 'contada' : 'sem-arquivo',
}));
let seq = guardado.seq || 0, nLote = guardado.nLote || 0;
function salvarHist() {
  const ok = gravar('central-hist', {
    seq, nLote, lotes,
    fotos: fotos.map(f => ({
      id: f.id, d: { ...f.d, dji: undefined }, pessoas: typeof f.pessoas === 'number' ? f.pessoas : null, ms: f.ms || 0, modo: f.modo || '',
      lote: f.lote || 0, pontoManual: f.pontoManual ?? null, droneManual: f.droneManual || '', quandoManual: f.quandoManual, descartada: Boolean(f.descartada),
      proj: f.proj || null, assin: f.assin || '',
    })),
  });
  $('avisoCheio').hidden = ok;
  return ok;
}
// O que este aparelho sabe que já está no link de resultados (a fonte de verdade é o repositório).
let publicado = ler('central-pub');
if (!Array.isArray(publicado.rodadas)) publicado = { rodadas: [] };

let selecionada = null, calor = true, grade = true, ocupado = false, faltaAlvo = null, rodadas = [], corrida = null, planta = null, ligada = false, publicando = false;

// ---------- mapas reduzidos das fotos: ficam no banco do navegador, fora do histórico pequeno
let bancoP = null, semBanco = false;
function banco() {
  if (!bancoP) bancoP = new Promise((ok, falha) => {
    try {
      const p = indexedDB.open('central-mapas', 1);
      p.onupgradeneeded = () => p.result.createObjectStore('red');
      p.onsuccess = () => ok(p.result); p.onerror = () => falha(p.error);
    } catch (e) { falha(e); }
  });
  return bancoP;
}
async function guardaRed(id, red) {
  try {
    const b = await banco();
    await new Promise((ok, falha) => { const t = b.transaction('red', 'readwrite'); t.objectStore('red').put(red, id); t.oncomplete = ok; t.onerror = () => falha(t.error); t.onabort = () => falha(t.error); });
    return true;
  } catch { semBanco = true; return false; }
}
async function pegaRed(id) {
  try {
    const b = await banco();
    return await new Promise((ok, falha) => { const q = b.transaction('red').objectStore('red').get(id); q.onsuccess = () => ok(q.result || null); q.onerror = () => falha(q.error); });
  } catch { return null; }
}
async function limpaRed() {
  try { const b = await banco(); await new Promise(ok => { const t = b.transaction('red', 'readwrite'); t.objectStore('red').clear(); t.oncomplete = ok; t.onerror = ok; t.onabort = ok; }); } catch { /* sem banco: nada a limpar */ }
}

// ---------- motor
const motor = new Motor(e => {
  let nota = '';
  if (e.fase === 'pronto' && e.modo === 'wasm') {
    nota = '. Sem placa de vídeo liberada, cada foto original leva alguns minutos.';
    if (e.nucleos === 1 && (navigator.hardwareConcurrency || 1) > 2 && !CELULAR) {
      $('avisoLento').hidden = false;
      $('avisoLento').textContent = 'Este navegador liberou só 1 núcleo do processador, e a contagem fica bem lenta. Abra este mesmo link no Chrome ou no Edge do computador para contar mais rápido.';
    }
  }
  $('motorTxt').textContent = e.texto + nota;
  $('motorBarra').hidden = e.fase !== 'baixando';
  if (e.fase === 'baixando') $('motorBarra').firstElementChild.style.width = (100 * e.baixado / e.total).toFixed(1) + '%';
  $('estado').className = 'estado' + (e.fase === 'pronto' ? ' ok' : e.fase === 'erro' ? ' falha' : '');
  $('estadoTxt').textContent = e.fase === 'pronto' ? 'Motor pronto' : e.fase === 'erro' ? 'Motor com problema' : 'Ligando o motor';
});

// ---------- instalar como aplicativo e funcionar sem internet
async function prepararInstalacao() {
  $('versao').textContent = VERSAO;
  let pedido = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); pedido = e; $('btInstalar').hidden = false; $('instalarTxt').textContent = 'Fica com ícone próprio e abre sem internet.'; });
  $('btInstalar').onclick = async () => { if (!pedido) return; pedido.prompt(); await pedido.userChoice; pedido = null; $('btInstalar').hidden = true; };
  addEventListener('appinstalled', () => { $('btInstalar').hidden = true; $('instalarTxt').textContent = 'Instalado neste aparelho.'; });
  if (matchMedia('(display-mode: standalone)').matches) $('instalarTxt').textContent = 'Aberto como aplicativo instalado.';
  if (!('serviceWorker' in navigator) || !isSecureContext || self !== top) return false;
  try {
    await navigator.serviceWorker.register('./sw.js');
    await navigator.serviceWorker.ready;
    // A primeira abertura recarrega uma vez, para o motor poder usar vários núcleos do processador.
    if (!self.crossOriginIsolated && !sessionStorage.getItem('central-recarregou')) {
      sessionStorage.setItem('central-recarregou', '1');
      location.reload();
      return true;
    }
  } catch { /* sem o serviço: funciona igual, só não abre sem internet */ }
  return false;
}

// ---------- barra de carregamento do cartão
function carga(e) {
  const cx = $('carga');
  if (!e) { cx.hidden = true; return; }
  cx.hidden = false; cx.classList.toggle('fim', Boolean(e.fim));
  const p = e.total ? Math.max(0, Math.min(1, e.feito / e.total)) : 0;
  $('cargaTit').textContent = e.titulo;
  $('cargaBarra').style.width = (100 * p).toFixed(1) + '%';
  $('cargaPct').textContent = Math.round(100 * p) + '%';
  $('cargaDet').textContent = e.detalhe || '';
}

// ---------- encaixe da foto na planta
const assinatura = () => { const e = cfg.encaixe; return [planta ? planta.geo.versao : '', e.decolagem, e.ao_longo, e.atraves, e.giro, e.folga].join('|'); };
function situar(f) {                           // posição da foto na planta, pelos dados gravados nela
  f.pose = null; f.semLugar = '';
  if (!planta) { f.semLugar = 'a planta ainda não foi carregada'; return null; }
  const p = poseDaFoto(planta, f.d, cfg.encaixe);
  if (!p.ok) { f.semLugar = p.motivo; return null; }
  if (ondeFica(planta, p.s, p.t).fora) { f.semLugar = 'fora da planta do evento'; return null; }
  f.pose = p;
  return p;
}
async function encaixar(f, red) {              // leva a contagem da foto para os quadrantes da planta
  const p = f.pose || situar(f);
  if (!p) { f.proj = null; return; }
  red = red || f.red || await pegaRed(f.id);
  if (!red) { f.proj = null; f.semMapa = true; return; }
  f.proj = projetar(planta, p, red, cfg.encaixe.folga); f.assin = assinatura(); f.semMapa = false;
}
async function refazerEncaixe() {              // a planta chegou, ou um ajuste mudou: refaz a posição de todas as fotos
  if (!planta) return;
  for (const f of fotos) {
    situar(f);
    if (!f.pose) f.proj = null;
    else if (f.situacao === 'contada' && (!f.proj || f.assin !== assinatura())) await encaixar(f);
  }
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharRota();
}
function textoLugar(f) {
  if (!f.pose) return '';
  const o = ondeFica(planta, f.pose.s, f.pose.t);
  return (o.setor ? `Quadra ${o.setor} (${o.lado})` : `lado ${o.lado}`) + ` · ${int(Math.max(0, f.pose.s))} m do começo do público · ${int(Math.abs(f.pose.t))} m do eixo`;
}

// ---------- aeronaves, rodadas e pontos da rota
const igual = (a, b) => String(a || '').trim() !== '' && String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
const tempo = f => f.quandoManual !== undefined ? f.quandoManual : f.d.quando;
function chaveDrone(f) {
  if (f.droneManual) return f.droneManual;
  const d = f.d;
  for (const s of [d.serie_aeronave, d.serie_camera]) if (s && cfg.aeronaves.some(a => igual(a.serie, s))) return s;
  return d.serie_aeronave || d.serie_camera || (d.modelo ? 'modelo ' + d.modelo : 'sem-dados');
}
const cadastrada = chave => cfg.aeronaves.some(a => igual(a.serie, chave));
const temSerie = chave => chave !== 'sem-dados' && !chave.startsWith('modelo ');
const deTeste = chave => /^TESTEDRONE/i.test(chave);          // fotos de teste da própria Central: nunca entram no cadastro
function nomeDrone(chave) {
  if (chave === 'sem-dados') return 'Sem identificação';
  if (deTeste(chave)) return 'Drone de teste ' + (parseInt(chave.replace(/\D/g, ''), 10) || '');
  const a = cfg.aeronaves.find(a => igual(a.serie, chave));
  if (a) return a.apelido;
  return temSerie(chave) ? 'Série ' + chave : 'Sem série (' + chave.slice(7) + ')';
}
const lente = d => d.focal_35mm ? `${Math.round(d.focal_35mm)} mm` : (d.lente || 'não informada');

function organizar() {
  rodadas = [];
  const comHora = fotos.filter(f => tempo(f) !== null).sort((a, b) => tempo(a) - tempo(b) || a.id - b.id);
  let atual = null;
  for (const f of comHora) {
    if (!atual || tempo(f) - atual.fim > INTERVALO_RODADA) { atual = { ini: tempo(f), fim: tempo(f), fotos: [] }; rodadas.push(atual); }
    atual.fotos.push(f); atual.fim = tempo(f);
  }
  const semHora = fotos.filter(f => tempo(f) === null);
  if (semHora.length) rodadas.push({ ini: null, fim: null, fotos: semHora });
  const passo = planta ? planta.mapa.comprimento_m / cfg.pontos : 0;
  for (const r of rodadas) {
    const porDrone = new Map();
    for (const f of r.fotos) {
      f.ponto = null;
      if (f.descartada) continue;
      const k = chaveDrone(f);
      if (!porDrone.has(k)) porDrone.set(k, []);
      porDrone.get(k).push(f);
    }
    r.drones = [];
    for (const [chave, lista] of porDrone) {
      const vagas = new Array(cfg.pontos).fill(null), sobras = [];
      for (const f of lista.filter(f => f.pontoManual !== null)) {
        if (f.pontoManual < cfg.pontos && !vagas[f.pontoManual]) vagas[f.pontoManual] = f; else sobras.push(f);
      }
      const auto = lista.filter(f => f.pontoManual === null), comLugar = auto.filter(f => f.pose);
      // Foto com GPS entra no ponto do trecho da avenida em que caiu; se duas caírem no mesmo, fica a mais centrada.
      const vaga = f => Math.max(0, Math.min(cfg.pontos - 1, Math.floor(f.pose.s / passo)));
      const fora = f => Math.abs(f.pose.s - (vaga(f) + 0.5) * passo);
      for (const f of [...comLugar].sort((a, b) => fora(a) - fora(b))) { const k = vaga(f); if (!vagas[k]) vagas[k] = f; else sobras.push(f); }
      // Sem GPS (foto de teste): preenche pela ordem em que foi tirada.
      let i = 0;
      for (const f of auto.filter(f => !f.pose)) {
        if (comLugar.length) { sobras.push(f); continue; }
        while (i < cfg.pontos && vagas[i]) i++;
        if (i < cfg.pontos) vagas[i++] = f; else sobras.push(f);
      }
      vagas.forEach((f, k) => { if (f) f.ponto = k; });
      const ts = comLugar.map(f => f.pose.t);
      r.drones.push({ chave, nome: nomeDrone(chave), vagas, sobras, lista, pelaPlanta: comLugar.length > 0, faixa: ts.length ? (ts.reduce((a, b) => a + b, 0) >= 0 ? 'lado MASP' : 'lado Al. Santos') : '' });
    }
    r.drones.sort((a, b) => a.nome.localeCompare(b.nome));
    const validas = r.fotos.filter(f => !f.descartada);
    r.contadas = validas.filter(f => f.situacao === 'contada');
    r.pendentes = validas.filter(f => f.situacao !== 'contada' && f.situacao !== 'erro' && f.situacao !== 'sem-arquivo').length;
    r.pessoas = r.contadas.reduce((s, f) => s + f.pessoas, 0);
    r.faltam = r.drones.reduce((s, d) => s + d.vagas.filter(v => !v).length, 0);
    r.titulo = r.ini === null ? 'Fotos sem horário gravado' : `Rodada das ${hora(r.ini)} · ${dia(r.ini)}`;
    // Público pela planta: cada pedaço de quadrante usa uma foto só, a melhor (método de Jacobs).
    const naPlanta = r.contadas.filter(f => f.pose && f.proj);
    r.calc = planta && r.ini !== null && naPlanta.length ? calcular(planta, naPlanta.map(f => ({ id: f.id, s: f.pose.s, t: f.pose.t, proj: f.proj })), CONFIG) : null;
    r.foraDaPlanta = r.contadas.length - naPlanta.length;
    r.pub = r.ini === null ? null : publicado.rodadas.find(p => p.t0 <= r.fim && p.t1 >= r.ini) || null;
  }
}

// ---------- importação (cada importação vira um "cartão baixado")
// Abre a foto já reduzida para a largura pedida. Tenta o caminho rápido e, se o navegador não tiver, o tradicional.
async function abrirReduzida(arq, larguraMax) {
  try { return await createImageBitmap(arq, { resizeWidth: larguraMax, resizeQuality: 'medium' }); } catch { /* segue pelo caminho tradicional */ }
  const url = URL.createObjectURL(arq);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, larguraMax / img.naturalWidth);
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

const ehFoto = a => /\.(jpe?g|png)$/i.test(a.name) || /^image\/(jpeg|png)$/.test(a.type);

async function importar(lista, origem, destino) {
  const todos = [...lista], arqs = todos.filter(ehFoto);
  if (!arqs.length) { carga({ titulo: 'Nenhuma foto encontrada', feito: 0, total: 1, detalhe: 'O que foi escolhido não tem fotos JPEG ou PNG.' }); return; }
  const caminho = arqs[0].webkitRelativePath || '';
  const lote = {
    id: ++nLote, quando: Date.now(), origem, pasta: caminho ? caminho.split('/').slice(0, -1).join('/') : '',
    escolhidas: todos.length, novas: 0, repetidas: 0, reabertas: 0, ignoradas: todos.length - arqs.length, semDados: 0, bytes: 0, fim: null,
  };
  for (const [i, a] of arqs.entries()) {
    carga({ titulo: 'Lendo o cartão', feito: i, total: arqs.length, detalhe: `Foto ${i + 1} de ${arqs.length}: ${a.name}` });
    let d = null;
    try { d = await lerFoto(a); } catch { /* arquivo ilegível: conta como ignorado */ }
    if (!d) { lote.ignoradas++; continue; }
    const ja = d.sha256 && fotos.find(f => f.d.sha256 === d.sha256);
    if (ja) {
      if (ja.arq) lote.repetidas++;
      else { ja.arq = a; lote.reabertas++; if (ja.situacao === 'sem-arquivo') ja.situacao = CELULAR ? 'espera' : 'fila'; }
      continue;
    }
    const f = { id: ++seq, arq: a, d, situacao: CELULAR ? 'espera' : 'fila', pessoas: null, mini: '', red: null, proj: null, pose: null, semLugar: '', pontoManual: null, ponto: null, descartada: false, andamento: 0, lote: lote.id };
    if (d.latitude !== null && d.longitude !== null) {
      const km = distanciaKm(d.latitude, d.longitude, PAULISTA.lat, PAULISTA.lon);
      if (km > 1.5) d.avisos.push(`foto tirada a ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km da Av. Paulista: fora da planta do evento`);
    }
    if (destino) { f.pontoManual = destino.ponto; f.droneManual = destino.chave; f.quandoManual = destino.quando; d.avisos.push('colocada à mão no ponto ' + (destino.ponto + 1)); }
    if (!d.tem_dados) lote.semDados++;
    lote.bytes += a.size; lote.novas++;
    situar(f);
    fotos.push(f);
    if (!selecionada) selecionada = f;
  }
  lotes.push(lote);
  const resumo = [plural(lote.novas, 'foto nova', 'fotos novas')];
  if (lote.repetidas) resumo.push(plural(lote.repetidas, 'repetida ignorada', 'repetidas ignoradas'));
  if (lote.reabertas) resumo.push(plural(lote.reabertas, 'já estava no histórico', 'já estavam no histórico'));
  if (lote.semDados) resumo.push(plural(lote.semDados, 'sem dados do drone', 'sem dados do drone'));
  lote.resumo = resumo.join(', ');
  $('fotosSub').textContent = lote.resumo + '. Toque numa foto para ver os dados dela.';
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharCadastroAchadas(); fazerMiniaturas();
  const paraContar = fotos.some(f => f.situacao === 'fila' && !f.descartada && f.arq);
  if (!paraContar) {
    lote.fim = lote.fim || Date.now(); salvarHist(); desenharCartoes();
    carga({ titulo: CELULAR ? 'Cartão lido' : 'Cartão carregado', feito: 1, total: 1, fim: true, detalhe: `Cartão ${lote.id}: ${lote.resumo}.` + (CELULAR ? ' Toque numa foto para contar.' : '') });
  } else processarFila();
}

async function fazerMiniaturas() {
  for (const f of fotos) {
    if (f.mini || f.semMini || !f.arq) continue;
    try {
      const b = await abrirReduzida(f.arq, 320);
      const c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
      c.getContext('2d').drawImage(b, 0, 0); b.close && b.close();
      f.mini = c.toDataURL('image/jpeg', 0.7);
    } catch { f.semMini = true; }
    const img = document.querySelector(`[data-foto="${f.id}"] .sem`);
    if (img && f.mini) img.outerHTML = `<img src="${f.mini}" alt="">`;
  }
}

const naFila = () => fotos.filter(f => f.situacao === 'fila' && !f.descartada && f.arq);
const megas = f => (f.d.largura * f.d.altura) / 1e6 || 12;

function mostrarCorrida(f) {
  const fila = naFila();
  const total = corrida.feitas + fila.length + (f ? 1 : 0);
  let falta = f && f.falta ? f.falta : 0;
  const ritmo = corrida.mp ? corrida.ms / corrida.mp : (f && f.andamento > 0.02 ? (performance.now() - corrida.t0Foto) / (megas(f) * f.andamento) : 0);
  if (f && !f.falta && ritmo) falta = megas(f) * (1 - f.andamento) * ritmo;
  falta += fila.reduce((s, x) => s + megas(x), 0) * ritmo;
  const quanto = !ritmo ? '' : falta < 60000 ? ' · falta menos de 1 minuto' : ` · faltam cerca de ${Math.ceil(falta / 60000)} min`;
  carga({
    titulo: 'Contando as pessoas', feito: corrida.feitas + (f ? f.andamento : 0), total,
    detalhe: f ? `Foto ${corrida.feitas + 1} de ${total}: ${f.d.arquivo}${quanto}` : '',
  });
}

async function processarFila() {
  if (ocupado) return;
  ocupado = true;
  corrida = { feitas: 0, mp: 0, ms: 0, pessoas: 0, erros: 0, t0Foto: 0 };
  try {
    for (;;) {
      const f = naFila()[0];
      if (!f) break;
      f.situacao = 'contando'; f.andamento = 0; f.falta = 0; corrida.t0Foto = performance.now();
      desenhar(); mostrarCorrida(f);
      try {
        const b = await createImageBitmap(f.arq);
        f.d.largura = f.d.largura || b.width; f.d.altura = f.d.altura || b.height;
        const t0 = performance.now();
        const r = await motor.contar(f.id, b, a => {
          f.andamento = a.feito / a.total; f.parcial = a.soma;
          f.falta = a.feito ? (a.ms / a.feito) * (a.total - a.feito) : 0;
          atualizarAndamento(f); mostrarCorrida(f);
        });
        // Da contagem fica guardado um mapa reduzido (blocos de meio metro no chão); o mapa inteiro é pesado demais para ficar na memória.
        const pose = situar(f);
        const red = reduzir(r.dens, r.w8, r.h8, pose ? pose.gsd : 0);
        const noBanco = await guardaRed(f.id, red);
        Object.assign(f, { pessoas: r.soma, red: noBanco && selecionada !== f ? null : red, ms: performance.now() - t0, modo: r.modo, situacao: 'contada', andamento: 1 });
        await encaixar(f, red);
        corrida.mp += megas(f); corrida.ms += f.ms; corrida.pessoas += f.pessoas;
      } catch (e) {
        f.situacao = 'erro'; f.erro = String(e && e.message || e); corrida.erros++;
      }
      corrida.feitas++;
      for (const l of lotes) {
        if (!l.fim && fotos.filter(x => x.lote === l.id).every(x => x.situacao === 'contada' || x.situacao === 'erro' || x.descartada)) l.fim = Date.now();
      }
      salvarHist(); organizar(); desenhar();
      if (selecionada === f) desenharDetalhe();
    }
  } finally {
    ocupado = false;
    if (corrida && corrida.feitas) {
      carga({
        titulo: 'Contagem concluída', feito: 1, total: 1, fim: true,
        detalhe: `${plural(corrida.feitas, 'foto contada', 'fotos contadas')}, ${int(corrida.pessoas)} pessoas somadas` + (corrida.erros ? `, ${plural(corrida.erros, 'foto não contou', 'fotos não contaram')}` : '') + `. Terminou às ${hora(Date.now())}.`,
      });
    }
    corrida = null;
    publicarSozinho();
  }
}

// ---------- telas: cartão e contagem
function textoSituacao(f) {
  if (f.descartada) return ['—', 'descartada'];
  if (f.situacao === 'contada') return [int(f.pessoas), 'pessoas'];
  if (f.situacao === 'contando') return [Math.round(100 * f.andamento) + '%', f.falta > 20000 ? `faltam ${Math.ceil(f.falta / 60000)} min` : 'contando'];
  if (f.situacao === 'erro') return ['!', 'não contou'];
  if (f.situacao === 'espera') return ['·', 'toque para contar'];
  if (f.situacao === 'sem-arquivo') return ['·', 'importar de novo'];
  return ['·', 'na fila'];
}

function atualizarAndamento(f) {
  const [a, b] = textoSituacao(f);
  const n = document.querySelector(`[data-foto="${f.id}"] .num`);
  if (n) n.innerHTML = `<b>${a}</b><small>${b}</small>`;
  const p = document.querySelector(`[data-ponto-foto="${f.id}"] b`);
  if (p) p.textContent = a;
}

const nomeQuadra = id => { const s = planta.setores.find(x => x.id === id); return `Quadra ${id} (${s.lado})`; };
function textoAlerta(a) {
  if (a.tipo === 'quadrantes') return `${nomeQuadra(a.setor)}: ${plural(a.n, 'quadrante', 'quadrantes')} com 4 ou mais pessoas por m² (pior: ${a.pior}, com ${dec(a.dens_max)})`;
  return `${nomeQuadra(a.setor)}: ${pct(a.ocupacao)} da lotação`;
}
// O que dizer sobre a publicação de uma rodada, e se o botão fica ligado.
function estadoPublicacao(r) {
  if (r.pub) return { feito: true, texto: `Publicada no link de resultados como rodada ${r.pub.n}, às ${hora(r.pub.publicada_em || Date.now())}.` + (r.calc && Math.round(r.calc.resumo.total.central) !== r.pub.total.central ? ' Os números daqui mudaram depois; o link continua com o que foi publicado.' : '') };
  if (!r.calc) return { texto: r.ini === null ? '' : 'Sem fotos com GPS na avenida: não há o que publicar.' };
  if (r.pendentes) return { texto: `Aguardando a contagem de ${plural(r.pendentes, 'foto', 'fotos')}.` };
  if (!ligada) return { texto: 'Para publicar, ligue a chave de acesso no Cadastro.' };
  if (publicando) return { texto: 'Publicando' };
  return { pode: true, texto: r.faltam ? `Atenção: ${plural(r.faltam, 'ponto da rota sem foto', 'pontos da rota sem foto')}. O que não foi fotografado sai como "sem medição".` : '' };
}

function desenhar() {
  $('cabEmpresa').textContent = cfg.empresa || 'MKAS Drone';
  $('cabEvento').textContent = cfg.evento || '';
  $('cabTipo').textContent = cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste';
  $('pontosTxt').textContent = `${plural(cfg.pontos, 'ponto', 'pontos')} por drone (muda no Cadastro)`;
  const caixa = $('rodadas');
  if (!fotos.length) caixa.innerHTML = '<p class="vazio">Nenhuma foto importada ainda.</p>';
  else caixa.innerHTML = rodadas.map((r, ri) => {
    let numero, extra = '';
    if (r.calc) {
      const t = r.calc.resumo.total;
      numero = `<div class="total"><b>${cem(t.central)}</b> pessoas na planta <span class="nota">entre ${cem(t.minimo)} e ${cem(t.maximo)} · ${pct(t.cobertura)} da área medida</span></div>`;
      const notas = [];
      if (t.sem_medicao) notas.push(`${plural(t.sem_medicao, 'pedaço de quadrante', 'pedaços de quadrante')} sem medição`);
      if (r.foraDaPlanta) notas.push(`${plural(r.foraDaPlanta, 'foto contada ficou', 'fotos contadas ficaram')} fora da planta`);
      if (r.pendentes) notas.push(`${r.pendentes} sem contar ainda`);
      extra = (notas.length ? `<div class="nota">${notas.join(' · ')}</div>` : '') +
        (r.calc.resumo.alertas.length ? `<ul class="alertas">${r.calc.resumo.alertas.map(a => `<li class="${a.nivel === 'critico' ? 'crit' : 'aten'}"><b>${a.nivel === 'critico' ? 'Crítico' : 'Atenção'}</b> ${esc(textoAlerta(a))}</li>`).join('')}</ul>` : '');
    } else {
      numero = `<div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas${r.pendentes ? ` · ${r.pendentes} sem contar ainda` : ''}</div>`;
      if (r.contadas.length) extra = '<div class="nota">Soma simples das fotos: elas não têm GPS na avenida para entrar na planta.</div>';
    }
    const ep = estadoPublicacao(r);
    const pub = r.ini === null ? '' : `<div class="pub${ep.feito ? ' feito' : ''}">${ep.feito ? '' : `<button type="button" class="bt forte" data-publicar="${ri}"${ep.pode ? '' : ' disabled'}>Publicar esta rodada no link de resultados</button>`}<span class="nota" data-pub-txt="${ri}">${esc(ep.texto)}</span></div>`;
    return `<div class="rodada"><div class="rodada-cab"><h3>${r.titulo}</h3>${numero}</div>${extra}${pub}` +
    r.drones.map(d => {
      const tem = d.vagas.filter(Boolean).length;
      const livres = temSerie(d.chave) && !cadastrada(d.chave) && !deTeste(d.chave) ? cfg.aeronaves.filter(a => !a.serie.trim()) : [];
      return `<div class="drone"><div class="drone-cab"><b>${esc(d.nome)}</b>${d.faixa ? `<span class="nota">${d.faixa}</span>` : ''}
        <span class="selo ${tem === cfg.pontos ? 's-ok' : 's-falta'}">${tem} de ${cfg.pontos} pontos</span>
        ${cadastrada(d.chave) ? `<span class="nota">série ${esc(d.chave)}</span>` : ''}
        ${livres.length ? `<span class="nota">Série fora do cadastro. Ela é:</span>` + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(d.chave)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join('') : ''}
        ${d.sobras.length ? `<span class="nota">${plural(d.sobras.length, 'foto a mais', 'fotos a mais')}${d.pelaPlanta ? ' no mesmo trecho (entram na conta pela planta)' : ', fora da conta'}</span>` : ''}</div>
        <div class="pontos">` + d.vagas.map((f, k) => {
          if (!f) return `<button type="button" class="pt falta" data-falta="${ri}|${esc(d.chave)}|${k}" aria-label="Ponto ${k + 1} sem foto. Escolher a foto à mão"><small>${k + 1}</small><b>faltou</b></button>`;
          const cls = f.situacao === 'contada' ? 'ok' : f.situacao === 'contando' ? 'indo' : '';
          return `<button type="button" class="pt ${cls}" data-abrir="${f.id}" data-ponto-foto="${f.id}" aria-label="Ponto ${k + 1}"><small>${k + 1}</small><b>${textoSituacao(f)[0]}</b></button>`;
        }).join('') + `</div></div>`;
    }).join('') + `</div>`;
  }).join('');

  const lista = $('lista');
  if (!fotos.length) lista.innerHTML = '<p class="vazio">As fotos aparecem aqui assim que você importar.</p>';
  else lista.innerHTML = fotos.map(f => {
    const [a, b] = textoSituacao(f);
    const nome = nomeDrone(chaveDrone(f));
    const onde = f.descartada ? 'descartada' : f.ponto !== null ? `${nome} · ponto ${f.ponto + 1}` : nome + ' · a mais';
    const quando = tempo(f) !== null ? ` · ${hora(tempo(f))}` : '';
    const al = f.situacao === 'erro' ? 'não contou: ' + f.erro : f.d.avisos[0] || '';
    return `<button type="button" class="foto${selecionada === f ? ' sel' : ''}" data-foto="${f.id}" data-abrir="${f.id}">
      ${f.mini ? `<img src="${f.mini}" alt="">` : '<span class="sem"></span>'}
      <span><span class="nome">${esc(f.d.arquivo)}</span><span class="inf">${esc(onde)}${quando}</span>${al ? `<span class="alerta">${esc(al)}${f.d.avisos.length > 1 && f.situacao !== 'erro' ? ` (+${f.d.avisos.length - 1})` : ''}</span>` : ''}</span>
      <span class="num"><b>${a}</b><small>${b}</small></span></button>`;
  }).join('');
  desenharCartoes();
}

function linha(rotulo, valor, vazio) {
  return `<tr><th scope="row">${rotulo}</th><td${valor ? '' : ' class="falta-dado"'}>${valor ? esc(valor) : (vazio || 'não veio na foto')}</td></tr>`;
}

async function desenharDetalhe() {
  const f = selecionada;
  $('btCalor').hidden = !f || f.situacao !== 'contada'; $('btGrade').hidden = !f || !f.pose; $('btDescartar').hidden = !f; $('palco').hidden = !f || !f.arq;
  if (!f) { $('detSub').textContent = 'Escolha uma foto na lista.'; $('detAvisos').innerHTML = ''; $('detDados').innerHTML = ''; return; }
  const d = f.d;
  $('btDescartar').textContent = f.descartada ? 'Voltar a usar esta foto' : 'Descartar esta foto';
  $('detSub').textContent = d.arquivo + (f.situacao === 'contada' ? ` · ${int(f.pessoas)} pessoas` : '');
  const avisos = [...d.avisos];
  if (!f.arq) avisos.unshift('O arquivo desta foto não está aberto agora. Os dados e a contagem ficaram guardados; para ver a imagem, importe a foto de novo.');
  if (f.situacao === 'contada' && f.pose && f.semMapa) avisos.unshift('A contagem desta foto precisa ser refeita para entrar na planta: descarte e volte a usar a foto, com o arquivo aberto.');
  $('detAvisos').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
  const expo = d.exposicao_s ? (d.exposicao_s >= 1 ? d.exposicao_s + ' s' : '1/' + Math.round(1 / d.exposicao_s) + ' s') : '';
  const chave = chaveDrone(f);
  const direcao = d.camera_direcao ?? d.voo_direcao ?? null;
  $('detDados').innerHTML = [
    linha('Aeronave', chave === 'sem-dados' ? '' : nomeDrone(chave) + (temSerie(chave) && !cadastrada(chave) && !deTeste(chave) ? ' (fora do cadastro)' : '')),
    linha('Série da aeronave', d.serie_aeronave),
    linha('Série da câmera', d.serie_camera),
    linha('Modelo', [d.fabricante, d.modelo].filter(Boolean).join(' ')),
    linha('Lente', d.lente || (d.focal_mm ? `${d.focal_mm.toFixed(1).replace('.', ',')} mm` + (d.focal_35mm ? ` (equivale a ${Math.round(d.focal_35mm)} mm)` : '') : '')),
    linha('Exposição', [expo, d.abertura ? 'f/' + d.abertura : '', d.iso ? 'ISO ' + d.iso : ''].filter(Boolean).join(' · ')),
    linha('Data e hora', d.data_hora ? d.data_hora.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$3/$2/$1') + (d.fuso ? ` (fuso ${d.fuso})` : ' (sem fuso gravado)') : ''),
    linha('GPS', d.latitude !== null ? `${d.latitude.toFixed(6)}, ${d.longitude.toFixed(6)}` : ''),
    linha('Lugar na planta', f.pose ? textoLugar(f) : '', f.semLugar ? 'não entrou na planta: ' + f.semLugar : 'não entrou na planta'),
    f.pose ? linha('Chão coberto pela foto', `${int(f.pose.largura_m)} × ${int(f.pose.altura_m)} m · ${dec(f.pose.gsd * 100)} cm por ponto`) : '',
    linha('Altura sobre a decolagem', d.altura_rel_m !== null ? d.altura_rel_m.toFixed(1).replace('.', ',') + ' m' : ''),
    linha('Direção da câmera', direcao !== null ? Math.round((direcao + 360) % 360) + ' graus a partir do norte' : ''),
    linha('Inclinação da câmera', d.camera_inclinacao !== null ? Math.round(d.camera_inclinacao) + ' graus' + (d.camera_inclinacao <= -85 ? ' (apontada para o chão)' : '') : ''),
    linha('Tamanho', (d.largura ? `${int(d.largura)} × ${int(d.altura)} pontos · ` : '') + mb(d.bytes)),
    linha('Selo do arquivo', d.sha256 ? d.sha256.slice(0, 16) + '…' : ''),
    linha('Cartão baixado', f.lote ? 'Cartão ' + f.lote : ''),
    f.situacao === 'contada' ? linha('Contagem', `${int(f.pessoas)} pessoas` + (f.ms ? ` em ${f.ms < 90000 ? Math.round(f.ms / 1000) + ' s' : (f.ms / 60000).toFixed(1).replace('.', ',') + ' min'} (${f.modo === 'webgpu' ? 'placa de vídeo' : 'processador'})` : '')) : '',
    f.situacao === 'contada' && f.proj ? linha('Dentro da área de público', `${int(f.proj.cab.reduce((a, b) => a + b, 0))} pessoas, em ${plural(f.proj.idx.length, 'pedaço de quadrante', 'pedaços de quadrante')}`) : '',
  ].join('');
  if (!f.arq) return;
  const tela = $('tela');
  try {
    const b = await abrirReduzida(f.arq, Math.min(1400, d.largura || 1400));
    if (selecionada !== f) { b.close && b.close(); return; }
    tela.width = b.width; tela.height = b.height;
    const ctx = tela.getContext('2d');
    ctx.drawImage(b, 0, 0); b.close && b.close();
    const red = f.situacao === 'contada' && calor ? (f.red || (f.red = await pegaRed(f.id))) : null;
    if (selecionada !== f) return;
    if (red) {
      let max = 0;
      for (const v of red.dados) if (v > max) max = v;
      const teto = Math.max(0.05 * red.p * red.p, max * 0.6);
      const peq = document.createElement('canvas'); peq.width = red.w; peq.height = red.h;
      const pc = peq.getContext('2d'), im = pc.createImageData(red.w, red.h);
      for (let i = 0; i < red.dados.length; i++) {
        const t = Math.min(1, Math.max(0, red.dados[i]) / teto);
        im.data[4 * i] = 255; im.data[4 * i + 1] = Math.round(70 + 170 * t); im.data[4 * i + 2] = Math.round(20 + 60 * t * t);
        im.data[4 * i + 3] = Math.round(235 * Math.min(1, t * 1.6));
      }
      pc.putImageData(im, 0, 0);
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, 0, tela.width, tela.height);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      const lado = 8 * red.p;
      ctx.drawImage(peq, 0, 0, red.w, red.h, 0, 0, tela.width * (red.w * lado) / d.largura, tela.height * (red.h * lado) / d.altura);
    }
    if (f.pose && grade) {                       // a planta por cima da foto: contorno das quadras e malha de 10 m, para conferir o encaixe
      const k = tela.width / d.largura, tr = tracosNaFoto(planta, f.pose);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.38)'; ctx.lineWidth = Math.max(1, tela.width / 900);
      for (const l of tr.malha) { ctx.beginPath(); l.forEach(([u, v], i) => i ? ctx.lineTo(u * k, v * k) : ctx.moveTo(u * k, v * k)); ctx.stroke(); }
      for (const q of tr.quadras) {
        ctx.beginPath(); q.pontos.forEach(([u, v], i) => i ? ctx.lineTo(u * k, v * k) : ctx.moveTo(u * k, v * k)); ctx.closePath();
        ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = Math.max(4, tela.width / 280); ctx.stroke();
        ctx.strokeStyle = '#4fd1ff'; ctx.lineWidth = Math.max(2, tela.width / 560); ctx.stroke();
      }
      ctx.font = `700 ${Math.max(14, Math.round(tela.width / 60))}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const q of tr.quadras) {
        const [u, v] = q.rotulo, x = u * k, y = v * k;
        if (x < 20 || y < 12 || x > tela.width - 20 || y > tela.height - 12) continue;
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.strokeText('Quadra ' + q.id, x, y);
        ctx.fillStyle = '#fff'; ctx.fillText('Quadra ' + q.id, x, y);
      }
    }
  } catch { $('palco').hidden = true; }
}

// ---------- telas: cadastro
function marcarSalvo(ok) {
  $('cadSalvo').textContent = ok === false ? 'Não consegui guardar neste aparelho. Confira se o navegador permite guardar dados deste site.' : `Cadastro salvo neste aparelho às ${new Date().toLocaleTimeString('pt-BR', fuso)}.`;
}
function desenharCadastro() {
  $('cadEmpresa').value = cfg.empresa; $('cadEvento').value = cfg.evento; $('cadContratante').value = cfg.contratante; $('nPontos').value = cfg.pontos;
  $('cadTipo').value = cfg.tipo; $('cadSozinho').checked = cfg.sozinho; $('cadAlturaRota').value = cfg.altura_rota;
  for (const k of Object.keys(LIMITES)) $('enc-' + k).value = String(cfg.encaixe[k]).replace('.', ',');
  $('cadEquipe').innerHTML = '<tr><th>Função</th><th>Nome completo</th><th>Registro ou observação (opcional)</th></tr>' + cfg.equipe.map((p, i) =>
    `<tr><td>${esc(p.funcao)}</td><td><input type="text" data-eq="${i}|nome" value="${esc(p.nome)}" aria-label="Nome: ${esc(p.funcao)}" autocomplete="off"></td>
     <td><input type="text" data-eq="${i}|obs" value="${esc(p.obs)}" aria-label="Registro ou observação: ${esc(p.funcao)}" autocomplete="off"></td></tr>`).join('');
  $('cadAeronaves').innerHTML = '<tr><th>Aeronave</th><th>Modelo</th><th>Número de série</th></tr>' + cfg.aeronaves.map((a, i) =>
    `<tr><td>${esc(a.apelido)}</td><td><input type="text" data-ae="${i}|modelo" value="${esc(a.modelo)}" aria-label="Modelo: ${esc(a.apelido)}" autocomplete="off"></td>
     <td><input type="text" data-ae="${i}|serie" value="${esc(a.serie)}" aria-label="Número de série: ${esc(a.apelido)}" autocomplete="off" spellcheck="false"></td></tr>`).join('');
  desenharCadastroAchadas(); desenharRota();
}
function desenharCadastroAchadas() {
  const vistas = [...new Set(fotos.map(chaveDrone).filter(k => temSerie(k) && !cadastrada(k) && !deTeste(k)))];
  const livres = cfg.aeronaves.filter(a => !a.serie.trim());
  $('cadAchadas').innerHTML = vistas.map(s =>
    `<div class="linha"><span class="nota">Série lida nas fotos e ainda fora do cadastro: <b>${esc(s)}</b>.</span>` +
    (livres.length ? '<span class="nota">Ela é:</span>' + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(s)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join('') : '<span class="nota">Para usar, troque o número de série de uma aeronave acima.</span>') + '</div>').join('');
}
// Pontos sugeridos para a rota dos dois drones, na altura escolhida.
function desenharRota() {
  if (!planta) { $('rotaTxt').textContent = 'A planta ainda não foi carregada.'; $('rotaTab').innerHTML = ''; return; }
  const r = rotaSugerida(planta, cfg.pontos, cfg.altura_rota, 24);
  const sobra = r.sobreposicao;
  $('rotaTxt').textContent = `A ${int(cfg.altura_rota)} m de altura, com a lente de 24 mm, cada foto cobre ${int(r.ladoMaior)} × ${int(r.ladoMenor)} m. Com ${plural(cfg.pontos, 'ponto', 'pontos')} por drone, um a cada ${int(r.passo)} m, a sobreposição entre fotos vizinhas fica em ${Math.round(sobra * 100)}%` +
    (sobra < 0.2 ? '. O contrato pede pelo menos 20%: suba a altura ou aumente o número de pontos.' : ', acima dos 20% que o contrato pede.') +
    ' Isso vale com a aeronave atravessada na avenida (proa da tabela), para o lado maior da foto ficar ao longo dela.';
  $('rotaAviso').hidden = sobra >= 0.2;
  $('rotaTab').innerHTML = '<tr><th>Drone</th><th class="n">Ponto</th><th class="n">Latitude</th><th class="n">Longitude</th><th class="n">Proa</th><th class="n">Do começo</th></tr>' +
    r.pontos.map(p => `<tr><td>${p.lado === 'lado MASP' ? 'Drone A' : 'Drone B'} · ${p.lado}</td><td class="n">${p.ponto}</td><td class="n">${p.lat.toFixed(6)}</td><td class="n">${p.lon.toFixed(6)}</td><td class="n">${Math.round(p.proa)}°</td><td class="n">${int(p.s)} m</td></tr>`).join('');
  $('rotaFonte').textContent = `Encaixe ${planta.geo.versao} (${planta.geo.situacao}). ${planta.geo.fonte}`;
}
let esperaCad = 0, esperaEnc = 0;
function mudouCadastro(encaixe) {
  marcarSalvo(salvarCfg());
  clearTimeout(esperaCad);                       // redesenha as outras telas só quando a pessoa para de digitar
  esperaCad = setTimeout(() => { organizar(); desenhar(); desenharCadastroAchadas(); desenharRota(); }, 300);
  if (encaixe) { clearTimeout(esperaEnc); esperaEnc = setTimeout(refazerEncaixe, 600); }
}

// ---------- ligação com o link de resultados
function estadoLigacao(ok, texto) {
  ligada = ok === true;
  $('ligaEstado').className = 'liga-estado' + (ok === true ? ' ok' : ok === false ? ' falha' : '');
  $('ligaTxt').textContent = texto;
  $('btPublicar').disabled = ok !== true;
  $('btDesligar').hidden = !temChave();
  $('btDespublicar').disabled = ok !== true;
}
async function conferirLigacao() {
  if (!temChave()) { estadoLigacao(null, 'Desligada: falta a chave de acesso.'); desenhar(); return false; }
  estadoLigacao(null, 'Conferindo a chave');
  const r = await testar();
  estadoLigacao(r.ok, r.ok && publicado.gravou ? 'Ligada: este aparelho já publicou no link de resultados.' : r.texto);
  if (r.ok) await sincronizar();
  organizar(); desenhar();
  return r.ok;
}
async function publicarCadastro() {
  $('btPublicar').disabled = true; $('ligaDet').textContent = 'Publicando';
  const r = await gravarJson('operacao.json', {
    empresa: cfg.empresa, titulo: 'Análise de público em tempo real', evento: cfg.evento, contratante: cfg.contratante,
    equipe: cfg.equipe.map(p => ({ funcao: p.funcao, nome: p.nome })),
    aeronaves: cfg.aeronaves.map(a => ({ apelido: a.apelido, modelo: a.modelo, serie: a.serie, funcao: a.funcao })),
    atualizado_em: new Date().toISOString(), origem: 'Central de operação ' + VERSAO,
  }, 'Cadastro publicado pela Central de operação');
  $('ligaDet').textContent = r.texto + (r.ok ? ` Publicado às ${hora(Date.now())}.` : '');
  if (r.ok) { publicado.gravou = true; gravar('central-pub', publicado); estadoLigacao(true, 'Ligada: este aparelho já publicou no link de resultados.'); }
  $('btPublicar').disabled = false;
}

// O que já está publicado: lê do repositório quando há chave; sem chave, lê do próprio link de resultados.
async function sincronizar() {
  let j = null;
  if (temChave()) { const r = await lerJson('publicado.json'); if (r.ok) j = r.existe ? r.json : { rodadas: [] }; }
  if (!j) { try { const r = await fetch('../publicado.json?ts=' + Date.now(), { cache: 'no-store' }); if (r.ok) j = await r.json(); else if (r.status === 404) j = { rodadas: [] }; } catch { /* sem internet: fica com o que já sabia */ } }
  if (j && Array.isArray(j.rodadas)) { publicado = { ...j, gravou: publicado.gravou }; gravar('central-pub', publicado); return true; }
  return false;
}
const indiceVazio = () => ({ versao: 1, evento: cfg.evento, simulado: false, teste: cfg.tipo === 'teste', gerado_em: isoBrasilia(Date.now()), config: { faixa: CONFIG.faixa, critico: CONFIG.critico, atencao: CONFIG.atencao, ocup_atencao: CONFIG.ocup_atencao, ocup_critico: CONFIG.ocup_critico, area_min_alerta: CONFIG.area_min_alerta }, rodadas: [], lacunas: [], revisoes: [] });

async function publicarRodada(r) {
  if (publicando || !r || !r.calc || r.pub) return { ok: false, texto: '' };
  publicando = true; desenhar();
  let res;
  try {
    // 1. o que já está no link (direto do repositório, sem esperar o site)
    const atual = await lerJson('publicado.json');
    if (!atual.ok) return (res = { ok: false, texto: atual.texto });
    const indice = atual.existe && Array.isArray(atual.json.rodadas) && atual.json.rodadas.length ? atual.json : indiceVazio();
    const teste = cfg.tipo === 'teste';
    if (indice.rodadas.length && Boolean(indice.teste) !== teste) {
      return (res = { ok: false, texto: indice.teste ? 'O link de resultados tem rodadas de teste. Tire as rodadas de teste do link (em Relatórios) antes de publicar a operação oficial.' : 'O link de resultados já tem rodadas oficiais. Para publicar, o tipo de operação no Cadastro tem que ser "oficial".' });
    }
    if (indice.rodadas.some(p => p.t0 <= r.fim && p.t1 >= r.ini)) { publicado = { ...indice, gravou: publicado.gravou }; gravar('central-pub', publicado); return (res = { ok: false, texto: 'Esta rodada já estava publicada.' }); }
    // 2. a rodada, com número e selo encadeado na anterior
    const ult = indice.rodadas[indice.rodadas.length - 1];
    const n = ult ? ult.n + 1 : 1, agora = Date.now();
    const porFoto = r.calc.porFoto;
    const fotosRod = [...r.fotos].sort((a, b) => nomeDrone(chaveDrone(a)).localeCompare(nomeDrone(chaveDrone(b))) || tempo(a) - tempo(b)).map(f => {
      const u = porFoto.get(f.id);
      const situacao = f.descartada ? 'descartada pelo operador' : f.situacao !== 'contada' ? 'não foi contada' : !f.pose ? (f.semLugar || 'sem lugar na planta') : !u || !u.partes ? 'coberta por outra foto melhor' : 'usada';
      return { arq: f.d.arquivo, aeronave: nomeDrone(chaveDrone(f)), hora: tempo(f) !== null ? horaSeg(tempo(f)) : '', camera: lente(f.d), altura: f.pose ? Math.round(f.pose.h) : (f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) : 0),
        quadras: u ? [...u.setores].sort((a, b) => a - b) : [], cabecas: u ? Math.round(u.cabecas) : 0, situacao, selo: f.d.sha256 ? f.d.sha256.slice(0, 16) : '' };
    });
    const aeronaves = r.drones.map(d => {
      const todas = r.fotos.filter(f => chaveDrone(f) === d.chave);
      return { nome: d.nome, faixa: d.faixa || 'sem GPS', camera: lente((todas[0] || {}).d || {}), fotos: todas.length, usadas: todas.filter(f => (porFoto.get(f.id) || {}).partes > 0).length };
    });
    const rod = await paraPainel(n, (r.ini + r.fim) / 2, r.calc, ult ? ult.selo : '', {
      situacao: 'preliminar', teste, ini: isoBrasilia(r.ini), fim: isoBrasilia(r.fim), aeronaves, fotos: fotosRod,
      encaixe: { versao: planta.geo.versao, ...cfg.encaixe }, origem: 'Central de operação ' + VERSAO,
    });
    const arquivo = `rodadas/rodada-${String(n).padStart(2, '0')}-${rod.selo.slice(0, 8)}.json`;
    indice.rodadas.push({ n, hora: rod.hora, t0: r.ini, t1: r.fim, total: rod.total, situacao: rod.situacao, selo: rod.selo, selo_anterior: rod.selo_anterior, arquivo, publicada_em: agora });
    Object.assign(indice, { versao: 1, evento: cfg.evento, simulado: false, teste, gerado_em: isoBrasilia(agora), origem: 'Central de operação ' + VERSAO });
    if (teste) delete indice.proxima;
    else { const h = new Date(r.fim - 3 * 3600000).getUTCHours(); indice.proxima = isoBrasilia(r.fim + (h >= 22 || h < 1 ? 20 : 40) * 60000); }   // contrato: 40 min, e 20 min entre 22h e 1h
    // 3. grava a rodada e o índice num envio só
    res = await gravarArquivos([{ caminho: arquivo, texto: JSON.stringify(rod) }, { caminho: 'publicado.json', texto: JSON.stringify(indice) }], `Rodada ${n} publicada pela Central de operação`);
    if (res.ok) {
      publicado = { ...indice, gravou: true }; gravar('central-pub', publicado);
      res.texto = `Rodada ${n} publicada às ${hora(agora)}. O link de resultados mostra em cerca de um minuto.`;
      estadoLigacao(true, 'Ligada: este aparelho já publicou no link de resultados.');
    }
    return res;
  } catch (e) {
    return (res = { ok: false, texto: 'Não consegui publicar: ' + String(e && e.message || e) });
  } finally {
    publicando = false; organizar(); desenhar();
    if (res && res.texto) { $('pubAviso').hidden = false; $('pubAviso').className = 'aviso' + (res.ok ? ' bom' : ''); $('pubAviso').textContent = res.texto; }
  }
}
// Com a opção ligada no Cadastro: publica sozinho a rodada que ficou completa (todas as fotos contadas e nenhum ponto faltando).
async function publicarSozinho() {
  if (!cfg.sozinho || !ligada) return;
  for (const r of rodadas) if (r.calc && !r.pub && !r.pendentes && !r.faltam) await publicarRodada(r);
}
// Só para os testes: tira do link de resultados as rodadas publicadas. Na operação oficial o histórico não se apaga.
async function despublicar() {
  $('despubTxt').textContent = 'Conferindo o que está publicado';
  const atual = await lerJson('publicado.json');
  if (!atual.ok) { $('despubTxt').textContent = atual.texto; return; }
  const rods = atual.existe && Array.isArray(atual.json.rodadas) ? atual.json.rodadas : [];
  if (!rods.length) { publicado = { rodadas: [], gravou: publicado.gravou }; gravar('central-pub', publicado); organizar(); desenhar(); $('despubTxt').textContent = 'Não há rodadas publicadas.'; return; }
  if (!atual.json.teste) { $('despubTxt').textContent = 'As rodadas publicadas são da operação oficial. O histórico oficial não se apaga.'; return; }
  const r = await gravarArquivos([{ caminho: 'publicado.json', texto: JSON.stringify(indiceVazio()) }, ...rods.filter(x => /^rodadas\/[\w.-]+\.json$/.test(x.arquivo || '')).map(x => ({ caminho: x.arquivo, apagar: true }))], 'Rodadas de teste tiradas do link de resultados');
  if (r.ok) { publicado = { rodadas: [], gravou: true }; gravar('central-pub', publicado); organizar(); desenhar(); }
  $('despubTxt').textContent = r.ok ? `${plural(rods.length, 'rodada de teste tirada', 'rodadas de teste tiradas')} do link às ${hora(Date.now())}. O link volta a mostrar a demonstração em cerca de um minuto.` : r.texto;
}

// ---------- telas: relatórios
function dadosDoLote(l) {
  const fs = fotos.filter(f => f.lote === l.id);
  const drones = [...new Set(fs.map(f => nomeDrone(chaveDrone(f))))];
  const tempos = fs.map(f => f.d.quando).filter(t => t !== null).sort((a, b) => a - b);
  const contadas = fs.filter(f => f.situacao === 'contada');
  const origem = l.origem === 'pasta' ? 'pasta ' + (l.pasta || 'escolhida') : l.origem === 'arrastadas' ? 'fotos arrastadas' : l.origem === 'ponto' ? 'foto escolhida para um ponto' : 'fotos escolhidas';
  const situacao = !fs.length ? 'nenhuma foto nova' : contadas.length === fs.length ? 'contagem concluída' + (l.fim ? ' às ' + hora(l.fim) : '') : `${contadas.length} de ${fs.length} contadas`;
  const periodo = !tempos.length ? 'sem horário gravado' : dia(tempos[0]) + ', ' + hora(tempos[0]) + (tempos.length > 1 && tempos.at(-1) !== tempos[0] ? ' a ' + hora(tempos.at(-1)) : '');
  const extras = [l.repetidas ? plural(l.repetidas, 'repetida', 'repetidas') : '', l.reabertas ? plural(l.reabertas, 'reaberta', 'reabertas') : '', l.semDados ? plural(l.semDados, 'sem dados', 'sem dados') : '', l.ignoradas ? plural(l.ignoradas, 'arquivo ignorado', 'arquivos ignorados') : ''].filter(Boolean).join(', ');
  return { drones: drones.join(', ') || '—', periodo, contadas: contadas.length, total: fs.length, pessoas: contadas.reduce((s, f) => s + f.pessoas, 0), origem, situacao, extras };
}
function tabelaCartoes(classe) {
  return `<table class="${classe}"><tr><th>Cartão</th><th>Baixado em</th><th>De onde veio</th><th class="n">Fotos novas</th><th>Aeronave</th><th>Fotos tiradas em</th><th class="n">Tamanho</th><th>Situação</th></tr>` +
    lotes.map(l => { const x = dadosDoLote(l); return `<tr><td>${l.id}</td><td>${dia(l.quando)}, ${hora(l.quando)}</td><td>${esc(x.origem)}</td><td class="n">${int(l.novas)}${x.extras ? `<br><span class="nota">${esc(x.extras)}</span>` : ''}</td><td>${esc(x.drones)}</td><td>${esc(x.periodo)}</td><td class="n">${mb(l.bytes)}</td><td>${esc(x.situacao)}</td></tr>`; }).join('') + '</table>';
}
function desenharCartoes() {
  $('cartoes').innerHTML = lotes.length ? tabelaCartoes('tab-rel') : '<p class="vazio">Nenhum cartão baixado ainda.</p>';
}

function montarRelatorio() {
  organizar();
  const agora = Date.now();
  const tempos = fotos.map(f => f.d.quando).filter(t => t !== null).sort((a, b) => a - b);
  const contadas = fotos.filter(f => f.situacao === 'contada' && !f.descartada);
  const usadas = new Map();
  for (const f of fotos) if (!f.descartada) { const n = nomeDrone(chaveDrone(f)); usadas.set(n, (usadas.get(n) || 0) + 1); }
  const selo = f => f.d.sha256 ? f.d.sha256.slice(0, 12) : '—';
  const comHora = rodadas.filter(r => r.ini !== null);
  $('relatorio').innerHTML = `
    <div class="r-marca">${esc(cfg.empresa || 'MKAS Drone')}</div>
    <h2>Relatório geral da operação</h2>
    <div class="r-sub">${esc(cfg.evento)}${cfg.contratante ? ' · Contratante: ' + esc(cfg.contratante) : ''} · ${cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste'}</div>
    <div class="r-sub">Emitido em ${dia(agora)}, às ${hora(agora)}, pela Central de operação ${VERSAO}.</div>
    <div class="r-nota">O público de cada rodada é calculado na planta do evento pelo método de Jacobs: cada foto entra no seu lugar pelo GPS, cada pedaço de quadrante usa uma foto só e o que não foi fotografado fica como "sem medição". O encaixe pelo GPS${planta ? ' (' + esc(planta.geo.versao) + ')' : ''} ainda é aproximado e será conferido no voo de teste.${cfg.tipo === 'teste' ? ' <b>Operação de teste:</b> não é a estimativa oficial de público do evento.' : ''}</div>
    <h3>Resumo</h3>
    <div class="r-resumo">
      <div><b>${int(comHora.length)}</b>rodadas com horário</div>
      <div><b>${int(comHora.filter(r => r.pub).length)}</b>rodadas publicadas</div>
      <div><b>${int(lotes.length)}</b>cartões baixados</div>
      <div><b>${int(fotos.length)}</b>fotos importadas</div>
      <div><b>${int(contadas.length)}</b>fotos contadas</div>
      <div><b>${int(fotos.filter(f => f.descartada).length)}</b>fotos descartadas</div>
      <div><b>${tempos.length ? hora(tempos[0]) + ' a ' + hora(tempos.at(-1)) : '—'}</b>${tempos.length ? 'período das fotos, ' + dia(tempos[0]) + (dia(tempos.at(-1)) !== dia(tempos[0]) ? ' a ' + dia(tempos.at(-1)) : '') : 'sem horário gravado'}</div>
    </div>
    <h3>Equipe técnica</h3>
    <table><tr><th>Função</th><th>Nome</th><th>Registro ou observação</th></tr>${cfg.equipe.map(p => `<tr><td>${esc(p.funcao)}</td><td>${esc(p.nome) || 'a cadastrar'}</td><td>${esc(p.obs)}</td></tr>`).join('')}</table>
    <h3>Aeronaves</h3>
    <table><tr><th>Aeronave</th><th>Modelo</th><th>Número de série</th><th>Função</th><th class="n">Fotos usadas</th></tr>${cfg.aeronaves.map(a => `<tr><td>${esc(a.apelido)}</td><td>${esc(a.modelo)}</td><td class="mono">${esc(a.serie) || 'a cadastrar'}</td><td>${esc(a.funcao)}</td><td class="n">${int(usadas.get(a.apelido) || 0)}</td></tr>`).join('')}
    ${[...usadas].filter(([n]) => !cfg.aeronaves.some(a => a.apelido === n)).map(([n, q]) => `<tr><td colspan="4">${esc(n)} (fora do cadastro)</td><td class="n">${int(q)}</td></tr>`).join('')}</table>
    <h3>Público por rodada</h3>
    ${comHora.length ? `<table><tr><th>Rodada</th><th class="n">Público na planta</th><th class="n">Mínimo</th><th class="n">Máximo</th><th class="n">Área medida</th><th class="n">Quadrantes com 4+ por m²</th><th>Publicação</th></tr>${comHora.map(r => {
      const t = r.calc ? r.calc.resumo.total : null;
      return `<tr><td>${esc(r.titulo)}</td><td class="n">${t ? cem(t.central) : '—'}</td><td class="n">${t ? cem(t.minimo) : '—'}</td><td class="n">${t ? cem(t.maximo) : '—'}</td><td class="n">${t ? pct(t.cobertura) : '—'}</td><td class="n">${t ? int(t.criticos) : '—'}</td><td>${r.pub ? `rodada ${r.pub.n}, selo ${esc(r.pub.selo.slice(0, 12))}` : t ? 'não publicada' : 'sem fotos na planta'}</td></tr>`;
    }).join('')}</table>` : '<p>Nenhuma rodada com horário.</p>'}
    <h3>Conferência da rota</h3>
    ${rodadas.length ? `<table><tr><th>Rodada</th><th>Aeronave</th><th class="n">Pontos com foto</th><th>Pontos sem foto</th><th class="n">Pessoas nas fotos (soma simples)</th></tr>${rodadas.map(r => r.drones.map((d, i) => {
      const tem = d.vagas.filter(Boolean).length, falt = d.vagas.map((v, k) => v ? null : k + 1).filter(Boolean);
      const pes = d.lista.filter(f => f.situacao === 'contada').reduce((s, f) => s + f.pessoas, 0);
      return `<tr><td>${i ? '' : esc(r.titulo)}</td><td>${esc(d.nome)}</td><td class="n">${tem} de ${cfg.pontos}</td><td>${falt.length ? falt.join(', ') : 'nenhum'}</td><td class="n">${int(pes)}</td></tr>`;
    }).join('')).join('')}</table>` : '<p>Nenhuma rodada registrada.</p>'}
    <h3>Cartões baixados</h3>
    ${lotes.length ? tabelaCartoes('') : '<p>Nenhum cartão baixado.</p>'}
    <h3>Fotos</h3>
    ${fotos.length ? `<table><tr><th>Rodada</th><th class="n">Ponto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th>Lugar na planta</th><th class="n">Pessoas</th><th>Observações</th><th>Selo</th></tr>${rodadas.map(r => [...r.fotos].sort((a, b) => nomeDrone(chaveDrone(a)).localeCompare(nomeDrone(chaveDrone(b))) || (a.ponto ?? 99) - (b.ponto ?? 99)).map(f =>
      `<tr><td>${r.ini === null ? 'sem horário' : hora(r.ini)}</td><td class="n">${f.descartada ? '—' : f.ponto !== null ? f.ponto + 1 : 'a mais'}</td><td>${esc(f.d.arquivo)}</td><td>${esc(nomeDrone(chaveDrone(f)))}</td><td>${f.d.quando !== null ? hora(f.d.quando) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td>${f.pose ? esc(textoLugar(f).split(' · ').slice(0, 2).join(', ')) : 'fora da planta'}</td><td class="n">${f.situacao === 'contada' ? int(f.pessoas) : '—'}</td><td>${esc([f.descartada ? 'descartada' : '', f.situacao === 'erro' ? 'não contou' : '', f.situacao !== 'contada' && f.situacao !== 'erro' && !f.descartada ? 'sem contar' : '', ...f.d.avisos].filter(Boolean).join('; '))}</td><td class="mono">${selo(f)}</td></tr>`).join('')).join('')}</table>` : '<p>Nenhuma foto importada.</p>'}
    <div class="r-assina"><div>Coordenador geral da operação</div><div>Analista de processamento</div><div>Analista de processamento</div></div>`;
}
function abrirRelatorio(abrir) {
  if (abrir) montarRelatorio();
  $('relLista').hidden = abrir; $('relVisao').hidden = !abrir;
  if (abrir) scrollTo({ top: 0 });
}

// ---------- abas
function irPara(aba) {
  if (!['operacao', 'cadastro', 'relatorios'].includes(aba)) aba = 'operacao';
  for (const b of document.querySelectorAll('[data-aba]')) b.setAttribute('aria-selected', b.dataset.aba === aba);
  for (const a of ['operacao', 'cadastro', 'relatorios']) $('aba-' + a).hidden = a !== aba;
  if (aba === 'relatorios') { abrirRelatorio(false); desenharCartoes(); }
  if (location.hash.slice(1) !== aba) history.replaceState(null, '', '#' + aba);
}

// ---------- comandos
$('btImportar').onclick = () => $('entArquivos').click();
$('btPasta').onclick = () => $('entPasta').click();
$('entArquivos').onchange = e => { importar(e.target.files, 'arquivos'); e.target.value = ''; };
$('entPasta').onchange = e => { importar(e.target.files, 'pasta'); e.target.value = ''; };
$('entFalta').onchange = e => { if (faltaAlvo) importar(e.target.files, 'ponto', faltaAlvo); faltaAlvo = null; e.target.value = ''; };

const solte = $('solte');
for (const ev of ['dragenter', 'dragover']) solte.addEventListener(ev, e => { e.preventDefault(); solte.classList.add('sobre'); });
for (const ev of ['dragleave', 'drop']) solte.addEventListener(ev, e => { e.preventDefault(); solte.classList.remove('sobre'); });
solte.addEventListener('drop', e => importar(e.dataTransfer.files, 'arrastadas'));
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

document.addEventListener('click', e => {
  const aba = e.target.closest('[data-aba]');
  if (aba) { irPara(aba.dataset.aba); return; }
  const pub = e.target.closest('[data-publicar]');
  if (pub) { publicarRodada(rodadas[+pub.dataset.publicar]); return; }
  const cad = e.target.closest('[data-cadastrar]');
  if (cad) {
    const [serie, apelidoAlvo] = cad.dataset.cadastrar.split('|');
    const a = cfg.aeronaves.find(a => a.apelido === apelidoAlvo && !a.serie.trim());
    if (a) { a.serie = serie; desenharCadastro(); mudouCadastro(); }
    return;
  }
  const falta = e.target.closest('[data-falta]');
  if (falta) {
    const [ri, chave, k] = falta.dataset.falta.split('|');
    faltaAlvo = { quando: rodadas[+ri].ini, chave, ponto: +k };
    $('entFalta').click();
    return;
  }
  const abrir = e.target.closest('[data-abrir]');
  if (abrir) {
    const antes = selecionada;
    selecionada = fotos.find(f => f.id === +abrir.dataset.abrir) || null;
    if (antes && antes !== selecionada && !semBanco) antes.red = null;       // o mapa da foto anterior sai da memória; continua no banco
    if (selecionada && selecionada.situacao === 'espera') { selecionada.situacao = 'fila'; processarFila(); }
    desenhar(); desenharDetalhe();
    if (matchMedia('(max-width: 979px)').matches) $('tDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
$('btCalor').onclick = () => { calor = !calor; $('btCalor').textContent = 'Mapa de calor: ' + (calor ? 'ligado' : 'desligado'); $('btCalor').setAttribute('aria-pressed', calor); desenharDetalhe(); };
$('btGrade').onclick = () => { grade = !grade; $('btGrade').textContent = 'Planta sobre a foto: ' + (grade ? 'ligada' : 'desligada'); $('btGrade').setAttribute('aria-pressed', grade); desenharDetalhe(); };
$('btDescartar').onclick = () => {
  if (!selecionada) return;
  selecionada.descartada = !selecionada.descartada;
  if (!selecionada.descartada && selecionada.arq && (selecionada.pessoas === null || selecionada.semMapa)) { selecionada.situacao = 'fila'; processarFila(); }
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
};

// cadastro: salva enquanto a pessoa digita
$('aba-cadastro').addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'cadEmpresa') cfg.empresa = t.value;
  else if (t.id === 'cadEvento') cfg.evento = t.value;
  else if (t.id === 'cadContratante') cfg.contratante = t.value;
  else if (t.dataset.eq) { const [i, campo] = t.dataset.eq.split('|'); cfg.equipe[+i][campo] = t.value; }
  else if (t.dataset.ae) { const [i, campo] = t.dataset.ae.split('|'); cfg.aeronaves[+i][campo] = t.value; }
  else return;
  mudouCadastro();
});
$('nPontos').onchange = e => { const n = Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 18)); e.target.value = n; cfg.pontos = n; mudouCadastro(); };
$('cadTipo').onchange = e => { cfg.tipo = e.target.value === 'oficial' ? 'oficial' : 'teste'; mudouCadastro(); };
$('cadSozinho').onchange = e => { cfg.sozinho = e.target.checked; mudouCadastro(); };
$('cadAlturaRota').onchange = e => { cfg.altura_rota = numero(e.target.value, [30, 120], 70); e.target.value = cfg.altura_rota; mudouCadastro(); };
for (const k of Object.keys(LIMITES)) $('enc-' + k).onchange = e => { cfg.encaixe[k] = numero(e.target.value, LIMITES[k], PADRAO.encaixe[k]); e.target.value = String(cfg.encaixe[k]).replace('.', ','); mudouCadastro(true); };
$('btSalvarCad').onclick = () => marcarSalvo(salvarCfg());
$('btCopiarRota').onclick = async () => {
  const txt = [...$('rotaTab').rows].map(tr => [...tr.cells].map(c => c.textContent).join('\t')).join('\n');
  try { await navigator.clipboard.writeText(txt); $('rotaCopiada').textContent = 'Tabela copiada.'; } catch { $('rotaCopiada').textContent = 'Não consegui copiar: selecione a tabela e copie à mão.'; }
};
$('btLigar').onclick = async () => {
  const c = $('ligaChave').value.trim();
  if (c) { guardarChave(c); $('ligaChave').value = ''; }
  $('ligaDet').textContent = '';
  await conferirLigacao();
};
$('btPublicar').onclick = publicarCadastro;
$('btDesligar').onclick = () => { guardarChave(''); $('ligaDet').textContent = 'A chave foi tirada deste aparelho.'; conferirLigacao(); };

// relatórios
$('btRelGeral').onclick = () => abrirRelatorio(true);
$('btRelVoltar').onclick = () => abrirRelatorio(false);
$('btRelImprimir').onclick = () => print();
addEventListener('beforeprint', () => { irPara('relatorios'); abrirRelatorio(true); });
let zerarArmado = 0, despubArmado = 0;
$('btZerar').onclick = () => {
  if (Date.now() - zerarArmado > 8000) { zerarArmado = Date.now(); $('btZerar').textContent = 'Confirmar: apagar tudo'; $('zerarTxt').textContent = 'Toque de novo para confirmar.'; return; }
  zerarArmado = 0; motor.parar(); fotos.length = 0; lotes.length = 0; seq = 0; nLote = 0; selecionada = null; limpaRed();
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharCadastroAchadas(); carga(null);
  $('btZerar').textContent = 'Apagar os testes deste aparelho'; $('zerarTxt').textContent = 'Apagado.';
  $('fotosSub').textContent = 'Toque numa foto para ver os dados dela.';
};
$('btDespublicar').onclick = async () => {
  if (Date.now() - despubArmado > 8000) { despubArmado = Date.now(); $('btDespublicar').textContent = 'Confirmar: tirar do link'; $('despubTxt').textContent = 'Toque de novo para confirmar.'; return; }
  despubArmado = 0; $('btDespublicar').textContent = 'Tirar as rodadas de teste do link de resultados'; $('btDespublicar').disabled = true;
  await despublicar();
  $('btDespublicar').disabled = !ligada;
};

// ---------- partida
addEventListener('hashchange', () => irPara(location.hash.slice(1)));
if (CELULAR) { $('avisoLento').hidden = false; $('avisoLento').textContent = 'No celular a leitura dos dados da foto é na hora, mas a contagem é pesada e pode não terminar. Para contar, abra no computador.'; }
window.central = { fotos, lotes, cfg, get rodadas() { return rodadas; }, get planta() { return planta; }, get publicado() { return publicado; }, motor };
organizar(); desenhar(); desenharCadastro(); irPara(location.hash.slice(1)); conferirLigacao();
if (fotos.length) $('fotosSub').textContent = `${plural(fotos.length, 'foto guardada', 'fotos guardadas')} do histórico deste aparelho. Toque numa foto para ver os dados dela.`;
carregarPlanta(import.meta.url).then(p => { planta = p; return refazerEncaixe(); }).catch(e => {
  $('avisoPlanta').hidden = false;
  $('avisoPlanta').textContent = 'A planta do evento não carregou (' + String(e && e.message || e) + '). As fotos são contadas, mas o público por quadra só sai com a planta. Recarregue a página com internet.';
});
// Para diagnóstico: ?nucleos=1 força um núcleo só; ?semgpu=1 não usa a placa de vídeo.
const par = new URLSearchParams(location.search);
const opcoesMotor = { nucleos: parseInt(par.get('nucleos'), 10) || 0, semGpu: par.has('semgpu') };
motor.opcoes = opcoesMotor;
prepararInstalacao().then(vaiRecarregar => {
  if (vaiRecarregar) return;
  if (!CELULAR) { motor.ligar(opcoesMotor).catch(() => {}); return; }
  // no celular o motor (86 MB) só é baixado se a pessoa tocar numa foto para contar
  $('motorTxt').textContent = 'Leitura dos dados da foto pronta. O motor de contagem, de 86 MB, só é baixado se você tocar numa foto para contar.';
  $('motorBarra').hidden = true; $('estado').className = 'estado ok'; $('estadoTxt').textContent = 'Leitura de dados pronta';
});
