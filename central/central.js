// Central de operação (link do operador).
// Carrega o cartão do drone, lê os dados de dentro das fotos, conta as pessoas, encaixa cada foto na planta pelo GPS,
// calcula o público pelo método de Jacobs, organiza os 18 setores pelos dois pilotos e publica a rodada no link de resultados.
import { lerFoto, distanciaKm } from './fotos.js';
import { Motor } from './motor.js';
import { temChave, guardarChave, testar, gravarJson, lerJson, gravarArquivos } from './publicar.js';
import { carregarPlanta, poseDaFoto, reduzir, projetar, tracosNaFoto, rotaPorSetor, setorDoLado, ondeFica, ladrilhosDaArea, DIAG_35MM } from './planta.js';
import { CONFIG, calcular, subtotal, paraPainel, isoBrasilia, autoNoSetor } from './rodada.js';

const VERSAO = '0.6.1';
let MOTOR_V = 0;                             // versão do motor de contagem em uso (vem de motor.json, quando o motor liga)
const NUCLEO_MOTOR = 512;                    // lado de um ladrilho da contagem, em pontos na escala padrão
const GSD_PADRAO = 0.018;                    // escala em que o motor conta: 1,8 cm de chão por ponto (uma pessoa com cerca de 28 pontos de largura)
const GSD_RAPIDA = 0.027;                    // contagem rápida: 2,7 cm por ponto (uma vez e meia menos detalhe, pouco menos da metade do tempo)
const gsdPadrao = () => (cfg.rapida ? GSD_RAPIDA : GSD_PADRAO);
const MARCAS_MAX = 1500;                     // acima disso as marcações não são desenhadas uma a uma
const SOBRA_LADRILHO = 4;                    // metros além da folga do encaixe, ao escolher os ladrilhos que tocam a área de público
const SEM_ATALHO = new URLSearchParams(location.search).has('fotointeira');     // para diagnóstico: conta sempre a foto inteira
// Ponto de referência perto do MASP: só serve para avisar foto tirada longe da avenida.
const PAULISTA = { lat: -23.5614, lon: -46.6559 };
const INTERVALO_RODADA = 6 * 60000;          // mais de 6 minutos sem foto: começou outra rodada
const ATRASO_OUTRO_PILOTO = 15 * 60000;      // ...a não ser que seja o outro drone entrando na mesma rodada
const CELULAR = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const int = n => Math.round(n).toLocaleString('pt-BR');
const cem = n => n >= 10000 ? (Math.round(n / 100) * 100).toLocaleString('pt-BR') : n >= 1000 ? (Math.round(n / 10) * 10).toLocaleString('pt-BR') : int(n);   // mesmo arredondamento do link de resultados
const pct = x => (x >= 0.9995 ? '100' : (100 * x).toFixed(x < 0.995 ? 1 : 0).replace('.', ',')) + '%';
const dec = (x, casas = 1) => x.toFixed(casas).replace('.', ',');
const doisDig = n => String(n).padStart(2, '0');
const fuso = { timeZone: 'America/Sao_Paulo' };
const hora = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', ...fuso }).replace(':', 'h');
const horaSeg = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', ...fuso });
const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...fuso });
const mb = b => (b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: b < 10485760 ? 1 : 0 }) + ' MB';
const plural = (n, um, varios) => `${int(n)} ${n === 1 ? um : varios}`;

// ---------- os dois lados da avenida: um piloto e um drone em cada, com os setores de cada um (planta oficial)
const LADOS = [
  { id: 'MASP', nome: 'Lado MASP', curto: 'MASP', drone: 'Drone 01', eq: 1, classe: 'l-masp', setores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { id: 'Al. Santos', nome: 'Lado Alameda Santos', curto: 'Alameda Santos', drone: 'Drone 02', eq: 2, classe: 'l-santos', setores: [11, 12, 13, 14, 15, 16, 17, 18] },
];
const N_SETORES = 18;
const ladoDe = id => LADOS.find(l => l.id === id);
const ladoDoSetor = id => (id <= 10 ? LADOS[0] : LADOS[1]);
const nomeSetor = id => (id <= 10 ? 'MASP ' + doisDig(id) : 'Alameda Santos ' + doisDig(id - 10));

// ---------- o que fica guardado neste aparelho (ajustes, cadastro e histórico; nunca as fotos)
const PADRAO = {
  empresa: 'MKAS Drone', evento: 'Réveillon na Paulista 2026-2027 · Av. Paulista, São Paulo', contratante: '',
  tipo: 'teste',                 // 'teste' ou 'oficial': vai junto com cada rodada publicada
  sozinho: false,                // publicar sozinho quando a rodada estiver completa
  altura_rota: 120,              // altura de voo usada na tabela de pontos
  tempo_rodada: 5,               // minutos: tempo máximo combinado para contar as 18 fotos de uma rodada
  rapida: false,                 // contagem rápida: menos detalhe, para a rodada caber no tempo
  encaixe: { decolagem: 0, ao_longo: 0, atraves: 0, giro: 0, folga: 5 },
  equipe: [
    { funcao: 'Coordenador geral da operação', nome: '', obs: '' },
    { funcao: 'Piloto de RPA · Drone 01 · lado MASP', nome: 'Miqueias', obs: '' },
    { funcao: 'Piloto de RPA · Drone 02 · lado Alameda Santos', nome: 'Igor', obs: '' },
    { funcao: 'Observador de voo', nome: '', obs: '' }, { funcao: 'Observador de voo', nome: '', obs: '' },
    { funcao: 'Analista de processamento', nome: '', obs: '' }, { funcao: 'Analista de processamento', nome: '', obs: '' },
  ],
  aeronaves: [
    { apelido: 'Drone 01', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'principal, lado MASP' },
    { apelido: 'Drone 02', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'principal, lado Alameda Santos' },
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
  n.tipo = c.tipo === 'oficial' ? 'oficial' : 'teste';
  n.sozinho = c.sozinho === true;
  n.altura_rota = c.v >= 5 ? numero(c.altura_rota, [30, 150], 120) : 120;        // até a versão 0.4 o padrão era 70 m, para outra rota
  for (const k of Object.keys(LIMITES)) n.encaixe[k] = numero((c.encaixe || {})[k], LIMITES[k], PADRAO.encaixe[k]);
  n.equipe.forEach((p, i) => { const v = (c.equipe || [])[i] || {}; p.nome = String(v.nome || p.nome || ''); p.obs = String(v.obs || ''); });   // piloto sem nome gravado fica com o da escala
  n.aeronaves.forEach((a, i) => { const v = (c.aeronaves || [])[i] || {}; if (typeof v.modelo === 'string') a.modelo = v.modelo; a.serie = String(v.serie || ''); });
  n.tempo_rodada = numero(c.tempo_rodada, [1, 60], 5);
  n.rapida = c.rapida === true;
  n.v = 5;
  return n;
}
const cfg = arrumarCfg(ler('central-cfg'));
const salvarCfg = () => gravar('central-cfg', cfg);
const nomePiloto = lado => (cfg.equipe[ladoDe(lado).eq].nome || '').trim();           // como está no cadastro (vazio, se ainda não tem)
const piloto = lado => nomePiloto(lado) || 'piloto a cadastrar';                         // para mostrar na tela e nos relatórios

const guardado = ler('central-hist');
const lotes = Array.isArray(guardado.lotes) ? guardado.lotes : [];
const fotos = (Array.isArray(guardado.fotos) ? guardado.fotos : []).map(r => ({
  ...r, arq: null, mini: '', red: null, pose: null, semLugar: '', andamento: 0, setor: null, lado: null, extra: false, setorManual: r.setorManual || null,
  manual: r.manual && typeof r.manual.valor === 'number' ? r.manual : null, correcoes: Array.isArray(r.correcoes) ? r.correcoes : [],
  motorV: r.motorV || (typeof r.pessoas === 'number' ? 1 : 0), escala: r.escala || null,
  situacao: typeof r.pessoas === 'number' ? 'contada' : 'sem-arquivo',
}));
let seq = guardado.seq || 0, nLote = guardado.nLote || 0;
function salvarHist() {
  const ok = gravar('central-hist', {
    seq, nLote, lotes,
    fotos: fotos.map(f => ({
      id: f.id, d: { ...f.d, dji: undefined }, pessoas: typeof f.pessoas === 'number' ? f.pessoas : null, ms: f.ms || 0, modo: f.modo || '',
      lote: f.lote || 0, setorManual: f.setorManual || null, quandoManual: f.quandoManual, descartada: Boolean(f.descartada),
      proj: f.proj || null, assin: f.assin || '',
      manual: f.manual || null, correcoes: f.correcoes || [], motorV: f.motorV || 0, escala: f.escala || null, marcas: f.marcas || 0, ladr: f.ladr || null,     // a correção manual e o histórico dela ficam com a foto
    })),
  });
  $('avisoCheio').hidden = ok;
  return ok;
}
// O que este aparelho sabe que já está no link de resultados (a fonte de verdade é o repositório).
let publicado = ler('central-pub');
if (!Array.isArray(publicado.rodadas)) publicado = { rodadas: [] };

let selecionada = null, calor = true, grade = true, marcas = true, corrAberta = false, ocupado = false, faltaAlvo = null, rodadas = [], corrida = null, planta = null, ligada = false, publicando = false;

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
    if (e.nucleos === 1 && (navigator.hardwareConcurrency || 1) > 2 && !CELULAR) {
      $('avisoLento').hidden = false;
      $('avisoLento').textContent = 'Este navegador liberou só 1 núcleo do processador, e a contagem fica bem lenta. Abra este mesmo link no Chrome ou no Edge do computador para contar mais rápido.';
    }
  }
  if (e.fase === 'pronto') {
    if (e.v && e.v !== MOTOR_V) { MOTOR_V = e.v; setTimeout(() => { desenhar(); desenharDetalhe(); }, 0); }
    nota = textoVelocidade(e);
    // sem placa de vídeo, a frase diz o motivo: é o que explica um computador bom contando devagar
    if (e.modo === 'wasm' && Array.isArray(e.avisos) && e.avisos.length && !CELULAR) nota += ' ' + e.avisos.join('. ') + '.';
  }
  $('motorTxt').textContent = e.texto + nota;
  $('motorBarra').hidden = e.fase !== 'baixando';
  if (e.fase === 'baixando') $('motorBarra').firstElementChild.style.width = (100 * e.baixado / e.total).toFixed(1) + '%';
  $('estado').className = 'estado' + (e.fase === 'pronto' ? ' ok' : e.fase === 'erro' ? ' falha' : '');
  $('estadoTxt').textContent = e.fase === 'pronto' ? 'Motor pronto' : e.fase === 'erro' ? 'Motor com problema' : 'Ligando o motor';
});

