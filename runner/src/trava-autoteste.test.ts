import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pastaTemporaria } from "./apoio-teste.js";
import { autotesteDaTrava, esquecerAutotestes } from "./trava-autoteste.js";

const dist = path.dirname(fileURLToPath(new URL("./trava-conversa.js", import.meta.url)));

function copia(): string {
  const d = pastaTemporaria("trava-autoteste");
  fs.writeFileSync(path.join(d, "package.json"), '{"type":"module"}');
  for (const f of ["trava-conversa.js", "trava-dono.js", "trava-publicar.js"]) fs.copyFileSync(path.join(dist, f), path.join(d, f));
  return d;
}

test("o gancho compilado passa no autoteste, e o resultado fica guardado", () => {
  esquecerAutotestes();
  const r = autotesteDaTrava(path.join(dist, "trava-conversa.js"));
  assert.deepEqual(r, { ok: true, motivo: "" });
  assert.equal(autotesteDaTrava(path.join(dist, "trava-conversa.js")), r);
});

test("arquivo que some ou muda depois de um autoteste bom é conferido de novo", () => {
  esquecerAutotestes();
  const d = copia();
  const script = path.join(d, "trava-conversa.js");
  assert.equal(autotesteDaTrava(script).ok, true);
  fs.rmSync(path.join(d, "trava-publicar.js"));
  assert.equal(autotesteDaTrava(script).ok, false);
});

test("módulo faltando, módulo cortado, arquivo principal cortado num comentário e arquivo inexistente: falham, com o que fazer", () => {
  esquecerAutotestes();
  for (const [nome, estragar] of [
    ["sem trava-dono.js", (d: string) => fs.rmSync(path.join(d, "trava-dono.js"))],
    ["sem trava-publicar.js", (d: string) => fs.rmSync(path.join(d, "trava-publicar.js"))],
    ["trava-dono.js cortado", (d: string) => fs.writeFileSync(path.join(d, "trava-dono.js"), fs.readFileSync(path.join(d, "trava-dono.js"), "utf8").slice(0, 600))],
    ["trava-publicar.js cortado", (d: string) => fs.writeFileSync(path.join(d, "trava-publicar.js"), fs.readFileSync(path.join(d, "trava-publicar.js"), "utf8").slice(0, 600))],
    ["trava-conversa.js cortado no meio dos comentários", (d: string) => fs.writeFileSync(path.join(d, "trava-conversa.js"), fs.readFileSync(path.join(d, "trava-conversa.js"), "utf8").slice(0, 900))],
    ["trava-conversa.js vazio", (d: string) => fs.writeFileSync(path.join(d, "trava-conversa.js"), "")],
    ["trava-conversa.js inexistente", (d: string) => fs.rmSync(path.join(d, "trava-conversa.js"))],
  ] as Array<[string, (d: string) => void]>) {
    const d = copia();
    estragar(d);
    const r = autotesteDaTrava(path.join(d, "trava-conversa.js"));
    assert.equal(r.ok, false, nome);
    assert.match(r.motivo, /O autoteste da trava de publicação falhou em .*trava-conversa\.js/, nome);
    assert.match(r.motivo, /incompleto ou desatualizado/, nome);
  }
});
