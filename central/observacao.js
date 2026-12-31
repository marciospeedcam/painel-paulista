// Entende a observação do operador, digitada ou ditada, e devolve o que fazer com a contagem da foto. Só texto entra, só dados saem:
// não olha a imagem, não muda nada e roda também no Node, para testar.
//
// interpretar(texto, { visiveis }) devolve:
//   acoes:    na ordem em que valem: { t: 'tira', onde, n } retira as marcações de um lugar; { t: 'total', n, onde } define o número;
//             { t: 'dif', n, onde } soma (n > 0) ou tira (n < 0) do número que está valendo
//   revisao:  null ou { motivo, onde }: o texto fala de algo que o programa não sabe achar na imagem; mostrar as marcações uma a uma
//   pergunta: null ou { texto, opcoes: [{ rotulo, r }] }: duas leituras possíveis; cada r é um resultado como este
//   recontar: falta gente e o texto não diz quanta: contar de novo ajuda
//   certo:    a pessoa disse que está certo. entendeu: false quando nada disso saiu do texto. resto: uma parte não foi entendida.
// onde: null (a foto toda) ou { tipo: 'setor', id } | { tipo: 'lado', lado } | { tipo: 'zona', x: [de, até], y: [de, até] } (frações da
//   foto) | { tipo: 'duvida' }, sempre com nome para mostrar ("da direita", "do MASP 03").
// Regra geral: apagar ou trocar número só com leitura clara. Objeto (moto, sombra, telhado) nunca apaga nada: leva à revisão.

const U = { zero: 0, dois: 2, duas: 2, tres: 3, treis: 3, trez: 3, quatro: 4, cuatro: 4, cinco: 5, sinco: 5, seis: 6, ceis: 6, sete: 7, oito: 8, nove: 9 };
const T = { dez: 10, des: 10, onze: 11, onse: 11, doze: 12, dose: 12, treze: 13, trese: 13, quatorze: 14, catorze: 14, catorse: 14, quatorse: 14, quinze: 15, quinse: 15, dezesseis: 16, dezeseis: 16, desesseis: 16, dezessete: 17, dezesete: 17, dezoito: 18, desoito: 18, dezenove: 19, desenove: 19 };
const D = { vinte: 20, vinti: 20, trinta: 30, quarenta: 40, cinquenta: 50, cincoenta: 50, cinqenta: 50, ciquenta: 50, sessenta: 60, secenta: 60, sesenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
const C = { cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300, quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900 };
const tem = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Números por extenso viram algarismos. "um" e "uma" sozinhos ficam como estão: quase sempre são artigo ("contou uma moto").
function numeros(txt) {
  const p = txt.split(' '), sai = [];
  for (let i = 0; i < p.length;) {
    let v = 0, j = i, teto = 1e9, achou = false;                    // teto: o próximo pedaço do número tem de ser menor que isto
    for (;;) {
      const k = achou && p[j] === 'e' ? j + 1 : j, w = p[k];
      if (w === undefined) break;
      if (/^\d+$/.test(w) && (!achou && p[k + 1] === 'mil')) { v = w * 1000; teto = 1000; achou = true; j = k + 2; continue; }          // "2 mil e quinhentas"
      if (/^\d{1,3}$/.test(w) && achou && teto === 1000) { v += +w; j = k + 1; break; }          // "2 mil e 300"
      const um = (w === 'um' || w === 'uma') && achou && teto >= 10 && k > j;
      const n = um ? 1 : tem(C, w) ? C[w] : tem(D, w) ? D[w] : tem(T, w) ? T[w] : tem(U, w) ? U[w] : null;
      if (w === 'mil' && (!achou || v < 1000)) { v = (achou ? v : 1) * 1000; teto = 1000; achou = true; j = k + 1; continue; }
      if (n === null || n >= teto || (achou && n === 0)) break;
      v += n; achou = true; j = k + 1; teto = tem(C, w) ? 100 : tem(D, w) ? 10 : 0;
      if (!teto && p[j] !== 'mil') break;
    }
    if (achou) { sai.push(String(v)); i = j; } else sai.push(p[i++]);
  }
  return sai.join(' ').replace(/\bmeia duzia\b/g, '6').replace(/\b(uma?) duzia\b/g, '12').replace(/\b(\d+) duzias\b/g, (_, n) => n * 12).replace(/\b(uma?) centena\b/g, '100')
    .replace(/\b(\d+) casais\b/g, (_, n) => n * 2 + ' pessoas').replace(/\b(\d+) e (?:pouc|tant)[oa]s?\b/g, 'mais de $1');          // "vinte e poucas" não é 20: pergunta
}
// Minúsculas, sem acento, com os tropeços comuns do ditado e da digitação acertados. A vírgula e o ponto viram " , ".
export function normalizar(texto) {
  let t = ' ' + String(texto || '').toLowerCase().normalize('NFC').replace(/(^|[^\p{L}])é(?!\p{L})/gu, '$1eh').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d)\.(?=\d{3}\b)/g, '$1').replace(/(\d+)[.,](\d)\s*mil\b/g, (_, a, b) => a * 1000 + b * 100 + ' ').replace(/(^|\s)\+\s*(?=\d)/g, '$1mais ').replace(/^(\s*)[-\u2212\u2013]\s*(?=\d)/, '$1menos ').replace(/%|\bpor cento\b/g, ' porcento ').replace(/[,.;:!?\n()]+/g, ' , ').replace(/[^a-z0-9, ]+/g, ' ').replace(/(\d)([a-z])/g, '$1 $2').replace(/\s+/g, ' ').trim() + ' ';
  const troca = [[/\b(naum|nao|num eh|n)\b/g, m => (m === 'num eh' ? 'nao eh' : 'nao')], [/\b(pes+oas?|pecoas?|pessoal|pesso[ao]s?)\b/g, 'pessoas'], [/\bjente\b/g, 'gente'], [/\bsoh\b/g, 'so'], [/\b(vdd|vdde|verdd)\b/g, 'verdade'], [/\b(ngm|ninguen|ningem|niguem)\b/g, 'ninguem'], [/\bneh\b/g, ''], [/\b(sam|saum|san)\b/g, 'sao'],
    [/\bamais\b|\ba mas\b/g, 'a mais'], [/\bamenos\b/g, 'a menos'], [/\bfalto\b/g, 'faltou'], [/\bisquerd/g, 'esquerd'], [/\b(na|da|a) direta\b/g, '$1 direita'], [/\b(em cima|encima|emcima|de cima|la em cima|acima)\b/g, 'cima'], [/\b(em baixo|embaixo|enbaixo|de baixo|abaixo)\b/g, 'baixo'],
    [/\bmas p\b|\bmaspe\b|\bmaspi\b|\bmasp\b/g, 'masp'], [/\balameda\b(?! (?:dos )?santos)/g, 'alameda santos'], [/\b(alameda|al|rua|r) (dos )?santos\b/g, 'santos'], [/\bmais ou menos\b|\baproximadamente\b|\bcerca de\b|\bpor volta de\b|\b(em )?torno de\b|\bumas\b|\buns\b/g, ''], [/\bguarda (chuvas?|sois|sol)\b/g, 'guarda$1'], [/\bpra\b/g, 'para'], [/\bta\b/g, 'esta'], [/\btao\b(?= (errad|cert|contad|marcad))/g, 'estao'],
    [/\bas laranjas?\b|\b(em|de|da cor) laranja\b|\blaranjas?\b|\balaranjad[oa]s?\b/g, m => ' ' + m.replace(/laranjas?|alaranjad[oa]s?/, 'laranja')]];
  for (const [a, b] of troca) t = t.replace(a, b);
  t = numeros(t.replace(/\s+/g, ' ').trim()).replace(/\bsetor (?:numero )?(\d+) d[oa] (?:lado )?(masp|santos)\b/g, '$2 $1').replace(/\b((?:masp|santos) \d{1,2}) (?=\d+ pessoas\b|1[1-9]\b|[2-9]\d\b|\d{3,}\b)/g, '$1 tem ')
    .replace(/\b(?:(?:tem|tinha|teria) (?:que|de) ser|(?:precisa|precisava|deve|devia|deveria) ser)\b/g, ' , o certo eh')          // "tá 21, tem que ser 12"
    .replace(/\bdiminu\w+ (?:(?:o|a|numero|total|contagem|isso|ai) )*(?:de \d+ )?para (?=\d)/g, 'muda para ').replace(/\b(?:pelo menos|no minimo|no maximo) (?=\d)/g, 'quase ').replace(/\b(\d+)( pessoas)? ou (?:mais|menos)\b(?! \d)/g, 'quase $1$2')
    .replace(/(^|, )de (\d+)(?: pessoas)? (?=(?:tir|descont|som|sobr|falt)\w+)/g, '$1contou $2 , ').replace(/(\b(?:masp|santos|setor|setores|e) )?\b(\d+)( pessoas)? (?:eh|esta) (?:muit[oa]?|pouc[oa]|demais|errad[oa])\b/g, (m, a, n) => (a ? m : ` , nao sao ${n} , `));          // "14 é muito" não é 14
  t = t.replace(/(\b(?:falt|sobr)\w+[^,\d]*,) (?=\d+(?: pessoas)? ?(?:,|$))/g, '$1 coloca ');          // "faltou gente, 5": pergunta se é o total ou a diferença
  let nome = '';          // "no MASP 5 tem 20 e no 6 tem 10"
  t = t.replace(/\b(masp|santos)\b|\b(?:n[oa]|[oa]) (?=\d{1,2} (?:tem|sao|esta|falt\w+|sobr\w+|so|nao)\b)/g, (m, a) => (a ? (nome = a) : nome ? `no ${nome} ` : m)).replace(/\s+/g, ' ');
  // "tem mas 2 pessoas" é "tem mais 2 pessoas" que o ditado trocou
  return t.replace(/\b(tem|ha|bota|poe|coloca|soma|com|faltou|faltaram|faltam) mas (?=(\d+|uma?)\b)/g, '$1 mais ').trim();
}

