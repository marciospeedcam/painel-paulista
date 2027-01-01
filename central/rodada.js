// Cálculo pelo método de Jacobs sobre a malha de quadrantes de 10 m x 10 m.
// É a mesma conta do programa (contagem/jacobs.py e contagem/painel_dados.py), escrita para rodar no navegador.
//
// Regras (Termo de Referência, item 2):
// - Público = soma de (área útil do quadrante x densidade por m²).
// - Cada medição tem estimativa central, mínima e máxima. Referência: +-0,5 pessoa/m².
// - Quadrante sem imagem válida fica "sem medição". Nunca vira zero.
// - Quadrante com 4 ou mais pessoas/m² gera alerta crítico.

import { abrirCelulas } from './planta.js';

export const CONFIG = {
  faixa: 0.5,            // +- pessoas/m² para mínimo e máximo (TR)
  critico: 4.0,          // densidade do quadrante que gera alerta crítico (TR)
  atencao: 3.0,          // densidade do quadrante que gera alerta de atenção (proposta)
  ocup_atencao: 0.75,    // fração da lotação da quadra para atenção (proposta)
  ocup_critico: 1.0,     // fração da lotação da quadra para crítico (proposta)
  min_visivel: 0.5,      // fração mínima visível do quadrante para valer a medição (proposta)
  area_min_alerta: 25.0, // parte menor que isso conta na soma mas não dispara alerta sozinha (proposta)
};
const VISTO_INTEIRO = 0.98;   // acima disso a parte conta como vista por inteiro
// Quanto da parte a foto viu. Parte que cabe inteira na foto (conta de geometria) foi vista por inteiro: a fração medida pelos blocos
// oscila uns pontos para baixo numa parte pequena, e dividir por ela inflava o público em cerca de 1%.
const fracao = (p, k) => ((p.int && p.int[k] === 1) || p.vis[k] >= VISTO_INTEIRO ? 1 : p.vis[k]);
const BEM_VISTO = 0.85;       // projeção antiga, sem a conta de geometria: acima disso a foto disputa a parte como quem a viu inteira

export const classe = densidade => Math.min(5, Math.floor(densidade + 0.5));

export function medir(quadrante, setor, area, cabecas, visivel = 1, cfg = CONFIG, motivo = '') {
  const m = { quadrante, setor, area, cabecas, visivel, medido: false, densidade: 0, central: 0, minimo: 0, maximo: 0, motivo: '' };
  if (!(area > 0)) throw new Error('área deve ser positiva');
  if (cabecas === null || cabecas === undefined) { m.cabecas = null; m.motivo = motivo || 'sem imagem válida'; return m; }
  if (cabecas < 0) throw new Error('contagem negativa');
  if (visivel < cfg.min_visivel) { m.motivo = motivo || `menos de ${Math.round(cfg.min_visivel * 100)}% do quadrante visível`; return m; }
  m.medido = true;
  m.densidade = cabecas / (area * visivel);
  m.central = m.densidade * area;
  if (cabecas > 0) {                         // quadrante vazio fica de 0 a 0
    m.minimo = Math.max(0, m.densidade - cfg.faixa) * area;
    m.maximo = (m.densidade + cfg.faixa) * area;
  }
  return m;
}

