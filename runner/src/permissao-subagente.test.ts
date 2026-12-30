import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { Readable } from "node:stream";
import {
  abrirServidorDeHooks, alimentarTela, chaveFalsa, dormir, esperarAte, lerLinhasJson, lerTexto, logarClaude, logarCodex, portaLivre, prepararAmbiente,
} from "./apoio-teste.js";

// Permissão respondida pelo hook PermissionRequest: o handler de verdade, como processo filho, contra o servidor de hooks.
const amb = prepararAmbiente("permissao-subagente");
const { Sessao } = await import("./sessao.js");
const { lerCorpo } = await import("./http-util.js");
const { HOOK_HANDLER_SOURCE } = await import("./hook-handler-source.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { conferirDialogosNaTela } = await import("./sessao/eventos.js");
const { PEDIDOS_DE_PERMISSAO_MAX, STOP_CONFIRM_MS } = await import("./sessao/constantes.js");

process.env.ANTHROPIC_API_KEY = chaveFalsa();

const handler = path.join(amb.raiz, "handler.mjs");
fs.writeFileSync(handler, HOOK_HANDLER_SOURCE);

let n = 0;
const abertas: Array<{ parar(m: string): void }> = [];
const servidores: Array<{ fechar(): void }> = [];
const filhos: ChildProcess[] = [];
test.after(() => {
  for (const f of filhos) f.kill();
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

type S = InstanceType<typeof Sessao>;

async function nova() {
  const { s, pasta } = await subirSessao("claude");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const settings = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  const nonce: string = settings.hooks.Stop[0].hooks[0].command.match(/--nonce ([0-9a-f]+)/)[1];
  const hook = (event: string, extra: Record<string, unknown> = {}) =>
    s.receberHook({ agentId: s.id, event, nonce: event === "PermissionRequest" ? s.nonceDaPermissao! : nonce, ...extra });
  const escritas: string[] = [];
  s.proc!.write = (t: string) => void escritas.push(t);
  await alimentarTela(s, TELA_COM_DIALOGO);

  const arquivoDoNonce = path.join(pasta, "runner-hooks", `${s.id}.nonce`);
  /** Roda o handler como o Claude Code roda: argumentos no comando e o evento no stdin. */
  const rodar = (event: string, entrada: Record<string, unknown>, outro: { arquivo?: string; porta?: number } = {}) => {
    const credencial = event === "PermissionRequest" ? ["--nonce-arquivo", outro.arquivo ?? arquivoDoNonce] : ["--nonce", nonce];
    const p = spawn(process.execPath, [handler, "--event", event, "--agent", s.id, "--port", String(outro.porta ?? s.porta), ...credencial], { stdio: ["pipe", "pipe", "ignore"] });
    filhos.push(p);
    let saida = "";
    p.stdout!.on("data", (d) => (saida += d));
    const fim = new Promise<{ codigo: number | null; saida: string }>((ok) => p.on("close", (codigo) => ok({ codigo, saida })));
    p.stdin!.end(JSON.stringify(entrada));
    return { p, fim };
  };

  /** PreToolUse e PermissionRequest de um agente (sub null é a principal), e espera o runner anotar o pedido. */
  const pedir = async (sub: string | null, toolUseId: string, comando = "rm -rf *") => {
    const corpo = { tool_name: "Bash", tool_input: { command: comando }, cwd: "/home/agente", ...(sub ? { agent_id: sub } : {}) };
    await rodar("PreToolUse", { ...corpo, tool_use_id: toolUseId }).fim;
    const antes = s.pedidosDePermissao.length;
    const filho = rodar("PermissionRequest", corpo);
    await esperarAte(() => s.pedidosDePermissao.length === antes + 1, 8_000, "o pedido chegar");
    return { ...filho, pedido: s.pedidosDePermissao[antes].pedido };
  };
  // O caso comum: o subagente pede com o turno da principal aberto.
  hook("UserPromptSubmit");
  return { s, pasta, hook, rodar, pedir, escritas, settings, nonce, arquivoDoNonce };
}

const ALLOW = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
const DENY = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "A pessoa negou este pedido pelo painel." } } };
const SEM_DECISAO = { codigo: 0, saida: "" };

