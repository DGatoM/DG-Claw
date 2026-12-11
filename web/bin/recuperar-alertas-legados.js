'use strict';
// Recuperação local de avisos anteriores à identificação por instância.
// A manutenção acontece com o serviço Web parado, para não disputar sua gravação de alertas.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { criarRegistro } = require('../lib/registro');
const { criarAlertas } = require('../lib/alertas');
const { criarLeitorRollout, acharRollout } = require('../lib/rollout');
const { instanciaDe } = require('../lib/instancia');
const { idDe, kindDe } = require('../lib/media');

function recuperar({ arquivo, agente, dataDir, tz }) {
  const instancia = instanciaDe(agente);
  if (!instancia) throw new Error('A instância do agente precisa estar identificada no registro.');
  const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const fixo = '/proc/self/fd/' + fd;
    const real = fs.realpathSync(fixo);
    const st = fs.fstatSync(fd);
    const sessao = path.basename(real).match(/^rollout-.+-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i);
    const encontrado = sessao && acharRollout(agente, sessao[1]).arquivo;
    if (!encontrado || fs.realpathSync(encontrado) !== real || !st.isFile() || st.nlink !== 1) throw new Error('Use o rollout original de uma sessão na casa desta instância.');
    const midia = { registrar(slug, caminho, opcoes) {
      const abs = path.resolve(caminho);
      return { id: idDe(abs), kind: kindDe(abs), nome: opcoes.nome, path: opcoes.visto, disponivel: false, url: null, thumb: null };
    } };
    const leitor = criarLeitorRollout({ tz, midia, log() {} });
    const { eventos } = leitor.ler(fixo, agente);
    const loja = criarAlertas(path.join(dataDir, 'alertas', agente.slug + '.json'), agente.chat_id, instancia);
    return loja.recuperarLegados(eventos, sessao[1]);
  } finally { fs.closeSync(fd); }
}

if (require.main === module) {
  try {
    const [slug, arquivo] = process.argv.slice(2);
    if (!slug || !arquivo) throw new Error('Uso: node recuperar-alertas-legados.js <agente> <rollout.jsonl>');
    const estado = execFileSync('/usr/bin/systemctl', ['show', 'dgclaw-web.service', '-p', 'ActiveState', '--value'], { encoding: 'utf8' }).trim();
    if (estado !== 'inactive') throw new Error('Pare o dgclaw-web.service antes de recuperar os avisos.');
    const registro = criarRegistro({ caminho: process.env.DGCLAW_AGENTES || '/etc/dgclaw/agentes.json', log() {} });
    const n = recuperar({ agente: registro.obter(slug), arquivo, dataDir: process.env.DGCLAW_WEB_DATA || '/var/lib/dgclaw/web', tz: process.env.DGCLAW_WEB_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone });
    console.log(n + ' aviso(s) recuperado(s).');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { recuperar };