// Soma por quadra e total. setores = { id: { lotacao } }.
export function resumir(medidas, setores, cfg = CONFIG) {
  const por = {};
  for (const s of Object.keys(setores)) por[s] = { central: 0, minimo: 0, maximo: 0, cabecas: 0, area_medida: 0, area_total: 0, criticos: 0, atencao: 0, dens_max: 0, pior: '' };
  for (const m of medidas) {
    const r = por[m.setor];
    r.area_total += m.area;
    if (!m.medido) continue;
    const vista = m.areaVista ?? m.area;                 // na conta foto por foto, só o chão que apareceu em alguma foto
    r.central += m.central; r.minimo += m.minimo; r.maximo += m.maximo; r.cabecas += m.cabecas; r.area_medida += vista;
    if (vista < cfg.area_min_alerta) continue;          // tira de borda: poucos m², densidade instável
    if (m.densidade > r.dens_max) { r.dens_max = m.densidade; r.pior = m.quadrante; }
    if (m.densidade >= cfg.critico) r.criticos++;
    else if (m.densidade >= cfg.atencao) r.atencao++;
  }
  const alertas = [], ids = Object.keys(por).map(Number).sort((a, b) => a - b);
  for (const s of ids) {
    const r = por[s];
    r.cobertura = r.area_total ? r.area_medida / r.area_total : 0;
    r.densidade = r.area_medida ? r.central / r.area_medida : 0;
    // A lotação é a da parte medida: num setor medido pela metade, metade da gente não pode parecer metade da lotação.
    // O nível do setor só sai com pelo menos metade dele medida (a mesma regra do quadrante); os quadrantes críticos avisam sempre.
    r.ocupacao = r.cobertura ? r.central / (setores[s].lotacao * r.cobertura) : 0;
    r.nivel = r.cobertura < cfg.min_visivel ? 'normal' : r.ocupacao >= cfg.ocup_critico ? 'critico' : r.ocupacao >= cfg.ocup_atencao ? 'atencao' : 'normal';
    if (r.criticos) alertas.push({ nivel: 'critico', tipo: 'quadrantes', setor: s, n: r.criticos, pior: r.pior, dens_max: Math.round(r.dens_max * 10) / 10 });
    if (r.nivel !== 'normal') alertas.push({ nivel: r.nivel, tipo: 'ocupacao', setor: s, ocupacao: Math.round(r.ocupacao * 1000) / 1000 });
  }
  const ordem = a => (a.nivel !== 'critico' ? 4 : 0) + (a.tipo !== 'quadrantes' ? 2 : 0);
  alertas.sort((a, b) => ordem(a) - ordem(b) || a.setor - b.setor);
  const total = {};
  for (const k of ['central', 'minimo', 'maximo', 'cabecas', 'area_medida', 'area_total', 'criticos', 'atencao']) total[k] = ids.reduce((x, s) => x + por[s][k], 0);
  total.cobertura = total.area_total ? total.area_medida / total.area_total : 0;
  total.sem_medicao = medidas.filter(m => !m.medido).length;
  return { total, setores: por, alertas };
}

