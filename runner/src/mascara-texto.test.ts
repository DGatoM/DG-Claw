import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { OCULTO } from "./mascara.js";
import { REGRAS, mascararTexto } from "./mascara-texto.js";

const web = createRequire(import.meta.url)("../../web/lib/mascara.js") as { REGRAS: RegExp[]; mascarar(t: string): string };

test("as regras são as mesmas do Web, na mesma ordem", () => {
  assert.deepEqual(REGRAS.map(String), web.REGRAS.map(String));
});

const F = "Ficticio0".repeat(12);
const EXEMPLOS: Array<[string, string]> = [
  ["cookie", `curl -H "Cookie: sessao=${F}; outro=1" https://example.com`],
  ["cookie sem aspas", `Cookie: sessao=${F}; outro=1`],
  ["senha", `mysql --password=${F}`],
  ["token entre aspas", `TOKEN="${F}" ./rodar`],
  ["chave do DG Claw", `curl -H "x-dgc: dgc_${F}"`],
  ["jwt", `echo eyJ${F}.${F}.${F}`],
  ["bearer", `curl -H "X: Bearer ${F}"`],
  ["url", `git clone https://ana:${F}@example.com/x`],
];
for (const [nome, texto] of EXEMPLOS) {
  test(`${nome}: some no runner, igual ao Web, e mascarar de novo não muda nada`, () => {
    const r = mascararTexto(texto, []);
    assert.equal(r.includes("Ficticio0"), false, r);
    assert.ok(r.includes(OCULTO));
    assert.equal(r, web.mascarar(texto));
    assert.equal(web.mascarar(r), r);
  });
}

test("cookie com aspas escapadas ou coladas não expõe o que vem depois", () => {
  for (const texto of [
    `curl -H "Cookie: a=\\"b\\"; sid=${F}" https://example.com`,
    `curl -H 'Cookie: a='"$X"'; sid=${F}' https://example.com`,
    `curl -H "Cookie: a=1" -H "Authorization: Basic ${F}" https://example.com`,
    `bash -c "curl -H \\"Cookie: a=1; sid=${F}\\" https://example.com"`,
  ]) {
    assert.equal(mascararTexto(texto, []).includes("Ficticio0"), false, texto);
    assert.equal(web.mascarar(texto), mascararTexto(texto, []));
  }
});

test("usuário conhecido numa URL não impede de esconder a senha dela", () => {
  const usuario = "integracao-loja";
  const r = mascararTexto(`git clone https://${usuario}:${F}@example.com/x && ls`, [usuario]);
  assert.equal(r, `git clone ${OCULTO} && ls`);
});

test("valor conhecido que contém um padrão sai inteiro", () => {
  const segredo = `prefixo-dgc_${F}#sufixo`;
  assert.equal(mascararTexto(`echo ${segredo} fim`, [segredo]), `echo ${OCULTO} fim`);
});
