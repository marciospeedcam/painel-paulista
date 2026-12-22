// Central de operação (link do operador, versão de teste).
// Carrega o cartão do drone, lê os dados de dentro das fotos, conta as pessoas, confere os pontos da rota,
// guarda o cadastro (empresa, equipe, aeronaves), registra os cartões baixados e monta o relatório geral.
import { lerFoto, distanciaKm } from './fotos.js';
import { Motor } from './motor.js';
import { temChave, guardarChave, testar, gravarJson } from './publicar.js';

const VERSAO = '0.3.0';
// Ponto de referência provisório, perto do MASP: só serve para dizer a que distância da avenida a foto foi tirada.
const PAULISTA = { lat: -23.5614, lon: -46.6559 };
const INTERVALO_RODADA = 6 * 60000;          // mais de 6 minutos sem foto: começou outra rodada
const CELULAR = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const int = n => Math.round(n).toLocaleString('pt-BR');
const fuso = { timeZone: 'America/Sao_Paulo' };
const hora = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', ...fuso }).replace(':', 'h');
const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...fuso });
const mb = b => (b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: b < 10485760 ? 1 : 0 }) + ' MB';
const plural = (n, um, varios) => `${int(n)} ${n === 1 ? um : varios}`;

// ---------- o que fica guardado neste aparelho (ajustes, cadastro e histórico; nunca as fotos)
const PADRAO = {
  pontos: 18, empresa: 'MKAS Drone', evento: 'Réveillon na Paulista 2026-2027', contratante: '',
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
function ler(chave) { try { const v = JSON.parse(localStorage.getItem(chave) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function gravar(chave, valor) { try { localStorage.setItem(chave, JSON.stringify(valor)); return true; } catch { return false; } }
function arrumarCfg(c) {
  const n = JSON.parse(JSON.stringify(PADRAO));
  for (const k of ['empresa', 'evento', 'contratante']) if (typeof c[k] === 'string') n[k] = c[k];
  n.pontos = Math.max(1, Math.min(60, parseInt(c.pontos, 10) || 18));
  n.equipe.forEach((p, i) => { const v = (c.equipe || [])[i] || {}; p.nome = String(v.nome || ''); p.obs = String(v.obs || ''); });
  n.aeronaves.forEach((a, i) => { const v = (c.aeronaves || [])[i] || {}; if (typeof v.modelo === 'string') a.modelo = v.modelo; a.serie = String(v.serie || ''); });
  return n;
}
const cfg = arrumarCfg(ler('central-cfg'));
const salvarCfg = () => gravar('central-cfg', cfg);

const guardado = ler('central-hist');
const lotes = Array.isArray(guardado.lotes) ? guardado.lotes : [];
const fotos = (Array.isArray(guardado.fotos) ? guardado.fotos : []).map(r => ({
  ...r, arq: null, mini: '', dens: null, andamento: 0, ponto: null,
  situacao: typeof r.pessoas === 'number' ? 'contada' : 'sem-arquivo',
}));
let seq = guardado.seq || 0, nLote = guardado.nLote || 0;
function salvarHist() {
  return gravar('central-hist', {
    seq, nLote, lotes,
    fotos: fotos.map(f => ({
      id: f.id, d: { ...f.d, dji: undefined }, pessoas: typeof f.pessoas === 'number' ? f.pessoas : null, ms: f.ms || 0, modo: f.modo || '',
      lote: f.lote || 0, pontoManual: f.pontoManual ?? null, droneManual: f.droneManual || '', quandoManual: f.quandoManual, descartada: Boolean(f.descartada),
    })),
  });
}

let selecionada = null, calor = true, ocupado = false, faltaAlvo = null, rodadas = [], corrida = null;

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
function nomeDrone(chave) {
  if (chave === 'sem-dados') return 'Sem identificação';
  const a = cfg.aeronaves.find(a => igual(a.serie, chave));
  if (a) return a.apelido;
  return temSerie(chave) ? 'Série ' + chave : 'Sem série (' + chave.slice(7) + ')';
}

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
      let i = 0;
      for (const f of lista.filter(f => f.pontoManual === null)) {
        while (i < cfg.pontos && vagas[i]) i++;
        if (i < cfg.pontos) vagas[i++] = f; else sobras.push(f);
      }
      vagas.forEach((f, k) => { if (f) f.ponto = k; });
      r.drones.push({ chave, nome: nomeDrone(chave), vagas, sobras });
    }
    r.drones.sort((a, b) => a.nome.localeCompare(b.nome));
    const validas = r.drones.flatMap(d => d.vagas.filter(Boolean));
    r.contadas = validas.filter(f => f.situacao === 'contada');
    r.pendentes = validas.length - r.contadas.length;
    r.pessoas = r.contadas.reduce((s, f) => s + f.pessoas, 0);
    r.faltam = r.drones.reduce((s, d) => s + d.vagas.filter(v => !v).length, 0);
    r.titulo = r.ini === null ? 'Fotos sem horário gravado' : `Rodada das ${hora(r.ini)} · ${dia(r.ini)}`;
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
    const f = { id: ++seq, arq: a, d, situacao: CELULAR ? 'espera' : 'fila', pessoas: null, mini: '', pontoManual: null, ponto: null, descartada: false, andamento: 0, lote: lote.id };
    if (d.latitude !== null && d.longitude !== null) {
      const km = distanciaKm(d.latitude, d.longitude, PAULISTA.lat, PAULISTA.lon);
      if (km > 1.5) d.avisos.push(`foto tirada a ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km da Av. Paulista: fora da planta do evento`);
    }
    if (destino) { f.pontoManual = destino.ponto; f.droneManual = destino.chave; f.quandoManual = destino.quando; d.avisos.push('colocada à mão no ponto ' + (destino.ponto + 1)); }
    if (!d.tem_dados) lote.semDados++;
    lote.bytes += a.size; lote.novas++;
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
        Object.assign(f, { pessoas: r.soma, dens: r.dens, w8: r.w8, h8: r.h8, ms: performance.now() - t0, modo: r.modo, situacao: 'contada', andamento: 1 });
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

function desenhar() {
  $('cabEmpresa').textContent = cfg.empresa || 'MKAS Drone';
  $('cabEvento').textContent = cfg.evento || '';
  $('pontosTxt').textContent = `${cfg.pontos} pontos por drone (muda no Cadastro)`;
  const caixa = $('rodadas');
  if (!fotos.length) caixa.innerHTML = '<p class="vazio">Nenhuma foto importada ainda.</p>';
  else caixa.innerHTML = rodadas.map((r, ri) =>
    `<div class="rodada"><div class="rodada-cab"><h3>${r.titulo}</h3>
      <div class="total"><b>${int(r.pessoas)}</b> pessoas nas fotos contadas${r.pendentes ? ` · ${r.pendentes} sem contar ainda` : ''}${r.faltam ? ` · ${plural(r.faltam, 'ponto', 'pontos')} sem medição` : ''}</div></div>` +
    r.drones.map(d => {
      const tem = d.vagas.filter(Boolean).length;
      const livres = temSerie(d.chave) && !cadastrada(d.chave) ? cfg.aeronaves.filter(a => !a.serie.trim()) : [];
      return `<div class="drone"><div class="drone-cab"><b>${esc(d.nome)}</b>
        <span class="selo ${tem === cfg.pontos ? 's-ok' : 's-falta'}">${tem} de ${cfg.pontos} pontos</span>
        ${cadastrada(d.chave) ? `<span class="nota">série ${esc(d.chave)}</span>` : ''}
        ${livres.length ? `<span class="nota">Série fora do cadastro. Ela é:</span>` + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(d.chave)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join('') : ''}
        ${d.sobras.length ? `<span class="nota">${plural(d.sobras.length, 'foto a mais, fora da conta', 'fotos a mais, fora da conta')}</span>` : ''}</div>
        <div class="pontos">` + d.vagas.map((f, k) => {
          if (!f) return `<button type="button" class="pt falta" data-falta="${ri}|${esc(d.chave)}|${k}" aria-label="Ponto ${k + 1} sem foto. Escolher a foto à mão"><small>${k + 1}</small><b>faltou</b></button>`;
          const cls = f.situacao === 'contada' ? 'ok' : f.situacao === 'contando' ? 'indo' : '';
          return `<button type="button" class="pt ${cls}" data-abrir="${f.id}" data-ponto-foto="${f.id}" aria-label="Ponto ${k + 1}"><small>${k + 1}</small><b>${textoSituacao(f)[0]}</b></button>`;
        }).join('') + `</div></div>`;
    }).join('') + `</div>`).join('');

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

function linha(rotulo, valor) {
  return `<tr><th scope="row">${rotulo}</th><td${valor ? '' : ' class="falta-dado"'}>${valor ? esc(valor) : 'não veio na foto'}</td></tr>`;
}

async function desenharDetalhe() {
  const f = selecionada;
  $('btCalor').hidden = !f || !f.dens; $('btDescartar').hidden = !f; $('palco').hidden = !f || !f.arq;
  if (!f) { $('detSub').textContent = 'Escolha uma foto na lista.'; $('detAvisos').innerHTML = ''; $('detDados').innerHTML = ''; return; }
  const d = f.d;
  $('btDescartar').textContent = f.descartada ? 'Voltar a usar esta foto' : 'Descartar esta foto';
  $('detSub').textContent = d.arquivo + (f.situacao === 'contada' ? ` · ${int(f.pessoas)} pessoas` : '');
  const avisos = [...d.avisos];
  if (!f.arq) avisos.unshift('O arquivo desta foto não está aberto agora. Os dados e a contagem ficaram guardados; para ver a imagem, importe a foto de novo.');
  $('detAvisos').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
  const expo = d.exposicao_s ? (d.exposicao_s >= 1 ? d.exposicao_s + ' s' : '1/' + Math.round(1 / d.exposicao_s) + ' s') : '';
  const chave = chaveDrone(f);
  $('detDados').innerHTML = [
    linha('Aeronave', chave === 'sem-dados' ? '' : nomeDrone(chave) + (temSerie(chave) && !cadastrada(chave) ? ' (fora do cadastro)' : '')),
    linha('Série da aeronave', d.serie_aeronave),
    linha('Série da câmera', d.serie_camera),
    linha('Modelo', [d.fabricante, d.modelo].filter(Boolean).join(' ')),
    linha('Lente', d.lente || (d.focal_mm ? `${d.focal_mm.toFixed(1).replace('.', ',')} mm` + (d.focal_35mm ? ` (equivale a ${Math.round(d.focal_35mm)} mm)` : '') : '')),
    linha('Exposição', [expo, d.abertura ? 'f/' + d.abertura : '', d.iso ? 'ISO ' + d.iso : ''].filter(Boolean).join(' · ')),
    linha('Data e hora', d.data_hora ? d.data_hora.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$3/$2/$1') + (d.fuso ? ` (fuso ${d.fuso})` : ' (sem fuso gravado)') : ''),
    linha('GPS', d.latitude !== null ? `${d.latitude.toFixed(6)}, ${d.longitude.toFixed(6)}` : ''),
    linha('Altura sobre a decolagem', d.altura_rel_m !== null ? d.altura_rel_m.toFixed(1).replace('.', ',') + ' m' : ''),
    linha('Inclinação da câmera', d.camera_inclinacao !== null ? Math.round(d.camera_inclinacao) + ' graus' + (d.camera_inclinacao <= -85 ? ' (apontada para o chão)' : '') : ''),
    linha('Tamanho', (d.largura ? `${int(d.largura)} × ${int(d.altura)} pontos · ` : '') + mb(d.bytes)),
    linha('Selo do arquivo', d.sha256 ? d.sha256.slice(0, 16) + '…' : ''),
    linha('Cartão baixado', f.lote ? 'Cartão ' + f.lote : ''),
    f.situacao === 'contada' ? linha('Contagem', `${int(f.pessoas)} pessoas` + (f.ms ? ` em ${f.ms < 90000 ? Math.round(f.ms / 1000) + ' s' : (f.ms / 60000).toFixed(1).replace('.', ',') + ' min'} (${f.modo === 'webgpu' ? 'placa de vídeo' : 'processador'})` : '')) : '',
  ].join('');
  if (!f.arq) return;
  const tela = $('tela');
  try {
    const b = await abrirReduzida(f.arq, Math.min(1400, d.largura || 1400));
    if (selecionada !== f) { b.close && b.close(); return; }
    tela.width = b.width; tela.height = b.height;
    const ctx = tela.getContext('2d');
    ctx.drawImage(b, 0, 0); b.close && b.close();
    if (f.dens && calor) {
      let max = 0;
      for (const v of f.dens) if (v > max) max = v;
      const teto = Math.max(0.05, max * 0.6);
      const peq = document.createElement('canvas'); peq.width = f.w8; peq.height = f.h8;
      const pc = peq.getContext('2d'), im = pc.createImageData(f.w8, f.h8);
      for (let i = 0; i < f.dens.length; i++) {
        const t = Math.min(1, Math.max(0, f.dens[i]) / teto);
        im.data[4 * i] = 255; im.data[4 * i + 1] = Math.round(70 + 170 * t); im.data[4 * i + 2] = Math.round(20 + 60 * t * t);
        im.data[4 * i + 3] = Math.round(235 * Math.min(1, t * 1.6));
      }
      pc.putImageData(im, 0, 0);
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, 0, tela.width, tela.height);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(peq, 0, 0, f.w8, f.h8, 0, 0, tela.width * (f.w8 * 8) / d.largura, tela.height * (f.h8 * 8) / d.altura);
    }
  } catch { $('palco').hidden = true; }
}

// ---------- telas: cadastro
function marcarSalvo(ok) {
  $('cadSalvo').textContent = ok === false ? 'Não consegui guardar neste aparelho. Confira se o navegador permite guardar dados deste site.' : `Cadastro salvo neste aparelho às ${new Date().toLocaleTimeString('pt-BR', fuso)}.`;
}
function desenharCadastro() {
  $('cadEmpresa').value = cfg.empresa; $('cadEvento').value = cfg.evento; $('cadContratante').value = cfg.contratante; $('nPontos').value = cfg.pontos;
  $('cadEquipe').innerHTML = '<tr><th>Função</th><th>Nome completo</th><th>Registro ou observação (opcional)</th></tr>' + cfg.equipe.map((p, i) =>
    `<tr><td>${esc(p.funcao)}</td><td><input type="text" data-eq="${i}|nome" value="${esc(p.nome)}" aria-label="Nome: ${esc(p.funcao)}" autocomplete="off"></td>
     <td><input type="text" data-eq="${i}|obs" value="${esc(p.obs)}" aria-label="Registro ou observação: ${esc(p.funcao)}" autocomplete="off"></td></tr>`).join('');
  $('cadAeronaves').innerHTML = '<tr><th>Aeronave</th><th>Modelo</th><th>Número de série</th></tr>' + cfg.aeronaves.map((a, i) =>
    `<tr><td>${esc(a.apelido)}</td><td><input type="text" data-ae="${i}|modelo" value="${esc(a.modelo)}" aria-label="Modelo: ${esc(a.apelido)}" autocomplete="off"></td>
     <td><input type="text" data-ae="${i}|serie" value="${esc(a.serie)}" aria-label="Número de série: ${esc(a.apelido)}" autocomplete="off" spellcheck="false"></td></tr>`).join('');
  desenharCadastroAchadas();
}
function desenharCadastroAchadas() {
  const vistas = [...new Set(fotos.map(chaveDrone).filter(k => temSerie(k) && !cadastrada(k)))];
  const livres = cfg.aeronaves.filter(a => !a.serie.trim());
  $('cadAchadas').innerHTML = vistas.map(s =>
    `<div class="linha"><span class="nota">Série lida nas fotos e ainda fora do cadastro: <b>${esc(s)}</b>.</span>` +
    (livres.length ? '<span class="nota">Ela é:</span>' + livres.map(a => `<button type="button" class="bt" data-cadastrar="${esc(s)}|${esc(a.apelido)}">${esc(a.apelido)}</button>`).join('') : '<span class="nota">Para usar, troque o número de série de uma aeronave acima.</span>') + '</div>').join('');
}
let esperaCad = 0;
function mudouCadastro() {
  marcarSalvo(salvarCfg());
  clearTimeout(esperaCad);                       // redesenha as outras telas só quando a pessoa para de digitar
  esperaCad = setTimeout(() => { organizar(); desenhar(); desenharCadastroAchadas(); }, 300);
}

// ---------- ligação com o link de resultados
function estadoLigacao(ok, texto) {
  $('ligaEstado').className = 'liga-estado' + (ok === true ? ' ok' : ok === false ? ' falha' : '');
  $('ligaTxt').textContent = texto;
  $('btPublicar').disabled = ok !== true;
  $('btDesligar').hidden = !temChave();
}
async function conferirLigacao() {
  if (!temChave()) { estadoLigacao(null, 'Desligada: falta a chave de acesso.'); return false; }
  estadoLigacao(null, 'Conferindo a chave');
  const r = await testar();
  estadoLigacao(r.ok, r.texto);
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
  $('btPublicar').disabled = false;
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
  $('relatorio').innerHTML = `
    <div class="r-marca">${esc(cfg.empresa || 'MKAS Drone')}</div>
    <h2>Relatório geral da operação</h2>
    <div class="r-sub">${esc(cfg.evento)}${cfg.contratante ? ' · Contratante: ' + esc(cfg.contratante) : ''}</div>
    <div class="r-sub">Emitido em ${dia(agora)}, às ${hora(agora)}, pela Central de operação ${VERSAO}.</div>
    <div class="r-nota"><b>Versão de teste.</b> Os pontos da rota são preenchidos pela ordem das fotos e o total de cada rodada é a soma simples das fotos contadas, sem descontar a sobreposição entre elas. Não é a estimativa de público do evento.</div>
    <h3>Resumo</h3>
    <div class="r-resumo">
      <div><b>${int(rodadas.filter(r => r.ini !== null).length)}</b>rodadas com horário</div>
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
    <h3>Rodadas</h3>
    ${rodadas.length ? `<table><tr><th>Rodada</th><th>Aeronave</th><th class="n">Pontos com foto</th><th>Pontos sem medição</th><th class="n">Pessoas nas fotos</th></tr>${rodadas.map(r => r.drones.map((d, i) => {
      const tem = d.vagas.filter(Boolean).length, falt = d.vagas.map((v, k) => v ? null : k + 1).filter(Boolean);
      const pes = d.vagas.filter(f => f && f.situacao === 'contada').reduce((s, f) => s + f.pessoas, 0);
      return `<tr><td>${i ? '' : esc(r.titulo)}</td><td>${esc(d.nome)}</td><td class="n">${tem} de ${cfg.pontos}</td><td>${falt.length ? falt.join(', ') : 'nenhum'}</td><td class="n">${int(pes)}</td></tr>`;
    }).join('')).join('')}</table>` : '<p>Nenhuma rodada registrada.</p>'}
    <h3>Cartões baixados</h3>
    ${lotes.length ? tabelaCartoes('') : '<p>Nenhum cartão baixado.</p>'}
    <h3>Fotos</h3>
    ${fotos.length ? `<table><tr><th>Rodada</th><th class="n">Ponto</th><th>Arquivo</th><th>Aeronave</th><th>Hora</th><th class="n">Altura</th><th class="n">Pessoas</th><th>Observações</th><th>Selo</th></tr>${rodadas.map(r => [...r.fotos].sort((a, b) => nomeDrone(chaveDrone(a)).localeCompare(nomeDrone(chaveDrone(b))) || (a.ponto ?? 99) - (b.ponto ?? 99)).map(f =>
      `<tr><td>${r.ini === null ? 'sem horário' : hora(r.ini)}</td><td class="n">${f.descartada ? '—' : f.ponto !== null ? f.ponto + 1 : 'a mais'}</td><td>${esc(f.d.arquivo)}</td><td>${esc(nomeDrone(chaveDrone(f)))}</td><td>${f.d.quando !== null ? hora(f.d.quando) : '—'}</td><td class="n">${f.d.altura_rel_m !== null ? Math.round(f.d.altura_rel_m) + ' m' : '—'}</td><td class="n">${f.situacao === 'contada' ? int(f.pessoas) : '—'}</td><td>${esc([f.descartada ? 'descartada' : '', f.situacao === 'erro' ? 'não contou' : '', f.situacao !== 'contada' && f.situacao !== 'erro' && !f.descartada ? 'sem contar' : '', ...f.d.avisos].filter(Boolean).join('; '))}</td><td class="mono">${selo(f)}</td></tr>`).join('')).join('')}</table>` : '<p>Nenhuma foto importada.</p>'}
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
    selecionada = fotos.find(f => f.id === +abrir.dataset.abrir) || null;
    if (selecionada && selecionada.situacao === 'espera') { selecionada.situacao = 'fila'; processarFila(); }
    desenhar(); desenharDetalhe();
    if (matchMedia('(max-width: 979px)').matches) $('tDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
$('btCalor').onclick = () => { calor = !calor; $('btCalor').textContent = 'Mapa de calor: ' + (calor ? 'ligado' : 'desligado'); $('btCalor').setAttribute('aria-pressed', calor); desenharDetalhe(); };
$('btDescartar').onclick = () => {
  if (!selecionada) return;
  selecionada.descartada = !selecionada.descartada;
  if (!selecionada.descartada && selecionada.pessoas === null && selecionada.arq) { selecionada.situacao = 'fila'; processarFila(); }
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
$('btSalvarCad').onclick = () => marcarSalvo(salvarCfg());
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
let zerarArmado = 0;
$('btZerar').onclick = () => {
  if (Date.now() - zerarArmado > 8000) { zerarArmado = Date.now(); $('btZerar').textContent = 'Confirmar: apagar tudo'; $('zerarTxt').textContent = 'Toque de novo para confirmar.'; return; }
  zerarArmado = 0; motor.parar(); fotos.length = 0; lotes.length = 0; seq = 0; nLote = 0; selecionada = null;
  salvarHist(); organizar(); desenhar(); desenharDetalhe(); desenharCadastroAchadas(); carga(null);
  $('btZerar').textContent = 'Apagar os testes deste aparelho'; $('zerarTxt').textContent = 'Apagado.';
  $('fotosSub').textContent = 'Toque numa foto para ver os dados dela.';
};

// ---------- partida
addEventListener('hashchange', () => irPara(location.hash.slice(1)));
if (CELULAR) { $('avisoLento').hidden = false; $('avisoLento').textContent = 'No celular a leitura dos dados da foto é na hora, mas a contagem é pesada e pode não terminar. Para contar, abra no computador.'; }
window.central = { fotos, lotes, cfg, get rodadas() { return rodadas; }, motor };
organizar(); desenhar(); desenharCadastro(); irPara(location.hash.slice(1)); conferirLigacao();
if (fotos.length) $('fotosSub').textContent = `${plural(fotos.length, 'foto guardada', 'fotos guardadas')} do histórico deste aparelho. Toque numa foto para ver os dados dela.`;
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
