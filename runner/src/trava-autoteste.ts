// Confere, uma vez por versão dos arquivos instalados, que a trava de publicação instalada funciona (ver docs/TRAVA-DE-PUBLICACAO.md).
// Roda `node trava-conversa.js --autoteste`, que decide quatro chamadas de verdade em processos novos. Arquivo faltando,
// cortado ou gancho que não nega o que devia: não está funcionando, e o motivo sai com o que fazer.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ResultadoDoAutoteste { ok: boolean; motivo: string }

const PRAZO_MS = 30_000;
let confirmado: Map<string, ResultadoDoAutoteste> = new Map();

let doTeste: ((script: string) => ResultadoDoAutoteste) | null = null;

export function autotesteDaTrava(script: string): ResultadoDoAutoteste {
  if (doTeste) return doTeste(script);
  // O resultado vale enquanto o gancho e os módulos dele forem os mesmos arquivos: sumiu ou mudou, confere de novo.
  const chave = [script, ...["trava-publicar.js", "trava-dono.js"].map((n) => path.join(path.dirname(script), n))]
    .map((f) => { const st = fs.statSync(f, { throwIfNoEntry: false }); return st ? `${f}:${st.ino}:${st.size}:${st.mtimeMs}` : `${f}:ausente`; }).join("|");
  const antes = confirmado.get(chave);
  if (antes) return antes;
  const r = spawnSync(process.execPath, [script, "--autoteste"], { encoding: "utf8", timeout: PRAZO_MS });
  let resultado: ResultadoDoAutoteste;
  // Um arquivo cortado dentro de um comentário sai com 0 sem fazer nada: o que vale é a marca de ok que o autoteste imprime no fim.
  if (r.status === 0 && /autoteste da trava de publicação: ok/.test(r.stdout ?? "")) resultado = { ok: true, motivo: "" };
  else {
    const saida = (r.error ? r.error.message : r.stderr || "").trim().split("\n").filter((l) => /autoteste|Cannot find module|SyntaxError|Error/.test(l)).slice(0, 2).join(" ").slice(0, 400);
    resultado = {
      ok: false,
      motivo: `O autoteste da trava de publicação falhou em ${script} (${saida || `saiu com ${r.status ?? r.signal}`}). O runner instalado está incompleto ou desatualizado`,
    };
  }
  // Só o resultado bom fica guardado: uma falha pode ser só a máquina carregada, e a próxima sessão confere de novo.
  if (resultado.ok) confirmado.set(chave, resultado);
  return resultado;
}

/** Só para os testes: troca o autoteste por uma função própria (null devolve o de verdade). */
export function trocarAutotesteParaTeste(f: ((script: string) => ResultadoDoAutoteste) | null): void {
  doTeste = f;
}

/** Só para os testes: esquece o que já foi conferido. */
export function esquecerAutotestes(): void {
  confirmado = new Map();
}
