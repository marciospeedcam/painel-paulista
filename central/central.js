// Central de contagem (versão de teste): importa as fotos, lê os dados de dentro delas,
// conta as pessoas e confere se cada ponto da rota trouxe a sua foto.
import { lerFoto, distanciaKm } from './fotos.js';
import { Motor } from './motor.js';

const VERSAO = '0.2.2';
// Ponto de referência provisório, perto do MASP: só serve para dizer a que distância da avenida a foto foi tirada.
const PAULISTA = { lat: -23.5614, lon: -46.6559 };
const INTERVALO_RODADA = 6 * 60000;          // mais de 6 minutos sem foto: começou outra rodada
const CELULAR = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const int = n => Math.round(n).toLocaleString('pt-BR');

// ---------- o que fica guardado neste navegador (só ajustes, nunca fotos)
let cfg = { pontos: 18, apelidos: {} };
try { Object.assign(cfg, JSON.parse(localStorage.getItem('central-cfg') || '{}')); } catch { /* sem armazenamento: segue com o padrão */ }
const salvarCfg = () => { try { localStorage.setItem('central-cfg', JSON.stringify(cfg)); } catch { /* idem */ } };

const fotos = [];
let seq = 0, selecionada = null, calor = true, ocupado = false, faltaAlvo = null, rodadas = [];

// ---------- motor
const motor = new Motor(e => {
  let nota = '';
  if (e.fase === 'pronto' && e.modo === 'wasm') {
    nota = '. Sem placa de vídeo liberada, cada foto original leva alguns minutos.';
    // navegador que não libera vários núcleos (por exemplo, a janela de dentro do Claude): avisa para abrir no Chrome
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
  addEventListener('appinstalled', () => { $('btInstalar').hidden = true; $('instalarTxt').textContent = 'Instalado neste computador.'; });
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

// ---------- drones, rodadas e pontos da rota
const tempo = f => f.quandoManual !== undefined ? f.quandoManual : f.d.quando;
function chaveDrone(f) {
  return f.droneManual || f.d.serie_aeronave || f.d.serie_camera || (f.d.modelo ? 'modelo ' + f.d.modelo : 'sem-dados');
}
function apelido(chave) {
  if (chave === 'sem-dados') return 'Sem identificação';
  if (!cfg.apelidos[chave]) {
    const usados = Object.values(cfg.apelidos);
    cfg.apelidos[chave] = 'Drone ' + ('ABCDEFGHIJ'.split('').find(l => !usados.includes('Drone ' + l)) || '?');
    salvarCfg();
  }
  return cfg.apelidos[chave];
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
      sobras.forEach(f => { f.ponto = null; });
      r.drones.push({ chave, nome: apelido(chave), vagas, sobras });
    }
    r.drones.sort((a, b) => a.nome.localeCompare(b.nome));
  }
}

const hora = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).replace(':', 'h');
const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' });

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

// ---------- importação
async function importar(lista, destino) {
  const arqs = [...lista].filter(a => /\.(jpe?g|png)$/i.test(a.name) || /^image\/(jpeg|png)$/.test(a.type));
  if (!arqs.length) { $('fotosSub').textContent = 'Nenhuma foto JPEG ou PNG no que foi escolhido.'; return; }
  let repetidas = 0, novas = 0;
  for (const a of arqs) {
    $('fotosSub').textContent = `Lendo ${novas + repetidas + 1} de ${arqs.length}`;
    let d;
    try { d = await lerFoto(a); } catch (e) { d = null; }
    if (!d) continue;
    if (d.sha256 && fotos.some(f => f.d.sha256 === d.sha256)) { repetidas++; continue; }
    const f = { id: ++seq, arq: a, d, situacao: CELULAR ? 'espera' : 'fila', pessoas: null, mini: '', pontoManual: null, ponto: null, descartada: false, andamento: 0 };
    if (d.latitude !== null && d.longitude !== null) {
      const km = distanciaKm(d.latitude, d.longitude, PAULISTA.lat, PAULISTA.lon);
      if (km > 1.5) d.avisos.push(`foto tirada a ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km da Av. Paulista: fora da planta do evento`);
    }
    if (destino) { f.pontoManual = destino.ponto; f.droneManual = destino.chave; f.quandoManual = destino.quando; f.d.avisos.push('colocada à mão no ponto ' + (destino.ponto + 1)); }
    fotos.push(f); novas++;
    if (!selecionada) selecionada = f;
  }
  $('fotosSub').textContent = `${novas} ${novas === 1 ? 'foto nova' : 'fotos novas'}` + (repetidas ? `, ${repetidas} ${repetidas === 1 ? 'repetida ignorada' : 'repetidas ignoradas'}` : '') + '. Toque numa foto para ver os dados dela.';
  organizar(); desenhar(); desenharDetalhe(); fazerMiniaturas(); processarFila();
}

