// Motor de contagem dentro do navegador. Roda fora da tela principal, para a página não travar enquanto conta.
// A foto é levada para a escala padrão (pessoa com cerca de 28 pontos de largura) e contada em ladrilhos.
// Do mapa de densidade sai o número de pessoas; onde o motor não tem confiança mínima de que há alguém, fica zero.
// Qual rede usar, e com que piso de confiança, está em motor.json (trocar o motor não mexe neste programa).
// Filtro de presença: a rede tem uma segunda saída, em que a contagem já vem multiplicada por uma "porta" (0 a 1) que diz se
// naquele lugar há mesmo gente. Sombra de árvore, telhado e brita, que a contagem antiga tomava por multidão, saem aí.
import * as ort from './ort/ort.webgpu.min.mjs';

const MEDIA = [0.485, 0.456, 0.406], DESVIO = [0.229, 0.224, 0.225];
const NUCLEO = 512, MARGEM = 64;           // em pixels, múltiplos de 16
let CEL = 8;                               // pontos da imagem (na escala padrão) em cada célula do mapa: vem de motor.json
let manifesto = null;
const aqui = new URL('./', import.meta.url).href;

ort.env.wasm.wasmPaths = aqui + 'ort/';
ort.env.logLevel = 'error';
let nucleos = 1;
const prazo = (promessa, ms, texto) => Promise.race([promessa, new Promise((_, falha) => setTimeout(() => falha(new Error(texto)), ms))]);

let sessao = null, modo = '', parar = false;
const diga = (m, transf) => self.postMessage(m, transf || []);

async function baixarModelo() {
  const rm = await fetch(aqui + 'motor.json');
  if (!rm.ok) throw new Error('não achei a descrição do motor (' + rm.status + ')');
  manifesto = await rm.json(); CEL = manifesto.cel;
  let total = 0, feito = 0;
  const pedacos = [];
  for (const nome of manifesto.partes) {
    const r = await fetch(aqui + 'modelo/' + nome);
    if (!r.ok) throw new Error('não consegui baixar o motor (' + r.status + ')');
    total += Number(r.headers.get('content-length')) || 22000000;
    pedacos.push(r);
  }
  const blocos = [];
  for (const r of pedacos) {
    const leitor = r.body.getReader();
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      blocos.push(value); feito += value.length;
      diga({ tipo: 'baixando', feito, total: Math.max(total, feito) });
    }
  }
  const tudo = new Uint8Array(feito);
  let p = 0;
  for (const b of blocos) { tudo.set(b, p); p += b.length; }
  return tudo;
}

function tensor(px, largura, altura) {
  const n = largura * altura, x = new Float32Array(3 * n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    x[i] = (px[j] / 255 - MEDIA[0]) / DESVIO[0];
    x[n + i] = (px[j + 1] / 255 - MEDIA[1]) / DESVIO[1];
    x[2 * n + i] = (px[j + 2] / 255 - MEDIA[2]) / DESVIO[2];
  }
  return new ort.Tensor('float32', x, [1, 3, altura, largura]);
}

// Devolve a contagem do ladrilho (com o filtro de presença, se o motor tiver e ele estiver ligado) e a contagem sem o filtro.
async function rodar(s, t, semFiltro, noite) {
  const filtrada = manifesto.saida && manifesto.saida !== 'mu' && !semFiltro ? manifesto.saida : null;
  const pede = filtrada ? [filtrada, 'mu'] : ['mu']; if (noite) pede.push(manifesto.lotacao.saida);
  const saida = await s.run({ x: t }, pede), l = noite ? saida[manifesto.lotacao.saida] : null;
  const mu = saida.mu, bruto = mu.data || await mu.getData();
  const f = filtrada ? saida[filtrada] : null, dados = f ? (f.data || await f.getData()) : bruto;
  return { dados, bruto, largura: mu.dims[3], altura: mu.dims[2], lot: l ? (l.data || await l.getData()) : null, largL: l ? l.dims[3] : 0, altL: l ? l.dims[2] : 0 };
}

