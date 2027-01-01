// Planta do evento e encaixe das fotos nela.
// A planta está em metros: s ao longo da avenida (zero na borda do público junto à R. Haddock Lobo),
// t através dela (positivo no lado MASP). O GPS de cada foto é levado para (s, t) pelo eixo real da avenida.

const PASSO = 0.5;                 // metros por célula da grade de rótulos
export const CELULA = 2;           // metros: o lado do quadradinho que decide qual foto vale em cada pedaço de chão
const T_MAX = 30;                  // a malha de quadrantes vai de t = +30 a t = -30
const RAD = Math.PI / 180;
export const DIAG_35MM = 43.2666;         // diagonal do quadro de 35 mm, em milímetros

// Câmeras que o sistema conhece, para a tabela de pontos e o tempo de contagem (tamanho da foto normal, de 20 ou 25 megapixels).
export const CAMERAS = {
  mavic3: { nome: 'Mavic 3 Pro', lente: 24, largura: 5280, altura: 3956, focal_35mm: 24, modelo: 'L2D-20c' },
  mavic4: { nome: 'Mavic 4 Pro', lente: 28, largura: 6144, altura: 4096, focal_35mm: 28, modelo: 'L3D-100c' },
  mavic2: { nome: 'Mavic 2 Pro', lente: 28, largura: 5472, altura: 3648, focal_35mm: 28, modelo: 'L1D-20c' },
  mini5: { nome: 'Mini 5 Pro', lente: 24, largura: 8192, altura: 6144, focal_35mm: 24, modelo: 'FC9313' },          // em 50 MP; em 12 MP a foto tem metade do detalhe
};
// O quanto a câmera abre: metros de chão que o lado maior da foto cobre para cada metro de altura.
// Mavic 4 Pro (câmera L3D-100c, foto 3:2): vale o ângulo do fabricante (72° na diagonal) e a lente gravada na foto (14,45 mm num sensor
// de 17,3 mm); pela distância equivalente (28 mm num quadro 4:3) a conta daria 3% a mais.
// Mavic 2 Pro (câmera L1D-20c, foto 3:2): lente de 10,26 mm num sensor de 13,2 mm; o ângulo do fabricante ("cerca de 77°") daria 3% a mais.
// As outras: distância equivalente, quadro 4:3.
const ABERTURAS = [[/L3D-100c/i, 1.203], [/L1D-20c/i, 1.285]];
export function aberturaDaLente(d) {
  const f = d.focal_35mm || 24, W = Math.max(d.largura || 0, d.altura || 0), H = Math.min(d.largura || 0, d.altura || 0);
  const propria = Math.abs(f - 28) < 1 && ABERTURAS.find(([m]) => m.test(d.modelo || ''));
  if (propria) { const forma = H ? W / H : 1.5; return forma < 1.45 ? propria[1] / 1.5 * forma : propria[1]; }          // foto cortada em 4:3 guarda a altura do quadro
  return DIAG_35MM * 0.8 / f;
}
export const TOLERANCIA_PADRAO = 5; // metros de folga na lateral, para o erro do GPS não tirar gente da borda
// O motor marca cabeças, e a cabeça fica uns 1,6 m acima do chão. Na foto ela aparece um pouco mais longe do centro do que os pés
// (0,7 m a 31 m do centro, voando a 70 m). Sem acertar isso, quem está na emenda entre duas fotos sumiria das duas.
const ALTURA_CABECA = 1.6;

export async function carregarPlanta(base) {
  const pegar = async nome => {
    const r = await fetch(new URL(nome, base));
    if (!r.ok) throw new Error('não consegui ler ' + nome + ' (' + r.status + ')');
    return r.json();
  };
  const [mapa, geo] = await Promise.all([pegar('mapa_base.json'), pegar('georef.json')]);
  return montarPlanta(mapa, geo);
}

