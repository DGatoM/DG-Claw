// O texto que o cartão de permissão mostra. É montado aqui, já mascarado: a entrada bruta da ferramenta não entra no
// estado nem na lista de pedidos.
import { mascararTexto } from "../mascara-texto.js";

export interface TextoDoCartao {
  titulo: string;
  comando: string;
  pasta: string;
  /** O cartão diz o que vai acontecer? Se não, só o dono decide. */
  completo: boolean;
  /** O cartão mostra exatamente o que vai acontecer, sem nada oculto? Sem isso, quem não é o dono não decide o pedido de um card. */
  inteiro: boolean;
}

const TITULO_MAX = 140;
const COMANDO_MAX = 8_000;
const PASTA_MAX = 500;
const FORA_DO_SANDBOX = "(executar fora do sandbox)\n";
/** Controle, invisível, bidirecional e espaço que não é o comum: o que se lê na tela pode não ser o que roda. */
const ENGANA_O_OLHO = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Pasta que a tela mostra sem ambiguidade: absoluta, sem quebra nem tabulação, sem espaços dobrados nem nas pontas. */
const PASTA_SEM_DUVIDA = /^(?!.*  )(?!.* $)\/[^\n\r\t]*$/;

type Tipos = Record<string, "string" | "number" | "boolean">;
const CAMPOS_DO_BASH: Tipos = { command: "string", description: "string", timeout: "number", run_in_background: "boolean", dangerouslyDisableSandbox: "boolean" };
const CAMPOS_DO_READ: Tipos = { file_path: "string", offset: "number", limit: "number", pages: "string" };
const conhecido = (tipos: Tipos, campo: string, v: unknown): boolean => Object.hasOwn(tipos, campo) && typeof v === tipos[campo];

const texto = (v: unknown): string => (typeof v === "string" ? v : "");
const umaLinha = (v: string): string => v.replace(/\s+/g, " ").trim();

export function textoDoCartao(ferramenta: string, toolInput: unknown, cwd: unknown, segredos: string[]): TextoDoCartao {
  // Máscara antes do corte: cortar primeiro deixaria metade de um segredo à mostra.
  const oculta = (v: string): string => mascararTexto(v, segredos);
  const curto = (v: string, max: number): string => (v.length > max ? `${v.slice(0, max - 1)}…` : v);
  const pasta = oculta(texto(cwd));
  const cartao = (titulo: string, comando: string): TextoDoCartao => ({
    titulo: curto(umaLinha(oculta(titulo)), TITULO_MAX),
    comando: comando.length > COMANDO_MAX ? `${comando.slice(0, COMANDO_MAX)}… (cortado)` : comando,
    pasta: curto(pasta, PASTA_MAX),
    completo: comando.length <= COMANDO_MAX && pasta.length <= PASTA_MAX,
    inteiro: false,
  });
  /** `inteiro`: nada cortado, nada escondido pela máscara, nenhum caractere que engane e nenhum campo fora do cartão. */
  const conferido = (c: TextoDoCartao, tipos: Tipos, entrada: Record<string, unknown>, crus: string[]): TextoDoCartao => ({
    ...c,
    inteiro: c.completo
      && Object.entries(entrada).every(([campo, v]) => conhecido(tipos, campo, v))
      && [...crus, texto(cwd)].every((v) => oculta(v) === v && !ENGANA_O_OLHO.test(v))
      && PASTA_SEM_DUVIDA.test(texto(cwd)),
  });
  const i = (typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput : {}) as Record<string, unknown>;
  if (ferramenta === "Bash" && texto(i.command).trim()) {
    // Vem na frente para nunca cair no corte: aprovar assim libera mais do que o mesmo comando confinado.
    const alcance = (i.dangerouslyDisableSandbox === true ? FORA_DO_SANDBOX : "")
      + (i.run_in_background === true ? "(em segundo plano)\n" : "")
      + (typeof i.timeout === "number" ? `(prazo de ${i.timeout / 1000} s)\n` : "");
    const c = cartao(texto(i.description).trim() || texto(i.command), alcance + oculta(texto(i.command)));
    return conferido(c, CAMPOS_DO_BASH, i, [texto(i.command), texto(i.description)]);
  }
  if (ferramenta === "Read" && texto(i.file_path).trim()) {
    // O caminho vem primeiro, qualquer que seja a ordem dos campos na entrada.
    const outros = Object.entries(i).filter(([campo]) => campo !== "file_path")
      .map(([campo, v]) => (conhecido(CAMPOS_DO_READ, campo, v) ? `${campo}: ${String(v)}` : `${curto(umaLinha(campo), 80)}: (valor não mostrado)`));
    const c = cartao(`ler ${texto(i.file_path)}`, oculta(["Read", texto(i.file_path), ...outros].join("\n")));
    // Caminho com trecho escondido não diz qual arquivo é: sem o cartão inteiro, só o dono decide, na principal também.
    const r = conferido(c, CAMPOS_DO_READ, i, [texto(i.file_path), texto(i.pages)]);
    // Uma quebra ou tabulação no caminho se confundiria com os parâmetros da leitura, que vão um por linha.
    const inteiro = r.inteiro && !/[\n\r\t]/.test(texto(i.file_path) + texto(i.pages));
    return { ...r, inteiro, completo: inteiro };
  }
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(ferramenta)) {
    const arquivo = texto(i.file_path) || texto(i.notebook_path) || "(arquivo não informado)";
    const titulo = `${ferramenta === "Write" ? "gravar" : "editar"} ${arquivo}`;
    const detalhe = Array.isArray(i.edits)
      ? `${i.edits.length} trocas`
      : typeof i.new_string === "string"
        ? `troca de ${texto(i.old_string).length} por ${i.new_string.length} caracteres`
        : `${(texto(i.content) || texto(i.new_source)).length} caracteres`;
    const modo = i.replace_all === true || (Array.isArray(i.edits) && i.edits.some((e) => e?.replace_all === true))
      ? ", todas as ocorrências"
      : ferramenta === "NotebookEdit"
        ? `, ${{ delete: "exclui", insert: "insere" }[texto(i.edit_mode)] ?? "troca"} a célula ${curto(umaLinha(oculta(texto(i.cell_id))), 80) || "do início"}`
        : "";
    return cartao(titulo, oculta(`${titulo} (${detalhe}${modo})`));
  }
  // Das outras ferramentas (as de MCP, por exemplo) não se sabe qual campo guarda um segredo: vão os nomes dos campos e, à
  // vista, só o plano (da ferramenta nativa) e o site da URL, porque o caminho dela também pode ser um segredo (webhook).
  const linhas = Object.entries(i).map(([campo, v]) => {
    if (ferramenta === "ExitPlanMode" && campo === "plan" && typeof v === "string") return v;
    const url = campo === "url" ? siteDa(texto(v)) : "";
    return `${curto(umaLinha(campo), 80)}: ${url || "(valor não mostrado)"}`;
  });
  return { ...cartao(ferramenta, oculta([ferramenta, ...linhas].join("\n"))), completo: false };
}

function siteDa(v: string): string {
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) ? u.origin : "";
  } catch { return ""; }
}