// Quanto tempo este computador leva para contar: sai da velocidade medida quando o motor liga (um ladrilho de 640 pontos)
// e de quantos ladrilhos uma foto de 20 megapixels leva. Com a planta carregada, a conta é a de uma foto no meio de cada
// setor, contando só os ladrilhos que tocam a área de público, como na operação.
const memoLadrilhos = new Map();
function ladrilhosPorFoto(altura, padrao) {
  const chave = [altura, padrao, cfg.encaixe.folga, Boolean(planta), SEM_ATALHO].join('|');
  if (memoLadrilhos.has(chave)) return memoLadrilhos.get(chave);
  const W = 5280, H = 3956, gsd = altura * DIAG_35MM * 0.8 / (24 * W);
  let fator = Math.max(1, Math.min(3.3, padrao / gsd));
  if (Math.abs(fator - 1) < 0.04) fator = 1;
  let media = Math.ceil(W / fator / NUCLEO_MOTOR) * Math.ceil(H / fator / NUCLEO_MOTOR);
  if (planta && !SEM_ATALHO) {
    let soma = 0;
    for (const st of planta.setores) {
      const sm = (st.s_ini + st.s_fim) / 2, [lat, lon] = planta.plantaParaGps(sm, st.lado === 'MASP' ? 12.5 : -12.5);
      const pose = poseDaFoto(planta, { latitude: lat, longitude: lon, altura_rel_m: altura, focal_35mm: 24, largura: W, altura: H, camera_inclinacao: -90, camera_direcao: (planta.azimuteEm(planta.dDeS(sm)) + 270) % 360 }, {});
      soma += ladrilhosDaArea(planta, pose, W, H, fator, NUCLEO_MOTOR, cfg.encaixe.folga + SOBRA_LADRILHO).total;
    }
    media = soma / planta.setores.length;
  }
  memoLadrilhos.set(chave, media);
  return media;
}
function tempoDeContagem(e, altura, padrao) {
  if (!e || !e.msLadrilho) return null;
  const porFoto = ladrilhosPorFoto(altura, padrao) * e.msLadrilho / 1000;
  return { porFoto, rodada: porFoto * N_SETORES / 60 };
}
const tempoTxt = seg => (seg < 90 ? `${Math.max(1, Math.round(seg))} s` : `${dec(seg / 60)} min`);
const minTxt = m => (m < 10 ? dec(m) : String(Math.round(m)));
function textoVelocidade(e) {
  const h = cfg.altura_rota, agora = tempoDeContagem(e, h, gsdPadrao());
  if (!agora) return '';
  const cabe = agora.rodada <= cfg.tempo_rodada, outra = tempoDeContagem(e, h, cfg.rapida ? GSD_PADRAO : GSD_RAPIDA);
  const a60 = h !== 60 ? tempoDeContagem(e, 60, gsdPadrao()) : null;
  const ganha = outra.rodada < 0.95 * agora.rodada;             // a contagem rápida só ajuda em foto com mais detalhe que 2,7 cm por ponto (voo abaixo de uns 100 m)
  let aviso = '';
  if (!cabe) {
    aviso = `Neste computador, contar as 18 fotos de uma rodada leva cerca de ${minTxt(agora.rodada)} minutos (${tempoTxt(agora.porFoto)} por foto de 20 megapixels, voando a ${int(h)} m${cfg.rapida ? ', já na contagem rápida' : ''}). O combinado é no máximo ${int(cfg.tempo_rodada)} minutos por rodada. `
      + (!cfg.rapida && ganha && outra.rodada <= cfg.tempo_rodada ? `Com a contagem rápida ligada (aba Cadastro) a rodada leva cerca de ${minTxt(outra.rodada)} minutos.`
        : e.modo === 'wasm' ? 'Este navegador não liberou a placa de vídeo: use o Chrome ou o Edge atualizados, num computador com placa de vídeo.'
          : !cfg.rapida && ganha ? `Mesmo com a contagem rápida seriam cerca de ${minTxt(outra.rodada)} minutos.` : 'Este computador não dá conta da rodada no tempo combinado.');
  }
  $('avisoTempo').hidden = cabe; $('avisoTempo').textContent = aviso;
  return `. Velocidade medida neste computador${cfg.rapida ? ', na contagem rápida' : ''}: cerca de ${tempoTxt(agora.porFoto)} por foto e ${minTxt(agora.rodada)} min para as 18 fotos de uma rodada, voando a ${int(h)} m`
    + (cabe ? ` (cabe nos ${int(cfg.tempo_rodada)} minutos)` : '') + (a60 ? `; voando a 60 m, ${tempoTxt(a60.porFoto)} por foto e ${minTxt(a60.rodada)} min por rodada` : '') + '.'
    + (cfg.rapida ? ` Na contagem completa: ${minTxt(outra.rodada)} min por rodada.` : cabe || !ganha ? '' : ` Na contagem rápida: ${minTxt(outra.rodada)} min por rodada.`);
}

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
const assinatura = () => { const e = cfg.encaixe; return ['p2', planta ? planta.geo.versao : '', e.decolagem, e.ao_longo, e.atraves, e.giro, e.folga].join('|'); };   // p2: projeção com a conta de geometria (int)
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
  if (f.ladr && f.escala) {                    // só parte da foto foi contada: o encaixe de agora ainda cai dentro do que foi contado?
    const L = ladrilhosDaArea(planta, p, f.d.largura, f.d.altura, f.escala.fator, NUCLEO_MOTOR, cfg.encaixe.folga);
    const cabe = L.nx === f.ladr.nx && L.ny === f.ladr.ny && L.usar.every((v, i) => !v || f.ladr.usar[i] === '1');
    if (!cabe) { f.proj = null; f.semMapa = true; return; }
  }
  f.proj = projetar(planta, p, red, cfg.encaixe.folga); f.assin = assinatura(); f.semMapa = false;
}
async function refazerEncaixe() {              // a planta chegou, ou um ajuste mudou: refaz a posição de todas as fotos (sem contar de novo)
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
  return (o.setor ? nomeSetor(o.setor) : ladoDe(o.lado).nome) + ` · ${int(Math.max(0, f.pose.s))} m do começo do público · ${int(Math.abs(f.pose.t))} m do eixo`;
}

// ---------- escala da foto e contagem de cada foto
// O motor conta com a pessoa num tamanho padrão. A escala vem da altura e da lente gravadas na foto; sem elas, da altura do Cadastro.
function escalaDaFoto(f) {
  const d = f.d, lado = Math.max(d.largura || 0, d.altura || 0);
  if (!lado) return { fator: 1, gsd: 0, h: 0, origem: 'sem dados' };
  const daFoto = d.altura_rel_m !== null && d.altura_rel_m !== undefined && d.altura_rel_m + cfg.encaixe.decolagem > 5;
  const h = daFoto ? d.altura_rel_m + cfg.encaixe.decolagem : cfg.altura_rota;
  const gsd = h * DIAG_35MM * 0.8 / ((d.focal_35mm || 24) * lado);
  // fator: por quanto a foto é reduzida antes de contar. Foto com mais detalhe que o padrão (voo baixo, lente fechada) é reduzida.
  // Foto com menos detalhe (voo alto, cópia reduzida) é contada como está: ampliar triplicaria o tempo de contagem. Ela sai com aviso.
  const alvo = gsdPadrao() / gsd;
  let fator = Math.max(1, Math.min(3.3, alvo));
  if (Math.abs(fator - 1) < 0.04) fator = 1;
  return { fator, alvo, gsd, h, origem: daFoto ? 'foto' : 'cadastro', rapida: Boolean(cfg.rapida) };
}
// Na avenida, o número da foto é o do setor dela (os pedaços do setor que a foto mede); a foto "a mais" mostra o que ela vê
// da área de público; fora da planta, vale a foto inteira. É nessa mesma região que entra a correção manual.
const temManual = f => Boolean(f.manual) && typeof f.manual.valor === 'number';
const somaProj = f => f.proj.cab.reduce((a, b) => a + b, 0);
function regiaoDaFoto(f) {
  if (planta && f.pose && f.proj) return f.setor ? { tipo: 'setor', setor: f.setor, ...autoNoSetor(planta, f.proj, f.setor) } : { tipo: 'publico', setor: null, pessoas: somaProj(f), partes: f.proj.idx.length };
  return { tipo: 'foto', setor: f.setor || null, pessoas: f.pessoas, partes: 1 };
}
const textoRegiao = reg => (reg.tipo === 'setor' ? `no setor ${nomeSetor(reg.setor)}, nesta foto` : reg.tipo === 'publico' ? 'na área de público desta foto' : 'na foto inteira');
const autoDaFoto = f => (f.situacao === 'contada' ? regiaoDaFoto(f).pessoas : null);
// A correção vale enquanto a foto responde pelo mesmo setor para o qual o número foi digitado (e alcança esse setor).
function manualVale(f) {
  if (!temManual(f) || f.descartada || f.situacao !== 'contada') return false;
  if (planta && f.pose && f.proj) return Boolean(f.setor) && f.manual.setor === f.setor && autoNoSetor(planta, f.proj, f.setor).partes > 0;
  return f.manual.regiao === 'foto';
}
const oficial = f => (manualVale(f) ? f.manual.valor : autoDaFoto(f));
const pessoasTxt = n => `${int(n)} ${Math.round(n) === 1 ? 'pessoa' : 'pessoas'}`;

// ---------- aeronaves, rodadas e setores
const igual = (a, b) => String(a || '').trim() !== '' && String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
const tempo = f => f.quandoManual !== undefined && f.quandoManual !== null ? f.quandoManual : f.d.quando;      // em que rodada a foto entra
const horaFoto = f => f.d.quando ?? f.quandoManual ?? null;                                                       // a hora da medição: a gravada na foto
function chaveDrone(f) {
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
function ladoPeloCadastro(chave) {             // Drone 01 cobre o lado MASP; Drone 02, o lado Alameda Santos
  if (deTeste(chave)) return parseInt(chave.replace(/\D/g, ''), 10) === 2 ? 'Al. Santos' : 'MASP';
  const i = cfg.aeronaves.findIndex(a => igual(a.serie, chave));
  return i === 0 ? 'MASP' : i === 1 ? 'Al. Santos' : null;
}
const lente = d => d.focal_35mm ? `${Math.round(d.focal_35mm)} mm` : (d.lente || 'não informada');
const rodadaDe = f => rodadas.find(r => r.fotos.includes(f)) || null;

function organizar() {
  rodadas = [];
  const comHora = fotos.filter(f => tempo(f) !== null).sort((a, b) => tempo(a) - tempo(b) || a.id - b.id);
  let atual = null;
  for (const f of comHora) {
    const t = tempo(f), k = chaveDrone(f);
    // Mesma rodada: até 6 minutos depois da foto anterior. Ou o segundo drone chegando atrasado, até 15 minutos depois do começo.
    const atrasado = atual && atual.drones.size === 1 && !atual.drones.has(k) && t - atual.ini <= ATRASO_OUTRO_PILOTO;
    if (!atual || (t - atual.fim > INTERVALO_RODADA && !atrasado)) { atual = { ini: t, fim: t, fotos: [], drones: new Set() }; rodadas.push(atual); }
    atual.fotos.push(f); atual.fim = t; atual.drones.add(k);
  }
  const semHora = fotos.filter(f => tempo(f) === null);
  if (semHora.length) rodadas.push({ ini: null, fim: null, fotos: semHora, drones: new Set() });
  for (const r of rodadas) {
    for (const f of r.fotos) { f.setor = null; f.lado = null; f.extra = false; }
    const validas = r.fotos.filter(f => !f.descartada);
    // De que lado é cada foto. Drone 01 é do lado MASP e Drone 02 do lado Alameda Santos (cadastro); só muda se a foto
    // foi tirada claramente em cima do outro lado. Drone fora do cadastro, ou a reserva: vale o lado em que ele voou (GPS).
    const porDrone = new Map();
    for (const f of validas) { const k = chaveDrone(f); if (!porDrone.has(k)) porDrone.set(k, []); porDrone.get(k).push(f); }
    const ladoMedio = new Map();
    for (const [chave, lista] of porDrone) {
      const ts = lista.filter(f => f.pose).map(f => f.pose.t), m = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : 0;
      ladoMedio.set(chave, Math.abs(m) >= 4 ? (m > 0 ? 'MASP' : 'Al. Santos') : null);
    }
    const ladoDaFoto = f => {
      const chave = chaveDrone(f), cad = ladoPeloCadastro(chave), medio = ladoMedio.get(chave);
      if (!f.pose) return cad || medio;
      const gps = f.pose.t >= 0 ? 'MASP' : 'Al. Santos';
      if (cad) return gps !== cad && Math.abs(f.pose.t) >= 8 ? gps : cad;
      return Math.abs(f.pose.t) >= 4 ? gps : (medio || gps);
    };
    const vaga = new Map();                      // setor -> a foto que vale por ele
    r.semSetor = [];
    // 1. fotos colocadas à mão num setor (a contagem de uma foto com GPS continua entrando na planta pelo lugar dela)
    for (const f of validas.filter(f => f.setorManual)) {
      if (vaga.has(f.setorManual)) { r.semSetor.push(f); continue; }
      vaga.set(f.setorManual, f); f.setor = f.setorManual; f.lado = ladoDoSetor(f.setorManual).id;
    }
    // 2. fotos com GPS na avenida: cada uma no setor do lado do seu piloto em que caiu; se duas caírem no mesmo, vale a mais centrada
    const comLugar = validas.filter(f => !f.setorManual && f.pose);
    for (const f of comLugar) f.lado = ladoDaFoto(f);
    const alvo = f => setorDoLado(planta, f.lado, f.pose.s), meio = st => (st.s_ini + st.s_fim) / 2;
    const corrigida = f => (temManual(f) && f.manual.setor === alvo(f).id ? 1 : 0);          // a foto corrigida à mão não perde a vaga para outra mais centrada
    for (const f of [...comLugar].sort((a, b) => corrigida(b) - corrigida(a) || Math.abs(a.pose.s - meio(alvo(a))) - Math.abs(b.pose.s - meio(alvo(b))))) {
      const st = alvo(f);
      if (!vaga.has(st.id)) { vaga.set(st.id, f); f.setor = st.id; } else f.extra = true;          // a mais: continua na conta pela planta
    }
    // 3. fotos sem GPS na avenida. No teste entram pela ordem nos setores livres; na operação oficial, só à mão.
    const soltas = validas.filter(f => !f.setorManual && !f.pose).sort((a, b) => (tempo(a) ?? 0) - (tempo(b) ?? 0) || a.id - b.id);
    for (const f of soltas) {
      const l = ladoDaFoto(f);
      const livres = cfg.tipo === 'teste' && r.ini !== null ? (l ? ladoDe(l).setores : [...LADOS[0].setores, ...LADOS[1].setores]).filter(id => !vaga.has(id)) : [];
      if (livres.length) { vaga.set(livres[0], f); f.setor = livres[0]; f.lado = ladoDoSetor(livres[0]).id; } else r.semSetor.push(f);
    }
    r.vaga = vaga;
    r.contadas = validas.filter(f => f.situacao === 'contada');
    r.aContar = validas.filter(f => f.situacao !== 'contada' && f.situacao !== 'erro' && f.situacao !== 'sem-arquivo').length;
    r.pessoas = r.contadas.reduce((s, f) => s + (oficial(f) || 0), 0);
    r.extras = validas.filter(f => f.extra).length;
    r.titulo = r.ini === null ? 'Fotos sem horário gravado' : `Rodada das ${hora(r.ini)} · ${dia(r.ini)}`;
    // Público pela planta (método de Jacobs): cada pedaço de quadrante usa uma foto só, e só entra o setor que tem a foto dele.
    // Foto sem GPS na avenida vale pelo setor inteiro.
    const naPlanta = r.contadas.filter(f => f.pose && f.proj && f.lado);
    const inteiras = [...vaga].filter(([, f]) => f.situacao === 'contada' && !f.pose).map(([id, f]) => ({ id: f.id, setor: id, pessoas: oficial(f) }));
    r.calc = planta && r.ini !== null && (naPlanta.length || inteiras.length) ? calcular(planta, naPlanta.map(f => ({ id: f.id, s: f.pose.s, t: f.pose.t, lado: f.lado, setor: f.setor, proj: f.proj, manual: manualVale(f) ? f.manual.valor : undefined })), CONFIG, inteiras, { soComFoto: true }) : null;
    r.corrigidas = [...vaga].filter(([, f]) => manualVale(f)).map(([id, f]) => ({ setor: id, foto: f }));     // setores com a contagem corrigida à mão
    r.lados = LADOS.map(L => {
      const vagas = L.setores.map(id => vaga.get(id) || null);
      const chaves = [...new Set(validas.filter(f => f.lado === L.id).map(chaveDrone))];
      return {
        ...L, vagas, chaves, drones: chaves.filter(k => k !== 'sem-dados').map(nomeDrone),
        medidos: vagas.filter(f => f && f.situacao === 'contada').length,
        pendentes: L.setores.filter(id => !vaga.has(id)),
        sub: r.calc ? subtotal(r.calc.resumo, L.setores) : null,
      };
    });
    r.pendentes = r.lados.flatMap(L => L.pendentes);
    r.medidos = r.lados.reduce((s, L) => s + L.medidos, 0);
    r.completa = r.medidos === N_SETORES;
    r.pub = r.ini === null ? null : publicado.rodadas.find(p => p.t0 <= r.fim && p.t1 >= r.ini) || null;
  }
}
// "Miqueias: MASP 07, MASP 09 · Igor: Alameda Santos 03"
const textoPendentes = r => r.lados.filter(L => L.pendentes.length).map(L => `${piloto(L.id)}: ${L.pendentes.map(nomeSetor).join(', ')}`).join(' · ');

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
    const f = { id: ++seq, arq: a, d, situacao: CELULAR ? 'espera' : 'fila', pessoas: null, mini: '', red: null, proj: null, pose: null, semLugar: '', setorManual: null, setor: null, lado: null, extra: false, descartada: false, andamento: 0, lote: lote.id };
    if (d.latitude !== null && d.longitude !== null) {
      const km = distanciaKm(d.latitude, d.longitude, PAULISTA.lat, PAULISTA.lon);
      if (km > 1.5) d.avisos.push(`foto tirada a ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km da Av. Paulista: fora da planta do evento`);
    }
    if (destino) { f.setorManual = destino.setor; f.quandoManual = destino.quando; d.avisos.push('colocada à mão no setor ' + nomeSetor(destino.setor)); }
    else if (d.quando === null && cfg.tipo === 'teste') { f.quandoManual = lote.quando; d.avisos.push('sem data e hora gravadas: no teste vale a hora em que foi importada'); }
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

// Cada foto é contada uma vez só. Trocar de setor, mexer no encaixe ou reabrir o aplicativo não conta de novo.
async function processarFila() {
  if (ocupado) return;
  ocupado = true;
  corrida = { feitas: 0, mp: 0, ms: 0, pessoas: 0, erros: 0, t0Foto: 0, manuais: 0 };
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
        const escala = escalaDaFoto(f), antes = situar(f);
        // foto na avenida: conta só os ladrilhos que tocam a área de público (com a folga do encaixe e mais 4 m); o resto é telhado e rua vizinha
        const L = antes && !SEM_ATALHO ? ladrilhosDaArea(planta, antes, f.d.largura, f.d.altura, escala.fator, NUCLEO_MOTOR, cfg.encaixe.folga + SOBRA_LADRILHO) : null;
        const parte = L && L.total > 0 && L.total < L.nx * L.ny;
        const r = await motor.contar(f.id, b, { fator: escala.fator, ladrilhos: parte ? L.usar : null }, a => {
          f.andamento = a.feito / a.total; f.parcial = a.soma;
          f.falta = a.feito ? (a.ms / a.feito) * (a.total - a.feito) : 0;
          atualizarAndamento(f); mostrarCorrida(f);
        });
        // Da contagem fica guardado um mapa reduzido (blocos de meio metro no chão); o mapa inteiro é pesado demais para ficar na memória.
        const pose = situar(f);
        const red = reduzir(r.dens, r.wd, r.hd, pose ? pose.gsd : 0, r.cel);
        red.pts = r.pts || null;                    // marcações: onde o motor viu gente espalhada (x, y na foto, e quantas pessoas)
        const noBanco = await guardaRed(f.id, red);
        // a correção manual da foto, se houver, continua valendo: contar de novo só troca o número automático
        Object.assign(f, { pessoas: r.soma, red: noBanco && selecionada !== f ? null : red, ms: performance.now() - t0, modo: r.modo, situacao: 'contada', andamento: 1,
          ladr: parte ? { nx: L.nx, ny: L.ny, usar: Array.from(L.usar).join('') } : null,
          motorV: r.v || MOTOR_V, escala: { fator: Math.round(r.fator * 1000) / 1000, alvo: Math.round(escala.alvo * 1000) / 1000, h: Math.round(escala.h), cm: Math.round(escala.gsd * 1000) / 10, origem: escala.origem, ...(escala.rapida ? { rapida: true } : {}) }, marcas: r.pts ? r.pts.length / 3 : 0 });
        await encaixar(f, red);
        corrida.mp += megas(f); corrida.ms += f.ms; corrida.pessoas += f.pessoas; corrida.manuais += temManual(f) ? 1 : 0;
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
    if (corrida && corrida.feitas && fotos.length) {
      carga({
        titulo: 'Contagem concluída', feito: 1, total: 1, fim: true,
        detalhe: `${plural(corrida.feitas, 'foto contada', 'fotos contadas')}, ${int(corrida.pessoas)} pessoas nas fotos inteiras` + (corrida.erros ? `, ${plural(corrida.erros, 'foto não contou', 'fotos não contaram')}` : '') + (corrida.manuais ? `. ${plural(corrida.manuais, 'correção manual foi mantida', 'correções manuais foram mantidas')}` : '') + `. Terminou às ${hora(Date.now())}.`,
      });
    }
    corrida = null;
    publicarSozinho();
  }
}

