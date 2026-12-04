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
//              autorreinício (`dgclaw atualizar` e o install.sh do DG Claw reiniciam o Admin e matariam o
//              próprio processo). Card e subagente podem esperar à vontade.
//
// Invariantes que não podem ser perdidas numa futura edição:
//   1. SEMPRE sai com código 0. Erro, entrada estranha ou exceção deixam a chamada passar (falha aberta).
//   2. Nunca segura a chamada por mais de ~3s (cinto de segurança armado antes de qualquer leitura).
//   3. Nunca grava o texto do comando no log (pode ter segredo). O log leva só a regra que negou.
//   4. Não é um parser de shell: ignora o que está entre aspas e dentro de heredoc, o quanto isso é simples.
//      Quem quiser enganar a trava consegue; ela existe para o descuido, não para o adversário.
import fs from "node:fs";
import path from "node:path";

// Cinto de segurança, armado ANTES de qualquer leitura e SEM unref: ele precisa conseguir matar o processo.
setTimeout(() => process.exit(0), 3000);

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
      process.stdin.on("data", (c) => { dados += c; });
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
function comandosDe(cmd: string): string[] {
  const t = cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n");
  const saida: string[] = [];
  let atual = "";
  let aspa = "";
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (aspa) {
      if (ch === aspa) aspa = "";
      else if (ch === "\\" && aspa === '"' && i + 1 < t.length) atual += t[++i];
      else atual += ch;
    } else if (ch === "'" || ch === '"') aspa = ch;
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

type Negativa = { regra: string; motivo: string };
interface EntradaBash { command?: unknown; timeout?: unknown }

// Todo `dgclaw atualizar` e todo install.sh da chamada são avaliados, um por um.
// Devolve a negativa e se algum atualizar foi despachado com --segundo-plano.
function avaliarReinicio(cmd: string, c: string, bg: boolean, cwd: string, completo: boolean): { negativa: Negativa | null; despachado: boolean } {
  let despachado = false;
  const atualizar = cmdRe(/dgclaw\s+(?:-\S+\s+)*atualizar\b[^\n;&|]*/, "gm");
  let m: RegExpExecArray | null;
  while ((m = atualizar.exec(c)) !== null) {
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
    const comandos = c.split(/&&|\|\||[;&|\n]/).map((x) => x.trim()).filter((x) => x && !/^cd(\s|$)/.test(x));
    despachado = comandos.length === 1;
  }

  // `dgclaw restaurar` real agenda o reinício do Admin no fim e não tem --segundo-plano: na principal só passa por uma
  // unidade do systemd (systemd-run), que sobrevive ao reinício; card e subagente devolvem a etapa à principal.
  for (const x of comandosDe(cmd)) {
    const direto = cmdRe(/dgclaw\s+(?:-\S+\s+)*restaurar\b(.*)/).exec(x);
    const unidade = direto ? null : cmdRe(/systemd-run\s+.*?\bdgclaw\s+(?:-\S+\s+)*restaurar\b(.*)/).exec(x);
    const r = direto ?? unidade;
    if (!r || SO_CONSULTA.test(r[1])) continue;
    if (!completo) {
      return { despachado, negativa: { regra: "restaurar-card", motivo: "A restauração de verdade reinicia o Admin e derruba esta sessão no meio do trabalho. Termine o que está fazendo e devolva esta etapa à conversa principal, que a roda numa unidade do systemd. Aqui só vale a simulação (dgclaw restaurar <pasta-do-backup> --simular)." } };
    }
    if (direto) {
      return { despachado, negativa: { regra: "restaurar", motivo: "A restauração de verdade reinicia o Admin no fim e derruba você no meio do comando. Avise o dono de que a conversa volta em instantes e rode por uma unidade do systemd, que sobrevive ao reinício: sudo systemd-run --unit=dgclaw-restaurar-<nome único> --collect $(command -v dgclaw) restaurar <pasta-do-backup> [opções]. Confira o resultado depois com journalctl -u dgclaw-restaurar-<nome único> -n 50 (sem -f)." } };
    }
  }

  // Parar ou reiniciar o serviço do Admin por dentro de uma sessão do Admin mata o próprio processo. Verbo e unidade
  // são comparados dentro do MESMO comando, com o valor entre aspas preservado.
  const reiniciaAdmin = cmdRe(/systemctl\s+(?:-\S+\s+)*(?:stop|restart|try-restart|reload-or-restart|kill)\s+(?:\S+\s+)*?dgclaw-admin(?:\.service)?(?=\s|$)/);
  if (comandosDe(cmd).some((x) => reiniciaAdmin.test(x))) {
    return { despachado, negativa: { regra: "systemctl-admin", motivo: "Parar ou reiniciar o dgclaw-admin por aqui mata você e os cards no meio do comando. Para atualizar, avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano. Para só reiniciar, peça ao dono que faça pelo servidor." } };
  }

  // Cada comando (já sem aspas) é avaliado na ordem, guardando o diretório do último `cd` simples. Diretório que não dá
  // para determinar (variável, til, curinga, espaço, sem argumento) deixa o instalador "incerto".
  let base: string | null = path.isAbsolute(cwd) ? cwd : null;
  for (const x of comandosDe(cmd)) {
    const y = x.replace(/^[({\s]+/, "");
    const mcd = /^cd(?:\s+(.*))?$/.exec(y);
    if (mcd) {
      const alvo = (mcd[1] ?? "").trim();
      if (!alvo || alvo === "-" || /[\s$`~*?]/.test(alvo)) base = null;
      else if (path.isAbsolute(alvo)) base = alvo;
      else base = base ? path.resolve(base, alvo) : null;
      continue;
    }
    const mi = new RegExp(PREFIXO + /(?:(?:bash|sh)\s+(?:-\S+\s+)*)?(\S*install\.sh)\b(.*)/.source, "m").exec(y);
    if (!mi || SEGUROS_INSTALL.test(mi[2])) continue;
    const dono = donoDoInstalador(mi[1], base);
    if (dono === "dgclaw") {
      return { despachado, negativa: { regra: "install", motivo: "O install.sh do DG Claw reinicia você no meio do comando, então não pode rodar em primeiro plano nem em segundo plano do Bash. Para atualizar, avise o dono de que a conversa volta em instantes e rode: sudo dgclaw atualizar <opções> --segundo-plano." } };
    }
    if (dono === "incerto") {
      return { despachado, negativa: { regra: "install-incerto", motivo: "Não consegui saber de qual pasta vem este install.sh. Se for o do DG Claw, ele reinicia você: avise o dono de que a conversa volta em instantes e rode sudo dgclaw atualizar <opções> --segundo-plano. Se for de outro projeto: " + CARD_BG } };
    }
    if (completo && !bg) return { despachado, negativa: { regra: "install-terceiro", motivo: "Rodar um instalador em primeiro plano prende a conversa com o dono. " + CARD_BG } };
  }
  return { negativa: null, despachado };
}

// O install.sh é do DG Claw quando, na pasta do script (caminho efetivo: absoluto, ou relativo à pasta de trabalho
// determinada pelos `cd` simples anteriores ou pelo cwd do evento), existe bin/dgclaw: é a marca do clone do produto, com
// qualquer nome de pasta. Caminho que não dá para resolver é "incerto".
function donoDoInstalador(script: string, base: string | null): "dgclaw" | "outro" | "incerto" {
  if (script === "" || /[$`~*?]/.test(script)) return "incerto";
  let efetivo = script;
  if (!path.isAbsolute(script)) {
    if (!base) return "incerto";
    efetivo = path.resolve(base, script);
  }
  try {
    return fs.existsSync(path.join(fs.realpathSync(path.dirname(efetivo)), "bin", "dgclaw")) ? "dgclaw" : "outro";
  } catch {
    return "outro";
  }
}

// Devolve a negativa ou null. "bg" diz se a chamada já pediu segundo plano.
function avaliarBash(entrada: EntradaBash, bg: boolean, cwd: string, completo: boolean): Negativa | null {
  const cmd = typeof entrada.command === "string" ? entrada.command : "";
  if (!cmd.trim()) return null;
  const c = limpar(cmd);

  // Estas reiniciam o dgclaw-admin: um subagente, um card ou um Bash em segundo plano morreriam junto.
  const r = avaliarReinicio(cmd, c, bg, cwd, completo);
  if (r.negativa) return r.negativa;
  if (!completo || bg) return null;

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
  if (/\btail\b[^\n;&|]*\s(?:-[a-zA-Z]*[fF][a-zA-Z0-9]*|--follow\S*)(?=\s|$)/.test(c) || /\bjournalctl\b[^\n;&|]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--follow)(?=\s|$)/.test(c) || cmdRe(/watch\s/).test(c)) {
    return { regra: "seguir-log", motivo: "Acompanhar um log ou comando sem fim (tail -f, journalctl -f, watch) nunca termina e prende a conversa. Leia só o trecho que importa (tail -n 50, journalctl -n 50)." + (codex ? "" : " Ou rode com run_in_background=true.") };
  }
  if (/\bdgclaw-card\s+esperar\b/.test(c)) {
    return { regra: "card-esperar", motivo: "Não use dgclaw-card esperar: ele prende a conversa até o card acabar. O card já existe, então não repita o trabalho em outro. Veja como ele está com dgclaw-card estado <id> e leia o que ele já fez com dgclaw-card ler <id> --n 20. Se ainda não houver monitor nele, ligue com dgclaw-monitor add <id> --entregue \"<como saber que terminou>\", que avisa quando ele acabar, e siga conversando." };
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

interface Evento { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown; cwd?: unknown }

function decidir(ev: Evento): Negativa | null {
  const nome = ev.tool_name;
  const entrada = (ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {}) as EntradaBash & { run_in_background?: unknown };
  const cwd = typeof ev.cwd === "string" ? ev.cwd : "";
  // Chamada de subagente (tem agent_id): só as regras de autorreinício.
  const completo = !soReinicio && !ev.agent_id;
  // O Monitor roda comando de shell por conta própria: passa só pelas regras de autorreinício.
  if (nome === "Monitor") return avaliarBash({ command: entrada.command }, true, cwd, false);
  if (nome === "Bash") {
    const bg = !codex && entrada.run_in_background === true;
    return avaliarBash(codex ? { command: entrada.command } : entrada, bg, cwd, completo);
  }
  if (completo && !codex && (nome === "Agent" || nome === "Task") && entrada.run_in_background === false) {
    return { regra: "subagente-primeiro-plano", motivo: "Subagente em primeiro plano prende a conversa com o dono até ele terminar. Dispare de novo com run_in_background=true e conte o resultado quando ele voltar." };
  }
  return null;
}

try {
  const stdin = await lerStdin(1000);
  if (stdin.trim()) {
    let ev: Evento | null = null;
    try { ev = JSON.parse(stdin) as Evento; } catch { registrar("erro", "stdin não é JSON: a chamada passou sem conferência"); }
    if (ev && typeof ev === "object") {
      const r = decidir(ev);
      if (r) {
        // A negativa sai ANTES do log: uma falha ou demora do diagnóstico nunca pode atrasar a decisão.
        fs.writeSync(1, JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.motivo },
        }));
        registrar("negou", "regra=" + r.regra + " ferramenta=" + String(ev.tool_name));
      }
    }
  }
} catch (err) {
  registrar("erro", "exceção inesperada: " + diagnostico(err) + ": a chamada passou sem conferência");
}
process.exit(0);
