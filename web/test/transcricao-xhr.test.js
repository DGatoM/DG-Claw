'use strict';
// Transcrição por XHR em conversa.js: nunca repete sozinha (toda falha vai para o "Tentar de novo" manual), e a reserva
// do PURO vale função por função. Carrega trechos reais de conversa.js num vm.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const fonte = fs.readFileSync(path.join(__dirname, '..', 'public', 'conversa.js'), 'utf8');
const puroReal = require('../public/conversa-puro');

const ini = fonte.indexOf('const TRANSCR_PARADO_MS');
const fim = fonte.indexOf('async function transcreveEEntrega');
const trecho = fonte.slice(ini, fim);

// roteiro: lista de funções, uma por send(); cada uma recebe o xhr falso e a lista de vigias
function monta(roteiro) {
  const estado = { sends: 0, vigias: [] };
  class XHR {
    constructor() { this.upload = {}; this.status = 0; this.responseText = ''; }
    open() { this.aberto = true; }
    abort() { if (this.onabort) this.onabort(); }
    send() {
      const passo = roteiro[estado.sends++];
      if (!this.aberto) throw new Error('send antes de open');
      passo(this);
    }
  }
  const ctx = {
    PURO: puroReal, AGENTE: { id: 'a' }, micTxt: { textContent: '' }, setEstado() {},
    extensaoDe: () => 'webm', FormData: class { append() {} }, AQUI: '/', location: {},
    console: { warn() {} }, clearTimeout() {}, XMLHttpRequest: XHR, irParaLogin: url => { estado.login = url; },
    setTimeout: (fn) => { estado.vigias.push(fn); return estado.vigias.length; },
  };
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.transcreveAudio = transcreveAudio;', ctx);
  return { ctx, estado };
}
const item = { blob: { type: 'audio/webm' }, clienteId: 'c1' };
const dispara = estado => estado.vigias[estado.vigias.length - 1]();
const responde200 = xhr => setImmediate(() => {
  xhr.status = 200; xhr.responseText = JSON.stringify({ ok: true, text: ' olá ' }); xhr.onload();
});

test('sem nenhum progresso medido: 1 send e a transcrição rejeita', async () => {
  const { ctx, estado } = monta([() => setImmediate(() => dispara(estado)), responde200]);
  await assert.rejects(ctx.transcreveAudio(item), /parou no meio do envio/);
  assert.equal(estado.sends, 1);
});

test('progresso 10/100 e depois o vigia parado: 1 send e rejeita (não reenvia sozinha)', async () => {
  const { ctx, estado } = monta([
    xhr => setImmediate(() => { xhr.upload.onprogress({ lengthComputable: true, loaded: 10, total: 100 }); dispara(estado); }),
    responde200,
  ]);
  await assert.rejects(ctx.transcreveAudio(item));
  assert.equal(estado.sends, 1);
});

test('progresso 100/100 sem upload.onload e depois o vigia: 1 send e rejeita', async () => {
  const { ctx, estado } = monta([
    xhr => setImmediate(() => { xhr.upload.onprogress({ lengthComputable: true, loaded: 100, total: 100 }); dispara(estado); }),
    responde200,
  ]);
  await assert.rejects(ctx.transcreveAudio(item));
  assert.equal(estado.sends, 1);
});

test('umaIdaTranscricao registra todos os ouvintes antes do xhr.open()', () => {
  const f = fonte.slice(fonte.indexOf('function umaIdaTranscricao'), fonte.indexOf('async function transcreveAudio'));
  const open = f.indexOf('xhr.open(');
  assert.ok(open > 0);
  for (const o of ['xhr.upload.onprogress', 'xhr.upload.onload', 'xhr.onload', 'xhr.onerror', 'xhr.onabort']) {
    const i = f.indexOf(o + ' =');
    assert.ok(i >= 0 && i < open, o + ' deve vir antes do open()');
  }
});

test('reserva do PURO: com o conversa-puro.js antigo da main, as funções novas vêm da reserva', () => {
  const a = fonte.indexOf('const PURO = (() => {');
  const b = fonte.indexOf('})();', a) + 5;
  const codigo = fonte.slice(a, b).replace('const PURO =', 'PURO =');
  const avisos = [];
  const window = {};
  const ctx = { window, console: { warn: m => avisos.push(m) } };
  vm.createContext(ctx);
  const antigo = fs.readFileSync(path.join(__dirname, 'fixtures', 'conversa-puro-main.js'), 'utf8');
  vm.runInContext(antigo, ctx);
  // sem `module` no contexto, o arquivo antigo se registra no global do vm; entrega ao window falso
  window.DGConversaPuro = ctx.DGConversaPuro;
  assert.ok(window.DGConversaPuro, 'a cópia da main carregou como DGConversaPuro');
  assert.equal(typeof window.DGConversaPuro.opcoesGravador, 'undefined');
  assert.equal(typeof window.DGConversaPuro.falhaTranscricao, 'undefined');
  vm.runInContext(codigo, ctx);
  const P = ctx.PURO;
  assert.equal(JSON.stringify(P.opcoesGravador('audio/mp4')), JSON.stringify([{ mimeType: 'audio/mp4' }, null])); // versão mínima
  assert.equal(Object.keys(P.falhaTranscricao({ tipo: 'rede', subiu: false })).join(), 'msg');
  assert.equal(P.avisoDescansando, window.DGConversaPuro.avisoDescansando, 'as antigas vêm da cópia');
  assert.equal(P.separaAudio, window.DGConversaPuro.separaAudio);
  assert.ok(avisos.some(m => /opcoesGravador/.test(m) && /falhaTranscricao/.test(m)), 'avisa quais caíram na reserva');
  assert.ok(!avisos.some(m => /não carregou/.test(m)));
});

test('401 já nos cabeçalhos, com o corpo caindo depois: sessão expirada pelo irParaLogin, não falha de rede', async () => {
  const { ctx, estado } = monta([xhr => setImmediate(() => {
    xhr.readyState = 2; xhr.status = 401; xhr.onreadystatechange();
    if (xhr.onerror) xhr.onerror();
  })]);
  await assert.rejects(ctx.transcreveAudio(item), /sessão expirou/);
  assert.equal(estado.sends, 1);
  assert.match(estado.login, /^\/login\?next=/);
});

test('413 já nos cabeçalhos e o corpo caindo depois: a mensagem é a do limite, não a de rede', async () => {
  const { ctx, estado } = monta([xhr => setImmediate(() => {
    xhr.readyState = 2; xhr.status = 413; xhr.onreadystatechange();
    xhr.readyState = 4; xhr.status = 0; xhr.onerror();
  })]);
  await assert.rejects(ctx.transcreveAudio(item), /limite de tamanho \(413\)/);
  assert.equal(estado.sends, 1);
});

test('413 já nos cabeçalhos e o prazo vencendo antes do corpo: continua sendo o limite de tamanho', async () => {
  const { ctx, estado } = monta([xhr => setImmediate(() => {
    xhr.upload.onload();
    xhr.readyState = 2; xhr.status = 413; xhr.onreadystatechange();
    dispara(estado);
  })]);
  await assert.rejects(ctx.transcreveAudio(item), /limite de tamanho \(413\)/);
  assert.equal(estado.sends, 1);
});

test('o 401 da transcrição usa irParaLogin (a aba Tela não abre o login dentro do quadro)', () => {
  assert.doesNotMatch(trecho, /location\.href = '\/login/);
  assert.match(trecho, /irParaLogin\('\/login\?next='/);
});