const recusa = (r: ReturnType<S["responderPermissao"]>, code: string) => assert.ok(!r.ok && r.status === 409 && r.code === code, JSON.stringify(r));
/** Faz a espera parecer ter mais de 3 s. */
const envelhece = (s: S) => {
  s.pedidosDePermissao.forEach((p) => (p.em -= 3_001));
  if (s.esperaNoTerminalEm !== null) s.esperaNoTerminalEm -= 3_001;
};
function esperando(s: S, toolUseId: string | null, subagentId: string | null) {
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  assert.equal(s.estado.pendenteId, toolUseId);
  assert.equal(s.estado.pendentePermissao?.toolUseId, toolUseId);
  assert.equal(s.estado.pendentePermissao?.subagentId, subagentId);
}
function semEspera(s: S, status = "working") {
  assert.equal(s.estado.status, status);
  assert.equal(s.estado.pendentePermissao, null);
  assert.equal(s.estado.pendenteId ?? null, null);
  assert.equal(s.pedidosDePermissao.length, 0);
}

for (const [quem, sub] of [["principal", null], ["subagente", "agente-e"]] as const) {
  for (const [decisao, esperado] of [["aprovar", ALLOW], ["negar", DENY]] as const) {
    test(`${decisao} um pedido de ${quem}: a decisão sai no stdout do hook`, async () => {
      const { s, hook, pedir, escritas } = await nova();
      hook("UserPromptSubmit");
      const p = await pedir(sub, "toolu_1");
      esperando(s, "toolu_1", sub);
      assert.deepEqual(s.estado.pendentePermissao, { pedido: p.pedido, toolUseId: "toolu_1", subagentId: sub, ferramenta: "Bash", titulo: "rm -rf *", comando: "rm -rf *", pasta: "/home/agente", inteiro: true });
      assert.deepEqual(s.responderPermissao(decisao, { toolUseId: "toolu_1", pedido: p.pedido }), { ok: true });
      const r = await p.fim;
      assert.equal(r.codigo, 0);
      assert.deepEqual(JSON.parse(r.saida), esperado);
      semEspera(s);
      assert.deepEqual(escritas, []);
    });
  }
}

test("o hook continua esperando depois do cinto de 2,5 s, e só o toolUseId não decide", async () => {
  const { s, pedir } = await nova();
  const p = await pedir("agente-e", "toolu_1");
  await dormir(3_000);
  assert.equal(p.p.exitCode, null);
  recusa(s.responderPermissao("aprovar", { toolUseId: "toolu_1" }), "PEDIDO_NAO_INFORMADO");
  assert.deepEqual(s.responderPermissao("aprovar", { toolUseId: "toolu_1", pedido: p.pedido }), { ok: true });
  assert.deepEqual(JSON.parse((await p.fim).saida), ALLOW);
});

test("dois pedidos decididos fora de ordem: cada decisão chega ao processo certo, e repetir é 409", async () => {
  const { s, pedir, escritas } = await nova();
  const a = await pedir("agente-e", "toolu_A", "echo a");
  const b = await pedir("agente-f", "toolu_B", "echo b");
  esperando(s, "toolu_A", "agente-e");
  recusa(s.responderPermissao("aprovar"), "PEDIDO_NAO_INFORMADO");
  recusa(s.responderPermissao("aprovar", { toolUseId: "toolu_A", pedido: b.pedido }), "PERMISSAO_DIFERENTE");
  assert.equal(s.pedidosDePermissao.length, 2);
  assert.deepEqual(s.responderPermissao("negar", { pedido: b.pedido }), { ok: true });
  assert.deepEqual(JSON.parse((await b.fim).saida), DENY);
  assert.equal(a.p.exitCode, null, "o outro hook segue esperando");
  esperando(s, "toolu_A", "agente-e");
  recusa(s.responderPermissao("aprovar", { pedido: b.pedido }), "PERMISSAO_DIFERENTE");
  assert.deepEqual(s.responderPermissao("aprovar", { pedido: a.pedido }), { ok: true });
  assert.deepEqual(JSON.parse((await a.fim).saida), ALLOW);
  recusa(s.responderPermissao("aprovar", { pedido: a.pedido }), "NAO_ESPERA_PERMISSAO");
  semEspera(s);
  assert.deepEqual(escritas, []);
});