// Confere o motor em recortes conhecidos antes de usar: o resultado tem que bater com o do programa. Com o filtro de presença
// são dois recortes: um de multidão (o filtro não pode tirar ninguém) e um sem ninguém (o filtro tem que tirar a contagem falsa).
async function conferir(s) {
  const ref = await (await fetch(aqui + 'modelo/' + manifesto.confere)).json();
  const casos = Array.isArray(ref.casos) ? ref.casos : [ref];
  let primeira = null, falha = null, bate = true;
  for (const c of casos) {
    const rgb = new Uint8Array(await (await fetch(aqui + 'modelo/' + c.entrada)).arrayBuffer());
    const L = c.lado, px = new Uint8ClampedArray(L * L * 4);
    for (let i = 0, j = 0; i < L * L; i++, j += 4) { px[j] = rgb[3 * i]; px[j + 1] = rgb[3 * i + 1]; px[j + 2] = rgb[3 * i + 2]; px[j + 3] = 255; }
    const r = await rodar(s, tensor(px, L, L));
    let soma = 0, bruta = 0;
    for (const v of r.dados) soma += v;
    for (const v of r.bruto) bruta += v;
    const escala = Math.max(c.soma, c.soma_sem_filtro === undefined ? 0 : c.soma_sem_filtro);
    if (!(Math.abs(soma - c.soma) <= 0.02 * escala) || (c.soma_sem_filtro !== undefined && !(Math.abs(bruta - c.soma_sem_filtro) <= 0.02 * c.soma_sem_filtro))) bate = false;
    const este = { soma, esperado: c.soma }, errou = !(Math.abs(soma - c.soma) <= 0.02 * escala);
    if (!primeira) primeira = este;
    if (errou && !falha) falha = este;
  }
  return { ...(falha || primeira), bate };
}

// Mede a velocidade deste computador: o tempo de um ladrilho inteiro (640 x 640 pontos). É dele que sai o tempo por foto.
async function medir(s) {
  const L = NUCLEO + 2 * MARGEM, px = new Uint8ClampedArray(L * L * 4).fill(118);
  await rodar(s, tensor(px, L, L));                       // a primeira vez num tamanho novo inclui a preparação
  const t0 = performance.now();
  await rodar(s, tensor(px, L, L));
  return performance.now() - t0;
}

async function iniciar(op) {
  // vários núcleos só quando o navegador libera (página isolada); o padrão deixa um núcleo livre para a tela
  nucleos = self.crossOriginIsolated ? Math.max(1, Math.min(8, op.nucleos || (navigator.hardwareConcurrency || 2) - 1)) : 1;
  ort.env.wasm.numThreads = nucleos;
  const modelo = await baixarModelo();
  diga({ tipo: 'preparando' });
  const tentativas = [];
  if (!op.semGpu && self.navigator && navigator.gpu) tentativas.push('webgpu');
  tentativas.push('wasm');
  let ultimoErro = '';
  for (const ep of tentativas) {
    try {
      if (ep === 'webgpu') {
        const adaptador = await navigator.gpu.requestAdapter();
        if (!adaptador) throw new Error('sem placa de vídeo disponível');
      }
      const s = await prazo(ort.InferenceSession.create(modelo, { executionProviders: [ep], graphOptimizationLevel: 'all' }), 90000, 'demorou demais para ligar');
      const c = await prazo(conferir(s), 90000, 'demorou demais na conferência');
      if (!c.bate) throw new Error(`conferência não bateu (${c.soma.toFixed(2)} contra ${c.esperado})`);
      const msLadrilho = await prazo(medir(s), 240000, 'demorou demais para medir a velocidade');
      sessao = s; modo = ep;
      diga({ tipo: 'pronto', modo, nucleos: ep === 'wasm' ? nucleos : 0, conferencia: c.soma, v: manifesto.v, msLadrilho, nucleo: NUCLEO, filtro: Boolean(manifesto.saida && manifesto.saida !== 'mu') });
      return;
    } catch (e) {
      ultimoErro = String(e && e.message || e);
      diga({ tipo: 'aviso', texto: (ep === 'webgpu' ? 'Placa de vídeo não usada: ' : 'Processador: ') + ultimoErro });
    }
  }
  throw new Error('o motor não ligou neste navegador: ' + ultimoErro);
}

const teto16 = v => Math.ceil(v / 16) * 16;

