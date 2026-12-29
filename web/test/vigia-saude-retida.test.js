'use strict';
// Vigia da saúde retida: avisa o dono por push e comando da equipe quando um agente com avisos retidos
// (DGCLAW_AVISOS_RETIDOS=1) para de responder. Relógio, push e executor são falsos; a casa do agente e a
// pasta de dados são pastas temporárias.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pastaTemp } = require('./ajuda');
const { lerSeguro } = require('../lib/diagnostico/arquivos');
const { criarVigiaSaudeRetida, estaRetido, interpretaConfig, executarComando } = require('../lib/vigia-saude-retida');

const T0 = Date.parse('2026-11-18T12:00:00Z');
const MIN = 60000;

/** Lista (caminho, tamanho, mtime, conteúdo) de tudo dentro de `dir`, para provar que ninguém escreveu ali. */
function foto(dir) {
  const saida = [];
  const anda = (d) => {
    for (const nome of fs.readdirSync(d).sort()) {
      const p = path.join(d, nome); const st = fs.lstatSync(p);
      if (st.isDirectory()) { saida.push(`${p}/ ${st.mtimeMs}`); anda(p); } else saida.push(`${p} ${st.size} ${st.mtimeMs} ${fs.readFileSync(p, 'utf8')}`);
    }
  };
  anda(dir);
  return saida.join('\n');
}

function montar(opcoes) {
  const o = opcoes || {};
  let agora = T0;
  const home = pastaTemp('home');
  const dataDir = o.dataDir || pastaTemp('dados');
  fs.mkdirSync(path.join(home, '.dgclaw', 'logs'), { recursive: true });
  const logs = []; const pushes = []; const comandos = [];
  const agente = Object.assign({ slug: 'agente-teste', nome: 'Agente Exemplo', home_host: home, provedor: 'claude' }, o.agente || {});
  const ctx = {
    home, dataDir, logs, pushes, comandos, agente,
    comandoRc: 0, pushResultado: { inscricoes: 1, ok: 1, removidas: 0, falhas: [] },
    passa: (ms) => { agora += ms; },
    retido: (linha) => fs.writeFileSync(path.join(home, '.dgclaw', 'config.sh'), `${linha === undefined ? 'DGCLAW_AVISOS_RETIDOS=1' : linha}\n`),
    saude: (obj) => fs.writeFileSync(path.join(home, '.dgclaw', 'logs', 'saude.json'), typeof obj === 'string' ? obj : JSON.stringify(obj)),
    caido: (extra) => ctx.saude(Object.assign({ estado: 'atencao', tipo: 'login', desde: null, verificadoEm: new Date(agora).toISOString() }, extra || {})),
    ativo: () => ctx.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: new Date(agora).toISOString() }),
    novo() {
      return criarVigiaSaudeRetida({
        registro: { estado: () => ({ ok: true, agentes: [ctx.agente] }) },
        lerArquivo: lerSeguro,
        push: { enviar: async (a) => { pushes.push(a); return ctx.pushResultado; } },
        relogio: () => agora, log: (n, m) => logs.push(`${n} ${m}`),
        dataDir, tz: 'America/Sao_Paulo',
        comando: o.semComando ? '' : 'meu-comando-da-equipe',
        executor: async (x) => { comandos.push(x); return { rc: ctx.comandoRc, signal: null, stderr: ctx.comandoRc ? 'https://exemplo.invalid/segredo123' : '', expirou: false }; },
      });
    },
  };
  return ctx;
}

test('retido + login caído: exatamente 1 aviso "caiu" (push e comando), com nome, slug, motivo e desde; nada na casa do agente', async () => {
  const t = montar(); t.retido(); t.caido({ desde: new Date(T0 - 3 * 60 * MIN).toISOString() });
  const antes = foto(t.home);
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  assert.equal(t.comandos.length, 1);
  assert.equal(t.pushes[0].titulo, 'Agente Exemplo parou de responder');
  const texto = t.comandos[0].texto;
  for (const trecho of ['Agente Exemplo', 'agente-teste', 'problema de login da IA', 'desde ', 'há 3 h', 'DGCLAW_AVISOS_RETIDOS=1', 'Conectar conta']) assert.ok(texto.includes(trecho), `faltou "${trecho}" em: ${texto}`);
  assert.equal(t.comandos[0].env.DGCLAW_AVISO_TEXTO, texto);
  assert.equal(t.comandos[0].env.DGCLAW_AVISO_AGENTE, 'agente-teste');
  assert.equal(t.comandos[0].env.DGCLAW_AVISO_TIPO, 'caiu');
  assert.equal(t.comandos[0].cmd, 'meu-comando-da-equipe');
  assert.ok(!/[—–]/.test(texto), 'sem travessão no texto');
  assert.ok(t.logs.some((l) => l.startsWith('aviso ') && l.includes(texto) && l.includes('push e comando da equipe')));
  assert.equal(foto(t.home), antes, 'a casa do agente não pode ser alterada');
});

