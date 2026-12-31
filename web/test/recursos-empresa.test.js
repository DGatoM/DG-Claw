'use strict';

require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { criarRecursosEmpresa } = require('../lib/recursos-empresa');
const { criarLoginsEmpresa } = require('../lib/login-empresa');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

function bancada(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'recursos-empresa-'));
  t.after(() => fs.rmSync(raiz, { force: true, recursive: true }));
  // A bancada usa a cifra AES do próprio cofre com mestra temporária.
  const bin = path.join(raiz, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'systemd-creds'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const busca = process.env.PATH;
  process.env.PATH = bin + ':' + busca;
  t.after(() => { process.env.PATH = busca; });
  const lista = ['um', 'dois'].map(slug => {
    const casa = path.join(raiz, slug);
    for (const dir of ['runner', 'cofre', 'config', 'home']) fs.mkdirSync(path.join(casa, dir), { recursive: true });
    return { slug, tipo: 'agente', nome: slug, instancia: crypto.randomUUID(), cofre_arquivo: path.join(casa, 'cofre/cofre.env') };
  });
  const reinicios = [];
  const dataDir = path.join(raiz, 'web');
  const registro = { obter: slug => lista.find(a => a.slug === slug), estado: () => ({ ok: true, agentes: lista }) };
  const recursos = criarRecursosEmpresa({ config: { dataDir }, registro, ativar: async (a, reiniciar) => {
    if (reiniciar) reinicios.push(a.slug);
  } });
  const pacote = { chaves: [], pessoais: [], logins: [], skills: [], papeis: [] };
  const conceder = (dados, slug = 'um') => recursos.executar({ ...pacote, acao: 'agente', slug, instancia: 'i:' + registro.obter(slug).instancia, base: recursos.painel().agentes.find(a => a.slug === slug).vinculo.revisao || null, ...dados });
  return { raiz, lista, recursos, conceder, pacote, reinicios, dataDir };
}

test('herança, precedência pessoal, nomes sem valores, retirada e novo agente de mesmo slug', async t => {
  const { raiz, lista, recursos, conceder, pacote, dataDir } = bancada(t);
  const chave = crypto.randomBytes(24).toString('hex');
  const pessoal = crypto.randomBytes(24).toString('hex');
  const entrada = 'EXEMPLO_KEY';
  const legado = '# linha externa\nOUTRO_ID=valor-local\n' + entrada + "='" + pessoal + "'\n";
  fs.writeFileSync(lista[0].cofre_arquivo, legado);
  const resposta = await recursos.executar({ acao: 'chave', nome: entrada, valor: chave });
  assert.ok(!JSON.stringify(resposta).includes(chave));
  assert.ok(!fs.readFileSync(path.join(dataDir, 'empresa/catalogo.json'), 'utf8').includes(chave));
  await recursos.executar({ acao: 'papel', id: 'equipe', ...pacote, chaves: [entrada] });
  await conceder({ papeis: ['equipe'], pessoais: ['PESSOAL_TOKEN'] });
  const global = path.join(raiz, 'um/cofre/global.env');
  assert.ok(fs.readFileSync(global, 'utf8').includes(chave));
  const runner = path.join(raiz, 'um/runner');
  const partida = path.join(__dirname, '../../scripts/empresa-partida.py');
  const verificar = () => execFileSync('python3', ['-I', '-c',
    "import runpy,sys; from pathlib import Path; sys.exit(0 if runpy.run_path(sys.argv[1])['pronta'](Path(sys.argv[2]),Path(sys.argv[3])) else 1)", partida, runner, global]);
  verificar();
  const vigente = fs.readFileSync(global);
  fs.writeFileSync(global, '');
  assert.throws(verificar);
  await recursos.executar({ acao: 'aplicar' });
  assert.ok(fs.readFileSync(global).equals(vigente));
  verificar();
  const selo = fs.readFileSync(path.join(runner, 'empresa-esperada'));
  const semInventario = path.join(raiz, 'runner-vazio');
  fs.mkdirSync(semInventario);
  assert.throws(() => execFileSync('python3', ['-I', '-c',
    "import runpy,sys; from pathlib import Path; sys.exit(0 if runpy.run_path(sys.argv[1])['pronta'](Path(sys.argv[2]),Path(sys.argv[3])) else 1)", partida, semInventario, global]));
  fs.writeFileSync(path.join(runner, 'empresa-esperada'), crypto.randomUUID());
  assert.throws(verificar);
  fs.writeFileSync(path.join(runner, 'empresa-esperada'), selo);
  verificar();
  assert.equal(fs.statSync(global).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(raiz, 'dois/cofre/global.env')), false);
  const unidade = fs.readFileSync(path.join(__dirname, '../../container/units/dgclaw-runner.service'), 'utf8');
  const arquivos = [...unidade.matchAll(/^EnvironmentFile=-\/run\/dgclaw\/cofre\/(.+)$/gm)].map(m => path.join(raiz, 'um/cofre', m[1]));
  // A última atribuição é a que o systemd entrega aos dois motores.
  const efetivo = execFileSync('bash', ['-c', 'for f do source "$f"; done; printf %s "$EXEMPLO_KEY"', 'ambiente', ...arquivos], { encoding: 'utf8' });
  assert.ok(efetivo === pessoal);
  assert.ok(fs.readFileSync(lista[0].cofre_arquivo, 'utf8') === legado);
  const inventario = fs.readFileSync(path.join(raiz, 'um/runner/integrado.json'), 'utf8');
  assert.ok(!inventario.includes(chave) && !inventario.includes(pessoal));
  await recursos.executar({ acao: 'revogar-chave', nome: entrada });
  assert.equal(fs.readFileSync(global, 'utf8'), '');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(raiz, 'um/runner/integrado.json'))).faltam, []);
  await recursos.executar({ acao: 'chave', nome: entrada, valor: crypto.randomUUID() });
  assert.equal(fs.readFileSync(global, 'utf8'), '');
  const antiga = recursos.painel().agentes[0].vinculo.revisao;
  await conceder({ pessoais: ['OUTRO_TOKEN'] });
  await assert.rejects(conceder({ base: antiga }), { status: 409 });
  await conceder({ chaves: [entrada] });
  assert.ok(fs.statSync(global).size > 0);
  fs.writeFileSync(global, 'conteudo desatualizado');
  recursos.restaurarProjecoes();
  assert.ok(!fs.readFileSync(global, 'utf8').includes('desatualizado'));
  lista[0].instancia = crypto.randomUUID();
  assert.deepEqual(recursos.painel().agentes[0].efetivo.chaves, []);
  await recursos.executar({ acao: 'aplicar' });
  assert.equal(fs.statSync(global).size, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(raiz, 'um/runner/integrado.json'))).instancia, 'i:' + lista[0].instancia);
});