test("hook morto tira o pedido da lista e o próximo aparece", async () => {
  const { s, pedir, escritas } = await nova();
  const a = await pedir("agente-e", "toolu_A", "echo a");
  const b = await pedir("agente-f", "toolu_B", "echo b");
  a.p.kill();
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido do hook morto sair");
  esperando(s, "toolu_B", "agente-f");
  b.p.kill();
  s.principalOciosa = true;
  s.enfileirarQuandoOcioso("mensagem que espera na fila");
  await esperarAte(() => s.pedidosDePermissao.length === 0, 8_000, "a lista esvaziar");
  assert.equal(s.estado.status, "waiting_input", "o diálogo passa para o terminal");
  assert.equal(s.tamanhoDaFila(), 1);
  assert.deepEqual(escritas, []);
  await alimentarTela(s, TELA_COM_CAIXA);
  envelhece(s);
  conferirDialogosNaTela(s);
  assert.equal(s.estado.status, "idle");
  assert.deepEqual(escritas, []);
});

test("hook da principal morto depois da Notification: a espera segue no terminal até a caixa voltar", async () => {
  const { s, hook, pedir, escritas } = await nova();
  const p = await pedir(null, "toolu_P", "echo p");
  hook("Notification");
  p.p.kill();
  await esperarAte(() => s.pedidosDePermissao.length === 0, 8_000, "o pedido do hook morto sair");
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  assert.equal(s.estado.pendentePermissao, null);
  envelhece(s);
  conferirDialogosNaTela(s);
  assert.equal(s.estado.status, "waiting_input", "com o diálogo na tela a espera segue");
  hook("PreToolUse", { toolName: "Read", toolUseId: "toolu_F", subagentId: "agente-f" });
  assert.equal(s.estado.status, "waiting_input", "o trabalho de um subagente não encerra a espera da principal");
  assert.notEqual(s.esperaNoTerminalEm, null);
  await alimentarTela(s, TELA_COM_CAIXA);
  conferirDialogosNaTela(s);
  semEspera(s);
  assert.deepEqual(escritas, []);
});

test("parar a sessão encerra os hooks sem decisão", async () => {
  const { s, pedir, escritas } = await nova();
  const a = await pedir(null, "toolu_A", "echo a");
  const b = await pedir("agente-f", "toolu_B", "echo b");
  s.parar("teste");
  assert.deepEqual(await a.fim, SEM_DECISAO);
  assert.deepEqual(await b.fim, SEM_DECISAO);
  semEspera(s, s.estado.status);
  assert.notEqual(s.estado.status, "waiting_input");
  assert.deepEqual(escritas, []);
});

test("nonce errado, lista cheia, runner fora e pergunta de escolha: o hook sai na hora sem decisão", async () => {
  const { s, hook, rodar, escritas } = await nova();
  const corpo = { tool_name: "Bash", tool_input: { command: "echo a" } };
  const errado = path.join(amb.raiz, "nonce-errado");
  fs.writeFileSync(errado, "0".repeat(64));
  assert.deepEqual(await rodar("PermissionRequest", corpo, { arquivo: errado }).fim, SEM_DECISAO);
  assert.equal(s.pedidosDePermissao.length, 0);
  assert.equal(s.estado.status, "working");
  assert.equal(hook("PermissionRequest", { nonce: s.nonce!, toolName: "Bash", eventoId: randomUUID() }).ok, false, "o nonce dos outros hooks não abre pedido");
  assert.equal(hook("Stop", { nonce: s.nonceDaPermissao! }).ok, false);
  assert.deepEqual(await rodar("PermissionRequest", corpo, { porta: await portaLivre() }).fim, SEM_DECISAO);
  assert.deepEqual(await rodar("PermissionRequest", { tool_name: "AskUserQuestion", tool_input: {} }).fim, SEM_DECISAO);
  assert.equal(s.pedidosDePermissao.length, 0);
  for (let i = 0; i < PEDIDOS_DE_PERMISSAO_MAX; i++) hook("PermissionRequest", { toolName: "Bash", eventoId: randomUUID() });
  assert.deepEqual(await rodar("PermissionRequest", corpo).fim, SEM_DECISAO);
  assert.equal(s.pedidosDePermissao.length, PEDIDOS_DE_PERMISSAO_MAX);
  assert.deepEqual(escritas, []);
});

test("eventoId repetido não entra duas vezes", async () => {
  const { s, hook } = await nova();
  const eventoId = randomUUID();
  hook("PermissionRequest", { toolName: "Bash", eventoId });
  hook("PermissionRequest", { toolName: "Bash", eventoId });
  assert.equal(s.pedidosDePermissao.length, 1);
});

