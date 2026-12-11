// test-tela-aba.mjs: GET /api/tela/aba-visivel e a sonda que fala com o CDP do Chrome do agente.
//
// Duas camadas: (1) a lógica, com as funções de rede injetadas (uma visível, nenhuma, várias, tempo esgotado,
// endereço de outro host recusado, nunca URL nem título); (2) a rede de verdade contra um "Chrome" falso numa
// porta livre (HTTP /json/list e WebSocket com handshake manual). A rota é montada num express mínimo.
// `node test-tela-aba.mjs` na pasta do painel (precisa do `npm i` feito).

import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import http from 'node:http';

const require = createRequire(import.meta.url);
const express = require('express');
const { criarSondaAba, mesmoDestino } = require('./lib/tela-aba.js');
const { registrar } = require('./lib/tela.js');

let falhas = 0;
function ok(condicao, oQue) {
  if (condicao) console.log(`  ok   ${oQue}`);
  else { console.log(`  FALHOU  ${oQue}`); falhas++; }
}

const CDP = { host: '127.0.0.1', port: 9222 };
const logs = [];
const log = (m) => logs.push(String(m));
const ws = (id, host = '127.0.0.1:9222') => `ws://${host}/devtools/page/${id}`;
const alvo = (id, extra) => ({ id, type: 'page', title: 'Título secreto', url: 'https://x.test/?token=SEGREDO123', webSocketDebuggerUrl: ws(id), ...extra });

/** Rede falsa: `paginas` = { id: { visibilidade, carga } }. Conta o que foi aberto e fechado. */
function redeFalsa(paginas, lista, opcoes = {}) {
  const estado = { abertos: 0, fechados: 0, urls: [] };
  return {
    estado,
    listar: async () => (opcoes.demoraLista ? new Promise((r) => setTimeout(() => r(lista), opcoes.demoraLista)) : lista),
    conectar: async (url) => {
      estado.urls.push(url);
      estado.abertos++;
      const id = url.split('/').pop();
      const p = paginas[id];
      if (!p) throw new Error(`sem página ${id}`);
      return {
        enviar: async (metodo) => {
          if (opcoes.demoraSocket) await new Promise((r) => setTimeout(r, opcoes.demoraSocket));
          if (metodo === 'Runtime.evaluate') return { result: { type: 'string', value: p.visibilidade } };
          if (metodo === 'Page.getFrameTree') return { frameTree: { frame: { id: id, loaderId: p.carga, url: 'https://x.test/?token=SEGREDO123', name: 'Título secreto' } } };
          throw new Error('método inesperado');
        },
        fechar: () => { estado.fechados++; },
      };
    },
  };
}
const sondaCom = (rede, extra) => criarSondaAba({ cdp: CDP, log, listar: rede.listar, conectar: rede.conectar, ...extra });
const semVazar = (o) => !/SEGREDO123|Título secreto|x\.test|https?:/.test(JSON.stringify(o));

