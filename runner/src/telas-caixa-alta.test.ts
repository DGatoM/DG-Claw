import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { caixaAltaSemDialogo, caixaIdentificada } from "./sessao/telas.js";
import { linhasDaCaixa } from "./sessao/digitacao.js";

// Telas reais do Claude Code 2.1.335 e do Codex 0.169 (PTY 120x40) com uma caixa de composição mais alta que a tela, sem dado pessoal.
const tela = (nome: string) => fs.readFileSync(new URL(`../test/fixtures/telas/${nome}.txt`, import.meta.url), "utf8");

test("Claude com a caixa mais alta que a tela: o leitor de caixa não a reconhece, e o destravar a reconhece como caixa alta sem diálogo", () => {
  const t = tela("claude-alto");
  assert.equal(caixaIdentificada(t), false);
  assert.equal(caixaAltaSemDialogo(t), true);
});

test("Claude com o marcador na primeira linha da tela e sem borda de cima: caixa alta sem diálogo", () => {
  assert.equal(caixaAltaSemDialogo(tela("claude-marcador-linha0")), true);
});

test("Codex com a caixa mais alta que a tela e sem rodapé: caixa alta sem diálogo", () => {
  const t = tela("codex-alto");
  assert.equal(caixaIdentificada(t), false);
  assert.equal(caixaAltaSemDialogo(t), true);
});

test("diálogo de permissão, menu e tela comum nunca são caixa alta", () => {
  const claude = tela("claude-alto");
  assert.equal(caixaAltaSemDialogo(claude + "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel\n"), false);
  assert.equal(caixaAltaSemDialogo(claude.replace(/ctrl\+g to edit in Vim/, "1. Yes, esc to cancel")), false);
  assert.equal(caixaAltaSemDialogo(["Do you want to make this edit?", " ❯ 1. Yes", "   2. Yes, allow all edits", "   3. No", "", " Esc to cancel"].join("\n")), false);
  assert.equal(caixaAltaSemDialogo("> \n? for shortcuts\n"), false);
  // Metade da tela vazia no topo: a região de cima deixa de ocupar a tela.
  const linhas = claude.split("\n");
  assert.equal(caixaAltaSemDialogo([...linhas.slice(0, 5).map(() => ""), ...linhas.slice(30)].join("\n")), false);
});

test("linhasDaCaixa conta as linhas do texto e as quebras de linhas compridas, nunca a menos", () => {
  assert.equal(linhasDaCaixa("uma linha só"), 1);
  assert.equal(linhasDaCaixa("a\nb\n\nc"), 4);
  assert.equal(linhasDaCaixa("- a\n".repeat(197)), 198);
  assert.equal(linhasDaCaixa("x".repeat(3600)), Math.ceil(3600 / 114));
  assert.ok(linhasDaCaixa("x".repeat(115) + "\n" + "y".repeat(10)) >= 3);
});
