'use strict';
require('./pasta-temporaria');
// Teto de erros por CONTA somando todos os IPs, e o "IP conhecido" que impede alguém de fora de trancar o dono.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { redeDoIp } = require('../lib/http');
const { subirWeb, cliente, pastaTemp, gerarHash } = require('./ajuda');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');

const AG = [{ slug: 'admin', nome: 'Admin', tipo: 'admin', runner: 'http://127.0.0.1:1', agente_id: 'a1' }];
const MIN = 60 * 1000;
const atacante = (i) => `192.0.2.${i + 1}`;
const DE_CASA = '203.0.113.50';
const NOVO = '198.51.100.9';

function entra(t, ip, usuario, senha, extra) {
  return cliente(t.porta).post('/login', { json: { usuario, senha }, headers: { 'X-Forwarded-For': ip }, ...extra });
}
/** `n` senhas erradas para a conta, cada uma de um IP diferente. */
async function ataca(t, usuario, n = 10, inicio = 0) {
  const vistos = [];
  for (let i = inicio; i < inicio + n; i += 1) vistos.push((await entra(t, atacante(i), usuario, `chute-errado-${i}`)).status);
  return vistos;
}
async function subir(extra) {
  const relogio = { t: Date.now() };
  const t = await subirWeb(Object.assign({ agentes: AG, opcoesServidor: { agora: () => relogio.t } }, extra || {}));
  return { t, relogio };
}
const linhasSeguranca = (t) => t.log.linhas.filter((l) => l.includes('[seguranca] login-bloqueado-por-conta'));

test('conta: 10 erros de IPs diferentes barram um IP novo, mesmo com a senha certa, por 15 minutos', async () => {
  const { t, relogio } = await subir();
  try {
    assert.deepEqual(await ataca(t, 'dono'), Array(10).fill(401));
    for (const u of ['dono', ' DONO ']) {
      const r = await entra(t, NOVO, u, t.senha);
      assert.equal(r.status, 429, `usuário "${u}" não vira outra conta`);
      assert.ok(Number(r.headers['retry-after']) > 0);
      assert.match(r.json.erro, /muitas senhas erradas para ela em pouco tempo/);
      assert.match(r.json.erro, /ninguém entrou/);
    }
    const form = await cliente(t.porta).post('/login', { form: { usuario: 'dono', senha: t.senha }, headers: { 'X-Forwarded-For': NOVO } });
    assert.match(form.headers.location, /^\/login\?erro=limite_conta&espera=\d+&usuario=dono$/);
    assert.match(t.log.texto(), /bloqueio por conta/);

    const linhas = linhasSeguranca(t);
    assert.equal(linhas.length, 1, 'uma linha por janela, não uma por pedido');
    assert.equal(linhas[0], '[aviso] [seguranca] login-bloqueado-por-conta conta=dono falhas=10 ips=10 janela_min=15');

    relogio.t += 16 * MIN;
    assert.equal((await entra(t, NOVO, 'dono', t.senha)).status, 200);
    await ataca(t, 'dono');
    assert.equal(linhasSeguranca(t).length, 2, 'na janela seguinte o sinal volta a sair');
  } finally { await t.fechar(); }
});

test('conta: IP de onde já se entrou continua entrando, mas segue sujeito ao limite por IP e vence em 30 dias', async () => {
  const { t, relogio } = await subir();
  try {
    assert.equal((await entra(t, DE_CASA, 'dono', t.senha)).status, 200);
    await ataca(t, 'dono');
    assert.equal((await entra(t, NOVO, 'dono', t.senha)).status, 429);
    assert.equal((await entra(t, DE_CASA, 'dono', t.senha)).status, 200);
    for (let i = 0; i < 5; i += 1) assert.equal((await entra(t, DE_CASA, 'dono', `x${i}`)).status, 401);
    const r = await entra(t, DE_CASA, 'dono', t.senha);
    assert.equal(r.status, 429);
    assert.match(r.json.erro, /^Muitas tentativas erradas/);

    relogio.t += 31 * 24 * 60 * MIN;
    await ataca(t, 'dono');
    assert.equal((await entra(t, DE_CASA, 'dono', t.senha)).status, 429, 'passados 30 dias o IP deixa de ser conhecido');
  } finally { await t.fechar(); }
});

