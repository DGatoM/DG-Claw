'use strict';
// Gravação à prova de queda: o servidor guarda os pedaços do microfone e recupera o áudio se a tela cair.
// Referência: web/lib/gravacoes.js e web/docs/GRAVACAO.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cliente } = require('./ajuda');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');
const { validaGid, mimeAceito, MARCA_AUDIO, AVISO_RECUPERADO } = require('../lib/gravacoes');
const PURO = require('../public/conversa-puro');

const MIN = 60 * 1000;
const GID = 'tela-1700000000000-abcd1234';
const OUTRO = 'tela-1700000000001-ffff0000';

/** Voz de mentira: guarda o que recebeu e devolve o texto combinado (ou o erro combinado). */
function vozFalsa() {
  const v = {
    microfone: true, semChaveMic: 'sem chave', semChaveFala: 'sem chave', chamadas: [], resposta: { texto: 'olá, isto foi dito' },
    vozDoAgente: () => false,
    async transcrever(dados, nome, mime) { v.chamadas.push({ dados: Buffer.from(dados), nome, mime }); return typeof v.resposta === 'function' ? v.resposta() : v.resposta; },
    async falar() { return { erro: 'sem voz', status: 503 }; }, async cota() { return { erro: 'sem voz', status: 503 }; },
  };
  return v;
}

async function monta(extra) {
  const voz = vozFalsa();
  const s = await cenario(Object.assign({}, extra, { opcoesServidor: Object.assign({ voz }, (extra && extra.opcoesServidor) || {}) }));
  s.voz = voz;
  s.gr = s.t.web.gravacoes;
  s.dir = (gid) => path.join(s.t.dados, 'gravacoes', gid);
  return s;
}

const lote = (c, gid, de, ate, bytes, agente, mime) => c.pedir('POST', `/api/v1/gravacoes/${gid}/pedacos?de=${de}&ate=${ate}&agent_id=${agente || 'ana'}`, { corpo: Buffer.isBuffer(bytes) ? bytes : Buffer.alloc(bytes || 2048, 7), headers: { 'Content-Type': mime || 'audio/webm;codecs=opus' } });
const nomeDoAgenteNaEntrada = (s) => s.rAna.rec.inputs.map((i) => i.text);

test('gid: só letras, números, "-" e "_" de 8 a 64; o tipo de áudio ignora o codec', () => {
  assert.equal(validaGid(GID), true);
  for (const ruim of ['curto', '..%2F..%2Fetc', '../../etc/passwd', 'a'.repeat(65), 'tela 1700000000000', 'tela.1700000000000', '', null, undefined, 12345678]) assert.equal(validaGid(ruim), false, String(ruim));
  assert.equal(mimeAceito('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(mimeAceito('audio/mp4'), 'audio/mp4');
  assert.equal(mimeAceito('text/html'), null);
  assert.equal(mimeAceito('audio/constructor'), null);
  assert.equal(mimeAceito(undefined), null);
});

test('a marca do áudio transcrito é a mesma que a tela usa', () => {
  assert.equal(MARCA_AUDIO, PURO.MARCA_AUDIO);
});

test('lote contíguo é aceito, repetido é ignorado, buraco e sobreposição dão 409 com o "ate" do servidor', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    let r = await lote(d, GID, 0, 4, 3000);
    assert.equal(r.status, 200, r.texto); assert.equal(r.json.ate, 4);
    r = await lote(d, GID, 5, 9, 3000);
    assert.equal(r.status, 200); assert.equal(r.json.ate, 9);
    // o mesmo lote de novo: ignorado, nada é gravado em dobro
    r = await lote(d, GID, 5, 9, 3000);
    assert.equal(r.status, 200); assert.equal(r.json.repetido, true); assert.equal(r.json.ate, 9);
    // um lote velho que já está inteiro no servidor também é ignorado
    r = await lote(d, GID, 0, 4, 3000);
    assert.equal(r.status, 200); assert.equal(r.json.repetido, true);
    // buraco: o lote começa depois do que o servidor tem
    r = await lote(d, GID, 12, 14, 1500);
    assert.equal(r.status, 409); assert.equal(r.json.ate, 9); assert.match(r.json.erro, /a partir do 10/);
    // sobreposição parcial
    r = await lote(d, GID, 8, 12, 1500);
    assert.equal(r.status, 409); assert.equal(r.json.ate, 9);
    // o arquivo tem exatamente os 2 lotes que entraram
    const meta = JSON.parse(fs.readFileSync(path.join(s.dir(GID), 'meta.json'), 'utf8'));
    assert.equal(meta.bytes, 6000); assert.equal(meta.ate, 9); assert.equal(meta.estado, 'gravando'); assert.equal(meta.agente, 'ana'); assert.equal(meta.titular, 'dono');
    assert.equal(fs.statSync(path.join(s.dir(GID), meta.arquivo)).size, 6000);
    // o primeiro lote precisa começar em 0, senão o servidor pede tudo de novo
    r = await lote(d, OUTRO, 3, 5, 1500);
    assert.equal(r.status, 409); assert.equal(r.json.ate, -1);
    assert.equal(fs.existsSync(s.dir(OUTRO)), false);
  } finally { await s.fechar(); }
});

