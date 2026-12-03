import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { caixaMostraNossoTexto, caixaIdentificada, estadoDaCaixa } from "./sessao/telas.js";

// Telas reais do Claude Code 2.1.335 e do Codex 0.169 (PTY 120x40) capturadas durante uma colagem de muitas linhas, sem dado pessoal.
const tela = (nome: string) => fs.readFileSync(new URL(`../test/fixtures/telas/${nome}.txt`, import.meta.url), "utf8");

/** O texto que gerou as telas: um bloco repetido, cortado no tamanho pedido e terminado em ponto. */
function texto(n: number, base: string): string {
  let s = "";
  while (s.length < n) s += base;
  return s.slice(0, n - 1) + ".";
}
const BLOCO = "Ajuste o painel conforme a lista abaixo, com cuidado.\n- item de teste com acentuação e vírgulas\n\nSegundo parágrafo normal, explicando o contexto.\n";
const CURTAS = "- a\n";

test("Claude com a caixa mais alta que a tela: a borda de cima e o marcador saíram, e o fim do texto é reconhecido", () => {
  const t = tela("claude-alto");
  const esc = texto(2425, BLOCO);
  assert.equal(caixaIdentificada(t), false, "o leitor antigo não reconhece esta tela");
  assert.equal(caixaMostraNossoTexto(t, esc), "fim");
  assert.equal(estadoDaCaixa(t, esc), "mesmo-texto");
});

test("Claude com o marcador na primeira linha da tela e sem borda de cima: reconhece o texto inteiro", () => {
  const t = tela("claude-marcador-linha0");
  // A tela está um ou dois pedaços atrás do que foi escrito (1320 caracteres já aparecem).
  assert.equal(caixaMostraNossoTexto(t, texto(2425, BLOCO).slice(0, 1320)), "inteiro");
  assert.equal(caixaMostraNossoTexto(t, texto(2425, BLOCO).slice(0, 1200)), null, "um prefixo menor que o desenhado não é o texto da caixa");
});

test("Codex com a caixa mais alta que a tela e sem rodapé: reconhece o fim do texto", () => {
  const t = tela("codex-alto");
  const esc = texto(790, CURTAS);
  assert.equal(caixaIdentificada(t), false);
  assert.equal(caixaMostraNossoTexto(t, esc), "fim");
  assert.equal(estadoDaCaixa(t, esc), "mesmo-texto");
});

test("caixaMostraNossoTexto: texto de outra pessoa, ou com uma linha a mais ou a menos, não casa", () => {
  const claude = tela("claude-alto");
  const codex = tela("codex-alto");
  assert.equal(caixaMostraNossoTexto(claude, "outra mensagem qualquer, escrita por outra pessoa, bem diferente."), null);
  assert.equal(caixaMostraNossoTexto(claude, texto(2425, BLOCO) + "\nlinha a mais"), null);
  assert.equal(caixaMostraNossoTexto(codex, "alguma coisa que o dono escreveu no terminal"), null);
  // Uma linha estranha no meio da região desfaz o sufixo.
  const linhas = claude.split("\n");
  linhas[12] = "  uma linha que ninguém colou";
  assert.equal(caixaMostraNossoTexto(linhas.join("\n"), texto(2425, BLOCO)), null);
});

test("caixaMostraNossoTexto: o sufixo precisa ter ao menos 20 caracteres e a região ocupar a tela", () => {
  const curta = ["  - a", "  - a", "  - a", "  - a", "  -.", "", "──────", "  ⏵⏵ bypass permissions on (shift+tab to cycle)"].join("\n");
  assert.equal(caixaMostraNossoTexto(curta, "...\n- a\n- a\n- a\n- a\n-."), null);
  const claude = tela("claude-alto").split("\n");
  // Metade da tela vazia no topo: a região de cima deixa de ocupar a tela.
  const pouca = [...claude.slice(0, 5).map(() => ""), ...claude.slice(30)].join("\n");
  assert.equal(caixaMostraNossoTexto(pouca, texto(2425, BLOCO)), null);
});

test("caixaMostraNossoTexto: diálogo de permissão e menu com ❯ nunca casam, mesmo com o texto na tela", () => {
  const esc = texto(2425, BLOCO);
  const claude = tela("claude-alto");
  const comDialogo = claude + "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel\n";
  assert.equal(caixaMostraNossoTexto(comDialogo, esc), null);
  // Marca de diálogo na linha de rodapé, abaixo da caixa.
  const rodape = claude.replace(/ctrl\+g to edit in Vim/, "1. Yes, esc to cancel");
  assert.equal(caixaMostraNossoTexto(rodape, esc), null);
  const menu = ["Do you want to make this edit?", " ❯ 1. Yes", "   2. Yes, allow all edits", "   3. No, and tell Claude what to do differently", "", " Esc to cancel"].join("\n");
  assert.equal(caixaMostraNossoTexto(menu, esc), null);
  assert.equal(caixaMostraNossoTexto(menu, "1. Yes, allow all edits"), null, "menu não é texto, mesmo se alguém escrever as opções");
  assert.equal(caixaMostraNossoTexto(tela("codex-alto") + "\n  Press enter to confirm or esc to cancel\n", texto(790, CURTAS)), null);
});

test("caixaMostraNossoTexto: texto com uma linha que começa com ❯ ou tem 40 ou mais traços continua inteiro", () => {
  const esc = "primeira linha\n❯ segunda linha que começa com o marcador\n" + "─".repeat(50) + "\nlinha final do pedido";
  const t = ["╭" + "─".repeat(60) + "╮", "│ ❯ primeira linha", "│ ❯ segunda linha que começa com o marcador", "│ " + "─".repeat(50), "│ linha final do pedido", "╰" + "─".repeat(60) + "╯", "  ? for shortcuts"].join("\n");
  assert.equal(caixaMostraNossoTexto(t, esc), "inteiro");
  assert.equal(caixaMostraNossoTexto(t, "primeira linha"), null);
});
