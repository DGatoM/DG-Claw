'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync, execFile } = require('node:child_process');
const readline = require('node:readline');
const { validarId, exigir } = require('./biblioteca-skills');

const ESTADOS = new Set(['abrindo', 'ativa', 'renovando', 'desafio', 'senha-invalida', 'indisponivel']);
const RECADO = 'A sessão ainda não respondeu. Aguarde e confira a imagem com navegador e o perfil do sistema.';
function perfilLocal(id) {
  const arquivo = path.join('/etc/dgclaw/logins.d', validarId(id) + '.json');
  let p;
  try {
    const dir = path.dirname(arquivo);
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.uid !== 0 || st.mode & 0o022 || fs.realpathSync(dir) !== dir) throw new Error();
    const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const f = fs.fstatSync(fd);
      if (!f.isFile() || f.uid !== 0 || f.mode & 0o022 || f.size > 16384) throw new Error();
      p = JSON.parse(fs.readFileSync(fd, 'utf8'));
    } finally { fs.closeSync(fd); }
  }
  catch { exigir(false, 'Peça ao Admin para cadastrar o perfil de login deste serviço em /etc/dgclaw/logins.d.', 409); }
  for (const k of ['entrada', 'inicio', 'usuario', 'senha', 'enviar', 'desafio', 'recusado', 'autenticado']) {
    exigir(typeof p[k] === 'string' && p[k].length > 0, 'O perfil do sistema está incompleto. Confira o guia de Recursos da empresa.', 409);
  }
  return p;
}

function iniciarProcesso(slug, perfil, credencial) {
  const inspecao = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 8192 };
  const principal = 'dgclaw-' + slug;
  const dns = JSON.parse(execFileSync('podman', ['inspect', '-f', '{{json .HostConfig.Dns}}', principal], inspecao)) || [];
  const imagem = execFileSync('podman', ['inspect', '-f', '{{.Image}}', principal], inspecao).trim();
  exigir(/^(?:sha256:)?[a-f0-9]{64}$/.test(imagem), 'Confira a imagem local do agente e tente novamente.', 409);
  // O ID imutável identifica a imagem original do agente, inclusive em instalações com nome personalizado.
  const id = execFileSync('podman', ['create', '--rm', '-i', '--pull=never', '--read-only', '--log-driver=none',
    '--label', 'io.dgclaw.login=' + slug, '--network', 'dgclaw-' + slug, ...dns.flatMap(ip => ['--dns', ip]),
    '--http-proxy=false', '--cap-drop=all', '--security-opt=no-new-privileges', '--user', 'agente',
    '--env', 'HOME=/tmp', '--memory=768m', '--pids-limit=256', '--cpus=1', '--entrypoint', '/opt/venv/bin/python',
    imagem, '-I', '/opt/dgclaw/app/scripts/login-empresa.py'], inspecao).trim();
  exigir(/^[a-f0-9]{64}$/.test(id), 'O Podman não confirmou o navegador criado.', 503);
  const processo = spawn('podman', ['start', '--attach', '--interactive', id], { stdio: ['pipe', 'pipe', 'ignore'] });
  processo.once('close', () => {
    // Também libera um container que foi criado mas não chegou a iniciar.
    execFile('podman', ['rm', '-f', id], { timeout: 10000 }, () => {});
  });
  processo.stdin.on('error', () => {});
  processo.stdin.write(JSON.stringify({ perfil, credencial }) + '\n');
  return processo;
}

