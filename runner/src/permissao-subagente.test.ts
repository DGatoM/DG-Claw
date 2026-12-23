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
const { conferirDialogosNaTela } = await import("./sessao/eventos.js");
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
const pede = (hook: Hook, a: typeof E, h: string, eventoId?: string) => hook("PermissionRequest", { ...a, entradaHash: h, eventoId });
const principal = { toolName: "Bash" } as typeof E;

type S = InstanceType<typeof Sessao>;
function confere(s: S, passo: string, status: string, pendenteId: string | null, sub: string | null) {
  assert.equal(s.estado.status, status, `${passo}: status`);
  assert.equal(s.estado.pendenteId ?? null, pendenteId, `${passo}: pendenteId`);
  assert.equal(s.estado.pendenteSubagente ?? null, sub, `${passo}: pendenteSubagente`);
  if (status === "waiting_input") assert.match(s.estado.pendentePedido ?? "", /^[0-9a-f-]{36}$/, `${passo}: pendentePedido`);
  else assert.equal(s.estado.pendentePedido ?? null, null, `${passo}: pendentePedido`);
}
const responde = (s: S, pedido = s.estado.pendentePedido) => s.responderPermissao("aprovar", { pedido });
const recusa = (r: ReturnType<S["responderPermissao"]>, code: string) => assert.ok(!r.ok && r.status === 409 && r.code === code, JSON.stringify(r));
/** Faz os pedidos abertos parecerem ter mais de 3 s. */
const envelhece = (s: S) => s.pedidosDePermissao.forEach((p) => (p.em -= 3_001));

/** Um diálogo do agente, já com o aviso. */
function umPedido(hook: Hook, a = E, id = "toolu_E", h = HE) {
  hook("UserPromptSubmit");
  pre(hook, a, id, h);
  pede(hook, a, h);
  hook("Notification");
}
function doisPedidos(hook: Hook) {
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  pre(hook, F, "toolu_F", HF);
  pede(hook, F, HF);
  hook("Notification");
}

test("sequência medida com dois subagentes", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  confere(s, "PermissionRequest E", "working", null, null);
  hook("Stop");
  pre(hook, F, "toolu_F", HF);
  pede(hook, F, HF);
  hook("Notification");
  confere(s, "Notification", "waiting_input", null, null);
  const identidade = s.estado.pendentePedido;
  hook("PostToolUse", { ...E, toolUseId: "toolu_E" });
  hook("SubagentStop", { subagentId: E.subagentId });
  confere(s, "SubagentStop E", "waiting_input", null, null);
  assert.equal(s.estado.pendentePedido, identidade);
  const antes = s.promptsAceitos;
  hook("UserPromptSubmit");
  assert.equal(s.promptsAceitos, antes + 1);
  hook("Stop");
  await new Promise((r) => setTimeout(r, STOP_CONFIRM_MS + 300));
  confere(s, "Stop com o diálogo de F aberto", "waiting_input", null, null);
  hook("SubagentStop", { subagentId: F.subagentId });
  confere(s, "SubagentStop F", "working", null, null);
  hook("UserPromptSubmit");
  hook("Stop");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000);
});

test("um subagente com a principal ociosa: identificado, e volta a working no SubagentStop", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  hook("Stop");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000);
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HE);
  hook("Notification");
  confere(s, "Notification", "waiting_input", "toolu_E", "agente-e");
  hook("SubagentStop", { subagentId: E.subagentId });
  confere(s, "SubagentStop", "working", null, null);
});

test("duas aprovações com a mesma identidade e dois pedidos: a segunda é 409 e nada é escrito", async () => {
  const { s, hook, escritas } = await nova();
  doisPedidos(hook);
  const identidade = s.estado.pendentePedido;
  assert.deepEqual(responde(s, identidade), { ok: true });
  recusa(responde(s, identidade), "PERMISSAO_DIFERENTE");
  assert.deepEqual(escritas, ["1"]);
});

