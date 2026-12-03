// A trava da conversa, como TEXTO, para ser gravada ao lado do agente e rodar como hook `PreToolUse` do Claude Code
// (e do Codex, com `--motor codex`).
//
// O defeito que ela cobre: o runner só digita a mensagem do dono quando o agente está ocioso. Todo comando em
// primeiro plano (uma espera com sleep, uma instalação, um build, um `dgclaw atualizar`) deixa a mensagem do dono
// "na fila" até acabar. A regra "Sempre livre para conversar" já está escrita no prompt, e mesmo assim, num agente
// real, sobraram dezenas de comandos de mais de 60 s em primeiro plano. Este hook nega a chamada, com o motivo e o
// jeito certo de refazer, em vez de confiar só no texto.
//
// Só a sessão principal recebe este hook (o runner decide quando o grava no settings), e ele ainda ignora qualquer
// evento que traga `agent_id` (chamada de subagente). Cards e subagentes podem esperar à vontade.
//
// Invariantes que não podem ser perdidas numa futura edição:
//   1. SEMPRE sai com código 0. Erro, entrada estranha ou exceção deixam a chamada passar (falha aberta).
//   2. Nunca segura a chamada por mais de ~3s (cinto de segurança armado antes de qualquer leitura).
//   3. Nunca grava o texto do comando no log (pode ter segredo ou conversa). O log leva só a regra que negou.
//   4. Não é um parser de shell: ignora o que está entre aspas e dentro de heredoc, o quanto isso é simples.
//      Quem quiser enganar a trava consegue; ela existe para o descuido, não para o adversário.
export const TRAVA_CONVERSA_SOURCE = String.raw`import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Cinto de segurança, armado ANTES de qualquer leitura e SEM unref: ele precisa conseguir matar o processo.
setTimeout(() => process.exit(0), 3000);

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
// No Codex não existe run_in_background nem subagente nesta trava: só os comandos que prendem a conversa por si.
const codex = arg("--motor") === "codex";
// No Codex o hook está no hooks.json do agente inteiro (principal e cards). O runner só põe esta variável no
// ambiente da sessão principal; sem ela, o hook não faz nada.
if (codex && process.env.DGCLAW_TRAVA_CONVERSA !== "1") process.exit(0);

const TETO_LOG = 256 * 1024;
const ARQUIVO_LOG = path.join(path.dirname(fileURLToPath(import.meta.url)), "trava-conversa.log");

function diagnostico(err) {
  const nome = err && err.constructor && err.constructor.name ? err.constructor.name : "Error";
  return err && typeof err.code === "string" ? nome + " " + err.code : nome;
}

// Uma linha por decisão. Nunca recebe o texto do comando.
function registrar(decisao, detalhe) {
  try {
    try {
      if (fs.statSync(ARQUIVO_LOG).size > TETO_LOG) fs.renameSync(ARQUIVO_LOG, ARQUIVO_LOG + ".1");
    } catch { /* ainda não existe */ }
    fs.appendFileSync(ARQUIVO_LOG, new Date().toISOString() + " " + decisao + " | " + detalhe + "\n");
  } catch {
    // O log é só para explicar: falha ao gravá-lo nunca atrapalha o agente.
  }
}

function lerStdin(tetoMs) {
  return new Promise((resolve) => {
    let dados = "";
    let feito = false;
    const fim = () => { if (!feito) { feito = true; resolve(dados); } };
    const t = setTimeout(fim, tetoMs);
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { dados += c; });
      process.stdin.on("end", () => { clearTimeout(t); fim(); });
      process.stdin.on("error", () => { clearTimeout(t); fim(); });
    } catch { clearTimeout(t); fim(); }
  });
}

// Tira do texto o que não é comando: o corpo de heredoc, o que está entre aspas e os comentários.
function limpar(cmd) {
  let c = cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n");
  c = c.replace(/'[^']*'/g, "''");
  c = c.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""');
  c = c.replace(/(^|\s)#[^\n]*/g, "$1");
  return c;
}

// Começo de um comando: início do texto ou depois de ; & | ( ou quebra de linha, com prefixos comuns na frente.
const INICIO = /(?:^|[;&|(\n]|\bdo\s)\s*(?:(?:sudo|exec|nohup|time|env|timeout\s+\S+)\s+(?:-\S+\s+)*|[A-Za-z_]\w*=\S*\s+)*(?:\S*\/)?/.source;
const cmdRe = (corpo, flags) => new RegExp(INICIO + corpo.source, flags || "m");

const SEGUROS_ATUALIZAR = /(^|\s)--(segundo-plano|simular|checar|parecer|aviso|ajuda|help|ensaio)(\s|=|$)/;
const SEGUROS_INSTALL = /(^|\s)--(simular|ajuda|help|ensaio)(\s|=|$)/;

function segundosDeSleep(c) {
  const r = cmdRe(/sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?=\s|;|&|\||$)/, "gm");
  const mult = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };
  let total = 0;
  let m;
  while ((m = r.exec(c)) !== null) total += parseFloat(m[1]) * mult[m[2]];
  return total;
}

const CARD_BG = codex
  ? "Abra um card (dgclaw-card abrir --monitor --entregue) e siga conversando: o monitor avisa quando terminar."
  : "Rode com run_in_background=true e confira o resultado depois, ou, se for demorar, abra um card (dgclaw-card abrir --monitor) e siga conversando.";

// Devolve { regra, motivo } ou null. "bg" diz se a chamada já pediu segundo plano.
function avaliarBash(entrada, bg, cwd) {
  const cmd = typeof entrada.command === "string" ? entrada.command : "";
  if (!cmd.trim()) return null;
  const c = limpar(cmd);

  // Estas duas reiniciam o dgclaw-admin: um subagente, um card ou um Bash em segundo plano morreriam junto.
  const atualizar = cmdRe(/dgclaw\s+(?:-\S+\s+)*atualizar\b[^\n;&|]*/).exec(c);
  if (atualizar && !SEGUROS_ATUALIZAR.test(atualizar[0])) {
    return { regra: "atualizar", motivo: "O dgclaw atualizar reinicia você no meio do comando, então não pode rodar em primeiro plano nem em segundo plano do Bash. Avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano. Confira o resultado depois." };
  }
  const instalar = cmdRe(/(?:(?:bash|sh)\s+(?:-\S+\s+)*)?(?:\S*\/)?install\.sh\b[^\n;&|]*/).exec(c);
  if (instalar && !SEGUROS_INSTALL.test(instalar[0])) {
    // O install.sh do DG Claw reinicia o Admin. O de um projeto de terceiro não: esse só prende a conversa em primeiro plano.
    const doDgclaw = /dg-?claw/i.test(cmd) || /dg-?claw/i.test(cwd);
    if (doDgclaw) {
      return { regra: "install", motivo: "O install.sh do DG Claw reinicia você no meio do comando, então não pode rodar em primeiro plano nem em segundo plano do Bash. Para atualizar, avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano." };
    }
    if (!bg) return { regra: "install-terceiro", motivo: "Rodar um instalador em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }

  if (bg) return null;

  const timeout = typeof entrada.timeout === "number" ? entrada.timeout : 0;
  if (timeout > 60000) {
    return { regra: "timeout", motivo: "Comando em primeiro plano com timeout acima de 60 s prende a conversa com o dono. " + CARD_BG };
  }
  if (cmdRe(/sleep\s+\S/).test(c) && /\b(while|until|for)\b/.test(c)) {
    return { regra: "laco-sleep", motivo: "Laço com sleep em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }
  if (segundosDeSleep(c) >= 20) {
    return { regra: "sleep", motivo: "Esperar 20 s ou mais com sleep em primeiro plano prende a conversa com o dono. " + CARD_BG };
  }
  if (/\btail\b[^\n;&|]*\s(?:-[a-zA-Z]*[fF][a-zA-Z0-9]*|--follow\S*)(?=\s|$)/.test(c) || /\bjournalctl\b[^\n;&|]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--follow)(?=\s|$)/.test(c) || cmdRe(/watch\s/).test(c)) {
    return { regra: "seguir-log", motivo: "Acompanhar um log ou comando sem fim (tail -f, journalctl -f, watch) nunca termina e prende a conversa. Leia só o trecho que importa (tail -n 50, journalctl -n 50)." + (codex ? "" : " Ou rode com run_in_background=true.") };
  }
  if (/\bdgclaw-card\s+esperar\b/.test(c)) {
    return { regra: "card-esperar", motivo: "Não use dgclaw-card esperar: ele prende a conversa até o card acabar. Abra o card com dgclaw-card abrir ... --monitor --entregue \"<como saber que terminou>\" e siga conversando, que o monitor avisa quando ele terminar. Para só ver como o card está, use dgclaw-card estado <id>." };
  }
  if (/\bdgclaw\s+(?:-\S+\s+)*imagem\s+construir\b/.test(c)) {
    return { regra: "imagem-construir", motivo: "Construir a imagem dos agentes demora vários minutos. " + CARD_BG };
  }
  if (cmdRe(/apt(?:-get)?\s+(?:-\S+\s+)*(?:install|upgrade|dist-upgrade|full-upgrade)\b/).test(c)) {
    return { regra: "apt", motivo: "Instalar ou atualizar pacotes com apt demora e prende a conversa. " + CARD_BG };
  }
  if (cmdRe(/npm(?:\s+-{1,2}[\w-]+(?:[= ]\S+)?)*\s+(?:ci|install|run\s+build)\b/).test(c)) {
    return { regra: "npm", motivo: "npm ci, npm install e npm run build demoram e prendem a conversa. " + CARD_BG };
  }
  if (cmdRe(/(?:docker|podman)\s+(?:(?:buildx|image|builder)\s+)?build\b/).test(c)) {
    return { regra: "build-imagem", motivo: "Construir imagem de container demora e prende a conversa. " + CARD_BG };
  }
  return null;
}

function decidir(ev) {
  // Chamada de subagente (tem agent_id): a trava é só da conversa principal.
  if (ev.agent_id) return null;
  const nome = ev.tool_name;
  const entrada = ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {};
  if (nome === "Bash") {
    const bg = !codex && entrada.run_in_background === true;
    return avaliarBash(codex ? { command: entrada.command } : entrada, bg, typeof ev.cwd === "string" ? ev.cwd : "");
  }
  if (!codex && (nome === "Agent" || nome === "Task") && entrada.run_in_background === false) {
    return { regra: "subagente-primeiro-plano", motivo: "Subagente em primeiro plano prende a conversa com o dono até ele terminar. Dispare de novo com run_in_background=true e conte o resultado quando ele voltar." };
  }
  return null;
}

try {
  const stdin = await lerStdin(1000);
  if (stdin.trim()) {
    let ev = null;
    try { ev = JSON.parse(stdin); } catch { registrar("erro", "stdin não é JSON: a chamada passou sem conferência"); }
    if (ev && typeof ev === "object") {
      const r = decidir(ev);
      if (r) {
        registrar("negou", "regra=" + r.regra + " ferramenta=" + String(ev.tool_name));
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.motivo },
        }));
      }
    }
  }
} catch (err) {
  registrar("erro", "exceção inesperada: " + diagnostico(err) + ": a chamada passou sem conferência");
}
process.exit(0);
`;