test("Notification sem pedido: espera sem cartão, RESPONDER_NO_TERMINAL, e a caixa na tela a encerra depois de 3 s", async () => {
  const { s, hook, escritas } = await nova();
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Bash", toolUseId: "toolu_P" });
  hook("Notification");
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  assert.equal(s.estado.pendentePermissao, null);
  assert.equal(s.estado.pendenteId, null);
  recusa(s.responderPermissao("aprovar", { toolUseId: "toolu_P" }), "RESPONDER_NO_TERMINAL");
  recusa(s.responderPermissao("aprovar"), "RESPONDER_NO_TERMINAL");
  recusa(s.responderPermissao("negar", { pedido: randomUUID() }), "RESPONDER_NO_TERMINAL");
  assert.deepEqual(escritas, []);
  assert.deepEqual(s.responderPermissao("negar"), { ok: true });
  assert.deepEqual(escritas, ["\u001b"], "negar sem identificação é só o Esc");
  const denovo = s.responderPermissao("negar");
  assert.ok(!denovo.ok && denovo.code === "MUITO_RAPIDO");
  escritas.length = 0;
  await alimentarTela(s, TELA_COM_CAIXA);
  conferirDialogosNaTela(s);
  assert.equal(s.estado.status, "waiting_input", "antes de 3 s não");
  envelhece(s);
  conferirDialogosNaTela(s);
  semEspera(s);
  assert.deepEqual(escritas, []);
});

test("principal respondida no terminal sai pela caixa na tela; a de subagente não", async () => {
  const { s, pedir, escritas } = await nova();
  const principal = await pedir(null, "toolu_P", "echo p");
  const sub = await pedir("agente-e", "toolu_E", "echo e");
  envelhece(s);
  conferirDialogosNaTela(s);
  assert.equal(s.pedidosDePermissao.length, 2, "com o diálogo na tela nada sai");
  await alimentarTela(s, TELA_COM_CAIXA);
  conferirDialogosNaTela(s);
  assert.deepEqual(await principal.fim, SEM_DECISAO);
  assert.equal(sub.p.exitCode, null);
  esperando(s, "toolu_E", "agente-e");
  assert.deepEqual(escritas, []);
});

test("UserPromptSubmit, Stop e StopFailure da principal retiram só o pedido dela", async () => {
  const { s, hook, pedir } = await nova();
  const sub = await pedir("agente-e", "toolu_E", "echo e");
  for (const evento of ["UserPromptSubmit", "Stop", "StopFailure"]) {
    const p = await pedir(null, `toolu_${evento}`, `echo ${evento}`);
    hook(evento);
    assert.deepEqual(await p.fim, SEM_DECISAO, evento);
    esperando(s, "toolu_E", "agente-e");
  }
  hook("SubagentStop", { subagentId: "agente-e" });
  assert.deepEqual(await sub.fim, SEM_DECISAO);
  semEspera(s, "idle");
});

test("eventos de outros agentes não tiram de waiting_input, e a fila não vê o agente ocioso", async () => {
  const { s, hook, pedir, escritas } = await nova();
  hook("UserPromptSubmit");
  await pedir("agente-e", "toolu_E");
  s.enfileirarQuandoOcioso("mensagem que espera na fila");
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Read", toolUseId: "toolu_R" });
  hook("PreToolUse", { toolName: "Read", toolUseId: "toolu_F", subagentId: "agente-f" });
  hook("PostToolUse", { toolName: "Bash", subagentId: "agente-f" });
  hook("SubagentStop", { subagentId: "agente-f" });
  hook("PreCompact");
  hook("SessionStart", { source: "compact" });
  hook("Notification");
  hook("Stop");
  await dormir(STOP_CONFIRM_MS + 300);
  esperando(s, "toolu_E", "agente-e");
  assert.equal(s.tamanhoDaFila(), 1);
  assert.deepEqual(escritas, []);
});

for (const fim of ["Stop", "StopFailure"]) {
  test(`${fim} da principal durante o pedido do subagente: a decisão devolve a idle; um turno novo, a working`, async () => {
    const { s, hook, pedir } = await nova();
    const a = await pedir("agente-e", "toolu_A", "echo a");
    hook(fim);
    if (fim === "Stop") await dormir(STOP_CONFIRM_MS + 300);
    esperando(s, "toolu_A", "agente-e");
    s.responderPermissao("aprovar", { pedido: a.pedido });
    semEspera(s, "idle");
    const b = await pedir("agente-e", "toolu_B", "echo b");
    s.responderPermissao("aprovar", { pedido: b.pedido });
    semEspera(s, "idle");
    const c = await pedir("agente-e", "toolu_C", "echo c");
    hook("UserPromptSubmit");
    s.responderPermissao("aprovar", { pedido: c.pedido });
    semEspera(s, "working");
  });
}

