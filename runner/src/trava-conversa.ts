// A trava da conversa: hook `PreToolUse` do Claude Code (e do Codex, com `--motor codex`). É um arquivo
// compilado do runner (dist/trava-conversa.js), referenciado direto pelo settings e pelo hooks.json: fica na
// pasta do aplicativo, que o agente não consegue gravar. Só o log vai para a pasta de estado (`--log`).
//
// O defeito que ela cobre: o runner só digita a mensagem do dono quando o agente está ocioso. Todo comando em
// primeiro plano (uma espera com sleep, uma instalação, um build) deixa a mensagem do dono "na fila" até acabar.
// A regra "Sempre livre para conversar" já está escrita no prompt, e mesmo assim, num agente real, sobraram
// dezenas de comandos de mais de 60 s em primeiro plano. Este hook nega a chamada, com o motivo e o jeito
// certo de refazer.
//
// Dois modos:
//   completo   (sessão principal): regras de duração e de autorreinício.
//   reinício   (card, subagente; `--so-reinicio`, ou DGCLAW_TRAVA_CONVERSA=reinicio no Codex): só as regras de
//              autorreinício (`dgclaw atualizar`, `dgclaw restaurar` e o `systemctl` do dgclaw-admin reiniciam o Admin e
//              matariam o próprio processo). Card e subagente podem esperar à vontade.
//
// Invariantes que não podem ser perdidas numa futura edição:
//   1. SEMPRE sai com código 0 (a única exceção é `--autoteste`, que sai com 1 se a trava não funciona). Erro, entrada
//      estranha ou exceção deixam a chamada passar (falha aberta), menos quando a chamada parece publicar: aí nega.
//   2. Nunca segura a chamada por mais de ~3s (cinto de segurança armado antes de qualquer leitura).
//   3. Nunca grava o texto do comando no log (pode ter segredo). O log leva só a regra que negou.
//   4. Não é um parser de shell: ignora o que está entre aspas e dentro de heredoc, o quanto isso é simples.
//      Quem quiser enganar a trava consegue; ela existe para o descuido, não para o adversário.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { acharPublicacao, analisarMcp, dividirSubstituicoes, PARECE_PUBLICAR, type Publicacao } from "./trava-publicar.js";
import { origemDoTurno } from "./trava-dono.js";

// `--autoteste`: confere que o gancho instalado funciona de verdade, antes de qualquer sessão confiar nele. Roda a
// decisão real, em processos novos deste mesmo arquivo, para quatro chamadas: um push na main e um `gh pr merge` têm de
// ser negados, um push em agente/<nome> e a ferramenta MCP de merge conforme a regra. Sai com 0 só se os quatro baterem.
// Se este arquivo, o trava-dono.js ou o trava-publicar.js faltarem ou estiverem cortados, o node nem chega aqui e sai
// com erro, que quem chama trata como falha. Fica ANTES do relógio de 3 s, que sairia com 0.
if (process.argv.includes("--autoteste")) process.exit(autotestar());

function autotestar(): number {
  const eu = fileURLToPath(import.meta.url);
  const bash = (command: string) => ({ tool_name: "Bash", tool_input: { command } });
  const casos: Array<[string, Record<string, unknown>, boolean]> = [
    ["git push na main", bash("git push origin main"), true],
    ["git push em agente/autoteste", bash("git push -u --no-follow-tags --no-recurse-submodules origin HEAD:refs/heads/agente/autoteste"), false],
    ["gh pr merge", bash("gh pr merge 1"), true],
    ["merge de pull request pelo MCP", { tool_name: "mcp__github__merge_pull_request", tool_input: {} }, true],
  ];
  const falhas: string[] = [];
  for (const [nome, ev, deveNegar] of casos) {
    const r = spawnSync(process.execPath, [eu, "--so-reinicio"], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", ...ev }),
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, DGCLAW_TRAVA_CONVERSA: "", DGCLAW_TRAVA_PUBLICAR: "", DGCLAW_TRAVA_SO_PUBLICAR: "" },
    });
    let negou = false;
    try { negou = JSON.parse(r.stdout || "{}").hookSpecificOutput?.permissionDecision === "deny"; } catch { /* saída ilegível: conta como não negou */ }
    if (r.status !== 0 || negou !== deveNegar) falhas.push(`${nome}: esperava ${deveNegar ? "negar" : "liberar"} e ${r.status !== 0 ? `o gancho saiu com ${r.status ?? r.signal}` : negou ? "negou" : "liberou"}`);
  }
  if (falhas.length) {
    process.stderr.write(`O autoteste da trava de publicação falhou (${falhas.join("; ")}). O que fazer: atualizar o DG Claw e reconstruir o runner (npm run build na pasta runner), e recriar o agente.\n`);
    return 1;
  }
  process.stdout.write("autoteste da trava de publicação: ok\n");
  return 0;
}

