import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  abrirServidorDeHooks, alimentarTela, chaveFalsa, esperarAte, lerLinhasJson, logarClaude, logarCodex, prepararAmbiente,
} from "./apoio-teste.js";

// Diálogo de permissão pedido por subagente em segundo plano (sequência medida no Claude Code 2.1.296).
const amb = prepararAmbiente("permissao-subagente");
const { Sessao } = await import("./sessao.js");
const { HOOK_HANDLER_SOURCE } = await import("./hook-handler-source.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { STOP_CONFIRM_MS } = await import("./sessao/constantes.js");

process.env.ANTHROPIC_API_KEY = chaveFalsa();

let n = 0;
const abertas: Array<{ parar(m: string): void }> = [];
const servidores: Array<{ fechar(): void }> = [];
test.after(() => {
  for (const s of abertas) s.parar("fim do arquivo de testes");
  for (const h of servidores) h.fechar();
});

const BORDA = "\u2500".repeat(120);
const TELA_COM_DIALOGO = "\u001b[2J\u001b[H Bash command\r\n\r\n Do you want to proceed?\r\n \u276f 1. Yes\r\n   2. No\r\n Esc to cancel\r\n";
const TELA_COM_CAIXA = `\u001b[2J\u001b[H${BORDA}\r\n\u276f \r\n${BORDA}\r\n? for shortcuts\r\n\u001b[3A\u001b[3G`;

async function subirSessao(provedor: "claude" | "codex") {
  if (provedor === "claude") logarClaude(amb);
  else logarCodex(amb);
  n += 1;
  const id = `perm-${n}`;
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const ref: { s?: InstanceType<typeof Sessao> } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  if (provedor === "codex") gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "codex", auth: "assinatura", modelo: "" } as never);
  const cwd = path.join(amb.raiz, `casa-${n}`);
  fs.mkdirSync(cwd, { recursive: true });
  const cfg = { name: id, cwd, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" };
  const s = new Sessao({ id, slug: id, config: cfg as never }, hooks.porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
    quietoParaOlharTranscriptMs: 60_000,
  } as never);
  ref.s = s;
  abertas.push(s);
  servidores.push(hooks);
  await s.subir("nova");
  return { s, pasta, id };
}

async function nova() {
  const { s, pasta } = await subirSessao("claude");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const settings = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  const nonce: string = settings.hooks.Stop[0].hooks[0].command.match(/--nonce ([0-9a-f]+)/)[1];
  const hook = (event: string, extra: Record<string, unknown> = {}) => s.receberHook({ agentId: s.id, event, nonce, ...extra });
  const escritas: string[] = [];
  s.proc!.write = (t: string) => void escritas.push(t);
  await alimentarTela(s, TELA_COM_DIALOGO);
  return { s, hook, escritas, settings };
}

const E = { subagentId: "agente-e", toolName: "Bash" };
const F = { subagentId: "agente-f", toolName: "Bash" };
const HE = "e".repeat(32);
const HF = "f".repeat(32);
type Hook = (event: string, extra?: Record<string, unknown>) => unknown;
const pre = (hook: Hook, a: typeof E, id: string, h: string) => hook("PreToolUse", { ...a, toolUseId: id, entradaHash: h });
/** `haMs`: há quanto tempo o hook do pedido rodou. Por padrão antigo e 1 s depois do anterior. */
let relogio = 0;
const pede = (hook: Hook, a: typeof E, h: string, haMs?: number) =>
  hook("PermissionRequest", { ...a, entradaHash: h, hookEm: Date.now() - (haMs ?? 30_000 - 1_000 * (relogio++ % 20)) });

function confere(s: InstanceType<typeof Sessao>, passo: string, status: string, pendenteId: string | null, sub: string | null) {
  assert.equal(s.estado.status, status, `${passo}: status`);
  assert.equal(s.estado.pendenteId ?? null, pendenteId, `${passo}: pendenteId`);
  assert.equal(s.estado.pendenteSubagente ?? null, sub, `${passo}: pendenteSubagente`);
}

/** Principal com os dois subagentes, cada um com um diálogo pedido e o aviso já recebido. */
function doisPedidos(hook: Hook) {
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  pre(hook, F, "toolu_F", HF);
  pede(hook, F, HF);
  hook("Notification");
}

