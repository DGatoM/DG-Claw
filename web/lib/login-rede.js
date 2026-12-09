'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { exigir } = require('./biblioteca-skills');

// O navegador tem somente loopback. Esta porta Unix individual aceita CONNECT
// para os destinos HTTPS aprovados no perfil de instalação do dono.
async function abrirRede(perfil, conectar = net.connect) {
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
    function receber(dados) {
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
      const externo = conectar({ host: destino.hostname.replace(/^\[|\]$/g, ''), port: Number(destino.port || 443) });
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
  function fechar() {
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
module.exports = { abrirRede };
