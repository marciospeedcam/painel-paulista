// Ligação entre o link do operador e o link de resultados.
// O link de resultados é uma página no GitHub. Para gravar lá, o operador usa uma chave de acesso
// criada pelo dono da conta, que fica guardada só neste aparelho e só vale para este repositório.

const REPO = 'marciospeedcam/painel-paulista';
const API = 'https://api.github.com/repos/' + REPO;
const ONDE = 'central-chave';
const RAMO = 'main';

export function temChave() { return Boolean(lerChave()); }
function lerChave() { try { return localStorage.getItem(ONDE) || ''; } catch { return ''; } }
export function guardarChave(c) { try { c ? localStorage.setItem(ONDE, c.trim()) : localStorage.removeItem(ONDE); return true; } catch { return false; } }

async function pedir(caminho, opcoes) {
  const r = await fetch(API + caminho, {
    ...opcoes,
    headers: { Authorization: 'Bearer ' + lerChave(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opcoes && opcoes.headers) },
    cache: 'no-store', signal: AbortSignal.timeout(30000),          // internet presa: desiste em 30 segundos, em vez de travar o botão
  });
  return r;
}

// Confere se a chave guardada consegue gravar no repositório. Devolve { ok, texto }.
export async function testar() {
  if (!temChave()) return { ok: false, texto: 'Falta a chave de acesso.' };
  let r;
  try { r = await pedir(''); } catch { return { ok: false, passageiro: true, texto: 'Sem internet, ou o GitHub não respondeu.' }; }
  if (r.status === 401) return { ok: false, texto: 'O GitHub não aceitou a chave. Confira se copiou inteira ou se ela venceu.' };
  if (r.status === 403 || r.status === 404) return { ok: false, texto: 'A chave não tem acesso a este repositório.' };
  if (!r.ok) return { ok: false, passageiro: true, texto: 'O GitHub respondeu com erro ' + r.status + '.' };
  const j = await r.json();
  if (!(j.permissions && j.permissions.push)) return { ok: false, texto: 'A chave só consegue ler. Ela precisa da permissão de escrever em "Contents".' };
  return { ok: true, texto: 'Ligada: a chave foi aceita. A primeira publicação confirma que ela consegue gravar.' };
}

function base64(texto) {
  const bytes = new TextEncoder().encode(texto);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Grava um arquivo JSON no repositório (cria ou substitui). Devolve { ok, texto }.
export async function gravarJson(arquivo, objeto, mensagem) {
  try {
    let sha;
    const atual = await pedir('/contents/' + arquivo);
    if (atual.ok) sha = (await atual.json()).sha;
    else if (atual.status !== 404) return { ok: false, texto: 'Não consegui ler o arquivo no GitHub (erro ' + atual.status + ').' };
    const r = await pedir('/contents/' + arquivo, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: mensagem, content: base64(JSON.stringify(objeto, null, 1) + '\n'), sha }),
    });
    if (r.status === 409 || r.status === 422) return { ok: false, texto: 'Outra publicação chegou ao mesmo tempo. Tente de novo.' };
    if (r.status === 401) return { ok: false, texto: 'O GitHub não aceitou a chave. Ela pode ter vencido.' };
    if (r.status === 403 || r.status === 404) return { ok: false, texto: 'A chave não tem permissão de escrever. Ao criar a chave, marque "Contents" com leitura e escrita para este repositório.' };
    if (!r.ok) return { ok: false, texto: 'O GitHub recusou a gravação (erro ' + r.status + ').' };
    return { ok: true, texto: 'Publicado. O link de resultados mostra a novidade em cerca de um minuto.' };
  } catch {
    return { ok: false, texto: 'Sem internet, ou o GitHub não respondeu. Nada foi publicado.' };
  }
}

function deBase64(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

// Lê um arquivo JSON direto do repositório (sem esperar o site atualizar). Devolve { ok, existe, json, texto }.
// paraGravar: lê primeiro em que ponto o repositório está e lê o arquivo exatamente desse ponto (topo). Quem grava por cima devolve o
// mesmo topo: se outra publicação entrou no meio, o GitHub recusa, em vez de a rodada dela sumir do índice.
export async function lerJson(arquivo, paraGravar = false) {
  try {
    let topo = '';
    if (paraGravar) {
      const ref = await pedir('/git/ref/heads/' + RAMO);
      if (ref.status === 401) return { ok: false, texto: 'O GitHub não aceitou a chave. Ela pode ter vencido.' };
      if (ref.status === 403 || ref.status === 404) return { ok: false, texto: 'A chave não tem acesso a este repositório.' };
      if (!ref.ok) return { ok: false, texto: 'O GitHub respondeu com erro ' + ref.status + '.' };
      topo = (await ref.json()).object.sha;
    }
    const r = await pedir('/contents/' + arquivo + '?ref=' + (topo || RAMO));
    if (r.status === 404) return { ok: true, existe: false, json: null, topo };
    if (!r.ok) return { ok: false, texto: 'Não consegui ler o que já está publicado (erro ' + r.status + ').' };
    const j = await r.json();
    return { ok: true, existe: true, json: JSON.parse(deBase64(j.content)), topo };
  } catch {
    return { ok: false, texto: 'Sem internet, ou o GitHub não respondeu.' };
  }
}

// Grava vários arquivos de uma vez só (um envio, uma atualização do site).
// lista: [{ caminho, texto }] para gravar ou [{ caminho, apagar: true }] para tirar. Devolve { ok, texto }.
// topo: o ponto do repositório em que o índice foi lido (lerJson com paraGravar).
export async function gravarArquivos(lista, mensagem, topo) {
  const json = async (caminho, corpo, metodo) => {
    const r = await pedir(caminho, corpo ? { method: metodo || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) } : undefined);
    return { r, j: r.ok ? await r.json() : null };
  };
  try {
    const com = await json('/git/commits/' + topo);
    if (!com.r.ok) return { ok: false, texto: 'Não consegui ler o repositório (erro ' + com.r.status + ').' };
    const arv = await json('/git/trees', {
      base_tree: com.j.tree.sha,
      tree: lista.map(a => a.apagar ? { path: a.caminho, mode: '100644', type: 'blob', sha: null } : { path: a.caminho, mode: '100644', type: 'blob', content: a.texto }),
    });
    if (arv.r.status === 403 || arv.r.status === 404) return { ok: false, texto: 'A chave não tem permissão de escrever. Ao criar a chave, marque "Contents" com leitura e escrita para este repositório.' };
    if (!arv.r.ok) return { ok: false, texto: 'O GitHub recusou a gravação (erro ' + arv.r.status + ').' };
    const novo = await json('/git/commits', { message: mensagem, tree: arv.j.sha, parents: [topo] });
    if (!novo.r.ok) return { ok: false, texto: 'O GitHub recusou a gravação (erro ' + novo.r.status + ').' };
    const muda = await json('/git/refs/heads/' + RAMO, { sha: novo.j.sha }, 'PATCH');
    if (muda.r.ok) return { ok: true, texto: 'Publicado. O link de resultados mostra a novidade em cerca de um minuto.' };
    if (muda.r.status !== 422 && muda.r.status !== 409) return { ok: false, texto: 'O GitHub recusou a gravação (erro ' + muda.r.status + ').' };
    return { ok: false, texto: 'Outra publicação chegou ao mesmo tempo. Tente de novo.' };
  } catch {
    return { ok: false, texto: 'Sem resposta do GitHub. Tente publicar de novo: se a rodada já tiver entrado, o aplicativo avisa e não duplica.' };
  }
}