test("aprovar a saída do modo de plano devolve a entrada recebida", async () => {
  const { s, rodar } = await nova();
  const tool_input = { plan: "1. Fazer", planFilePath: "/srv/plano.md" };
  const filho = rodar("PermissionRequest", { tool_name: "ExitPlanMode", tool_input });
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
  s.responderPermissao("aprovar", { pedido: s.pedidosDePermissao[0].pedido });
  assert.deepEqual(JSON.parse((await filho.fim).saida).hookSpecificOutput.decision, { behavior: "allow", updatedInput: tool_input });
});

test("ferramenta fora da lista: o cartão leva os nomes dos campos sem os valores, e só o dono decide", async () => {
  const { s, pedir, rodar } = await nova();
  const tool_input = { name: "sid", value: "MARCA", conta: { senha: 'a"MARCA' }, url: "https://example.com/a?sig=MARCA" };
  await rodar("PreToolUse", { tool_name: "mcp__navegador__cookie", tool_input, tool_use_id: "toolu_M" }).fim;
  const filho = rodar("PermissionRequest", { tool_name: "mcp__navegador__cookie", tool_input });
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
  assert.equal(JSON.stringify([s.estado, s.pedidosDePermissao]).includes("MARCA"), false);
  const { comando, toolUseId, pedido } = s.estado.pendentePermissao!;
  assert.equal(comando, "mcp__navegador__cookie\nname: (valor não mostrado)\nvalue: (valor não mostrado)\nconta: (valor não mostrado)\nurl: https://example.com");
  assert.equal(toolUseId, null);
  assert.equal("completo" in s.estado.pendentePermissao!, false);
  assert.deepEqual(s.responderPermissao("aprovar", { pedido }), { ok: true });
  assert.deepEqual(JSON.parse((await filho.fim).saida), ALLOW);
  await pedir("agente-e", "toolu_B");
  esperando(s, "toolu_B", "agente-e");
});

test("pergunta aberta não é rebaixada, e depois de respondida a permissão aparece", async () => {
  const { s, hook, pedir } = await nova();
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "toolu_Q" });
  await pedir("agente-e", "toolu_E");
  assert.equal(s.estado.motivo, "pergunta");
  assert.equal(s.estado.pendenteId, "toolu_Q");
  recusa(s.responderPermissao("aprovar", { toolUseId: "toolu_E" }), "E_PERGUNTA_NAO_PERMISSAO");
  hook("PostToolUse", { toolName: "AskUserQuestion" });
  esperando(s, "toolu_E", "agente-e");
});

test("o comando vai no estado, cortado em 8.000, e não aparece no log nem no arquivo de estado", async () => {
  const { s, pasta, pedir } = await nova();
  const comando = "echo comando-que-nao-sai " + "x".repeat(9_000);
  const p = await pedir(null, "toolu_1", comando);
  assert.equal(s.estado.pendentePermissao!.comando, comando.slice(0, 8_000) + "… (cortado)");
  assert.equal(s.estado.pendentePermissao!.titulo.length, 140);
  s.responderPermissao("aprovar", { pedido: p.pedido });
  await p.fim;
  for (const arquivo of [amb.logDoRunner, path.join(pasta, "runner-state.json")]) {
    assert.notEqual(lerTexto(arquivo), "", arquivo);
    assert.equal(lerTexto(arquivo).includes("comando-que-nao-sai"), false, arquivo);
  }
});

test("cada PreToolUse vale para um pedido só: a chamada repetida sem PreToolUse fica sem id", async () => {
  const { s, hook, pedir, rodar } = await nova();
  const a = await pedir("agente-e", "toolu_A", "echo igual");
  assert.equal(s.estado.pendentePermissao!.toolUseId, "toolu_A");
  assert.deepEqual(s.responderPermissao("aprovar", { pedido: a.pedido }), { ok: true });
  rodar("PermissionRequest", { tool_name: "Bash", tool_input: { command: "echo igual" }, agent_id: "agente-e" });
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o segundo pedido");
  assert.equal(s.estado.pendentePermissao!.toolUseId, null);
  hook("SubagentStop", { subagentId: "agente-e" });
});