test('conta: X-Forwarded-For forjado não cria IPs novos nem se passa por IP conhecido', async () => {
  const { t } = await subir();
  try {
    assert.equal((await entra(t, DE_CASA, 'dono', t.senha)).status, 200);
    const vistos = [];
    for (let i = 0; i < 12; i += 1) vistos.push((await entra(t, `${atacante(i)}, 198.51.100.200`, 'dono', 'x')).status);
    assert.deepEqual(vistos, [...Array(5).fill(401), ...Array(7).fill(429)], 'vale só o último valor: é um IP só');
    assert.equal(linhasSeguranca(t).length, 0);
    await ataca(t, 'dono', 5, 20);
    assert.equal((await entra(t, `${DE_CASA}, 198.51.100.201`, 'dono', t.senha)).status, 429);
  } finally { await t.fechar(); }
});

test('IPv6: a mesma rede /64 conta como um IP só, no limite e no IP conhecido', async () => {
  for (const [de, para] of [
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'], ['2001:DB8:1:2:3:4:5:6', '2001:db8:1:2::/64'], ['2001:0db8:0001:0002::', '2001:db8:1:2::/64'],
    ['::1', '0:0:0:0::/64'], ['fe80::1%eth0', 'fe80:0:0:0::/64'], ['::ffff:192.0.2.7', '192.0.2.7'], ['::ffff:c000:207', '192.0.2.7'],
    ['192.0.2.7', '192.0.2.7'], ['2001:db8:1:2::/64', '2001:db8:1:2::/64'], ['', ''], [undefined, '']]) assert.equal(redeDoIp(de), para, String(de));
  const { t } = await subir();
  try {
    assert.equal((await entra(t, '2001:db8:9:9::1', 'dono', t.senha)).status, 200);
    for (let i = 1; i <= 5; i += 1) assert.equal((await entra(t, `2001:db8:1:2::${i}`, 'dono', 'x')).status, 401);
    assert.equal((await entra(t, '2001:db8:1:2:aaaa::1', 'dono', t.senha)).status, 429, 'trocar o fim do endereço não dribla');
    await ataca(t, 'dono');
    assert.equal((await entra(t, '2001:db8:9:9:bbbb::2', 'dono', t.senha)).status, 200, 'o aparelho que trocou o fim do IPv6 continua conhecido');
  } finally { await t.fechar(); }
});

test('conta: colaborador tem o próprio teto, e a conta de um não afeta a do outro', async () => {
  const s = await cenario();
  try {
    const { email, nova, id } = await colaboradorAtivo(s);
    // Sem novo login: trocar a senha temporária, logado, já torna conhecido o IP de onde a troca foi feita.
    assert.deepEqual(await ataca(s.t, email), Array(10).fill(401));
    assert.equal((await entra(s.t, NOVO, email.toUpperCase() + ' ', nova)).status, 429);
    assert.equal((await entra(s.t, '127.0.0.1', email, nova)).status, 200, 'o IP em que a pessoa já entrou continua');
    assert.equal((await entra(s.t, NOVO, 'dono', s.t.senha)).status, 200, 'outra conta não é afetada');
    assert.match(linhasSeguranca(s.t)[0], /conta=colaborador falhas=10 ips=10 /);
    assert.ok(!linhasSeguranca(s.t)[0].includes(email));

    // Convite novo é senha nova: o contador e os IPs conhecidos da senha antiga deixam de valer.
    const re = await s.dono.post(`/api/v1/colaboradores/${id}/reenviar`, { json: {} });
    assert.equal(re.status, 200, re.texto);
    assert.equal((await entra(s.t, NOVO, email, re.json.convite.senha_temporaria)).status, 200);
    await ataca(s.t, email, 10, 30);
    assert.equal((await entra(s.t, '127.0.0.1', email, re.json.convite.senha_temporaria)).status, 429);
  } finally { await s.fechar(); }
});