test('disco: pasta 0700, arquivos 0600, dentro de <dados>/gravacoes', async () => {
  const s = await monta();
  try {
    assert.equal((await lote(s.dono, GID, 0, 2, 2048)).status, 200);
    const modo = (p) => fs.statSync(p).mode & 0o777;
    assert.equal(modo(path.join(s.t.dados, 'gravacoes')), 0o700);
    assert.equal(modo(s.dir(GID)), 0o700);
    for (const f of fs.readdirSync(s.dir(GID))) assert.equal(modo(path.join(s.dir(GID), f)), 0o600, f);
  } finally { await s.fechar(); }
});

test('entrada inválida: gid, índices, tipo, agente e corpo vazio dão 4xx com o motivo e nada vai ao disco', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    for (const g of ['curto', '..%2F..%2Fetc', '%2e%2e', 'a%00bcdefgh']) {
      const r = await lote(d, g, 0, 1, 2048);
      assert.ok([400, 404].includes(r.status), `${g}: ${r.status}`);
    }
    assert.equal((await d.pedir('POST', '/api/v1/gravacoes/curto/pedacos?de=0&ate=1&agent_id=ana', { corpo: Buffer.alloc(2048), headers: { 'Content-Type': 'audio/webm' } })).status, 400);
    assert.equal((await lote(d, GID, -1, 1, 2048)).status, 400);
    assert.equal((await lote(d, GID, 3, 1, 2048)).status, 400);
    assert.equal((await d.pedir('POST', `/api/v1/gravacoes/${GID}/pedacos?de=x&ate=1&agent_id=ana`, { corpo: Buffer.alloc(10), headers: { 'Content-Type': 'audio/webm' } })).status, 400);
    const tipo = await lote(d, GID, 0, 1, 2048, 'ana', 'text/html');
    assert.equal(tipo.status, 415); assert.match(tipo.json.erro, /áudio/);
    const sem = await lote(d, GID, 0, 1, 2048, 'nao-existe');
    assert.equal(sem.status, 400); assert.match(sem.json.erro, /agent_id/);
    const vazio = await d.pedir('POST', `/api/v1/gravacoes/${GID}/pedacos?de=0&ate=1&agent_id=ana`, { headers: { 'Content-Type': 'audio/webm' } });
    assert.equal(vazio.status, 400);
    assert.deepEqual(fs.existsSync(path.join(s.t.dados, 'gravacoes')) ? fs.readdirSync(path.join(s.t.dados, 'gravacoes')) : [], []);
    assert.equal((await d.get('/api/v1/gravacoes/curto')).status, 400);
    assert.equal((await d.get('/api/v1/gravacoes/..%2F..%2Fetc%2Fpasswd')).status, 400);
  } finally { await s.fechar(); }
});

