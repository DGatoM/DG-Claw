'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const LC = require('../public/login-cartao');

test('ehComandoLogin: só "/login" exato, sem diferenciar caixa nem espaços nas pontas', () => {
  for (const t of ['/login', '  /LOGIN ', '/Login\n']) assert.equal(LC.ehComandoLogin(t), true, t);
  for (const t of ['/login agora', 'login', '/logins', '/ login', '', null, undefined, 42]) assert.equal(LC.ehComandoLogin(t), false, String(t));
});

test('nomeProvedor escolhe Claude ou Codex', () => {
  assert.equal(LC.nomeProvedor('codex'), 'Codex'); assert.equal(LC.nomeProvedor('Codex CLI'), 'Codex');
  assert.equal(LC.nomeProvedor('claude'), 'Claude'); assert.equal(LC.nomeProvedor(undefined), 'Claude');
});

test('linkSeguro só aceita a página de autorização do tipo de login em curso', () => {
  const claude = ['https://claude.ai/oauth/authorize?state=x', 'https://claude.com/cai/oauth/authorize?code=true&state=x'];
  const chatgpt = 'https://auth.openai.com/codex/device';
  for (const u of claude) { assert.equal(LC.linkSeguro(u, 'aguardando_codigo'), u); assert.equal(LC.linkSeguro(u, 'aguardando_navegador'), null); }
  assert.equal(LC.linkSeguro(chatgpt, 'aguardando_navegador'), chatgpt); assert.equal(LC.linkSeguro(chatgpt, 'aguardando_codigo'), null);
  for (const u of ['https://exemplo.com/oauth/authorize', 'https://claude.ai.exemplo.com/oauth/authorize', 'https://claude.ai@exemplo.com/oauth/authorize',
    'https://claude.ai:8443/oauth/authorize', 'http://claude.ai/oauth/authorize', 'https://claude.ai/outra', 'https://exemplo.com/codex/device',
    'https://auth.openai.com/outra', 'javascript:alert(1)', '', null, undefined]) {
    for (const e of ['aguardando_codigo', 'aguardando_navegador']) assert.equal(LC.linkSeguro(u, e), null, u);
  }
});

test('visao: início usa o texto e o nome do provedor', () => {
  const v = LC.visao({ estado: 'nenhum', provedor: 'claude', precisa_login: true }, { agente: 'Ana' });
  assert.equal(v.fase, 'inicio'); assert.equal(v.titulo, 'Conectar o seu Claude'); assert.equal(v.botao, 'Conectar');
  assert.equal(v.texto, 'Ana precisa da sua conta do Claude para responder. Conecte aqui, sem terminal.');
  assert.equal(LC.visao({ estado: 'nenhum', provedor: 'codex' }, {}).titulo, 'Conectar o seu Codex');
});

test('visao: Claude aguardando código mostra link, 3 passos, campo e cancelar', () => {
  const v = LC.visao({ estado: 'aguardando_codigo', provedor: 'claude', link: 'https://claude.ai/oauth/authorize' }, {});
  assert.equal(v.fase, 'codigo'); assert.equal(v.link, 'https://claude.ai/oauth/authorize'); assert.equal(v.campoCodigo, true);
  assert.equal(v.passos.length, 3); assert.equal(v.cancelar, true); assert.equal(v.codigoDispositivo, null);
});

test('visao: Codex aguardando navegador mostra link e código de dispositivo, sem campo', () => {
  const v = LC.visao({ estado: 'aguardando_navegador', provedor: 'codex', link: 'https://auth.openai.com/codex/device', codigoDispositivo: 'ABCD-1234' }, {});
  assert.equal(v.fase, 'navegador'); assert.equal(v.codigoDispositivo, 'ABCD-1234'); assert.equal(v.campoCodigo, false); assert.equal(v.link, 'https://auth.openai.com/codex/device');
});

test('visao: sem link oficial a tela não pede código e deixa cancelar', () => {
  for (const estado of ['aguardando_codigo', 'aguardando_navegador']) for (const link of ['javascript:x', 'https://exemplo.com/oauth/authorize', undefined]) {
    const v = LC.visao({ estado, link, codigoDispositivo: 'ABCD-1234' }, {});
    assert.equal(v.link, null); assert.equal(v.campoCodigo, false); assert.equal(v.codigoDispositivo, null); assert.equal(v.cancelar, true); assert.equal(v.botao, null);
    assert.match(v.texto, link ? /não é a página oficial/ : /já está em andamento/);
  }
});

