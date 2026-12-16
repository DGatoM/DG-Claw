import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trava-conversa-"));
// O hook é o arquivo compilado do runner (dist/trava-conversa.js), o mesmo que o settings e o hooks.json apontam.
const script = fileURLToPath(new URL("./trava-conversa.js", import.meta.url));
const log = path.join(dir, "trava-conversa.log");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Saida { status: number | null; stdout: string }

function rodar(entrada: string, args: string[] = [], env: Record<string, string> = {}): Saida {
  const r = spawnSync(process.execPath, [script, "--log", log, ...args], { input: entrada, encoding: "utf8", timeout: 8000, env: { ...process.env, DGCLAW_TRAVA_CONVERSA: "", ...env } });
  return { status: r.status, stdout: r.stdout };
}
function evento(tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: tool, tool_input: input, ...extra });
}
const bash = (command: string, extra: Record<string, unknown> = {}, ev: Record<string, unknown> = {}) => evento("Bash", { command, ...extra }, ev);
function negou(s: Saida): string | null {
  assert.equal(s.status, 0, "o hook sempre sai com 0");
  if (!s.stdout.trim()) return null;
  const j = JSON.parse(s.stdout);
  assert.equal(j.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(j.hookSpecificOutput.permissionDecision, "deny");
  return j.hookSpecificOutput.permissionDecisionReason as string;
}

const NEGADOS: Array<[string, string, Record<string, unknown>?]> = [
  ["timeout acima de 60 s", "make", { timeout: 120000 }],
  ["sleep de 30 s", "sleep 30"],
  ["dois sleeps que somam 20 s", "sleep 10; echo x; sleep 10"],
  ["sleep em minutos", "sleep 1m"],
  ["laço while com sleep", "while ! test -f /tmp/x; do sleep 2; done"],
  ["laço until com sleep", "until curl -s localhost:1; do sleep 1; done"],
  ["laço for com sleep", "for i in 1 2 3; do sleep 1; done"],
  ["tail -f", "tail -f /var/log/dgclaw/x.log"],
  ["tail -n 5 -F", "tail -n 5 -F /tmp/x"],
  ["journalctl -fu", "journalctl -fu dgclaw-web"],
  ["journalctl --follow", "journalctl -u dgclaw-admin --follow"],
  ["watch", "watch -n 2 dgclaw status"],
  ["dgclaw-card esperar", "dgclaw-card esperar c_123"],
  ["dgclaw imagem construir", "sudo dgclaw imagem construir"],
  ["dgclaw atualizar puro", "sudo dgclaw atualizar --ok-do-dono"],
  ["apt-get install", "apt-get install -y ffmpeg"],
  ["apt upgrade", "sudo apt upgrade"],
  ["npm ci", "cd /tmp/x && npm ci"],
  ["npm install", "npm install"],
  ["npm run build", "npm run build"],
  ["npm com --prefix", "npm --prefix runner ci"],
  ["docker build", "docker build -t x ."],
  ["podman build", "sudo podman build -t x ."],
  ["install.sh", "sudo ./install.sh --usuario ana"],
  ["bash install.sh", "bash /opt/projeto/install.sh --usuario ana"],
];

for (const [nome, cmd, extra] of NEGADOS) {
  test(`nega: ${nome}`, () => {
    const motivo = negou(rodar(bash(cmd, extra)));
    assert.ok(motivo, `deveria negar: ${cmd}`);
    assert.match(motivo, /[a-z]/);
  });
}

const PERMITIDOS: Array<[string, string, Record<string, unknown>?]> = [
  ["comando simples", "ls -la /tmp"],
  ["sleep curto", "sleep 5"],
  ["timeout de 60 s", "make", { timeout: 60000 }],
  ["tail sem -f", "tail -n 50 /var/log/x.log"],
  ["journalctl -n", "journalctl -u dgclaw-admin -n 50 --no-pager"],
  ["dgclaw atualizar --segundo-plano", "sudo dgclaw atualizar --ok-do-dono --segundo-plano"],
  ["dgclaw atualizar --simular", "sudo dgclaw atualizar --simular"],
  ["dgclaw atualizar --checar", "sudo dgclaw atualizar --checar"],
  ["dgclaw --ensaio atualizar", "dgclaw --ensaio atualizar"],
  ["dgclaw status", "dgclaw status"],
  ["dgclaw-card abrir", "dgclaw-card abrir --titulo x --monitor"],
  ["install.sh --ensaio", "./install.sh --ensaio"],
  ["ler o install.sh", "cat install.sh | head"],
  ["npm test", "npm test"],
  ["npm view", "npm view lodash version"],
  ["sleep dentro de aspas", "echo 'sleep 60'"],
  ["laço dentro de aspas", 'grep -n "while true; do sleep 5; done" x.sh'],
  ["sleep em heredoc", "cat > /tmp/x.sh <<'EOF'\nwhile true; do sleep 30; done\nEOF\nchmod +x /tmp/x.sh"],
  ["tail -f em comentário", "ls # tail -f x"],
  ["apt list", "apt list --installed"],
  ["docker ps", "docker ps"],
  ["dgclaw-card esperar em aspas", "echo \"dgclaw-card esperar\""],
];
for (const [nome, cmd, extra] of PERMITIDOS) {
  test(`permite: ${nome}`, () => {
    assert.equal(negou(rodar(bash(cmd, extra))), null, `não deveria negar: ${cmd}`);
  });
}

test("run_in_background=true libera o que só demora", () => {
  for (const cmd of ["sleep 120", "npm ci", "apt-get install -y x", "dgclaw-card esperar c_1", "docker build .", "while true; do sleep 5; done"]) {
    assert.equal(negou(rodar(bash(cmd, { run_in_background: true, timeout: 600000 }))), null, cmd);
  }
});

test("run_in_background=true NÃO libera dgclaw atualizar (morre com o reinício), mas libera o install.sh, que não reinicia o Admin", () => {
  const m = negou(rodar(bash("sudo dgclaw atualizar --ok-do-dono", { run_in_background: true })));
  assert.ok(m);
  assert.match(m, /--segundo-plano/);
  assert.equal(negou(rodar(bash("sudo ./install.sh --usuario ana", { run_in_background: true }))), null);
});

test("cada dgclaw atualizar da chamada é avaliado (o primeiro seguro não libera o segundo)", () => {
  assert.ok(negou(rodar(bash("sudo dgclaw atualizar --checar; sudo dgclaw atualizar --ok-do-dono"))));
  assert.ok(negou(rodar(bash("sudo dgclaw atualizar --simular && sudo dgclaw atualizar --ok-do-dono", { run_in_background: true }))));
  assert.equal(negou(rodar(bash("sudo dgclaw atualizar --checar; sudo dgclaw atualizar --ok-do-dono --segundo-plano"))), null);
});

test("dgclaw atualizar --segundo-plano não cai na regra de timeout, mas o resto da chamada continua avaliado", () => {
  assert.equal(negou(rodar(bash("sudo dgclaw atualizar --ok-do-dono --segundo-plano", { timeout: 120000 }))), null);
  assert.ok(negou(rodar(bash("sudo dgclaw atualizar --ok-do-dono --segundo-plano; sleep 40", { timeout: 120000 }))));
  assert.ok(negou(rodar(bash("npm ci && sudo dgclaw atualizar --segundo-plano", { timeout: 120000 }))));
  assert.ok(negou(rodar(bash("make", { timeout: 120000 }))), "sem despacho o timeout continua valendo");
});

test("card e subagente (--so-reinicio, ou agent_id): só as regras de autorreinício", () => {
  const so = ["--so-reinicio"];
  for (const cmd of ["sleep 120", "npm ci", "tail -f x", "dgclaw-card esperar c1", "while true; do sleep 5; done", "cd /tmp/x && ./install.sh", "sudo ./install.sh --usuario ana"]) {
    assert.equal(negou(rodar(bash(cmd, { timeout: 300000 }), so)), null, `card: ${cmd}`);
  }
  assert.equal(negou(rodar(evento("Agent", { run_in_background: false }), so)), null);
  for (const cmd of ["sudo dgclaw atualizar --ok-do-dono"]) {
    assert.ok(negou(rodar(bash(cmd), so)), `card: ${cmd}`);
    assert.ok(negou(rodar(bash(cmd, { run_in_background: true }), so)), `card em segundo plano: ${cmd}`);
    assert.ok(negou(rodar(bash(cmd, {}, { agent_id: "a1" }))), `subagente: ${cmd}`);
  }
});

test("o motivo diz como refazer em segundo plano", () => {
  assert.match(negou(rodar(bash("sleep 40"))) ?? "", /run_in_background=true/);
  assert.match(negou(rodar(bash("dgclaw-card esperar c1"))) ?? "", /dgclaw-card estado c1/);
});

test("Agent e Task: nega run_in_background=false explícito, libera o resto", () => {
  for (const t of ["Agent", "Task"]) {
    assert.ok(negou(rodar(evento(t, { description: "x", prompt: "y", run_in_background: false }))), t);
    assert.equal(negou(rodar(evento(t, { description: "x", prompt: "y", run_in_background: true }))), null, t);
    assert.equal(negou(rodar(evento(t, { description: "x", prompt: "y" }))), null, t);
  }
});

test("evento de subagente (agent_id) passa mesmo com comando de duração que seria negado", () => {
  assert.equal(negou(rodar(bash("sleep 120", {}, { agent_id: "a1" }))), null);
  assert.equal(negou(rodar(evento("Agent", { run_in_background: false }, { agent_id: "a1" }))), null);
});

test("outras ferramentas passam", () => {
  assert.equal(negou(rodar(evento("Read", { file_path: "/tmp/x" }))), null);
  assert.equal(negou(rodar(evento("mcp__dgchat__reply", { texto: "sleep 90" }))), null);
});

test("falha aberta: stdin vazio, lixo, JSON sem campos, comando que não é texto", () => {
  assert.equal(negou(rodar("")), null);
  assert.equal(negou(rodar("não é json {{{")), null);
  assert.equal(negou(rodar("[]")), null);
  assert.equal(negou(rodar("{}")), null);
  assert.equal(negou(rodar(evento("Bash", { command: 42 }))), null);
  assert.equal(negou(rodar(evento("Bash", {}))), null);
  assert.equal(negou(rodar(JSON.stringify({ tool_name: "Bash", tool_input: null }))), null);
});

test("--motor codex: ignora run_in_background, timeout e Agent; nega o que prende por si", () => {
  const r = (e: string) => rodar(e, ["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "1" });
  assert.doesNotMatch(negou(r(bash("sleep 30"))) ?? "", /run_in_background/, "no Codex não existe run_in_background");
  assert.ok(negou(r(bash("while true; do sleep 5; done"))));
  assert.ok(negou(r(bash("sleep 30"))));
  assert.ok(negou(r(bash("tail -f x"))));
  assert.ok(negou(r(bash("dgclaw-card esperar c1"))));
  assert.ok(negou(r(bash("sudo dgclaw atualizar"))));
  assert.equal(negou(r(bash("sudo dgclaw atualizar --segundo-plano"))), null);
  assert.equal(negou(r(bash("make", { timeout: 300000 }))), null);
  assert.equal(negou(r(evento("Agent", { run_in_background: false }))), null);
});

test("--motor codex: sem a variável (ou com valor estranho) o hook não age; DGCLAW_TRAVA_CONVERSA=reinicio vale só o autorreinício", () => {
  assert.equal(negou(rodar(bash("sleep 90"), ["--motor", "codex"])), null);
  assert.equal(negou(rodar(bash("sleep 90"), ["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "0" })), null);
  const card = (e: string) => rodar(e, ["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "reinicio" });
  assert.equal(negou(card(bash("sleep 90"))), null);
  assert.ok(negou(card(bash("sudo dgclaw atualizar"))));
});

test("os motivos trazem um dgclaw-card abrir completo: --pedido-arquivo de arquivo único na pasta privada, sem heredoc nem /tmp, --espera-turno 0", () => {
  for (const cmd of ["sleep 40", "npm ci"]) {
    const m = negou(rodar(bash(cmd), [], { DGCLAW_WORKSPACE: "/opt/dgclaw/admin" })) ?? "";
    assert.match(m, /dgclaw-card abrir --provedor claude --auth assinatura --titulo "[^"]+" --pedido-arquivo \/opt\/dgclaw\/admin\/\.dgclaw\/pedido-<nome único>\.md --monitor --entregue "[^"]+" --espera-turno 0/, cmd);
    assert.match(m, /\/opt\/dgclaw\/admin\/\.dgclaw\/pedido-<nome único>\.md/, cmd);
    assert.match(m, /se não conseguir gravar ali, rode o trabalho em segundo plano ou combine com o dono; nunca grave o pedido numa pasta publicada/, cmd);
    assert.doesNotMatch(m, /outra pasta|pode escrever/, cmd);
    assert.match(m, /ferramenta de escrita \(nunca por shell\)/, cmd);
    assert.match(m, /dgclaw-card estado <id>/, cmd);
    assert.doesNotMatch(m, /\/tmp\/pedido|<<'?PEDIDO/, cmd);
  }
  // sem workspace conhecido, a pasta vem descrita em palavras (nunca um /tmp)
  assert.doesNotMatch(negou(rodar(bash("sleep 40"), [], { DGCLAW_WORKSPACE: "" })) ?? "", /\/tmp\//);
});

test("a orientação usa o provedor e a autenticação da sessão (argumentos no Claude, ambiente no Codex)", () => {
  assert.match(negou(rodar(bash("sleep 40"), ["--provedor", "codex", "--auth", "api"])) ?? "", /--provedor codex --auth api /);
  assert.match(negou(rodar(bash("sleep 40"), ["--provedor", "claude", "--auth", "token"])) ?? "", /--provedor claude --auth token /);
  const cod = rodar(bash("sleep 40"), ["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "1", DGCLAW_TRAVA_PROVEDOR: "codex", DGCLAW_TRAVA_AUTH: "assinatura" });
  assert.match(negou(cod) ?? "", /--provedor codex --auth assinatura /);
  // valor estranho não entra na orientação
  assert.match(negou(rodar(bash("sleep 40"), ["--provedor", "x; rm -rf /", "--auth", "$(id)"])) ?? "", /--provedor claude --auth assinatura /);
});

test("systemctl stop|restart|kill do dgclaw-admin é negado nos dois modos; de outros serviços não", () => {
  for (const cmd of ["sudo systemctl restart dgclaw-admin", "systemctl stop dgclaw-admin.service", "sudo systemctl try-restart dgclaw-admin", "systemctl reload-or-restart dgclaw-admin", "systemctl kill dgclaw-admin", "systemctl --no-block restart dgclaw-admin"]) {
    for (const [args, rotulo] of [[[], "principal"], [["--so-reinicio"], "card"]] as Array<[string[], string]>) {
      assert.ok(negou(rodar(bash(cmd, { run_in_background: true }), args)), `${rotulo}: ${cmd}`);
    }
  }
  for (const cmd of ["systemctl status dgclaw-admin", "sudo systemctl restart dgclaw-web", "systemctl is-active dgclaw-admin", "systemctl restart dgclaw-admin-outro"]) {
    assert.equal(negou(rodar(bash(cmd))), null, cmd);
  }
});

test("systemctl: verbo e unidade são comparados no mesmo comando, com o valor entre aspas preservado", () => {
  for (const cmd of ["systemctl restart 'dgclaw-admin'", 'sudo systemctl stop "dgclaw-admin.service"', "systemctl restart dgclaw-web dgclaw-admin", "systemctl restart dgclaw-web && systemctl restart dgclaw-admin", "echo ok; systemctl kill 'dgclaw-admin'"]) {
    assert.ok(negou(rodar(bash(cmd))), `deveria negar: ${cmd}`);
    assert.ok(negou(rodar(bash(cmd), ["--so-reinicio"])), `card: ${cmd}`);
  }
  for (const cmd of ["systemctl restart dgclaw-web && systemctl status dgclaw-admin", "systemctl restart dgclaw-web; systemctl is-active dgclaw-admin", "systemctl restart 'dgclaw-web'; journalctl -u dgclaw-admin -n 5", 'echo "systemctl restart dgclaw-admin"']) {
    assert.equal(negou(rodar(bash(cmd))), null, `não deveria negar: ${cmd}`);
  }
});

test("a exceção do timeout do despacho só vale se ele for o único comando da chamada", () => {
  const d = "sudo dgclaw atualizar --ok-do-dono --segundo-plano";
  assert.equal(negou(rodar(bash(d, { timeout: 300000 }))), null);
  assert.equal(negou(rodar(bash(`cd /tmp && ${d}`, { timeout: 300000 }))), null, "um cd antes não conta");
  assert.ok(negou(rodar(bash(`${d} && make all`, { timeout: 300000 }))), "composto com make");
  assert.ok(negou(rodar(bash(`make all; ${d}`, { timeout: 300000 }))));
  assert.ok(negou(rodar(bash(`${d}\nmake all`, { timeout: 300000 }))));
});

test("o log nunca atrasa nem impede a negativa: FIFO, link simbólico e pasta inexistente", () => {
  const negativa = (logPath: string) => spawnSync(process.execPath, [script, "--log", logPath], { input: bash("sleep 40"), encoding: "utf8", timeout: 8000 });
  // FIFO sem leitor: a escrita bloquearia; com O_NONBLOCK falha e a negativa já saiu
  const fifo = path.join(dir, "fifo.log");
  spawnSync("mkfifo", [fifo]);
  const r1 = negativa(fifo);
  assert.equal(r1.status, 0);
  assert.match(r1.stdout, /"permissionDecision":"deny"/);
  // link simbólico para outro arquivo: não é seguido
  const alvo = path.join(dir, "alvo-do-link.txt");
  fs.writeFileSync(alvo, "intacto\n");
  const elo = path.join(dir, "elo.log");
  fs.symlinkSync(alvo, elo);
  const r2 = negativa(elo);
  assert.match(r2.stdout, /"permissionDecision":"deny"/);
  assert.equal(fs.readFileSync(alvo, "utf8"), "intacto\n", "o destino do link não recebe texto");
  // pasta que não existe
  const r3 = negativa(path.join(dir, "nao-existe", "x.log"));
  assert.match(r3.stdout, /"permissionDecision":"deny"/);
});

test("Agent/Task sem run_in_background passa (medido no Claude 2.1.335: sem o parâmetro o subagente já sobe em segundo plano)", () => {
  for (const t of ["Agent", "Task"]) assert.equal(negou(rodar(evento(t, { description: "x", prompt: "y" }))), null, t);
});

test("o log anota a negativa sem o texto do comando", () => {
  const segredo = "SEGREDO-NAO-VAZA-123";
  negou(rodar(bash(`sleep 90 # ${segredo}`)));
  negou(rodar(bash(`API=${segredo} tail -f /tmp/x`)));
  const texto = fs.readFileSync(log, "utf8");
  assert.match(texto, /negou \| regra=sleep ferramenta=Bash/);
  assert.match(texto, /regra=seguir-log/);
  assert.ok(!texto.includes(segredo), "o log não pode ter o comando");
});

test("dgclaw-card esperar: a negativa orienta estado, ler e monitor do card existente, nunca abrir outro", () => {
  for (const [args, env] of [[[], {}], [["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "1" }]] as Array<[string[], Record<string, string>]>) {
    const m = negou(rodar(bash("dgclaw-card esperar c_1"), args, env)) ?? "";
    assert.match(m, /dgclaw-card estado c_1/);
    assert.match(m, /dgclaw-card ler c_1/);
    assert.match(m, /dgclaw-monitor add c_1/);
    assert.doesNotMatch(m, /dgclaw-card abrir|--pedido-arquivo/);
  }
});

test("a atualização real com --segundo-plano só passa na conversa principal; card e subagente ficam com consulta e simulação", () => {
  const real = "sudo dgclaw atualizar --ok-do-dono --segundo-plano";
  assert.equal(negou(rodar(bash(real))), null, "principal");
  for (const [rotulo, e] of [
    ["card", rodar(bash(real), ["--so-reinicio"])],
    ["subagente", rodar(bash(real, {}, { agent_id: "a1" }))],
    ["card Codex", rodar(bash(real), ["--motor", "codex"], { DGCLAW_TRAVA_CONVERSA: "reinicio" })],
  ] as Array<[string, Saida]>) {
    const m = negou(e) ?? "";
    assert.match(m, /devolva esta etapa à conversa principal/, rotulo);
  }
  for (const ok of ["sudo dgclaw atualizar --checar", "sudo dgclaw atualizar --simular --segundo-plano", "dgclaw atualizar --parecer", "dgclaw atualizar --aviso"]) {
    assert.equal(negou(rodar(bash(ok), ["--so-reinicio"])), null, ok);
  }
});

test("Monitor: o comando passa só pelas regras de autorreinício, nos dois modos", () => {
  for (const args of [[], ["--so-reinicio"]]) {
    assert.ok(negou(rodar(evento("Monitor", { command: "sudo dgclaw atualizar --ok-do-dono", description: "x", timeout_ms: 5000 }), args)), "atualizar");
    assert.ok(negou(rodar(evento("Monitor", { command: "systemctl restart dgclaw-admin" }), args)), "systemctl");
    assert.equal(negou(rodar(evento("Monitor", { command: "./install.sh --usuario ana" }), args)), null, "install.sh não reinicia o Admin");
    assert.equal(negou(rodar(evento("Monitor", { command: "tail -f /var/log/x.log" }), args)), null, "acompanhar log é o uso legítimo");
    assert.equal(negou(rodar(evento("Monitor", { command: "while true; do sleep 5; echo x; done" }), args)), null);
  }
});

test("comandos depois de then/do/else/elif/if/while/until/! são reconhecidos, no modo principal e no card", () => {
  const cmds = [
    "if systemctl is-active dgclaw-admin; then systemctl restart dgclaw-admin; fi",
    "if ! systemctl is-active dgclaw-admin; then sudo systemctl restart dgclaw-admin; else echo ok; fi",
    "while ! test -f /x; do systemctl stop dgclaw-admin; done",
    "if false; then :; elif true; then systemctl kill dgclaw-admin; fi",
    "! systemctl restart dgclaw-admin",
    "if true\nthen\n  sudo dgclaw atualizar --ok-do-dono\nfi",
  ];
  for (const cmd of cmds) {
    assert.ok(negou(rodar(bash(cmd))), `principal: ${cmd}`);
    assert.ok(negou(rodar(bash(cmd), ["--so-reinicio"])), `card: ${cmd}`);
  }
  assert.equal(negou(rodar(bash("if systemctl is-active dgclaw-admin; then echo then systemctl restart dgclaw-admin; fi"))), null);
});

test("-h é ajuda, como na CLI: nunca recebe orientação de operação real", () => {
  for (const cmd of ["dgclaw atualizar -h", "sudo dgclaw atualizar --ok-do-dono -h", "./install.sh -h", "dgclaw restaurar -h"]) {
    assert.equal(negou(rodar(bash(cmd))), null, `principal: ${cmd}`);
    assert.equal(negou(rodar(bash(cmd), ["--so-reinicio"])), null, `card: ${cmd}`);
  }
});

test("dgclaw restaurar real: negado na principal, no card e no subagente, sem receita, inclusive por systemd-run; simulação livre", () => {
  const reais = [
    "sudo dgclaw restaurar /var/backups/dgclaw/20261018-093000-manual",
    "dgclaw --mesmo-assim restaurar /x",
    "sudo systemd-run --unit=dgclaw-restaurar-x --collect /usr/local/bin/dgclaw restaurar /var/backups/dgclaw/b",
    "sudo systemd-run --collect $(command -v dgclaw) restaurar /x",
    "sudo $(command -v dgclaw) restaurar /x",
  ];
  for (const cmd of reais) {
    for (const [rotulo, e] of [
      ["principal", rodar(bash(cmd))],
      ["principal em segundo plano", rodar(bash(cmd, { run_in_background: true }))],
      ["card", rodar(bash(cmd), ["--so-reinicio"])],
      ["subagente", rodar(bash(cmd, {}, { agent_id: "a1" }))],
    ] as Array<[string, Saida]>) {
      const m = negou(e) ?? "";
      assert.match(m, /deve ser rodada pelo dono, no terminal do servidor/, `${rotulo}: ${cmd}`);
      assert.doesNotMatch(m, /systemd-run|sudo dgclaw restaurar \S+ (?!--simular)/, `${rotulo}: sem receita real na mensagem`);
    }
  }
  for (const ok of ["sudo dgclaw restaurar /x --simular", "dgclaw restaurar --ensaio /x", "dgclaw --ensaio restaurar /x", "dgclaw -h restaurar", "dgclaw --simular restaurar /x", "dgclaw restaurar --ajuda", "dgclaw backup listar", "echo dgclaw restaurar"]) {
    assert.equal(negou(rodar(bash(ok))), null, ok);
    assert.equal(negou(rodar(bash(ok), ["--so-reinicio"])), null, `card: ${ok}`);
  }
});

test("dgclaw-card esperar: a regra vem antes do timeout, e a mensagem só fala do id se houver um no comando", () => {
  const m = negou(rodar(bash("dgclaw-card esperar card-exemplo --max 900", { timeout: 120000 }))) ?? "";
  assert.match(m, /O card card-exemplo já existe/);
  assert.match(m, /dgclaw-card estado card-exemplo/);
  assert.doesNotMatch(m, /dgclaw-card abrir|prende a conversa com o dono\. Rode/);
  const sem = negou(rodar(bash("dgclaw-card esperar"))) ?? "";
  assert.doesNotMatch(sem, /já existe/);
  assert.match(sem, /dgclaw-card estado <id>/);
  // abrir e esperar na mesma chamada: a negativa não afirma que existe um card
  const junto = negou(rodar(bash('saida="$(dgclaw-card abrir --provedor codex --titulo x)"; dgclaw-card esperar "$id" --max 900'))) ?? "";
  assert.doesNotMatch(junto, /já existe/);
});

test("espaço dentro de aspas ou escapado não vira argumento: a pasta 'a --simular b' não faz a restauração virar simulação", () => {
  for (const cmd of [
    'sudo dgclaw restaurar "/var/backups/a --simular b"',
    "sudo dgclaw restaurar '/var/backups/a --simular b'",
    "sudo dgclaw restaurar /var/backups/a\\ --simular\\ b",
    'sudo dgclaw atualizar --ok-do-dono "/x/a --simular b"',
    'sudo dgclaw atualizar --ok-do-dono --segundo-plano "a --simular b"',
  ]) {
    const principal = negou(rodar(bash(cmd)));
    assert.ok(principal || cmd.includes("--segundo-plano"), `principal: ${cmd}`);
    assert.ok(negou(rodar(bash(cmd), ["--so-reinicio"])), `card: ${cmd}`);
  }
  // a opção como argumento próprio continua valendo
  for (const cmd of ['sudo dgclaw restaurar "/var/backups/a b" --simular', "sudo dgclaw atualizar --simular '/x y'"]) {
    assert.equal(negou(rodar(bash(cmd), ["--so-reinicio"])), null, cmd);
  }
});

test("continuação de linha (barra + quebra) é juntada antes de classificar, nas duas grafias", () => {
  assert.equal(negou(rodar(bash("sudo dgclaw atualizar \\\n  --simular"), ["--so-reinicio"])), null, "quebra entre os argumentos");
  assert.equal(negou(rodar(bash("sudo dgclaw atualizar --sim\\\nular"), ["--so-reinicio"])), null, "quebra no meio da opção");
  assert.equal(negou(rodar(bash("sudo dgclaw restaurar /x \\\n --simular"))), null);
  assert.equal(negou(rodar(bash("sudo dgclaw atualizar \\\r\n  --checar"))), null, "com CRLF");
  assert.ok(negou(rodar(bash("sudo dgclaw atualizar \\\n --ok-do-dono"))), "a real continua negada");
  assert.ok(negou(rodar(bash("sudo systemctl restart \\\n dgclaw-admin"))));
});

test("regex sem retrocesso: entradas adversariais grandes são decididas rápido e a decisão continua certa", () => {
  const casos: Array<[string, string]> = [
    ["muitas opções antes do npm", "npm " + "--a b ".repeat(1700) + "x"],
    ["opções do npm com valor e ci no fim", "npm " + "--a b ".repeat(1500) + "ci"],
    ["sudo com muitas opções", "sudo " + "-a ".repeat(3000) + "ls"],
    ["variáveis de ambiente em fila", "A=b ".repeat(2500) + "ls"],
    ["systemctl com muitos tokens", "systemctl restart " + "a ".repeat(4000) + "dgclaw-admin2"],
    ["barras e install.sh", "/".repeat(9000) + "x install.sh"],
    ["tail com um token enorme", "tail -" + "f".repeat(9000) + "!"],
    ["muitos heredocs sem fim", "cat <<a\n".repeat(1200)],
    ["aspas e barras", '"' + "\\".repeat(4000) + "x".repeat(4000)],
    ["systemd-run com muitos tokens", "systemd-run " + "a ".repeat(4000) + "dgclaw restaurar"],
  ];
  for (const [rotulo, cmd] of casos) {
    const ini = Date.now();
    const s = rodar(bash(cmd));
    negou(s);
    assert.ok(Date.now() - ini < 2500, `${rotulo}: ${Date.now() - ini} ms`);
  }
  // o limite de tamanho: o que passa de 10 000 caracteres não é avaliado, mas o começo continua valendo
  assert.ok(negou(rodar(bash("sudo dgclaw atualizar --ok-do-dono; " + "x".repeat(20000)))));
  // as regras de token continuam certas
  assert.ok(negou(rodar(bash("npm --prefix runner ci"))));
  assert.ok(negou(rodar(bash("npm --silent run build"))));
  assert.equal(negou(rodar(bash("npm --prefix runner test"))), null);
  assert.ok(negou(rodar(bash("tail -n 5 -F /tmp/x"))));
  assert.equal(negou(rodar(bash("tail -n 50 /tmp/x"))), null);
  assert.ok(negou(rodar(bash("journalctl -u x --follow"))));
});

test("comando acima do limite é recusado em qualquer sessão; no limite exato segue como hoje", () => {
  const com = (n: number) => "echo " + "a".repeat(n - 5);
  for (const args of [[], ["--so-reinicio"]]) {
    const motivo = negou(rodar(bash(com(10001)), args));
    assert.match(motivo ?? "", /demais para conferir/);
    assert.match(motivo ?? "", /script/);
    assert.equal(negou(rodar(bash(com(10000)), args)), null, "10.000 caracteres segue como hoje");
  }
});
