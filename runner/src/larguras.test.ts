import test from "node:test";
import assert from "node:assert/strict";
import xtermHeadless from "@xterm/headless";
import { usarLargurasDoClaude } from "./sessao/larguras.js";

async function colunas(...pedacos: string[]): Promise<number> {
  const t = new xtermHeadless.Terminal({ cols: 120, rows: 10, allowProposedApi: true });
  usarLargurasDoClaude(t);
  for (const p of pedacos) await new Promise<void>((ok) => t.write(p, ok));
  const x = t.buffer.active.cursorX;
  t.dispose();
  return x;
}

test("cada grafema ocupa no emulador as colunas que o Claude Code usa", async () => {
  const casos: Array<[string, number]> = [
    ["✅", 2], ["⚠\uFE0F", 2], ["▶\uFE0F", 2], ["1\uFE0F\u20E3", 2], ["❤\uFE0F", 2], ["🏳\uFE0F\u200D🌈", 2], ["👨\u200D👩\u200D👧", 2],
    ["🇧🇷", 2], ["👍🏽", 2], ["🩺", 2], ["🫶", 2], ["ç", 1], ["e\u0301", 1], ["中", 2], ["a", 1],
  ];
  for (const [texto, largura] of casos) assert.equal(await colunas(texto), largura, `largura de ${JSON.stringify(texto)}`);
});

test("emoji dividido entre duas escritas: o seletor que chega depois alarga o anterior", async () => {
  assert.equal(await colunas("⚠", "\uFE0F"), 2);
});