const GENTE = '(?:pessoas?|gente|cabecas?|humanos?|individuos?)', ALGUEM = '(?:criancas?|homens?|mulher(?:es)?|adultos?|polici(?:al|ais)|segurancas?|ambulantes?|ciclistas?|motoqueiros?|motociclistas?|idosos?|funcionarios?)', MARCA = '(?:marcac(?:ao|oes)|marcas?|circulos?|pontos?|bolinhas?|bolas?)';
const OBJETOS = [['moto', 'motos?|motocicletas?'], ['bicicleta', 'bicicletas?|bikes?'], ['carro', 'carros?|veiculos?|viaturas?|onibus|caminh(?:ao|oes)|vans?|ambulancias?|taxis?'], ['telhado', 'telhados?|telhas?|lajes?|coberturas?'], ['sombra', 'sombras?'], ['gradil', 'grad(?:il|is|eis)|grades?|cercas?|cavaletes?'], ['poste', 'postes?|semaforos?|torres?'], ['árvore', 'arvores?|folhas?|folhagem|galhos?|coqueiros?|palmeiras?|mato|jardim'],
  ['guarda-chuva', 'guarda(?:chuvas?|sol|sois)|sombrinhas?'], ['placa', 'placas?|faixas?|cartaz(?:es)?|bandeiras?'], ['cone', 'cones?'], ['barraca', 'barracas?|tendas?|toldos?|quiosques?|carrinhos?'], ['lixeira', 'lixeiras?|lixos?|sacos?|sacolas?|latas?'], ['caixa', 'caixas?|containers?|conteiners?'], ['palco', 'palcos?|mesas?|cadeiras?|bancos?|banheiros?'], ['animal', 'cachorros?|cao|caes|animal|animais|pombos?|passaros?'], ['luz', 'luz|luzes|enfeites?|decoracao|bal(?:ao|oes)|reflexos?|telao|teloes'], ['parede', 'paredes?|muros?|predios?|janelas?|pinturas?|bueiros?|buracos?|hidrantes?|calcadas?|asfalto|chao'], ['objeto', 'objetos?|coisas?|equipamentos?|cabos?|estatuas?|manequ(?:im|ins)|mochilas?|capacetes?']];