export function montarPlanta(mapa, geo) {
  const linhas = mapa.malha.linhas, colunas = mapa.malha.colunas, lado = mapa.malha.lado_m;
  const comprimento = colunas * lado;

  // ---- partes (pedaço de um quadrante dentro de uma quadra), na mesma ordem usada pelo painel
  const partes = [], indice = new Map();
  const chave = (col, lin, setor) => (col * 8 + lin) * 32 + setor;
  for (const q of mapa.quadrantes) for (const p of q.partes) {
    const lin = linhas.indexOf(q.lin);
    indice.set(chave(q.col, lin, p.setor), partes.length);
    partes.push({ quadrante: q.id, col: q.col, lin, setor: p.setor, area: p.area });
  }
  const noQuadrante = new Map();           // quadrante -> primeira parte dele (para pedaços pequenos demais para ter parte própria)
  partes.forEach((p, i) => { const k = p.col * 8 + p.lin; if (!noQuadrante.has(k)) noQuadrante.set(k, i); });

  // ---- grade de rótulos: para cada célula de 0,5 m, a parte que ela ocupa (0 = fora do público)
  const ns = Math.round(comprimento / PASSO), nt = Math.round(2 * T_MAX / PASSO);
  const rotulo = new Uint16Array(ns * nt);
  for (const s of mapa.setores) {
    const pol = s.poligono, n = pol.length;
    let tMin = Infinity, tMax = -Infinity;
    for (const [, t] of pol) { if (t < tMin) tMin = t; if (t > tMax) tMax = t; }
    const j0 = Math.max(0, Math.floor((tMin + T_MAX) / PASSO)), j1 = Math.min(nt - 1, Math.ceil((tMax + T_MAX) / PASSO));
    for (let j = j0; j <= j1; j++) {
      const t = -T_MAX + (j + 0.5) * PASSO, cortes = [];
      for (let k = 0; k < n; k++) {
        const [s1, t1] = pol[k], [s2, t2] = pol[(k + 1) % n];
        if ((t1 > t) !== (t2 > t)) cortes.push(s1 + (t - t1) * (s2 - s1) / (t2 - t1));
      }
      cortes.sort((a, b) => a - b);
      const lin = Math.min(linhas.length - 1, Math.floor((T_MAX - t) / lado));
      for (let c = 0; c + 1 < cortes.length; c += 2) {
        const i0 = Math.max(0, Math.ceil(cortes[c] / PASSO - 0.5)), i1 = Math.min(ns - 1, Math.floor(cortes[c + 1] / PASSO - 0.5));
        for (let i = i0; i <= i1; i++) {
          if (rotulo[j * ns + i]) continue;
          const col = Math.floor((i + 0.5) * PASSO / lado) + 1;
          let p = indice.get(chave(col, lin, s.id));
          if (p === undefined) p = noQuadrante.get(col * 8 + lin);
          if (p !== undefined) rotulo[j * ns + i] = p + 1;
        }
      }
    }
  }
  const areaGrade = new Float32Array(partes.length), cs = new Float64Array(partes.length), ct = new Float64Array(partes.length);
  const caixa = new Float32Array(partes.length * 4);           // por parte: s mínimo, s máximo, t mínimo, t máximo (o retângulo que a contém)
  for (let k = 0; k < partes.length; k++) { caixa[4 * k] = caixa[4 * k + 2] = Infinity; caixa[4 * k + 1] = caixa[4 * k + 3] = -Infinity; }
  for (let j = 0; j < nt; j++) for (let i = 0; i < ns; i++) {
    const r = rotulo[j * ns + i];
    if (!r) continue;
    areaGrade[r - 1] += PASSO * PASSO; cs[r - 1] += (i + 0.5) * PASSO; ct[r - 1] += -T_MAX + (j + 0.5) * PASSO;
    const o = 4 * (r - 1), s0 = i * PASSO, t0 = -T_MAX + j * PASSO;
    if (s0 < caixa[o]) caixa[o] = s0; if (s0 + PASSO > caixa[o + 1]) caixa[o + 1] = s0 + PASSO;
    if (t0 < caixa[o + 2]) caixa[o + 2] = t0; if (t0 + PASSO > caixa[o + 3]) caixa[o + 3] = t0 + PASSO;
  }
  partes.forEach((p, i) => { const n = areaGrade[i] / (PASSO * PASSO) || 1; p.s = cs[i] / n; p.t = ct[i] / n; });

  // A mesma grade com folga lateral: quem está até `tol` metros para fora da borda entra na parte mais próxima.
  const comFolga = new Map();
  function gradeComFolga(tol) {
    const k = Math.max(0, Math.round(tol / PASSO));
    if (comFolga.has(k)) return comFolga.get(k);
    const g = new Uint16Array(rotulo);
    for (let i = 0; i < ns && k; i++) {
      for (let j = 0; j < nt; j++) {
        if (rotulo[j * ns + i]) continue;
        for (let a = 1; a <= k; a++) {
          const baixo = j - a >= 0 ? rotulo[(j - a) * ns + i] : 0, cima = j + a < nt ? rotulo[(j + a) * ns + i] : 0;
          if (baixo || cima) { g[j * ns + i] = baixo || cima; break; }
        }
      }
    }
    // A mesma folga nas duas pontas da avenida, no sentido do comprimento: com 3 m de erro do GPS, a grade do palco caía fora do setor.
    for (let j = 0; j < nt && k; j++) {
      const o = j * ns; let a = 0, b = ns - 1;
      while (a < ns && !rotulo[o + a]) a++;
      while (b >= 0 && !rotulo[o + b]) b--;
      if (a < 2 * k + 10 && a < ns) for (let i = Math.max(0, a - k); i < a; i++) if (!g[o + i]) g[o + i] = rotulo[o + a];
      if (b > ns - 2 * k - 10 && b >= 0) for (let i = b + 1; i <= Math.min(ns - 1, b + k); i++) if (!g[o + i]) g[o + i] = rotulo[o + b];
    }
    comFolga.set(k, g);
    return g;
  }

  // Quadradinhos de 2 m, para juntar as fotos sem contar ninguém duas vezes: de cada um, a parte da planta a que pertence (com a folga) e a área de público.
  const nc = Math.ceil(ns * PASSO / CELULA), nl = Math.round(2 * T_MAX / CELULA), porCelula = CELULA / PASSO, guardaCel = new Map();
  function celulas(tol) {
    const chaveC = Math.max(0, Math.round(tol / PASSO));
    if (guardaCel.has(chaveC)) return guardaCel.get(chaveC);
    const g = gradeComFolga(tol), parte = new Uint16Array(nc * nl), area = new Float32Array(nc * nl);
    for (let l = 0; l < nl; l++) for (let c = 0; c < nc; c++) {
      const votos = new Map(); let n = 0;
      for (let b = 0; b < porCelula; b++) for (let a = 0; a < porCelula; a++) {
        const i = c * porCelula + a, j = l * porCelula + b; if (i >= ns || j >= nt) continue;
        const q = g[j * ns + i]; if (rotulo[j * ns + i]) n++; if (q) votos.set(q, (votos.get(q) || 0) + (rotulo[j * ns + i] ? 5 : 1));
      }
      let m = 0; for (const [q, v] of votos) if (v > m) { m = v; parte[l * nc + c] = q; }
      area[l * nc + c] = n * PASSO * PASSO;
    }
    const x = { nc, nl, parte, area }; guardaCel.set(chaveC, x); return x;
  }

  // ---- eixo real da avenida, em metros num plano local
  const lat0 = geo.eixo.reduce((a, p) => a + p[0], 0) / geo.eixo.length, lon0 = geo.eixo.reduce((a, p) => a + p[1], 0) / geo.eixo.length;
  const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F), sen = Math.sin(lat0 * RAD);
  const raioM = A * (1 - E2) / Math.pow(1 - E2 * sen * sen, 1.5), raioN = A / Math.sqrt(1 - E2 * sen * sen);
  const kx = RAD * raioN * Math.cos(lat0 * RAD), ky = RAD * raioM;
  const paraXY = (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky];
  const paraGps = (x, y) => [lat0 + y / ky, lon0 + x / kx];
  // nós em ordem crescente de d (da Consolação para o Paraíso), com d = 0 no nó indicado
  const nos = geo.eixo.map(p => paraXY(p[0], p[1])).reverse();
  const zero = geo.eixo.length - 1 - geo.no_zero;
  const dNo = new Float64Array(nos.length);
  for (let i = zero + 1; i < nos.length; i++) dNo[i] = dNo[i - 1] + Math.hypot(nos[i][0] - nos[i - 1][0], nos[i][1] - nos[i - 1][1]);
  for (let i = zero - 1; i >= 0; i--) dNo[i] = dNo[i + 1] - Math.hypot(nos[i][0] - nos[i + 1][0], nos[i][1] - nos[i + 1][1]);
  const trechos = [];
  for (let i = 0; i + 1 < nos.length; i++) {
    const L = dNo[i + 1] - dNo[i];
    trechos.push({ x: nos[i][0], y: nos[i][1], ux: (nos[i + 1][0] - nos[i][0]) / L, uy: (nos[i + 1][1] - nos[i][1]) / L, L, d: dNo[i] });
  }

  // (x, y) local -> d ao longo do eixo e afastamento lateral (positivo à esquerda de quem vai para o Paraíso: lado MASP)
  function xyParaEixo(x, y) {
    let melhor = Infinity, d = 0, lateral = 0;
    for (let i = 0; i < trechos.length; i++) {
      const tr = trechos[i], px = x - tr.x, py = y - tr.y;
      let a = px * tr.ux + py * tr.uy;
      if (i > 0 && a < 0) a = 0;
      if (i < trechos.length - 1 && a > tr.L) a = tr.L;
      const qx = px - a * tr.ux, qy = py - a * tr.uy, dist = qx * qx + qy * qy;
      if (dist < melhor) { melhor = dist; d = tr.d + a; lateral = tr.ux * py - tr.uy * px; }
    }
    return [d, lateral];
  }
  function eixoParaXY(d, lateral) {
    let i = 0;
    while (i < trechos.length - 1 && d > trechos[i].d + trechos[i].L) i++;
    const tr = trechos[i], a = d - tr.d;
    return [tr.x + a * tr.ux - lateral * tr.uy, tr.y + a * tr.uy + lateral * tr.ux];
  }
  function azimuteEm(d) {                 // direção do eixo, em graus a partir do norte, no sentido Paraíso
    let i = 0;
    while (i < trechos.length - 1 && d > trechos[i].d + trechos[i].L) i++;
    return (Math.atan2(trechos[i].ux, trechos[i].uy) / RAD + 360) % 360;
  }

  // d no terreno <-> s na planta, por trechos entre as ruas de controle
  const ctl = geo.controle.map(c => [c[0], c[1]]);
  const antes = geo.inclinacao_antes || 1, depois = geo.inclinacao_depois || 1;
  function sDeD(d) {
    if (d <= ctl[0][0]) return ctl[0][1] + (d - ctl[0][0]) * antes;
    const u = ctl[ctl.length - 1];
    if (d >= u[0]) return u[1] + (d - u[0]) * depois;
    let i = 0;
    while (d > ctl[i + 1][0]) i++;
    return ctl[i][1] + (d - ctl[i][0]) * (ctl[i + 1][1] - ctl[i][1]) / (ctl[i + 1][0] - ctl[i][0]);
  }
  function dDeS(s) {
    if (s <= ctl[0][1]) return ctl[0][0] + (s - ctl[0][1]) / antes;
    const u = ctl[ctl.length - 1];
    if (s >= u[1]) return u[0] + (s - u[1]) / depois;
    let i = 0;
    while (s > ctl[i + 1][1]) i++;
    return ctl[i][0] + (s - ctl[i][1]) * (ctl[i + 1][0] - ctl[i][0]) / (ctl[i + 1][1] - ctl[i][1]);
  }

  const gpsParaPlanta = (lat, lon) => { const [x, y] = paraXY(lat, lon), [d, t] = xyParaEixo(x, y); return { s: sDeD(d), t, d }; };
  const plantaParaGps = (s, t) => { const [x, y] = eixoParaXY(dDeS(s), t); return paraGps(x, y); };

  return {
    mapa, geo, partes, linhas, colunas, lado, comprimento, ns, nt, passo: PASSO, tMax: T_MAX, rotulo, areaGrade, gradeComFolga, celulas,
    paraXY, paraGps, xyParaEixo, eixoParaXY, sDeD, dDeS, azimuteEm, gpsParaPlanta, plantaParaGps,
    caixa, setores: mapa.setores,
  };
}

