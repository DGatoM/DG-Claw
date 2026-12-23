// Máscara do texto que vai para uma tela de decisão (o cartão de permissão): os valores conhecidos do agente e as
// mesmas regras de web/lib/mascara.js. O runner publica esse texto antes de o Web mascarar, então as duas listas têm
// que ser iguais: mascara-texto.test.ts reprova se uma mudar sem a outra. A máscara do terminal (mascara.ts) é outra,
// porque trabalha em fluxo.
// É melhor esforço: um segredo que não está no cofre nem nesses formatos (`--senha-tal valor`, por exemplo) aparece.
import { OCULTO, mascararConhecidos } from "./mascara.js";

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
// Entre aspas o valor acaba na aspa que fecha o argumento (seguida de espaço ou fim, e sem escape): o resto da linha é
// comando, e quem aprova precisa vê-lo. Na dúvida, esconde até o fim da linha.
const COOKIE_ENTRE_ASPAS = /(["'])((?:Set-)?Cookie[ \t]{0,20}:[ \t]{0,20})(?:\\[^\r\n]|(?!\1(?:\s|$))[^\r\n\\])+/gi;
const COOKIE = /(?<!["'])\b((?:Set-)?Cookie[ \t]{0,20}:[ \t]{0,20})[^\r\n]+/gi;
const ATRIBUICAO = /((?:api[_-]?key|secret|token|passw(?:or)?d|senha|credential|auth)[A-Za-z0-9_.-]*["']?\s*[=:]\s*)(\[segredo oculto\]|"[^"\n]*"|'[^'\n]*'|[^\s"'&;|]+)/gi;

export const REGRAS: RegExp[] = [...PADROES, COOKIE_ENTRE_ASPAS, COOKIE, ATRIBUICAO];

export function mascararTexto(texto: string, conhecidos: Iterable<string>): string {
  // Os valores conhecidos saem primeiro: um padrão que casasse só um pedaço deles deixaria o resto à mostra.
  let r = mascararConhecidos(texto, conhecidos);
  for (const p of PADROES) r = r.replace(p, OCULTO);
  return r.replace(COOKIE_ENTRE_ASPAS, `$1$2${OCULTO}`).replace(COOKIE, `$1${OCULTO}`).replace(ATRIBUICAO, `$1${OCULTO}`);
}