async function fazerMiniaturas() {
  for (const f of fotos) {
    if (f.mini || f.semMini) continue;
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

async function processarFila() {
  if (ocupado) return;
  ocupado = true;
  try {
    for (;;) {
      const f = fotos.find(f => f.situacao === 'fila' && !f.descartada);
      if (!f) break;
      f.situacao = 'contando'; f.andamento = 0; desenhar();
      try {
        const b = await createImageBitmap(f.arq);
        f.d.largura = f.d.largura || b.width; f.d.altura = f.d.altura || b.height;
        const t0 = performance.now();
        const r = await motor.contar(f.id, b, a => {
          f.andamento = a.feito / a.total; f.parcial = a.soma;
          f.falta = a.feito ? (a.ms / a.feito) * (a.total - a.feito) : null;
          atualizarAndamento(f);
        });
        Object.assign(f, { pessoas: r.soma, dens: r.dens, w8: r.w8, h8: r.h8, ms: performance.now() - t0, modo: r.modo, situacao: 'contada' });
      } catch (e) {
        f.situacao = 'erro'; f.erro = String(e && e.message || e);
      }
      desenhar();
      if (selecionada === f) desenharDetalhe();
    }
  } finally { ocupado = false; }
}

// ---------- telas
function textoSituacao(f) {
  if (f.descartada) return ['—', 'descartada'];
  if (f.situacao === 'contada') return [int(f.pessoas), 'pessoas'];
  if (f.situacao === 'contando') return [Math.round(100 * f.andamento) + '%', f.falta > 20000 ? `faltam ${Math.ceil(f.falta / 60000)} min` : 'contando'];
  if (f.situacao === 'erro') return ['!', 'não contou'];
  if (f.situacao === 'espera') return ['·', 'toque para contar'];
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
  // conferência da rota
  const caixa = $('rodadas');
  if (!fotos.length) caixa.innerHTML = '<p class="vazio">Nenhuma foto importada ainda.</p>';
  else caixa.innerHTML = rodadas.map((r, ri) => {
    const titulo = r.ini === null ? 'Fotos sem horário gravado' : `Rodada das ${hora(r.ini)} · ${dia(r.ini)}`;
    const validas = r.drones.flatMap(d => d.vagas.filter(Boolean));
    const contadas = validas.filter(f => f.situacao === 'contada');
    const soma = contadas.reduce((s, f) => s + f.pessoas, 0);
    const faltam = r.drones.reduce((s, d) => s + d.vagas.filter(v => !v).length, 0);
    const pend = validas.length - contadas.length;
    return `<div class="rodada"><div class="rodada-cab"><h3>${titulo}</h3>
      <div class="total"><b>${int(soma)}</b> pessoas nas fotos contadas${pend ? ` · ${pend} sem contar ainda` : ''}${faltam ? ` · ${faltam} ${faltam === 1 ? 'ponto' : 'pontos'} sem medição` : ''}</div></div>` +
      r.drones.map(d => {
        const tem = d.vagas.filter(Boolean).length;
        return `<div class="drone"><div class="drone-cab"><b>${esc(d.nome)}</b>
          <span class="selo ${tem === cfg.pontos ? 's-ok' : 's-falta'}">${tem} de ${cfg.pontos} pontos</span>
          ${d.chave !== 'sem-dados' && !d.chave.startsWith('modelo ') ? `<span class="nota">série ${esc(d.chave)}</span>` : ''}
          ${d.sobras.length ? `<span class="nota">${d.sobras.length} ${d.sobras.length === 1 ? 'foto a mais, fora da conta' : 'fotos a mais, fora da conta'}</span>` : ''}</div>
          <div class="pontos">` + d.vagas.map((f, k) => {
            if (!f) return `<button type="button" class="pt falta" data-falta="${ri}|${esc(d.chave)}|${k}" aria-label="Ponto ${k + 1} sem foto. Escolher a foto à mão"><small>${k + 1}</small><b>faltou</b></button>`;
            const cls = f.situacao === 'contada' ? 'ok' : f.situacao === 'contando' ? 'indo' : '';
            return `<button type="button" class="pt ${cls}" data-abrir="${f.id}" data-ponto-foto="${f.id}" aria-label="Ponto ${k + 1}"><small>${k + 1}</small><b>${textoSituacao(f)[0]}</b></button>`;
          }).join('') + `</div></div>`;
      }).join('') + `</div>`;
  }).join('');

  // lista de fotos
  $('btLimpar').hidden = !fotos.length;
  const lista = $('lista');
  if (!fotos.length) lista.innerHTML = '<p class="vazio">As fotos aparecem aqui assim que você importar.</p>';
  else lista.innerHTML = fotos.map(f => {
    const [a, b] = textoSituacao(f);
    const onde = f.descartada ? 'descartada' : f.ponto !== null ? `${apelido(chaveDrone(f))} · ponto ${f.ponto + 1}` : apelido(chaveDrone(f)) + ' · a mais';
    const quando = tempo(f) !== null ? ` · ${hora(tempo(f))}` : '';
    const al = f.situacao === 'erro' ? 'não contou: ' + f.erro : f.d.avisos[0] || '';
    return `<button type="button" class="foto${selecionada === f ? ' sel' : ''}" data-foto="${f.id}" data-abrir="${f.id}">
      ${f.mini ? `<img src="${f.mini}" alt="">` : '<span class="sem"></span>'}
      <span><span class="nome">${esc(f.d.arquivo)}</span><span class="inf" style="display:block">${esc(onde)}${quando}</span>${al ? `<span class="alerta" style="display:block">${esc(al)}${f.d.avisos.length > 1 && f.situacao !== 'erro' ? ` (+${f.d.avisos.length - 1})` : ''}</span>` : ''}</span>
      <span class="num"><b>${a}</b><small>${b}</small></span></button>`;
  }).join('');
}

function linha(rotulo, valor) {
  return `<tr><th scope="row">${rotulo}</th><td${valor ? '' : ' class="falta-dado"'}>${valor ? esc(valor) : 'não veio na foto'}</td></tr>`;
}

async function desenharDetalhe() {
  const f = selecionada;
  $('btCalor').hidden = !f || !f.dens; $('btDescartar').hidden = !f; $('palco').hidden = !f;
  if (!f) { $('detSub').textContent = 'Escolha uma foto na lista.'; $('detAvisos').innerHTML = ''; $('detDados').innerHTML = ''; return; }
  const d = f.d;
  $('btDescartar').textContent = f.descartada ? 'Voltar a usar esta foto' : 'Descartar esta foto';
  $('detSub').textContent = d.arquivo + (f.situacao === 'contada' ? ` · ${int(f.pessoas)} pessoas` : '');
  $('detAvisos').innerHTML = d.avisos.map(a => `<li>${esc(a)}</li>`).join('');
  const expo = d.exposicao_s ? (d.exposicao_s >= 1 ? d.exposicao_s + ' s' : '1/' + Math.round(1 / d.exposicao_s) + ' s') : '';
  $('detDados').innerHTML = [
    linha('Aeronave', chaveDrone(f) === 'sem-dados' ? '' : apelido(chaveDrone(f))),
    linha('Série da aeronave', d.serie_aeronave),
    linha('Série da câmera', d.serie_camera),
    linha('Modelo', [d.fabricante, d.modelo].filter(Boolean).join(' ')),
    linha('Lente', d.lente || (d.focal_mm ? `${d.focal_mm.toFixed(1).replace('.', ',')} mm` + (d.focal_35mm ? ` (equivale a ${Math.round(d.focal_35mm)} mm)` : '') : '')),
    linha('Exposição', [expo, d.abertura ? 'f/' + d.abertura : '', d.iso ? 'ISO ' + d.iso : ''].filter(Boolean).join(' · ')),
    linha('Data e hora', d.data_hora ? d.data_hora.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$3/$2/$1') + (d.fuso ? ` (fuso ${d.fuso})` : ' (sem fuso gravado)') : ''),
    linha('GPS', d.latitude !== null ? `${d.latitude.toFixed(6)}, ${d.longitude.toFixed(6)}` : ''),
    linha('Altura sobre a decolagem', d.altura_rel_m !== null ? d.altura_rel_m.toFixed(1).replace('.', ',') + ' m' : ''),
    linha('Inclinação da câmera', d.camera_inclinacao !== null ? Math.round(d.camera_inclinacao) + ' graus' + (d.camera_inclinacao <= -85 ? ' (apontada para o chão)' : '') : ''),
    linha('Tamanho', (d.largura ? `${int(d.largura)} × ${int(d.altura)} pontos · ` : '') + (d.bytes / 1048576).toFixed(1).replace('.', ',') + ' MB'),
    linha('Selo do arquivo', d.sha256 ? d.sha256.slice(0, 16) + '…' : ''),
    f.situacao === 'contada' ? linha('Contagem', `${int(f.pessoas)} pessoas em ${f.ms < 90000 ? Math.round(f.ms / 1000) + ' s' : (f.ms / 60000).toFixed(1).replace('.', ',') + ' min'} (${f.modo === 'webgpu' ? 'placa de vídeo' : 'processador'})`) : '',
  ].join('');
  // foto com o mapa de calor por cima
  const tela = $('tela');
  try {
    const b = await abrirReduzida(f.arq, Math.min(1400, d.largura || 1400));
    if (selecionada !== f) { b.close && b.close(); return; }
    tela.width = b.width; tela.height = b.height;
    const ctx = tela.getContext('2d');
    ctx.drawImage(b, 0, 0); b.close && b.close();
    if (!d.largura) { d.largura = b.width; d.altura = b.height; }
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

// ---------- comandos
$('btImportar').onclick = () => $('entArquivos').click();
$('btPasta').onclick = () => $('entPasta').click();
$('entArquivos').onchange = e => { importar(e.target.files); e.target.value = ''; };
$('entPasta').onchange = e => { importar(e.target.files); e.target.value = ''; };
$('entFalta').onchange = e => { if (faltaAlvo) importar(e.target.files, faltaAlvo); faltaAlvo = null; e.target.value = ''; };

const solte = $('solte');
for (const ev of ['dragenter', 'dragover']) solte.addEventListener(ev, e => { e.preventDefault(); solte.classList.add('sobre'); });
for (const ev of ['dragleave', 'drop']) solte.addEventListener(ev, e => { e.preventDefault(); solte.classList.remove('sobre'); });
solte.addEventListener('drop', e => importar(e.dataTransfer.files));
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

document.addEventListener('click', e => {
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
$('btDescartar').onclick = () => { if (!selecionada) return; selecionada.descartada = !selecionada.descartada; if (!selecionada.descartada && selecionada.pessoas === null) { selecionada.situacao = 'fila'; processarFila(); } organizar(); desenhar(); desenharDetalhe(); };
$('btLimpar').onclick = () => { motor.parar(); fotos.length = 0; selecionada = null; organizar(); desenhar(); desenharDetalhe(); $('fotosSub').textContent = 'Toque numa foto para ver os dados dela.'; };
$('nPontos').value = cfg.pontos;
$('nPontos').onchange = e => { const n = Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 18)); e.target.value = n; cfg.pontos = n; salvarCfg(); organizar(); desenhar(); };

// ---------- partida
if (CELULAR) { $('avisoLento').hidden = false; $('avisoLento').textContent = 'No celular a leitura dos dados da foto é na hora, mas a contagem é pesada e pode não terminar. Para contar, abra no computador.'; }
window.central = { fotos, cfg, get rodadas() { return rodadas; }, motor };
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