// Onde a foto caiu: quadra, distância do começo e lado. Para mostrar ao operador.
export function ondeFica(planta, s, t) {
  const fora = s < -5 || s > planta.mapa.comprimento_m + 5 || Math.abs(t) > 45;
  const lado = t >= 0 ? 'MASP' : 'Al. Santos';
  const st = planta.setores.find(x => x.lado === lado && s >= x.s_ini && s <= x.s_fim);
  return { fora, lado, setor: st ? st.id : null, s, t };
}

// A posição e a escala da foto no terreno, a partir dos dados gravados nela.
// ajuste: { decolagem, ao_longo, atraves, giro } (metros, metros, metros, graus).
// Devolve { ok:false, motivo } quando falta algum dado.
export function poseDaFoto(planta, d, ajuste) {
  const aj = ajuste || {};
  if (d.latitude === null || d.longitude === null || d.latitude === undefined) return { ok: false, motivo: 'sem GPS' };
  if (d.altura_rel_m === null || d.altura_rel_m === undefined) return { ok: false, motivo: 'sem altura de voo' };
  if (!d.focal_35mm) return { ok: false, motivo: 'sem a distância focal da lente' };
  if (!d.largura || !d.altura) return { ok: false, motivo: 'sem o tamanho da imagem' };
  const giro = d.camera_direcao ?? d.voo_direcao ?? null;      // direção para onde aponta o alto da foto, em graus a partir do norte
  if (giro === null) return { ok: false, motivo: 'sem a direção da câmera' };
  const h = d.altura_rel_m + (aj.decolagem || 0);
  if (!(h > 5)) return { ok: false, motivo: 'altura de voo abaixo de 5 m' };
  const incl = d.camera_inclinacao === null || d.camera_inclinacao === undefined ? -90 : d.camera_inclinacao;
  const fora = 90 + incl;                                   // graus fora do prumo
  if (Math.abs(fora) > 20) return { ok: false, motivo: 'câmera inclinada demais para medir' };
  const W = d.largura, H = d.altura;
  const gsd = h * aberturaDaLente(d) / Math.max(W, H);   // metros por pixel
  const psi = (giro + (aj.giro || 0)) * RAD, cos = Math.cos(psi), sin = Math.sin(psi);
  const frente = h * Math.tan(fora * RAD);                  // câmera um pouco fora do prumo: o centro da foto anda para a frente
  const [x0, y0] = planta.paraXY(d.latitude, d.longitude);
  const ao = aj.ao_longo || 0, atr = aj.atraves || 0;
  const doPixel = (u, v, k) => {                            // k: 1 no chão; um pouco menos no plano das cabeças
    const xr = (u - W / 2) * gsd * k, yu = ((H / 2 - v) * gsd + frente) * k;
    const [dd, lat] = planta.xyParaEixo(x0 + xr * cos + yu * sin, y0 - xr * sin + yu * cos);
    return [planta.sDeD(dd) + ao, lat + atr];
  };
  const kCabeca = Math.max(0.5, (h - ALTURA_CABECA) / h);
  const paraPlanta = (u, v) => doPixel(u, v, 1), cabecaParaPlanta = (u, v) => doPixel(u, v, kCabeca);
  const noPixel = (s, t, k) => {
    const [x, y] = planta.eixoParaXY(planta.dDeS(s - ao), t - atr), e = x - x0, n = y - y0;
    return [W / 2 + (e * cos - n * sin) / (gsd * k), H / 2 - ((e * sin + n * cos) / k - frente) / gsd];
  };
  const paraPixel = (s, t) => noPixel(s, t, 1), cabecaParaPixel = (s, t) => noPixel(s, t, kCabeca);
  const [s, t] = paraPlanta(W / 2, H / 2);
  const cantos = [[0, 0], [W, 0], [W, H], [0, H]].map(([u, v]) => paraPlanta(u, v));
  return { ok: true, h, gsd, giro: giro + (aj.giro || 0), s, t, W, H, cantos, largura_m: W * gsd, altura_m: H * gsd, paraPlanta, cabecaParaPlanta, paraPixel, cabecaParaPixel };
}