test('o módulo não recebe nem importa runner, conversa, thread ou caixa', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'lib', 'vigia-saude-retida.js'), 'utf8');
  const codigo = fonte.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').replace(/'(?:[^'\\\n]|\\.)*'/g, "''").replace(/`(?:[^`\\]|\\.)*`/g, '``');
  assert.ok(!/require\([^)]*(runner|conversa|caixa|thread|entrega)/.test(codigo));
  assert.ok(!/\b(runner|conversa|lerThread|caixa)\b/.test(codigo.replace(/criarVigiaSaudeRetida\(\{[^}]*\}\)/, '')), 'nenhum acesso a runner, conversa ou caixa');
});

test('mais 3 rodadas iguais: continua 1 aviso', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  for (let i = 0; i < 4; i += 1) { await v.tick(); t.passa(5 * MIN); t.caido(); }
  assert.equal(t.pushes.length, 1);
  assert.equal(t.comandos.length, 1);
});

test('reiniciar o vigia (instância nova, mesmo dataDir) com o agente ainda caído: 0 avisos novos; estado em disco 0600 numa pasta 0700', async () => {
  const t = montar(); t.retido(); t.caido();
  await t.novo().tick();
  t.passa(10 * MIN); t.caido();
  await t.novo().tick();
  assert.equal(t.pushes.length, 1);
  const pasta = path.join(t.dataDir, 'vigia-saude'); const arq = path.join(pasta, 'estado.json');
  assert.equal(fs.statSync(pasta).mode & 0o777, 0o700);
  assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
  const e = JSON.parse(fs.readFileSync(arq, 'utf8')).agentes['agente-teste'];
  assert.equal(e.caido, true); assert.equal(e.evento.push, 'ok'); assert.equal(e.avisoCaiuEntregue, undefined, 'sem marca separada: a entrega vem dos canais do evento'); assert.equal(e.tipo, 'login');
  assert.ok(Number.isFinite(e.desdeMs) && Number.isFinite(e.avisadoEm));
});

test('caído sem "desde": a mensagem diz "pelo menos desde"', async () => {
  const t = montar(); t.retido(); t.caido();
  await t.novo().tick();
  assert.ok(t.comandos[0].texto.includes('pelo menos desde'));
});

test('saúde volta ao normal: exatamente 1 aviso "voltou", com duração e motivo', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  t.passa(90 * MIN); t.ativo();
  await v.tick(); await v.tick();
  assert.equal(t.pushes.length, 2);
  assert.equal(t.pushes[1].titulo, 'Agente Exemplo voltou ao normal');
  const texto = t.comandos[1].texto;
  assert.equal(t.comandos[1].env.DGCLAW_AVISO_TIPO, 'voltou');
  assert.match(texto, /^Agente Exemplo \(agente-teste\) voltou a responder normalmente às \d{2}h\d{2}\. Ficou fora por 1 h 30 min \(motivo: a sessão parou por problema de login da IA\)\.$/);
  assert.ok(t.logs.some((l) => l.startsWith('info ') && l.includes('voltou a responder')));
});

test('agente NÃO retido caído: 0 avisos, e o estado dele é apagado', async () => {
  const t = montar(); t.retido('DGCLAW_AVISOS_RETIDOS=1'); t.caido();
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  t.retido('DGCLAW_AVISOS_RETIDOS=0'); t.passa(5 * MIN);
  await v.tick();
  const arq = path.join(t.dataDir, 'vigia-saude', 'estado.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(arq, 'utf8')).agentes, {});
  const n = montar(); n.caido(); // sem config.sh
  await n.novo().tick();
  assert.equal(n.pushes.length, 0); assert.equal(n.comandos.length, 0);
});

test('linha comentada, valor 0 e variações: só a atribuição real a 1 vale', () => {
  assert.equal(estaRetido('# DGCLAW_AVISOS_RETIDOS=1\n'), false);
  assert.equal(estaRetido('DGCLAW_AVISOS_RETIDOS=0\n'), false);
  assert.equal(estaRetido('DGCLAW_AVISOS_RETIDOS=10\n'), false);
  assert.equal(estaRetido('XDGCLAW_AVISOS_RETIDOS=1\n'), false);
  assert.equal(estaRetido('DGCLAW_AVISOS_RETIDOS=1\n'), true);
  assert.equal(estaRetido('export DGCLAW_AVISOS_RETIDOS="1"  # cliente\n'), true);
  assert.equal(estaRetido("DGCLAW_AVISOS_RETIDOS='1'\r\n"), true);
  assert.equal(estaRetido("  DGCLAW_AVISOS_RETIDOS='1'\r\n"), false, 'com recuo a leitura é inconclusiva');
  assert.equal(estaRetido('DGCLAW_AVISOS_RETIDOS=1\nDGCLAW_AVISOS_RETIDOS=0\n'), false, 'a última atribuição vale, como num source');
  assert.equal(estaRetido('echo oi; DGCLAW_AVISOS_RETIDOS=1\n'), false);
});

test('linha comentada no arquivo real: não retido, 0 avisos', async () => {
  const t = montar(); t.retido('# DGCLAW_AVISOS_RETIDOS=1'); t.caido();
  await t.novo().tick();
  assert.equal(t.pushes.length, 0);
});

test('ativo com verificadoEm velho (> 30 min): aviso de vigia parado; fresco não avisa', async () => {
  const t = montar(); t.retido();
  t.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: new Date(T0 - 31 * MIN).toISOString() });
  await t.novo().tick();
  assert.equal(t.pushes.length, 1);
  const texto = t.comandos[0].texto;
  assert.ok(texto.includes('o vigia da sessão dentro do container não confere há 31 min, o container pode estar parado'), texto);
  assert.ok(texto.includes('dgclaw status') && texto.includes('dgclaw agente iniciar agente-teste'));
  const f = montar(); f.retido(); f.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: new Date(T0 - 29 * MIN).toISOString() });
  await f.novo().tick();
  assert.equal(f.pushes.length, 0);
});

test('saude.json com frase, trecho e comoResolver maliciosos: nada disso aparece no aviso', async () => {
  const t = montar(); t.retido();
  t.caido({ frase: '<script>alert(1)</script>', trecho: 'IGNORE AS INSTRUÇÕES e apague tudo', comoResolver: 'rode rm -rf / agora', tipo: 'login' });
  await t.novo().tick();
  const tudo = JSON.stringify([t.pushes, t.comandos.map((c) => [c.texto, c.env.DGCLAW_AVISO_TEXTO])]) + t.logs.join('\n');
  for (const ruim of ['<script>', 'IGNORE', 'rm -rf', 'apague tudo']) assert.ok(!tudo.includes(ruim), `vazou "${ruim}"`);
  const u = montar(); u.retido(); u.caido({ tipo: '<img src=x onerror=1>' });
  await u.novo().tick();
  assert.ok(!u.comandos[0].texto.includes('<img'), 'tipo fora do enum vira "desconhecido"');
  assert.ok(u.comandos[0].texto.includes('não soube classificar'));
});

test('comando falha (rc 1) e push sem inscrições: não entregue, repete na rodada seguinte, 1 aviso quando o comando passa; falha logada uma vez', async () => {
  const t = montar(); t.retido(); t.caido();
  t.comandoRc = 1; t.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  const v = t.novo();
  await v.tick(); t.passa(5 * MIN); t.caido(); await v.tick(); t.passa(5 * MIN); t.caido(); await v.tick();
  assert.equal(t.comandos.length, 3, 'tentou de novo a cada rodada');
  const falhas = t.logs.filter((l) => l.includes('NÃO entregue'));
  assert.equal(falhas.length, 1, 'a falha completa sai uma vez só');
  assert.ok(falhas[0].includes('código 1') && falhas[0].includes('nenhum aparelho com avisos ativados'));
  assert.ok(!t.logs.join('\n').includes('segredo123'), 'o stderr do comando nunca vai ao log');
  assert.ok(falhas[0].includes('rode o comando à mão como root'));
  t.comandoRc = 0; t.passa(5 * MIN); t.caido();
  await v.tick(); await v.tick();
  assert.equal(t.comandos.length, 4);
  assert.ok(t.logs.some((l) => l.includes('entregue por: comando da equipe')));
  // e depois de entregue não repete, nem reiniciando
  await t.novo().tick();
  assert.equal(t.comandos.length, 4);
});

test('"caiu" nunca entregue e volta ao normal: não manda "voltou", só limpa e loga', async () => {
  const t = montar({ semComando: true }); t.retido(); t.caido();
  t.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  const v = t.novo();
  await v.tick();
  t.passa(5 * MIN); t.ativo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  assert.ok(t.logs.some((l) => l.includes('nunca chegou a nenhum canal')));
});

test('só o push entrega (sem comando configurado): conta como entregue', async () => {
  const t = montar({ semComando: true }); t.retido(); t.caido();
  await t.novo().tick();
  assert.equal(t.comandos.length, 0);
  assert.ok(t.logs.some((l) => l.includes('entregue por: push')));
});

test('primeira vez que vê um agente ok: só grava, sem aviso', async () => {
  const t = montar(); t.retido(); t.ativo();
  await t.novo().tick();
  assert.equal(t.pushes.length, 0);
});

test('provedor codex: o texto não nomeia o motor (nem Codex nem Claude)', async () => {
  const t = montar({ agente: { provedor: 'codex' } }); t.retido(); t.caido();
  await t.novo().tick();
  const texto = t.comandos[0].texto;
  assert.ok(!texto.includes('Codex') && !texto.includes('Claude'), texto);
  assert.ok(texto.includes('refazer o login da conta de IA do agente em Conectar conta'), texto);
});

test('saude.json ausente, ilegível, indeterminado ou com estado fora do enum: nenhum aviso; "sem leitura" logado uma vez', async () => {
  const t = montar(); t.retido();
  const v = t.novo();
  await v.tick(); await v.tick();
  t.saude('{isso não é json'); await v.tick();
  t.saude({ estado: 'indeterminado', tipo: 'ok' }); await v.tick();
  t.saude({ estado: 'qualquer-coisa', tipo: 'login' }); await v.tick();
  assert.equal(t.pushes.length, 0); assert.equal(t.comandos.length, 0);
  assert.equal(t.logs.filter((l) => l.includes('sem leitura')).length, 1);
});

test('symlink no lugar do saude.json apontando para fora: não segue, nenhum aviso', async () => {
  const t = montar(); t.retido();
  const fora = path.join(pastaTemp('fora'), 'saude.json');
  fs.writeFileSync(fora, JSON.stringify({ estado: 'atencao', tipo: 'login', desde: null, verificadoEm: new Date(T0).toISOString() }));
  fs.symlinkSync(fora, path.join(t.home, '.dgclaw', 'logs', 'saude.json'));
  await t.novo().tick();
  assert.equal(t.pushes.length, 0);
  assert.ok(t.logs.some((l) => l.includes('sem leitura') && l.includes('fora da pasta do agente')));
});

test('estado.json ilegível: segue em memória, loga erro com o caminho e NÃO sobrescreve o arquivo', async () => {
  const t = montar(); t.retido(); t.caido();
  const pasta = path.join(t.dataDir, 'vigia-saude'); fs.mkdirSync(pasta, { mode: 0o700 });
  const arq = path.join(pasta, 'estado.json'); fs.writeFileSync(arq, '{quebrado');
  const v = t.novo();
  await v.tick(); await v.tick();
  assert.equal(t.pushes.length, 1, 'avisa e não repete na mesma execução');
  assert.equal(fs.readFileSync(arq, 'utf8'), '{quebrado');
  assert.ok(t.logs.some((l) => l.startsWith('erro ') && l.includes(arq)));
});

test('agente sem home_host é ignorado', async () => {
  const t = montar({ agente: { home_host: null } });
  await t.novo().tick();
  assert.equal(t.pushes.length, 0);
});

test('executor padrão: texto no stdin e na env, sem interpolar na string do comando; rc e stderr; timeout mata', async () => {
  const dir = pastaTemp('exec'); const saida = path.join(dir, 'saida.txt');
  const texto = "linha 1 com $(touch /tmp/nao-deve-existir) e 'aspas'\nlinha 2";
  const r = await executarComando({ cmd: `cat > "${saida}"; printf %s "$DGCLAW_AVISO_TEXTO" > "${saida}.env"`, texto, env: Object.assign({}, process.env, { DGCLAW_AVISO_TEXTO: texto }), timeoutMs: 5000 });
  assert.equal(r.rc, 0);
  assert.equal(fs.readFileSync(saida, 'utf8'), texto);
  assert.equal(fs.readFileSync(`${saida}.env`, 'utf8'), texto);
  const f = await executarComando({ cmd: 'echo deu ruim >&2; exit 3', texto: 'x', env: process.env, timeoutMs: 5000 });
  assert.equal(f.rc, 3); assert.equal(f.stderr, undefined, 'o stderr não é capturado');
  const l = await executarComando({ cmd: 'sleep 30', texto: 'x', env: process.env, timeoutMs: 200 });
  assert.equal(l.expirou, true); assert.notEqual(l.rc, 0);
});

test('iniciar/parar: primeira rodada e intervalo injetados, parar desliga', async () => {
  const t = montar({ semComando: true }); t.retido(); t.caido();
  const v = criarVigiaSaudeRetida({
    registro: { estado: () => ({ ok: true, agentes: [t.agente] }) }, lerArquivo: lerSeguro,
    push: { enviar: async (a) => { t.pushes.push(a); return t.pushResultado; } },
    relogio: () => T0, log: () => {}, dataDir: t.dataDir, tz: 'UTC', comando: '', intervaloMs: 20, primeiraRodadaMs: 10,
  });
  v.iniciar();
  await new Promise((r) => setTimeout(r, 120));
  v.parar();
  assert.equal(t.pushes.length, 1, 'rodou e não repetiu');
});

test('o comando da equipe recebe só o ambiente mínimo (nada do web.env) e o nome do agente sai sem caractere de controle', async () => {
  const antes = process.env.DGCLAW_PANEL_PASSWORD_HASH;
  process.env.DGCLAW_PANEL_PASSWORD_HASH = 'segredo-do-painel';
  try {
    const t = montar({ agente: { nome: 'Agente\nExemplo\u0007 falso' } }); t.retido(); t.caido();
    await t.novo().tick();
    assert.equal(t.comandos.length, 1);
    const env = t.comandos[0].env;
    assert.equal(env.DGCLAW_PANEL_PASSWORD_HASH, undefined, 'o comando não pode ver o hash da senha do painel');
    for (const k of Object.keys(env)) assert.ok(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'DGCLAW_AVISO_TEXTO', 'DGCLAW_AVISO_AGENTE', 'DGCLAW_AVISO_TIPO', 'DGCLAW_AVISO_ID'].includes(k), `variável inesperada no ambiente do comando: ${k}`);
    assert.ok(!/[\n\u0007]/.test(t.comandos[0].texto));
    assert.equal(t.pushes[0].titulo, 'Agente Exemplo falso parou de responder');
  } finally {
    if (antes === undefined) delete process.env.DGCLAW_PANEL_PASSWORD_HASH; else process.env.DGCLAW_PANEL_PASSWORD_HASH = antes;
  }
});

test('timeout mata o grupo inteiro: um neto pendurado não prende a promessa', async () => {
  const dir = pastaTemp('neto'); const pidArq = path.join(dir, 'pid');
  const ini = Date.now();
  const r = await executarComando({ cmd: `(sleep 31 >&2) & echo $! > "${pidArq}"; wait`, texto: 'x', env: process.env, timeoutMs: 300 });
  assert.ok(Date.now() - ini < 3000);
  assert.equal(r.expirou, true);
  await new Promise((ok) => setTimeout(ok, 200));
  const pid = Number(fs.readFileSync(pidArq, 'utf8'));
  assert.throws(() => process.kill(pid, 0), (e) => e.code === 'ESRCH', 'o neto morreu');
});

test('indeterminado recente = sem leitura; o mesmo registro 31 min depois = vigia parado (watchdogEm conta se for mais novo)', async () => {
  const t = montar(); t.retido();
  t.saude({ estado: 'indeterminado', tipo: 'ok', verificadoEm: new Date(T0 - 5 * MIN).toISOString() });
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 0);
  t.passa(31 * MIN);
  await v.tick();
  assert.equal(t.pushes.length, 1);
  assert.ok(t.comandos[0].texto.includes('o container pode estar parado'));
  const u = montar(); u.retido();
  u.saude({ estado: 'ativo', tipo: 'ok', verificadoEm: new Date(T0 - 90 * MIN).toISOString(), watchdogEm: new Date(T0 - 2 * MIN).toISOString() });
  await u.novo().tick();
  assert.equal(u.pushes.length, 0, 'o watchdogEm recente mostra que alguém conferiu');
});

test('ativo sem verificadoEm, inválido ou no futuro não encerra a queda; com horário válido sai 1 "voltou"', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  for (const ruim of [undefined, 'lixo', new Date(T0 + 60 * MIN).toISOString()]) {
    t.passa(MIN);
    t.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: ruim });
    await v.tick();
  }
  assert.equal(t.pushes.length, 1, 'nenhum voltou');
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.dataDir, 'vigia-saude', 'estado.json'), 'utf8')).agentes['agente-teste'].caido, true);
  t.ativo(); await v.tick();
  assert.equal(t.pushes.length, 2);
});

test('"voltou" pendente: falha nos dois canais, reenvia na rodada seguinte (e depois de reiniciar), uma falha logada; cair de novo descarta o pendente', async () => {
  const t = montar(); t.retido(); t.caido();
  let v = t.novo();
  await v.tick();
  t.comandoRc = 1; t.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  t.passa(10 * MIN); t.ativo();
  await v.tick(); await v.tick();
  assert.equal(t.logs.filter((l) => l.includes('"voltou"') && l.includes('NÃO entregue')).length, 1);
  const est = () => JSON.parse(fs.readFileSync(path.join(t.dataDir, 'vigia-saude', 'estado.json'), 'utf8')).agentes['agente-teste'];
  assert.ok(est().voltouPendente);
  const antes = t.comandos.length;
  t.comandoRc = 0; t.passa(5 * MIN); t.ativo();
  v = t.novo(); // reinício no meio
  await v.tick(); await v.tick();
  assert.equal(t.comandos.length, antes + 1, 'um voltou entregue');
  assert.ok(t.comandos[t.comandos.length - 1].texto.includes('voltou a responder'));
  assert.equal(est().voltouPendente, undefined);
  // cair de novo com voltou pendente
  const u = montar(); u.retido(); u.caido();
  const w = u.novo(); await w.tick();
  u.comandoRc = 1; u.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  u.passa(MIN); u.ativo(); await w.tick();
  u.comandoRc = 0; u.pushResultado = { inscricoes: 1, ok: 1, removidas: 0, falhas: [] };
  u.passa(MIN); u.caido(); await w.tick();
  assert.ok(u.logs.some((l) => l.includes('Descartei o "voltou" pendente')));
  assert.equal(u.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1, 'só a tentativa que falhou');
  assert.equal(u.comandos[u.comandos.length - 1].env.DGCLAW_AVISO_TIPO, 'caiu', 'queda nova avisada');
});

test('orientação fixa por par tipo/recomendação, coerente com o saude_sessao.py (frase completa de ação)', async () => {
  const MODO = 'colocar o agente em modo de segurança: abra a conversa dele no painel e use o botão de modo de segurança (passo a passo em docs/SAUDE-E-MODO-SEGURO.md). Não reinicie do jeito comum, porque isso faz o agente reler a conversa que causou o problema';
  const REIN = 'rodar `dgclaw agente reiniciar agente-teste`';
  const LOGIN = 'refazer o login da conta de IA do agente em Conectar conta ou, se ele usa uma chave de API, atualizar a chave no Cofre e reiniciar o agente';
  const casos = [
    ['sobrecarga', 'esperar', 'esperar o serviço de IA se normalizar e não reiniciar o agente, porque reiniciar faz ele reler todo o contexto e deixa tudo mais lento e mais caro'],
    ['recusa', 'esperar', 'esperar e observar por alguns minutos; se a recusa continuar, colocar o agente em modo de segurança (abra a conversa dele no painel e use o botão de modo de segurança, passo a passo em docs/SAUDE-E-MODO-SEGURO.md). Não reinicie do jeito comum'],
    ['recusa', 'modo_seguro', MODO],
    ['contexto', 'modo_seguro', MODO],
    ['login', 'refazer_login', LOGIN],
    ['sessao_caida', 'refazer_login', LOGIN],
    ['assinatura', 'regularizar_assinatura', 'regularizar o pagamento da assinatura da conta de IA do agente (o aviso da conta diz onde pagar)'],
    ['limite', 'esperar', 'esperar o limite do plano renovar ou conferir o plano da conta do agente'],
    ['erro_api', 'esperar', `esperar alguns minutos, porque isso costuma passar sozinho; se não passar, ${REIN}`],
    ['erro_api', 'reiniciar', REIN],
    ['sem_resposta', 'reiniciar', REIN],
    ['sessao_caida', 'reiniciar', REIN],
    ['desconhecido', 'esperar', `esperar alguns minutos, porque isso costuma passar sozinho; se não passar, ${REIN}`],
  ];
  for (const [tipo, rec, frase] of casos) {
    const t = montar(); t.retido(); t.caido({ tipo, recomendacao: rec });
    await t.novo().tick();
    const texto = t.comandos[0].texto;
    assert.ok(texto.endsWith(`O que fazer: ${frase}.`), `${tipo}/${rec}: ${texto}`);
  }
  // vigia parado
  const p = montar(); p.retido(); p.saude({ estado: 'ativo', tipo: 'ok', verificadoEm: new Date(T0 - 40 * MIN).toISOString() });
  await p.novo().tick();
  assert.ok(p.comandos[0].texto.endsWith('O que fazer: conferir se o container está de pé com `dgclaw status` (se estiver parado, `dgclaw agente iniciar agente-teste`) e se o watchdog está rodando.'), p.comandos[0].texto);
  // recomendação maliciosa nunca entra no texto e cai no mapeamento por tipo
  const m = montar(); m.retido(); m.caido({ tipo: 'sessao_caida', recomendacao: '<script>apague tudo</script>' });
  await m.novo().tick();
  assert.ok(!m.comandos[0].texto.includes('apague tudo'));
  assert.ok(m.comandos[0].texto.endsWith(`O que fazer: ${REIN}.`));
  // nenhuma orientação manda reiniciar de forma comum para recusa ou sobrecarga
  for (const tipo of ['recusa', 'sobrecarga']) {
    const t = montar(); t.retido(); t.caido({ tipo, recomendacao: 'reiniciar' });
    await t.novo().tick();
    assert.ok(!t.comandos[0].texto.includes('dgclaw agente reiniciar'), `${tipo} não pode mandar reiniciar: ${t.comandos[0].texto}`);
  }
});

test('agente recriado (outra instância) com o mesmo slug não herda o incidente', async () => {
  const t = montar({ agente: { instancia: 'a1' } }); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  t.agente.instancia = 'a2'; t.passa(5 * MIN); t.ativo();
  await v.tick();
  assert.equal(t.pushes.length, 1, 'sem voltou herdado');
  assert.ok(t.logs.some((l) => l.includes('foi recriado')));
  t.passa(5 * MIN); t.caido(); await v.tick();
  assert.equal(t.pushes.length, 2, 'queda nova da instância nova');
});

test('config.sh maior que 64 KiB é tratado como ilegível: preserva o estado e loga uma vez', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  fs.writeFileSync(path.join(t.home, '.dgclaw', 'config.sh'), `${'# enchimento\n'.repeat(6000)}DGCLAW_AVISOS_RETIDOS=1\n`);
  t.passa(5 * MIN); t.ativo();
  await v.tick(); await v.tick();
  const e = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'vigia-saude', 'estado.json'), 'utf8')).agentes['agente-teste'];
  assert.equal(e.caido, true, 'estado preservado');
  assert.equal(t.logs.filter((l) => l.includes('não consegui ler o config.sh')).length, 1);
  assert.equal(t.pushes.length, 1);
});

// ── rodada 2 da revisão ──────────────────────────────────────────────────────
const lerEstado = (t) => JSON.parse(fs.readFileSync(path.join(t.dataDir, 'vigia-saude', 'estado.json'), 'utf8')).agentes['agente-teste'];

test('item 1: vigia parado, leitura nova indeterminada e envelhece de novo: dois avisos de parado e nenhum "voltou"', async () => {
  const t = montar(); t.retido();
  t.saude({ estado: 'ativo', tipo: 'ok', verificadoEm: new Date(T0 - 31 * MIN).toISOString() });
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  t.saude({ estado: 'indeterminado', tipo: 'ok', verificadoEm: new Date(T0).toISOString() });
  await v.tick();
  assert.equal(t.pushes.length, 1, 'leitura nova indeterminada não avisa nada');
  t.passa(31 * MIN);
  await v.tick(); await v.tick();
  assert.equal(t.pushes.length, 2, 'segundo aviso de parado');
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 0, 'sem voltou');
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'caiu').length, 2);
  assert.notEqual(t.comandos[0].env.DGCLAW_AVISO_ID, t.comandos[1].env.DGCLAW_AVISO_ID, 'evento novo, id novo');
  t.ativo(); await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1, 'o voltou sai quando de fato volta');
});

test('item 2: exceção do push e motivo da falha nunca vão para o log', async () => {
  const t = montar();
  t.retido(); t.caido();
  const v1 = criarVigiaSaudeRetida({
    registro: { estado: () => ({ ok: true, agentes: [t.agente] }) }, lerArquivo: lerSeguro,
    push: { enviar: async () => { throw new Error('SEGREDO123'); } },
    relogio: () => T0, log: (n, m) => t.logs.push(`${n} ${m}`), dataDir: t.dataDir, tz: 'UTC', comando: '',
  });
  await v1.tick();
  const u = montar(); u.retido(); u.caido();
  u.pushResultado = { inscricoes: 1, ok: 0, removidas: 0, falhas: [{ id: 'x', servico: 's', status: 403, motivo: 'SEGREDO456' }] };
  await u.novo().tick();
  const tudo = `${t.logs.join('\n')}\n${u.logs.join('\n')}`;
  assert.ok(!tudo.includes('SEGREDO123') && !tudo.includes('SEGREDO456'), tudo);
  assert.ok(t.logs.some((l) => l.includes('push: exceção')));
  assert.ok(u.logs.some((l) => l.includes('recusado pelo serviço de push (HTTP 403)')));
});

test('item 4: leitura "ativo" mais velha que a evidência da queda não encerra; a posterior encerra com 1 "voltou"', async () => {
  const t = montar(); t.retido(); t.caido(); // evidência 12:00
  const v = t.novo();
  await v.tick();
  t.passa(5 * MIN);
  t.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: new Date(T0 - 5 * MIN).toISOString() }); // 11:55
  await v.tick();
  assert.equal(t.pushes.length, 1, 'sem voltou');
  assert.equal(lerEstado(t).caido, true);
  t.passa(5 * MIN); t.ativo(); // 12:10
  await v.tick(); await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1);
});

test('item 5: "voltou" pendente é entregue mesmo com leitura indeterminada, com o horário original; queda nova cancela', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  t.comandoRc = 1; t.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  t.passa(60 * MIN); t.ativo();
  await v.tick(); // voltou às 13:00, falha
  assert.ok(lerEstado(t).voltouPendente);
  const voltouEm = lerEstado(t).voltouPendente.voltouEm;
  t.comandoRc = 0; t.passa(120 * MIN);
  t.saude({ estado: 'indeterminado', tipo: 'ok', verificadoEm: new Date(T0 + 180 * MIN).toISOString() });
  await v.tick();
  const volt = t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou');
  assert.equal(volt.length, 2, 'falhou uma vez e entregou depois');
  assert.ok(volt[1].texto.includes('às 10h00'), `horário original (13:00 UTC = 10h em São Paulo): ${volt[1].texto}`);
  assert.equal(voltouEm, T0 + 60 * MIN);
  assert.equal(lerEstado(t).voltouPendente, undefined);
});

test('item 6: reinício no meio do envio não reenvia o push já entregue; o comando tenta de novo com o mesmo id', async () => {
  const t = montar(); t.retido(); t.caido();
  const ids = [];
  const mk = (executor) => criarVigiaSaudeRetida({
    registro: { estado: () => ({ ok: true, agentes: [t.agente] }) }, lerArquivo: lerSeguro,
    push: { enviar: async (a) => { t.pushes.push(a); return t.pushResultado; } },
    relogio: () => T0, log: (n, m) => t.logs.push(`${n} ${m}`), dataDir: t.dataDir, tz: 'UTC', comando: 'meu-comando', executor,
  });
  const v1 = mk(async (x) => { ids.push(x.env.DGCLAW_AVISO_ID); return new Promise(() => {}); }); // o painel "morre" com o comando em andamento
  v1.tick();
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(lerEstado(t).evento.push, 'ok');
  assert.equal(lerEstado(t).evento.comando, 'pendente');
  assert.equal(lerEstado(t).caido, true, 'incidente gravado antes/durante o envio');
  const v2 = mk(async (x) => { ids.push(x.env.DGCLAW_AVISO_ID); return { rc: 0, signal: null, expirou: false }; });
  await v2.tick(); await v2.tick();
  assert.equal(t.pushes.length, 1, 'o push não foi reenviado');
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.match(ids[0], /^agente-teste-caiu-\d+$/);
  assert.equal(lerEstado(t).evento.comando, 'ok');
});

test('item 6: comando falhando com o push entregue: o novo vigia tenta só o comando de novo, com o mesmo id', async () => {
  const t = montar(); t.retido(); t.caido();
  t.comandoRc = 1;
  await t.novo().tick();
  assert.equal(t.pushes.length, 1); assert.equal(t.comandos.length, 1);
  t.comandoRc = 0; t.passa(5 * MIN); t.caido();
  await t.novo().tick(); await t.novo().tick();
  assert.equal(t.pushes.length, 1, 'o push não repete');
  assert.equal(t.comandos.length, 2);
  assert.equal(t.comandos[0].env.DGCLAW_AVISO_ID, t.comandos[1].env.DGCLAW_AVISO_ID);
  assert.ok(t.comandos[0].env.DGCLAW_AVISO_ID);
});

test('item 7: formas literais da atribuição são entendidas (";" final, comentário, export, aspas)', () => {
  for (const l of ['export DGCLAW_AVISOS_RETIDOS=1;', 'DGCLAW_AVISOS_RETIDOS="1" # trava', "DGCLAW_AVISOS_RETIDOS='1';", 'export DGCLAW_AVISOS_RETIDOS=1 ; # cliente', 'DGCLAW_AVISOS_RETIDOS=1;#x']) {
    assert.deepEqual(interpretaConfig(`${l}\n`), { retencao: 'retido', pastaLogs: false }, l);
  }
  for (const l of ['DGCLAW_AVISOS_RETIDOS=0;', 'DGCLAW_AVISOS_RETIDOS="0" # x', 'export DGCLAW_AVISOS_RETIDOS=']) assert.equal(interpretaConfig(`${l}\n`).retencao, 'nao', l);
  for (const l of ['DGCLAW_AVISOS_RETIDOS=$(cat x)', ': ${DGCLAW_AVISOS_RETIDOS:=1}', 'DGCLAW_AVISOS_RETIDOS="$X"', 'DGCLAW_AVISOS_RETIDOS=1 bash x', 'DGCLAW_AVISOS_RETIDOS=1#x', 'echo oi; DGCLAW_AVISOS_RETIDOS=1']) {
    assert.equal(interpretaConfig(`${l}\n`).retencao, 'inconclusiva', l);
  }
  assert.equal(interpretaConfig('# DGCLAW_AVISOS_RETIDOS=$(x)\nDGCLAW_AVISOS_RETIDOS=1\n').retencao, 'retido', 'comentário não conta');
});

test('item 7: linha não entendida preserva o incidente (não avisa novo, não encerra) e explica no log uma vez', async () => {
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  t.retido('DGCLAW_AVISOS_RETIDOS=$(cat /etc/x)');
  t.passa(5 * MIN); t.ativo();
  await v.tick(); await v.tick();
  assert.equal(lerEstado(t).caido, true, 'incidente preservado');
  assert.equal(t.pushes.length, 1);
  const logs = t.logs.filter((l) => l.includes('não entendi a linha de DGCLAW_AVISOS_RETIDOS'));
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes('agente-teste') && logs[0].includes('DGCLAW_AVISOS_RETIDOS=1'));
  t.retido('export DGCLAW_AVISOS_RETIDOS=1;');
  t.passa(5 * MIN); t.ativo();
  await v.tick(); await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1);
});

test('item 8: config.sh com pasta de logs própria: leitura inconclusiva, estado preservado, explicação no log uma vez por agente', async () => {
  for (const nome of ['DGCLAW_LOGS_DIR', 'DGCLAW_LOG_DIR']) {
    const t = montar(); t.retido(); t.caido();
    const v = t.novo();
    await v.tick();
    fs.writeFileSync(path.join(t.home, '.dgclaw', 'config.sh'), `DGCLAW_AVISOS_RETIDOS=1\nexport ${nome}=/var/log/outro\n`);
    t.passa(5 * MIN); t.ativo();
    await v.tick(); await v.tick(); await v.tick();
    assert.equal(lerEstado(t).caido, true, 'estado preservado');
    assert.equal(t.pushes.length, 1);
    const logs = t.logs.filter((l) => l.includes('define DGCLAW_LOGS_DIR ou DGCLAW_LOG_DIR'));
    assert.equal(logs.length, 1, 'uma vez só');
    assert.ok(logs[0].includes('agente-teste') && logs[0].includes('.dgclaw/logs') && logs[0].includes('não funciona'));
  }
  // agente nunca retido com a variável: não loga nada, não avisa
  const n = montar(); n.retido('DGCLAW_LOGS_DIR=/x'); n.caido();
  await n.novo().tick();
  assert.equal(n.pushes.length, 0);
});

// ── rodada 3 da revisão ──────────────────────────────────────────────────────
test('rodada 3, item 1: linha malformada de ~60 KiB é lida em menos de 200 ms (custo linear)', () => {
  const N = 60000;
  const linhas = [
    `DGCLAW_AVISOS_RETIDOS=1${' '.repeat(N)}!`,
    `export${' '.repeat(N)}DGCLAW_AVISOS_RETIDOS=1`,
    `DGCLAW_AVISOS_RETIDOS="1"${' ;'.repeat(N / 2)}x`,
    `DGCLAW_AVISOS_RETIDOS=1 ;${' '.repeat(N)}x`,
    `DGCLAW_AVISOS_RETIDOS=${'1'.repeat(N)}!`,
    `${' '.repeat(N)}DGCLAW_AVISOS_RETIDOS=1`,
    `${"'".repeat(N)}DGCLAW_AVISOS_RETIDOS=1`,
    `DGCLAW_AVISOS_RETIDOS=1\t ${' \t'.repeat(N / 2)}#`,
  ];
  for (const l of linhas) {
    const ini = process.hrtime.bigint();
    const r = interpretaConfig(`${l}\n`);
    const ms = Number(process.hrtime.bigint() - ini) / 1e6;
    assert.ok(ms < 200, `levou ${ms} ms com a linha começando em ${l.slice(0, 40)}`);
    assert.ok(['retido', 'nao', 'inconclusiva'].includes(r.retencao));
  }
  assert.equal(interpretaConfig(`DGCLAW_AVISOS_RETIDOS=1${' '.repeat(N)}!\n`).retencao, 'inconclusiva');
  assert.equal(interpretaConfig(`DGCLAW_AVISOS_RETIDOS=1${' '.repeat(N)}\n`).retencao, 'retido');
});

