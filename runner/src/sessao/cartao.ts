// O texto que o cartão de permissão mostra. É montado aqui, já mascarado: a entrada bruta da ferramenta não entra no
// estado nem na lista de pedidos.
import { OCULTO, mascarar } from "../mascara.js";

export interface TextoDoCartao {
  titulo: string;
  comando: string;
  pasta: string;
}

const TITULO_MAX = 140;
const COMANDO_MAX = 8_000;
const PASTA_MAX = 500;
const GRANDE_DEMAIS = "(pedido grande demais para mostrar)";

// Bloco inteiro de chave privada, até o fim do texto se faltar o fecho: `mascarar` só conhece o cabeçalho. O nome do
// bloco vai em duas partes para este arquivo não parecer conter uma chave.
const PEM = "(?:[A-Z]+ )?PRIVATE " + "KEY-----";
const BLOCO_PEM = new RegExp(`-----BEGIN ${PEM}[\\s\\S]*?(?:-----END ${PEM}|$)`, "g");

const texto = (v: unknown): string => (typeof v === "string" ? v : "");
const umaLinha = (v: string): string => v.replace(/\s+/g, " ").trim();

/** `toolInput` null é o aviso do handler de que o pedido passou do tamanho que ele manda. */
export function textoDoCartao(ferramenta: string, toolInput: unknown, cwd: unknown, segredos: string[]): TextoDoCartao {
  // Máscara antes do corte: cortar primeiro deixaria metade de um segredo à mostra.
  const oculta = (v: string): string => mascarar(v.replace(BLOCO_PEM, OCULTO), segredos);
  const curto = (v: string, max: number): string => (v.length > max ? `${v.slice(0, max - 1)}…` : v);
  const cartao = (titulo: string, comando: string): TextoDoCartao => ({
    titulo: curto(umaLinha(oculta(titulo)), TITULO_MAX),
    comando: comando.length > COMANDO_MAX ? `${comando.slice(0, COMANDO_MAX)}… (cortado)` : comando,
    pasta: curto(oculta(texto(cwd)), PASTA_MAX),
  });
  if (toolInput === null) return cartao(ferramenta, GRANDE_DEMAIS);
  const i = (typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput : {}) as Record<string, unknown>;
  if (ferramenta === "Bash" && texto(i.command).trim()) {
    return cartao(texto(i.description).trim() || texto(i.command), oculta(texto(i.command)));
  }
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(ferramenta)) {
    const arquivo = texto(i.file_path) || texto(i.notebook_path) || "(arquivo não informado)";
    const titulo = `${ferramenta === "Write" ? "gravar" : "editar"} ${arquivo}`;
    const detalhe = Array.isArray(i.edits)
      ? `${i.edits.length} trocas`
      : typeof i.new_string === "string"
        ? `troca de ${texto(i.old_string).length} por ${i.new_string.length} caracteres`
        : `${(texto(i.content) || texto(i.new_source)).length} caracteres`;
    return cartao(titulo, oculta(`${titulo} (${detalhe})`));
  }
  // Cada texto é mascarado antes de virar JSON, que escaparia aspas e barras de um segredo.
  const json = JSON.stringify(i, (_chave, v: unknown) => (typeof v === "string" ? oculta(v) : v));
  return cartao(ferramenta, oculta(json));
}