// Junta o mapa de densidade em blocos de cerca de meio metro no chão. É o que fica guardado de cada foto.
// cel: quantos pontos da foto original cabem em cada célula do mapa (8 no motor antigo; no atual depende da escala da foto).
export function reduzir(dens, w8, h8, gsd, cel = 8) {
  // com a escala da foto: blocos de até meio metro; sem ela (foto sem GPS): o que couber em cerca de 250 blocos de lado
  const p = gsd ? Math.max(1, Math.min(16, Math.floor(0.5 / (cel * gsd) + 1e-9))) : Math.max(1, Math.ceil(Math.max(w8, h8) / 256));   // blocos de até meio metro
  const w = Math.ceil(w8 / p), h = Math.ceil(h8 / p), dados = new Float32Array(w * h);
  for (let y = 0; y < h8; y++) {
    const o = Math.floor(y / p) * w, l = y * w8;
    for (let x = 0; x < w8; x++) dados[o + Math.floor(x / p)] += dens[l + x];
  }
  return { w, h, p, lado: cel * p, dados };
}

// Leva a contagem da foto para a planta: quantas cabeças e quanta área caíram em cada parte.
// red: mapa reduzido ({ w, h, p, lado, dados }); cada bloco cobre "lado" pontos da foto (8*p nos mapas do motor antigo).
export function projetar(planta, pose, red, tolerancia) {
  const K = 8, lado = red.lado || 8 * red.p;
  const nx = Math.ceil(red.w / K) + 1, ny = Math.ceil(red.h / K) + 1;
  const S = new Float64Array(nx * ny), T = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const [s, t] = pose.cabecaParaPlanta((i * K + 0.5) * lado, (j * K + 0.5) * lado);
    S[j * nx + i] = s; T[j * nx + i] = t;
  }
  const { ns, nt, passo, tMax, rotulo } = planta, tol = tolerancia ?? TOLERANCIA_PADRAO, folga = planta.gradeComFolga(tol);
  const cab = new Float64Array(planta.partes.length), cob = new Float64Array(planta.partes.length);
  const tocadas = [], cel = new Map(), nc = Math.ceil(ns * passo / CELULA);
  for (let y = 0; y < red.h; y++) {
    const j = Math.floor(y / K), b = (y - j * K) / K;
    for (let x = 0; x < red.w; x++) {
      const i = Math.floor(x / K), a = (x - i * K) / K, o = j * nx + i;
      const s = (S[o] * (1 - a) + S[o + 1] * a) * (1 - b) + (S[o + nx] * (1 - a) + S[o + nx + 1] * a) * b;
      const t = (T[o] * (1 - a) + T[o + 1] * a) * (1 - b) + (T[o + nx] * (1 - a) + T[o + nx + 1] * a) * b;
      let gi = Math.floor(s / passo); const gj = Math.floor((t + tMax) / passo);
      if (gi < 0 && s >= -tol) gi = 0; else if (gi >= ns && s <= ns * passo + tol) gi = ns - 1;          // folga nas pontas, além da grade
      const naPonta = s < 0 || s >= ns * passo;
      if (gi < 0 || gi >= ns || gj < 0 || gj >= nt) continue;
      const g = gj * ns + gi, r = folga[g];
      if (!r) continue;
      if (cab[r - 1] === 0 && cob[r - 1] === 0) tocadas.push(r - 1);
      const gente = red.dados[y * red.w + x]; cab[r - 1] += gente;
      if (gente) { const q = Math.floor((t + tMax) / CELULA) * nc + Math.floor(gi * passo / CELULA); cel.set(q, (cel.get(q) || 0) + gente); }
      // área do bloco na planta: a do quadrilátero da malha, repartida entre os blocos dele
      if (rotulo[g] === r && !naPonta) {
        const ax = S[o + 1] - S[o], ay = T[o + 1] - T[o], bx = S[o + nx] - S[o], by = T[o + nx] - T[o];
        cob[r - 1] += Math.abs(ax * by - ay * bx) / (K * K);
      } else if (cob[r - 1] === 0) cob[r - 1] = 1e-9;     // só marca que a parte foi tocada pela folga
    }
  }
  tocadas.sort((p, q) => p - q);
  // A parte cabe inteira na foto? Conta de geometria: os quatro cantos do retângulo da parte caem dentro da imagem.
  // (A fração "vis" vem da soma dos blocos e oscila uns 10% numa parte pequena; para escolher a foto vale a geometria.)
  const dentro = (s, t) => { const [u, v] = pose.cabecaParaPixel(s, t); return u >= 0 && u <= pose.W && v >= 0 && v <= pose.H; };
  const cabe = i => { const c = planta.caixa, o = 4 * i; return dentro(c[o], c[o + 2]) && dentro(c[o + 1], c[o + 2]) && dentro(c[o], c[o + 3]) && dentro(c[o + 1], c[o + 3]); };
  return {
    idx: tocadas,
    cab: tocadas.map(i => Math.round(cab[i] * 100) / 100),
    vis: tocadas.map(i => Math.round(Math.min(1, cob[i] / planta.areaGrade[i]) * 1000) / 1000),
    int: tocadas.map(i => (cabe(i) ? 1 : 0)),
    g: guardarCelulas(planta, pose, cel, tol, dentro),
  };
}