test('conta: e-mail que não existe é barrado do mesmo jeito, com a mesma resposta', async () => {
  const s = await cenario();
  try {
    const { email } = await colaboradorAtivo(s);
    const respostas = async (usuario, base) => {
      const saida = [];
      for (let i = 0; i < 12; i += 1) {
        const r = await entra(s.t, atacante(base + i), usuario, 'chute-errado');
        saida.push([r.status, r.json.erro]);
      }
      return saida;
    };
    const existe = await respostas(email, 0);
    const naoExiste = await respostas('ninguem@exemplo.com', 40);
    assert.deepEqual(naoExiste, existe);
    assert.equal(existe[11][0], 429);
    assert.ok(!linhasSeguranca(s.t).join('\n').includes('ninguem'));
  } finally { await s.fechar(); }
});

test('conta: pedidos em paralelo, de IPs diferentes, não passam do teto', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    const onda = (n, inicio) => Promise.all(Array.from({ length: n }, (_, i) => auth.verificaSenha('dono', 'errada', atacante(inicio + i))));
    const conferidas = (rs) => rs.filter((r) => !r.limite).length;
    assert.equal(conferidas(await onda(40, 0)), 2, 'só duas senhas são conferidas por vez');
    for (let i = 0; i < 7; i += 1) await auth.verificaSenha('dono', 'errada', atacante(100 + i));
    assert.equal(conferidas(await onda(40, 150)), 1, 'com 9 erros, a tentativa em curso já conta');
    assert.equal((await auth.verificaSenha('dono', t.senha, NOVO)).motivo, 'conta');
    assert.equal(linhasSeguranca(t).length, 1);
  } finally { await t.fechar(); }
});

test('conta: e-mails longos com o mesmo começo não dividem contador', async () => {
  const s = await cenario();
  try {
    const comeco = `${'a'.repeat(60)}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(30)}`; // passa de 200 caracteres
    const email = `${comeco}.com`;
    const { nova } = await colaboradorAtivo(s, email);
    await ataca(s.t, email);
    assert.equal((await entra(s.t, NOVO, `${comeco}.net`, 'x')).status, 401, 'o outro endereço é outra conta');
    assert.equal((await entra(s.t, NOVO, email, nova)).status, 429, 'e não apaga os erros da conta real');
  } finally { await s.fechar(); }
});

test('conta: o acerto não apaga tentativa do mesmo IP que ainda está em conferência', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    for (let i = 0; i < 3; i += 1) await auth.verificaSenha('dono', 'errada', DE_CASA);
    // A errada começa junto e só termina depois do acerto.
    const original = crypto.scrypt;
    let solta;
    crypto.scrypt = (senha, sal, n, op, cb) => original(senha, sal, n, op, senha === 'lenta' ? (e, k) => { solta = () => cb(e, k); } : cb);
    try {
      const errada = auth.verificaSenha('dono', 'lenta', DE_CASA);
      assert.equal((await auth.verificaSenha('dono', t.senha, DE_CASA)).ok, true);
      for (const fim = Date.now() + 10000; !solta && Date.now() < fim;) await new Promise((ok) => setTimeout(ok, 5));
      assert.ok(solta, 'a senha errada chegou à conferência');
      solta(); solta = null;
      assert.equal((await errada).campo, 'senha');
    } finally { crypto.scrypt = original; if (solta) solta(); }
    for (let i = 0; i < 4; i += 1) assert.equal((await auth.verificaSenha('dono', 'errada', DE_CASA)).campo, 'senha');
    assert.equal((await auth.verificaSenha('dono', t.senha, DE_CASA)).limite, true, '1 em conferência + 4 = 5 erros');
  } finally { await t.fechar(); }
});