// Cinto de segurança, armado ANTES de qualquer leitura e SEM unref: ele precisa conseguir matar o processo.
let recebido = "";
let decidido = false;
setTimeout(() => { negarSemAnalise(); process.exit(0); }, 3000);

// O gancho não conseguiu decidir (prazo, entrada cortada ou erro). Se o que chegou parece publicar, a chamada espera; o resto passa,
// para uma falha aqui nunca parar o trabalho comum do agente.
function negarSemAnalise(): void {
  if (decidido || publicarSozinho || !(PARECE_PUBLICAR.test(recebido) || recebido.includes("mcp__"))) return;
  decidido = true;
  fs.writeSync(1, JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Segurei esta chamada: ela parece publicar e a trava de publicação não conseguiu analisá-la agora. Tente de novo; se repetir, conte ao dono." },
  }));
  registrar("negou", "regra=publicar-erro sem análise");
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const codex = arg("--motor") === "codex";
const arquivoDeLog = arg("--log");
// O provedor e a autenticação da sessão, para a orientação de abrir um card sair com os valores certos. No Claude vêm
// por argumento; no Codex, o hooks.json é do agente inteiro e vêm pelo ambiente de cada sessão.
const provedorDaSessao = ["claude", "codex"].includes(arg("--provedor") ?? process.env.DGCLAW_TRAVA_PROVEDOR ?? "") ? (arg("--provedor") ?? process.env.DGCLAW_TRAVA_PROVEDOR)! : "claude";
const authDaSessao = ["assinatura", "api", "token"].includes(arg("--auth") ?? process.env.DGCLAW_TRAVA_AUTH ?? "") ? (arg("--auth") ?? process.env.DGCLAW_TRAVA_AUTH)! : "assinatura";

// No Codex o hook está no hooks.json do agente inteiro (principal e cards). O runner diz o modo de cada sessão
// pela variável; sem ela, o hook não faz nada.
let soReinicio = process.argv.includes("--so-reinicio");
if (codex) {
  const v = process.env.DGCLAW_TRAVA_CONVERSA;
  if (v === "reinicio") soReinicio = true;
  else if (v !== "1") process.exit(0);
}

// `travaConversa: false` no descritor desliga só as regras de duração: a regra de publicar continua. No Claude vem por argumento;
// no Codex, pela variável que o runner põe no ambiente de cada sessão.
const soPublicar = codex ? process.env.DGCLAW_TRAVA_SO_PUBLICAR === "1" : process.argv.includes("--so-publicar");

// O agente está liberado para publicar sozinho (`publicarSozinho` no runner.json, gravado só pelo Admin). No Claude vem
// por argumento; no Codex, pela variável que o runner põe no ambiente de cada sessão (e apaga antes, para o agente não
// a herdar de fora).
const publicarSozinho = codex ? process.env.DGCLAW_TRAVA_PUBLICAR === "1" : process.argv.includes("--publicar-sozinho");

const TETO_LOG = 256 * 1024;