test('tetos: bytes por lote, bytes por gravação (o que já entrou continua) e gravações abertas por titular', async () => {
  const s = await monta({ opcoesServidor: { gravacoesMaxBytes: 5000, gravacoesMaxLoteBytes: 3000, gravacoesMaxAbertas: 2 } });
  try {
    const d = s.dono;
    const grande = await lote(d, GID, 0, 4, 3001);
    assert.equal(grande.status, 413); assert.match(grande.json.erro, /por lote/);
    assert.equal(fs.existsSync(s.dir(GID)), false, 'lote grande demais não cria a gravação');
    assert.equal((await lote(d, GID, 0, 4, 3000)).status, 200);
    const estoura = await lote(d, GID, 5, 9, 2500);
    assert.equal(estoura.status, 413); assert.equal(estoura.json.ate, 4); assert.match(estoura.json.erro, /continua recuperável/);
    assert.match(s.t.log.texto(), /Gravação tela-1700000000000-abcd1234: passou de 5000 bytes/);
    assert.equal((await lote(d, GID, 5, 9, 1500)).status, 200, 'o que cabe ainda entra');
    assert.equal((await lote(d, OUTRO, 0, 1, 2048)).status, 200);
    const terceira = await lote(d, 'tela-1700000000002-00001111', 0, 1, 2048);
    assert.equal(terceira.status, 429); assert.match(terceira.json.erro, /limite é 2/);
    assert.equal(fs.existsSync(s.dir('tela-1700000000002-00001111')), false);
  } finally { await s.fechar(); }
});

test('listar, ver e descartar: a pasta some do disco', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 59, 3000);
    await lote(d, OUTRO, 0, 9, 3000);
    const l = await d.get('/api/v1/gravacoes');
    assert.equal(l.status, 200);
    assert.deepEqual(l.json.gravacoes.map((g) => g.gid), [GID, OUTRO]);
    assert.equal(l.json.gravacoes[0].pedacos, 60); assert.equal(l.json.gravacoes[0].duracao_s, 60); assert.equal(l.json.gravacoes[0].agente, 'ana'); assert.equal(l.json.gravacoes[0].estado, 'gravando');
    assert.equal((await d.get('/api/v1/gravacoes?agent_id=bob')).json.gravacoes.length, 0);
    assert.equal((await d.get('/api/v1/gravacoes?agent_id=ana')).json.gravacoes.length, 2);
    const um = await d.get(`/api/v1/gravacoes/${GID}`);
    assert.equal(um.json.gravacao.gid, GID);
    const del = await d.pedir('DELETE', `/api/v1/gravacoes/${GID}`);
    assert.equal(del.status, 200); assert.equal(del.json.existia, true);
    assert.equal(fs.existsSync(s.dir(GID)), false);
    assert.equal((await d.get(`/api/v1/gravacoes/${GID}`)).status, 404);
    // repetir não é erro: a tela pode chamar de novo sem medo
    assert.equal((await d.pedir('DELETE', `/api/v1/gravacoes/${GID}`)).json.existia, false);
    const fin = await d.post(`/api/v1/gravacoes/${OUTRO}/finalizar`);
    assert.equal(fin.status, 200); assert.equal(fs.existsSync(s.dir(OUTRO)), false);
    assert.equal((await d.get('/api/v1/gravacoes')).json.gravacoes.length, 0);
    assert.equal((await d.pedir('PUT', '/api/v1/gravacoes')).status, 405);
    assert.equal((await d.get(`/api/v1/gravacoes/${GID}/pedacos`)).status, 405);
  } finally { await s.fechar(); }
});

test('recuperar monta o áudio, transcreve e entrega ao agente com o aviso e a marca; a pasta some', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    const a = Buffer.alloc(1500, 1); const b = Buffer.alloc(1500, 2);
    await lote(d, GID, 0, 1, a); await lote(d, GID, 2, 3, b);
    const r = await d.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 200, r.texto); assert.equal(r.json.entregue, true);
    assert.equal(s.voz.chamadas.length, 1);
    assert.deepEqual(s.voz.chamadas[0].dados, Buffer.concat([a, b]), 'sem ffmpeg, a concatenação crua na ordem dos lotes');
    assert.equal(s.voz.chamadas[0].mime, 'audio/webm');
    const textos = nomeDoAgenteNaEntrada(s);
    assert.equal(textos.length, 1);
    assert.match(textos[0], /^<dgchat from="pessoa" chat="c_ana"/);
    assert.ok(textos[0].includes(`${AVISO_RECUPERADO}${MARCA_AUDIO}olá, isto foi dito`), textos[0]);
    assert.equal(fs.existsSync(s.dir(GID)), false);
    assert.equal((await d.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 404);
    assert.doesNotMatch(s.t.log.texto(), /olá, isto foi dito/, 'o texto transcrito não vai para o log');
    assert.match(s.t.log.texto(), /Gravação tela-1700000000000-abcd1234 entregue ao agente ana/);
  } finally { await s.fechar(); }
});