test('conta: IP já barrado é recusado sem procurar o e-mail no cadastro', async () => {
  const s = await cenario();
  try {
    const { email } = await colaboradorAtivo(s);
    const colabs = s.t.web.colaboradores;
    const original = colabs.porEmailAtivo;
    let buscas = 0;
    colabs.porEmailAtivo = (e) => { buscas += 1; return original.call(colabs, e); };
    for (let i = 0; i < 5; i += 1) assert.equal((await entra(s.t, NOVO, email, 'x')).status, 401);
    assert.ok(buscas > 0, 'o contador do teste enxerga as buscas');
    buscas = 0;
    assert.equal((await entra(s.t, NOVO, email, 'x')).status, 429);
    assert.equal(buscas, 0);
    // Com as duas vagas de conferência ocupadas, a recusa também não lê o cadastro.
    const { auth } = s.t.web;
    const ocupam = [1, 2].map((n) => auth.verificaSenha('dono', 'x', atacante(n)));
    assert.equal((await auth.verificaSenha(email, 'x', atacante(3))).retryAfter, 2);
    assert.equal(buscas, 0);
    await Promise.all(ocupam);
  } finally { await s.fechar(); }
});

test('conta: em pausa, a insistência não relê o cadastro a cada pedido, e a senha nova volta a valer', async () => {
  const relogio = { t: Date.now() };
  const s = await cenario({ opcoesServidor: { agora: () => relogio.t } });
  try {
    const { email } = await colaboradorAtivo(s);
    await ataca(s.t, email);
    const colabs = s.t.web.colaboradores;
    const original = colabs.porEmailAtivo;
    let buscas = 0;
    colabs.porEmailAtivo = (e) => { buscas += 1; return original.call(colabs, e); };
    for (let i = 0; i < 30; i += 1) assert.equal((await entra(s.t, NOVO, email, 'x')).status, 429);
    assert.equal(buscas, 3, '30 pedidos na pausa, três leituras');
    // Trocada a senha, a pausa antiga deixa de valer na leitura seguinte.
    colabs.porEmailAtivo = (e) => { const c = original.call(colabs, e); return c && { ...c, hash: gerarHash('outra-senha-1234') }; };
    relogio.t += 2001;
    assert.equal((await entra(s.t, NOVO, email, 'x')).status, 401);
  } finally { await s.fechar(); }
});