function diagnostico(err: unknown): string {
  const nome = err && (err as object).constructor && (err as object).constructor.name ? (err as object).constructor.name : "Error";
  const codigo = (err as { code?: unknown } | null)?.code;
  return typeof codigo === "string" ? nome + " " + codigo : nome;
}

// Uma linha por decisão. Nunca recebe o texto do comando. O arquivo abre sem seguir link simbólico e sem bloquear
// (um FIFO sem leitor travaria o hook), e só recebe a linha se for um arquivo comum.
function registrar(decisao: string, detalhe: string): void {
  if (!arquivoDeLog) return;
  let fd = -1;
  try {
    try {
      const l = fs.lstatSync(arquivoDeLog);
      if (l.isFile() && l.size > TETO_LOG) fs.renameSync(arquivoDeLog, arquivoDeLog + ".1");
    } catch { /* ainda não existe */ }
    const c = fs.constants;
    fd = fs.openSync(arquivoDeLog, c.O_WRONLY | c.O_APPEND | c.O_CREAT | c.O_NOFOLLOW | c.O_NONBLOCK, 0o600);
    if (!fs.fstatSync(fd).isFile()) return;
    fs.writeSync(fd, new Date().toISOString() + " " + decisao + " | " + detalhe + "\n");
  } catch {
    // O log é só para explicar: falha ao gravá-lo nunca atrapalha o agente.
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch { /* já fechado */ } }
  }
}

function lerStdin(tetoMs: number): Promise<string> {
  return new Promise((resolve) => {
    let dados = "";
    let feito = false;
    const fim = () => { if (!feito) { feito = true; resolve(dados); } };
    const t = setTimeout(fim, tetoMs);
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { dados += c; recebido = dados; });
      process.stdin.on("end", () => { clearTimeout(t); fim(); });
      process.stdin.on("error", () => { clearTimeout(t); fim(); });
    } catch { clearTimeout(t); fim(); }
  });
}

// Tira do texto o que não é comando: o corpo de heredoc, o que está entre aspas e os comentários.
function limpar(cmd: string): string {
  let c = cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n");
  c = c.replace(/'[^']*'/g, "''");
  c = c.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""');
  c = c.replace(/(^|\s)#[^\n]*/g, "$1");
  return c;
}

// Divide a chamada em comandos (; & | e quebra de linha FORA de aspas), sem heredoc e sem comentário, e tira as aspas
// dos argumentos: o valor entre aspas continua valendo ("systemctl restart 'dgclaw-admin'"), mas uma unidade de um
// comando não se mistura com o verbo de outro.
const NEUTRO = "\u0001";
function comandosDe(cmd: string): string[] {
  const t = cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n");
  const saida: string[] = [];
  let atual = "";
  let aspa = "";
  // Espaço dentro de aspas, ou escapado, vira um caractere neutro (não branco): "a --simular b" continua sendo UM argumento
  // e a opção só conta quando ocupa um argumento próprio.
  const neutro = (ch: string) => (ch === " " || ch === "\t" ? NEUTRO : ch);
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (aspa) {
      if (ch === aspa) aspa = "";
      else if (ch === "\\" && aspa === '"' && i + 1 < t.length) atual += neutro(t[++i]);
      else atual += neutro(ch);
    } else if (ch === "\\" && i + 1 < t.length && (t[i + 1] === " " || t[i + 1] === "\t")) atual += NEUTRO, i++;
    else if (ch === "'" || ch === '"') aspa = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(t[i - 1]))) { while (i + 1 < t.length && t[i + 1] !== "\n") i++; }
    else if (ch === ";" || ch === "&" || ch === "|" || ch === "\n") { saida.push(atual); atual = ""; }
    else atual += ch;
  }
  saida.push(atual);
  return saida.map((x) => x.trim()).filter(Boolean);
}

