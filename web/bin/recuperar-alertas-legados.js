'use strict';
// Recuperação local de avisos anteriores à identificação por instância.
// A manutenção acontece com o serviço Web parado, para não disputar sua gravação de alertas.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { criarRegistro } = require('../lib/registro');
const { criarAlertas } = require('../lib/alertas');
const { criarLeitor } = require('../lib/thread');
const { criarLeitorRollout, acharRollout, confinar } = require('../lib/rollout');
const { instanciaDe } = require('../lib/instancia');
const { idDe, kindDe } = require('../lib/media');

function abrirHistorico(agente, arquivo) {
  const alvo = path.resolve(arquivo);
  const raizes = [agente.home_host];
  if (agente.tipo === 'admin') raizes.push(agente.transcripts_dir, agente.codex_home_host);
  const dentro = raizes.filter(Boolean).some(raiz => {
    const rel = path.relative(raiz, alvo);
    return rel && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
  });
  if (!dentro) throw new Error('O histórico precisa estar em uma raiz registrada desta instância.');
  const dir = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
  let pai = fs.openSync('/', dir);
  try {
    const partes = alvo.split(path.sep).filter(Boolean);
    for (const parte of partes.slice(0, -1)) {
      const proximo = fs.openSync('/proc/self/fd/' + pai + '/' + parte, dir);
      fs.closeSync(pai);
      pai = proximo;
    }
    return fs.openSync('/proc/self/fd/' + pai + '/' + partes.at(-1), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } finally { fs.closeSync(pai); }
}

function recuperar({ arquivo, agente, dataDir, tz }) {
  const instancia = instanciaDe(agente);
  if (!instancia) throw new Error('A instância do agente precisa estar identificada no registro.');
  const fd = abrirHistorico(agente, arquivo);
  try {
    const fixo = '/proc/self/fd/' + fd;
    const real = fs.realpathSync(fixo);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error('O histórico precisa ser um arquivo comum.');
    const nome = path.basename(real);
    const rollout = nome.match(/^rollout-.+-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i);
    let sessao;
    if (rollout) {
      sessao = rollout[1];
      const pasta = path.resolve(path.dirname(real), '../../..');
      if (path.basename(pasta) !== 'sessions') throw new Error('O rollout precisa estar na pasta de sessões do Codex.');
      const encontrado = acharRollout(agente, sessao, path.dirname(pasta)).arquivo;
      if (!encontrado || fs.realpathSync(encontrado) !== real) throw new Error('O rollout precisa pertencer à instância atual.');
    } else {
      if (!agente.transcripts_dir || !/^[\w-]+\.jsonl$/.test(nome) || confinar(real, agente.transcripts_dir, 'o histórico do Claude').erro) throw new Error('Use o transcript original na pasta de sessões do Claude desta instância.');
      const rel = path.relative(fs.realpathSync(agente.transcripts_dir), real);
      if (rel.split(path.sep).length > 2) throw new Error('Use uma sessão principal do agente.');
      sessao = path.basename(nome, '.jsonl');
    }
    const midia = { registrar(slug, caminho, opcoes) {
      const abs = path.resolve(caminho);
      return { id: idDe(abs), kind: kindDe(abs), nome: opcoes.nome, path: opcoes.visto, disponivel: false, url: null, thumb: null };
    } };
    const leitor = (rollout ? criarLeitorRollout : criarLeitor)({ tz, midia, canalTelegram: process.env.DGCLAW_CHANNEL_SOURCE || 'plugin:telegram', log() {} });
    const { eventos } = leitor.ler(fixo, agente);
    const arquivoAlertas = path.join(dataDir, 'alertas', agente.slug + '.json');
    if (!fs.existsSync(arquivoAlertas)) return 0;
    // Duas recuperações do mesmo agente: a trava cobre a leitura, a alteração e a gravação.
    const trava = fs.openSync(arquivoAlertas + '.lock', fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    try {
      const r = spawnSync('flock', ['-x', '-w', '10', '3'], { stdio: ['ignore', 'ignore', 'ignore', trava] });
      if (r.status !== 0) throw new Error('Não consegui travar o arquivo de alertas. Espere a outra recuperação terminar e confira se o comando flock (pacote util-linux) está instalado.');
      return criarAlertas(arquivoAlertas, agente.chat_id, instancia).recuperarLegados(eventos, sessao);
    } finally { fs.closeSync(trava); }
  } finally { fs.closeSync(fd); }
}

if (require.main === module) {
  try {
    const [slug, arquivo] = process.argv.slice(2);
    if (!slug || !arquivo) throw new Error('Uso: node recuperar-alertas-legados.js <agente> <historico.jsonl>');
    const estado = execFileSync('/usr/bin/systemctl', ['show', 'dgclaw-web.service', '-p', 'ActiveState', '--value'], { encoding: 'utf8' }).trim();
    if (estado !== 'inactive') throw new Error('Pare o dgclaw-web.service antes de recuperar os avisos.');
    const registro = criarRegistro({ caminho: process.env.DGCLAW_AGENTES || '/etc/dgclaw/agentes.json', log() {} });
    const n = recuperar({ agente: registro.obter(slug), arquivo, dataDir: process.env.DGCLAW_WEB_DATA || '/var/lib/dgclaw/web', tz: process.env.DGCLAW_WEB_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone });
    console.log(n + ' aviso(s) recuperado(s).');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { recuperar };