test('recuperar uma gravação vazia a descarta e explica; recuperar duas vezes seguidas não entrega em dobro', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 0, 100);
    const r = await d.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 422); assert.equal(r.json.descartada, true); assert.match(r.json.erro, /veio vazia/);
    assert.equal(fs.existsSync(s.dir(GID)), false);
    await lote(d, OUTRO, 0, 3, 3000);
    const [x, y] = await Promise.all([d.post(`/api/v1/gravacoes/${OUTRO}/recuperar`), d.post(`/api/v1/gravacoes/${OUTRO}/recuperar`)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 404]);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 1);
  } finally { await s.fechar(); }
});

test('transcrição que falha deixa a gravação em "falhou", com o motivo na listagem e no log; recuperar de novo funciona', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    s.voz.resposta = { erro: 'O serviço de transcrição recusou o pedido (HTTP 429).', status: 429 };
    const r = await d.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 429); assert.equal(r.json.estado, 'falhou');
    assert.ok(fs.existsSync(s.dir(GID)), 'o áudio continua guardado');
    const l = (await d.get('/api/v1/gravacoes')).json.gravacoes;
    assert.equal(l.length, 1); assert.equal(l[0].estado, 'falhou'); assert.match(l[0].motivo, /HTTP 429/);
    assert.match(s.t.log.texto(), /Gravação tela-1700000000000-abcd1234: a transcrição falhou \(HTTP 429/);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
    // não aceita mais pedaços, mas pode ser recuperada de novo
    assert.equal((await lote(d, GID, 4, 5, 1500)).status, 409);
    s.voz.resposta = { texto: 'agora foi' };
    assert.equal((await d.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 1);
  } finally { await s.fechar(); }
});

test('entrega ao agente que falha (runner fora do ar) vira "falhou" com o motivo e o áudio fica', async () => {
  const s = await monta({ runnerAna: { falhaInputNaChamada: 1 } });
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    const r = await d.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.ok(r.status >= 400, r.texto); assert.match(r.json.erro, /não consegui entregá-lo ao agente/);
    assert.ok(fs.existsSync(s.dir(GID)));
    assert.equal((await d.get('/api/v1/gravacoes')).json.gravacoes[0].estado, 'falhou');
    assert.match(s.t.log.texto(), /transcrevi, mas não consegui entregar ao agente ana/);
  } finally { await s.fechar(); }
});

test('varredura: gravação parada há mais de 10 min é entregue sozinha; com menos disso, não', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    s.relogio.t += 9 * MIN;
    await s.gr.varrer();
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0, 'com 9 min ainda pode estar gravando');
    assert.ok(fs.existsSync(s.dir(GID)));
    // um lote novo zera o relógio
    await lote(d, GID, 4, 5, 1500);
    s.relogio.t += 9 * MIN;
    await s.gr.varrer();
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
    s.relogio.t += 2 * MIN;
    await s.gr.varrer();
    const textos = nomeDoAgenteNaEntrada(s);
    assert.equal(textos.length, 1);
    assert.ok(textos[0].includes(`${AVISO_RECUPERADO}${MARCA_AUDIO}olá, isto foi dito`));
    assert.equal(fs.existsSync(s.dir(GID)), false, 'entregue, apaga');
    await s.gr.varrer();
    assert.equal(nomeDoAgenteNaEntrada(s).length, 1, 'não entrega duas vezes');
  } finally { await s.fechar(); }
});