console.log('\nA sonda (lógica, rede injetada)');
{
  const rede = redeFalsa({ A1: { visibilidade: 'hidden', carga: 'L1' }, B2: { visibilidade: 'visible', carga: 'L2' }, C3: { visibilidade: 'hidden', carga: 'L3' } },
    [alvo('A1'), alvo('B2'), alvo('C3'), { id: 'SW', type: 'service_worker', webSocketDebuggerUrl: ws('SW') }, { id: 'EXT', type: 'background_page', webSocketDebuggerUrl: ws('EXT') }]);
  const r = await sondaCom(rede)();
  ok(r.ok && r.aba && r.aba.alvo === 'B2' && r.aba.carga === 'L2', 'uma visível: devolve alvo e carga dela');
  ok(Object.keys(r.aba).sort().join() === 'alvo,carga' && semVazar(r), 'só alvo e carga: nenhuma URL nem título');
  ok(rede.estado.abertos === 3 && rede.estado.urls.every((u) => !/SW|EXT/.test(u)), 'só alvos type page são abertos');
  ok(rede.estado.fechados === 3, 'todos os sockets fecharam');
}
{
  const rede = redeFalsa({ A1: { visibilidade: 'hidden', carga: 'L1' }, B2: { visibilidade: 'hidden', carga: 'L2' } }, [alvo('A1'), alvo('B2')]);
  const r = await sondaCom(rede)();
  ok(r.ok && r.aba === null && r.motivo === 'nenhuma' && rede.estado.fechados === 2, 'nenhuma visível: aba null, motivo nenhuma');
}
{
  const rede = redeFalsa({ A1: { visibilidade: 'visible', carga: 'L1' }, B2: { visibilidade: 'visible', carga: 'L2' } }, [alvo('A1'), alvo('B2')]);
  const r = await sondaCom(rede)();
  ok(r.ok && r.aba === null && r.motivo === 'varias' && semVazar(r), 'várias visíveis: aba null, motivo varias');
}
{
  const rede = redeFalsa({}, []);
  const r = await sondaCom(rede)();
  ok(r.ok && r.aba === null && r.motivo === 'nenhuma', 'navegador sem página: nenhuma');
}
{
  const rede = redeFalsa({ A1: { visibilidade: 'visible', carga: 'L1' } }, [alvo('A1', { webSocketDebuggerUrl: ws('A1', 'evil.example:9222') })]);
  const r = await sondaCom(rede)();
  ok(!r.ok && rede.estado.abertos === 0 && /não segui/.test(r.motivo), 'webSocketDebuggerUrl de outro host: recusado, nada aberto');
}
{
  const rede = redeFalsa({ A1: { visibilidade: 'visible', carga: 'L1' } }, [alvo('A1', { webSocketDebuggerUrl: ws('A1', '127.0.0.1:9333') })]);
  const r = await sondaCom(rede)();
  ok(!r.ok && rede.estado.abertos === 0, 'mesmo host em outra porta: recusado');
}
ok(mesmoDestino('ws://127.0.0.1:9222/devtools/page/x', CDP), 'mesmoDestino aceita o do CDP');
ok(!mesmoDestino('wss://127.0.0.1:9222/x', CDP) && !mesmoDestino('http://127.0.0.1:9222/x', CDP) && !mesmoDestino('ws://u:p@127.0.0.1:9222/x', CDP)
  && !mesmoDestino('ws://127.0.0.1.evil.com:9222/x', CDP) && !mesmoDestino('lixo', CDP) && !mesmoDestino('ws://127.0.0.1/x', CDP), 'mesmoDestino recusa esquema, credencial, host parecido, lixo e porta omitida');
{
  const rede = redeFalsa({ A1: { visibilidade: 'visible', carga: 'L1' } }, [alvo('A1')], { demoraSocket: 400 });
  const t0 = Date.now();
  const r = await sondaCom(rede, { prazoMs: 100 })();
  ok(!r.ok && /não respondeu em 100 ms/.test(r.motivo) && Date.now() - t0 < 350, 'tempo esgotado: erro rápido com o motivo');
  ok(rede.estado.fechados === rede.estado.abertos, 'tempo esgotado: o que abriu foi fechado');
}
{
  const rede = redeFalsa({}, [], { demoraLista: 400 });
  const r = await sondaCom(rede, { prazoMs: 100 })();
  ok(!r.ok && /100 ms/.test(r.motivo), 'a lista que demora também estoura o prazo');
}
{
  const r = await criarSondaAba({ cdp: CDP, log, listar: async () => { throw new Error('ECONNREFUSED'); }, conectar: async () => { throw new Error('não deveria'); } })();
  ok(!r.ok && /ECONNREFUSED/.test(r.motivo) && r.status === 502, 'navegador fora do ar: ok:false com a causa');
}
{
  const rede = redeFalsa({ A1: { visibilidade: 'visible', carga: 'carga com espaço' } }, [alvo('A1')]);
  const r = await sondaCom(rede)();
  ok(!r.ok && /identificação que eu aceite/.test(r.motivo), 'identificação fora do formato: erro, nunca vínculo');
}
{
  const r = await criarSondaAba({ cdp: { erro: 'DGCLAW_TELA_CDP vale "x"' }, log })();
  ok(!r.ok && r.status === 503 && /DGCLAW_TELA_CDP/.test(r.motivo), 'CDP mal configurado: 503 com a variável');
}
ok(logs.length > 0 && logs.every((l) => !/SEGREDO123|Título secreto|x\.test/.test(l)), 'o log explica a falha e não traz conteúdo de página');