test("resposta sem identidade: 409 PEDIDO_NAO_INFORMADO sem escrever", async () => {
  const { s, hook, escritas } = await nova();
  umPedido(hook);
  recusa(s.responderPermissao("aprovar"), "PEDIDO_NAO_INFORMADO");
  recusa(s.responderPermissao("negar", { toolUseId: null, pedido: "" }), "PEDIDO_NAO_INFORMADO");
  assert.deepEqual(escritas, []);
});

test("Notification sem PermissionRequest publica id null, mesmo com PreToolUse recente da principal", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Bash", toolUseId: "toolu_P", entradaHash: HE });
  hook("Notification");
  confere(s, "sem pedido", "waiting_input", null, null);
});

test("PreToolUse atrasado do mesmo agente não retira o pedido com o diálogo na tela", async () => {
  const { s, hook } = await nova();
  umPedido(hook);
  envelhece(s);
  pre(hook, E, "toolu_E2", HF);
  confere(s, "outra chamada de E", "waiting_input", "toolu_E", "agente-e");
  assert.equal(s.pedidosDePermissao.length, 1);
});

test("três pedidos juntos ficam todos incertos até a caixa voltar à tela, e aí nada mais é escrito", async () => {
  const { s, hook, escritas } = await nova();
  hook("UserPromptSubmit");
  for (const [a, id, h] of [[E, "toolu_E1", HE], [E, "toolu_E2", HF], [F, "toolu_F", HF]] as const) {
    pre(hook, a, id, h);
    pede(hook, a, h);
  }
  hook("Notification");
  const vistas = new Set<string>();
  for (let i = 0; i < 3; i++) {
    confere(s, `resposta ${i}`, "waiting_input", null, null);
    vistas.add(s.estado.pendentePedido!);
    assert.equal(s.pedidosDePermissao.length, 3);
    assert.deepEqual(responde(s), { ok: true });
  }
  assert.equal(vistas.size, 3, "incertos seguidos têm identidades diferentes");
  await alimentarTela(s, TELA_COM_CAIXA);
  recusa(responde(s), "PERMISSAO_JA_RESPONDIDA");
  assert.equal(escritas.length, 3);
  envelhece(s);
  conferirDialogosNaTela(s);
  confere(s, "sem diálogo na tela", "working", null, null);
  assert.equal(s.pedidosDePermissao.length, 0);
  assert.equal(s.pedidosIncertos, false);
});

test("com um dos dois encerrado, o que sobra continua incerto", async () => {
  const { s, hook } = await nova();
  doisPedidos(hook);
  assert.deepEqual(responde(s), { ok: true });
  hook("SubagentStop", { subagentId: E.subagentId });
  confere(s, "sobra um", "waiting_input", null, null);
  assert.equal(s.pedidosDePermissao.length, 1);
});

test("aprovado por API com a principal ociosa: a vigia vê a caixa na tela e tira a espera sem evento", async () => {
  const { s, hook } = await nova();
  umPedido(hook);
  assert.deepEqual(responde(s), { ok: true });
  await alimentarTela(s, TELA_COM_CAIXA);
  conferirDialogosNaTela(s);
  confere(s, "resposta recente", "waiting_input", "toolu_E", "agente-e");
  s.permissaoRespondida!.em -= 3_001;
  conferirDialogosNaTela(s);
  confere(s, "caixa na tela", "working", null, null);
});

test("POST repetido depois de respondido não volta, nem libera a resposta repetida", async () => {
  const { s, hook, escritas } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  const eventoId = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
  pede(hook, E, HE, eventoId);
  hook("Notification");
  const identidade = s.estado.pendentePedido;
  assert.deepEqual(responde(s), { ok: true });
  pede(hook, E, HE, eventoId);
  assert.equal(s.pedidosDePermissao.length, 0);
  assert.equal(s.estado.pendentePedido, identidade);
  recusa(responde(s), "PERMISSAO_JA_RESPONDIDA");
  assert.deepEqual(escritas, ["1"]);
});