const OBJ = `(?:${OBJETOS.map(o => o[1]).join('|')})`, re = (s, f = '') => new RegExp(s.replace(/GENTE/g, GENTE).replace(/ALGUEM/g, ALGUEM).replace(/MARCA/g, MARCA).replace(/OBJ/g, OBJ), f);
const nomeSet = id => (id <= 10 ? 'MASP ' + String(id).padStart(2, '0') : 'Alameda Santos ' + String(id - 10).padStart(2, '0'));
const oSetor = id => ({ tipo: 'setor', id, nome: 'do ' + nomeSet(id).replace(/^Al/, 'setor Al') });
const FAIXA = { direita: ['x', [0.6, 1], 'à direita'], esquerda: ['x', [0, 0.4], 'à esquerda'], cima: ['y', [0, 0.4], 'de cima'], baixo: ['y', [0.6, 1], 'de baixo'] };          // "direita" são os 40% da direita da foto
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Tira do trecho os lugares que ele cita. relativo: "ao lado da moto", "ali": lugar que só se sabe olhando a imagem.
function lugares(c, ctx) {
  const L = []; let relativo = false, errado = '';
  const acrescenta = o => { if (!L.some(x => eq(x, o))) L.push(o); };
  const deSetor = (base, max, nome) => (m, lista) => {
    for (const n of lista.match(/\d+|\buma?\b/g)) { const k = /\d/.test(n) ? +n : 1; if (k >= 1 && k <= max) acrescenta(oSetor(base + k)); else errado = `${nome} ${n}`; }
    return ' @ ';
  };
  const NUM = '((?:0*\\d+|uma?)(?:(?: e | , )0*\\d+(?! (?:GENTE|ALGUEM|MARCA|OBJ|a mais|a menos)))*)(?! ?(?:GENTE|ALGUEM|MARCA|OBJ|\\d|a mais|a menos))\\b';
  c = c.replace(re('\\b(?:setor(?:es)? )?(?:lado )?(?:d[oa] )?masp (?:numero )?' + NUM, 'g'), deSetor(0, 10, 'MASP')).replace(re('\\b(?:setor(?:es)? )?(?:lado )?(?:d[oa] )?santos (?:numero )?' + NUM, 'g'), deSetor(10, 8, 'Alameda Santos'));
  c = c.replace(re('\\bsetor(?:es)? (?:numero )?0*(\\d+)(?! (?:GENTE|ALGUEM))\\b', 'g'), (m, n) => {
    const ids = [+n >= 1 && +n <= 10 ? +n : 0, +n >= 1 && +n <= 8 ? 10 + +n : 0].filter(Boolean), v = ctx.visiveis ? ids.filter(i => ctx.visiveis.includes(i)) : ids;
    if (!ids.length) errado = 'setor ' + n; else if (v.length === 1) acrescenta(oSetor(v[0])); else acrescenta({ tipo: 'qual', ids, nome: 'do setor ' + n });
    return ' @ ';
  });
  c = c.replace(/\b(?:lado )?(?:d[oa] )?(masp|santos)\b/g, (m, q) => { acrescenta(q === 'masp' ? { tipo: 'lado', lado: 'MASP', nome: 'do lado MASP' } : { tipo: 'lado', lado: 'Al. Santos', nome: 'do lado Alameda Santos' }); return ' @ '; });
  c = c.replace(re('\\b(?:cones?|coletes?|camisas?|camisetas?|roupas?|blusas?|OBJ) (?:em |de |da cor )?laranja\\b', 'g'), m => m.replace('laranja', ''));
  c = c.replace(/\b(?:em |de |da cor )?laranja\b|\b(?:em |com |na )duvidas?\b|\bduvidos[oa]s?\b/g, () => { acrescenta({ tipo: 'duvida', nome: 'em dúvida' }); return ' @ '; });
  // direção seguida de uma coisa ("direita da moto", "embaixo da árvore") é lugar relativo
  c = c.replace(/\b(direita|esquerda|cima|baixo|perto|atras|frente|lado|dentro|meio|centro|redor|volta) d[aeo]s? (?!foto|imagem|tela|quadro|direita|esquerda|cima|baixo|meio|centro|lado|canto|@)(?=[a-z])/g, () => { relativo = true; return ' # '; });
  c = c.replace(/\b(ali|la|aqui (?=nao)|nes[st]e (?:ponto|lugar|canto)|naquel[ea] (?:ponto|lugar|canto)|canteiro)\b/g, () => { relativo = true; return ' # '; });
  // direções da foto: "canto de cima à esquerda" é um lugar só; "direita e esquerda" são dois
  const metade = /\bmetade\b/.test(c), achados = [];
  c = c.replace(/\b(direita|esquerd[ao]s?|cima|topo|superior(?:es)?|baixo|inferior(?:es)?|(?:no|do|ao|pelo) (?:meio|centro)|(?:parte|regiao) central)\b|(?<=\b(?:lado|canto|superior|inferior|cima|baixo|parte|e) )direitos?\b/g, (m, a, pos) => {
    const k = !a || /^direit/.test(a) ? 'direita' : /^esq/.test(a) ? 'esquerda' : /cima|topo|sup/.test(a) ? 'cima' : /baixo|inf/.test(a) ? 'baixo' : 'meio';
    achados.push({ k, ini: pos, fim: pos + m.length });
    return '@'.padEnd(m.length, ' ');
  });
  let g = null;
  achados.sort((a, b) => a.ini - b.ini);
  achados.forEach((h, i) => {
    const eixo = h.k === 'meio' ? 'm' : FAIXA[h.k][0], junta = g && !/\be\b|,/.test(c.slice(achados[i - 1].fim, h.ini)) && !g[eixo] && !(eixo === 'm' && g.x && g.y);
    if (!junta) { g = {}; achados[i].g = g; }
    g[eixo] = h.k;
  });
  for (const { g } of achados) if (g) {
    const f = k => (metade ? { direita: [0.5, 1], esquerda: [0, 0.5], cima: [0, 0.5], baixo: [0.5, 1] }[k] : FAIXA[k][1]), M = [0.3, 0.7];
    const x = g.x ? f(g.x) : g.m ? M : [0, 1], y = g.y ? f(g.y) : g.m ? M : [0, 1];
    const so = { direita: 'da direita', esquerda: 'da esquerda' };
    acrescenta({ tipo: 'zona', x, y, nome: [g.m ? 'do meio' : '', g.y ? FAIXA[g.y][2] : '', g.x ? (g.y || g.m ? FAIXA[g.x][2] : so[g.x]) : ''].filter(Boolean).join(', ') });
  }
  return { c: c.replace(/\s+/g, ' ').trim(), L, relativo, errado };
}