// Começo de um comando: início do texto ou depois de ; & | ( ou quebra de linha, com prefixos comuns na frente.
const PREFIXO = /(?:^|[;&|(\n])\s*(?:(?:sudo|exec|nohup|time|env|timeout\s+\S+)\s+(?:-\S+\s+)*|[A-Za-z_]\w*=\S*\s+|(?:!|then|do|else|elif|if|while|until)\s+)*/.source;
const INICIO = PREFIXO + /(?:\S*\/)?/.source;
const cmdRe = (corpo: RegExp, flags = "m") => new RegExp(INICIO + corpo.source, flags);

// -h é ajuda na CLI e no install.sh, como --ajuda e --help.
const SEGUROS_ATUALIZAR = /(^|\s)(?:--(?:segundo-plano|simular|checar|parecer|aviso|ajuda|help|ensaio)(?:\s|=|$)|-h(?:\s|$))/;
const SEGUROS_INSTALL = /(^|\s)(?:--(?:simular|ajuda|help|ensaio)(?:\s|=|$)|-h(?:\s|$))/;
const SO_CONSULTA = /(^|\s)(?:--(?:simular|checar|parecer|aviso|ajuda|help|ensaio)(?:\s|=|$)|-h(?:\s|$))/;

function segundosDeSleep(c: string): number {
  const r = cmdRe(/sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?=\s|;|&|\||$)/, "gm");
  const mult: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };
  let total = 0;
  let m: RegExpExecArray | null;
  while ((m = r.exec(c)) !== null) total += parseFloat(m[1]) * mult[m[2]];
  return total;
}

// O pedido vai por --pedido-arquivo, num arquivo criado com a ferramenta de escrita (nunca por shell, nem por heredoc: um
// delimitador no meio do texto executaria o resto) na pasta privada (700) .dgclaw do workspace da sessão, com nome único.
// --espera-turno 0 devolve a conversa na hora; o aceite do card se confere depois com dgclaw-card estado.
const PASTA_PRIVADA = (process.env.DGCLAW_WORKSPACE && path.isAbsolute(process.env.DGCLAW_WORKSPACE) ? process.env.DGCLAW_WORKSPACE : "<a pasta de trabalho da sua sessão>") + "/.dgclaw";
const EXEMPLO_CARD = `1) Grave o pedido, autossuficiente, com a ferramenta de escrita (nunca por shell) em ${PASTA_PRIVADA}/pedido-<nome único>.md (se não conseguir gravar ali, rode o trabalho em segundo plano ou combine com o dono; nunca grave o pedido numa pasta publicada)\n2) dgclaw-card abrir --provedor ${provedorDaSessao} --auth ${authDaSessao} --titulo "<título curto>" --pedido-arquivo ${PASTA_PRIVADA}/pedido-<nome único>.md --monitor --entregue "<como saber que terminou>" --espera-turno 0\n3) Confira o aceite com dgclaw-card estado <id> e apague o arquivo do pedido (rm).`;
const CARD_BG = codex
  ? "Abra um card (com o provedor da sua própria sessão) e siga conversando, que o monitor avisa quando terminar:\n" + EXEMPLO_CARD
  : "Rode com run_in_background=true e confira o resultado depois, ou, se for demorar, abra um card (com o provedor da sua própria sessão) e siga conversando:\n" + EXEMPLO_CARD;

const LIMITE_COMANDO = 10000;
type Negativa = { regra: string; motivo: string; extra?: string };
interface EntradaBash { command?: unknown; timeout?: unknown }

