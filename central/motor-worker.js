// Motor de contagem (DM-Count, licença MIT) dentro do navegador.
// Roda fora da tela principal, para a página não travar enquanto conta.
// A foto é contada em ladrilhos; a soma do mapa de densidade é o número de pessoas.
import * as ort from './ort/ort.webgpu.min.mjs';

const MEDIA = [0.485, 0.456, 0.406], DESVIO = [0.229, 0.224, 0.225];
const COR_MEDIA = 'rgb(124,116,104)';      // vira zero depois de normalizar: serve de moldura neutra na borda da foto
const NUCLEO = 512, MARGEM = 64;           // em pixels, múltiplos de 16
const PARTES = ['dmcount_nwpu.1.bin', 'dmcount_nwpu.2.bin', 'dmcount_nwpu.3.bin'];
const aqui = new URL('./', import.meta.url).href;

ort.env.wasm.wasmPaths = aqui + 'ort/';
ort.env.logLevel = 'error';
let nucleos = 1;
const prazo = (promessa, ms, texto) => Promise.race([promessa, new Promise((_, falha) => setTimeout(() => falha(new Error(texto)), ms))]);

let sessao = null, modo = '', parar = false;
const diga = (m, transf) => self.postMessage(m, transf || []);

async function baixarModelo() {
  let total = 0, feito = 0;
  const pedacos = [];
  for (const nome of PARTES) {
    const r = await fetch(aqui + 'modelo/' + nome);
    if (!r.ok) throw new Error('não consegui baixar o motor (' + r.status + ')');
    total += Number(r.headers.get('content-length')) || 28667299;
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

async function rodar(s, t) {
  const saida = await s.run({ x: t });
  const mu = saida.mu;
  const dados = mu.data || await mu.getData();
  return { dados, largura: mu.dims[3], altura: mu.dims[2] };
}

// Confere o motor num recorte conhecido antes de usar: o resultado tem que bater com o do programa.
async function conferir(s) {
  const ref = await (await fetch(aqui + 'modelo/confere.json')).json();
  const rgb = new Uint8Array(await (await fetch(aqui + 'modelo/' + ref.entrada)).arrayBuffer());
  const L = ref.lado, px = new Uint8ClampedArray(L * L * 4);
  for (let i = 0, j = 0; i < L * L; i++, j += 4) { px[j] = rgb[3 * i]; px[j + 1] = rgb[3 * i + 1]; px[j + 2] = rgb[3 * i + 2]; px[j + 3] = 255; }
  const r = await rodar(s, tensor(px, L, L));
  let soma = 0;
  for (const v of r.dados) soma += v;
  return { soma, esperado: ref.soma, bate: Math.abs(soma - ref.soma) <= 0.02 * ref.soma };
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
      sessao = s; modo = ep;
      diga({ tipo: 'pronto', modo, nucleos: ep === 'wasm' ? nucleos : 0, conferencia: c.soma });
      return;
    } catch (e) {
      ultimoErro = String(e && e.message || e);
      diga({ tipo: 'aviso', texto: (ep === 'webgpu' ? 'Placa de vídeo não usada: ' : 'Processador: ') + ultimoErro });
    }
  }
  throw new Error('o motor não ligou neste navegador: ' + ultimoErro);
}

const teto16 = v => Math.ceil(v / 16) * 16;

async function contar(id, imagem) {
  const W = imagem.width, H = imagem.height;
  const w8 = Math.ceil(W / 8), h8 = Math.ceil(H / 8);
  const dens = new Float32Array(w8 * h8);
  const nx = Math.ceil(W / NUCLEO), ny = Math.ceil(H / NUCLEO), total = nx * ny;
  const tela = new OffscreenCanvas(NUCLEO + 2 * MARGEM, NUCLEO + 2 * MARGEM);
  const ctx = tela.getContext('2d', { willReadFrequently: true });
  const t0 = performance.now();
  let feito = 0, soma = 0;
  parar = false;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (parar) { imagem.close && imagem.close(); diga({ tipo: 'parado', id }); return; }
      const x0 = ix * NUCLEO, y0 = iy * NUCLEO;
      const cw = Math.min(NUCLEO, W - x0), ch = Math.min(NUCLEO, H - y0);
      const tw = teto16(cw) + 2 * MARGEM, th = teto16(ch) + 2 * MARGEM;
      ctx.fillStyle = COR_MEDIA; ctx.fillRect(0, 0, tw, th);
      const sx = Math.max(0, x0 - MARGEM), sy = Math.max(0, y0 - MARGEM);
      const ex = Math.min(W, x0 - MARGEM + tw), ey = Math.min(H, y0 - MARGEM + th);
      ctx.drawImage(imagem, sx, sy, ex - sx, ey - sy, sx - (x0 - MARGEM), sy - (y0 - MARGEM), ex - sx, ey - sy);
      const px = ctx.getImageData(0, 0, tw, th).data;
      const r = await rodar(sessao, tensor(px, tw, th));
      const m8 = MARGEM / 8, cw8 = Math.ceil(cw / 8), ch8 = Math.ceil(ch / 8);
      for (let yy = 0; yy < ch8; yy++) {
        const o = (y0 / 8 + yy) * w8 + x0 / 8, d = (m8 + yy) * r.largura + m8;
        for (let xx = 0; xx < cw8; xx++) { const v = r.dados[d + xx]; dens[o + xx] = v; soma += v; }
      }
      feito++;
      diga({ tipo: 'andamento', id, feito, total, soma, ms: performance.now() - t0 });
    }
  }
  imagem.close && imagem.close();
  diga({ tipo: 'contada', id, soma, w8, h8, dens, modo, ms: performance.now() - t0 }, [dens.buffer]);
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.tipo === 'iniciar') await iniciar(m.opcoes || {});
    else if (m.tipo === 'contar') await contar(m.id, m.imagem);
    else if (m.tipo === 'parar') parar = true;
  } catch (erro) {
    diga({ tipo: 'erro', id: m.id, texto: String(erro && erro.message || erro) });
  }
};