// Completa a moldura do ladrilho, na borda da foto, com o espelho da própria foto. Até a versão 0.7.0 a moldura era lisa, e a
// rede inventava gente nas primeiras linhas da foto. A foto ocupa as colunas l..r-1 e as linhas t..b-1 do ladrilho.
function espelhar(px, tw, th, l, t, r, b) {
  if (l === 0 && t === 0 && r === tw && b === th) return;
  const w = r - l, h = b - t, u = new Uint32Array(px.buffer, px.byteOffset, tw * th);
  const volta = (i, n) => { if (n === 1) return 0; const p = 2 * (n - 1); i = ((i % p) + p) % p; return i < n ? i : p - i; };
  for (let y = t; y < b; y++) {
    const o = y * tw;
    for (let x = 0; x < l; x++) u[o + x] = u[o + l + volta(x - l, w)];
    for (let x = r; x < tw; x++) u[o + x] = u[o + l + volta(x - l, w)];
  }
  for (let y = 0; y < th; y++) {
    if (y >= t && y < b) continue;
    const de = (t + volta(y - t, h)) * tw;
    u.copyWithin(y * tw, de, de + tw);
  }
}

// Soma do mapa numa janela k x k em volta de cada célula (k ímpar; fora do mapa conta zero).
function somaJanela(dens, w, h, k) {
  const r = (k - 1) >> 1, tmp = new Float32Array(w * h), S = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w; let a = 0;
    for (let x = -r; x < w; x++) { if (x + r < w) a += dens[o + x + r]; if (x - r - 1 >= 0) a -= dens[o + x - r - 1]; if (x >= 0) tmp[o + x] = a; }
  }
  for (let x = 0; x < w; x++) {
    let a = 0;
    for (let y = -r; y < h; y++) { if (y + r < h) a += tmp[(y + r) * w + x]; if (y - r - 1 >= 0) a -= tmp[(y - r - 1) * w + x]; if (y >= 0) S[y * w + x] = a; }
  }
  return S;
}
// Piso de confiança: célula sem pelo menos "minimo" pessoa na janela em volta dela (uns 85 cm no chão) vira zero.
// É o que deixa a foto sem ninguém dar zero, em vez de somar restos espalhados. Devolve a soma que ficou.
function aplicarPiso(dens, w, h, k, minimo) {
  const S = somaJanela(dens, w, h, k);
  let soma = 0;
  for (let i = 0; i < dens.length; i++) { if (S[i] < minimo) dens[i] = 0; else soma += dens[i]; }
  return soma;
}
// Multidão apertada. Onde há mais de umas 2 pessoas por metro quadrado, uma cabeça encosta na outra e a rede conta a menos. Medido em 31/12 em nove
// pedaços de fotos reais do evento, contados a olho: até 2,2 por m² ela acerta; com 2,7 faltam uns 10%; com 3,3, 25%; com 3,6, 33%.
// A conta usa a lotação em volta de cada ponto (4,5 m) e acrescenta o que falta, no máximo 45%. Medido de dia: à noite entra também acertarNoite.
const APERTO = { desde: 2.2, inclina: 0.22, teto: 1.45, volta: 4.5 };
function acertarAperto(dens, w, h, metros) {        // metros: lado de uma célula no chão
  if (!(metros > 0.02 && metros < 1)) return 0;
  const k = Math.max(3, Math.round(APERTO.volta / metros) | 1), S = somaJanela(dens, w, h, k), r = (k - 1) >> 1, a = metros * metros;
  let mais = 0;
  for (let y = 0; y < h; y++) {
    const alt = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x; if (dens[i] <= 0) continue;
      const lot = S[i] / (alt * (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1) * a), c = Math.min(APERTO.teto, 1 + APERTO.inclina * (lot - APERTO.desde));
      if (c > 1) { mais += dens[i] * (c - 1); dens[i] *= c; }
    }
  }
  return mais;
}
// Multidão à noite (método de Jacobs: lotação x área). Com a foto escura ou tremida a rede não separa uma cabeça da outra e conta muito a menos. Uma
// terceira saída lê a lotação (pessoas por m²) pela aparência da multidão inteira, em volta de cada ponto (4,6 m), e a contagem ali sobe até ela.
// Só sobe onde a contagem já viu gente (pelo menos 0,35 por m²): árvore, prédio e rua vazia não ganham ninguém. Aprendida nas fotos de dia deste evento,
// escurecidas e tremidas de propósito, e conferida em 31/12 na foto das 19h31: em quatro pedaços contados a olho, 364 pessoas; antes 290, agora 346.
function acertarNoite(dens, w, h, metros, lot, wl, hl) {
  if (!(metros > 0.02 && metros < 1)) return 0;
  const m = manifesto.lotacao, k = Math.max(3, Math.round(4.5 / metros) | 1), r = (k - 1) >> 1, S = somaJanela(dens, w, h, k), kl = Math.max(3, Math.round(4.6 / metros / 2 - 0.5) | 1), rl = (kl - 1) >> 1, L = somaJanela(lot, wl, hl, kl), a = metros * metros;
  const vao = (i, n, q) => Math.min(n - 1, i + q) - Math.max(0, i - q) + 1;
  let mais = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (dens[i] <= 0) continue;
    const e = S[i] / (vao(y, h, r) * vao(x, w, r) * a); if (e < m.minimo) continue;
    const xl = Math.min(wl - 1, x >> 1), yl = Math.min(hl - 1, y >> 1), j = Math.min(m.teto_lotacao, L[yl * wl + xl] / (vao(yl, hl, rl) * vao(xl, wl, rl)));
    if (!(j > 1 && j > e)) continue;
    const c = Math.min(m.teto, (e + Math.min(1, j - 1) * (j - e)) / e);
    mais += dens[i] * (c - 1); dens[i] *= c;
  }
  return mais;
}
// Gente espalhada à noite: a rede perde uma parte de quem anda sozinho na rua e na faixa de pedestre. Conferido por cabeça em 31/12 em 14 pedaços das fotos
// das 20h30: com menos de 1 pessoa por m² ela via 232 de 271. Acréscimo de 20% até 0,9 por m², que some em 1,9. Com ele, os 14 pedaços: 884 a olho, 870 aqui.
function acertarEspalhada(dens, w, h, metros) {
  const m = manifesto.espalhada; if (!m || !(metros > 0.02 && metros < 1)) return 0;
  const k = Math.max(3, Math.round(4.5 / metros) | 1), r = (k - 1) >> 1, S = somaJanela(dens, w, h, k), a = metros * metros;
  const vao = (i, n) => Math.min(n - 1, i + r) - Math.max(0, i - r) + 1;
  let mais = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (dens[i] <= 0) continue;
    const e = S[i] / (vao(y, h) * vao(x, w) * a); if (e < m.minimo || e >= m.ate) continue;
    const c = m.ganho * Math.min(1, (m.ate - e) / (m.ate - m.cheio)); mais += dens[i] * c; dens[i] *= 1 + c;
  }
  return mais;
}
// Marcações: cada mancha separada do mapa (depois do piso) vira uma marcação no centro dela, com as pessoas que a mancha soma.
// Gente espalhada dá manchas de cerca de uma pessoa; multidão fechada dá uma mancha grande, que a tela mostra só no mapa de calor.
// Devolve [x, y, pessoas, ...] em pontos da foto original.
function marcar(dens, w, h, cel) {
  const visto = new Uint8Array(w * h), pilha = new Int32Array(w * h), pts = [];
  for (let i0 = 0; i0 < dens.length; i0++) {
    if (dens[i0] <= 0 || visto[i0]) continue;
    let topo = 0, sx = 0, sy = 0, sm = 0;
    pilha[topo++] = i0; visto[i0] = 1;
    while (topo) {
      const i = pilha[--topo], x = i % w, y = (i - x) / w, v = dens[i];
      sx += v * x; sy += v * y; sm += v;
      for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) {
        const j = b * w + a;
        if (!visto[j] && dens[j] > 0) { visto[j] = 1; pilha[topo++] = j; }
      }
    }
    if (sm >= 0.3) pts.push((sx / sm + 0.5) * cel, (sy / sm + 0.5) * cel, sm);
  }
  return new Float32Array(pts);
}

