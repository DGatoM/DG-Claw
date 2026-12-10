'use strict';

const fs = require('node:fs');
const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { exigir } = require('./biblioteca-skills');

const internos = new net.BlockList();
for (const [rede, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4]]) internos.addSubnet(rede, bits, 'ipv4');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [rede, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) internos.addSubnet(rede, bits, 'ipv6');

function permiteEndereco(address, familia, locais) {
  const tipo = familia === 6 ? 'ipv6' : 'ipv4';
  return net.isIP(address) === familia && (familia === 4 || globalV6.check(address, tipo))
    && !internos.check(address, tipo) && !locais.check(address, tipo);
}
async function enderecosPublicos(host) {
  const locais = new net.BlockList();
  for (const grupo of Object.values(os.networkInterfaces())) {
    for (const ip of grupo || []) locais.addAddress(ip.address.split('%')[0], ip.family === 'IPv6' ? 'ipv6' : 'ipv4');
  }
  const enderecos = await dns.lookup(host, { all: true });
  exigir(enderecos.length && enderecos.every(ip => permiteEndereco(ip.address, ip.family, locais)),
    'O sistema não resolveu para um endereço externo permitido.', 409);
  return enderecos;
}

// O host escolhe o destino TLS, verifica o certificado e monta o Host HTTP a cada pedido.
// O processo no container não recebe um túnel TCP nem escolhe o endereço IP.
async function abrirRede(perfil, enviar = https.request, resolver = enderecosPublicos) {
  const principal = new URL(perfil.entrada).origin;
  const destinos = new Map([perfil.entrada, ...(perfil.origensRecursos || [])].map(endereco => {
    const u = new URL(endereco);
    exigir(u.protocol === 'https:' && !u.username && !u.password && !net.isIP(u.hostname.replace(/^\[|\]$/g, '')),
      'Confira os nomes HTTPS do perfil.', 409);
    return [u.origin, new URL(u.origin)];
  }));
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-login-rede-'));
  const arquivo = path.join(pasta, 'https.sock');
  const conexoes = new Set();
  const servidor = http.createServer({ requestTimeout: 15000, headersTimeout: 8000, maxHeaderSize: 32768 }, async (req, res) => {
    let externo;
    const negar = () => { if (res.destroyed || res.writableEnded) return; if (res.headersSent) res.destroy(); else { res.writeHead(403); res.end(); } };
    const encerrar = () => externo?.destroy();
    res.once('close', encerrar);
    try {
      if (req.url !== '/recurso') return negar();
      const u = new URL(req.headers['x-dgclaw-url']);
      const destino = destinos.get(u.origin);
      if (u.username || u.password || !destino || !['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method)
          || (u.origin !== principal && !['GET','HEAD'].includes(req.method))) return negar();
      const enderecos = await resolver(destino.hostname);
      if (res.destroyed) return;
      const headers = { 'accept-encoding': 'identity' };
      for (const k of ['accept','accept-language','user-agent','content-type','origin','referer','cookie','authorization','x-csrf-token','x-csrftoken','if-none-match','x-xsrf-token','x-requested-with']) {
        if (req.headers[k]) headers[k] = req.headers[k];
      }
      const partes = [];
      let bytes = 0;
      for await (const bloco of req) {
        bytes += bloco.length;
        if (bytes > 2 * 1024 * 1024) return negar();
        partes.push(bloco);
      }
      if (res.destroyed) return;
      if (bytes || !['GET', 'HEAD'].includes(req.method)) headers['content-length'] = String(bytes);
      const lookup = (_nome, op, cb) => op.all ? cb(null, enderecos) : cb(null, enderecos[0].address, enderecos[0].family);
      externo = enviar(destino, { path: u.pathname + u.search, method: req.method, headers, lookup, agent: false, servername: destino.hostname,
        rejectUnauthorized: true, timeout: 15000 }, recebido => {
        const h = { ...recebido.headers };
        for (const k of ['connection','keep-alive','transfer-encoding','upgrade','proxy-authenticate','trailer']) delete h[k];
        res.writeHead(recebido.statusCode, h);
        recebido.on('error', () => res.destroy());
        recebido.pipe(res);
      });
      externo.on('error', negar);
      externo.on('timeout', encerrar);
      externo.end(Buffer.concat(partes, bytes));
    } catch { encerrar(); negar(); }
  });
  servidor.maxConnections = 48;
  servidor.on('connection', cliente => {
    conexoes.add(cliente);
    cliente.once('close', () => conexoes.delete(cliente));
  });
  let fechada = false;
  function fechar() {
    if (fechada) return;
    fechada = true;
    for (const cliente of conexoes) cliente.destroy();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
  }
  try {
    await new Promise((res, rej) => { servidor.once('error', rej); servidor.listen(arquivo, res); });
    // A pasta 0700 impede o acesso no host. Só o socket entra no container
    // e o UID subordinado pode conectar-se exclusivamente pelo bind.
    fs.chmodSync(arquivo, 0o666);
  } catch (e) { fechar(); throw e; }
  return { arquivo, fechar };
}
module.exports = { abrirRede, permiteEndereco };
