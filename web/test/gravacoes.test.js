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
/** Estado gravado no meta.json (marca que fica depois de terminar) e se ainda há áudio na pasta. */
const metaDe = (s, gid) => JSON.parse(fs.readFileSync(path.join(s.dir(gid), 'meta.json'), 'utf8'));
const temAudio = (s, gid) => fs.existsSync(s.dir(gid)) && fs.readdirSync(s.dir(gid)).some((f) => f.startsWith('audio.'));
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

test('listar, ver e descartar: o áudio some do disco e o meta.json fica como marca final', async () => {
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
    assert.equal(temAudio(s, GID), false); assert.equal(metaDe(s, GID).estado, 'descartada');
    assert.equal((await d.get(`/api/v1/gravacoes/${GID}`)).status, 404);
    // repetir não é erro: a tela pode chamar de novo sem medo
    assert.equal((await d.pedir('DELETE', `/api/v1/gravacoes/${GID}`)).json.existia, false);
    const fin = await d.post(`/api/v1/gravacoes/${OUTRO}/finalizar`);
    assert.equal(fin.status, 200); assert.equal(temAudio(s, OUTRO), false); assert.equal(metaDe(s, OUTRO).estado, 'finalizada');
    assert.equal((await d.get('/api/v1/gravacoes')).json.gravacoes.length, 0);
    assert.equal((await d.pedir('PUT', '/api/v1/gravacoes')).status, 405);
    assert.equal((await d.get(`/api/v1/gravacoes/${GID}/pedacos`)).status, 405);
  } finally { await s.fechar(); }
});

test('recuperar junta o áudio, transcreve e entrega ao agente com o aviso e a marca; fica a marca "entregue" sem áudio', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    const a = Buffer.alloc(1500, 1); const b = Buffer.alloc(1500, 2);
    await lote(d, GID, 0, 1, a); await lote(d, GID, 2, 3, b);
    const r = await d.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 200, r.texto); assert.equal(r.json.entregue, true);
    assert.equal(s.voz.chamadas.length, 1);
    assert.deepEqual(s.voz.chamadas[0].dados, Buffer.concat([a, b]), 'a junção crua dos lotes, na ordem');
    assert.equal(s.voz.chamadas[0].mime, 'audio/webm');
    const textos = nomeDoAgenteNaEntrada(s);
    assert.equal(textos.length, 1);
    assert.match(textos[0], /^<dgchat from="pessoa" chat="c_ana"/);
    assert.ok(textos[0].includes(`${AVISO_RECUPERADO}${MARCA_AUDIO}olá, isto foi dito`), textos[0]);
    assert.equal(temAudio(s, GID), false); assert.equal(metaDe(s, GID).estado, 'entregue');
    assert.equal((await d.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 404);
    assert.equal((await d.get('/api/v1/gravacoes')).json.gravacoes.length, 0, 'estado final não aparece na lista');
    const depois = await lote(d, GID, 4, 5, 1500);
    assert.equal(depois.status, 409); assert.equal(depois.json.final, true); assert.equal(depois.json.estado, 'entregue');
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
    assert.equal(temAudio(s, GID), false); assert.equal(metaDe(s, GID).estado, 'descartada');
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

test('varredura: gravação parada há mais de 10 min NÃO é entregue; continua guardada e listada para a pessoa decidir', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    s.relogio.t += 11 * MIN;
    await s.gr.varrer();
    s.relogio.t += 5 * 24 * 60 * MIN;
    await s.gr.varrer();
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0, 'a varredura nunca entrega');
    assert.equal(s.voz.chamadas.length, 0, 'nem transcreve');
    assert.ok(temAudio(s, GID));
    const l = (await d.get('/api/v1/gravacoes')).json.gravacoes;
    assert.equal(l.length, 1); assert.equal(l[0].estado, 'gravando'); assert.ok(l[0].parado_ha_s > 600);
    // só a pessoa recupera
    assert.equal((await d.post(`/api/v1/gravacoes/${GID}/recuperar`)).status, 200);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 1);
  } finally { await s.fechar(); }
});