test('conta: erros de login da mesma rede, em nomes diferentes, não impedem a troca de senha de quem já entrou', async () => {
  const { t } = await subir();
  try {
    const dono = cliente(t.porta);
    assert.equal((await dono.post('/login', { json: { usuario: 'dono', senha: t.senha }, headers: { 'X-Forwarded-For': DE_CASA } })).status, 200);
    for (let i = 0; i < 20; i += 1) await entra(t, NOVO, `nome-${i}`, 'x');
    assert.equal((await entra(t, NOVO, 'nome-novo', 'x')).status, 429, 'o login daquele IP está no teto');
    const nova = 'senha-nova-do-dono-9';
    const r = await dono.post('/api/v1/dono/senha', { json: { atual: t.senha, nova, confirmacao: nova }, headers: { 'X-Forwarded-For': NOVO } });
    assert.equal(r.status, 200, r.texto);
    assert.ok(t.env.DGCLAW_WEB_ENV.startsWith(t.dir), 'o teste nunca aponta para o web.env da máquina');
    const linhas = fs.readFileSync(t.env.DGCLAW_WEB_ENV, 'utf8').trim().split('\n');
    assert.deepEqual([linhas[0], linhas[2], linhas.length], ['DGCLAW_PANEL_USER=dono', 'LINHA_ALHEIA=fica', 3]);
    assert.match(linhas[1], /^DGCLAW_PANEL_PASSWORD_HASH='scrypt/);
  } finally { await t.fechar(); }
});

test('conta: na troca de senha, a senha atual também tem teto somando os IPs, separado do login', async () => {
  const webEnv = path.join(pastaTemp('lim'), 'web.env'); // nunca o /etc/dgclaw/web.env da máquina que roda o teste
  const conteudo = "DGCLAW_PANEL_USER=dono\nDGCLAW_PANEL_PASSWORD_HASH='velho'\n";
  fs.writeFileSync(webEnv, conteudo, { mode: 0o600 });
  const { t } = await subir({ env: { DGCLAW_WEB_ENV: webEnv } });
  try {
    const dono = cliente(t.porta);
    const nova = 'outra-frase-bem-longa-9';
    assert.equal((await dono.post('/login', { json: { usuario: 'dono', senha: t.senha }, headers: { 'X-Forwarded-For': DE_CASA } })).status, 200);
    const troca = (ip, atual) => dono.post('/api/v1/dono/senha', { json: { atual, nova, confirmacao: nova }, headers: { 'X-Forwarded-For': ip } });
    // Outro aparelho da mesma rede errando no login não impede quem está logado de trocar a senha.
    for (let i = 0; i < 6; i += 1) await entra(t, '2001:db8:7:7::1', 'dono', 'x');
    assert.equal((await troca('2001:db8:7:7::2', 'errada')).status, 403);
    for (let i = 0; i < 9; i += 1) assert.equal((await troca(atacante(i), `errada-${i}`)).status, 403);
    for (const ip of [NOVO, DE_CASA]) { // nem o IP conhecido escapa
      const r = await troca(ip, t.senha);
      assert.equal(r.status, 429, r.texto);
      assert.match(r.texto, /troca de senha está pausada/);
      assert.ok(r.json.retryAfter > 60);
    }
    assert.equal(fs.readFileSync(webEnv, 'utf8'), conteudo, 'nada foi gravado');
    assert.equal(linhasSeguranca(t).length, 0, 'não é bloqueio de login');
    assert.match(t.log.texto(), /\[seguranca\] troca-de-senha-bloqueada conta=dono falhas=10 ips=10 /);

    const socio = cliente(t.porta); const email = 'socio@exemplo.com';
    t.web.auth.donos.adicionar(email, gerarHash('senha-do-socio-123'));
    assert.equal((await socio.post('/login', { json: { usuario: email, senha: 'senha-do-socio-123' }, headers: { 'X-Forwarded-For': DE_CASA } })).status, 200);
    const doSocio = (ip, atual) => socio.post('/api/v1/dono/senha', { json: { atual, nova, confirmacao: nova }, headers: { 'X-Forwarded-For': ip } });
    for (let i = 0; i < 10; i += 1) assert.equal((await doSocio(atacante(50 + i), 'x')).status, 403);
    const rs = await doSocio(NOVO, 'senha-do-socio-123');
    assert.equal(rs.status, 429);
    assert.match(rs.texto, /troca de senha está pausada/);
    assert.ok(rs.json.retryAfter > 60);
    assert.equal((await entra(t, NOVO, 'dono', t.senha)).status, 200, 'o login não é afetado');
  } finally { await t.fechar(); }
});

test('conta: com as conferências lotadas, conta pausada e nome inexistente respondem igual', async () => {
  const s = await cenario();
  try {
    const { auth } = s.t.web;
    await ataca(s.t, 'dono'); await ataca(s.t, 'ninguem@exemplo.com', 10, 20);
    const ocupam = [1, 2].map((n) => auth.verificaSenha('outro@exemplo.com', 'x', `198.51.100.${50 + n}`));
    const a = await auth.verificaSenha('dono', 'x', NOVO); const b = await auth.verificaSenha('ninguem@exemplo.com', 'x', NOVO);
    assert.deepEqual(a, b);
    assert.equal(a.retryAfter, 2);
    await Promise.all(ocupam);
  } finally { await s.fechar(); }
});

test('conta: IP barrado anuncia também a pausa da conta, se ela for mais longa', async () => {
  const { t, relogio } = await subir();
  try {
    // 20 erros do mesmo IP em outros nomes: o IP libera em 1 minuto, mas a conta do dono só bem depois.
    for (let i = 0; i < 20; i += 1) await entra(t, NOVO, `nome-${i}`, 'x');
    relogio.t += 14 * MIN;
    await ataca(t, 'dono', 10);
    const r = await entra(t, NOVO, 'dono', t.senha);
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers['retry-after']) > 10 * 60, `anunciou ${r.headers['retry-after']} s`);
  } finally { await t.fechar(); }
});

