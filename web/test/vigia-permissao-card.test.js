'use strict';
// Aviso ao dono quando um card para num pedido de permissão que só ele decide.
const test = require('node:test');
const assert = require('node:assert/strict');
const { criarVigiaPermissaoCard } = require('../lib/vigia-permissao-card');

function montar() {
  let agora = 1_800_000_000_000;
  let cards = [];
  let fora = false;
  let quer = true;
  let falhaEnvio = false;
  let resultado; // o que o push.enviar devolve
  let mudo = false; // o runner não responde o estado
  const enviados = [];
  const autores = new Map(); // pedido -> colaborador
  const ativos = new Set(['maria']);
  const vigia = criarVigiaPermissaoCard({
    registro: { estado: () => ({ ok: true, agentes: [{ slug: 'ana', nome: 'Ana' }] }) },
    permissaoCard: {
      esperando: async () => (fora ? { ok: false, erro: 'fora do ar' } : { ok: true, cards }),
      principalDe: async () => (mudo ? { indisponivel: true } : {}),
      autorDoCard: (_a, _p, c) => autores.get(c.pendentePermissao.pedido) || null,
    },
    colaboradorAtivo: (id) => ativos.has(id),
    push: { enviar: async (a) => { if (falhaEnvio) throw new Error('sem chave'); enviados.push(a); return resultado; } },
    prefs: { alguemQuer: (t) => t === 'precisa_de_voce' && quer },
    relogio: () => agora, log: () => {},
  });
  return {
    vigia, enviados, autores,
    cards: (...pedidos) => { cards = pedidos.map((p) => ({ id: `card-${p}`, pendentePermissao: { pedido: p } })); },
    passa: (ms) => { agora += ms; },
    fora: (v) => { fora = v; },
    prefere: (v) => { quer = v; },
    falha: (v) => { falhaEnvio = v; },
    entrega: (v) => { resultado = v; },
    revoga: (id) => ativos.delete(id),
    emudece: (v) => { mudo = v; },
  };
}

test('a primeira leitura só grava; o pedido novo avisa uma vez', async () => {
  const t = montar();
  t.cards('a');
  await t.vigia.tick();
  t.passa(70000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0);
  t.cards('a', 'b');
  await t.vigia.tick();
  t.passa(70000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
});

test('pedido do colaborador ativo não avisa o dono; o de colaborador sem acesso avisa', async () => {
  const t = montar();
  await t.vigia.tick();
  t.autores.set('a', 'maria');
  t.autores.set('b', 'revogada');
  t.cards('a');
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0);
  t.cards('a', 'b');
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
});

test('1 aviso por minuto sem perder o que caiu no intervalo, se ainda estiver aberto', async () => {
  const t = montar();
  await t.vigia.tick();
  t.cards('a', 'b', 'c');
  await t.vigia.tick();
  t.passa(10000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
  t.cards('a', 'b');
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 2);
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 2, 'o c foi resolvido antes da vez dele');
});

test('runner fora do ar não é transição; preferência desligada não envia; envio que falha é repetido', async () => {
  const t = montar();
  t.fora(true);
  await t.vigia.tick();
  t.fora(false);
  t.cards('a');
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0, 'a primeira leitura que deu certo só grava');
  t.fora(true);
  await t.vigia.tick();
  t.fora(false);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0);
  t.prefere(false);
  t.cards('a', 'b');
  await t.vigia.tick();
  t.prefere(true);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0);
  t.falha(true);
  t.cards('a', 'b', 'c');
  await t.vigia.tick();
  t.falha(false);
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
});

test('rodadas não se sobrepõem', async () => {
  let solta; let leituras = 0;
  const vigia = criarVigiaPermissaoCard({
    registro: { estado: () => ({ ok: true, agentes: [{ slug: 'ana', nome: 'Ana' }] }) },
    permissaoCard: { esperando: () => { leituras += 1; return new Promise((r) => { solta = () => r({ ok: false }); }); } },
    colaboradorAtivo: () => false, push: {}, prefs: {}, log: () => {},
  });
  const primeira = vigia.tick();
  await vigia.tick();
  assert.equal(leituras, 1);
  solta();
  await primeira;
});

test('nenhum aparelho inscrito recebeu: repete na próxima janela; sem inscrição não insiste', async () => {
  const t = montar();
  await t.vigia.tick();
  t.entrega({ inscricoes: 2, ok: 0, falhas: [{ status: 500 }] });
  t.cards('a');
  await t.vigia.tick();
  t.passa(60000);
  t.entrega({ inscricoes: 2, ok: 1, falhas: [] });
  await t.vigia.tick();
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 2);
  t.entrega({ inscricoes: 0, ok: 0, falhas: [] });
  t.cards('a', 'b');
  await t.vigia.tick();
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 3);
});

test('colaborador que perde o acesso com o pedido aberto: o dono é avisado, inclusive do que já existia na primeira leitura', async () => {
  for (const jaExistia of [false, true]) {
    const t = montar();
    t.autores.set('a', 'maria');
    if (!jaExistia) await t.vigia.tick();
    t.cards('a');
    await t.vigia.tick();
    assert.equal(t.enviados.length, 0);
    t.revoga('maria');
    await t.vigia.tick();
    t.passa(70000);
    await t.vigia.tick();
    assert.equal(t.enviados.length, 1);
    assert.equal(t.enviados[0].url, '/', 'agente sem painel');
  }
});

test('inscrições ilegíveis (inscricoes 0 com falha): o aviso continua pendente', async () => {
  const t = montar();
  await t.vigia.tick();
  t.entrega({ inscricoes: 0, ok: 0, falhas: [{ motivo: 'arquivo ilegível' }] });
  t.cards('a');
  await t.vigia.tick();
  t.passa(60000);
  t.entrega({ inscricoes: 1, ok: 1, falhas: [] });
  await t.vigia.tick();
  t.passa(60000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 2);
});

test('a prova deixa de valer (conversa principal trocada): o dono é avisado uma vez; runner sem resposta não avisa', async () => {
  const t = montar();
  t.autores.set('a', 'maria');
  await t.vigia.tick();
  t.cards('a');
  await t.vigia.tick();
  t.emudece(true);
  t.autores.delete('a');
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0, 'sem resposta do runner não é transição');
  t.emudece(false);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
  t.passa(70000);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1, 'o que já foi avisado não se repete');
});

test('primeira leitura sem resposta do estado não conta: o pedido do colaborador é classificado depois', async () => {
  const t = montar();
  t.autores.set('a', 'maria');
  t.cards('a');
  t.emudece(true);
  await t.vigia.tick();
  t.emudece(false);
  await t.vigia.tick();
  assert.equal(t.enviados.length, 0);
  t.revoga('maria');
  await t.vigia.tick();
  assert.equal(t.enviados.length, 1);
});