test('edição e restauração ao vivo nos dois motores, script auxiliar e isolamento', async t => {
  const { raiz, recursos, conceder, reinicios } = bancada(t);
  const id = 'resumo';
  const publicar = (texto, base) => recursos.executar({ acao: 'skill', id, base,
    executaveis: ['scripts/ler.py'], arquivos: { 'SKILL.md': texto, 'scripts/ler.py': 'print(1)' } });
  const v1 = (await publicar('primeira')).skills[0].atual;
  await conceder({ skills: [id] });
  const home = path.join(raiz, 'um/home');
  const view = path.join(raiz, 'um/runner/biblioteca');
  assert.equal(fs.statSync(view).mode & 0o777, 0o750);
  if (process.getuid() === 0) {
    fs.chmodSync(raiz, 0o711);
    const leitura = ['-r', path.join(view, id, 'SKILL.md')];
    assert.throws(() => execFileSync('test', leitura, { uid: 65534, gid: 65534, stdio: 'ignore' }));
  }
  assert.equal(fs.statSync(path.join(view, id, 'scripts/ler.py')).mode & 0o777, 0o555);
  const helper = path.join(__dirname, '../../scripts/biblioteca-links.py');
  execFileSync('python3', ['-I', '-c', "import runpy,sys; from pathlib import Path; runpy.run_path(sys.argv[1])['sincronizar'](Path(sys.argv[2]), Path(sys.argv[3]))", helper, home, view]);
  const v2 = (await publicar('segunda', v1)).skills[0].atual;
  for (const motor of ['.claude', '.agents']) {
    const arquivo = path.join(home, motor, 'skills', id, 'SKILL.md');
    assert.equal(fs.readFileSync(arquivo, 'utf8'), 'segunda');
    assert.equal(fs.statSync(arquivo).ino, fs.statSync(path.join(raiz, 'web/empresa/versoes', id, v2, 'SKILL.md')).ino);
    assert.equal(fs.statSync(arquivo).mode & 0o222, 0);
  }
  assert.equal(fs.existsSync(path.join(raiz, 'dois/runner/biblioteca', id)), false);
  await recursos.executar({ acao: 'restaurar', id, versao: v1, base: v2 });
  assert.equal(fs.readFileSync(path.join(home, '.agents/skills/resumo/SKILL.md'), 'utf8'), 'primeira');
  assert.equal(fs.readFileSync(path.join(view, id, 'scripts/ler.py'), 'utf8'), 'print(1)');
  assert.deepEqual(reinicios, []);
  await assert.rejects(publicar('concorrente', v2), { status: 409 });
  await conceder({});
  assert.equal(fs.existsSync(path.join(home, '.claude/skills/resumo/SKILL.md')), false);
});