// Escolhe, para cada parte da planta, a foto que vale, e mede. Ninguém é contado duas vezes: cada parte usa uma foto só.
// fotos:    [{ id, s, t, lado, setor, proj: { idx, cab, vis, int } }]  contadas e com posição na planta;
//           lado = grupo do piloto que tirou (o lado ou o trecho dele); setor = o setor pelo qual a foto vale (ausente numa foto
//           "a mais" e na divisão por trecho, em que a foto mede todos os setores que alcança)
//           manual = número digitado pelo operador; manualSetor = onde ele vale: um setor, ou null para toda a área de público da
//           foto. Sem manualSetor, vale no setor da foto.
// inteiras: [{ id, setor, pessoas }]  foto sem GPS colocada num setor: a contagem da foto inteira vale pelo setor todo
// opcoes.soComFoto: só entra na conta o setor que tem a foto dele. Setor sem foto fica pendente, sem medição, mesmo que
//           apareça na foto de um vizinho.
// opcoes.grupoDoSetor: { setor: grupo do piloto responsável }. Sem ele, o grupo é o lado da avenida.
// Regra da escolha, em cada parte: os setores de cada piloto são medidos pelas fotos dele. Primeiro a foto do próprio setor, se a
// parte cabe inteira nela (proj.int, conta de geometria); depois outra foto do mesmo piloto em que ela caiba inteira; depois
// a foto do mesmo piloto que vê mais da parte (pelo menos metade). A foto do outro piloto só entra onde as do piloto do lado
// não conseguem medir. No empate, vale a que passou mais perto.
export function calcular(planta, fotos, cfg = CONFIG, inteiras = [], opcoes = {}) {
  if (opcoes.porFoto && opcoes.folga !== undefined && fotos.length && !inteiras.length && fotos.every(f => f.proj.g)) return calcularPorFoto(planta, fotos, cfg, opcoes);
  const n = planta.partes.length, ladoDoSetor = {};
  for (const s of planta.setores) ladoDoSetor[s.id] = opcoes.grupoDoSetor ? opcoes.grupoDoSetor[s.id] : s.lado;
  const porInteira = new Map();
  for (const x of inteiras) if (!porInteira.has(x.setor)) porInteira.set(x.setor, x);
  const comFoto = new Set([...fotos.filter(f => f.setor).map(f => f.setor), ...porInteira.keys()]);
  const pendente = id => Boolean(opcoes.soComFoto) && !comFoto.has(id);
  const dono = new Array(n).fill(null), cab = new Float64Array(n), vis = new Float64Array(n), longe = new Float64Array(n).fill(Infinity), nota = new Float64Array(n).fill(-1);
  for (const f of fotos) {
    const p = f.proj;
    for (let k = 0; k < p.idx.length; k++) {
      const i = p.idx[k], parte = planta.partes[i];
      if (pendente(parte.setor)) continue;
      const v = fracao(p, k);
      const vista = Math.min(1, p.vis[k]), mede = vista >= cfg.min_visivel;           // a foto consegue medir a parte?
      const inteira = mede && (p.int ? p.int[k] === 1 : vista >= BEM_VISTO);
      const meu = f.setor === parte.setor ? 2 : f.lado && f.lado === ladoDoSetor[parte.setor] ? 1 : 0;   // foto do setor, do mesmo piloto, ou do outro
      // a foto corrigida à mão responde por todos os pedaços da região corrigida que ela mede: o número digitado vale para essa região
      const pontos = !mede ? vista : corrige(f, parte.setor) ? 50 + vista : meu ? (inteira ? 40 + meu : 30 + vista) : (inteira ? 20 : 10 + vista);
      const dist = Math.hypot(parte.s - f.s, parte.t - f.t);
      if (dono[i] === null || pontos > nota[i] + 1e-9 || (Math.abs(pontos - nota[i]) <= 1e-9 && dist < longe[i])) { dono[i] = f; cab[i] = p.cab[k]; vis[i] = v; longe[i] = dist; nota[i] = pontos; }
    }
  }
  // correção manual: o número digitado substitui a contagem automática na região corrigida (o setor, ou toda a área de público que
  // a foto mede). Onde o motor enxergou boa parte do público, o número é repartido como o motor repartiu; senão, por igual pela área.
  // Se duas fotos corrigidas dividem um pedaço, ele fica com uma só, e cada uma entra só com a parte do número que é dos pedaços dela.
  const manuais = new Map();
  for (const f of fotos) {
    if (!temManual(f) || regiaoManual(f) === undefined) continue;
    const R = []; let auto = 0, area = 0, partes = 0, usado = 0;
    for (let k = 0; k < f.proj.idx.length; k++) {
      const i = f.proj.idx[k], p = planta.partes[i], v = fracao(f.proj, k);
      if (!corrige(f, p.setor) || pendente(p.setor) || Math.min(1, f.proj.vis[k]) < cfg.min_visivel) continue;
      R.push([i, f.proj.cab[k] / v, p.area, v]); auto += f.proj.cab[k] / v; area += p.area;
    }
    const peloMotor = auto >= 3 && auto >= 0.25 * f.manual;
    for (const [i, c, a, v] of R) if (dono[i] === f) { const q = f.manual * (peloMotor ? c / auto : a / area); cab[i] = q * v; partes++; usado += q; }
    manuais.set(f.id, { setor: regiaoManual(f), valor: f.manual, auto, partes, area, usado, reparticao: peloMotor ? 'motor' : 'area', aplicada: partes > 0 });
  }
  // setor medido pela foto inteira: a densidade fica igual em todas as partes dele
  const areaSetor = {};
  for (const p of planta.partes) areaSetor[p.setor] = (areaSetor[p.setor] || 0) + p.area;
  const medidas = [], porFoto = new Map([...fotos, ...inteiras].map(f => [f.id, { cabecas: 0, partes: 0, setores: new Set() }]));
  const outro = {};                                  // por setor: área medida pela foto do outro piloto, e área medida
  for (let i = 0; i < n; i++) {
    const p = planta.partes[i], x = porInteira.get(p.setor);
    let m;
    if (x) { m = medir(p.quadrante, p.setor, p.area, x.pessoas * p.area / areaSetor[p.setor], 1, cfg); dono[i] = x; }
    else m = dono[i] === null ? medir(p.quadrante, p.setor, p.area, null, 1, cfg, pendente(p.setor) ? 'setor sem foto' : '') : medir(p.quadrante, p.setor, p.area, cab[i], vis[i], cfg);
    medidas.push(m);
    if (m.medido) {
      const u = porFoto.get(dono[i].id); u.cabecas += m.cabecas; u.partes++; u.setores.add(p.setor);
      const o = outro[p.setor] || (outro[p.setor] = { deFora: 0, medida: 0 });
      o.medida += p.area; if (dono[i].lado && dono[i].lado !== ladoDoSetor[p.setor]) o.deFora += p.area;
    }
  }
  const setores = {}, doOutroPiloto = {};
  for (const s of planta.setores) { setores[s.id] = { lotacao: s.lotacao }; const o = outro[s.id]; doOutroPiloto[s.id] = o && o.medida ? o.deFora / o.medida : 0; }
  return { medidas, resumo: resumir(medidas, setores, cfg), porFoto, dono, inteiras: porInteira, comFoto, doOutroPiloto, manuais };
}

