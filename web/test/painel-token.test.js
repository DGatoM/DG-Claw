'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pastaTemp } = require('./ajuda');
const { criarPainelToken, VIDA_MAX_S, VIDA_API_S } = require('../lib/painel-token');
const INST = 'i:a1';

const modo = (f) => (fs.statSync(f).mode & 0o777).toString(8);

function novo(extra) {
  const dir = pastaTemp('ptk');
  const rel = { t: 1_800_000_000_000 };
  const pt = criarPainelToken(Object.assign({ dataDir: dir, agora: () => rel.t }, extra || {}));
  return { dir, rel, pt, arq: path.join(dir, 'painel-token.chave') };
}

test('a chave é criada no primeiro uso, com 32 bytes e modo 0600, e nunca sobrescrita', () => {
  const { pt, arq, dir, rel } = novo();
  assert.ok(!fs.existsSync(arq), 'só nasce no primeiro uso');
  const t1 = pt.emitir({ slug: 'ana', id: pt.idDaSessao('k1'), sessaoExpiraMs: rel.t + 3600_000, instancia: INST }).token;
  assert.equal(fs.statSync(arq).size, 32);
  assert.equal(modo(arq), '600');
  const antes = fs.readFileSync(arq);
  // outra instância (restart do Web) lê a mesma chave e valida o token antigo
  const pt2 = criarPainelToken({ dataDir: dir, agora: () => rel.t });
  assert.equal(pt2.verificar(t1).ok, true);
  assert.deepEqual(fs.readFileSync(arq), antes, 'a chave não muda');
});

test('chave corrompida: erro com o motivo em português, sem recriar em silêncio', () => {
  const { pt, arq } = novo();
  fs.writeFileSync(arq, Buffer.from('curta'), { mode: 0o600 });
  assert.throws(() => pt.idDaSessao('k'), /tem 5 bytes e deveria ter 32.*Não vou recriar sozinho/);
  assert.throws(() => pt.verificar('a.b'.padEnd(30, 'a')), /tem 5 bytes/);
  assert.equal(fs.readFileSync(arq).toString(), 'curta', 'o arquivo ficou como estava');
});

test('o token tem só caracteres de caminho de URL e leva slug, identificador e expiração', () => {
  const { pt, rel } = novo();
  const id = pt.idDaSessao('chave-do-mapa');
  const { token, expira } = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: rel.t + 3600_000, instancia: INST });
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(token.length < 400);
  const v = pt.verificar(token);
  assert.deepEqual(v, { ok: true, slug: 'ana', instancia: INST, id, expira });
  assert.equal(expira, Math.floor(rel.t / 1000) + 3600);
});

test('o identificador da sessão não é o valor do mapa nem o sha256 dele, e muda com a chave', () => {
  const a = novo(); const b = novo();
  const crypto = require('node:crypto');
  const chaveDoMapa = crypto.createHash('sha256').update('cookie-secreto').digest('hex');
  const id = a.pt.idDaSessao(chaveDoMapa);
  assert.notEqual(id, chaveDoMapa);
  assert.ok(!chaveDoMapa.startsWith(id) && !id.includes(chaveDoMapa.slice(0, 16)));
  assert.notEqual(id, crypto.createHash('sha256').update(chaveDoMapa).digest('base64url').slice(0, id.length));
  assert.equal(a.pt.idDaSessao(chaveDoMapa), id, 'determinístico para a mesma chave');
  assert.notEqual(b.pt.idDaSessao(chaveDoMapa), id, 'outra instalação, outro identificador');
  assert.equal(Buffer.from(id, 'base64url').length, 16);
});

test('vale no máximo 12 h e nunca mais que a sessão; expira de verdade', () => {
  const { pt, rel } = novo();
  const id = pt.idDaSessao('k');
  const longa = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: rel.t + 30 * 86400_000, instancia: INST });
  assert.equal(longa.expira, Math.floor(rel.t / 1000) + VIDA_MAX_S);
  const curta = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: rel.t + 60_000, instancia: INST });
  assert.equal(curta.expira, Math.floor(rel.t / 1000) + 60);
  rel.t += 59_000;
  assert.equal(pt.verificar(curta.token).ok, true);
  rel.t += 2_000;
  const v = pt.verificar(curta.token);
  assert.equal(v.ok, false);
  assert.match(v.motivo, /expirou/);
});