test("a) sequência medida com dois subagentes", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  confere(s, "PreToolUse E", "working", null, null);
  pede(hook, E, HE);
  confere(s, "PermissionRequest E", "working", null, null);
  hook("Stop");
  pre(hook, F, "toolu_F", HF);
  confere(s, "PreToolUse F", "working", null, null);
  pede(hook, F, HF);
  confere(s, "PermissionRequest F", "working", null, null);
  hook("Notification");
  confere(s, "Notification", "waiting_input", "toolu_E", "agente-e");
  hook("Notification");
  confere(s, "segunda Notification", "waiting_input", "toolu_E", "agente-e");
  hook("PostToolUse", { ...E, toolUseId: "toolu_E" });
  confere(s, "PostToolUse E", "waiting_input", "toolu_F", "agente-f");
  hook("SubagentStop", { subagentId: E.subagentId });
  confere(s, "SubagentStop E", "waiting_input", "toolu_F", "agente-f");
  const antes = s.promptsAceitos;
  hook("UserPromptSubmit");
  confere(s, "UserPromptSubmit (tarefa concluída)", "waiting_input", "toolu_F", "agente-f");
  assert.equal(s.promptsAceitos, antes + 1);
  hook("Stop");
  await new Promise((r) => setTimeout(r, STOP_CONFIRM_MS + 300));
  confere(s, "Stop com o diálogo de F aberto", "waiting_input", "toolu_F", "agente-f");
  hook("SubagentStop", { subagentId: F.subagentId });
  confere(s, "SubagentStop F", "working", null, null);
  hook("UserPromptSubmit");
  confere(s, "UserPromptSubmit final", "working", null, null);
  hook("Stop");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000);
});

test("b) um subagente com a principal ociosa: id e subagente certos, e volta a working no SubagentStop", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  hook("Stop");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000);
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  confere(s, "pedido", "idle", null, null);
  hook("Notification");
  confere(s, "Notification", "waiting_input", "toolu_E", "agente-e");
  hook("SubagentStop", { subagentId: E.subagentId });
  confere(s, "SubagentStop", "working", null, null);
});

test("c) ferramenta de outro subagente depois do Notification não derruba o waiting_input", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  hook("Notification");
  assert.equal(s.estado.status, "waiting_input");
  pre(hook, F, "toolu_F", HF);
  assert.equal(s.estado.status, "waiting_input", "o PreToolUse de outro subagente não responde o diálogo");
  hook("PostToolUse", { ...F });
  hook("SubagentStop", { subagentId: F.subagentId });
  confere(s, "outro subagente", "waiting_input", "toolu_E", "agente-e");
});

test("d) UserPromptSubmit da principal com diálogo aberto conta o recibo e não muda o status", async () => {
  const { s, hook } = await nova();
  doisPedidos(hook);
  const antes = s.promptsAceitos;
  hook("UserPromptSubmit");
  assert.equal(s.promptsAceitos, antes + 1);
  confere(s, "UserPromptSubmit", "waiting_input", "toolu_E", "agente-e");
  hook("PreToolUse", { toolName: "Read", toolUseId: "toolu_P" });
  hook("PreCompact");
  confere(s, "ferramenta e compactação da principal", "waiting_input", "toolu_E", "agente-e");
});

test("e) caixa de composição visível no UserPromptSubmit: não há diálogo, a fila de pedidos é limpa", async () => {
  const { s, hook } = await nova();
  doisPedidos(hook);
  await alimentarTela(s, TELA_COM_CAIXA);
  hook("UserPromptSubmit");
  confere(s, "UserPromptSubmit", "working", null, null);
  hook("Notification");
  assert.equal(s.estado.pendenteSubagente ?? null, null);
});

test("f) aprovar por API com dois na fila troca o id na hora, e repetir o id velho dá 409 sem escrever", async () => {
  const { s, hook, escritas } = await nova();
  doisPedidos(hook);
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_E"), { ok: true });
  confere(s, "aprovado E", "waiting_input", "toolu_F", "agente-f");
  const r = s.responderPermissao("aprovar", "toolu_E");
  assert.ok(!r.ok && r.status === 409 && r.code === "PERMISSAO_DIFERENTE");
  assert.deepEqual(escritas, ["1"]);
  // E segue depois da aprovação: não mexe no pedido de F.
  pre(hook, E, "toolu_E2", HE);
  confere(s, "E seguiu", "waiting_input", "toolu_F", "agente-f");
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_F"), { ok: true });
  hook("SubagentStop", { subagentId: F.subagentId });
  confere(s, "F terminou logo depois de aprovado", "working", null, null);
});