// Foto por foto (pedido do operador em 31/12, 22h18): conta as pessoas de cada foto, tira as que já aparecem em outra foto e soma as fotos.
// A avenida é dividida em quadradinhos de 2 m. Cada um vale na foto que o mostra inteiro e mais perto do centro dela; nas outras fotos em que ele
// também aparece, as mesmas pessoas entram como repetidas. Nada é estimado para chão que não apareceu em foto nenhuma.
// Os quadrantes e os setores saem da mesma soma: total = soma das fotos = soma dos setores.
function calcularPorFoto(planta, fotos, cfg, opcoes) {
  const tol = opcoes.folga, C = planta.celulas(tol), nC = C.nc * C.nl, n = planta.partes.length, ladoDoSetor = {};
  for (const s of planta.setores) ladoDoSetor[s.id] = opcoes.grupoDoSetor ? opcoes.grupoDoSetor[s.id] : s.lado;
  const manuais = new Map(), F = fotos.map(f => {
    const q = [], gente = [], vista = []; abrirCelulas(planta, f.proj.g, tol, (c, p, v) => { if (C.parte[c]) { q.push(c); gente.push(p); vista.push(v); } });
    if (temManual(f) && regiaoManual(f) !== undefined) {          // número digitado: repartido como o motor repartiu; se ele viu pouca gente, por igual pela área
      const R = q.map((c, k) => k).filter(k => corrige(f, planta.partes[C.parte[q[k]] - 1].setor) && vista[k] > 0);
      let auto = 0, area = 0; for (const k of R) { auto += gente[k]; area += C.area[q[k]] * vista[k]; }
      const peloMotor = auto >= 3 && auto >= 0.25 * f.manual;
      for (const k of R) gente[k] = f.manual * (peloMotor ? gente[k] / auto : area ? C.area[q[k]] * vista[k] / area : 0);
      manuais.set(f.id, { setor: regiaoManual(f), valor: f.manual, auto, partes: 0, area, usado: 0, reparticao: peloMotor ? 'motor' : 'area', aplicada: false });
    }
    return { f, q, gente, vista };
  });
  const dono = new Int16Array(nC).fill(-1), nota = new Float64Array(nC).fill(-Infinity), viu = new Float32Array(nC);
  F.forEach((x, j) => x.q.forEach((c, k) => {
    const v = x.vista[k]; if (!v) return;
    const s = (c % C.nc + 0.5) * 2, t = (Math.floor(c / C.nc) + 0.5) * 2 - planta.tMax, setor = planta.partes[C.parte[c] - 1].setor;
    const pontos = (corrige(x.f, setor) ? 4e6 : 0) + (v >= 0.99 ? 2e6 : v * 1e5) + (x.f.lado && x.f.lado === ladoDoSetor[setor] ? 1e6 : 0) - Math.hypot(s - x.f.s, t - x.f.t);
    if (pontos > nota[c]) { nota[c] = pontos; dono[c] = j; viu[c] = v; }
  }));
  const cab = new Float64Array(n), area = new Float64Array(n), deFora = new Float64Array(n), quem = planta.partes.map(() => new Map());
  const porFoto = new Map();
  F.forEach((x, j) => {
    const u = { cabecas: 0, partes: 0, setores: new Set(), vistas: 0, repetidas: 0, area: 0, s: x.f.s }, minhas = new Set(), m = manuais.get(x.f.id);
    x.q.forEach((c, k) => {
      u.vistas += x.gente[k];
      if (dono[c] !== j) return;
      const i = C.parte[c] - 1, a = C.area[c] * viu[c];
      u.cabecas += x.gente[k]; u.area += a; cab[i] += x.gente[k]; area[i] += a; minhas.add(i); quem[i].set(j, (quem[i].get(j) || 0) + a + 1e-6);
      if (x.f.lado && x.f.lado !== ladoDoSetor[planta.partes[i].setor]) deFora[i] += a;
      if (m && corrige(x.f, planta.partes[i].setor)) m.usado += x.gente[k];
    });
    u.repetidas = Math.max(0, u.vistas - u.cabecas); u.partes = minhas.size;
    for (const i of minhas) u.setores.add(planta.partes[i].setor);
    if (m) { m.partes = minhas.size; m.aplicada = minhas.size > 0; }
    porFoto.set(x.f.id, u);
  });
  // números inteiros de cada foto, para a soma da tabela dar exatamente o total
  const us = [...porFoto.values()], total = Math.round(us.reduce((a, u) => a + u.cabecas, 0)); let falta = total - us.reduce((a, u) => a + (u.entram = Math.floor(u.cabecas)), 0);
  for (const u of [...us].sort((a, b) => (b.cabecas % 1) - (a.cabecas % 1))) { if (falta <= 0) break; u.entram++; falta--; }
  for (const u of us) { u.naFoto = Math.max(u.entram, Math.round(u.vistas)); u.outras = u.naFoto - u.entram; }
  const donoParte = quem.map(m => { let b = -1, v = 0; for (const [j, a] of m) if (a > v) { v = a; b = j; } return b < 0 ? null : F[b].f; });
  const outro = {}, medidas = planta.partes.map((p, i) => {
    const a = Math.min(p.area, area[i] * p.area / Math.max(planta.areaGrade[i], 1e-9)), m = { quadrante: p.quadrante, setor: p.setor, area: p.area, cabecas: null, visivel: a / p.area, medido: false, densidade: 0, central: 0, minimo: 0, maximo: 0, motivo: '' };
    if (!donoParte[i] || (a < 0.02 * p.area && !(cab[i] > 0))) { m.motivo = 'não apareceu em nenhuma foto'; return m; }
    m.medido = true; m.cabecas = m.central = cab[i]; m.areaVista = a; m.densidade = a >= 4 ? cab[i] / a : Math.min(cfg.critico - 0.1, cab[i] / Math.max(a, 1));
    if (cab[i] > 0) { m.minimo = Math.max(0, cab[i] - cfg.faixa * a); m.maximo = cab[i] + cfg.faixa * a; }
    const o = outro[p.setor] || (outro[p.setor] = { deFora: 0, medida: 0 }); o.medida += area[i]; o.deFora += deFora[i];
    return m;
  });
  const setores = {}, doOutroPiloto = {};
  for (const s of planta.setores) { setores[s.id] = { lotacao: s.lotacao }; const o = outro[s.id]; doOutroPiloto[s.id] = o && o.medida ? o.deFora / o.medida : 0; }
  return { medidas, resumo: resumir(medidas, setores, cfg), porFoto, dono: donoParte, inteiras: new Map(), comFoto: new Set(), doOutroPiloto, manuais, juntada: true };
}