// Todo `dgclaw atualizar` da chamada é avaliado, um por um.
// Devolve a negativa e se algum atualizar foi despachado com --segundo-plano.
function avaliarReinicio(cmd: string, completo: boolean): { negativa: Negativa | null; despachado: boolean } {
  let despachado = false;
  const atualizar = cmdRe(/dgclaw\s+(?:-\S+\s+)*atualizar\b.*/);
  for (const x of comandosDe(cmd)) {
    const m = atualizar.exec(x);
    if (!m) continue;
    if (!SEGUROS_ATUALIZAR.test(m[0])) {
      return { despachado, negativa: { regra: "atualizar", motivo: "O dgclaw atualizar reinicia você no meio do comando, então não pode rodar em primeiro plano nem em segundo plano do Bash. Avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano. Confira o resultado depois." } };
    }
    if (/(^|\s)--segundo-plano(\s|$)/.test(m[0])) {
      // A atualização de verdade derruba a sessão que a dispara: só a conversa principal a despacha. Card e subagente
      // ficam com consulta e simulação.
      if (!completo && !SO_CONSULTA.test(m[0])) {
        return { despachado, negativa: { regra: "atualizar-card", motivo: "A atualização de verdade reinicia o Admin e derruba esta sessão no meio do trabalho. Termine o que está fazendo e devolva esta etapa à conversa principal, que roda: sudo dgclaw atualizar <opções> --segundo-plano. Aqui só valem a consulta e a simulação (--checar, --simular, --parecer, --aviso)." } };
      }
      despachado = true;
    }
  }
  // A exceção do timeout só vale se o despacho for o único comando da chamada (um `cd` antes não conta).
  if (despachado) {
    despachado = comandosDe(cmd).filter((x) => !/^cd(\s|$)/.test(x)).length === 1;
  }

  // `dgclaw restaurar` real agenda o reinício do Admin no fim e derruba a sessão que o disparou. Não há receita para
  // contornar: quem restaura é o dono, no terminal do servidor. Opções globais antes do subcomando (--ensaio, -h) valem.
  const restaurar = cmdRe(/(?:systemd-run\s+(?:\S+\s+)*?(?:\S*\/)?)?(?:\$\(command -v dgclaw\)|dgclaw)\)?\s+(?:-\S+\s+)*restaurar\b.*/);
  for (const x of comandosDe(cmd)) {
    const r = restaurar.exec(x);
    if (r && !SO_CONSULTA.test(r[0])) {
      return { despachado, negativa: { regra: "restaurar", motivo: "A restauração de verdade reinicia o Admin e derruba esta sessão no meio do comando. Ela deve ser rodada pelo dono, no terminal do servidor, ou combinada com ele antes. Aqui só vale a simulação: dgclaw restaurar <pasta-do-backup> --simular." } };
    }
  }

  // Parar ou reiniciar o serviço do Admin por dentro de uma sessão do Admin mata o próprio processo. Verbo e unidade
  // são comparados dentro do MESMO comando, com o valor entre aspas preservado.
  const reiniciaAdmin = cmdRe(/systemctl\s+(?:-\S+\s+)*(?:stop|restart|try-restart|reload-or-restart|kill)\s+(?:\S+\s+)*?dgclaw-admin(?:\.service)?(?=\s|$)/);
  if (comandosDe(cmd).some((x) => reiniciaAdmin.test(x))) {
    return { despachado, negativa: { regra: "systemctl-admin", motivo: "Parar ou reiniciar o dgclaw-admin por aqui mata você e os cards no meio do comando. Para atualizar, avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano. Para só reiniciar, peça ao dono que faça pelo servidor." } };
  }

  return { negativa: null, despachado };
}

// `tail -f`, `tail -F`, `journalctl -f` e `--follow`, olhando os argumentos de cada comando (uma passagem simples por
// token, sem expressão regular que possa retroceder).
function seguindoLog(cmd: string): boolean {
  for (const x of comandosDe(cmd)) {
    const t = x.split(/\s+/);
    const i = t.findIndex((k) => ["tail", "journalctl"].includes(k.slice(k.lastIndexOf("/") + 1)));
    if (i < 0) continue;
    const journal = t[i].endsWith("journalctl");
    for (const k of t.slice(i + 1)) {
      if (k.startsWith("--")) { if (k === "--follow" || (!journal && k.startsWith("--follow"))) return true; continue; }
      if (k.length > 1 && k[0] === "-" && /^[A-Za-z0-9]+$/.test(k.slice(1)) && (journal ? /^[A-Za-z]+$/.test(k.slice(1)) && k.includes("f") : /[fF]/.test(k))) return true;
    }
  }
  return false;
}

