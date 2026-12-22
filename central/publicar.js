// Ligação entre o link do operador e o link de resultados.
// O link de resultados é uma página no GitHub. Para gravar lá, o operador usa uma chave de acesso
// criada pelo dono da conta, que fica guardada só neste aparelho e só vale para este repositório.

const REPO = 'marciospeedcam/painel-paulista';
const API = 'https://api.github.com/repos/' + REPO;
const ONDE = 'central-chave';

export function temChave() { return Boolean(lerChave()); }
function lerChave() { try { return localStorage.getItem(ONDE) || ''; } catch { return ''; } }
export function guardarChave(c) { try { c ? localStorage.setItem(ONDE, c.trim()) : localStorage.removeItem(ONDE); return true; } catch { return false; } }

async function pedir(caminho, opcoes) {
  const r = await fetch(API + caminho, {
    ...opcoes,
    headers: { Authorization: 'Bearer ' + lerChave(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opcoes && opcoes.headers) },
    cache: 'no-store',
  });
  return r;
}

// Confere se a chave guardada consegue gravar no repositório. Devolve { ok, texto }.
export async function testar() {
  if (!temChave()) return { ok: false, texto: 'Falta a chave de acesso.' };
  let r;
  try { r = await pedir(''); } catch { return { ok: false, texto: 'Sem internet, ou o GitHub não respondeu.' }; }
  if (r.status === 401) return { ok: false, texto: 'O GitHub não aceitou a chave. Confira se copiou inteira ou se ela venceu.' };
  if (r.status === 403 || r.status === 404) return { ok: false, texto: 'A chave não tem acesso a este repositório.' };
  if (!r.ok) return { ok: false, texto: 'O GitHub respondeu com erro ' + r.status + '.' };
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