const temManual = f => typeof f.manual === 'number' && f.manual >= 0;
// Onde vale a correção da foto: um setor, null (toda a área de público que ela mede) ou undefined (não há onde aplicar).
const regiaoManual = f => (f.manualSetor !== undefined ? f.manualSetor : f.setor || undefined);
const corrige = (f, setor) => { if (!temManual(f)) return false; const r = regiaoManual(f); return r === null || r === setor; };

// Quanto a contagem automática de uma foto dá dentro de um setor, ou em toda a área de público (setor = null), só nos pedaços
// que a foto mede. É a região em que vale a correção manual da foto. proj: { idx, cab, vis }.
export function autoNoSetor(planta, proj, setor, cfg = CONFIG) {
  let pessoas = 0, area = 0, partes = 0;
  if (proj) for (let k = 0; k < proj.idx.length; k++) {
    const p = planta.partes[proj.idx[k]], vista = Math.min(1, proj.vis[k]);
    if ((setor !== null && p.setor !== setor) || vista < cfg.min_visivel) continue;
    pessoas += proj.cab[k] / fracao(proj, k); area += p.area; partes++;
  }
  return { pessoas, area, partes };
}

// Fotos que não precisam ser contadas. Se o piloto fotografa de poucos em poucos metros, a foto cujas vizinhas já veem inteiro tudo o
// que ela mostra só gasta tempo. Percorre a avenida do começo ao fim: de cada foto que fica, pula para a mais distante que ainda
// guarda 20% de sobreposição com ela (contrato), e tira as do meio, se nada do que elas mostram ficar sem foto.
// fotos: [{ id, d, largura, fixa, vista: { idx, vis, int } }]. d: metros no terreno, ao longo da avenida. fixa: já foi contada, ou
// alguém a escolheu à mão; essa fica.
export function fotosDeSobra(fotos, cfg = CONFIG) {
  const inteira = new Map(), metade = new Map(), soma = (m, i, v) => m.set(i, (m.get(i) || 0) + v);          // por parte: quantas das fotos que ficam a veem inteira, e ao menos pela metade
  const registra = (f, v) => f.vista.idx.forEach((i, k) => { if (f.vista.vis[k] >= cfg.min_visivel || f.vista.int[k] === 1) { soma(metade, i, v); if (f.vista.int[k] === 1) soma(inteira, i, v); } });
  for (const f of fotos) registra(f, 1);
  const fila = [...fotos].sort((a, b) => a.d - b.d || a.id - b.id), sobra = new Set();
  const tira = f => {                              // tira a foto, se nada do que ela mostra ficar sem outra que mostre igual
    if (f.fixa || !f.vista.idx.every((i, k) => (f.vista.int[k] === 1 ? inteira.get(i) > 1 : f.vista.vis[k] < cfg.min_visivel || inteira.get(i) > 0 || metade.get(i) > 1))) return false;
    registra(f, -1); sobra.add(f.id); return true;
  };
  let k = 0;
  while (k < fila.length - 1 && tira(fila[k])) k++;                 // antes do começo do público
  while (k < fila.length - 1) {
    let j = k + 1;
    while (j + 1 < fila.length && fila[j + 1].d - fila[k].d <= 0.8 * Math.min(fila[k].largura, fila[j + 1].largura)) j++;
    let m = k + 1;
    while (m < j && tira(fila[m])) m++;
    k = m;                                         // a mais distante ou a primeira do meio que faz falta
  }
  for (let u = fila.length - 1; u > 0 && (sobra.has(fila[u].id) || tira(fila[u])); u--);              // depois do fim do público
  return sobra;
}

