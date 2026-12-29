'use strict';
require('./pasta-temporaria');
// Leituras do Web em pasta usada pelo agente: link e FIFO são recusados, e nenhum descritor fica aberto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { abreArquivoConfinado, abrePasta } = require('../lib/casa-fd');
const { criarMidia } = require('../lib/media');
const { criarLeitor, lerIncremental, provaAutoria } = require('../lib/thread');
const { lerSkillsDoDisco } = require('../lib/comandos');
const { criarConversa } = require('../lib/conversa');
const { lerSeguro } = require('../lib/diagnostico/arquivos');
const { criarRunner } = require('../lib/runner');
const { capturaLog } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');

const temp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${p}-`)));
const limpa = (...ds) => { for (const d of ds) fs.rmSync(d, { recursive: true, force: true }); };
/** Descritores deste processo que apontam para dentro das pastas do teste. */
const abertos = (...bases) => fs.readdirSync('/proc/self/fd').map((n) => { try { return fs.readlinkSync(`/proc/self/fd/${n}`); } catch (_) { return ''; } })
  .filter((alvo) => bases.some((b) => alvo === b || alvo.startsWith(`${b}/`))).sort();
const fifo = (p) => execFileSync('mkfifo', [p]);
const escreve = (p, texto) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, texto); return p; };
const espera = async (cond) => { for (let i = 0; i < 300 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 10)); };
const SEGREDO = 'SEGREDO-DE-FORA';
const SEM_FFMPEG = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return false; } catch (_) { return 'sem ffmpeg'; } })();

test('casa-fd: recusa link, FIFO, pasta e arquivo fora da raiz, sem deixar descritor', () => {
  const casa = temp('fd-casa'); const fora = temp('fd-fora');
  try {
    escreve(path.join(fora, 'x'), SEGREDO);
    escreve(path.join(casa, 'ok', 'x'), 'bom');
    fs.symlinkSync(path.join(fora, 'x'), path.join(casa, 'link'));
    fs.symlinkSync(fora, path.join(casa, 'meio'));
    fifo(path.join(casa, 'fifo'));
    const recusa = (rel, code) => assert.throws(() => abreArquivoConfinado(path.join(casa, rel), casa), (e) => e.code === code, `${rel} ${code}`);
    recusa('link', 'ELOOP');
    recusa('meio/x', 'ELOOP');
    recusa('../x', 'FORA_DA_RAIZ');
    recusa('fifo', 'NAO_E_ARQUIVO');
    recusa('ok', 'NAO_E_ARQUIVO');
    recusa('nada', 'ENOENT');
    assert.throws(() => abrePasta(casa, ['meio']), (e) => e.code === 'ELOOP');
    assert.throws(() => abrePasta(casa, ['fifo']), (e) => e.code === 'ENOTDIR');
    assert.throws(() => abrePasta(casa, ['..']), (e) => e.code === 'EINVAL');
    const a = abreArquivoConfinado(path.join(casa, 'ok', 'x'), casa);
    assert.equal(a.onde, path.join(casa, 'ok', 'x'));
    fs.closeSync(a.fd);
    fs.closeSync(abrePasta(casa, ['ok']));
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

test('diagnóstico: pasta que vira link depois da conferência não leva a abrir arquivo de fora', (t) => {
  const casa = temp('diag-casa'); const fora = temp('diag-fora');
  try {
    escreve(path.join(fora, 'e.json'), SEGREDO);
    escreve(path.join(casa, 'logs', 'e.json'), 'bom');
    assert.equal(lerSeguro(casa, 'logs/e.json').texto, 'bom');
    const nativo = fs.realpathSync.native; const abrir = fs.openSync; const abriu = [];
    t.mock.method(fs.realpathSync, 'native', (p) => {
      const r = nativo(p);
      if (p === path.join(casa, 'logs/e.json')) { fs.renameSync(path.join(casa, 'logs'), path.join(casa, 'antes')); fs.symlinkSync(fora, path.join(casa, 'logs')); }
      return r;
    });
    t.mock.method(fs, 'openSync', (...a) => { const fd = abrir(...a); abriu.push(fs.readlinkSync(`/proc/self/fd/${fd}`)); return fd; });
    const r = lerSeguro(casa, 'logs/e.json');
    t.mock.restoreAll();
    assert.equal(r.estado, 'invalido');
    assert.ok(!JSON.stringify(r).includes(SEGREDO) && !r.motivo.includes(fora), JSON.stringify(r));
    assert.deepEqual(abriu.filter((p) => p.startsWith(fora)), []);
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

// ── mídia ──

function respostaFalsa() {
  const res = new PassThrough();
  const partes = [];
  res.status = null; res.cab = null; res.pausa = false;
  res.writeHead = (status, cab) => { res.status = status; res.cab = cab; };
  res.corpo = () => Buffer.concat(partes).toString('utf8');
  res.le = () => res.on('data', (c) => partes.push(c));
  return res;
}

function cenarioMidia() {
  const casa = temp('midia-casa'); const fora = temp('midia-fora'); const dados = temp('midia-dados');
  const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', home_host: casa };
  const cap = capturaLog();
  const midia = criarMidia({ dataDir: dados, log: cap.log, registro: { obter: () => agente } });
  const pede = async (id, { metodo = 'GET', faixa, modo = 'arquivo', colaborador } = {}) => {
    const res = respostaFalsa(); res.le();
    const fim = new Promise((r) => res.on('finish', r));
    await midia.servir({ method: metodo, headers: faixa ? { range: faixa } : {} }, res, id, modo, false, colaborador);
    await fim;
    return res;
  };
  return { casa, fora, dados, agente, midia, pede, cap, fim: () => limpa(casa, fora, dados) };
}

test('mídia: GET, faixa, 416, HEAD e desconexão não deixam descritor aberto', async () => {
  const s = cenarioMidia();
  try {
    const arq = escreve(path.join(s.casa, 'out', 'a.txt'), 'x'.repeat(2 * 1024 * 1024));
    const vazio = escreve(path.join(s.casa, 'out', 'v.txt'), '');
    const { id } = s.midia.registrar('ana', arq);
    const idVazio = s.midia.registrar('ana', vazio).id;
    assert.equal((await s.pede(id)).corpo().length, 2 * 1024 * 1024);
    const parte = await s.pede(id, { faixa: 'bytes=0-9' });
    assert.equal(parte.status, 206); assert.equal(parte.corpo(), 'x'.repeat(10));
    assert.equal((await s.pede(id, { faixa: 'bytes=9999999-' })).status, 416);
    assert.equal((await s.pede(id, { faixa: 'linhas=1' })).status, 416);
    assert.equal((await s.pede(id, { metodo: 'HEAD' })).status, 200);
    assert.equal((await s.pede(idVazio)).status, 200);
    // quem pediu desconecta no meio
    const res = respostaFalsa();
    await s.midia.servir({ method: 'GET', headers: {} }, res, id, 'arquivo', false);
    res.destroy();
    // e quem já tinha desconectado antes da resposta
    const morto = respostaFalsa(); morto.destroy();
    await s.midia.servir({ method: 'GET', headers: {} }, morto, id, 'arquivo', false);
    await espera(() => abertos(s.casa).length === 0);
    assert.deepEqual(abertos(s.casa), []);
  } finally { s.fim(); }
});

test('mídia: pasta que vira link na hora de abrir não entrega o arquivo de fora (arquivo e visual)', async (t) => {
  const s = cenarioMidia();
  try {
    for (const nome of ['a.txt', 'vis-a.html']) {
      escreve(path.join(s.fora, nome), SEGREDO);
      escreve(path.join(s.casa, 'out', nome), 'da casa');
    }
    const ids = ['a.txt', 'vis-a.html'].map((n) => s.midia.registrar('ana', path.join(s.casa, 'out', n)).id);
    const out = path.join(s.casa, 'out');
    const abrir = fs.openSync;
    let trocas = 0;
    t.mock.method(fs, 'openSync', (caminho, ...resto) => {
      if (String(caminho).startsWith(`${out}/`) || /^\/proc\/self\/fd\/\d+\/out$/.test(caminho)) {
        trocas += 1;
        fs.renameSync(out, `${out}.antiga`); fs.symlinkSync(s.fora, out);
        try { return abrir(caminho, ...resto); } finally { fs.unlinkSync(out); fs.renameSync(`${out}.antiga`, out); }
      }
      return abrir(caminho, ...resto);
    });
    const r = await s.pede(ids[0]);
    assert.equal(r.status, 404); assert.ok(!r.corpo().includes(SEGREDO));
    const res = respostaFalsa(); res.le();
    s.midia.servirVisual({ method: 'GET', headers: {} }, res, ids[1], 'claro');
    assert.equal(res.status, 404); assert.ok(!res.corpo().includes(SEGREDO));
    assert.equal(trocas, 2);
    assert.deepEqual(abertos(s.casa), []);
  } finally { s.fim(); }
});

test('mídia: FIFO responde na hora, e o colaborador é conferido pelo arquivo que foi aberto', async (t) => {
  const s = cenarioMidia();
  try {
    fs.mkdirSync(path.join(s.casa, 'out'));
    fifo(path.join(s.casa, 'out', 'f.txt'));
    const r = await s.pede(s.midia.registrar('ana', path.join(s.casa, 'out', 'f.txt')).id);
    assert.equal(r.status, 404); assert.match(r.corpo(), /não é um arquivo/);
    escreve(path.join(s.casa, '.oculta', 'c.txt'), SEGREDO);
    escreve(path.join(s.casa, 'out', 'c.txt'), 'visível');
    const { id } = s.midia.registrar('ana', path.join(s.casa, 'out', 'c.txt'));
    const abrir = fs.openSync;
    t.mock.method(fs, 'openSync', (caminho, ...resto) => abrir(String(caminho).endsWith('/c.txt') ? path.join(s.casa, '.oculta', 'c.txt') : caminho, ...resto));
    const c = await s.pede(id, { colaborador: 'ana' });
    assert.equal(c.status, 404); assert.ok(!c.corpo().includes(SEGREDO));
    assert.deepEqual(abertos(s.casa), []);
  } finally { s.fim(); }
});

test('mídia: miniatura sai do arquivo aberto (imagem e vídeo), sem deixar descritor', { skip: SEM_FFMPEG }, async () => {
  const s = cenarioMidia();
  try {
    fs.mkdirSync(path.join(s.casa, 'out'));
    const nomes = ['a.png', 'b.jpg', 'c.webp', 'd.gif', 'e.bmp', 'f.mp4', 'g.png', 'h.m4v'];
    for (const n of nomes) {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=5', ...(/mp4|m4v/.test(n) ? ['-t', '1', ...(n === 'h.m4v' ? ['-c:v', 'mpeg4', '-f', 'm4v'] : [])] : ['-frames:v', n === 'g.png' ? '2' : '1']), ...(n === 'g.png' ? ['-f', 'apng'] : []), '-threads', '1', path.join(s.casa, 'out', n)]);
    }
    const ids = nomes.map((n) => s.midia.registrar('ana', path.join(s.casa, 'out', n)).id);
    await s.pede(ids[0], { modo: 'thumb' });
    for (const [i, id] of ids.entries()) {
      const r = await s.pede(id, { modo: 'thumb' });
      assert.equal(r.status, 200, `${nomes[i]}: ${s.cap.texto()}`);
      assert.ok(r.cab['Content-Length'] > 100);
    }
    const quebrado = s.midia.registrar('ana', escreve(path.join(s.casa, 'out', 'q.png'), 'não é imagem')).id;
    assert.equal((await s.pede(quebrado, { modo: 'thumb' })).status, 503);
    await espera(() => abertos(s.casa).length === 0);
    assert.deepEqual(abertos(s.casa), []);
  } finally { s.fim(); }
});

test('mídia: atalho da casa para uma foto de perfil do Web não é entregue', async () => {
  const s = cenarioMidia();
  try {
    const alvo = escreve(path.join(s.dados, 'avatares', 'x.tipo'), SEGREDO);
    const nome = escreve(path.join(s.casa, 'out', 'a.txt'), 'da casa');
    const { id } = s.midia.registrar('ana', nome);
    fs.unlinkSync(nome); fs.symlinkSync(alvo, nome);
    const r = await s.pede(id);
    assert.equal(r.status, 404); assert.ok(!r.corpo().includes(SEGREDO));
    assert.equal(s.midia.registrar('ana', nome).disponivel, false);
  } finally { s.fim(); }
});

test('mídia: lista de reprodução com extensão de vídeo não vira miniatura de outro arquivo', { skip: SEM_FFMPEG }, async () => {
  const s = cenarioMidia();
  try {
    const alheio = path.join(s.fora, 'x.ts');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=5', '-t', '1', '-threads', '1', alheio]);
    const lista = escreve(path.join(s.casa, 'out', 'l.mp4'), `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${alheio}\n#EXT-X-ENDLIST\n`);
    const concat = escreve(path.join(s.casa, 'out', 'c.mp4'), `ffconcat version 1.0\nfile '${alheio}'\n`);
    const alheioMp4 = path.join(s.fora, 'x.mp4');
    fs.copyFileSync(alheio, alheioMp4);
    const dash = escreve(path.join(s.casa, 'out', 'd.mp4'), '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">'
      + '<Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1000" width="640" height="480">'
      + `<BaseURL>file://${alheioMp4}</BaseURL><SegmentList><SegmentURL media="file://${alheioMp4}"/></SegmentList></Representation></AdaptationSet></Period></MPD>`);
    for (const arq of [lista, concat, dash]) {
      const r = await s.pede(s.midia.registrar('ana', arq).id, { modo: 'thumb' });
      assert.equal(r.status, 503, arq);
    }
    assert.ok(!fs.existsSync(path.join(s.dados, 'miniaturas')) || fs.readdirSync(path.join(s.dados, 'miniaturas')).length === 0);
  } finally { s.fim(); }
});