// ---------- telas: cartão e contagem
function textoSituacao(f) {
  if (f.descartada) return ['—', 'descartada'];
  if (f.situacao === 'contada') return [int(oficial(f)), manualVale(f) ? 'manual' : 'pessoas'];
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
  const p = document.querySelector(`[data-setor-foto="${f.id}"]`);
  if (p) { p.querySelector('b').textContent = a; p.querySelector('span').textContent = b; }
}

function textoAlerta(a) {
  if (a.tipo === 'quadrantes') return `${nomeSetor(a.setor)}: ${plural(a.n, 'quadrante', 'quadrantes')} com 4 ou mais pessoas por m² (pior: ${a.pior}, com ${dec(a.dens_max)})`;
  return `${nomeSetor(a.setor)}: ${pct(a.ocupacao)} da lotação`;
}
// O que dizer sobre a publicação de uma rodada, e se o botão fica ligado.
function estadoPublicacao(r) {
  if (r.pub) return { feito: true, texto: `Publicada no link de resultados como rodada ${r.pub.n}, às ${hora(r.pub.publicada_em || Date.now())}.` + (r.calc && Math.round(r.calc.resumo.total.central) !== r.pub.total.central ? ' Os números daqui mudaram depois; o link continua com o que foi publicado.' : '') };
  if (!r.calc) return { texto: 'Nenhum setor medido ainda: não há o que publicar.' };
  if (r.aContar) return { texto: `Aguardando a contagem de ${plural(r.aContar, 'foto', 'fotos')}.` };
  if (!ligada) return { texto: 'Para publicar, ligue a chave de acesso no Cadastro.' };
  if (publicando) return { texto: 'Publicando' };
  return { pode: true, texto: r.pendentes.length ? `Rodada parcial: ${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}. O que não foi fotografado sai como "sem medição".` : 'Rodada completa: os 18 setores têm foto.' };
}

// Um setor na tela: nome, público e hora da medição.
function celulaSetor(r, ri, id, f) {
  const nome = nomeSetor(id);
  if (!f) return `<button type="button" class="st falta" data-setor="${ri}|${id}" aria-label="${nome}: pendente. Escolher a foto à mão"><small>${nome}</small><b>pendente</b><span>escolher a foto</span></button>`;
  const contada = f.situacao === 'contada', v = r.calc ? r.calc.resumo.setores[id] : null;
  if (!contada) { const [a, b] = textoSituacao(f); return `<button type="button" class="st ${f.situacao === 'contando' ? 'indo' : ''}" data-abrir="${f.id}" data-setor-foto="${f.id}" aria-label="${nome}"><small>${nome}</small><b>${a}</b><span>${b}</span></button>`; }
  const inteira = Boolean(r.calc && r.calc.inteiras.has(id)), parcial = Boolean(v && !inteira && v.cobertura < 0.995);
  const quando = horaFoto(f) !== null ? hora(horaFoto(f)) : 'sem hora';
  const man = manualVale(f);                     // setor com a contagem corrigida à mão: mostra o número exato, sem arredondar
  const notas = [man ? 'manual' : '', quando, parcial ? `${pct(v.cobertura)} da área` : '', inteira ? 'foto inteira' : ''].filter(Boolean).join(' · ');
  return `<button type="button" class="st ${parcial && v.cobertura < 0.9 ? 'parcial' : 'ok'}${man ? ' man' : ''}" data-abrir="${f.id}" data-setor-foto="${f.id}" aria-label="${nome}${man ? ': contagem corrigida manualmente' : ''}"><small>${nome}</small><b>${v ? (man ? int(v.central) : cem(v.central)) : int(oficial(f))}</b><span>${notas}</span></button>`;
}