// Recontagem conferida (op.conferir = quantas vezes contar cada ladrilho, de 2 a 8): a cada vez o ladrilho entra de um jeito diferente
// (espelhado, de cabeça para baixo, deitado), e vale a média. Gente isolada que o motor deixa passar numa vez costuma aparecer na outra, e
// o objeto que só engana de um lado perde peso. Marcação vista em metade das vezes ou menos sai como dúvida, para o operador olhar.
function virar(px, w, h, k) {                        // k: 1 espelha na horizontal, 2 na vertical, 4 troca linhas por colunas (somados)
  const de = new Uint32Array(px.buffer, px.byteOffset, w * h), W = k & 4 ? h : w, H = k & 4 ? w : h, para = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = k & 4 ? y : x, v = k & 4 ? x : y;
    para[y * W + x] = de[(k & 2 ? h - 1 - v : v) * w + (k & 1 ? w - 1 - u : u)];
  }
  return { px: new Uint8ClampedArray(para.buffer), w: W, h: H };
}
const ORDEM = [0, 1, 4, 6, 5, 7, 2, 3];          // primeiro os jeitos que mais ajudaram com gente espalhada vista de cima (medido em 30/12)
// O valor da célula (x, y) do ladrilho original, no resultado do ladrilho virado.
function daVirada(r, x, y, w, h, k) {                // w, h: tamanho do mapa do ladrilho original, em células
  const u = k & 1 ? w - 1 - x : x, v = k & 2 ? h - 1 - y : y;
  return k & 4 ? u * r.largura + v : v * r.largura + u;
}
function duvidosas(pts, mapas, w, h, cel) {
  const r = new Uint8Array(pts.length / 3), S = mapas.map(m => somaJanela(m, w, h, 9));
  for (let i = 0; i < r.length; i++) {
    const x = Math.min(w - 1, Math.floor(pts[3 * i] / cel)), y = Math.min(h - 1, Math.floor(pts[3 * i + 1] / cel)), o = y * w + x;
    r[i] = S.filter(m => m[o] >= 0.15).length <= mapas.length / 2 ? 1 : 0;
  }
  return r;
}

