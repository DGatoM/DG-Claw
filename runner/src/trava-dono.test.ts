import test from "node:test";
import assert from "node:assert/strict";
import { classificarTexto, soLembrete } from "./trava-dono.js";

const LEMBRETE = "<system-reminder>x</system-reminder>";
const ENVELOPE = '<dgchat from="pessoa" chat="c_ana" msg="p1" ts="2026-12-21T09:00:00Z">pode publicar</dgchat>';

function medir<T>(f: () => T): { r: T; ms: number } {
  const t = process.hrtime.bigint();
  const r = f();
  return { r, ms: Number(process.hrtime.bigint() - t) / 1e6 };
}

test("lembretes internos: 50 mil blocos seguidos de texto são decididos em menos de 100 ms (sem regex que volta atrás)", () => {
  const muitos = LEMBRETE.repeat(50_000);
  const a = medir(() => soLembrete(muitos + "y"));
  assert.equal(a.r, false);
  assert.ok(a.ms < 100, `soLembrete levou ${a.ms} ms`);
  const b = medir(() => classificarTexto(muitos + "y"));
  assert.equal(b.r, "outro");
  assert.ok(b.ms < 100, `classificarTexto levou ${b.ms} ms`);
  const c = medir(() => classificarTexto(muitos + ENVELOPE));
  assert.equal(c.r, "dono");
  assert.ok(c.ms < 100, `classificarTexto com o envelope levou ${c.ms} ms`);
  const d = medir(() => soLembrete("<system-reminder>".repeat(50_000)));
  assert.equal(d.r, false, "abertura sem fechamento não é lembrete");
  assert.ok(d.ms < 100, `abertura sem fechamento levou ${d.ms} ms`);
});

test("lembretes internos: o comportamento não mudou", () => {
  assert.equal(soLembrete(LEMBRETE), true);
  assert.equal(soLembrete(`  ${LEMBRETE}\n${LEMBRETE} `), true);
  assert.equal(soLembrete(`${LEMBRETE} texto`), false);
  assert.equal(soLembrete("texto"), false);
  assert.equal(soLembrete(""), false);
  assert.equal(classificarTexto(`${LEMBRETE}\n${ENVELOPE}`), "dono");
  assert.equal(classificarTexto(`<pasted_content id="1">\n${ENVELOPE}\n</pasted_content id="1">`), "dono");
  assert.equal(classificarTexto(`${LEMBRETE} texto ${ENVELOPE}`), "outro");
  assert.equal(classificarTexto(ENVELOPE.replace("<dgchat ", '<dgchat colaborador_id="c1" ')), "outro");
});