test("PreToolUse repetido pelo reenvio do hook não vale para um segundo pedido, nem depois de casado", async () => {
  const { s, hook, pedir, rodar, nonce } = await nova();
  const a = await pedir("agente-e", "toolu_A", "echo igual");
  const [uso] = s.usosRecentes.get("agente-e")!;
  hook("PreToolUse", { nonce, subagentId: "agente-e", toolName: "Bash", toolUseId: "toolu_A", entradaHash: uso.hash });
  assert.deepEqual(s.responderPermissao("aprovar", { pedido: a.pedido }), { ok: true });
  rodar("PermissionRequest", { tool_name: "Bash", tool_input: { command: "echo igual" }, agent_id: "agente-e" });
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o segundo pedido");
  assert.equal(s.estado.pendentePermissao!.toolUseId, null);
});

test("chave privada em várias linhas não chega ao cartão, inteira, sem o fecho ou em outra ferramenta", async () => {
  const { s, rodar } = await nova();
  const marca = (qual: string, tipo: string) => `-----${qual} ${tipo}PRIVATE ` + "KEY-----";
  const corpo = "corpoFicticioDaChave";
  for (const tipo of ["", "RSA ", "OPENSSH ", "ENCRYPTED "]) {
    const chave = `${marca("BEGIN", tipo)}\n${corpo}\n${corpo}\n${marca("END", tipo)}`;
    const casos: Array<[string, Record<string, unknown>]> = [
      ["Bash", { command: `echo antes\n${chave}\necho depois`, description: chave }],
      ["Bash", { command: chave.slice(0, -10) }],
      ["WebFetch", { corpo: chave }],
    ];
    for (const [i, [tool_name, tool_input]] of casos.entries()) {
      const filho = rodar("PermissionRequest", { tool_name, tool_input });
      await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
      const cartao = s.estado.pendentePermissao!;
      assert.equal(JSON.stringify(s.estado).includes(corpo), false, `${tipo}${tool_name} ${i}`);
      if (i === 0) assert.match(cartao.comando, /^echo antes\n[\s\S]*\necho depois$/);
      s.responderPermissao("negar", { pedido: cartao.pedido });
      await filho.fim;
    }
  }
});

test("acento partido entre dois pedaços do corpo HTTP chega inteiro", async () => {
  const bytes = Buffer.from(JSON.stringify({ pasta: "/srv/relatórios" }));
  const corte = bytes.indexOf(0xc3) + 1;
  const req = Readable.from([bytes.subarray(0, corte), bytes.subarray(corte)]);
  assert.deepEqual(await lerCorpo(req as never), { pasta: "/srv/relatórios" });
});

test("o cartão leva o texto pronto e a pasta, com o tamanho real; a entrada bruta não fica na sessão", async () => {
  const { s, rodar } = await nova();
  const cartaoDe = async (tool_name: string, tool_input: Record<string, unknown>) => {
    const filho = rodar("PermissionRequest", { tool_name, tool_input, cwd: "/srv/outro-projeto" });
    await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
    const cartao = s.estado.pendentePermissao!;
    assert.equal(JSON.stringify(s.pedidosDePermissao).includes("conteudo-bruto"), false);
    s.responderPermissao("aprovar", { pedido: cartao.pedido });
    await filho.fim;
    return cartao;
  };
  const conteudo = "conteudo-bruto".repeat(1_000);
  const gravar = await cartaoDe("Write", { file_path: "/srv/a.txt", content: conteudo });
  assert.equal(gravar.titulo, "gravar /srv/a.txt");
  assert.equal(gravar.comando, `gravar /srv/a.txt (${conteudo.length} caracteres)`);
  assert.equal(gravar.pasta, "/srv/outro-projeto");
  assert.equal((await cartaoDe("Edit", { file_path: "/srv/a.txt", old_string: "abc", new_string: conteudo })).comando, `editar /srv/a.txt (troca de 3 por ${conteudo.length} caracteres)`);
  assert.equal((await cartaoDe("MultiEdit", { file_path: "/srv/a.txt", edits: [{}, {}] })).comando, "editar /srv/a.txt (2 trocas)");
  assert.match((await cartaoDe("Edit", { file_path: "/srv/a.txt", old_string: "a", new_string: "b", replace_all: true })).comando, /, todas as ocorrências\)$/);
  assert.match((await cartaoDe("MultiEdit", { file_path: "/srv/a.txt", edits: [{ old_string: "a", new_string: "b", replace_all: true }] })).comando, /, todas as ocorrências\)$/);
  assert.match((await cartaoDe("NotebookEdit", { notebook_path: "/srv/a.ipynb", new_source: "", edit_mode: "delete", cell_id: "c1" })).comando, /, exclui a célula c1\)$/);
  assert.match((await cartaoDe("NotebookEdit", { notebook_path: "/srv/a.ipynb", new_source: "", cell_id: "c1" })).comando, /, troca a célula c1\)$/);
  const bash = await cartaoDe("Bash", { command: "ls\n-la", description: "Lista a pasta" });
  assert.deepEqual([bash.titulo, bash.comando], ["Lista a pasta", "ls\n-la"]);
  const solto = await cartaoDe("Bash", { command: "npm test", dangerouslyDisableSandbox: true });
  assert.equal(solto.comando, "(executar fora do sandbox)\nnpm test");
  const outra = await cartaoDe("WebFetch", { url: "https://example.com" });
  assert.deepEqual([outra.titulo, outra.comando], ["WebFetch", "WebFetch\nurl: https://example.com"]);
});

