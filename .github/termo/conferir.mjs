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

/** Decide o que fazer, sem rede. `comentarios` é a lista inteira do PR. */
export function avaliar(pr, comentarios) {
  const id = pr.user?.id;
  if (DISPENSADAS.has(id)) {
    return { estado: 'success', descricao: `Dispensado: ${DISPENSADAS.get(id)}` };
  }
  // Conta apagada: sem identificador não há como conferir quem aceitou.
  if (!id) return { estado: 'pending', descricao: 'A conta que abriu o PR não existe mais' };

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
      + 'este PR aceite o [Termo de Contribuição do DG Claw](https://github.com/DGatoM/DG-Claw/blob/main/CLA.md). '
      + `Para aceitar, responda com um comentário igual a esta frase, sem mudar nada:\n\n\`\`\`\n${FRASE}\n\`\`\``,
  };
}

export async function conferir({ repo, numero, token, buscar = fetch, api = 'https://api.github.com' }) {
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

  const pr = await chamar(`/pulls/${numero}`);
  if (pr.state !== 'open') return { estado: 'ignorado', descricao: 'PR fechado' };
  const comentarios = [];
  for (let pagina = 1; ; pagina += 1) {
    const lote = await chamar(`/issues/${numero}/comments?per_page=100&page=${pagina}`);
    comentarios.push(...lote);
    if (lote.length < 100) break;
  }
  const r = avaliar(pr, comentarios);
  // O registro vem antes do status: se a gravação falhar, o check não fica verde.
  if (r.comentar) await chamar(`/issues/${numero}/comments`, { body: r.comentar });
  await chamar(`/statuses/${pr.head.sha}`, { state: r.estado, context: CONTEXTO, description: r.descricao });
  return r;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const evento = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const numero = evento.pull_request?.number ?? evento.issue?.number;
  if (!Number.isInteger(numero)) throw new Error('O evento não traz o número do PR');
  const r = await conferir({ repo: process.env.GITHUB_REPOSITORY, numero, token: process.env.GITHUB_TOKEN });
  console.log(`PR ${numero}: ${r.estado} (${r.descricao})`);
}