test('varredura: o timer existe e é desligado no fechamento; a passada não explode sem a pasta', async () => {
  const s = await monta({ opcoesServidor: { gravacoesIntervaloMs: 20 } });
  try {
    await lote(s.dono, GID, 0, 3, 3000);
    const arq = path.join(s.dir(GID), 'meta.json');
    const m = metaDe(s, GID); m.estado = 'entregando'; fs.writeFileSync(arq, JSON.stringify(m));
    s.relogio.t += 11 * MIN;
    const ate = Date.now() + 3000;
    while (metaDe(s, GID).estado !== 'falhou' && Date.now() < ate) await new Promise((r) => setTimeout(r, 25));
    assert.equal(metaDe(s, GID).estado, 'falhou', 'o timer rodou sozinho');
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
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
    // a marca de um estado final também vence na retenção
    await lote(s.dono, OUTRO, 0, 3, 3000);
    await s.dono.pedir('DELETE', `/api/v1/gravacoes/${OUTRO}`);
    assert.equal(metaDe(s, OUTRO).estado, 'descartada');
    await s.gr.varrer();
    assert.ok(fs.existsSync(s.dir(OUTRO)), 'antes do prazo a marca fica');
    s.relogio.t += 8 * 24 * 60 * MIN;
    await s.gr.varrer();
    assert.equal(fs.existsSync(s.dir(OUTRO)), false);
  } finally { await s.fechar(); }
});