// `npm ci`, `npm install` e `npm run build`, com opções antes do subcomando (`npm --prefix runner ci`): um token que vem
// depois de uma opção sem `=` pode ser o valor dela. Passagem única pelos tokens.
const NPM = cmdRe(/npm(?=\s|$)(.*)/);
function npmLongo(cmd: string): boolean {
  for (const x of comandosDe(cmd)) {
    const m = NPM.exec(x);
    if (!m) continue;
    const t = m[1].split(/\s+/).filter(Boolean);
    let valorPendente = false;
    for (let i = 0; i < t.length; i++) {
      const k = t[i];
      if (k.startsWith("-")) { valorPendente = !k.includes("="); continue; }
      if (/^(?:ci|install)\b/.test(k) || (k === "run" && /^build\b/.test(t[i + 1] ?? ""))) return true;
      if (valorPendente) { valorPendente = false; continue; }
      break;
    }
  }
  return false;
}

// Devolve a negativa ou null. "bg" diz se a chamada já pediu segundo plano.
function avaliarBash(entrada: EntradaBash, bg: boolean, completo: boolean): Negativa | null {
  const bruto = typeof entrada.command === "string" ? entrada.command : "";
  // Só os primeiros LIMITE_COMANDO caracteres são avaliados (a decisão tem de caber no prazo do hook), e a continuação
  // de linha (barra + quebra) é juntada antes de tudo, como o shell faz.
  const cmd = bruto.slice(0, LIMITE_COMANDO).replace(/\\\r?\n/g, "");
  // O que passa do limite não é avaliado, e ali poderia haver um reinício escondido: a chamada é recusada em qualquer sessão.
  if (bruto.length > LIMITE_COMANDO) {
    return { regra: "comando-longo", motivo: `Comando longo demais para conferir (mais de ${LIMITE_COMANDO} caracteres). Divida em comandos menores, ou grave os passos num script com a ferramenta de escrita e rode só o script.` };
  }
  if (!cmd.trim()) return null;
  const c = limpar(cmd);

  // Estas reiniciam o dgclaw-admin: um subagente, um card ou um Bash em segundo plano morreriam junto.
  const r = avaliarReinicio(cmd, completo);
  if (r.negativa) return r.negativa;
  if (!completo || bg) return null;

  if (/\bdgclaw-card\s+esperar\b/.test(c)) {
    const id = /\bdgclaw-card\s+esperar\s+([A-Za-z0-9][\w.-]*)/.exec(c)?.[1];
    return { regra: "card-esperar", motivo: "Não use dgclaw-card esperar: ele prende a conversa até o card acabar. " + (id
      ? `O card ${id} já existe, então não repita o trabalho em outro. Veja como ele está com dgclaw-card estado ${id} e leia o que ele já fez com dgclaw-card ler ${id} --n 20. Se ainda não houver monitor nele, ligue com dgclaw-monitor add ${id} --entregue "<como saber que terminou>", que avisa quando ele acabar, e siga conversando.`
      : 'Com o id do card que você abriu, veja como ele está com dgclaw-card estado <id> e leia o que ele já fez com dgclaw-card ler <id> --n 20. Se ainda não houver monitor nele, ligue com dgclaw-monitor add <id> --entregue "<como saber que terminou>", que avisa quando ele acabar, e siga conversando.') };
  }
  const timeout = typeof entrada.timeout === "number" ? entrada.timeout : 0;
  // O despacho com --segundo-plano devolve na hora (a CLI entrega a atualização ao systemd): o timeout não vale.
  if (timeout > 60000 && !r.despachado) {
    return { regra: "timeout", motivo: "Comando em primeiro plano com timeout acima de 60 s prende a conversa com o dono. " + CARD_BG };
  }
  if (cmdRe(/sleep\s+\S/).test(c) && /\b(while|until|for)\b/.test(c)) {
    return { regra: "laco-sleep", motivo: "Laço com sleep em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }
  if (segundosDeSleep(c) >= 20) {
    return { regra: "sleep", motivo: "Esperar 20 s ou mais com sleep em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }
  if (seguindoLog(cmd) || cmdRe(/watch\s/).test(c)) {
    return { regra: "seguir-log", motivo: "Acompanhar um log ou comando sem fim (tail -f, journalctl -f, watch) nunca termina e prende a conversa. Leia só o trecho que importa (tail -n 50, journalctl -n 50)." + (codex ? "" : " Ou rode com run_in_background=true.") };
  }
  // O install.sh não reinicia o Admin (só avisa que o código novo pede reinício): é só um comando longo.
  const instalar = cmdRe(/(?:(?:bash|sh)\s+(?:-\S+\s+)*)?\S*install\.sh\b(.*)/);
  for (const x of comandosDe(cmd)) {
    const mi = instalar.exec(x.replace(/^[({\s]+/, ""));
    if (mi && !SEGUROS_INSTALL.test(mi[1])) return { regra: "install", motivo: "Rodar um instalador em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }
  if (/\bdgclaw\s+(?:-\S+\s+)*imagem\s+construir\b/.test(c)) {
    return { regra: "imagem-construir", motivo: "Construir a imagem dos agentes demora vários minutos. " + CARD_BG };
  }
  if (cmdRe(/apt(?:-get)?\s+(?:-\S+\s+)*(?:install|upgrade|dist-upgrade|full-upgrade)\b/).test(c)) {
    return { regra: "apt", motivo: "Instalar ou atualizar pacotes com apt demora e prende a conversa. " + CARD_BG };
  }
  if (npmLongo(cmd)) {
    return { regra: "npm", motivo: "npm ci, npm install e npm run build demoram e prendem a conversa. " + CARD_BG };
  }
  if (cmdRe(/(?:docker|podman)\s+(?:(?:buildx|image|builder)\s+)?build\b/).test(c)) {
    return { regra: "build-imagem", motivo: "Construir imagem de container demora e prende a conversa. " + CARD_BG };
  }
  return null;
}

interface Evento { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown; cwd?: unknown; transcript_path?: unknown; prompt_id?: unknown; turn_id?: unknown }

// Prazo da leitura do histórico: o hook inteiro tem 3 s, e passado esse tempo a chamada passaria (falha aberta).
const PRAZO_HISTORICO_MS = 1500;

// A regra "publicar" (docs/TRAVA-DE-PUBLICACAO.md): vale nas três sessões (principal, card e subagente) e em toda
// chamada que publica. Só a principal, num turno aberto por mensagem do dono no chat, pode publicar.
function avaliarPublicar(ev: Evento): Negativa | null {
  const nome = ev.tool_name;
  let pub: Publicacao | null = null;
  const entrada = (ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {}) as EntradaBash;
  const bruto = typeof entrada.command === "string" ? entrada.command : "";
  const ehMcp = typeof nome === "string" && nome.startsWith("mcp__");
  const ehShell = nome === "Bash" || nome === "Monitor";
  const separar = (t: string) => dividirSubstituicoes(t).flatMap(comandosDe);
  try {
    if (ehMcp) pub = analisarMcp(nome);
    else if (ehShell && PARECE_PUBLICAR.test(bruto)) {
      // Um comando que passa do limite não é analisado inteiro: se parece publicar, espera o dono em todos os modos.
      pub = bruto.length > LIMITE_COMANDO
        ? { regra: "publicar-comando-longo", oQue: `um comando com mais de ${LIMITE_COMANDO} caracteres que parece publicar e que não consigo conferir inteiro` }
        : acharPublicacao(separar(bruto.replace(/\\\r?\n/g, "")), separar);
    }
  } catch (err) {
    registrar("erro", "exceção ao analisar uma chamada que parece publicar: " + diagnostico(err) + ": a chamada espera o dono");
    if (ehMcp || (ehShell && PARECE_PUBLICAR.test(bruto))) pub = { regra: "publicar-erro", oQue: "uma chamada que parece publicar e que não consegui analisar" };
  }
  if (!pub || publicarSozinho) return null;

  const principal = !soReinicio && !ev.agent_id;
  let motivoDoTurno: string;
  if (principal) {
    if (origemDoTurno(ev.transcript_path, codex, PRAZO_HISTORICO_MS, codex ? ev.turn_id : ev.prompt_id) === "dono") return null;
    motivoDoTurno = "o turno atual não começou com uma mensagem do dono no chat do DG Claw (pode ser rotina, aviso, WhatsApp, colaborador, ou não consegui conferir o histórico)";
  } else {
    motivoDoTurno = "esta sessão é um card ou um subagente, que nunca conta como o dono presente";
  }
  const proximo = principal
    ? "Deixe tudo pronto num branch próprio, com o nome começando por agente/ (git push -u --no-follow-tags --no-recurse-submodules origin HEAD:refs/heads/agente/<nome>), abra o pull request (gh pr create --head agente/<nome>) e pergunte ao dono, aqui no chat, se pode publicar. A resposta dele abre um turno em que a publicação é permitida."
    : "Deixe tudo pronto num branch próprio, com o nome começando por agente/ (git push -u --no-follow-tags --no-recurse-submodules origin HEAD:refs/heads/agente/<nome>), abra o pull request (gh pr create --head agente/<nome>) e devolva o link à conversa principal, que pergunta ao dono. A publicação só acontece depois da aprovação dele.";
  return {
    regra: pub.regra,
    extra: "origem=" + (principal ? "principal-sem-dono" : ev.agent_id ? "subagente" : "card"),
    motivo: `Segurei esta chamada: ${pub.oQue}. Publicar só com o dono presente, e ${motivoDoTurno}. ${proximo}`,
  };
}

function decidir(ev: Evento): Negativa | null {
  return (soPublicar ? null : decidirConversa(ev)) ?? avaliarPublicar(ev);
}

function decidirConversa(ev: Evento): Negativa | null {
  const nome = ev.tool_name;
  const entrada = (ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {}) as EntradaBash & { run_in_background?: unknown };
  // Chamada de subagente (tem agent_id): só as regras de autorreinício.
  const completo = !soReinicio && !ev.agent_id;
  // O Monitor roda comando de shell por conta própria: passa só pelas regras de autorreinício.
  if (nome === "Monitor") return avaliarBash({ command: entrada.command }, true, false);
  if (nome === "Bash") {
    const bg = !codex && entrada.run_in_background === true;
    return avaliarBash(codex ? { command: entrada.command } : entrada, bg, completo);
  }
  if (completo && !codex && (nome === "Agent" || nome === "Task") && entrada.run_in_background === false) {
    return { regra: "subagente-primeiro-plano", motivo: "Subagente em primeiro plano prende a conversa com o dono até ele terminar. Dispare de novo com run_in_background=true e conte o resultado quando ele voltar." };
  }
  return null;
}

try {
  const stdin = await lerStdin(2500);
  if (stdin.trim()) {
    let ev: Evento | null = null;
    try { ev = JSON.parse(stdin) as Evento; } catch { registrar("erro", "stdin não é JSON: só passa se não parecer publicar"); negarSemAnalise(); }
    if (ev && typeof ev === "object") {
      const r = decidir(ev);
      decidido = true;
      if (r) {
        // A negativa sai ANTES do log: uma falha ou demora do diagnóstico nunca pode atrasar a decisão.
        fs.writeSync(1, JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.motivo },
        }));
        registrar("negou", "regra=" + r.regra + " ferramenta=" + String(ev.tool_name) + (r.extra ? " " + r.extra : ""));
      }
    }
  }
} catch (err) {
  registrar("erro", "exceção inesperada: " + diagnostico(err) + ": só passa se não parecer publicar");
  negarSemAnalise();
}
process.exit(0);
