// baileys-real.test.mjs - Importa o Baileys DE VERDADE, instalado pelo lock.
//
// O ponte.test.mjs usa um Baileys falso, que continua verde quando o pacote real nem carrega (um
// override que prende uma dependencia numa versao antiga) ou quando um metodo some. Aqui nada
// conecta ao WhatsApp: o socket nasce com autoConnect: false.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('o Baileys real carrega e tem tudo o que a ponte usa', async () => {
  const baileys = await import('@whiskeysockets/baileys');
  assert.equal(typeof baileys.default, 'function');
  assert.equal(typeof baileys.useMultiFileAuthState, 'function');
  assert.equal(typeof baileys.downloadMediaMessage, 'function');
  assert.equal(baileys.DisconnectReason.loggedOut, 401);
  assert.equal(baileys.DisconnectReason.forbidden, 403);
  assert.equal(baileys.DisconnectReason.restartRequired, 515);
  assert.equal(baileys.Browsers.ubuntu('Chrome')[1], 'Chrome');

  const pino = (await import('pino')).default;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-real-'));
  try {
    const { state, saveCreds } = await baileys.useMultiFileAuthState(dir);
    assert.equal(state.creds.registered, false);
    await saveCreds();
    assert.ok(fs.existsSync(path.join(dir, 'creds.json')));
    const sock = baileys.default({ auth: state, logger: pino({ level: 'silent' }), autoConnect: false });
    for (const nome of ['sendMessage', 'onWhatsApp', 'requestPairingCode', 'logout', 'end', 'readMessages']) {
      assert.equal(typeof sock[nome], 'function', `o socket nao tem ${nome}`);
    }
    assert.equal(typeof sock.ev.on, 'function');
    assert.equal(typeof sock.signalRepository.lidMapping.getLIDForPN, 'function');
    await sock.end(undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