// As pessoas da foto em quadradinhos de 2 m, e quanto de cada um aparece nela (0 a 4 quartos), num texto curto: dois caracteres por quadradinho.
const BASE = 90, NIVEIS = 5, FINO = 40;
function guardarCelulas(planta, pose, cel, tol, dentro) {
  const C = planta.celulas(tol), ss = pose.cantos.map(c => c[0]), c0 = Math.max(0, Math.floor(Math.min(...ss) / CELULA) - 2), c1 = Math.min(C.nc - 1, Math.ceil(Math.max(...ss) / CELULA) + 2);
  if (c1 < c0) return { c0: 0, n: 0, x: '' };
  let x = '', sobra = 0;
  for (let l = 0; l < C.nl; l++) for (let c = c0; c <= c1; c++) {
    let q = 0; const v = l * C.nc + c;
    if (C.parte[v]) for (const a of [0.25, 0.75]) for (const b of [0.25, 0.75]) if (dentro((c + a) * CELULA, (l + b) * CELULA - planta.tMax)) q++;
    const quer = (cel.get(v) || 0) * FINO + sobra, n = Math.max(0, Math.min(Math.floor((BASE * BASE - 1) / NIVEIS) - 1, Math.round(quer))); sobra = quer - n;          // o resto passa para o próximo: a soma fica exata
    const k = n * NIVEIS + q; x += String.fromCharCode(35 + Math.floor(k / BASE), 35 + k % BASE);
  }
  return { c0, n: c1 - c0 + 1, x: x.replace(/\\/g, '~') };
}
// Devolve fazer(quadradinho, pessoas, parte vista de 0 a 1) para cada quadradinho que a foto mostra ou em que viu gente.
export function abrirCelulas(planta, g, tol, fazer) {
  const C = planta.celulas(tol);
  for (let l = 0, i = 0; l < C.nl; l++) for (let c = 0; c < g.n; c++, i += 2) {
    const a = g.x.charCodeAt(i), b = g.x.charCodeAt(i + 1), k = ((a === 126 ? 92 : a) - 35) * BASE + (b === 126 ? 92 : b) - 35;
    if (k) fazer(l * C.nc + g.c0 + c, Math.floor(k / NIVEIS) / FINO, (k % NIVEIS) / 4);
  }
}

