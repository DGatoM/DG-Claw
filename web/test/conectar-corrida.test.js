'use strict';
// Corrida apontada na revisão adversarial do PR #86: em "Gerar novo link", a consulta disparada depois do
// DELETE pode chegar DEPOIS do POST que começou o login novo. O estado velho ("nenhum") não pode
// sobrescrever o login em andamento. O módulo conectar-cartoes.js roda num vm com fetch controlado à mão.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUB = path.join(__dirname, '..', 'public');

function montaPagina() {
  const pedidos = [];
  const ctx = {
    document: { addEventListener() {}, visibilityState: 'visible' },
    AbortController,
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() { return 1; },
    fetch(url, init) {
      return new Promise((resolve) => pedidos.push({
        metodo: init.method,
        responde: (dados) => resolve({ ok: true, status: init.method === 'POST' ? 202 : 200, json: async () => dados }),
      }));
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['login-cartao.js', 'provedores.js', 'conectar-puro.js', 'conectar-cartoes.js']) vm.runInContext(fs.readFileSync(path.join(PUB, f), 'utf8'), ctx);
  const a = { id: 'ana', nome: 'Ana', provedor: 'claude' };
  // desenhar:false pula o DOM; a lógica do fluxo é a real
  const ctrl = ctx.DGConectarCartoes.cria({ agentes: [a], desenhar: false });
  const sonda = { est: ctrl.est, visaoDe: ctrl.visaoDe, novoLink: ctrl.novoLink, confere: ctrl.confere };
  return { sonda, pedidos, a };
}

const volta = () => new Promise((resolve) => setImmediate(resolve));

test('Gerar novo link: consulta velha que chega depois do POST é descartada', async () => {
  const { sonda, pedidos, a } = montaPagina();
  sonda.est.por.ana.dados = { estado: 'aguardando_codigo', auth: 'assinatura', conferido: { ok: false }, precisa_login: true };
  sonda.est.por.ana.iniciado = true;

  sonda.novoLink(a);
  assert.equal(pedidos[0].metodo, 'DELETE');
  pedidos[0].responde({ ok: true, estado: 'nenhum' });
  await volta();
  assert.deepEqual(pedidos.map((p) => p.metodo), ['DELETE', 'GET', 'POST']);

  pedidos[2].responde({ ok: true, estado: 'aguardando_link' });
  await volta();
  assert.equal(sonda.est.por.ana.dados.estado, 'aguardando_link');

  // a consulta que saiu antes do POST chega por último, com o estado velho
  pedidos[1].responde({ ok: true, estado: 'nenhum', auth: 'assinatura', conferido: { ok: false }, precisa_login: true });
  await volta();
  assert.equal(sonda.est.por.ana.dados.estado, 'aguardando_link');
  const v = sonda.visaoDe(a);
  assert.equal(v.cancelar, true, 'o cartão continua com o login em andamento e o botão Cancelar');
});

test('código enviado que não conecta a conta: a pessoa é avisada, e o aviso some quando o login anda', async () => {
  const { sonda, pedidos, a } = montaPagina();
  const e = sonda.est.por.ana;
  const conferir = async (estado) => {
    const n = pedidos.length;
    sonda.confere(a);
    pedidos[n].responde({ ok: true, estado, auth: 'assinatura', conferido: { ok: false }, precisa_login: true });
    await volta(); await volta();
  };
  e.iniciado = true;
  await conferir('aguardando_codigo');
  assert.equal(e.erro || '', '', 'sem envio, sem aviso');
  e.enviadoEm = Date.now();
  await conferir('aguardando_codigo');
  assert.equal(e.erro || '', '', 'logo depois do envio ainda não avisa');
  e.enviadoEm = Date.now() - 11000;
  await conferir('aguardando_codigo');
  assert.match(e.erro, /a conta ainda não conectou.*Gerar novo link/);
  await conferir('aguardando_link');
  assert.equal(e.erro, ''); assert.equal(e.enviadoEm, 0);
});