test('login protegido, desafio humano, revogação e recusa sem retentar', async t => {
  const { raiz, recursos, conceder } = bancada(t);
  const id = 'agenda';
  const origem = 'https://agenda.invalid';
  let entrada = origem;
  const senha = crypto.randomUUID();
  const usuario = crypto.randomUUID();
  let processo;
  let agora = 0;
  const logins = criarLoginsEmpresa({ recursos, perfilDe: () => ({ entrada }), relogio: () => agora, iniciar: (_slug, _perfil, abrir) => {
    const credencial = abrir();
    assert.ok(credencial[0] === usuario && credencial[1] === senha);
    processo = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill() {} });
    return processo;
  } });
  t.after(() => logins.parar());
  await recursos.executar({ acao: 'login', id, origem, usuario, senha });
  await conceder({ logins: [id] });
  const env = fs.readFileSync(path.join(raiz, 'um/cofre/global.env'), 'utf8');
  assert.ok(!env.includes(usuario) && !env.includes(senha));
  await assert.rejects(logins.operar('dois', { id }, false), { status: 403 });
  entrada = 'https://outro.invalid';
  await assert.rejects(logins.operar('um', { id }, false), { status: 409 });
  entrada = origem;
  assert.equal((await logins.operar('um', { id }, false)).estado, 'abrindo');
  processo.stdout.write(JSON.stringify({ pedirLogin: crypto.randomBytes(16).toString('hex') }) + '\n');
  assert.ok(recursos.acesso('um', id).tentativa);
  assert.equal(recursos.tentativa(id, recursos.acesso('um', id).versao, 'outra-sessao', 'reservar'), false);
  processo.stdout.write('{"estado":"desafio"}\n');
  assert.deepEqual(await logins.operar('um', { id, acao: 'ler' }, false), { estado: 'desafio' });
  const [desafio] = logins.desafios();
  assert.equal(desafio.slug, 'um');
  assert.equal(desafio.id, id);
  assert.ok(desafio.desafio);
  await assert.rejects(logins.operar('um', { id, acao: 'ver', desafio: 'vencido' }, true), { status: 409 });
  processo.stdout.write('{"estado":"ativa"}\n');
  assert.equal((await logins.operar('um', { id }, false)).estado, 'ativa');
  assert.equal(recursos.acesso('um', id).tentativa, undefined);
  await conceder({});
  await assert.rejects(logins.operar('um', { id }, false), { status: 403 });
  await conceder({ logins: [id] });
  agora += 5000;
  await logins.operar('um', { id }, false);
  processo.stdout.write('{"estado":"senha-invalida"}\n');
  await assert.rejects(logins.operar('um', { id }, false), { status: 409 });
  assert.ok(!JSON.stringify(recursos.painel()).includes(senha));
  await recursos.executar({ acao: 'revogar-login', id });
  assert.deepEqual(recursos.painel().logins, []);
  await recursos.executar({ acao: 'login', id, origem, usuario, senha });
  assert.equal(recursos.acesso('um', id), null);
  assert.deepEqual(await logins.operar('dois', { id, acao: 'fechar' }, false), { estado: 'fechada' });
});

test('uma alteração interrompida guarda a pendência e reconcilia com a concessão solicitada', async t => {
  const { recursos, conceder, pacote } = bancada(t);
  await recursos.executar({ acao: 'papel', id: 'equipe', ...pacote });
  await conceder({ papeis: ['equipe'] }, 'um');
  await conceder({ papeis: ['equipe'] }, 'dois');
  const base = recursos.painel().papeis.equipe.revisao;
  await recursos.comAgente('dois', async () => {
    await assert.rejects(recursos.executar({ acao: 'papel', id: 'equipe', base, ...pacote, pessoais: ['CONTA_LOCAL'] }));
  });
  assert.ok(recursos.painel().agentes.every(a => a.pendente));
  await recursos.reconciliar();
  assert.ok(recursos.painel().agentes.every(a => !a.pendente && a.efetivo.pessoais.includes('CONTA_LOCAL')));
});

