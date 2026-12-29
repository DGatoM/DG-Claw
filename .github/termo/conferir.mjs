// Confere se a conta que abriu o pull request aceitou o Termo de Contribuição (CLA.md, item 7).
//
// Roda pelo workflow termo-de-contribuicao.yml, sempre com o código da branch padrão: nunca executa nem
// baixa nada do PR. Só olha contas pelo identificador numérico autenticado do GitHub; nome de autor de
// commit não entra na conta, porque qualquer pessoa escreve o que quiser ali. Quem envia trecho de outra
// pessoa declara a origem no próprio PR (CLA.md, item 5).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Mudou o CLA.md de modo relevante? Suba a versão aqui, no CLA.md e no CONTRIBUTING.md: o teste confere.
export const VERSAO = '1';
export const FRASE = `Li e aceito o Termo de Contribuição do DG Claw, versão ${VERSAO}.`;
export const CONTEXTO = 'termo-de-contribuicao';
export const DISPENSADAS = new Map([
  [128907443, 'conta de quem mantém o projeto'],
  [49699333, 'robô de atualização (dependabot)'],
]);
const ROBO = 41898282; // github-actions[bot]
const PEDIDO = `<!-- termo-de-contribuicao:pedido:v${VERSAO} -->`;
const registroDe = (id) => `<!-- termo-de-contribuicao:aceite:v${VERSAO}:${id} -->`;

/** Decide o que fazer, sem rede. `comentarios` é a lista inteira do PR; `ref` é o commit do CLA.md em vigor. */
export function avaliar(pr, todos, ref = 'main') {
  const id = pr.user?.id;
  if (DISPENSADAS.has(id)) {
    return { estado: 'success', descricao: `Dispensado: ${DISPENSADAS.get(id)}` };
  }
  // Conta apagada: sem identificador não há como conferir quem aceitou.
  if (!id) return { estado: 'pending', descricao: 'A conta que abriu o PR não existe mais' };

  // Quem tem permissão de escrita consegue editar comentário alheio, e o autor continua o mesmo. Por isso
  // comentário editado não vale, nem como aceite nem como registro do robô.
  const comentarios = todos.filter((c) => c.created_at && c.created_at === c.updated_at);
  const doRobo = comentarios.filter((c) => c.user?.id === ROBO).map((c) => c.body ?? '');
  const aceito = { estado: 'success', descricao: `Termo aceito, versão ${VERSAO}` };
  if (doRobo.some((b) => b.startsWith(registroDe(id)))) return aceito;

  const aceite = comentarios.find((c) => c.user?.id === id && (c.body ?? '').trim() === FRASE);
  if (aceite) {
    return {
      ...aceito,
      comentar: `${registroDe(id)}\nAceite do Termo de Contribuição registrado: conta \`${pr.user.login}\` `
        + `(identificador ${id}), versão ${VERSAO}, em ${aceite.created_at}. `
        + `[Comentário do aceite](${aceite.html_url}). Obrigado!`,
    };
  }
  const pendente = { estado: 'pending', descricao: 'Falta o aceite do termo por quem abriu o PR' };
  if (doRobo.some((b) => b.startsWith(PEDIDO))) return pendente;
  return {
    ...pendente,
    comentar: `${PEDIDO}\nObrigado pela contribuição! Antes de incorporar, o projeto pede que a conta que abriu `
      + 'este PR aceite o [Termo de Contribuição do DG Claw](https://github.com/DGatoM/DG-Claw/blob/' + ref + '/CLA.md). '
      + `Para aceitar, responda com um comentário igual a esta frase, sem mudar nada:\n\n\`\`\`\n${FRASE}\n\`\`\``,
  };
}

/** Confere o PR `numero`, ou todos os abertos quando não há número (o termo mudou na branch padrão). */
export async function conferir({ repo, numero, token, ref = 'main', buscar = fetch, api = 'https://api.github.com' }) {
  async function chamar(caminho, corpo) {
    const r = await buscar(`${api}/repos/${repo}${caminho}`, {
      method: corpo ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(corpo && { 'content-type': 'application/json' }),
      },
      ...(corpo && { body: JSON.stringify(corpo) }),
    });
    if (!r.ok) throw new Error(`GitHub respondeu ${r.status} em ${corpo ? 'POST' : 'GET'} ${caminho}`);
    return r.json();
  }

  async function listar(caminho) {
    const tudo = [];
    for (let pagina = 1; ; pagina += 1) {
      const lote = await chamar(`${caminho}${caminho.includes('?') ? '&' : '?'}per_page=100&page=${pagina}`);
      tudo.push(...lote);
      if (lote.length < 100) return tudo;
    }
  }

  const abertos = await listar('/pulls?state=open');
  const alvo = abertos.find((pr) => pr.number === numero);
  if (numero && !alvo) return [];
  // O status é do commit, e não do PR: dois PRs com o mesmo commit dividem o check. Ele só fica verde
  // quando todos eles têm o aceite de quem abriu.
  const shas = new Set((alvo ? [alvo] : abertos).map((pr) => pr.head.sha));
  const resultados = [];
  for (const sha of shas) {
    let final = null;
    for (const pr of abertos.filter((x) => x.head.sha === sha)) {
      const r = avaliar(pr, await listar(`/issues/${pr.number}/comments`), ref);
      // O registro vem antes do status: se a gravação falhar, o check não fica verde.
      if (r.comentar) await chamar(`/issues/${pr.number}/comments`, { body: r.comentar });
      if (!final || r.estado !== 'success') final = r;
    }
    // O GitHub aceita um número limitado de status por commit: só publica quando a decisão muda.
    const atual = (await listar(`/commits/${sha}/statuses`)).find((x) => x.context === CONTEXTO);
    if (atual?.state !== final.estado || atual?.description !== final.descricao) {
      await chamar(`/statuses/${sha}`, { state: final.estado, context: CONTEXTO, description: final.descricao });
    }
    resultados.push({ sha, estado: final.estado, descricao: final.descricao });
  }
  return resultados;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const evento = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const numero = evento.pull_request?.number ?? evento.issue?.number;
  // Só o push do termo na branch padrão roda sem número: nele, todos os PRs abertos são conferidos de novo.
  if (!Number.isInteger(numero) && process.env.GITHUB_EVENT_NAME !== 'push') {
    throw new Error('O evento não traz o número do PR');
  }
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token, GITHUB_SHA: ref } = process.env;
  const resultados = await conferir({ repo, numero, token, ref });
  for (const r of resultados) console.log(`${r.sha}: ${r.estado} (${r.descricao})`);
  if (!resultados.length) console.log('Nenhum PR aberto para conferir');
}
