import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { caixaAltaSemDialogo, caixaIdentificada } from "./sessao/telas.js";
import { linhasDaCaixa } from "./sessao/digitacao.js";

// Telas reais do Claude Code 2.1.335 e do Codex 0.169 (PTY 120x40) com uma caixa de composição mais alta que a tela, sem dado pessoal.
const tela = (nome: string) => fs.readFileSync(new URL(`../test/fixtures/telas/${nome}.txt`, import.meta.url), "utf8");

test("Claude com a caixa mais alta que a tela: o leitor de caixa não a reconhece, e o destravar a reconhece só quando a região é o fim do que foi escrito", () => {
  const t = tela("claude-alto");
  assert.equal(caixaIdentificada(t), false);
  const regiao = regiaoDe(t);
  assert.equal(caixaAltaSemDialogo(t, ["começo que a tela não mostra " + regiao]), true);
  assert.equal(caixaAltaSemDialogo(t), false, "borda e rodapé sozinhos não bastam: um menu tem a mesma forma");
  assert.equal(caixaAltaSemDialogo(t, ["um texto qualquer que não é o da tela"]), false);
  // Só o começo do pedido foi escrito: o fim do pedido completo não é o que a tela mostra, e o trecho escrito é.
  assert.equal(caixaAltaSemDialogo(t, ["começo que a tela não mostra " + regiao + " CAUDA QUE NÃO FOI ESCRITA"]), false);
  assert.equal(caixaAltaSemDialogo(t, ["começo que a tela não mostra " + regiao]), true);
});

test("Claude com o marcador na primeira linha da tela e sem borda de cima: caixa alta sem diálogo só com o trecho escrito", () => {
  const t = tela("claude-marcador-linha0");
  assert.equal(caixaAltaSemDialogo(t), false);
  assert.equal(caixaAltaSemDialogo(t, ["começo que a tela não mostra " + regiaoDe(t)]), true);
});

/** A região de texto da tela (sem marcador, borda e rodapé) em uma linha só, como o leitor a compara. */
function regiaoDe(t: string): string {
  const linhas = t.split("\n");
  const fim = linhas.findIndex((l, k) => k > 5 && /^[\s]*[─━]{10,}/.test(l));
  return linhas.slice(0, fim < 0 ? linhas.length : fim).map((l) => l.replace(/^[\s│┃|]*[❯›]\s?/, "")).join("\n").replace(/\s+/g, " ").trim();
}

// O texto do pedido retido que a caixa do Codex mostra (a janela do fim dele), com um começo que a tela não mostra.
const retidoDoCodex = (t: string) => "começo que a tela não mostra\n" + t.split("\n").map((l, k) => (k === 0 ? l : l)).join("\n").replace(/^[\s│┃|]*[❯›]/m, "").replace(/\s+$/, "");

test("Codex com a caixa mais alta que a tela e sem rodapé: só vale se a região mostrar o fim do texto de um pedido retido", () => {
  const t = tela("codex-alto");
  assert.equal(caixaIdentificada(t), false);
  assert.equal(caixaAltaSemDialogo(t, [retidoDoCodex(t)]), true);
  assert.equal(caixaAltaSemDialogo(t), false, "sem pedido retido, sem rodapé não vale");
  assert.equal(caixaAltaSemDialogo(t, ["um texto qualquer que não é o da tela"]), false);
});

test("menu de tela cheia sem rodapé, com o marcador no topo, não é caixa alta mesmo com pedido retido", () => {
  const menu = ["› 1. Primeira opção do menu", ...Array.from({ length: 36 }, (_, k) => `  ${k + 2}. Opção número ${k + 2}`)].join("\n");
  assert.equal(caixaAltaSemDialogo(menu, ["texto do pedido retido que não está no menu"]), false);
  assert.equal(caixaAltaSemDialogo(menu), false);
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