test('o servidor exige sessão do dono, origem própria e bloqueia a administração pela caixa', async t => {
  const { subirWeb } = require('./ajuda');
  const { avaliar } = require('../lib/escopo');
  const web = await subirWeb({ agentes: [{ slug: 'admin', tipo: 'admin', runner: 'http://127.0.0.1:1', agente_id: 'admin' }] });
  t.after(() => web.fechar());
  const api = '/api/v1/empresa';
  assert.equal((await web.c.get(api)).status, 401);
  await web.login();
  assert.equal((await web.c.get('/p/um/')).status, 404);
  assert.equal((await web.c.get(api)).status, 200);
  assert.equal((await web.c.post(api, { origin: 'https://alheio.invalid', json: { acao: 'aplicar' } })).status, 403);
  assert.equal((await web.c.get(api + '/docs.md')).status, 200);
  const anterior = { ...web.c.jar };
  assert.equal((await web.c.post('/sair', { origin: 'http://127.0.0.1:' + web.porta })).status, 303);
  Object.assign(web.c.jar, anterior);
  assert.equal((await web.c.get(api)).status, 401);
  assert.equal(web.web.caixa.rotaPermitida(api), false);
  assert.equal(web.web.caixa.rotaPermitida(api + '/tela'), false);
  assert.equal(avaliar({ papel: 'colaborador', agente: 'um' }, 'GET', api, api).ok, false);
});

test('saída do navegador aceita apenas túneis HTTPS para o destino do perfil', async t => {
  const net = require('node:net');
  const { once } = require('node:events');
  const { abrirRede, permiteEndereco } = require('../lib/login-rede');
  const locais = new net.BlockList();
  locais.addAddress('8.8.8.8', 'ipv4');
  for (const ip of ['127.0.0.1', '10.0.0.2', '169.254.1.2', '8.8.8.8', '::ffff:127.0.0.1', 'fe80::1', '2001:db8::1']) {
    assert.equal(permiteEndereco(ip, net.isIP(ip), locais), false);
  }
  assert.equal(permiteEndereco('1.1.1.1', 4, locais), true);
  const http = require('node:http');
  const servidor = http.createServer((req, res) => { res.end('resposta da bancada'); });
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  t.after(() => servidor.close());
  let conectou = 0;
  const rede = await abrirRede({ entrada: 'https://agenda.invalid' }, (url, op, cb) => {
    assert.equal(url.hostname, 'agenda.invalid');
    assert.equal(op.servername, url.hostname);
    assert.equal(url.pathname, '/');
    assert.equal(op.path, '/pagina');
    assert.equal(op.rejectUnauthorized, true);
    assert.equal(op.headers.host, undefined);
    conectou++;
    return http.request({ host: '127.0.0.1', port: servidor.address().port, path: op.path }, cb);
  }, async () => [{ address: '127.0.0.1', family: 4 }]);
  t.after(rede.fechar);
  async function consultar(destino) {
    const req = http.get({ socketPath: rede.arquivo, path: '/recurso', headers: { 'x-dgclaw-url': destino } });
    const [res] = await once(req, 'response');
    const partes = [];
    for await (const parte of res) partes.push(parte);
    return [res.statusCode, Buffer.concat(partes).toString()];
  }
  assert.equal((await consultar('https://outro.invalid'))[0], 403);
  assert.equal(conectou, 0);
  assert.deepEqual(await consultar('https://agenda.invalid/pagina'), [200, 'resposta da bancada']);
});

test('ativação: os atalhos vêm antes do reinício, e o reinício acontece mesmo se eles falharem', async (t) => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'podman-')); const antes = process.env.PATH;
  t.after(() => { process.env.PATH = antes; fs.rmSync(pasta, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(pasta, 'podman'), `#!/bin/sh
case "$*" in
  *restart*) echo reinicio >>"${pasta}/ordem" ;;
  *) echo "atalhos $(grep -c 'def sincronizar')" >>"${pasta}/ordem"; [ ! -e "${pasta}/falha" ] ;;
esac
`, { mode: 0o755 });
  process.env.PATH = `${pasta}:${antes}`;
  const { ativar } = require('../lib/empresa-rotas');
  await ativar({ slug: 'ana' }, true); await ativar({ slug: 'ana' }, false);
  fs.writeFileSync(path.join(pasta, 'falha'), '');
  await assert.rejects(ativar({ slug: 'ana' }, true));
  const ler = fs.readFileSync;
  fs.readFileSync = (p, ...r) => { if (String(p).endsWith('biblioteca-links.py')) throw new Error('disco'); return ler(p, ...r); };
  try { await assert.rejects(ativar({ slug: 'ana' }, true), /disco/); } finally { fs.readFileSync = ler; }
  assert.equal(ler(path.join(pasta, 'ordem'), 'utf8'), 'atalhos 1\nreinicio\natalhos 1\natalhos 1\nreinicio\nreinicio\n');
});