console.log('\nA rota GET /api/tela/aba-visivel');
async function subirRota(sonda) {
  const app = express();
  app.use((req, res, next) => { req.dgclawAuth = { tipo: 'proxy', usuario: 'Dono' }; next(); });
  const router = express.Router();
  registrar(router, { env: { DGCLAW_TELA_CDP: '127.0.0.1:9222' }, base: '', quemFez: () => 'teste', log, sondaAba: sonda });
  app.use(router);
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const pedir = (cab) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: srv.address().port, path: '/api/tela/aba-visivel', headers: cab || {} }, (res) => {
      const p = []; res.on('data', (c) => p.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(p).toString('utf8')) }));
    }).on('error', reject);
  });
  return { pedir, fechar: () => new Promise((r) => srv.close(r)) };
}
{
  let chamadas = 0;
  const rota = await subirRota(async () => { chamadas++; return { ok: true, aba: { alvo: 'B2', carga: 'L2' } }; });
  let r = await rota.pedir({ 'x-dgclaw-papel': 'dono' });
  ok(r.status === 200 && r.json.ok === true && r.json.aba.alvo === 'B2' && r.json.aba.carga === 'L2', 'dono: 200 com a aba');
  r = await rota.pedir({ 'x-dgclaw-papel': 'colaborador' });
  ok(r.status === 403 && r.json.ok === false && r.json.error && r.json.howToFix && chamadas === 1, 'colaborador: 403 e o navegador nem é consultado');
  await rota.fechar();
}
{
  const rota = await subirRota(async () => ({ ok: true, aba: null, motivo: 'varias' }));
  const r = await rota.pedir();
  ok(r.status === 200 && r.json.aba === null && r.json.motivo === 'varias', 'várias visíveis: 200 com aba null e motivo');
  await rota.fechar();
}
{
  const rota = await subirRota(async () => ({ ok: false, status: 502, motivo: 'o navegador não respondeu em 1500 ms' }));
  const r = await rota.pedir();
  ok(r.status === 502 && r.json.ok === false && /1500 ms/.test(r.json.motivo) && r.json.howToFix, 'falha: 502 com ok:false, motivo e o que fazer');
  await rota.fechar();
}
{
  const rota = await subirRota(async () => { throw new Error('quebrou'); });
  const r = await rota.pedir();
  ok(r.status === 500 && r.json.ok === false && /quebrou/.test(r.json.error), 'exceção inesperada: 500 explicado');
  await rota.fechar();
}