test('o /transcribe não mexe na gravação (quem encerra é o envio da mensagem, pela tela); finalizar encerra', async () => {
  const s = await monta();
  try {
    const d = s.dono;
    await lote(d, GID, 0, 3, 3000);
    const b = '----gravacaoteste';
    const corpo = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="cliente_id"\r\n\r\n${GID}\r\n--${b}\r\nContent-Disposition: form-data; name="audio"; filename="fala.webm"\r\nContent-Type: audio/webm\r\n\r\n`), Buffer.alloc(2048, 9), Buffer.from(`\r\n--${b}--\r\n`)]);
    const r = await d.pedir('POST', '/api/v1/transcribe', { corpo, headers: { 'Content-Type': `multipart/form-data; boundary=${b}` } });
    assert.equal(r.status, 200);
    assert.equal(metaDe(s, GID).estado, 'gravando', 'a gravação continua aberta até a tela enviar o texto');
    assert.ok(temAudio(s, GID));
    assert.equal((await d.post(`/api/v1/gravacoes/${GID}/finalizar`)).status, 200);
    assert.equal(metaDe(s, GID).estado, 'finalizada'); assert.equal(temAudio(s, GID), false);
  } finally { await s.fechar(); }
});

test('escrita do lote: write parcial é completado em laço; falha no meio volta o arquivo e não avança', async () => {
  // escreve só metade a cada chamada: o laço termina o serviço
  const metade = async (arq, flags, modo) => {
    const fh = await fs.promises.open(arq, flags, modo);
    return { write: (buf, off, len, pos) => fh.write(buf, off, Math.max(1, Math.floor(len / 2)), pos), truncate: (n) => fh.truncate(n), close: () => fh.close() };
  };
  const a = await monta({ opcoesServidor: { abrirArquivoGravacoes: metade } });
  try {
    const bytes = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251));
    assert.equal((await lote(a.dono, GID, 0, 3, bytes)).status, 200);
    assert.deepEqual(fs.readFileSync(path.join(a.dir(GID), 'audio.webm')), bytes);
    assert.equal(metaDe(a, GID).bytes, 3000);
  } finally { await a.fechar(); }
  // escreve metade e quebra: o servidor desfaz
  let chamadas = 0;
  const quebra = async (arq, flags, modo) => {
    const fh = await fs.promises.open(arq, flags, modo);
    return { write: async (buf, off, len, pos) => { chamadas += 1; if (chamadas === 1) return { bytesWritten: 500 }; await fh.write(buf, off, 500, pos); throw Object.assign(new Error('disco cheio'), { code: 'ENOSPC' }); }, truncate: (n) => fh.truncate(n), close: () => fh.close() };
  };
  const b = await monta({ opcoesServidor: { abrirArquivoGravacoes: async (arq, f, m) => (chamadas = 0, quebra(arq, f, m)) } });
  try {
    assert.equal((await lote(b.dono, GID, 0, 1, 2048)).status, 507, 'sem espaço');
    assert.equal(metaDe(b, GID).ate, -1); assert.equal(metaDe(b, GID).bytes, 0);
    assert.equal(fs.statSync(path.join(b.dir(GID), 'audio.webm')).size, 0, 'o arquivo volta ao que o meta conta');
    assert.match(b.t.log.texto(), /não consegui gravar o lote 0 a 1 \(2048 bytes\)/);
  } finally { await b.fechar(); }
});

test('limite de gravações abertas: 6 primeiros lotes ao mesmo tempo criam só 5', async () => {
  const s = await monta();
  try {
    const gids = Array.from({ length: 6 }, (_, i) => `tela-17000000000${i}0-aaaa000${i}`);
    const r = await Promise.all(gids.map((g) => lote(s.dono, g, 0, 1, 2048)));
    assert.equal(r.filter((x) => x.status === 200).length, 5);
    assert.equal(r.filter((x) => x.status === 429).length, 1);
    assert.equal(fs.readdirSync(path.join(s.t.dados, 'gravacoes')).length, 5);
  } finally { await s.fechar(); }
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

test('antes de transcrever e de novo antes de entregar: agente recriado ou colaborador revogado descarta sem entregar', async () => {
  // instância do agente diferente da gravada (agente apagado e recriado com o mesmo nome)
  const s = await monta();
  try {
    await lote(s.dono, GID, 0, 3, 3000);
    const m = metaDe(s, GID); m.instancia = 'casa:0:1'; fs.writeFileSync(path.join(s.dir(GID), 'meta.json'), JSON.stringify(m));
    const r = await s.dono.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 409); assert.equal(r.json.descartada, true); assert.match(r.json.erro, /foi recriado/);
    assert.equal(s.voz.chamadas.length, 0, 'nem chegou a transcrever');
    assert.equal(metaDe(s, GID).estado, 'descartada'); assert.equal(temAudio(s, GID), false);
    assert.equal(nomeDoAgenteNaEntrada(s).length, 0);
  } finally { await s.fechar(); }
  // a troca acontece durante a transcrição: a segunda conferência barra a entrega
  const t = await monta();
  try {
    await lote(t.dono, GID, 0, 3, 3000);
    t.voz.resposta = () => { t.t.web.registro.obter('ana').instancia = 'recriado-durante-a-transcricao'; return { texto: 'dito' }; };
    const r = await t.dono.post(`/api/v1/gravacoes/${GID}/recuperar`);
    assert.equal(r.status, 409); assert.match(r.json.erro, /foi recriado/);
    assert.equal(t.voz.chamadas.length, 1);
    assert.equal(nomeDoAgenteNaEntrada(t).length, 0);
    assert.match(t.t.log.texto(), /descartada sem entregar \(antes de entregar\)/);
  } finally { await t.fechar(); }
  // colaborador revogado depois de gravar
  const u = await monta();
  try {
    const x = await colaboradorAtivo(u);
    const g = 'tela-1700000000009-aaaabbbb';
    await lote(x.c, g, 0, 3, 3000);
    assert.equal((await u.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`)).status, 200);
    const r = await u.gr.recuperar(g, { titular: `colaborador:${x.id}`, agenteFixo: 'ana' });
    assert.equal(r.status, 409); assert.match(r.corpo.erro, /não tem mais acesso/);
    assert.equal(metaDe(u, g).estado, 'descartada');
    assert.equal(nomeDoAgenteNaEntrada(u).length, 0);
  } finally { await u.fechar(); }
});