test("evento acima de 1 MB: sai sem decisão e o diálogo fica no terminal", async () => {
  const { s, rodar } = await nova();
  const filho = rodar("PermissionRequest", { tool_name: "Write", tool_input: { file_path: "/srv/a", content: "x".repeat(1_100_000) }, agent_id: "agente-e" });
  assert.deepEqual(await filho.fim, SEM_DECISAO);
  assert.equal(s.pedidosDePermissao.length, 0);
});

for (const antes of [true, false]) test(`pedido acima de 1 MB ${antes ? "depois" : "antes"} de outro: decidido o do cartão, a espera do terminal continua`, async () => {
  const { s, hook, pedir, rodar } = await nova();
  const corpo = { tool_name: "Bash", tool_input: { command: "echo a" } };
  // O PreToolUse vem antes dos dois: depois da espera, ele provaria que o turno andou.
  if (antes) await pedir(null, "toolu_A", "echo a");
  else await rodar("PreToolUse", { ...corpo, tool_use_id: "toolu_A" }).fim;
  await rodar("PermissionRequest", { tool_name: "Write", tool_input: { file_path: "/srv/a", content: "x".repeat(1_100_000) } }).fim;
  assert.equal(s.estado.status, "waiting_input");
  if (!antes) rodar("PermissionRequest", corpo);
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
  hook("Notification");
  s.responderPermissao("aprovar", { pedido: s.pedidosDePermissao[0].pedido });
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.pendentePermissao, null);
  await alimentarTela(s, TELA_COM_CAIXA);
  envelhece(s);
  conferirDialogosNaTela(s);
  semEspera(s);
});

test("pedido acima de 1 MB de um subagente durante a pergunta: respondida a pergunta, a espera do terminal continua", async () => {
  const { s, hook, rodar } = await nova();
  hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "toolu_P" });
  await rodar("PermissionRequest", { agent_id: "sub1", tool_name: "Write", tool_input: { file_path: "/srv/a", content: "x".repeat(1_100_000) } }).fim;
  assert.equal(s.estado.motivo, "pergunta");
  hook("PostToolUse", { toolName: "AskUserQuestion" });
  const segueEsperando = () => assert.deepEqual([s.estado.status, s.estado.motivo, s.estado.pendentePermissao], ["waiting_input", "permissao", null]);
  segueEsperando();
  // Nenhum evento da principal fala do diálogo do subagente.
  for (const evento of ["PreToolUse", "UserPromptSubmit", "StopFailure"]) {
    hook(evento, evento === "PreToolUse" ? { toolName: "Read", toolUseId: "toolu_R" } : {});
    segueEsperando();
  }
  await alimentarTela(s, TELA_COM_CAIXA);
  envelhece(s);
  conferirDialogosNaTela(s);
  assert.equal(s.estado.status, "idle");
  assert.equal(s.esperaNoTerminalEm, null);
  assert.equal(s.esperaDeSubagente, false);
});

test("evento incompleto não vira pedido, no handler nem no runner", async () => {
  const { s, hook, rodar } = await nova();
  assert.deepEqual(await rodar("PermissionRequest", { tool_input: { command: "ls" } }).fim, SEM_DECISAO);
  assert.deepEqual(await rodar("PermissionRequest", { tool_name: "Write" }).fim, SEM_DECISAO);
  hook("PermissionRequest", { eventoId: randomUUID() });
  assert.equal(s.pedidosDePermissao.length, 0);
  assert.equal(s.estado.status, "working");
});

