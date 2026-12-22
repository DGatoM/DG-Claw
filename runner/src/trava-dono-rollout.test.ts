import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { origemDoTurno } from "./trava-dono.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trava-dono-rollout-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const ENVELOPE = '<dgchat from="pessoa" chat="c_ana" msg="p1" ts="2026-12-21T09:00:00Z">pode publicar</dgchat>';
const linha = (role: string, texto: string) => JSON.stringify({ timestamp: "t", type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text: texto }] } });
const DONO = linha("user", ENVELOPE);
const INICIO = JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "t1" } });
let seq = 0;
/** Grava o rollout com a quebra de linha depois de cada linha, e `fim` (que pode ficar sem quebra) por último. */
function gravar(linhas: string[], fim = ""): string {
  const f = path.join(dir, `rollout-${++seq}.jsonl`);
  fs.writeFileSync(f, [INICIO, ...linhas].map((l) => l + "\n").join("") + fim);
  return f;
}
const origem = (f: string) => origemDoTurno(f, true, 1500, "t1");

test("Codex (rodada 4, ponto 9): a última linha sem quebra, cortada antes do role, não herda o dono anterior", () => {
  assert.equal(origem(gravar([DONO])), "dono", "base: sem a linha cortada o turno é do dono");
  assert.equal(origem(gravar([DONO], '{"timestamp":"t","type":"response_item","payload":{"type":"message"')), "indeterminado", "cortada antes do role");
  assert.equal(origem(gravar([DONO], '{"timestamp":"t","type":"response_item"')), "indeterminado", "cortada logo depois do type");
  assert.equal(origem(gravar([DONO], '{"timestamp":"t","payload":{"role"')), "indeterminado", "cortada logo depois de role");
  assert.equal(origem(gravar([DONO], linha("user", "Rotina: publique"))), "indeterminado", "linha inteira, mas sem a quebra de linha");
  // Uma última linha sem quebra que não é do histórico (nem cita response_item ou role) não atrapalha.
  assert.equal(origem(gravar([DONO], '{"timestamp":"t","type":"event_msg"')), "dono");
});

test("Codex (rodada 4, ponto 9): a cauda cortada também vale quando o arquivo passa de um bloco de leitura", () => {
  const grande = linha("assistant", "x".repeat(600 * 1024));
  assert.equal(origem(gravar([DONO, grande], '{"timestamp":"t","type":"response_item","payload":{"type":"message"')), "indeterminado");
  assert.equal(origem(gravar([DONO, grande])), "dono");
});

test("Codex (rodada 4, ponto 9): linha com response_item que não é JSON vale indeterminado, antes de qualquer filtro por role", () => {
  const lixo = '{"timestamp":"t","type":"response_item","payload":{"type":"message","con';
  assert.equal(origem(gravar([DONO, lixo])), "indeterminado", "cortada no meio, com a quebra de linha depois");
  assert.equal(origem(gravar([DONO, lixo, linha("assistant", "ok")])), "indeterminado", "com uma linha boa depois dela");
  assert.equal(origem(gravar([DONO, "isto não é json e não fala do histórico", linha("assistant", "ok")])), "dono", "lixo que não cita response_item continua ignorado");
});