test('varredura: o timer existe, é desligado no fechamento e a passada não explode sem a pasta', async () => {
  const s = await monta({ opcoesServidor: { gravacoesIntervaloMs: 20 } });
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    s.relogio.t += 11 * MIN;
    const ate = Date.now() + 3000;
    while (nomeDoAgenteNaEntrada(s).length === 0 && Date.now() < ate) await new Promise((r) => setTimeout(r, 25));
    assert.equal(nomeDoAgenteNaEntrada(s).length, 1, 'o timer entregou sozinho');
  } finally { await s.fechar(); }
  const s2 = await monta();
  try { await s2.gr.varrer(); } finally { await s2.fechar(); }
});

test('varredura: entrega que ficou pendurada vira "falhou" (não repete sozinha), e o que passou da retenção é apagado', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    const arq = path.join(s.dir(GID), 'meta.json');
    const meta = JSON.parse(fs.readFileSync(arq, 'utf8'));
    meta.estado = 'entregando';
    fs.writeFileSync(arq, JSON.stringify(meta));
    s.relogio.t += 11 * MIN;
    await s.gr.varrer();
    const m2 = JSON.parse(fs.readFileSync(arq, 'utf8'));
    assert.equal(m2.estado, 'falhou'); assert.match(m2.motivo, /reiniciou no meio da entrega/);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
    s.relogio.t += 8 * 24 * 60 * MIN;
    await s.gr.varrer();
    assert.equal(fs.existsSync(s.dir(GID)), false);
    assert.match(s.t.log.texto(), /passou de 7 dias guardada e foi apagada/);
  } finally { await s.fechar(); }
});