test("f2) o próximo pedido sem id não aceita o clique repetido do anterior", async () => {
  const { s, hook, escritas } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  pede(hook, F, HF);
  hook("Notification");
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_E"), { ok: true });
  const r = s.responderPermissao("aprovar", "toolu_E");
  assert.ok(!r.ok && r.code === "PERMISSAO_DIFERENTE");
  assert.deepEqual(escritas, ["1"]);
});

test("g) hash que não casa: id null com pendenteSubagente preenchido", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HF);
  hook("Notification");
  confere(s, "Notification", "waiting_input", null, "agente-e");
});

test("h) o settings tem PermissionRequest no Claude e não no Codex", async () => {
  const { settings } = await nova();
  assert.match(settings.hooks.PermissionRequest[0].hooks[0].command, /--event PermissionRequest/);
  assert.equal(settings.hooks.PermissionRequest[0].matcher, "");
  const { s, pasta, id } = await subirSessao("codex");
  const entrada = () => lerLinhasJson(amb.logDosClis).find((l) => l.bin === "codex" && l.argv.some((a: string) => a.includes(`"--agent","${id}"`)));
  await esperarAte(() => entrada() !== undefined, 5_000, "o Codex abrir");
  for (const arquivo of [path.join(pasta, "runner-hooks", `${s.id}.settings.json`), path.join(amb.codexHome, "hooks.json")]) {
    if (fs.existsSync(arquivo)) assert.equal(fs.readFileSync(arquivo, "utf8").includes("PermissionRequest"), false, arquivo);
  }
  assert.equal(entrada()!.argv.join(" ").includes("PermissionRequest"), false);
});

test("i) o handler manda o mesmo entradaHash no PreToolUse e no PermissionRequest, sem o comando", async () => {
  const hooks = await abrirServidorDeHooks(() => undefined);
  servidores.push(hooks);
  const arquivo = path.join(amb.raiz, "handler-hash.mjs");
  fs.writeFileSync(arquivo, HOOK_HANDLER_SOURCE);
  const rodar = (event: string) => new Promise<string>((ok) => {
    const p = spawn(process.execPath, [arquivo, "--event", event, "--agent", "a1", "--port", String(hooks.porta), "--nonce", "n1"], { stdio: ["pipe", "pipe", "ignore"] });
    let saida = "";
    p.stdout.on("data", (d) => (saida += d));
    p.stdin.end(JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo comando-que-nao-sai" } }));
    p.on("close", () => ok(saida));
  });
  for (const ev of ["PreToolUse", "PermissionRequest", "PostToolUse"]) assert.equal(await rodar(ev), "", "o handler não escreve no stdout");
  const [a, b, c] = hooks.recebidos;
  assert.match(a.entradaHash, /^[0-9a-f]{32}$/);
  assert.equal(a.entradaHash, b.entradaHash);
  assert.equal(c.entradaHash, null);
  assert.equal(JSON.stringify(hooks.recebidos).includes("comando-que-nao-sai"), false);
});

test("ordem: o pedido de E que chega depois do de F, com hora anterior, volta a ser o da tela", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pre(hook, F, "toolu_F", HF);
  pede(hook, F, HF, 8_000);
  hook("Notification");
  confere(s, "só F", "waiting_input", "toolu_F", "agente-f");
  pede(hook, E, HE, 9_000);
  confere(s, "E atrasado", "waiting_input", "toolu_E", "agente-e");
  assert.equal(s.pedidosDePermissao.length, 2);
});

test("ordem: hookEm inválido, futuro ou velho demais vale a hora de chegada, e o POST repetido não duplica", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  for (const [i, ruim] of ["ontem", Number.NaN, Date.now() + 60_000, Date.now() - 120_000].entries()) {
    const antes = Date.now();
    hook("PermissionRequest", { subagentId: `agente-${i}`, toolName: "Bash", entradaHash: HE, hookEm: ruim });
    const p = s.pedidosDePermissao.at(-1)!;
    assert.ok(p.em >= antes && p.em <= Date.now(), `hookEm ${String(ruim)}`);
  }
  s.pedidosDePermissao.length = 0;
  const quando = Date.now() - 5_000;
  for (let i = 0; i < 2; i++) hook("PermissionRequest", { ...E, entradaHash: HE, hookEm: quando });
  assert.equal(s.pedidosDePermissao.length, 1);
});