test('a aba Status do painel usa a mesma regra de link do cartão', () => {
  const corpo = (arq) => { const s = fs.readFileSync(path.join(__dirname, arq), 'utf8'); const i = s.indexOf('  function linkSeguro(u, estado) {'); return s.slice(i, s.indexOf('\n  }\n', i)); };
  const web = corpo('../public/login-cartao.js');
  assert.ok(web.length > 100); assert.equal(corpo('../../panel/public/js/provedor.js'), web);
});

test('visao: aguardando_link, falhou e concluido', () => {
  assert.equal(LC.visao({ estado: 'aguardando_link' }, {}).texto, 'Preparando o link…');
  const f = LC.visao({ estado: 'falhou', mensagem: 'prazo estourado' }, { iniciado: true });
  assert.equal(f.fase, 'falhou'); assert.equal(f.texto, 'prazo estourado'); assert.equal(f.botao, 'Tentar de novo');
  assert.equal(LC.visao({ estado: 'concluido' }, { iniciado: true }).titulo, 'Conectado!');
});

test('visao: concluido ou falhou antigos, de antes de abrir o cartão, não aparecem', () => {
  assert.equal(LC.visao({ estado: 'concluido', provedor: 'claude' }, { iniciado: false }).fase, 'inicio');
  assert.equal(LC.visao({ estado: 'falhou', mensagem: 'velho' }, { iniciado: false }).fase, 'inicio');
});

test('visao: /login com a conta conferida mostra "já conectada" com Fechar e Entrar de novo', () => {
  const v = LC.visao({ estado: 'nenhum', provedor: 'claude', conferido: { ok: true }, precisa_login: false }, {});
  assert.equal(v.fase, 'ja_conectado'); assert.equal(v.titulo, 'Esta conta já está conectada'); assert.equal(v.fechar, true); assert.equal(v.entrarDeNovo, true);
});

test('conversa.js: /login é interceptado antes do envio, e a página carrega o login-cartao.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'conversa.js'), 'utf8');
  const corpo = /function enviarDoCampo\(\) \{[\s\S]*?\n\}/.exec(src)[0];
  const iLogin = corpo.indexOf('lcInterceptaLogin(t)'); const iEnvio = corpo.indexOf('enviarTexto(t, null, { gestoEm })');
  assert.ok(iLogin > 0 && iLogin < iEnvio, 'a interceptação vem antes do enviarTexto');
  assert.match(corpo, /lcInterceptaLogin\(t\)\) return/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'conversa.html'), 'utf8');
  assert.ok(html.indexOf('/login-cartao.js') > 0 && html.indexOf('/login-cartao.js') < html.indexOf('/conversa.js'));
  assert.match(html, /id="loginCartao"[^>]*role="region"/);
});

test('visao: os 3 passos do código são os mesmos da página Conectar, com o rótulo real do botão', () => {
  const v = LC.visao({ estado: 'aguardando_codigo', link: 'https://claude.ai/oauth/authorize', provedor: 'claude' }, { iniciado: true });
  assert.deepEqual(v.passos, [
    'Toque em Abrir a página de login e entre na sua conta (Continuar com Google ou o seu e-mail).',
    'Copie o código que aparece no fim.',
    'Cole o código aqui e toque em Enviar código.',
  ]);
});

test('visao: falha não repete o título e usa a tradução da tela quando ela existe', () => {
  const m = 'O login não deu certo: O login não foi concluído em 15 minutos e foi cancelado';
  const cru = LC.visao({ estado: 'falhou', mensagem: m }, { iniciado: true });
  assert.equal(cru.titulo, 'O login não deu certo');
  assert.equal(cru.texto, 'O login não foi concluído em 15 minutos e foi cancelado');
  const recebidas = [];
  const t = LC.visao({ estado: 'falhou', mensagem: m }, { iniciado: true, traduzFalha: (x) => { recebidas.push(x); return 'frase simples'; } });
  assert.equal(t.texto, 'frase simples');
  assert.deepEqual(recebidas, ['O login não foi concluído em 15 minutos e foi cancelado']);
  assert.equal(LC.visao({ estado: 'falhou' }, { iniciado: true }).texto, 'O login terminou sem conectar a conta.');
});