const nada = () => ({ acoes: [], revisao: null, pergunta: null, recontar: false, certo: false, entendeu: true, resto: false });
const com = (...acoes) => ({ ...nada(), acoes });
const pes = n => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'pessoa' : 'pessoas'}`;
const noLugar = o => (o ? ' ' + o.nome.replace(/^d([oa]) /, 'n$1 ').replace(/^de cima/, 'em cima').replace(/^de baixo/, 'embaixo') : '');
// A ação em palavras, para dizer o que foi entendido.
export function fraseDaAcao(a) {
  if (a.t === 'area') return a.n ? `${a.n === 1 ? 'é' : 'são'} ${pes(a.n)} ${a.nome}` : `tirar o que está ${a.nome}`;
  if (a.t === 'tira') return `tirar as marcações ${a.onde.nome}`;
  if (a.t === 'total') return (a.n === 0 ? 'não tem ninguém' : `${a.n === 1 ? 'é' : 'são'} ${pes(a.n)}`) + noLugar(a.onde);
  return (a.n > 0 ? `${a.n === 1 ? 'faltou' : 'faltaram'} ${pes(a.n)}` : `tirar ${pes(-a.n)}`) + noLugar(a.onde);
}
const REVER = r => ({ rotulo: 'Ver uma a uma', r: { ...nada(), revisao: { motivo: 'Veja uma a uma e diga quais não são gente.', onde: null, ...r } } });

const FALTA = /\b(falt(?:a|am|ou|aram|ando|ava|avam)|esquec\w+|deix(?:ou|aram) (?:de (?:contar|marcar|ver)|passar)|nao (?:contou|contaram|marcou|marcaram|viu|pegou|detectou|reconheceu|achou|foram? (?:contad|marcad)\w+|esta\w* (?:contad|marcad)\w+|entr(?:ou|aram))|sem (?:marcacao|contar|marcar)|pass(?:ou|aram) batid\w+|fic(?:ou|aram) (?:de )?fora)\b/;
const TIRA = /\b(tir(?:a|ar|e|em|ando)|remov\w+|retir\w+|apag\w+|exclu\w+|elimin\w+|descont\w+|subtra\w+|diminu\w+|desconsider\w+|ignor\w+|sobr(?:ou|aram|a|am|ando)|exceto|menos)\b/;
const CITA = /\b(contou|contaram|contad[oa]s?|contando|deu|marcou|marcaram|marcad[oa]s?|marcando|mostr\w+|viu|dava|diz|disse|apontou|aparece\w*|pegou|colocou|botou|somou|achou|programa|sistema|motor|computador|maquina)\b/;
const FORTE = /\b(sao|eh|era|eram|sim|certo|correto|total|numero|fica|deixa|contei|contamos|conferi|deveria|devia|para|foram|estao|so|apenas|somente|muda|corrig\w+)\b/, FRACO = /\b(tem|ha|existem?|havia|tinha|vi|vejo|esta com|coloca|bota|poe|usa)\b/;
const VAZIO = re('\\bnao (?:tem|ha|existe|havia|tinha|aparece|vejo|vi) (?:mais )?(?:ninguem|GENTE|nenhuma?(?: GENTE)?|nada)\\b|\\bsem (?:ninguem|GENTE)\\b|\\b(?:nenhuma?|nada|ninguem)\\b(?: \\w+){0,3} (?:GENTE)\\b|\\bnenhuma GENTE\\b|\\bvazi[oa]\\b|^ninguem\\b');
const NAOGENTE = re('\\bnao (?:\\w+ ){0,2}?(?:GENTE|ninguem)\\b|\\bnao existem?\\b|\\bnao$');
const LIXO = re('\\b(?:GENTE|MARCA|tem|ha|existem?|havia|tinha|vi|vejo|a|o|as|os|e|eh|de|da|do|na|no|nas|nos|em|ao|que|eu|acho|so|apenas|somente|foto|imagem|tela|total|tod[oa]s?|inteir[oa]|nes[st][ae]|es[st][ae]|aqui|ai|mesmo|sim|entao|olha|bom|coloca|bota|poe|usa|certo|correto|numero|sao|contando|tudo|por|favor|agora|exat\\w+|realmente|verdade|juntas?|visiveis|ver|dentro|voce|me)\\b|[@#]|\\d+', 'g');

function trecho(txt, ctx, pend) {
  const { c, L, relativo, errado } = lugares(txt, ctx), r = nada(), temObj = OBJETOS.find(o => re(`\\b(?:${o[1]})\\b`).test(c)), obj = temObj ? temObj[0] : '';
  if (errado) { r.entendeu = false; r.motivo = `Não existe o ${errado}: o lado MASP vai de 01 a 10 e o lado Alameda Santos, de 01 a 08.`; return r; }
  const NN = '(\\d+|(?<=\\b(?:falta|faltou|mais|menos|tira|sobrou|remove|retira|apaga|contar) )uma?(?=$| @| #| ,| d[aeo]s? | n[ao]s? )|\\buma?(?= (?:unica |so )?(?:GENTE|ALGUEM|MARCA|a mais|a menos)))';
  const nums = [...c.matchAll(re(`\\b${NN}\\b(?: (?:outr[oa]s? )?(GENTE|ALGUEM|MARCA|OBJ))?`, 'g'))].map(m => ({ n: /\d/.test(m[1]) ? +m[1] : 1, artigo: !/\d/.test(m[1]), noun: m[2] || '', ini: m.index, coisa: Boolean(m[2]) && re(`^${OBJ}$`).test(m[2]), alguem: Boolean(m[2]) && re(`^${ALGUEM}$`).test(m[2]) }));
  const ps = nums.filter(x => !x.coisa), n = ps.length === 1 ? ps[0].n : null, nao = /\bnao\b/.test(c), mais = /\ba mais\b|\bdemais\b/.test(c), menos = /\b(?:a|de) menos\b/.test(c), cita = CITA.test(c.replace(/\bnao (?:conto|marco|vi|pego)u?\b/, ''));
  const lug = [...pend.splice(0), ...L].filter((o, i, a) => a.findIndex(x => eq(x, o)) === i), o1 = lug.length === 1 ? lug[0] : null, noNum = o => !o || o.tipo === 'setor' || o.tipo === 'lado' || o.tipo === 'qual';
  const plural = /\b(tudo|tod[oa]s|as|os|aquel[ea]s|ess[ea]s|est[ea]s|marcacoes|marcas|circulos|pontos|bolinhas|bolas)\b/.test(c) && !re('\\b(?:as|os) OBJ\\b').test(c);
  const rever = (motivo, onde = o1) => { r.revisao = { motivo, onde }; return r; };
  const oque = obj ? `Não sei onde está ${/^(moto|bicicleta|sombra|placa|árvore|barraca|lixeira|caixa|luz|parede)$/.test(obj) ? 'a' : 'o'} ${obj} na foto` : 'O texto não diz onde está o erro';
  const verObj = () => rever(oque + ': veja uma a uma e diga quais não são gente.');
  const difs = v => { if (lug.length && !lug.every(noNum)) { if (v < 0) r.acoes = lug.map(o => ({ t: 'tira', onde: o, n: -v })); else r.acoes = [{ t: 'dif', n: v, onde: null }]; } else r.acoes = (lug.length ? lug : [null]).map(o => ({ t: 'dif', n: v, onde: o })); if (!v) r.certo = true, r.acoes = []; return r; };
  const tirar = () => { r.acoes = lug.map(o => ({ t: 'tira', onde: o })); return r; };
  const pergunta = (texto, opcoes) => { r.pergunta = { texto, opcoes }; return r; };
  const nTotal = v => ({ rotulo: (v === 1 ? 'É ' : 'São ') + pes(v), r: com({ t: 'total', n: v, onde: noNum(o1) ? o1 : null }) }), nDif = (v, onde = noNum(o1) ? o1 : null) => ({ rotulo: v > 0 ? `Somar ${v}` : `Tirar ${-v}`, r: com({ t: 'dif', n: v, onde }) });

  if (/\bnao (?:precisa|tir\w+|mex\w+|mud\w+|apag\w+|alter\w+)\b/.test(c) || /\bnao (?:falt|sobr)\w+\b/.test(c)) { r.certo = true; return r; }
  if (nao && ps.length && (re('\\bnao (?:sao|eh|tem|ha|era|eram|foram|existem)? ?(?:so |apenas |mais )?(?:de )?\\d+(?! (?:sao|eh))').test(c) || re('\\d+(?: GENTE)? nao$').test(c))) { r.negado = true; pend.push(...lug); return r; }          // "não são 12": o número certo vem depois
  const tira = TIRA.test(c.replace(/\b(?:a|de) menos\b|\bmenos de\b/g, '')), falta = FALTA.test(c) && !/\bfalt\w+ (?:tirar|remover|apagar|retirar)\b/.test(c);
  if (falta && !(tira && !/\bmenos\b/.test(c)) && !/\bnao \w+ direito\b/.test(c)) {
    if (n !== null) return difs(n);
    if (ps.length > 1) return pergunta('Qual é o número certo?', [...ps.map(x => nDif(x.n)), REVER()]);
    if (obj && !re('\\bGENTE\\b|\\bninguem\\b').test(c) && !relativo) return verObj();
    r.recontar = true; return r;
  }
  if (/\bmais de\b|\bmenos de\b|\bquase\b/.test(c) && n !== null) return pergunta(`${pes(n)} é o número certo?`, [nTotal(n), REVER({ onde: o1 })]);
  if (mais || menos) {
    if (n === null) { if (menos && cita) { r.recontar = true; return r; } return rever('Não diz quantas a mais: veja uma a uma e diga quais não são gente.'); }
    if (cita || tira) return difs(menos ? n : -n);
    return pergunta(`${n} a ${mais ? 'mais' : 'menos'}: ${n === 1 ? 'faltou' : 'faltaram'} ou ${n === 1 ? 'sobrou' : 'sobraram'} na contagem?`, [{ rotulo: `Faltaram: somar ${n}`, r: difs(n) && com(...r.acoes) }, { rotulo: `Sobraram: tirar ${n}`, r: difs(-n) && com(...r.acoes) }].map((x, i, a) => (i === a.length - 1 && (r.acoes = []), x)));
  }
  if (tira) {
    if (/\b(?:exceto|menos)\b/.test(c) && NAOGENTE.test(c)) return rever('Entendi que só uma parte é gente: veja uma a uma.', null);
    if (n !== null) return difs(-n);
    if (ps.length > 1) return pergunta('Quantas é para tirar?', [...ps.map(x => nDif(-x.n)), REVER({ onde: o1 })]);
    if (relativo) return rever('Não sei achar esse lugar na foto: veja uma a uma e diga quais não são gente.');
    if (obj && !(plural && lug.length)) return verObj();
    if (lug.length) return tirar();
    if (/\b(tudo|tod[oa]s)\b/.test(c)) return pergunta('Tirar todas as marcações desta foto?', [{ rotulo: 'Sim, não tem ninguém', r: com({ t: 'total', n: 0, onde: null }) }, REVER()]);
    if (/\bsobr|\bmenos\b/.test(c) && !NAOGENTE.test(c)) { r.entendeu = false; return r; }
    return rever('Não diz qual tirar: veja uma a uma e diga quais não são gente.');
  }
  const some = c.match(/\b(?:mais|som\w+|acrescent\w+|adicion\w+|inclu\w+|aument\w+)(?: em)?(?: mais)? (\d+|uma?)\b/);
  if (some && ps.length === 1 && !ps[0].coisa) return difs(/\d/.test(some[1]) ? +some[1] : 1);
  if (re('\\b(?:sao|tem) sem GENTE\\b').test(c)) return pergunta('Sem ninguém, ou cem pessoas?', [nTotal(100), { rotulo: 'Não tem ninguém', r: com({ t: 'total', n: 0, onde: noNum(o1) ? o1 : null }) }]);
  const so = /\bso (?:as|os|ess|aquel)\w*\b/.test(c);
  if (VAZIO.test(c) && n === null) {
    if (relativo || (obj && !/\bvazi/.test(c))) return rever((relativo && !obj ? 'Não sei achar esse lugar na foto' : oque) + ': veja uma a uma e diga quais não são gente.');
    r.acoes = lug.length ? lug.map(o => (o.tipo === 'zona' || o.tipo === 'duvida' || o.tipo === 'lado' ? { t: 'tira', onde: o } : { t: 'total', n: 0, onde: o })) : [{ t: 'total', n: 0, onde: null }];
    return r;
  }
  if (NAOGENTE.test(c)) {
    if (n !== null) return difs(-n);
    if (so || relativo) return rever('Não sei achar esse lugar na foto: veja uma a uma e diga quais não são gente.', null);
    if (obj && !(plural && lug.length)) return verObj();
    return lug.length ? tirar() : obj ? verObj() : rever('O texto não diz qual marcação está errada: veja uma a uma e diga quais não são gente.');
  }
  if (n !== null && re('\\d+[^,]* (?:sao|eh|era|eram) (?:so |tudo |tod[oa]s |uma? )?OBJ\\b').test(c)) return difs(-n);          // "as 2 de baixo são placas"
  const faixa = c.match(/\b(\d+) (?:a|ou|ate|e) (\d+)\b/);
  if (ps.length > 1) {
    const vs = [...new Set(ps.map(x => x.n))];
    const de = c.match(/\bde (\d+)(?: GENTE)? para (\d+)\b/); if (de) { r.acoes = [{ t: 'total', n: +de[2], onde: noNum(o1) ? o1 : null }]; return r; }
    if (/\b(?:em vez|lugar|inves) de \d+/.test(c)) { const fora = +c.match(/\b(?:em vez|lugar|inves) de (\d+)/)[1], v = vs.filter(x => x !== fora); if (v.length === 1) { r.acoes = [{ t: 'total', n: v[0], onde: noNum(o1) ? o1 : null }]; return r; } }
    const soma = !faixa && ps.some(x => x.alguem) ? [ps.reduce((s, x) => s + x.n, 0)] : [];
    return pergunta('Qual é o número certo?', [...new Set([...soma, ...vs])].slice(0, 4).map(nTotal).concat(REVER({ onde: o1 })));
  }
  const emCoisa = relativo || re('\\b(?:n[oa]s?|perto|atras|sob|com|d[aeo]s?|ao) (?:\\w+ )?OBJ\\b').test(c), sobra = c.replace(LIXO, ' ').replace(/\s+/g, ' ').trim();
  if (n !== null) {
    if (/\b(?:em vez|lugar|inves) de \d+/.test(c)) { r.negado = true; r.vez = true; return r; }
    if (cita && !/\b(?:contei|contamos)\b/.test(c) && !/\bcertas?\b/.test(c)) { r.citado = n; pend.push(...lug); return r; }          // "contou 34": é o número do programa, não o certo
    if (!noNum(o1) || lug.length > 1 || emCoisa || ps[0].alguem || (!FORTE.test(c) && sobra) || (/\b(?:coloca|bota|poe)\b/.test(c)))
      return pergunta(`${pes(n)}: é o número certo, ou ${n === 1 ? 'faltou contar essa' : 'faltaram essas'}?`, [nTotal(n), nDif(n), REVER({ onde: o1 })]);
    r.acoes = [{ t: 'total', n, onde: o1 }]; return r;
  }
  if (/\berrad\w+|\bfals\w+|\bnao (?:\w+ )?(?:cert|corret|direito|bate|confere)\w*/.test(c)) {
    if (!lug.length || obj || relativo) return obj ? verObj() : rever('O texto não diz o que está errado: veja uma a uma e diga quais não são gente.');
    return pergunta(`O que fazer com as marcações ${lug.map(o => o.nome).join(' e ')}?`, [{ rotulo: 'Tirar todas elas', r: com(...lug.map(o => ({ t: 'tira', onde: o }))) }, REVER({ onde: o1 })]);
  }
  if (obj) return lug.length && plural && !cita ? tirar() : verObj();
  if (re('\\b(?:sao|eh) (?:(?:tudo|tod[oa]s|mesmo|realmente|sim|so|elas|eles) )*GENTE\\b').test(c) && !so) { r.certo = true; return r; }
  if (so && lug.length) return rever('Entendi que só uma parte é gente: veja uma a uma.', null);
  if (/\b(?:cert[oa]s?|corret[oa]s?|ok|perfeit[oa]|beleza|confere|bateu|boa)\b/.test(c)) { r.certo = true; return r; }
  if (relativo) return rever('Não sei achar esse lugar na foto: veja uma a uma e diga quais não são gente.');
  if (lug.length && /\bso\b/.test(c)) return rever('Entendi que só uma parte é gente: veja uma a uma.', null);
  if (lug.length) { pend.push(...lug); r.soLugar = true; return r; }
  if (re('\\b(?:repetid|duplicad|dobrad)\\w+|\\bduas vezes\\b').test(c)) return rever('Não sei qual foi contada duas vezes: veja uma a uma e tire a que sobra.');
  r.entendeu = !sobra; r.mudo = !sobra; return r;
}

const FALTANDO = re('(?:^|, )(?:(?:tem|ha|ainda|mais|[ae]h|sao|estao|esta) )*\\d+(?: (?:GENTE|ALGUEM))? \\| (?:(?:falt|sobr)ando|falt(?:ou|aram|am)|sobr(?:ou|aram|am))(?: (?!GENTE|ALGUEM|\\d|uma?\\b)[a-z]+)*(?: ,|$)');          // "tem 3 faltando", "3 pessoas faltaram": a diferença, não o total
const OUTROLUGAR = re('\\b(?:foto|imagem)\\b.*\\b(?:lugar|local|setor|piloto|drone)\\b.*\\berrad|\\b(?:foto|imagem) (?:aqui )?(?:nao )?(?:eh|foi|fica) (?:tirada |feita )?(?:[dn][oa] )?(?:masp|santos|setor|miqueias|igor|lado|outro)');
const CORRIGE = /\b(?:quer dizer|digo|alias|ops|opa|corrigindo|melhor dizendo)\b/;
export function interpretar(texto, ctx = {}) {
  let t = normalizar(texto);
  if (OUTROLUGAR.test(t) && !re('\\b(?:GENTE|MARCA|falt\\w+|sobr\\w+|tir\\w+)\\b').test(t.replace(/\btirada\b/, ''))) return { ...nada(), entendeu: false, motivo: 'para trocar o lugar ou o piloto, use "Local da foto" e "Piloto desta foto"' };
  // números que não são de pessoas: hora, metro, porcentagem, número da foto
  t = t.replace(/\b\d+ (?:h|hs|horas?) (?:e )?\d{1,2}\b(?! pessoas)/g, ' ').replace(/\b\d+ ?(?:h|hs|horas?|min|minutos?|m|metros?|segundos?|porcento|fotos?)\b/g, ' ').replace(/\b(?:\d+|uma) vez(?:es)?\b/g, ' repetida ')
    .replace(/\b(tirando|exceto|fora|menos) ([^,]*?[a-z]) (?=(?:sao|eh|tem|ficam?) \d+)/g, '$1 $2 , ').replace(/\b((?:sao|eh|certo|tem) \d+(?: pessoas?)?) nao (?=(?:sao |eh )?\d+$)/g, '$1 , nao ').replace(/\b(?:foto|imagem|rodada|piloto|drone|cartao|quadra|voo) (?:numero )?\d+\b/g, ' ');
  t = t.replace(CORRIGE, ' , ! ').replace(/\b(?:mas sim|mas|porem|so que|na verdade|porque|pois|sendo que|e sim|quando)\b/g, ' , ').replace(/ e (?=nao\b)/g, ' , ')
    .replace(re('(\\d+|GENTE|ALGUEM|ninguem) (?=(?:nao )?(?:sao|eh|tem|falt\\w+|sobr\\w+|tira|contou|as d|os d|n[oa] (?:masp|santos) \\d+ (?:sao|tem|eh))\\b)', 'g'), (m, a, pos, s) => (re('^(?:sao|eh|era|eram) (?:so |tudo |tod[oa]s |uma? )?OBJ\\b').test(s.slice(pos + m.length)) || FALTANDO.test(s.slice(0, pos + a.length) + ' | ' + s.slice(pos + m.length)) || /^\d+$/.test(a) && (/\b(?:masp|santos|setor|certo|setores)( numero)? $/.test(s.slice(0, pos)) || re('^(?:\\d+) nao (?:sao|eh|existe)').test(s.slice(pos)) ) || /\b(?:\d+) (?:\w+ )?$/.test(s.slice(0, pos)) && /^nao (?:sao|eh)/.test(s.slice(pos + m.length)) ? m : a + ' , '))
    .replace(/ e (?=(?:est\w+ (?:falt|sobr)\w+|som\w+|acrescent\w+|adicion\w+|bota|poe|coloca|as|os|aquel\w+|ess[ea]s?|contou|contaram|falt\w+|tir\w+|tem|sao|sobr\w+|esquec\w+|marcou|(?:n[oa] |o |a )?(?:masp|santos|setor)|\d+ (?:pessoas )?(?:n[oa]|d[oa]) (?:masp|santos|setor))\b)/g, ' , ');
  const pend = [], R = nada(), citados = []; let entendidos = 0, mudos = 0, negados = 0, motivo = '', perguntas = [], vez = false; const firmes = [];
  for (let c of t.split(',').map(x => x.trim())) {
    if (c.startsWith('!')) { R.acoes = []; perguntas = []; c = c.slice(1).trim(); }                  // "são 12, quer dizer, 13": vale o último
    if (!c) continue;
    const r = trecho(vez && /^\d+/.test(c) ? 'sao ' + c : c, ctx, pend);
    if (r.motivo) motivo = r.motivo;
    if (r.vez) vez = true;
    if (r.negado) { negados++; continue; }
    if (r.citado !== undefined) { citados.push(r.citado); continue; }
    if (r.soLugar) continue;
    if (r.mudo) { mudos++; continue; }
    if (!r.entendeu) { R.resto = true; continue; }
    entendidos++; if (/\b(?:cert[oa]|corret[oa]|real|verdadeiro|total|todo|contei|contamos)\b/.test(c)) for (const a of r.acoes) if (a.t === 'total' && !a.onde) firmes.push(a.n);
    for (const a of r.acoes) if (!R.acoes.some(b => eq(a, b))) R.acoes.push(a);
    if (r.revisao && !R.revisao) R.revisao = r.revisao;
    if (r.pergunta) perguntas.push(r.pergunta);
    R.recontar = R.recontar || r.recontar; R.certo = R.certo || r.certo;
  }
  if (new Set(firmes).size === 1) R.acoes = R.acoes.filter(a => a.t !== 'total' || a.onde || a.n === firmes[0]);          // "o número é 34, o certo é 12"
  const foto = R.acoes.filter(a => a.t === 'total' && !a.onde);
  if (perguntas.length && foto.length && !firmes.length) for (const a of perguntas.flatMap(p => p.opcoes.flatMap(o => o.r.acoes))) if (a.t === 'total' && !a.onde && !foto.some(b => b.n === a.n)) foto.push(a);          // "tinha 5, no fim tem 9": pergunta qual
  if (perguntas.length && foto.length) perguntas = [];                  // um número claro para a foto resolve o resto
  if (new Set(foto.map(a => a.n)).size > 1) { perguntas = [{ texto: 'Qual é o número certo?', opcoes: [...new Set(foto.map(a => a.n))].map(n => ({ rotulo: 'São ' + pes(n), r: com({ t: 'total', n, onde: null }) })).concat(REVER()) }]; R.acoes = []; }
  else if (foto.length) R.acoes = R.acoes.filter(a => a.t !== 'dif');                         // "são 12, contou 3 a mais": o número já diz tudo
  if (foto.length || R.acoes.some(a => a.t === 'dif' && a.n < 0)) R.revisao = null;
  if (R.acoes.some(a => a.t !== 'tira')) R.recontar = false;
  const qual = R.acoes.find(a => a.onde && a.onde.tipo === 'qual');
  if (qual && !perguntas.length) perguntas.push({ texto: `Qual setor: ${qual.onde.ids.map(nomeSet).join(' ou ')}?`, opcoes: qual.onde.ids.map(id => ({ rotulo: nomeSet(id), r: com(...R.acoes.map(a => (a === qual ? { ...a, onde: oSetor(id) } : a))) })) });
  if (perguntas.length) {
    const outras = qual ? [] : R.acoes, p = perguntas[0];
    R.pergunta = { texto: p.texto, opcoes: p.opcoes.map(o => ({ rotulo: o.rotulo, r: { ...o.r, acoes: [...outras, ...o.r.acoes], revisao: o.r.revisao || R.revisao } })) };
    R.acoes = []; R.revisao = null; R.recontar = false; R.certo = false; return R;
  }
  if (R.acoes.length || R.revisao || R.recontar) { R.acoes.sort((a, b) => (a.t !== 'tira') - (b.t !== 'tira')); R.certo = false; return R; }
  if (pend.length && !entendidos) { R.pergunta = { texto: `Tirar as marcações ${pend.map(o => o.nome).join(' e ')}?`, opcoes: [{ rotulo: 'Sim, tirar', r: com(...pend.map(o => ({ t: 'tira', onde: o }))) }, REVER({ onde: pend.length === 1 ? pend[0] : null })] }; return R; }
  if (R.certo) return R;
  if (citados.length === 1 && !entendidos) { R.pergunta = { texto: `${pes(citados[0])} é o número certo?`, opcoes: [{ rotulo: 'Sim, usar ' + citados[0], r: com({ t: 'total', n: citados[0], onde: null }) }, REVER()] }; return R; }
  R.entendeu = false; R.motivo = motivo || (negados ? 'O texto diz qual número está errado, mas não o certo.' : ''); return R;
}

// ---------- fala livre
// O que as pessoas mais dizem não traz número nem lugar exato: "tem muito mais gente", "contou pouco", "isso é o palco", "é o dobro". Aqui nada disso
// termina em "não entendi": vira conta em cima do número que está valendo (ctx.atual), pedido para riscar a área na foto, ou uma pergunta com respostas prontas.
// Além do que interpretar() devolve: area (texto que pede para riscar) e local (a pessoa fala do lugar da foto, não da contagem).
const redondo = n => { const p = n >= 2000 ? 100 : n >= 200 ? 10 : 1; return Math.round(n / p) * p; };
const TOTAL = n => com({ t: 'total', n, onde: null }), AREA = motivo => ({ ...nada(), area: motivo });
const METADE = { direita: { x: [0.5, 1], y: [0, 1], nome: 'da direita' }, esquerda: { x: [0, 0.5], y: [0, 1], nome: 'da esquerda' }, cima: { x: [0, 1], y: [0, 0.5], nome: 'de cima' }, baixo: { x: [0, 1], y: [0.5, 1], nome: 'de baixo' } };
const oposta = { direita: 'esquerda', esquerda: 'direita', cima: 'baixo', baixo: 'cima', masp: 'santos', santos: 'masp' };
const RISCAR = { rotulo: 'Riscar a área na foto', r: AREA('Arraste sobre a foto, em volta da parte errada.') }, RECONTA = { rotulo: 'Contar de novo', r: { ...nada(), recontar: true } };
export function perguntaFalta(a) {
  const ns = a >= 40 ? [1.1, 1.25, 1.5, 2].map(k => redondo(a * k)) : [2, 5, 10, 20].map(k => a + k);
  return { ...nada(), pergunta: { texto: `Entendi: falta gente. A foto está com ${pes(a)}. Quantas são?`, opcoes: [...[...new Set(ns)].map(n => ({ rotulo: n.toLocaleString('pt-BR'), r: TOTAL(n) })), { rotulo: 'Outro número', digitar: true }, RISCAR, RECONTA] } };
}
export function perguntaSobra(a) {
  const ns = a >= 40 ? [0.9, 0.75, 0.5].map(k => redondo(a * k)) : [a - 2, a - 5, Math.floor(a / 2)].filter(n => n >= 0);
  return { ...nada(), pergunta: { texto: `Entendi: contou a mais. A foto está com ${pes(a)}. Quantas são?`, opcoes: [...[...new Set(ns)].map(n => ({ rotulo: n.toLocaleString('pt-BR'), r: TOTAL(n) })), { rotulo: 'Outro número', digitar: true }, RISCAR, REVER()] } };
}
export function perguntaGeral(a, motivo = '') {
  return { ...nada(), pergunta: { texto: `${motivo || 'O que está errado nesta foto?'} Agora ela está com ${pes(a)}.`, opcoes: [{ rotulo: 'Falta gente', r: perguntaFalta(a) }, { rotulo: 'Contou a mais', r: perguntaSobra(a) }, RISCAR, { rotulo: 'Digitar o número certo', digitar: true }] } };
}
export function entender(texto, ctx = {}) {
  const t = normalizar(texto), a = ctx.atual, tem1 = r => r.test(t), num = /\d/.test(t.replace(/\b\d+ porcento\b/g, '')), comConta = typeof a === 'number' && a >= 0;
  const naoGente = re('\\bnao (?:\\w+ ){0,3}?(?:GENTE|contam?|contar|vale)\\b|\\b(?:tir|remov|apag|desconsider|ignor|exclu|elimin|descont)\\w*').test(t);
  if (tem1(/\b(?:setor|local|lugar|posicao|localizacao|piloto|drone)\b.*\b(?:errad|trocad|incorret|outr)[oa]s?\b|\bfora do (?:lugar|local)\b/) && !tem1(/\b(?:ponto|marcac|bolinha|circulo)/) && !num
    || tem1(/^(?:ess[ea]|est[ea]|a) (?:foto|imagem) (?:eh|foi|fica) (?:tirada )?d[oae]\b/) && !tem1(re('\\bGENTE\\b'))) return { ...nada(), entendeu: false, local: true, motivo: 'para mudar o lugar ou o piloto, escolha em "Local da foto" ou "Piloto desta foto"' };
  if (!comConta) return interpretar(texto, ctx);
  const cru = texto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), temNum = /\d/.test(cru.replace(/\b(?:masp|santos|setor|foto|quadra)\s*\d+/g, '')) || num && !/\b(?:masp|santos|setor|foto|quadra)\s*\d+/.test(cru);
  // "falta gente", dito de qualquer jeito e com qualquer lugar junto: nunca vira pergunta de tirar gente
  const faltaGente = /\bmais (?:gente|pessoas?|publico|povo)\b|\b(?:muito |super |bem )?(?:lotad[oa]|apertad[oa])\b|\bmuito chei[oa]\b|\b(?:cont\w+|numero|esta|ta|veio|deu) (?:\w+ ){0,2}(?:a menos|menos gente|pouc[oa]s?|baix[oa])\b|\b(?:falt\w+|esquec\w+|deix\w+ de|nao) (?:\w+ ){0,3}(?:contar|contou|contad[oa]s?|conta)\b|\bcort(?:ou|a|ando|ada|ado|ar|e)\b/.test(cru);
  const lugarInutil = /\b(?:predios?|casas?|telhados?|edificios?|construc\w+|paredes?|lajes?|varandas?|sacadas?|janelas?|inut\w+|fora do evento)\b/.test(cru);
  const marcado = /\b(?:marc\w+|bolinhas?|pontos?|circulos?)\b/.test(cru), tirar = /\b(?:tir\w+|remov\w+|apag\w+)\b/.test(cru);
  if (!temNum && !marcado && !tirar && (lugarInutil && !/\b(?:gente|pessoas?) (?:n[oa]s?|em cima d\w+) /.test(cru) || /\blugar(?:es)? ut\w+|\b(?:calcada|rua|pista|avenida)s? (?:tambem )?cont/.test(cru)) && !faltaGente) return { ...RECONTA.r, uteis: true };
  if (!temNum && !marcado && !tirar && faltaGente && !(lugarInutil && !/\bmais (?:gente|pessoas?)\b/.test(cru))) return { ...perguntaFalta(a), recontar: true };
  if (!temNum && /\b(?:cont[ae]r?|analis\w+|corrig\w+|corrija|olh[ae]|ve(?:ja|rifica\w*)|refa\w+) (?:\w+ ){0,6}(?:de novo|novamente|outra vez|direito|melhor|bem|cert[oa]|com atencao)\b|^\s*(?:corrija|corrige|corrigir|reconta\w*|refaz|refaca)\s*[.!]*$/.test(cru)) return RECONTA.r;
  // conta em cima do número de agora: dobro, metade, porcentagem
  const pc = t.match(/\b(\d+) porcento\b/);
  if (pc && !num) {
    const p = +pc[1] / 100, mais = tem1(/\b(?:mais|aument\w+|falt\w+|som\w+|acrescent\w+|sob[ea]\w*)\b/), menos = tem1(/\b(?:menos|tir\w+|diminu\w+|sobr\w+|descont\w+|reduz\w*|baix\w+|a mais)\b/);
    if (tem1(/\ba mais\b/) && tem1(CITA) || menos && !mais) return TOTAL(Math.max(0, Math.round(a * (1 - p))));
    if (mais) return TOTAL(Math.round(a * (1 + p)));
    return { ...nada(), pergunta: { texto: `${pc[1]}% para mais ou para menos?`, opcoes: [{ rotulo: 'Para mais: ' + Math.round(a * (1 + p)).toLocaleString('pt-BR'), r: TOTAL(Math.round(a * (1 + p))) }, { rotulo: 'Para menos: ' + Math.max(0, Math.round(a * (1 - p))).toLocaleString('pt-BR'), r: TOTAL(Math.max(0, Math.round(a * (1 - p)))) }] } };
  }
  if (!num && tem1(/\b(?:dobro|duas vezes mais|2 vezes mais)\b/)) return TOTAL(a * 2);
  if (!num && tem1(/\btriplo\b/)) return TOTAL(a * 3);
  if (!num && tem1(/\bmetade\b(?! d[aeo]s? (?:direita|esquerda|cima|baixo|foto|imagem|lado))/) && !tem1(/\b(?:direita|esquerda|cima|baixo)\b/)) return TOTAL(Math.round(a / 2));
  // um número para cada metade da foto: a foto vale a soma
  const cada = t.match(/\b(\d+)(?: pessoas)? (?:de|em|para|por) cada (?:um )?(?:lado|pista|metade|parte)\b/); if (cada) return TOTAL(2 * cada[1]);
  const lados = [...t.matchAll(/\b(direita|esquerda|cima|baixo|masp|santos)\b(?! \d{1,2}\b(?! pessoas| ,|$))/g)].map(m => m[1]), ns = [...t.matchAll(/\b\d+\b/g)].map(m => +m[0]);
  if (lados.length === 2 && ns.length === 2 && oposta[lados[0]] === lados[1] && !naoGente && !tem1(/\b(?:falt|sobr|mais|menos)\w*/)) return TOTAL(ns[0] + ns[1]);
  if (lados.length === 1 && METADE[lados[0]] && ns.length === 1 && !naoGente && !tem1(/\b(?:falt|sobr|mais|menos|contou|marcou)\w*/)) {
    const z = METADE[lados[0]], onde = lados[0] === 'direita' || lados[0] === 'esquerda' ? 'n' + z.nome.slice(1) : lados[0] === 'cima' ? 'em cima' : 'embaixo';
    return { ...nada(), pergunta: { texto: `${pes(ns[0])} só ${onde}, ou na foto toda?`, opcoes: [{ rotulo: `Só ${onde}`, r: com({ t: 'area', x: z.x, y: z.y, n: ns[0], nome: 'na metade ' + z.nome }) }, { rotulo: 'Na foto toda', r: TOTAL(ns[0]) }, RISCAR] } };
  }
  const objeto = re('\\bOBJ\\b').test(t);
  // "guarda-chuva também é gente", "tem gente embaixo da árvore": falta gente
  if (!num && (tem1(re('\\btambem (?:contam?|sao|eh|vale)\\b|\\b(?:sao|eh) GENTE tambem\\b')) || objeto && !naoGente && !tem1(CITA) && tem1(re('\\b(?:tem|ha|existe\\w*)(?: mais| muita| muitas)? GENTE\\b')))) return perguntaFalta(a);
  // sobra ou falta, dito sem número
  const muito = '(?:muito|bem|bastante|super|tao|um pouco|meio)';
  if (!num && !naoGente && !objeto && (tem1(re('\\b(?:GENTE|contou|contando|marcou|numero|contagem|total)\\b.*\\b(?:a mais|demais|exager\\w+|inflad\\w+)\\b')) && !tem1(/\bpouc[oa]s?\b|\bbaix[oa]\b/) || tem1(/\balt[oa]\b/) || tem1(re('\\b(?:tem|sao|ha|eh) (?:' + muito + ' )?menos\\b(?: GENTE)?')) || tem1(/\bexager\w+/))) return perguntaSobra(a);
  const maisQue = /\b(?:muito |bem |bastante )?mais (?:do )?que (?:isso|isto|essa?s?|\d+)\b/;
  if (!objeto && (tem1(maisQue) || !num && !naoGente && (
    tem1(re('\\b' + muito + ' mais\\b|\\b(?:tem|ha|existe\\w*|sao|ter|vejo) (?:' + muito + ' )?mais GENTE\\b|^mais GENTE\\b|\\bmultidao\\b|\\bpouc[oa]s?\\b|\\b(?:contagem|numero|total|valor|esta|muito|bem|tao|ficou|deu) (?:\\w+ )?baix[oa]\\b|^baix[oa]$|\\bcontou (?:a )?menos\\b'))
    || tem1(re('\\bnao (?:\\w+ ){0,2}(?:todo mundo|tod[oa]s|toda a? ?GENTE)\\b|\\bGENTE (?:que )?(?:nao (?:foi|foram|esta\\w*|ficou|ficaram|aparec\\w+|tem)|sem (?:bolinha|marca|ponto|circulo|contar))')))
    || num && /\bnao (?:sao|eh|tem) \d+/.test(t) && tem1(/\b(?:muito|bem|tem) mais\b/))) return perguntaFalta(a);
  if (!num && tem1(/^(?:por favor )?(?:pode )?(?:re ?cont\w*|recontagem|cont\w+ (?:tudo )?(?:de novo|novamente|outra vez)|refa\w+|(?:re)?analis\w+|verifi\w+|corrig\w+|arruma\w*|conserta\w*|tenta\w*)\b/)) return tem1(/cont|refa/) ? RECONTA.r : perguntaGeral(a);
  if (!num && tem1(/\bso (?:conta|vale|considera|usa|contar|considerar|contam|valem)\w*\b/)) return AREA('Arraste sobre a foto, em volta da parte que não vale.');
  const r = interpretar(texto, ctx);
  // dois números, um de cada lado da avenida: a foto guarda um número só, e vale a soma
  if (r.acoes.length === 2 && r.acoes.every(x => x.t === 'total' && x.onde && x.onde.tipo === 'lado') && r.acoes[0].onde.lado !== r.acoes[1].onde.lado) return TOTAL(r.acoes[0].n + r.acoes[1].n);
  if (objeto && !num && lados.length === 1 && METADE[lados[0]] && !r.acoes.length) {
    const z = METADE[lados[0]], F = { direita: [[0.6, 1], [0, 1]], esquerda: [[0, 0.4], [0, 1]], cima: [[0, 1], [0, 0.4]], baixo: [[0, 1], [0.6, 1]] }[lados[0]];
    return { ...nada(), pergunta: { texto: `Tirar da conta tudo o que está na parte ${z.nome}?`, opcoes: [{ rotulo: 'Sim, tirar', r: com({ t: 'area', x: F[0], y: F[1], n: 0, nome: 'na parte ' + z.nome }) }, RISCAR, REVER()] } };
  }
  if (r.revisao && !r.acoes.length && !r.recontar && !r.revisao.onde) {
    if (/\b(?:errad|fals|certo|direito|bate)\w*/.test(t) && !objeto && !naoGente && !/repetid|duplicad|dobrad|vezes/.test(t)) return perguntaGeral(a);
    const o = OBJETOS.find(q => re(`\\b(?:${q[1]})\\b`).test(t));
    return { ...r, area: `Arraste sobre a foto, em volta ${o ? (/^(moto|bicicleta|sombra|placa|árvore|barraca|lixeira|caixa|luz|parede)$/.test(o[0]) ? 'da ' : 'do ') + (o[0] === 'parede' ? 'construção' : o[0]).replace('construção', 'parte construída') : 'da parte errada'}. Tudo ali dentro sai da conta.` };
  }
  if (r.recontar && !r.acoes.length && !num) return perguntaFalta(a);
  if (!r.entendeu) return r.motivo && !negadoMuitoMais(t) ? { ...perguntaGeral(a, r.motivo) } : perguntaGeral(a);
  return r;
}
const negadoMuitoMais = t => /\bmais\b/.test(t);
