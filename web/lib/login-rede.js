'use strict';

const fs = require('node:fs');
const dns = require('node:dns').promises;
const net = require('node:net');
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
async function conectarExterno({ host, port }) {
  const locais = new net.BlockList();
  for (const grupo of Object.values(os.networkInterfaces())) {
    for (const ip of grupo || []) locais.addAddress(ip.address.split('%')[0], ip.family === 'IPv6' ? 'ipv6' : 'ipv4');
  }
  const enderecos = await dns.lookup(host, { all: true });
  exigir(enderecos.length && enderecos.every(ip => permiteEndereco(ip.address, ip.family, locais)),
    'O sistema não resolveu para um endereço externo permitido.', 409);
  return net.connect({ host: enderecos[0].address, family: enderecos[0].family, port });
}

// O navegador tem somente loopback. Esta porta Unix individual aceita CONNECT
// para os destinos HTTPS aprovados no perfil de instalação do dono.
async function abrirRede(perfil, conectar = conectarExterno) {
  const destinos = new Set();
  for (const endereco of [perfil.entrada, ...(perfil.origensRecursos || [])]) {
    const u = new URL(endereco);
    exigir(u.protocol === 'https:' && !u.username && !u.password, 'Confira as origens HTTPS do perfil.', 409);
    destinos.add(u.hostname + ':' + (u.port || '443'));
  }
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-login-rede-'));
  const arquivo = path.join(pasta, 'https.sock');
  const conexoes = new Set();
  const servidor = net.createServer(cliente => {
    if (conexoes.size >= 48) return cliente.destroy();
    conexoes.add(cliente);
    cliente.on('error', () => cliente.destroy());
    cliente.once('close', () => conexoes.delete(cliente));
    cliente.setTimeout(10000, () => cliente.destroy());
    let cab = Buffer.alloc(0);
    async function receber(dados) {
      cab = Buffer.concat([cab, dados]);
      const fim = cab.indexOf('\r\n\r\n');
      if (fim < 0) { if (cab.length > 8192) cliente.destroy(); return; }
      if (fim > 8192) return cliente.destroy();
      const linha = cab.subarray(0, fim).toString('latin1').split('\r\n')[0];
      const pedido = /^CONNECT ([a-zA-Z0-9.[\]:-]+) HTTP\/1\.[01]$/.exec(linha);
      if (!pedido || !destinos.has(pedido[1].toLowerCase())) return cliente.destroy();
      cliente.removeListener('data', receber);
      cliente.pause();
      const destino = new URL('https://' + pedido[1]);
      let externo;
      try { externo = await conectar({ host: destino.hostname.replace(/^\[|\]$/g, ''), port: Number(destino.port || 443) }); }
      catch { return cliente.destroy(); }
      if (cliente.destroyed) return externo.destroy();
      externo.on('error', () => cliente.destroy());
      externo.once('close', () => cliente.destroy());
      cliente.once('close', () => externo.destroy());
      externo.once('connect', () => {
        cliente.setTimeout(120000);
        cliente.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (cab.length > fim + 4) externo.write(cab.subarray(fim + 4));
        cab = Buffer.alloc(0);
        cliente.pipe(externo).pipe(cliente);
      });
    }
    cliente.on('data', receber);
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