// O que a foto alcança da área de público, só pela geometria, sem esperar a contagem: é o que diz, assim que o cartão é lido,
// se ficou algum pedaço da avenida sem foto. Mesmo formato de projetar, com as cabeças em zero.
export function partesVistas(planta, pose) {
  const { ns, nt, passo, tMax, rotulo } = planta, cob = new Map(), ss = pose.cantos.map(c => c[0]);
  const i0 = Math.max(0, Math.floor(Math.min(...ss) / passo) - 2), i1 = Math.min(ns - 1, Math.ceil(Math.max(...ss) / passo) + 2);
  const vista = (s, t) => { const [u, v] = pose.cabecaParaPixel(s, t); return u >= 0 && u <= pose.W && v >= 0 && v <= pose.H; };
  for (let j = 0; j < nt; j++) for (let i = i0; i <= i1; i++) {
    const r = rotulo[j * ns + i];
    if (r && vista((i + 0.5) * passo, (j + 0.5) * passo - tMax)) cob.set(r - 1, (cob.get(r - 1) || 0) + passo * passo);
  }
  const idx = [...cob.keys()].sort((a, b) => a - b), c = planta.caixa;
  const cabe = i => { const o = 4 * i; return vista(c[o], c[o + 2]) && vista(c[o + 1], c[o + 2]) && vista(c[o], c[o + 3]) && vista(c[o + 1], c[o + 3]); };
  return { idx, cab: idx.map(() => 0), vis: idx.map(i => Math.min(1, cob.get(i) / planta.areaGrade[i])), int: idx.map(i => (cabe(i) ? 1 : 0)) };
}