test("pasta cortada no cartão: só o dono decide", async () => {
  const { s, rodar } = await nova();
  const corpo = { tool_name: "Bash", tool_input: { command: "rm x" }, cwd: `/srv/${"a".repeat(600)}` };
  await rodar("PreToolUse", { ...corpo, tool_use_id: "toolu_1" }).fim;
  rodar("PermissionRequest", corpo);
  await esperarAte(() => s.pedidosDePermissao.length === 1, 8_000, "o pedido");
  assert.equal(s.estado.pendentePermissao!.toolUseId, null);
});

test("comando cortado no cartão: só o dono decide", async () => {
  const { s, pedir } = await nova();
  await pedir("agente-e", "toolu_1", `echo ${"a ".repeat(5_000)}`);
  assert.match(s.estado.pendentePermissao!.comando, /… \(cortado\)$/);
  assert.equal(s.estado.pendentePermissao!.toolUseId, null);
});

test("Notification com só pedido de subagente: depois da decisão sobra a espera do terminal", async () => {
  const { s, hook, pedir, escritas } = await nova();
  const p = await pedir("agente-e", "toolu_E");
  hook("Notification");
  esperando(s, "toolu_E", "agente-e");
  assert.deepEqual(s.responderPermissao("aprovar", { pedido: p.pedido }), { ok: true });
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  assert.equal(s.estado.pendentePermissao, null);
  assert.equal(s.estado.pendenteId, null);
  await alimentarTela(s, TELA_COM_CAIXA);
  envelhece(s);
  conferirDialogosNaTela(s);
  semEspera(s);
  assert.deepEqual(escritas, []);
});

test("a caixa na tela apaga a anotação do terminal enquanto há pedido de subagente", async () => {
  const { s, hook, pedir } = await nova();
  const p = await pedir("agente-e", "toolu_E");
  hook("Notification");
  await alimentarTela(s, TELA_COM_CAIXA);
  envelhece(s);
  conferirDialogosNaTela(s);
  assert.equal(s.esperaNoTerminalEm, null);
  esperando(s, "toolu_E", "agente-e");
  s.responderPermissao("aprovar", { pedido: p.pedido });
  semEspera(s);
});

test("o nonce do PermissionRequest fica em arquivo 0600, fora dos argumentos, e é trocado a cada spawn", async () => {
  const { s, pasta, settings, nonce, arquivoDoNonce } = await nova();
  const comando: string = settings.hooks.PermissionRequest[0].hooks[0].command;
  assert.equal(comando.includes(nonce), false);
  assert.ok(comando.includes(`--nonce-arquivo "${arquivoDoNonce}"`));
  assert.equal(lerTexto(arquivoDoNonce), s.nonceDaPermissao);
  assert.notEqual(s.nonceDaPermissao, nonce);
  const antes = s.nonceDaPermissao;
  assert.equal(fs.statSync(arquivoDoNonce).mode & 0o777, 0o600);
  s.parar("teste");
  await s.subir("nova");
  assert.equal(lerTexto(arquivoDoNonce), s.nonceDaPermissao);
  assert.notEqual(s.nonceDaPermissao, antes);
  assert.deepEqual(fs.readdirSync(path.join(pasta, "runner-hooks")).filter((f) => f.endsWith(".tmp")), []);
});

test("atalho deixado no temporário do nonce não é seguido", async () => {
  const { s, arquivoDoNonce } = await nova();
  const alvo = path.join(amb.raiz, "alvo-do-atalho");
  fs.writeFileSync(alvo, "intacto", { mode: 0o644 });
  s.parar("teste");
  fs.symlinkSync(alvo, `${arquivoDoNonce}.tmp`);
  await s.subir("nova");
  assert.equal(lerTexto(alvo), "intacto");
  assert.equal(lerTexto(arquivoDoNonce), s.nonceDaPermissao);
  assert.equal(fs.lstatSync(arquivoDoNonce).isSymbolicLink(), false);
});

test("o settings tem PermissionRequest no Claude e não no Codex", async () => {
  const { settings } = await nova();
  assert.equal(settings.hooks.PermissionRequest[0].hooks[0].timeout, 86_400);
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

