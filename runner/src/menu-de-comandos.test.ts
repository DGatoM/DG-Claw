// O menu de sugestões que o Claude Code abre ABAIXO da caixa quando o texto dela começa com "/". As telas são as do Claude Code
// 2.1.358 em 120x200 com `tui: "default"`: o ❯ da caixa vem seguido de um espaço rígido (U+00A0) e o do menu fica recuado.
import test from "node:test";
import assert from "node:assert/strict";
import { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa, haDialogoNaTela } from "./sessao/telas.js";

const BORDA = "─".repeat(120);
const CLEAR = [
  "  ❯ /clear                      Start a new session with empty context; loops carry over, and the old one stays in",
  "                                /resume",
];
const tela = (naCaixa: string, abaixo: string[]) => ["  resposta anterior", "", BORDA, `❯\u00a0${naCaixa}`, BORDA, ...abaixo].join("\n") + "\n";
const NA_CAIXA = { provedor: "claude", linhaDoCursor: 3 };

const MENUS: Array<[string, string[]]> = [
  ["/clear", CLEAR],
  ["/compact", ["  ❯ /compact                    Free up context by summarizing the conversation so far", "    /autocompact                Set how full the context gets before auto-summarizing"]],
  ["/new", ["  ❯ /clear (new)                Start a new session with empty context; loops carry over, and the old one stays in", "                                /resume", "    /fork                       Copy this conversation into a new background session and keep working here"]],
  // A descrição de uma skill é texto livre e pode ter as frases de um diálogo.
  ["/zeta-aviso", ["  ❯ /zeta-aviso                 Do you want a report? yes, no exit. Press enter to confirm, esc to cancel. Texto livre", "                                bem comprido para quebrar em duas linhas no menu de comandos do terminal. (project)"]],
  // Um item com etiqueta alinha a continuação ao texto depois dela, e um nome comprido sem destaque pode aparecer cortado.
  ["/reset", ["  ❯ /clear (reset)              Start a new session with empty context; loops carry over, and the old one stays in", "                                /resume", "    /deep-research              [dynamic workflow] Deep research harness — fan-out web searches, fetch sources,", "                                                   adversarially verify claims, synthesize a cited report.", "    …torio-semanal-de-vendas-e-atendimento-da-loja  (beta) Monta o relatorio completo da semana"]],
  ["/clera", ["    /clear                      Start a new session with empty context; loops carry over, and the old one stays in", "                                /resume"]],
];

for (const [comando, menu] of MENUS) {
  test(`menu de comandos aberto abaixo da caixa: ${comando} é o texto da caixa, sem diálogo`, () => {
    const t = tela(comando, menu);
    assert.equal(caixaIdentificada(t, NA_CAIXA), true);
    assert.equal(estadoDaCaixa(t, comando, NA_CAIXA), "mesmo-texto");
    assert.equal(estadoDaCaixa(t, "/outro", NA_CAIXA), "indeterminada");
    assert.equal(caixaVaziaNaTela(t, NA_CAIXA), false);
    assert.equal(haDialogoNaTela(t, NA_CAIXA), false);
  });
}

test("menu de comandos: o que não é o menu da caixa de agora continua barrando o Enter", () => {
  const recusada = (t: string, ctx: { provedor: string; linhaDoCursor: number | null }, porque: string) => assert.equal(caixaIdentificada(t, ctx), false, porque);
  recusada(tela("/clear", CLEAR), { provedor: "claude", linhaDoCursor: 5 }, "cursor no menu, e não na caixa");
  recusada(tela("/clear", CLEAR), { provedor: "claude", linhaDoCursor: null }, "cursor desconhecido");
  recusada(tela("/clear", ["  ❯ Yes", "    No"]), NA_CAIXA, "menu de escolha, e não de comandos");
  recusada(tela("/clear", [...CLEAR, "  Do you want to proceed?", "  ❯ 1. Yes", "    2. No"]), NA_CAIXA, "diálogo logo depois do menu");
  recusada(tela("/clear", [...CLEAR, "", "  enter to confirm · esc to cancel"]), NA_CAIXA, "marca de diálogo depois do menu");
  recusada(tela("/clear", [...CLEAR, "      Do you want to proceed?", "      ❯ 1. Yes"]), NA_CAIXA, "diálogo recuado, fora da coluna da descrição");
  recusada(tela("/clear", [...CLEAR, " ".repeat(32) + "❯ 1. Yes"]), NA_CAIXA, "opção marcada, mesmo na coluna da descrição");
  recusada(tela("/cle", CLEAR), NA_CAIXA, "o item destacado é outro comando");
  recusada(tela("/new", CLEAR), NA_CAIXA, "o item destacado não mostra o apelido digitado");
  recusada(tela("/undefined", CLEAR), NA_CAIXA, "item destacado sem apelido");
  recusada(tela("/clear", [...CLEAR, " ".repeat(33) + "Press enter to confirm"]), NA_CAIXA, "aviso uma coluna à direita da descrição");
  recusada(tela("/clear", [...CLEAR, " ".repeat(31) + "Press enter to confirm"]), NA_CAIXA, "aviso uma coluna à esquerda da descrição");
  const comEtiqueta = ["  ❯ /deep-research              [dynamic workflow] Deep research harness"];
  recusada(tela("/deep-research", [...comEtiqueta, " ".repeat(32) + "Press enter to confirm"]), NA_CAIXA, "aviso na coluna da etiqueta, e não na do texto depois dela");
  assert.equal(caixaIdentificada(tela("/deep-research", [...comEtiqueta, " ".repeat(51) + "Press enter to confirm"]), NA_CAIXA), true, "controle: continuação na coluna do texto");
  recusada(tela("/rel", ["  ❯ …torio-semanal-de-vendas-e-atendimento-da-loja (rel)  Monta o relatorio"]), NA_CAIXA, "nome cortado, mesmo com o apelido digitado");
  // Tela real: só existia a skill "aplicar-pedido-de-compra-...", e digitar o fim do nome dela a destacou.
  recusada(
    tela("/pedido-de-compra-mensal-da-loja-principal-do-centro", ["  ❯ …-de-compra-mensal-da-loja-principal-do-centro  Descricao de"]),
    NA_CAIXA,
    "nome cortado não prova qual é o comando",
  );
  recusada(tela("apague tudo", CLEAR), NA_CAIXA, "o texto da caixa não é um comando");
  recusada(tela("/clear", ["", ...CLEAR]), NA_CAIXA, "o menu começa na linha seguinte à borda");
});