// Quais ladrilhos da contagem tocam a área de público, para não gastar tempo contando telhado e rua vizinha.
// A foto (W x H pontos) é contada reduzida por "fator", em ladrilhos de "nucleo" pontos. Entra todo ladrilho que tenha
// algum ponto da área de público, com a tolerância do encaixe e mais uma sobra de segurança.
// Devolve { usar: Uint8Array(nx*ny), nx, ny, total }.
export function ladrilhosDaArea(planta, pose, W, H, fator, nucleo, tolerancia) {
  const Wc = Math.max(16, Math.round(W / fator)), Hc = Math.max(16, Math.round(H / fator));
  const nx = Math.ceil(Wc / nucleo), ny = Math.ceil(Hc / nucleo), ladoX = nucleo * W / Wc, ladoY = nucleo * H / Hc, usar = new Uint8Array(nx * ny);
  const grade = planta.gradeComFolga(tolerancia), { ns, nt, passo, tMax } = planta;
  const ss = pose.cantos.map(c => c[0]), de = Math.floor((Math.min(...ss) - 5) / passo), i0 = Math.max(0, de), i1 = Math.min(ns - 1, Math.ceil((Math.max(...ss) + 5) / passo));
  for (let gj = 0; gj < nt; gj++) for (let gi = i0; gi <= i1; gi++) {
    if (!grade[gj * ns + gi]) continue;
    if (gi === 0 || gi === ns - 1) for (let m = 1; m <= tolerancia; m++) {          // a folga além das pontas da grade
      const [u, v] = pose.cabecaParaPixel(gi ? ns * passo + m : -m, (gj + 0.5) * passo - tMax);
      if (u >= 0 && v >= 0 && u < W && v < H) usar[Math.min(ny - 1, Math.floor(v / ladoY)) * nx + Math.min(nx - 1, Math.floor(u / ladoX))] = 1;
    }
    // os quatro cantos da célula, com um palmo de sobra: o bloco da contagem que cai nela pode estar no ladrilho vizinho
    for (const ds of [-0.2, 1.2]) for (const dt of [-0.2, 1.2]) {
      const [u, v] = pose.cabecaParaPixel((gi + ds) * passo, (gj + dt) * passo - tMax);
      if (u < 0 || v < 0 || u >= W || v >= H) continue;
      usar[Math.min(ny - 1, Math.floor(v / ladoY)) * nx + Math.min(nx - 1, Math.floor(u / ladoX))] = 1;
    }
  }
  let total = 0;
  for (const b of usar) total += b;
  return { usar, nx, ny, total };
}

