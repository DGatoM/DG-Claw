import test from "node:test";
import assert from "node:assert/strict";
import { lerLinhasJson, logarClaude, logarCodex, prepararAmbiente } from "./apoio-teste.js";

// Card do Admin com o descritor SEM identidadeArquivo: não pode subir (nos dois motores).
const amb = prepararAmbiente("identidade-admin-sem-campo", { id: "admin", slug: "admin", config: { name: "admin" } });
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { lerDescritor } = await import("./config-runner.js");
const gerente = new GerenteDeSessoes(lerDescritor(), 4399);
test.after(() => gerente.pararTodas("fim dos testes"));


test("card do Admin NÃO sobe se o descritor do Admin omite identidadeArquivo, nos dois motores", async () => {
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length;
  for (const provedor of ["claude", "codex"] as const) {
    const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "" });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) throw new Error("card não criado");
    await r.sessao.subir("nova");
    assert.equal(r.sessao.estado.status, "errored", provedor);
    assert.equal(r.sessao.estado.statusReason, "runner:identidade-admin", provedor);
    assert.match(r.sessao.estado.error ?? "", /identidadeArquivo.*O que fazer/, provedor);
    assert.equal(r.sessao.temPtyVivo(), false, `${provedor}: nenhum processo aberto`);
    assert.equal(gerente.removerExtra(r.sessao.descritor.id).ok, true);
  }
  assert.equal(lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length, antes, "nenhum CLI foi aberto");
});