test('o /transcribe com o código da gravação apaga a cópia parcial; se a transcrição falha, a cópia fica', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    const multipart = (campos) => {
      const b = '----gravacaoteste';
      const partes = [];
      for (const [k, v] of Object.entries(campos)) partes.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      partes.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="fala.webm"\r\nContent-Type: audio/webm\r\n\r\n`), Buffer.alloc(2048, 9), Buffer.from(`\r\n--${b}--\r\n`));
      return { corpo: Buffer.concat(partes), headers: { 'Content-Type': `multipart/form-data; boundary=${b}` } };
    };
    s.voz.resposta = { erro: 'falhou lá', status: 502 };
    assert.equal((await d.pedir('POST', '/api/v1/transcribe', multipart({ cliente_id: GID, agent_id: 'ana' }))).status, 502);
    assert.ok(fs.existsSync(s.dir(GID)), 'transcrição falhou: a cópia do servidor é a rede de segurança');
    s.voz.resposta = { texto: 'inteiro' };
    const ok = await d.pedir('POST', '/api/v1/transcribe', multipart({ cliente_id: GID, agent_id: 'ana' }));
    assert.equal(ok.status, 200); assert.equal(ok.json.text, 'inteiro');
    assert.equal(fs.existsSync(s.dir(GID)), false);
    s.relogio.t += 30 * MIN;
    await s.gr.varrer();
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0, 'nada entregue em dobro');
    // o código de outro titular não apaga a gravação dos outros
    await lote(d, OUTRO, 0, 3, 3000);
    const x = await colaboradorAtivo(s);
    assert.equal((await x.c.pedir('POST', '/api/v1/transcribe', multipart({ cliente_id: OUTRO, agent_id: 'ana' }))).status, 200);
    assert.ok(fs.existsSync(s.dir(OUTRO)), 'a transcrição da Maria não apagou a gravação do dono');
  } finally { await s.fechar(); }
});

test('ffmpeg: ausente usa a concatenação; presente remonta (copy); se o copy falha, recodifica; se tudo falha, concatena', async () => {
  // ausente
  const semFfmpeg = await monta({ opcoesServidor: { execFileGravacoes: async () => { const e = new Error('spawn ffmpeg ENOENT'); e.code = 'ENOENT'; throw e; } } });
  try {
    await lote(semFfmpeg.dono, GID, 0, 1, Buffer.alloc(2000, 5));
    assert.equal((await semFfmpeg.dono.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.deepEqual(semFfmpeg.voz.chamadas[0].dados, Buffer.alloc(2000, 5));
    assert.match(semFfmpeg.t.log.texto(), /o ffmpeg não está instalado neste servidor/);
  } finally { await semFfmpeg.fechar(); }

  // presente: o "ffmpeg" escreve a saída (último argumento) e o servidor entrega o que ele fez
  const chamadas = [];
  const feito = Buffer.alloc(3000, 8);
  const comFfmpeg = await monta({ opcoesServidor: { execFileGravacoes: async (bin, args, opt) => { chamadas.push({ bin, args, opt }); fs.writeFileSync(args[args.length - 1], feito); return { stdout: '', stderr: '' }; } } });
  try {
    await lote(comFfmpeg.dono, GID, 0, 1, Buffer.alloc(2000, 5));
    assert.equal((await comFfmpeg.dono.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.deepEqual(comFfmpeg.voz.chamadas[0].dados, feito);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].bin, 'ffmpeg');
    assert.deepEqual(chamadas[0].args.slice(0, 7), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', path.join(comFfmpeg.dir(GID), 'audio.webm')]);
    assert.ok(chamadas[0].args.includes('copy'));
    assert.ok(chamadas[0].opt.timeout > 0, 'com tempo limite');
    assert.ok(!('shell' in chamadas[0].opt) || chamadas[0].opt.shell === false, 'sem shell');
  } finally { await comFfmpeg.fechar(); }

  // o copy falha, a recodificação funciona
  let n = 0;
  const recod = Buffer.alloc(2500, 3);
  const so = await monta({ opcoesServidor: { execFileGravacoes: async (bin, args) => { n += 1; if (n === 1) throw new Error('Invalid data found'); fs.writeFileSync(args[args.length - 1], recod); return {}; } } });
  try {
    await lote(so.dono, GID, 0, 1, Buffer.alloc(2000, 5));
    assert.equal((await so.dono.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.deepEqual(so.voz.chamadas[0].dados, recod); assert.equal(so.voz.chamadas[0].mime, 'audio/ogg');
    assert.equal(n, 2);
  } finally { await so.fechar(); }

  // tudo falha: concatenação crua, com aviso no log
  const falha = await monta({ opcoesServidor: { execFileGravacoes: async () => { throw new Error('quebrou'); } } });
  try {
    await lote(falha.dono, GID, 0, 1, Buffer.alloc(2000, 5));
    assert.equal((await falha.dono.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.deepEqual(falha.voz.chamadas[0].dados, Buffer.alloc(2000, 5));
    assert.match(falha.t.log.texto(), /usei a junção crua dos pedaços/);
  } finally { await falha.fechar(); }
});

test('colaborador: só vê, recupera e descarta as gravações dele; agent_id de outro agente é ignorado; o dono não enxerga as dele', async () => {
  const s = await monta();
  try {
    const x = await colaboradorAtivo(s);
    const maria = x.c; const dono = s.dono;
    await lote(dono, GID, 0, 3, 3000);                              // do dono, agente ana
    await lote(dono, OUTRO, 0, 3, 3000, 'bob');                       // do dono, agente bob
    const delaGid = 'tela-1700000000009-aaaabbbb';
    const r = await lote(maria, delaGid, 0, 3, 3000, 'bob');         // agent_id=bob, mas ela só fala com a ana
    assert.equal(r.status, 200, r.texto);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir(delaGid), 'meta.json'), 'utf8')).agente, 'ana');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir(delaGid), 'meta.json'), 'utf8')).titular, `colaborador:${x.id}`);
    // listagens separadas por titular
    assert.deepEqual((await maria.get('/api/v1/gravacoes')).json.gravacoes.map((g) => g.gid), [delaGid]);
    assert.deepEqual((await maria.get('/api/v1/gravacoes?agent_id=bob')).json.gravacoes.map((g) => g.gid), [delaGid], 'agent_id de outro agente não muda a lista dela');
    assert.deepEqual((await dono.get('/api/v1/gravacoes')).json.gravacoes.map((g) => g.gid).sort(), [GID, OUTRO].sort(), 'o dono não vê a da colaboradora');
    // ela não mexe nas do dono, nem para saber se existem
    for (const [m, p] of [['GET', `/api/v1/gravacoes/${GID}`], ['POST', `/api/v1/gravacoes/${GID}/recuperar`], ['POST', `/api/v1/gravacoes/${GID}/finalizar`], ['DELETE', `/api/v1/gravacoes/${GID}`], ['GET', `/api/v1/gravacoes/${OUTRO}`], ['DELETE', `/api/v1/gravacoes/${OUTRO}`]]) {
      const q = await maria.pedir(m, p);
      assert.equal(q.status, 404, `${m} ${p}: ${q.status}`);
    }
    assert.ok(fs.existsSync(s.dir(GID)) && fs.existsSync(s.dir(OUTRO)));
    const roubo = await lote(maria, GID, 4, 5, 1500);
    assert.equal(roubo.status, 404);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir(GID), 'meta.json'), 'utf8')).ate, 3, 'o lote dela não entrou na gravação do dono');
    // o dono também não mexe nas dela
    assert.equal((await dono.post(`/api/v1/gravacoes/${delaGid}/recuperar`)).status, 404);
    assert.equal(s.voz.chamadas.length, 0);
    // ela recupera a dela, e a entrega sai com o nome dela
    const rec = await maria.post(`/api/v1/gravacoes/${delaGid}/recuperar`);
    assert.equal(rec.status, 200, rec.texto);
    const textos = nomeDoAgenteNaEntrada(s);
    assert.equal(textos.length, 1);
    assert.match(textos[0], /^<dgchat from="colaborador: Maria \(maria@x\.com\)" chat="c_ana"/);
    assert.ok(textos[0].includes(AVISO_RECUPERADO));
    assert.equal(s.rBob.rec.inputs.length, 0);
  } finally { await s.fechar(); }
});

test('outra sessão do mesmo titular enxerga e recupera (é o caso de reabrir o app)', async () => {
  const s = await monta();
  try {
    await lote(s.dono, GID, 0, 3, 3000);
    const outra = cliente(s.t.porta);
    assert.equal((await outra.post('/login', { json: { usuario: 'dono', senha: s.t.senha } })).status, 200);
    assert.deepEqual((await outra.get('/api/v1/gravacoes')).json.gravacoes.map((g) => g.gid), [GID]);
    assert.equal((await outra.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
  } finally { await s.fechar(); }
});

test('sem login: 401; chave de API: recusada (a chave só lê o diagnóstico)', async () => {
  const s = await monta();
  try {
    const anon = cliente(s.t.porta);
    assert.equal((await anon.get('/api/v1/gravacoes')).status, 401);
    assert.equal((await lote(anon, GID, 0, 1, 2048)).status, 401);
    assert.equal((await anon.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 401);
    const chave = s.t.web.chavesApi.criar({ nome: 'Suporte', escopos: ['diagnostico'], quem: 'dono' });
    const com = { semCookie: true, headers: { Authorization: `Bearer ${chave.token}` } };
    const l = await anon.get('/api/v1/gravacoes', com);
    assert.equal(l.status, 403); assert.match(l.json.erro, /só pode ler GET \/api\/v1\/diagnostico/);
    const p = await anon.pedir('POST', `/api/v1/gravacoes/${GID}/pedacos?de=0&ate=1&agent_id=ana`, Object.assign({ corpo: Buffer.alloc(2048) }, com));
    assert.equal(p.status, 403);
    assert.equal((await anon.pedir('DELETE', `/api/v1/gravacoes/${GID}`, com)).status, 403);
    assert.equal(fs.existsSync(s.dir(GID)), false);
  } finally { await s.fechar(); }
});

test('colaborador revogado: a varredura descarta a gravação dele em vez de entregar', async () => {
  const s = await monta();
  try {
    const x = await colaboradorAtivo(s);
    const g = 'tela-1700000000009-aaaabbbb';
    await lote(x.c, g, 0, 3, 3000);
    assert.equal((await s.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`)).status, 200);
    s.relogio.t += 11 * MIN;
    await s.gr.varrer();
    assert.equal(fs.existsSync(s.dir(g)), false);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
    assert.match(s.t.log.texto(), /não tem mais acesso\. Descartada sem entregar/);
  } finally { await s.fechar(); }
});