test('conta: teto completado só por senha em conferência pede espera curta', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    for (let i = 0; i < 9; i += 1) await auth.verificaSenha('dono', 'errada', atacante(i));
    const certa = auth.verificaSenha('dono', t.senha, DE_CASA);
    const outra = await auth.verificaSenha('dono', t.senha, NOVO);
    assert.equal(outra.limite, true);
    assert.ok(outra.retryAfter <= 2, `espera de ${outra.retryAfter} s`);
    assert.equal(outra.motivo, 'conferencia');
    assert.match(outra.erro, /ao mesmo tempo/, 'sem erro confirmado no teto, a mensagem não fala em ataque');
    assert.equal((await certa).ok, true);
    assert.equal((await auth.verificaSenha('dono', t.senha, NOVO)).ok, true);
  } finally { await t.fechar(); }
});

test('conta: convite reemitido entra na hora, mesmo com a conta em pausa e o cadastro já relido', async () => {
  const s = await cenario();
  try {
    const { email, id } = await colaboradorAtivo(s);
    await ataca(s.t, email);
    for (let i = 0; i < 5; i += 1) assert.equal((await entra(s.t, atacante(50 + i), email, 'x')).status, 429);
    const re = await s.dono.post(`/api/v1/colaboradores/${id}/reenviar`, { json: {} });
    assert.equal(re.status, 200, re.texto);
    assert.equal((await entra(s.t, NOVO, email, re.json.convite.senha_temporaria)).status, 200, 'sem avançar o relógio');
  } finally { await s.fechar(); }
});

test('formulário: espera de segundos não vira um minuto', async () => {
  const { t } = await subir();
  try {
    t.web.auth.verificaSenha = async () => ({ ok: false, limite: true, motivo: 'conferencia', retryAfter: 2, erro: 'x' });
    const form = await cliente(t.porta).post('/login', { form: { usuario: 'dono', senha: t.senha }, headers: { 'X-Forwarded-For': NOVO } });
    assert.equal(form.headers.location, '/login?erro=limite_breve&usuario=dono');
    assert.match(fs.readFileSync(path.join(__dirname, '../public/login.js'), 'utf8'), /limite_breve: '[^']*alguns segundos/);
  } finally { await t.fechar(); }
});

test('ip: limite completado só por senha em conferência não fala em erros demais', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    for (let i = 0; i < 4; i += 1) await auth.verificaSenha('dono', 'errada', NOVO);
    const certa = auth.verificaSenha('dono', t.senha, NOVO);
    const outra = await auth.verificaSenha('dono', t.senha, NOVO);
    assert.equal(outra.motivo, 'conferencia');
    assert.ok(outra.retryAfter <= 2);
    assert.match(outra.erro, /ao mesmo tempo/);
    assert.equal((await certa).ok, true);
  } finally { await t.fechar(); }
});