function criarLoginsEmpresa({ recursos, perfilDe = perfilLocal, iniciar = iniciarProcesso }) {
  const sessoes = new Map();
  function parar(s) {
    clearInterval(s.vigia);
    if (sessoes.get(s.chave) === s) sessoes.delete(s.chave);
    s.processo.stdin.end();
    s.processo.kill('SIGTERM');
    for (const concluir of s.pedidos.values()) concluir({ erro: RECADO });
    s.pedidos.clear();
  }
  function conferir(s) {
    const atual = recursos.acesso(s.slug, s.id);
    if (!atual || atual.instancia !== s.instancia || atual.versao !== s.versao || atual.invalida) {
      parar(s);
      return false;
    }
    return true;
  }
  function abrir(slug, id) {
    validarId(id);
    const acesso = recursos.acesso(slug, id);
    exigir(acesso, 'Este agente não recebeu o login solicitado.', 403);
    exigir(!acesso.invalida, 'Senha inválida. Peça ao responsável para corrigi-la no cofre global.', 409);
    const chave = slug + '/' + id;
    const existente = sessoes.get(chave);
    if (existente && conferir(existente)) return existente;
    exigir(sessoes.size < 16, 'O limite de navegadores ativos foi atingido. Feche uma sessão sem uso.', 429);
    const perfil = perfilDe(id);
    const processo = recursos.comAgente(slug, () => {
      const atual = recursos.acesso(slug, id);
      exigir(atual && !atual.invalida && atual.versao === acesso.versao && atual.instancia === acesso.instancia,
        'A permissão mudou enquanto a sessão abria.', 409);
      return iniciar(slug, perfil, atual.abrirCredencial());
    });
    const s = { chave, slug, id, instancia: acesso.instancia, versao: acesso.versao, processo, pedidos: new Map(),
      estado: 'abrindo', ultimoUso: Date.now(), numero: 0 };
    sessoes.set(chave, s);
    s.vigia = setInterval(() => {
      try {
        if (Date.now() - s.ultimoUso > 30 * 60000) parar(s);
        else conferir(s);
      } catch { parar(s); }
    }, 2000);
    s.vigia.unref();
    const linhas = readline.createInterface({ input: processo.stdout });
    linhas.on('line', linha => {
      try {
        const msg = JSON.parse(linha);
        if (!conferir(s)) return;
        if (ESTADOS.has(msg.estado)) s.estado = msg.estado;
        if (msg.estado === 'senha-invalida') {
          recursos.recusado(id, s.versao);
          parar(s);
          return;
        }
        const concluir = s.pedidos.get(msg.resposta);
        if (concluir) concluir(msg);
      } catch { parar(s); }
    });
    processo.once('exit', () => parar(s));
    processo.once('error', () => parar(s));
    return s;
  }
  async function operar(slug, p, humano) {
    const acao = p.acao || 'estado';
    const acoes = humano ? ['ver', 'clicar', 'digitar', 'enter'] : ['estado', 'ler', 'clicar', 'abrir-link', 'preencher', 'fechar'];
    exigir(acoes.includes(acao), 'Escolha uma ação disponível para esta sessão.');
    if (humano && acao === 'clicar') exigir(Number.isInteger(p.x) && p.x >= 0 && p.x < 960
      && Number.isInteger(p.y) && p.y >= 0 && p.y < 700, 'Toque dentro da Tela.');
    for (const k of ['texto', 'nome']) {
      exigir(p[k] == null || (typeof p[k] === 'string' && p[k].length <= 4096), 'O campo excede o limite desta ação.');
    }
    const s = abrir(slug, p.id);
    s.ultimoUso = Date.now();
    if (acao === 'fechar') { parar(s); return { estado: 'fechada' }; }
    if (acao === 'estado' || (humano ? s.estado !== 'desafio' : s.estado !== 'ativa')) return { estado: s.estado };
    exigir(s.pedidos.size === 0, 'Há outra ação em andamento nesta Tela.', 409);
    const numero = ++s.numero;
    const resultado = await new Promise(resolve => {
      const timer = setTimeout(() => { parar(s); }, 15000);
      s.pedidos.set(numero, msg => { clearTimeout(timer); s.pedidos.delete(numero); resolve(msg); });
      s.processo.stdin.write(JSON.stringify({ numero, humano, acao, x: p.x, y: p.y, texto: p.texto, nome: p.nome }) + '\n');
    });
    exigir(sessoes.get(s.chave) === s && conferir(s), 'A sessão foi encerrada. Consulte o acesso novamente.', 409);
    exigir(!resultado.erro, 'O controle solicitado não está disponível. Releia a página e tente novamente.', 409);
    const r = { estado: s.estado };
    if (!humano && s.estado === 'ativa' && typeof resultado.conteudo === 'string') r.conteudo = resultado.conteudo;
    if (humano && s.estado === 'desafio' && typeof resultado.imagem === 'string') r.imagem = resultado.imagem;
    return r;
  }
  function desafios() {
    return [...sessoes.values()].filter(s => conferir(s) && s.estado === 'desafio').map(s => ({ slug: s.slug, id: s.id }));
  }
  return { operar, desafios, parar: () => [...sessoes.values()].forEach(parar) };
}
module.exports = { criarLoginsEmpresa };