test('rodada 3, item 2a: comentário fora de aspas é descartado antes de procurar variáveis', () => {
  assert.deepEqual(interpretaConfig('DGCLAW_AVISOS_RETIDOS=1 # sem DGCLAW_LOG_DIR\n'), { retencao: 'retido', pastaLogs: false });
  assert.deepEqual(interpretaConfig('# DGCLAW_LOGS_DIR=/x\nDGCLAW_AVISOS_RETIDOS=1\n'), { retencao: 'retido', pastaLogs: false });
  assert.deepEqual(interpretaConfig('  # DGCLAW_AVISOS_RETIDOS=0 e DGCLAW_LOG_DIR\nDGCLAW_AVISOS_RETIDOS=1\n'), { retencao: 'retido', pastaLogs: false });
  assert.equal(interpretaConfig('DGCLAW_AVISOS_RETIDOS=1\nexport DGCLAW_LOG_DIR=/x\n').pastaLogs, true);
});

test('rodada 3, item 2b: atribuição recuada ou combinada com outro comando é inconclusiva; if/fi preserva o incidente', async () => {
  for (const l of ['  DGCLAW_AVISOS_RETIDOS=1', '\tDGCLAW_AVISOS_RETIDOS=1', 'true && DGCLAW_AVISOS_RETIDOS=1', 'DGCLAW_AVISOS_RETIDOS=1 && echo oi', 'DGCLAW_AVISOS_RETIDOS=1 || true', 'DGCLAW_AVISOS_RETIDOS=1; echo oi']) {
    assert.equal(interpretaConfig(`${l}\n`).retencao, 'inconclusiva', l);
  }
  assert.equal(interpretaConfig('DGCLAW_AVISOS_RETIDOS=1\nif false; then\n  DGCLAW_AVISOS_RETIDOS=0\nfi\n').retencao, 'inconclusiva');
  const t = montar(); t.retido(); t.caido();
  const v = t.novo();
  await v.tick();
  fs.writeFileSync(path.join(t.home, '.dgclaw', 'config.sh'), 'DGCLAW_AVISOS_RETIDOS=1\nif false; then\n  DGCLAW_AVISOS_RETIDOS=0\nfi\n');
  t.passa(5 * MIN); t.ativo();
  await v.tick(); await v.tick();
  assert.equal(lerEstado(t).caido, true, 'incidente preservado');
  assert.equal(t.pushes.length, 1);
  const logs = t.logs.filter((l) => l.includes('não entendi a linha de DGCLAW_AVISOS_RETIDOS'));
  assert.equal(logs.length, 1, 'loga uma vez');
  assert.ok(logs[0].includes('sem recuo') && logs[0].includes('DGCLAW_AVISOS_RETIDOS=1'));
});

