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
  // Um nome comprido aparece cortado no começo, e a descrição pode começar com parênteses.
  ["/relatorio-semanal-de-vendas-e-atendimento-da-loja", ["  ❯ …torio-semanal-de-vendas-e-atendimento-da-loja  (beta) Monta o relatorio completo da semana com todos os numeros", "                                                    de vendas, atendimento e estoque da loja, e envia o resumo no fim…"]],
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
  recusada(tela("/apagar-relatorio-antigo", ["  ❯ …o-antigo  Apaga"]), NA_CAIXA, "nome cortado curto demais para comparar");
  recusada(tela("apague tudo", CLEAR), NA_CAIXA, "o texto da caixa não é um comando");
  recusada(tela("/clear", ["", ...CLEAR]), NA_CAIXA, "o menu começa na linha seguinte à borda");
});