// op.fator: quantos pontos da foto original viram um ponto na escala padrão (maior que 1 reduz a foto; menor que 1 amplia).
async function contar(id, imagem, op) {
  const W = imagem.width, H = imagem.height;
  let fator = op && op.fator > 0 ? op.fator : 1;
  if (Math.abs(fator - 1) < 0.04) fator = 1;
  const usar = op && op.ladrilhos ? op.ladrilhos : null;            // quais ladrilhos contar (os que tocam a área de público); sem isso, todos
  const Wc = Math.max(16, Math.round(W / fator)), Hc = Math.max(16, Math.round(H / fator));      // tamanho da foto na escala padrão
  const fx = W / Wc, fy = H / Hc;
  const wd = Math.ceil(Wc / CEL), hd = Math.ceil(Hc / CEL);
  const dens = new Float32Array(wd * hd);
  const temFiltro = Boolean(manifesto.saida && manifesto.saida !== 'mu') && !(op && op.semFiltro);
  const vezes = op && op.conferir ? Math.max(2, Math.min(8, Number(op.conferir) || 2)) : 1, conf = vezes > 1, mapas = conf ? Array.from({ length: vezes }, () => new Float32Array(wd * hd)) : null;
  const noite = Boolean(manifesto.lotacao && op && op.noite), wl = Math.ceil(Wc / 16), hl = Math.ceil(Hc / 16), lot = noite ? new Float32Array(wl * hl) : null;
  const densB = temFiltro ? new Float32Array(wd * hd) : null;            // a contagem sem o filtro, só para dizer quanto ele tirou
  const nx = Math.ceil(Wc / NUCLEO), ny = Math.ceil(Hc / NUCLEO);
  if (usar && usar.length !== nx * ny) throw new Error('a lista de ladrilhos não bate com o tamanho da foto');
  let total = 0;
  for (let i = 0; i < nx * ny; i++) if (!usar || usar[i]) total += vezes;
  const tela = new OffscreenCanvas(NUCLEO + 2 * MARGEM, NUCLEO + 2 * MARGEM);
  const ctx = tela.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const t0 = performance.now();
  let feito = 0, soma = 0;
  parar = false;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (parar) { imagem.close && imagem.close(); diga({ tipo: 'parado', id }); return; }
      if (usar && !usar[iy * nx + ix]) continue;
      const x0 = ix * NUCLEO, y0 = iy * NUCLEO;
      const cw = Math.min(NUCLEO, Wc - x0), ch = Math.min(NUCLEO, Hc - y0);
      const tw = teto16(cw) + 2 * MARGEM, th = teto16(ch) + 2 * MARGEM;
      // o pedaço da foto (na escala padrão) que cabe neste ladrilho, com a margem em volta; fora da foto entra o espelho dela
      const ax = Math.max(0, x0 - MARGEM), ay = Math.max(0, y0 - MARGEM);
      const bx = Math.min(Wc, x0 - MARGEM + tw), by = Math.min(Hc, y0 - MARGEM + th);
      ctx.drawImage(imagem, ax * fx, ay * fy, (bx - ax) * fx, (by - ay) * fy, ax - (x0 - MARGEM), ay - (y0 - MARGEM), bx - ax, by - ay);
      const px = ctx.getImageData(0, 0, tw, th).data;
      espelhar(px, tw, th, ax - (x0 - MARGEM), ay - (y0 - MARGEM), bx - (x0 - MARGEM), by - (y0 - MARGEM));
      const r = await rodar(sessao, tensor(px, tw, th), !temFiltro, noite);
      const m = MARGEM / CEL, cwd = Math.ceil(cw / CEL), chd = Math.ceil(ch / CEL);
      for (let yy = 0; yy < chd; yy++) {
        const o = (y0 / CEL + yy) * wd + x0 / CEL, d = (m + yy) * r.largura + m;
        for (let xx = 0; xx < cwd; xx++) { const v = r.dados[d + xx]; dens[o + xx] = v; soma += v; }
        if (densB) for (let xx = 0; xx < cwd; xx++) densB[o + xx] = r.bruto[d + xx];
      }
      const mL = MARGEM / 16, cl = Math.ceil(cw / 16), hL = Math.ceil(ch / 16);
      if (lot) for (let yy = 0; yy < hL; yy++) for (let xx = 0; xx < cl; xx++) lot[(y0 / 16 + yy) * wl + x0 / 16 + xx] = r.lot[(mL + yy) * r.largL + mL + xx];
      for (let n = 1; n < vezes; n++) {
        const k = (op.ordem || ORDEM)[n];
        feito++;
        diga({ tipo: 'andamento', id, feito, total, soma, ms: performance.now() - t0 });
        if (parar) { imagem.close && imagem.close(); diga({ tipo: 'parado', id }); return; }
        const q = virar(px, tw, th, k), v = await rodar(sessao, tensor(q.px, q.w, q.h), !temFiltro, noite);
        if (lot) for (let yy = 0; yy < hL; yy++) for (let xx = 0; xx < cl; xx++) {
          const o = (y0 / 16 + yy) * wl + x0 / 16 + xx; lot[o] += (v.lot[daVirada({ largura: v.largL }, mL + xx, mL + yy, r.largL, r.altL, k)] - lot[o]) / (n + 1);
        }
        for (let yy = 0; yy < chd; yy++) {
          const o = (y0 / CEL + yy) * wd + x0 / CEL;
          for (let xx = 0; xx < cwd; xx++) {
            const c = daVirada(v, m + xx, m + yy, r.largura, r.altura, k), a = dens[o + xx], b = v.dados[c], media = a + (b - a) / (n + 1);
            if (n === 1) mapas[0][o + xx] = a;
            mapas[n][o + xx] = b; dens[o + xx] = media; soma += media - a;
            if (densB) densB[o + xx] += (v.bruto[c] - densB[o + xx]) / (n + 1);
          }
        }
      }
      feito++;
      diga({ tipo: 'andamento', id, feito, total, soma, ms: performance.now() - t0 });
    }
  }
  imagem.close && imagem.close();
  const bruta = soma, k = manifesto.janela;
  soma = aplicarPiso(dens, wd, hd, k, manifesto.piso);
  const semFiltro = densB ? aplicarPiso(densB, wd, hd, k, manifesto.piso) : soma;      // o que a contagem daria sem o filtro de presença
  const aperto = acertarAperto(dens, wd, hd, op && op.gsd > 0 ? op.gsd * CEL * fx : 0); soma += aperto;
  let escuro = lot ? acertarNoite(dens, wd, hd, op.gsd > 0 ? op.gsd * CEL * fx : 0, lot, wl, hl) : 0; if (lot) escuro += acertarEspalhada(dens, wd, hd, op.gsd > 0 ? op.gsd * CEL * fx : 0); soma += escuro;
  const pts = marcar(dens, wd, hd, CEL * fx);
  const duv = conf ? duvidosas(pts, mapas, wd, hd, CEL * fx) : null;
  diga({ tipo: 'contada', id, conferida: conf ? vezes : 0, duv, soma, bruta, aperto, escuro, semFiltro: semFiltro + aperto + escuro, filtro: temFiltro, wd, hd, cel: CEL * fx, fator: fx, nx, ny, ladrilhos: total / vezes, dens, pts, modo, v: manifesto.v, ms: performance.now() - t0 }, [dens.buffer, pts.buffer]);
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.tipo === 'iniciar') await iniciar(m.opcoes || {});
    else if (m.tipo === 'contar') await contar(m.id, m.imagem, m.opcoes || {});
    else if (m.tipo === 'parar') parar = true;
  } catch (erro) {
    diga({ tipo: 'erro', id: m.id, texto: String(erro && erro.message || erro) });
  }
};