console.log('\nA rede de verdade (Chrome falso: HTTP + WebSocket manual)');
/** Quadro de texto do servidor (sem máscara). */
function quadro(texto) {
  const b = Buffer.from(texto);
  const cab = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]);
  return Buffer.concat([cab, b]);
}
/** Lê UM quadro de texto do cliente (com máscara, tamanho < 65536). Devolve { texto, resto } ou null. */
function lerQuadro(buf) {
  if (buf.length < 2) return null;
  let len = buf[1] & 0x7f; let off = 2;
  if (len === 126) { if (buf.length < 4) return null; len = buf.readUInt16BE(2); off = 4; }
  if (buf.length < off + 4 + len) return null;
  const m = buf.subarray(off, off + 4);
  const dados = Buffer.from(buf.subarray(off + 4, off + 4 + len));
  for (let i = 0; i < dados.length; i++) dados[i] ^= m[i % 4];
  return { opcode: buf[0] & 0x0f, texto: dados.toString('utf8'), resto: buf.subarray(off + 4 + len) };
}
async function chromeFalso(paginas, { hostNaLista } = {}) {
  const vistos = { sockets: new Set(), abertos: 0, metodos: [] };
  const srv = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      const porta = srv.address().port;
      const lista = Object.entries(paginas).map(([id]) => ({ id, type: 'page', title: 'Título secreto', url: 'https://x.test/?token=SEGREDO123', webSocketDebuggerUrl: `ws://${hostNaLista || `127.0.0.1:${porta}`}/devtools/page/${id}` }));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(lista));
    } else { res.writeHead(404); res.end(); }
  });
  srv.on('upgrade', (req, socket) => {
    const id = req.url.split('/').pop();
    const p = paginas[id];
    if (!p) { socket.destroy(); return; }
    vistos.abertos++; vistos.sockets.add(socket);
    socket.on('close', () => vistos.sockets.delete(socket));
    socket.on('error', () => {});
    const chave = req.headers['sec-websocket-key'];
    const aceite = crypto.createHash('sha1').update(chave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${aceite}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (let q = lerQuadro(buf); q; q = lerQuadro(buf)) {
        buf = Buffer.from(q.resto);
        if (q.opcode === 8) { socket.end(); return; }
        const m = JSON.parse(q.texto);
        vistos.metodos.push(m.method);
        let result = {};
        if (m.method === 'Runtime.evaluate') result = { result: { type: 'string', value: p.visibilidade } };
        if (m.method === 'Page.getFrameTree') result = { frameTree: { frame: { id, loaderId: p.carga } } };
        socket.write(quadro(JSON.stringify({ id: m.id, result })));
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { porta: srv.address().port, vistos, fechar: () => new Promise((r) => { for (const s of vistos.sockets) s.destroy(); srv.close(r); }) };
}
const esperaFechar = async (c) => { for (let i = 0; i < 40 && c.vistos.sockets.size; i++) await new Promise((r) => setTimeout(r, 25)); };
{
  const c = await chromeFalso({ P1: { visibilidade: 'hidden', carga: 'LA' }, P2: { visibilidade: 'visible', carga: 'LB-9' } });
  const r = await criarSondaAba({ cdp: { host: '127.0.0.1', port: c.porta }, log })();
  ok(r.ok && r.aba && r.aba.alvo === 'P2' && r.aba.carga === 'LB-9', 'Chrome falso: uma página visível, alvo e carga certos');
  ok(semVazar(r), 'a resposta não traz URL nem título');
  ok(c.vistos.abertos === 2 && c.vistos.metodos.filter((m) => m === 'Runtime.evaluate').length === 2 && c.vistos.metodos.filter((m) => m === 'Page.getFrameTree').length === 2, 'cada página recebeu Runtime.evaluate e Page.getFrameTree');
  await esperaFechar(c);
  ok(c.vistos.sockets.size === 0, 'os sockets foram fechados depois da resposta');
  await c.fechar();
}
{
  const c = await chromeFalso({ P1: { visibilidade: 'visible', carga: 'LA' }, P2: { visibilidade: 'visible', carga: 'LB' } });
  const r = await criarSondaAba({ cdp: { host: '127.0.0.1', port: c.porta }, log })();
  ok(r.ok && r.aba === null && r.motivo === 'varias', 'Chrome falso: duas visíveis, motivo varias');
  await esperaFechar(c); await c.fechar();
}
{
  const c = await chromeFalso({ P1: { visibilidade: 'visible', carga: 'LA' } }, { hostNaLista: 'evil.example:9222' });
  const r = await criarSondaAba({ cdp: { host: '127.0.0.1', port: c.porta }, log })();
  ok(!r.ok && c.vistos.abertos === 0, 'Chrome falso que manda o WebSocket para outro host: nada é aberto');
  await c.fechar();
}
{
  const r = await criarSondaAba({ cdp: { host: '127.0.0.1', port: 1 }, log })();
  ok(!r.ok && r.status === 502 && /ECONNREFUSED|connect/i.test(r.motivo), 'nada escutando no CDP: ok:false com a causa');
}

console.log(falhas ? `\n${falhas} FALHA(S)` : '\ntudo certo');
process.exit(falhas ? 1 : 0);
