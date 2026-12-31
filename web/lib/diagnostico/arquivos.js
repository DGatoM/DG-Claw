'use strict';
// Leitura de arquivos da casa do agente. A casa é do agente (container sem root) e o Web lê como root:
// qualquer caminho lá dentro pode ter virado link para /etc/dgclaw, para o cofre ou para a chave do runner.
// Por isso a leitura só passa se o caminho real ficar dentro da casa, se for arquivo comum, e só traz o fim.

const fs = require('node:fs');
const path = require('node:path');
const { abreArquivoConfinado } = require('../casa-fd');

const LIMITE_PADRAO = 256 * 1024;

/**
 * Lê no máximo os últimos `max` bytes de <home>/<relativo>.
 * Devolve { estado:'ok', texto, tamanho, mtimeMs } | { estado:'ausente' } | { estado:'invalido', motivo }.
 * O motivo nunca cita o destino de um link, só o que há de errado.
 */
function lerSeguro(home, relativo, opcoes) {
  const max = (opcoes && opcoes.max) || LIMITE_PADRAO;
  if (!home || typeof home !== 'string') return { estado: 'invalido', motivo: 'o registro não informa a pasta do agente' };
  if (path.isAbsolute(relativo) || relativo.split(/[\\/]/).includes('..')) {
    return { estado: 'invalido', motivo: 'caminho relativo inválido (erro do diagnóstico)' };
  }
  let casa;
  let real;
  try { casa = fs.realpathSync.native(home); } catch (e) {
    return { estado: 'invalido', motivo: `não consegui abrir a pasta do agente (${e.code || e.name})` };
  }
  try { real = fs.realpathSync.native(path.join(home, relativo)); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { estado: 'ausente' };
    return { estado: 'invalido', motivo: `não consegui abrir o arquivo (${e.code || e.name})` };
  }
  if (real !== casa && !real.startsWith(casa + path.sep)) {
    return { estado: 'invalido', motivo: 'o arquivo aponta para fora da pasta do agente, então não foi lido' };
  }
  let fd;
  try {
    // Desce da casa por descritor, sem seguir link: uma pasta trocada depois do realpath é recusada, e nada de fora é aberto.
    const aberto = abreArquivoConfinado(real, casa);
    fd = aberto.fd;
    const st = aberto.st;
    const inicio = Math.max(0, st.size - max);
    const buf = Buffer.alloc(st.size - inicio);
    let lidos = 0;
    while (lidos < buf.length) {
      const n = fs.readSync(fd, buf, lidos, buf.length - lidos, inicio + lidos);
      if (n === 0) break;
      lidos += n;
    }
    let texto = buf.subarray(0, lidos).toString('utf8');
    if (inicio > 0) { const nl = texto.indexOf('\n'); texto = nl < 0 ? '' : texto.slice(nl + 1); } // a primeira linha do corte vem partida
    return { estado: 'ok', texto, tamanho: st.size, mtimeMs: st.mtimeMs };
  } catch (e) {
    if (e.code === 'ENOENT') return { estado: 'ausente' };
    if (e.code === 'NAO_E_ARQUIVO') return { estado: 'invalido', motivo: 'o caminho não é um arquivo comum' };
    if (e.code === 'FORA_DA_RAIZ' || e.code === 'ELOOP') return { estado: 'invalido', motivo: 'o arquivo aponta para fora da pasta do agente, então não foi lido' };
    return { estado: 'invalido', motivo: `não consegui ler o arquivo (${e.code || e.name})` };
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* o descritor já estava fechado */ } }
  }
}

/** Como lerSeguro, mas já interpreta JSON de objeto. JSON inválido vira { estado:'invalido' }. */
function lerJsonSeguro(lerArquivo, home, relativo, opcoes) {
  const r = lerArquivo(home, relativo, opcoes);
  if (r.estado !== 'ok') return r;
  try {
    const dados = JSON.parse(r.texto);
    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return { estado: 'invalido', motivo: 'o arquivo não tem o formato esperado (objeto JSON)' };
    return Object.assign({}, r, { dados });
  } catch (_) {
    return { estado: 'invalido', motivo: 'o arquivo não é um JSON válido' };
  }
}

module.exports = { lerSeguro, lerJsonSeguro, LIMITE_PADRAO };