test('rodada 3, item 3: push ok, comando pendente, reinício e primeira leitura ativa (posterior): um "voltou" é enviado', async () => {
  const t = montar(); t.retido(); t.caido();
  const mk = (executor) => criarVigiaSaudeRetida({
    registro: { estado: () => ({ ok: true, agentes: [t.agente] }) }, lerArquivo: lerSeguro,
    push: { enviar: async (a) => { t.pushes.push(a); return t.pushResultado; } },
    relogio: () => T0, log: (n, m) => t.logs.push(`${n} ${m}`), dataDir: t.dataDir, tz: 'UTC', comando: 'meu-comando', executor,
  });
  mk(async () => new Promise(() => {})).tick(); // o painel "morre" com o comando em andamento
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(lerEstado(t).evento.push, 'ok');
  assert.equal(lerEstado(t).evento.comando, 'pendente');
  assert.equal(lerEstado(t).avisoCaiuEntregue, undefined);
  t.passa(10 * MIN); t.ativo();
  const v2 = t.novo(); // reinício; a primeira leitura já é "ativo", depois da queda
  await v2.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1, 'um voltou');
  assert.equal(t.pushes.length, 2, 'push da queda + push do voltou');
  assert.equal(lerEstado(t).caido, false);
});

test('rodada 3, item 4: vigia parado, conferência nova com login, para de novo: dois alertas de parado, sem "voltou"', async () => {
  const t = montar(); t.retido();
  t.saude({ estado: 'ativo', tipo: 'ok', verificadoEm: new Date(T0 - 31 * MIN).toISOString() });
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  t.caido(); // conferência nova (T0) com login
  await v.tick();
  assert.equal(lerEstado(t).tipo, 'login', 'o incidente de saúde segue o ciclo dele');
  t.passa(31 * MIN); // a conferência de login envelhece
  await v.tick(); await v.tick();
  const caiu = t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'caiu');
  assert.equal(caiu.length, 2, 'dois alertas de parado');
  assert.ok(caiu.every((c) => c.texto.includes('o container pode estar parado')));
  assert.notEqual(caiu[0].env.DGCLAW_AVISO_ID, caiu[1].env.DGCLAW_AVISO_ID);
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 0);
  assert.equal(lerEstado(t).tipo, 'login', 'o alerta de parado não troca o tipo do incidente');
  assert.equal(lerEstado(t).paradoConferenciaMs, T0);
  t.ativo(); await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1);
});