// ── conversa ──

const linha = (texto) => `${JSON.stringify({ type: 'user', timestamp: '2026-10-12T15:00:00.000Z', message: { role: 'user', content: `<dgchat from="pessoa" chat="c_ana" msg="m1" ts="2026-10-12T15:00:00.000Z">${texto}</dgchat>` } })}\n`;

test('thread: link e FIFO no lugar do registro são recusados, e o que não mudou não é reaberto', (t) => {
  const casa = temp('th-casa'); const fora = temp('th-fora');
  try {
    escreve(path.join(fora, 's.jsonl'), linha(SEGREDO));
    fifo(path.join(casa, 'fifo.jsonl'));
    fs.symlinkSync(path.join(fora, 's.jsonl'), path.join(casa, 'link.jsonl'));
    fs.symlinkSync(fora, path.join(casa, 'meio'));
    const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', chat_id: 'c_ana', home_host: casa };
    const cap = capturaLog();
    const midia = criarMidia({ dataDir: temp('th-dados'), log: cap.log, registro: { obter: () => agente } });
    const leitor = criarLeitor({ log: cap.log, tz: 'America/Sao_Paulo', canalTelegram: 'plugin:telegram', midia });
    for (const n of ['fifo.jsonl', 'link.jsonl', 'meio/s.jsonl']) {
      assert.throws(() => leitor.ler(path.join(casa, n), agente), /Não consegui abrir o registro da conversa/, n);
      assert.equal(provaAutoria(path.join(casa, n), 'tu1', 'c_ana'), null);
    }
    const arq = escreve(path.join(casa, 's.jsonl'), linha('oi'));
    assert.deepEqual(leitor.ler(arq, agente).eventos.map((e) => e.text), ['oi']);
    const abrir = t.mock.method(fs, 'openSync');
    leitor.ler(arq, agente);
    assert.equal(abrir.mock.callCount(), 0);
    assert.throws(() => lerIncremental({ estados: new Map(), caminho: arq, agente, novoEstado: () => ({ offset: 0, restoParcial: Buffer.alloc(0), eventos: [], versao: 0 }), processaLinha: () => { throw new Error('quebrou'); } }), /quebrou/);
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

test('conversa: transcripts_dir da casa que é link para fora não é lido', async () => {
  const casa = temp('cv-casa'); const fora = temp('cv-fora'); const dados = temp('cv-dados');
  const rf = criarRunnerFalso({ agenteId: 'ana1', sessionId: 'sess-ana-00001' });
  const porta = await rf.ouvir();
  try {
    escreve(path.join(fora, 'sess-ana-00001.jsonl'), linha(SEGREDO));
    const transcripts = path.join(casa, '.claude', 'projects', '-home-agente');
    fs.mkdirSync(path.dirname(transcripts), { recursive: true });
    fs.symlinkSync(fora, transcripts);
    const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor: 'claude', transcripts_dir: transcripts, home_host: casa, home_container: '/home/agente' };
    const cap = capturaLog();
    const midia = criarMidia({ dataDir: dados, log: cap.log, registro: { obter: () => agente } });
    const leitor = criarLeitor({ log: cap.log, tz: 'America/Sao_Paulo', canalTelegram: 'plugin:telegram', midia });
    const conversa = criarConversa({ config: {}, runner: criarRunner({ log: cap.log }), leitor, midia, log: cap.log });
    const r = await conversa.thread(agente);
    assert.deepEqual(r.msgs, []);
    assert.ok(r.avisos.some((a) => /cai fora de/.test(a)), JSON.stringify(r.avisos));
    // A mesma casa escrita de outro jeito no cadastro, por um atalho do dono.
    fs.symlinkSync(casa, path.join(dados, 'casa'));
    agente.home_host = path.join(dados, 'casa');
    assert.deepEqual((await conversa.thread(agente)).msgs, []);
    // E o histórico cadastrado por um atalho que cai direto na pasta de sessões.
    fs.symlinkSync(transcripts, path.join(dados, 'sessoes'));
    agente.transcripts_dir = path.join(dados, 'sessoes');
    assert.deepEqual((await conversa.thread(agente)).msgs, []);
    // Só o Admin fica fora dessa regra: outro tipo no cadastro não a dispensa.
    agente.tipo = 'trabalho';
    assert.deepEqual((await conversa.thread(agente)).msgs, []);
    agente.tipo = 'agente';
    delete agente.home_host;
    const semCasa = await conversa.thread(agente);
    assert.deepEqual(semCasa.msgs, []);
    assert.ok(semCasa.avisos.some((a) => /home_host/.test(a)), JSON.stringify(semCasa.avisos));
  } finally { await rf.fechar(); limpa(casa, fora, dados); }
});

// ── skills ──

test('skills: só lê SKILL.md de dentro da casa ou das skills do app', () => {
  const casa = temp('sk-casa'); const fora = temp('sk-fora'); const repo = temp('sk-repo');
  const cab = (n) => `---\nname: ${n}\ndescription: ${SEGREDO}\n---\n`;
  try {
    const skills = path.join(casa, '.claude', 'skills');
    fs.mkdirSync(skills, { recursive: true });
    escreve(path.join(fora, 'alheia', 'SKILL.md'), cab('alheia'));
    escreve(path.join(repo, 'skills', 'fabrica', 'SKILL.md'), cab('fabrica'));
    fs.symlinkSync(path.join(fora, 'alheia'), path.join(skills, 'pasta-fora'));
    fs.mkdirSync(path.join(skills, 'arquivo-fora'));
    fs.symlinkSync(path.join(fora, 'alheia', 'SKILL.md'), path.join(skills, 'arquivo-fora', 'SKILL.md'));
    fs.mkdirSync(path.join(skills, 'fila'));
    fifo(path.join(skills, 'fila', 'SKILL.md'));
    fs.symlinkSync('/opt/dgclaw/app/skills/fabrica', path.join(skills, 'fabrica'));
    const agente = { slug: 'ana', nome: 'Ana', home_host: casa, home_container: '/home/agente' };
    const r = lerSkillsDoDisco(agente, repo);
    if (!fs.existsSync('/opt/dgclaw/app/skills/fabrica')) assert.deepEqual(r.skills.map((s) => s.nome), ['fabrica']);
    assert.equal(r.avisos.length, 3, JSON.stringify(r.avisos));
    fs.rmSync(skills, { recursive: true });
    fs.symlinkSync(fora, skills);
    const fim = lerSkillsDoDisco(agente, repo);
    assert.deepEqual(fim.skills, []);
    assert.match(fim.avisos.join('\n'), /fora da casa/);
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora, repo); }
});

test('skills: na pasta do Admin, o atalho do dono para outra pasta continua valendo', () => {
  const casa = temp('fd-admin'); const fora = temp('fd-fora');
  try {
    escreve(path.join(fora, 'minha', 'SKILL.md'), '---\nname: minha\ndescription: Skill do dono.\n---\n');
    fs.mkdirSync(path.join(casa, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(path.join(fora, 'minha'), path.join(casa, '.claude', 'skills', 'minha'));
    const ler = (tipo) => lerSkillsDoDisco({ nome: 'Admin', tipo, home_host: casa }, casa).skills.map((s) => s.nome);
    assert.deepEqual(ler('admin'), ['minha']);
    assert.deepEqual(ler('agente'), []);
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

test('links que se cruzam na casa não prendem o painel (skills, mídia e conversa)', () => {
  const casa = temp('fd-laco');
  try {
    // Para o sistema, L é um caminho válido; resolvido só pelo texto, "D/../L" volta para L e não acaba.
    escreve(path.join(casa, 'x', 'L'), linha('oi'));
    fs.mkdirSync(path.join(casa, 'x', 'y'));
    fs.symlinkSync('x/y', path.join(casa, 'D'));
    fs.symlinkSync('D/../L', path.join(casa, 'L'));
    for (const n of ['.claude/skills/a/SKILL.md', 's/sess-1.jsonl']) {
      fs.mkdirSync(path.dirname(path.join(casa, n)), { recursive: true });
      fs.symlinkSync(path.join(casa, 'L'), path.join(casa, n));
    }
    fs.symlinkSync(path.join(casa, 'L'), path.join(casa, 'foto.png'));
    const saida = execFileSync(process.execPath, ['-e', `
      const [lib, casa] = process.argv.slice(1);
      const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', home_host: casa };
      require(lib + '/comandos').lerSkillsDoDisco(agente, casa);
      require(lib + '/media').criarMidia({ dataDir: casa + '/dados', log() {}, registro: { obter: () => agente } }).registrar('ana', casa + '/foto.png');
      require(lib + '/rollout').confinar(casa + '/s/sess-1.jsonl', casa, 'um registro');
      console.log('terminou');
    `, path.join(__dirname, '..', 'lib'), casa], { timeout: 20000, encoding: 'utf8' });
    assert.equal(saida, 'terminou\n');
  } finally { limpa(casa); }
});