test("ordem: dois agentes com menos de 300 ms ficam sem id e sem dono no estado, e a retirada usa o dono real", async () => {
  const { s, hook, escritas } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pre(hook, F, "toolu_F", HF);
  const base = Date.now() - 8_000;
  hook("PermissionRequest", { ...E, entradaHash: HE, hookEm: base });
  hook("PermissionRequest", { ...F, entradaHash: HF, hookEm: base + 100 });
  hook("Notification");
  confere(s, "ambíguos", "waiting_input", null, null);
  const r = s.responderPermissao("aprovar", "toolu_E");
  assert.ok(!r.ok && r.code === "PERMISSAO_DIFERENTE");
  assert.deepEqual(escritas, []);
  hook("SubagentStop", { subagentId: E.subagentId });
  assert.deepEqual(s.pedidosDePermissao.map((p) => p.subagentId), ["agente-f"]);
  confere(s, "a marca fica no que sobrou", "waiting_input", null, null);
  hook("SubagentStop", { subagentId: F.subagentId });
  confere(s, "os dois saíram", "working", null, null);
});

test("PreToolUse logo depois do pedido (chamada paralela) não o retira nem muda o status; passados 3 s, retira", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE, 500);
  hook("Notification");
  pre(hook, E, "toolu_E2", HF);
  confere(s, "paralela", "waiting_input", "toolu_E", "agente-e");
  assert.equal(s.pedidosDePermissao.length, 1);
  s.pedidosDePermissao[0].em -= 3_000;
  pre(hook, E, "toolu_E3", HF);
  confere(s, "respondido", "working", null, null);
});

test("segunda resposta ao mesmo pedido: 409 por 10 s, depois libera; a marca cai quando outro vira o primeiro", async () => {
  const { s, hook, escritas } = await nova();
  let agora = 1_000_000;
  s.agora = () => agora;
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pre(hook, F, "toolu_F", HF);
  pede(hook, E, HE, 8_000);
  hook("Notification");
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_E"), { ok: true });
  agora += 9_000;
  for (const id of ["toolu_E", undefined]) {
    const r = s.responderPermissao("aprovar", id);
    assert.ok(!r.ok && r.status === 409 && r.code === "PERMISSAO_JA_RESPONDIDA");
  }
  assert.deepEqual(escritas, ["1"]);
  agora += 1_000;
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_E"), { ok: true }, "a tecla pode ter se perdido");
  // Pedido novo com a sessão ainda em waiting_input: aparece na hora e pode ser respondido.
  pede(hook, F, HF, 100);
  confere(s, "pedido novo depois da resposta", "waiting_input", "toolu_F", "agente-f");
  assert.deepEqual(s.responderPermissao("aprovar", "toolu_F"), { ok: true });
});

test("Notification repetida em waiting_input aponta para o primeiro da fila", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  hook("Notification");
  confere(s, "sem pedido", "waiting_input", null, null);
  pre(hook, E, "toolu_E", HE);
  confere(s, "PreToolUse de E sem fila", "working", null, null);
  pede(hook, E, HE, 8_000);
  hook("Notification");
  s.mudar({ pendenteId: "toolu_velho", pendenteSubagente: null });
  hook("Notification");
  confere(s, "repetida", "waiting_input", "toolu_E", "agente-e");
});

test("tecla pelo terminal com dois na fila: ninguém sabe qual está na tela, e o id de E dá 409 sem escrita", async () => {
  const { s, hook, escritas } = await nova();
  doisPedidos(hook);
  s.registrarEscritaDeFora("1");
  confere(s, "tecla de fora", "waiting_input", null, null);
  const r = s.responderPermissao("aprovar", "toolu_E");
  assert.ok(!r.ok && r.status === 409 && r.code === "PERMISSAO_DIFERENTE");
  assert.deepEqual(escritas, []);
});

test("tecla pelo terminal com um pedido só não muda nada", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE, 8_000);
  hook("Notification");
  s.registrarEscritaDeFora("1");
  confere(s, "um só", "waiting_input", "toolu_E", "agente-e");
});