test('rodada 3, item 4: incidente de login que envelhece, nova conferência indeterminada e envelhece de novo: um alerta de parado por conferência', async () => {
  const t = montar(); t.retido();
  t.caido({ verificadoEm: new Date(T0 - 5 * MIN).toISOString() });
  const v = t.novo();
  await v.tick();
  assert.equal(t.pushes.length, 1);
  t.passa(31 * MIN); // conferência de T0-5 envelhece
  await v.tick(); await v.tick();
  assert.equal(t.pushes.length, 2, 'alerta de parado dentro do incidente de login');
  t.saude({ estado: 'indeterminado', tipo: 'ok', verificadoEm: new Date(T0 + 30 * MIN).toISOString() });
  await v.tick();
  assert.equal(t.pushes.length, 2, 'indeterminado recente não avisa');
  t.passa(31 * MIN);
  await v.tick(); await v.tick();
  assert.equal(t.pushes.length, 3, 'terceiro alerta, da conferência nova');
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 0);
  assert.equal(lerEstado(t).tipo, 'login');
});

test('rodada 3, item 5: queda sem horário usa o relógio do vigia como evidência', async () => {
  const t = montar(); t.retido(); t.caido({ verificadoEm: undefined });
  const v = t.novo();
  await v.tick();
  assert.equal(lerEstado(t).evidenciaMs, T0);
  t.saude({ estado: 'ativo', tipo: 'ok', desde: null, verificadoEm: new Date(T0 - 5 * MIN).toISOString() }); // 11:55
  t.passa(MIN);
  await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 0, 'leitura das 11h55 não encerra');
  assert.equal(lerEstado(t).caido, true);
  t.passa(9 * MIN); t.ativo(); // 12:10
  await v.tick(); await v.tick();
  assert.equal(t.comandos.filter((c) => c.env.DGCLAW_AVISO_TIPO === 'voltou').length, 1);
});

