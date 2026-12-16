// Ponto de entrada para `node --test canais/whatsapp/test/` (o Node 22 nao expande pasta
// sozinho: ele procura o index.js dela). Carrega todos os arquivos *.test.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Os testes nao dependem do shell de quem roda: as chaves de WhatsApp herdadas saem do ambiente antes de tudo
// (com elas, executar() sem env escolheria outro provedor), e o fetch de verdade so alcanca o proprio computador.
// Teste que esquecer o fetchImpl falso falha aqui, em vez de falar com a Z-API ou o WAHA reais.
for (const k of Object.keys(process.env)) {
  if (k.startsWith('WAHA_') || k.startsWith('ZAPI_') || k === 'WHATSAPP_PROVEDOR_ENVIO') delete process.env[k];
}
const fetchReal = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const host = new URL(String(url instanceof Request ? url.url : url)).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    return Promise.reject(new Error(`teste tentou acessar a rede de verdade (${host}); use um fetchImpl falso`));
  }
  // Sem seguir redirecionamento: um servidor local de teste nao leva o fetch para fora.
  return fetchReal(url, { ...init, redirect: 'error' });
};

const aqui = path.dirname(fileURLToPath(import.meta.url));
for (const nome of fs.readdirSync(aqui).sort()) {
  if (nome.endsWith('.test.mjs')) await import(pathToFileURL(path.join(aqui, nome)).href);
}