function desenhar() {
  $('cabEmpresa').textContent = cfg.empresa || 'MKAS Drone';
  $('cabEvento').textContent = cfg.evento || '';
  $('cabTipo').textContent = cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste';
  $('pontosTxt').textContent = `${piloto('MASP')}: 10 setores do lado MASP · ${piloto('Al. Santos')}: 8 setores do lado Alameda Santos`;
  $('resetCx').hidden = cfg.tipo !== 'teste';
  const caixa = $('rodadas');
  if (!fotos.length) caixa.innerHTML = '<p class="vazio">Nenhuma foto importada ainda. Cada rodada completa tem 18 fotos: 10 do lado MASP e 8 do lado Alameda Santos.</p>';
  else caixa.innerHTML = rodadas.map((r, ri) => {
    if (r.ini === null) return `<div class="rodada"><div class="rodada-cab"><h3>${r.titulo}</h3><div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas</div></div><div class="nota">Estas fotos não têm data e hora gravadas e ficam fora das rodadas: ${r.fotos.map(f => `<button type="button" class="bt" data-abrir="${f.id}">${esc(f.d.arquivo)}</button>`).join(' ')}</div></div>`;
    let numero, extra = '';
    if (r.calc) {
      const t = r.calc.resumo.total;
      numero = `<div class="total"><b>${cem(t.central)}</b> pessoas <span class="nota">soma dos dois pilotos · entre ${cem(t.minimo)} e ${cem(t.maximo)} · ${pct(t.cobertura)} da área medida</span></div>`;
      if (r.calc.resumo.alertas.length) extra = `<ul class="alertas">${r.calc.resumo.alertas.map(a => `<li class="${a.nivel === 'critico' ? 'crit' : 'aten'}"><b>${a.nivel === 'critico' ? 'Crítico' : 'Atenção'}</b> ${esc(textoAlerta(a))}</li>`).join('')}</ul>`;
    } else numero = `<div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas${r.aContar ? ` · ${r.aContar} sem contar ainda` : ''}</div>`;
    const ep = estadoPublicacao(r);
    const acoes = `<div class="pub${ep.feito ? ' feito' : ''}">${ep.feito ? '' : `<button type="button" class="bt forte" data-publicar="${ri}"${ep.pode ? '' : ' disabled'}>Publicar esta rodada no link de resultados</button>`}<button type="button" class="bt" data-relatorio="${ri}">Relatório ${r.completa ? 'completo' : 'parcial'} desta rodada</button><span class="nota">${esc(ep.texto)}</span></div>`;
    const blocos = r.lados.map(L => {
      const fora = L.chaves.filter(k => temSerie(k) && !cadastrada(k) && !deTeste(k)), livres = cfg.aeronaves.filter(a => !a.serie.trim());
      return `<div class="lado ${L.classe}">
        <div class="lado-cab"><span class="lado-nome"><b>${esc(piloto(L.id))}</b> · ${esc(L.drones.join(', ') || L.drone)} · ${L.nome}</span>
          <span class="selo ${L.medidos === L.setores.length ? 's-ok' : 's-falta'}">${L.medidos} de ${L.setores.length} setores</span>
          ${L.sub ? `<span class="lado-sub">Subtotal <b>${cem(L.sub.central)}</b> pessoas</span>` : ''}
          ${fora.map(k => `<span class="nota">Série ${esc(k)} fora do cadastro. Ela é:</span>` + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(k)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join('')).join('')}</div>
        <div class="prog" role="img" aria-label="${L.medidos} de ${L.setores.length} setores medidos"><i style="width:${(100 * L.medidos / L.setores.length).toFixed(0)}%"></i></div>
        <div class="setores">${L.setores.map((id, k) => celulaSetor(r, ri, id, L.vagas[k])).join('')}</div></div>`;
    }).join('');
    const avisos = [];
    if (r.pendentes.length) avisos.push(`<div class="pend"><b>${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}.</b> ${esc(textoPendentes(r))}. Toque no setor para escolher a foto.</div>`);
    if (r.semSetor.length) avisos.push(`<div class="pend"><b>${plural(r.semSetor.length, 'foto sem setor', 'fotos sem setor')}</b> (sem GPS na avenida). Abra a foto e escolha o setor dela: ` + r.semSetor.map(f => `<button type="button" class="bt" data-abrir="${f.id}">${esc(f.d.arquivo)}</button>`).join(' ') + '</div>');
    if (r.extras) avisos.push(`<div class="nota">${plural(r.extras, 'foto a mais', 'fotos a mais')} no mesmo setor: ${r.extras === 1 ? 'ajuda' : 'ajudam'} a completar a área, sem contar ninguém duas vezes.</div>`);
    return `<div class="rodada" data-rodada="${ri}"><div class="rodada-cab"><h3>${r.titulo}</h3>${numero}</div>${extra}${acoes}${blocos}${avisos.join('')}</div>`;
  }).map((html, ri) => [rodadas[ri].ini, html]).sort((a, b) => (a[0] === null) - (b[0] === null) || b[0] - a[0]).map(x => x[1]).join('');     // a mais nova em cima

  const lista = $('lista');
  if (!fotos.length) lista.innerHTML = '<p class="vazio">As fotos aparecem aqui assim que você importar.</p>';
  else lista.innerHTML = fotos.map(f => {
    const [a, b] = textoSituacao(f);
    const onde = (f.descartada ? 'descartada' : f.setor ? `${nomeSetor(f.setor)} · ${piloto(f.lado)}` : f.extra ? `a mais · ${piloto(f.lado)}` : 'sem setor') + (manualVale(f) ? ' · corrigida à mão' : '');
    const quando = horaFoto(f) !== null ? ` · ${hora(horaFoto(f))}` : '';
    const al = f.situacao === 'erro' ? 'não contou: ' + f.erro : f.d.avisos[0] || '';
    return `<button type="button" class="foto${selecionada === f ? ' sel' : ''}${manualVale(f) ? ' man' : ''}" data-foto="${f.id}" data-abrir="${f.id}">
      ${f.mini ? `<img src="${f.mini}" alt="">` : '<span class="sem"></span>'}
      <span><span class="nome">${esc(f.d.arquivo)}</span><span class="inf">${esc(onde)}${quando}</span>${al ? `<span class="alerta">${esc(al)}${f.d.avisos.length > 1 && f.situacao !== 'erro' ? ` (+${f.d.avisos.length - 1})` : ''}</span>` : ''}</span>
      <span class="num"><b>${a}</b><small>${b}</small></span></button>`;
  }).join('');
  // fotos contadas com o motor antigo: dá para contar de novo as que estão com o arquivo aberto
  const antigas = MOTOR_V ? fotos.filter(f => f.situacao === 'contada' && !f.descartada && f.motorV !== MOTOR_V) : [], abertas = antigas.filter(f => f.arq);
  $('avisoMotorAntigo').hidden = !antigas.length;
  $('motorAntigoTxt').textContent = `${plural(antigas.length, 'foto foi contada', 'fotos foram contadas')} com o motor antigo.` + (abertas.length < antigas.length ? ` ${abertas.length ? 'Só ' + abertas.length + ' estão' : 'Nenhuma está'} com o arquivo aberto: importe as fotos de novo para poder contar.` : '');
  $('btRecontarAntigas').hidden = !abertas.length; $('btRecontarAntigas').disabled = ocupado;
  desenharCartoes();
}

function linha(rotulo, valor, vazio) {
  return `<tr><th scope="row">${rotulo}</th><td${valor ? '' : ' class="falta-dado"'}>${valor ? esc(valor) : (vazio || 'não veio na foto')}</td></tr>`;
}