test('conta: nomes diferentes com caracteres inválidos não dividem o contador', async () => {
  const { t } = await subir();
  try {
    await ataca(t, 'a\uFFFD@exemplo.com');
    assert.equal((await entra(t, NOVO, 'a\uFFFD@exemplo.com', 'x')).status, 429);
    assert.equal((await entra(t, NOVO, 'a\uD800@exemplo.com', 'x')).status, 401);
  } finally { await t.fechar(); }
});

test('conta: guarda no máximo 50 IPs conhecidos, e sai o que entrou há mais tempo', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    const entrou = (ip) => auth.criaSessao('dono', { headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: '127.0.0.1' } });
    entrou('203.0.113.1'); entrou('203.0.113.2');
    for (let i = 0; i < 48; i += 1) entrou(`203.0.113.${100 + i}`);
    entrou('203.0.113.1'); // renovado: não é mais o mais antigo
    entrou(NOVO); // o 51º
    await ataca(t, 'dono');
    assert.equal((await entra(t, '203.0.113.2', 'dono', t.senha)).status, 429, 'o mais antigo saiu');
    assert.equal((await entra(t, '203.0.113.1', 'dono', t.senha)).status, 200);
    assert.equal((await entra(t, NOVO, 'dono', t.senha)).status, 200);
  } finally { await t.fechar(); }
});

test('conta: quem já está logado troca a senha durante o ataque, e a troca apaga os IPs conhecidos', async () => {
  const dir = pastaTemp('lim');
  const webEnv = path.join(dir, 'web.env');
  fs.writeFileSync(webEnv, "DGCLAW_PANEL_USER=dono\nDGCLAW_PANEL_PASSWORD_HASH='velho'\n", { mode: 0o600 });
  const { t } = await subir({ env: { DGCLAW_WEB_ENV: webEnv } });
  try {
    const nova = 'outra-frase-bem-longa-9';
    const dono = cliente(t.porta);
    const de = { headers: { 'X-Forwarded-For': DE_CASA } };
    assert.equal((await dono.post('/login', { json: { usuario: 'dono', senha: t.senha }, ...de })).status, 200);
    await ataca(t, 'dono');
    // A rota de login não dispensa o teto, nem com sessão aberta no navegador.
    assert.equal((await dono.post('/login', { json: { usuario: 'dono', senha: t.senha }, headers: { 'X-Forwarded-For': NOVO } })).status, 429);
    const troca = await dono.post('/api/v1/dono/senha', { json: { atual: t.senha, nova, confirmacao: nova }, headers: { 'X-Forwarded-For': NOVO } });
    assert.equal(troca.status, 200, troca.texto);
    await ataca(t, 'dono', 10, 30);
    assert.equal((await entra(t, DE_CASA, 'dono', nova)).status, 429, 'IP conhecido da senha antiga não vale');
    assert.equal((await entra(t, NOVO, 'dono', nova)).status, 200, 'o IP de onde a senha foi trocada vale');
  } finally { await t.fechar(); }
});

test('conta: a troca de senha de um dono adicional zera o contador e os IPs conhecidos dele', async () => {
  const { t } = await subir();
  try {
    const { auth } = t.web;
    const email = 'socio@exemplo.com';
    auth.donos.adicionar(email, gerarHash('senha-do-socio-123'));
    assert.equal((await entra(t, DE_CASA, email, 'senha-do-socio-123')).status, 200);
    await ataca(t, email);
    assert.equal((await entra(t, NOVO, email, 'senha-do-socio-123')).status, 429);
    assert.equal((await entra(t, NOVO, 'dono', t.senha)).status, 200, 'o dono principal não é afetado');
    auth.donos.trocar(auth.donos.obter(email), gerarHash('senha-nova-do-socio-9'));
    assert.equal((await entra(t, NOVO, email, 'senha-nova-do-socio-9')).status, 200);
    await ataca(t, email, 10, 30);
    assert.equal((await entra(t, DE_CASA, email, 'senha-nova-do-socio-9')).status, 429);
  } finally { await t.fechar(); }
});