// Subtotal de um grupo de setores (um lado da avenida, por exemplo), a partir do resumo da rodada.
export function subtotal(resumo, ids) {
  const t = { central: 0, minimo: 0, maximo: 0, cabecas: 0, area_medida: 0, area_total: 0, criticos: 0, atencao: 0 };
  for (const id of ids) for (const k of Object.keys(t)) t[k] += resumo.setores[id][k];
  t.cobertura = t.area_total ? t.area_medida / t.area_total : 0;
  return t;
}

// ---- selo de integridade: SHA-256 do conteúdo da rodada, encadeado com o selo da rodada anterior.
// Mudar qualquer número de uma rodada antiga quebra o selo dela e de todas as seguintes.
function canonico(v) {
  if (Array.isArray(v)) return '[' + v.map(canonico).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonico(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
export async function selo(conteudo, anterior = '') {
  const bytes = new TextEncoder().encode(anterior + '|' + canonico(conteudo));
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const r1 = (x, casas) => { const k = 10 ** casas; return Math.round(x * k) / k; };
// Horário de Brasília (UTC-3, sem horário de verão) no formato que o painel lê.
export const isoBrasilia = ms => new Date(ms - 3 * 3600000).toISOString().slice(0, 16) + '-03:00';

// A rodada no formato que o link de resultados lê.
export async function paraPainel(n, quandoMs, calc, anterior, extra) {
  const t = calc.resumo.total, ids = Object.keys(calc.resumo.setores).map(Number).sort((a, b) => a - b);
  const rod = {
    n, hora: isoBrasilia(quandoMs),
    total: { central: Math.round(t.central), min: Math.round(t.minimo), max: Math.round(t.maximo), cabecas: Math.round(t.cabecas), cobertura: r1(t.cobertura, 4),
      area_medida: Math.round(t.area_medida), sem_medicao: t.sem_medicao, criticos: t.criticos, atencao: t.atencao },
    setores: ids.map(s => { const v = calc.resumo.setores[s]; return [Math.round(v.central), Math.round(v.minimo), Math.round(v.maximo), r1(v.densidade, 2), r1(v.ocupacao, 4), r1(v.cobertura, 3), v.criticos, v.atencao, v.nivel, r1(v.dens_max, 1), v.pior]; }),
    ...(calc.juntada ? { conta: 'foto' } : {}),          // o total é a soma das fotos, sem as pessoas repetidas
    // densidade de cada parte x10 (34 = 3,4 pessoas/m²); -1 = sem medição
    dens: calc.medidas.map(m => m.medido ? Math.round(m.densidade * 10) : -1),
    motivos: [...new Set(calc.medidas.filter(m => !m.medido && m.motivo).map(m => m.motivo))].sort(),
    alertas: calc.resumo.alertas,
    ...(extra || {}),
  };
  const marca = await selo(rod, anterior || '');     // o selo cobre tudo o que está acima
  rod.selo_anterior = anterior || '';
  rod.selo = marca;
  return rod;
}

// Confere a corrente de selos de uma lista de rodadas completas. Devolve o número da primeira que não bate, ou 0.
export async function conferirSelos(rodadas) {
  let anterior = '';
  for (const r of rodadas) {
    const { selo: gravado, selo_anterior, ...resto } = r;
    if ((selo_anterior || '') !== anterior || await selo(resto, anterior) !== gravado) return r.n;
    anterior = gravado;
  }
  return 0;
}
