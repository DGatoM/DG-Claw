// Compactação automática nativa dos CLIs, ligada por padrão em toda sessão que o runner sobe.
//
// O Claude Code sem ajuste só compacta com a janela quase cheia (380 mil ou 980 mil, conforme a
// versão); o Codex, em 90% da janela dele. Aqui os dois passam a compactar perto de 150 mil tokens.
// O dono ajusta por DGCLAW_AUTO_COMPACTACAO_TOKENS (70000 a 1000000) ou desliga com "0" ou "off".
import fs from "node:fs";
import path from "node:path";
import { log } from "../logger.js";

export const TETO_AUTO_COMPACTACAO = 150_000;
export const VARIAVEL_AUTO_COMPACTACAO = "DGCLAW_AUTO_COMPACTACAO_TOKENS";
// O CLI do Claude tem piso de 100000 na janela; 70000 + 33000 (margem) já passa dele.
const MINIMO = 70_000;
const MAXIMO = 1_000_000;
/** A janela efetiva do Claude é a configurada menos ~20 mil de reserva para a saída (183000 vira 163000), e o
 *  gatilho fica ~13 mil abaixo da efetiva. O gatilho em ~150 mil foi calculado a partir da janela efetiva
 *  medida (163000, debug "autocompact: effectiveWindow"), por isso teto + 33000. */
const MARGEM_DO_CLAUDE = 33_000;

export interface AutoCompactacao {
  /** false quando o dono desligou ("0"/"off"): o runner não ajusta nada. */
  ligada: boolean;
  teto: number;
}

/** Lê o teto do ambiente do spawn. Valor inválido cai no padrão e avisa no log (sem ecoar o valor cru). */
export function lerAutoCompactacao(env: Record<string, string | undefined>, area: string): AutoCompactacao {
  const bruto = env[VARIAVEL_AUTO_COMPACTACAO]?.trim();
  if (bruto === undefined || bruto === "") return { ligada: true, teto: TETO_AUTO_COMPACTACAO };
  if (bruto === "0" || bruto.toLowerCase() === "off") return { ligada: false, teto: 0 };
  const n = Number(bruto);
  if (/^\d+$/.test(bruto) && Number.isSafeInteger(n) && n >= MINIMO && n <= MAXIMO) return { ligada: true, teto: n };
  log.aviso(
    area,
    `${VARIAVEL_AUTO_COMPACTACAO} tem um valor que não é um inteiro entre ${MINIMO} e ${MAXIMO} (nem "0" ou "off"); ` +
      `usando o padrão de ${TETO_AUTO_COMPACTACAO} tokens`,
  );
  return { ligada: true, teto: TETO_AUTO_COMPACTACAO };
}

/** O valor de CLAUDE_CODE_AUTO_COMPACT_WINDOW que faz o Claude compactar perto de `teto`. */
export function janelaDoClaude(teto: number): string {
  return String(teto + MARGEM_DO_CLAUDE);
}

/** Os argumentos do Codex para compactar perto de `teto`. */
export function argsDoCodex(teto: number): string[] {
  return ["-c", `model_auto_compact_token_limit=${teto}`];
}

const LIMITE_DE_LEITURA = 1024 * 1024;

export type LeituraDoDono =
  | { estado: "ausente" }
  | { estado: "conteudo"; texto: string }
  | { estado: "ilegivel"; motivo: string };

/**
 * Lê um arquivo de configuração do dono sem poder travar nem estourar a memória: abre sem bloquear (um FIFO
 * não prende o spawn), exige que o alvo seja arquivo regular (link é aceito, o dotfile é do mesmo usuário) e
 * lê no máximo 1 MiB. O motivo de "ilegivel" é um código curto, nunca conteúdo do arquivo.
 */
export function lerArquivoDoDono(arquivo: string): LeituraDoDono {
  let fd: number;
  try {
    fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch (err) {
    const codigo = (err as NodeJS.ErrnoException).code;
    return codigo === "ENOENT" ? { estado: "ausente" } : { estado: "ilegivel", motivo: codigo ?? "erro de leitura" };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { estado: "ilegivel", motivo: "não é um arquivo comum" };
    if (st.size > LIMITE_DE_LEITURA) return { estado: "ilegivel", motivo: "maior que 1 MiB" };
    const buf = Buffer.alloc(LIMITE_DE_LEITURA + 1);
    let lidos = 0;
    while (lidos < buf.length) {
      const n = fs.readSync(fd, buf, lidos, buf.length - lidos, null);
      if (n === 0) break;
      lidos += n;
    }
    if (lidos > LIMITE_DE_LEITURA) return { estado: "ilegivel", motivo: "maior que 1 MiB" };
    return { estado: "conteudo", texto: buf.subarray(0, lidos).toString("utf8") };
  } catch (err) {
    return { estado: "ilegivel", motivo: (err as NodeJS.ErrnoException).code ?? "erro de leitura" };
  } finally {
    fs.closeSync(fd);
  }
}

/** A pasta e cada ancestral dela, de baixo para cima, até a raiz. */
export function pastaEAncestrais(pasta: string): string[] {
  const achadas: string[] = [];
  let atual = path.resolve(pasta);
  for (;;) {
    achadas.push(atual);
    const pai = path.dirname(atual);
    if (pai === atual) return achadas;
    atual = pai;
  }
}

/** Caminhos do sistema que o runner confere; objeto mutável só para os testes isolarem do host. */
export const caminhosDoSistema = {
  claudeManagedSettings: "/etc/claude-code/managed-settings.json",
  claudeManagedSettingsD: "/etc/claude-code/managed-settings.d",
  codexConfig: "/etc/codex/config.toml",
};

const MAX_ARQUIVOS_DO_DIRETORIO = 50;

export type ListaDoDiretorio = { estado: "ok"; arquivos: string[] } | { estado: "ilegivel"; motivo: string };

/** Os `*.json` de uma pasta, em ordem, até 50. Pasta ausente é lista vazia; erro ou mais de 50 é "ilegivel". */
export function jsonsDaPasta(pasta: string): ListaDoDiretorio {
  let nomes: string[];
  try {
    nomes = fs.readdirSync(pasta);
  } catch (err) {
    const codigo = (err as NodeJS.ErrnoException).code;
    return codigo === "ENOENT" ? { estado: "ok", arquivos: [] } : { estado: "ilegivel", motivo: codigo ?? "erro de leitura" };
  }
  const jsons = nomes.filter((n) => n.endsWith(".json")).sort();
  if (jsons.length > MAX_ARQUIVOS_DO_DIRETORIO) return { estado: "ilegivel", motivo: `mais de ${MAX_ARQUIVOS_DO_DIRETORIO} arquivos .json` };
  return { estado: "ok", arquivos: jsons.map((n) => path.join(pasta, n)) };
}
