'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { abrirRede } = require('./login-rede');
const { validarId, exigir } = require('./biblioteca-skills');

const ESTADOS = new Set(['abrindo', 'ativa', 'renovando', 'desafio', 'senha-invalida', 'revisar-login', 'indisponivel']);
const sistema = require('node:os');
const podman = require('node:util').promisify(execFile);
const MEMORIA = 768 * 1024 * 1024;
const MAX_SESSOES = Math.max(1, Math.min(4, Math.floor(sistema.totalmem() / (MEMORIA * 6)), sistema.availableParallelism()));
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
  if (p.camposOcultosDesafio !== undefined) exigir(Array.isArray(p.camposOcultosDesafio)
    && p.camposOcultosDesafio.length <= 32 && p.camposOcultosDesafio.every(nome => typeof nome === 'string' && nome.length > 0 && nome.length <= 128),
  'Informe os nomes dos campos ocultos autorizados para a confirmação manual.', 409);
  if (p.confirmarDesafio) {
    let valido = false;
    try {
      const url = new URL(p.confirmarDesafio);
      valido = url.protocol === 'https:' && url.origin === new URL(p.entrada).origin && !url.username && !url.password && !url.hash;
    } catch { valido = false; }
    exigir(valido, 'Configure o endereço HTTPS da confirmação manual na mesma origem do login.', 409);
  }
  return p;
}

async function iniciarProcesso(slug, perfil, conferirCredencial) {
  const opcoes = { encoding: 'utf8', timeout: 12000, maxBuffer: 8192 };
  const principal = 'dgclaw-' + slug;
  const campo = async (comando, formato, nome) => (await podman('podman',
    [...comando, '-f', formato, nome], opcoes)).stdout.trim();
  const versao = fs.readFileSync(path.join(__dirname, '../../VERSION'), 'utf8').trim();
  exigir(/^[a-zA-Z0-9_.+-]+$/.test(versao), 'Confira a versão instalada.', 409);
  const arquivoImagem = path.join('/var/lib/dgclaw-imagens', 'login-imagem-' + versao);
  let registrada;
  try {
    const fd = fs.openSync(arquivoImagem, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== 0 || st.mode & 0o022 || st.size > 80) throw new Error();
      registrada = fs.readFileSync(fd, 'utf8').trim().replace(/^sha256:/, '');
    } finally { fs.closeSync(fd); }
  } catch { exigir(false, 'Reconstrua a imagem privativa com dgclaw imagem construir antes de abrir o login.', 409); }
  const [estado, imagem] = await Promise.all([
    campo(['inspect'], '{{.State.Running}}|{{.HostConfig.CgroupParent}}|{{.Id}}', principal),
    campo(['image', 'inspect'], '{{.Id}}', 'localhost/dgclaw-login:' + versao)
  ]);
  const [ligado, pai, principalId] = estado.split('|');
  exigir(ligado === 'true' && /^[a-f0-9]{64}$/.test(principalId), 'Ligue o agente antes de abrir a sessão.', 409);
  exigir(/^[a-f0-9]{64}$/.test(registrada) && registrada === imagem.replace(/^sha256:/, ''), 'Reconstrua a imagem privativa de login pelo DG Claw.', 409);
  const rede = await abrirRede(perfil);
  let stdout;
  try {
    ({ stdout } = await podman('podman', ['create', '--rm', '-i', '--pull=never', '--read-only', '--log-driver=none',
      '--label', 'io.dgclaw.login=' + slug, '--network=none', '--volume', rede.arquivo + ':/run/dgclaw-login-https.sock:ro',
      ...(pai && pai !== '<no value>' ? ['--cgroup-parent', pai] : []),
      '--userns=auto:size=65536', '--http-proxy=false', '--cap-drop=all', '--cap-add=SYS_CHROOT',
      '--security-opt=no-new-privileges', '--user', '1001:1001', '--env', 'HOME=/tmp', '--memory=768m',
      '--pids-limit=256', '--cpus=1', imagem], opcoes));
  } catch (e) {
    rede.fechar();
    exigir(!String(e.stderr || '').includes('not enough unused IDs in user namespace'),
      'O Podman esgotou os IDs de isolamento. Peça ao administrador da VPS para conferir a reserva containers em /etc/subuid e /etc/subgid.', 503);
    throw e;
  }
  const id = stdout.trim();
  exigir(/^[a-f0-9]{64}$/.test(id), 'O Podman não confirmou o navegador criado.', 503);
  let credencial;
  try {
    const mapa = JSON.parse(await campo(['inspect'], '{{json .HostConfig.IDMappings}}', id));
    // UID 1001 do navegador deve estar mapeado para uma identidade subordinada do host.
    for (const lista of [mapa.UidMap, mapa.GidMap]) {
      exigir(Array.isArray(lista) && lista.some(m => {
        const [inicio, host, tamanho] = typeof m === 'string' ? m.split(':').map(Number) : [m.ContainerID, m.HostID, m.Size];
        return [inicio, host, tamanho].every(Number.isSafeInteger) && inicio <= 1001 && 1001 < inicio + tamanho && host >= 65536;
      }), 'Confira as faixas subordinadas de UID e GID do Podman antes de abrir o login.', 409);
    }
    credencial = conferirCredencial();
  } catch (e) {
    rede.fechar();
    await podman('podman', ['rm', '--force', '--ignore', id], opcoes).catch(() => {});
    throw e;
  }
  const processo = spawn('podman', ['start', '--attach', '--interactive', id], { stdio: ['pipe', 'pipe', 'ignore'] });
  const vigia = spawn('podman', ['wait', '--condition=stopped', principalId], { stdio: 'ignore' });
  function encerrarAuxiliar() {
    rede.fechar();
    processo.kill('SIGTERM');
  }
  vigia.once('error', encerrarAuxiliar);
  vigia.once('exit', encerrarAuxiliar);
  processo.once('close', () => {
    vigia.removeListener('exit', encerrarAuxiliar);
    vigia.kill('SIGTERM');
    rede.fechar();
    // Também libera um container que foi criado mas não chegou a iniciar.
    execFile('podman', ['rm', '-f', id], { timeout: 10000 }, () => {});
  });
  processo.stdin.on('error', () => {});
  processo.stdin.write(JSON.stringify({ perfil, credencial }) + '\n');
  return processo;
}