test("depois de esvaziar, um pedido novo volta a ser identificado", async () => {
  const { s, hook } = await nova();
  doisPedidos(hook);
  hook("SubagentStop", { subagentId: E.subagentId });
  hook("SubagentStop", { subagentId: F.subagentId });
  pre(hook, E, "toolu_E2", HE);
  pede(hook, E, HE);
  hook("Notification");
  confere(s, "pedido novo", "waiting_input", "toolu_E2", "agente-e");
});

test("pedidos em sequência do mesmo subagente: A aprovado por API, depois B aparece identificado", async () => {
  const { s, hook, escritas } = await nova();
  umPedido(hook, E, "toolu_A", HE);
  const a = s.estado.pendentePedido;
  assert.deepEqual(s.responderPermissao("aprovar", { toolUseId: "toolu_A", pedido: a }), { ok: true });
  confere(s, "A respondido mantém a identidade", "waiting_input", "toolu_A", "agente-e");
  pede(hook, E, HF);
  confere(s, "B sem PreToolUse ainda", "waiting_input", null, "agente-e");
  hook("SubagentStop", { subagentId: E.subagentId });
  umPedido(hook, E, "toolu_A2", HE);
  assert.deepEqual(responde(s), { ok: true });
  pre(hook, E, "toolu_B", HF);
  pede(hook, E, HF);
  hook("Notification");
  confere(s, "B", "waiting_input", "toolu_B", "agente-e");
  recusa(responde(s, a), "PERMISSAO_DIFERENTE");
  assert.equal(escritas.length, 2);
});

test("caixa na tela limpa a lista; antes de 3 s não limpa", async () => {
  const { s, hook } = await nova();
  umPedido(hook);
  await alimentarTela(s, TELA_COM_CAIXA);
  pre(hook, F, "toolu_F", HF);
  confere(s, "pedido recente", "waiting_input", "toolu_E", "agente-e");
  envelhece(s);
  pre(hook, F, "toolu_F2", HF);
  confere(s, "caixa na tela", "working", null, null);
  assert.equal(s.pedidosDePermissao.length, 0);
});

test("principal: UserPromptSubmit retira o pedido dela e não o de subagente", async () => {
  const { s, hook } = await nova();
  umPedido(hook, principal, "toolu_P");
  hook("UserPromptSubmit");
  confere(s, "principal seguiu", "working", null, null);
  umPedido(hook);
  hook("UserPromptSubmit");
  hook("PreCompact");
  confere(s, "subagente continua", "waiting_input", "toolu_E", "agente-e");
});

test("passados 10 s, só repete a tecla se a caixa de composição não estiver na tela", async () => {
  const { s, hook, escritas } = await nova();
  let agora = 1_000_000;
  s.agora = () => agora;
  umPedido(hook);
  assert.deepEqual(responde(s), { ok: true });
  agora += 9_999;
  recusa(responde(s), "PERMISSAO_JA_RESPONDIDA");
  agora += 1;
  assert.deepEqual(responde(s), { ok: true }, "o diálogo segue na tela: a tecla se perdeu");
  agora += 10_000;
  await alimentarTela(s, TELA_COM_CAIXA);
  recusa(responde(s), "PERMISSAO_JA_RESPONDIDA");
  assert.deepEqual(escritas, ["1", "1"]);
});

test("hash que não casa: id null com pendenteSubagente preenchido", async () => {
  const { s, hook } = await nova();
  hook("UserPromptSubmit");
  pre(hook, E, "toolu_E", HE);
  pede(hook, E, HF);
  hook("Notification");
  confere(s, "Notification", "waiting_input", null, "agente-e");
});

test("o settings tem PermissionRequest no Claude e não no Codex", async () => {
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

test("o handler manda o mesmo entradaHash no PreToolUse e no PermissionRequest, sem o comando", async () => {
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
  assert.match(a.eventoId, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.eventoId, b.eventoId, "um por execução");
  assert.equal(JSON.stringify(hooks.recebidos).includes("comando-que-nao-sai"), false);
});