test('adulteração: slug, identificador, expiração, MAC, tamanho e formato', () => {
  const { pt, rel } = novo();
  const id = pt.idDaSessao('k');
  const { token } = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: rel.t + 3600_000, instancia: INST });
  const [corpo, mac] = token.split('.');
  const d = JSON.parse(Buffer.from(corpo, 'base64url').toString());
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const ruins = [
    `${enc({ ...d, s: 'bob' })}.${mac}`, `${enc({ ...d, i: 'outro' })}.${mac}`, `${enc({ ...d, e: d.e + 1000 })}.${mac}`,
    `${corpo}.${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`, `${corpo}.${mac.slice(1)}`, `${corpo}.`, `.${mac}`, corpo, `${corpo}.${mac}.x`, `${corpo}.${mac}=`,
    'x'.repeat(401), '', null, undefined, 42, {}, `${corpo}.${mac}/../x`,
  ];
  for (const t of ruins) assert.equal(pt.verificar(t).ok, false, String(t).slice(0, 40));
  // outra chave não valida
  assert.equal(novo().pt.verificar(token).ok, false);
  // corpo assinado mas que não é o JSON esperado
  const falso = Buffer.from('nao e json').toString('base64url');
  const crypto = require('node:crypto');
  assert.equal(pt.verificar(`${falso}.${crypto.randomBytes(32).toString('base64url')}`).ok, false);
});

test('a instância do agente vai assinada no token; sem identidade não emite nem aceita; campo adulterado falha no MAC', () => {
  const { pt, rel, dir } = novo();
  const id = pt.idDaSessao('k');
  const exp = rel.t + 3600_000;
  assert.equal(pt.verificar(pt.emitir({ slug: 'ana', id, sessaoExpiraMs: exp, instancia: 'i:a1' }).token).instancia, 'i:a1');
  // sem identidade verificável (ponto 4 da revisão): nem emite...
  for (const instancia of [undefined, null, '', 5]) {
    assert.throws(() => pt.emitir({ slug: 'ana', id, sessaoExpiraMs: exp, instancia }), /não tem identidade verificável/, String(instancia));
    assert.throws(() => pt.emitirApi({ slug: 'ana', id, sessaoExpiraMs: exp, instancia }), /não tem identidade verificável/, String(instancia));
  }
  // ...nem aceita um token que alguém assinou com n vazio (a chave é a mesma)
  const crypto = require('node:crypto');
  const chave = fs.readFileSync(path.join(dir, 'painel-token.chave'));
  const mac = crypto.createHmac('sha256', chave).update('dgclaw painel mac').digest();
  const forja = (o) => { const c = Buffer.from(JSON.stringify(o)).toString('base64url'); return `${c}.${crypto.createHmac('sha256', mac).update(c).digest('base64url')}`; };
  const e = Math.floor(rel.t / 1000) + 600;
  assert.equal(pt.verificar(forja({ t: 'u', s: 'ana', n: 'i:a1', i: id, e })).ok, true, 'a forja de teste é válida quando completa');
  assert.equal(pt.verificar(forja({ t: 'u', s: 'ana', n: '', i: id, e })).ok, false, 'n vazio');
  assert.equal(pt.verificar(forja({ t: 'u', s: 'ana', i: id, e })).ok, false, 'sem n');
  assert.equal(pt.verificar(forja({ s: 'ana', n: 'i:a1', i: id, e })).ok, false, 'sem tipo');
  const [corpo, mac2] = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: exp, instancia: 'i:a1' }).token.split('.');
  const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString());
  dados.n = 'i:b2';
  const falso = `${Buffer.from(JSON.stringify(dados)).toString('base64url')}.${mac2}`;
  assert.deepEqual(pt.verificar(falso), { ok: false, motivo: 'O endereço do painel não é válido.' });
});

test('dois tipos: o de URL (12 h) nunca serve no lugar do de API (5 min), e vice-versa; o de API vence em 5 min e não passa da sessão', () => {
  const { pt, rel } = novo();
  const id = pt.idDaSessao('k');
  const longa = rel.t + 30 * 86400_000;
  const u = pt.emitir({ slug: 'ana', id, sessaoExpiraMs: longa, instancia: INST });
  const a = pt.emitirApi({ slug: 'ana', id, sessaoExpiraMs: longa, instancia: INST });
  assert.equal(pt.verificar(u.token).ok, true);
  assert.equal(pt.verificar(u.token, 'u').ok, true);
  assert.equal(pt.verificar(a.token, 'a').ok, true);
  assert.equal(pt.verificar(a.token).ok, false, 'o de API não abre o lugar do de URL');
  assert.equal(pt.verificar(u.token, 'a').ok, false, 'o de URL não vale como segredo de API');
  assert.equal(VIDA_API_S, 300);
  assert.equal(a.expira, Math.floor(rel.t / 1000) + VIDA_API_S);
  assert.equal(u.expira, Math.floor(rel.t / 1000) + VIDA_MAX_S);
  const curta = pt.emitirApi({ slug: 'ana', id, sessaoExpiraMs: rel.t + 60_000, instancia: INST });
  assert.equal(curta.expira, Math.floor(rel.t / 1000) + 60, 'nunca mais que a sessão');
  rel.t += 301_000;
  assert.match(pt.verificar(a.token, 'a').motivo, /expirou/);
  assert.equal(pt.verificar(u.token).ok, true, 'o de URL segue valendo');
});