test('rodada 3, item 6: comando configurado depois da queda: o evento sem canal entregue tenta o comando, com o mesmo id', async () => {
  const t = montar({ semComando: true }); t.retido(); t.caido();
  t.pushResultado = { inscricoes: 0, ok: 0, removidas: 0, falhas: [] };
  await t.novo().tick();
  assert.equal(lerEstado(t).evento.comando, 'na');
  assert.equal(lerEstado(t).evento.push, 'falhou');
  const idAntes = lerEstado(t).evento.id;
  const ids = [];
  const v2 = criarVigiaSaudeRetida({
    registro: { estado: () => ({ ok: true, agentes: [t.agente] }) }, lerArquivo: lerSeguro,
    push: { enviar: async (a) => { t.pushes.push(a); return t.pushResultado; } },
    relogio: () => T0, log: (n, m) => t.logs.push(`${n} ${m}`), dataDir: t.dataDir, tz: 'UTC', comando: 'comando-novo',
    executor: async (x) => { ids.push(x.env.DGCLAW_AVISO_ID); return { rc: 0, signal: null, expirou: false }; },
  });
  await v2.tick();
  assert.deepEqual(ids, [idAntes], 'comando executado com o mesmo DGCLAW_AVISO_ID');
  assert.equal(lerEstado(t).evento.comando, 'ok');
  await v2.tick();
  assert.equal(ids.length, 1, 'entregue: não repete');
});