async function desenharDetalhe() {
  const f = selecionada;
  $('btCalor').hidden = !f || f.situacao !== 'contada'; $('btGrade').hidden = !f || !f.pose; $('btDescartar').hidden = !f; $('palco').hidden = !f || !f.arq;
  $('btPontos').hidden = !f || f.situacao !== 'contada' || !(f.motorV >= 2); $('palcoLegenda').hidden = true;
  desenharCorrecao();
  $('detSetor').hidden = !f || f.descartada || tempo(f) === null;
  if (!f) { $('detSub').textContent = 'Escolha uma foto na lista.'; $('detAvisos').innerHTML = ''; $('detDados').innerHTML = ''; return; }
  const d = f.d;
  $('btDescartar').textContent = f.descartada ? 'Voltar a usar esta foto' : 'Descartar esta foto';
  $('detSub').textContent = d.arquivo + (f.situacao === 'contada' ? ` · ${pessoasTxt(oficial(f))}` + (manualVale(f) ? ' (corrigida à mão)' : '') : '');
  if (!$('detSetor').hidden) {                     // o operador pode dizer de que setor a foto é (obrigatório para foto sem GPS na operação oficial)
    $('detSetorTxt').textContent = f.pose ? 'Esta foto vale por qual setor?' : 'Esta foto não tem GPS na avenida. Ela vale por qual setor?';
    $('selSetor').innerHTML = `<option value="">${f.pose ? 'Automático, pelo GPS' : cfg.tipo === 'teste' ? 'Automático, pela ordem (só no teste)' : 'Sem setor'}</option>` +
      LADOS.map(L => `<optgroup label="${esc(piloto(L.id))} · ${L.nome}">${L.setores.map(id => `<option value="${id}"${f.setorManual === id ? ' selected' : ''}>${nomeSetor(id)}</option>`).join('')}</optgroup>`).join('');
  }
  const avisos = [...d.avisos];
  if (!f.arq) avisos.unshift('O arquivo desta foto não está aberto agora. Os dados e a contagem ficaram guardados; para ver a imagem, importe a foto de novo.');
  if (f.situacao === 'contada' && f.pose && f.semMapa) avisos.unshift('A contagem desta foto precisa ser refeita para entrar na planta (o encaixe mudou, ou o mapa dela não está mais guardado): toque em "Contar esta foto de novo"' + (f.arq ? '.' : ', depois de importar a foto de novo.'));
  if (f.situacao === 'contada' && !f.pose && f.setor) avisos.unshift('Sem GPS na avenida: a contagem da foto inteira vale pelo setor ' + nomeSetor(f.setor) + '.');
  if (f.situacao === 'contada' && MOTOR_V && f.motorV !== MOTOR_V) avisos.unshift('Contada com o motor antigo. Para usar o motor atual, toque em "Contar esta foto de novo"' + (f.arq ? '.' : ' (antes, importe a foto de novo).'));
  if (f.situacao === 'contada' && f.escala && f.escala.origem === 'cadastro') avisos.push(`A foto não traz a altura de voo: a contagem usou a altura do Cadastro (${int(f.escala.h)} m). Se ela foi tirada de outra altura, acerte a altura no Cadastro e conte de novo.`);
  if (f.situacao === 'contada' && f.escala && f.escala.rapida) avisos.push('Contada no modo de contagem rápida: com menos detalhe, o motor deixa passar mais gente isolada. Em multidão o total muda pouco. Confira as marcações.');
  if (f.situacao === 'contada' && f.escala && f.escala.cm >= 2.3) avisos.push(`Pouco detalhe para contar gente espalhada: cada ponto desta foto cobre ${dec(f.escala.cm)} cm de chão (o motor trabalha bem até 2 cm), e uma pessoa ocupa poucos pontos. Nessa escala o motor deixa passar gente isolada e pode tomar luz ou enfeite por gente. Voe entre 60 e 70 m e importe o arquivo original do cartão, não uma cópia reduzida. Confira as marcações.`);
  $('detAvisos').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
  const expo = d.exposicao_s ? (d.exposicao_s >= 1 ? d.exposicao_s + ' s' : '1/' + Math.round(1 / d.exposicao_s) + ' s') : '';
  const chave = chaveDrone(f);
  const direcao = d.camera_direcao ?? d.voo_direcao ?? null;
  $('detDados').innerHTML = [
    linha('Setor', f.descartada ? 'descartada' : f.setor ? nomeSetor(f.setor) : f.extra ? 'a mais: outra foto, mais centrada, vale por este setor' : '', 'sem setor'),
    linha('Piloto', f.lado ? `${piloto(f.lado)} · ${ladoDe(f.lado).nome}` : '', 'sem lado definido'),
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
    ...(f.situacao !== 'contada' ? [] : (() => {
      const reg = regiaoDaFoto(f), naPlanta = reg.tipo !== 'foto';
      return [
        manualVale(f) ? linha('Contagem que vale', `${pessoasTxt(f.manual.valor)} ${textoRegiao(reg)} (corrigida à mão)`) : '',
        linha('Contagem automática', `${pessoasTxt(reg.pessoas)} ${textoRegiao(reg)}` + (f.ms ? ` · contada em ${f.ms < 90000 ? Math.round(f.ms / 1000) + ' s' : (f.ms / 60000).toFixed(1).replace('.', ',') + ' min'} (${f.modo === 'webgpu' ? 'placa de vídeo' : 'processador'})` : '')),
        naPlanta && reg.tipo === 'setor' ? linha('Em toda a área de público da foto', `${pessoasTxt(somaProj(f))}, em ${plural(f.proj.idx.length, 'pedaço de quadrante', 'pedaços de quadrante')}`) : '',
        naPlanta ? linha(f.ladr ? 'Nos trechos contados da foto' : 'Na foto inteira', `${pessoasTxt(f.pessoas)} (inclui o que está fora da área de público; não entra na conta)` + (f.ladr ? ` · contados ${f.ladr.usar.split('1').length - 1} de ${f.ladr.nx * f.ladr.ny} ladrilhos, os que tocam a área de público` : '')) : '',
        linha('Motor de contagem', f.motorV >= 2 ? `versão ${f.motorV}` + (f.escala ? (f.escala.rapida ? ' · contagem rápida' : '') + ` · foto ${f.escala.fator > 1.04 ? 'reduzida ' + dec(f.escala.fator, 2) + ' vezes, para a escala ' + (f.escala.rapida ? 'da contagem rápida' : 'padrão') : 'contada no tamanho original'} (altura ${f.escala.origem === 'foto' ? 'gravada na foto' : 'do Cadastro'}: ${int(f.escala.h)} m; ${dec(f.escala.cm || 0)} cm de chão por ponto)` : '') : 'versão antiga'),
      ];
    })()),
  ].join('');
  if (!f.arq) return;
  const tela = $('tela');
  try {
    const b = await abrirReduzida(f.arq, Math.min(1400, d.largura || 1400));
    if (selecionada !== f) { b.close && b.close(); return; }
    tela.width = b.width; tela.height = b.height;
    const ctx = tela.getContext('2d');
    ctx.drawImage(b, 0, 0); b.close && b.close();
    const red = f.situacao === 'contada' && (calor || marcas) ? (f.red || (f.red = await pegaRed(f.id))) : null;
    if (selecionada !== f) return;
    if (red && calor) {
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
      const lado = red.lado || 8 * red.p;
      ctx.drawImage(peq, 0, 0, red.w, red.h, 0, 0, tela.width * (red.w * lado) / d.largura, tela.height * (red.h * lado) / d.altura);
    }
    if (f.pose && grade) {                       // a planta por cima da foto: contorno dos setores e malha de 10 m, para conferir o encaixe
      const k = tela.width / d.largura, tr = tracosNaFoto(planta, f.pose);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.38)'; ctx.lineWidth = Math.max(1, tela.width / 900);
      for (const l of tr.malha) { ctx.beginPath(); l.forEach(([u, v], i) => i ? ctx.lineTo(u * k, v * k) : ctx.moveTo(u * k, v * k)); ctx.stroke(); }
      for (const q of tr.quadras) {
        ctx.beginPath(); q.pontos.forEach(([u, v], i) => i ? ctx.lineTo(u * k, v * k) : ctx.moveTo(u * k, v * k)); ctx.closePath();
        ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = Math.max(4, tela.width / 280); ctx.stroke();
        ctx.strokeStyle = q.lado === 'MASP' ? '#4fd1ff' : '#ff8fc7'; ctx.lineWidth = Math.max(2, tela.width / 560); ctx.stroke();
      }
      ctx.font = `700 ${Math.max(14, Math.round(tela.width / 60))}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const q of tr.quadras) {
        const [u, v] = q.rotulo, x = u * k, y = v * k, nome = nomeSetor(q.id);
        if (x < 20 || y < 12 || x > tela.width - 20 || y > tela.height - 12) continue;
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.strokeText(nome, x, y);
        ctx.fillStyle = '#fff'; ctx.fillText(nome, x, y);
      }
    }
    // marcações: um círculo onde o motor viu uma pessoa (ou um grupinho). Em multidão fechada vale a mancha de calor.
    if (red && red.pts && marcas) {
      const k = tela.width / d.largura, n = red.pts.length / 3, raio = Math.max(4, tela.width / 300);
      let feitas = 0, densas = 0;
      if (n <= MARCAS_MAX) for (let i = 0; i < n; i++) {
        if (red.pts[3 * i + 2] >= 1.8) { densas++; continue; }
        ctx.beginPath(); ctx.arc(red.pts[3 * i] * k, red.pts[3 * i + 1] * k, raio, 0, 2 * Math.PI);
        ctx.lineWidth = Math.max(3, raio * 0.75); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
        ctx.lineWidth = Math.max(1.5, raio * 0.38); ctx.strokeStyle = '#ffe14a'; ctx.stroke();
        feitas++;
      }
      $('palcoLegenda').hidden = false;
      $('palcoLegenda').textContent = n > MARCAS_MAX ? 'Gente demais para marcar uma a uma: nesta foto vale a mancha de calor.' : !n ? 'Nenhuma marcação: o motor não viu ninguém nesta foto.' : !feitas ? 'Multidão fechada: nesta foto vale a mancha de calor, sem círculos.' :
        `${plural(feitas, 'marcação', 'marcações')} na foto inteira: cada círculo amarelo é uma pessoa (ou um grupinho junto) que o motor viu.` + (densas ? ' Onde a multidão é fechada não há círculo: ali vale a mancha de calor.' : '') + ' Círculo em cima de poste, placa ou sombra é contagem errada: corrija o número à mão.';
    }
  } catch { $('palco').hidden = true; }
}

// ---------- correção manual da contagem de uma foto
// O operador digita o número certo para a região da foto (o setor dela, ou a foto inteira se ela está fora da planta).
// O número digitado passa a valer na conta; o automático, a hora e a origem ficam guardados com a foto.
function desenharCorrecao() {
  const f = selecionada, cx = $('detCorr');
  cx.hidden = !f || f.situacao !== 'contada' || f.descartada;
  if (cx.hidden) { corrAberta = false; return; }
  const reg = regiaoDaFoto(f), vale = manualVale(f), onde = textoRegiao(reg);
  const pode = reg.tipo === 'foto' || (reg.tipo === 'setor' && reg.partes > 0);
  cx.classList.toggle('man', vale);
  let txt = `Contagem automática: ${pessoasTxt(reg.pessoas)} ${onde}.`;
  if (vale) {
    const m = f.manual;
    txt = `Vale o número corrigido: ${pessoasTxt(m.valor)} ${onde}. Corrigido às ${horaSeg(m.quando)} de ${dia(m.quando)} · origem: ${m.origem}${m.obs ? ' (' + m.obs + ')' : ''}. A contagem automática dá ${int(reg.pessoas)}` + (Math.round(m.auto) !== Math.round(reg.pessoas) ? ` (dava ${int(m.auto)} quando a correção foi salva).` : '.');
  } else if (temManual(f)) {
    txt += ` Há uma correção guardada (${int(f.manual.valor)}, feita para ${f.manual.setor ? 'o setor ' + nomeSetor(f.manual.setor) : 'a foto inteira'}) que não está valendo, porque ${!f.setor ? 'a foto não responde por nenhum setor' : f.manual.setor !== f.setor ? 'a foto agora vale por outro setor' : 'a foto não alcança o setor'}. Salve a correção de novo ou restaure a automática.`;
  }
  if (vale && reg.tipo === 'setor') {             // o setor pode ter pedaços que esta foto não alcança, medidos por outra foto
    const rr = rodadaDe(f), v = rr && rr.calc ? rr.calc.resumo.setores[reg.setor] : null, resto = v ? v.central - f.manual.valor : 0;
    if (v && resto >= 0.5) txt += ` O setor ${nomeSetor(reg.setor)} soma ${int(v.central)}: ${int(f.manual.valor)} desta foto e ${int(resto)} de pedaços do setor que só outra foto alcança.`;
    if (v && v.cobertura < 0.995) txt += ` Esta rodada mede ${pct(v.cobertura)} da área do setor; o resto fica sem medição.`;
  }
  if (!pode) txt += reg.tipo === 'publico' ? ' Esta é uma foto a mais: a correção manual é feita na foto que responde pelo setor. Para corrigir por esta, escolha abaixo o setor dela.' : ' Esta foto não alcança o setor dela: não há onde aplicar uma correção.';
  const r = rodadaDe(f);
  if (r && r.pub && temManual(f) && f.manual.quando > (r.pub.publicada_em || 0)) txt += ` A rodada já estava publicada (rodada ${r.pub.n}): o link de resultados continua com o número publicado.`;
  $('corrTit').textContent = vale ? 'Contagem corrigida manualmente' : 'Contagem desta foto';
  $('corrTxt').textContent = txt;
  $('btCorrigir').hidden = !pode || corrAberta;
  $('btRestaurar').hidden = !temManual(f) || corrAberta;
  $('corrForm').hidden = !corrAberta || !pode;
  if (!$('corrForm').hidden) {
    $('corrRotulo').textContent = reg.tipo === 'setor' ? `Pessoas no setor ${nomeSetor(reg.setor)}, nesta foto` : 'Pessoas na foto inteira';
    $('btRecorte').hidden = !(reg.tipo === 'setor' && f.arq);
    $('corrAjuda').textContent = reg.tipo === 'setor'
      ? `Digite quantas pessoas há dentro do contorno do setor ${nomeSetor(reg.setor)} nesta foto (deixe a planta ligada para ver o contorno). O SkyeBrowse conta a foto inteira, com o outro lado da avenida e a calçada: para conferir só o setor, baixe a foto só com este setor e mande essa imagem para ele.`
      : 'Digite quantas pessoas há na foto inteira. É o mesmo número que o SkyeBrowse mostra quando recebe esta foto.';
  }
  const hist = f.correcoes || [];
  $('corrHist').hidden = !hist.length;
  $('corrHistTab').innerHTML = '<tr><th>Quando</th><td><b>O que foi feito</b> · automática na hora · origem</td></tr>' + hist.map(c =>
    `<tr><th scope="row">${dia(c.quando)} ${horaSeg(c.quando)}</th><td>${c.acao === 'restaurada' ? `restaurada a contagem automática (a correção era ${int(c.anterior)})` : `corrigida para <b>${int(c.valor)}</b> ${c.setor ? 'no setor ' + nomeSetor(c.setor) : 'na foto inteira'}`} · automática: ${int(c.auto)} · ${esc(c.origem || '')}${c.obs ? ' (' + esc(c.obs) + ')' : ''}</td></tr>`).join('');
  $('btRecontar').hidden = !f.arq;
  $('recontarTxt').textContent = !f.arq ? '' : temManual(f) ? 'Contar de novo não apaga a correção manual: ela continua valendo até você restaurar a automática.' : '';
}
function salvarCorrecao() {
  const f = selecionada;
  if (!f || f.situacao !== 'contada' || f.descartada) return;
  const txt = $('corrValor').value.trim(), v = Number(txt);
  if (txt === '' || !Number.isFinite(v) || v < 0 || v > 500000 || Math.round(v) !== v) { $('corrErro').textContent = 'Digite um número inteiro de pessoas, de 0 a 500.000.'; $('corrValor').focus(); return; }
  const reg = regiaoDaFoto(f);
  if (reg.tipo === 'publico' || (reg.tipo === 'setor' && !reg.partes)) return;
  const m = { valor: v, quando: Date.now(), origem: $('corrOrigem').value, obs: $('corrObs').value.trim().slice(0, 120), setor: reg.setor || null, regiao: reg.tipo, auto: Math.round(reg.pessoas * 10) / 10, motor: f.motorV || 0 };
  f.manual = m; f.correcoes = [...(f.correcoes || []), { acao: 'corrigida', ...m }];
  corrAberta = false;
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
}
function restaurarAutomatica() {
  const f = selecionada;
  if (!f || !temManual(f)) return;
  f.correcoes = [...(f.correcoes || []), { acao: 'restaurada', quando: Date.now(), valor: null, anterior: f.manual.valor, setor: f.manual.setor, regiao: f.manual.regiao, auto: Math.round((autoDaFoto(f) ?? 0) * 10) / 10, origem: 'operador' }];
  f.manual = null; corrAberta = false;
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
}
// Conta de novo fotos já contadas (motor novo, ou altura acertada no Cadastro). A correção manual de cada foto é mantida.
function recontar(lista) {
  let n = 0;
  for (const f of lista) if (f.arq && f.situacao === 'contada' && !f.descartada) { f.situacao = 'fila'; f.andamento = 0; n++; }
  if (!n) return;
  organizar(); desenhar(); desenharDetalhe(); processarFila();
}
// Para conferir um setor em outro programa: a foto com tudo o que está fora do setor apagado (preto).
async function baixarRecorte() {
  const f = selecionada, bt = $('btRecorte');
  if (!f || !f.arq || !f.pose || !f.setor) return;
  bt.disabled = true; $('corrErro').textContent = '';
  try {
    const q = tracosNaFoto(planta, f.pose).quadras.find(x => x.id === f.setor);
    if (!q) throw new Error('o setor não aparece nesta foto');
    const b = await createImageBitmap(f.arq), c = document.createElement('canvas');
    c.width = b.width; c.height = b.height;
    const ctx = c.getContext('2d'), kx = c.width / f.pose.W, ky = c.height / f.pose.H;
    ctx.drawImage(b, 0, 0); b.close && b.close();
    ctx.beginPath(); ctx.rect(0, 0, c.width, c.height);
    q.pontos.forEach(([u, v], i) => (i ? ctx.lineTo(u * kx, v * ky) : ctx.moveTo(u * kx, v * ky))); ctx.closePath();
    ctx.fillStyle = '#000'; ctx.fill('evenodd');
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.92));
    if (!blob) throw new Error('o navegador não gerou a imagem');
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = f.d.arquivo.replace(/\.[^.]+$/, '') + '_so_' + nomeSetor(f.setor).replace(/\s+/g, '') + '.jpg';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    window.central.ultimoRecorte = { nome: a.download, bytes: blob.size };
  } catch (e) { $('corrErro').textContent = 'Não consegui gerar a imagem: ' + String(e && e.message || e); } finally { bt.disabled = false; }
}

// ---------- telas: cadastro
function marcarSalvo(ok) {
  $('cadSalvo').textContent = ok === false ? 'Não consegui guardar neste aparelho. Confira se o navegador permite guardar dados deste site.' : `Cadastro salvo neste aparelho às ${new Date().toLocaleTimeString('pt-BR', fuso)}.`;
}
function desenharCadastro() {
  $('cadEmpresa').value = cfg.empresa; $('cadEvento').value = cfg.evento; $('cadContratante').value = cfg.contratante;
  $('cadTipo').value = cfg.tipo; $('cadSozinho').checked = cfg.sozinho; $('cadAlturaRota').value = cfg.altura_rota; $('cadRapida').checked = cfg.rapida;
  for (const k of Object.keys(LIMITES)) $('enc-' + k).value = String(cfg.encaixe[k]).replace('.', ',');
  $('cadEquipe').innerHTML = '<tr><th>Função</th><th>Nome completo</th><th>Registro ou observação (opcional)</th></tr>' + cfg.equipe.map((p, i) =>
    `<tr><td>${esc(p.funcao)}</td><td><input type="text" data-eq="${i}|nome" value="${esc(p.nome)}" aria-label="Nome: ${esc(p.funcao)}" autocomplete="off"></td>
     <td><input type="text" data-eq="${i}|obs" value="${esc(p.obs)}" aria-label="Registro ou observação: ${esc(p.funcao)}" autocomplete="off"></td></tr>`).join('');
  $('cadAeronaves').innerHTML = '<tr><th>Aeronave</th><th>Função</th><th>Modelo</th><th>Número de série</th></tr>' + cfg.aeronaves.map((a, i) =>
    `<tr><td>${esc(a.apelido)}</td><td>${esc(a.funcao)}</td><td><input type="text" data-ae="${i}|modelo" value="${esc(a.modelo)}" aria-label="Modelo: ${esc(a.apelido)}" autocomplete="off"></td>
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
// Uma foto por setor na altura escolhida: quanto da área de público fica medida? (faz a conta com fotos imaginárias no meio de cada setor)
function coberturaUmaPorSetor(altura) {
  const W = 5280, H = 3956, w8 = W / 8, h8 = Math.ceil(H / 8);
  const fs = planta.setores.map((st, k) => {
    const s = (st.s_ini + st.s_fim) / 2, [lat, lon] = planta.plantaParaGps(s, st.lado === 'MASP' ? 12.5 : -12.5);
    const pose = poseDaFoto(planta, { latitude: lat, longitude: lon, altura_rel_m: altura, focal_35mm: 24, largura: W, altura: H, camera_inclinacao: -90, camera_direcao: (planta.azimuteEm(planta.dDeS(s)) + 270) % 360 }, {});
    return { id: k + 1, s: pose.s, t: pose.t, lado: st.lado, setor: st.id, proj: projetar(planta, pose, reduzir(new Float32Array(w8 * h8), w8, h8, pose.gsd), cfg.encaixe.folga) };
  });
  const res = calcular(planta, fs, CONFIG, [], { soComFoto: true }).resumo;
  return { total: res.total.cobertura, parciais: Object.keys(res.setores).map(Number).filter(id => res.setores[id].cobertura < 0.995).map(id => ({ id, cobertura: res.setores[id].cobertura })) };
}
// Rota de uma foto por setor: pontos de cada piloto e o quanto a altura escolhida cobre.
function desenharRota() {
  if (!planta) { $('rotaTxt').textContent = 'A planta ainda não foi carregada.'; $('rotaTab').innerHTML = ''; return; }
  const h = cfg.altura_rota, r = rotaPorSetor(planta, h, 24), cob = coberturaUmaPorSetor(h);
  $('rotaTxt').textContent = `A ${int(h)} m de altura, com a lente de 24 mm e a aeronave atravessada na avenida, cada foto cobre ${int(r.ladoMaior)} × ${int(r.ladoMenor)} m, e a cabeça de uma pessoa fica com cerca de ${dec(r.cabeca, 0)} pontos na foto. Com uma foto no meio de cada setor (18 por rodada), ${pct(cob.total)} da área de público fica medida.` +
    (cob.parciais.length ? ` Ficam com um pedaço sem medição: ${cob.parciais.map(p => `${nomeSetor(p.id)} (${Math.round(p.cobertura * 100)}% medido)`).join(', ')}.` : ' Todos os setores ficam cobertos por inteiro.');
  $('rotaAviso').hidden = cob.total >= 0.985;
  $('rotaAviso').textContent = 'Nesta altura, uma foto por setor deixa parte da avenida sem medição. Para fechar: voar mais alto (quem manda na altura é a autorização de voo) ou tirar as fotos a mais que a tabela mostra nos setores compridos. O aplicativo junta as fotos sem contar ninguém duas vezes.';
  $('rotaTab').innerHTML = '<tr><th>Setor</th><th>Piloto</th><th class="n">Comprimento</th><th class="n">Foto</th><th class="n">Latitude</th><th class="n">Longitude</th><th class="n">Proa</th></tr>' +
    r.setores.map(x => x.pontos.map((p, k) => `<tr><td>${nomeSetor(x.id)}</td><td>${esc(piloto(x.lado))}</td><td class="n">${int(x.comprimento)} m</td><td class="n">${k + 1} de ${x.fotos}</td><td class="n">${p.lat.toFixed(6)}</td><td class="n">${p.lon.toFixed(6)}</td><td class="n">${Math.round(p.proa)}°</td></tr>`).join('')).join('');
  const total = r.setores.reduce((s, x) => s + x.fotos, 0);
  $('rotaResumo').textContent = total === N_SETORES ? 'Nesta altura cada setor cabe inteiro numa foto só.' : `Para cada setor caber inteiro nas suas próprias fotos, nesta altura seriam ${total} fotos por rodada. A tabela mostra os pontos.`;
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
    pilotos: LADOS.map(L => ({ lado: L.id, nome: L.nome, drone: L.drone, piloto: nomePiloto(L.id), setores: L.setores })),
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

// A medição de cada setor, para o relatório e a publicação: piloto, hora, foto e situação.
function medicoesDa(r) {
  return [...LADOS[0].setores, ...LADOS[1].setores].map(id => {
    const L = ladoDoSetor(id), f = r.vaga.get(id) || null, v = r.calc ? r.calc.resumo.setores[id] : null;
    const inteira = Boolean(r.calc && r.calc.inteiras.has(id));
    const situacao = !f ? 'pendente' : f.situacao !== 'contada' ? 'sem contar' : inteira ? 'foto inteira' : v && v.cobertura < 0.995 ? 'parcial' : 'medido';
    const fora = r.calc && situacao !== 'pendente' ? Math.round(100 * r.calc.doOutroPiloto[id]) / 100 : 0;       // parte da área medida pela foto do outro piloto
    const man = f && manualVale(f) ? { manual: { valor: f.manual.valor, auto: Math.round(autoDaFoto(f)), hora: horaSeg(f.manual.quando), origem: f.manual.origem, obs: f.manual.obs || '' } } : {};
    return { setor: id, nome: nomeSetor(id), lado: L.id, piloto: nomePiloto(L.id), hora: f && horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '', arq: f ? f.d.arquivo : '', aeronave: f ? nomeDrone(chaveDrone(f)) : '', situacao, do_outro_piloto: fora, ...man };
  });
}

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
      return (res = { ok: false, texto: indice.teste ? 'O link de resultados tem rodadas de teste. Tire as rodadas de teste do link (botão "Zerar o teste") antes de publicar a operação oficial.' : 'O link de resultados já tem rodadas oficiais. Para publicar, o tipo de operação no Cadastro tem que ser "oficial".' });
    }
    if (indice.rodadas.some(p => p.t0 <= r.fim && p.t1 >= r.ini)) { publicado = { ...indice, gravou: publicado.gravou }; gravar('central-pub', publicado); return (res = { ok: false, texto: 'Esta rodada já estava publicada.' }); }
    // 2. a rodada, com número e selo encadeado na anterior
    const ult = indice.rodadas[indice.rodadas.length - 1];
    const n = ult ? ult.n + 1 : 1, agora = Date.now();
    const porFoto = r.calc.porFoto;
    const fotosRod = [...r.fotos].sort((a, b) => (a.setor || 99) - (b.setor || 99) || tempo(a) - tempo(b)).map(f => {
      const u = porFoto.get(f.id);
      const situacao = f.descartada ? 'descartada pelo operador' : f.situacao !== 'contada' ? 'não foi contada' : !f.setor && !f.pose ? 'sem setor' : !u || !u.partes ? 'coberta por outra foto melhor' : 'usada';
      return { arq: f.d.arquivo, aeronave: nomeDrone(chaveDrone(f)), lado: f.lado || '', piloto: f.lado ? nomePiloto(f.lado) : '', setor: f.setor ? nomeSetor(f.setor) : f.extra ? 'a mais' : '', hora: horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '', camera: lente(f.d),
        altura: f.pose ? Math.round(f.pose.h) : (f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) : 0),
        quadras: u ? [...u.setores].sort((a, b) => a - b) : [], cabecas: u ? Math.round(u.cabecas) : 0, situacao, selo: f.d.sha256 ? f.d.sha256.slice(0, 16) : '', ...(manualVale(f) ? { manual: f.manual.valor } : {}) };
    });
    const aeronaves = r.lados.filter(L => L.chaves.length).map(L => {            // um registro por lado que teve foto
      const todas = r.fotos.filter(f => f.lado === L.id);
      return { nome: L.drones.join(', ') || L.drone, piloto: nomePiloto(L.id), faixa: L.id === 'MASP' ? 'lado MASP' : 'lado Alameda Santos', camera: lente((todas[0] || {}).d || {}), fotos: todas.length, usadas: todas.filter(f => (porFoto.get(f.id) || {}).partes > 0).length };
    });
    const lados = r.lados.map(L => ({ id: L.id, nome: L.nome, piloto: nomePiloto(L.id), drone: L.drones.join(', ') || L.drone, setores: L.setores, medidos: L.medidos, pendentes: L.pendentes.map(nomeSetor),
      central: Math.round(L.sub.central), min: Math.round(L.sub.minimo), max: Math.round(L.sub.maximo), cobertura: Math.round(L.sub.cobertura * 10000) / 10000 }));
    const rod = await paraPainel(n, (r.ini + r.fim) / 2, r.calc, ult ? ult.selo : '', {
      situacao: 'preliminar', teste, completa: r.completa, ini: isoBrasilia(r.ini), fim: isoBrasilia(r.fim), lados, medicoes: medicoesDa(r), aeronaves, fotos: fotosRod,
      encaixe: { versao: planta.geo.versao, ...cfg.encaixe }, origem: 'Central de operação ' + VERSAO, motor: MOTOR_V, correcoes: r.corrigidas.length,
    });
    const arquivo = `rodadas/rodada-${doisDig(n)}-${rod.selo.slice(0, 8)}.json`;
    indice.rodadas.push({ n, hora: rod.hora, t0: r.ini, t1: r.fim, total: rod.total, situacao: rod.situacao, pendentes: r.pendentes.length, selo: rod.selo, selo_anterior: rod.selo_anterior, arquivo, publicada_em: agora });
    Object.assign(indice, { versao: 1, evento: cfg.evento, simulado: false, teste, gerado_em: isoBrasilia(agora), origem: 'Central de operação ' + VERSAO });
    if (teste) delete indice.proxima;
    else { const h = new Date(r.fim - 3 * 3600000).getUTCHours(); indice.proxima = isoBrasilia(r.fim + (h >= 22 || h < 1 ? 20 : 40) * 60000); }   // contrato: 40 min, e 20 min entre 22h e 1h
    // 3. grava a rodada e o índice num envio só
    res = await gravarArquivos([{ caminho: arquivo, texto: JSON.stringify(rod) }, { caminho: 'publicado.json', texto: JSON.stringify(indice) }], `Rodada ${n} publicada pela Central de operação`);
    if (res.ok) {
      publicado = { ...indice, gravou: true }; gravar('central-pub', publicado);
      res.texto = `Rodada ${n} publicada às ${hora(agora)}${r.completa ? '' : ', parcial (' + plural(r.pendentes.length, 'setor pendente', 'setores pendentes') + ')'}. O link de resultados mostra em cerca de um minuto.`;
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
// Com a opção ligada no Cadastro: publica sozinho a rodada que ficou completa (os 18 setores com foto contada).
async function publicarSozinho() {
  if (!cfg.sozinho || !ligada) return;
  for (const r of rodadas) if (r.calc && !r.pub && !r.aContar && r.completa) await publicarRodada(r);
}
// Só para os testes: tira do link de resultados as rodadas publicadas. Na operação oficial o histórico não se apaga.
// Devolve o texto do que aconteceu.
async function despublicar() {
  const atual = await lerJson('publicado.json');
  if (!atual.ok) return atual.texto;
  const rods = atual.existe && Array.isArray(atual.json.rodadas) ? atual.json.rodadas : [];
  if (!rods.length) { publicado = { rodadas: [], gravou: publicado.gravou }; gravar('central-pub', publicado); organizar(); desenhar(); return 'Não há rodadas publicadas no link de resultados.'; }
  if (!atual.json.teste) return 'As rodadas publicadas são da operação oficial. O histórico oficial não se apaga.';
  const r = await gravarArquivos([{ caminho: 'publicado.json', texto: JSON.stringify(indiceVazio()) }, ...rods.filter(x => /^rodadas\/[\w.-]+\.json$/.test(x.arquivo || '')).map(x => ({ caminho: x.arquivo, apagar: true }))], 'Rodadas de teste tiradas do link de resultados');
  if (r.ok) { publicado = { rodadas: [], gravou: true }; gravar('central-pub', publicado); organizar(); desenhar(); }
  return r.ok ? `${plural(rods.length, 'rodada de teste tirada', 'rodadas de teste tiradas')} do link às ${hora(Date.now())}. O link volta a mostrar a demonstração em cerca de um minuto.` : r.texto;
}
// Apaga deste aparelho as fotos importadas, as contagens e os cartões. O cadastro fica.
function zerarAparelho() {
  motor.parar(); fotos.length = 0; lotes.length = 0; seq = 0; nLote = 0; selecionada = null; faltaAlvo = null; limpaRed();
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharCadastroAchadas(); carga(null);
  $('pubAviso').hidden = true;
  $('fotosSub').textContent = 'Toque numa foto para ver os dados dela.';
}

// ---------- telas: relatórios
function dadosDoLote(l) {
  const fs = fotos.filter(f => f.lote === l.id);
  const drones = [...new Set(fs.map(f => nomeDrone(chaveDrone(f))))];
  const tempos = fs.map(f => f.d.quando).filter(t => t !== null).sort((a, b) => a - b);
  const contadas = fs.filter(f => f.situacao === 'contada');
  const origem = l.origem === 'pasta' ? 'pasta ' + (l.pasta || 'escolhida') : l.origem === 'arrastadas' ? 'fotos arrastadas' : l.origem === 'ponto' ? 'foto escolhida para um setor' : 'fotos escolhidas';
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
  const comHora = rodadas.map((r, ri) => [r, ri]).filter(([r]) => r.ini !== null).reverse();        // a mais nova em cima
  $('relRodadas').innerHTML = !comHora.length ? '<p class="vazio">Nenhuma rodada ainda.</p>' :
    '<table class="tab-rel"><tr><th>Rodada</th><th>Tipo</th><th class="n">Setores com foto</th><th class="n">Público</th><th>Publicação</th><th></th></tr>' + comHora.map(([r, ri]) =>
      `<tr><td>${esc(r.titulo)}</td><td>${r.completa ? 'completo' : 'parcial'}</td><td class="n">${r.medidos} de ${N_SETORES}</td><td class="n">${r.calc ? cem(r.calc.resumo.total.central) : '—'}</td><td>${r.pub ? 'rodada ' + r.pub.n + ' no link' : 'não publicada'}</td><td><button type="button" class="bt" data-relatorio="${ri}">Abrir o relatório</button></td></tr>`).join('') + '</table>';
}
const cabRelatorio = (titulo, agora) => `
    <div class="r-marca">${esc(cfg.empresa || 'MKAS Drone')}</div>
    <h2>${titulo}</h2>
    <div class="r-sub">${esc(cfg.evento)}${cfg.contratante ? ' · Contratante: ' + esc(cfg.contratante) : ''} · ${cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste'}</div>
    <div class="r-sub">Emitido em ${dia(agora)}, às ${hora(agora)}, pela Central de operação ${VERSAO}.</div>`;
const notaMetodo = () => `<div class="r-nota">Público pelo método de Jacobs sobre a planta do evento. Cada foto entra no seu lugar pelo GPS, e o lado de cada piloto é medido pelas fotos dele: cada setor pela foto dele e, onde ela não alcança, pela foto vizinha do mesmo piloto. A foto do outro piloto só entra no pedaço que as dele não alcançam (setor comprido demais para uma foto), e isso fica escrito na situação do setor. Cada pedaço da avenida usa uma foto só: os setores não se sobrepõem nem são contados duas vezes. Setor sem foto fica pendente e não entra na soma. Foto sem GPS na avenida vale pela contagem da foto inteira no setor em que foi colocada. A coluna "Pessoas contadas" de cada foto traz as pessoas dentro do setor dela (ou a foto inteira, se ela está fora da planta). A contagem automática de uma foto pode ser corrigida à mão pelo operador: o número digitado passa a valer, e o setor sai marcado, com o número automático, a hora e a origem da correção.${cfg.tipo === 'teste' ? ' <b>Operação de teste:</b> não é a estimativa oficial de público do evento.' : ''}</div>`;

// Relatório de uma rodada, completo (18 setores) ou parcial (com setores pendentes): os dois pilotos e os setores de cada um.
function montarRelatorioRodada(r) {
  const agora = Date.now(), med = medicoesDa(r), t = r.calc ? r.calc.resumo.total : null;
  const situacaoTxt = { pendente: '<b>pendente</b>', parcial: 'medido em parte', 'foto inteira': 'medido pela foto inteira', 'sem contar': 'foto sem contar', medido: 'medido' };
  const linhaSetor = m => {
    const v = r.calc ? r.calc.resumo.setores[m.setor] : null, st = planta ? planta.setores.find(x => x.id === m.setor) : null, tem = v && v.area_medida > 0;
    return `<tr><td>${m.nome}</td><td>${st ? esc(st.trecho) : ''}</td><td class="q">${m.hora || '—'}</td><td class="q">${esc(m.arq) || '—'}</td><td class="n">${tem ? cem(v.central) : '—'}</td><td class="n">${tem ? cem(v.minimo) : '—'}</td><td class="n">${tem ? cem(v.maximo) : '—'}</td><td class="n">${tem ? dec(v.densidade, 2) : '—'}</td><td class="n">${tem ? pct(v.ocupacao) : '—'}</td><td class="n">${v ? pct(v.cobertura) : '—'}</td><td>${situacaoTxt[m.situacao]}${m.do_outro_piloto >= 0.02 ? `; ${Math.round(100 * m.do_outro_piloto)}% da área pela foto do outro piloto` : ''}${m.manual ? `; <b>contagem corrigida à mão</b> (automática: ${int(m.manual.auto)})` : ''}</td></tr>`;
  };
  $('relatorio').innerHTML = cabRelatorio(`Relatório ${r.completa ? 'completo' : 'parcial'} da rodada`, agora) + `
    <div class="r-sub"><b>${esc(r.titulo)}</b> · fotos das ${horaSeg(r.ini)} às ${horaSeg(r.fim)} · ${r.pub ? `publicada no link de resultados como rodada ${r.pub.n}, selo ${esc(r.pub.selo.slice(0, 16))}` : 'ainda não publicada'}</div>
    ${r.completa ? '' : `<div class="r-nota"><b>Relatório parcial.</b> ${r.pendentes.length ? `${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}: ${esc(textoPendentes(r))}.` : 'Há fotos ainda sem contar.'} O total abaixo soma só o que foi medido.</div>`}
    <h3>Resumo da rodada</h3>
    <div class="r-resumo">
      <div><b>${t ? cem(t.central) : '—'}</b>público estimado, soma dos dois pilotos</div>
      <div><b>${t ? cem(t.minimo) + ' a ' + cem(t.maximo) : '—'}</b>mínimo e máximo</div>
      ${r.lados.map(L => `<div><b>${L.sub ? cem(L.sub.central) : '—'}</b>${esc(piloto(L.id))} · ${L.nome}</div>`).join('')}
      <div><b>${r.medidos} de ${N_SETORES}</b>setores com foto contada</div>
      <div><b>${t ? pct(t.cobertura) : '—'}</b>da área de público medida</div>
      ${r.corrigidas.length ? `<div><b>${r.corrigidas.length}</b>${r.corrigidas.length === 1 ? 'setor com a contagem corrigida à mão' : 'setores com a contagem corrigida à mão'}</div>` : ''}
    </div>
    ${r.lados.map(L => `
    <div class="r-bloco"><h3>${esc(L.drones.join(', ') || L.drone)} · Piloto: ${esc(piloto(L.id))} · ${L.nome} · ${L.medidos} de ${L.setores.length} setores</h3>
    <table><tr><th>Setor</th><th>Trecho</th><th>Hora da medição</th><th>Foto</th><th class="n">Público</th><th class="n">Mínimo</th><th class="n">Máximo</th><th class="n">Pessoas por m²</th><th class="n">Lotação</th><th class="n">Área medida</th><th>Situação</th></tr>
    ${med.filter(m => m.lado === L.id).map(linhaSetor).join('')}
    <tr><td colspan="4"><b>Subtotal ${L.nome} (${esc(piloto(L.id))})</b></td><td class="n"><b>${L.sub ? cem(L.sub.central) : '—'}</b></td><td class="n">${L.sub ? cem(L.sub.minimo) : '—'}</td><td class="n">${L.sub ? cem(L.sub.maximo) : '—'}</td><td></td><td></td><td class="n">${L.sub ? pct(L.sub.cobertura) : '—'}</td><td>${L.pendentes.length ? plural(L.pendentes.length, 'pendente', 'pendentes') : 'completo'}</td></tr></table></div>`).join('')}
    <div class="r-bloco"><h3>Total consolidado</h3>
    <table><tr><th>Lado</th><th>Piloto</th><th>Aeronave</th><th class="n">Setores</th><th class="n">Público</th><th class="n">Mínimo</th><th class="n">Máximo</th><th class="n">Área medida</th></tr>
    ${r.lados.map(L => `<tr><td>${L.nome}</td><td>${esc(piloto(L.id))}</td><td>${esc(L.drones.join(', ') || L.drone)}</td><td class="n">${L.medidos} de ${L.setores.length}</td><td class="n">${L.sub ? cem(L.sub.central) : '—'}</td><td class="n">${L.sub ? cem(L.sub.minimo) : '—'}</td><td class="n">${L.sub ? cem(L.sub.maximo) : '—'}</td><td class="n">${L.sub ? pct(L.sub.cobertura) : '—'}</td></tr>`).join('')}
    <tr><td colspan="3"><b>Total dos dois pilotos</b></td><td class="n"><b>${r.medidos} de ${N_SETORES}</b></td><td class="n"><b>${t ? cem(t.central) : '—'}</b></td><td class="n">${t ? cem(t.minimo) : '—'}</td><td class="n">${t ? cem(t.maximo) : '—'}</td><td class="n">${t ? pct(t.cobertura) : '—'}</td></tr></table></div>
    ${r.corrigidas.length ? `<div class="r-bloco"><h3>Correções manuais</h3>
    <table><tr><th>Setor</th><th>Foto</th><th class="n">Contagem automática</th><th class="n">Corrigida para</th><th>Hora da correção</th><th>Origem</th><th>Observação</th></tr>
    ${r.corrigidas.map(({ setor, foto: f }) => `<tr><td>${nomeSetor(setor)}</td><td class="q">${esc(f.d.arquivo)}</td><td class="n">${int(autoDaFoto(f))}</td><td class="n"><b>${int(f.manual.valor)}</b></td><td class="q">${dia(f.manual.quando)}, ${horaSeg(f.manual.quando)}</td><td>${esc(f.manual.origem)}</td><td>${esc(f.manual.obs || '')}</td></tr>`).join('')}</table></div>` : ''}
    ${r.calc && r.calc.resumo.alertas.length ? `<h3>Alertas</h3><table><tr><th>Nível</th><th>O quê</th></tr>${r.calc.resumo.alertas.map(a => `<tr><td>${a.nivel === 'critico' ? 'Crítico' : 'Atenção'}</td><td>${esc(textoAlerta(a))}</td></tr>`).join('')}</table>` : ''}
    <h3>Fotos da rodada</h3>
    <table><tr><th>Setor</th><th>Piloto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th class="n">Pessoas contadas</th><th>Observações</th><th>Selo</th></tr>${[...r.fotos].sort((a, b) => (a.setor || 99) - (b.setor || 99) || tempo(a) - tempo(b)).map(f =>
      `<tr><td class="q">${f.descartada ? '—' : f.setor ? nomeSetor(f.setor) : f.extra ? 'a mais' : 'sem setor'}</td><td class="q">${f.lado ? esc(piloto(f.lado)) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td class="n">${f.situacao === 'contada' ? int(oficial(f)) + (manualVale(f) ? ' (manual)' : '') : '—'}</td><td>${esc([f.descartada ? 'descartada' : '', f.situacao === 'erro' ? 'não contou' : '', f.situacao !== 'contada' && f.situacao !== 'erro' && !f.descartada ? 'sem contar' : '', ...f.d.avisos].filter(Boolean).join('; '))}</td><td class="mono">${f.d.sha256 ? f.d.sha256.slice(0, 12) : '—'}</td></tr>`).join('')}</table>
    ${notaMetodo()}
    <div class="r-assina"><div>${esc(piloto('MASP'))}<br>Piloto · Drone 01 · lado MASP</div><div>${esc(piloto('Al. Santos'))}<br>Piloto · Drone 02 · lado Alameda Santos</div><div>Analista de processamento</div></div>`;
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
  $('relatorio').innerHTML = cabRelatorio('Relatório geral da operação', agora) + notaMetodo() + `
    <h3>Resumo</h3>
    <div class="r-resumo">
      <div><b>${int(comHora.length)}</b>rodadas</div>
      <div><b>${int(comHora.filter(r => r.completa).length)}</b>rodadas completas (18 setores)</div>
      <div><b>${int(comHora.filter(r => r.pub).length)}</b>rodadas publicadas</div>
      <div><b>${int(lotes.length)}</b>cartões baixados</div>
      <div><b>${int(fotos.length)}</b>fotos importadas</div>
      <div><b>${int(contadas.length)}</b>fotos contadas</div>
      <div><b>${int(fotos.filter(manualVale).length)}</b>fotos com a contagem corrigida à mão</div>
      <div><b>${tempos.length ? hora(tempos[0]) + ' a ' + hora(tempos.at(-1)) : '—'}</b>${tempos.length ? 'período das fotos, ' + dia(tempos[0]) + (dia(tempos.at(-1)) !== dia(tempos[0]) ? ' a ' + dia(tempos.at(-1)) : '') : 'sem horário gravado'}</div>
    </div>
    <h3>Pilotos e setores</h3>
    <table><tr><th>Aeronave</th><th>Piloto</th><th>Responsabilidade</th><th class="n">Setores</th><th>Quais</th></tr>${LADOS.map(L => `<tr><td>${L.drone}</td><td>${esc(piloto(L.id))}</td><td>${L.nome}</td><td class="n">${L.setores.length}</td><td>${nomeSetor(L.setores[0])} a ${nomeSetor(L.setores.at(-1))}</td></tr>`).join('')}</table>
    <h3>Equipe técnica</h3>
    <table><tr><th>Função</th><th>Nome</th><th>Registro ou observação</th></tr>${cfg.equipe.map(p => `<tr><td>${esc(p.funcao)}</td><td>${esc(p.nome) || 'a cadastrar'}</td><td>${esc(p.obs)}</td></tr>`).join('')}</table>
    <h3>Aeronaves</h3>
    <table><tr><th>Aeronave</th><th>Modelo</th><th>Número de série</th><th>Função</th><th class="n">Fotos usadas</th></tr>${cfg.aeronaves.map(a => `<tr><td>${esc(a.apelido)}</td><td>${esc(a.modelo)}</td><td class="mono">${esc(a.serie) || 'a cadastrar'}</td><td>${esc(a.funcao)}</td><td class="n">${int(usadas.get(a.apelido) || 0)}</td></tr>`).join('')}
    ${[...usadas].filter(([n]) => !cfg.aeronaves.some(a => a.apelido === n)).map(([n, q]) => `<tr><td colspan="4">${esc(n)} (fora do cadastro)</td><td class="n">${int(q)}</td></tr>`).join('')}</table>
    <h3>Público por rodada</h3>
    ${comHora.length ? `<table><tr><th>Rodada</th><th class="n">Público (soma dos dois pilotos)</th><th class="n">Mínimo</th><th class="n">Máximo</th>${LADOS.map(L => `<th class="n">${esc(piloto(L.id))} · ${L.curto}</th>`).join('')}<th class="n">Setores com foto</th><th>Pendentes</th><th class="n">Área medida</th><th>Publicação</th></tr>${comHora.map(r => {
      const t = r.calc ? r.calc.resumo.total : null;
      return `<tr><td>${esc(r.titulo)}</td><td class="n">${t ? cem(t.central) : '—'}</td><td class="n">${t ? cem(t.minimo) : '—'}</td><td class="n">${t ? cem(t.maximo) : '—'}</td>${r.lados.map(L => `<td class="n">${L.sub ? cem(L.sub.central) : '—'}<br><span class="nota">${L.medidos} de ${L.setores.length}</span></td>`).join('')}<td class="n">${r.medidos} de ${N_SETORES}</td><td>${r.pendentes.length ? esc(r.pendentes.map(nomeSetor).join(', ')) : 'nenhum'}</td><td class="n">${t ? pct(t.cobertura) : '—'}</td><td>${r.pub ? `rodada ${r.pub.n}, selo ${esc(r.pub.selo.slice(0, 12))}` : t ? 'não publicada' : 'sem setor medido'}</td></tr>`;
    }).join('')}</table>` : '<p>Nenhuma rodada com horário.</p>'}
    ${fotos.some(f => (f.correcoes || []).length) ? `<h3>Correções manuais (registro completo)</h3>
    <table><tr><th>Quando</th><th>Rodada</th><th>Foto</th><th>Setor</th><th>O que foi feito</th><th class="n">Automática na hora</th><th>Origem</th><th>Vale agora?</th></tr>${fotos.flatMap(f => (f.correcoes || []).map(c => [c, f])).sort((a, b) => a[0].quando - b[0].quando).map(([c, f]) => { const r = rodadaDe(f), ultima = f.correcoes.at(-1) === c; return `<tr><td class="q">${dia(c.quando)}, ${horaSeg(c.quando)}</td><td class="q">${r && r.ini !== null ? hora(r.ini) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${c.setor ? nomeSetor(c.setor) : 'foto inteira'}</td><td>${c.acao === 'restaurada' ? `restaurada a automática (a correção era ${int(c.anterior)})` : `corrigida para <b>${int(c.valor)}</b>`}</td><td class="n">${int(c.auto)}</td><td>${esc(c.origem || '')}${c.obs ? ' · ' + esc(c.obs) : ''}</td><td>${ultima && c.acao === 'corrigida' ? (manualVale(f) ? 'sim' : 'não (a foto mudou de setor ou foi descartada)') : ultima ? 'vale a automática' : 'substituída'}</td></tr>`; }).join('')}</table>` : ''}
    <h3>Cartões baixados</h3>
    ${lotes.length ? tabelaCartoes('') : '<p>Nenhum cartão baixado.</p>'}
    <h3>Fotos</h3>
    ${fotos.length ? `<table><tr><th>Rodada</th><th>Setor</th><th>Piloto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th class="n">Pessoas contadas</th><th>Observações</th><th>Selo</th></tr>${rodadas.map(r => [...r.fotos].sort((a, b) => (a.setor || 99) - (b.setor || 99) || (tempo(a) ?? 0) - (tempo(b) ?? 0)).map(f =>
      `<tr><td>${r.ini === null ? 'sem horário' : hora(r.ini)}</td><td class="q">${f.descartada ? '—' : f.setor ? nomeSetor(f.setor) : f.extra ? 'a mais' : 'sem setor'}</td><td class="q">${f.lado ? esc(piloto(f.lado)) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? hora(horaFoto(f)) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td class="n">${f.situacao === 'contada' ? int(oficial(f)) + (manualVale(f) ? ' (manual)' : '') : '—'}</td><td>${esc([f.descartada ? 'descartada' : '', f.situacao === 'erro' ? 'não contou' : '', f.situacao !== 'contada' && f.situacao !== 'erro' && !f.descartada ? 'sem contar' : '', ...f.d.avisos].filter(Boolean).join('; '))}</td><td class="mono">${selo(f)}</td></tr>`).join('')).join('')}</table>` : '<p>Nenhuma foto importada.</p>'}
    <div class="r-assina"><div>Coordenador geral da operação</div><div>${esc(piloto('MASP'))}<br>Piloto · Drone 01</div><div>${esc(piloto('Al. Santos'))}<br>Piloto · Drone 02</div></div>`;
}
// Abre o relatório geral (true), o de uma rodada (a própria rodada) ou volta para a lista (false).
function abrirRelatorio(qual) {
  if (qual === true) montarRelatorio(); else if (qual) montarRelatorioRodada(qual);
  $('relLista').hidden = Boolean(qual); $('relVisao').hidden = !qual;
  if (qual) scrollTo({ top: 0 });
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
  const rel = e.target.closest('[data-relatorio]');
  if (rel) { const r = rodadas[+rel.dataset.relatorio]; irPara('relatorios'); abrirRelatorio(r); return; }
  const cad = e.target.closest('[data-cadastrar]');
  if (cad) {
    const [serie, apelidoAlvo] = cad.dataset.cadastrar.split('|');
    const a = cfg.aeronaves.find(a => a.apelido === apelidoAlvo && !a.serie.trim());
    if (a) { a.serie = serie; desenharCadastro(); mudouCadastro(); }
    return;
  }
  const falta = e.target.closest('[data-setor]');
  if (falta) {                                   // setor pendente: escolher a foto dele à mão
    const [ri, id] = falta.dataset.setor.split('|');
    faltaAlvo = { quando: rodadas[+ri].ini, setor: +id };
    $('entFalta').click();
    return;
  }
  const abrir = e.target.closest('[data-abrir]');
  if (abrir) {
    const antes = selecionada;
    selecionada = fotos.find(f => f.id === +abrir.dataset.abrir) || null;
    if (antes !== selecionada) corrAberta = false;
    if (antes && antes !== selecionada && !semBanco) antes.red = null;       // o mapa da foto anterior sai da memória; continua no banco
    if (selecionada && selecionada.situacao === 'espera') { selecionada.situacao = 'fila'; processarFila(); }
    desenhar(); desenharDetalhe();
    if (matchMedia('(max-width: 979px)').matches) $('tDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
$('btCalor').onclick = () => { calor = !calor; $('btCalor').textContent = 'Mapa de calor: ' + (calor ? 'ligado' : 'desligado'); $('btCalor').setAttribute('aria-pressed', calor); desenharDetalhe(); };
$('btPontos').onclick = () => { marcas = !marcas; $('btPontos').textContent = 'Marcações: ' + (marcas ? 'ligadas' : 'desligadas'); $('btPontos').setAttribute('aria-pressed', marcas); desenharDetalhe(); };
$('btCorrigir').onclick = () => {
  const f = selecionada;
  if (!f) return;
  corrAberta = true; $('corrErro').textContent = '';
  $('corrValor').value = manualVale(f) ? f.manual.valor : '';
  $('corrObs').value = manualVale(f) ? f.manual.obs || '' : '';
  if (manualVale(f) && [...$('corrOrigem').options].some(o => o.value === f.manual.origem)) $('corrOrigem').value = f.manual.origem;
  desenharCorrecao(); $('corrValor').focus();
};
$('btCorrCancelar').onclick = () => { corrAberta = false; desenharCorrecao(); };
$('corrForm').onsubmit = e => { e.preventDefault(); salvarCorrecao(); };
$('btRestaurar').onclick = restaurarAutomatica;
$('btRecorte').onclick = baixarRecorte;
$('btRecontar').onclick = () => { if (selecionada) recontar([selecionada]); };
$('btRecontarAntigas').onclick = () => recontar(fotos.filter(f => MOTOR_V && f.motorV !== MOTOR_V));
$('btGrade').onclick = () => { grade = !grade; $('btGrade').textContent = 'Planta sobre a foto: ' + (grade ? 'ligada' : 'desligada'); $('btGrade').setAttribute('aria-pressed', grade); desenharDetalhe(); };
$('btDescartar').onclick = () => {
  if (!selecionada) return;
  selecionada.descartada = !selecionada.descartada;
  if (!selecionada.descartada && selecionada.arq && (selecionada.pessoas === null || selecionada.semMapa)) { selecionada.situacao = 'fila'; processarFila(); }
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
};
// O operador escolhe o setor da foto. Ela toma o lugar de outra que tenha sido posta à mão no mesmo setor.
$('selSetor').onchange = e => {
  const f = selecionada, id = parseInt(e.target.value, 10) || null;
  if (!f) return;
  const r = rodadaDe(f);
  if (id && r) for (const o of r.fotos) if (o !== f && o.setorManual === id) o.setorManual = null;
  f.setorManual = id;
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
$('cadTipo').onchange = e => { cfg.tipo = e.target.value === 'oficial' ? 'oficial' : 'teste'; mudouCadastro(); };
$('cadSozinho').onchange = e => { cfg.sozinho = e.target.checked; mudouCadastro(); };
$('cadRapida').onchange = e => { cfg.rapida = e.target.checked; mudouCadastro(); if (motor.estado.fase === 'pronto') motor.muda({}); };
$('cadAlturaRota').onchange = e => { cfg.altura_rota = numero(e.target.value, [30, 150], 120); e.target.value = cfg.altura_rota; mudouCadastro(); if (motor.estado.fase === 'pronto') motor.muda({}); };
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
addEventListener('beforeprint', () => { if ($('relVisao').hidden) { irPara('relatorios'); abrirRelatorio(true); } });
// Botões de dois toques: o primeiro arma, o segundo (em até 8 segundos) confirma.
function doisToques(botao, textoArmado, onde, fazer, travado = () => false) {
  let armado = 0;
  const normal = botao.textContent;
  botao.onclick = async () => {
    if (Date.now() - armado > 8000) {
      const vez = armado = Date.now(); botao.textContent = textoArmado; onde.textContent = 'Toque de novo para confirmar.';
      setTimeout(() => { if (armado === vez) { armado = 0; botao.textContent = normal; onde.textContent = ''; } }, 8000);
      return;
    }
    armado = 0; botao.textContent = normal; botao.disabled = true;
    try { onde.textContent = 'Um instante'; onde.textContent = await fazer(); } catch (e) { onde.textContent = 'Não consegui: ' + String(e && e.message || e); } finally { botao.disabled = travado(); }
  };
}
// O histórico da operação oficial não se apaga pelo aplicativo: é dele que sai o relatório final.
const temOficial = () => publicado.rodadas.length > 0 && !publicado.teste;
const AVISO_OFICIAL = 'Há rodadas oficiais publicadas. O histórico deste aparelho não se apaga por aqui.';
doisToques($('btZerar'), 'Confirmar: apagar tudo', $('zerarTxt'), async () => { if (temOficial()) return AVISO_OFICIAL; zerarAparelho(); return 'Apagado.'; });
doisToques($('btDespublicar'), 'Confirmar: tirar do link', $('despubTxt'), despublicar, () => !ligada);
// Zerar o teste: apaga as fotos e contagens deste aparelho e tira do link as rodadas de teste publicadas. Só existe no modo teste.
doisToques($('btReset'), 'Confirmar: zerar o teste', $('resetTxt'), async () => {
  if (cfg.tipo !== 'teste') return 'Só dá para zerar no modo teste.';
  if (temOficial()) return AVISO_OFICIAL;
  zerarAparelho();
  if (!ligada) return 'Teste zerado neste aparelho.' + (publicado.rodadas.length ? ' As rodadas de teste continuam no link de resultados: ligue a chave no Cadastro para tirar.' : '');
  const t = await despublicar();
  return 'Teste zerado neste aparelho. ' + t;
});

// ---------- partida
addEventListener('hashchange', () => irPara(location.hash.slice(1)));
if (CELULAR) { $('avisoLento').hidden = false; $('avisoLento').textContent = 'No celular a leitura dos dados da foto é na hora, mas a contagem é pesada e pode não terminar. Para contar, abra no computador.'; }
window.central = { fotos, lotes, cfg, get rodadas() { return rodadas; }, get planta() { return planta; }, get publicado() { return publicado; }, motor, oficial, autoDaFoto, manualVale, escalaDaFoto, somaProj, get motorV() { return MOTOR_V; } };
salvarCfg();
organizar(); desenhar(); desenharCadastro(); irPara(location.hash.slice(1)); conferirLigacao();
if (fotos.length) $('fotosSub').textContent = `${plural(fotos.length, 'foto guardada', 'fotos guardadas')} do histórico deste aparelho. Toque numa foto para ver os dados dela.`;
carregarPlanta(import.meta.url).then(p => {
  const certo = p.setores.length === N_SETORES && LADOS.every(L => L.setores.every((id, k) => { const st = p.setores.find(x => x.id === id); return st && st.lado === L.id && (k === 0 || st.s_ini > p.setores.find(x => x.id === L.setores[k - 1]).s_ini); }));
  if (!certo) throw new Error('os setores da planta não batem com os do aplicativo');
  planta = p;
  if (motor.estado.fase === 'pronto') motor.muda({});          // refaz a conta do tempo, agora com a planta
  return refazerEncaixe();
}).catch(e => {
  planta = null;
  $('avisoPlanta').hidden = false;
  $('avisoPlanta').textContent = 'A planta do evento não carregou (' + String(e && e.message || e) + '). As fotos são contadas, mas o público por setor só sai com a planta. Recarregue a página com internet.';
  organizar(); desenhar();
});
// Para diagnóstico: ?nucleos=1 força um núcleo só; ?semgpu=1 não usa a placa de vídeo.
const par = new URLSearchParams(location.search);
const opcoesMotor = { nucleos: parseInt(par.get('nucleos'), 10) || 0, semGpu: par.has('semgpu') };
motor.opcoes = opcoesMotor;
prepararInstalacao().then(vaiRecarregar => {
  if (vaiRecarregar) return;
  if (!CELULAR) { motor.ligar(opcoesMotor).catch(() => {}); return; }
  // no celular o motor (86 MB) só é baixado se a pessoa tocar numa foto para contar
  $('motorTxt').textContent = 'Leitura dos dados da foto pronta. O motor de contagem, de 87 MB, só é baixado se você tocar numa foto para contar.';
  $('motorBarra').hidden = true; $('estado').className = 'estado ok'; $('estadoTxt').textContent = 'Leitura de dados pronta';
});
