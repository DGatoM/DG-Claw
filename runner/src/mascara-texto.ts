// Máscara do texto que vai para uma tela de decisão (o cartão de permissão): os valores conhecidos do agente e as
// mesmas regras de web/lib/mascara.js. O runner publica esse texto antes de o Web mascarar, então as duas listas têm
// que ser iguais: mascara-texto.test.ts reprova se uma mudar sem a outra. A máscara do terminal (mascara.ts) é outra,
// porque trabalha em fluxo.
// É melhor esforço: um segredo que não está no cofre nem nesses formatos (`--senha-tal valor`, por exemplo) aparece.
import { OCULTO, trechosConhecidos } from "./mascara.js";

// O nome do bloco vai em duas partes para este arquivo não parecer conter uma chave.
const PEM = "(?:[A-Z]+ )?PRIVATE " + "KEY-----";

const PADROES: RegExp[] = [
  /sk-ant-api03-[A-Za-z0-9_-]{90,}/g,
  /sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}/g,
  /sk-proj-[A-Za-z0-9_-]{40,}/g,
  /sk-ant-[A-Za-z0-9_-]{20,}/g,
  /AIza[A-Za-z0-9_-]{35}/g,
  /ghp_[A-Za-z0-9]{36}/g,
  /github_pat_[A-Za-z0-9_]{22,}/g,
  /gho_[A-Za-z0-9]{36}/g,
  new RegExp(`-----BEGIN ${PEM}[\\s\\S]*?(?:-----END ${PEM}|$)`, "g"),
  /AKIA[A-Z0-9]{16}/g,
  /Bearer\s+[A-Za-z0-9._~+\/=-]{20,}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  /\b[a-z][a-z0-9+.\-]{0,20}:\/\/[^\s:/?#@'"<>]+:[^\s@/?#'"<>]+@[^\s'"<>]+/gi,
  /dgc_[A-Za-z0-9_-]{16,}/g,
  /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g,
];
const COOKIE = /\b((?:Set-)?Cookie[ \t]{0,20}:[ \t]{0,20})[^\r\n]+/gi;
const ATRIBUICAO = /((?:api[_-]?key|secret|token|passw(?:or)?d|senha|credential|auth)[A-Za-z0-9_.-]*["']?\s*[=:]\s*)(\[segredo oculto\]|"[^"\n]*"|'[^'\n]*'|[^\s"'&;|]+)/gi;

export const REGRAS: RegExp[] = [...PADROES, COOKIE, ATRIBUICAO];

/** Acha todos os trechos no texto original e só então troca, juntando os que se cruzam: trocar um por vez deixaria o
 *  primeiro `[segredo oculto]` quebrar o formato que a regra seguinte procura. */
export function mascararTexto(texto: string, conhecidos: Iterable<string>): string {
  const trechos = trechosConhecidos(texto, conhecidos);
  // Cookie e atribuição têm o nome no grupo 1, que continua à vista.
  for (const regra of REGRAS) {
    const temNome = regra === COOKIE || regra === ATRIBUICAO;
    for (const m of texto.matchAll(regra)) trechos.push([m.index + (temNome ? m[1].length : 0), m.index + m[0].length]);
  }
  trechos.sort((a, b) => a[0] - b[0]);
  let r = "";
  let fim = 0;
  for (const [de, ate] of trechos) {
    if (de >= fim) r += texto.slice(fim, de) + OCULTO;
    fim = Math.max(fim, ate);
  }
  return r + texto.slice(fim);
}
