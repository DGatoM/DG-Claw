// O aceite do Termo de Contribuição, contra um GitHub falso em memória.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { avaliar, conferir, FRASE, VERSAO } from '../../.github/termo/conferir.mjs';

const RAIZ = new URL('../../', import.meta.url);
const ler = (p) => readFileSync(new URL(p, RAIZ), 'utf8');
const ANA = { id: 1001, login: 'ana' };
const BIA = { id: 1002, login: 'bia' };
const ROBO = { id: 41898282, login: 'github-actions[bot]' };
const HORA = '2026-12-29T12:00:00Z';
const com = (user, body, mais) => ({ user, body, created_at: HORA, updated_at: HORA, html_url: 'https://github.com/x', ...mais });

// `prs`: [{ pr, comentarios }]. Devolve os status publicados, na ordem.
function github(prs, falhar = () => false) {
  const status = [];
  const buscar = async (url, { method, body }) => {
    const u = new URL(url);
    if (falhar(method, u.pathname)) return { ok: false, status: 500 };
    const p = Number(u.searchParams.get('page'));
    const pagina = (l) => l.slice((p - 1) * 100, p * 100);
    const doPr = () => prs.find((x) => u.pathname.includes(`/issues/${x.pr.number}/`)).comentarios;
    let r = {};
    if (method === 'GET' && u.pathname.endsWith('/pulls')) r = pagina(prs.map((x) => x.pr).filter((x) => x.state === 'open'));
    else if (method === 'GET' && u.pathname.endsWith('/statuses')) r = pagina(status.filter((x) => u.pathname.includes(x.sha)).reverse());
    else if (method === 'GET') r = pagina(doPr());
    else if (u.pathname.includes('/statuses/')) status.push({ sha: u.pathname.split('/').pop(), ...JSON.parse(body) });
    else doPr().push(com(ROBO, JSON.parse(body).body));
    return { ok: true, status: 200, json: async () => r };
  };
  return { status, comentarios: prs[0].comentarios, rodar: (numero = 7) => conferir({ repo: 'd/r', numero, token: 't', ref: 'c0ffee', buscar }) };
}
const aberto = (user, number = 7, sha = 'abc') => ({ number, state: 'open', user, head: { sha } });
const um = (pr, comentarios, falhar) => github([{ pr, comentarios }], falhar);

test('pede uma vez só, registra o aceite e libera o check no SHA atual', async () => {
  const g = um(aberto(ANA), []);
  await g.rodar(); await g.rodar();
  assert.equal(g.comentarios.length, 1);
  assert.ok(g.comentarios[0].body.includes(FRASE));
  assert.ok(g.comentarios[0].body.includes('/blob/c0ffee/CLA.md'));
  assert.deepEqual(g.status.map((s) => s.state), ['pending']);
  g.comentarios.push(com(ANA, `  ${FRASE}\n`));
  await g.rodar(); await g.rodar();
  assert.equal(g.comentarios.length, 3);
  assert.ok(g.comentarios[2].body.includes('identificador 1001'));
  assert.deepEqual(g.status.slice(1).map((s) => [s.sha, s.state]), [['abc', 'success']]);
});

test('o registro do robô vale mesmo se o comentário de aceite for apagado', async () => {
  const g = um(aberto(ANA), [com(ANA, FRASE)]);
  await g.rodar();
  g.comentarios.shift();
  assert.equal((await g.rodar())[0].estado, 'success');
});

test('acha o aceite depois do comentário 100', async () => {
  const g = um(aberto(ANA), [...Array.from({ length: 230 }, () => com(BIA, 'oi')), com(ANA, FRASE)]);
  assert.equal((await g.rodar())[0].estado, 'success');
});

test('aceite de outra conta, frase diferente e marca falsa não liberam', () => {
  const marca = `<!-- termo-de-contribuicao:aceite:v${VERSAO}:1001 -->`;
  for (const c of [com(BIA, FRASE), com(ANA, `> ${FRASE}`), com(ANA, FRASE.replace(/versão.*/, 'versão 0.')),
    com(ANA, marca), com({ id: 5, login: 'github-actions[bot]' }, marca), com(ROBO, `citando ${marca}`),
    com(ROBO, marca.replace('1001', '10011')), com(null, FRASE),
    com(ANA, FRASE, { updated_at: '2026-12-29T13:00:00Z' }), com(ROBO, marca, { updated_at: '2026-12-29T13:00:00Z' })]) {
    assert.equal(avaliar(aberto(ANA), [c]).estado, 'pending', JSON.stringify(c));
  }
});

test('a dispensa é pelo identificador da conta, nunca pelo nome', () => {
  assert.equal(avaliar(aberto({ id: 128907443, login: 'x' }), []).estado, 'success');
  assert.equal(avaliar(aberto({ id: 9, login: 'DGatoM' }), []).estado, 'pending');
  assert.equal(avaliar(aberto(null), [com(null, FRASE)]).estado, 'pending');
});

test('se o registro não grava, o check não fica verde', async () => {
  const g = um(aberto(ANA), [com(ANA, FRASE)], (m, p) => m === 'POST' && p.endsWith('/comments'));
  await assert.rejects(g.rodar(), /500/);
  assert.equal(g.status.length, 0);
});

test('dois PRs com o mesmo commit só ficam verdes quando os dois aceitaram', async () => {
  const bia = [];
  const g = github([{ pr: aberto(ANA), comentarios: [com(ANA, FRASE)] }, { pr: aberto(BIA, 8), comentarios: bia }]);
  await g.rodar(7); await g.rodar(8);
  assert.deepEqual(g.status.map((s) => s.state), ['pending']);
  bia.push(com(BIA, FRASE));
  await g.rodar(8);
  assert.equal(g.status.at(-1).state, 'success');
});

test('sem número (o termo mudou), confere todos os PRs abertos', async () => {
  const antigo = com(ROBO, '<!-- termo-de-contribuicao:aceite:v0:1001 -->');
  const g = github([{ pr: aberto(ANA), comentarios: [antigo] }, { pr: aberto(BIA, 8, 'def'), comentarios: [com(BIA, FRASE)] }]);
  await g.rodar(null);
  assert.deepEqual(g.status.map((s) => [s.sha, s.state]), [['abc', 'pending'], ['def', 'success']]);
});

test('PR fechado não recebe comentário nem status', async () => {
  const g = um({ ...aberto(ANA), state: 'closed' }, []);
  await g.rodar();
  assert.equal(g.comentarios.length + g.status.length, 0);
});

test('o termo e o CONTRIBUTING dizem a mesma versão e a mesma frase', () => {
  assert.ok(ler('CLA.md').includes(`**Versão ${VERSAO}**`));
  assert.ok(ler('CLA.md').includes(FRASE));
  assert.ok(ler('CONTRIBUTING.md').includes(FRASE));
});

test('o workflow nunca baixa o código do PR', () => {
  const w = ler('.github/workflows/termo-de-contribuicao.yml');
  assert.deepEqual(w.match(/^\s+ref:.*$/gm).map((l) => l.trim()), ['ref: ${{ github.event.repository.default_branch }}']);
  assert.ok(!/head\.(sha|ref)|contents: write/.test(w));
});