function criarLoginsEmpresa({ recursos, perfilDe = perfilLocal, iniciar = iniciarProcesso, relogio = Date.now }) {
  const sessoes = new Map();
  const abrindo = new Set();
  const ultimaAbertura = new Map();
  function parar(s) {
    clearInterval(s.vigia);
    if (s.enviando) {
      s.enviando = false;
      // A reserva já está persistida. Se o disco falhar, a próxima abertura exige revisão.
      try { recursos.tentativa(s.id, s.versao, s.dono, 'inconclusiva'); } catch { /* limpar o processo mesmo assim */ }
    }
    if (sessoes.get(s.chave) === s) sessoes.delete(s.chave);
    s.processo.stdin.end();
    s.processo.kill('SIGTERM');
    for (const concluir of s.pedidos.values()) concluir({ erro: RECADO });
    s.pedidos.clear();
  }
  function conferir(s) {
    const atual = recursos.acesso(s.slug, s.id);
    if (!atual || atual.instancia !== s.instancia || atual.versao !== s.versao || atual.invalida || atual.revisar) {
      parar(s);
      return false;
    }
    return true;
  }
  async function abrir(slug, id) {
    validarId(id);
    const acesso = recursos.acesso(slug, id);
    exigir(acesso, 'Este agente não recebeu o login solicitado.', 403);
    exigir(!acesso.revisar, 'O sistema não confirmou o login anterior. Revise o perfil e guarde o login de novo para retomar.', 409);
    exigir(!acesso.invalida, 'Senha inválida. Peça ao responsável para corrigi-la no cofre global.', 409);
    if (acesso.tentativa && ![...sessoes.values()].some(s => s.dono === acesso.tentativa)) {
      recursos.recusado(id, acesso.versao, true);
      exigir(false, 'A tentativa anterior foi interrompida. Confira o login no cofre antes de retomar.', 409);
    }
    const chave = slug + '/' + id;
    const existente = sessoes.get(chave);
    if (existente && conferir(existente)) return existente;
    exigir(!abrindo.has(slug) && ![...sessoes.values()].some(s => s.slug === slug),
      'Já existe um navegador deste agente. Feche a sessão anterior antes de abrir outra.', 409);
    exigir(sessoes.size + abrindo.size < MAX_SESSOES && sistema.freemem() >= MEMORIA,
      'O servidor está no limite de navegadores disponíveis. Feche uma sessão e tente novamente.', 429);
    const agora = relogio();
    for (const [nome, inicio] of ultimaAbertura) if (agora - inicio >= 5000) ultimaAbertura.delete(nome);
    exigir(!ultimaAbertura.has(slug), 'Aguarde alguns segundos antes de abrir outro navegador.', 429);
    const perfil = perfilDe(id);
    exigir(acesso.origem && acesso.origem === new URL(perfil.entrada).origin,
      'A origem do perfil difere da aprovada no cofre. Confira o destino e cadastre novamente a credencial.', 409);
    ultimaAbertura.set(slug, agora);
    abrindo.add(slug);
    let processo;
    try {
      processo = await recursos.comAgente(slug, () => iniciar(slug, perfil, () => {
        const atual = recursos.acesso(slug, id);
        exigir(atual && !atual.invalida && !atual.revisar && atual.versao === acesso.versao && atual.instancia === acesso.instancia,
          'A permissão mudou enquanto a sessão abria.', 409);
        return atual.abrirCredencial();
      }));
    } finally { abrindo.delete(slug); }
    const s = { chave, slug, id, dono: crypto.randomUUID(), enviando: false, instancia: acesso.instancia, versao: acesso.versao, processo, pedidos: new Map(),
      estado: 'abrindo', ultimoUso: Date.now(), numero: 0 };
    sessoes.set(chave, s);
    s.vigia = setInterval(() => {
      try {
        if (Date.now() - s.ultimoUso > 30 * 60000) parar(s);
        else conferir(s);
      } catch { parar(s); }
    }, 2000);
    s.vigia.unref();
    function mensagem(linha) {
      try {
        const msg = JSON.parse(linha);
        if (!conferir(s)) return;
        if (typeof msg.pedirLogin === 'string' && /^[a-f0-9]{32}$/.test(msg.pedirLogin)) {
          const repetido = s.enviando && s.pedidoLogin === msg.pedirLogin;
          const permitido = repetido || (!s.enviando && recursos.tentativa(id, s.versao, s.dono, 'reservar'));
          if (permitido) { s.enviando = true; s.pedidoLogin = msg.pedirLogin; }
          processo.stdin.write(JSON.stringify({ permitirLogin: permitido, pedido: msg.pedirLogin }) + '\n');
          return;
        }
        if (s.enviando && msg.loginNaoEnviado === s.pedidoLogin) {
          recursos.tentativa(id, s.versao, s.dono, 'cancelada');
          s.enviando = false;
          return;
        }
        if (msg.estado === 'ativa' && s.enviando) {
          recursos.tentativa(id, s.versao, s.dono, 'concluida');
          s.enviando = false;
        }
        if (ESTADOS.has(msg.estado)) {
          if (msg.estado !== s.estado) s.desafio = msg.estado === 'desafio' ? crypto.randomUUID() : null;
          s.estado = msg.estado;
        }
        if (msg.estado === 'senha-invalida' || msg.estado === 'revisar-login') {
          recursos.recusado(id, s.versao, msg.estado === 'revisar-login');
          parar(s);
          return;
        }
        const concluir = s.pedidos.get(msg.resposta);
        if (concluir) concluir(msg);
      } catch { parar(s); }
    }
    // O socket é controlado por um container. A verificação vem antes da
    // decodificação UTF-8 e do JSON, inclusive quando não chegou a quebra de linha.
    let partes = [], tamanho = 0;
    processo.stdout.on('data', bloco => {
      const bytes = Buffer.isBuffer(bloco) ? bloco : Buffer.from(bloco);
      let pos = 0;
      while (pos < bytes.length && sessoes.get(chave) === s) {
        const fim = bytes.indexOf(10, pos);
        const parte = bytes.subarray(pos, fim < 0 ? bytes.length : fim);
        tamanho += parte.length;
        if (tamanho > 1024 * 1024) { processo.stdout.destroy(); parar(s); return; }
        partes.push(parte);
        if (fim < 0) break;
        mensagem(Buffer.concat(partes, tamanho).toString('utf8'));
        partes = []; tamanho = 0; pos = fim + 1;
      }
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
    const chave = slug + '/' + validarId(p.id);
    if (acao === 'fechar') {
      const existente = sessoes.get(chave);
      if (existente) parar(existente);
      return { estado: 'fechada' };
    }
    const s = humano ? sessoes.get(chave) : await abrir(slug, p.id);
    if (humano) exigir(s && conferir(s) && s.estado === 'desafio' && s.desafio === p.desafio,
      'A verificação mudou. Reabra a Tela para usar o desafio atual.', 409);
    if (acao !== 'estado' && acao !== 'ver') s.ultimoUso = Date.now();
    if (acao === 'estado' || (humano ? s.estado !== 'desafio' : s.estado !== 'ativa')) return { estado: s.estado };
    exigir(s.pedidos.size === 0, 'Há outra ação em andamento nesta Tela.', 409);
    const numero = ++s.numero;
    const resultado = await new Promise(resolve => {
      // Só a resposta do navegador ou o encerramento da sessão libera o pedido.
      // O prazo limita a espera HTTP, inclusive quando o clique ainda pode ocorrer.
      const timer = setTimeout(() => resolve({ incerto: true }), 45000);
      const limite = setTimeout(() => parar(s), 75000);
      s.pedidos.set(numero, msg => {
        clearTimeout(timer); clearTimeout(limite);
        s.pedidos.delete(numero); resolve(msg);
      });
      s.processo.stdin.write(JSON.stringify({ numero, humano, acao, captura: humano && typeof p.captura === 'string' && /^[a-f0-9]{32}$/.test(p.captura) ? p.captura : undefined, x: p.x, y: p.y, texto: p.texto, nome: p.nome }) + '\n');
    });
    exigir(sessoes.get(s.chave) === s && conferir(s), 'A sessão foi encerrada. Consulte o acesso novamente.', 409);
    exigir(!resultado.incerto, 'O navegador ainda não confirmou a ação. Aguarde e confira a página antes de repetir.', 409);
    exigir(!resultado.erro, 'O controle solicitado não está disponível. Releia a página e tente novamente.', 409);
    const r = { estado: s.estado };
    if (!humano && s.estado === 'ativa' && typeof resultado.conteudo === 'string' && resultado.conteudo.length <= 24000) r.conteudo = resultado.conteudo;
    if (humano && s.estado === 'desafio' && /^[a-f0-9]{32}$/.test(resultado.captura || '')) r.captura = resultado.captura;
    if (humano && s.estado === 'desafio' && typeof resultado.imagem === 'string' && resultado.imagem.length <= 960000) r.imagem = resultado.imagem;
    return r;
  }
  function desafios() {
    return [...sessoes.values()].filter(s => conferir(s) && s.estado === 'desafio').map(s => ({ slug: s.slug, id: s.id, desafio: s.desafio }));
  }
  return { operar, desafios, parar: () => [...sessoes.values()].forEach(parar) };
}
module.exports = { criarLoginsEmpresa };