// Traços da planta por cima da foto: contorno das quadras e a malha de 10 m. Devolve listas de pontos em pixels da foto.
export function tracosNaFoto(planta, pose) {
  const ss = pose.cantos.map(c => c[0]), s0 = Math.min(...ss) - 10, s1 = Math.max(...ss) + 10;
  const quadras = [];
  for (const st of planta.setores) {
    if (st.s_fim < s0 || st.s_ini > s1) continue;
    const pts = [];
    const pol = st.poligono;
    for (let k = 0; k <= pol.length; k++) {
      const a = pol[k % pol.length], b = pol[(k + 1) % pol.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
      for (let q = 0; q < n; q++) pts.push(pose.paraPixel(a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n));
    }
    quadras.push({ id: st.id, lado: st.lado, pontos: pts, rotulo: pose.paraPixel((Math.max(st.s_ini, s0 + 10) + Math.min(st.s_fim, s1 - 10)) / 2, st.lado === 'MASP' ? 14 : -14) });
  }
  const malha = [];
  for (let s = Math.max(0, Math.floor(s0 / 10) * 10); s <= Math.min(planta.comprimento, s1); s += 10) malha.push([pose.paraPixel(s, -planta.tMax), pose.paraPixel(s, planta.tMax)]);
  for (let t = -planta.tMax; t <= planta.tMax; t += 10) {
    const linha = [];
    for (let s = Math.max(0, s0); s <= Math.min(planta.comprimento, s1); s += 10) linha.push(pose.paraPixel(s, t));
    if (linha.length > 1) malha.push(linha);
  }
  return { quadras, malha };
}

// O setor de um lado em que cai a posição s (o mais próximo, se s estiver fora de todos).
export function setorDoLado(planta, lado, s) {
  let melhor = null, dist = Infinity;
  for (const st of planta.setores) {
    if (st.lado !== lado) continue;
    const d = s < st.s_ini ? st.s_ini - s : s > st.s_fim ? s - st.s_fim : 0;
    if (d < dist) { dist = d; melhor = st; }
  }
  return melhor;
}

// O chão que a foto cobre numa altura, e o tamanho da cabeça de uma pessoa nela (em pontos).
function medidaDaFoto(c, altura) {
  const abre = aberturaDaLente(c), ladoMaior = altura * abre;
  return { abre, ladoMaior, ladoMenor: ladoMaior * c.altura / c.largura, cabeca: 0.2 / (ladoMaior / c.largura) };
}

// Rota por trecho: cada drone voa em cima do eixo da avenida, atravessado nela, e cada foto pega os dois lados.
// grupo.comprido: o bico aponta ao longo da avenida (do palco para o fim) e o lado maior da foto fica na largura dela. Serve para quando o
// lado menor não alcança as duas calçadas, como o Mavic 4 Pro a 60 m; pede mais fotos, porque cada uma anda menos.
// grupos: [{ id, setores, camera }], na ordem da avenida, do palco para o fim. sobre: sobreposição mínima entre fotos seguidas
// (o contrato pede 20%; a conta usa 25%, para o erro de posição do drone não furar os 20%). Na emenda entre os dois trechos as
// fotos dos dois drones também se sobrepõem.
// nFixo: quantidade de fotos decidida de antemão (a sobreposição passa a ser a que der).
export function rotaPorTrecho(planta, altura, grupos, sobre = 0.25, nFixo = 0) {
  const PONTA = 3, m = grupos.map(g => medidaDaFoto(g.camera, altura)), anda = k => (grupos[k].comprido ? m[k].ladoMenor : m[k].ladoMaior), emenda = Math.max(...m.map((x, k) => anda(k))) * sobre / 2;
  const trechos = grupos.map((g, k) => {
    const st = planta.setores.filter(x => g.setores.includes(x.id)), s0 = Math.min(...st.map(x => x.s_ini)), s1 = Math.max(...st.map(x => x.s_fim));
    const d0 = planta.dDeS(s0) - (k ? emenda : PONTA), d1 = planta.dDeS(s1) + (k < grupos.length - 1 ? emenda : PONTA), W = anda(k), vira = g.comprido ? 0 : 270;
    const n = g.n || nFixo || Math.max(1, Math.ceil((d1 - d0 - W) / (W * (1 - sobre)) - 1e-9) + 1), passo = n > 1 ? (d1 - d0 - W) / (n - 1) : 0, pontos = [];
    for (let i = 0; i < n; i++) {
      const d = n > 1 ? d0 + W / 2 + i * passo : (d0 + d1) / 2, [x, y] = planta.eixoParaXY(d, 0), [lat, lon] = planta.paraGps(x, y);
      // o pedaço da avenida pelo qual este ponto responde: até o meio do caminho para os vizinhos
      const de = i ? planta.sDeD(d - passo / 2) : s0, ate = i < n - 1 ? planta.sDeD(d + passo / 2) : s1;
      pontos.push({ n: i + 1, lat, lon, proa: (planta.azimuteEm(d) + vira) % 360, s: planta.sDeD(d), de, ate, setores: st.filter(q => q.s_fim > de + 1 && q.s_ini < ate - 1).map(q => q.id) });
    }
    return { id: g.id, ...m[k], comprido: Boolean(g.comprido), s0, s1, comprimento: planta.dDeS(s1) - planta.dDeS(s0), passo, sobreposicao: n > 1 ? 1 - passo / W : 1, pontos };
  });
  return { trechos, total: trechos.reduce((a, x) => a + x.pontos.length, 0) };
}

// Rota de uma foto por setor: onde o drone para em cada setor, e se uma foto só cobre o setor na altura escolhida.
// Setor comprido demais para uma foto ganha mais de um ponto. A proa atravessada deixa o lado maior da foto ao longo da avenida.
// camera: a câmera dos dois drones, ou uma função que diz a câmera de cada lado da avenida (cada piloto tem o seu drone).
export function rotaPorSetor(planta, altura, camera) {
  const FOLGA = 6, de = typeof camera === 'function' ? camera : () => (camera && camera.largura ? camera : CAMERAS.mavic3);   // 3 m de sobra em cada ponta
  const medida = c => medidaDaFoto(c, altura);
  const setores = planta.setores.map(st => {
    const d0 = planta.dDeS(st.s_ini), d1 = planta.dDeS(st.s_fim), comprimento = d1 - d0, t = st.lado === 'MASP' ? 12.5 : -12.5, { abre, ladoMaior } = medida(de(st.lado));
    const n = Math.max(1, Math.ceil((comprimento + FOLGA) / ladoMaior));
    const pontos = [];
    for (let k = 0; k < n; k++) {
      const d = d0 + (k + 0.5) * comprimento / n, [x, y] = planta.eixoParaXY(d, t), [lat, lon] = planta.paraGps(x, y);
      pontos.push({ lat, lon, proa: (planta.azimuteEm(d) + 270) % 360 });
    }
    return { id: st.id, lado: st.lado, comprimento, cabe: n === 1, fotos: n, cobre: Math.min(1, ladoMaior / (comprimento + FOLGA)), alturaParaCaber: (comprimento + FOLGA) / abre, pontos };
  });
  const lados = { MASP: medida(de('MASP')), 'Al. Santos': medida(de('Al. Santos')) };
  return { setores, lados, ladoMaior: lados.MASP.ladoMaior, ladoMenor: lados.MASP.ladoMenor, cabeca: lados.MASP.cabeca };
}

// Pontos sugeridos para a rota de cada drone: n pontos por lado, no meio da faixa de público.
export function rotaSugerida(planta, n, altura, focal35) {
  const L = planta.mapa.comprimento_m, passo = L / n, f = focal35 || 24;
  const ladoMaior = altura * DIAG_35MM * 0.8 / f, ladoMenor = ladoMaior * 0.75;
  const pontos = [];
  for (const [nome, t] of [['lado MASP', 12.5], ['lado Al. Santos', -12.5]]) {
    for (let k = 0; k < n; k++) {
      const s = (k + 0.5) * passo, [lat, lon] = planta.plantaParaGps(s, t);
      pontos.push({ lado: nome, ponto: k + 1, s, lat, lon, proa: (planta.azimuteEm(planta.dDeS(s)) + 270) % 360 });
    }
  }
  return { pontos, passo, ladoMaior, ladoMenor, sobreposicao: 1 - passo / ladoMaior };
}
