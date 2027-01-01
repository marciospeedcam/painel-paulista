// Central de operação (link do operador).
// Carrega o cartão do drone, lê os dados de dentro das fotos, conta as pessoas, encaixa cada foto na planta pelo GPS,
// calcula o público pelo método de Jacobs, organiza os 18 setores pelos dois pilotos e publica a rodada no link de resultados.
import { lerFoto, acertarDirecao, distanciaKm, numeroDaFoto, porNumero } from './fotos.js';
import { Motor } from './motor.js';
import { temChave, guardarChave, testar, gravarJson, lerJson, gravarArquivos } from './publicar.js';
import { carregarPlanta, poseDaFoto, reduzir, projetar, partesVistas, tracosNaFoto, rotaPorSetor, rotaPorTrecho, setorDoLado, ondeFica, ladrilhosDaArea, aberturaDaLente, CAMERAS } from './planta.js';
import { interpretar, entender, fraseDaAcao, perguntaFalta } from './observacao.js';
import { contarNoSkye, SITE as SITE_SKYE } from './segunda.js';
import { CONFIG, calcular, subtotal, paraPainel, isoBrasilia, autoNoSetor, fotosDeSobra } from './rodada.js';

const VERSAO = '0.18.0';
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
const num = (n, casas) => n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const cem = n => int(n);   // número cheio, sem arredondar, igual ao link de resultados (pedido do operador em 31/12)
const pct = x => (x >= 1.0005 ? String(Math.floor(100 * x + 1e-9)) : x >= 0.9995 ? '100' : (100 * x).toFixed(x < 0.995 ? 1 : 0).replace('.', ',')) + '%';
const dec = (x, casas = 1) => x.toFixed(casas).replace('.', ',');
const doisDig = n => String(n).padStart(2, '0');
const fuso = { timeZone: 'America/Sao_Paulo' };
const fmtHora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', ...fuso }), fmtSeg = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', ...fuso });      // criados uma vez só: criar a cada chamada deixava a tela lenta com muitas fotos
const hora = ms => fmtHora.format(new Date(ms)).replace(':', 'h');
const horaSeg = ms => fmtSeg.format(new Date(ms));
const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...fuso });
const mb = b => (b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: b < 10485760 ? 1 : 0 }) + ' MB';
const plural = (n, um, varios) => `${int(n)} ${n === 1 ? um : varios}`;

// ---------- os 18 setores da planta oficial: 10 do lado MASP e 8 do lado Alameda Santos
const N_SETORES = 18;
const LADOS = [
  { id: 'MASP', nome: 'Lado MASP', curto: 'MASP', drone: 'Drone 01', eq: 1, classe: 'l-masp', setores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { id: 'Al. Santos', nome: 'Lado Alameda Santos', curto: 'Alameda Santos', drone: 'Drone 02', eq: 2, classe: 'l-santos', setores: [11, 12, 13, 14, 15, 16, 17, 18] },
];
// ---------- como a avenida é dividida entre os dois pilotos
// Por trecho (decisão do Márcio, 27/12): cada drone voa em cima do eixo e cobre os dois lados do trecho dele. O corte fica onde os
// setores dos dois lados acabam juntos (Av. Prof. Otávio Mendes de um lado, Al. Casa Branca do outro): nenhum setor é partido ao meio.
// Por lado (até a versão 0.7): um piloto em cada lado, uma foto por setor.
const TRECHOS = [
  { id: 'T1', nome: 'Trecho 1', curto: 'Trecho 1', ruas: 'da R. Haddock Lobo à Al. Casa Branca', drone: 'Drone 01', eq: 1, classe: 'l-trecho', setores: [1, 2, 3, 4, 5, 11, 12, 13, 14, 15] },
  { id: 'T2', nome: 'Trecho 2', curto: 'Trecho 2', ruas: 'da Al. Casa Branca à Al. Joaquim Eugênio de Lima', drone: 'Drone 02', eq: 2, classe: 'l-trecho', setores: [6, 7, 8, 9, 10, 16, 17, 18] },
];
// Um piloto por vez (decisão do Márcio, 30/12): quem importa diz antes de qual piloto são as fotos, e cada piloto cobre os 18 setores.
// As fotos de um nunca entram na rodada do outro.
const SOLO = [0, 1].map(i => ({ id: 'P' + (i + 1), nome: 'Avenida inteira', curto: 'Os 18 setores', ruas: 'da R. Haddock Lobo à Al. Joaquim Eugênio de Lima', drone: 'Drone 0' + (i + 1), eq: i + 1, classe: 'l-trecho', setores: Array.from({ length: 18 }, (_, k) => k + 1) }));
const solo = () => cfg.divisao === 'solo';
const gruposDa = r => (solo() ? [SOLO[r && r.pil ? 1 : 0]] : grupos());              // os pilotos de uma rodada
const FRONTEIRA = 737;                       // metros do começo do público em que um trecho passa para o outro
const porTrecho = () => cfg.divisao !== 'lado';
const grupos = () => (solo() ? SOLO : porTrecho() ? TRECHOS : LADOS);              // os dois pilotos, cada um com os setores dele
const ladoDe = id => SOLO.find(l => l.id === id) || TRECHOS.find(l => l.id === id) || LADOS.find(l => l.id === id);
const ladoDoSetor = id => (id <= 10 ? LADOS[0] : LADOS[1]);        // o lado da avenida
const grupoDoSetor = (id, r) => gruposDa(r).find(g => g.setores.includes(id));                    // o piloto responsável
const mapaDosGrupos = r => Object.fromEntries(gruposDa(r).flatMap(g => g.setores.map(id => [id, g.id])));
// "Trecho 1, da R. Haddock Lobo à Al. Casa Branca" ou "Lado MASP"
const nomeGrupo = g => g.nome + (g.ruas ? ', ' + g.ruas : '');
// "MASP 01 a 05 e Alameda Santos 01 a 05"
const faixaSetores = ids => LADOS.map(L => ids.filter(id => L.setores.includes(id))).filter(x => x.length).map(x => nomeSetor(x[0]) + (x.length > 1 ? ' a ' + nomeSetor(x.at(-1)).slice(-2) : '')).join(' e ');
// A câmera de cada drone sai do modelo escrito no Cadastro: Drone 01 é o do primeiro grupo; Drone 02, o do segundo.
const ehModelo = (k, nome) => new RegExp((k.startsWith('mini') ? 'mini' : 'mavic') + '\\s*' + k.slice(-1), 'i').test(nome || '');          // "DJI Mavic 4 Pro", "DJI Mini 5 Pro"
const cameraDoModelo = nome => Object.keys(CAMERAS).find(k => ehModelo(k, nome)) || 'mavic3';
const cameraDoGrupo = id => CAMERAS[cameraDoModelo(cfg.aeronaves[Math.max(0, grupos().findIndex(g => g.id === id))].modelo)];
const nomeSetor = id => (id <= 10 ? 'MASP ' + doisDig(id) : 'Alameda Santos ' + doisDig(id - 10));
// "MASP 03, 04 · Alameda Santos 13" (o setor vai com o número dele dentro do lado)
const listaSetores = ids => LADOS.map(L => { const x = ids.filter(id => L.setores.includes(id)).sort((a, b) => a - b); return x.length ? L.curto + ' ' + x.map(id => nomeSetor(id).slice(-2)).join(', ') : ''; }).filter(Boolean).join(' · ');

// ---------- o que fica guardado neste aparelho (ajustes, cadastro e histórico; nunca as fotos)
const PADRAO = {
  empresa: 'MKAS Drone', evento: 'Réveillon na Paulista 2026-2027 · Av. Paulista, São Paulo', contratante: '',
  tipo: 'teste',                 // 'teste' ou 'oficial': vai junto com cada rodada publicada
  sozinho: false,                // publicar sozinho quando a rodada estiver completa
  piloto_atual: null,            // de qual piloto são as fotos que vão ser importadas (0 ou 1): quem opera escolhe antes
  fotos_piloto: [23, 20],        // um piloto por vez: fotos de uma volta na avenida inteira, do Miqueias e do Yugor (decisão do operador em 31/12, 18h13)
  divisao: 'solo',               // 'solo': um piloto por vez, cada um cobre os 18 setores; 'trecho': cada drone cobre os dois lados do trecho dele; 'lado': um drone em cada lado, uma foto por setor
  altura_rota: 60,               // altura de voo usada na tabela de pontos (60 m: pedido do operador em 31/12, 17h56; antes, 92). A contagem usa sempre a altura gravada na foto
  tempo_rodada: 5,               // minutos: tempo máximo combinado para contar as fotos de uma rodada
  rapida: false,                 // contagem rápida: menos detalhe, para a rodada caber no tempo
  filtro: true,                  // filtro de presença: a contagem só vale onde o motor reconhece gente (tira sombra, telhado, brita)
  encaixe: { decolagem: 0, ao_longo: 0, atraves: 0, giro: 0, folga: 5 },
  equipe: [
    { funcao: 'Coordenador geral da operação', nome: '', obs: '' },
    { funcao: 'Piloto de RPA · Drone 01', nome: 'Miqueias', obs: '' },             // o trecho ou o lado de cada um entra em funcoesDaDivisao
    { funcao: 'Piloto de RPA · Drone 02', nome: 'Igor', obs: '' },
    { funcao: 'Observador de voo', nome: '', obs: '' }, { funcao: 'Observador de voo', nome: '', obs: '' },
    { funcao: 'Analista de processamento', nome: '', obs: '' }, { funcao: 'Analista de processamento', nome: '', obs: '' },
  ],
  aeronaves: [
    { apelido: 'Drone 01', modelo: 'DJI Mavic 4 Pro', serie: '75MQN637AF00KF', funcao: 'principal' },          // Miqueias; série lida em 36 fotos reais (L3D-100c) em 31/12, 12h52
    { apelido: 'Drone 02', modelo: 'DJI Mini 5 Pro', serie: '98JFN6P5S022X1', funcao: 'principal' },            // Igor; série lida em 30 fotos reais (FC9313) em 31/12, 12h52
    { apelido: 'Reserva', modelo: 'DJI Mavic 3 Pro', serie: '', funcao: 'reserva técnica, pronta no local' },
  ],
};
const EVENTO_ANTIGO = 'Réveillon na Paulista 2026-2027';   // texto padrão das versões até a 0.3.1
const MODELO_ANTIGO = 'DJI Mavic 3 Pro';                   // modelo padrão dos dois drones até a versão 0.7.1 (o Márcio definiu em 27/12: Drone 01 é um Mavic 4 Pro e Drone 02 é um Mavic 2 Pro)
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
  n.divisao = c.v >= 9 && (c.divisao === 'lado' || c.divisao === 'trecho') ? c.divisao : 'solo';
  n.piloto_atual = c.piloto_atual === 0 || c.piloto_atual === 1 ? c.piloto_atual : null;
  n.fotos_piloto = [0, 1].map(i => Math.round(numero((c.fotos_piloto || [])[i], [6, 40], PADRAO.fotos_piloto[i])));
  n.altura_rota = numero(c.altura_rota, [30, 150], PADRAO.altura_rota);
  if (!(c.v >= 15)) n.altura_rota = PADRAO.altura_rota;          // 31/12, 17h56: 60 m para os dois; o que for posto à mão depois disso fica
  for (const k of Object.keys(LIMITES)) n.encaixe[k] = numero((c.encaixe || {})[k], LIMITES[k], PADRAO.encaixe[k]);
  n.equipe.forEach((p, i) => { const v = (c.equipe || [])[i] || {}; p.nome = String(v.nome || p.nome || ''); p.obs = String(v.obs || ''); });   // piloto sem nome gravado fica com o da escala
  n.aeronaves.forEach((a, i) => { const v = (c.aeronaves || [])[i] || {}; if (typeof v.modelo === 'string' && !(!(c.v >= 6) && i < 2 && v.modelo === MODELO_ANTIGO)) a.modelo = v.modelo; a.serie = String(v.serie || ''); });
  if (!(c.v >= 8)) [0, 1].forEach(i => { n.aeronaves[i].modelo = PADRAO.aeronaves[i].modelo; n.aeronaves[i].serie = PADRAO.aeronaves[i].serie; });      // séries definidas pelo Márcio em 30/12: 98JFN6P5S022X1 com o Miqueias, 75MQN637AF00KF (Mavic 4 Pro) com o Igor
  if (!(c.v >= 14)) [0, 1].forEach(i => { n.aeronaves[i].modelo = PADRAO.aeronaves[i].modelo; n.aeronaves[i].serie = PADRAO.aeronaves[i].serie; });          // as duplas de antes não valem mais: série e modelo conferidos nas fotos reais dos dois drones em 31/12
  n.tempo_rodada = numero(c.tempo_rodada, [1, 60], 5);
  n.rapida = c.rapida === true;
  n.filtro = c.filtro !== false;
  if (igual(n.aeronaves[2].serie, n.aeronaves[0].serie) || igual(n.aeronaves[2].serie, n.aeronaves[1].serie)) n.aeronaves[2].serie = '';
  n.v = 15;
  return n;
}
const cfg = arrumarCfg(ler('central-cfg'));
// A função de cada piloto e de cada drone diz o trecho (ou o lado) dele.
function funcoesDaDivisao() {
  grupos().forEach((g, i) => { const de = g.nome.toLowerCase().replace('masp', 'MASP').replace('alameda santos', 'Alameda Santos'); cfg.equipe[g.eq].funcao = `Piloto de RPA · ${g.drone} · ${de}`; cfg.aeronaves[i].funcao = 'principal, ' + de; });
}
funcoesDaDivisao();
const salvarCfg = () => gravar('central-cfg', cfg);
const nomePiloto = lado => (cfg.equipe[ladoDe(lado).eq].nome || '').trim();           // como está no cadastro (vazio, se ainda não tem)
const modeloDo = i => (cfg.aeronaves[i] && cfg.aeronaves[i].modelo || '').replace(/^DJI\s+/i, '').trim();          // "Mavic 4 Pro", para mostrar junto do piloto
const piloto = lado => nomePiloto(lado) || 'piloto a cadastrar';                         // para mostrar na tela e nos relatórios

// O lugar escolhido à mão para uma foto: um ponto da rota, com as coordenadas dele.
function localValido(l) { return Boolean(l) && Number.isFinite(l.lat) && Number.isFinite(l.lon) && Number.isFinite(l.proa) && typeof l.nome === 'string'; }
const guardado = ler('central-hist');
const lotes = Array.isArray(guardado.lotes) ? guardado.lotes : [];
const fotos = (Array.isArray(guardado.fotos) ? guardado.fotos : []).map(r => ({
  ...r, arq: null, mini: '', red: null, pose: null, semLugar: '', andamento: 0, setor: null, lado: null, extra: false, setorManual: r.setorManual || null,
  anulada: r.anulada || null, troca: r.troca || null, substitui: r.substitui || null,
  manual: r.manual && typeof r.manual.valor === 'number' ? r.manual : null, correcoes: Array.isArray(r.correcoes) ? r.correcoes : [],
  motorV: r.motorV || (typeof r.pessoas === 'number' ? 1 : 0), escala: r.escala || null,
  ap: r.ap === 0 || r.ap === 1 ? r.ap : null, pilotoManual: r.pilotoManual === 0 || r.pilotoManual === 1 ? r.pilotoManual : null, localManual: localValido(r.localManual) ? r.localManual : null, obs: typeof r.obs === 'string' ? r.obs : '', toques: Array.isArray(r.toques) ? r.toques : [], zonas: Array.isArray(r.zonas) ? r.zonas : [], desf: Array.isArray(r.desf) ? r.desf : [], obsPend: typeof r.obsPend === 'string' ? r.obsPend : '', conferir: typeof r.conferir === 'number' ? r.conferir : r.conferir ? 1 : 0, recont: r.recont || null, conferida: Boolean(r.recont),
  pedidoRec: r.pedidoRec || null, recontando: Boolean(r.pedidoRec) && typeof r.pessoas === 'number',          // a correção automática pedida e ainda não feita continua ao reabrir a página
  situacao: typeof r.pessoas === 'number' ? 'contada' : 'sem-arquivo',
}));
for (const f of fotos) if (f.d) acertarDirecao(f.d);          // foto importada antes da 0.14.3: a direção gravada pela câmera vinha torta
let seq = guardado.seq || 0, nLote = guardado.nLote || 0;
// Sem espaço para o histórico inteiro, ele é gravado sem a parte que se refaz sozinha ao abrir a página: a medição de cada foto na planta, que
// sai do mapa guardado no banco. Só das fotos que têm mesmo o mapa lá. As contagens, as correções e as observações vão sempre.
function salvarHist() {
  const ok = gravarHist(false) || gravarHist(true);
  $('avisoCheio').hidden = ok;
  return ok;
}
function gravarHist(curto) {
  return gravar('central-hist', {
    seq, nLote, lotes,
    fotos: fotos.map(f => ({
      id: f.id, d: { ...f.d, dji: undefined }, pessoas: typeof f.pessoas === 'number' ? f.pessoas : null, ms: f.ms || 0, modo: f.modo || '',
      lote: f.lote || 0, setorManual: f.setorManual || null, quandoManual: f.quandoManual, descartada: Boolean(f.descartada),
      proj: curto && comMapa.has(f.id) ? null : f.proj || null, assin: f.assin || '',
      manual: f.manual || null, correcoes: f.correcoes || [], motorV: f.motorV || 0, escala: f.escala || null, marcas: f.marcas || 0, ladr: f.ladr || null,     // a correção manual e o histórico dela ficam com a foto
      ap: f.ap ?? undefined, pilotoManual: f.pilotoManual ?? undefined, localManual: f.localManual || undefined, obs: f.obs || undefined, toques: f.toques && f.toques.length ? f.toques : undefined, zonas: f.zonas && f.zonas.length ? f.zonas : undefined, desf: f.desf && f.desf.length ? f.desf : undefined, obsPend: f.obsPend || undefined, conferir: f.conferir || undefined, recont: f.recont || undefined, pedidoRec: (f.recontando && f.pedidoRec) || undefined,       // piloto e lugar trocados à mão, observação e recontagem conferida
      anulada: f.anulada || null, troca: f.troca || null, substitui: f.substitui || null, refaz: f.refaz || undefined, semFiltro: typeof f.semFiltro === 'number' ? f.semFiltro : undefined, aperto: f.aperto || undefined, escuro: f.escuro || undefined, filtro: f.filtro === undefined ? undefined : Boolean(f.filtro),       // rodada reiniciada, foto trocada e a contagem antes do filtro de presença
    })),
  });
}
// Relatórios emitidos: cada rodada guarda as versões do relatório dela (o que valia em cada uma e o que mudou de uma para a outra),
// as trocas de foto e os reinícios. Nada daqui se apaga ao reabrir ou reiniciar a rodada: é o histórico dela.
let registro = ler('central-rev');
if (!Array.isArray(registro.rodadas)) registro = { seq: 0, rodadas: [] };
const salvarReg = () => gravar('central-rev', registro);
// O que este aparelho sabe que já está no link de resultados (a fonte de verdade é o repositório).
let publicado = ler('central-pub');
if (!Array.isArray(publicado.rodadas)) publicado = { rodadas: [] };

let cartaoPreso = false;                          // alguma foto não coube no computador: a contagem ainda lê do cartão
let cartaoLivre = false;                          // as fotos da última importação já estão copiadas neste computador
const rascunhos = new Map();                      // observação digitada ou falada e ainda não salva, por foto
const marcadas = new Set();                       // fotos marcadas na lista, para corrigir ou anotar várias de uma vez
let marcando = false, selecionada = null, calor = true, grade = true, marcas = true, corrAberta = false, ocupado = false, faltaAlvo = null, rodadas = [], corrida = null, planta = null, ligada = false, publicando = false;
let reinicioArmado = null, reaberta = null, relIni = null, relVersaoVista = null;      // confirmação do reinício; rodada reaberta para edição; relatório aberto

// ---------- mapas reduzidos das fotos: ficam no banco do navegador, fora do histórico pequeno
let bancoP = null, semBanco = false;
const comMapa = new Set();                        // fotos com o mapa guardado no banco
banco().then(b => { const q = b.transaction('red').objectStore('red').getAllKeys(); q.onsuccess = () => { for (const id of q.result) comMapa.add(id); }; }).catch(() => {});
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
    comMapa.add(id); return true;
  } catch { semBanco = true; return false; }
}
async function pegaRed(id) {
  try {
    const b = await banco();
    return await new Promise((ok, falha) => { const q = b.transaction('red').objectStore('red').get(id); q.onsuccess = () => ok(q.result || null); q.onerror = () => falha(q.error); });
  } catch { return null; }
}
async function limpaRed() {
  comMapa.clear();
  try { const b = await banco(); await new Promise(ok => { const t = b.transaction('red', 'readwrite'); t.objectStore('red').clear(); t.oncomplete = ok; t.onerror = ok; t.onabort = ok; }); } catch { /* sem banco: nada a limpar */ }
}
// Cópia das fotos importadas, no banco do navegador: o cartão pode sair logo depois da leitura, e a foto continua aberta para corrigir,
// mesmo depois de recarregar a página. Ficam as mais novas; nada disso sai do computador.
const FOTOS_GUARDADAS = 120;
const faltaContar = f => !f.descartada && !f.sobra && ['fila', 'contando', 'espera'].includes(f.situacao);
let bancoFotoP = null;
function bancoFoto() {
  if (!bancoFotoP) bancoFotoP = new Promise((ok, falha) => {
    try {
      const p = indexedDB.open('central-fotos', 1);
      p.onupgradeneeded = () => p.result.createObjectStore('foto');
      p.onsuccess = () => ok(p.result); p.onerror = () => falha(p.error);
    } catch (e) { falha(e); }
  });
  return bancoFotoP;
}
async function guardaFoto(id, arq) {               // devolve a foto já guardada, ou null se não deu
  const f = await porFoto(id, arq);
  if (f) return f;
  await podaFotos(false, 30);                      // sem espaço: solta as cópias mais antigas e tenta mais uma vez
  return porFoto(id, arq);
}
const copiaDe = new Map();                        // foto -> a cópia dela que está no banco: importar o cartão inteiro de novo não grava tudo outra vez
async function porFoto(id, arq) {
  try {
    const b = await bancoFoto();
    await new Promise((ok, falha) => { const t = b.transaction('foto', 'readwrite'); t.objectStore('foto').put(arq, id); t.oncomplete = ok; t.onerror = () => falha(t.error); t.onabort = () => falha(t.error); });
    const c = await pegaFoto(id); if (c) copiaDe.set(id, c); return c;
  } catch { return null; }
}
async function pegaFoto(id) {
  try {
    const b = await bancoFoto();
    return await new Promise((ok, falha) => { const q = b.transaction('foto').objectStore('foto').get(id); q.onsuccess = () => ok(q.result || null); q.onerror = () => falha(q.error); });
  } catch { return null; }
}
// Só ficam cópias de fotos que estão no histórico: as mais novas e as que ainda não foram contadas (um cartão com a noite inteira tem mais de
// 120, e recarregar a página no meio deixava as primeiras sem contar). Cópia de foto que não está mais nele (histórico zerado ou perdido) sai.
async function podaFotos(tudo = false, quantas = FOTOS_GUARDADAS) {
  try {
    const b = await bancoFoto(), t = b.transaction('foto', 'readwrite'), g = t.objectStore('foto');
    if (tudo) { g.clear(); copiaDe.clear(); } else { const ficam = new Set([...fotos].sort((a, b) => b.id - a.id).slice(0, quantas).concat(quantas < FOTOS_GUARDADAS ? [] : fotos.filter(f => faltaContar(f) || f.recontando)).map(f => f.id)), q = g.getAllKeys(); q.onsuccess = () => { for (const k of q.result) if (!ficam.has(k)) { g.delete(k); copiaDe.delete(k); } }; }
    await new Promise(ok => { t.oncomplete = ok; t.onerror = ok; t.onabort = ok; });
  } catch { /* sem banco: nada a limpar */ }
}
// Ao abrir a página: volta a ter as fotos guardadas na mão, e termina de contar o que tinha ficado pela metade.
async function reabrirFotos() {
  let voltou = 0;
  for (const [i, f] of [...fotos].sort((a, b) => b.id - a.id).entries()) {
    if (f.arq || (i >= FOTOS_GUARDADAS && f.situacao !== 'sem-arquivo')) continue;          // das antigas, só as que faltou contar
    const arq = await pegaFoto(f.id);
    if (!arq || f.arq || (f.d.bytes && arq.size !== f.d.bytes)) continue;          // cópia que não é desta foto: não usa
    f.arq = arq; copiaDe.set(f.id, arq); voltou++;
    if (f.situacao === 'sem-arquivo') f.situacao = CELULAR ? 'espera' : 'fila';
  }
  let semCopia = 0;                                // pedida antes de recarregar, mas o arquivo não está mais aqui: vale o número que ela tem
  for (const f of fotos) if (f.recontando && !f.arq) { f.recontando = false; if (f.pedidoRec) f.conferir = f.pedidoRec.conferirAntes; f.pedidoRec = null; semCopia++; }
  if (!voltou && !semCopia) return;
  organizar(); desenhar(); desenharDetalhe(); fazerMiniaturas(); refazerTudo();
  if (naFila().length) processarFila();
}
// As versões emitidas de cada relatório de rodada ficam guardadas inteiras (o texto do relatório), num banco à parte.
let bancoRelP = null;
function bancoRel() {
  if (!bancoRelP) bancoRelP = new Promise((ok, falha) => {
    try {
      const p = indexedDB.open('central-relatorios', 1);
      p.onupgradeneeded = () => p.result.createObjectStore('rel');
      p.onsuccess = () => ok(p.result); p.onerror = () => falha(p.error);
    } catch (e) { falha(e); }
  });
  return bancoRelP;
}
async function guardaRel(chave, html) {
  try {
    const b = await bancoRel();
    await new Promise((ok, falha) => { const t = b.transaction('rel', 'readwrite'); t.objectStore('rel').put(html, chave); t.oncomplete = ok; t.onerror = () => falha(t.error); t.onabort = () => falha(t.error); });
    return true;
  } catch { return false; }
}
async function pegaRel(chave) {
  try {
    const b = await bancoRel();
    return await new Promise((ok, falha) => { const q = b.transaction('rel').objectStore('rel').get(chave); q.onsuccess = () => ok(q.result || null); q.onerror = () => falha(q.error); });
  } catch { return null; }
}
async function limpaRel() {
  try { const b = await bancoRel(); await new Promise(ok => { const t = b.transaction('rel', 'readwrite'); t.objectStore('rel').clear(); t.oncomplete = ok; t.onerror = ok; t.onabort = ok; }); } catch { /* sem banco: nada a limpar */ }
}

// A foto no tamanho em que sai no relatório fica guardada a noite toda, mesmo depois de a cópia inteira sair (só as mais novas ficam inteiras).
const FOTO_REL = 1600;
const chaveFotoRel = f => 'foto|' + f.id;
async function guardaFotoRel(f, img) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  c.getContext('2d').drawImage(img, 0, 0);
  const antes = zeradas, blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.82));
  if (blob && antes === zeradas) await guardaRel(chaveFotoRel(f), { arquivo: f.d.arquivo, sha: f.d.sha256 || '', blob });
}
async function pegaFotoRel(f) {                // só devolve se for mesmo desta foto
  const x = await pegaRel(chaveFotoRel(f));
  return x && x.blob && x.arquivo === f.d.arquivo && x.sha === (f.d.sha256 || '') ? x.blob : null;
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
    if (e.v && e.v !== MOTOR_V) { MOTOR_V = e.v; setTimeout(() => { desenhar(); desenharDetalhe(); refazerTudo(); }, 0); }
    nota = textoVelocidade(e);
    // sem placa de vídeo, a frase diz o motivo: é o que explica um computador bom contando devagar
    if (e.modo === 'wasm' && Array.isArray(e.avisos) && e.avisos.length && !CELULAR) nota += ' ' + e.avisos.join('. ') + '.';
  }
  $('motorTxt').textContent = e.texto + nota;
  $('motorBarra').hidden = e.fase !== 'baixando';
  if (e.fase === 'baixando') $('motorBarra').firstElementChild.style.width = (100 * e.baixado / e.total).toFixed(1) + '%';
  $('estado').className = 'estado' + (e.fase === 'pronto' ? ' ok' : e.fase === 'erro' ? ' falha' : '');
  if (e.fase !== 'baixando') setTimeout(desenharAntes, 0);
  $('estadoTxt').textContent = e.fase === 'pronto' ? 'Motor pronto' : e.fase === 'erro' ? 'Motor com problema' : 'Ligando o motor';
});

// ---------- pontos de foto da rodada, para a altura e os drones do Cadastro
// Por trecho: os pontos de cada drone, em cima do eixo. Por lado: um ponto no meio de cada setor.
let memoRota = null;
// Um piloto por vez: a volta de cada drone, com a quantidade de fotos combinada com cada piloto.
const rotaSolo = (i, altura) => rotaPorTrecho(planta, altura, [{ id: SOLO[i].id, setores: SOLO[i].setores, camera: cameraDoGrupo(SOLO[i].id) }], 0.25, cfg.fotos_piloto[i]).trechos[0];
function rotaAtual(altura = cfg.altura_rota) {
  if (!planta || !porTrecho()) return null;
  const chave = [cfg.divisao, ...cfg.fotos_piloto, altura, ...grupos().map(g => cameraDoGrupo(g.id).modelo), planta.geo.versao].join('|');
  if (!memoRota || memoRota.chave !== chave) {
    const gs = grupos().map(g => ({ id: g.id, setores: g.setores, camera: cameraDoGrupo(g.id) }));
    memoRota = { chave, ...(solo() ? { trechos: SOLO.map((g, i) => rotaSolo(i, altura)) } : rotaPorTrecho(planta, altura, gs)) };
    if (solo()) memoRota.total = Math.max(...memoRota.trechos.map(x => x.pontos.length));
  }
  return memoRota;
}
const fotosPorRodada = () => { const r = rotaAtual(); return r && solo() && cfg.piloto_atual !== null ? r.trechos[cfg.piloto_atual].pontos.length : r ? r.total : solo() ? cfg.fotos_piloto[cfg.piloto_atual || 0] : porTrecho() ? 22 : N_SETORES; };
// "Uma volta completa, a 60 m, tem 23 fotos."
function voltaTxt() {
  const i = cfg.piloto_atual, h = int(cfg.altura_rota);
  return i === null ? `Uma volta completa, a ${h} m: ${SOLO.map((g, k) => `${cfg.fotos_piloto[k]} fotos do ${esc(piloto(g.id))}`).join(' e ')}.` : `Uma volta completa, a ${h} m, tem ${cfg.fotos_piloto[i]} fotos.`;
}
// Fotos imaginárias nos pontos da rota: servem para saber a cobertura e quantos ladrilhos cada foto leva.
function posesDaRota(altura) {
  const pose = (c, lat, lon, proa) => ({ c, pose: poseDaFoto(planta, { ...c, latitude: lat, longitude: lon, altura_rel_m: altura, camera_inclinacao: -90, camera_direcao: proa }, {}) });
  if (porTrecho()) return rotaAtual(altura).trechos.flatMap(t => t.pontos.map(p => ({ grupo: t.id, setor: null, ...pose(cameraDoGrupo(t.id), p.lat, p.lon, p.proa) })));
  return planta.setores.map(st => { const s = (st.s_ini + st.s_fim) / 2, [lat, lon] = planta.plantaParaGps(s, st.lado === 'MASP' ? 12.5 : -12.5); return { grupo: st.lado, setor: st.id, ...pose(cameraDoGrupo(st.lado), lat, lon, (planta.azimuteEm(planta.dDeS(s)) + 270) % 360) }; });
}

// Quanto tempo este computador leva para contar: sai da velocidade medida quando o motor liga (um ladrilho de 640 pontos)
// e de quantos ladrilhos as fotos da rodada levam, contando só os que tocam a área de público, como na operação.
const memoLadrilhos = new Map();
function ladrilhosPorFoto(altura, padrao) {
  const chave = [...cfg.fotos_piloto, altura, padrao, cfg.divisao, ...grupos().map(g => cameraDoGrupo(g.id).modelo), cfg.encaixe.folga, Boolean(planta), SEM_ATALHO].join('|');
  if (memoLadrilhos.has(chave)) return memoLadrilhos.get(chave);
  const fatorDe = c => fatorDaFoto(c.largura, c.altura, padrao / (altura * aberturaDaLente(c) / c.largura));
  const lista = planta && !SEM_ATALHO ? posesDaRota(altura) : grupos().map(g => ({ c: cameraDoGrupo(g.id), pose: null }));
  let soma = 0;
  for (const { c, pose } of lista) {
    const fator = fatorDe(c);
    soma += pose ? ladrilhosDaArea(planta, pose, c.largura, c.altura, fator, NUCLEO_MOTOR, cfg.encaixe.folga + SOBRA_LADRILHO).total : Math.ceil(Math.round(c.largura / fator) / NUCLEO_MOTOR) * Math.ceil(Math.round(c.altura / fator) / NUCLEO_MOTOR);
  }
  const media = soma / lista.length;
  memoLadrilhos.set(chave, media);
  return media;
}
function tempoDeContagem(e, altura, padrao) {
  if (!e || !e.msLadrilho) return null;
  const porFoto = ladrilhosPorFoto(altura, padrao) * e.msLadrilho / 1000, rota = rotaAtual(altura), n = rota ? rota.total : fotosPorRodada();
  return { porFoto, n, rodada: porFoto * n / 60 };
}
const tempoTxt = seg => (seg < 90 ? `${Math.max(1, Math.round(seg))} s` : `${dec(seg / 60)} min`);
const minTxt = m => (m < 10 ? dec(m) : String(Math.round(m)));
function textoVelocidade(e) {
  const h = cfg.altura_rota, agora = tempoDeContagem(e, h, gsdPadrao());
  if (!agora) return '';
  const cabe = agora.rodada <= cfg.tempo_rodada, outra = tempoDeContagem(e, h, cfg.rapida ? GSD_PADRAO : GSD_RAPIDA);
  const a60 = h > 100 ? tempoDeContagem(e, 60, gsdPadrao()) : null;
  const ganha = outra.rodada < 0.95 * agora.rodada;             // a contagem rápida só ajuda em foto com mais detalhe que 2,7 cm por ponto (voo abaixo de uns 100 m)
  let aviso = '';
  if (!cabe) {
    aviso = `Neste computador, contar as ${agora.n} fotos de uma rodada leva cerca de ${minTxt(agora.rodada)} minutos (${tempoTxt(agora.porFoto)} por foto, voando a ${int(h)} m${cfg.rapida ? ', já na contagem rápida' : ''}). O combinado é no máximo ${int(cfg.tempo_rodada)} minutos por rodada. `
      + (!cfg.rapida && ganha && outra.rodada <= cfg.tempo_rodada ? `Com a contagem rápida ligada (aba Cadastro) a rodada leva cerca de ${minTxt(outra.rodada)} minutos.`
        : e.modo === 'wasm' ? 'Este navegador não liberou a placa de vídeo: use o Chrome ou o Edge atualizados, num computador com placa de vídeo.'
          : !cfg.rapida && ganha ? `Mesmo com a contagem rápida seriam cerca de ${minTxt(outra.rodada)} minutos.` : 'Este computador não dá conta da rodada no tempo combinado.');
  }
  $('avisoTempo').hidden = cabe; $('avisoTempo').textContent = aviso;
  return `. Velocidade medida neste computador${cfg.rapida ? ', na contagem rápida' : ''}: cerca de ${tempoTxt(agora.porFoto)} por foto e ${minTxt(agora.rodada)} min para as ${agora.n} fotos de uma rodada, voando a ${int(h)} m`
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
const assinatura = () => { const e = cfg.encaixe; return ['p3', planta ? planta.geo.versao : '', e.decolagem, e.ao_longo, e.atraves, e.giro, e.folga].join('|'); };   // p3: projeção no plano das cabeças, com a conta de geometria (int)
// Na ponta do palco o centro da foto cai fora da planta, com a multidão toda num dos lados: vale se a foto mede pelo menos 120 m² da área de público (a 60 m a última foto pega só a grade, e é onde está mais cheio).
// Foto de noite: ISO alto ou pouca luz (luz da cena pela abertura, tempo e ISO). Nelas o motor 6 mede também a lotação pela aparência da multidão (Jacobs).
// Conferido em 31/12, 19h31: num pedaço escuro e tremido o motor 5 viu 51 de umas 90 pessoas; o 6, 89.
const fotoNoturna = f => { const d = f.d || {}; return (d.iso || 0) >= 800 || Boolean(d.iso && d.exposicao_s && Math.log2((d.abertura || 2) ** 2 / d.exposicao_s) - Math.log2(d.iso / 100) <= 5); };
const motorEmDia = f => f.motorV === MOTOR_V || MOTOR_V === 7 && f.motorV === 6 && !fotoNoturna(f);          // o motor 7 só muda foto de noite
function vePublico(p) { const v = partesVistas(planta, p); let area = 0; for (let k = 0; k < v.idx.length; k++) area += planta.partes[v.idx[k]].area * Math.min(1, v.vis[k]); return area >= 120; }
function situar(f) {                           // posição da foto na planta, pelos dados gravados nela
  f.pose = null; f.semLugar = '';
  if (!planta) { f.semLugar = 'a planta ainda não foi carregada'; return null; }
  // a foto da ponta do palco era recusada até a 0.14.3, e o jeito era pôr o lugar à mão, uns 50 m fora do certo: com o GPS valendo, ele manda
  const g = f.localManual ? poseDaFoto(planta, f.d, cfg.encaixe) : null;
  if (g && g.ok && ondeFica(planta, g.s, g.t).fora && Math.abs(planta.gpsParaPlanta(f.localManual.lat, f.localManual.lon).s - g.s) < 120 && vePublico(g)) f.localManual = null;
  const p = f.localManual ? poseNoPonto(f, f.localManual) : poseDaFoto(planta, f.d, cfg.encaixe);
  if (!p.ok) { f.semLugar = p.motivo; return null; }
  if (ondeFica(planta, p.s, p.t).fora && !(!f.localManual && vePublico(p))) { f.semLugar = 'fora da planta do evento'; return null; }
  f.pose = p;
  return p;
}
// A foto posta à mão num ponto da rota: vale a altura e a lente gravadas nela, no lugar do ponto. A direção da câmera é a da foto,
// se ela estiver atravessada na avenida (até 20 graus, para um lado ou para o outro); senão, a do ponto.
function poseNoPonto(f, l) {
  const g = f.d.camera_direcao ?? f.d.voo_direcao ?? null, torta = g === null ? 90 : Math.abs(((g + cfg.encaixe.giro - l.proa) % 180 + 270) % 180 - 90);
  const usa = torta <= 20;
  return poseDaFoto(planta, { ...f.d, latitude: l.lat, longitude: l.lon, camera_direcao: usa ? g : l.proa }, { decolagem: cfg.encaixe.decolagem, giro: usa ? cfg.encaixe.giro : 0 });
}
// O que o operador tocou na foto: "tira" apaga a marcação que não é gente; "poe" acrescenta uma pessoa que o motor não viu.
// Muda o mapa da contagem no próprio lugar, e por isso o setor certo é que muda. O mapa do motor fica guardado (dados0): dá para desfazer.
const raioToque = f => 100 / Math.max(0.5, (f.escala && f.escala.cm) || (f.pose ? f.pose.gsd * 100 : 0) || 1.8);          // 1 metro, em pontos da foto
function marcaPerto(red, x, y, raio, usadas = null) {          // usadas: marcações que outro toque já tomou
  let melhor = -1, d2 = raio * raio;
  for (let i = 0; red.pts && i < red.pts.length / 3; i++) { if (usadas && usadas.has(i)) continue; const d = (red.pts[3 * i] - x) ** 2 + (red.pts[3 * i + 1] - y) ** 2; if (d <= d2) { d2 = d; melhor = i; } }
  return melhor;
}
function aplicarToques(f, red, soma, gsd) {
  red.dados0 = red.dados0 || red.dados.slice(); red.soma0 = red.soma0 ?? soma;
  const dados = red.dados = red.dados0.slice(), lado = red.lado || 8 * red.p, raio = gsd ? 1 / gsd : raioToque(f);
  let total = red.soma0;
  const jaSairam = new Set(), vistas = new Map();          // cada marcação sai uma vez só, e só responde por tantas pessoas acrescentadas quantas ela vale
  for (const t of f.toques || []) {
    if (t.t === 'area') {          // a área riscada passa a valer t.n pessoas: 0 apaga; senão, a contagem dali é ajustada na proporção em que o motor a viu
      const c = (v, m) => Math.max(0, Math.min(m, v)), x0 = c(Math.floor(t.x0 / lado), red.w - 1), x1 = c(Math.ceil(t.x1 / lado), red.w), y0 = c(Math.floor(t.y0 / lado), red.h - 1), y1 = c(Math.ceil(t.y1 / lado), red.h);
      let soma = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) soma += dados[y * red.w + x];
      const cel = Math.max(1, (x1 - x0) * (y1 - y0)), k = soma > 0.5 ? t.n / soma : 0, cada = soma > 0.5 ? 0 : t.n / cel;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = y * red.w + x; dados[o] = dados[o] * k + cada; }
      t.v = t.n - soma; total += t.v; continue;
    }
    const bx = Math.max(0, Math.min(red.w - 1, Math.floor(t.x / lado))), by = Math.max(0, Math.min(red.h - 1, Math.floor(t.y / lado)));
    const i = marcaPerto(red, t.x, t.y, raio, t.t === 'tira' ? jaSairam : new Set([...vistas].filter(([j, n]) => n >= Math.max(1, Math.round(red.pts[3 * j + 2]))).map(([j]) => j)));
    if (t.t === 'poe') { t.v = i >= 0 ? 0 : 1; if (i >= 0) vistas.set(i, (vistas.get(i) || 0) + 1); dados[by * red.w + bx] += t.v; total += t.v; continue; }          // se a contagem nova já viu essa pessoa, não soma outra
    if (i >= 0) jaSairam.add(i);
    let falta = i >= 0 ? red.pts[3 * i + 2] : 0; const quer = falta;
    for (let r = 0; r <= 24 && falta > 0.01; r++) for (let y = by - r; y <= by + r; y++) for (let x = bx - r; x <= bx + r; x++) {
      if (Math.max(Math.abs(x - bx), Math.abs(y - by)) !== r || x < 0 || y < 0 || x >= red.w || y >= red.h) continue;
      const o = y * red.w + x, q = Math.min(falta, Math.max(0, dados[o])); dados[o] -= q; falta -= q;
    }
    t.v = quer - falta; total -= t.v;
  }
  return Math.max(0, total);
}
// Quem muda a contagem de uma foto (toque, observação, revisão, fim de uma recontagem) entra numa fila só, um de cada vez.
let filaMapas = Promise.resolve();
function naVez(fazer) { const vez = filaMapas.then(fazer); filaMapas = vez.catch(() => {}); return vez; }
async function tocarNaFoto(f, x, y, folga) {
  const red = f.red || (f.red = await pegaRed(f.id));
  if (f.situacao !== 'contada' || f.descartada) return;
  if (!red) { if (selecionada === f) $('marcarTxt').textContent = 'O mapa desta foto não está mais guardado: toque em "' + $('btAuto').textContent + '" e marque depois.'; return; }
  const raio = Math.max(raioToque(f), folga), antes = Math.round(autoDaFoto(f) || 0);
  let ja = -1, dJa = raio;
  (f.toques || []).forEach((t, i) => { const d = Math.hypot(t.x - x, t.y - y); if (d <= dJa) { dJa = d; ja = i; } });
  const i = marcaPerto(red, x, y, ja >= 0 ? dJa * 0.999 : raio, tiradas(f, red));          // a marcação ao lado de uma já tirada, se foi nela que tocou
  if (ja >= 0 && i < 0) f.toques = f.toques.filter((_, k) => k !== ja);                    // tocar de novo desfaz
  else f.toques = [...(f.toques || []), i >= 0 ? { t: 'tira', x: red.pts[3 * i], y: red.pts[3 * i + 1] } : { t: 'poe', x, y }];
  if ((f.zonas || []).length) { f.zonas = []; f.toques = f.toques.map(({ z, ...t }) => t); }          // o operador mexeu à mão: a região deixa de se refazer sozinha
  f.desf = []; f.fala = null;
  const cor = autoDaCorrecao(f); await refazerSoma(f, red); acompanharManual(f, cor);
  organizar();
  const depois = Math.round(autoDaFoto(f) || 0), hist = f.correcoes || [], ult = hist.at(-1), txt = textoToques(f);
  // uma sequência de toques é uma linha só no histórico
  f.correcoes = ult && ult.acao === 'marcada' && Date.now() - ult.quando < 600000 ? [...hist.slice(0, -1), { ...ult, quando: Date.now(), valor: depois, para: txt }] : [...hist, { acao: 'marcada', quando: Date.now(), anterior: antes, valor: depois, para: txt, origem: 'operador, na foto' }];
  salvarHist();
}
function textoToques(f) {
  const a = (f.toques || []).filter(t => t.t === 'tira').length, b = (f.toques || []).filter(t => t.t === 'poe').length;
  return [a ? `${plural(a, 'marcação retirada', 'marcações retiradas')} (não era gente)` : '', b ? plural(b, 'pessoa acrescentada', 'pessoas acrescentadas') : '', ...(f.toques || []).filter(t => t.t === 'area').map(t => (t.n ? `área riscada com ${pessoasTxt(t.n)}` : 'área riscada, tirada da conta'))].filter(Boolean).join(', ');
}
const nomePonto = (grupo, q) => `ponto ${q.n} do ${ladoDe(grupo).drone} (${listaSetores(q.setores)})`;
async function encaixar(f, red) {              // leva a contagem da foto para os quadrantes da planta
  const p = f.pose || situar(f);
  if (!p) { f.proj = null; return; }
  red = red || f.red || await pegaRed(f.id);
  if (!red) { f.proj = null; f.semMapa = true; return; }
  if (f.ladr && f.escala) {                    // só parte da foto foi contada: o encaixe de agora ainda cai dentro do que foi contado?
    const L = ladrilhosDaArea(planta, p, f.d.largura, f.d.altura, f.ladr.fator || f.escala.fator, NUCLEO_MOTOR, cfg.encaixe.folga);
    const cabe = L.nx === f.ladr.nx && L.ny === f.ladr.ny && L.usar.every((v, i) => !v || f.ladr.usar[i] === '1');
    if (!cabe) { f.proj = null; f.semMapa = true; return; }
  }
  f.proj = projetar(planta, p, red, cfg.encaixe.folga); f.assin = assinatura(); f.semMapa = false;
}
const semCelulas = f => Boolean(f.proj) && !f.proj.g && f.assin === assinatura();          // medida antes da 0.18.0: o mapa dela ainda serve, falta só repartir em quadradinhos
async function refazerEncaixe() {              // a planta chegou, ou um ajuste mudou: refaz a posição de todas as fotos (sem contar de novo)
  if (!planta) return;
  for (const f of fotos) {
    situar(f);
    if (!f.pose) f.proj = null;
    else if (f.situacao === 'contada' && semCelulas(f)) { const antes = f.proj, sm = f.semMapa; await encaixar(f); if (!f.proj) { f.proj = antes; f.semMapa = sm; } }          // sem o mapa no banco, fica como estava
    else if (f.situacao === 'contada' && (!f.proj || f.assin !== assinatura())) await encaixar(f);
  }
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharRota();
  if (!lendo && naFila().length) processarFila();
}
function textoLugar(f) {
  if (!f.pose) return '';
  const o = ondeFica(planta, f.pose.s, f.pose.t);
  return (o.setor ? nomeSetor(o.setor) : ladoDe(o.lado).nome) + ` · ${int(Math.max(0, f.pose.s))} m do começo do público · ${int(Math.abs(f.pose.t))} m do eixo`;
}

// ---------- escala da foto e contagem de cada foto
// O motor conta com a pessoa num tamanho padrão. A escala vem da altura e da lente gravadas na foto; sem elas, da altura do Cadastro.
// Por quanto a foto é reduzida (ou ampliada, até 1,8 vez) antes de contar: até a pessoa ficar no tamanho padrão (alvo).
// Se reduzir até 5% a mais tira uma fileira ou coluna inteira de ladrilhos, reduz: a foto do Mavic 4 Pro a 70 m passa de 70 ladrilhos
// para 54 com 1,5% a menos de detalhe. Só em foto grande, de drone.
function fatorDaFoto(W, H, alvo) {
  let fator = Math.max(0.55, Math.min(3.3, alvo));
  if (Math.abs(fator - 1) < 0.04) fator = 1;
  if (fator < 1) return fator;                    // foto de 12 MP: ampliada até a mesma escala das outras. Sem isso faltavam mais uns 12% na multidão apertada (medido em 31/12)
  if (W * H < 12e6) return fator;
  const lados = f => [Math.ceil(Math.round(W / f) / NUCLEO_MOTOR), Math.ceil(Math.round(H / f) / NUCLEO_MOTOR)], [nx, ny] = lados(fator);
  let melhor = fator, menos = nx * ny;
  for (const f of [W / (NUCLEO_MOTOR * (nx - 1)), H / (NUCLEO_MOTOR * (ny - 1))].sort((a, b) => a - b)) {
    if (!Number.isFinite(f) || f <= fator || f > 1.05 * Math.max(1, alvo)) continue;
    if (Math.abs(f - 1) < 0.04) continue;        // o motor trata fator tão perto de 1 como 1: a lista de ladrilhos não bateria, e a foto dava erro (Mavic 2 Pro acima de uns 74 m)
    const [a, b] = lados(f);
    if (a * b < menos) { menos = a * b; melhor = f; }
  }
  return melhor;
}
function escalaDaFoto(f) {
  const d = f.d, lado = Math.max(d.largura || 0, d.altura || 0);
  if (!lado) return { fator: 1, gsd: 0, h: 0, origem: 'sem dados' };
  const daFoto = d.altura_rel_m !== null && d.altura_rel_m !== undefined && d.altura_rel_m + cfg.encaixe.decolagem > 5;
  const h = daFoto ? d.altura_rel_m + cfg.encaixe.decolagem : cfg.altura_rota;
  const gsd = h * aberturaDaLente(d) / lado;
  // fator: por quanto a foto é reduzida antes de contar. Foto com mais detalhe que o padrão (voo baixo, lente fechada) é reduzida.
  // Foto com menos detalhe (12 MP) é ampliada: assim todas as rodadas são contadas do mesmo jeito.
  const alvo = gsdPadrao() / gsd, fator = fatorDaFoto(d.largura || 0, d.altura || 0, alvo);
  return { fator, alvo, gsd, h, origem: daFoto ? 'foto' : 'cadastro', rapida: Boolean(cfg.rapida) };
}
// Na avenida, o número da foto é o do setor dela (os pedaços do setor que a foto mede); a foto "a mais" mostra o que ela vê
// da área de público; fora da planta, vale a foto inteira. Na divisão por trecho a foto mede todos os setores que alcança, dos dois
// lados: o número dela é o de toda a área de público que aparece nela. É nessa mesma região que entra a correção manual (por trecho,
// a correção também pode ser de um setor só dentro da foto).
const temManual = f => Boolean(f.manual) && typeof f.manual.valor === 'number';
const somaProj = f => f.proj.cab.reduce((a, b) => a + b, 0);
const pelaPlanta = f => Boolean(planta && f.pose && f.proj && porTrecho());        // foto na avenida, na divisão por trecho
function regiaoDaFoto(f, alvo = null) {
  if (pelaPlanta(f)) return { tipo: alvo ? 'setor' : 'publico', setor: alvo, ...autoNoSetor(planta, f.proj, alvo) };
  if (planta && f.pose && f.proj) return f.setor ? { tipo: 'setor', setor: f.setor, ...autoNoSetor(planta, f.proj, f.setor) } : { tipo: 'publico', setor: null, pessoas: somaProj(f), partes: f.proj.idx.length };
  return { tipo: 'foto', setor: f.setor || null, pessoas: f.pessoas, partes: 1 };
}
// A região em que a correção guardada vale (sem correção: a região da foto).
const regiaoDaCorrecao = f => regiaoDaFoto(f, temManual(f) && f.manual.regiao === 'setor' ? f.manual.setor : null);
const textoRegiao = reg => (reg.tipo === 'setor' ? `no setor ${nomeSetor(reg.setor)}, nesta foto` : reg.tipo === 'publico' ? 'na área de público desta foto' : 'na foto inteira');
const autoDaFoto = f => (f.situacao === 'contada' ? regiaoDaFoto(f).pessoas : null);
const autoDaCorrecao = f => (f.situacao === 'contada' ? regiaoDaCorrecao(f).pessoas : null);
// A correção vale enquanto a foto responde pela mesma região para a qual o número foi digitado (e alcança essa região).
function manualVale(f) {
  if (!temManual(f) || f.descartada || f.situacao !== 'contada') return false;
  if (pelaPlanta(f)) return (f.manual.regiao === 'publico' || f.manual.regiao === 'setor') && regiaoDaCorrecao(f).partes > 0;
  if (planta && f.pose && f.proj) return Boolean(f.setor) && f.manual.setor === f.setor && autoNoSetor(planta, f.proj, f.setor).partes > 0;
  return f.manual.regiao === 'foto';
}
const oficial = f => (!manualVale(f) ? autoDaFoto(f) : pelaPlanta(f) ? autoDaFoto(f) - autoDaCorrecao(f) + f.manual.valor : f.manual.valor);
const pessoasTxt = n => `${int(n)} ${Math.round(n) === 1 ? 'pessoa' : 'pessoas'}`;

// ---------- aeronaves, rodadas e setores
function igual(a, b) { return String(a || '').trim() !== '' && String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase(); }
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
  if (temSerie(chave)) return 'Série ' + chave;
  const k = cameraDe({ modelo: chave.slice(7) }), com = k ? cfg.aeronaves.filter(a => ehModelo(k, a.modelo)) : [];          // foto sem número de série: o modelo da câmera diz qual é, se só um drone do cadastro é desse modelo
  return com.length === 1 ? com[0].apelido : 'Sem série (' + chave.slice(7) + ')';
}
// Série fora do cadastro: quais drones ainda sem série ela pode ser. O modelo das fotos tem de ser o do drone (senão um toque trocaria o Mini 5 Pro
// do cadastro por outro drone); a reserva pode ser qualquer um.
function podeSer(serie) {
  const f = fotos.find(f => chaveDrone(f) === serie && cameraDe(f.d)), k = f ? cameraDe(f.d) : '';
  return { livres: cfg.aeronaves.filter((a, i) => !a.serie.trim() && (!k || i > 1 || ehModelo(k, a.modelo))), igual: k ? cfg.aeronaves.filter(a => a.serie.trim() && ehModelo(k, a.modelo)) : [] };
}
function perguntaSerie(serie) {
  const { livres, igual } = podeSer(serie);
  return (livres.length ? 'Ele é: ' + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(serie)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join(' ') + ' ' : '')
    + (igual.length || !livres.length ? `Se for o ${esc(igual.length ? igual.map(a => a.apelido).join(' ou o ') : 'Drone 01 ou o Drone 02')}, acerte o número de série dele no Cadastro.` : '');
}
// Drone sem o número de série no cadastro: os dois são de modelos diferentes, e o modelo da câmera diz qual é (Mavic 4 Pro ou Mini 5 Pro).
// Só vale para série fora do cadastro, quando um único drone do cadastro tem esse modelo. Série cadastrada manda.
function ladoPeloModelo(f) {
  const k = cameraDe(f.d), com = k ? cfg.aeronaves.map((a, i) => [a, i]).filter(([a]) => ehModelo(k, a.modelo)) : [];
  return com.length === 1 && com[0][1] < 2 && !cadastrada(chaveDrone(f)) ? grupos()[com[0][1]].id : null;
}
function ladoPeloCadastro(chave) {             // Drone 01 é o do primeiro piloto (Trecho 1, ou lado MASP); Drone 02, o do segundo
  if (deTeste(chave)) return grupos()[parseInt(chave.replace(/\D/g, ''), 10) === 2 ? 1 : 0].id;
  const i = cfg.aeronaves.findIndex(a => igual(a.serie, chave));
  return i === 0 || i === 1 ? grupos()[i].id : null;
}
const lente = d => d.focal_35mm ? `${Math.round(d.focal_35mm)} mm` : (d.lente || 'não informada');
const rodadaDe = f => (f && rodadas.find(r => r.fotos.includes(f))) || null;
// A foto foi contada com outro motor, ou com o filtro de presença diferente do que está no Cadastro?
const desatualizada = f => Boolean(MOTOR_V) && (!motorEmDia(f) || (Boolean(motor.estado.filtro) && f.filtro !== undefined && Boolean(f.filtro) !== (cfg.filtro !== false)));

// De qual piloto é a foto, no modo de um piloto por vez: o que foi escolhido antes de importar. Foto guardada de antes dessa escolha:
// o dono do drone, pelo número de série ou pelo modelo; sem isso, o trecho em que foi tirada.
function pilDe(f) {
  if (f.ap === 0 || f.ap === 1) return f.ap;
  if (f.pilotoManual === 0 || f.pilotoManual === 1) return f.pilotoManual;
  const i = SOLO.findIndex(g => g.id === (ladoPeloCadastro(chaveDrone(f)) || ladoPeloModelo(f)));
  return i >= 0 ? i : f.pose && f.pose.s >= FRONTEIRA ? 1 : 0;
}
const doAtual = f => !solo() || cfg.piloto_atual === null || pilDe(f) === cfg.piloto_atual;          // a tela mostra o piloto escolhido
// O drone que tirou a foto é o do outro piloto, pelo número de série do Cadastro.
const droneTrocado = f => { if (!solo() || f.descartada) return false; const d = ladoPeloCadastro(chaveDrone(f)) || ladoPeloModelo(f); return Boolean(d) && d !== SOLO[pilDe(f)].id; };
const mesmoPil = (x, r) => !solo() || x.pil === undefined || x.pil === null || x.pil === r.pil;
const antesPeloNumero = (a, b) => porNumero(a.d.arquivo, b.d.arquivo) || a.id - b.id;
// As fotos de uma rodada, da menor para a maior. Se o contador da câmera virou no meio (9999 e depois 0001), vale a hora gravada.
function ordemNaRodada(fs) {
  const ns = fs.map(f => numeroDaFoto(f.d.arquivo)).filter(n => n !== null), virou = ns.length > 1 && Math.max(...ns) - Math.min(...ns) > 5000 && fs.every(f => tempo(f) !== null);
  return [...fs].sort((a, b) => (virou ? tempo(a) - tempo(b) : 0) || antesPeloNumero(a, b));
}
// Um piloto que emenda uma volta na outra (menos de 6 minutos entre elas, ou a volta de retorno): são duas medições. Juntas, as fotos da
// segunda volta viravam "de sobra" e o público mais novo não era contado. Só separa quando os dois pedaços percorrem quase toda a avenida:
// refazer umas fotos no fim da volta continua na mesma rodada. O corte fica na maior pausa; sem pausa, onde a primeira volta terminou.
function separarVoltas(r) {
  const fs = r.fotos.filter(f => f.pose && !f.descartada), n = fs.length, quase = 0.8 * planta.mapa.comprimento_m, MIN = 8;
  if (n < 2 * MIN) return [r];
  const alcance = lista => { let a = Infinity, b = -Infinity; return lista.map(f => { a = Math.min(a, f.pose.s - f.pose.largura_m / 2); b = Math.max(b, f.pose.s + f.pose.largura_m / 2); return b - a; }); };
  const ida = alcance(fs), volta = alcance([...fs].reverse()).reverse();
  let corte = 0, nota = -1;
  for (let i = MIN; i <= n - MIN; i++) {
    if (ida[i - 1] < quase || volta[i] < quase) continue;
    const pausa = tempo(fs[i]) - tempo(fs[i - 1]), v = pausa + (ida[i - 1] + volta[i]) / 1000;          // no empate da pausa, os dois pedaços mais compridos
    if (v > nota + 1e-6) { nota = v; corte = i; }
  }
  if (!corte) return [r];
  const t = tempo(fs[corte]), parte = lista => ({ ...r, ini: tempo(lista[0]), fim: tempo(lista.at(-1)), fotos: lista, drones: new Set(lista.map(chaveDrone)), ult: new Map() });
  const antes = r.fotos.filter(f => tempo(f) < t), depois = r.fotos.filter(f => tempo(f) >= t);
  return antes.length && depois.length ? [parte(antes), ...separarVoltas(parte(depois))] : [r];
}
function organizar() {
  rodadas = [];
  for (const f of fotos) if (f.anulada) { f.setor = null; f.lado = null; f.extra = false; }     // rodada reiniciada: fora das rodadas, só no histórico
  const comHora = fotos.filter(f => !f.anulada && tempo(f) !== null).sort((a, b) => tempo(a) - tempo(b) || antesPeloNumero(a, b));
  for (const pil of solo() ? [0, 1] : [null]) {              // um piloto por vez: as rodadas de cada um são separadas
  let atual = null;
  for (const f of pil === null ? comHora : comHora.filter(f => pilDe(f) === pil)) {
    const t = tempo(f), k = chaveDrone(f);
    // Mesma rodada: até 6 minutos depois da foto anterior. Ou o segundo drone chegando atrasado, até 15 minutos depois do começo.
    const atrasado = atual && atual.drones.size === 1 && !atual.drones.has(k) && t - atual.ini <= ATRASO_OUTRO_PILOTO;
    // Voos seguidos: o mesmo drone que volta a fotografar depois de mais de 6 minutos parado, e mais de 12 do começo da rodada, já está em outro voo.
    const outroVoo = atual && atual.ult.has(k) && t - atual.ult.get(k) > INTERVALO_RODADA && t - atual.ini > 2 * INTERVALO_RODADA;
    if (!atual || outroVoo || (t - atual.fim > INTERVALO_RODADA && !atrasado)) { atual = { ini: t, fim: t, fotos: [], drones: new Set(), ult: new Map(), pil }; rodadas.push(atual); }
    atual.fotos.push(f); atual.fim = t; atual.drones.add(k); atual.ult.set(k, t);
  }
  }
  if (solo() && planta) rodadas = rodadas.flatMap(separarVoltas);
  rodadas.sort((a, b) => a.ini - b.ini);
  const semHora = fotos.filter(f => !f.anulada && tempo(f) === null);
  if (semHora.length) rodadas.push({ ini: null, fim: null, fotos: semHora, drones: new Set(), pil: solo() ? pilDe(semHora[0]) : null });
  for (const r of rodadas) {
    for (const f of r.fotos) { f.setor = null; f.lado = null; f.extra = false; f.setores = null; f.sobra = false; }
    const validas = r.fotos.filter(f => !f.descartada);
    r.vaga = new Map();                          // setor -> a foto que vale por ele inteiro (por trecho, só a foto sem lugar na planta)
    r.semSetor = [];
    if (porTrecho()) porTrechoNaRodada(r, validas); else porLadoNaRodada(r, validas);
    r.contadas = validas.filter(f => f.situacao === 'contada');
    r.aContar = validas.filter(f => !f.sobra && f.situacao !== 'contada' && f.situacao !== 'erro' && f.situacao !== 'sem-arquivo').length + r.contadas.filter(f => f.recontando).length;
    r.pessoas = r.contadas.reduce((s, f) => s + (oficial(f) || 0), 0);
    r.extras = validas.filter(f => f.extra).length;
    r.titulo = r.ini === null ? 'Fotos sem horário gravado' : (solo() ? piloto(SOLO[r.pil].id).replace(/[<>&"]/g, '') + ' · ' : '') + `Rodada das ${hora(r.ini)} · ${dia(r.ini)}`;
    r.chave = r.ini === null ? null : r.ini + '|' + (r.pil ?? '');
    calcularRodada(r);
    r.lados = gruposDa(r).map(L => {                // um bloco por piloto, com os setores dele
      const chaves = [...new Set(validas.filter(f => f.lado === L.id).map(chaveDrone))];
      const estados = L.setores.map(id => estadoSetor(r, id));
      return {
        ...L, vagas: L.setores.map(id => r.vaga.get(id) || null), estados, chaves, drones: [...new Set(chaves.filter(k => k !== 'sem-dados').map(nomeDrone))],
        medidos: estados.filter(e => e.medido).length,
        pendentes: estados.filter(e => e.pendente).map(e => e.id),
        sub: r.calc ? subtotal(r.calc.resumo, L.setores) : null,
        semPonto: porTrecho() ? pontosSemFoto(r, L.id) : [],
      };
    });
    r.pendentes = r.lados.flatMap(L => L.pendentes);
    r.medidos = r.lados.reduce((s, L) => s + L.medidos, 0);
    r.completa = r.medidos === N_SETORES;
    r.pub = r.ini === null ? null : publicado.rodadas.find(p => mesmoPil(p, r) && ((p.t0 <= r.fim && p.t1 >= r.ini) || (p.revisoes || []).some(v => v.t0 <= r.fim && v.t1 >= r.ini))) || null;
  }
  ligarRegistro();
}

// Fotos sem GPS na avenida. As postas à mão valem pelo setor inteiro. No teste, as outras entram pela ordem nos setores livres do
// piloto; na operação oficial, só à mão.
// O piloto escolhido à mão na foto manda mais que o número de série e que o lugar.
const grupoAMao = f => solo() ? SOLO[pilDe(f)].id : (f.pilotoManual === 0 || f.pilotoManual === 1 ? grupos()[f.pilotoManual].id : null);
function encaixarSoltas(r, soltas, ladoDaFoto, pelaOrdem) {
  for (const f of soltas.filter(f => f.setorManual)) {
    if (r.vaga.has(f.setorManual)) { r.semSetor.push(f); continue; }
    r.vaga.set(f.setorManual, f); f.setor = f.setorManual; f.lado = grupoAMao(f) || grupoDoSetor(f.setorManual, r).id;
  }
  for (const f of soltas.filter(f => !f.setorManual).sort((a, b) => (tempo(a) ?? 0) - (tempo(b) ?? 0) || antesPeloNumero(a, b))) {
    const l = ladoDaFoto(f);
    const livres = pelaOrdem && cfg.tipo === 'teste' && r.ini !== null ? (l ? ladoDe(l).setores : grupos().flatMap(g => g.setores)).filter(id => !r.vaga.has(id)) : [];
    if (livres.length) { r.vaga.set(livres[0], f); f.setor = livres[0]; f.lado = grupoAMao(f) || grupoDoSetor(livres[0], r).id; } else r.semSetor.push(f);
  }
}

// Divisão por trecho. Cada foto é do piloto dono do drone (série no cadastro ou, sem série, o modelo da câmera); a reserva, ou um drone
// que não dá para reconhecer: vale o trecho em que voou.
// A foto mede todos os setores que alcança, dos dois lados da avenida.
// O drone de um piloto fotografou bem dentro do trecho do outro (mais de 60 m além da divisa)? Pode ser drone trocado, série trocada no
// Cadastro ou GPS errado: a conta segue pelo GPS, e a tela avisa.
const foraDoTrecho = f => porTrecho() && Boolean(f.pose) && !f.descartada && !f.sobra && (f.lado === 'T1' ? f.pose.s > FRONTEIRA + 60 : f.lado === 'T2' ? f.pose.s < FRONTEIRA - 60 : false);
function porTrechoNaRodada(r, validas) {
  const grupoDaFoto = f => grupoAMao(f) || ladoPeloCadastro(chaveDrone(f)) || ladoPeloModelo(f) || (f.pose ? TRECHOS[f.pose.s < FRONTEIRA ? 0 : 1].id : null);
  const naAvenida = validas.filter(f => f.pose);
  for (const f of naAvenida) f.lado = grupoDaFoto(f);
  // Fotos tiradas de poucos em poucos metros: só são contadas as que fazem falta. Se uma delas sai da conta ou não conta, a de sobra entra sozinha.
  const uteis = naAvenida.filter(f => (f.situacao === 'contada' ? f.proj : f.situacao !== 'erro' && f.situacao !== 'sem-arquivo'));
  const sobra = fotosDeSobra(uteis.map(f => ({ id: f.id, d: planta.dDeS(f.pose.s), largura: f.pose.largura_m, fixa: f.situacao === 'contada' || f.situacao === 'contando' || temManual(f) || Boolean(f.localManual) || Boolean(f.substitui) || Boolean(f.pedida) || (f.quandoManual !== undefined && f.quandoManual !== null), vista: f.situacao === 'contada' ? f.proj : vistaDe(f) })));
  for (const f of uteis) f.sobra = sobra.has(f.id);
  // Foto de sobra de um voo antigo: a cópia dela já saiu do computador, e ao recarregar a página ela voltava como "não contada", e a rodada
  // publicada parecia ter mudado. Se as fotos contadas mostram tudo o que ela mostra, continua de sobra.
  const semArq = naAvenida.filter(f => f.situacao === 'sem-arquivo');
  if (semArq.length) {
    const contadas = uteis.filter(f => f.situacao === 'contada'), item = (f, fixa) => ({ id: f.id, d: planta.dDeS(f.pose.s), largura: f.pose.largura_m, fixa, vista: fixa ? f.proj : vistaDe(f) });
    for (const f of semArq) f.sobra = contadas.length > 0 && !f.pedida && fotosDeSobra([...contadas.map(x => item(x, true)), item(f, false)]).has(f.id);
  }
  encaixarSoltas(r, validas.filter(f => !f.pose), grupoDaFoto, !naAvenida.length);
}

// Divisão por lado: um piloto em cada lado da avenida, uma foto por setor.
function porLadoNaRodada(r, validas) {
  // De que lado é cada foto. Drone 01 é do lado MASP e Drone 02 do lado Alameda Santos (cadastro); só muda se a foto
  // foi tirada claramente em cima do outro lado. Drone fora do cadastro, ou a reserva: vale o lado em que ele voou (GPS).
  const porDrone = new Map(), vaga = r.vaga;
  for (const f of validas) { const k = chaveDrone(f); if (!porDrone.has(k)) porDrone.set(k, []); porDrone.get(k).push(f); }
  const ladoMedio = new Map();
  for (const [chave, lista] of porDrone) {
    const ts = lista.filter(f => f.pose).map(f => f.pose.t), m = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : 0;
    ladoMedio.set(chave, Math.abs(m) >= 4 ? (m > 0 ? 'MASP' : 'Al. Santos') : null);
  }
  const ladoDaFoto = f => {
    if (grupoAMao(f)) return grupoAMao(f);
    const chave = chaveDrone(f), cad = ladoPeloCadastro(chave), medio = ladoMedio.get(chave);
    if (!f.pose) return cad || medio;
    const gps = f.pose.t >= 0 ? 'MASP' : 'Al. Santos';
    if (cad) return gps !== cad && Math.abs(f.pose.t) >= 8 ? gps : cad;
    return Math.abs(f.pose.t) >= 4 ? gps : (medio || gps);
  };
  // 1. fotos colocadas à mão num setor (a contagem de uma foto com GPS continua entrando na planta pelo lugar dela)
  for (const f of validas.filter(f => f.setorManual && f.pose)) {
    if (vaga.has(f.setorManual)) { r.semSetor.push(f); continue; }
    vaga.set(f.setorManual, f); f.setor = f.setorManual; f.lado = grupoAMao(f) || ladoDoSetor(f.setorManual).id;
  }
  // 2. fotos com GPS na avenida: cada uma no setor do lado do seu piloto em que caiu; se duas caírem no mesmo, vale a mais centrada
  const comLugar = validas.filter(f => !f.setorManual && f.pose), tomados = new Set(validas.filter(f => f.setorManual && !f.pose).map(f => f.setorManual));
  for (const f of comLugar) f.lado = ladoDaFoto(f);
  const alvo = f => setorDoLado(planta, f.lado, f.pose.s), meio = st => (st.s_ini + st.s_fim) / 2;
  const corrigida = f => (temManual(f) && f.manual.setor === alvo(f).id ? 1 : 0);          // a foto corrigida à mão não perde a vaga para outra mais centrada
  for (const f of [...comLugar].sort((a, b) => corrigida(b) - corrigida(a) || Math.abs(a.pose.s - meio(alvo(a))) - Math.abs(b.pose.s - meio(alvo(b))))) {
    const st = alvo(f);
    if (!vaga.has(st.id) && !tomados.has(st.id)) { vaga.set(st.id, f); f.setor = st.id; } else f.extra = true;          // a mais: continua na conta pela planta
  }
  // 3. fotos sem GPS na avenida
  encaixarSoltas(r, validas.filter(f => !f.pose), ladoDaFoto, true);
}

// Público pela planta (método de Jacobs): cada pedaço de quadrante usa uma foto só. Foto sem GPS na avenida vale pelo setor inteiro.
function calcularRodada(r) {
  const inteiras = [...r.vaga].filter(([, f]) => f.situacao === 'contada' && !f.pose).map(([id, f]) => ({ id: f.id, setor: id, pessoas: oficial(f) }));
  const naPlanta = r.contadas.filter(f => f.pose && f.proj && f.lado), trecho = porTrecho(), OP = trecho ? { grupoDoSetor: mapaDosGrupos(r) } : { soComFoto: true }, OPF = trecho ? { ...OP, porFoto: true, folga: cfg.encaixe.folga } : OP;
  const paraConta = (f, proj, manual) => ({ id: f.id, s: f.pose.s, t: f.pose.t, lado: f.lado, setor: trecho ? null : f.setor, proj, ...(manual && manualVale(f) ? { manual: f.manual.valor, ...(trecho ? { manualSetor: f.manual.setor || null } : {}) } : {}) });
  const conta = manual => calcular(planta, naPlanta.map(f => paraConta(f, f.proj, manual)), CONFIG, inteiras, OPF);
  r.calc = planta && r.ini !== null && (naPlanta.length || inteiras.length) ? conta(true) : null;
  // setores com a contagem corrigida à mão
  r.corrigidas = trecho ? r.contadas.filter(manualVale).map(f => ({ setor: f.pose ? f.manual.setor || null : f.setor, foto: f })) : [...r.vaga].filter(([, f]) => manualVale(f)).map(([id, f]) => ({ setor: id, foto: f }));
  if (!trecho) return;
  // por trecho: que foto responde por cada setor, já antes da contagem (só pela geometria), e quanto dele vai ficar medido
  const naAvenida = r.fotos.filter(f => !f.descartada && !f.sobra && f.pose && f.lado);
  r.plano = naAvenida.length ? calcular(planta, naAvenida.map(f => paraConta(f, f.situacao === 'contada' && f.proj ? f.proj : vistaDe(f), true)), CONFIG, [], OP) : null;
  r.auto = r.calc && r.corrigidas.some(c => c.foto.pose) ? conta(false) : null;          // a mesma rodada sem as correções: o número automático de cada setor
  r.areas = new Map();                           // setor -> [[foto, área medida por ela]], da maior para a menor
  if (r.plano) {
    const porId = new Map(naAvenida.map(f => [f.id, f])), soma = new Map();
    r.plano.medidas.forEach((m, i) => { if (!m.medido) return; const k = m.setor + '|' + r.plano.dono[i].id; soma.set(k, (soma.get(k) || 0) + m.area); });
    for (const [k, area] of soma) { const [id, idf] = k.split('|').map(Number); if (!r.areas.has(id)) r.areas.set(id, []); r.areas.get(id).push([porId.get(idf), area]); }
    for (const lista of r.areas.values()) lista.sort((a, b) => b[1] - a[1]);
    for (const f of naAvenida) f.setores = [...r.areas].filter(([, l]) => l.some(([x]) => x === f)).map(([id]) => id).sort((a, b) => a - b);
  }
}
const vistaDe = f => (f.vista && f.vista.pose === f.pose ? f.vista.partes : (f.vista = { pose: f.pose, partes: partesVistas(planta, f.pose) }).partes);

// A situação de um setor na rodada.
// Por lado: medido quando a foto dele foi contada; pendente quando não tem foto.
// Por trecho: medido com 90% ou mais da área medida; medido em parte (e pendente) abaixo disso; sem foto, quando nenhuma o alcança.
const AREA_MEDIDA = 0.9, AREA_VISTA = 0.05;
function estadoSetor(r, id) {
  const f = r.vaga.get(id) || null, cob = r.calc ? r.calc.resumo.setores[id].cobertura : 0;
  if (!porTrecho() || f) {
    const contada = Boolean(f && f.situacao === 'contada');
    return { id, fotos: f ? [f] : [], contadas: contada ? 1 : 0, cob, prevista: f ? 1 : 0, inteira: Boolean(r.calc && r.calc.inteiras.has(id)), medido: contada, pendente: !f, parcial: false, contando: Boolean(f && !contada) };
  }
  const lista = r.areas.get(id) || [], total = r.plano ? r.plano.resumo.setores[id].area_total : 1, fs = lista.filter(([, a]) => a >= 0.02 * total).map(([x]) => x);
  const prevista = r.plano ? r.plano.resumo.setores[id].cobertura : 0, contadas = fs.filter(x => x.situacao === 'contada').length;
  const contando = prevista >= AREA_VISTA && fs.some(x => x.situacao !== 'contada' && x.situacao !== 'erro' && x.situacao !== 'sem-arquivo');
  const falta = Math.min(prevista, contando ? prevista : cob) < AREA_MEDIDA;                 // já dá para saber pela geometria, antes de contar
  return { id, fotos: fs, contadas, cob, prevista, inteira: false, medido: !contando && cob >= AREA_MEDIDA, pendente: falta, parcial: falta && (contando ? prevista : cob) >= AREA_VISTA, contando };
}
// Os pontos da rota de um piloto que ficaram sem foto: menos da metade do pedaço de avenida deles aparece nas fotos da rodada.
function pontosSemFoto(r, grupo) {
  const rota = r.plano ? rotaAtual() : null, tr = rota && rota.trechos.find(x => x.id === grupo);
  if (!tr) return [];
  const meus = new Set(ladoDe(grupo).setores);
  return tr.pontos.filter(p => {
    let area = 0, vista = 0;
    r.plano.medidas.forEach((m, i) => { const q = planta.partes[i]; if (!meus.has(q.setor) || q.s < p.de || q.s >= p.ate) return; area += q.area; if (m.medido) vista += q.area; });
    return area > 0 && vista < 0.5 * area;
  });
}
// "Miqueias: MASP 07, MASP 09 · Igor: Alameda Santos 03 (62% medido)"
const nomePendente = (r, id) => { const e = porTrecho() ? estadoSetor(r, id) : null; return nomeSetor(id) + (e && e.parcial ? ` (só ${pct(e.contando ? e.prevista : e.cob)} da área)` : ''); };
const textoPendentes = r => solo() ? r.pendentes.map(id => nomePendente(r, id)).join(', ') : r.lados.filter(L => L.pendentes.length).map(L => `${piloto(L.id)}: ${L.pendentes.map(id => nomePendente(r, id)).join(', ')}`).join(' · ');
// "Miqueias: ponto 5 (MASP 02 e 03, Alameda Santos 12 e 13)"
const textoPontos = r => r.lados.filter(L => L.semPonto.length).map(L => `${solo() ? '' : piloto(L.id) + ': '}${L.semPonto.length === ladoDe(L.id).setores.length || L.semPonto.length > 6 ? plural(L.semPonto.length, 'ponto', 'pontos') + ' da rota' : L.semPonto.map(p => `ponto ${p.n} (${listaSetores(p.setores)})`).join(', ')}`).join('; ');

// ---------- registro das rodadas: versões do relatório, trocas de foto e reinícios
const JANELA_REFAZER = 60 * 60000;             // depois de reiniciar uma rodada, as fotos importadas na hora seguinte refazem essa rodada
function regNovo(r) { const e = { id: ++registro.seq, t0: r.ini, t1: r.fim, pil: r.pil ?? undefined, versoes: [], eventos: [], refazer: null }; registro.rodadas.push(e); return e; }
const regDe = (r, criar) => !r || r.ini === null ? null : (r.reg || (criar ? (r.reg = regNovo(r)) : null));
function evento(e, tipo, texto) { if (e) { e.eventos.push({ quando: Date.now(), tipo, texto }); salvarReg(); } }
const refazendo = (pil = cfg.piloto_atual) => { const e = registro.rodadas.filter(e => e.refazer && Date.now() - e.refazer.quando <= JANELA_REFAZER && mesmoPil(e, { pil })).sort((a, b) => a.refazer.quando - b.refazer.quando).at(-1); return e ? e.id : null; };
// Liga cada rodada ao registro dela, pelo horário das fotos (como na publicação). A rodada nova feita depois de um reinício
// herda o registro da reiniciada: o relatório dela sai como versão revisada.
// Todas as fotos da rodada passaram para o outro piloto (o piloto foi escolhido errado): o registro dela, com a publicação, vai junto.
function levarRegistro(e, ap) {
  if (!e || !solo() || fotos.some(f => !f.anulada && !f.descartada && tempo(f) !== null && tempo(f) >= e.t0 && tempo(f) <= e.t1 && pilDe(f) !== ap)) return;
  if (registro.rodadas.some(x => x !== e && x.pil === ap && x.t0 <= e.t1 && x.t1 >= e.t0)) return;
  e.pil = ap; salvarReg();
}
// Um voo novo não apaga o anterior. Se a pessoa reiniciou uma rodada e depois importou fotos de outro horário, a rodada antiga volta, com as correções dela,
// e o voo novo fica como rodada à parte. Vale também para o que já tinha sido trocado assim antes da versão 0.14.6. Devolve os horários que voltaram.
function devolverVoos() {
  const voltaram = [];
  for (const e of registro.rodadas) {
    const velhas = fotos.filter(f => f.anulada && f.anulada.reg === e.id && tempo(f) !== null);
    if (!velhas.length) continue;
    const t0 = Math.min(...velhas.map(tempo)), t1 = Math.max(...velhas.map(tempo)), vivas = fotos.filter(f => !f.anulada && !f.descartada && tempo(f) !== null && (!solo() || mesmoPil(e, { pil: pilDe(f) })));
    if (vivas.some(f => tempo(f) >= t0 && tempo(f) <= t1)) continue;          // refeita com as fotos do mesmo voo
    if (e.refazer ? !vivas.some(f => f.refaz === e.id) : !vivas.length) continue;          // ainda à espera das fotos
    for (const f of velhas) { f.descartada = Boolean(f.anulada.descartada); f.manual = f.anulada.manual || null; f.anulada = null; }
    for (const f of fotos) if (f.refaz === e.id) f.refaz = undefined;
    if (e.refazer) { e.refazer = null; if (registro.refazendo && registro.refazendo.id === e.id) registro.refazendo = null; }
    e.eventos.push({ quando: Date.now(), tipo: 'desfeito', texto: `As fotos das ${hora(t0)} voltaram para a conta, na rodada delas: o voo seguinte era de outro horário` });
    voltaram.push(hora(t0));
  }
  if (voltaram.length) { salvarReg(); salvarHist(); }
  return voltaram;
}
function avisarVolta(h) { if (!h.length) return; $('pubAviso').hidden = false; $('pubAviso').className = 'aviso bom'; $('pubAviso').textContent = `${h.length === 1 ? 'A rodada das ' + h[0] + ' voltou' : 'As rodadas das ' + h.join(' e das ') + ' voltaram'} para o histórico: o voo seguinte era de outro horário, e cada voo é uma rodada. Para um voo novo, é só importar as fotos.`; }
// A resposta de um envio se perdeu, mas ele entrou no link: passa a valer como enviado, para a próxima revisão dizer o que mudou em relação a ele.
function envioEntrou(e, p) {
  if (!e.envio || vigente(p).marca !== e.envio.marca) return false;
  const { marca, texto, ...pub } = e.envio;
  e.pub = { ...pub, n: p.n }; e.envio = null;
  if (texto) e.eventos.push({ quando: pub.quando, tipo: 'revisao', texto });
  return true;
}
function ligarRegistro() {
  const usados = new Set(); let mudou = false;
  for (const r of rodadas) {
    r.reg = null;
    if (r.ini === null) continue;
    const e = registro.rodadas.find(e => !usados.has(e) && mesmoPil(e, r) && e.t0 <= r.fim && e.t1 >= r.ini) || null;          // só as fotos do mesmo voo refazem a rodada: voo de outro horário é outra medição
    if (!e) continue;
    r.reg = e; usados.add(e);
    if (solo() && (e.pil === undefined || e.pil === null)) { e.pil = r.pil; mudou = true; }
    if (e.refazer && r.fotos.some(f => !f.descartada)) {
      e.eventos.push({ quando: Date.now(), tipo: 'refeita', texto: `Rodada refeita com ${plural(r.fotos.filter(f => !f.descartada).length, 'foto', 'fotos')} das ${hora(r.ini)}` + (e.refazer.titulo && e.refazer.titulo !== r.titulo ? ` (antes: ${e.refazer.titulo})` : '') });
      e.refazer = null; if (registro.refazendo && registro.refazendo.id === e.id) registro.refazendo = null; mudou = true;
    }
    if (e.t0 !== r.ini || e.t1 !== r.fim) { e.t0 = r.ini; e.t1 = r.fim; mudou = true; }
    if (r.pub && e.pubN !== r.pub.n) { e.pubN = r.pub.n; mudou = true; }
    if (r.pub && envioEntrou(e, r.pub)) mudou = true;
  }
  const donos = new Map(rodadas.filter(r => r.reg && r.reg.pubN).map(r => [r.reg.pubN, r]));          // uma publicação é de uma rodada só
  for (const r of rodadas) if (r.pub && !pubAntiga(r.pub) && donos.has(r.pub.n) && donos.get(r.pub.n) !== r) r.pub = null;
  if (mudou) salvarReg();
}
// O que o relatório da rodada diz, setor a setor. Serve para saber se o relatório mudou e para dizer o que mudou.
function retrato(r) {
  const t = r.calc ? r.calc.resumo.total : null;
  const setores = medicoesDa(r).map(m => {
    const fs = estadoSetor(r, m.setor).fotos, v = r.calc ? r.calc.resumo.setores[m.setor] : null, tem = v && v.area_medida > 0;
    return { s: m.setor, arq: m.arq, selo: fs.map(f => (f.d.sha256 ? f.d.sha256.slice(0, 12) : '')).filter(Boolean).sort().join('+'), sit: m.situacao, p: tem ? Math.round(v.central) : null, ...(m.manual ? { man: m.manual.valor, auto: m.manual.auto, org: m.manual.origem } : {}) };
  });
  // ajustes feitos à mão nas fotos (piloto, lugar, recontagem conferida, observação): só entram quando existem, para não mexer na marca das rodadas antigas
  const ajustes = naOrdem(r.fotos.filter(f => !f.descartada)).map(f => ({ arq: f.d.arquivo, txt: ajustesDaFoto(f).join('; '), pub: ajustesDaFoto(f, true).join('; ') })).filter(x => x.txt);
  return { ...(ajustes.length ? { ajustes } : {}), total: t ? Math.round(t.central) : null, min: t ? Math.round(t.minimo) : null, max: t ? Math.round(t.maximo) : null, medidos: r.medidos, completa: r.completa, setores };
}
const mostra = p => p === null || p === undefined ? '—' : cem(p);
const marcaDe = ret => JSON.stringify([mostra(ret.total), ret.setores.map(x => [x.s, x.selo || x.arq, x.sit, mostra(x.p), x.man ?? '']), ...(ret.ajustes ? [ret.ajustes.map(x => [x.arq, x.txt])] : [])]);
// A marca do que vai para o link de resultados: as observações são internas, ficam no relatório daqui e não vão para o link aberto.
const soDoLink = ret => { const { ajustes, ...resto } = ret, a = (ajustes || []).filter(x => x.pub).map(x => ({ ...x, txt: x.pub })); return a.length ? { ...resto, ajustes: a } : resto; };
// O que mudou de uma versão do relatório para a seguinte, em frases.
function mudancas(antes, agora, e) {
  const L = e.eventos.filter(ev => ev.quando > antes.quando && (ev.tipo === 'reinicio' || ev.tipo === 'refeita' || ev.tipo === 'desfeito')).map(ev => ev.texto);
  const pes = x => x.p === null || x.p === undefined ? 'sem contagem' : int(x.p) + (x.p === 1 ? ' pessoa' : ' pessoas');
  for (const b of agora.setores) {
    const a = antes.setores.find(x => x.s === b.s) || { s: b.s, arq: '', sit: 'pendente', p: null }, nome = nomeSetor(b.s);
    if ((a.selo || a.arq || '') !== (b.selo || b.arq || '')) {
      if (!a.arq) L.push(`${nome}: entrou a foto ${b.arq} (${pes(b)}); antes estava pendente`);
      else if (!b.arq) L.push(`${nome}: ficou pendente (a foto ${a.arq}, com ${pes(a)}, saiu da conta)`);
      else if (/, /.test(a.arq + b.arq)) {        // setor medido por mais de uma foto: diz qual saiu e qual entrou
        const antesF = a.arq.split(', '), agoraF = b.arq.split(', '), saiu = antesF.filter(x => !agoraF.includes(x)), entrou = agoraF.filter(x => !antesF.includes(x));
        L.push(`${nome}: ${[saiu.length ? 'saiu ' + saiu.join(', ') : '', entrou.length ? 'entrou ' + entrou.join(', ') : ''].filter(Boolean).join(' e ') || 'mudou a foto que mede o setor'}; de ${pes(a)} para ${pes(b)}`);
      } else L.push(`${nome}: foto trocada, de ${a.arq} (${pes(a)}) para ${b.arq} (${pes(b)})`);
    } else if (a.man !== b.man) {
      if (a.man === undefined) L.push(`${nome}: contagem corrigida à mão para ${int(b.man)} (a automática dava ${int(b.auto)}; origem: ${b.org})`);
      else if (b.man === undefined) L.push(`${nome}: restaurada a contagem automática, ${pes(b)} (a correção era ${int(a.man)})`);
      else L.push(`${nome}: correção manual alterada de ${int(a.man)} para ${int(b.man)} (origem: ${b.org})`);
    } else if (mostra(a.p) !== mostra(b.p) || a.sit !== b.sit) {
      L.push(`${nome}: de ${pes(a)} para ${pes(b)}` + (a.sit !== b.sit ? ` (situação: ${a.sit} → ${b.sit})` : ' (contagem refeita, ou mudou a foto vizinha ou o encaixe na planta)'));
    }
  }
  const ant = new Map((antes.ajustes || []).map(x => [x.arq, x.txt])), dep = new Map((agora.ajustes || []).map(x => [x.arq, x.txt]));
  for (const [arq, txt] of dep) if (ant.get(arq) !== txt) L.push(`Foto ${arq}: ${txt}`);
  for (const arq of ant.keys()) if (!dep.has(arq)) L.push(`Foto ${arq}: ajustes à mão desfeitos, ou a foto saiu da conta`);
  if (!L.length && mostra(antes.total) !== mostra(agora.total)) L.push(`Total: de ${mostra(antes.total)} para ${mostra(agora.total)}`);
  return L;
}
// A versão do relatório da rodada: a última, se nada mudou; uma nova, se mudou. Com foto ainda sendo contada o relatório
// sai como provisório e não gera versão.
function versaoDoRelatorio(r) {
  if (!r || r.ini === null || !r.calc || r.aContar) return { provisorio: true, e: r ? r.reg : null, v: null };
  const e = regDe(r, true), ret = retrato(r), marca = marcaDe(ret), ult = e.versoes.at(-1) || null;
  if (ult && ult.marca === marca) return { e, v: ult, nova: false };
  const v = { n: e.versoes.length + 1, quando: Date.now(), marca, ...ret, mudou: ult ? mudancas(ult, ret, e) : [] };
  e.versoes.push(v); e.t0 = r.ini; e.t1 = r.fim; salvarReg();
  return { e, v, nova: true };
}
// Para a tela: a rodada tem relatório emitido? Mudou depois dele?
function estadoRelatorio(r) {
  const e = r.reg, ult = e ? e.versoes.at(-1) : null;
  if (!ult) return e && e.eventos.length ? { n: 0, mudou: false, e } : null;
  return { n: ult.n, quando: ult.quando, e, mudou: !r.calc || r.aContar > 0 || marcaDe(retrato(r)) !== ult.marca };
}

// Trocar uma foto: a antiga sai da conta e fica no histórico, marcada como substituída; a nova entra na mesma rodada, no mesmo
// setor (por lado) ou no lugar que o GPS dela disser (por trecho). As outras fotos e contagens da rodada não mudam.
let trocaAlvo = null;
function pedirTroca(antiga) {
  const r = antiga && rodadaDe(antiga);
  if (!r || (!antiga.setor && !antiga.pose)) return;
  trocaAlvo = { setor: antiga.setor, onde: ondeVale(antiga), quando: tempo(antiga) ?? r.ini, troca: antiga, pil: solo() ? pilDe(antiga) : null };
  $('entTroca').click();
}
// Os setores pelos quais a foto responde, em palavras: "MASP 03" ou "MASP 03, 04 · Alameda Santos 13".
const ondeVale = f => (f.setor ? nomeSetor(f.setor) : f.setores && f.setores.length ? listaSetores(f.setores) : '');
// Reiniciar a rodada: todas as fotos dela saem da conta (ficam no histórico, como anuladas) e as correções manuais são desfeitas.
// As fotos importadas em seguida refazem a rodada, e o relatório sai como versão revisada.
function reiniciarRodada(r) {
  if (!r || r.ini === null) return '';
  const e = regDe(r, true), agora = Date.now(), vivas = r.fotos.filter(f => !f.anulada), total = r.calc ? Math.round(r.calc.resumo.total.central) : null;
  for (const f of vivas) {
    if (temManual(f)) f.correcoes.push({ acao: 'restaurada', quando: agora, setor: f.manual.setor || null, anterior: f.manual.valor, auto: Math.round(autoDaCorrecao(f) || 0), origem: 'rodada reiniciada' });
    f.anulada = { quando: agora, reg: e.id, descartada: Boolean(f.descartada), manual: f.manual || null };
    f.manual = null; f.descartada = true;
  }
  e.refazer = { quando: agora, fotos: vivas.length, total, titulo: r.titulo };
  e.eventos.push({ quando: agora, tipo: 'reinicio', texto: `Rodada reiniciada às ${horaSeg(agora)} de ${dia(agora)}: ${plural(vivas.length, 'foto anulada', 'fotos anuladas')}` + (total !== null ? ` (o total era ${cem(total)})` : '') });
  registro.refazendo = { id: e.id, quando: agora };
  if (selecionada && selecionada.anulada) selecionada = null;
  salvarReg(); salvarHist(); organizar(); desenhar(); desenharDetalhe();
  return `${r.titulo}: reiniciada às ${hora(agora)}. ${plural(vivas.length, 'foto saiu', 'fotos saíram')} da conta e ${vivas.length === 1 ? 'ficou' : 'ficaram'} no histórico. Importe de novo as fotos deste mesmo voo para refazer a rodada. Voo novo não precisa disso: ele entra como outra rodada, e esta volta sozinha.`;
}
function desfazerReinicio(id) {
  const e = registro.rodadas.find(x => x.id === id);
  if (!e || !e.refazer) return;
  for (const f of fotos) if (f.anulada && f.anulada.reg === id) { f.descartada = f.anulada.descartada; f.manual = f.anulada.manual; f.anulada = null; }
  e.refazer = null; if (registro.refazendo && registro.refazendo.id === id) registro.refazendo = null;
  e.eventos.push({ quando: Date.now(), tipo: 'desfeito', texto: `Reinício desfeito às ${horaSeg(Date.now())}: as fotos voltaram para a conta` });
  salvarReg(); salvarHist(); organizar(); desenhar(); desenharDetalhe();
  if (naFila().length) processarFila();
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

function faltaPiloto() {
  $('pilAviso').hidden = false; $('pilCx').classList.add('falta');
  $('pilCx').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function escolherPiloto(i) {
  cfg.piloto_atual = i; salvarCfg(); $('pilAviso').hidden = true; $('pilCx').classList.remove('falta');
  $('pubAviso').hidden = true;                    // "Rodada 1 publicada" era do outro piloto
  marcadas.clear(); marcando = false; corrAberta = false;
  if (selecionada && !doAtual(selecionada)) selecionada = null;
  desenhar(); desenharDetalhe();
}
// Quando é a próxima medição: a mesma regra que vai para o link do cliente (40 minutos depois da última foto, e 20 entre 22h e 1h).
function desenharRelogio() {
  const agora = Date.now(), ult = Math.max(0, ...rodadas.filter(r => r.ini !== null && r.fim <= agora + 3 * 60000).map(r => r.fim)), el = $('relogioTxt');
  if (!ult || agora - ult > 3 * 3600000) { el.hidden = true; return; }
  const h = new Date(ult - 3 * 3600000).getUTCHours(), ate = ult + (h >= 22 || h < 1 ? 20 : 40) * 60000, min = Math.round((ate - agora) / 60000);
  el.hidden = false; el.classList.toggle('tarde', min < 0);
  el.textContent = `Próxima medição até as ${hora(ate)} · ` + (min > 0 ? `faltam ${min} min` : min === 0 ? 'é agora' : `passou ${-min} min`);
}
// ---------- conferência antes do evento: some quando está tudo certo e já há fotos
let espacoLivre = null, tomada = null;
async function medirComputador() {
  try { const e = await navigator.storage.estimate(); espacoLivre = e.quota - e.usage; } catch { espacoLivre = null; }
  try { const b = await navigator.getBattery(); tomada = { ligada: b.charging || b.level > 0.98, carga: b.level }; } catch { tomada = null; }
  desenharAntes();
}
function itensAntes() {
  const L = [], por = (ok, curto, txt, ir) => L.push({ ok, curto, txt, ir }), e = motor.estado;
  por(cfg.tipo === 'oficial', 'tipo de operação', cfg.tipo === 'oficial' ? 'Operação oficial.' : 'A operação está como TESTE. Antes da primeira medição de verdade, mude para "Oficial".', 'cadTipo');
  por(ligada, 'chave de acesso', ligada ? 'Chave de acesso ligada: dá para publicar.' : 'A chave de acesso não está ligada: não dá para publicar.', 'ligaChave');
  const velhas = rodadas.filter(rodadaVelha).length, noLink = publicado.teste || doEnsaio(publicado.rodadas) ? publicado.rodadas.length : 0;
  if (velhas || noLink) por(false, 'sobras de teste', [velhas ? `${plural(velhas, 'rodada antiga', 'rodadas antigas')} neste aparelho` : '', noLink ? `${plural(noLink, 'rodada de teste', 'rodadas de teste')} no link do cliente` : ''].filter(Boolean).join(' e ') + '. Tire em Relatórios, "Começar do zero".', 'btZerar');
  if (e.fase === 'pronto') por(e.modo === 'webgpu', 'placa de vídeo', e.modo === 'webgpu' ? 'Contagem na placa de vídeo.' : 'A contagem não está na placa de vídeo e vai demorar: use o Chrome atualizado neste computador.');
  else por(false, 'motor de contagem', e.fase === 'erro' ? 'O motor de contagem não ligou: recarregue a página.' : 'O motor de contagem ainda está ligando.');
  for (const i of [0, 1]) {
    const a = cfg.aeronaves[i], nome = `${piloto(SOLO[i].id)} (${a.apelido})`;
    if (!a.serie.trim() && CAMERAS[cameraDoModelo(a.modelo)] && cfg.aeronaves.filter(x => cameraDoModelo(x.modelo) === cameraDoModelo(a.modelo)).length === 1) { por(null, 'série do ' + a.apelido, `${nome}: o número de série entra sozinho com a primeira foto do ${a.modelo.replace(/^DJI /, '')}.`); continue; }
    if (!a.serie.trim()) { por(false, 'série do ' + a.apelido, `${nome}: falta o número de série no Cadastro.`, 'cadAeronaves'); continue; }
    const f = fotos.filter(f => igual(chaveDrone(f), a.serie) && f.d.quando !== null && Date.now() - f.d.quando < 24 * 3600000).sort((x, y) => x.d.quando - y.d.quando).at(-1);
    const torto = f && (f.d.quando > Date.now() + 3 * 60000 || f.d.avisos.some(t => /relógio do drone/.test(t)));
    por(f ? !torto : null, 'relógio do ' + a.apelido, !f ? `${nome}: com a primeira foto importada aparece aqui a hora do relógio do drone.` : torto ? `${nome}: a foto saiu marcada ${hora(f.d.quando)} de ${dia(f.d.quando)}, e o relógio ou o fuso do drone precisa ser conferido.` : `${nome}: a última foto está marcada ${hora(f.d.quando)}. Confira se foi nessa hora.`);
  }
  if (espacoLivre !== null) por(espacoLivre > 3e9, 'espaço no computador', espacoLivre > 3e9 ? 'Há espaço para guardar as fotos.' : `O Chrome informa só ${dec(espacoLivre / 1e9)} GB livres para guardar as fotos.`);
  if (tomada) por(tomada.ligada, 'tomada', tomada.ligada ? 'Computador na tomada.' : `Computador fora da tomada, com ${pct(tomada.carga)} de bateria.`);
  return L;
}
function desenharAntes() {
  const L = solo() && !CELULAR ? itensAntes() : [], falta = L.filter(x => x.ok === false), cx = $('antesCx');
  cx.hidden = !L.length || (!falta.length && fotos.length > 0);
  cx.classList.toggle('bom', !falta.length);
  $('antesTit').innerHTML = falta.length ? `<b>Antes do evento: ${falta.length === 1 ? 'falta 1 coisa' : 'faltam ' + falta.length + ' coisas'}.</b> ${esc(falta.map(x => x.curto).join(', '))}` : '<b>Tudo pronto para o evento.</b>';
  const html = L.map(x => `<li class="${x.ok ? 'ok' : x.ok === null ? 'espera' : ''}">${esc(x.txt)}${!x.ok && x.ir ? ` <button type="button" class="bt" data-antes="${x.ir}">Ir para lá</button>` : ''}</li>`).join('');
  if ($('antesLista').dataset.h !== html) { $('antesLista').innerHTML = html; $('antesLista').dataset.h = html; }
}
$('antesLista').onclick = e => {
  const b = e.target.closest('[data-antes]'); if (!b) return;
  irPara(b.dataset.antes === 'btZerar' ? 'relatorios' : 'cadastro');
  const alvo = $(b.dataset.antes); alvo.scrollIntoView({ block: 'center' }); if (alvo.focus) alvo.focus();
};
function desenharPiloto() {
  $('pilCx').hidden = !solo();
  desenharRelogio(); desenharAntes();
  if (!solo()) return;
  $('pilBts').innerHTML = SOLO.map((g, i) => {
    const dele = rodadas.filter(r => r.ini !== null && r.pil === i), n = dele.length, a = cfg.aeronaves[i], ult = dele.at(-1), falta = dele.filter(r => r.calc && !r.pub).length;
    return `<button type="button" class="pil" data-pil="${i}" aria-pressed="${cfg.piloto_atual === i}"><b>${esc(piloto(g.id))}</b><span class="pil-mod">${esc(modeloDo(i) || 'modelo a cadastrar')}</span><span>${g.drone}${a.serie ? ' · série ' + esc(a.serie) : ''}${n ? ' · ' + plural(n, 'rodada', 'rodadas') : ''}</span>${ult ? `<span>Última às ${hora(ult.ini)}${falta ? ` · <strong class="falta-pub">${falta} sem publicar</strong>` : ' · tudo publicado'}</span>` : ''}</button>`;
  }).join('');
  // o que falta publicar, dos dois pilotos, da mais nova para a mais velha: tocar leva até a rodada, onde ficam os avisos e o botão de publicar
  const devendo = rodadas.filter(r => r.ini !== null && r.calc && SOLO[r.pil] && (!r.pub || mudouDepoisDePublicar(r))).sort((a, b) => b.ini - a.ini), vista = devendo.slice(0, 6);
  const prontas = revisoesProntas();
  $('faltaPub').hidden = !devendo.length;
  $('faltaPub').innerHTML = devendo.length ? '<b>Falta publicar:</b>' + vista.map(r => `<button type="button" class="bt" data-ver-rodada="${rodadas.indexOf(r)}">${hora(r.ini)} · ${esc(piloto(SOLO[r.pil].id))}${r.pub ? ' (revisão)' : r.aContar ? ' (contando)' : ''}</button>`).join('') + (devendo.length > vista.length ? `<span>e mais ${devendo.length - vista.length}</span>` : '') + (prontas.length > 1 ? `<button type="button" class="bt forte" data-pub-revisoes>Publicar as ${prontas.length} rodadas refeitas</button>` : '') : '';
  $('btImportar').lastChild.textContent = cfg.piloto_atual === null ? 'Importar cartão' : 'Importar cartão de ' + piloto(SOLO[cfg.piloto_atual].id);
}
// Um cartão por vez: o segundo espera o primeiro acabar de ser lido (dois ao mesmo tempo repetiam fotos). O piloto é o da hora em que foi escolhido.
let lendo = 0, filaCartoes = Promise.resolve();
function importar(lista, origem, destino) {
  const todos = [...lista], pil = cfg.piloto_atual, geracao = zeradas;
  lendo++;
  const vez = filaCartoes.then(() => (geracao === zeradas ? lerCartao(todos, origem, destino, pil) : null)).finally(() => {
    if (--lendo) return;
    const f = fotos.find(f => f.agora);
    if (ocupado && corrida && f) mostrarCorrida(f); else if (!ocupado) publicarSozinho();
  });
  filaCartoes = vez.catch(e => { carga({ titulo: 'Não consegui ler este cartão', feito: 0, total: 1, detalhe: 'Importe de novo. ' + String(e && e.message || e) }); });
  return filaCartoes;
}
async function lerCartao(lista, origem, destino, pilotoDaHora) {
  const ap = !solo() ? null : destino && (destino.pil === 0 || destino.pil === 1) ? destino.pil : pilotoDaHora;          // guardado agora: trocar o piloto no meio da leitura não mistura as fotos
  if (solo() && ap === null) { faltaPiloto(); return; }
  const todos = [...lista], arqs = todos.filter(ehFoto).sort((a, b) => porNumero(a.name, b.name));          // a ordem é a do número da foto, não a da escolha: 17 antes de 18
  if (!arqs.length) { carga({ titulo: 'Nenhuma foto encontrada', feito: 0, total: 1, detalhe: 'O que foi escolhido não tem fotos JPEG ou PNG.' }); return; }
  let copiadas = 0, semCopia = 0; const geracao = zeradas;
  cartaoLivre = false; cartaoPreso = false;                             // o aviso de que já pode tirar o cartão era do anterior
  const caminho = arqs[0].webkitRelativePath || '';
  const lote = {
    id: ++nLote, quando: Date.now(), origem, pasta: caminho ? caminho.split('/').slice(0, -1).join('/') : '',
    escolhidas: todos.length, novas: 0, repetidas: 0, reabertas: 0, ignoradas: todos.length - arqs.length, semDados: 0, bytes: 0, fim: null,
  };
  const aRefazer = destino ? null : refazendo(ap), regRefaz = aRefazer && registro.rodadas.find(e => e.id === aRefazer);
  const refaz = regRefaz && mesmoPil(regRefaz, { pil: ap }) ? aRefazer : null;    // rodada reiniciada há pouco: estas fotos refazem essa rodada
  const antiga = destino && destino.troca ? destino.troca : null; let trocada = null, mesma = false; const mudaramReg = new Set();
  // foto escolhida à mão: por lado, vale pelo setor escolhido; por trecho, a que tem GPS na avenida entra no lugar dela, e só a que não tem vale pelo setor
  const setorParaPor = f => (porTrecho() && situar(f) ? null : destino.setor || null);
  for (const [i, a] of arqs.entries()) {
    carga({ titulo: 'Lendo o cartão', feito: i, total: arqs.length, detalhe: `Foto ${i + 1} de ${arqs.length}: ${a.name}. Não tire o cartão ainda.` });
    let d = null;
    try { d = await lerFoto(a); } catch { /* arquivo ilegível: conta como ignorado */ }
    if (geracao !== zeradas) return;               // zeraram o aparelho no meio da leitura
    if (!d) { lote.ignoradas++; continue; }
    const ja = d.sha256 && fotos.find(f => f.d.sha256 === d.sha256);
    if (ja) {
      if (destino && ap !== null && pilDe(ja) !== ap) { lote.deOutro = (lote.deOutro || 0) + 1; continue; }          // escolhida à mão, mas já está numa rodada do outro piloto: não tira de lá
      if (ap !== null && pilDe(ja) !== ap) { mudaramReg.add((rodadaDe(ja) || {}).reg); anotar(ja, 'piloto', piloto(SOLO[pilDe(ja)].id), piloto(SOLO[ap].id)); lote.mudaram = (lote.mudaram || 0) + 1; }
      if (ap !== null) ja.ap = ap;
      if (d.quando !== null && ja.d.data_hora === d.data_hora && ja.d.quando !== d.quando) { ja.d.quando = d.quando; ja.d.fuso = d.fuso; }      // importada antes da versão 0.7.1, sem o fuso do drone
      const fechada = !ja.arq || ja.situacao === 'erro';          // a que deu erro (cartão tirado antes da hora) volta para a fila com o arquivo novo
      const copiaJa = !fechada && copiaDe.get(ja.id) === ja.arq ? ja.arq : await guardaFoto(ja.id, a); if (copiaJa) copiadas++; else semCopia++;
      if (!fechada && copiaJa) ja.arq = copiaJa;
      if (fechada) { ja.arq = copiaJa || a; ja.semMini = false; if (ja.situacao === 'sem-arquivo' || ja.situacao === 'erro') ja.situacao = CELULAR ? 'espera' : 'fila'; }
      if (antiga) {                                // troca de foto por uma que já estava no histórico: ela passa a valer por este setor
        if (ja === antiga) { mesma = true; lote.repetidas++; continue; }
        ja.anulada = null; ja.descartada = false; ja.troca = null; ja.setorManual = setorParaPor(ja); ja.quandoManual = destino.quando; trocada = ja; lote.reabertas++;
      } else if (ja.anulada) {                     // era de uma rodada reiniciada: volta para a conta, sem a correção manual antiga
        const mexida = Boolean(ja.localManual) || (ja.toques || []).length > 0;
        ja.anulada = null; ja.descartada = false; ja.troca = null; ja.substitui = null; ja.setorManual = null; ja.pilotoManual = null; ja.localManual = null; ja.obs = ''; ja.toques = []; ja.zonas = []; ja.desf = []; ja.obsPend = ''; ja.fala = null; rascunhos.delete(ja.id);          // volta como foto nova: sem o setor nem a rodada em que tinha sido posta à mão
        if (ja.d.quando !== null) ja.quandoManual = undefined;
        if (mexida) {                              // sem as marcas e sem o lugar posto à mão, o número e o encaixe voltam a ser os do motor e do GPS
          const red = ja.situacao === 'contada' ? ja.red || await pegaRed(ja.id) : null;
          ja.vista = null; situar(ja); ja.proj = null; ja.semMapa = false;
          if (red) await naVez(() => refazerSoma(ja, red)); else if (ja.situacao === 'contada') ja.semMapa = true;
          if (ja.situacao === 'contada' && ja.semMapa && ja.pose) ja.recontando = true;
        }
        if (refaz) ja.refaz = refaz; lote.reativadas = (lote.reativadas || 0) + 1;
      } else if (fechada) lote.reabertas++; else lote.repetidas++;
      continue;
    }
    const f = { id: ++seq, ap, arq: a, d, situacao: CELULAR ? 'espera' : 'fila', pessoas: null, mini: '', red: null, proj: null, pose: null, semLugar: '', setorManual: null, setor: null, lado: null, extra: false, descartada: false, andamento: 0, lote: lote.id };
    if (d.latitude !== null && d.longitude !== null) {
      const km = distanciaKm(d.latitude, d.longitude, PAULISTA.lat, PAULISTA.lon);
      if (km > 1.5) d.avisos.push(`foto tirada a ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km da Av. Paulista: fora da planta do evento`);
    }
    if (refaz) f.refaz = refaz;
    if (destino) {
      f.setorManual = setorParaPor(f); f.quandoManual = destino.quando;
      d.avisos.push(antiga ? 'entrou no lugar de ' + antiga.d.arquivo + (f.setorManual ? ', no setor ' + nomeSetor(f.setorManual) : destino.onde ? ' (' + destino.onde + ')' : '') : f.setorManual ? 'colocada à mão no setor ' + nomeSetor(f.setorManual) : 'escolhida à mão para completar o setor ' + nomeSetor(destino.setor) + '; entrou na planta pelo GPS dela');
      if (antiga) trocada = f;
    }
    else if (d.quando === null && cfg.tipo === 'teste') { f.quandoManual = lote.quando; d.avisos.push('sem data e hora gravadas: no teste vale a hora em que foi importada'); }
    if (!d.tem_dados) lote.semDados++;
    lote.bytes += a.size; lote.novas++;
    const copia = await guardaFoto(f.id, a);
    if (geracao !== zeradas) { podaFotos(); return; }
    if (copia) { f.arq = copia; copiadas++; } else semCopia++;
    situar(f);
    fotos.push(f);
    if (!selecionada || !doAtual(selecionada)) selecionada = f;
  }
  if (antiga && trocada) {                         // a antiga sai da conta e fica no histórico, com o nome da que entrou
    const agora = Date.now(), rr = rodadaDe(antiga);
    antiga.descartada = true; antiga.troca = { quando: agora, por: trocada.d.arquivo, porId: trocada.id };
    trocada.substitui = { arquivo: antiga.d.arquivo, id: antiga.id, quando: agora };
    evento(regDe(rr, true), 'troca', `${destino.setor ? nomeSetor(destino.setor) : destino.onde}: foto ${antiga.d.arquivo} trocada por ${trocada.d.arquivo} às ${horaSeg(agora)}`);
    if (selecionada && selecionada !== trocada && !semBanco) selecionada.red = null;
    selecionada = trocada; corrAberta = false;            // a foto que entrou fica selecionada, para acompanhar a contagem dela
  }
  for (const e of mudaramReg) levarRegistro(e, ap);
  lotes.push(lote);
  cartaoLivre = copiadas === arqs.length - (lote.ignoradas - (todos.length - arqs.length)); podaFotos();
  const resumo = [plural(lote.novas, 'foto nova', 'fotos novas')];
  if (lote.reativadas) resumo.push(plural(lote.reativadas, 'voltou do histórico', 'voltaram do histórico'));
  if (lote.deOutro) resumo.push(`${plural(lote.deOutro, 'foto já é', 'fotos já são')} de ${piloto(SOLO[1 - ap].id)}: nada mudou`);
  if (lote.mudaram) resumo.push(`${plural(lote.mudaram, 'passou', 'passaram')} para ${piloto(SOLO[ap].id)}`);
  if (lote.repetidas) resumo.push(plural(lote.repetidas, 'repetida ignorada', 'repetidas ignoradas'));
  if (lote.reabertas) resumo.push(plural(lote.reabertas, 'já estava no histórico', 'já estavam no histórico'));
  if (lote.semDados) resumo.push(plural(lote.semDados, 'sem dados do drone', 'sem dados do drone'));
  lote.resumo = resumo.join(', ');
  cartaoPreso = !cartaoLivre && semCopia > 0;
  if (antiga) lote.resumo = mesma ? 'a foto escolhida é a mesma que já está na rodada: nada mudou' : trocada ? `${destino.setor ? 'foto do setor ' + nomeSetor(destino.setor) + ' trocada' : 'foto trocada (' + destino.onde + ')'}: saiu ${antiga.d.arquivo}, entrou ${trocada.d.arquivo}` : lote.resumo;
  $('fotosSub').textContent = lote.resumo + '. Toque numa foto para ver os dados dela.';
  const voltaram = refaz ? devolverVoos() : [];
  seriePelaFoto(); salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharCadastroAchadas(); fazerMiniaturas(); avisarVolta(voltaram);
  refazerTudo();
  const paraContar = naFila().length > 0;
  if (!paraContar) {
    lote.fim = lote.fim || Date.now(); salvarHist(); desenharCartoes(); publicarSozinho();
    carga({ titulo: CELULAR ? 'Cartão lido' : 'Cartão carregado', feito: 1, total: 1, fim: true, detalhe: `Cartão ${lote.id}: ${lote.resumo}.` + (cartaoLivre ? ' Já pode tirar o cartão.' : cartaoPreso ? ' O computador está sem espaço para guardar a cópia das fotos: para corrigir depois, deixe o cartão no lugar.' : '') + (CELULAR ? ' Toque numa foto para contar.' : '') });
  } else processarFila();
}

const cameraDe = d => Object.keys(CAMERAS).find(k => (d.modelo || '').toUpperCase() === CAMERAS[k].modelo.toUpperCase()) || '';          // a câmera que tirou a foto

// Drone do cadastro ainda sem número de série: a primeira foto da câmera dele preenche (só quando um único drone tem aquele modelo).
function seriePelaFoto() {
  let mudou = false;
  for (const f of fotos) {
    const s = chaveDrone(f); if (!temSerie(s) || deTeste(s) || cadastrada(s)) continue;
    const lado = ladoPeloModelo(f), i = lado ? grupos().findIndex(g => g.id === lado) : -1;
    if (i >= 0 && !cfg.aeronaves[i].serie.trim()) { cfg.aeronaves[i].serie = s; mudou = true; }
  }
  if (mudou) { salvarCfg(); desenharCadastro(); }
}
const poucosPontos = f => cameraDe(f.d) === 'mini5' && Math.max(f.d.largura || 0, f.d.altura || 0) < 6000;          // Mini 5 Pro em 12 MP

async function fazerMiniaturas() {
  for (const f of fotos) {
    if (f.mini || f.semMini || !f.arq) continue;
    try {
      const b = await abrirReduzida(f.arq, CELULAR ? 320 : Math.min(FOTO_REL, f.d.largura || FOTO_REL)), k = Math.min(1, 320 / b.width);
      const c = document.createElement('canvas'); c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
      c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
      f.mini = c.toDataURL('image/jpeg', 0.7);
      if (!CELULAR) await guardaFotoRel(f, b);
      b.close && b.close();
    } catch { f.semMini = true; }
    const img = document.querySelector(`[data-foto="${f.id}"] .sem`);
    if (img && f.mini) img.outerHTML = `<img src="${f.mini}" alt="">`;
  }
}

// Foto nova espera como "fila". Foto já contada que vai ser contada de novo continua valendo, com o número que tem, até o novo ficar pronto.
// Ordem: a foto que o operador acabou de pedir, as fotos novas, e por último as recontagens de várias de uma vez.
const vezNaFila = f => (f.urgente ? 0 : f.recontando ? 2 : 1);
const refeita = f => Boolean(f.recontando && f.pedidoRec && f.pedidoRec.refeita);
const naFila = () => fotos.filter(f => f.arq && !f.descartada && (f.recontando ? f.situacao === 'contada' : f.situacao === 'fila' && !f.sobra)).sort((a, b) => vezNaFila(a) - vezNaFila(b) || (refeita(a) && refeita(b) ? (tempo(b) || 0) - (tempo(a) || 0) : 0));     // refazendo tudo: da rodada mais nova para a mais antiga
const megas = f => (f.d.largura * f.d.altura) / 1e6 || 12;

function mostrarCorrida(f) {
  if (lendo) return;                               // um cartão está sendo lido: a barra é dele, com o aviso para não tirar o cartão
  const fila = naFila().filter(x => x !== f);
  const total = corrida.feitas + fila.length + (f ? 1 : 0);
  let falta = f && f.falta ? f.falta : 0;
  const ritmo = corrida.mp ? corrida.ms / corrida.mp : (f && f.andamento > 0.02 ? (performance.now() - corrida.t0Foto) / (megas(f) * f.andamento) : 0);
  if (f && !f.falta && ritmo) falta = megas(f) * (1 - f.andamento) * ritmo;
  falta += fila.reduce((s, x) => s + megas(x), 0) * ritmo;
  const quanto = !ritmo ? '' : falta < 60000 ? ' · falta menos de 1 minuto' : ` · faltam cerca de ${Math.ceil(falta / 60000)} min`;
  carga({
    titulo: 'Contando as pessoas' + (solo() && f ? ' nas fotos de ' + piloto(SOLO[pilDe(f)].id) : ''), feito: corrida.feitas + (f ? f.andamento : 0), total,
    detalhe: f ? `Foto ${corrida.feitas + 1} de ${total}: ${f.d.arquivo}${quanto}${cartaoLivre ? ' · já pode tirar o cartão' : cartaoPreso ? ' · NÃO tire o cartão: o computador está sem espaço para a cópia' : ''}` : '',
  });
}

// Enquanto conta: a tela não apaga (o MacBook dormindo para a contagem) e o título da aba mostra o andamento para quem está em outra janela.
const TITULO = document.title;
let telaAcesa = null;
async function segurarTela() {
  if (!ocupado || telaAcesa || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  try { const t = await navigator.wakeLock.request('screen'); if (!ocupado || telaAcesa) { t.release(); return; } telaAcesa = t; t.onrelease = () => { if (telaAcesa === t) telaAcesa = null; }; } catch { /* sem a trava: conta igual */ }
}
function soltarTela() { const t = telaAcesa; telaAcesa = null; if (t) t.release().catch(() => {}); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') return; segurarTela(); if (!ocupado) document.title = TITULO; });
addEventListener('focus', () => { if (!ocupado) document.title = TITULO; });
let zeradas = 0;                                  // quantas vezes o aparelho foi zerado: o que estava no meio não entra no histórico novo
const limpaSobraDe = f => { if (!fotos.some(x => x.id === f.id && x.situacao === 'contada')) comMapa.delete(f.id), banco().then(b => b.transaction('red', 'readwrite').objectStore('red').delete(f.id)).catch(() => {}); };
// Cada foto é contada uma vez só. Trocar de setor, mexer no encaixe ou reabrir o aplicativo não conta de novo.
async function processarFila() {
  if (ocupado) return;
  ocupado = true;
  corrida = { feitas: 0, mp: 0, ms: 0, pessoas: 0, erros: 0, t0Foto: 0, manuais: 0 }; segurarTela();
  try {
    for (;;) {
      const f = naFila()[0];
      if (!f) break;
      const refaz = f.recontando === true, geracao = zeradas; let denovo = false;
      if (!refaz) f.situacao = 'contando';
      f.agora = true; f.andamento = 0; f.falta = 0; corrida.t0Foto = performance.now();
      desenhar(); mostrarCorrida(f); document.title = `Contando ${corrida.feitas + 1} de ${corrida.feitas + naFila().filter(x => x !== f).length + 1}`;
      try {
        let b = await createImageBitmap(f.arq);
        f.d.largura = f.d.largura || b.width; f.d.altura = f.d.altura || b.height;
        const t0 = performance.now();
        const escala = escalaDaFoto(f), antes = situar(f);
        // foto na avenida: conta só os ladrilhos que tocam a área de público (com a folga do encaixe e mais 4 m); o resto é telhado e rua vizinha
        const L = antes && !SEM_ATALHO ? ladrilhosDaArea(planta, antes, f.d.largura, f.d.altura, escala.fator, NUCLEO_MOTOR, cfg.encaixe.folga + SOBRA_LADRILHO) : null;
        const parte = L && L.total > 0 && L.total < L.nx * L.ny;
        const contar = () => motor.contar(f.id, b, { fator: escala.fator, ladrilhos: parte ? L.usar : null, semFiltro: cfg.filtro === false, conferir: f.conferir ? Math.min(LEITURAS, Math.max(2, f.conferir)) : 0, gsd: escala.gsd, noite: fotoNoturna(f) }, a => {
          f.andamento = a.feito / a.total; f.parcial = a.soma;
          f.falta = a.feito ? (a.ms / a.feito) * (a.total - a.feito) : 0;
          atualizarAndamento(f); mostrarCorrida(f);
        });
        let r;
        try { r = await contar(); } catch (e) {       // o motor caiu ou travou (a placa de vídeo pode sumir quando o computador dorme): liga de novo e tenta mais uma vez
          if (geracao !== zeradas || String(e && e.message) === 'parado') throw e;
          motor.religar(); b = await createImageBitmap(f.arq); r = await contar();
        }
        // Da contagem fica guardado um mapa reduzido (blocos de meio metro no chão); o mapa inteiro é pesado demais para ficar na memória.
        const pose = situar(f);
        const red = reduzir(r.dens, r.wd, r.hd, pose ? pose.gsd : 0, r.cel);
        red.duv = r.duv || null;                    // na recontagem conferida: as marcações que só uma das duas vezes viu
        red.pts = r.pts || null;                    // marcações: onde o motor viu gente espalhada (x, y na foto, e quantas pessoas)
        await naVez(async () => {                   // um toque dado neste instante espera a contagem nova terminar de ser guardada (e o contrário)
        if (geracao !== zeradas) return;
        refazerZonas(f, red);                       // as regiões que a observação mandou tirar valem também para as marcações novas
        const daFoto = r.soma, somaFinal = aplicarToques(f, red, daFoto, escala.gsd);          // o que o operador marcou na foto continua valendo na contagem nova
        const noBanco = await guardaRed(f.id, red);
        // a correção manual da foto, se houver, continua valendo: contar de novo só troca o número automático
        Object.assign(f, { pessoas: somaFinal, semFiltro: typeof r.semFiltro === 'number' ? r.semFiltro : r.soma, filtro: Boolean(r.filtro), aperto: Math.round(r.aperto || 0), escuro: Math.round(r.escuro || 0), red: noBanco && selecionada !== f ? null : red, ms: performance.now() - t0, modo: r.modo, situacao: 'contada', andamento: 1,
          ladr: parte ? { nx: L.nx, ny: L.ny, fator: escala.fator, usar: Array.from(L.usar).join('') } : null,
          motorV: r.v || MOTOR_V, escala: { fator: Math.round(r.fator * 1e6) / 1e6, alvo: Math.round(escala.alvo * 1000) / 1000, h: Math.round(escala.h), cm: Math.round(escala.gsd * 1000) / 10, origem: escala.origem, ...(escala.rapida ? { rapida: true } : {}) }, marcas: r.pts ? r.pts.length / 3 : 0 });
        f.conferida = Boolean(r.conferida);
        await encaixar(f, red);
        if (f.pedidoRec && f.pedidoRec.refeita) {   // refeita com o motor novo, igual em todas as rodadas
          soltarManual(f, 'rodada refeita com a contagem corrigida');
          const depois = Math.round(autoDaFoto(f) || 0);
          f.recont = null; f.correcoes = [...(f.correcoes || []), { acao: 'recontada', quando: Date.now(), anterior: f.pedidoRec.antes, valor: depois, auto: depois, setor: null, regiao: regiaoDaFoto(f).tipo, origem: 'rodada refeita com a contagem corrigida', obs: '' }];
          f.pedidoRec = null;
        } else if (f.pedidoRec) {                   // recontagem pedida no botão: guarda o antes e o depois
          const depois = Math.round(autoDaFoto(f) || 0), quando = Date.now();
          if (f.conferida) f.recont = { antes: f.recont && f.pedidoRec.primeiro !== undefined ? f.pedidoRec.primeiro : f.pedidoRec.antes, depois, quando, vezes: r.conferida, serie: [...((f.conferida && f.recont && f.recont.serie) || [f.pedidoRec.antes]), depois].slice(-8) }; else f.recont = null;
          f.correcoes = [...(f.correcoes || []), { acao: 'recontada', quando, anterior: f.pedidoRec.antes, valor: depois, auto: depois, setor: null, regiao: regiaoDaFoto(f).tipo, origem: f.conferida ? `recontagem automática (média de ${r.conferida} contagens)` : 'contagem normal', obs: '' }];
          f.pedidoRec = null;
          if (f.fala && f.fala.falta) { const q = perguntaFalta(depois).pergunta, de = f.fala.falta; f.fala = { txt: `Contei de novo: de ${int(de)} para ${int(depois)}. Se ainda faltar gente, toque no número certo:`, opcoes: q.opcoes, ctx: f.fala.ctx }; }
        }
        // o lugar da foto mudou enquanto ela era contada, e o pedaço que interessa agora não foi contado: volta para a fila (uma vez por lugar)
        if (f.semMapa && f.pose && !f.descartada && antes && (f.pose.s !== antes.s || f.pose.t !== antes.t || f.pose.gsd !== antes.gsd)) denovo = true;
        if (f.obsPend && !denovo) await aplicarPendente(f);
        });
        corrida.mp += megas(f); corrida.ms += f.ms; corrida.pessoas += f.pessoas; corrida.manuais += temManual(f) ? 1 : 0;
      } catch (e) {
        if (refaz) {                                // a contagem que já valia fica como estava
          if (f.pedidoRec) f.conferir = f.pedidoRec.conferirAntes;
          f.falhaRec = 'Não consegui contar de novo: a foto não abriu. O número anterior continua valendo. Importe o cartão de novo e tente outra vez.';
        } else { f.situacao = 'erro'; f.erro = String(e && e.message || e); }
        f.pedidoRec = null; corrida.erros++;
      }
      if (geracao !== zeradas) { corrida = { feitas: 0, mp: 0, ms: 0, pessoas: 0, erros: 0, t0Foto: 0, manuais: 0 }; limpaSobraDe(f); continue; }          // o aparelho foi zerado no meio desta foto
      f.recontando = denovo; f.urgente = denovo; f.agora = false; corrida.feitas++;
      for (const l of lotes) {
        if (!l.fim && fotos.filter(x => x.lote === l.id).every(x => x.situacao === 'contada' || x.situacao === 'erro' || x.descartada || x.sobra)) l.fim = Date.now();
      }
      salvarHist(); organizar(); desenhar();
      if (selecionada === f) desenharDetalhe();
    }
  } finally {
    ocupado = false; soltarTela();
    document.title = document.hasFocus() || !corrida || !corrida.feitas ? TITULO : corrida.erros ? '⚠ Foto sem contar' : '✓ Contagem pronta';
    if (corrida && corrida.feitas && fotos.length && !lendo) {
      carga({
        titulo: corrida.erros ? `ATENÇÃO: ${plural(corrida.erros, 'foto não foi contada', 'fotos não foram contadas')}` : 'Contagem concluída', feito: corrida.feitas - corrida.erros, total: corrida.feitas, fim: !corrida.erros,
        detalhe: (corrida.erros ? 'Importe o mesmo cartão de novo: só as que faltam são contadas. ' : '') + plural(corrida.feitas - corrida.erros, 'foto contada', 'fotos contadas') + (corrida.manuais ? `. ${plural(corrida.manuais, 'correção manual foi mantida', 'correções manuais foram mantidas')}` : '') + `. Terminou às ${hora(Date.now())}.`,
      });
    }
    corrida = null;
    publicarSozinho();
  }
}

// ---------- telas: cartão e contagem
function textoSituacao(f) {
  if (f.anulada) return ['—', 'anulada'];
  if (f.descartada) return ['—', f.troca ? 'trocada' : 'descartada'];
  if (f.sobra) return ['—', 'de sobra'];
  if (f.recontando) return [int(oficial(f)), f.agora ? `de novo: ${Math.round(100 * f.andamento)}%` : 'vai recontar'];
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
  if (f === selecionada) desenharAuto();
  const p = document.querySelector(`[data-setor-foto="${f.id}"]`);
  if (p) { p.querySelector('b').textContent = a; p.querySelector('span').textContent = b; }
}

function textoAlerta(a) {
  if (a.tipo === 'quadrantes') return `${nomeSetor(a.setor)}: ${plural(a.n, 'quadrante', 'quadrantes')} com 4 ou mais pessoas por m² (pior: ${a.pior}, com ${dec(a.dens_max)})`;
  return `${nomeSetor(a.setor)}: ${pct(a.ocupacao)} da lotação${a.ocupacao >= 1 ? '. Pela planta, o acesso fecha e a via vira saída de emergência' : ''}`;
}
// No link de resultados vale a última revisão publicada da rodada; sem revisão, a publicação original (que nunca muda).
const vigente = p => (p && Array.isArray(p.revisoes) && p.revisoes.length ? p.revisoes.at(-1) : p);
function fnv(txt) { let h = 0x811c9dc5; for (let i = 0; i < txt.length; i++) { h ^= txt.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }
// A rodada daqui está diferente do que está valendo no link?
// Publicada antes do modo de um piloto por vez: junta os dois pilotos, e nenhuma rodada de um piloto só pode substituir.
const pubAntiga = p => solo() && Boolean(p) && (p.pil === undefined || p.pil === null);
function mudouDepoisDePublicar(r) {
  if (!r.pub || !r.calc || r.aContar || pubAntiga(r.pub)) return false;
  if (solo() && r.pub.pil !== r.pil) return true;
  const v = vigente(r.pub);
  return v.marca ? v.marca !== fnv(marcaDe(soDoLink(retrato(r)))) : Math.round(r.calc.resumo.total.central) !== v.total.central;
}
// O que dizer sobre a publicação de uma rodada, e se o botão fica ligado.
function estadoPublicacao(r) {
  if (r.pub) {
    const v = vigente(r.pub), rev = v !== r.pub ? v : null, mudou = mudouDepoisDePublicar(r);
    return { feito: true, revisar: mudou, podeRevisar: mudou && ligada && !publicando,
      texto: `Publicada no link de resultados como rodada ${r.pub.n}, às ${hora(r.pub.publicada_em || Date.now())}.` + (pubAntiga(r.pub) ? ' Ela junta os dois pilotos (versão anterior do programa) e não muda por aqui.' : '') + (rev ? ` Revisão ${rev.k} publicada às ${hora(rev.publicada_em)}.` : '') +
        (mudou ? (ligada ? ' Os números daqui mudaram depois: publique a revisão para atualizar o link. A publicação anterior continua guardada lá.' : ' Os números daqui mudaram depois. Para publicar a revisão, ligue a chave de acesso no Cadastro.') : '') };
  }
  if (!r.calc) return { texto: 'Nenhum setor medido ainda: não há o que publicar.' };
  if (r.aContar) return { texto: `Aguardando a contagem de ${plural(r.aContar, 'foto', 'fotos')}.` };
  const faltam = r.fotos.filter(f => !f.descartada && !f.sobra && (f.situacao === 'erro' || f.situacao === 'sem-arquivo')).length;
  if (faltam) return { pode: ligada && !publicando, texto: `ATENÇÃO: ${plural(faltam, 'foto não foi contada', 'fotos não foram contadas')}. Importe o cartão de novo antes de publicar.` };
  if (!ligada) return { texto: 'Para publicar, ligue a chave de acesso no Cadastro.' };
  if (publicando) return { texto: 'Publicando' };
  const quase = TODOS_SETORES.filter(id => { const c = r.calc.resumo.setores[id].cobertura; return c >= AREA_MEDIDA && c < 0.995; });
  return { pode: true, texto: (cfg.sozinho && r.completa && velhaParaSozinha(r) ? 'As fotos têm mais de 3 horas: esta rodada não vai sozinha para o link, só por este botão. ' : '') + (r.pendentes.length ? `Rodada parcial: ${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}. O que não foi fotografado sai como "sem medição".` : porTrecho() ? 'Rodada completa: os 18 setores estão medidos.' + (quase.length ? ` Falta um pedaço pequeno em ${listaSetores(quase)}.` : '') : 'Rodada completa: os 18 setores têm foto.') };
}

// ---------- antes de publicar: o que conferir primeiro
// Olha só o que o programa já sabe (drone, hora, fotos sem contar, volta anterior do mesmo piloto) e diz por onde começar. Não muda contagem nenhuma.
const velhaParaSozinha = r => r.ini !== null && Date.now() - r.fim > 3 * 3600000;          // publicar sozinho só vale para rodada recente
const RODADA_VELHA = 16 * 3600000;             // a operação dura 12 horas: rodada mais antiga que isto não é desta noite
const AVISO_CONFERIR = /borrão|em pé|apontada para baixo|desvirada|diferem|km da Av/;
const rodadaVelha = r => r.ini !== null && Date.now() - r.fim > RODADA_VELHA;
function conferencia(r) {
  if (!solo() || !r.calc || r.aContar || (r.pub && !mudouDepoisDePublicar(r))) return null;
  const graves = [], itens = [], validas = r.fotos.filter(f => !f.descartada && !f.sobra), S = r.calc.resumo.setores;
  const trocados = r.fotos.filter(droneTrocado), semContar = validas.filter(f => f.situacao === 'erro' || f.situacao === 'sem-arquivo');
  if (semContar.length) graves.push(`${plural(semContar.length, 'foto não foi contada', 'fotos não foram contadas')}: importe o cartão de novo`);
  if (r.fim > Date.now() + 3 * 60000) graves.push(`a hora gravada nas fotos (${hora(r.fim)} de ${dia(r.fim)}) ainda não chegou: o relógio do drone está adiantado`);
  if (cfg.tipo === 'oficial' && rodadaVelha(r)) graves.push(`as fotos são de ${dia(r.ini)}, às ${hora(r.ini)}: não são desta operação`);
  const foto = (f, txt) => { if (f && !itens.some(x => x.f === f)) itens.push({ f, txt }); };
  for (const a of r.calc.resumo.alertas) if (a.nivel === 'critico') foto(estadoSetor(r, a.setor).fotos[0], `${nomeSetor(a.setor)} está em nível crítico`);
  // comparação com a volta anterior do mesmo piloto: só setor bem medido nas duas, e diferença grande
  const antes = rodadas.filter(x => x !== r && x.calc && x.ini !== null && x.pil === r.pil && x.fim < r.ini && r.ini - x.fim < 2 * 3600000).at(-1);
  if (antes) {
    const A = antes.calc.resumo.setores;
    const saltos = Array.from({ length: N_SETORES }, (_, k) => k + 1).filter(id => S[id].cobertura >= AREA_MEDIDA && A[id].cobertura >= AREA_MEDIDA)
      .map(id => ({ id, de: A[id].central, para: S[id].central })).filter(x => Math.abs(x.para - x.de) >= 100 && Math.max(x.para, x.de) >= 2.5 * Math.min(x.para, x.de))
      .sort((a, b) => Math.abs(b.para - b.de) - Math.abs(a.para - a.de));
    for (const x of saltos) foto(estadoSetor(r, x.id).fotos[0], `${nomeSetor(x.id)}: eram ${cem(x.de)} às ${hora(antes.ini)}, agora ${cem(x.para)}`);
  }
  const doze = validas.filter(poucosPontos); if (doze.length) foto(doze[0], `${plural(doze.length, 'foto saiu', 'fotos saíram')} em 12 MP: ponha a câmera do Mini 5 Pro em 50 MP no próximo voo`);
  for (const f of validas) { const a = f.d.avisos.find(t => AVISO_CONFERIR.test(t)); if (a) foto(f, a); }
  return { grave: graves.length > 0 || trocados.length > 0, trocado: trocados.length > 0, graves, itens, pendentes: r.pendentes.length, antes };
}
let publicarArmado = null;                      // com aviso grave, publicar pede um segundo toque: rodada oficial não sai mais do link
const armadoPara = r => Boolean(publicarArmado) && publicarArmado.chave === r.chave && Date.now() - publicarArmado.quando < 8000;
function seloDaRodada(r, c) {
  if (!c) return '';
  if (c.trocado && !c.graves.length) return '';          // o aviso "Confira o piloto", logo acima, já diz o que fazer
  const ok = !c.graves.length && !c.itens.length && !c.pendentes, vista = c.itens.slice(0, 5), resto = c.itens.length - vista.length;
  const conhecido = r.fotos.every(f => f.descartada || ladoPeloCadastro(chaveDrone(f)) || ladoPeloModelo(f)), dono = esc(piloto(SOLO[r.pil].id));          // drone fora do cadastro e de outro modelo: não dá para dizer de quem é
  if (ok) return `<div class="aviso bom confere" role="status"><b>${ligada ? 'Pode publicar.' : 'As fotos estão em ordem.'}</b> Os 18 setores estão medidos${conhecido ? `, o drone é o de ${dono}` : ''} e todas as fotos foram contadas.${conhecido ? '' : ` O drone não é o de ${esc(piloto(SOLO[0].id))} nem o de ${esc(piloto(SOLO[1].id))}: confira se estas fotos são mesmo de ${dono}.`}${c.antes ? ` Nenhum setor mudou muito desde as ${hora(c.antes.ini)}.` : ''}</div>`;
  return `<div class="aviso confere${c.graves.length ? ' grave' : ''}" role="status"><b>${c.graves.length ? 'Não publique ainda:' : 'Confira antes de publicar:'}</b> ${esc([...c.graves, c.pendentes ? `${plural(c.pendentes, 'setor está sem foto ou medido', 'setores estão sem foto ou medidos')} só em parte` : ''].filter(Boolean).join('; '))}${c.graves.length || c.pendentes ? '.' : ''}` +
    (vista.length ? `<div class="linha">${vista.map(x => `<button type="button" class="bt" data-abrir="${x.f.id}">${esc(x.txt)}</button>`).join('')}${resto ? `<span class="nota">e mais ${plural(resto, 'foto', 'fotos')}</span>` : ''}</div>` : '') + '</div>';
}

// Um setor na tela: nome, público e hora da medição.
function celulaSetor(r, ri, id, f) {
  const nome = nomeSetor(id);
  if (porTrecho() && !f) return celulaDoTrecho(r, ri, id, nome);
  if (!f) return `<button type="button" class="st falta" data-setor="${ri}|${id}" aria-label="${nome}: pendente. Escolher a foto à mão"><small>${nome}</small><b>pendente</b><span>escolher a foto</span></button>`;
  const contada = f.situacao === 'contada', v = r.calc ? r.calc.resumo.setores[id] : null;
  if (!contada) { const [a, b] = textoSituacao(f); return `<button type="button" class="st ${f.situacao === 'contando' ? 'indo' : ''}" data-abrir="${f.id}" data-setor-foto="${f.id}" aria-label="${nome}"><small>${nome}</small><b>${a}</b><span>${b}</span></button>`; }
  const inteira = Boolean(r.calc && r.calc.inteiras.has(id)), parcial = Boolean(v && !inteira && v.cobertura < 0.995);
  const quando = horaFoto(f) !== null ? hora(horaFoto(f)) : 'sem hora';
  const man = manualVale(f);                     // setor com a contagem corrigida à mão: mostra o número exato, sem arredondar
  const notas = [man ? 'manual' : '', quando, parcial ? `${pct(v.cobertura)} da área` : '', inteira ? 'foto inteira' : ''].filter(Boolean).join(' · ');
  return `<button type="button" class="st ${parcial && v.cobertura < 0.9 ? 'parcial' : 'ok'}${man ? ' man' : ''}" data-abrir="${f.id}" data-setor-foto="${f.id}" aria-label="${nome}${man ? ': contagem corrigida manualmente' : ''}"><small>${nome}</small><b>${v ? (man ? int(v.central) : cem(v.central)) : int(oficial(f))}</b><span>${notas}</span></button>`;
}

// Foto por foto: as pessoas de cada foto, as que já estão na conta por outra foto e as que entram na soma. Do palco para o fim.
const setoresAbertos = new Set();
function ruasDaFoto(f) {
  const st = f.pose && planta ? setorDoLado(planta, 'MASP', f.pose.s) : null; if (!st) return '';
  return (st.trecho || '').split(' – ').map(x => x.trim()).join(' e ') + ` · a ${int(Math.max(0, f.pose.s))} m do palco`;
}
function linhasPorFoto(r) {
  if (!r.calc || !r.calc.juntada) return [];
  return r.contadas.filter(f => r.calc.porFoto.has(f.id)).map(f => ({ f, u: r.calc.porFoto.get(f.id) })).sort((a, b) => a.u.s - b.u.s);
}
const densFoto = u => (u.area >= 25 ? num(u.cabecas / u.area, 1) : '—');
const numCurto = f => { const m = /_(\d{4})_D/i.exec(f.d.arquivo); return m ? m[1] : f.d.arquivo; };
function tabelaPorFoto(r) {
  const L = linhasPorFoto(r); if (!L.length) return '';
  const S = k => L.reduce((a, x) => a + x.u[k], 0);
  return `<div class="pf"><table><thead><tr><th>Foto</th><th class="lg">Onde</th><th class="n">Pessoas na foto</th><th class="n">Repetidas em outra foto</th><th class="n">Entram na soma</th><th class="n">Por m²</th></tr></thead><tbody>${L.map(({ f, u }) => `<tr data-abrir="${f.id}"><td><button type="button" class="nf" data-abrir="${f.id}" aria-label="Abrir a foto ${esc(numCurto(f))}">${esc(numCurto(f))}</button><small>${horaFoto(f) !== null ? hora(horaFoto(f)) : ''}${manualVale(f) ? ' · manual' : ''}</small></td><td class="lg">${esc(ruasDaFoto(f))}</td><td class="n">${int(u.naFoto)}</td><td class="n">${u.outras ? '− ' + int(u.outras) : '0'}</td><td class="n"><b>${int(u.entram)}</b></td><td class="n">${densFoto(u)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td class="lg">${plural(L.length, 'foto', 'fotos')}</td><td class="n">${int(S('naFoto'))}</td><td class="n">− ${int(S('outras'))}</td><td class="n"><b>${int(S('entram'))}</b></td><td></td></tr></tfoot></table></div>`;
}

// Por trecho: o setor é medido por todas as fotos que o alcançam. Tocar nele abre a foto que mede a maior parte.
const falhou = e => e.fotos.some(x => x.situacao === 'erro' || x.situacao === 'sem-arquivo');          // tem foto, mas ela não foi contada: importar de novo, não voar de novo
function celulaDoTrecho(r, ri, id, nome) {
  const e = estadoSetor(r, id), v = r.calc ? r.calc.resumo.setores[id] : null, f = e.fotos[0];
  if (!f || (e.pendente && !e.parcial)) return `<button type="button" class="st falta" data-setor="${ri}|${id}" aria-label="${nome}: pendente. Escolher a foto à mão"><small>${nome}</small><b>pendente</b><span>${falhou(e) ? 'a foto não contou' : 'sem foto'}</span></button>`;
  const horas = e.fotos.map(horaFoto).filter(h => h !== null), quando = horas.length ? hora(Math.min(...horas)) : 'sem hora', man = corrigidasNoSetor(r, id).length > 0;
  if (e.contando) return `<button type="button" class="st indo" data-abrir="${f.id}" aria-label="${nome}: contando"><small>${nome}</small><b>${e.contadas} de ${e.fotos.length}</b><span>${e.fotos.length === 1 ? 'foto contada' : 'fotos contadas'}${e.parcial ? ` · só ${pct(e.prevista)} da área` : ''}</span></button>`;
  const notas = [man ? 'manual' : '', quando, e.cob < 0.995 ? `${e.pendente ? 'só ' : ''}${pct(e.cob)} da área` : plural(e.fotos.length, 'foto', 'fotos')].filter(Boolean).join(' · ');
  return `<button type="button" class="st ${e.pendente ? 'parcial' : 'ok'}${man ? ' man' : ''}" data-abrir="${f.id}" aria-label="${nome}${man ? ': contagem corrigida manualmente' : ''}"><small>${nome}</small><b>${v ? (man ? int(v.central) : cem(v.central)) : '—'}</b><span>${notas}</span></button>`;
}
// Os setores de um piloto. Por trecho, separados pelos dois lados da avenida.
function gradeSetores(r, ri, L) {
  if (solo()) return `<div class="setores">${L.setores.map(id => (id === 11 ? '<i class="quebra" aria-hidden="true"></i>' : '') + celulaSetor(r, ri, id, r.vaga.get(id) || null)).join('')}</div>`;
  if (!porTrecho()) return `<div class="setores">${L.setores.map((id, k) => celulaSetor(r, ri, id, L.vagas[k])).join('')}</div>`;
  return LADOS.map(lado => { const ids = L.setores.filter(id => lado.setores.includes(id)); return `<div class="meia ${lado.classe}"><span class="meia-nome">${lado.nome}</span><div class="setores">${ids.map(id => celulaSetor(r, ri, id, r.vaga.get(id) || null)).join('')}</div></div>`; }).join('');
}

function desenhar() {
  if (selecionada && !doAtual(selecionada)) { selecionada = null; corrAberta = false; }
  desenharPiloto();
  $('cabEmpresa').textContent = cfg.empresa || 'MKAS Drone';
  $('cabEvento').textContent = cfg.evento || '';
  $('cabTipo').textContent = cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste';
  const tr = porTrecho(), rota = rotaAtual(), nFotos = fotosPorRodada();
  $('pontosTxt').textContent = grupos().map(g => `${piloto(g.id)}: ${tr ? faixaSetores(g.setores) : `${g.setores.length} setores do lado ${g.curto}`}`).join(' · ');
  $('tRotaSub').textContent = (tr ? `Cada rodada junta as fotos tiradas em sequência pelos dois drones: ${rota ? rota.trechos.map(x => `${x.pontos.length} do ${ladoDe(x.id).drone}`).join(' e ') : nFotos}. Cada drone cobre os dois lados da avenida no trecho dele, e cada setor é medido por todas as fotos que o alcançam.` : 'Cada rodada junta as fotos tiradas em sequência, uma por setor: 10 do lado MASP (Drone 01) e 8 do lado Alameda Santos (Drone 02).')
    + ` O público sai pela planta do evento, sem contar ninguém duas vezes, e o total é a soma dos dois pilotos. Setor verde: medido. Setor tracejado: pendente; toque nele para escolher a foto à mão.`;
  if (solo()) {
    const quem = cfg.piloto_atual === null ? '' : piloto(SOLO[cfg.piloto_atual].id);
    $('tRota').textContent = quem ? `Pessoas por foto · ${quem}` : 'Pessoas por foto'; $('pontosTxt').textContent = '';
    $('tRotaSub').textContent = 'Cada foto é contada sozinha. Quem aparece em duas fotos entra uma vez só, e o total é a soma das fotos. Toque numa linha para abrir a foto.';
  } else $('tRota').textContent = 'Rodadas: os 18 setores e os dois pilotos';
  $('resetCx').hidden = !podeZerar(); document.querySelector('.importar').classList.toggle('tem', fotos.length > 0);
  const caixa = $('rodadas');
  if (solo() && !rodadas.some(r => cfg.piloto_atual === null || r.pil === cfg.piloto_atual)) caixa.innerHTML = `<p class="vazio">${cfg.piloto_atual === null ? 'Escolha o piloto e importe as fotos dele.' : `Nenhuma foto de ${esc(piloto(SOLO[cfg.piloto_atual].id))} ainda.`} ${voltaTxt()}</p>`;
  else if (!fotos.length) caixa.innerHTML = `<p class="vazio">Nenhuma foto importada ainda. ${tr ? `Cada rodada completa tem ${nFotos} fotos, voando a ${int(cfg.altura_rota)} m: ${rota ? rota.trechos.map(x => `${x.pontos.length} do ${piloto(x.id)}`).join(' e ') : 'dos dois drones'}.` : 'Cada rodada completa tem 18 fotos: 10 do lado MASP e 8 do lado Alameda Santos.'}</p>`;
  else caixa.innerHTML = rodadas.map((r, ri) => {
    if (solo() && cfg.piloto_atual !== null && r.pil !== cfg.piloto_atual) return '';
    if (r.ini === null) return `<div class="rodada"><div class="rodada-cab"><h3>${r.titulo}</h3><div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas</div></div><div class="nota">Estas fotos não têm data e hora gravadas e ficam fora das rodadas: ${r.fotos.map(f => `<button type="button" class="bt" data-abrir="${f.id}">${esc(f.d.arquivo)}</button>`).join(' ')}</div></div>`;
    let numero, extra = '';
    if (r.calc) {
      const t = r.calc.resumo.total;
      numero = `<div class="total"><b>${cem(t.central)}</b> pessoas <span class="nota">${solo() ? '' : 'soma dos dois pilotos · '}entre ${cem(t.minimo)} e ${cem(t.maximo)} · ${pct(t.cobertura)} da área medida</span></div>`;
      if (r.calc.resumo.alertas.length) extra = `<ul class="alertas">${r.calc.resumo.alertas.map(a => `<li class="${a.nivel === 'critico' ? 'crit' : 'aten'}"><b>${a.nivel === 'critico' ? 'Crítico' : 'Atenção'}</b> ${esc(textoAlerta(a))}</li>`).join('')}</ul>`;
    } else numero = `<div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas${r.aContar ? ` · ${r.aContar} sem contar ainda` : ''}</div>`;
    const trocados = r.fotos.filter(droneTrocado);
    if (trocados.length) extra = `<div class="aviso confere grave" role="alert"><b>Confira o piloto: ${plural(trocados.length, 'foto veio', 'fotos vieram')} do drone de ${esc(piloto(SOLO[1 - r.pil].id))}${modeloDo(1 - r.pil) ? ` (${esc(modeloDo(1 - r.pil))})` : ''}</b>, e você escolheu ${esc(piloto(SOLO[r.pil].id))}${modeloDo(r.pil) ? ` (${esc(modeloDo(r.pil))})` : ''}. Se foi engano, escolha o piloto certo lá em cima e importe as mesmas fotos de novo: elas mudam de piloto.</div>` + extra;
    const ep = estadoPublicacao(r), cf = conferencia(r), pedeDois = Boolean(cf && cf.grave);
    const er = estadoRelatorio(r), revisar = Boolean(er && er.n && er.mudou && r.calc && !r.aContar);
    const armado = reinicioArmado && reinicioArmado.ini === r.chave && Date.now() - reinicioArmado.quando < 8000;
    const acoes = seloDaRodada(r, cf) + `<div class="pub${ep.feito ? ' feito' : ''}">${ep.feito ? '' : `<button type="button" class="bt${pedeDois ? '' : ' forte'}" data-publicar="${ri}"${ep.pode ? '' : ' disabled'}>${pedeDois && armadoPara(r) ? 'Confirmar: publicar mesmo com o aviso' : 'Publicar esta rodada no link de resultados'}</button>`}${ep.revisar ? `<button type="button" class="bt forte" data-revisar="${ri}"${ep.podeRevisar ? '' : ' disabled'}>Publicar a revisão no link de resultados</button>` : ''}<button type="button" class="bt${revisar ? ' forte' : ''}" data-relatorio="${ri}">${revisar ? `Gerar o relatório revisado (versão ${er.n + 1})` : `Relatório ${r.completa ? 'completo' : 'parcial'} desta rodada`}</button>${r.calc && !r.aContar ? `<button type="button" class="bt" data-pdf="${ri}">Exportar em PDF</button>` : ''}<button type="button" class="bt" data-reiniciar="${ri}">${armado ? 'Confirmar: apagar esta contagem' : 'Refazer esta rodada'}</button>${er && er.n ? `<span class="rel-estado${er.mudou ? ' mudou' : ''}">${er.mudou ? `Mudou depois do relatório versão ${er.n}` : `Relatório versão ${er.n}, das ${hora(er.quando)}`}</span>` : ''}${cf && ep.texto === 'Rodada completa: os 18 setores estão medidos.' ? '' : `<span class="nota">${esc(ep.texto)}</span>`}</div>` +
      (armado ? '<div class="nota forte-nota" role="status">Toque de novo para confirmar: as fotos desta rodada saem da conta e ficam no histórico.</div>' : '') +
      (reaberta === r.ini ? '<div class="aviso bom" role="status">Rodada reaberta para edição. Toque num setor para trocar a foto ou corrigir a contagem dele; as outras fotos ficam como estão. Depois, gere o relatório de novo: ele sai como versão revisada.</div>' : '');
    const blocos = r.lados.map(L => {
      const fora = L.chaves.filter(k => temSerie(k) && !cadastrada(k) && !deTeste(k));
      if (solo()) return (fora.length ? `<div class="pend">${fora.map(k => `Drone de série <b>${esc(k)}</b> fora do cadastro. ` + perguntaSerie(k)).join('<br>')}</div>` : '') + (r.calc && r.calc.juntada ? tabelaPorFoto(r) + `<details class="porsetor" data-setores="${r.chave}"${setoresAbertos.has(String(r.chave)) ? ' open' : ''}><summary>Ver por setor</summary><div class="quadro">${gradeSetores(r, ri, L)}</div></details>` : `<div class="quadro">${gradeSetores(r, ri, L)}</div>`);
      return `<div class="lado ${L.classe}">
        <div class="lado-cab"><span class="lado-nome"><b>${esc(piloto(L.id))}</b> · ${esc(L.drones.join(', ') || L.drone)} · ${nomeGrupo(L)}</span>
          <span class="selo ${L.medidos === L.setores.length ? 's-ok' : 's-falta'}">${L.medidos} de ${L.setores.length} setores</span>
          ${L.sub ? `<span class="lado-sub">Subtotal <b>${cem(L.sub.central)}</b> pessoas</span>` : ''}
          ${fora.map(k => `<span class="nota">Série ${esc(k)} fora do cadastro. ${perguntaSerie(k)}</span>`).join('')}</div>
        <div class="prog" role="img" aria-label="${L.medidos} de ${L.setores.length} setores medidos"><i style="width:${(100 * L.medidos / L.setores.length).toFixed(0)}%"></i></div>
        ${gradeSetores(r, ri, L)}</div>`;
    }).join('');
    const avisos = [];
    if (solo() && r.calc && r.calc.juntada && !r.aContar) {
      const t = r.calc.resumo.total, sem = t.area_total - t.area_medida;
      if (t.cobertura < 0.97) avisos.push(`<div class="pend"><b>${pct(1 - t.cobertura)} da avenida não apareceu em nenhuma foto</b> (uns ${int(Math.round(sem / 100) * 100)} m²). Quem estava ali não está na soma.</div>`);
    } else if (solo() && r.pendentes.length) {
      const pend = r.pendentes.filter(id => !estadoSetor(r, id).parcial), ruins = pend.filter(id => falhou(estadoSetor(r, id))), sem = pend.filter(id => !ruins.includes(id)), emParte = r.pendentes.filter(id => !pend.includes(id));
      avisos.push(`<div class="pend">${[ruins.length ? `<b>${plural(ruins.length, 'setor com foto que não contou', 'setores com foto que não contou')}:</b> ${esc(ruins.map(nomeSetor).join(', '))}. Importe o cartão de novo.` : '', sem.length ? `<b>${plural(sem.length, 'setor sem foto', 'setores sem foto')}:</b> ${esc(sem.map(nomeSetor).join(', '))}.` : '', emParte.length ? `<b>${plural(emParte.length, 'setor medido em parte', 'setores medidos em parte')}:</b> o número é só do pedaço que apareceu nas fotos.` : ''].filter(Boolean).join(' ')}</div>`);
    } else if (r.pendentes.length) avisos.push(`<div class="pend"><b>${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}.</b> ${esc(textoPendentes(r))}. ${tr && textoPontos(r) ? `Falta foto nos pontos da rota: ${esc(textoPontos(r))}. ` : ''}Toque no setor para escolher a foto.</div>`);
    if (r.semSetor.length) avisos.push(`<div class="pend"><b>${plural(r.semSetor.length, 'foto sem setor', 'fotos sem setor')}</b> (sem GPS na avenida). Abra a foto e escolha o setor dela: ` + r.semSetor.map(f => `<button type="button" class="bt" data-abrir="${f.id}">${esc(f.d.arquivo)}</button>`).join(' ') + '</div>');
    const fora = r.fotos.filter(foraDoTrecho);
    if (fora.length) avisos.push(`<div class="pend"><b>Confira o drone: ${plural(fora.length, 'foto foi tirada', 'fotos foram tiradas')} no trecho do outro piloto.</b> ${[...new Set(fora.map(f => f.lado))].map(l => `${esc(piloto(l))}: ${plural(fora.filter(f => f.lado === l).length, 'foto', 'fotos')}`).join(' · ')}. O público entra no setor certo, pelo GPS. Se o drone é do outro piloto, troque o piloto na foto ou a série no Cadastro.</div>`);
    if (r.extras) avisos.push(`<div class="nota">${plural(r.extras, 'foto a mais', 'fotos a mais')} no mesmo setor: ${r.extras === 1 ? 'ajuda' : 'ajudam'} a completar a área, sem contar ninguém duas vezes.</div>`);
    const nSobra = r.fotos.filter(f => f.sobra).length;
    if (nSobra) avisos.push(`<div class="nota">${plural(nSobra, 'foto de sobra não foi contada', 'fotos de sobra não foram contadas')}, para não gastar tempo: as vizinhas já mostram inteiro tudo o que ${nSobra === 1 ? 'ela mostra' : 'elas mostram'}. Se uma foto contada for descartada, a de sobra entra sozinha no lugar dela.</div>`);
    // rodada antiga já publicada ocupa menos espaço (nada some); a mais nova, a que falta publicar e a que está em edição ficam grandes
    const menor = solo() && ep.feito && !ep.revisar && reaberta !== r.ini && rodadas.some(x => x.ini !== null && x.pil === r.pil && x.ini > r.ini);
    return `<div class="rodada${menor ? ' menor' : ''}" data-rodada="${ri}"><div class="rodada-cab"><h3>${r.titulo}</h3>${numero}</div>${extra}${acoes}${blocos}${avisos.join('')}</div>`;
  }).map((html, ri) => [rodadas[ri].ini, html]).sort((a, b) => (a[0] === null) - (b[0] === null) || b[0] - a[0]).map(x => x[1]).join('');     // a mais nova em cima
  // rodadas reiniciadas à espera das fotos novas
  const esperando = registro.rodadas.filter(e => e.refazer && !rodadas.some(r => r.reg === e) && (cfg.piloto_atual === null || mesmoPil(e, { pil: cfg.piloto_atual })));
  if (esperando.length) caixa.innerHTML = esperando.map(e => `<div class="refazer" role="status"><span><b>${esc(e.refazer.titulo || 'Rodada')} reiniciada às ${hora(e.refazer.quando)}.</b> ${plural(e.refazer.fotos, 'foto ficou', 'fotos ficaram')} no histórico, fora da conta. ${refazendo() === e.id ? 'Importe de novo as fotos deste mesmo voo para refazê-la. Voo novo entra como outra rodada, e esta volta sozinha.' : 'Importe as fotos novas para refazer a rodada.'}</span><button type="button" class="bt" data-desfazer="${e.id}">Desfazer o reinício</button></div>`).join('') + caixa.innerHTML;

  const lista = $('lista');
  for (const id of marcadas) if (!fotos.some(f => f.id === id && doAtual(f))) marcadas.delete(id);
  const visiveis = fotos.filter(doAtual);
  if (!visiveis.length) lista.innerHTML = '<p class="vazio">As fotos aparecem aqui assim que você importar.</p>';
  else { const ini = new Map(visiveis.map(f => [f, (rodadaDe(f) || {}).ini ?? -1])); let grupo = null; const lugar = new Map([...new Set(ini.values())].flatMap(i => ordemNaRodada(visiveis.filter(f => ini.get(f) === i))).map((f, k) => [f, k])); lista.innerHTML = [...visiveis].sort((a, b) => Boolean(a.anulada) - Boolean(b.anulada) || ini.get(b) - ini.get(a) || lugar.get(a) - lugar.get(b)).map(f => {          // a rodada mais nova em cima, como no quadro
    const rf = rodadaDe(f), tit = rf ? rf.titulo : 'Fora das rodadas', cab = tit !== grupo ? `<h3>${tit}</h3>` : ''; grupo = tit;
    const [a, b] = textoSituacao(f);
    const inteiro = (f.anulada ? 'anulada: rodada reiniciada' : f.descartada ? (f.troca ? 'substituída por ' + f.troca.por : 'descartada') : f.sobra ? `as vizinhas já cobrem este pedaço · ${piloto(f.lado)}` : ondeVale(f) ? `${ondeVale(f)} · ${piloto(f.lado)}` : f.extra ? `a mais · ${piloto(f.lado)}` : f.pose && f.lado ? `coberta pelas vizinhas · ${piloto(f.lado)}` : 'sem setor') + (manualVale(f) ? ' · corrigida à mão' : '') + (f.substitui && !f.descartada ? ' · foto trocada' : '');
    const h = horaFoto(f) !== null ? hora(horaFoto(f)) : '';
    // um piloto por vez: o nome dele já está no título da rodada; a hora vem primeiro e o lugar cabe na linha
    const onde = solo() ? (h ? h + ' · ' : '') + (f.lado ? inteiro.replace(` · ${piloto(f.lado)}`, '') : inteiro).replace(/Alameda Santos/g, 'Al. Santos') : inteiro, quando = !solo() && h ? ` · ${h}` : '';
    const al = f.situacao === 'erro' ? 'não contou: ' + f.erro : f.d.avisos[0] || '';
    return cab + `<div class="foto-linha"><input type="checkbox" data-marca="${f.id}"${marcadas.has(f.id) ? ' checked' : ''} aria-label="Marcar ${esc(f.d.arquivo)}"><button type="button" class="foto${selecionada === f ? ' sel' : ''}${manualVale(f) ? ' man' : ''}${f.anulada ? ' anulada' : ''}" data-foto="${f.id}" data-abrir="${f.id}">
      ${f.mini ? `<img src="${f.mini}" alt="">` : '<span class="sem"></span>'}
      <span><span class="nome">${esc(f.d.arquivo)}</span><span class="inf">${esc(onde)}${quando}</span>${al ? `<span class="alerta">${esc(al)}${f.d.avisos.length > 1 && f.situacao !== 'erro' ? ` (+${f.d.avisos.length - 1})` : ''}</span>` : ''}</span>
      <span class="num"><b>${a}</b><small>${b}</small></span></button></div>`;
  }).join(''); }
  desenharLote();
  // fotos contadas com o motor antigo: dá para contar de novo as que estão com o arquivo aberto
  const antigas = MOTOR_V ? fotos.filter(f => f.situacao === 'contada' && !f.descartada && desatualizada(f)) : [], abertas = antigas.filter(f => f.arq);
  $('avisoMotorAntigo').hidden = !antigas.length;
  const refazendoAgora = fotos.filter(f => f.recontando && f.pedidoRec && f.pedidoRec.refeita).length;
  $('motorAntigoTxt').textContent = refazendoAgora ? `Refazendo as rodadas com a contagem corrigida, das mais novas para as mais antigas: faltam ${plural(refazendoAgora, 'foto', 'fotos')}. Deixe esta página aberta. Pode importar voo novo: ele passa na frente.` : `${plural(antigas.length, 'foto foi contada', 'fotos foram contadas')} ${antigas.every(motorEmDia) ? 'com o filtro de presença ' + (cfg.filtro ? 'desligado' : 'ligado') + ', diferente do que está no Cadastro' : 'com o motor antigo'}.` + (abertas.length < antigas.length ? ` ${abertas.length ? 'Só ' + abertas.length + ' estão' : 'Nenhuma está'} com o arquivo aberto: importe as fotos de novo para poder contar.` : '');
  $('btRecontarAntigas').hidden = !abertas.length || refazendoAgora > 0; $('btRecontarAntigas').disabled = ocupado;
  desenharCartoes();
}

function linha(rotulo, valor, vazio) {
  return `<tr><th scope="row">${rotulo}</th><td${valor ? '' : ' class="falta-dado"'}>${valor ? esc(valor) : (vazio || 'não veio na foto')}</td></tr>`;
}

let vezDetalhe = 0;
async function desenharDetalhe() {
  const f = selecionada, vez = ++vezDetalhe;          // dois pedidos ao mesmo tempo: só o último desenha na tela
  $('btCalor').hidden = !f || f.situacao !== 'contada'; $('btGrade').hidden = !f || !f.pose; $('btDescartar').hidden = !f; $('palco').hidden = !f || !f.arq;
  $('btPontos').hidden = !f || f.situacao !== 'contada' || !(f.motorV >= 2); $('palcoLegenda').hidden = true;
  if (riscando && riscando.f !== f) pararDeRiscar(); if (!riscando) $('risco').hidden = true; $('btArea').hidden = !f || !f.arq || f.situacao !== 'contada' || Boolean(f.recontando);
  desenharCorrecao();
  if (!f) { $('btTrocar').hidden = true; $('btContarSobra').hidden = true; }
  $('detSetor').hidden = !f || f.descartada || tempo(f) === null || false; $('detPiloto').hidden = $('detSetor').hidden; $('detObsCx').hidden = !f || f.descartada;
  $('tDet').textContent = !f ? 'Foto selecionada' : f.descartada ? 'Foto fora da conta' : ondeVale(f) ? 'Foto: ' + ondeVale(f) : f.pose ? 'Foto coberta pelas vizinhas' : 'Foto sem setor: escolha o local dela';
  // sem setor, ou com o drone do outro piloto: piloto e local vêm logo abaixo da imagem; nas outras fotos, depois da correção
  const antesDe = $(f && !f.descartada && (droneTrocado(f) || (!f.pose && !f.setor)) ? 'detObsCx' : 'detDados');
  if ($('detLugar').nextElementSibling !== antesDe) antesDe.before($('detLugar'));
  $('detLugar').hidden = !f; $('verCx').hidden = $('btCalor').hidden && $('btGrade').hidden && $('btPontos').hidden || $('palco').hidden;
  if (!f) { $('detSub').textContent = 'Escolha uma foto na lista.'; $('detAvisos').innerHTML = ''; $('detDados').innerHTML = ''; return; }
  const d = f.d;
  $('btDescartar').textContent = f.descartada ? 'Voltar a usar esta foto' : 'Descartar esta foto';
  $('btContarSobra').hidden = !f.sobra || !f.arq;
  $('btTrocar').hidden = f.descartada || f.sobra || (!f.setor && !(porTrecho() && f.pose)) || !rodadaDe(f); $('btTrocar').textContent = porTrecho() ? 'Trocar esta foto' : 'Trocar a foto deste setor';
  $('detSub').textContent = (solo() && f.lado ? piloto(f.lado) + ' · ' : '') + d.arquivo + (f.situacao === 'contada' ? ` · ${pessoasTxt(oficial(f))}` + (manualVale(f) ? ' (corrigida à mão)' : '') : '');
  if (!$('detSetor').hidden) {                     // o operador pode trocar o piloto e o lugar da foto (setor obrigatório para foto sem GPS na operação oficial)
    const autoP = f.pilotoManual === null || f.pilotoManual === undefined, rotaL = rotaAtual(), l = f.localManual, naAv = Boolean(f.pose);
    $('selPiloto').innerHTML = solo() ? SOLO.map((g, i) => `<option value="${i}"${pilDe(f) === i ? ' selected' : ''}>${esc(piloto(g.id))} · ${esc(modeloDo(i) || g.drone)}</option>`).join('') : `<option value="">${autoP && f.lado ? `Automático: ${esc(piloto(f.lado))}` : 'Automático, pelo drone'}</option>` + grupos().map((g, i) => `<option value="${i}"${f.pilotoManual === i ? ' selected' : ''}>${esc(piloto(g.id))} · ${g.drone}</option>`).join('');
    const cabe = rotaL && poseNoPonto(f, rotaL.trechos[0].pontos[0]).ok;          // a foto tem altura, lente e tamanho para entrar na planta num ponto escolhido?
    const igualP = q => Boolean(l) && Math.abs(q.lat - l.lat) < 1e-7 && Math.abs(q.lon - l.lon) < 1e-7;
    const achou = Boolean(l && rotaL && rotaL.trechos.some(t => t.pontos.some(igualP)));
    $('detSetorTxt').textContent = l || naAv ? 'Local da foto' : cabe ? 'Local da foto (ela não tem GPS na avenida)' : 'Local da foto (sem GPS na avenida: vale pelo setor inteiro)';
    $('selSetor').innerHTML = `<option value="">${l ? 'Automático, pelo GPS' : naAv ? 'Automático, pelo GPS: ' + esc(ondeVale(f) || textoLugar(f)) : cfg.tipo === 'teste' ? 'Automático, pela ordem (só no teste)' : 'Sem local'}</option>`
      + (l && !achou ? `<option value="mantem" selected>${esc(l.nome)}</option>` : '')
      + (cabe ? rotaL.trechos.filter(t => !solo() || t.id === SOLO[pilDe(f)].id).map(t => `<optgroup label="${ladoDe(t.id).nome}: pontos de foto">${t.pontos.map(q => `<option value="p|${t.id}|${q.n}"${igualP(q) ? ' selected' : ''}>Ponto ${q.n}: ${esc(listaSetores(q.setores))}</option>`).join('')}</optgroup>`).join('') : '')
      + (porTrecho() && (naAv || l) ? '' : grupos().map(L => `<optgroup label="${cabe ? 'A foto inteira vale por um setor · ' : esc(piloto(L.id)) + ' · '}${L.nome}">${L.setores.map(id => `<option value="${id}"${f.setorManual === id ? ' selected' : ''}>${nomeSetor(id)}</option>`).join('')}</optgroup>`).join(''));
  }
  $('detObs').value = rascunhos.get(f.id) || '';          // o que foi digitado e não salvo não se perde quando a tela redesenha; o que foi salvo aparece embaixo
  const podeMarcar = f.situacao === 'contada' && !f.descartada && Boolean(f.arq) && f.motorV >= 2;
  if (!podeMarcar) marcando = false;
  $('btMarcar').hidden = !podeMarcar; $('btMarcar').setAttribute('aria-pressed', marcando); $('btMarcar').textContent = marcando ? 'Terminar de marcar' : 'Marcar o erro na foto'; $('tela').classList.toggle('marcando', marcando);
  $('btObs').textContent = f.situacao === 'contada' ? 'Salvar e corrigir' : 'Salvar observação'; $('btRevisar').hidden = !podeMarcar || Boolean(f.recontando); desenharObs(f);
  $('marcarTxt').textContent = marcando ? 'Toque na marcação que não é gente: ela sai da conta. Toque onde falta uma pessoa: ela entra. Tocar de novo desfaz.' + (manualVale(f) ? ' Atenção: vale o número digitado à mão. Restaure a contagem automática para estas marcas valerem.' : '') : textoToques(f) ? 'Marcado na foto: ' + textoToques(f) + '.' : '';
  const avisos = [...d.avisos];
  if (f.substitui) avisos.unshift(`Entrou no lugar de ${f.substitui.arquivo}, às ${horaSeg(f.substitui.quando)} de ${dia(f.substitui.quando)}. A foto antiga ficou no histórico, fora da conta.`);
  if (f.troca && f.descartada) avisos.unshift(`Substituída por ${f.troca.por}, às ${horaSeg(f.troca.quando)} de ${dia(f.troca.quando)}: esta foto ficou só no histórico, fora da conta.`);
  if (f.sobra) avisos.unshift('Esta foto não foi contada para não gastar tempo: as vizinhas já mostram inteiro tudo o que ela mostra. Para contar mesmo assim, toque em "Contar esta foto assim mesmo".');
  if (f.anulada) avisos.unshift(`A rodada desta foto foi reiniciada às ${horaSeg(f.anulada.quando)} de ${dia(f.anulada.quando)}: a foto ficou só no histórico, fora da conta. Para usá-la de novo, toque em "Voltar a usar esta foto".`);
  if (f.localManual) avisos.unshift(`Lugar escolhido à mão: ${f.localManual.nome}. O GPS gravado na foto não está sendo usado.`);
  if (!f.arq) avisos.unshift('O arquivo desta foto não está aberto agora. Os dados e a contagem ficaram guardados; para ver a imagem, importe a foto de novo.');
  if (f.situacao === 'contada' && f.pose && f.semMapa) avisos.unshift('A contagem desta foto precisa ser refeita para entrar na planta (o encaixe mudou, ou o mapa dela não está mais guardado): toque em "Contar esta foto de novo"' + (f.arq ? '.' : ', depois de importar a foto de novo.'));
  if (f.situacao === 'contada' && !f.pose && f.setor) avisos.unshift('Sem GPS na avenida: a contagem da foto inteira vale pelo setor ' + nomeSetor(f.setor) + '.');
  if (f.situacao === 'contada' && MOTOR_V && motorEmDia(f) && desatualizada(f)) avisos.unshift(`Contada com o filtro de presença ${f.filtro ? 'ligado' : 'desligado'}, e no Cadastro ele está ${cfg.filtro ? 'ligado' : 'desligado'}. Toque em "Contar esta foto de novo"` + (f.arq ? '.' : ' (antes, importe a foto de novo).'));
  if (f.situacao === 'contada' && MOTOR_V && !motorEmDia(f)) avisos.unshift('Contada com o motor antigo. Para usar o motor atual, toque em "Contar esta foto de novo"' + (f.arq ? '.' : ' (antes, importe a foto de novo).'));
  if (f.situacao === 'contada' && f.filtro && (f.semFiltro || 0) >= 30 && (f.semFiltro - f.pessoas) >= 0.25 * f.semFiltro) avisos.push(`O filtro de presença tirou ${int(f.semFiltro - f.pessoas)} de ${int(f.semFiltro)} nesta foto: é o que o motor contava em sombra, árvore, telhado ou chão. Se nesta foto havia mesmo esse tanto de gente, corrija o número à mão (ou desligue o filtro no Cadastro e conte de novo).`);
  if (f.situacao === 'contada' && f.escala && f.escala.origem === 'cadastro') avisos.push(`A foto não traz a altura de voo: a contagem usou a altura do Cadastro (${int(f.escala.h)} m). Se ela foi tirada de outra altura, acerte a altura no Cadastro e conte de novo.`);
  if (f.situacao === 'contada' && f.escala && f.escala.rapida) avisos.push('Contada no modo de contagem rápida: com menos detalhe, o motor deixa passar mais gente isolada. No teste com multidão o total saiu 13% menor. Se der tempo, use a contagem completa.');
  if (f.situacao === 'contada' && fotoNoturna(f)) avisos.push(`Foto de noite${f.d.exposicao_s > 1 / 90 ? `, com exposição lenta (1/${Math.round(1 / f.d.exposicao_s)} s)` : ''}: a Central mede a lotação da multidão (Jacobs) onde está escuro ou tremido, e ainda pode ficar um pouco a menos. Olhe a frente do palco: se estiver cheio e o mapa quase não marcar gente, toque em "Riscar uma área" e escolha a lotação.`);
  if (f.situacao === 'contada' && f.escala && f.escala.cm >= 2.3) avisos.push(`Pouco detalhe para contar gente espalhada: cada ponto desta foto cobre ${dec(f.escala.cm)} cm de chão (o motor trabalha bem até 2 cm), e uma pessoa ocupa poucos pontos. Nessa escala o motor deixa passar gente isolada e pode tomar luz ou enfeite por gente. ${poucosPontos(f) ? 'Esta foto saiu em 12 MP: ponha a câmera do Mini 5 Pro em 50 MP.' : `Voe a ${int(cfg.altura_rota)} m e importe o arquivo original do cartão, não uma cópia reduzida.`} Confira as marcações.`);
  $('detAvisos').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
  const expo = d.exposicao_s ? (d.exposicao_s >= 1 ? d.exposicao_s + ' s' : '1/' + Math.round(1 / d.exposicao_s) + ' s') : '';
  const chave = chaveDrone(f);
  const direcao = d.camera_direcao ?? d.voo_direcao ?? null;
  $('detDados').innerHTML = [
    linha(porTrecho() && f.pose ? 'Setores que esta foto mede' : 'Setor', f.anulada ? 'anulada: rodada reiniciada' : f.descartada ? (f.troca ? 'substituída por ' + f.troca.por : 'descartada') : ondeVale(f) || (f.extra ? 'a mais: outra foto, mais centrada, vale por este setor' : porTrecho() && f.pose ? 'nenhum: outras fotos cobrem melhor este pedaço' : ''), 'sem setor'),
    linha('Piloto', f.lado ? `${piloto(f.lado)} · ${solo() ? ladoDe(f.lado).drone + (droneTrocado(f) ? ' (a foto veio do drone do outro piloto)' : '') : nomeGrupo(ladoDe(f.lado)) + (grupoAMao(f) ? ' (escolhido à mão)' : '')}` : '', porTrecho() ? 'sem trecho definido' : 'sem lado definido'),
    linha('Aeronave', chave === 'sem-dados' ? '' : nomeDrone(chave) + (temSerie(chave) && !cadastrada(chave) && !deTeste(chave) ? ' (fora do cadastro)' : '')),
    linha('Série da aeronave', d.serie_aeronave),
    linha('Série da câmera', d.serie_camera),
    linha('Modelo', [d.fabricante, d.modelo].filter(Boolean).join(' ')),
    linha('Lente', d.lente || (d.focal_mm ? `${d.focal_mm.toFixed(1).replace('.', ',')} mm` + (d.focal_35mm ? ` (equivale a ${Math.round(d.focal_35mm)} mm)` : '') : '')),
    linha('Exposição', [expo, d.abertura ? 'f/' + d.abertura : '', d.iso ? 'ISO ' + d.iso : ''].filter(Boolean).join(' · ')),
    linha('Data e hora', d.data_hora ? d.data_hora.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$3/$2/$1') + (d.fuso ? ` (fuso ${d.fuso})` : ' (sem fuso gravado)') : ''),
    linha('GPS', d.latitude !== null ? `${d.latitude.toFixed(6)}, ${d.longitude.toFixed(6)}` : ''),
    d.latitude !== null ? `<tr><th scope="row">Conferir o lugar</th><td><a href="https://www.google.com/maps/search/?api=1&query=${d.latitude.toFixed(6)},${d.longitude.toFixed(6)}" target="_blank" rel="noopener noreferrer">Abrir no Google Maps</a></td></tr>` : '',
    linha('Lugar na planta', f.pose ? textoLugar(f) + (f.localManual ? ' (escolhido à mão)' : '') : '', f.semLugar ? 'não entrou na planta: ' + f.semLugar : 'não entrou na planta'),
    f.pose ? linha('Chão coberto pela foto', `${int(f.pose.largura_m)} × ${int(f.pose.altura_m)} m · ${dec(f.pose.gsd * 100)} cm por ponto`) : '',
    linha('Altura sobre a decolagem', d.altura_rel_m !== null ? d.altura_rel_m.toFixed(1).replace('.', ',') + ' m' : ''),
    linha('Direção da câmera', direcao !== null ? Math.round((direcao + 360) % 360) + ' graus a partir do norte' : ''),
    linha('Inclinação da câmera', d.camera_inclinacao !== null ? Math.round(d.camera_inclinacao) + ' graus' + (d.camera_inclinacao <= -85 ? ' (apontada para o chão)' : '') : ''),
    linha('Tamanho', (d.largura ? `${int(d.largura)} × ${int(d.altura)} pontos · ` : '') + mb(d.bytes)),
    linha('Selo do arquivo', d.sha256 ? d.sha256.slice(0, 16) + '…' : ''),
    linha('Cartão baixado', f.lote ? 'Cartão ' + f.lote : ''),
    ...(f.situacao !== 'contada' ? [] : (() => {
      const reg = regiaoDaFoto(f), naPlanta = reg.tipo !== 'foto', rr = rodadaDe(f), uso = pelaPlanta(f) && rr && rr.calc ? rr.calc.porFoto.get(f.id) : null;
      return [
        manualVale(f) ? linha('Contagem que vale', `${pessoasTxt(f.manual.valor)} ${textoRegiao(regiaoDaCorrecao(f))} (corrigida à mão)`) : '',
        uso ? linha('Entra na conta da rodada', uso.partes ? `${pessoasTxt(uso.cabecas)}, em ${plural(uso.partes, 'pedaço de quadrante', 'pedaços de quadrante')}. O resto do que ela vê é medido pelas fotos vizinhas` : 'nada: as fotos vizinhas veem melhor este pedaço') : '',
        linha('Contagem automática', `${pessoasTxt(reg.pessoas)} ${textoRegiao(reg)}` + (f.ms ? ` · contada em ${f.ms < 90000 ? Math.round(f.ms / 1000) + ' s' : (f.ms / 60000).toFixed(1).replace('.', ',') + ' min'} (${f.modo === 'webgpu' ? 'placa de vídeo' : 'processador'})` : '')),
        naPlanta && reg.tipo === 'setor' ? linha('Em toda a área de público da foto', `${pessoasTxt(somaProj(f))}, em ${plural(f.proj.idx.length, 'pedaço de quadrante', 'pedaços de quadrante')}`) : '',
        naPlanta ? linha(f.ladr ? 'Nos trechos contados da foto' : 'Na foto inteira', `${pessoasTxt(f.pessoas)} (inclui o que está fora da área de público; não entra na conta)` + (f.ladr ? ` · contados ${f.ladr.usar.split('1').length - 1} de ${f.ladr.nx * f.ladr.ny} ladrilhos, os que tocam a área de público` : '')) : '',
        f.motorV >= 3 && f.filtro !== undefined ? linha('Filtro de presença', !f.filtro ? 'desligado no Cadastro: vale a contagem sem filtro' : (f.semFiltro || 0) - f.pessoas >= 0.5 ? `tirou ${pessoasTxt((f.semFiltro || 0) - f.pessoas)} ${f.ladr ? 'dos trechos contados' : 'da foto inteira'}: sem o filtro seriam ${int(f.semFiltro)}. É o que o motor tomava por gente em sombra, telhado, árvore ou chão` : 'ligado; não tirou nada nesta foto') : '',
        f.escuro >= 1 ? linha('Acerto de noite (Jacobs)', `acrescentou ${pessoasTxt(f.escuro)} nesta foto: pessoas por m² medidas pela aparência da multidão, onde está escuro ou tremido`) : '',
        f.aperto >= 1 ? linha('Multidão apertada', `acrescentou ${pessoasTxt(f.aperto)} nesta foto: onde uma cabeça encosta na outra o motor vê menos gente do que há`) : '',
        linha('Motor de contagem', f.motorV >= 2 ? `versão ${f.motorV}` + (f.escala ? (f.escala.rapida ? ' · contagem rápida' : '') + ` · foto ${f.escala.fator > 1.04 ? 'reduzida ' + dec(f.escala.fator, 2) + ' vezes, para a escala ' + (f.escala.rapida ? 'da contagem rápida' : 'padrão') : 'contada no tamanho original'} (altura ${f.escala.origem === 'foto' ? 'gravada na foto' : 'do Cadastro'}: ${int(f.escala.h)} m; ${dec(f.escala.cm || 0)} cm de chão por ponto)` : '') : 'versão antiga'),
      ];
    })()),
  ].join('');
  if (!f.arq) return;
  const tela = $('tela');
  try {
    const b = await abrirReduzida(f.arq, Math.min(1400, d.largura || 1400));
    if (vez !== vezDetalhe) { b.close && b.close(); return; }
    tela.width = b.width; tela.height = b.height;
    const ctx = tela.getContext('2d');
    ctx.drawImage(b, 0, 0); b.close && b.close();
    const red = f.situacao === 'contada' && (calor || marcas) ? (f.red || (f.red = await pegaRed(f.id))) : null;
    if (vez !== vezDetalhe) return;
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
    const tocados = f.toques || [], fora = red ? tiradas(f, red) : new Set();
    // marcações: um círculo onde o motor viu uma pessoa (ou um grupinho). Em multidão fechada vale a mancha de calor.
    if (red && red.pts && marcas) {
      const k = tela.width / d.largura, n = red.pts.length / 3, raio = Math.max(4, tela.width / 300);
      let feitas = 0, densas = 0, somaDensas = 0;
      const grandes = [];
      if (n <= MARCAS_MAX) for (let i = 0; i < n; i++) {
        if (fora.has(i)) continue;
        if (red.pts[3 * i + 2] >= 1.8) { densas++; somaDensas += red.pts[3 * i + 2]; grandes.push(i); continue; }
        ctx.beginPath(); ctx.arc(red.pts[3 * i] * k, red.pts[3 * i + 1] * k, raio, 0, 2 * Math.PI);
        ctx.lineWidth = Math.max(3, raio * 0.75); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.stroke();
        ctx.lineWidth = Math.max(1.5, raio * 0.38); ctx.strokeStyle = red.duv && red.duv[i] ? '#ff8a1f' : '#ffe14a'; ctx.stroke();
        feitas++;
      }
      // mancha que vale por mais de uma pessoa: o número dela vai escrito em cima, para ver de onde vem o total da foto
      if (grandes.length && grandes.length <= 400) {
        ctx.font = `700 ${Math.max(13, Math.round(tela.width / 78))}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (const i of grandes) {
          const x = red.pts[3 * i] * k, y = red.pts[3 * i + 1] * k, txt = String(Math.round(red.pts[3 * i + 2]));
          ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.strokeText(txt, x, y); ctx.fillStyle = red.duv && red.duv[i] ? '#ff8a1f' : '#ffe14a'; ctx.fillText(txt, x, y);
        }
      }
      $('palcoLegenda').hidden = false;
      const nDuv = red.duv && n <= MARCAS_MAX ? red.duv.reduce((a, b) => a + b, 0) : 0;
      $('palcoLegenda').textContent = (nDuv ? `Laranja: ${plural(nDuv, 'marcação em dúvida', 'marcações em dúvida')}; olhe ${nDuv === 1 ? 'essa' : 'essas'} primeiro. ` : '') + (n > MARCAS_MAX ? 'Gente demais para marcar uma a uma: vale a mancha de calor.' : !n ? 'Nenhuma marcação: o motor não viu ninguém nesta foto.'
        : (feitas ? `${plural(feitas, 'círculo', 'círculos')}, cada um é uma pessoa` : 'Multidão fechada') + (densas ? `; ${plural(densas, 'mancha com número', 'manchas com número')}, que ${densas === 1 ? 'soma' : 'somam'} ${int(somaDensas)} pessoas` : '') + '. O total é a soma de tudo, sem contar ninguém duas vezes.' + (feitas > densas ? ' Gente espalhada: o motor costuma deixar passar cerca de 1 em cada 4.' : ''));
    }
    for (const t of f.situacao === 'contada' ? tocados.filter(t => t.t === 'area') : []) {
      const k = tela.width / d.largura, x = t.x0 * k, y = t.y0 * k, w = (t.x1 - t.x0) * k, h = (t.y1 - t.y0) * k;
      ctx.setLineDash([12, 8]); ctx.lineWidth = Math.max(3, tela.width / 420); ctx.strokeStyle = t.n ? '#3ddc84' : '#ff5a4d'; ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
      ctx.fillStyle = t.n ? 'rgba(61,220,132,.12)' : 'rgba(255,90,77,.18)'; ctx.fillRect(x, y, w, h);
      ctx.font = `700 ${Math.max(14, Math.round(tela.width / 62))}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.85)';
      const nome = t.n ? pessoasTxt(t.n) : 'fora da conta'; ctx.strokeText(nome, x + 8, y + 8); ctx.fillStyle = '#fff'; ctx.fillText(nome, x + 8, y + 8);
    }
    for (const t of f.situacao === 'contada' ? tocados.filter(t => t.t !== 'area') : []) {          // vermelho com xis: retirado; verde: acrescentado
      const k = tela.width / d.largura, x = t.x * k, y = t.y * k, r = Math.max(7, tela.width / 160);
      for (const [cor, esp] of [['rgba(0,0,0,.85)', 6], [t.t === 'tira' ? '#ff5252' : '#3ddc68', 3]]) {
        ctx.strokeStyle = cor; ctx.lineWidth = esp; ctx.beginPath();
        if (t.t === 'tira') { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); } else { ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); }
        ctx.stroke();
      }
    }
  } catch { if (vez === vezDetalhe) $('palco').hidden = true; }
}

// ---------- correção manual da contagem de uma foto
// O operador digita o número certo para a região da foto: o setor dela; por trecho, toda a área de público que aparece nela ou um setor
// só; a foto inteira, se ela está fora da planta. O número digitado passa a valer na conta; o automático, a hora e a origem ficam
// guardados com a foto.
const alvoDoForm = f => (pelaPlanta(f) ? parseInt($('corrRegiao').value, 10) || null : null);          // por trecho: null = toda a área de público
const setoresNaFoto = f => (pelaPlanta(f) ? TODOS_SETORES.filter(id => autoNoSetor(planta, f.proj, id).partes > 0) : []);
const ondeCorrecao = c => (c.setor ? 'no setor ' + nomeSetor(c.setor) : c.regiao === 'publico' ? 'na área de público da foto' : 'na foto inteira');
const textoRec = f => (f.recont && f.conferida ? ` Corrigida automaticamente às ${horaSeg(f.recont.quando)}: de ${int(f.recont.antes)} para ${int(f.recont.depois)}.` + ` É a média de ${f.recont.vezes || 2} leituras da mesma foto.` + ((f.recont.vezes || 2) < LEITURAS ? ' Tocar de novo faz mais uma leitura.' : ' Já são as 8 leituras possíveis.') : '');
// Uma linha do histórico da foto, em palavras (já com os textos digitados protegidos).
function feitoNaFoto(c) {
  if (c.acao === 'restaurada') return `restaurada a contagem automática (a correção era ${int(c.anterior)})`;
  if (c.acao === 'recontada') return `recontada: de ${int(c.anterior)} para <b>${int(c.valor)}</b>`;
  if (c.acao === 'marcada') return `marcado na foto: ${esc(c.para || 'marcações desfeitas')}, de ${int(c.anterior)} para <b>${int(c.valor)}</b>`;
  if (c.acao === 'piloto') return `piloto trocado de ${esc(c.de)} para <b>${esc(c.para)}</b>`;
  if (c.acao === 'local') return `local trocado de ${esc(c.de)} para <b>${esc(c.para)}</b>`;
  if (c.acao === 'desfeita') return `desfeito: ${esc(c.para)}, de ${int(c.anterior)} para <b>${int(c.valor)}</b>`;
  if (c.acao === 'observacao') return c.para ? `observação: <b>${esc(c.para)}</b>` : 'observação apagada';
  return `corrigida para <b>${int(c.valor)}</b> ${ondeCorrecao(c)}`;
}
const anotar = (f, acao, de, para) => { f.correcoes = [...(f.correcoes || []), { acao, quando: Date.now(), de, para, origem: 'operador' }]; };
function desenharAuto() {
  const f = selecionada, r = f && f.recont && f.conferida ? f.recont : null;
  $('autoTxt').textContent = !f || f.situacao !== 'contada' ? '' : f.recontando ? (f.agora ? `Analisando de novo: ${Math.round(100 * f.andamento)}%. O número só muda quando terminar.` : 'Na fila para analisar de novo.')
    : f.falhaRec ? f.falhaRec : !f.arq ? 'O arquivo desta foto não está mais guardado: importe a foto de novo para corrigir.'
      : r ? `Correção automática pronta, com ${r.vezes || 2} leituras: ${(r.serie && r.serie.length > 2 ? r.serie : [r.antes, r.depois]).map(v => int(v)).join(' → ')}.` + ((r.vezes || 2) < LEITURAS ? ' Pode tocar de novo: cada toque faz mais uma leitura.' : ' Já são as 8 leituras possíveis. Se ainda estiver errado, diga o número ou risque a área.') + (Math.round(autoDaFoto(f) || 0) !== r.depois ? ` Agora, com o que mudou depois na foto: ${int(autoDaFoto(f) || 0)}.` : '') + (manualVale(f) ? ' Está valendo o número digitado à mão: toque em "Restaurar a contagem automática" para usar este.' : '') : '';
  $('btAuto').disabled = !f || !f.arq || Boolean(f.recontando); $('btObs').disabled = false;          // durante a análise a observação é salva; só não pede outra análise
}
function desenharCorrecao() {
  desenharAuto(); desenharSegunda();
  const f = selecionada, cx = $('detCorr');
  cx.hidden = !f || f.situacao !== 'contada' || f.descartada;
  $('btCorrigirTopo').hidden = true; $('btAuto').hidden = !f || f.situacao !== 'contada' || f.descartada;
  if (cx.hidden) { corrAberta = false; return; }
  const trecho = pelaPlanta(f), reg = regiaoDaCorrecao(f), vale = manualVale(f), onde = textoRegiao(reg);
  const pode = reg.tipo === 'foto' || ((reg.tipo === 'setor' || trecho) && reg.partes > 0);
  cx.classList.toggle('man', vale);
  let txt = `Contagem automática: ${pessoasTxt(reg.pessoas)} ${onde}.` + textoRec(f);
  if (vale) {
    const m = f.manual;
    txt = `Vale o número corrigido: ${pessoasTxt(m.valor)} ${onde}. Corrigido às ${horaSeg(m.quando)} de ${dia(m.quando)} · origem: ${m.origem}${m.obs || m.dito ? ' (' + (m.obs || m.dito) + ')' : ''}. A contagem automática dá ${int(reg.pessoas)}` + (Math.round(m.auto) !== Math.round(reg.pessoas) ? ` (dava ${int(m.auto)} quando a correção foi salva).` : '.');
  } else if (temManual(f)) {
    txt += ` Há uma correção guardada (${int(f.manual.valor)}, feita para ${f.manual.setor ? 'o setor ' + nomeSetor(f.manual.setor) : f.manual.regiao === 'publico' ? 'a área de público da foto' : 'a foto inteira'}) que não está valendo, porque ${trecho || f.manual.regiao === 'publico' ? 'a foto não alcança mais essa região, ou mudou a divisão da avenida no Cadastro' : !f.setor ? 'a foto não responde por nenhum setor' : f.manual.setor !== f.setor ? 'a foto agora vale por outro setor' : 'a foto não alcança o setor'}. Salve a correção de novo ou restaure a automática.`;
  }
  if (vale && reg.tipo === 'setor') {             // o setor pode ter pedaços que esta foto não alcança, medidos por outra foto
    const rr = rodadaDe(f), v = rr && rr.calc ? rr.calc.resumo.setores[reg.setor] : null, resto = v ? v.central - f.manual.valor : 0;
    if (v && resto >= 0.5) txt += ` O setor ${nomeSetor(reg.setor)} soma ${int(v.central)}: ${int(f.manual.valor)} desta foto e ${int(resto)} de pedaços do setor ${trecho ? 'medidos por outras fotos' : 'que só outra foto alcança'}.`;
    if (v && v.cobertura < 0.995) txt += ` Esta rodada mede ${pct(v.cobertura)} da área do setor; o resto fica sem medição.`;
  }
  if (!pode) txt += trecho ? ' Nenhum pedaço da área de público aparece o bastante nesta foto: não há onde aplicar uma correção.' : reg.tipo === 'publico' ? ' Esta é uma foto a mais: a correção manual é feita na foto que responde pelo setor. Para corrigir por esta, escolha abaixo o setor dela.' : ' Esta foto não alcança o setor dela: não há onde aplicar uma correção.';
  const r = rodadaDe(f);
  if (r && r.pub && temManual(f) && f.manual.quando > (r.pub.publicada_em || 0)) txt += ` A rodada já estava publicada (rodada ${r.pub.n}): o link de resultados só muda quando você publicar a revisão, no botão da rodada.`;
  $('corrTit').textContent = vale ? 'Contagem corrigida manualmente' : 'Contagem desta foto';
  $('corrTxt').textContent = txt;
  $('btCorrigir').hidden = !pode || corrAberta;
  $('btCorrigirTopo').hidden = true; $('btCorrigir').textContent = vale ? 'Mudar o número' : 'Digitar o número certo';
  $('btRestaurar').hidden = !temManual(f) || corrAberta;
  $('corrForm').hidden = !corrAberta || !pode;
  $('corrRegiaoCx').hidden = !trecho;
  if (!$('corrForm').hidden) {
    const alvo = alvoDoForm(f), rf = regiaoDaFoto(f, alvo), auto = trecho ? ` A contagem automática dá ${int(rf.pessoas)}.` : '';
    $('corrRotulo').textContent = rf.tipo === 'setor' ? `Pessoas no setor ${nomeSetor(rf.setor)}, nesta foto` : rf.tipo === 'publico' ? 'Pessoas na área de público desta foto' : 'Pessoas na foto inteira';
    $('btRecorte').hidden = !(rf.tipo !== 'foto' && f.arq); $('btRecorte').textContent = rf.tipo === 'publico' ? 'Baixar a foto só com a área de público' : 'Baixar a foto só com este setor';
    $('corrAjuda').textContent = rf.tipo === 'setor'
      ? `Digite quantas pessoas há dentro do contorno do setor ${nomeSetor(rf.setor)} nesta foto (deixe a planta ligada para ver o contorno).${auto} O SkyeBrowse conta a foto inteira, com o outro lado da avenida e a calçada: para conferir só o setor, baixe a foto só com este setor e mande essa imagem para ele.`
      : rf.tipo === 'publico' ? `Digite quantas pessoas há nesta foto dentro dos contornos dos setores, somando os dois lados da avenida (deixe a planta ligada para ver os contornos).${auto} O programa reparte esse número entre os setores. Se só um setor está errado, escolha ele em "Onde está o erro". Para conferir em outro programa, baixe a foto só com a área de público.`
        : 'Digite quantas pessoas há na foto inteira. É o mesmo número que o SkyeBrowse mostra quando recebe esta foto.';
  }
  $('btAuto').textContent = f.conferida ? 'Corrigir de novo' : 'Corrigir automaticamente';
  const hist = f.correcoes || [];
  $('corrHist').hidden = !hist.length;
  $('corrHistTab').innerHTML = '<tr><th>Quando</th><td><b>O que foi feito</b> · automática na hora · origem</td></tr>' + hist.map(c =>
    `<tr><th scope="row">${dia(c.quando)} ${horaSeg(c.quando)}</th><td>${feitoNaFoto(c)}${typeof c.auto === 'number' ? ` · automática: ${int(c.auto)}` : ''} · ${esc(c.origem || '')}${c.obs ? ' (' + esc(c.obs) + ')' : ''}</td></tr>`).join('');
  $('btRecontar').hidden = !f.arq;
  $('btRecontar').textContent = f.conferida ? 'Desfazer a correção automática' : 'Repetir a contagem normal';
  $('recontarTxt').textContent = !f.arq ? 'Para recontar, importe esta foto de novo: o arquivo dela não está aberto agora.' : temManual(f) ? 'Contar de novo não apaga a correção manual: ela continua valendo até você restaurar a automática.' : '';
}
function salvarCorrecao() {
  const f = selecionada;
  if (!f || f.situacao !== 'contada' || f.descartada) return;
  const txt = $('corrValor').value.trim(), v = Number(txt);
  if (txt === '' || !Number.isFinite(v) || v < 0 || v > 500000 || Math.round(v) !== v) { $('corrErro').textContent = 'Digite um número inteiro de pessoas, de 0 a 500.000.'; $('corrValor').focus(); return; }
  const reg = regiaoDaFoto(f, alvoDoForm(f));
  if ((reg.tipo === 'publico' && !pelaPlanta(f)) || (reg.tipo !== 'foto' && !reg.partes)) return;
  const m = { valor: v, quando: Date.now(), origem: $('corrOrigem').value, obs: $('corrObs').value.trim().slice(0, 120), setor: reg.setor || null, regiao: reg.tipo, auto: Math.round(reg.pessoas * 10) / 10, motor: f.motorV || 0 };
  f.manual = m; f.correcoes = [...(f.correcoes || []), { acao: 'corrigida', ...m }];
  corrAberta = false; f.desf = []; f.fala = null;
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
}
function restaurarAutomatica() {
  const f = selecionada;
  if (!f || !temManual(f)) return;
  f.correcoes = [...(f.correcoes || []), { acao: 'restaurada', quando: Date.now(), valor: null, anterior: f.manual.valor, setor: f.manual.setor, regiao: f.manual.regiao, auto: Math.round((autoDaCorrecao(f) ?? 0) * 10) / 10, origem: 'operador' }];
  f.manual = null; corrAberta = false; f.desf = []; f.fala = null;
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
}
// Conta de novo fotos já contadas (motor novo, ou altura acertada no Cadastro). A correção manual de cada foto é mantida.
// Corrigir automaticamente: conta a foto duas vezes, a segunda espelhada, e fica com a média; o que só uma das vezes viu sai em laranja.
// Cada toque faz uma leitura a mais (2, 3, 4... até 8), sempre de um jeito diferente, e vale a média de todas: o número se firma a cada toque.
// Sem conferir: volta à contagem normal. O número digitado à mão deixa de valer (fica no histórico): quem toca aqui quer a contagem do programa.
const LEITURAS = 8;
function soltarManual(f, motivo) {
  if (!temManual(f)) return;
  f.correcoes = [...(f.correcoes || []), { acao: 'restaurada', quando: Date.now(), anterior: f.manual.valor, valor: Math.round(autoDaFoto(f) || 0), setor: f.manual.setor || null, regiao: f.manual.regiao, origem: motivo, obs: '' }];
  f.manual = null;
}
function pedirRecontagem(f, conferir) {
  f.falhaRec = ''; f.pedidoRec = { conferirAntes: f.conferir || 0, antes: Math.round(autoDaFoto(f) || 0), ...(f.conferida && f.recont ? { primeiro: f.recont.antes } : {}) };
  if (conferir) soltarManual(f, 'corrigir automaticamente');
  f.conferir = conferir ? Math.min(LEITURAS, Math.max(2, (f.conferida && f.recont ? f.recont.vezes || 2 : 1) + 1)) : 0;
}
function recontarFoto(f, conferir) {
  if (!f || !f.arq || f.situacao !== 'contada' || f.descartada || f.recontando) return;
  marcando = false; pedirRecontagem(f, conferir); f.urgente = true;
  recontar([f]);
}
// Várias fotos de uma vez: as marcadas na lista.
const doLote = () => fotos.filter(f => marcadas.has(f.id) && doAtual(f));
function desenharLote() {
  const fs = doLote(), vis = fotos.filter(f => doAtual(f) && !f.anulada && !f.descartada), conta = fs.filter(podeRecontar);
  $('loteCx').hidden = !vis.length; $('loteTudo').checked = vis.length > 0 && vis.every(f => marcadas.has(f.id));
  $('loteTudo').indeterminate = !$('loteTudo').checked && fs.length > 0;
  $('loteN').textContent = fs.length ? plural(fs.length, 'foto marcada', 'fotos marcadas') + (new Set(fs.map(rodadaDe)).size > 1 ? `, de ${new Set(fs.map(rodadaDe)).size} rodadas` : '') : `Marcar todas (${vis.length})`;
  $('loteAcoes').hidden = !fs.length; desenharTodas();
  $('loteAuto').disabled = !conta.length; $('loteAuto').textContent = conta.length ? `Corrigir automaticamente (${conta.length})` : 'Corrigir automaticamente';
}
const podeRecontar = f => Boolean(f.arq) && f.situacao === 'contada' && !f.descartada && !f.recontando;
function corrigirLote() {
  const fs = doLote().filter(podeRecontar), fora = doLote().length - fs.length;
  if (!fs.length) return;
  marcando = false;
  for (const f of fs) pedirRecontagem(f, true);
  $('loteTxt').textContent = `${plural(fs.length, 'foto vai ser analisada', 'fotos vão ser analisadas')} de novo.` + (fora ? ` ${plural(fora, 'ficou de fora', 'ficaram de fora')}: descartada, sem contar ou com o arquivo fechado.` : '');
  recontar(fs);
}
function trocarPiloto(f, v) {
  const antes = f.lado ? piloto(f.lado) : 'sem piloto';
  if (solo()) f.ap = +v; else f.pilotoManual = v === '0' || v === '1' ? +v : null;
  organizar();
  anotar(f, 'piloto', antes, (f.lado ? piloto(f.lado) : 'sem piloto') + (!solo() && f.pilotoManual === null ? ' (automático)' : ''));
  salvarHist(); desenhar(); desenharDetalhe();
  if (naFila().length) processarFila();          // sem esta foto, uma de sobra pode ter passado a fazer falta
}
const localAgora = f => (f.localManual ? f.localManual.nome : f.setorManual ? nomeSetor(f.setorManual) : f.pose ? 'o lugar do GPS (' + (ondeVale(f) || textoLugar(f)) + ')' : 'sem local');
async function trocarLocal(f, v) {
  if (v === 'mantem') return;
  const antes = localAgora(f), r = rodadaDe(f), tinha = Boolean(f.localManual), rota = rotaAtual(), [tipo, grupo, n] = v.split('|');
  const q = tipo === 'p' && rota ? rota.trechos.find(t => t.id === grupo).pontos[+n - 1] : null, id = q ? null : parseInt(v, 10) || null;
  if (id && r) for (const o of r.fotos) if (o !== f && o.setorManual === id) o.setorManual = null;           // toma o lugar de outra posta à mão no mesmo setor
  f.setorManual = id;
  f.localManual = q ? { lat: q.lat, lon: q.lon, proa: q.proa, nome: nomePonto(grupo, q) } : null;
  if (q || tinha) {                                // mudou de lugar na planta: refaz a posição sem contar de novo; só reconta se o pedaço que interessa não tinha sido contado
    f.vista = null; situar(f); f.proj = null; f.semMapa = false;
    if (f.situacao === 'contada' && f.pose) await encaixar(f);
  }
  organizar(); anotar(f, 'local', antes, localAgora(f));
  salvarHist(); desenhar(); desenharDetalhe();
  if (f.semMapa && f.arq && f.pose) recontar([f]); else if (naFila().length) processarFila();
}
// ---------- a observação do operador muda a contagem
// observacao.js entende o texto; aqui as ações são aplicadas na foto. A ordem é sempre a mesma, também depois de contar de novo:
//   1. a contagem do motor; 2. as marcações retiradas ou postas (à mão, na revisão, ou por região, refeitas sobre as marcações novas);
//   3. o número dito pelo operador (total ou diferença), que vale por cima e nenhuma recontagem muda.
// Salvar a observação só conta de novo quando ela diz que falta gente e não diz quanta: nos outros casos o operador está falando das
// marcações que está vendo, e trocar essas marcações na hora mudaria o que ele acabou de dizer.
const MANCHA_GRANDE = 10;                    // mancha com tantas pessoas não sai junto com a região sem perguntar
const REV_MAX = 40;                          // marcações por revisão guiada
const emFila = fn => naVez(fn).catch(e => { console.error(e); });          // uma correção por vez, para um toque duplo não aplicar duas
const ORIGEM_OBS = 'Observação do operador';

function tiradas(f, red) {                     // quais marcações os toques "tira" apagam
  const s = new Set(), raio = raioToque(f);
  for (const t of f.toques || []) if (t.t === 'tira') { const i = marcaPerto(red, t.x, t.y, raio, s); if (i >= 0) s.add(i); }
    else if (t.t === 'area' && !t.n) for (let i = 0; red.pts && i < red.pts.length / 3; i++) if (red.pts[3 * i] >= t.x0 && red.pts[3 * i] <= t.x1 && red.pts[3 * i + 1] >= t.y0 && red.pts[3 * i + 1] <= t.y1) s.add(i);
  return s;
}
async function refazerSoma(f, red) { f.pessoas = aplicarToques(f, red, f.pessoas, 0); await guardaRed(f.id, red); await encaixar(f, red); }
// Em que setor (ou lado) uma marcação cai, com a mesma malha da conta. Foto fora da planta: null, vale a foto inteira.
function lugarDaMarca(f, x, y) {
  if (!planta || !f.pose) return null;
  const [s, t] = f.pose.cabecaParaPlanta(x, y), i = Math.floor(s / planta.passo), j = Math.floor((t + planta.tMax) / planta.passo);
  const r = i >= 0 && i < planta.ns && j >= 0 && j < planta.nt ? planta.gradeComFolga(cfg.encaixe.folga)[j * planta.ns + i] : 0, setor = r ? planta.partes[r - 1].setor : null;
  return { setor, lado: setor ? ladoDoSetor(setor).id : t >= 0 ? 'MASP' : 'Al. Santos' };
}
// As marcações da foto num lugar (null: todas), sem as já retiradas. conta: cai na área de público, então muda o número da foto.
function marcasDo(f, red, onde = null) {
  const sai = [], fora = tiradas(f, red), W = f.d.largura || red.w * (red.lado || 8 * red.p), H = f.d.altura || red.h * (red.lado || 8 * red.p);
  for (let i = 0; red.pts && i < red.pts.length / 3; i++) {
    if (fora.has(i)) continue;
    const x = red.pts[3 * i], y = red.pts[3 * i + 1], l = lugarDaMarca(f, x, y), setor = l ? l.setor : f.setor, duv = Boolean(red.duv && red.duv[i]);
    if (onde && !(onde.tipo === 'zona' ? x / W >= onde.x[0] && x / W <= onde.x[1] && y / H >= onde.y[0] && y / H <= onde.y[1]
      : onde.tipo === 'duvida' ? duv : onde.tipo === 'setor' ? setor === onde.id : onde.tipo === 'lado' ? (l ? l.lado : setor && ladoDoSetor(setor).id) === onde.lado : false)) continue;
    sai.push({ x, y, v: red.pts[3 * i + 2], duv, setor, conta: !l || (pelaPlanta(f) || !f.setor ? Boolean(l.setor) : l.setor === f.setor) });
  }
  return sai;
}
function refazerZonas(f, red) {                // depois de contar de novo: as regiões mandadas tirar valem para as marcações de agora
  if (!(f.zonas || []).length) return;
  f.toques = (f.toques || []).filter(t => !t.z);
  for (const z of f.zonas) for (const m of marcasDo(f, red, z.onde)) if (!z.max || m.v < z.max) f.toques.push({ t: 'tira', x: m.x, y: m.y, z: 1 });
}
// Número à mão que nasceu de uma diferença ("faltaram 5"): se depois saem marcações, ele desce junto.
function acompanharManual(f, autoAntes) {
  if (!manualVale(f) || !f.manual.dif) return;
  const auto = autoDaCorrecao(f), valor = Math.max(0, Math.round(f.manual.valor - (autoAntes - auto)));
  if (valor === f.manual.valor) return;
  f.manual = { ...f.manual, valor, auto: Math.round(auto * 10) / 10, quando: Date.now() }; f.correcoes = [...(f.correcoes || []), { acao: 'corrigida', ...f.manual }];
}
const guardarAntes = (f, obsAntes) => ({ obs: obsAntes ?? f.obs ?? '', manual: f.manual || null, toques: [...(f.toques || [])], zonas: [...(f.zonas || [])], de: Math.round(oficial(f) || 0) });

// A área que a pessoa riscou (ou a metade da foto que ela citou). O número entra no mapa da contagem, no lugar: setor, foto e rodada continuam somando.
async function aplicarAreas(f, areas) {
  const sai = { fez: [], notas: [], pergunta: null, rever: null, de: Math.round(oficial(f) || 0) }, red = f.red || (f.red = await pegaRed(f.id));
  if (!red) { sai.notas.push('O mapa desta foto não está mais guardado: conte a foto de novo e repita.'); sai.para = sai.de; return sai; }
  if (temManual(f)) { f.correcoes = [...(f.correcoes || []), { acao: 'restaurada', quando: Date.now(), valor: null, anterior: f.manual.valor, setor: f.manual.setor, regiao: f.manual.regiao, auto: Math.round((autoDaCorrecao(f) ?? 0) * 10) / 10, origem: ORIGEM_OBS }]; sai.notas.push(`O número digitado antes (${int(f.manual.valor)}) saiu: vale a contagem com a área corrigida.`); f.manual = null; }
  const W = f.d.largura, H = f.d.altura, antes = Math.round(autoDaFoto(f) || 0);
  for (const a of areas) { f.toques = [...(f.toques || []), { t: 'area', x0: a.x[0] * W, x1: a.x[1] * W, y0: a.y[0] * H, y1: a.y[1] * H, n: a.n }]; sai.fez.push(fraseDaAcao(a)); }
  await refazerSoma(f, red); organizar();
  const depois = Math.round(autoDaFoto(f) || 0);
  f.correcoes = [...(f.correcoes || []), { acao: 'marcada', quando: Date.now(), anterior: antes, valor: depois, para: areas.map(fraseDaAcao).join(' e '), origem: ORIGEM_OBS }];
  sai.para = Math.round(oficial(f) || 0);
  if (antes === depois) sai.notas.push(areas.every(a => !a.n) ? 'O que está ali já não entrava na conta.' : 'Esta parte da foto fica fora da área de público, ou é medida por outra foto.');
  return sai;
}

// Aplica as ações numa foto já contada. Devolve o que fez, ou a pergunta que precisa ser respondida antes (e então nada mudou).
// lote: várias fotos de uma vez, sem perguntar: na dúvida, a foto fica como está e entra na revisão.
async function aplicarAcoes(f, acoes, dito, lote = false) {
  if (acoes.some(a => a.t === 'area')) return aplicarAreas(f, acoes.filter(a => a.t === 'area'));
  const sai = { fez: [], notas: [], pergunta: null, rever: null }, red = f.red || (f.red = await pegaRed(f.id));
  const troca = (a, ...novas) => ({ acoes: acoes.flatMap(x => (x === a ? novas : [x])), entendeu: true });
  const pergunta = (texto, ...opcoes) => { sai.pergunta = { texto, opcoes: opcoes.map(([rotulo, r]) => ({ rotulo, r })) }; return sai; };
  const ver = onde => ['Ver uma a uma', { acoes: [], entendeu: true, revisao: { motivo: 'Diga quais não são gente.', onde } }];
  const plano = [], numeros = acoes.filter(a => a.t !== 'tira'), numeroDaFoto = numeros.some(a => a.t === 'total' && !a.onde);
  // 1. confere tudo antes de mexer
  for (let a of acoes) {
    if (a.t === 'auto') { plano.push(a); continue; }
    if (a.t === 'total' && a.n === 0 && a.onde && a.onde.tipo === 'setor' && numeros.length > 1 && red && red.pts) a = { t: 'tira', onde: a.onde, certo: true };          // mais de um setor vazio: sai pelas marcações
    if (a.t === 'tira') {
      if (!red || !red.pts) { sai.notas.push('As marcações desta foto não estão mais guardadas: conte a foto de novo.'); continue; }
      const todas = marcasDo(f, red, a.onde), ms = todas.filter(m => m.conta), soma = Math.round(ms.reduce((s, m) => s + m.v, 0)), grandes = ms.filter(m => m.v >= MANCHA_GRANDE);
      if (!ms.length) { sai.notas.push(todas.length ? `As marcações ${a.onde.nome} estão fora da área de público: já não entram na conta.` : `Não há marcação ${a.onde.nome}.`); continue; }
      if (a.n !== undefined && a.n !== ms.length && a.n !== soma) {
        if (lote) { sai.rever = a.onde; continue; }
        return pergunta(`Há ${plural(ms.length, 'marcação', 'marcações')} ${a.onde.nome}, e você falou ${int(a.n)}.`, [`Tirar ${ms.length === 1 ? 'essa' : `as ${int(ms.length)}`}`, troca(a, { t: 'tira', onde: a.onde })], [`Tirar só ${int(a.n)} do número`, troca(a, { t: 'dif', n: -a.n, onde: a.onde.tipo === 'setor' ? a.onde : null })], ver(a.onde));
      }
      if (grandes.length && !a.certo && !numeroDaFoto) {
        if (lote) sai.rever = a.onde;
        else return pergunta(`Entre as marcações ${a.onde.nome} há ${plural(grandes.length, 'mancha', 'manchas')} de multidão, com ${pessoasTxt(grandes.reduce((s, m) => s + m.v, 0))}. ${grandes.length === 1 ? 'Ela sai' : 'Elas saem'} também?`, ['Tirar tudo', troca(a, { ...a, certo: true })], ...(grandes.length < ms.length ? [['Tirar só as pequenas', troca(a, { ...a, certo: true, max: MANCHA_GRANDE })]] : []), ver(a.onde));
      }
      if (manualVale(f) && !f.manual.dif && !numeroDaFoto && !a.manual && !acoes.some(x => x.t === 'auto')) {          // o número digitado manda: tirar marcação não mexe nele
        if (lote) sai.notas.push('nesta foto vale o número digitado à mão');
        else return pergunta(`Nesta foto vale o número digitado à mão, ${int(f.manual.valor)}. ${plural(ms.length, 'marcação sai', 'marcações saem')} dele também?`, [`Sim, tirar ${int(Math.min(soma, f.manual.valor))}`, troca(a, { ...a, certo: true, manual: true }, { t: 'dif', n: -soma, onde: f.manual.regiao === 'setor' ? { tipo: 'setor', id: f.manual.setor, nome: 'do setor ' + nomeSetor(f.manual.setor) } : null })], ['Voltar à contagem automática e tirar', troca(a, { t: 'auto' }, { ...a, certo: true })]);
      }
      plano.push({ ...a, max: a.max || (a.certo || !grandes.length || numeroDaFoto ? 0 : MANCHA_GRANDE) }); continue;
    }
    // número: em que região da foto ele vale
    let onde = a.onde, setor = null;
    const veem = pelaPlanta(f) ? setoresNaFoto(f) : f.setor ? [f.setor] : [];
    if (onde && onde.tipo === 'lado') {
      const ids = veem.filter(id => ladoDoSetor(id).id === onde.lado);
      if (!ids.length) { sai.notas.push(`Esta foto não mede nenhum setor ${onde.nome}.`); continue; }
      if (ids.length === veem.length) onde = null; else if (ids.length === 1) onde = { tipo: 'setor', id: ids[0], nome: 'do setor ' + nomeSetor(ids[0]) };
      else if (lote) { sai.rever = onde; continue; } else return pergunta(`${fraseDaAcao(a).replace(/^./, c => c.toUpperCase())}: em qual setor?`, ...ids.map(id => [nomeSetor(id), troca(a, { ...a, onde: { tipo: 'setor', id, nome: 'do setor ' + nomeSetor(id) } })]));
    }
    if (onde && onde.tipo === 'setor') {
      if (!veem.includes(onde.id)) { sai.notas.push(`Esta foto não mede o setor ${nomeSetor(onde.id)}.`); continue; }
      setor = pelaPlanta(f) ? onde.id : null;
    }
    const reg = regiaoDaFoto(f, setor);
    if ((reg.tipo === 'publico' && !pelaPlanta(f)) || (reg.tipo !== 'foto' && !reg.partes)) { sai.notas.push('Esta foto não mede nenhum setor: não há onde pôr o número.'); continue; }
    const m = manualVale(f) && !acoes.some(x => x.t === 'auto') ? f.manual : null, outro = plano.find(p => p.reg && (p.reg.setor || null) !== (reg.setor || null));
    if (outro) { if (lote) { sai.notas.push('só um setor por foto pode ter número à mão'); continue; } return pergunta('Cada foto guarda um número à mão só. Qual vale?', ...numeros.map(x => [fraseDaAcao(x), { entendeu: true, acoes: acoes.filter(y => y.t === 'tira' || y === x) }])); }
    if (m && setor && m.regiao === 'setor' && m.setor !== setor && !a.certo) {
      if (lote) { sai.notas.push(`já vale um número à mão no setor ${nomeSetor(m.setor)}`); continue; }
      return pergunta(`Nesta foto já vale ${int(m.valor)} no setor ${nomeSetor(m.setor)}, e cada foto guarda um número à mão só.`, [`Trocar: ${fraseDaAcao({ ...a, onde })}`, troca(a, { ...a, certo: true })]);
    }
    if (a.t === 'dif' && m && m.regiao === 'setor' && !setor && pelaPlanta(f) && !a.certo && !lote) return pergunta(`Nesta foto já vale ${int(m.valor)} no setor ${nomeSetor(m.setor)}. Onde ${a.n > 0 ? 'somar' : 'tirar'} ${int(Math.abs(a.n))}?`, ['No setor ' + nomeSetor(m.setor), troca(a, { ...a, onde: { tipo: 'setor', id: m.setor, nome: 'do setor ' + nomeSetor(m.setor) } })], ['Na foto toda', troca(a, { ...a, certo: true })]);
    plano.push({ ...a, onde, reg });
  }
  // 2. aplica
  const marcou = plano.filter(p => p.t === 'tira'), de = Math.round(oficial(f) || 0);
  if (plano.some(p => p.t === 'auto') && temManual(f)) { f.correcoes = [...(f.correcoes || []), { acao: 'restaurada', quando: Date.now(), valor: null, anterior: f.manual.valor, setor: f.manual.setor, regiao: f.manual.regiao, auto: Math.round((autoDaCorrecao(f) ?? 0) * 10) / 10, origem: ORIGEM_OBS }]; f.manual = null; sai.fez.push('voltar à contagem automática'); }
  if (marcou.length) {
    const cor = autoDaCorrecao(f), antes = Math.round(autoDaFoto(f) || 0); let n = 0;
    for (const p of marcou) {
      const ms = marcasDo(f, red, p.onde).filter(m => !p.max || m.v < p.max); n += ms.length;
      const refaz = p.onde.tipo !== 'duvida';           // as em dúvida ficam como pontos: numa contagem nova, "em dúvida" pode ser outra marcação
      f.toques = [...(f.toques || []), ...ms.map(m => ({ t: 'tira', x: m.x, y: m.y, ...(refaz ? { z: 1 } : {}) }))]; if (refaz) f.zonas = [...(f.zonas || []), { onde: p.onde, max: p.max || 0 }];
      sai.fez.push(fraseDaAcao(p));
    }
    await refazerSoma(f, red); acompanharManual(f, cor);
    f.correcoes = [...(f.correcoes || []), { acao: 'marcada', quando: Date.now(), anterior: antes, valor: Math.round(autoDaFoto(f) || 0), para: `${marcou.map(fraseDaAcao).join(' e ')} (${plural(n, 'marcação', 'marcações')})`, origem: ORIGEM_OBS }];
  }
  for (const p of plano) if (p.t === 'total' || p.t === 'dif') {
    const m = manualVale(f) ? f.manual : null, setor = p.reg.setor || null; let reg = regiaoDaFoto(f, pelaPlanta(f) ? setor : null), valor = p.n, dif;
    if (p.t === 'dif') {
      const naToda = m && m.regiao === 'publico' && reg.tipo === 'setor' && pelaPlanta(f);          // já vale um número para a foto toda: a diferença entra nele
      if (naToda) { reg = regiaoDaFoto(f); sai.notas.push('Como já valia um número para a foto toda, a diferença entrou nele.'); }
      const mesmo = m && (m.regiao !== 'setor' || m.setor === (reg.setor || null));
      valor = Math.max(0, (naToda || !reg.setor || !pelaPlanta(f) ? Math.round(oficial(f)) : mesmo ? m.valor : Math.round(reg.pessoas)) + p.n); dif = m && !m.dif ? undefined : ((m && m.dif) || 0) + p.n;
    }
    f.manual = { valor, quando: Date.now(), origem: ORIGEM_OBS, obs: '', dito, setor: reg.setor || null, regiao: reg.tipo, auto: Math.round(reg.pessoas * 10) / 10, motor: f.motorV || 0, ...(dif ? { dif } : {}) };
    f.correcoes = [...(f.correcoes || []), { acao: 'corrigida', ...f.manual }]; sai.fez.push(fraseDaAcao({ ...p, onde: p.onde || null }));
  }
  sai.de = de; sai.para = Math.round(oficial(f) || 0);
  return sai;
}
const maiuscula = t => t.replace(/^./, c => c.toUpperCase());
const dePara = (a, b) => (a === b ? `Continua em ${int(a)}.` : `De ${int(a)} para ${int(b)}.`);
const redesenhar = async () => { organizar(); desenhar(); await desenharDetalhe(); };

const vistoAgora = f => ({ visiveis: setoresNaFoto(f), atual: f.situacao === 'contada' ? Math.round(oficial(f) || 0) : undefined });
async function salvarObs(f, txt) {
  if (ditado) ditado.stop();
  txt = txt.trim().slice(0, 300);
  if (!txt) { if (!f.fala && !(f.desf || []).length) { f.fala = { txt: 'Escreva ou fale o que está errado.' }; desenharObs(f); } return; }          // toque duplo: a resposta do primeiro fica na tela
  const obsAntes = f.obs || '', pendente = f.situacao !== 'contada' || f.recontando ? f.obsPend : '';          // duas observações antes da contagem: valem as duas
  rascunhos.delete(f.id); if (selecionada === f) $('detObs').value = '';
  f.obs = [f.obs, txt].filter(Boolean).join('. ').slice(-1000); f.obsPend = txt; anotar(f, 'observacao', '', txt);
  if (f.situacao !== 'contada' || f.recontando) { f.obsPend = [pendente, txt].filter(Boolean).join('. ').slice(-300); f.fala = { txt: 'Observação salva. Ela corrige a contagem assim que esta foto for contada.' }; salvarHist(); await redesenhar(); return; }
  await executarObs(f, entender(txt, vistoAgora(f)), { txt, obsAntes });
}
// Executa o que foi entendido (ou a opção que a pessoa escolheu) e diz numa frase o que mudou.
async function executarObs(f, r, ctx) {
  const antes = guardarAntes(f, ctx.obsAntes); f.fala = null; marcando = false; pararDeRiscar();
  if (r.local) { f.obsPend = ''; f.fala = { txt: `Isso é do lugar da foto, não da contagem: ${r.motivo.replace(/^para /, 'para ')}.` }; salvarHist(); await redesenhar(); return; }
  if (r.area && r.revisao && (f.marcas || 0) <= 40 && !/do palco|do telhado|da parte construída|da árvore|da barraca/.test(r.area)) r = { ...r, area: '' };          // poucas marcações e coisa pequena (moto, luz): ver uma a uma é mais rápido que riscar
  if (r.area) { f.fala = { txt: r.area, ctx, opcoes: [{ rotulo: 'Ver uma a uma', r: { acoes: [], entendeu: true, revisao: r.revisao || { motivo: 'Diga quais não são gente.', onde: null } } }] }; salvarHist(); await redesenhar(); riscar(f, ctx); return; }
  if (r.uteis) {
    f.obsPend = ''; f.fala = { txt: 'Entendi: só vale quem está na rua, na calçada e nas esquinas do evento. Prédio, casa e telhado ficam fora da conta. ' + (f.arq ? 'Contando esta foto de novo.' : '') };
    salvarHist(); if (f.arq) recontarFoto(f, true); else await redesenhar(); return;
  }
  if (r.pergunta && r.recontar) {                  // falta gente, sem dizer quanta: conta de novo já, e deixa os números à mão
    f.obsPend = ''; f.fala = { txt: (f.arq && !f.recontando ? 'Entendi: falta gente. Contando de novo com mais leituras. Se ainda faltar, toque no número certo:' : r.pergunta.texto), opcoes: r.pergunta.opcoes, ctx, falta: f.arq && !f.recontando ? Math.round(oficial(f) || 1) : 0 };
    salvarHist(); if (f.arq && !f.recontando) recontarFoto(f, true); else await redesenhar(); return;
  }
  if (r.pergunta) f.fala = { txt: r.pergunta.texto, opcoes: r.pergunta.opcoes, ctx };
  else {
    let s = null, rev = r.revisao || null;
    if (!r.entendeu) rev = { motivo: `Não entendi a observação${r.motivo ? ': ' + r.motivo.replace(/^O/, 'o').replace(/^Não/, 'não').replace(/\.$/, '') : ''}. Ela ficou anotada. Diga aqui quais marcações não são gente.`, onde: null };
    if ((r.acoes || []).length) s = await aplicarAcoes(f, r.acoes, ctx.txt);
    if (s && s.pergunta) f.fala = { txt: s.pergunta.texto, opcoes: s.pergunta.opcoes, ctx };
    else {
      f.obsPend = '';
      const notas = (s ? s.notas : []).concat(r.resto ? 'O resto do texto ficou só anotado.' : []).join(' ');
      if (s && s.fez.length) {
        const frase = `Entendi: ${s.fez.join('; ')}. ${dePara(s.de, s.para)}`; f.desf = [...(f.desf || []), { ...antes, frase, txt: ctx.txt }].slice(-3);
        f.fala = { txt: frase + (notas ? ' ' + notas : '') };
      } else if (s) f.fala = { txt: `Nada mudou. ${notas}` };
      else if (r.certo) f.fala = { txt: `Entendi: a contagem está certa. ${dePara(antes.de, antes.de)}` };
      if (rev) { salvarHist(); await redesenhar(); if (!await abrirRevisao([f], { ...rev, obsAntes: s && s.fez.length ? undefined : ctx.obsAntes, depois: r.recontar ? () => recontarFoto(f, true) : null })) { salvarHist(); desenharObs(f); } return; }
      if (r.recontar) {
        f.fala = { txt: f.arq ? 'Entendi: falta gente. Contando a foto duas vezes para achar mais. Se ainda faltar, diga quantas ou toque em "Marcar o erro na foto".' : 'Entendi: falta gente, mas o arquivo desta foto não está mais guardado para contar de novo. Diga quantas faltam.' };
        salvarHist(); if (f.arq) { recontarFoto(f, true); return; }
      }
    }
  }
  salvarHist(); await redesenhar();
}
// A observação foi salva antes de a foto ser contada: aplica agora. O que precisa de resposta espera a pessoa abrir a foto.
async function aplicarPendente(f) {
  const r = entender(f.obsPend, vistoAgora(f)), antes = guardarAntes(f);
  if (!r.acoes.length) { if (r.certo) f.obsPend = ''; f.fala = null; return; }
  const s = await aplicarAcoes(f, r.acoes, f.obsPend);
  if (s.pergunta) { f.fala = null; return; }
  const frase = `Entendi: ${s.fez.join('; ')}. ${dePara(s.de, s.para)}`;
  if (s.fez.length) f.desf = [...(f.desf || []), { ...antes, frase, txt: f.obsPend }].slice(-3);
  f.fala = { txt: s.fez.length ? frase : `Nada mudou. ${s.notas.join(' ')}` }; f.obsPend = r.revisao ? f.obsPend : '';
}
// Riscar uma área na foto: arrasta, solta, e a tela pergunta o que há ali.
let riscando = null;
function pararDeRiscar() { if (!riscando) return; riscando = null; $('risco').hidden = true; $('tela').classList.remove('marcando'); $('btArea').setAttribute('aria-pressed', false); $('btArea').textContent = 'Riscar uma área'; }
function riscar(f, ctx = { txt: 'área riscada na foto' }) {
  if (f.situacao !== 'contada' || !f.arq) return;
  marcando = false; riscando = { f, ctx, ini: null }; $('tela').classList.add('marcando'); $('btArea').setAttribute('aria-pressed', true); $('btArea').textContent = 'Cancelar o risco';
  $('palco').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function noTela(e) { const q = $('tela').getBoundingClientRect(), c = v => Math.max(0, Math.min(1, v)); return [c((e.clientX - q.left) / q.width), c((e.clientY - q.top) / q.height)]; }
function mostrarRisco(a, b) { Object.assign($('risco').style, { left: 100 * Math.min(a[0], b[0]) + '%', top: 100 * Math.min(a[1], b[1]) + '%', width: 100 * Math.abs(a[0] - b[0]) + '%', height: 100 * Math.abs(a[1] - b[1]) + '%' }); $('risco').hidden = false; }
async function areaRiscada(f, a, b, ctx) {
  const red = f.red || (f.red = await pegaRed(f.id)), x = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], y = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  if (!red) { f.fala = { txt: 'O mapa desta foto não está mais guardado: conte a foto de novo e repita.' }; desenharObs(f); return; }
  const lado = red.lado || 8 * red.p, W = f.d.largura, H = f.d.altura; let soma = 0;
  for (let j = Math.floor(y[0] * H / lado); j < Math.min(red.h, Math.ceil(y[1] * H / lado)); j++) for (let i = Math.floor(x[0] * W / lado); i < Math.min(red.w, Math.ceil(x[1] * W / lado)); i++) soma += red.dados[j * red.w + i];
  const n = Math.round(soma), acao = q => ({ acoes: [{ t: 'area', x, y, n: q, nome: 'na área riscada' }], entendeu: true });
  // pela lotação, como no método de Jacobs: a pessoa olha a foto e diz quanto está cheio; a área sai da altura do voo
  const m2 = (x[1] - x[0]) * W * (y[1] - y[0]) * H * ((f.pose && f.pose.gsd) || (f.escala && f.escala.cm / 100) || 0) ** 2, porArea = d => Math.max(1, Math.round(d * m2));
  const cheio = m2 >= 4 && m2 < 20000 ? [[2, 'Dá para andar'], [3, 'Cheio'], [4, 'Apertado'], [5, 'Lotado']].map(([d, nome]) => ({ rotulo: `${nome}, ${d} por m²: ${int(porArea(d))}`, r: acao(porArea(d)) })) : [];
  f.fala = { txt: `Na área riscada (${int(m2)} m²) a contagem está em ${pessoasTxt(n)}${m2 >= 4 ? `, ou ${dec(n / m2)} por m²` : ''}. O que há ali?`, ctx, opcoes: [...cheio, { rotulo: 'Não é gente: tirar da conta', r: acao(0) }, { rotulo: 'É gente: dizer quantas', pede: { n, acao } }, { rotulo: 'Riscar de novo', r: { acoes: [], entendeu: true, area: 'Arraste sobre a foto, em volta da parte errada.' } }] };
  desenharObs(f); $('detObsTxt').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function pedirNumero(f, p, ctx) {
  const v = prompt(`Quantas pessoas há na área riscada? (a contagem está em ${int(p.n)})`, ''); if (v === null) return;
  const n = parseInt(v.replace(/[.\s]/g, ''), 10);
  if (!(n >= 0) || n > 200000) { $('detObsTxt').textContent = 'Digite só o número de pessoas, por exemplo 250.'; return; }
  await executarObs(f, p.acao(n), ctx);
}
async function desfazerObs(f) {
  const d = (f.desf || []).at(-1);
  if (!d || f.recontando) return;
  const de = Math.round(oficial(f) || 0), tinha = f.manual, red = f.red || await pegaRed(f.id);
  f.toques = [...d.toques]; f.zonas = [...d.zonas]; f.manual = d.manual;
  if (red) { refazerZonas(f, red); await refazerSoma(f, red); }
  const auto = Math.round((autoDaCorrecao(f) || 0) * 10) / 10;
  if (tinha && !f.manual) f.correcoes = [...f.correcoes, { acao: 'restaurada', quando: Date.now(), valor: null, anterior: tinha.valor, setor: tinha.setor, regiao: tinha.regiao, auto, origem: 'desfazer' }];
  else if (f.manual && (!tinha || tinha.valor !== f.manual.valor || tinha.setor !== f.manual.setor)) f.correcoes = [...f.correcoes, { acao: 'corrigida', ...f.manual, quando: Date.now(), auto, origem: f.manual.origem }];
  f.obs = d.obs; f.obsPend = ''; f.desf = f.desf.slice(0, -1);
  const para = Math.round(oficial(f) || 0); f.correcoes = [...f.correcoes, { acao: 'desfeita', quando: Date.now(), anterior: de, valor: para, para: d.frase.replace(/^Entendi: /, '').replace(/\. (De|Continua).*$/, ''), origem: 'operador' }];
  f.fala = { txt: `Desfeito. ${dePara(de, para)}`, ja: true };
  if (d.txt && !rascunhos.has(f.id)) rascunhos.set(f.id, d.txt);          // o texto volta para o campo, para acertar e salvar de novo
}
function botoes(caixa, lista) {
  caixa.innerHTML = '';
  for (const [txt, fn, forte] of lista) { const b = document.createElement('button'); b.type = 'button'; b.className = 'bt' + (forte ? ' forte' : ''); b.textContent = txt; b.onclick = () => { caixa.querySelectorAll('button').forEach(x => { x.disabled = true; }); emFila(fn); }; caixa.append(b); }
  caixa.hidden = !lista.length;
}
function desenharObs(f) {
  if (ditado || selecionada !== f) return;
  let fala = f.fala; const ult = (f.desf || []).at(-1);
  if (!fala && f.obsPend && f.situacao === 'contada' && !f.recontando) fala = { txt: `Falta aplicar a observação "${f.obsPend}".`, opcoes: [{ rotulo: 'Aplicar agora', refaz: true }], ctx: { txt: f.obsPend, obsAntes: f.obs } };
  if (temManual(f) && !manualVale(f) && !(fala && fala.opcoes)) fala = { txt: `O número ${int(f.manual.valor)}, que você disse, não vale mais para esta foto neste lugar. Diga o número de novo.` };
  $('detObsTxt').textContent = fala ? fala.txt : ult ? ult.frase : '';
  const fim = async () => { f.obsPend = ''; f.fala = { txt: 'Ficou como estava. A observação está anotada.' }; salvarHist(); desenharObs(f); };
  botoes($('obsBts'), f.recontando ? [] : fala && fala.opcoes ? [...fala.opcoes.map(o => [o.rotulo, o.digitar ? () => { f.fala = null; f.obsPend = ''; desenharObs(f); $('btCorrigir').click(); $('detCorr').scrollIntoView({ behavior: 'smooth', block: 'center' }); } : o.pede ? () => pedirNumero(f, o.pede, fala.ctx) : () => executarObs(f, o.refaz ? entender(f.obsPend, vistoAgora(f)) : { revisao: null, ...o.r }, fala.ctx)]), ['Deixar como está', fim]]
    : ult ? [[!fala || fala.txt.startsWith(ult.frase) ? 'Desfazer' : 'Desfazer a última mudança', async () => { await desfazerObs(f); salvarHist(); await redesenhar(); }]] : []);
  $('obsJa').hidden = !f.obs; $('obsJaTxt').textContent = f.obs ? `Anotado: ${f.obs}` : '';
}

// Várias fotos marcadas: a mesma observação em cada uma, sem perguntar foto por foto. O que tem dúvida vai para uma revisão só.
let loteRev = null, loteDesf = [];
async function anotarLote(r = null, dito = '') {
  const txt = dito || $('loteObs').value.trim().slice(0, 300), fs = doLote();
  if (!txt) { $('loteTxt').textContent = 'Escreva a observação primeiro.'; $('loteObs').focus(); return; }
  if (!r) {
    for (const f of fs) { f.antesLote = f.obs || ''; f.obs = [f.obs, txt].filter(Boolean).join('. ').slice(-1000); anotar(f, 'observacao', '', txt); }
    $('loteObs').value = ''; r = interpretar(txt);
  }
  loteRev = null; loteDesf = [];
  if (r.pergunta) { salvarHist(); await redesenhar(); $('loteTxt').textContent = r.pergunta.texto; botoes($('loteBts'), [...r.pergunta.opcoes.map(o => [o.rotulo, () => anotarLote({ revisao: null, ...o.r }, txt)]), ['Deixar como está', async () => { $('loteTxt').textContent = 'Nada mudou. A observação está anotada.'; botoes($('loteBts'), []); }]]); return; }
  let de = 0, para = 0, mudou = 0, espera = 0; const fez = new Set(), notas = new Map(), rever = [], recontadas = [];
  for (const f of fs) {
    if (f.descartada) continue;
    if (f.situacao !== 'contada' || f.recontando) { if ((r.acoes || []).length || r.revisao) { f.obsPend = txt; espera++; } continue; }
    const antes = guardarAntes(f, f.antesLote);
    f.fala = null; de += antes.de;
    if ((r.acoes || []).length) {
      const s = await aplicarAcoes(f, r.acoes, txt, true);
      if (s.rever) rever.push(f);
      for (const x of s.notas) notas.set(x, (notas.get(x) || 0) + 1);
      if (s.fez.length) { s.fez.forEach(x => fez.add(x)); mudou++; const d = { ...antes, frase: `Entendi: ${s.fez.join('; ')}. ${dePara(s.de, s.para)}`, txt: '' }; f.desf = [...(f.desf || []), d].slice(-3); loteDesf.push([f, d]); }
      if (selecionada !== f && !semBanco) f.red = null;
    }
    if (r.revisao || r.entendeu === false) rever.push(f);
    if (r.recontar && podeRecontar(f)) recontadas.push(f);
    para += Math.round(oficial(f) || 0);
  }
  const ok = salvarHist(); await redesenhar();
  const p = [!ok ? 'Não consegui guardar neste aparelho.' : '', r.entendeu === false ? 'Não entendi a observação: ela ficou anotada nas fotos marcadas.' : fez.size ? `Entendi: ${[...fez].join('; ')}. Em ${plural(mudou, 'foto', 'fotos')}, ${dePara(de, para).replace(/^./, c => c.toLowerCase())}` : r.certo ? 'Entendi: a contagem está certa. Nada mudou.' : `Observação salva em ${plural(fs.length, 'foto', 'fotos')}.`,
    ...[...notas].map(([t, n]) => `${plural(n, 'foto', 'fotos')}: ${t.replace(/^./, c => c.toLowerCase()).replace(/\.$/, '')}.`), espera ? `${plural(espera, 'foto ainda sem contar recebe', 'fotos ainda sem contar recebem')} a correção depois de contada${espera === 1 ? '' : 's'}.` : '',
    rever.length ? (r.revisao ? r.revisao.motivo : r.entendeu === false ? '' : 'O que ficou em dúvida precisa de você.') : '', recontadas.length ? `Falta gente: ${plural(recontadas.length, 'foto vai ser contada', 'fotos vão ser contadas')} de novo.` : ''];
  $('loteTxt').textContent = p.filter(Boolean).join(' ');
  loteRev = rever.length ? { fs: rever, op: { motivo: (r.revisao && r.revisao.motivo) || 'Diga quais marcações não são gente.', onde: r.revisao ? r.revisao.onde : r.acoes && r.acoes[0] ? r.acoes.find(a => a.t === 'tira')?.onde || null : null } } : null;
  botoesDoLote();
  if (recontadas.length) { for (const f of recontadas) pedirRecontagem(f, true); recontar(recontadas); }
}
function botoesDoLote() {
  const vale = loteDesf.filter(([f, d]) => (f.desf || []).at(-1) === d);
  botoes($('loteBts'), [...(loteRev ? [[`Ver uma a uma: é gente? (${plural(loteRev.fs.length, 'foto', 'fotos')})`, async () => { const { fs, op } = loteRev; if (!await abrirRevisao(fs, { ...op, lote: true })) botoesDoLote(); }, true]] : []),
    ...(vale.length ? [['Desfazer nas marcadas', async () => { for (const [f] of vale) await desfazerObs(f); rascunhosDoLote(vale); loteDesf = []; loteRev = null; salvarHist(); await redesenhar(); $('loteTxt').textContent = `Desfeito em ${plural(vale.length, 'foto', 'fotos')}.`; botoesDoLote(); }]] : [])]);
}
const rascunhosDoLote = v => { for (const [f] of v) if (f.fala) f.fala = null; };

// ---------- revisão guiada: "É gente?", marcação por marcação
let rev = null;
const vistasComoGente = new Map();                 // nesta sessão: marcações que a pessoa já confirmou, para a revisão seguinte mostrar outras
const metro = f => raioToque(f);                   // pontos da foto que valem 1 metro no chão
function isolamento(ms) {                          // distância da marcação até a vizinha mais perto
  const o = [...ms].sort((a, b) => a.x - b.x);
  o.forEach((m, i) => {
    let d = Infinity;
    for (const passo of [-1, 1]) for (let j = i + passo; j >= 0 && j < o.length && Math.abs(o[j].x - m.x) < d; j += passo) d = Math.min(d, Math.hypot(o[j].x - m.x, o[j].y - m.y));
    m.isol = Number.isFinite(d) ? d : 1e9;
  });
}
async function abrirRevisao(fs, op) {
  const itens = []; let motivo = '';
  for (const f of fs) {
    if (!podeRecontar(f)) { motivo = f.recontando ? 'Espere a contagem terminar para ver as marcações.' : !f.arq ? 'O arquivo desta foto não está mais guardado: importe a foto de novo para ver as marcações. O número certo você já pode dizer.' : 'Esta foto ainda não foi contada.'; continue; }
    const red = f.red || (f.red = await pegaRed(f.id));
    if (!red || !red.pts) { motivo = 'As marcações desta foto não estão guardadas: toque em "Corrigir automaticamente" e tente de novo.'; continue; }
    let ms = marcasDo(f, red, op.onde && op.onde.tipo !== 'qual' ? op.onde : null).filter(m => m.conta);
    const naoVista = m => !(vistasComoGente.get(f.id) || []).some(v => Math.hypot(v.x - m.x, v.y - m.y) < metro(f) * 0.5);
    if (ms.length && !ms.some(naoVista)) vistasComoGente.delete(f.id);          // viu todas: começa de novo
    isolamento(ms); ms = ms.filter(naoVista); for (const m of ms) itens.push({ ...m, f, isol: m.isol / metro(f) });
    if (!ms.length) motivo = `Não há marcação ${op.onde ? op.onde.nome + ' ' : ''}para ver nesta foto. Se falta gente, diga quantas ou toque em "Marcar o erro na foto".`;
  }
  const diz = t => { if (op.lote) $('loteTxt').textContent = t; else { const f = fs[0]; f.fala = { txt: [f.fala && f.fala.txt, op.motivo && /^Não entendi/.test(op.motivo) ? op.motivo.replace(/ Diga aqui.*$/, '') : '', t].filter(Boolean).join(' ') }; } };
  if (!itens.length) { diz(motivo); return false; }
  itens.sort((a, b) => b.duv - a.duv || b.isol - a.isol);
  const resto = Math.max(0, itens.length - REV_MAX), usa = itens.slice(0, REV_MAX);
  if (fs.length > 1) usa.sort((a, b) => fs.indexOf(a.f) - fs.indexOf(b.f));          // foto por foto (a ordem dentro de cada uma fica)
  rev = { itens: usa, k: 0, resto, op, antes: new Map(), fila: Promise.resolve(), foto: null, img: null, longe: false, vez: 0 };
  $('revMotivo').textContent = op.motivo || 'Diga, em cada uma, se é gente.';
  $('revNota').textContent = [resto ? `São ${int(itens.length)} marcações: aqui estão as ${REV_MAX} mais duvidosas. Abra de novo para ver as outras.` : '', fs.some(f => manualVale(f) && !f.manual.dif) ? 'Vale um número digitado à mão: no fim você escolhe qual fica.' : ''].filter(Boolean).join(' ');
  $('revDlg').showModal(); mostrarRev(); return true;
}
async function mostrarRev() {
  const R = rev, it = R.itens[R.k], vez = ++R.vez;
  $('revN').textContent = `${R.k + 1} de ${R.itens.length}`; $('revVoltar').disabled = !R.k;
  $('revOnde').textContent = [it.f.d.arquivo, it.setor ? nomeSetor(it.setor) : '', it.duv ? 'em dúvida' : ''].filter(Boolean).join(' · ');
  $('revMancha').hidden = !(it.v >= 1.8); $('revMancha').textContent = it.v >= 1.8 ? `Esta mancha vale por ${pessoasTxt(it.v)}` : '';
  const f = it.f; $('revTotal').textContent = R.antes.has(f) ? dePara(R.antes.get(f).de, Math.round(oficial(f) || 0)) : `Valendo: ${pessoasTxt(oficial(f) || 0)}`;
  const c = $('revTela'), lado = Math.round(c.clientWidth * Math.min(3, devicePixelRatio || 1)) || 600;
  if (R.foto !== f) {
    if (R.img && R.img.close) R.img.close();
    R.img = null; R.foto = f; c.width = c.height = lado; $('revEspera').hidden = false;
    let img = null; try { img = await createImageBitmap(f.arq); } catch { /* a foto não abriu: mostra o aviso */ }
    if (rev !== R || R.foto !== f) { if (img) img.close(); return; }
    R.img = img; $('revEspera').textContent = img ? 'Abrindo a foto' : 'A foto não abriu. Toque em Pular.';
  }
  if (vez !== R.vez && R.itens[R.k].f !== f) return;
  $('revEspera').hidden = Boolean(R.img); if (R.img) desenharRecorte();
}
function desenharRecorte() {
  const R = rev, it = R.itens[R.k], m = metro(it.f), c = $('revTela'), lado = Math.round(c.clientWidth * Math.min(3, devicePixelRatio || 1)) || 600, ctx = c.getContext('2d');
  const raioM = it.v < 1.8 ? 0.6 : Math.min(8, Math.sqrt(it.v / 2 / Math.PI) + 0.6), metros = Math.min(24, Math.max(5, raioM * 3)) * (R.longe ? 3 : 1), px = metros * m, e = lado / px;
  c.width = c.height = lado; ctx.fillStyle = '#0b0d0f'; ctx.fillRect(0, 0, lado, lado);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(R.img, it.x - px / 2, it.y - px / 2, px, px, 0, 0, lado, lado);
  for (const [cor, esp] of [['rgba(0,0,0,.8)', 5], [it.duv ? '#ff8a1f' : '#ffe14a', 2]]) { ctx.beginPath(); ctx.arc(lado / 2, lado / 2, raioM * m * e, 0, 2 * Math.PI); ctx.strokeStyle = cor; ctx.lineWidth = esp * lado / 600; ctx.stroke(); }
}
// Cada "Não é gente" vale na hora e já fica guardado: fechar no meio não perde nada.
function mudarNaRev(it, tira) {
  const R = rev, f = it.f;
  R.fila = naVez(async () => {
    if (!R.antes.has(f)) { R.antes.set(f, guardarAntes(f, R.op.obsAntes)); R.antes.get(f).auto = Math.round(autoDaFoto(f) || 0); }
    const red = f.red || (f.red = await pegaRed(f.id)), cor = autoDaCorrecao(f), A = R.antes.get(f);
    f.toques = tira ? [...(f.toques || []), { t: 'tira', x: it.x, y: it.y }] : (f.toques || []).filter(t => !(t.t === 'tira' && t.x === it.x && t.y === it.y));
    await refazerSoma(f, red); acompanharManual(f, cor);
    A.n = (A.n || 0) + (tira ? 1 : -1);
    f.correcoes = (f.correcoes || []).filter(c => c !== A.linha);
    A.linha = A.n ? { acao: 'marcada', quando: Date.now(), anterior: A.auto, valor: Math.round(autoDaFoto(f) || 0), para: `${plural(A.n, 'marcação retirada', 'marcações retiradas')} na revisão (não era gente)`, origem: 'operador, na revisão' } : null;
    if (A.linha) f.correcoes = [...f.correcoes, A.linha];
    salvarHist();
    if (rev === R && R.itens[R.k].f === f) $('revTotal').textContent = dePara(A.de, Math.round(oficial(f) || 0));
  }).catch(e => console.error(e));
}
function responderRev(r) {
  const R = rev; if (!R || (!R.img && r !== 'pular')) return;
  const it = R.itens[R.k];
  if (it.r === 'nao' && r !== 'nao') mudarNaRev(it, false);
  if (r === 'nao' && it.r !== 'nao') mudarNaRev(it, true);
  it.r = r; R.longe = false;
  if (R.k + 1 >= R.itens.length) $('revDlg').close(); else { R.k++; mostrarRev(); }
}
function voltarRev() { const R = rev; if (!R || !R.k) return; R.k--; R.longe = false; const it = R.itens[R.k]; if (it.r === 'nao') mudarNaRev(it, false); it.r = ''; mostrarRev(); }
async function fecharRev() {
  const R = rev; if (!R) return;
  rev = null; if (R.img && R.img.close) R.img.close();
  await R.fila;
  let n = 0, de = 0, para = 0, tem = 0; const nMan = [];
  for (const f of new Set(R.itens.map(i => i.f))) {
    const g = R.itens.filter(i => i.f === f && i.r === 'gente'); if (g.length) vistasComoGente.set(f.id, [...(vistasComoGente.get(f.id) || []), ...g.map(({ x, y }) => ({ x, y }))]);
    const A = R.antes.get(f), agora = Math.round(oficial(f) || 0); de += A ? A.de : agora; para += agora;
    if (A && A.n) {
      n += A.n; tem++;
      const { linha, n: k, auto, ...antes } = A, frase = `Revisão: ${plural(k, 'marcação não era gente', 'marcações não eram gente')}. ${dePara(A.de, agora)}`; f.desf = [...(f.desf || []), { ...antes, frase }].slice(-3); f.fala = { txt: frase };
      if (manualVale(f) && !f.manual.dif) { nMan.push(f); f.fala = { txt: `${plural(k, 'marcação não era gente', 'marcações não eram gente')}, mas nesta foto vale o número digitado à mão. Qual fica?`, opcoes: [{ rotulo: `A contagem revista: ${int(autoDaFoto(f))}`, r: { acoes: [{ t: 'auto' }], entendeu: true } }], ctx: { txt: '', obsAntes: f.obs } }; }
    } else if (!R.op.lote) f.fala = { txt: `${R.itens.some(i => i.r) ? 'Revisão terminada: nada foi retirado.' : (/^Não entendi/.test(R.op.motivo || '') ? 'Não entendi a observação: ela ficou anotada e nada mudou.' : 'Revisão fechada: nada mudou.')} ${dePara(agora, agora)}` };
    f.obsPend = ''; if (selecionada !== f && !semBanco) f.red = null;
  }
  if (R.op.lote) { loteRev = null; $('loteTxt').textContent = n ? `Revisão: ${plural(n, 'marcação não era gente', 'marcações não eram gente')}, em ${plural(tem, 'foto', 'fotos')}. ${dePara(de, para)}` + (nMan.length ? ` Em ${plural(nMan.length, 'foto', 'fotos')} vale o número digitado à mão: abra ${nMan.map(f => f.d.arquivo).join(', ')} para escolher.` : '') : 'Revisão terminada: nada foi retirado.'; botoesDoLote(); }
  salvarHist(); await redesenhar();
  if (R.op.depois) R.op.depois();
}
// Falar em vez de digitar, onde o navegador tem o ditado (Chrome). Precisa de internet e do microfone.
const Ditado = window.SpeechRecognition || window.webkitSpeechRecognition;
let ditado = null;
function falar() {
  if (ditado) { ditado.stop(); return; }
  const f = selecionada, antes = $('detObs').value.trim();
  ditado = new Ditado(); ditado.lang = 'pt-BR'; ditado.interimResults = true; ditado.continuous = false;
  let erro = '';
  ditado.onresult = e => { if (selecionada === f) rascunhos.set(f.id, $('detObs').value = [antes, [...e.results].map(r => r[0].transcript).join(' ').trim()].filter(Boolean).join('. ').slice(0, 300)); };
  ditado.onerror = e => { erro = e.error === 'not-allowed' ? 'O navegador não liberou o microfone.' : e.error === 'network' ? 'O ditado precisa de internet: digite a observação.' : e.error === 'no-speech' ? 'Não ouvi nada. Tente de novo.' : 'O ditado não funcionou: digite a observação.'; };
  ditado.onend = () => { ditado = null; $('btFalar').textContent = 'Falar'; f.fala = { txt: erro || 'Confira o texto e toque em "' + $('btObs').textContent + '".' }; if (selecionada === f) desenharObs(f); };
  $('btFalar').textContent = 'Parar'; $('obsBts').innerHTML = ''; $('detObsTxt').textContent = 'Pode falar. Por exemplo: "as da direita não são gente" ou "são doze pessoas".';
  try { ditado.start(); } catch { ditado = null; $('btFalar').textContent = 'Falar'; }
}
// Refazer todas as rodadas do mesmo jeito: cada foto contada por uma versão antiga do motor é contada de novo, uma leitura cada, na mesma escala.
// O número digitado à mão sai só quando a contagem nova fica pronta, e continua no histórico; o que foi marcado na foto (não é gente, área riscada)
// continua valendo. Começa sozinho ao abrir a versão nova; voo importado enquanto isso passa na frente. Nada vai para o link sem o operador.
function refazerTudo(pedido = false) {
  if (!MOTOR_V || CELULAR && !pedido) return 0;
  const fs = fotos.filter(f => f.arq && f.situacao === 'contada' && !f.descartada && !f.recontando && (f.motorV < MOTOR_V && !motorEmDia(f) || pedido && desatualizada(f)));
  for (const f of fs) { f.falhaRec = ''; f.pedidoRec = { conferirAntes: f.conferir || 0, antes: Math.round(oficial(f) || 0), refeita: true }; f.conferir = 0; f.conferida = false; }
  if (fs.length) recontar(fs);
  return fs.length;
}
function recontar(lista) {
  let n = 0;
  for (const f of lista) if (f.arq && f.situacao === 'contada' && !f.descartada) { if (f.recontando) continue; f.recontando = true; f.andamento = 0; n++; }
  if (!n) return;
  organizar(); desenhar(); desenharDetalhe(); processarFila();
}
// Para conferir em outro programa: a foto com tudo o que está fora do setor (ou da área de público) apagado, em preto.
// A foto com tudo o que não é a área de público (ou o setor pedido) apagado. apara: corta fora também as sobras pretas em volta.
async function fotoSoComPublico(f, alvo, apara = false) {
  const b = await createImageBitmap(f.arq), c = document.createElement('canvas');
  c.width = b.width; c.height = b.height;
  const ctx = c.getContext('2d'); let dx = 0, dy = 0;
  if (f.pose && (alvo || pelaPlanta(f))) {
    const qs = tracosNaFoto(planta, f.pose).quadras.filter(x => (alvo ? x.id === alvo : true));
    if (!qs.length) { b.close && b.close(); throw new Error('o setor não aparece nesta foto'); }
    const kx = c.width / f.pose.W, ky = c.height / f.pose.H;
    if (apara) {
      const F = alvo ? 0 : cfg.encaixe.folga / f.pose.gsd, X = qs.flatMap(q => q.pontos.flatMap(p => [(p[0] - F) * kx, (p[0] + F) * kx])), Y = qs.flatMap(q => q.pontos.flatMap(p => [(p[1] - F) * ky, (p[1] + F) * ky])), lim = (v, m) => Math.max(0, Math.min(m, v));
      dx = Math.floor(lim(Math.min(...X), b.width)); dy = Math.floor(lim(Math.min(...Y), b.height));
      const w = Math.ceil(lim(Math.max(...X), b.width)) - dx, h = Math.ceil(lim(Math.max(...Y), b.height)) - dy;
      if (w < 8 || h < 8) { b.close && b.close(); throw new Error('o setor não aparece nesta foto'); }
      c.width = w; c.height = h;
    }
    // Fica tudo o que a Central conta: os setores, a faixa do meio da avenida e a folga em volta. Só prédio, casa e telhado saem.
    const m = document.createElement('canvas'); m.width = c.width; m.height = c.height;
    const mx = m.getContext('2d'); mx.lineJoin = 'round'; mx.lineWidth = alvo ? 1 : 2 * cfg.encaixe.folga / f.pose.gsd * kx;
    for (const q of qs) { mx.beginPath(); q.pontos.forEach(([u, v], i) => (i ? mx.lineTo(u * kx - dx, v * ky - dy) : mx.moveTo(u * kx - dx, v * ky - dy))); mx.closePath(); mx.fill(); mx.stroke(); }
    ctx.drawImage(m, 0, 0); ctx.globalCompositeOperation = 'source-in'; ctx.drawImage(b, -dx, -dy);
    ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); m.width = 0;
  } else ctx.drawImage(b, 0, 0);
  b.close && b.close();
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.92));
  if (!blob) throw new Error('o navegador não gerou a imagem');
  return blob;
}
async function baixarRecorte() {
  const f = selecionada, bt = $('btRecorte');
  const alvo = f ? (pelaPlanta(f) ? alvoDoForm(f) : f.setor) : null;
  if (!f || !f.arq || !f.pose || (!alvo && !pelaPlanta(f))) return;
  bt.disabled = true; $('corrErro').textContent = '';
  try {
    const blob = await fotoSoComPublico(f, alvo);
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = f.d.arquivo.replace(/\.[^.]+$/, '') + '_so_' + (alvo ? nomeSetor(alvo).replace(/\s+/g, '') : 'area_de_publico') + '.jpg';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    window.central.ultimoRecorte = { nome: a.download, bytes: blob.size };
  } catch (e) { $('corrErro').textContent = 'Não consegui gerar a imagem: ' + String(e && e.message || e); } finally { bt.disabled = false; }
}

// ---------- segunda opinião (SkyeBrowse)
// Só quando o operador pede: uma foto, ou todas da rodada, uma depois da outra. O número só passa a valer se ele tocar em "Usar", e entra como correção manual.
const segundas = new Map();                    // id da foto -> { fase, passo, n, img, blob, lugar, erro }
let campoDaFoto = null;                        // de que foto é o número que está no campo "Quantas pessoas o site mostrou?"
let limiteAte = 0;                             // o limite sem conta acabou: por uma hora não manda a foto à toa
// Quantas contagens saíram deste computador hoje, e em quantas o SkyeBrowse mandou parar. Eles não publicam o limite de quem usa sem conta.
const hojeSkye = () => new Date().toLocaleDateString('en-CA', fuso);
function usoSkye() { let u = null; try { u = JSON.parse(localStorage.getItem('central-skye')); } catch { /* sem registro */ } return u && u.dia === hojeSkye() ? u : { dia: hojeSkye(), usadas: 0, limite: null }; }
function anotarSkye(limite) {
  const u = usoSkye();
  if (limite) u.limite = u.usadas; else { u.usadas++; if (u.limite !== null && u.usadas > u.limite) u.limite = null; }
  try { localStorage.setItem('central-skye', JSON.stringify(u)); } catch { /* só não guarda */ }
}
const usoSkyeTxt = () => { const u = usoSkye(); return `SkyeBrowse hoje neste computador: ${plural(u.usadas, 'foto usada', 'fotos usadas')}. ` + (u.limite !== null ? `Limite: acabou depois de ${plural(u.limite, 'foto', 'fotos')}.` : 'Limite: ainda não atingido (eles não informam quantas são).'); };
const lugarDaSegunda = f => { const r = regiaoDaFoto(f); return [r.tipo, r.setor || '', f.pose ? [Math.round(f.pose.s), Math.round(f.pose.t)] : ''].join('|'); };
function esquecerSegunda(id) { const s = segundas.get(id); if (s && s.img) URL.revokeObjectURL(s.img); segundas.delete(id); }
function esquecerSegundas() { todas = null; for (const id of [...segundas.keys()]) esquecerSegunda(id); }
function podeSegunda(f) {
  if (!f || f.situacao !== 'contada' || f.descartada || !f.arq) return false;
  const r = regiaoDaFoto(f);
  return r.tipo === 'foto' || ((r.tipo === 'setor' || pelaPlanta(f)) && r.partes > 0);
}
const jaAvisou = () => { try { return localStorage.getItem('central-segunda') === '1'; } catch { return false; } };
function desenharSegunda() {
  const f = selecionada, s = f && segundas.get(f.id), pode = podeSegunda(f);
  $('btSegunda').hidden = !pode; $('btSegunda').disabled = Boolean(s && s.fase === 'indo');
  $('segCx').hidden = !pode || !s; desenharTodas();
  if ($('segCx').hidden) return;
  const reg = regiaoDaFoto(f), mudou = s.fase === 'pronta' && s.lugar !== lugarDaSegunda(f);
  $('segFig').hidden = !s.img; if (s.img && $('segImg').getAttribute('src') !== s.img) { $('segImg').src = s.img; $('segZoom').href = s.img; }
  $('segIndo').hidden = s.fase !== 'indo'; $('segPasso').textContent = s.passo || '';
  $('segNum').hidden = s.fase !== 'pronta'; $('segForm').hidden = s.fase !== 'site';
  if (campoDaFoto !== f.id) { campoDaFoto = f.id; $('segValor').value = ''; }          // o número digitado para uma foto nunca aparece em outra
  const botoes = [];
  if (s.fase === 'avisar') {
    $('segTxt').textContent = 'A foto vai sair deste computador. O SkyeBrowse guarda uma cópia e, pelos termos deles, pode usar e repassar a imagem. Só vai a área de público, sem o GPS e sem os dados do drone.';
    botoes.push(['Entendi, enviar esta foto', () => { try { localStorage.setItem('central-segunda', '1'); } catch { /* pergunta de novo na próxima */ } pedirSegunda(f); }, 1], ['Não enviar', fecharSegunda]);
  } else if (s.fase === 'indo') $('segTxt').textContent = 'Pode continuar em outra foto: o resultado fica guardado aqui.';
  else if (s.fase === 'erro') { $('segTxt').textContent = s.erro + ' O número da Central continua valendo.'; botoes.push(['Tentar de novo', () => pedirSegunda(f), 1], ['Abrir o site do SkyeBrowse', () => window.open(SITE_SKYE, '_blank', 'noopener')], ['Fechar', fecharSegunda]); }
  else if (s.fase === 'limite') {
    $('segTxt').textContent = 'Sem conta, o SkyeBrowse só deixa contar poucas fotos, e o limite acabou por agora. O número da Central continua valendo. Para contar esta foto, use o site deles com a sua conta: um toque salva a foto já recortada e abre o site.';
    if (s.blob) botoes.push(['Salvar a foto e abrir o site', () => contarNoSite(f), 1]);
    botoes.push(['Tentar de novo aqui', () => { limiteAte = 0; pedirSegunda(f); }], ['Fechar', fecharSegunda]);
  } else if (s.fase === 'site') {
    $('segTxt').textContent = s.erro || `A foto está na pasta Downloads, com o nome ${s.nome}. Arraste ela para o site, mande contar e digite aqui o número que aparecer.`;
    botoes.push(['Abrir o site de novo', () => contarNoSite(f)], ['Fechar', fecharSegunda]);
  } else {
    const naMao = manualVale(f) && !(pelaPlanta(f) && f.manual.setor), aqui = Math.round(naMao ? f.manual.valor : reg.pessoas), usado = naMao && f.manual.origem === 'SkyeBrowse' && f.manual.valor === s.n;
    const dif = s.n - aqui, p = aqui ? Math.round(100 * Math.abs(dif) / aqui) : null;
    $('segNum').innerHTML = `<div><span>SkyeBrowse</span><b>${int(s.n)}</b></div>` + (usado ? '' : `<div><span>${naMao ? 'Vale agora (digitado)' : 'Central'}</span><b>${int(aqui)}</b></div><div><span>Diferença</span><b>${dif > 0 ? '+' : dif < 0 ? '−' : ''}${int(Math.abs(dif))}${p !== null && dif ? ` (${p}%)` : ''}</b></div>`);
    $('segTxt').textContent = mudou ? 'O lugar desta foto mudou depois deste envio: peça a segunda opinião de novo.' : usado ? `O número do SkyeBrowse está valendo ${textoRegiao(reg)}.` : `As duas contagens são ${textoRegiao(reg)}. Cada ponto na imagem é uma pessoa para o SkyeBrowse: veja se faltou gente ou se marcou o que não é gente antes de escolher.`;
    if (!mudou && !usado) botoes.push([`Usar ${pessoasTxt(s.n)}`, () => usarSegunda(f), 1], [`Manter ${int(aqui)}`, fecharSegunda]);
    if (mudou) botoes.push(['Enviar de novo', () => pedirSegunda(f), 1]);
    if (mudou || usado) botoes.push(['Fechar', fecharSegunda]);
  }
  $('segBts').replaceChildren(...botoes.map(([t, fn, forte]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'bt' + (forte ? ' forte' : ''); b.textContent = t; b.onclick = fn; return b; }));
}
function fecharSegunda() { if (selecionada) esquecerSegunda(selecionada.id); desenharSegunda(); }
function mudaSegunda(f, s, novo) { if (segundas.get(f.id) !== s) return false; Object.assign(s, novo); if (selecionada === f) desenharSegunda(); else desenharTodas(); return true; }
async function pedirSegunda(f) {
  if (!podeSegunda(f)) return;
  const velha = segundas.get(f.id); if (velha && velha.fase === 'indo') return;
  esquecerSegunda(f.id);
  const s = { fase: jaAvisou() ? 'indo' : 'avisar', passo: 'Preparando a foto…', lugar: lugarDaSegunda(f) }; segundas.set(f.id, s); desenharSegunda();
  $('segCx').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if (s.fase !== 'avisar') await rodarSegunda(f, s);
}
async function rodarSegunda(f, s) {
  try {
    const blob = await fotoSoComPublico(f, pelaPlanta(f) ? null : f.pose && f.proj ? f.setor : null, true);
    if (!mudaSegunda(f, s, { img: URL.createObjectURL(blob), blob })) return;
    if (Date.now() < limiteAte) { mudaSegunda(f, s, { fase: 'limite' }); return; }
    const r = await contarNoSkye(blob, passo => mudaSegunda(f, s, { passo }));
    anotarSkye(false);
    const antes = s.img, img = r.pontos ? URL.createObjectURL(r.pontos) : antes;
    if (mudaSegunda(f, s, { fase: 'pronta', n: r.n, img, blob: null })) { if (img !== antes) URL.revokeObjectURL(antes); } else if (img !== antes) URL.revokeObjectURL(img);
  } catch (e) {
    if (e && e.limite) { limiteAte = Date.now() + 3600000; anotarSkye(true); mudaSegunda(f, s, { fase: 'limite' }); }
    else mudaSegunda(f, s, { fase: 'erro', erro: String(e && e.message || e) });
  }
}
// Todas de uma vez: as marcadas na lista ou, sem nenhuma marcada, as da rodada mais nova do piloto. Vai uma por uma e para no limite deles.
let todas = null;                              // { ids, indo, avisar, parou }
function fotosDasTodas() {
  const m = doLote(); if (m.length) return m.filter(podeSegunda);
  const r = rodadas.filter(r => r.ini !== null && r.fotos.some(doAtual)).at(-1) || rodadas.filter(r => r.fotos.some(doAtual)).at(-1);
  return r ? r.fotos.filter(f => doAtual(f) && podeSegunda(f)) : [];
}
function desenharTodas() {
  const fs = fotosDasTodas(), bt = $('btTodas');
  bt.hidden = !fs.length && !todas; bt.disabled = Boolean(todas && todas.indo) || !fs.length;
  bt.textContent = `Verificar ${doLote().length ? 'as marcadas' : 'todas'} no SkyeBrowse (${fs.length})`;
  $('todasUso').hidden = bt.hidden; $('todasUso').textContent = $('segUso').textContent = usoSkyeTxt();
  $('todasCx').hidden = !todas; if (!todas) return;
  const lst = todas.ids.map(id => fotos.find(f => f.id === id)).filter(f => f && !f.descartada), est = f => segundas.get(f.id), boa = f => { const s = est(f); return Boolean(s) && s.fase === 'pronta' && s.lugar === lugarDaSegunda(f); };
  const ok = lst.filter(boa).length, falta = lst.length - ok, limite = !todas.indo && Date.now() < limiteAte && falta > 0;
  const f0 = lst[0], r0 = lst.every(f => rodadaDe(f) === rodadaDe(f0)) ? rodadaDe(f0) : null, outro = Boolean(f0) && !doAtual(f0);          // os dois drones repetem os nomes das fotos: a lista diz de quem é
  $('todasTit').textContent = 'Segunda opinião' + (f0 && f0.lado ? ': ' + piloto(f0.lado) : ' em várias fotos') + (r0 && r0.ini !== null ? ', rodada das ' + hora(r0.ini) : '');
  $('todasTxt').textContent = todas.avisar ? `${plural(lst.length, 'foto vai', 'fotos vão')} sair deste computador. O SkyeBrowse guarda uma cópia e, pelos termos deles, pode usar e repassar as imagens. Só vai a área de público, sem o GPS e sem os dados do drone.`
    : todas.indo ? `Contando no SkyeBrowse: ${ok} de ${lst.length}. Pode continuar trabalhando.`
    : `${ok} de ${plural(lst.length, 'foto verificada', 'fotos verificadas')}.` + (limite ? ` O limite do SkyeBrowse acabou: ${plural(falta, 'foto ficou', 'fotos ficaram')} sem segunda opinião, e nelas vale o número da Central. Toque numa delas para contar no site com a sua conta.` : falta ? ` ${plural(falta, 'não deu certo', 'não deram certo')}.` : ' Nada mudou sozinho: toque em "Usar" só onde o SkyeBrowse estiver mais certo.') + (outro && !todas.avisar ? ` Para abrir ou usar, escolha ${piloto(f0.lado)} lá em cima.` : '');
  $('todasTab').hidden = Boolean(todas.avisar);
  $('todasTab').innerHTML = '<tr><th>Foto</th><th>Central</th><th>SkyeBrowse</th><th>Diferença</th><th></th></tr>' + lst.map(f => {
    const s = est(f), reg = regiaoDaFoto(f), naMao = manualVale(f) && !(pelaPlanta(f) && f.manual.setor), aqui = Math.round(naMao ? f.manual.valor : reg.pessoas), usado = boa(f) && naMao && f.manual.origem === 'SkyeBrowse' && f.manual.valor === s.n, dif = boa(f) ? s.n - aqui : 0, p = aqui ? Math.round(100 * Math.abs(dif) / aqui) : dif ? 100 : 0;
    const que = boa(f) ? int(s.n) : !s ? (todas.indo ? 'na fila' : 'não contada') : s.fase === 'indo' ? 'contando…' : s.fase === 'limite' || s.fase === 'site' ? 'limite' : s.fase === 'erro' ? 'falhou' : 'não contada';
    return `<tr${boa(f) && !usado && Math.abs(dif) >= 10 && p >= 25 ? ' class="longe"' : ''}><td>${doAtual(f) ? `<button type="button" class="lnk" data-tod="${f.id}">${esc(f.d.arquivo)}</button>` : esc(f.d.arquivo)}</td><td>${int(aqui)}</td><td>${que}</td><td>${boa(f) ? (usado ? 'em uso' : `${dif > 0 ? '+' : dif < 0 ? '−' : ''}${int(Math.abs(dif))}${dif ? ` (${p}%)` : ''}`) : ''}</td><td>${boa(f) && !usado && dif && doAtual(f) ? `<button type="button" class="bt" data-todusar="${f.id}">Usar ${int(s.n)}</button>` : ''}</td></tr>`; }).join('');
  const bs = todas.avisar ? [['Entendi, enviar todas', () => { try { localStorage.setItem('central-segunda', '1'); } catch { /* pergunta de novo */ } rodarTodas(); }, 1], ['Não enviar', fecharTodas]]
    : todas.indo ? [['Parar', () => { todas.parou = true; todas.indo = false; desenharTodas(); }]]
    : [...(falta ? [[limite ? 'Tentar as que faltam' : `Verificar as que faltam (${falta})`, () => { limiteAte = 0; rodarTodas(); }]] : []), ['Fechar', fecharTodas]];
  $('todasBts').replaceChildren(...bs.map(([t, fn, forte]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'bt' + (forte ? ' forte' : ''); b.textContent = t; b.onclick = fn; return b; }));
}
function fecharTodas() { if (todas) { todas.parou = true; todas = null; } desenharTodas(); }
function pedirTodas() {
  const fs = fotosDasTodas(); if (!fs.length || (todas && todas.indo)) return;
  todas = { ids: fs.map(f => f.id), indo: false, avisar: !jaAvisou() };
  if (todas.avisar) desenharTodas(); else rodarTodas();
}
async function rodarTodas() {
  const t = todas; if (!t || t.indo) return;
  const minha = {}; Object.assign(t, { indo: true, avisar: false, parou: false, vez: minha }); desenharTodas();
  for (const id of t.ids) {
    if (todas !== t || t.vez !== minha || t.parou) return;
    const f = fotos.find(x => x.id === id), v = f && segundas.get(id);
    if (!f || !podeSegunda(f) || (v && (v.fase === 'indo' || v.fase === 'site' || (v.fase === 'pronta' && v.lugar === lugarDaSegunda(f))))) continue;
    if (Date.now() < limiteAte) break;
    esquecerSegunda(id); const s = { fase: 'indo', passo: 'Preparando a foto…', lugar: lugarDaSegunda(f) }; segundas.set(id, s);
    if (selecionada === f) desenharSegunda(); else desenharTodas();
    await rodarSegunda(f, s);
    if (navigator.onLine === false) break;
  }
  if (todas === t && t.vez === minha) { t.indo = false; desenharTodas(); }
}
// Sem limite à vista só com a conta da pessoa, no site deles: salva a foto recortada, abre o site e espera o número.
function contarNoSite(f) {
  const s = segundas.get(f.id); if (!s || !s.blob) return;
  if (s.fase !== 'site') {
    const nome = f.d.arquivo.replace(/\.[^.]+$/, '') + '_segunda_opiniao.jpg', a = document.createElement('a'), url = URL.createObjectURL(s.blob);
    a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    $('segValor').value = ''; mudaSegunda(f, s, { fase: 'site', nome, erro: '' });
  }
  window.open(SITE_SKYE, '_blank', 'noopener');
}
function numeroDoSite(f) {
  const s = segundas.get(f.id), txt = $('segValor').value.trim(), v = Number(txt);
  if (!s || s.fase !== 'site') return;
  if (txt === '' || !Number.isInteger(v) || v < 0 || v > 500000) { mudaSegunda(f, s, { erro: 'Digite um número inteiro de pessoas, de 0 a 500.000.' }); $('segValor').focus(); return; }
  if (s.lugar !== lugarDaSegunda(f)) { mudaSegunda(f, s, { fase: 'pronta', n: v }); return; }
  mudaSegunda(f, s, { fase: 'pronta', n: v, erro: '' }); usarSegunda(f);
}
function usarSegunda(f) {
  const s = segundas.get(f.id);
  if (selecionada !== f || !s || s.fase !== 'pronta' || s.lugar !== lugarDaSegunda(f)) return;
  $('btCorrigir').onclick(); $('corrRegiao').value = ''; $('corrValor').value = s.n; $('corrOrigem').value = 'SkyeBrowse'; $('corrObs').value = '';
  salvarCorrecao(); desenharSegunda();
}

// ---------- telas: cadastro
function marcarSalvo(ok) {
  $('cadSalvo').textContent = ok === false ? 'Não consegui guardar neste aparelho. Confira se o navegador permite guardar dados deste site.' : `Cadastro salvo neste aparelho às ${new Date().toLocaleTimeString('pt-BR', fuso)}.`;
}
function desenharCadastro() {
  $('cadEmpresa').value = cfg.empresa; $('cadEvento').value = cfg.evento; $('cadContratante').value = cfg.contratante;
  $('cadTipo').value = cfg.tipo; $('cadSozinho').checked = cfg.sozinho; $('cadAlturaRota').value = cfg.altura_rota; $('cadFotosRodada').value = cfg.fotos_piloto[0]; $('cadFotosRodada2').value = cfg.fotos_piloto[1]; $('cadDivisao').value = cfg.divisao; grupos().forEach((g, i) => { $('cadCamera' + i).value = cameraDoModelo(cfg.aeronaves[i].modelo); }); $('cadRapida').checked = cfg.rapida; $('cadFiltro').checked = cfg.filtro;
  for (const k of Object.keys(LIMITES)) $('enc-' + k).value = String(cfg.encaixe[k]).replace('.', ',');
  $('cadEquipe').innerHTML = '<tr><th>Função</th><th>Nome completo</th><th>Registro ou observação (opcional)</th></tr>' + cfg.equipe.map((p, i) =>
    `<tr><td>${esc(p.funcao)}</td><td><input type="text" data-eq="${i}|nome" value="${esc(p.nome)}" aria-label="Nome: ${esc(p.funcao)}" autocomplete="off"></td>
     <td><input type="text" data-eq="${i}|obs" value="${esc(p.obs)}" aria-label="Registro ou observação: ${esc(p.funcao)}" autocomplete="off"></td></tr>`).join('');
  $('cadAeronaves').innerHTML = '<tr><th>Aeronave</th><th>Função</th><th>Modelo</th><th>Número de série</th></tr>' + cfg.aeronaves.map((a, i) =>
    `<tr><td>${esc(a.apelido)}</td><td>${esc(a.funcao)}</td><td><input type="text" data-ae="${i}|modelo" value="${esc(a.modelo)}" aria-label="Modelo: ${esc(a.apelido)}" autocomplete="off"></td>
     <td><input type="text" data-ae="${i}|serie" value="${esc(a.serie)}" aria-label="Número de série: ${esc(a.apelido)}" autocomplete="off" spellcheck="false"></td></tr>`).join('');
  desenharCadastroAchadas(); desenharRota();
}
// Modelo que as fotos daquela série mostram, quando é diferente do que está no cadastro.
function modeloDasFotos(a) {
  const s = a.serie.trim(), f = s && fotos.find(f => chaveDrone(f) === s && cameraDe(f.d)), k = f ? cameraDe(f.d) : '';
  return k && !ehModelo(k, a.modelo) ? 'DJI ' + CAMERAS[k].nome : '';
}
function desenharCadastroAchadas() {
  const vistas = [...new Set(fotos.map(chaveDrone).filter(k => temSerie(k) && !cadastrada(k) && !deTeste(k)))];
  $('cadAchadas').innerHTML = vistas.map(s =>
    `<div class="linha"><span class="nota">Série lida nas fotos e ainda fora do cadastro: <b>${esc(s)}</b>. ${perguntaSerie(s)}</span></div>`).join('');
  $('cadAchadas').innerHTML += cfg.aeronaves.filter(modeloDasFotos).map(a => `<div class="linha"><span class="nota">As fotos da série <b>${esc(a.serie)}</b> são de um <b>${esc(modeloDasFotos(a))}</b>, e no cadastro ${esc(a.apelido)} está como ${esc(a.modelo || 'sem modelo')}.</span><button type="button" class="bt" data-modelo="${esc(a.apelido)}">Corrigir o modelo</button></div>`).join('');
}
// Uma foto por setor na altura escolhida: quanto da área de público fica medida? (faz a conta com fotos imaginárias no meio de cada setor)
// "a mais": setores que ganham as fotos da tabela de pontos, em vez de uma só no meio.
function coberturaPorSetor(altura, rota, aMais = []) {
  const fs = [];
  planta.setores.forEach((st, k) => {
    const c = cameraDoGrupo(st.lado), w8 = Math.ceil(c.largura / 8), h8 = Math.ceil(c.altura / 8), s = (st.s_ini + st.s_fim) / 2, [lat, lon] = planta.plantaParaGps(s, st.lado === 'MASP' ? 12.5 : -12.5);
    const pontos = aMais.includes(k + 1) ? rota.setores[k].pontos : [{ lat, lon, proa: (planta.azimuteEm(planta.dDeS(s)) + 270) % 360 }];
    pontos.forEach((p, n) => {
      const pose = poseDaFoto(planta, { ...c, latitude: p.lat, longitude: p.lon, altura_rel_m: altura, camera_inclinacao: -90, camera_direcao: p.proa }, {});
      fs.push({ id: fs.length + 1, s: pose.s, t: pose.t, lado: st.lado, setor: n ? null : st.id, proj: projetar(planta, pose, reduzir(new Float32Array(w8 * h8), w8, h8, pose.gsd), cfg.encaixe.folga) });
    });
  });
  const res = calcular(planta, fs, CONFIG, [], { soComFoto: true }).resumo;
  return { total: res.total.cobertura, parciais: Object.keys(res.setores).map(Number).filter(id => res.setores[id].cobertura < 0.995).map(id => ({ id, cobertura: res.setores[id].cobertura })) };
}
// Rota de uma foto por setor: pontos de cada piloto e o quanto a altura escolhida cobre.
function desenharRota() {
  grupos().forEach((g, i) => { $('cadCamera' + i).value = cameraDoModelo(cfg.aeronaves[i].modelo); $('cadCameraTxt' + i).textContent = `${g.drone}, ${porTrecho() ? g.nome.toLowerCase() : g.nome.replace('Lado', 'lado')}`; });
  $('tRotaS').textContent = porTrecho() ? 'Pontos de foto de cada drone' : 'Pontos de foto: um por setor';
  if (!planta) { $('rotaTxt').textContent = 'A planta ainda não foi carregada.'; $('rotaTab').innerHTML = ''; return; }
  $('rotaFonte').textContent = `Encaixe ${planta.geo.versao} (${planta.geo.situacao}). ${planta.geo.fonte}`;
  $('cadFotosCx').hidden = $('cadFotosCx2').hidden = !solo();
  if (solo()) { desenharRotaSolo(); return; }
  if (porTrecho()) { desenharRotaDoTrecho(); return; }
  const h = cfg.altura_rota, r = rotaPorSetor(planta, h, cameraDoGrupo), cob = coberturaPorSetor(h, r);
  const [a, b] = LADOS.map(L => ({ L, c: cameraDoGrupo(L.id), m: r.lados[L.id] })), cobre = x => `${int(x.m.ladoMaior)} × ${int(x.m.ladoMenor)} m`;
  const abre = a.c === b.c ? `cada foto do ${a.c.nome} (${a.c.lente} mm) cobre ${cobre(a)}, e a cabeça de uma pessoa fica com cerca de ${dec(a.m.cabeca, 0)} pontos na foto`
    : `${[a, b].map(x => `cada foto do ${x.L.drone}, ${x.c.nome} (${x.c.lente} mm), cobre ${cobre(x)}, com a cabeça em cerca de ${dec(x.m.cabeca, 0)} pontos`).join('; ')}`;
  $('rotaTxt').textContent = `A ${int(h)} m de altura, com a aeronave atravessada na avenida, ${abre}. Com uma foto no meio de cada setor (18 por rodada), ${pct(cob.total)} da área de público fica medida.` +
    (cob.parciais.length ? ` Ficam com um pedaço sem medição: ${cob.parciais.map(p => `${nomeSetor(p.id)} (${Math.round(p.cobertura * 100)}% medido)`).join(', ')}.` : ' Todos os setores ficam cobertos por inteiro.');
  $('rotaAviso').hidden = cob.total >= 0.98;
  // quantas fotos a mais, e onde, para fechar a avenida: os setores com menos de 95% medidos ganham os pontos da tabela
  const curtos = cob.parciais.filter(p => p.cobertura < 0.95 && r.setores[p.id - 1].fotos > 1).map(p => p.id), extras = curtos.reduce((s, id) => s + r.setores[id - 1].fotos - 1, 0);
  const melhor = curtos.length && cob.total < 0.98 ? coberturaPorSetor(h, r, curtos) : null;
  $('rotaAviso').textContent = 'Nesta altura, uma foto por setor deixa parte da avenida sem medição. '
    + (melhor ? `Para fechar: ${plural(extras, 'foto a mais', 'fotos a mais')} por rodada, em ${curtos.map(nomeSetor).join(', ')}, nos pontos da tabela. Com ${N_SETORES + extras} fotos a área medida sobe para ${pct(melhor.total)}. ` : '')
    + 'Voar mais alto também cobre mais; quem manda na altura é a autorização de voo. O aplicativo junta as fotos sem contar ninguém duas vezes.';
  $('rotaTab').innerHTML = '<tr><th>Setor</th><th>Piloto</th><th class="n">Comprimento</th><th class="n">Foto</th><th class="n">Latitude</th><th class="n">Longitude</th><th class="n">Proa</th></tr>' +
    r.setores.map(x => x.pontos.map((p, k) => `<tr><td>${nomeSetor(x.id)}</td><td>${esc(piloto(x.lado))}</td><td class="n">${int(x.comprimento)} m</td><td class="n">${k + 1} de ${x.fotos}</td><td class="n">${p.lat.toFixed(6)}</td><td class="n">${p.lon.toFixed(6)}</td><td class="n">${Math.round(p.proa)}°</td></tr>`).join('')).join('');
  const total = r.setores.reduce((s, x) => s + x.fotos, 0);
  $('rotaResumo').textContent = total === N_SETORES ? 'Nesta altura cada setor cabe inteiro numa foto só.' : `Para cada setor caber inteiro nas suas próprias fotos, nesta altura seriam ${total} fotos por rodada. A tabela mostra os pontos.`;
}
// Rota por trecho: os pontos de cada drone em cima do eixo, a sobreposição e a cobertura na altura escolhida.
function coberturaDaRota(altura) {
  const fs = posesDaRota(altura).map((x, k) => ({ id: k + 1, s: x.pose.s, t: x.pose.t, lado: x.grupo, setor: null, proj: partesVistas(planta, x.pose) }));
  const res = calcular(planta, fs, CONFIG, [], { grupoDoSetor: mapaDosGrupos() }).resumo;
  return { total: res.total.cobertura, parciais: TODOS_SETORES.filter(id => res.setores[id].cobertura < 0.995).map(id => ({ id, cobertura: res.setores[id].cobertura })) };
}
// Um piloto por vez: a volta de cada drone na avenida inteira, com a quantidade de fotos combinada.
function coberturaSolo(i, altura) {
  const g = SOLO[i], c = cameraDoGrupo(g.id), fs = rotaSolo(i, altura).pontos.map((p, k) => { const pose = poseDaFoto(planta, { ...c, latitude: p.lat, longitude: p.lon, altura_rel_m: altura, camera_inclinacao: -90, camera_direcao: p.proa }, {}); return { id: k + 1, s: pose.s, t: pose.t, lado: g.id, setor: null, proj: partesVistas(planta, pose) }; });
  return calcular(planta, fs, CONFIG, [], { grupoDoSetor: mapaDosGrupos({ pil: i }) }).resumo.total.cobertura;
}
function desenharRotaSolo() {
  const h = cfg.altura_rota, r = rotaAtual(), cob = [0, 1].map(i => coberturaSolo(i, h));
  $('rotaTxt').textContent = `Cada piloto faz a avenida inteira, a ${int(h)} m, em cima do canteiro central e com a aeronave atravessada na avenida. ` + r.trechos.map((x, i) => `${piloto(x.id)} (${cameraDoGrupo(x.id).nome}): ${x.pontos.length} fotos, uma a cada ${int(x.passo)} m; cada foto pega ${int(x.ladoMaior)} × ${int(x.ladoMenor)} m; ${pct(cob[i])} da área medida, ${x.sobreposicao >= 0 ? pct(x.sobreposicao) + ' de sobreposição' : 'com um vão de ' + dec(-x.sobreposicao * x.ladoMaior) + ' m entre as fotos'}`).join('. ') + '.';
  const justas = r.trechos.filter(x => x.ladoMenor < 54), curtas = r.trechos.filter(x => x.ladoMenor >= 54 && x.sobreposicao < 0.18);
  $('rotaAviso').hidden = !justas.length && !curtas.length;
  $('rotaAviso').textContent = [...justas.map(x => `${piloto(x.id)}: a ${int(h)} m a foto pega ${int(x.ladoMenor)} m, quase a largura da avenida. Voe bem no meio do canteiro central: fora do centro, a beirada de um lado fica sem medição.`), ...curtas.map(x => `${piloto(x.id)}: só ${pct(Math.max(0, x.sobreposicao))} de sobreposição entre as fotos.`)].join(' ');
  $('rotaResumo').textContent = 'Quem voa à mão pode disparar mais fotos: o programa conta só as que fazem falta.';
  $('rotaTab').innerHTML = '<tr><th>Ponto</th><th>Piloto</th><th>Setores na foto</th><th class="n">Metros do começo</th><th class="n">Latitude</th><th class="n">Longitude</th><th class="n">Proa</th></tr>' +
    r.trechos.map(x => x.pontos.map(p => `<tr><td>${ladoDe(x.id).drone} · ${p.n} de ${x.pontos.length}</td><td>${esc(piloto(x.id))}</td><td>${esc(listaSetores(p.setores))}</td><td class="n">${int(p.s)}</td><td class="n">${p.lat.toFixed(6)}</td><td class="n">${p.lon.toFixed(6)}</td><td class="n">${Math.round(p.proa)}°</td></tr>`).join('')).join('');
}
function desenharRotaDoTrecho() {
  const h = cfg.altura_rota, r = rotaAtual(), cob = coberturaDaRota(h), n = Math.min(...r.trechos.map(x => x.pontos.length));
  let perto = Infinity; for (let k = 0; k < n; k++) perto = Math.min(perto, planta.dDeS(r.trechos[1].pontos[k].s) - planta.dDeS(r.trechos[0].pontos[k].s));
  $('rotaTxt').textContent = `A ${int(h)} m de altura, com a aeronave atravessada na avenida e em cima do canteiro central, cada foto pega os dois lados. ` +
    r.trechos.map(x => { const g = ladoDe(x.id); return `${g.drone} (${cameraDoGrupo(g.id).nome}), ${g.nome.toLowerCase()}: ${plural(x.pontos.length, 'foto', 'fotos')} de ${int(x.ladoMaior)} × ${int(x.ladoMenor)} m, uma a cada ${int(x.passo)} m`; }).join('. ') +
    `. São ${r.total} fotos por rodada, com ${pct(Math.min(...r.trechos.map(x => x.sobreposicao)))} ou mais de sobreposição entre fotos seguidas, e ${pct(cob.total)} da área de público fica medida.`;
  $('rotaAviso').hidden = cob.total >= 0.985;
  $('rotaAviso').textContent = `Nesta altura a foto não alcança as duas calçadas: ficam com um pedaço sem medição ${cob.parciais.map(p => `${nomeSetor(p.id)} (${Math.round(p.cobertura * 100)}% medido)`).join(', ')}. Com esses drones, a partir de 70 m a avenida inteira cabe na foto. Quem manda na altura é a autorização de voo.`;
  $('rotaResumo').textContent = `Os dois drones partem juntos e voam no mesmo sentido, do palco para o fim da avenida: assim ficam sempre a uns ${int(perto / 10) * 10} m um do outro. Na emenda dos dois trechos, na Al. Casa Branca, a última foto de um e a primeira do outro também se sobrepõem. Quem voa à mão pode disparar uma foto a cada 30 m ou menos: o programa conta só as que fazem falta.`;
  $('rotaTab').innerHTML = '<tr><th>Ponto</th><th>Piloto</th><th>Setores na foto</th><th class="n">Metros do começo</th><th class="n">Latitude</th><th class="n">Longitude</th><th class="n">Proa</th></tr>' +
    r.trechos.map(x => x.pontos.map(p => `<tr><td>${ladoDe(x.id).drone} · ${p.n} de ${x.pontos.length}</td><td>${esc(piloto(x.id))}</td><td>${esc(listaSetores(p.setores))}</td><td class="n">${int(p.s)}</td><td class="n">${p.lat.toFixed(6)}</td><td class="n">${p.lon.toFixed(6)}</td><td class="n">${Math.round(p.proa)}°</td></tr>`).join('')).join('');
}
let esperaCad = 0, esperaEnc = 0;
function mudouCadastro(encaixe) {
  marcarSalvo(salvarCfg());
  clearTimeout(esperaCad);                       // redesenha as outras telas só quando a pessoa para de digitar
  esperaCad = setTimeout(() => { organizar(); desenhar(); desenharCadastroAchadas(); desenharRota(); if (motor.estado.fase === 'pronto') motor.muda({}); }, 300);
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
  const r = await testar(); falhaPassageira = !r.ok && Boolean(r.passageiro);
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
    divisao: cfg.divisao, pilotos: grupos().map(L => ({ ...(porTrecho() ? { trecho: L.id, ruas: L.ruas } : { lado: L.id }), nome: L.nome, drone: L.drone, piloto: nomePiloto(L.id), setores: L.setores })),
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
const TODOS_SETORES = [...LADOS[0].setores, ...LADOS[1].setores];
function medicoesDa(r) {
  return TODOS_SETORES.map(id => {
    const G = grupoDoSetor(id, r), e = estadoSetor(r, id), f = e.fotos[0] || null, v = r.calc ? r.calc.resumo.setores[id] : null, trecho = porTrecho() && !r.vaga.has(id);
    const situacao = trecho ? (e.fotos.length && !e.contadas ? 'sem contar' : e.cob < AREA_VISTA ? 'pendente' : e.cob < 0.995 ? 'parcial' : 'medido')
      : !f ? 'pendente' : f.situacao !== 'contada' ? 'sem contar' : e.inteira ? 'foto inteira' : v && v.cobertura < 0.995 ? 'parcial' : 'medido';
    const fora = r.calc && situacao !== 'pendente' ? Math.round(100 * r.calc.doOutroPiloto[id]) / 100 : 0;       // parte da área medida pela foto do outro piloto
    const horas = e.fotos.map(horaFoto).filter(h => h !== null).sort((a, b) => a - b), ini = horas.length ? horaSeg(horas[0]) : '', fim = horas.length ? horaSeg(horas.at(-1)) : '';
    const cs = trecho ? corrigidasNoSetor(r, id) : f && manualVale(f) ? [f] : [], c = [...cs].sort((a, b) => b.manual.quando - a.manual.quando)[0];
    const man = c ? { manual: { valor: trecho ? Math.round(v.central) : c.manual.valor, auto: Math.round(trecho ? r.auto.resumo.setores[id].central : autoDaFoto(c)), hora: horaSeg(c.manual.quando), origem: c.manual.origem, obs: c.manual.obs || '', ...(trecho ? { foto: cs.map(x => x.d.arquivo).join(', ') } : {}) } } : {};
    return { setor: id, nome: nomeSetor(id), lado: ladoDoSetor(id).id, ...(porTrecho() ? { trecho: G.id } : {}), piloto: nomePiloto(G.id), hora: ini, ...(fim !== ini ? { hora_fim: fim } : {}), arq: e.fotos.map(x => x.d.arquivo).join(', '),
      aeronave: [...new Set(e.fotos.map(x => nomeDrone(chaveDrone(x))))].join(', '), situacao, do_outro_piloto: fora, ...man };
  });
}
// As fotos corrigidas à mão que respondem por algum pedaço do setor (divisão por trecho).
function corrigidasNoSetor(r, id) {
  if (!r.calc || !r.auto) return [];
  const donos = new Set(); r.calc.dono.forEach((d, i) => { if (d && r.calc.medidas[i].medido && planta.partes[i].setor === id) donos.add(d.id); });
  return r.corrigidas.filter(c => c.foto.pose && donos.has(c.foto.id) && (c.setor === null || c.setor === id)).map(c => c.foto);
}

// A rodada no formato do link de resultados: setores, fotos, aeronaves e os dois lados, com o selo encadeado no anterior.
async function rodadaParaOLink(r, n, anterior, extra) {
  const porFoto = r.calc.porFoto;
  const fotosRod = naOrdem(r.fotos).map(f => {
    const u = porFoto.get(f.id);
    const situacao = f.descartada ? (f.troca ? 'substituída por ' + f.troca.por : 'descartada pelo operador') : f.sobra ? 'de sobra, as fotos vizinhas cobrem este pedaço' : f.situacao !== 'contada' ? 'não foi contada' : !f.setor && !f.pose ? 'sem setor' : !u || !u.partes ? 'coberta por outra foto melhor' : 'usada';
    return { arq: f.d.arquivo, aeronave: nomeDrone(chaveDrone(f)), ...(porTrecho() ? { trecho: f.lado || '' } : { lado: f.lado || '' }), piloto: f.lado ? nomePiloto(f.lado) : '', setor: ondeVale(f) || (f.extra ? 'a mais' : ''), hora: horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '', camera: lente(f.d),
      altura: f.pose ? Math.round(f.pose.h) : (f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) : 0),
      quadras: u ? [...u.setores].sort((a, b) => a - b) : [], cabecas: u ? (u.entram ?? Math.round(u.cabecas)) : 0, ...(u && u.naFoto !== undefined ? { na_foto: u.naFoto, repetidas: u.outras, area: Math.round(u.area), m: Math.round(u.s), onde: ((setorDoLado(planta, 'MASP', u.s) || {}).trecho || '') } : {}), situacao, selo: f.d.sha256 ? f.d.sha256.slice(0, 16) : '', ...(manualVale(f) ? { manual: f.manual.valor } : {}), ...(ajustesDaFoto(f, true).length ? { ajuste: ajustesDaFoto(f, true).join('; ') } : {}) };
  });
  const aeronaves = r.lados.filter(L => L.chaves.length).map(L => {            // um registro por piloto que teve foto
    const todas = r.fotos.filter(f => f.lado === L.id);
    const cams = [...new Set(todas.map(f => cameraDe(f.d)).filter(Boolean))], series = L.chaves.filter(k => temSerie(k) && !deTeste(k));          // lidos nas fotos: mudar o Cadastro depois não muda a rodada já publicada
    return { nome: L.drones.join(', ') || L.drone, ...(cams.length ? { modelo: cams.map(k => 'DJI ' + CAMERAS[k].nome).join(', ') } : {}), ...(series.length ? { serie: series.join(', ') } : {}), piloto: nomePiloto(L.id), faixa: porTrecho() ? nomeGrupo(L) : L.id === 'MASP' ? 'lado MASP' : 'lado Alameda Santos', camera: lente((todas[0] || {}).d || {}), fotos: todas.length, usadas: todas.filter(f => (porFoto.get(f.id) || {}).partes > 0).length };
  });
  const resumo = (L, sub, medidos, pendentes) => ({ setores: L.setores, medidos, pendentes, central: Math.round(sub.central), min: Math.round(sub.minimo), max: Math.round(sub.maximo), cobertura: Math.round(sub.cobertura * 10000) / 10000 });
  const doPiloto = r.lados.map(L => ({ id: L.id, nome: L.nome, ...(L.ruas ? { ruas: L.ruas } : {}), piloto: nomePiloto(L.id), drone: L.drones.join(', ') || L.drone, ...resumo(L, L.sub, L.medidos, L.pendentes.map(nomeSetor)) }));
  // por trecho vão também os dois lados da avenida, que é como a pessoa enxerga a avenida no mapa
  const lados = !porTrecho() ? doPiloto : LADOS.map(L => { const es = L.setores.map(id => estadoSetor(r, id)); return { id: L.id, nome: L.nome, ...resumo(L, subtotal(r.calc.resumo, L.setores), es.filter(e => e.medido).length, es.filter(e => e.pendente).map(e => nomeSetor(e.id))) }; });
  return paraPainel(n, (r.ini + r.fim) / 2, r.calc, anterior, {
  completa: r.completa, ini: isoBrasilia(r.ini), fim: isoBrasilia(r.fim), divisao: solo() ? 'solo' : porTrecho() ? 'trecho' : 'lado', ...(porTrecho() ? { trechos: doPiloto } : {}), lados, medicoes: medicoesDa(r), aeronaves, fotos: fotosRod,
  encaixe: { versao: planta.geo.versao, ...cfg.encaixe }, origem: 'Central de operação ' + VERSAO, motor: MOTOR_V, correcoes: r.corrigidas.length, ...extra,
  });
}

// Enquanto o GitHub respondia, a pessoa pode ter corrigido ou importado foto: vai para o link a rodada como está agora, com total e fotos de acordo.
const rodadaDeAgora = r => rodadas.find(x => x.chave === r.chave) || rodadas.find(x => x.ini !== null && mesmoPil(x, r) && x.ini <= r.fim && x.fim >= r.ini);
const MUDOU_NO_ENVIO = 'Esta rodada mudou durante o envio e ainda tem foto sem contar. Nada foi publicado: espere a contagem e publique de novo.';
async function publicarRodada(r) {
  if (publicando || !r || !r.calc || r.pub) return { ok: false, texto: '' };
  publicando = true; desenhar();
  let res;
  try {
    // 1. o que já está no link (direto do repositório, sem esperar o site)
    const atual = await lerJson('publicado.json', true);
    if (!atual.ok) return (res = { ok: false, texto: atual.texto });
    r = rodadaDeAgora(r); if (!r || !r.calc || r.aContar) return (res = { ok: false, texto: MUDOU_NO_ENVIO });
    const indice = atual.existe && Array.isArray(atual.json.rodadas) && atual.json.rodadas.length ? atual.json : indiceVazio();
    const teste = cfg.tipo === 'teste';
    if (indice.rodadas.length && Boolean(indice.teste) !== teste) {
      return (res = { ok: false, texto: indice.teste ? 'O link de resultados tem rodadas de teste. Tire as rodadas de teste do link (botão "Zerar o teste") antes de publicar a operação oficial.' : 'O link de resultados já tem rodadas oficiais. Para publicar, o tipo de operação no Cadastro tem que ser "oficial".' });
    }
    if (indice.rodadas.some(p => mesmoPil(p, r) && p.t0 <= r.fim && p.t1 >= r.ini)) {
      publicado = { ...indice, gravou: publicado.gravou }; gravar('central-pub', publicado);
      return (res = { ok: false, texto: 'Esta rodada já estava publicada.' });
    }
    // 2. a rodada, com número e selo encadeado na anterior
    const ult = indice.rodadas[indice.rodadas.length - 1];
    const n = ult ? ult.n + 1 : 1, agora = Date.now();
    const ret = retrato(r), rod = await rodadaParaOLink(r, n, ult ? ult.selo : '', { situacao: 'preliminar', teste });
    const arquivo = `rodadas/rodada-${doisDig(n)}-${rod.selo.slice(0, 8)}.json`;
    indice.rodadas.push({ n, ...(solo() ? { pil: r.pil, piloto: piloto(SOLO[r.pil].id) } : {}), hora: rod.hora, t0: r.ini, t1: r.fim, total: rod.total, situacao: rod.situacao, pendentes: r.pendentes.length, selo: rod.selo, selo_anterior: rod.selo_anterior, arquivo, publicada_em: agora, marca: fnv(marcaDe(soDoLink(ret))) });
    Object.assign(indice, { versao: 1, evento: cfg.evento, simulado: false, teste, gerado_em: isoBrasilia(agora), origem: 'Central de operação ' + VERSAO });
    if (teste) delete indice.proxima;
    else { const fim = Math.max(...indice.rodadas.map(p => (vigente(p).t1 ?? p.t1))), h = new Date(fim - 3 * 3600000).getUTCHours(); const prox = fim + (h >= 22 || h < 1 ? 20 : 40) * 60000; if (fim < FIM_EVENTO && prox >= FIM_EVENTO) delete indice.proxima; else indice.proxima = isoBrasilia(prox); }   // contrato: 40 min, e 20 min entre 22h e 1h
    const reg = regDe(r, true); reg.envio = { marca: indice.rodadas.at(-1).marca, n, quando: agora, ...ret }; salvarReg();          // guardado antes de enviar: a resposta pode se perder
    // 3. grava a rodada e o índice num envio só
    res = await gravarArquivos([{ caminho: arquivo, texto: JSON.stringify(rod) }, { caminho: 'publicado.json', texto: JSON.stringify(indice) }], `Rodada ${n} publicada pela Central de operação`, atual.topo);
    if (res.ok) {
      publicado = { ...indice, gravou: true }; gravar('central-pub', publicado);
      const e = regDe(r, true); e.pubN = n; e.pub = { n, quando: agora, ...ret }; e.envio = null; salvarReg();          // o que foi para o link, para dizer depois o que mudou numa revisão
      res.texto = `${solo() ? piloto(SOLO[r.pil].id) + ', das ' + hora(r.ini) + ': rodada' : 'Rodada'} ${n} publicada às ${hora(agora)}${r.completa ? '' : ', parcial (' + plural(r.pendentes.length, 'setor pendente', 'setores pendentes') + ')'}. O link de resultados mostra em cerca de um minuto.`;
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
// Revisão de uma rodada já publicada: a publicação anterior não se apaga nem se altera. A revisão entra como um registro novo,
// com o selo encadeado no da versão que ela substitui, e o link passa a mostrar os números revisados, marcados como revisão.
async function publicarRevisao(r) {
  if (publicando || !r || !r.calc || !r.pub || r.aContar) return { ok: false, texto: '' };
  publicando = true; desenhar();
  let res;
  try {
    const atual = await lerJson('publicado.json', true);
    if (!atual.ok) return (res = { ok: false, texto: atual.texto });
    const pub = r.pub; r = rodadaDeAgora(r); if (!r || !r.calc || r.aContar) return (res = { ok: false, texto: MUDOU_NO_ENVIO });
    r.pub = r.pub || pub;
    const indice = atual.existe && Array.isArray(atual.json.rodadas) ? atual.json : null, mesmoVoo = x => [x, ...(x.revisoes || [])].some(y => y.t0 <= r.fim && y.t1 >= r.ini), p = indice && (indice.rodadas.find(x => mesmoPil(x, r) && mesmoVoo(x)) || indice.rodadas.find(x => x.n === r.pub.n && mesmoVoo(x)));
    if (!p) return (res = { ok: false, texto: `A rodada ${r.pub.n} não está mais no link de resultados. Publique a rodada de novo.` });
    // a resposta do envio anterior se perdeu, mas a revisão tinha entrado (ou outra janela já a publicou): não repete
    if (p.marca && vigente(p).marca === fnv(marcaDe(soDoLink(retrato(r)))) && (!solo() || p.pil === r.pil)) { publicado = { ...indice, gravou: publicado.gravou }; gravar('central-pub', publicado); return (res = { ok: true, texto: `O link de resultados já está com estes números da rodada ${p.n}.` }); }
    const antes = vigente(p), agora = Date.now(), k = (p.revisoes || []).length + 1, e = regDe(r, true), ret = retrato(r);
    envioEntrou(e, p);
    const motivo = e.pub && e.pub.setores ? mudancas(soDoLink(e.pub), soDoLink(ret), e) : [];
    if (solo() && p.pil !== r.pil) { motivo.unshift(`Piloto corrigido: ${piloto(SOLO[r.pil].id)}`); p.pil = r.pil; p.piloto = piloto(SOLO[r.pil].id); }
    const rod = await rodadaParaOLink(r, p.n, antes.selo, { situacao: 'revisado', teste: Boolean(indice.teste), revisao: { k, substitui: antes.selo, publicada_em: isoBrasilia(agora), total_anterior: antes.total.central, motivo } });
    const arquivo = `rodadas/rodada-${doisDig(p.n)}-rev${k}-${rod.selo.slice(0, 8)}.json`;
    p.revisoes = [...(p.revisoes || []), { k, hora: rod.hora, t0: r.ini, t1: r.fim, total: rod.total, situacao: 'revisado', pendentes: r.pendentes.length, selo: rod.selo, selo_anterior: rod.selo_anterior, arquivo, publicada_em: agora, marca: fnv(marcaDe(soDoLink(ret))), total_anterior: antes.total.central, motivo }];
    Object.assign(indice, { gerado_em: isoBrasilia(agora), origem: 'Central de operação ' + VERSAO });
    const texto = `Revisão ${k} da rodada ${p.n} publicada no link de resultados às ${horaSeg(agora)}: total de ${cem(antes.total.central)} para ${cem(rod.total.central)}`;
    e.envio = { marca: vigente(p).marca, texto, n: p.n, quando: agora, ...ret }; salvarReg();
    res = await gravarArquivos([{ caminho: arquivo, texto: JSON.stringify(rod) }, { caminho: 'publicado.json', texto: JSON.stringify(indice) }], `Rodada ${p.n}: revisão ${k} publicada pela Central de operação`, atual.topo);
    if (res.ok) {
      publicado = { ...indice, gravou: true }; gravar('central-pub', publicado);
      e.pubN = p.n; e.pub = { n: p.n, quando: agora, ...ret }; e.eventos.push({ quando: agora, tipo: 'revisao', texto }); e.envio = null; salvarReg();
      res.texto = `Revisão ${k} da rodada ${p.n} publicada às ${hora(agora)}: o total foi de ${cem(antes.total.central)} para ${cem(rod.total.central)}. A publicação anterior continua guardada no link. Ele mostra a revisão em cerca de um minuto.`;
    }
    return res;
  } catch (err) {
    return (res = { ok: false, texto: 'Não consegui publicar a revisão: ' + String(err && err.message || err) });
  } finally {
    publicando = false; organizar(); desenhar();
    if (res && res.texto) { $('pubAviso').hidden = false; $('pubAviso').className = 'aviso' + (res.ok ? ' bom' : ''); $('pubAviso').textContent = res.texto; }
  }
}
// Rodada velha (as fotos têm mais de 3 horas): um teste de outro dia que ficou neste aparelho não pode ir sozinho para o link oficial,
// de onde não sai mais. Essa só vai pelo botão.
// Com a opção ligada no Cadastro: publica sozinho a rodada que ficou completa (os 18 setores com foto contada).
let sozinhoPendente = false;                     // faltou internet na hora de publicar sozinho: tenta de novo quando ela voltar
async function publicarSozinho() {
  if (!cfg.sozinho) return;
  sozinhoPendente = !ligada;
  if (!ligada || lendo) return;          // com cartão sendo lido, a rodada ainda pode receber foto
  for (const r of [...rodadas]) if (!velhaParaSozinha(r) && r.calc && !r.pub && !r.aContar && r.completa && !r.fotos.some(droneTrocado) && !(conferencia(r) || {}).grave) { const res = await publicarRodada(r); if (!res.ok) sozinhoPendente = true; }
}
// Só para os testes: tira do link de resultados as rodadas publicadas. Na operação oficial o histórico não se apaga.
// Devolve o texto do que aconteceu.
// Antes das 15h de 31/12 tudo é ensaio, mesmo publicado como oficial: isso pode ser zerado. Da primeira foto ou publicação do evento em diante, não.
const INICIO_EVENTO = Date.parse('2026-12-31T15:00:00-03:00');
const FIM_EVENTO = Date.parse('2027-01-01T03:00:00-03:00');          // a operação acaba às 3h: depois disso não se espera outra medição
const doEnsaio = rods => rods.every(x => [x, ...(x.revisoes || [])].every(y => typeof y.t1 === 'number' && y.t1 < INICIO_EVENTO && !(y.publicada_em >= INICIO_EVENTO)));
const soEnsaio = () => doEnsaio(publicado.rodadas) && fotos.every(f => (tempo(f) ?? Date.now()) < INICIO_EVENTO);
const temOficial = () => publicado.rodadas.length > 0 && !publicado.teste && !doEnsaio(publicado.rodadas);
const podeZerar = () => cfg.tipo === 'teste' || (soEnsaio() && (fotos.length > 0 || publicado.rodadas.length > 0));
async function despublicar() {
  const atual = await lerJson('publicado.json', true);
  if (!atual.ok) return atual.texto;
  const rods = atual.existe && Array.isArray(atual.json.rodadas) ? atual.json.rodadas : [];
  if (!rods.length) { publicado = { rodadas: [], gravou: publicado.gravou }; gravar('central-pub', publicado); organizar(); desenhar(); return 'Não há rodadas publicadas no link de resultados.'; }
  if (!atual.json.teste && !doEnsaio(rods)) return 'Há rodadas do evento publicadas. O histórico oficial não se apaga.';
  const r = await gravarArquivos([{ caminho: 'publicado.json', texto: JSON.stringify(indiceVazio()) }, ...rods.flatMap(x => [x, ...(x.revisoes || [])]).filter(x => /^rodadas\/[\w.-]+\.json$/.test(x.arquivo || '')).map(x => ({ caminho: x.arquivo, apagar: true }))], 'Rodadas de teste tiradas do link de resultados', atual.topo);
  if (r.ok) { publicado = { rodadas: [], gravou: true }; gravar('central-pub', publicado); organizar(); desenhar(); }
  return r.ok ? `${plural(rods.length, 'rodada de teste tirada', 'rodadas de teste tiradas')} do link às ${hora(Date.now())}. Em cerca de um minuto o link mostra "Aguardando" até a próxima rodada.` : r.texto;
}
// Apaga deste aparelho as fotos importadas, as contagens e os cartões. O cadastro fica.
function zerarAparelho() {
  zeradas++; motor.parar(); fotos.length = 0; lotes.length = 0; seq = 0; nLote = 0; selecionada = null; faltaAlvo = null; limpaRed(); podaFotos(true); rascunhos.clear(); esquecerSegundas(); marcadas.clear(); cartaoLivre = false; cartaoPreso = false;
  vistasComoGente.clear(); loteRev = null; loteDesf = []; $('loteTxt').textContent = ''; $('loteBts').innerHTML = '';          // os números das fotos recomeçam: nada da foto 1 antiga vale para a nova
  registro = { seq: 0, rodadas: [] }; salvarReg(); limpaRel(); reinicioArmado = null; reaberta = null; relIni = null; trocaAlvo = null;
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
  const origem = l.origem === 'pasta' ? 'pasta ' + (l.pasta || 'escolhida') : l.origem === 'arrastadas' ? 'fotos arrastadas' : l.origem === 'ponto' ? 'foto escolhida para um setor' : l.origem === 'troca' ? 'foto trocada num setor' : 'fotos escolhidas';
  const nSobra = fs.filter(f => f.sobra).length;
  const situacao = !fs.length ? 'nenhuma foto nova' : contadas.length + nSobra === fs.length ? 'contagem concluída' + (l.fim ? ' às ' + hora(l.fim) : '') + (nSobra ? ` (${plural(nSobra, 'foto de sobra', 'fotos de sobra')}, sem contar)` : '') : `${contadas.length} de ${fs.length} contadas`;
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
    '<table class="tab-rel"><tr><th>Rodada</th><th>Tipo</th><th class="n">Setores medidos</th><th class="n">Público</th><th>Publicação</th><th></th></tr>' + comHora.map(([r, ri]) =>
      `<tr><td>${esc(r.titulo)}</td><td>${r.completa ? 'completo' : 'parcial'}</td><td class="n">${r.medidos} de ${N_SETORES}</td><td class="n">${r.calc ? cem(r.calc.resumo.total.central) : '—'}</td><td>${r.pub ? 'rodada ' + r.pub.n + ' no link' : 'não publicada'}</td><td><button type="button" class="bt" data-relatorio="${ri}">Abrir o relatório</button> <button type="button" class="bt" data-pdf="${ri}">Exportar em PDF</button></td></tr>`).join('') + '</table>';
}
const cabRelatorio = (titulo, agora) => `
    <div class="r-marca">${esc(cfg.empresa || 'MKAS Drone')}</div>
    <h2>${titulo}</h2>
    <div class="r-sub">${esc(cfg.evento)}${cfg.contratante ? ' · Contratante: ' + esc(cfg.contratante) : ''} · ${cfg.tipo === 'oficial' ? 'operação oficial' : 'operação de teste'}</div>
    <div class="r-sub">Emitido em ${dia(agora)}, às ${hora(agora)}, pela Central de operação ${VERSAO}.</div>`;
const metodoPorLado = () => `Cada foto entra no seu lugar pelo GPS, e o lado de cada piloto é medido pelas fotos dele: cada setor pela foto dele e, onde ela não alcança, pela foto vizinha do mesmo piloto. A foto do outro piloto só entra no pedaço que as dele não alcançam (setor comprido demais para uma foto), e isso fica escrito na situação do setor. Cada pedaço da avenida usa uma foto só: os setores não se sobrepõem nem são contados duas vezes. Setor sem foto fica pendente e não entra na soma. Foto sem GPS na avenida vale pela contagem da foto inteira no setor em que foi colocada. A coluna "Pessoas contadas" de cada foto traz as pessoas dentro do setor dela (ou a foto inteira, se ela está fora da planta).`;
const metodoPorTrecho = () => `${solo() ? 'As fotos são de um piloto só, escolhido antes de importar, e cobrem os dois lados da avenida.' : 'Cada drone cobre os dois lados da avenida no trecho dele, com fotos seguidas que se sobrepõem.'} Cada foto entra no seu lugar pelo GPS, e cada pedaço da avenida usa uma foto só, a que passou mais perto dele: os setores não se sobrepõem e ninguém é contado duas vezes.${solo() ? '' : ' A foto do outro piloto só entra no pedaço que as do piloto do trecho não alcançam, e isso fica escrito na situação do setor.'} Setor com menos de 90% da área medida fica como pendente; a parte sem foto sai como "sem medição", nunca como zero, e não entra na soma. A lotação de um setor medido em parte é a da parte medida. Em cada foto, "Pessoas na foto" é a área de público que aparece nela, com a sobreposição; "Entrou na conta" é só o que ela mede para a rodada, e a soma dessa coluna é o público contado. Foto sem GPS na avenida vale pela contagem da foto inteira no setor em que foi colocada.`;
const notaMetodo = () => `<div class="r-nota">Público pelo método de Jacobs: área de rua × pessoas por m², foto por foto, sem repetir quem aparece em duas fotos. ${porTrecho() ? metodoPorTrecho() : metodoPorLado()} A contagem automática de uma foto pode ser corrigida à mão pelo operador: o número digitado passa a valer, e o setor sai marcado, com o número automático, a hora e a origem da correção. Se a rodada muda depois de o relatório ter sido emitido (foto trocada, contagem corrigida, rodada reiniciada), o relatório seguinte sai como versão revisada; as versões anteriores ficam guardadas.${cfg.tipo === 'teste' ? ' <b>Operação de teste:</b> não é a estimativa oficial de público do evento.' : ''}</div>`;

// O que foi ajustado nesta foto, em palavras. Vai para o relatório e para a lista do que mudou entre as versões.
function ajustesDaFoto(f, paraOLink = false) {
  return [!solo() && (f.pilotoManual === 0 || f.pilotoManual === 1) ? `piloto escolhido à mão: ${piloto(grupos()[f.pilotoManual].id)}` : '', f.localManual ? `lugar escolhido à mão: ${f.localManual.nome}` : '',
    f.recont && f.conferida ? `recontagem automática: de ${int(f.recont.antes)} para ${int(f.recont.depois)}` : '', textoToques(f) ? `marcado na foto pelo operador: ${textoToques(f)}` : '', f.obs && !paraOLink ? `observação: ${f.obs}` : ''].filter(Boolean);
}
const obsDaFoto = f => [...ajustesDaFoto(f), f.descartada ? (f.troca ? `substituída por ${f.troca.por} às ${horaSeg(f.troca.quando)}` : 'descartada') : '', f.substitui && !f.descartada ? `entrou no lugar de ${f.substitui.arquivo} às ${horaSeg(f.substitui.quando)}` : '', f.situacao === 'erro' ? 'não contou' : '', f.sobra ? 'de sobra: não precisou ser contada' : f.situacao !== 'contada' && f.situacao !== 'erro' && !f.descartada ? 'sem contar' : '', ...f.d.avisos].filter(Boolean).join('; ');
// As fotos na ordem do relatório: por lado, pelo setor; por trecho, por piloto e pelo lugar na avenida. E o que a foto é na rodada.
const naOrdem = fs => [...fs].sort((a, b) => (porTrecho() ? String(a.lado || 'z').localeCompare(String(b.lado || 'z')) || (a.pose && b.pose ? a.pose.s - b.pose.s : 0) : 0) || (a.setor || 99) - (b.setor || 99) || (tempo(a) ?? 0) - (tempo(b) ?? 0) || antesPeloNumero(a, b));
const situacaoNaRodada = f => (f.descartada ? '—' : f.sobra ? 'de sobra' : ondeVale(f) || (f.extra ? 'a mais' : porTrecho() && f.pose ? 'coberta pelas vizinhas' : 'sem setor'));
// Modelo e série do drone, como estão gravados nas fotos da rodada.
function droneLido(r, L) {
  const cams = [...new Set(r.fotos.filter(f => f.lado === L.id && !f.descartada).map(f => cameraDe(f.d)).filter(Boolean))].map(k => 'DJI ' + CAMERAS[k].nome), series = L.chaves.filter(k => temSerie(k) && !deTeste(k));
  const t = [cams.join(', '), series.length ? 'série ' + series.join(', ') : ''].filter(Boolean).join(', ');
  return t ? ` (${esc(t)})` : '';
}
// O que mais importa em destaque, logo no alto: quanta gente e a que horas foi medido.
const destaque = (publico, faixa, rotulo, ini, fim, extra = '') => `<div class="r-dest"><div><span>${rotulo}</span><b>${publico}</b><small>${faixa}</small></div><div><span>Horário da medição</span><b>${hora(ini)}${fim !== null && hora(fim) !== hora(ini) ? ' às ' + hora(fim) : ''}</b><small>${dia(ini)}${extra ? ' · ' + extra : ''}</small></div></div>`;
// Relatório de uma rodada, completo (18 setores) ou parcial (com setores pendentes): os dois pilotos e os setores de cada um.
function montarRelatorioRodada(r) {
  const ver = versaoDoRelatorio(r), e = ver.e, v = ver.v;
  const agora = v ? v.quando : Date.now(), med = medicoesDa(r), t = r.calc ? r.calc.resumo.total : null;
  const anuladas = e ? fotos.filter(f => f.anulada && f.anulada.reg === e.id) : [];
  const linhaVersao = ver.provisorio
    ? `<div class="r-nota"><b>Relatório provisório.</b> ${r.aContar ? `${plural(r.aContar, 'foto ainda está sendo contada', 'fotos ainda estão sendo contadas')}` : 'Nenhum setor medido ainda'}: esta folha não vale como versão do relatório. Abra o relatório de novo quando a contagem terminar.</div>`
    : `<div class="r-sub"><b>Versão ${v.n} do relatório desta rodada.</b>${v.n > 1 ? ` <b>Relatório revisado:</b> substitui a versão ${v.n - 1}, emitida às ${horaSeg(e.versoes[v.n - 2].quando)} de ${dia(e.versoes[v.n - 2].quando)}. O que mudou está no quadro "Versões deste relatório".` : ''}</div>`;
  const quadroVersoes = !e || !e.versoes.length ? '' : `<div class="r-bloco"><h3>Versões deste relatório</h3>
    <table><tr><th>Versão</th><th>Emitida em</th><th class="n">Público</th><th class="n">${porTrecho() ? 'Setores medidos' : 'Setores com foto'}</th><th>O que mudou em relação à versão anterior</th></tr>
    ${e.versoes.map(x => `<tr><td>${x.n}${v && x.n === v.n ? ' (esta)' : ''}</td><td class="q">${dia(x.quando)}, ${horaSeg(x.quando)}</td><td class="n">${mostra(x.total)}</td><td class="n">${x.medidos} de ${N_SETORES}</td><td>${x.n === 1 ? 'primeira emissão' : (x.mudou || []).length ? x.mudou.map(esc).join('<br>') : 'sem mudança nos números'}</td></tr>`).join('')}</table></div>`;
  const quadroAnuladas = !anuladas.length ? '' : `<div class="r-bloco"><h3>Fotos anuladas no reinício da rodada</h3>
    <table><tr><th>Arquivo</th><th>Aeronave</th><th>Hora da foto</th><th class="n">Pessoas contadas</th><th>Anulada em</th><th>Selo</th></tr>
    ${anuladas.map(f => `<tr><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '—'}</td><td class="n">${typeof f.pessoas === 'number' ? int(f.pessoas) : '—'}</td><td class="q">${dia(f.anulada.quando)}, ${horaSeg(f.anulada.quando)}</td><td class="mono">${f.d.sha256 ? f.d.sha256.slice(0, 12) : '—'}</td></tr>`).join('')}</table></div>`;
  const situacaoTxt = { pendente: '<b>pendente</b>', parcial: 'medido em parte', 'foto inteira': 'medido pela foto inteira', 'sem contar': 'foto sem contar', medido: 'medido' };
  const tr = porTrecho();
  const linhaSetor = m => {
    const v = r.calc ? r.calc.resumo.setores[m.setor] : null, st = planta ? planta.setores.find(x => x.id === m.setor) : null, tem = v && v.area_medida > 0;
    return `<tr><td>${m.nome}</td><td>${st ? esc(st.trecho) : ''}</td><td class="q r-hor">${m.hora || '—'}${m.hora_fim ? ' a ' + m.hora_fim : ''}</td><td${tr ? '' : ' class="q"'}>${esc(m.arq) || '—'}</td><td class="n r-pub">${tem ? cem(v.central) : '—'}</td><td class="n">${tem ? cem(v.minimo) : '—'}</td><td class="n">${tem ? cem(v.maximo) : '—'}</td><td class="n">${tem ? dec(v.densidade, 2) : '—'}</td><td class="n">${tem ? pct(v.ocupacao) : '—'}</td><td class="n">${v ? pct(v.cobertura) : '—'}</td><td>${situacaoTxt[m.situacao]}${m.do_outro_piloto >= 0.02 ? `; ${Math.round(100 * m.do_outro_piloto)}% da área pela foto do outro piloto` : ''}${m.manual ? `; <b>contagem corrigida à mão</b> (automática: ${int(m.manual.auto)})` : ''}</td></tr>`;
  };
  const linhaTotal = (nome, meio, s, medidos, n) => `<tr><td>${nome}</td>${meio}<td class="n">${medidos} de ${n}</td><td class="n">${s ? cem(s.central) : '—'}</td><td class="n">${s ? cem(s.minimo) : '—'}</td><td class="n">${s ? cem(s.maximo) : '—'}</td><td class="n">${s ? pct(s.cobertura) : '—'}</td></tr>`;
  $('relatorio').innerHTML = cabRelatorio(`Relatório ${r.completa ? 'completo' : 'parcial'} da rodada`, agora) + destaque(t ? cem(t.central) : '—', t ? `pessoas · entre ${cem(t.minimo)} e ${cem(t.maximo)}` : 'ainda sem contagem', 'Público estimado' + (r.completa ? '' : ' (medição parcial)'), r.ini, r.fim, solo() ? 'piloto ' + esc(piloto(r.lados[0].id)) : '') + `
    <div class="r-sub"><b>${esc(r.titulo)}</b> · fotos das ${horaSeg(r.ini)} às ${horaSeg(r.fim)} · ${r.pub ? `publicada no link de resultados como rodada ${r.pub.n}, selo ${esc(vigente(r.pub).selo.slice(0, 16))}` + (vigente(r.pub) !== r.pub ? `; revisão ${vigente(r.pub).k} publicada às ${hora(vigente(r.pub).publicada_em)}` : '') : 'ainda não publicada'}</div>
    ${linhaVersao}
    ${r.completa ? '' : `<div class="r-nota"><b>Relatório parcial.</b> ${r.pendentes.length ? `${plural(r.pendentes.length, 'setor pendente', 'setores pendentes')}: ${esc(textoPendentes(r))}.` : 'Há fotos ainda sem contar.'} O total abaixo soma só o que foi medido.</div>`}
    <h3>Resumo da rodada</h3>
    <div class="r-resumo">
      <div><b>${t ? cem(t.minimo) + ' a ' + cem(t.maximo) : '—'}</b>mínimo e máximo</div>
      ${solo() ? '' : r.lados.map(L => `<div><b>${L.sub ? cem(L.sub.central) : '—'}</b>${esc(piloto(L.id))} · ${L.nome}</div>`).join('')}
      <div><b>${r.medidos} de ${N_SETORES}</b>${tr ? 'setores medidos' : 'setores com foto contada'}</div>
      <div><b>${t ? pct(t.cobertura) : '—'}</b>da área de público medida</div>
      ${r.corrigidas.length ? `<div><b>${r.corrigidas.length}</b>${tr ? (r.corrigidas.length === 1 ? 'foto com a contagem corrigida à mão' : 'fotos com a contagem corrigida à mão') : r.corrigidas.length === 1 ? 'setor com a contagem corrigida à mão' : 'setores com a contagem corrigida à mão'}</div>` : ''}
    </div>
    ${r.calc && r.calc.juntada ? `<div class="r-bloco livre"><h3>Contagem foto por foto</h3><div class="r-nota">Cada foto é contada sozinha. Quem aparece em duas fotos entra uma vez só. O total é a soma da coluna "Entram na soma".</div>${tabelaPorFoto(r).replace(/ data-abrir="\d+"/g, '').replace(/<button[^>]*>|<\/button>/g, '')}</div>` : ''}
    ${r.lados.map(L => `
    <div class="r-bloco${tr ? ' livre' : ''}"><h3>${esc(L.drones.join(', ') || L.drone)}${droneLido(r, L)} · Piloto: ${esc(piloto(L.id))} · ${nomeGrupo(L)} · ${L.medidos} de ${L.setores.length} setores</h3>
    <table><tr><th>Setor</th><th>${tr ? 'Entre as ruas' : 'Trecho'}</th><th>Hora da medição</th><th>${tr ? 'Fotos' : 'Foto'}</th><th class="n">Público</th><th class="n">Mínimo</th><th class="n">Máximo</th><th class="n">Pessoas por m²</th><th class="n">Lotação</th><th class="n">Área medida</th><th>Situação</th></tr>
    ${med.filter(m => L.setores.includes(m.setor)).map(linhaSetor).join('')}
    <tr><td colspan="4"><b>Subtotal ${L.nome} (${esc(piloto(L.id))})</b></td><td class="n"><b>${L.sub ? cem(L.sub.central) : '—'}</b></td><td class="n">${L.sub ? cem(L.sub.minimo) : '—'}</td><td class="n">${L.sub ? cem(L.sub.maximo) : '—'}</td><td></td><td></td><td class="n">${L.sub ? pct(L.sub.cobertura) : '—'}</td><td>${L.pendentes.length ? plural(L.pendentes.length, 'pendente', 'pendentes') : 'completo'}</td></tr></table></div>`).join('')}
    <div class="r-bloco"><h3>Total consolidado</h3>
    <table><tr><th>${tr ? 'Trecho' : 'Lado'}</th><th>Piloto</th><th>Aeronave</th><th class="n">Setores</th><th class="n">Público</th><th class="n">Mínimo</th><th class="n">Máximo</th><th class="n">Área medida</th></tr>
    ${r.lados.map(L => linhaTotal(nomeGrupo(L), `<td>${esc(piloto(L.id))}</td><td>${esc(L.drones.join(', ') || L.drone)}</td>`, L.sub, L.medidos, L.setores.length)).join('')}
    <tr><td colspan="3"><b>Total${solo() ? '' : ' dos dois pilotos'}</b></td><td class="n"><b>${r.medidos} de ${N_SETORES}</b></td><td class="n"><b>${t ? cem(t.central) : '—'}</b></td><td class="n">${t ? cem(t.minimo) : '—'}</td><td class="n">${t ? cem(t.maximo) : '—'}</td><td class="n">${t ? pct(t.cobertura) : '—'}</td></tr>
    ${tr ? LADOS.map(L => linhaTotal('dos quais, ' + L.nome.replace('Lado', 'lado'), `<td colspan="2">${solo() ? esc(piloto(r.lados[0].id)) : 'os dois pilotos'}</td>`, r.calc ? subtotal(r.calc.resumo, L.setores) : null, L.setores.filter(id => estadoSetor(r, id).medido).length, L.setores.length)).join('') : ''}</table></div>
    ${r.corrigidas.length ? `<div class="r-bloco"><h3>Correções manuais</h3>
    <table><tr><th>${tr ? 'Onde' : 'Setor'}</th><th>Foto</th><th class="n">Contagem automática</th><th class="n">Corrigida para</th><th>Hora da correção</th><th>Origem</th><th>Observação</th></tr>
    ${r.corrigidas.map(({ setor, foto: f }) => `<tr><td>${setor ? nomeSetor(setor) : 'na foto toda: ' + esc(ondeVale(f))}</td><td class="q">${esc(f.d.arquivo)}</td><td class="n">${int(autoDaCorrecao(f))}</td><td class="n"><b>${int(f.manual.valor)}</b></td><td class="q">${dia(f.manual.quando)}, ${horaSeg(f.manual.quando)}</td><td>${esc(f.manual.origem)}</td><td>${esc(f.manual.obs || f.manual.dito || '')}</td></tr>`).join('')}</table></div>` : ''}
    ${r.calc && r.calc.resumo.alertas.length ? `<h3>Alertas</h3><table><tr><th>Nível</th><th>O quê</th></tr>${r.calc.resumo.alertas.map(a => `<tr><td>${a.nivel === 'critico' ? 'Crítico' : 'Atenção'}</td><td>${esc(textoAlerta(a))}</td></tr>`).join('')}</table>` : ''}
    <h3>Fotos da rodada</h3>
    <table><tr><th>${tr ? 'Setores' : 'Setor'}</th><th>Piloto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th class="n">${tr ? 'Pessoas na foto' : 'Pessoas contadas'}</th>${tr ? '<th class="n">Entrou na conta</th>' : ''}<th>Observações</th><th>Selo</th></tr>${naOrdem(r.fotos).map(f => {
      const u = r.calc && r.calc.porFoto.get(f.id);
      return `<tr><td${tr ? '' : ' class="q"'}>${situacaoNaRodada(f)}</td><td class="q">${f.lado ? esc(piloto(f.lado)) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? horaSeg(horaFoto(f)) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td class="n">${f.situacao === 'contada' ? int(oficial(f)) + (manualVale(f) ? ' (manual)' : '') : '—'}</td>${tr ? `<td class="n">${u && u.partes ? int(u.cabecas) : '—'}</td>` : ''}<td>${esc(obsDaFoto(f))}</td><td class="mono">${f.d.sha256 ? f.d.sha256.slice(0, 12) : '—'}</td></tr>`;
    }).join('')}</table>
    ${quadroAnuladas}
    ${quadroVersoes}
    ${notaMetodo()}
    <div class="r-assina">${gruposDa(r).map(g => `<div>${esc(piloto(g.id))}<br>Piloto · ${g.drone} · ${g.nome.replace('Lado', 'lado').replace('Trecho', 'trecho')}</div>`).join('')}<div>Analista de processamento</div></div>`;
  if (ver.nova) guardaRel(`${e.id}|${v.n}`, $('relatorio').innerHTML);
  return ver;
}

function montarRelatorio() {
  organizar();
  const agora = Date.now();
  const tempos = fotos.map(f => f.d.quando).filter(t => t !== null).sort((a, b) => a - b);
  const contadas = fotos.filter(f => f.situacao === 'contada' && !f.descartada);
  const usadas = new Map();
  for (const f of fotos) if (!f.descartada) { const n = nomeDrone(chaveDrone(f)); usadas.set(n, (usadas.get(n) || 0) + 1); }
  const selo = f => f.d.sha256 ? f.d.sha256.slice(0, 12) : '—';
  const comHora = rodadas.filter(r => r.ini !== null), ultima = comHora.filter(r => r.calc).sort((a, b) => a.fim - b.fim).at(-1) || null;
  $('relatorio').innerHTML = cabRelatorio('Relatório geral da operação', agora) + (ultima ? destaque(cem(ultima.calc.resumo.total.central), `pessoas · entre ${cem(ultima.calc.resumo.total.minimo)} e ${cem(ultima.calc.resumo.total.maximo)}`, 'Público na última medição' + (ultima.completa ? '' : ' (parcial)'), ultima.ini, ultima.fim, solo() ? 'piloto ' + esc(piloto(ultima.lados[0].id)) : '') : '') + notaMetodo() + `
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
    <table><tr><th>Aeronave</th><th>Piloto</th><th>Responsabilidade</th><th class="n">Setores</th><th>Quais</th></tr>${grupos().map(L => `<tr><td>${L.drone}</td><td>${esc(piloto(L.id))}</td><td>${nomeGrupo(L)}</td><td class="n">${L.setores.length}</td><td>${faixaSetores(L.setores)}</td></tr>`).join('')}</table>
    <h3>Equipe técnica</h3>
    <table><tr><th>Função</th><th>Nome</th><th>Registro ou observação</th></tr>${cfg.equipe.map(p => `<tr><td>${esc(p.funcao)}</td><td>${esc(p.nome) || 'a cadastrar'}</td><td>${esc(p.obs)}</td></tr>`).join('')}</table>
    <h3>Aeronaves</h3>
    <table><tr><th>Aeronave</th><th>Modelo</th><th>Número de série</th><th>Função</th><th class="n">Fotos usadas</th></tr>${cfg.aeronaves.map(a => `<tr><td>${esc(a.apelido)}</td><td>${esc(a.modelo)}</td><td class="mono">${esc(a.serie) || 'a cadastrar'}</td><td>${esc(a.funcao)}</td><td class="n">${int(usadas.get(a.apelido) || 0)}</td></tr>`).join('')}
    ${[...usadas].filter(([n]) => !cfg.aeronaves.some(a => a.apelido === n)).map(([n, q]) => `<tr><td colspan="4">${esc(n)} (fora do cadastro)</td><td class="n">${int(q)}</td></tr>`).join('')}</table>
    <h3>Público por rodada</h3>
    ${comHora.length ? `<table><tr><th>Rodada</th><th class="n">Público${solo() ? '' : ' (soma dos dois pilotos)'}</th><th class="n">Mínimo</th><th class="n">Máximo</th>${solo() ? '' : grupos().map(L => `<th class="n">${esc(piloto(L.id))} · ${L.curto}</th>`).join('')}<th class="n">${porTrecho() ? 'Setores medidos' : 'Setores com foto'}</th><th>Pendentes</th><th class="n">Área medida</th><th>Publicação</th></tr>${comHora.map(r => {
      const t = r.calc ? r.calc.resumo.total : null;
      return `<tr><td class="r-hor">${esc(r.titulo)}</td><td class="n r-pub">${t ? cem(t.central) : '—'}</td><td class="n">${t ? cem(t.minimo) : '—'}</td><td class="n">${t ? cem(t.maximo) : '—'}</td>${solo() ? '' : r.lados.map(L => `<td class="n">${L.sub ? cem(L.sub.central) : '—'}<br><span class="nota">${L.medidos} de ${L.setores.length}</span></td>`).join('')}<td class="n">${r.medidos} de ${N_SETORES}</td><td>${r.pendentes.length ? esc(r.pendentes.map(id => nomePendente(r, id)).join(', ')) : 'nenhum'}</td><td class="n">${t ? pct(t.cobertura) : '—'}</td><td>${r.pub ? `rodada ${r.pub.n}${vigente(r.pub) !== r.pub ? `, revisão ${vigente(r.pub).k}` : ''}, selo ${esc(vigente(r.pub).selo.slice(0, 12))}` : t ? 'não publicada' : 'sem setor medido'}</td></tr>`;
    }).join('')}</table>` : '<p>Nenhuma rodada com horário.</p>'}
    ${registro.rodadas.some(e => e.versoes.length || e.eventos.length) ? `<h3>Versões dos relatórios das rodadas, trocas de foto e reinícios</h3>
    <table><tr><th>Rodada</th><th>Quando</th><th>O que foi</th><th class="n">Público</th><th>Detalhe</th></tr>${registro.rodadas.flatMap(e => {
      const rr = rodadas.find(r => r.reg === e), nome = rr ? rr.titulo : (e.refazer && e.refazer.titulo) || 'Rodada das ' + hora(e.t0);
      return [...e.versoes.map(x => ({ q: x.quando, o: `relatório versão ${x.n}` + (x.n > 1 ? ' (revisado)' : ''), p: mostra(x.total), d: x.n === 1 ? 'primeira emissão' : (x.mudou || []).join('; ') || 'sem mudança nos números' })),
        ...e.eventos.map(ev => ({ q: ev.quando, o: { troca: 'foto trocada', reinicio: 'rodada reiniciada', refeita: 'rodada refeita', desfeito: 'reinício desfeito', reaberta: 'rodada reaberta', revisao: 'revisão publicada' }[ev.tipo] || ev.tipo, p: '', d: ev.texto }))]
        .sort((a, b) => a.q - b.q).map(x => `<tr><td class="q">${esc(nome)}</td><td class="q">${dia(x.q)}, ${horaSeg(x.q)}</td><td>${esc(x.o)}</td><td class="n">${x.p}</td><td>${esc(x.d)}</td></tr>`);
    }).join('')}</table>` : ''}
    ${fotos.some(f => (f.correcoes || []).length) ? `<h3>Correções das fotos (registro completo)</h3>
    <table><tr><th>Quando</th><th>Rodada</th><th>Foto</th><th>Setor</th><th>O que foi feito</th><th class="n">Automática na hora</th><th>Origem</th><th>Vale agora?</th></tr>${fotos.flatMap(f => (f.correcoes || []).map(c => [c, f])).sort((a, b) => a[0].quando - b[0].quando).map(([c, f]) => { const r = rodadaDe(f), daConta = c.acao === 'corrigida' || c.acao === 'restaurada', ultima = daConta && f.correcoes.filter(x => x.acao === 'corrigida' || x.acao === 'restaurada').at(-1) === c; return `<tr><td class="q">${dia(c.quando)}, ${horaSeg(c.quando)}</td><td class="q">${r && r.ini !== null ? hora(r.ini) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${c.setor ? nomeSetor(c.setor) : c.regiao === 'publico' ? 'área de público da foto' : c.regiao ? 'foto inteira' : '—'}</td><td>${feitoNaFoto(c)}</td><td class="n">${typeof c.auto === 'number' ? int(c.auto) : '—'}</td><td>${esc(c.origem || '')}${c.obs ? ' · ' + esc(c.obs) : ''}</td><td>${ultima && c.acao === 'corrigida' ? (manualVale(f) ? 'sim' : 'não (a foto mudou de lugar ou foi descartada)') : ultima ? 'vale a automática' : daConta ? 'substituída' : '—'}</td></tr>`; }).join('')}</table>` : ''}
    <h3>Cartões baixados</h3>
    ${lotes.length ? tabelaCartoes('') : '<p>Nenhum cartão baixado.</p>'}
    <h3>Fotos</h3><p class="r-sub">As imagens, com o setor de cada uma, estão no fim deste relatório.</p>
    ${fotos.length ? `<table><tr><th>Rodada</th><th>${porTrecho() ? 'Setores' : 'Setor'}</th><th>Piloto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th class="n">Pessoas contadas</th><th>Observações</th><th>Selo</th></tr>${rodadas.map(r => naOrdem(r.fotos).map(f =>
      `<tr><td>${r.ini === null ? 'sem horário' : hora(r.ini)}</td><td${porTrecho() ? '' : ' class="q"'}>${situacaoNaRodada(f)}</td><td class="q">${f.lado ? esc(piloto(f.lado)) : '—'}</td><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? hora(horaFoto(f)) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td class="n">${f.situacao === 'contada' ? int(oficial(f)) + (manualVale(f) ? ' (manual)' : '') : '—'}</td><td>${esc(obsDaFoto(f))}</td><td class="mono">${selo(f)}</td></tr>`).join('')).join('')}</table>` : '<p>Nenhuma foto importada.</p>'}
    ${fotos.some(f => f.anulada) ? `<h3>Fotos anuladas (rodadas reiniciadas)</h3>
    <table><tr><th>Arquivo</th><th>Aeronave</th><th>Hora da foto</th><th class="n">Pessoas contadas</th><th>Anulada em</th><th>Selo</th></tr>${fotos.filter(f => f.anulada).map(f => `<tr><td class="q">${esc(f.d.arquivo)}</td><td class="q">${esc(nomeDrone(chaveDrone(f)))}</td><td class="q">${horaFoto(f) !== null ? dia(horaFoto(f)) + ', ' + hora(horaFoto(f)) : '—'}</td><td class="n">${typeof f.pessoas === 'number' ? int(f.pessoas) : '—'}</td><td class="q">${dia(f.anulada.quando)}, ${horaSeg(f.anulada.quando)}</td><td class="mono">${selo(f)}</td></tr>`).join('')}</table>` : ''}
    <div class="r-assina"><div>Coordenador geral da operação</div>${grupos().map(g => `<div>${esc(piloto(g.id))}<br>Piloto · ${g.drone}</div>`).join('')}</div>`;
}
// ---------- as fotos no relatório da rodada
// Cada foto que vale na rodada, com o contorno e o nome dos setores por cima e, embaixo, o que ela mediu de cada setor. Sai junto no PDF.
let vezAnexo = 0, anexo = null, urlsAnexo = [];
function limparAnexo() { $('btRelImprimir').textContent = 'Exportar em PDF ou imprimir'; vezAnexo++; anexo = null; for (const u of urlsAnexo) URL.revokeObjectURL(u); urlsAnexo = []; }
// O que a foto mediu de cada setor: pessoas que entraram na conta e parte da área do setor. As pessoas somam o "Entrou na conta" da foto.
function setoresNaConta(r, f) {
  if (!r.calc) return [];
  const area = new Map(), por = new Map();
  r.calc.medidas.forEach((m, i) => {
    area.set(m.setor, (area.get(m.setor) || 0) + m.area);
    if (!m.medido || !r.calc.dono[i] || r.calc.dono[i].id !== f.id) return;
    const x = por.get(m.setor) || { pessoas: 0, area: 0 }; x.pessoas += m.cabecas; x.area += m.area; por.set(m.setor, x);
  });
  let soma = 0, dado = 0;
  return [...por].sort((a, b) => a[0] - b[0]).map(([id, x]) => { soma += x.pessoas; const n = Math.round(soma) - dado; dado += n; return { id, pessoas: n, parte: x.area / area.get(id) }; });
}
function desenharSetoresNaFoto(ctx, f, contam) {
  const k = ctx.canvas.width / f.d.largura, larg = ctx.canvas.width, alt = ctx.canvas.height, tr = tracosNaFoto(planta, f.pose);
  const quadras = tr.quadras.sort((a, b) => contam.has(a.id) - contam.has(b.id));          // os que valem nesta foto por cima
  ctx.lineJoin = 'round'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const q of quadras) {
    const vale = contam.has(q.id);
    ctx.beginPath(); q.pontos.forEach(([u, v], i) => (i ? ctx.lineTo(u * k, v * k) : ctx.moveTo(u * k, v * k))); ctx.closePath();
    if (vale) { ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = larg / 200; ctx.stroke(); }
    ctx.strokeStyle = vale ? (q.lado === 'MASP' ? '#4fd1ff' : '#ff8fc7') : 'rgba(255,255,255,.55)'; ctx.lineWidth = vale ? larg / 380 : larg / 800; ctx.stroke();
  }
  for (const q of quadras) {
    // o nome no meio do pedaço do setor que aparece na foto
    const dentro = q.pontos.map(([u, v]) => [Math.max(0, Math.min(larg, u * k)), Math.max(0, Math.min(alt, v * k))]), xs = dentro.map(p => p[0]), ys = dentro.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), vale = contam.has(q.id);
    if (x1 - x0 < larg * 0.05 || y1 - y0 < alt * 0.03) continue;
    const nome = nomeSetor(q.id); let corpo = larg / (vale ? 42 : 64);
    ctx.font = `700 ${corpo}px system-ui, sans-serif`;
    const w = ctx.measureText(nome).width, x = Math.max(w / 2 + 6, Math.min(larg - w / 2 - 6, (x0 + x1) / 2)), y = Math.max(corpo, Math.min(alt - corpo, (y0 + y1) / 2));
    if (!vale && x1 - x0 < w) continue;
    ctx.lineWidth = corpo / 4; ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.strokeText(nome, x, y); ctx.fillStyle = vale ? '#fff' : 'rgba(255,255,255,.75)'; ctx.fillText(nome, x, y);
  }
}
async function fotoDoRelatorio(f, contam, larga = FOTO_REL) {
  const guardada = await pegaFotoRel(f), fonte = guardada || f.arq;
  if (!fonte) return null;
  const b = guardada ? await createImageBitmap(guardada) : await abrirReduzida(f.arq, Math.min(FOTO_REL, f.d.largura || FOTO_REL));
  const e = Math.min(1, larga / b.width), c = document.createElement('canvas'); c.width = Math.round(b.width * e); c.height = Math.round(b.height * e);
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(b, 0, 0, c.width, c.height); b.close && b.close();
  if (f.pose && planta) desenharSetoresNaFoto(ctx, f, contam);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', larga < FOTO_REL ? 0.75 : 0.82));
}
// rs: a rodada do relatório, ou todas elas no relatório geral (cada uma com o seu título; com muitas fotos elas saem um pouco menores, para o PDF caber).
function anexarFotos(rs) {
  limparAnexo();
  const vez = vezAnexo, geral = !(rs.length === 1 && rodadaAberta() === rs[0]), valem = r => naOrdem(r.fotos).filter(f => !f.descartada && !f.sobra);
  const n = rs.reduce((q, r) => q + valem(r).length, 0), fora = rs.reduce((q, r) => q + r.fotos.length, 0) - n, larga = n > 48 ? 1100 : FOTO_REL;
  if (!n) return;
  const trecho = id => { const st = planta && planta.setores.find(x => x.id === id); return st ? st.trecho : ''; };
  let feito = 0;
  const itens = [], daRodada = r => valem(r).map((f, k) => {
    const i = feito++;
    const conta = setoresNaConta(r, f), nomes = conta.length ? conta.map(x => nomeSetor(x.id)).join(', ') : situacaoNaRodada(f);
    const dados = [f.lado ? 'Piloto: ' + piloto(f.lado) : '', nomeDrone(chaveDrone(f)), horaFoto(f) !== null ? dia(horaFoto(f)) + ', ' + horaSeg(horaFoto(f)) : 'sem horário', f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m de altura' : '', f.d.arquivo].filter(Boolean);
    const quadro = conta.length ? `<table><tr><th>Setor</th><th>Entre as ruas</th><th class="n">Pessoas nesta foto</th><th class="n">Parte do setor</th></tr>${conta.map(x => `<tr><td>${nomeSetor(x.id)}</td><td>${esc(trecho(x.id))}</td><td class="n">${int(x.pessoas)}</td><td class="n">${pct(x.parte)}</td></tr>`).join('')}</table>`
      : `<p>${!f.pose ? 'Esta foto não entrou na conta' + (f.semLugar ? `: ${esc(f.semLugar)}` : '') + '.' : f.situacao === 'contada' ? 'Esta foto não entrou na conta: o que ela vê foi medido pelas fotos vizinhas.' : 'Foto ainda sem contar.'}</p>`;
    itens.push({ f, contam: new Set(conta.map(x => x.id)) });
    return `<figure data-rf="${i}"><div class="r-img"><span>Carregando a foto…</span></div><figcaption><b>Foto ${k + 1} · ${esc(nomes)}</b><br>${esc(dados.join(' · '))}${manualVale(f) ? ' · contagem corrigida à mão' : ''}</figcaption>${quadro}</figure>`;
  }).join('');
  const blocos = rs.map(r => (valem(r).length ? `${geral ? `<h3 class="r-rod">${esc(r.titulo)}</h3>` : ''}<div class="r-grade">${daRodada(r)}</div>` : '')).join('');
  const cx = document.createElement('section'); cx.className = 'r-fotos'; cx.id = 'relFotos';
  cx.innerHTML = `<h3>${geral ? 'Fotos de todas as rodadas' : 'Fotos da rodada'}, setor por setor</h3><p class="r-sub">O contorno azul é do lado MASP e o rosa, do lado Alameda Santos. Contorno colorido: setor em que a foto entrou na conta. Contorno branco: setor vizinho, medido por outra foto. As pessoas são as vistas na foto; o público do setor, na tabela do começo, pode ser um pouco maior, porque completa o pedaço que nenhuma foto alcançou.${fora ? ` ${plural(fora, 'foto descartada ou de sobra não aparece', 'fotos descartadas ou de sobra não aparecem')} aqui.` : ''}</p>${blocos}`;
  $('relatorio').appendChild(cx);
  const eu = anexo = { feitas: 0, total: itens.length, faltam: 0, pronto: null };
  eu.pronto = (async () => {
    for (const [i, x] of itens.entries()) {
      let blob = null; try { blob = await fotoDoRelatorio(x.f, x.contam, larga); } catch { /* foto que não abre: fica o aviso */ }
      if (vez !== vezAnexo) return false;
      const lugar = cx.querySelector(`[data-rf="${i}"] .r-img`);
      if (blob) {
        const img = new Image(); img.alt = `Foto ${x.f.d.arquivo}`; img.src = URL.createObjectURL(blob); urlsAnexo.push(img.src);
        try { await img.decode(); } catch { /* o navegador mostra quando der */ }
        if (vez !== vezAnexo) return false;
        lugar.replaceChildren(img);
      } else { eu.faltam++; lugar.innerHTML = '<span>A imagem desta foto não está mais neste computador. Importe o cartão de novo para ela aparecer aqui.</span>'; }
      eu.feitas++; textoAnexo();
    }
    return true;
  })();
  textoAnexo();
}
function textoAnexo() {
  $('relFotosTxt').textContent = !anexo ? '' : anexo.feitas < anexo.total ? `Preparando as fotos: ${anexo.feitas} de ${anexo.total}.` : `${plural(anexo.total - anexo.faltam, 'foto anexada', 'fotos anexadas')}${anexo.faltam ? `; ${plural(anexo.faltam, 'não está mais', 'não estão mais')} neste computador` : ''}.`;
}
// Abre a janela do navegador que salva em PDF, já com o nome do arquivo. Só abre com todas as fotos prontas.
const nomeDoPdf = () => { const r = rodadaAberta(), t = r ? `${r.titulo}${relVersaoVista ? ` versao ${relVersaoVista.n}` : ''}` : 'Geral da operacao ' + dia(Date.now()); return ('Relatorio ' + t).replace(/ · /g, ' ').replace(/\//g, '-').replace(/[\\:*?"<>|]/g, ''); };
async function exportarPdf() {
  const bt = $('btRelImprimir'), a = anexo;
  if (a && $('relComFotos').checked && a.feitas < a.total) { bt.disabled = true; try { if (!(await a.pronto)) return; } finally { bt.disabled = false; } }
  const comFotos = a && $('relComFotos').checked;
  if (comFotos && a.faltam && !a.avisou) {          // não abre a janela com foto faltando sem a pessoa saber
    a.avisou = true; bt.textContent = `Exportar mesmo faltando ${plural(a.faltam, 'foto', 'fotos')}`;
    $('relMsg').textContent = `Atenção: ${plural(a.faltam, 'foto não está mais', 'fotos não estão mais')} neste computador e ${a.faltam === 1 ? 'sai' : 'saem'} em branco no PDF. Para ${a.faltam === 1 ? 'ela aparecer' : 'elas aparecerem'}, importe o cartão de novo. Se quiser assim mesmo, toque de novo em Exportar.`; return;
  }
  document.title = nomeDoPdf();
  try { print(); } finally { setTimeout(() => { document.title = TITULO; }, 1500); }
}
// Abre o relatório geral (true), o de uma rodada (a própria rodada) ou volta para a lista (false).
function abrirRelatorio(qual) {
  let ver = null; relVersaoVista = null; limparAnexo();
  if (qual === true) { relIni = null; montarRelatorio(); } else if (qual) { relIni = qual.chave; ver = montarRelatorioRodada(qual); } else relIni = null;
  $('relLista').hidden = Boolean(qual); $('relVisao').hidden = !qual;
  if (ver) anexarFotos([qual]); else if (qual === true) anexarFotos(rodadas);
  $('relFotosCx').hidden = !anexo; textoAnexo();
  barraDoRelatorio(qual && qual !== true ? qual : null, ver);
  if (ver && ver.nova) { desenhar(); }           // a rodada passou a ter relatório emitido: a primeira tela mostra a versão
  if (qual) scrollTo({ top: 0 });
}
const rodadaAberta = () => (relIni === null ? null : rodadas.find(r => r.chave === relIni) || null);
// A barra do relatório de uma rodada: reabrir, trocar a foto de um setor, reiniciar, e as versões já emitidas.
function barraDoRelatorio(r, ver) {
  $('relRodadaAcoes').hidden = !r; $('btRelAtual').hidden = true; $('relTrocaCx').hidden = true; $('btRelTroca').setAttribute('aria-expanded', 'false');
  const e = r ? r.reg : null, v = ver ? ver.v : null;
  $('relMsg').textContent = !r ? '' : ver && ver.provisorio ? 'Relatório provisório: ainda há foto sendo contada, ou nenhum setor medido.' : ver && ver.nova && v.n > 1 ? `Relatório revisado gerado: versão ${v.n}. A versão ${v.n - 1} continua guardada.` : ver && ver.nova ? 'Relatório emitido: versão 1.' : v ? `Versão ${v.n}, emitida às ${horaSeg(v.quando)}. Nada mudou desde então.` : '';
  const cx = $('relVersoes'); cx.hidden = !(e && e.versoes.length > 1);
  if (!cx.hidden) cx.innerHTML = '<b>Versões emitidas deste relatório</b><div class="linha">' + e.versoes.map(x => `<button type="button" class="bt${v && x.n === v.n ? ' forte' : ''}" data-versao="${e.id}|${x.n}">Versão ${x.n} · ${hora(x.quando)} · ${mostra(x.total)} pessoas${x.n === e.versoes.length ? ' (atual)' : ''}</button>`).join('') + '</div>';
}
// Abre uma versão já emitida exatamente como saiu (o texto fica guardado neste aparelho).
async function abrirVersao(id, n) {
  const e = registro.rodadas.find(x => x.id === id), x = e && e.versoes.find(y => y.n === n);
  if (!x) return;
  if (n === e.versoes.length) { const r = rodadaAberta(); if (r) abrirRelatorio(r); return; }
  const html = await pegaRel(`${id}|${n}`), ult = e.versoes.at(-1);
  if (!html) { $('relMsg').textContent = `O texto da versão ${n} não está guardado neste aparelho. Os números dela estão no quadro "Versões deste relatório".`; return; }
  relVersaoVista = { id, n }; limparAnexo(); $('relFotosCx').hidden = true;
  $('relatorio').innerHTML = `<div class="r-nota"><b>Versão ${n}, substituída.</b> Vale a versão ${ult.n}, emitida em ${dia(ult.quando)} às ${horaSeg(ult.quando)}. Esta folha fica só como histórico; as fotos saem na versão atual.</div>` + html;
  $('relRodadaAcoes').hidden = true; $('btRelAtual').hidden = false; $('relTrocaCx').hidden = true;
  $('relMsg').textContent = `Mostrando a versão ${n}, de ${dia(x.quando)} às ${horaSeg(x.quando)}. Ela foi substituída pela versão ${ult.n}.`;
  for (const b of $('relVersoes').querySelectorAll('[data-versao]')) b.classList.toggle('forte', b.dataset.versao === `${id}|${n}`);
  scrollTo({ top: 0 });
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
const comPiloto = entrada => () => { if (solo() && cfg.piloto_atual === null) faltaPiloto(); else $(entrada).click(); };
$('btImportar').onclick = comPiloto('entArquivos');
$('btPasta').onclick = comPiloto('entPasta');
$('entArquivos').onchange = e => { importar(e.target.files, 'arquivos'); e.target.value = ''; };
$('entPasta').onchange = e => { importar(e.target.files, 'pasta'); e.target.value = ''; };
$('entFalta').onchange = async e => {
  const alvo = faltaAlvo, arqs = [...e.target.files], doRelatorio = !$('relVisao').hidden && !$('aba-relatorios').hidden; faltaAlvo = null; e.target.value = '';
  if (!alvo || !arqs.length) return;
  await importar(arqs, 'ponto', alvo);
  if (doRelatorio) { reaberta = alvo.quando; irPara('operacao'); desenhar(); }
};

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
  if (pub) {
    const r = rodadas[+pub.dataset.publicar], c = r && conferencia(r);
    if (c && c.grave && !armadoPara(r)) {
      const vez = publicarArmado = { chave: r.chave, quando: Date.now() }; desenhar();
      setTimeout(() => { if (publicarArmado === vez) { publicarArmado = null; desenhar(); } }, 8000);
      return;
    }
    publicarArmado = null; publicarRodada(r); return;
  }
  const pdf = e.target.closest('[data-pdf]');
  if (pdf) { const r = rodadas[+pdf.dataset.pdf]; irPara('relatorios'); abrirRelatorio(r); exportarPdf(); return; }
  const rel = e.target.closest('[data-relatorio]');
  if (rel) { const r = rodadas[+rel.dataset.relatorio]; irPara('relatorios'); abrirRelatorio(r); return; }
  const rei = e.target.closest('[data-reiniciar]');
  if (rei) {                                     // dois toques: o primeiro arma, o segundo (em até 8 segundos) reinicia
    const r = rodadas[+rei.dataset.reiniciar];
    if (!r) return;
    if (reinicioArmado && reinicioArmado.ini === r.chave && Date.now() - reinicioArmado.quando < 8000) {
      reinicioArmado = null; reaberta = null;
      const txt = reiniciarRodada(r);
      $('pubAviso').hidden = false; $('pubAviso').className = 'aviso'; $('pubAviso').textContent = txt;
    } else {
      const vez = reinicioArmado = { ini: r.chave, quando: Date.now() }; desenhar();
      setTimeout(() => { if (reinicioArmado === vez) { reinicioArmado = null; desenhar(); } }, 8000);
    }
    return;
  }
  const desf = e.target.closest('[data-desfazer]');
  if (desf) { desfazerReinicio(+desf.dataset.desfazer); $('pubAviso').hidden = true; return; }
  const rev = e.target.closest('[data-revisar]');
  if (rev) { publicarRevisao(rodadas[+rev.dataset.revisar]); return; }
  const ver = e.target.closest('[data-versao]');
  if (ver) { const [id, n] = ver.dataset.versao.split('|'); abrirVersao(+id, +n); return; }
  const cad = e.target.closest('[data-cadastrar]');
  if (cad) {
    const [serie, apelidoAlvo] = cad.dataset.cadastrar.split('|');
    const a = cfg.aeronaves.find(a => a.apelido === apelidoAlvo && !a.serie.trim());
    if (a) { a.serie = serie; const m4 = modeloDasFotos(a); if (m4) a.modelo = m4; desenharCadastro(); mudouCadastro(); }
    return;
  }
  const mod = e.target.closest('[data-modelo]');
  if (mod) {                                     // o modelo do cadastro não é o que as fotos mostram: corrigir com um toque
    const a = cfg.aeronaves.find(a => a.apelido === mod.dataset.modelo), m4 = a && modeloDasFotos(a);
    if (m4) { a.modelo = m4; desenharCadastro(); mudouCadastro(); }
    return;
  }
  const falta = e.target.closest('[data-setor]');
  if (falta) {                                   // setor pendente: escolher a foto dele à mão
    const [ri, id] = falta.dataset.setor.split('|');
    faltaAlvo = { quando: rodadas[+ri].ini, setor: +id, pil: rodadas[+ri].pil };
    $('entFalta').click();
    return;
  }
  const abrir = e.target.closest('[data-abrir]');
  if (abrir) {
    const antes = selecionada, doQuadro = Boolean(abrir.closest('#rodadas'));          // visto antes de redesenhar: depois o botão tocado já saiu da página
    selecionada = fotos.find(f => f.id === +abrir.dataset.abrir) || null;
    if (antes !== selecionada) { corrAberta = false; $('detObs').blur(); marcando = false; if (ditado) ditado.stop(); }
    if (antes && antes !== selecionada && !semBanco) antes.red = null;       // o mapa da foto anterior sai da memória; continua no banco
    if (selecionada && selecionada.situacao === 'espera') { selecionada.situacao = 'fila'; processarFila(); }
    desenhar(); desenharDetalhe();
    if (doQuadro || matchMedia('(max-width: 979px)').matches) $('tDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
$('btCalor').onclick = () => { calor = !calor; $('btCalor').setAttribute('aria-pressed', calor); $('btCalor').setAttribute('aria-pressed', calor); desenharDetalhe(); };
$('btPontos').onclick = () => { marcas = !marcas; $('btPontos').setAttribute('aria-pressed', marcas); $('btPontos').setAttribute('aria-pressed', marcas); desenharDetalhe(); };
$('btCorrigir').onclick = () => {
  const f = selecionada;
  if (!f) return;
  corrAberta = true; $('corrErro').textContent = '';
  $('corrRegiao').innerHTML = '<option value="">Na foto toda (os dois lados da avenida)</option>' + setoresNaFoto(f).map(id => `<option value="${id}">Só no setor ${nomeSetor(id)}</option>`).join('');
  $('corrRegiao').value = manualVale(f) && pelaPlanta(f) && f.manual.setor ? String(f.manual.setor) : '';
  $('corrValor').value = manualVale(f) ? f.manual.valor : '';
  $('corrObs').value = manualVale(f) ? f.manual.obs || '' : '';
  $('corrOrigem').selectedIndex = 0;
  if (manualVale(f) && [...$('corrOrigem').options].some(o => o.value === f.manual.origem)) $('corrOrigem').value = f.manual.origem;
  desenharCorrecao(); $('corrValor').focus();
};
$('corrRegiao').onchange = desenharCorrecao;
$('btCorrigirTopo').onclick = () => { $('btCorrigir').onclick(); $('detCorr').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
$('btTrocar').onclick = () => { if (selecionada) pedirTroca(selecionada); };
$('btContarSobra').onclick = () => { if (!selecionada || !selecionada.sobra) return; selecionada.pedida = true; organizar(); desenhar(); desenharDetalhe(); processarFila(); };
$('entTroca').onchange = async e => {
  const alvo = trocaAlvo, arqs = [...e.target.files]; trocaAlvo = null; e.target.value = '';
  if (!alvo || !arqs.length) return;
  const doRelatorio = !$('relVisao').hidden && !$('aba-relatorios').hidden;
  await importar(arqs.slice(0, 1), 'troca', alvo);
  reaberta = tempo(alvo.troca) !== null ? (rodadaDe(selecionada) || {}).ini ?? null : null;
  if (doRelatorio) { irPara('operacao'); desenhar(); desenharDetalhe(); $('tDet').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else desenhar();
};
$('btCorrCancelar').onclick = () => { corrAberta = false; desenharCorrecao(); };
$('corrForm').onsubmit = e => { e.preventDefault(); salvarCorrecao(); };
$('btRestaurar').onclick = restaurarAutomatica;
$('btRecorte').onclick = baixarRecorte;
$('btSegunda').onclick = () => { if (selecionada) pedirSegunda(selecionada); };
$('btTodas').onclick = pedirTodas;
$('todasTab').onclick = e => {
  const a = e.target.closest('[data-tod]'), u = e.target.closest('[data-todusar]'), id = a ? a.dataset.tod : u ? u.dataset.todusar : null, f = id && fotos.find(x => x.id === +id);
  if (!f) return;
  if (selecionada !== f) { const b = document.querySelector(`#lista [data-abrir="${f.id}"]`); if (b) b.click(); if (selecionada !== f) return; }
  if (u) usarSegunda(f); else { if (!segundas.has(f.id) || segundas.get(f.id).fase === 'limite') { if (!segundas.has(f.id) && podeSegunda(f)) pedirSegunda(f); } $('segCx').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  desenharTodas();
};
$('segForm').onsubmit = e => { e.preventDefault(); if (selecionada) numeroDoSite(selecionada); };
$('btRecontar').onclick = () => recontarFoto(selecionada, false);
$('btAuto').onclick = () => recontarFoto(selecionada, true);
$('selPiloto').onchange = e => { if (selecionada) trocarPiloto(selecionada, e.target.value); };
$('btObs').onclick = () => { const f = selecionada; if (f) emFila(() => salvarObs(f, selecionada === f ? $('detObs').value : rascunhos.get(f.id) || '')); };          // trocou de foto enquanto esperava a vez: vale o texto da foto certa
$('lista').addEventListener('change', e => { const m = e.target.closest('[data-marca]'); if (!m) return; if (m.checked) marcadas.add(+m.dataset.marca); else marcadas.delete(+m.dataset.marca); $('loteTxt').textContent = ''; desenharLote(); });
$('loteTudo').onchange = e => { marcadas.clear(); if (e.target.checked) for (const f of fotos) if (doAtual(f) && !f.anulada && !f.descartada) marcadas.add(f.id); $('loteTxt').textContent = ''; for (const m of document.querySelectorAll('[data-marca]')) m.checked = marcadas.has(+m.dataset.marca); desenharLote(); };
$('loteAuto').onclick = corrigirLote; $('loteSalvar').onclick = () => emFila(() => anotarLote());
$('loteObs').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('loteSalvar').onclick(); } };
const revisoesProntas = () => rodadas.filter(r => r.ini !== null && r.calc && r.pub && !r.aContar && !r.fotos.some(f => f.recontando) && mudouDepoisDePublicar(r)).sort((a, b) => a.ini - b.ini);
async function publicarRevisoes(bt) {
  bt.disabled = true; let n = 0, res = null;
  for (let v = 0; v < 40; v++) {
    const r = revisoesProntas()[0]; if (!r) break;
    res = await publicarRevisao(r); if (!res || !res.ok) break;
    n++; organizar();
  }
  organizar(); desenhar();
  $('pubAviso').hidden = false; $('pubAviso').className = 'aviso ' + (res && !res.ok ? 'confere grave' : 'bom');
  $('pubAviso').textContent = `${plural(n, 'rodada refeita publicada', 'rodadas refeitas publicadas')} no link de resultados.` + (res && !res.ok ? ' Parou aqui: ' + res.texto : ' As publicações anteriores continuam guardadas.');
}
// Pedido do operador em 31/12, 21h02: refazer todas as rodadas com a contagem nova e já mandar para o link. Cada rodada já publicada vai uma vez só, como
// revisão, assim que todas as fotos dela estiverem refeitas, da mais nova para a mais antiga. Depois disso, mudança nova volta a depender do botão.
const refeitasNoLink = new Set((v => Array.isArray(v) ? v : [])(ler('central-refeitas-6')));
let mandandoRefeitas = false;
async function publicarRefeitas() {
  if (mandandoRefeitas || publicando || lendo || CELULAR || !ligada || MOTOR_V !== 6 || cfg.tipo !== 'oficial') return;
  mandandoRefeitas = true;
  try {
    for (let v = 0; v < 40; v++) {
      const r = revisoesProntas().filter(x => !refeitasNoLink.has(x.pub.n) && x.fotos.every(f => f.situacao !== 'contada' || f.descartada || f.motorV === MOTOR_V) && !x.fotos.some(droneTrocado) && !(conferencia(x) || {}).grave).at(-1);
      if (!r) break;
      const n = r.pub.n, res = await publicarRevisao(r);
      if (!res || !res.ok) break;
      refeitasNoLink.add(n); gravar('central-refeitas-6', [...refeitasNoLink]); organizar(); desenhar();
    }
  } finally { mandandoRefeitas = false; }
}
// Desligado na 0.18.0: as rodadas já foram refeitas com o motor 6 e mandadas. A soma por foto muda pouco os números, e mandar a revisão fica no botão.
document.addEventListener('toggle', e => { const d = e.target; if (d.dataset && d.dataset.setores) { if (d.open) setoresAbertos.add(d.dataset.setores); else setoresAbertos.delete(d.dataset.setores); } }, true);
$('faltaPub').onclick = e => {
  const tudo = e.target.closest('[data-pub-revisoes]'); if (tudo) { publicarRevisoes(tudo); return; }
  const b = e.target.closest('[data-ver-rodada]'), r = b && rodadas[+b.dataset.verRodada];
  if (!r) return;
  if (r.pil !== cfg.piloto_atual) escolherPiloto(r.pil);
  mostrarRodada(r);
};
$('pilBts').onclick = e => { const b = e.target.closest('[data-pil]'); if (b) escolherPiloto(+b.dataset.pil); };
$('btRevisar').onclick = () => { const f = selecionada; if (f) emFila(async () => { f.fala = null; if (!await abrirRevisao([f], {})) desenharObs(f); }); };
$('btObsApagar').onclick = () => { const f = selecionada; if (!f || !f.obs) return; f.obs = ''; f.obsPend = ''; anotar(f, 'observacao', '', ''); f.fala = { txt: 'Texto apagado. O número não mudou.' }; salvarHist(); organizar(); desenhar(); desenharDetalhe(); };
$('revGente').onclick = () => responderRev('gente'); $('revNao').onclick = () => responderRev('nao'); $('revPular').onclick = () => responderRev('pular'); $('revVoltar').onclick = voltarRev;
$('revFim').onclick = () => $('revDlg').close(); $('revDlg').addEventListener('close', () => emFila(fecharRev));
$('revTela').onclick = () => { if (rev && rev.img) { rev.longe = !rev.longe; desenharRecorte(); } };
for (const tipo of ['keydown', 'keyup']) $('revDlg').addEventListener(tipo, e => {
  const r = { s: 'gente', n: 'nao', ' ': 'pular' }[e.key.toLowerCase()];
  if (!r || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault(); if (tipo === 'keydown' && !e.repeat) responderRev(r);
});
$('btFalar').hidden = !Ditado; $('btFalar').onclick = falar;
$('btMarcar').onclick = () => { marcando = !marcando; if (marcando) marcas = true; $('btPontos').setAttribute('aria-pressed', marcas); desenharDetalhe(); if (marcando) $('palco').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
$('btArea').onclick = () => { if (riscando) { const f = riscando.f; pararDeRiscar(); f.fala = null; desenharObs(f); } else if (selecionada) { selecionada.fala = { txt: 'Arraste sobre a foto, em volta da parte errada.' }; desenharObs(selecionada); riscar(selecionada); } };
$('tela').addEventListener('pointerdown', e => { if (!riscando || riscando.f !== selecionada) return; e.preventDefault(); $('tela').setPointerCapture(e.pointerId); riscando.ini = noTela(e); mostrarRisco(riscando.ini, riscando.ini); });
$('tela').addEventListener('pointermove', e => { if (riscando && riscando.ini) mostrarRisco(riscando.ini, noTela(e)); });
$('tela').addEventListener('pointercancel', () => { if (riscando) { riscando.ini = null; $('risco').hidden = true; } });
$('tela').addEventListener('pointerup', e => {
  if (!riscando || !riscando.ini) return;
  const { f, ini, ctx } = riscando, fim = noTela(e);
  if (Math.abs(fim[0] - ini[0]) < 0.01 || Math.abs(fim[1] - ini[1]) < 0.01) { riscando.ini = null; $('risco').hidden = true; $('detObsTxt').textContent = 'Segure e arraste de um canto ao outro da parte errada.'; return; }
  pararDeRiscar(); $('risco').hidden = false; naVez(() => areaRiscada(f, ini, fim, ctx));
});
let nToques = 0;          // toques seguidos: todos valem, um depois do outro, e a tela redesenha no último
$('tela').onclick = e => {
  const f = selecionada;
  if (!marcando || !f || f.situacao !== 'contada') return;
  const q = $('tela').getBoundingClientRect(), k = f.d.largura / q.width;
  const x = (e.clientX - q.left) * k, y = (e.clientY - q.top) * k;
  nToques++;
  naVez(() => (fotos.includes(f) ? tocarNaFoto(f, x, y, 12 * k) : null)).catch(() => {}).then(() => { if (--nToques) return; desenhar(); return desenharDetalhe(); });
};
$('detObs').oninput = () => { if (selecionada) rascunhos.set(selecionada.id, $('detObs').value); };
$('detObs').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('btObs').onclick(); } };
$('btRecontarAntigas').onclick = () => refazerTudo(true);
$('btGrade').onclick = () => { grade = !grade; $('btGrade').setAttribute('aria-pressed', grade); $('btGrade').setAttribute('aria-pressed', grade); desenharDetalhe(); };
$('btDescartar').onclick = () => {
  if (!selecionada) return;
  selecionada.descartada = !selecionada.descartada;
  if (!selecionada.descartada) { selecionada.anulada = null; selecionada.troca = null; }       // voltou para a conta: deixa de ser anulada ou trocada
  if (!selecionada.descartada && selecionada.arq && (selecionada.pessoas === null || selecionada.semMapa) && !selecionada.agora) { selecionada.situacao = 'fila'; selecionada.recontando = false; processarFila(); }
  salvarHist(); organizar(); desenhar(); desenharDetalhe();
  if (naFila().length) processarFila();          // uma foto de sobra pode ter passado a fazer falta
};
// O operador escolhe o setor da foto. Ela toma o lugar de outra que tenha sido posta à mão no mesmo setor.
$('selSetor').onchange = e => { if (selecionada) trocarLocal(selecionada, e.target.value); };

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
$('cadFiltro').onchange = e => { cfg.filtro = e.target.checked; mudouCadastro(); desenhar(); desenharDetalhe(); };
$('cadDivisao').onchange = e => {                // muda quem cobre o quê: as rodadas já importadas são refeitas na hora, sem contar de novo
  cfg.divisao = ['lado', 'trecho'].includes(e.target.value) ? e.target.value : 'solo'; funcoesDaDivisao(); corrAberta = false;
  desenharCadastro(); mudouCadastro(); organizar(); desenhar(); desenharDetalhe();
};
[0, 1].forEach(i => { $('cadCamera' + i).onchange = e => { cfg.aeronaves[i].modelo = 'DJI ' + CAMERAS[e.target.value].nome; desenharCadastro(); mudouCadastro(); if (motor.estado.fase === 'pronto') motor.muda({}); }; });
['cadFotosRodada', 'cadFotosRodada2'].forEach((id, i) => { $(id).onchange = e => { cfg.fotos_piloto[i] = Math.round(numero(e.target.value, [6, 40], PADRAO.fotos_piloto[i])); e.target.value = cfg.fotos_piloto[i]; mudouCadastro(); if (motor.estado.fase === 'pronto') motor.muda({}); }; });
$('cadAlturaRota').onchange = e => { cfg.altura_rota = numero(e.target.value, [30, 150], PADRAO.altura_rota); e.target.value = cfg.altura_rota; mudouCadastro(); if (motor.estado.fase === 'pronto') motor.muda({}); };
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
$('btRelImprimir').onclick = exportarPdf;
$('btGeralPdf').onclick = () => { abrirRelatorio(true); exportarPdf(); };
$('relComFotos').onchange = () => $('relatorio').classList.toggle('sem-fotos', !$('relComFotos').checked);
$('btRelAtual').onclick = () => { const r = rodadaAberta(); abrirRelatorio(r || false); };
$('btRelReabrir').onclick = () => {
  const r = rodadaAberta();
  if (!r) return;
  reaberta = r.ini; evento(regDe(r, true), 'reaberta', `Rodada reaberta para edição às ${horaSeg(Date.now())}`);
  irPara('operacao'); desenhar();
  mostrarRodada(r);
};
function mostrarRodada(r) {
  const el = document.querySelector(`[data-rodada="${rodadas.indexOf(r)}"]`);
  if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('piscar'); }
}
$('btRelTroca').onclick = () => {
  const r = rodadaAberta(), cx = $('relTrocaCx');
  if (!r) return;
  cx.hidden = !cx.hidden; $('btRelTroca').setAttribute('aria-expanded', String(!cx.hidden));
  if (cx.hidden) return;
  const tr = porTrecho();
  $('relTrocaTxt').textContent = tr ? 'Foto que vai ser trocada' : 'Setor da foto que vai ser trocada';
  $('relTrocaNota').textContent = (tr ? 'Só esta foto muda.' : 'Só este setor muda.') + ' As outras fotos e contagens da rodada ficam como estão, e o relatório seguinte sai como versão revisada.';
  $('relTrocaSetor').innerHTML = r.lados.map(L => {
    const contagem = f => (f.situacao === 'contada' ? ' (' + int(oficial(f)) + ')' : '');
    const fs = tr ? naOrdem(r.fotos.filter(f => !f.descartada && !f.sobra && f.pose && f.lado === L.id)).map(f => `<option value="f${f.id}">${esc(f.d.arquivo)}: ${esc(ondeVale(f) || 'coberta pelas vizinhas')}${contagem(f)}</option>`) : [];
    const ss = L.setores.filter(id => !tr || r.vaga.has(id) || estadoSetor(r, id).pendente).map(id => { const f = r.vaga.get(id); return `<option value="${id}">${nomeSetor(id)}: ${f ? esc(f.d.arquivo) + contagem(f) : tr ? 'falta foto' : 'pendente, sem foto'}</option>`; });
    return `<optgroup label="${esc(piloto(L.id))} · ${L.nome}">${fs.join('')}${ss.join('')}</optgroup>`;
  }).join('');
};
$('btRelTrocaEscolher').onclick = () => {
  const r = rodadaAberta(), v = $('relTrocaSetor').value, id = parseInt(v, 10), f = !r ? null : v[0] === 'f' ? r.fotos.find(x => x.id === +v.slice(1)) : r.vaga.get(id);
  if (!r || !v) return;
  if (f) pedirTroca(f); else { faltaAlvo = { quando: r.ini, setor: id, pil: r.pil }; $('entFalta').click(); }
};
doisToques($('btRelReiniciar'), 'Confirmar: apagar esta contagem', $('relMsg'), async () => {
  const r = rodadaAberta();
  if (!r) return '';
  const txt = reiniciarRodada(r);
  abrirRelatorio(false); irPara('operacao');
  $('pubAviso').hidden = false; $('pubAviso').className = 'aviso'; $('pubAviso').textContent = txt;
  return '';
});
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
const AVISO_OFICIAL = 'Há rodadas do evento publicadas. O histórico delas não se apaga por aqui.';
doisToques($('btZerar'), 'Confirmar: apagar tudo', $('zerarTxt'), async () => { if (temOficial()) return AVISO_OFICIAL; zerarAparelho(); return 'Apagado.'; });
doisToques($('btDespublicar'), 'Confirmar: tirar do link', $('despubTxt'), despublicar, () => !ligada);
// Zerar o teste: apaga as fotos e contagens deste aparelho e tira do link as rodadas de teste publicadas. Só existe no modo teste.
doisToques($('btReset'), 'Confirmar: zerar o teste', $('resetTxt'), async () => {
  if (!podeZerar()) return 'Já há foto ou rodada do evento: não dá para zerar.';
  if (temOficial()) return AVISO_OFICIAL;
  zerarAparelho();
  if (!ligada) return 'Teste zerado neste aparelho.' + (publicado.rodadas.length ? ' As rodadas de teste continuam no link de resultados: ligue a chave no Cadastro para tirar.' : '');
  const t = await despublicar();
  return 'Teste zerado neste aparelho. ' + t;
});

// ---------- partida
addEventListener('beforeunload', e => { if (ocupado || publicando || lendo) e.preventDefault(); });          // não fechar no meio da leitura do cartão, da contagem ou da publicação
setInterval(desenharRelogio, 15000); setInterval(medirComputador, 60000); medirComputador();
// Sem internet, ou com o GitHub fora do ar, a ligação volta sozinha em até um minuto; a rodada que esperava para sair sozinha sai então.
let religando = false, falhaPassageira = false;
async function religar() {
  if (religando || publicando || ocupado || lendo) return;
  religando = true;
  try { if (!ligada && temChave() && falhaPassageira) await conferirLigacao(); if (sozinhoPendente) await publicarSozinho(); } finally { religando = false; }
}
addEventListener('online', religar); setInterval(religar, 60000);
// Duas janelas abertas ao mesmo tempo gravam por cima uma da outra: avisa na segunda.
if (navigator.locks) {
  const segura = (n = 0) => navigator.locks.request('central-aberta', { ifAvailable: true }, l => {
    if (l) { $('avisoJanela').hidden = true; return new Promise(() => {}); }
    if (n) $('avisoJanela').hidden = false;
    setTimeout(() => segura(n + 1), 2000);
  });
  segura();
}
addEventListener('hashchange', () => irPara(location.hash.slice(1)));
if (CELULAR) { $('avisoLento').hidden = false; $('avisoLento').textContent = 'No celular a leitura dos dados da foto é na hora, mas a contagem é pesada e pode não terminar. Para contar, abra no computador.'; }
window.central = { fotos, lotes, cfg, get rodadas() { return rodadas; }, get planta() { return planta; }, get publicado() { return publicado; }, get registro() { return registro; }, motor, oficial, autoDaFoto, manualVale, escalaDaFoto, somaProj, estadoRelatorio, vigente, get motorV() { return MOTOR_V; } };
salvarCfg();
const voltasDeAntes = devolverVoos();
organizar(); desenhar(); desenharCadastro(); avisarVolta(voltasDeAntes); irPara(location.hash.slice(1)); conferirLigacao();
if (fotos.length) $('fotosSub').textContent = `${plural(fotos.length, 'foto guardada', 'fotos guardadas')} do histórico deste aparelho. Toque numa foto para ver os dados dela.`;
reabrirFotos();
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
