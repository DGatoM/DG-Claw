import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  dormir, abrirServidorDeHooks, chaveFalsa, chaveFalsaOpenai, esperarAte, gravarTranscriptDoClaude, alimentarTela, lerLinhasJson, lerTexto, logarClaude, prepararAmbiente,
} from "./apoio-teste.js";

// O ambiente do desenvolvedor não pode mudar o resultado: sem compactação herdada.
for (const v of ["DGCLAW_AUTO_COMPACTACAO_TOKENS", "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", "DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"]) delete process.env[v];

const amb = prepararAmbiente("sessao-claude");
const { caminhosDoSistema } = await import("./provedores/auto-compactacao.js");
// O /etc do host não pode mudar o resultado dos testes de compactação.
caminhosDoSistema.claudeManagedSettings = path.join(amb.raiz, "sistema", "managed-settings.json");
caminhosDoSistema.claudeManagedSettingsD = path.join(amb.raiz, "sistema", "managed-settings.d");
caminhosDoSistema.codexConfig = path.join(amb.raiz, "sistema", "codex.toml");
const { Sessao, nonceConfere } = await import("./sessao.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { HOOK_TIMEOUT_S } = await import("./sessao/configuracao.js");
const { caminhoDaTravaConversa } = await import("./provedores/codex-hooks.js");
const { STOP_CONFIRM_MS } = await import("./sessao/constantes.js");

const OAI = chaveFalsaOpenai();
const ANT = chaveFalsa();
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `OPENAI_API_KEY='${OAI}'\nTELEGRAM_BOT_TOKEN='123:telegram-falso'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
process.env.OPENAI_API_KEY = OAI;
process.env.TELEGRAM_BOT_TOKEN = "123:telegram-falso";
process.env.ANTHROPIC_API_KEY = ANT;

let n = 0;
async function nova(config: Record<string, unknown> = {}, opcoes: Record<string, unknown> = {}) {
  n += 1;
  const id = (opcoes.idFixo as string | undefined) ?? `sess-${n}`;
  delete opcoes.idFixo;
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const ref: { s?: InstanceType<typeof Sessao> } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  const cfg = { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions", ...config };
  const s = new Sessao({ id, slug: id, config: cfg as never }, hooks.porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
    ...opcoes,
  } as never);
  ref.s = s;
  abertas.push(s);
  servidores.push(hooks);
  return { s, pasta, hooks, id };
}
/** As entradas do Claude falso que pertencem a ESTA sessão (o settings de cada uma tem o id no nome). */
const entradasDe = (id: string) =>
  lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "interativo" && l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`)));

const abertas: Array<{ parar(m: string): void }> = [];
const servidores: Array<{ fechar(): void }> = [];
test.after(() => {
  for (const s of abertas) s.parar("fim do arquivo de testes");
  for (const h of servidores) h.fechar();
});

test("Claude na assinatura: argv, ambiente por modo, canal desligado e nada gravado ao lado do descritor", async () => {
  logarClaude(amb);
  const { s, pasta, id } = await nova();
  assert.equal(await s.subir("nova"), "nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
  const e = entradasDe(id)[0];
  assert.deepEqual(e.argv.slice(0, 1), ["--session-id"]);
  assert.equal(e.argv[1], s.estado.sessionId);
  assert.deepEqual(e.argv.slice(2, 4), ["--permission-mode", "bypassPermissions"]);
  assert.equal(e.argv[4], "--settings");
  assert.equal(e.argv.includes("--model"), false, "modelo vazio não passa --model");
  assert.equal(e.argv.includes("--channels"), false);
  // Ambiente: a chave da Anthropic (herdada e de outro modo) sai; a da OpenAI vem do cofre e passa.
  assert.equal(e.env.includes("ANTHROPIC_API_KEY"), false);
  assert.equal(e.env.includes("OPENAI_API_KEY"), true);
  assert.equal(e.valores.IS_SANDBOX, "1");
  // O plugin do Telegram faria polling sozinho: o token sai e o estado aponta para a pasta vazia.
  assert.equal(e.env.includes("TELEGRAM_BOT_TOKEN"), false);
  assert.equal(e.valores.TELEGRAM_STATE_DIR, path.join(amb.casa, ".dgclaw", "telegram-desligado"));
  // A pasta de estado recebe tudo; o descritor continua sozinho na pasta dele.
  assert.deepEqual(fs.readdirSync(path.dirname(amb.descritor)), ["runner.json"]);
  assert.ok(fs.existsSync(path.join(pasta, "runner-hooks", "runner-hook.mjs")));
  assert.ok(fs.existsSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`)));
  const estado = JSON.parse(fs.readFileSync(path.join(pasta, "runner-state.json"), "utf8"));
  assert.deepEqual(estado.escolha, { provedor: "claude", auth: "assinatura", modelo: "" });
  // A chave da OpenAI do cofre existe no ambiente do CLI, mas nunca no argv nem no log.
  assert.equal(JSON.stringify(e.argv).includes(OAI), false);
  assert.equal(lerTexto(amb.logDoRunner).includes(OAI), false);
  assert.equal(lerTexto(amb.logDoRunner).includes(ANT), false);
});

test("hook de status: o nonce é de 64 hex, vem do settings, compara em tempo constante e nunca vai para o log", async () => {
  logarClaude(amb);
  const { s, pasta, hooks } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const settings = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  const comando: string = settings.hooks.Stop[0].hooks[0].command;
  const nonce = comando.match(/--nonce ([0-9a-f]+)/)![1];
  assert.match(nonce, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`)).mode & 0o777, 0o600);
  assert.deepEqual(s.receberHook({ agentId: s.id, event: "Stop", nonce: nonce.slice(0, 63) }), { ok: false, motivo: "nonce de um spawn antigo" });
  assert.deepEqual(s.receberHook({ agentId: s.id, event: "Stop", nonce: nonce + "0" }), { ok: false, motivo: "nonce de um spawn antigo" });
  assert.deepEqual(s.receberHook({ agentId: s.id, event: "Stop", nonce: undefined }), { ok: false, motivo: "nonce de um spawn antigo" });
  assert.equal(s.receberHook({ agentId: s.id, event: "Stop", nonce }).ok, true);
  assert.equal(nonceConfere(nonce, nonce), true);
  assert.equal(nonceConfere(nonce, "x"), false);
  assert.equal(nonceConfere(null, "x"), false);
  // novo spawn, novo nonce
  s.parar("troca");
  await s.subir("nova");
  const depois = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`), "utf8")).hooks.Stop[0].hooks[0].command.match(/--nonce ([0-9a-f]+)/)[1];
  assert.notEqual(depois, nonce);
  assert.equal(s.receberHook({ agentId: s.id, event: "Stop", nonce }).ok, false, "o nonce do spawn anterior morreu");
  assert.equal(lerTexto(amb.logDoRunner).includes(nonce), false);
  assert.equal(lerTexto(amb.logDoRunner).includes(depois), false);
});

test("digitar e enviar: o Enter vira turno pelo recibo do hook, e a sessão volta a idle", async () => {
  logarClaude(amb);
  const { s, hooks } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  await s.digitarEEnviar("olá, mundo");
  await esperarAte(() => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes, 5_000, "o prompt chegar no CLI");
  assert.equal(lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").pop()!.texto, "olá, mundo");
  await esperarAte(() => s.estado.status === "working" || hooks.recebidos.some((h) => h.event === "UserPromptSubmit"), 5_000);
  await esperarAte(() => s.estado.status === "idle" && hooks.recebidos.some((h) => h.event === "Stop"), 12_000, "o Stop confirmar");
});

/** Sobe a sessão com o gatilho do Stop perdido num prazo curto; devolve o hook falso e um escritor de transcript. */
async function novaComRedeCurta(prazoMs: number, opcoes: Record<string, unknown> = {}) {
  logarClaude(amb);
  const { s, pasta, hooks, id } = await nova({}, { quietoParaOlharTranscriptMs: prazoMs, ...opcoes });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const settings = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  const nonce: string = settings.hooks.Stop[0].hooks[0].command.match(/--nonce ([0-9a-f]+)/)[1];
  const hook = (event: string, extra: Record<string, unknown> = {}) => s.receberHook({ agentId: s.id, event, nonce, ...extra });
  const arquivo = path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude"), "projects", "proj-teste", `${s.estado.sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  /** Grava o transcript; `em` é o deslocamento em ms em relação a agora. */
  const transcript = (linhas: Array<[Record<string, unknown>, number]>) =>
    fs.writeFileSync(arquivo, linhas.map(([o, em]) => JSON.stringify({ ...o, timestamp: new Date(Date.now() + em).toISOString() })).join("\n") + "\n");
  return { s, hooks, hook, transcript, id, arquivo };
}
const FIM_DO_TURNO = { type: "system", subtype: "turn_duration" };

test("Stop perdido: transcript termina em turn_duration depois do prompt + terminal mudo vira idle e solta a fila", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  assert.equal(s.estado.status, "working");
  transcript([[{ type: "assistant" }, 100], [{ type: "system", subtype: "stop_hook_summary" }, 200], [FIM_DO_TURNO, 300]]);
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso("mensagem presa na fila");
  await esperarAte(() => s.estado.status === "idle", 5_000, "a rede de segurança marcar idle");
  assert.equal(s.estado.statusReason, "transcript:turno encerrado sem o hook Stop");
  await esperarAte(
    () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes,
    12_000,
    "a fila soltar o texto no CLI",
  );
  assert.ok(lerTexto(amb.logDoRunner).includes("o transcript já registra o fim do turno"), "o aviso explica o que aconteceu");
});

test("Stop perdido: transcript terminando em tool_use (sleep longo) com o terminal mudo continua working", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[FIM_DO_TURNO, -60_000], [{ type: "assistant", message: { content: [{ type: "tool_use" }] } }, 100]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});

const INTERROMPIDO = (texto: unknown) => ({ type: "user", message: { role: "user", content: texto } });
test("Stop perdido: interrupção do usuário ('[Request interrupted by user]') no fim do transcript vira idle e solta a fila", async () => {
  for (const texto of [[{ type: "text", text: "[Request interrupted by user for tool use]" }], "[Request interrupted by user]"]) {
    const { s, hook, transcript } = await novaComRedeCurta(600);
    hook("UserPromptSubmit");
    s.escrever("\u001b");
    transcript([[{ type: "assistant" }, 100], [INTERROMPIDO(texto), 200]]);
    s.enfileirarQuandoOcioso("mensagem presa na fila");
    await esperarAte(() => s.estado.status === "idle", 5_000, "o fim de turno por interrupção marcar idle");
    assert.match(s.estado.statusReason ?? "", /^transcript:/);
  }
});
test("Stop perdido: texto que só começa pelo prefixo de interrupção, ou interrupção antiga, não encerram o turno", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[INTERROMPIDO([{ type: "text", text: "[Request interrupted by user] e mais coisa" }]), 200]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), -60_000]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});
test("Stop perdido: o marcador literal sem Esc, ou com Esc de outro processo, não encerra o turno", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), 200]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working", "sem nenhum Esc registrado");
  s.ultimoEscReal = { em: Date.now(), proc: {} };
  await dormir(2_000);
  assert.equal(s.estado.status, "working", "Esc de um processo anterior");
});
test("Stop perdido: dois Parar separados por 4 s, com o marcador do primeiro no transcript, vira idle e entrega a fila", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  const rel = { t: 1_000_000 };
  s.agora = () => rel.t;
  assert.equal(s.interromper().ok, true);
  const primeiro = s.ultimoEscReal;
  rel.t += 4_000;
  assert.equal(s.interromper().ok, true);
  assert.equal(s.ultimoEscReal, primeiro, "o segundo Esc não sobrescreve o pendente");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), 200]]);
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso("mensagem presa na fila");
  await esperarAte(() => s.estado.status === "idle", 5_000, "o fim de turno por interrupção marcar idle");
  assert.equal(s.ultimoEscReal, null, "o turno terminou: o Esc pendente cai");
  await esperarAte(() => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes, 12_000, "a fila soltar o texto no CLI");
});
test("Stop perdido: Esc de um turno já encerrado + marcador literal num turno novo não encerram o turno", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  s.escrever("\u001b");
  assert.ok(s.ultimoEscReal);
  s.mudar({ status: "idle", statusReason: "teste: turno acabou" });
  assert.equal(s.ultimoEscReal, null);
  hook("UserPromptSubmit");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), 200]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});
test("Stop perdido: marcador que já era a última linha antes do Esc (horário anterior ao clique) não encerra o turno", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), -1_000]]);
  s.escrever("\u001b");
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});
test("Stop perdido: marcador com o mesmo horário do Esc vale, e entradas ai-title depois dele são puladas", async () => {
  const { s, hook, arquivo } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  await dormir(20);
  s.escrever("\u001b");
  const em = s.ultimoEscReal!.em;
  const linha = (o: Record<string, unknown>, ms: number) => JSON.stringify({ ...o, timestamp: new Date(ms).toISOString() });
  fs.writeFileSync(arquivo, [linha(INTERROMPIDO("[Request interrupted by user]"), em), linha({ type: "ai-title", aiTitle: "titulo" }, em + 50), linha({ type: "file-history-snapshot" }, em + 60)].join("\n") + "\n");
  await esperarAte(() => s.estado.status === "idle", 5_000, "o marcador no mesmo ms valer apesar dos tipos extras depois");
});
test("Stop perdido: queue-operation (ou qualquer registro não metadado) depois do marcador impede a prova", async () => {
  const { s, hook, arquivo } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  await dormir(20);
  s.escrever("\u001b");
  const em = s.ultimoEscReal!.em;
  const linha = (o: Record<string, unknown>, ms: number) => JSON.stringify({ ...o, timestamp: new Date(ms).toISOString() });
  fs.writeFileSync(arquivo, [linha(INTERROMPIDO("[Request interrupted by user]"), em + 10), linha({ type: "queue-operation", operation: "enqueue" }, em + 20)].join("\n") + "\n");
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});
test("Stop perdido: user/assistant DEPOIS do marcador, mesmo com ai-title no meio, não encerram", async () => {
  const { s, hook, arquivo } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  s.escrever("\u001b");
  const em = s.ultimoEscReal!.em;
  const linha = (o: Record<string, unknown>, ms: number) => JSON.stringify({ ...o, timestamp: new Date(ms).toISOString() });
  fs.writeFileSync(arquivo, [linha(INTERROMPIDO("[Request interrupted by user]"), em + 10), linha({ type: "ai-title" }, em + 20), linha({ type: "assistant", message: { content: [] } }, em + 30)].join("\n") + "\n");
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});
test("Stop perdido: linhas 'null', número e lixo no fim do transcript não derrubam a leitura", async () => {
  const { s, hook, transcript, arquivo } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  s.escrever("\u001b");
  transcript([[INTERROMPIDO("[Request interrupted by user]"), 200]]);
  fs.appendFileSync(arquivo, "null\n7\n[1]\nisto não é json\n");
  await esperarAte(() => s.estado.status === "idle", 5_000, "o fim de turno ser reconhecido apesar das linhas estranhas");
});
test("Stop perdido: turn_duration ANTERIOR ao último prompt não conta", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  transcript([[FIM_DO_TURNO, -60_000]]);
  hook("UserPromptSubmit");
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
});

test("Stop perdido: waiting_input mudo não muda, mesmo com o fim do turno no transcript", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  hook("Notification");
  transcript([[FIM_DO_TURNO, 300]]);
  assert.equal(s.estado.status, "waiting_input");
  await dormir(2_000);
  assert.equal(s.estado.status, "waiting_input");
});

const RECUSA_DO_COMPACT = {
  type: "system",
  subtype: "local_command",
  content: "<local-command-stdout>Not enough messages to compact.</local-command-stdout>",
  commandRun: { command: "compact", args: "" },
};

test("PreCompact: o CLI recusa o /compact (transcript com local_command e sem compact_boundary) e o agente volta a idle soltando a fila", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  assert.equal(s.estado.statusReason, "hook:PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100]]);
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso("mensagem atrás do /compact recusado");
  await esperarAte(() => s.estado.status === "idle", 5_000, "a recusa do compact virar idle");
  assert.equal(s.estado.statusReason, "transcript:compact recusado pelo CLI");
  await esperarAte(
    () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes,
    12_000,
    "a fila soltar o texto no CLI",
  );
  const log = lerTexto(amb.logDoRunner);
  assert.ok(log.includes("compact recusado: poucas mensagens"), "o aviso traz o motivo fixo");
  assert.equal(log.includes("Not enough messages to compact."), false, "o texto cru do transcript não vai para o log");
});

test("PreCompact: recusa ANTERIOR ao PreCompact não vale", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  transcript([[RECUSA_DO_COMPACT, -60_000]]);
  hook("PreCompact");
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.statusReason, "hook:PreCompact");
});

test("PreCompact: compact normal termina pelo SessionStart source=compact, como sempre", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("PreCompact");
  assert.equal(s.estado.status, "working");
  hook("SessionStart", { source: "compact" });
  await esperarAte(() => s.estado.status === "idle", 12_000, "o fim do compact virar idle");
  assert.notEqual(s.estado.statusReason, "transcript:compact recusado pelo CLI");
});

test("PreCompact: com compact_boundary depois do local_command a regra da recusa não dispara", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100], [{ type: "system", subtype: "compact_boundary" }, 200]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.statusReason, "hook:PreCompact");
});

test("PreCompact: recusa com conteúdo vazio ou desconhecido não conta, e o texto desconhecido não aparece no log", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  const marca = "CONTEUDO-DESCONHECIDO-DO-CLI";
  transcript([[{ ...RECUSA_DO_COMPACT, content: "" }, 100]]);
  await dormir(1_500);
  assert.equal(s.estado.status, "working");
  transcript([[{ ...RECUSA_DO_COMPACT, content: `<local-command-stdout>${"x".repeat(150)}${marca}</local-command-stdout>` }, 100]]);
  await dormir(1_500);
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.statusReason, "hook:PreCompact");
  assert.equal(lerTexto(amb.logDoRunner).includes(marca), false);
});

test("PreCompact: recusa com timestamp numérico ou objeto não lança e não conta", async () => {
  const { s, hook, arquivo } = await novaComRedeCurta(600);
  hook("PreCompact");
  for (const ts of [Date.now() + 100, { a: 1 }]) {
    fs.writeFileSync(arquivo, JSON.stringify({ ...RECUSA_DO_COMPACT, timestamp: ts }) + "\n");
    await dormir(1_500);
    assert.equal(s.estado.status, "working");
    assert.equal(s.estado.statusReason, "hook:PreCompact");
  }
});

test("PreCompact: recusa seguida de linha de fila ou anexo (metadado desconhecido) não conta", async () => {
  for (const extra of [{ type: "queue-operation", operation: "enqueue" }, { type: "attachment", attachment: { type: "queued_command" } }]) {
    const { s, hook, transcript } = await novaComRedeCurta(600);
    hook("PreCompact");
    transcript([[RECUSA_DO_COMPACT, 100], [extra, 200]]);
    await dormir(1_500);
    assert.equal(s.estado.status, "working");
    assert.equal(s.estado.statusReason, "hook:PreCompact");
  }
});

test("ultimoEventoEm anda num PreToolUse repetido da mesma ferramenta, sem mexer no updatedAt", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-1" });
  const evento1 = s.ultimoEventoEm;
  const atualizado1 = s.estado.updatedAt;
  await dormir(50);
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-2" });
  assert.ok(s.ultimoEventoEm > evento1);
  assert.equal(s.estado.updatedAt, atualizado1);
});

test("PreCompact: linha de usuário com local-command-stderr citando a recusa não conta e anula a recusa anterior", async () => {
  const stderr = { type: "user", message: { role: "user", content: "<local-command-stderr>\u001b[31mError: Not enough messages to compact.\u001b[0m</local-command-stderr>" } };
  {
    const { s, hook, transcript } = await novaComRedeCurta(600);
    hook("PreCompact");
    transcript([[stderr, 100]]);
    await dormir(1_500);
    assert.equal(s.estado.status, "working");
  }
  {
    const { s, hook, transcript } = await novaComRedeCurta(600);
    hook("PreCompact");
    transcript([[RECUSA_DO_COMPACT, 100], [stderr, 200]]);
    await dormir(1_500);
    assert.equal(s.estado.status, "working");
  }
});

test("PreCompact: recusa seguida de ai-title ainda conta", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100], [{ type: "ai-title", aiTitle: "x" }, 200]]);
  await esperarAte(() => s.estado.status === "idle", 5_000, "a recusa com ai-title depois virar idle");
});

test("PreCompact: linha ilegível depois da recusa (ainda sendo escrita) anula a recusa", async () => {
  const { s, hook, transcript, arquivo } = await novaComRedeCurta(600);
  hook("PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100]]);
  fs.appendFileSync(arquivo, '{"type":"assistant","message":{"content":[{"type":"te');
  await dormir(1_500);
  assert.equal(s.estado.status, "working");
});

test("fila: dois /compact seguidos com o agente ocupado ficam em 1; /compact + mensagem + /compact ficam em 2", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  s.enfileirarQuandoOcioso("/compact");
  s.enfileirarQuandoOcioso(" /compact ");
  assert.equal(s.filaQuandoIdle.length, 1);
  s.filaQuandoIdle.length = 0;
  s.enfileirarQuandoOcioso("/compact");
  s.enfileirarQuandoOcioso("uma mensagem");
  s.enfileirarQuandoOcioso("/compact");
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["/compact", "uma mensagem"]);
  s.filaQuandoIdle.length = 0;
  s.enfileirarQuandoOcioso("/compact foque nas decisões");
  s.enfileirarQuandoOcioso("/compact foque nas decisões");
  s.enfileirarQuandoOcioso("/compact");
  s.enfileirarQuandoOcioso("/compactar não é o comando");
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["/compact foque nas decisões", "/compactar não é o comando"]);
});

test("fila: /compact não entra se já há um sendo digitado ou um compact em andamento, e devolve false", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  s.itemEmVoo = { texto: "/compact", em: Date.now() };
  assert.equal(s.enfileirarQuandoOcioso("/compact"), "deduplicado");
  assert.equal(s.filaQuandoIdle.length, 0);
  s.itemEmVoo = null;
  hook("PreCompact");
  assert.equal(s.enfileirarQuandoOcioso("/compact"), "deduplicado");
  assert.equal(s.filaQuandoIdle.length, 0);
  assert.equal(s.enfileirarQuandoOcioso("uma mensagem"), "enfileirado");
  assert.equal(s.filaQuandoIdle.length, 1);
});

test("PreCompact: recusa seguida de linha assistant (o agente seguiu trabalhando) não conta", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100], [{ type: "assistant", message: { content: [] } }, 200]]);
  await dormir(1_500);
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.statusReason, "hook:PreCompact");
});

test("PreCompact: compact bom seguido de ferramenta longa e terminal quieto não solta a fila nem vai para idle", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("PreCompact");
  hook("SessionStart", { source: "compact" });
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-1" });
  assert.equal(s.compactComecouEm, 0);
  assert.notEqual(s.estado.statusReason, "hook:PreCompact");
  transcript([[RECUSA_DO_COMPACT, 100]]);
  s.enfileirarQuandoOcioso("mensagem que tem que esperar a ferramenta");
  await dormir(9_000);
  assert.equal(s.estado.status, "working");
  assert.equal(s.filaQuandoIdle.length, 1);
});

test("AskUserQuestion: PreToolUse vira waiting_input/pergunta, a resposta (PostToolUse) volta a working e zera o motivo", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  const settings = JSON.parse(fs.readFileSync(path.join(amb.estado, s.id, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  assert.equal(settings.hooks.PostToolUse[0].matcher, "AskUserQuestion", "só a ferramenta de pergunta dispara o PostToolUse");
  // Todo hook do runner tem teto: um node travado no arranque não pode segurar o turno pelo padrão longo do Claude.
  // A mensagem de falha leva só o evento e o timeout (o comando tem o nonce da sessão).
  assert.equal(HOOK_TIMEOUT_S, 10, "o teto dos hooks do runner é 10 s (2,5 s do cinto + folga para a partida do node)");
  let conferidos = 0;
  for (const [ev, grupos] of Object.entries(settings.hooks as Record<string, { hooks: { command: string; timeout?: number }[] }[]>)) {
    for (const grupo of grupos) {
      for (const h of grupo.hooks) {
        if (h.command.includes("runner-hook.mjs")) {
          assert.equal(h.timeout, HOOK_TIMEOUT_S, `hook ${ev} do runner com timeout ${String(h.timeout)}`);
          conferidos++;
        } else if (h.command.includes("trava-resposta.mjs")) {
          assert.equal(h.timeout, 10, `trava-resposta com timeout ${String(h.timeout)}`);
        }
      }
    }
  }
  assert.equal(conferidos, 10, "os dez eventos do runner têm teto (os oito de sempre mais SubagentStart e SubagentStop)");
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "AskUserQuestion" });
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "pergunta");
  hook("Notification");
  assert.equal(s.estado.motivo, "pergunta", "a permissão não rebaixa a pergunta aberta");
  hook("PostToolUse", { toolName: "AskUserQuestion" });
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.motivo, null);
});

async function gruposPreToolUse(config: Record<string, unknown>, opcoes: Record<string, unknown>) {
  logarClaude(amb);
  const { s, pasta, id } = await nova(config, opcoes);
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const settings = JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${id}.settings.json`), "utf8"));
  return { grupos: settings.hooks.PreToolUse as { matcher: string; hooks: { command: string; timeout?: number; onFailure?: string }[] }[], pasta };
}

test("trava da conversa: a principal recebe o PreToolUse completo, apontando para o dist do runner (não para a pasta de estado)", async () => {
  const { grupos, pasta } = await gruposPreToolUse({}, {});
  const g = grupos.find((x) => x.hooks.some((h) => h.command.includes("trava-conversa.js")));
  assert.ok(g, "falta o grupo da trava da conversa");
  assert.equal(g.matcher, "Bash|Agent|Task|Monitor|mcp__.*");
  assert.equal(g.hooks[0].timeout, 10);
  assert.equal(g.hooks[0].onFailure, "block");
  assert.equal(g.hooks[0].command.includes("--so-reinicio"), false);
  assert.ok(g.hooks[0].command.includes("'--provedor' 'claude' '--auth' 'assinatura'"), "o hook sabe o provedor e a autenticação da sessão");
  const script = g.hooks[0].command.match(/'([^']*trava-conversa\.js)'/)![1];
  assert.equal(script, caminhoDaTravaConversa());
  assert.ok(fs.existsSync(script), "o arquivo compilado existe");
  assert.equal(script.startsWith(pasta), false, "não é um arquivo da pasta de estado do agente");
  assert.ok(g.hooks[0].command.includes(`'--log' '${path.join(pasta, "runner-hooks", "trava-conversa.log")}'`), "só o log fica na pasta de estado");
  assert.equal(fs.existsSync(path.join(pasta, "runner-hooks", "trava-conversa.mjs")), false, "nada é gravado como texto na pasta de estado");
  assert.ok(grupos.some((x) => x.hooks.some((h) => h.command.includes("runner-hook.mjs"))), "o hook do runner continua");
});

test("trava da conversa: card (sessão paralela) recebe só o modo de autorreinício, no matcher Bash", async () => {
  const { grupos } = await gruposPreToolUse({}, { papel: "paralela", tipo: "bastidores", chat: "c_x" });
  const g = grupos.find((x) => x.hooks.some((h) => h.command.includes("trava-conversa.js")));
  assert.ok(g);
  assert.equal(g.matcher, "Bash|Monitor|mcp__.*");
  assert.match(g.hooks[0].command, /'--so-reinicio'$/);
});

test("trava da conversa: travaConversa=false desliga só as regras de duração, a de publicar continua (--so-publicar)", async () => {
  const { grupos } = await gruposPreToolUse({ travaConversa: false }, {});
  const g = grupos.find((x) => x.hooks.some((h) => h.command.includes("trava-conversa.js")));
  assert.ok(g, "o gancho continua instalado");
  assert.match(g.hooks[0].command, /'--so-publicar'/);
  assert.equal(g.matcher, "Bash|Monitor|mcp__.*");
  const com = await gruposPreToolUse({}, {});
  assert.equal(com.grupos.some((x) => x.hooks.some((h) => h.command.includes("--so-publicar"))), false, "ligada: sem --so-publicar");
});

test("trava da conversa: caminho com espaço, aspas e cifrão chega ao gancho como literal", async () => {
  const { grupos } = await gruposPreToolUse({ publicarSozinho: true }, {});
  const g = grupos.find((x) => x.hooks.some((h) => h.command.includes("trava-conversa.js")))!;
  assert.match(g.hooks[0].command, /'--publicar-sozinho'$/);
  assert.equal(g.hooks[0].command.includes('"'), false, "nenhum argumento entre aspas duplas");
});

test("permissão: Notification põe motivo permissao, e sair de waiting_input limpa o motivo", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Bash" });
  assert.equal(s.estado.motivo ?? null, null);
  hook("Notification");
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  hook("UserPromptSubmit");
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.motivo, null);
});

test("pergunta dispensada: o Stop sem PostToolUse não deixa o agente preso em waiting_input", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "AskUserQuestion" });
  hook("Stop");
  assert.equal(s.estado.status, "working", "volta a working e o Stop confirmado leva a idle");
  assert.equal(s.estado.motivo, null);
});

test("StopBloqueado depois do Stop cancela o idle agendado", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("Stop");
  assert.ok(s.stopPendente, "o Stop agenda o idle");
  hook("StopBloqueado");
  assert.equal(s.stopPendente, null, "o idle agendado foi cancelado, então a fila não é solta");
  assert.equal(s.estado.status, "working");
  assert.equal(s.estado.statusReason, "hook:Stop devolvido pela trava de resposta");
  // A recuperação rápida (reenvio pela tool em menos de 6s) termina num Stop que precisa valer.
  hook("PreToolUse", { toolName: "mcp__dgchat__reply" });
  hook("Stop");
  assert.ok(s.stopPendente, "o Stop da recuperação agenda o idle, o agente não fica preso em working");
});

test("aviso da trava que sobrou (Stop perdido) não engole o Stop da recuperação", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopBloqueado");
  hook("PreToolUse", { toolName: "mcp__dgchat__reply" });
  hook("Stop");
  assert.ok(s.stopPendente, "atividade nova zera o aviso, e o Stop seguinte agenda o idle");
});

test("StopBloqueado antes do Stop faz o Stop seguinte ser ignorado, uma vez só", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopBloqueado");
  hook("Stop");
  assert.equal(s.stopPendente, null, "o Stop do mesmo turno não agenda idle");
  assert.equal(s.estado.status, "working");
  hook("Stop");
  assert.ok(s.stopPendente, "o Stop seguinte, sem novo bloqueio, volta ao normal");
});

test("Stop normal, sem StopBloqueado, agenda o idle", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("Stop");
  assert.ok(s.stopPendente);
  assert.equal(s.estado.status, "working");
});

test("modelo escolhido vai em --model (id canônico, também pelo apelido)", async () => {
  logarClaude(amb);
  const { s, pasta, id } = await nova();
  gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "claude", auth: "assinatura", modelo: "sonnet" });
  await s.subir("nova");
  await esperarAte(() => entradasDe(id).length > 0, 5_000, "o CLI abrir");
  const argv: string[] = entradasDe(id)[0].argv;
  assert.equal(argv[argv.indexOf("--model") + 1], "claude-sonnet-5-5");
});

test("modo API sem a chave: errored runner:sem-chave, sem PTY e NUNCA cai na assinatura", async () => {
  logarClaude(amb); // há login de assinatura, e mesmo assim não pode usar
  const guardada = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  test.after(() => void (process.env.ANTHROPIC_API_KEY = guardada));
  const { s, pasta, id } = await nova();
  gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "claude", auth: "api", modelo: "" });
  await s.subir("nova");
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:sem-chave");
  assert.equal(s.temPtyVivo(), false);
  await dormir(300);
  assert.equal(entradasDe(id).length, 0, "o CLI nem foi aberto");
  assert.match(s.estado.error!, /ANTHROPIC_API_KEY não está no ambiente/);
  assert.match(s.estado.error!, /Cofre do painel/);
  const recusa = s.recusaDeEntrada()!;
  assert.equal(recusa.tipo, "chave");
  assert.match(recusa.comoResolver, /trocar a forma de pagar deste agente para a assinatura/);
  assert.match(s.estado.error!, /O que fazer: guardar a chave no Cofre do painel/);
});

test("modo API com a chave: sobe, pré-aprova a chave no .claude.json e mantém a variável do modo", async () => {
  logarClaude(amb);
  process.env.ANTHROPIC_API_KEY = ANT;
  const { s, pasta, id } = await nova();
  gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "claude", auth: "api", modelo: "" });
  await s.subir("nova");
  await esperarAte(() => entradasDe(id).length > 0, 5_000, "o CLI abrir");
  const e = entradasDe(id)[0];
  assert.equal(e.env.includes("ANTHROPIC_API_KEY"), true);
  const json = JSON.parse(fs.readFileSync(path.join(amb.claudeDir, ".claude.json"), "utf8"));
  assert.deepEqual(json.customApiKeyResponses.approved, [ANT.slice(-20)]);
  assert.equal(json.projects[amb.casa].hasTrustDialogAccepted, true);
  assert.equal(lerTexto(amb.logDoRunner).includes(ANT.slice(-20)), false, "o sufixo da chave não vai para o log");
  assert.equal(JSON.stringify(e.argv).includes(ANT.slice(-20)), false);
});

test("troca de provedor ou de auth no boot abre conversa NOVA; só o modelo diferente retoma", async () => {
  logarClaude(amb);
  process.env.ANTHROPIC_API_KEY = ANT;
  const { s, pasta, id } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const idAntigo = s.estado.sessionId!;
  gravarTranscriptDoClaude(idAntigo);
  s.parar("reboot simulado");

  // só o modelo muda: retoma com --resume e a flag nova
  gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "claude", auth: "assinatura", modelo: "claude-haiku-5-5" });
  assert.equal(await s.subir("retomar"), "retomar");
  await esperarAte(() => entradasDe(id).length >= 2, 5_000, "o CLI reabrir");
  assert.deepEqual(entradasDe(id)[1].argv.slice(0, 2), ["--resume", idAntigo]);
  assert.equal(entradasDe(id)[1].argv.includes("claude-haiku-5-5"), true);
  s.parar("reboot simulado 2");

  // a forma de pagar muda (assinatura -> token): o id antigo é de outra conta
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-falso";
  test.after(() => void delete process.env.CLAUDE_CODE_OAUTH_TOKEN);
  gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "claude", auth: "token", modelo: "" });
  assert.equal(await s.subir("retomar"), "nova");
  assert.notEqual(s.estado.sessionId, idAntigo);
  assert.equal(s.estado.previousSessionId, idAntigo);
  await esperarAte(() => entradasDe(id).length >= 3, 5_000, "o CLI reabrir de novo");
  assert.deepEqual(entradasDe(id)[2].argv.slice(0, 2), ["--session-id", s.estado.sessionId]);
  assert.equal(entradasDe(id)[2].argv.includes("--resume"), false);
});

test("canal Telegram: principal Claude com canais.json ligado leva --channels e o estado dele; o cache needs-auth é limpo", async () => {
  logarClaude(amb);
  const estadoTg = path.join(amb.casa, ".dgclaw", "telegram");
  fs.mkdirSync(estadoTg, { recursive: true });
  fs.writeFileSync(path.join(amb.casa, ".dgclaw", "canais.json"), JSON.stringify({ versao: 1, telegram: { ligado: true, estado_dir: estadoTg } }));
  test.after(() => fs.rmSync(path.join(amb.casa, ".dgclaw", "canais.json"), { force: true }));
  fs.writeFileSync(path.join(amb.claudeDir, "mcp-needs-auth-cache.json"), JSON.stringify({ "plugin:telegram:telegram": { timestamp: 1 }, "x:y": { timestamp: 2 } }));
  const { s, id } = await nova();
  await s.subir("nova");
  await esperarAte(() => entradasDe(id).length >= 1, 5_000, "o CLI abrir");
  const e = entradasDe(id)[0];
  const i = e.argv.indexOf("--channels");
  assert.ok(i >= 0);
  assert.equal(e.argv[i + 1], "plugin:telegram@claude-plugins-official");
  assert.equal(e.valores.TELEGRAM_STATE_DIR, fs.realpathSync(estadoTg));
  assert.equal(e.env.includes("TELEGRAM_BOT_TOKEN"), true, "o token do cofre fica no canal ligado");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(amb.claudeDir, "mcp-needs-auth-cache.json"), "utf8")), { "x:y": { timestamp: 2 } });
  gravarTranscriptDoClaude(s.estado.sessionId!);
  s.parar("a");

  // retomar também leva --channels
  await s.subir("retomar");
  await esperarAte(() => entradasDe(id).length >= 2, 5_000, "o CLI reabrir");
  assert.deepEqual(entradasDe(id)[1].argv.slice(0, 1), ["--resume"]);
  assert.equal(entradasDe(id)[1].argv.includes("--channels"), true);
  s.parar("b");

  // a sessão PARALELA nunca leva o canal, mesmo com o canal ligado
  const par = await nova({}, { papel: "paralela", tipo: "bastidores", chat: "c_x" });
  await par.s.subir("nova");
  await esperarAte(() => entradasDe(par.id).length >= 1, 5_000, "a paralela abrir");
  const ep = entradasDe(par.id)[0];
  assert.equal(ep.argv.includes("--channels"), false);
  assert.equal(ep.env.includes("TELEGRAM_BOT_TOKEN"), false);
  assert.equal(ep.valores.TELEGRAM_STATE_DIR, path.join(amb.casa, ".dgclaw", "telegram-desligado"));
});

test("compactação automática: a principal e a sessão de card recebem a janela; a escolha do dono vence", async () => {
  logarClaude(amb);
  const principal = await nova();
  await principal.s.subir("nova");
  await esperarAte(() => entradasDe(principal.id).length >= 1, 5_000, "a principal abrir");
  assert.equal(entradasDe(principal.id)[0].valores.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "183000");

  const card = await nova({}, { papel: "paralela", tipo: "card", chat: "c_x" });
  await card.s.subir("nova");
  await esperarAte(() => entradasDe(card.id).length >= 1, 5_000, "o card abrir");
  assert.equal(entradasDe(card.id)[0].valores.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "183000");

  const dono = await nova({ envExtra: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" } });
  await dono.s.subir("nova");
  await esperarAte(() => entradasDe(dono.id).length >= 1, 5_000, "a do dono abrir");
  assert.equal(entradasDe(dono.id)[0].valores.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "400000");

  const off = await nova({ envExtra: { DGCLAW_AUTO_COMPACTACAO_TOKENS: "off" } });
  await off.s.subir("nova");
  await esperarAte(() => entradasDe(off.id).length >= 1, 5_000, "a desligada abrir");
  assert.equal(entradasDe(off.id)[0].env.includes("CLAUDE_CODE_AUTO_COMPACT_WINDOW"), false);
});

test("compactação automática: o descritor do Admin, como o install.sh o grava, recebe a janela", async () => {
  logarClaude(amb);
  const admin = {
    name: "Admin",
    cwd: amb.casa,
    permissionMode: "bypassPermissions",
    allowTools: ["mcp__dgchat__reply", "mcp__dgchat__send_file"],
    envExtra: { DGCHAT_AGENT: "admin", DGCHAT_ENTREGA: "disco", DGCLAW_MONITOR_DONO: "admin" },
    tags: ["dgclaw", "admin"],
    cofre: [],
  };
  const a = await nova(admin);
  await a.s.subir("nova");
  await esperarAte(() => entradasDe(a.id).length >= 1, 5_000, "o Admin abrir");
  assert.equal(entradasDe(a.id)[0].valores.DGCHAT_AGENT, "admin");
  assert.equal(entradasDe(a.id)[0].valores.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "183000");
});

test("sem login a assinatura sobe o PTY e fica errored runner:sem-login (o dono vê a tela de login)", async () => {
  fs.rmSync(path.join(amb.claudeDir, ".credentials.json"), { force: true });
  const { s } = await nova();
  await s.subir("nova");
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:sem-login");
  assert.equal(s.temPtyVivo(), true);
  assert.equal(s.recusaDeEntrada()?.tipo, "login");
});

test("máscara de segredo: o valor do cofre que o CLI imprime sai oculto, até partido em dois pedaços; texto comum sai inteiro", async () => {
  logarClaude(amb);
  process.env.FAKE_IMPRIMIR = `chave=${OAI} e mais um pouco`;
  test.after(() => void delete process.env.FAKE_IMPRIMIR);
  const { s } = await nova();
  const ouvidos: string[] = [];
  s.on("terminal", (d: string) => ouvidos.push(d));
  await s.subir("nova");
  await esperarAte(() => ouvidos.join("").includes("texto final sk-"), 6_000, "o texto final sair depois do silêncio da máscara");
  const tudo = ouvidos.join("");
  assert.equal(tudo.includes(OAI), false);
  assert.equal(tudo.includes(OAI.slice(0, 12)), false, "nem a primeira metade");
  assert.equal(tudo.includes(OAI.slice(-12)), false, "nem a segunda");
  assert.match(tudo, /chave=\[segredo oculto\] e mais um pouco/);
  assert.match(tudo, /fake claude pronto/);
  const tela = s.telaInteira();
  assert.equal(tela.includes(OAI), false, "o buffer que o painel pede ao abrir também está limpo");
  assert.match(tela, /texto final sk-/, "o começo de chave solto sai quando passa o silêncio");
});

test("settings por spawn: skipDangerousModePermissionPrompt só em bypassPermissions", async () => {
  logarClaude(amb);
  const lerSettings = (pasta: string, id: string) =>
    JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${id}.settings.json`), "utf8"));
  const bypass = await nova({ permissionMode: "bypassPermissions" });
  await bypass.s.subir("nova");
  assert.equal(lerSettings(bypass.pasta, bypass.s.id).skipDangerousModePermissionPrompt, true);
  for (const modo of ["default", "auto"]) {
    const outro = await nova({ permissionMode: modo });
    await outro.s.subir("nova");
    assert.equal("skipDangerousModePermissionPrompt" in lerSettings(outro.pasta, outro.s.id), false, `modo ${modo}`);
  }
});

test("aviso do modo Bypass na tela: errored/runner:dialogo-bypass, nenhuma tecla enviada e a fila não é solta", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_BYPASS = "1";
  try {
    // Sem a chave no settings (cenário de uma versão velha do runner ou do settings por spawn que falhou).
    const { s, id } = await nova({ permissionMode: "default" });
    s.enfileirarQuandoOcioso("texto que não pode ser digitado no aviso");
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "errored", 8_000, "o runner reconhecer o aviso do Bypass");
    assert.equal(s.estado.statusReason, "runner:dialogo-bypass");
    assert.match(s.estado.error ?? "", /skipDangerousModePermissionPrompt/);
    assert.match(lerTexto(amb.logDoRunner), /Bypass Permissions mode.*Nenhuma tecla foi enviada/s);
    // Passa do boot-timer de 8s e da janela da fila: continua errored e nada chegou ao CLI.
    await dormir(9_000);
    assert.equal(s.estado.status, "errored");
    const teclas = lerLinhasJson(amb.logDosClis).filter(
      (l) => l.bin === "claude" && ["tecla-no-aviso", "prompt"].includes(l.modo) && l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`)),
    );
    assert.equal(teclas.length, 0, "nenhum Enter nem texto escrito no PTY");
  } finally {
    delete process.env.FAKE_AVISO_BYPASS;
  }
});

test("diálogo de confiança de pasta na tela: errored/runner:tela-de-confianca, com a pasta e nenhuma tecla enviada", async () => {
  logarClaude(amb);
  process.env.FAKE_DIALOGO_CONFIANCA = "1";
  try {
    const { s, id } = await nova({ permissionMode: "default" });
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "errored", 8_000, "o runner reconhecer o diálogo de confiança");
    assert.equal(s.estado.statusReason, "runner:tela-de-confianca");
    assert.match(s.estado.error ?? "", /hasTrustDialogAccepted/);
    assert.match(s.estado.error ?? "", new RegExp(`pasta: ${amb.casa.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(lerTexto(amb.logDoRunner), /diálogo de confiança de pasta.*Nenhuma tecla foi enviada/s);
    const teclas = lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "tecla-no-aviso");
    assert.equal(teclas.length, 0, "nenhum Enter nem texto escrito no PTY");
  } finally {
    delete process.env.FAKE_DIALOGO_CONFIANCA;
  }
});

test("ehDialogoDeConfiancaDoClaude: reconhece o diálogo aberto, ignora o respondido e a citação solta", async () => {
  const { ehDialogoDeConfiancaDoClaude, pastaDoDialogoDeConfianca } = await import("./sessao/telas.js");
  const dialogo =
    "\u001b[2J\u001b[H\u001b[1m/srv/agente/casa\u001b[0m\r\n\r\nIs\u001b[1Cthis\u001b[1Ca\u001b[1Cdirectory\u001b[1Cyou\u001b[1Ccreated\u001b[1Cor\u001b[1Cone\u001b[1Cyou\u001b[1Ctrust?\r\n" +
    "\u276f 1. No, exit\r\n  2. Yes, I trust this folder\r\nEnter to confirm \u00b7 Esc to cancel";
  assert.equal(ehDialogoDeConfiancaDoClaude(dialogo), true);
  assert.equal(pastaDoDialogoDeConfianca(dialogo), "/srv/agente/casa");
  assert.equal(ehDialogoDeConfiancaDoClaude("Do you trust the files in this folder?\r\n1. Yes, proceed\r\n2. No, exit"), true, "texto das versões antigas");
  assert.equal(ehDialogoDeConfiancaDoClaude(dialogo + "\r\n\u276f \r\n? for shortcuts"), false, "já respondido: o prompt voltou");
  assert.equal(ehDialogoDeConfiancaDoClaude(dialogo + "\u001b[2J\u001b[H\u276f"), false, "limpou a tela depois");
  assert.equal(ehDialogoDeConfiancaDoClaude("o usuário perguntou: Is this a directory you created or one you trust?"), false);
  assert.equal(ehDialogoDeConfiancaDoClaude("citando 'Is this a directory you created or one you trust?' e depois " + "texto longo da conversa ".repeat(20)), false);
});

test("aviso do modo Bypass: com a chave no settings por spawn o fake não abre o aviso e o agente sobe", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_BYPASS = "1";
  try {
    const { s } = await nova({ permissionMode: "bypassPermissions" });
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
    assert.equal(s.estado.statusReason, "hook:SessionStart");
  } finally {
    delete process.env.FAKE_AVISO_BYPASS;
  }
});

test("auto mode: o settings traz skipAutoPermissionPrompt só no permissionMode auto", async () => {
  logarClaude(amb);
  const lerSettings = (pasta: string, id: string) =>
    JSON.parse(fs.readFileSync(path.join(pasta, "runner-hooks", `${id}.settings.json`), "utf8"));
  const auto = await nova({ permissionMode: "auto" });
  await auto.s.subir("nova");
  assert.equal(lerSettings(auto.pasta, auto.s.id).skipAutoPermissionPrompt, true);
  for (const modo of ["default", "bypassPermissions"]) {
    const outro = await nova({ permissionMode: modo });
    await outro.s.subir("nova");
    assert.equal("skipAutoPermissionPrompt" in lerSettings(outro.pasta, outro.s.id), false, `modo ${modo}`);
  }
});

test("auto mode: com a chave no settings o fake não abre a pergunta e o texto vira turno", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_AUTO = "1";
  try {
    const { s, id } = await nova({ permissionMode: "auto" });
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
    await dormir(400);
    await s.digitarEEnviar("pedido do card");
    const prompts = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" && l.texto === "pedido do card");
    assert.ok(prompts.length >= 1, `o prompt chegou ao CLI (sessão ${id})`);
  } finally {
    delete process.env.FAKE_AVISO_AUTO;
  }
});

test("pergunta do auto mode na tela (sem a chave no settings): NÃO digita o texto e falha com o motivo", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_AUTO = "1";
  try {
    // permissionMode default de propósito: simula runner antigo/settings que falhou, sem a chave.
    const { s } = await nova({ permissionMode: "default" });
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
    await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "aviso-auto"), 5_000, "o fake abrir a pergunta");
    await dormir(300);
    const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" || l.modo === "tecla-no-aviso").length;
    await assert.rejects(s.digitarEEnviar("texto que cairia no menu"), /Make auto mode your default permission mode/);
    await dormir(300);
    const depois = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" || l.modo === "tecla-no-aviso").length;
    assert.equal(depois, antes, "nenhuma tecla chegou ao CLI");
    assert.match(lerTexto(amb.logDoRunner), /Make auto mode your default permission mode.*skipAutoPermissionPrompt/s);
  } finally {
    delete process.env.FAKE_AVISO_AUTO;
  }
});

test("ehDialogoDeAutoMode: reconhece a pergunta aberta, ignora a já respondida e a citação solta", async () => {
  const { ehDialogoDeAutoMode } = await import("./sessao/telas.js");
  const dialogo =
    "\u001b[2JMake\u001b[1Cauto\u001b[1Cmode\u001b[1Cyour default permission mode?\r\nAuto mode lets Claude handle permission prompts.\r\n" +
    "\u276f Yes, set auto mode as my default permission mode\r\n  No, keep Default\r\n";
  assert.equal(ehDialogoDeAutoMode(dialogo), true);
  const depois = dialogo + "\r\n" + "> pronto para o pedido ".repeat(10) + "? for shortcuts";
  assert.equal(ehDialogoDeAutoMode(depois), false, "pergunta já respondida: o prompt voltou depois dela");
  // Cenário do Codex: limpeza de tela + prompt curto (menos de 80 caracteres) depois do diálogo.
  assert.equal(ehDialogoDeAutoMode(dialogo + "\u001b[2J\u001b[H\u276f \r\n? for shortcuts"), false, "limpou a tela e redesenhou um prompt curto");
  assert.equal(ehDialogoDeAutoMode(dialogo + "\u001b[3J\u001b[H\u276f"), false);
  assert.equal(ehDialogoDeAutoMode(dialogo + "\u001b[?1049l\r\nvoltou"), false, "saiu da tela alternativa");
  assert.equal(ehDialogoDeAutoMode(dialogo + "\r\n\u276f"), false, "prompt redesenhado sem limpeza");
  assert.equal(ehDialogoDeAutoMode("lixo velho\u001b[2J" + dialogo), true, "a limpeza ANTES do diálogo não o esconde");
  assert.equal(ehDialogoDeAutoMode("o usuário falou em Make auto mode your default permission mode?"), false);
});

test("fila + pergunta do auto mode: o pedido NÃO some, a sessão NÃO vira errored, um só log por bloqueio; ao fechar o aviso entrega uma vez", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_AUTO = "1";
  try {
    const { s } = await nova({ permissionMode: "default" }, { reintentoTelaBloqueadaMs: 300 });
    await s.subir("nova");
    await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "aviso-auto"), 5_000, "o fake abrir a pergunta");
    const teclas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" || l.modo === "tecla-no-aviso").length;
    const marca = teclas();
    const pedido = "pedido do card que não pode se perder";
    const logAntes = lerTexto(amb.logDoRunner).length;
    s.enfileirarQuandoOcioso(pedido);
    await esperarAte(() => s.bloqueioDaFilaLogado, 15_000, "a fila reconhecer o bloqueio");
    await dormir(2_000); // várias rodadas de nova tentativa
    assert.notEqual(s.estado.status, "errored");
    assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), [pedido]);
    const noDisco = JSON.parse(fs.readFileSync(s.arquivoDaFila, "utf8"));
    assert.deepEqual(noDisco.itens.map((i: { texto: string }) => i.texto), [pedido]);
    assert.equal(teclas(), marca, "nenhuma tecla chegou ao CLI");
    const novoLog = lerTexto(amb.logDoRunner).slice(logAntes);
    assert.equal((novoLog.match(/Make auto mode your default permission mode/g) ?? []).length, 1, "um só log de erro por bloqueio");
    assert.match(novoLog, /responder o aviso no terminal do agente.*Não reenvie/s);

    // O dono responde o aviso no terminal: o pedido sai uma vez só e a fila esvazia.
    s.escrever("2");
    const entregues = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" && l.texto === pedido).length;
    await esperarAte(() => entregues() === 1, 15_000, "o pedido ser entregue depois que o aviso sumiu");
    await esperarAte(() => s.filaQuandoIdle.length === 0 && !s.itemEmVoo, 5_000);
    await dormir(1_000);
    assert.equal(entregues(), 1, "entregue uma vez só");
    assert.equal(fs.existsSync(s.arquivoDaFila), false, "a fila persistida esvaziou");
  } finally {
    delete process.env.FAKE_AVISO_AUTO;
  }
});

test("fila + pergunta do auto mode: parar a sessão cancela o timer de nova tentativa", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_AUTO = "1";
  try {
    const { s } = await nova({ permissionMode: "default" }, { reintentoTelaBloqueadaMs: 300 });
    await s.subir("nova");
    await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "aviso-auto"), 5_000);
    s.enfileirarQuandoOcioso("pedido que fica guardado");
    await esperarAte(() => s.bloqueioDaFilaLogado, 15_000, "a fila reconhecer o bloqueio");
    await s.pararEEsperar("fim do teste");
    assert.equal(s.reintentoDaFila, null, "sem timer pendente");
    assert.equal(s.filaQuandoIdle.length, 1, "o pedido continua guardado");
  } finally {
    delete process.env.FAKE_AVISO_AUTO;
  }
});

test("fila sem a pergunta do auto mode (chave no settings): o pedido enfileirado é entregue normalmente", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_AUTO = "1";
  try {
    const { s } = await nova({ permissionMode: "auto" });
    await s.subir("nova");
    s.enfileirarQuandoOcioso("pedido entregue pela fila");
    await esperarAte(
      () => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "prompt" && l.texto === "pedido entregue pela fila"),
      15_000,
      "o pedido chegar ao CLI",
    );
    await esperarAte(() => s.filaQuandoIdle.length === 0 && !s.itemEmVoo, 5_000);
    assert.notEqual(s.estado.status, "errored");
  } finally {
    delete process.env.FAKE_AVISO_AUTO;
  }
});

// --- recibo do Enter: sinais de processamento sem UserPromptSubmit ------------------------------------

test("recibo: só o PreCompact conta (e só para comando de barra); PreToolUse e UserPromptSubmit não mexem nele", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  const base = s.compactsIniciados;
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Bash" });
  assert.equal(s.compactsIniciados, base);
  hook("PreCompact");
  assert.equal(s.compactsIniciados, base + 1);
});

test("recibo: esperarRecibo aceita PreCompact só quando é comando de barra; PreToolUse nunca vale", async () => {
  const { esperarRecibo } = await import("./sessao/digitacao.js");
  const falso = (extra: Record<string, unknown> = {}) =>
    ({ hooksVivos: true, motor: { reciboPorRollout: false }, promptsAceitos: 0, compactsIniciados: 0, ...extra }) as never;
  const mexer = (s: unknown, campo: string) => setTimeout(() => ((s as Record<string, number>)[campo] += 1), 150);

  const compact = falso();
  const espera1 = esperarRecibo(compact, 0, 2_000, 0);
  mexer(compact, "compactsIniciados");
  assert.equal(await espera1, true, "PreCompact depois do Enter de um /comando vale como recibo");

  const textoComum = falso();
  const espera2 = esperarRecibo(textoComum, 0, 500);
  mexer(textoComum, "compactsIniciados");
  assert.equal(await espera2, false, "para texto comum o PreCompact não vale");

  assert.equal(await esperarRecibo(falso({ compactsIniciados: 5 }), 0, 300, 5), false, "PreCompact ANTERIOR ao Enter não vale");
  assert.equal(await esperarRecibo(falso(), 0, 300), false, "texto preso: nenhum recibo");

  const aceito = falso();
  const espera3 = esperarRecibo(aceito, 0, 2_000);
  mexer(aceito, "promptsAceitos");
  assert.equal(await espera3, true, "UserPromptSubmit continua sendo o recibo normal");
});

/** Chama enviarComRecibo com a tela mostrando o texto na caixa de composição (os testes trocam `escrever`, então
 *  nada é digitado de verdade e a tela precisa ser montada à mão). */
async function enviarMock(s: InstanceType<typeof Sessao>, texto = "texto-do-teste-1", barra = false) {
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const borda = "\u2500".repeat(120); // o Claude desenha a caixa entre duas bordas
  await alimentarTela(s, `\u001b[2J\u001b[H${borda}\r\n\u276f ${texto}\r\n${borda}\r\n? for shortcuts\r\n\u001b[3A\u001b[3G`); // com o cursor na linha do ❯, como o CLI real
  return enviarComRecibo(s, { texto, comandoDeBarra: barra, envio: null, proc: s.proc! });
}

const ERRO_SEM_RECIBO = /digitei (\d) Enters e nenhum abriu turno/;
const PASSOS_CURTOS = { reciboVigiaPassosMs: [150, 150] };

test("recibo: turno anterior emitindo PreToolUse com a mensagem presa NÃO esconde o erro; o 2º Enter que entrega confirma", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const nonce = s.nonce ?? undefined;
  const hook = (event: string, extra: Record<string, unknown> = {}) => s.receberHook({ agentId: s.id, event, nonce, ...extra });
  const original = s.escrever.bind(s);
  const enters: string[] = [];
  const trocar = (f: (t: string) => void) => { (s as unknown as { escrever: (t: string) => void }).escrever = f; };
  try {
    // Mensagem presa: os Enters são engolidos e um turno ANTERIOR segue emitindo PreToolUse.
    trocar((t) => { enters.push(t); });
    const ticker = setInterval(() => hook("PreToolUse", { toolName: "Bash" }), 300);
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    // Rodada 8, item 3: com o agente em `working` (o turno anterior segue emitindo PreToolUse) a repetição do Enter não sai: só o
    // primeiro. O PreToolUse do turno anterior também continua sem valer como recibo.
    assert.equal(enters.length, 1, "só o primeiro Enter: as repetições exigem o agente ocioso");
    assert.equal(s.promptsAceitos, 0, "o PreToolUse de outro turno não é recibo");
    assert.match(lerTexto(amb.logDoRunner).slice(marca), /continuo tentando em segundo plano/);
    await esperarAte(() => ERRO_SEM_RECIBO.test(lerTexto(amb.logDoRunner).slice(marca)), 5_000, "o erro final da vigia");
    clearInterval(ticker);
    assert.match(lerTexto(amb.logDoRunner).slice(marca), /digitei 5 Enters e nenhum abriu turno/);

    // O turno anterior acabou (o agente voltou a idle). O 2º Enter entrega: o UserPromptSubmit chega depois dele e o runner para por aí.
    s.mudar({ status: "idle", statusReason: "teste: o turno anterior acabou" });
    enters.length = 0;
    trocar((t) => { enters.push(t); if (enters.length === 2) hook("UserPromptSubmit"); });
    const marca2 = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    assert.equal(enters.length, 2);
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca2), ERRO_SEM_RECIBO);
  } finally {
    trocar(original);
  }
});

test("recibo atrasado: o turno só abre no 4º Enter, a vigia loga 'abriu atrasado' e não dá o ERRO", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const enters: string[] = [];
  const trocar = (f: (t: string) => void) => { (s as unknown as { escrever: (t: string) => void }).escrever = f; };
  try {
    trocar((t) => {
      enters.push(t);
      if (enters.length === 4) s.receberHook({ agentId: s.id, event: "UserPromptSubmit", nonce: s.nonce ?? undefined });
    });
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    await esperarAte(() => /abriu atrasado/.test(lerTexto(amb.logDoRunner).slice(marca)), 5_000, "o log do turno atrasado");
    // A sessão fica em working depois do hook e o 5º passo não bate mais nada.
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(enters.length, 4, "3 normais + 1 atrasado");
    assert.match(lerTexto(amb.logDoRunner).slice(marca), /o Enter atrasado 4\/5/);
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca), ERRO_SEM_RECIBO);
  } finally {
    trocar(original);
  }
});

test("recibo atrasado: o recibo chega sozinho logo depois do 3º Enter, sem Enter extra e sem ERRO", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const enters: string[] = [];
  const trocar = (f: (t: string) => void) => { (s as unknown as { escrever: (t: string) => void }).escrever = f; };
  try {
    trocar((t) => {
      enters.push(t);
      // Aceita 80ms depois da janela do 3º Enter (reciboMs), sozinho.
      if (enters.length === 3) setTimeout(() => s.receberHook({ agentId: s.id, event: "UserPromptSubmit", nonce: s.nonce ?? undefined }), s.motor.reciboMs + 80);
    });
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    await esperarAte(() => /abriu atrasado/.test(lerTexto(amb.logDoRunner).slice(marca)), 5_000, "o log do turno atrasado");
    assert.equal(enters.length, 3, "nenhum Enter a mais");
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca), ERRO_SEM_RECIBO);
  } finally {
    trocar(original);
  }
});

test("recibo atrasado: parar a sessão durante a vigia não escreve mais Enter", async () => {
  logarClaude(amb);
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { s } = await nova({}, { reciboVigiaPassosMs: [400, 400] });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const enters: string[] = [];
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => { enters.push(t); };
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    assert.equal(enters.length, 3);
    s.parar("teste: parada durante a vigia");
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
    (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => { enters.push(t); };
    await new Promise((r) => setTimeout(r, 1_200));
    assert.equal(enters.length, 3, "nenhum Enter depois da parada");
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca), ERRO_SEM_RECIBO);
  } finally {
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
  }
});

test("recibo atrasado: outra escrita no terminal durante a vigia cancela os Enters atrasados", async () => {
  logarClaude(amb);
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { s } = await nova({}, { reciboVigiaPassosMs: [300, 300] });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const escritas: string[] = [];
  // Conta como o escrever de verdade: toda escrita soma em entradasManuais.
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => { escritas.push(t); s.entradasManuais += 1; };
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    assert.equal(escritas.length, 3);
    // O dono limpa a caixa pelo terminal e começa outro texto, sem enviar.
    s.escrever("\u0015");
    s.escrever("rascunho ainda sem confirmacao");
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(escritas.at(-1), "rascunho ainda sem confirmacao", "nenhum Enter depois do rascunho");
    await esperarAte(() => /parei de insistir no Enter/.test(lerTexto(amb.logDoRunner).slice(marca)), 3_000, "o log da desistência");
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca), ERRO_SEM_RECIBO);
  } finally {
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
  }
});

test("recibo atrasado: escrita no terminal enquanto o 3º Enter espera o recibo também cancela a vigia", async () => {
  logarClaude(amb);
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { s } = await nova({}, { reciboVigiaPassosMs: [300, 300] });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const escritas: string[] = [];
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
    s.entradasManuais += 1;
    // Logo depois do 3º Enter, o dono limpa a caixa e começa outro texto, ainda durante a espera do recibo.
    if (t === "\r" && escritas.filter((e) => e === "\r").length === 3) {
      setTimeout(() => {
        s.escrever("\u0015");
        s.escrever("rascunho ainda sem confirmacao");
      }, 10);
    }
  };
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s);
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(escritas.at(-1), "rascunho ainda sem confirmacao", "nenhum Enter depois do rascunho");
    await esperarAte(() => /parei de insistir no Enter/.test(lerTexto(amb.logDoRunner).slice(marca)), 3_000, "o log da desistência");
  } finally {
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
  }
});

test("recibo atrasado: terminal trocado durante a espera do 3º Enter não recebe Enter da vigia", async () => {
  logarClaude(amb);
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { s } = await nova({}, { reciboVigiaPassosMs: [300, 300] });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  const procOriginal = s.proc;
  const escritas: Array<{ t: string; proc: unknown }> = [];
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push({ t, proc: s.proc });
    // Logo depois do 3º Enter, o terminal é trocado por outro (como num reinício), ainda durante a espera.
    if (t === "\r" && escritas.length === 3) {
      setTimeout(() => {
        (s as unknown as { proc: unknown }).proc = { trocado: true };
      }, 10);
    }
  };
  try {
    await enviarMock(s);
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(escritas.length, 3, "nenhuma tecla depois da troca");
    assert.ok(escritas.every((e) => e.proc === procOriginal), "só o terminal original recebeu Enter");
    assert.equal(s.vigiaDoRecibo, null, "a vigia não foi armada para o terminal novo");
  } finally {
    (s as unknown as { proc: unknown }).proc = procOriginal;
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
  }
});

test("recibo: /compact sem UserPromptSubmit é confirmado pelo PreCompact e não dá alarme", async () => {
  logarClaude(amb);
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = () => {
    setTimeout(() => s.receberHook({ agentId: s.id, event: "PreCompact", nonce: s.nonce ?? undefined }), 200);
  };
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    await enviarMock(s, "/compact meu-resumo-1", true);
    assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(marca), /digitei \d Enters e nenhum abriu turno/);
  } finally {
    (s as unknown as { escrever: (t: string) => void }).escrever = original;
  }
});

// --- login expirado (caso real de 19/10/2026) --------------------------------------------------

const ERRO_DE_LOGIN = {
  type: "assistant",
  isApiErrorMessage: true,
  error: "authentication_failed",
  message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "Login expired · Please run /login" }] },
};
/** Quantas subidas do CLI falso esta sessão já teve; uma linha do log pela metade (escrita agora) conta como "ainda não". */
const subidasDe = (id: string) => {
  try {
    return entradasDe(id).length;
  } catch {
    return -1;
  }
};
const recadosDeLogin = (): Array<Record<string, any>> => {
  try {
    return lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt" && String(l.texto).includes("login-reconectado"));
  } catch {
    return [];
  }
};
const CREDENCIAL = () => path.join(amb.claudeDir, ".credentials.json");
/** Põe a data da credencial `emMs` à frente de agora, como se o login tivesse sido refeito. */
const renovarCredencial = (emMs = 5_000) => {
  logarClaude(amb);
  const t = new Date(Date.now() + emMs);
  fs.utimesSync(CREDENCIAL(), t, t);
};

test("login expirado: StopFailure authentication_failed tira de working, vira errored/login-expirado e recusa turno", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  assert.equal(s.estado.status, "working");
  hook("StopFailure", { error: "authentication_failed", lastAssistantMessage: "Failed to authenticate: OAuth session expired and could not be refreshed" });
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:login-expirado");
  assert.equal(s.estado.motivo, "login");
  assert.match(s.estado.loginExpiradoEm ?? "", /^\d{4}-\d\d-\d\dT/);
  assert.match(s.estado.error ?? "", /expirou às \d\d:\d\d/);
  assert.match(s.estado.error ?? "", /O que fazer/);
  const recusa = s.recusaDeEntrada();
  assert.equal(recusa?.tipo, "login-expirado");
  assert.ok(lerTexto(amb.logDoRunner).includes("login expirado detectado por hook StopFailure"));
  assert.equal(s.temPtyVivo(), true, "o terminal continua vivo para o /login");
});

test("StopFailure por outro motivo (rate_limit): sai de working para idle, sem login expirado", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "rate_limit", lastAssistantMessage: "Rate limit reached" });
  assert.equal(s.estado.status, "idle");
  assert.equal(s.estado.statusReason, "hook:StopFailure rate_limit (limite)");
  assert.equal(s.recusaDeEntrada(), null);
  assert.ok(lerTexto(amb.logDoRunner).includes("o turno terminou com erro da API (rate_limit"));
});

test("StopFailure de assinatura pendente (oauth_org_not_allowed): idle com a categoria, e nunca login expirado", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopFailure", {
    error: "oauth_org_not_allowed",
    lastAssistantMessage: "Your organization's payment is past due · Pay or renew at https://claude.ai/settings/billing",
  });
  assert.equal(s.estado.status, "idle");
  assert.equal(s.estado.statusReason, "hook:StopFailure oauth_org_not_allowed (assinatura)");
  assert.equal(s.recusaDeEntrada(), null, "assinatura pendente não é login expirado");
});

test("StopFailure server_error que fala em 'authentication': é sobrecarga e NÃO marca login expirado", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "server_error", lastAssistantMessage: "API Error: 500 Failed to authenticate with the upstream service" });
  assert.equal(s.estado.status, "idle");
  assert.equal(s.estado.statusReason, "hook:StopFailure server_error (sobrecarga)");
  assert.equal(s.recusaDeEntrada(), null);
});

test("StopFailure com código desconhecido: o statusReason leva só a categoria", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "x".repeat(300) + " texto livre", lastAssistantMessage: "Rate limit reached" });
  assert.equal(s.estado.statusReason, "hook:StopFailure (limite)");
});

const resposta_de_sistema = (error: string, texto: string) => ({
  type: "assistant",
  isApiErrorMessage: true,
  error,
  message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: texto }] },
});

test("resposta de sistema (limite semanal) no fim do transcript, com o terminal mudo: vira idle, solta a fila e loga só a categoria", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  assert.equal(s.estado.status, "working");
  transcript([
    [{ type: "user", message: { role: "user", content: "oi" } }, 50],
    [resposta_de_sistema("rate_limit", "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits"), 100],
  ]);
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso("mensagem presa na fila");
  await esperarAte(() => s.estado.status === "idle", 5_000, "a rede de segurança reconhecer a resposta de sistema");
  assert.equal(s.estado.statusReason, "transcript:erro do sistema (limite)");
  await esperarAte(() => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes, 12_000, "a fila soltar o texto no CLI");
  const log = lerTexto(amb.logDoRunner);
  assert.ok(log.includes("resposta de sistema do Claude (limite"), "o aviso leva a categoria");
  assert.ok(!log.includes("weekly limit"), "o texto do erro vem do servidor e não entra no log");
});

test("resposta de sistema (assinatura pendente) no fim do transcript, com o terminal mudo: idle, e não login expirado", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[resposta_de_sistema("oauth_org_not_allowed", "Your organization's payment is past due · Pay or renew at https://claude.ai/settings/billing"), 100]]);
  await esperarAte(() => s.estado.status === "idle", 5_000, "a rede de segurança reconhecer a assinatura pendente");
  assert.equal(s.estado.statusReason, "transcript:erro do sistema (assinatura)");
  assert.equal(s.recusaDeEntrada(), null);
});

test("resposta de sistema server_error que fala em 'authentication' no terminal mudo: idle como sobrecarga, sem login expirado", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[resposta_de_sistema("server_error", "API Error: 500 authentication backend unavailable"), 100]]);
  await esperarAte(() => s.estado.status === "idle", 5_000, "a rede de segurança reconhecer a resposta de sistema");
  assert.equal(s.estado.statusReason, "transcript:erro do sistema (sobrecarga)");
  assert.equal(s.recusaDeEntrada(), null);
});

test("'No response requested.' (sintética, mas sem isApiErrorMessage) e resposta de sistema antiga não derrubam o turno", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[{ type: "assistant", message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "No response requested." }] } }, 100]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working");
  transcript([[resposta_de_sistema("rate_limit", "You've hit your weekly limit"), -60_000]]);
  await dormir(2_000);
  assert.equal(s.estado.status, "working", "a resposta de sistema é de antes do começo do turno");
});

test("login expirado: o erro sintético no fim do transcript, com o terminal mudo, tem o mesmo efeito", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  renovarCredencial(-60_000);
  hook("UserPromptSubmit");
  transcript([[{ type: "user", message: { role: "user", content: "oi" } }, 50], [ERRO_DE_LOGIN, 100]]);
  await esperarAte(() => s.estado.statusReason === "runner:login-expirado", 5_000, "a rede de segurança achar o erro de login");
  assert.equal(s.estado.status, "errored");
});

test("login expirado: com a credencial renovada DEPOIS do erro, a linha velha no transcript não derruba o agente", async () => {
  const { s, hook, transcript } = await novaComRedeCurta(600);
  hook("UserPromptSubmit");
  transcript([[ERRO_DE_LOGIN, 100]]);
  renovarCredencial(60_000);
  await dormir(1_500);
  assert.equal(s.estado.status, "working", "o erro é anterior à credencial: não conta (e este turno não tem turn_duration)");
});

test("login expirado: credencial mais nova que o erro reinicia RETOMANDO a mesma sessão e entrega UM recado", async () => {
  logarClaude(amb);
  const { s, hook, id } = await novaComRedeCurta(60_000, { vigiaLoginExpiradoMs: 100 });
  const sessionId = s.estado.sessionId!;
  gravarTranscriptDoClaude(sessionId);
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "authentication_failed" });
  assert.equal(s.estado.statusReason, "runner:login-expirado");
  const spawnsAntes = entradasDe(id).length;
  renovarCredencial();
  await esperarAte(() => subidasDe(id) > spawnsAntes, 8_000, "o runner reiniciar sozinho");
  await dormir(200);
  const reinicio = entradasDe(id).at(-1)!;
  assert.equal(reinicio.argv[reinicio.argv.indexOf("--resume") + 1], sessionId, "retomou a MESMA sessão");
  assert.equal(reinicio.argv.includes("--session-id"), false, "não abriu sessão nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "voltar a idle");
  assert.equal(s.estado.loginExpiradoEm, null);
  assert.equal(s.recusaDeEntrada(), null);
  const recado = recadosDeLogin;
  await esperarAte(() => recado().length === 1, 12_000, "o recado de login reconectado chegar ao CLI");
  assert.match(recado()[0].texto, /expirou às \d\d:\d\d e voltou às \d\d:\d\d/);
  await dormir(1_500);
  assert.equal(recado().length, 1, "uma vez por incidente");
});

test("login expirado: aposLoginConcluido (login assistido) também retoma a mesma sessão", async () => {
  logarClaude(amb);
  const { s, hook, id } = await novaComRedeCurta(60_000);
  const sessionId = s.estado.sessionId!;
  gravarTranscriptDoClaude(sessionId);
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "authentication_failed" });
  const spawnsAntes = entradasDe(id).length;
  renovarCredencial();
  s.aposLoginConcluido();
  await esperarAte(() => subidasDe(id) > spawnsAntes, 8_000, "o reinício depois do login");
  await dormir(200);
  const reinicio = entradasDe(id).at(-1)!;
  assert.equal(reinicio.argv[reinicio.argv.indexOf("--resume") + 1], sessionId);
  await esperarAte(() => s.estado.status === "idle", 8_000);
  assert.equal(s.estado.sessionId, sessionId);
});

test("login expirado: reiniciar SEM renovar a credencial não conta recado e deixa o motivo no log", async () => {
  logarClaude(amb);
  const { s, hook } = await novaComRedeCurta(60_000);
  const recados = () => recadosDeLogin().length;
  const antes = recados();
  hook("UserPromptSubmit");
  hook("StopFailure", { error: "authentication_failed" });
  gravarTranscriptDoClaude(s.estado.sessionId!);
  s.parar("teste");
  await s.subir("retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  assert.ok(lerTexto(amb.logDoRunner).includes("sem que a credencial tenha sido renovada"));
  await dormir(1_000);
  assert.equal(recados(), antes, "nenhum recado novo");
});

// --- subagente em segundo plano não prende a sessão principal -----------------
const SUB = { subagentId: "aed936bbf25a96f73", subagentType: "general-purpose" };

test("subagente: PreToolUse dele não cancela o Stop da principal, e a fila solta depois da janela", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("Stop");
  assert.ok(s.stopPendente, "o Stop da principal agenda o idle");
  const pendente = s.stopPendente;
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-sub", ...SUB });
  hook("PostToolUse", { toolName: "Bash", ...SUB });
  assert.equal(s.stopPendente, pendente, "o evento do subagente não cancela o Stop");
  assert.equal(s.estado.status, "working", "o idle ainda não chegou, só a janela de confirmação");
  assert.equal(s.ultimoToolUseId, "tu-sub", "o id da ferramenta do subagente é guardado (permissão aponta para ela)");
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso("mensagem do dono presa na fila");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000, "o Stop confirmar apesar do subagente");
  await esperarAte(
    () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").length > antes,
    12_000,
    "a fila soltar o texto no CLI",
  );
});

test("subagente: em idle, o PreToolUse dele não põe em working nem marca atividade", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  assert.equal(s.estado.status, "idle");
  const atividade = s.ultimaAtividade;
  await dormir(20);
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-sub", ...SUB });
  assert.equal(s.estado.status, "idle");
  assert.ok(s.ultimaAtividadeEm() > atividade, "o evento do subagente renova a atividade (relógio de suspensão), sem mudar o status");
  assert.equal(s.estado.currentTool ?? null, null);
});

test("subagente: a permissão pedida por ele aponta para a ferramenta dele, não para a ferramenta Agent", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Agent", toolUseId: "tu-agent" });
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-bash", ...SUB });
  hook("Notification");
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "permissao");
  assert.equal(s.estado.pendenteId, "tu-bash");
});

test("subagente em primeiro plano: depois da permissão ele segue, e o Stop da principal ainda leva a idle", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "Agent", toolUseId: "tu-agent" });
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-bash", ...SUB });
  hook("Notification");
  assert.equal(s.estado.status, "waiting_input");
  hook("PreToolUse", { toolName: "Read", toolUseId: "tu-read", ...SUB });
  assert.equal(s.estado.status, "working", "com a sessão em waiting_input o evento do subagente segue o caminho normal");
  hook("Stop");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 6_000, "o Stop da principal confirmar");
});

test("subagente ativo (sem SubagentStop) segura a suspensão do card ocioso; depois do SubagentStop ele é suspenso", async () => {
  const { GerenteDeSessoes } = await import("./sessoes.js");
  const { s, hook } = await novaComRedeCurta(60_000);
  assert.equal(s.estado.status, "idle");
  const suspensoes: string[] = [];
  (s as unknown as { suspender: (m: string) => boolean }).suspender = (m) => { suspensoes.push(m); return true; };
  const rodar = () => {
    s.ultimaAtividade = Date.now() - 3 * 3_600_000;
    (GerenteDeSessoes.prototype as unknown as { suspenderOciosas(this: unknown): void }).suspenderOciosas.call({ mapaParalelas: new Map([[s.id, s]]) });
  };
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-sub3", ...SUB });
  assert.ok(s.subagentesAtivos.has(SUB.subagentId));
  rodar();
  assert.equal(suspensoes.length, 0, "com subagente em andamento o card não é suspenso, mesmo além do limite");
  hook("SubagentStop", { ...SUB });
  assert.equal(s.subagentesAtivos.size, 0);
  assert.equal(s.estado.status, "idle", "o SubagentStop não muda o status");
  rodar();
  assert.equal(suspensoes.length, 1, "sem subagente, o card ocioso é suspenso");
});

test("SubagentStart sozinho já segura a suspensão; subagente sem sinal há mais de 2 h não segura", async () => {
  const { GerenteDeSessoes } = await import("./sessoes.js");
  const { s, hook } = await novaComRedeCurta(60_000);
  const suspensoes: string[] = [];
  (s as unknown as { suspender: (m: string) => boolean }).suspender = (m) => { suspensoes.push(m); return true; };
  const rodar = () => {
    s.ultimaAtividade = Date.now() - 3 * 3_600_000;
    (GerenteDeSessoes.prototype as unknown as { suspenderOciosas(this: unknown): void }).suspenderOciosas.call({ mapaParalelas: new Map([[s.id, s]]) });
  };
  hook("SubagentStart", { ...SUB });
  assert.ok(s.subagentesAtivos.has(SUB.subagentId), "o SubagentStart registra o subagente");
  rodar();
  assert.equal(suspensoes.length, 0, "sem nenhum PreToolUse, o SubagentStart já segura a suspensão");
  s.subagentesAtivos.set(SUB.subagentId, Date.now() - 2 * 3_600_000 - 60_000);
  rodar();
  assert.equal(suspensoes.length, 1, "um SubagentStop perdido não segura o card para sempre");
  assert.equal(s.subagentesAtivos.size, 0, "a entrada velha é apagada");
});

test("subagente: id fora do formato não entra e o 65º id derruba o de sinal mais antigo", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("SubagentStart", { subagentId: "ruim/../id" });
  hook("PreToolUse", { toolName: "Bash", subagentId: "com espaço" });
  assert.equal(s.subagentesAtivos.size, 0, "id inválido não entra");
  for (let i = 0; i < 64; i++) s.subagentesAtivos.set(`sub-${i}`, Date.now() - 1_000 + i);
  hook("SubagentStart", { subagentId: "sub-novo" });
  assert.equal(s.subagentesAtivos.size, 64);
  assert.ok(!s.subagentesAtivos.has("sub-0"), "saiu o de sinal mais antigo");
  assert.ok(s.subagentesAtivos.has("sub-novo"));
  s.subagentesAtivos.set("velho", Date.now() - 3 * 3_600_000);
  hook("SubagentStart", { subagentId: "sub-outro" });
  assert.ok(!s.subagentesAtivos.has("velho"), "a entrada de mais de 2 h é apagada na inserção");
});

test("o settings do Claude registra os hooks SubagentStart e SubagentStop do runner", async () => {
  const { s } = await novaComRedeCurta(60_000);
  const settings = JSON.parse(fs.readFileSync(path.join(amb.estado, s.id, "runner-hooks", `${s.id}.settings.json`), "utf8"));
  assert.match(settings.hooks.SubagentStop[0].hooks[0].command, /--event SubagentStop/);
  assert.match(settings.hooks.SubagentStart[0].hooks[0].command, /--event SubagentStart/);
});

test("subagente: com a pergunta da principal aberta, ferramenta de subagente não a fecha", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "tu-q" });
  hook("PreToolUse", { toolName: "Read", toolUseId: "tu-read", ...SUB });
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "pergunta");
  assert.equal(s.estado.pendenteId, "tu-q");
});

test("subagente: evento dele com outro session_id não troca a sessão viva", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  const viva = s.estado.sessionId;
  hook("SubagentStop", { sessionId: "sessao-antiga-de-antes-do-resume", ...SUB });
  hook("PreToolUse", { toolName: "Bash", sessionId: "sessao-antiga-de-antes-do-resume", ...SUB });
  assert.equal(s.estado.sessionId, viva);
});

test("subagente: a pergunta ao dono (AskUserQuestion) continua valendo", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "tu-q", ...SUB });
  assert.equal(s.estado.status, "waiting_input");
  assert.equal(s.estado.motivo, "pergunta");
});

test("sem subagentId o PreToolUse segue como antes (põe em working e cancela o Stop)", async () => {
  const { s, hook } = await novaComRedeCurta(60_000);
  hook("UserPromptSubmit");
  hook("Stop");
  assert.ok(s.stopPendente);
  hook("PreToolUse", { toolName: "Bash", toolUseId: "tu-1" });
  assert.equal(s.stopPendente, null, "a ferramenta da principal cancela o Stop");
  assert.equal(s.estado.currentTool, "Bash");
  assert.equal(s.ultimoToolUseId, "tu-1");
});

// --- hook: nunca segura o turno ---------------------------------------------
test("runner-hook.mjs: stdin que nunca fecha não trava (termina em menos de 3s) e ainda manda o POST", async () => {
  const { spawn } = await import("node:child_process");
  const http = await import("node:http");
  const { HOOK_HANDLER_SOURCE } = await import("./hook-handler-source.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-"));
  const arq = path.join(dir, "runner-hook.mjs");
  fs.writeFileSync(arq, HOOK_HANDLER_SOURCE);
  const recebidos: any[] = [];
  const srv = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => { recebidos.push({ url: req.url, corpo: JSON.parse(b) }); res.end("{}"); });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const porta = (srv.address() as { port: number }).port;
  const rodar = (entrada: string | null) => new Promise<number>((resolve) => {
    const ini = Date.now();
    const p = spawn(process.execPath, [arq, "--agent", "a1", "--port", String(porta), "--nonce", "n1", "--event", "PreToolUse"], { stdio: ["pipe", "ignore", "ignore"] });
    if (entrada !== null) { p.stdin.write(entrada); p.stdin.end(); } // null = stdin aberto para sempre
    p.on("exit", (code) => { assert.equal(code, 0); resolve(Date.now() - ini); });
  });
  try {
    const trava = await rodar(null);
    assert.ok(trava < 3000, `o hook levou ${trava}ms com stdin aberto`);
    assert.equal(recebidos.length, 1, "o POST sai mesmo sem ler o stdin");
    assert.equal(recebidos[0].url, "/api/agent-hook");
    assert.equal(recebidos[0].corpo.event, "PreToolUse");
    assert.equal(recebidos[0].corpo.toolName, null);

    await rodar(JSON.stringify({ cwd: "/x", session_id: "s1", tool_name: "Bash", source: "startup" }));
    assert.deepEqual(recebidos[1].corpo, { agentId: "a1", nonce: "n1", event: "PreToolUse", cwd: "/x", sessionId: "s1", toolName: "Bash", toolUseId: null, subagentId: null, subagentType: null, source: "startup", error: null, lastAssistantMessage: null });

    // Evento disparado de dentro de um subagente traz agent_id e agent_type; os campos longos são cortados.
    await rodar(JSON.stringify({ session_id: "s1", tool_name: "Bash", agent_id: "aed936bbf25a96f73", agent_type: "general-purpose" }));
    assert.equal(recebidos[2].corpo.subagentId, "aed936bbf25a96f73");
    assert.equal(recebidos[2].corpo.subagentType, "general-purpose");
    assert.equal(recebidos[2].corpo.agentId, "a1", "o agentId do DG Claw continua sendo o do argumento");
    await rodar(JSON.stringify({ agent_id: "x".repeat(300), agent_type: 42 }));
    assert.equal(recebidos[3].corpo.subagentId.length, 100);
    assert.equal(recebidos[3].corpo.subagentType, null, "só texto vale");
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- pedido digitado sem recibo (incidente de 18/11/2026) ---------------------------------------------------

const promptsDe = (texto: string) =>
  lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "prompt" && l.texto === texto).length;
const filaEmDisco = (s: { arquivoDaFila: string }): Array<Record<string, unknown>> => {
  try {
    return JSON.parse(fs.readFileSync(s.arquivoDaFila, "utf8")).itens;
  } catch {
    return [];
  }
};
const matarOTerminal = (s: { proc: unknown }) => (s.proc as { kill(): void }).kill();
const REDE_CURTA = { reciboVigiaPassosMs: [300, 300] };

test("sem recibo: o texto digitado fica pendente (também em disco); com o terminal morto ele fica retido e NUNCA é digitado de novo", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
  const sessionId = s.estado.sessionId!;
  s.enfileirarQuandoOcioso("pedido-que-some-1");
  await esperarAte(() => /ainda não confirmou que aceitou o pedido/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)), 25_000, "o aviso de pedido sem recibo");
  assert.equal(promptsDe("pedido-que-some-1"), 1, "digitado uma vez no primeiro terminal");
  assert.equal(s.filaQuandoIdle.length, 0);
  assert.equal(s.semRecibo.length, 1, "pendente em memória");
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.digitado]), [["pedido-que-some-1", true]], "pendente em disco, marcado como digitado");

  // O terminal morre sozinho (como o runner reiniciado): o pedido fica retido, não volta para a fila.
  gravarTranscriptDoClaude(sessionId);
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000, "o terminal morrer");
  assert.equal(s.semRecibo.length, 0);
  assert.equal(s.filaQuandoIdle.length, 0, "não volta para a fila");
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["pedido-que-some-1", true]]);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-que-some-1", true]]);
  const log = lerTexto(amb.logDoRunner).slice(marcaDoLog);
  assert.match(log, /ficou retido sem confirmação: o terminal saiu com código .* antes do recibo/);
  assert.match(log, /Não o enviei de novo sozinho/);
  assert.match(log, /O que fazer: conferir na conversa do agente/);
  assert.doesNotMatch(log, /ficou retido[^\n]*pedido-que-some-1/, "o log não traz o texto do pedido");

  assert.equal(await s.subir("retomar"), "retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  await dormir(2_000);
  assert.equal(promptsDe("pedido-que-some-1"), 1, "nunca digitado de novo");
  assert.equal(s.retidos.length, 1);
});

test("sem recibo: texto COM recibo nunca é reentregue, mesmo com o terminal morto e o respawn", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const sessionId = s.estado.sessionId!;
  s.enfileirarQuandoOcioso("pedido-com-recibo-1");
  await esperarAte(() => promptsDe("pedido-com-recibo-1") === 1, 25_000, "o pedido ser digitado");
  await esperarAte(() => s.semRecibo.length === 0 && filaEmDisco(s).length === 0 && !s.soltandoFila, 8_000, "o recibo tirar o pedido do pendente e do disco");
  gravarTranscriptDoClaude(sessionId);
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.equal(s.filaQuandoIdle.length, 0);
  await s.subir("retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  await dormir(7_000);
  assert.equal(promptsDe("pedido-com-recibo-1"), 1, "nada foi repetido");
});

test("sem recibo: recibo atrasado (depois dos 3 Enters, com a vigia armada) tira o pedido do pendente e não duplica", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_ACEITA_APOS_MS = "5000";
  const { s } = await nova({}, { reciboVigiaPassosMs: [1_500, 1_500, 10_000] });
  await s.subir("nova");
  delete process.env.FAKE_ACEITA_APOS_MS;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const sessionId = s.estado.sessionId!;
  s.enfileirarQuandoOcioso("pedido-atrasado-1");
  await esperarAte(() => /ainda não confirmou que aceitou o pedido/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)), 25_000, "o aviso de pedido sem recibo");
  assert.equal(s.semRecibo.length, 1);
  await esperarAte(() => /o recibo do texto digitado \(\d+ caracteres\) chegou atrasado/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)), 10_000, "o recibo atrasado");
  assert.equal(s.semRecibo.length, 0);
  await esperarAte(() => filaEmDisco(s).length === 0, 5_000, "o disco limpar");
  gravarTranscriptDoClaude(sessionId);
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.equal(s.filaQuandoIdle.length, 0, "o pedido não volta para a fila");
  await s.subir("retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  await dormir(7_000);
  assert.equal(promptsDe("pedido-atrasado-1"), 1, "nunca duplicado");
});

test("sem recibo: sem SessionStart, o Claude que aceita o Enter 5 s depois ainda tem o recibo esperado, os 'Enter n/3' no log e a vigia armada", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_SESSIONSTART_MS = "600000";
  process.env.FAKE_PROMPT_PRONTO = "1";
  process.env.FAKE_ACEITA_APOS_MS = "5000";
  const { s } = await nova({}, { reciboVigiaPassosMs: [1_000, 1_000, 10_000], prazoSemHooksMs: 40_000 });
  await s.subir("nova");
  delete process.env.FAKE_SESSIONSTART_MS;
  delete process.env.FAKE_PROMPT_PRONTO;
  delete process.env.FAKE_ACEITA_APOS_MS;
  await esperarAte(() => s.estado.status === "idle", 8_000, "o prompt na tela virar idle");
  assert.equal(s.hooksVivos, false, "nenhum hook chegou");
  assert.match(s.estado.statusReason!, /sem hooks/);
  const marca = lerTexto(amb.logDoRunner).length;
  const recebido = await s.digitarEEnviar("pedido-boot-lento-1");
  assert.equal(recebido, false, "os 3 Enters passaram sem recibo");
  const log = lerTexto(amb.logDoRunner).slice(marca);
  assert.match(log, /o Enter 1\/3 não virou turno/);
  assert.match(log, /tentativa 3\/3 sem recibo/);
  assert.match(log, /continuo tentando em segundo plano/);
  await esperarAte(() => /o turno abriu atrasado/.test(lerTexto(amb.logDoRunner).slice(marca)), 10_000, "o turno atrasado");
  assert.equal(s.hooksVivos, true);
});

test("boot: sem SessionStart e sem o prompt na tela, o idle só sai no teto, com o aviso no log", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_SEM_HOOKS = "1";
  const { s } = await nova({}, { bootTimerMs: 300, tetoBootSemSinalMs: 2_000 });
  await s.subir("nova");
  delete process.env.FAKE_SEM_HOOKS;
  await dormir(1_200);
  assert.equal(s.estado.status, "spawning", "passou do boot-timer, mas sem sinal a fila não é solta");
  await esperarAte(() => s.estado.status === "idle", 5_000, "o teto soltar");
  assert.match(s.estado.statusReason!, /boot-timer 2s sem hook/);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /nenhum hook chegou em \d+s desde o spawn e a tela não mostra o prompt pronto/);
});

test("boot: sem SessionStart mas com o prompt pronto na tela, vira idle na hora, sem esperar o teto", async () => {
  logarClaude(amb);
  process.env.FAKE_SESSIONSTART_MS = "600000";
  process.env.FAKE_PROMPT_PRONTO = "1";
  const { s } = await nova({}, { bootTimerMs: 300, tetoBootSemSinalMs: 20_000 });
  await s.subir("nova");
  delete process.env.FAKE_SESSIONSTART_MS;
  delete process.env.FAKE_PROMPT_PRONTO;
  await esperarAte(() => s.estado.status === "idle", 4_000, "o prompt na tela virar idle");
  assert.match(s.estado.statusReason!, /\? for shortcuts/);
});

test("esperarRecibo: sem hook, nem antes nem depois do prazo o recibo é dado por bom", async () => {
  const { esperarRecibo } = await import("./sessao/digitacao.js");
  const falso = (extra: Record<string, unknown>) =>
    ({ hooksVivos: false, motor: { reciboPorRollout: false }, promptsAceitos: 0, compactsIniciados: 0, prazoSemHooksMs: 60_000, spawnEm: Date.now(), ...extra }) as never;
  assert.equal(await esperarRecibo(falso({}), 0, 300), false, "boot recente, hook ainda não chegou: não é 'agente sem hooks'");
  assert.equal(await esperarRecibo(falso({ spawnEm: Date.now() - 61_000 }), 0, 300), false, "passou do prazo sem nenhum hook: sem recibo não há entrega comprovada");
  assert.equal(await esperarRecibo(falso({ spawnEm: Date.now() - 100, prazoSemHooksMs: 400 }), 0, 700), false, "o prazo vence durante a espera e continua sem recibo");
});

test("fila: devolverSemRecibo retém tudo o que estava sem recibo; recuperarDoDisco retém os digitados e os incertos (nunca digita de novo)", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  const { devolverSemRecibo } = await import("./sessao/fila.js");
  const { gravarFila } = await import("./fila-ocioso.js");
  const { s } = await nova();
  s.filaQuandoIdle.push({ texto: "ja-na-fila", em: 1 });
  s.semRecibo.push(
    { item: { texto: "com-enter", em: 2, digitado: true, id: "aaaa1111" }, promptsAntes: 0, aguardando: true, enterEscrito: true, interrompido: false },
    { item: { texto: "no-meio", em: 3, digitado: true, id: "bbbb2222" }, promptsAntes: 0, aguardando: false, enterEscrito: false, escreveuAlgo: true, interrompido: false },
  );
  devolverSemRecibo(s, "teste");
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["ja-na-fila"], "nada volta para a fila");
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["com-enter", true], ["no-meio", true]]);
  const log = lerTexto(amb.logDoRunner).slice(marcaDoLog);
  assert.match(log, /um pedido de 7 caracteres \(id bbbb2222\) ficou retido sem confirmação: a digitação foi interrompida no meio/);
  assert.doesNotMatch(log, /no-meio/, "o log nunca traz o texto do pedido");
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["ja-na-fila", undefined], ["com-enter", true], ["no-meio", true]]);

  // No boot: o retido continua retido, o digitado vira retido e o resto fica como estava.
  const id = "sess-disco";
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const arquivo = path.join(pasta, "fila-ocioso", `${id}.json`);
  gravarFila(arquivo, [
    { texto: "retido-antigo", em: 2, digitado: true, incerto: true },
    { texto: "nunca-digitado", em: 3 },
    { texto: "digitado-sem-recibo", em: 1, digitado: true },
  ], "teste");
  const { s: s2 } = await nova({}, { idFixo: id });
  assert.deepEqual(s2.filaQuandoIdle.map((i) => i.texto), ["nunca-digitado"]);
  assert.deepEqual(s2.retidos.map((i) => i.texto), ["retido-antigo", "digitado-sem-recibo"]);
  assert.deepEqual(filaEmDisco(s2).map((i) => [i.texto, i.incerto]), [["nunca-digitado", undefined], ["retido-antigo", true], ["digitado-sem-recibo", true]]);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /tinha sido digitado sem recibo antes do runner parar.*Não o envio de novo sozinho/);
});

/** Sobe uma sessão cujo CLI nunca confirma o pedido, enfileira `texto` e espera o aviso de pedido sem recibo. */
async function sessaoComPedidoSemRecibo(texto: string, opcoes: Record<string, unknown> = {}, config: Record<string, unknown> = {}) {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s, id } = await nova(config, { ...REDE_CURTA, ...opcoes });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
  const sessionId = s.estado.sessionId!;
  s.enfileirarQuandoOcioso(texto);
  // Confere também o estado desta sessão: o aviso no log compartilhado pode vir de uma sessão de um teste anterior.
  await esperarAte(
    () => /ainda não confirmou que aceitou o pedido/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)) && (s.semRecibo.some((e) => e.aguardando) || s.retidos.length > 0),
    25_000,
    "o aviso de pedido sem recibo",
  );
  return { s, id, sessionId, marcaDoLog };
}

test("terminal que sai com o pedido sem recibo: fica retido, a fila segue com os próximos e o retido nunca é digitado", async () => {
  const { s, marcaDoLog } = await sessaoComPedidoSemRecibo("pedido-retido-1");
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  s.enfileirarQuandoOcioso("proximo-pedido-1");
  await s.subir("nova");
  await esperarAte(() => promptsDe("proximo-pedido-1") === 1, 25_000, "o pedido seguinte sair mesmo com o retido");
  assert.equal(promptsDe("pedido-retido-1"), 1, "o retido não foi enviado de novo");
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["pedido-retido-1", true]]);
  await esperarAte(() => s.semRecibo.length === 0 && !s.soltandoFila, 8_000);
  assert.ok(filaEmDisco(s).some((i) => i.texto === "pedido-retido-1" && i.incerto === true), "o retido fica no arquivo, marcado");
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /um pedido de 15 caracteres \(id [0-9a-f]{8}\) ficou retido sem confirmação/);
});

test("boot com item digitado no arquivo: fica retido (incerto), nunca entra no terminal, e os não digitados saem", async () => {
  const { gravarFila } = await import("./fila-ocioso.js");
  logarClaude(amb);
  const id = "sess-boot-digitado";
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  gravarFila(path.join(pasta, "fila-ocioso", `${id}.json`), [
    { texto: "veio-digitado-1", em: 1, digitado: true },
    { texto: "veio-barra-digitada", em: 2, digitado: true },
    { texto: "normal-1", em: 4 },
  ], "teste");
  const { s } = await nova({}, { idFixo: id });
  await s.subir("nova");
  await esperarAte(() => promptsDe("normal-1") === 1, 25_000, "o pedido normal sair");
  assert.equal(promptsDe("veio-digitado-1"), 0);
  assert.equal(promptsDe("veio-barra-digitada"), 0);
  assert.deepEqual(s.retidos.map((i) => i.texto).sort(), ["veio-barra-digitada", "veio-digitado-1"]);
  await esperarAte(() => s.semRecibo.length === 0 && !s.soltandoFila, 8_000);
  assert.ok(filaEmDisco(s).filter((i) => i.incerto === true).length === 2);
});

test("falha ao gravar a fila: nada é digitado, o pedido volta para a frente, o log diz o arquivo e o que fazer; com o disco de volta ele sai", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  const { talvezSoltarFila } = await import("./sessao/fila.js");
  logarClaude(amb);
  const { s, pasta } = await nova({}, { reintentoTelaBloqueadaMs: 300 });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const certo = s.arquivoDaFila;
  const arquivoQueEBloqueia = path.join(pasta, "bloqueio");
  fs.writeFileSync(arquivoQueEBloqueia, "x"); // um arquivo no lugar da pasta: mkdir/gravação falham (ENOTDIR), até como root
  s.soltandoFila = true; // segura a fila enquanto o disco ainda está bom, para o pedido entrar
  assert.equal(s.enfileirarQuandoOcioso("pedido-sem-disco-1"), "enfileirado");
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = path.join(arquivoQueEBloqueia, "fila.json");
  s.soltandoFila = false;
  talvezSoltarFila(s);
  await esperarAte(() => /não digitei o pedido .* porque não consegui gravar o arquivo da fila/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)), 8_000, "o aviso");
  await dormir(800);
  assert.equal(promptsDe("pedido-sem-disco-1"), 0, "nada foi digitado");
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [["pedido-sem-disco-1", undefined]], "continua na frente da fila, sem a marca");
  assert.equal(s.semRecibo.length, 0);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /conferir espaço em disco/);
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = certo;
  await esperarAte(() => promptsDe("pedido-sem-disco-1") === 1, 15_000, "o pedido sair quando o disco voltou");
});

test("comando de barra: é gravado como digitado ANTES de ser digitado; interrompido pelo terminal, fica retido; terminando, sai do disco", async () => {
  const { marcarDigitadoAntesDeEscrever } = await import("./sessao/fila.js");
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  let visto: Array<Record<string, unknown>> | null = null;
  (s as unknown as { digitarEEnviar: (t: string, f: boolean, e: { escreveuAlgo?: boolean }) => Promise<boolean> }).digitarEEnviar = (_t, _f, envio) => {
    // A marca é gravada por digitar(), imediatamente antes da primeira escrita: o mock faz esse passo e já vê o disco.
    assert.equal(marcarDigitadoAntesDeEscrever(s, envio as never), true);
    visto = filaEmDisco(s);
    envio.escreveuAlgo = true; // já escreveu parte do comando
    return new Promise<boolean>(() => {}); // a digitação não termina: o terminal vai cair no meio
  };
  s.enfileirarQuandoOcioso("/clear");
  await esperarAte(() => visto !== null, 8_000, "a digitação começar");
  assert.deepEqual((visto as unknown as Array<Record<string, unknown>>).map((i) => [i.texto, i.digitado]), [["/clear", true]], "já estava no disco como digitado");
  assert.equal(s.semRecibo.length, 0, "a barra não entra em semRecibo");
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["/clear", true]]);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["/clear", true]]);
});

test("comando de barra que termina: sai do disco (não fica digitado para sempre)", async () => {
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("/status");
  await esperarAte(() => promptsDe("/status") === 1, 25_000, "a barra ser digitada");
  await esperarAte(() => !s.soltandoFila && filaEmDisco(s).length === 0, 10_000, "o disco limpar");
  assert.equal(s.retidos.length, 0);
});

test("vigia do Enter esgotada sem recibo: o pedido vai para retidos (incerto) e a digitação do terminal fica suspensa até recibo ou turno novo", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  process.env.FAKE_IGNORA_ENTER = "5"; // os 5 Enters do runner (3 normais + 2 da vigia) são engolidos: o texto continua na caixa, a vigia esgota
  const { s } = await sessaoComPedidoSemRecibo("pedido-vigia-esgotada-1");
  delete process.env.FAKE_IGNORA_ENTER;
  await esperarAte(() => s.retidos.length === 1, 15_000, "a vigia esgotar e reter o pedido");
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /nenhum abriu turno: o texto ficou escrito na caixa/);
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-vigia-esgotada-1", true]]);
  // O texto pode ter ficado na caixa: a digitação do terminal fica suspensa até um recibo ou um turno novo.
  s.enfileirarQuandoOcioso("depois-da-vigia-1");
  await dormir(2_500);
  assert.equal(promptsDe("depois-da-vigia-1"), 0, "o segundo não é digitado por cima do texto que ficou na caixa");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["depois-da-vigia-1"]);
  const { confirmarRecibos, talvezSoltarFila } = await import("./sessao/fila.js");
  s.promptsAceitos += 1; // chegou um recibo: a caixa ainda tem o texto, então a suspensão continua
  confirmarRecibos(s);
  talvezSoltarFila(s);
  await dormir(1_000);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  s.escrever("\r"); // o dono dá o Enter: a caixa fica vazia e a fila é solta no idle
  await esperarAte(() => promptsDe("pedido-vigia-esgotada-1") === 1, 5_000, "o Enter do dono");
  talvezSoltarFila(s);
  await esperarAte(() => promptsDe("depois-da-vigia-1") === 1, 25_000, "o próximo sair com a caixa vazia");
});

test("um envio sem recibo por vez: o próximo espera o pendente; o recibo confirma só o pendente e NÃO solta a fila (só o próximo idle depois do turno)", async () => {
  const { s } = await sessaoComPedidoSemRecibo("primeiro-pendente-1", { reciboVigiaPassosMs: [60_000] });
  s.enfileirarQuandoOcioso("segundo-pedido-1");
  await dormir(2_500);
  assert.equal(promptsDe("segundo-pedido-1"), 0, "a fila não soltou o segundo enquanto o primeiro não tem recibo");
  assert.equal(s.semRecibo.length, 1);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["segundo-pedido-1"]);
  // O recibo chega (turno aceito): o pendente sai, mas o segundo só sai no próximo idle.
  const { confirmarRecibos, talvezSoltarFila } = await import("./sessao/fila.js");
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.equal(s.semRecibo.some((e) => e.item.texto === "primeiro-pendente-1"), false, "o primeiro saiu do pendente");
  await dormir(1_500);
  assert.equal(promptsDe("segundo-pedido-1"), 0, "confirmar o recibo não solta a fila");
  talvezSoltarFila(s); // o idle depois do turno
  await esperarAte(() => promptsDe("segundo-pedido-1") === 1, 25_000, "o segundo sair no idle");
});

test("recibo que chega ANTES do Enter do pendente não tira nada (é de outro turno)", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  const { confirmarRecibos } = await import("./sessao/fila.js");
  const { s } = await nova();
  const item = { texto: "digitando-ainda", em: 1, digitado: true, id: "cccc3333" };
  s.semRecibo.push({ item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false });
  s.promptsAceitos = 1; // o dono deu Enter num turno dele
  confirmarRecibos(s);
  assert.equal(s.semRecibo.length, 1, "o pendente continua");
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /recibo antes do Enter do pedido cccc3333: é de outro turno/);
  // Depois do Enter dele, o contador de referência é o de ESSE momento: o recibo antigo não vale.
  s.semRecibo[0]!.enterEscrito = true;
  s.semRecibo[0]!.promptsAntes = s.promptsAceitos;
  confirmarRecibos(s);
  assert.equal(s.semRecibo.length, 1, "o recibo antigo não confirma");
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.equal(s.semRecibo.length, 0, "o recibo posterior ao Enter confirma");
});

test("antes de repetir o Enter, outra escrita no terminal para a repetição, deixa o pedido retido e SUSPENDE a digitação do próximo até o dono dar o Enter", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  const { confirmarRecibos, talvezSoltarFila } = await import("./sessao/fila.js");
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("pedido-com-rascunho-1");
  await esperarAte(() => promptsDe("pedido-com-rascunho-1") === 1, 25_000, "o primeiro Enter");
  s.enfileirarQuandoOcioso("segundo-com-rascunho-1");
  s.escrever("rascunho-do-dono"); // alguém digita no terminal enquanto se espera o recibo
  await esperarAte(() => s.retidos.length === 1, 10_000, "o pedido ficar retido");
  await dormir(2_500);
  assert.equal(promptsDe("rascunho-do-dono"), 0, "nenhum Enter a mais mandou o rascunho");
  assert.equal(promptsDe("pedido-com-rascunho-1"), 1);
  assert.equal(promptsDe("segundo-com-rascunho-1"), 0, "o segundo não é digitado por cima do rascunho");
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["segundo-com-rascunho-1"]);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /parei de repetir o Enter .* outra escrita no terminal/);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /a digitação automática dos próximos pedidos fica suspensa/);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["segundo-com-rascunho-1", undefined], ["pedido-com-rascunho-1", true]]);
  // O recibo sozinho não encerra a suspensão (a caixa ainda tem o rascunho); o Enter do dono esvazia a caixa e a fila sai, só com o texto dela.
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.notEqual(s.digitacaoSuspensaEm, null, "o recibo não limpa a suspensão");
  s.escrever("\r");
  await esperarAte(() => promptsDe("rascunho-do-dono") === 1, 5_000, "o Enter do dono");
  await esperarAte(() => promptsDe("segundo-com-rascunho-1") === 1, 25_000, "o segundo sair com a caixa vazia");
  assert.equal(s.digitacaoSuspensaEm, null);
});

test("SIGTERM durante a espera do recibo: o arquivo que o próximo processo carregaria tem UMA cópia do pedido", async () => {
  const { carregarFila } = await import("./fila-ocioso.js");
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("pedido-no-sigterm-1");
  await esperarAte(() => promptsDe("pedido-no-sigterm-1") === 1 && s.soltandoFila, 25_000, "o Enter escrito, ainda esperando o recibo");
  s.parar("SIGTERM de teste");
  const carregado = carregarFila(s.arquivoDaFila, "teste");
  assert.deepEqual(carregado.map((i) => [i.texto, i.digitado, i.incerto]), [["pedido-no-sigterm-1", true, true]], "uma cópia só, retida como incerta");
  assert.equal(s.itemEmVoo, null, "a posse passou para a fila");
});

test("o estado de digitado vai para o disco ANTES da primeira escrita no terminal", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  let visto: Array<Record<string, unknown>> | null = null;
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (x: string) => void }).escrever = (x: string) => {
    if (visto === null && s.itemEmVoo) visto = filaEmDisco(s);
    original(x);
  };
  s.enfileirarQuandoOcioso("pedido-gravado-antes-1");
  await esperarAte(() => visto !== null, 25_000, "a primeira escrita");
  assert.deepEqual((visto as unknown as Array<Record<string, unknown>>).map((i) => [i.texto, i.digitado]), [["pedido-gravado-antes-1", true]]);
  await esperarAte(() => s.semRecibo.length === 0 && filaEmDisco(s).length === 0, 8_000, "o recibo limpar o disco");
});

test("hooksVivos é zerado a cada spawn: dois spawns seguidos no mesmo objeto Sessao", async () => {
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle" && s.hooksVivos, 8_000, "o primeiro terminal mandar hooks");
  s.parar("teste");
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.equal(s.hooksVivos, true, "parar não mexe nisso");
  process.env.FAKE_SEM_HOOKS = "1";
  await s.subir("nova");
  delete process.env.FAKE_SEM_HOOKS;
  assert.equal(s.hooksVivos, false, "o segundo spawn não herda a prova do primeiro");
  assert.equal(s.estado.hookActive, false);
});

test("retomada: o transcript é procurado na pasta de configuração do motor ($HOME/.claude quando não há CLAUDE_CONFIG_DIR)", async () => {
  logarClaude(amb);
  const casa = fs.mkdtempSync(path.join(amb.raiz, "casa-motor-"));
  fs.mkdirSync(path.join(casa, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(casa, ".claude", ".credentials.json"), "{}");
  const { s, id } = await nova({ envExtra: { HOME: casa, CLAUDE_CONFIG_DIR: "" } });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const sessionId = s.estado.sessionId!;
  const pasta = path.join(casa, ".claude", "projects", "p");
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, `${sessionId}.jsonl`), JSON.stringify({ type: "user", message: { role: "user", content: "oi" } }) + "\n");
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.equal(await s.subir("retomar"), "retomar");
  await esperarAte(() => entradasDe(id).length >= 2, 5_000);
  assert.equal(entradasDe(id)[1].argv[0], "--resume");
});

test("retomada: inspeção do disco inconclusiva (erro de leitura) mantém o --resume em vez de abandonar a conversa", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  const casa = fs.mkdtempSync(path.join(amb.raiz, "casa-ilegivel-"));
  fs.writeFileSync(path.join(casa, ".credentials.json"), "{}");
  fs.writeFileSync(path.join(casa, "projects"), "nao e uma pasta"); // readdir dá ENOTDIR: não é "não existe"
  const { s, id } = await nova({ envExtra: { CLAUDE_CONFIG_DIR: casa } });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  matarOTerminal(s);
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  assert.equal(await s.subir("retomar"), "retomar");
  await esperarAte(() => entradasDe(id).length >= 2, 5_000);
  assert.equal(entradasDe(id)[1].argv[0], "--resume");
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /não consegui conferir se o histórico da sessão .* está no disco .*mantenho o --resume/);
});

test("deriva de sessão: evento e source desconhecidos do hook viram 'outro' no log (nada do hook entra no log)", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const nonce = s.nonce ?? undefined;
  s.receberHook({ agentId: s.id, event: "EventoInventado\nINJETADO", nonce, sessionId: "22222222-2222-4222-8222-222222222222", source: "origem\nINJETADA" });
  const log = lerTexto(amb.logDoRunner).slice(marcaDoLog);
  assert.match(log, /\(evento outro, source outro\)/);
  assert.doesNotMatch(log, /INJETAD/);
});

test("retomada: id sem transcript no disco sobe a sessão NOVA direto (sem o --resume que falha) e o pedido sem recibo fica retido, sem ser digitado de novo", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s, id } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const idAntigo = s.estado.sessionId!;
  s.enfileirarQuandoOcioso("pedido-sem-transcript-1");
  await esperarAte(() => /ainda não confirmou que aceitou o pedido/.test(lerTexto(amb.logDoRunner).slice(marcaDoLog)), 25_000);
  matarOTerminal(s); // a sessão nunca gravou transcript: não há o que retomar
  await esperarAte(() => s.estado.status === "resumable", 8_000);
  const inicio = Date.now();
  assert.equal(await s.subir("retomar"), "nova");
  assert.notEqual(s.estado.sessionId, idAntigo);
  assert.equal(s.estado.previousSessionId, idAntigo);
  await esperarAte(() => entradasDe(id).length >= 2, 5_000, "o CLI reabrir");
  assert.deepEqual(entradasDe(id)[1].argv.slice(0, 2), ["--session-id", s.estado.sessionId]);
  assert.equal(entradasDe(id)[1].argv.includes("--resume"), false, "nem tentou o --resume");
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), new RegExp(`não retomo a sessão ${idAntigo}: o histórico dela não está no disco`));
  assert.doesNotMatch(lerTexto(amb.logDoRunner).slice(-4_000), /não abriu: o claude saiu com código/);
  assert.ok(Date.now() - inicio < 30_000);
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["pedido-sem-transcript-1", true]]);
  await dormir(1_500);
  assert.equal(promptsDe("pedido-sem-transcript-1"), 1, "nunca digitado de novo");
});

test("deriva de sessão: o log de 'a sessão viva mudou por dentro' traz o evento e o source do hook", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const nonce = s.nonce ?? undefined;
  s.receberHook({ agentId: s.id, event: "SessionStart", nonce, sessionId: "11111111-1111-4111-8111-111111111111", source: "resume" });
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /a sessão viva mudou por dentro: .* -> 11111111-1111-4111-8111-111111111111 \(evento SessionStart, source resume\)/);
});

// --- Enter só com o texto na caixa, envio amarrado ao terminal e ao item ------------------------------------

const modosDoFake = (modo: string) => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === modo).length;

test("repetição do Enter: depois do primeiro Enter abre um diálogo de permissão; nenhum Enter extra é escrito e o pedido fica retido", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  process.env.FAKE_DIALOGO_APOS_ENTER = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  delete process.env.FAKE_DIALOGO_APOS_ENTER;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const antesDosEnters = modosDoFake("enter-no-dialogo");
  const antesDasTeclas = modosDoFake("tecla-no-dialogo");
  s.enfileirarQuandoOcioso("pedido-com-dialogo-1");
  await esperarAte(() => s.retidos.length === 1, 25_000, "o pedido ficar retido");
  await dormir(1_500);
  assert.equal(modosDoFake("enter-no-dialogo") - antesDosEnters, 1, "só o primeiro Enter chegou ao terminal");
  assert.equal(modosDoFake("tecla-no-dialogo") - antesDasTeclas, 0, "nenhum Enter extra caiu dentro do diálogo");
  assert.equal(promptsDe("pedido-com-dialogo-1"), 0);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-com-dialogo-1", true]]);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /parei de repetir o Enter .* a tela não mostra o mesmo texto na caixa de composição/);
  assert.notEqual(s.digitacaoSuspensaEm, null, "com diálogo aberto a digitação do terminal fica suspensa");
});

test("estadoDaCaixa: mesmo texto, caixa vazia, diálogo e texto diferente", async () => {
  const { estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const caixa = (t: string) => `\u001b[2J\u001b[H╭──────────────────────────────────────────╮\r\n│ ❯ ${t}\r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n`;
  assert.equal(estadoDaCaixa(caixa("faça o relatório de vendas do mês passado por favor"), "faça o relatório de vendas do mês passado por favor"), "mesmo-texto");
  assert.equal(estadoDaCaixa(caixa("faça o relatório de vendas do mês passado por favor"), "faça o relatório de vendas do\nmês passado por favor"), "mesmo-texto", "quebra de linha não atrapalha");
  assert.equal(estadoDaCaixa(caixa(""), "qualquer pedido"), "vazia");
  assert.equal(estadoDaCaixa(caixa("outro texto qualquer"), "qualquer pedido"), "indeterminada");
  assert.equal(estadoDaCaixa("tela sem nada reconhecível", "qualquer pedido"), "indeterminada");
  const comDialogo = caixa("pedido-x") + " Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n";
  assert.equal(estadoDaCaixa(comDialogo, "pedido-x"), "indeterminada");
  assert.equal(caixaVaziaNaTela(caixa("")), true);
  assert.equal(caixaVaziaNaTela(caixa("? posso apagar a pasta de vendas?")), false, "rascunho que começa com ? não é caixa vazia");
  assert.equal(estadoDaCaixa(caixa("? posso apagar a pasta de vendas?"), "qualquer pedido"), "indeterminada", "rascunho com ? é indeterminada");
  assert.equal(estadoDaCaixa(caixa("pedido-x") + "  Do you want to proceed?\r\n", "pedido-x"), "indeterminada", "algo depois do texto que não é o rodapé");
  assert.equal(estadoDaCaixa("╭──────────────────────────────────────────╮\r\n│ ❯ pedido-antigo\r\n╰──────────────────────────────────────────╯\r\n ❯ outro menu\r\n", "pedido-antigo"), "indeterminada", "texto acima do último prompt não conta");
  assert.equal(caixaVaziaNaTela(caixa("rascunho")), false);
  assert.equal(caixaVaziaNaTela(comDialogo), false);
  // Revisão: o conteúdo inteiro precisa ser igual (não um sufixo) e o marcador só vale no início da linha.
  assert.equal(estadoDaCaixa(caixa("pauta antiga da reunião"), "reunião"), "indeterminada", "sufixo não é o mesmo texto");
  assert.equal(estadoDaCaixa(caixa("plano de estudo ›"), "qualquer pedido"), "indeterminada");
  assert.equal(caixaVaziaNaTela(caixa("plano de estudo ›")), false, "› no fim do rascunho não é marcador");
  assert.equal(estadoDaCaixa(caixa("plano ❯ de estudo"), "plano ❯ de estudo"), "mesmo-texto", "❯ no meio é conteúdo");
  const dois = "╭──────────────────────────────────────────╮\r\n│ ❯ primeira linha\r\n│ ❯ segunda linha\r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n";
  assert.equal(estadoDaCaixa(dois, "segunda linha"), "indeterminada", "limites ambíguos");
});

test("recibo do /compact no Claude é só o PreCompact; prompt comum aceito não vale", async () => {
  const { esperarRecibo } = await import("./sessao/digitacao.js");
  const falso = () => ({ hooksVivos: true, motor: { reciboPorRollout: false }, promptsAceitos: 0, compactsIniciados: 0 }) as never;
  const a = falso();
  const e1 = esperarRecibo(a, 0, 500, 0, true);
  setTimeout(() => ((a as unknown as Record<string, number>).promptsAceitos += 1), 100);
  assert.equal(await e1, false);
  const b = falso();
  const e2 = esperarRecibo(b, 0, 2_000, 0, true);
  setTimeout(() => ((b as unknown as Record<string, number>).compactsIniciados += 1), 100);
  assert.equal(await e2, true);
});

test("suspensão por rascunho: um recibo NÃO a encerra; só a caixa vazia no idle; o CLI recebe o texto completo, sem o rascunho colado", async () => {
  const { confirmarRecibos, talvezSoltarFila } = await import("./sessao/fila.js");
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("pedido-suspenso-1");
  await esperarAte(() => promptsDe("pedido-suspenso-1") === 1, 25_000, "o primeiro Enter");
  s.enfileirarQuandoOcioso("segundo-suspenso-1");
  s.escrever("rascunho-suspenso-do-dono");
  await esperarAte(() => s.retidos.length === 1, 10_000, "o pedido ficar retido");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Chega um recibo (de outro turno qualquer): a caixa ainda tem o rascunho, então a suspensão continua.
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.notEqual(s.digitacaoSuspensaEm, null, "o recibo não limpa a suspensão");
  talvezSoltarFila(s);
  await dormir(1_500);
  assert.equal(promptsDe("segundo-suspenso-1"), 0, "nada é digitado por cima do rascunho");
  assert.equal(promptsDe("rascunho-suspenso-do-dono"), 0, "o rascunho ainda não foi enviado");
  // O dono dá o Enter: o rascunho vira o prompt dele e a caixa fica vazia; no idle a fila é solta.
  s.escrever("\r");
  await esperarAte(() => promptsDe("rascunho-suspenso-do-dono") === 1, 5_000, "o Enter do dono");
  await esperarAte(() => promptsDe("segundo-suspenso-1") === 1, 25_000, "o segundo sair com a caixa vazia");
  assert.equal(s.digitacaoSuspensaEm, null);
  assert.equal(lerLinhasJson(amb.logDosClis).some((l) => typeof l.texto === "string" && l.texto.includes("rascunho-suspenso-do-donosegundo")), false, "sem concatenação com o rascunho");
});

test("envios serializados: o envio direto não se intercala com a colagem longa da fila, e o item da fila só é marcado pelo Enter dele", async () => {
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const longo = "texto-longo-da-fila-" + "x".repeat(3_000);
  s.enfileirarQuandoOcioso(longo);
  await esperarAte(() => s.soltandoFila, 5_000, "a fila começar a colar");
  assert.equal(s.semRecibo[0]!.enterEscrito, false, "a colagem longa ainda está no meio");
  // O envio direto espera a vez na cadeia (não se intercala com a colagem). Quando chega a vez dele, o pedido da fila ainda está
  // sem recibo (a vigia dele segue ativa): o direto é recusado com ENVIO_PENDENTE e nada dele é escrito.
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await assert.rejects(s.digitarEEnviar("envio-direto-1"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:envio-pendente");
  const prompts = lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "prompt").map((l) => l.texto as string);
  assert.ok(prompts.indexOf(longo) >= 0, "o texto longo chegou inteiro ao CLI, sem o texto direto no meio");
  assert.ok(!prompts.includes("envio-direto-1"), "o envio direto não escreveu nada");
  const item = s.semRecibo[0]?.item ?? s.retidos[0];
  assert.equal(item?.texto, longo);
  assert.equal(s.semRecibo[0]?.parada, undefined, "o envio direto não mexeu no item da fila");
});

test("terminal trocado no meio do envio: para de escrever e retém o pedido", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const procAntigo = s.proc;
  const escritas: string[] = [];
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
    if (escritas.length === 2) (s as unknown as { proc: unknown }).proc = { write() {}, kill() {} }; // o terminal é trocado no meio da colagem
  };
  const item = { texto: "y".repeat(1_000), em: 1, id: "dddd4444", digitado: true };
  const entrada: import("./sessao/fila.js").SemRecibo = { item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false };
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const recebido = await s.digitarEEnviar(item.texto, true, entrada);
  (s as unknown as { proc: unknown }).proc = procAntigo;
  (s as unknown as { escrever: unknown }).escrever = original;
  assert.equal(recebido, false);
  assert.equal(escritas.length, 2, "depois da troca nada mais foi escrito (nem colagem, nem Enter)");
  assert.equal(entrada.enterEscrito, false);
  assert.equal(entrada.parada?.tipo, "terminal");
});

test("reinício entre aceitar o envio e escrever: nada é escrito no terminal novo e o item da fila volta para a frente da fila", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const procAntigo = s.proc;
  const escritas: string[] = [];
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
  };
  // Um envio anterior segura a cadeia; o reinício acontece enquanto o próximo espera a vez.
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => {
    soltar = r;
  });
  const item = { texto: "pedido-do-reinicio", em: 1, id: "eeee5555", digitado: true };
  const entrada: import("./sessao/fila.js").SemRecibo = { item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false };
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  (s as unknown as { proc: unknown }).proc = { write() {}, kill() {} }; // reinício: terminal novo
  soltar();
  const recebido = await envio;
  (s as unknown as { proc: unknown }).proc = procAntigo;
  (s as unknown as { escrever: unknown }).escrever = original;
  assert.equal(recebido, false);
  assert.deepEqual(escritas, [], "nada foi escrito no terminal novo");
  assert.equal(s.semRecibo.length, 0);
  assert.equal(item.digitado, undefined, "o item não foi digitado");
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["pedido-do-reinicio"], "o item voltou para a frente da fila");
});

test("o agente passa a esperar resposta enquanto o envio espera a vez: nada é colado nem enviado e o item volta para a fila", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...REDE_CURTA });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const escritas: string[] = [];
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
  };
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => {
    soltar = r;
  });
  const item = { texto: "pedido-na-permissao", em: 1, id: "ffff6666", digitado: true };
  const entrada: import("./sessao/fila.js").SemRecibo = { item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false };
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  const estadoAntes = s.estado.status;
  (s.estado as { status: string }).status = "waiting_input"; // o diálogo de permissão abriu na espera
  soltar();
  const recebido = await envio;
  (s.estado as { status: string }).status = estadoAntes;
  (s as unknown as { escrever: unknown }).escrever = original;
  assert.equal(recebido, false);
  assert.deepEqual(escritas, [], "nem colagem nem Enter");
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["pedido-na-permissao"]);
});

test("a entrega incerta (202 entregaIncerta) manda esperar e conferir antes de reenviar", () => {
  const fonte = fs.readFileSync(new URL("./servidor.ts", import.meta.url.replace("/dist/", "/src/")), "utf8");
  assert.match(fonte, /ainda pode concluir a entrega nos próximos ~2 minutos: espere, confira a conversa do agente e só reenvie se o pedido não aparecer/);
  assert.doesNotMatch(fonte, /se não aparece, reenviar\./);
});

test("sem nenhum hook além do prazo: o pedido NÃO é declarado entregue e fica retido como incerto", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  logarClaude(amb);
  process.env.FAKE_SEM_HOOKS = "1";
  process.env.FAKE_PROMPT_PRONTO = "1";
  const { s } = await nova({}, { bootTimerMs: 300, tetoBootSemSinalMs: 600, prazoSemHooksMs: 1_000 });
  await s.subir("nova");
  delete process.env.FAKE_SEM_HOOKS;
  delete process.env.FAKE_PROMPT_PRONTO;
  await esperarAte(() => s.estado.status === "idle", 4_000);
  await esperarAte(() => Date.now() - s.spawnEm > 1_200, 3_000, "o prazo vencer");
  s.enfileirarQuandoOcioso("pedido-sem-hooks-retido-1");
  await esperarAte(() => s.retidos.length === 1, 10_000, "o pedido ficar retido");
  assert.equal(promptsDe("pedido-sem-hooks-retido-1"), 1, "um Enter só");
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-sem-hooks-retido-1", true]]);
  assert.match(lerTexto(amb.logDoRunner).slice(marcaDoLog), /não mandou nenhum hook desde que abriu .* fica retido como incerto/);
});

test("pedido que entra com um pendente sem recibo (ou com a digitação suspensa) leva o aviso de atraso; pendentes e naFilaTotal incluem o que está sem recibo", async () => {
  const { s } = await sessaoComPedidoSemRecibo("primeiro-aviso-1");
  assert.equal(s.semRecibo.length, 1);
  assert.deepEqual(s.pendentesDaFila().map((i) => i.texto), ["primeiro-aviso-1"], "o digitado sem recibo aparece como pendente");
  assert.equal(s.tamanhoDaFila(), 1);
  s.enfileirarQuandoOcioso("<dgchat msg=\"m2\">segundo</dgchat>");
  const segundo = s.filaQuandoIdle.at(-1)!;
  assert.equal(segundo.esperou, true, "entrou com um pedido sem recibo pendente");
  assert.deepEqual(s.pendentesDaFila().map((i) => i.texto), ["primeiro-aviso-1", "<dgchat msg=\"m2\">segundo</dgchat>"]);
  assert.equal(s.tamanhoDaFila(), 2);
  // Digitação suspensa por rascunho também conta.
  const { s: s2 } = await nova();
  s2.digitacaoSuspensaEm = Date.now();
  s2.enfileirarQuandoOcioso("com-suspensao-1");
  assert.equal(s2.filaQuandoIdle[0]!.esperou, true);
});

test("comando de barra: continua no disco, associado à vigia, até o recibo específico; o recibo (PreCompact) o tira, o silêncio o retém", async () => {
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  process.env.FAKE_IGNORA_ENTER = "99";
  const { s } = await nova({}, { reciboVigiaPassosMs: [400, 400, 400] });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  delete process.env.FAKE_IGNORA_ENTER;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("/compact");
  await esperarAte(() => s.barraPendente !== null && !s.soltandoFila, 25_000, "o /compact ficar à espera do recibo");
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.digitado]), [["/compact", true]], "o finally não apagou o comando enquanto a vigia está armada");
  assert.deepEqual(s.pendentesDaFila().map((i) => i.texto), ["/compact"]);
  // O Enter é ignorado pelo fake (texto fica na caixa): a vigia repete e acaba retendo o comando como incerto.
  await esperarAte(() => s.retidos.length === 1, 15_000, "a vigia esgotar");
  assert.equal(s.barraPendente, null);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["/compact", true]]);
});

test("comando de barra com recibo próprio (PreCompact): sai do disco", async () => {
  logarClaude(amb);
  process.env.FAKE_NAO_CONFIRMA = "1";
  process.env.FAKE_IGNORA_ENTER = "99";
  const { s } = await nova({}, { reciboVigiaPassosMs: [2_000, 2_000] });
  await s.subir("nova");
  delete process.env.FAKE_NAO_CONFIRMA;
  delete process.env.FAKE_IGNORA_ENTER;
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enfileirarQuandoOcioso("/compact");
  await esperarAte(() => s.barraPendente !== null && !s.soltandoFila, 25_000, "o /compact ficar à espera do recibo");
  s.receberHook({ agentId: s.id, event: "PreCompact", nonce: s.nonce ?? undefined });
  await esperarAte(() => s.barraPendente === null && filaEmDisco(s).length === 0, 8_000, "o recibo limpar o disco");
  assert.equal(s.retidos.length, 0);
});

// --- Correções da revisão de segurança: caixa suja, tela atual, recibo de outro turno, vez na cadeia, vigia e fila ---

/** Sessão idle com o `escrever` trocado por um que só anota (mas conta, como o de verdade) e a cadeia de envio à mão. */
async function sessaoComEscritaAnotada() {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const escritas: string[] = [];
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    s.entradasManuais += 1;
    escritas.push(t);
  };
  const restaurar = () => ((s as unknown as { escrever: unknown }).escrever = original);
  return { s, escritas, restaurar };
}
/** Executa `acao` logo depois da n-ésima escrita (1 = a primeira) feita pelo mock de `escrever`, no tick seguinte: simula o dono ou o
 *  agente mudando as coisas exatamente depois de o texto (ou de um pedaço dele) sair, sem depender de relógio. */
function depoisDaEscrita(s: { escrever: (t: string) => void }, escritas: string[], n: number, acao: () => void): void {
  const base = s.escrever.bind(s);
  let feito = false;
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    base(t);
    if (!feito && escritas.length === n) {
      feito = true;
      setTimeout(acao, 0); // fora desta escrita: ela não pode contar a ação como se fosse do próprio envio
    }
  };
}
const novoItem = (texto: string) => {
  const item = { texto, em: 1, id: "aaaa" + texto.length, digitado: true };
  const entrada: import("./sessao/fila.js").SemRecibo = { item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false };
  return { item, entrada };
};

test("caixa suja: escrita de fora durante a pausa da colagem curta impede o Enter, suspende a digitação e devolve false (chamada direta)", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  depoisDaEscrita(s, escritas, 1, () => s.escrever("rascunho-do-dono")); // dentro da pausa antes do Enter
  const envio = s.digitarEEnviar("pedido-curto-sujo");
  assert.equal(await envio, false);
  restaurar();
  assert.deepEqual(escritas, ["pedido-curto-sujo", "rascunho-do-dono"], "nenhum Enter");
  assert.notEqual(s.digitacaoSuspensaEm, null, "sem fila para suspender, a suspensão é feita na hora");
});

test("caixa suja: o agente passar a esperar uma resposta no meio da pausa também impede o Enter (item da fila fica parado como caixa)", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { item, entrada } = novoItem("pedido-curto-permissao");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const antes = s.estado.status;
  depoisDaEscrita(s, escritas, 1, () => ((s.estado as { status: string }).status = "waiting_input"));
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  assert.equal(await envio, false);
  (s.estado as { status: string }).status = antes;
  restaurar();
  assert.deepEqual(escritas, ["pedido-curto-permissao"], "o Enter não saiu");
  assert.equal(entrada.parada?.tipo, "caixa");
});

test("caixa suja: colagem longa para no pedaço seguinte se alguém escreveu no meio, sem escrever mais nada", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const longo = "x".repeat(700);
  const { item, entrada } = novoItem(longo);
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  depoisDaEscrita(s, escritas, 1, () => s.escrever("rascunho-no-meio")); // depois do 1º pedaço, antes do 2º
  const envio = s.digitarEEnviar(longo, true, entrada);
  assert.equal(await envio, false);
  restaurar();
  assert.equal(escritas.length, 2, "um pedaço e o rascunho, nada mais");
  assert.equal(escritas[0].length, 128);
  assert.equal(entrada.parada?.tipo, "caixa");
  assert.match(entrada.parada!.motivo, /outra escrita no terminal no meio do envio/);
});

test("envio direto curto: o cliente desiste durante a espera da tela dentro de enviarComRecibo => o Enter não é apertado e a sessão fica suspensa", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  let desistiu = false;
  const leituraOriginal = s.telaAtualSincronizada.bind(s);
  // A checagem de digitar (depois da pausa) já passou: o cliente só desconecta enquanto enviarComRecibo sincroniza a tela.
  (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
    const tela = await leituraOriginal();
    if (escritas.length >= 1) desistiu = true;
    return tela;
  };
  try {
    assert.equal(await s.digitarEEnviar("curto-que-o-cliente-largou-na-tela", false, null, () => desistiu), false);
  } finally {
    (s as unknown as { telaAtualSincronizada: unknown }).telaAtualSincronizada = leituraOriginal;
    restaurar();
  }
  assert.equal(desistiu, true, "a espera da tela rodou");
  assert.ok(s.escritaDeForaEm >= s.spawnEm, "o texto que ficou só na caixa segura o reinício automático");
  assert.deepEqual(escritas, ["curto-que-o-cliente-largou-na-tela"], "só o texto, nenhum Enter");
  assert.notEqual(s.digitacaoSuspensaEm, null, "suspensa por rascunho: o texto ficou na caixa");
});

test("envio direto longo: o cliente desiste depois do primeiro pedaço => nenhum pedaço a mais, nenhum Enter, sessão suspensa por rascunho", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const longo = "d".repeat(700);
  let desistiu = false;
  depoisDaEscrita(s, escritas, 1, () => {
    desistiu = true; // o cliente HTTP desconectou depois do primeiro pedaço, durante a pausa
  });
  try {
    assert.equal(await s.digitarEEnviar(longo, false, null, () => desistiu), false);
  } finally {
    restaurar();
  }
  assert.equal(escritas.length, 1, "só o primeiro pedaço");
  assert.equal(escritas[0].length, 128);
  assert.equal(escritas.includes("\r"), false, "nenhum Enter");
  assert.notEqual(s.digitacaoSuspensaEm, null, "suspensa por rascunho: o texto parcial ficou na caixa");
});

test("envio direto longo: o cliente desiste durante a pausa depois do ÚLTIMO pedaço => o Enter não é apertado e a sessão fica suspensa", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const longo = "e".repeat(300); // 3 pedaços: 128 + 128 + 44
  let desistiu = false;
  depoisDaEscrita(s, escritas, 3, () => {
    desistiu = true;
  });
  try {
    assert.equal(await s.digitarEEnviar(longo, false, null, () => desistiu), false);
  } finally {
    restaurar();
  }
  assert.equal(escritas.length, 3, "os três pedaços, mais nada");
  assert.equal(escritas.includes("\r"), false, "nenhum Enter");
  assert.notEqual(s.digitacaoSuspensaEm, null);
});

test("envio direto curto: o cliente desiste durante a pausa depois do texto => o Enter não é apertado e a sessão fica suspensa", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  let desistiu = false;
  depoisDaEscrita(s, escritas, 1, () => {
    desistiu = true; // o cliente HTTP desconectou depois de o texto curto ser escrito, durante a pausa
  });
  try {
    assert.equal(await s.digitarEEnviar("curto-que-o-cliente-largou", false, null, () => desistiu), false);
  } finally {
    restaurar();
  }
  assert.deepEqual(escritas, ["curto-que-o-cliente-largou"], "só o texto, nenhum Enter");
  assert.notEqual(s.digitacaoSuspensaEm, null, "suspensa por rascunho: o texto ficou na caixa");
});

test("caixa suja: colagem longa com o agente esperando uma resposta no meio para, e a parada é da caixa", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const longo = "y".repeat(700);
  const { item, entrada } = novoItem(longo);
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const antes = s.estado.status;
  depoisDaEscrita(s, escritas, 1, () => ((s.estado as { status: string }).status = "waiting_input"));
  const envio = s.digitarEEnviar(longo, true, entrada);
  assert.equal(await envio, false);
  (s.estado as { status: string }).status = antes;
  restaurar();
  assert.equal(escritas.length, 1);
  assert.equal(entrada.parada?.tipo, "caixa");
  assert.match(entrada.parada!.motivo, /esperar uma resposta/);
});

test("tela atual: um rascunho escrito com movimento de cursor, sem limpar a tela, não é lido como caixa vazia e a suspensão não é levantada", async () => {
  const { talvezSoltarFila } = await import("./sessao/fila.js");
  const { caixaVaziaNaTela } = await import("./sessao/telas.js");
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  await alimentarTela(s, "\u001b[2J\u001b[H╭──────────────────────────────────────────╮\r\n│ ❯ \r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n");
  assert.equal(caixaVaziaNaTela(s.telaAtual()), true);
  await alimentarTela(s, "\u001b[2;5Hrascunho-do-dono"); // escreve dentro da caixa sem limpar nada
  assert.equal(caixaVaziaNaTela(s.telaAtual()), false, "a tela de agora tem o rascunho");
  assert.equal(caixaVaziaNaTela(s.telaInteira()), true, "o fluxo bruto enganaria (é por isso que ele não é mais usado)");
  s.spawnEm = 0;
  s.ultimaSaidaEm = Date.now() - 5_000;
  s.digitacaoSuspensaEm = Date.now();
  s.filaQuandoIdle.push({ texto: "pedido-suspenso-na-tela", em: 1, id: "bbbb0001" });
  talvezSoltarFila(s);
  assert.notEqual(s.digitacaoSuspensaEm, null, "a suspensão continua");
  assert.equal(s.semRecibo.length, 0, "nada foi digitado");
  // Caixa vazia de novo, mas o terminal acabou de escrever: ainda não se confia na leitura.
  await alimentarTela(s, "\u001b[2;5H\u001b[K");
  assert.equal(caixaVaziaNaTela(s.telaAtual()), true);
  s.ultimaSaidaEm = Date.now();
  talvezSoltarFila(s);
  assert.notEqual(s.digitacaoSuspensaEm, null, "terminal ainda não está quieto há 500 ms");
  assert.notEqual(s.reintentoDaFila, null, "a leitura é reagendada");
  s.filaQuandoIdle.length = 0;
  (await import("./sessao/fila.js")).cancelarReintentoDaFila(s);
});

test("sem hooks: com texto ainda na caixa, o pedido comum é parado como caixa (suspende) e o comando de barra NÃO vira sucesso", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  s.hooksVivos = false;
  (s as unknown as { prazoSemHooksMs: number }).prazoSemHooksMs = 0;
  s.spawnEm = 0;
  for (const [texto, barra] of [["pedido-sem-hooks-na-caixa", false], ["/clear", true]] as const) {
    s.digitacaoSuspensaEm = null;
    await alimentarTela(s, caixaCom(texto));
    const { item, entrada } = novoItem(texto);
    s.semRecibo.push(entrada);
    s.itemEmVoo = item;
    const ok = await enviarComRecibo(s, { texto, comandoDeBarra: barra, envio: entrada, proc: s.proc! });
    assert.equal(ok, false, texto);
    assert.equal(entrada.parada?.tipo, "caixa", texto);
    s.semRecibo.length = 0;
  }
  // Caixa vazia: a regra de hoje. Barra sem recibo próprio = consumido; pedido comum = sem-hooks, sem suspender.
  await alimentarTela(s, CAIXA_VAZIA);
  s.digitacaoSuspensaEm = null;
  assert.equal(await enviarComRecibo(s, { texto: "/clear", comandoDeBarra: true, envio: null, proc: s.proc! }), true);
  const { item, entrada } = novoItem("comum-caixa-vazia");
  s.semRecibo.push(entrada);
  assert.equal(await enviarComRecibo(s, { texto: item.texto, comandoDeBarra: false, envio: entrada, proc: s.proc! }), false);
  assert.equal(entrada.parada?.tipo, "sem-hooks");
  assert.equal(s.digitacaoSuspensaEm, null);
  restaurar();
  assert.ok(escritas.length > 0);
  s.semRecibo.length = 0;
});

test("recibo de outro turno: depois de uma escrita manual o recibo NÃO confirma o item, que fica retido como incerto no arquivo", async () => {
  const { confirmarRecibos } = await import("./sessao/fila.js");
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const { item, entrada } = novoItem("pedido-recibo-de-outro-turno");
  entrada.enterEscrito = true;
  entrada.aguardando = true;
  entrada.promptsAntes = s.promptsAceitos;
  entrada.entradasNoEnter = s.entradasManuais; // o contador logo depois do nosso Enter
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  s.escrever("outra-mensagem-do-dono"); // o dono escreveu pelo terminal depois do nosso Enter
  s.promptsAceitos += 1; // o hook UserPromptSubmit (da outra mensagem)
  confirmarRecibos(s);
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["pedido-recibo-de-outro-turno", true]]);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-recibo-de-outro-turno", true]], "não foi apagado do disco");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Sem escrita de fora o mesmo recibo confirma, como sempre.
  const { s: s2 } = await nova();
  await s2.subir("nova");
  await esperarAte(() => s2.estado.status === "idle", 8_000);
  const b = novoItem("pedido-recibo-do-proprio-turno");
  b.entrada.enterEscrito = true;
  b.entrada.promptsAntes = s2.promptsAceitos;
  b.entrada.entradasNoEnter = s2.entradasManuais;
  s2.semRecibo.push(b.entrada);
  s2.promptsAceitos += 1;
  confirmarRecibos(s2);
  assert.equal(s2.semRecibo.length, 0);
  assert.equal(s2.retidos.length, 0);
});

test("recibo que chega depois de uma escrita de fora: enviarComRecibo não devolve true (entrega incerta) e suspende a digitação", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  await alimentarTela(s, caixaCom("texto-do-recibo-duvidoso"));
  // A escrita de fora e o recibo só chegam depois que o Enter (\r) saiu de verdade.
  const gatilho = (async () => {
    await esperarAte(() => escritas.some((e) => e.includes("\r")), 5_000, "o Enter do envio");
    s.entradasManuais += 1; // alguém escreveu depois do nosso Enter
    s.promptsAceitos += 1; // e o recibo é da mensagem dele
  })();
  const ok = await enviarComRecibo(s, { texto: "texto-do-recibo-duvidoso", comandoDeBarra: false, envio: null, proc: s.proc! });
  await gatilho;
  restaurar();
  assert.equal(ok, false);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.ok(escritas.some((e) => e.includes("\r")), "o Enter saiu");
});

test("vez na cadeia: item da fila só é digitado com o agente idle; fora disso nada é escrito e ele volta para a frente da fila", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r));
  const { item, entrada } = novoItem("pedido-que-esperou-e-o-agente-ocupou");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  const antes = s.estado.status;
  (s.estado as { status: string }).status = "working"; // um turno começou enquanto esperava a vez
  soltar();
  assert.equal(await envio, false);
  (s.estado as { status: string }).status = antes;
  restaurar();
  assert.deepEqual(escritas, []);
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), [item.texto]);
});

test("vez na cadeia: recusa de entrada surgida enquanto esperava (login, chave) devolve o item e agenda o reintento; na chamada direta lança ErroDeMotor", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  const { talvezSoltarFila, cancelarReintentoDaFila } = await import("./sessao/fila.js");
  const recusa = { tipo: "login-expirado", mensagem: "login expirou (teste)", comoResolver: "reconectar a conta (teste)" };
  const original = s.recusaDeEntrada.bind(s);
  (s as unknown as { recusaDeEntrada: () => unknown }).recusaDeEntrada = () => recusa;
  // Pela fila: o pedido volta para a frente e o reintento fica agendado (nada de laço quente).
  s.spawnEm = 0;
  s.filaQuandoIdle.push({ texto: "pedido-na-recusa", em: 1, id: "cccc0001" });
  talvezSoltarFila(s);
  await esperarAte(() => s.reintentoDaFila !== null && !s.soltandoFila, 3_000, "o reintento");
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [["pedido-na-recusa", undefined]]);
  assert.equal(s.semRecibo.length, 0);
  cancelarReintentoDaFila(s);
  // Chamada direta: erro com o motivo.
  await assert.rejects(s.digitarEEnviar("direto-na-recusa"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:recusa-de-entrada" && /login expirou/.test(e.message));
  (s as unknown as { recusaDeEntrada: unknown }).recusaDeEntrada = original;
  restaurar();
  assert.deepEqual(escritas, [], "nada foi escrito");
  s.filaQuandoIdle.length = 0;
});

test("vigia substituída: um envio direto que instala vigia nova retém o item da fila antigo como incerto, e a fila não fica bloqueada", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { vigiarReciboAtrasado } = await import("./sessao/digitacao.js");
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  const { item, entrada } = novoItem("pedido-da-vigia-substituida");
  entrada.enterEscrito = true;
  entrada.aguardando = true;
  s.semRecibo.push(entrada);
  vigiarReciboAtrasado(s, { texto: item.texto, comandoDeBarra: false, envio: entrada, proc: s.proc! }, 4, s.entradasManuais);
  assert.equal(s.vigiaDoEnvio, entrada);
  // Um envio direto (sem item) que também esgotou os Enters instala a vigia dele.
  vigiarReciboAtrasado(s, { texto: "envio-direto", comandoDeBarra: false, envio: null, proc: s.proc! }, 4, s.entradasManuais);
  assert.equal(s.vigiaDoEnvio, null);
  assert.equal(s.semRecibo.length, 0, "o item não ficou pendente para sempre");
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["pedido-da-vigia-substituida", true]]);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [["pedido-da-vigia-substituida", true]]);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(s.barraPendente, null);
  cancelarReintentoDaFila(s);
  assert.equal(s.vigiaDoRecibo, null);
  restaurar();
});

test("fila: se o arquivo não pode ser gravado o pedido é recusado (nao-gravado) e sai da fila em memória", async () => {
  logarClaude(amb);
  const { s, pasta } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const certo = s.arquivoDaFila;
  const bloqueio = path.join(pasta, "bloqueio-enfileirar");
  fs.writeFileSync(bloqueio, "x");
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = path.join(bloqueio, "fila.json");
  assert.equal(s.enfileirarQuandoOcioso("pedido-que-nao-grava"), "nao-gravado");
  assert.equal(s.filaQuandoIdle.length, 0);
  assert.equal(s.semRecibo.length, 0);
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = certo;
});

// --- Rodada 2 da revisão ---

/** A caixa do Claude de verdade (conferida no CLI em 120x200): as duas bordas de 120 traços na coluna 0, o ❯ na coluna 0 e o rodapé
 *  de uma linha. `caixaSemCursor` deixa o cursor depois do rodapé (para anexar um diálogo embaixo); `caixaCom` o leva de volta para a
 *  linha do ❯, dentro da caixa, como o CLI real faz. */
const BORDA_REAL = "─".repeat(120);
const caixaSemCursor = (t: string) => `\u001b[2J\u001b[H${BORDA_REAL}\r\n❯ ${t}\r\n${BORDA_REAL}\r\n? for shortcuts\r\n`;
const CURSOR_NA_LINHA_DO_MARCADOR = "\u001b[3A\u001b[3G";
const caixaCom = (t: string) => caixaSemCursor(t) + CURSOR_NA_LINHA_DO_MARCADOR;
const CAIXA_VAZIA = caixaCom("");

const DIALOGO_ABERTO = " Do you want to proceed?\r\n   1. Yes\r\n   2. No\r\n Esc to cancel\r\n";

test("primeiro Enter: um diálogo que abre DEPOIS do texto e antes do Enter impede o Enter; sem diálogo o Enter sai", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, CAIXA_VAZIA);
  const anota = s.escrever;
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    anota(t);
    if (t === "pedido-com-dialogo-aberto") s.guardarEEmitir(caixaSemCursor("pedido-com-dialogo-aberto") + DIALOGO_ABERTO);
  };
  assert.equal(await s.digitarEEnviar("pedido-com-dialogo-aberto"), false);
  assert.deepEqual(escritas, ["pedido-com-dialogo-aberto"], "o Enter não saiu");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Controle: a tela sem diálogo deixa o Enter sair (o recibo chega logo depois).
  (s as unknown as { escrever: unknown }).escrever = anota;
  escritas.length = 0;
  s.digitacaoSuspensaEm = null;
  await alimentarTela(s, CAIXA_VAZIA);
  setTimeout(() => (s.promptsAceitos += 1), 250);
  assert.equal(await s.digitarEEnviar("pedido-sem-dialogo"), true);
  assert.deepEqual(escritas, ["pedido-sem-dialogo", "\r"]);
  restaurar();
});

test("rodada 4, item 1: com um diálogo na tela NADA é escrito (nem o texto): envio direto lança NAO_ENTROU, item da fila volta intacto; sem diálogo escreve", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await alimentarTela(s, caixaSemCursor("") + DIALOGO_ABERTO);
  await assert.rejects(s.digitarEEnviar("direto-com-dialogo"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, [], "nenhum byte");
  assert.equal(s.digitacaoSuspensaEm, null, "nada foi escrito, não há o que suspender");
  const { item, entrada } = novoItem("pedido-da-fila-com-dialogo");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false);
  assert.deepEqual(escritas, []);
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [[item.texto, undefined]], "voltou intacto à frente da fila");
  assert.equal(s.semRecibo.length, 0);
  assert.equal(s.retidos.length, 0);
  // Colagem longa: a tela precisa mostrar a caixa também antes do primeiro pedaço.
  const longo = "z".repeat(700);
  await assert.rejects(s.digitarEEnviar(longo), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, []);
  // Controle: com a caixa na tela escreve.
  await alimentarTela(s, CAIXA_VAZIA);
  setTimeout(() => (s.promptsAceitos += 1), 250);
  assert.equal(await s.digitarEEnviar("direto-sem-dialogo"), true);
  assert.equal(escritas[0], "direto-sem-dialogo");
  restaurar();
});

test("rodada 4, item 1: colagem longa revalida a tela antes de CADA pedaço: diálogo no meio para a colagem sem escrever mais nada", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, CAIXA_VAZIA);
  const anota = s.escrever;
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    anota(t);
    if (escritas.length === 1) s.guardarEEmitir(caixaSemCursor("z".repeat(40)) + DIALOGO_ABERTO);
  };
  assert.equal(await s.digitarEEnviar("z".repeat(700)), false);
  assert.equal(escritas.length, 1, "só o primeiro pedaço saiu");
  assert.notEqual(s.digitacaoSuspensaEm, null, "o texto parcial pode estar na caixa: suspende");
  restaurar();
});

/** O Claude Code redesenha a caixa inteira a cada pedaço: borda, `❯` + primeira linha, as demais com 2 espaços, borda, rodapé e aviso. */
const caixaDeVariasLinhas = (texto: string) => {
  const [primeira, ...resto] = texto.split("\n");
  const borda = "─".repeat(120);
  return (
    "\u001b[2J\u001b[H" + borda + "\r\n❯ " + primeira + "\r\n" + resto.map((l) => `  ${l}\r\n`).join("") + borda + "\r\n" +
    "  ⏵⏵ bypass permissions on (shift+tab to cycle)   ctrl+g to edit in Vim\r\n" +
    "  ✘ Auto-update failed: no write permission to npm prefix · Run claude doctor\r\n" +
    "\u001b[4A" // o cursor volta para a última linha do rascunho, dentro da caixa
  );
};

test("mensagem de 50 linhas: a caixa cresce além de 40 linhas, segue identificada na janela do emulador e a digitação em pedaços termina com um Enter", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, CAIXA_VAZIA);
  const linhas = Array.from({ length: 50 }, (_, i) => (i % 7 === 3 ? "" : i % 5 === 0 ? `*linha ${i + 1} do recado de teste*` : `linha ${i + 1} do recado de teste`));
  const texto = linhas.join("\n");
  assert.ok(texto.length > 256, "tem que cair no caminho da colagem em pedaços");
  const anota = s.escrever;
  let digitado = "";
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    anota(t);
    if (t === "\r") {
      setTimeout(() => (s.promptsAceitos += 1), 250);
      return;
    }
    digitado += t;
    s.guardarEEmitir(caixaDeVariasLinhas(digitado));
  };
  assert.equal(await s.digitarEEnviar(texto), true);
  assert.equal(s.digitacaoSuspensaEm, null, "a digitação não foi suspensa");
  assert.equal(escritas.filter((e) => e === "\r").length, 1, "um Enter");
  assert.equal(escritas.filter((e) => e !== "\r").join(""), texto, "o texto inteiro foi escrito");
  restaurar();
});

test("PTY e emulador do Claude sobem com linhasDoTerminal('claude') linhas e COLUNAS_DO_TERMINAL colunas", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { linhasDoTerminal, COLUNAS_DO_TERMINAL } = await import("./sessao/constantes.js");
  assert.equal(linhasDoTerminal("claude"), 200);
  assert.equal(COLUNAS_DO_TERMINAL, 120);
  assert.equal(s.emulador!.rows, linhasDoTerminal("claude"));
  assert.equal(s.emulador!.cols, COLUNAS_DO_TERMINAL);
  const proc = (s as unknown as { proc: { rows: number; cols: number } }).proc;
  assert.equal(proc.rows, linhasDoTerminal("claude"));
  assert.equal(proc.cols, COLUNAS_DO_TERMINAL);
  restaurar();
});

test("envio direto com a digitação suspensa: caixa com rascunho => ErroDeMotor caixa-com-rascunho e nada escrito; rascunho que aparece durante as leituras => continua suspensa; caixa vazia => levanta a suspensão e segue", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  s.digitacaoSuspensaEm = Date.now();
  s.ultimaSaidaEm = Date.now() - 5_000;
  await alimentarTela(s, caixaCom("rascunho-do-dono"));
  await assert.rejects(s.digitarEEnviar("direto-com-rascunho"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:caixa-com-rascunho" && /terminal do agente/.test(e.comoResolver));
  assert.deepEqual(escritas, []);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Caixa vazia, mas o terminal acabou de escrever: uma leitura só não basta. O rascunho que aparece durante as leituras mantém a suspensão.
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now();
  setTimeout(() => { s.ultimaSaidaEm = Date.now(); void alimentarTela(s, caixaCom("rascunho-que-chegou")); }, 200);
  await assert.rejects(s.digitarEEnviar("direto-terminal-barulhento"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:caixa-com-rascunho");
  assert.deepEqual(escritas, []);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Caixa vazia e quieto: segue.
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now() - 5_000;
  setTimeout(() => (s.promptsAceitos += 1), 300);
  assert.equal(await s.digitarEEnviar("direto-com-caixa-vazia"), true);
  assert.equal(s.digitacaoSuspensaEm, null);
  assert.equal(escritas[0], "direto-com-caixa-vazia");
  restaurar();
});

test("tela sincronizada: se a saída do terminal muda durante a sincronização, o primeiro Enter não é escrito; o Enter da vigia também não", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { enviarComRecibo, vigiarReciboAtrasado } = await import("./sessao/digitacao.js");
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, caixaCom("texto-que-nao-assenta"));
  const original = s.telaAtualSincronizada.bind(s);
  (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
    const t = await original();
    s.seq += 1; // chegou saída do terminal enquanto se esperava o emulador
    return t;
  };
  assert.equal(await enviarComRecibo(s, { texto: "texto-que-nao-assenta", comandoDeBarra: false, envio: null, proc: s.proc! }), false);
  assert.ok(!escritas.includes("\r"), "nenhum Enter");
  // A vigia: mesmo texto na caixa e agente idle, mas a decisão não é válida: nada escrito.
  vigiarReciboAtrasado(s, { texto: "texto-que-nao-assenta", comandoDeBarra: false, envio: null, proc: s.proc! }, 4, s.entradasManuais);
  await dormir(600);
  cancelarReintentoDaFila(s);
  assert.ok(!escritas.includes("\r"), "a vigia também não escreveu");
  (s as unknown as { telaAtualSincronizada: unknown }).telaAtualSincronizada = original;
  restaurar();
});

test("lerCaixa: rascunho de vários parágrafos, com linha em branco e um parágrafo que começa com ❯ ou ›, não é caixa vazia nem texto reconhecido", async () => {
  const { estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  for (const marca of ["❯", "›"]) {
    const tela = `╭──────────────────────────────────────────╮\r\n│ ❯ primeiro parágrafo do rascunho\r\n\r\n${marca} segundo parágrafo\r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n`;
    assert.equal(estadoDaCaixa(tela, "qualquer pedido"), "indeterminada", marca);
    assert.equal(caixaVaziaNaTela(tela), false, marca);
  }
  // Um rascunho de parágrafos sem marcador no segundo continua sendo lido inteiro.
  assert.equal(estadoDaCaixa("╭──────────────────────────────────────────╮\r\n│ ❯ um\r\n\r\ndois\r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n", "um dois"), "mesmo-texto");
});

test("Enter do dono pelo terminal segura a fila até o recibo dele (ou 15 s); a rota do terminal e o POST /input cru registram", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { talvezSoltarFila, confirmarRecibos, cancelarReintentoDaFila } = await import("./sessao/fila.js");
  s.spawnEm = 0;
  s.registrarEscritaDeFora("só letras"); // sem Enter: não segura nada
  assert.equal(s.enterManualPendente, null);
  assert.notEqual(s.digitacaoSuspensaEm, null, "texto sem Enter é um rascunho: suspende");
  s.digitacaoSuspensaEm = null; // a caixa foi esvaziada (aqui só importa o portão do Enter do dono)
  s.registrarEscritaDeFora("minha mensagem\r");
  assert.notEqual(s.enterManualPendente, null);
  s.filaQuandoIdle.push({ texto: "pedido-atras-do-enter-do-dono", em: 1, id: "dddd0001" });
  talvezSoltarFila(s);
  assert.equal(s.semRecibo.length, 0, "não foi digitado");
  assert.deepEqual(escritas, []);
  assert.notEqual(s.reintentoDaFila, null, "reagendado");
  // O recibo do Enter do dono chega: a fila volta a soltar.
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.equal(s.enterManualPendente, null);
  talvezSoltarFila(s);
  assert.equal(s.semRecibo.length, 1, "agora o pedido é digitado");
  // Vencido o prazo, também solta.
  const { s: s2, restaurar: r2 } = await sessaoComEscritaAnotada();
  s2.spawnEm = 0;
  s2.enterManualPendente = { promptsAntes: s2.promptsAceitos, em: Date.now() - 16_000 };
  s2.filaQuandoIdle.push({ texto: "pedido-depois-do-prazo", em: 1, id: "dddd0002" });
  talvezSoltarFila(s2);
  assert.equal(s2.semRecibo.length, 1);
  assert.notEqual(s2.enterManualPendente, null, "o prazo só deixa a fila soltar: o Enter do dono segue pendente até o recibo dele");
  cancelarReintentoDaFila(s);
  cancelarReintentoDaFila(s2);
  restaurar();
  r2();
});

test("fila: 'sem-fsync-da-pasta' conta como enfileirado, mas NÃO libera a digitação (a marca digitado exige 'gravado')", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  s.spawnEm = 0;
  const original = fs.fsyncSync;
  fs.fsyncSync = ((fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) throw new Error("fsync da pasta falhou de propósito");
    return original(fd);
  }) as typeof fs.fsyncSync;
  try {
    assert.equal(s.enfileirarQuandoOcioso("pedido-sem-fsync-da-pasta"), "enfileirado");
    // A marca é gravada dentro da operação serializada (assíncrona): espera o item voltar à frente da fila e o reintento ser agendado.
    await esperarAte(() => s.filaQuandoIdle.length === 1 && s.reintentoDaFila !== null && s.semRecibo.length === 0, 8_000, "o item voltar para a frente da fila");
    assert.deepEqual(escritas, [], "nada foi digitado");
    assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [["pedido-sem-fsync-da-pasta", undefined]], "continua na frente da fila, sem a marca");
    assert.notEqual(s.reintentoDaFila, null);
    assert.ok(fs.existsSync(s.arquivoDaFila), "o arquivo tem o pedido");
    assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.digitado]), [["pedido-sem-fsync-da-pasta", undefined]], "o arquivo foi regravado sem a marca digitado");
  } finally {
    fs.fsyncSync = original;
    cancelarReintentoDaFila(s);
    restaurar();
  }
});

test("vigia: recibo do /compact (PreCompact) depois de escrita de fora NÃO libera o comando: fica retido como incerto e suspende; sem escrita de fora libera", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { vigiarReciboAtrasado } = await import("./sessao/digitacao.js");
  for (const deFora of [true, false]) {
    s.digitacaoSuspensaEm = null;
    s.retidos.length = 0;
    const { item, entrada } = novoItem("/compact");
    entrada.barra = true;
    entrada.enterEscrito = true;
    entrada.aguardando = true;
    s.barraPendente = entrada;
    vigiarReciboAtrasado(s, { texto: "/compact", comandoDeBarra: true, envio: entrada, proc: s.proc! }, 4, s.entradasManuais);
    if (deFora) s.entradasManuais += 1; // o dono escreveu depois do nosso Enter
    s.compactsIniciados += 1; // PreCompact
    await esperarAte(() => s.barraPendente === null, 3_000, "a vigia olhar");
    if (deFora) {
      assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["/compact", true]]);
      assert.notEqual(s.digitacaoSuspensaEm, null);
    } else {
      assert.equal(s.retidos.length, 0);
      assert.equal(s.digitacaoSuspensaEm, null);
    }
    void item;
  }
  restaurar();
});

test("parar com um item ainda esperando a vez na cadeia: nada foi escrito, ele volta para a frente da fila (não fica retido)", async () => {
  const { s, escritas } = await sessaoComEscritaAnotada();
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r));
  const { item, entrada } = novoItem("pedido-esperando-a-vez-ao-parar");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  s.soltandoFila = true;
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  s.parar("teste da rodada 2"); // o caminho real de parar(): kill, cancelar a fila e devolverSemRecibo
  soltar();
  assert.equal(await envio, false);
  assert.deepEqual(escritas, []);
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [[item.texto, undefined]]);
  assert.equal(s.retidos.length, 0);
  assert.equal(s.semRecibo.length, 0);
  s.soltandoFila = false;
});

test("parar: item que JÁ escreveu algo continua retido como incerto", async () => {
  const { s } = await sessaoComEscritaAnotada();
  const { item, entrada } = novoItem("pedido-ja-escrito-ao-parar");
  entrada.escreveuAlgo = true;
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  s.parar("teste da rodada 2");
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [[item.texto, true]]);
  assert.equal(s.filaQuandoIdle.length, 0);
});

test("/compact repetido é deduplicado também enquanto um /compact espera o recibo tardio (barraPendente)", async () => {
  const { s } = await sessaoComEscritaAnotada();
  const { item, entrada } = novoItem("/compact");
  entrada.barra = true;
  entrada.aguardando = true;
  s.barraPendente = entrada;
  assert.equal(s.enfileirarQuandoOcioso("/compact"), "deduplicado");
  assert.equal(s.filaQuandoIdle.length, 0);
  void item;
});

test("retidos: no máximo 20; o mais antigo é descartado do arquivo com aviso (id e tamanho, nunca o texto); o mesmo no boot", async () => {
  const marcaDoLog = lerTexto(amb.logDoRunner).length;
  const { reter, recuperarDoDisco } = await import("./sessao/fila.js");
  logarClaude(amb);
  const { s } = await nova();
  for (let i = 1; i <= 22; i++) reter(s, { texto: `retido-secreto-${i}`, em: i, id: `r${String(i).padStart(7, "0")}` }, "teste");
  assert.equal(s.retidos.length, 20);
  assert.equal(s.retidos[0].id, "r0000003", "os dois mais antigos saíram");
  assert.equal(filaEmDisco(s).length, 20);
  const log = lerTexto(amb.logDoRunner).slice(marcaDoLog);
  assert.match(log, /descartei do arquivo da fila o mais antigo, o id r0000001 \(16 caracteres\)/);
  assert.match(log, /conferir na conversa do agente/);
  assert.doesNotMatch(log, /descartei[^\n]*retido-secreto/);
  // No boot: 25 incertos no arquivo.
  const { s: s2 } = await nova();
  s2.filaQuandoIdle = Array.from({ length: 25 }, (_, i) => ({ texto: `antigo-${i}`, em: i, id: `b${i}`, incerto: true }));
  recuperarDoDisco(s2);
  assert.equal(s2.retidos.length, 20);
  assert.equal(s2.retidos[0].id, "b5");
  assert.equal(filaEmDisco(s2).length, 20);
});

// --- Rodada 3 ---

test("tela ambígua (caixa e um menu de permissão com outro ❯): NADA é escrito, nem o texto nem o Enter", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  const { estadoDaCaixa, caixaIdentificada } = await import("./sessao/telas.js");
  const tela = caixaSemCursor("pedido-na-tela-ambigua") + " Allow this action?\r\n ❯ 1. Allow once\r\n ❯ 2. Deny\r\n";
  assert.equal(caixaIdentificada(tela), false);
  assert.equal(caixaIdentificada(caixaCom("pedido-normal")), true);
  void estadoDaCaixa;
  await alimentarTela(s, tela);
  await assert.rejects(s.digitarEEnviar("pedido-na-tela-ambigua"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, [], "nada foi escrito");
  restaurar();
});

test("tela sem nada reconhecível também impede qualquer escrita", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await alimentarTela(s, "\u001b[2J\u001b[Hnada que pareça uma caixa de composição\r\n");
  await assert.rejects(s.digitarEEnviar("pedido-sem-caixa"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, []);
  restaurar();
});

test("rascunho do dono sem Enter suspende a digitação: a fila não solta e o envio direto recebe ErroDeMotor enquanto a tela mostra o rascunho", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { talvezSoltarFila, cancelarReintentoDaFila } = await import("./sessao/fila.js");
  const { ErroDeMotor } = await import("./provedores/motor.js");
  s.spawnEm = 0;
  s.ultimaSaidaEm = Date.now() - 5_000;
  s.registrarEscritaDeFora("abc");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  await alimentarTela(s, caixaCom("abc"));
  s.filaQuandoIdle.push({ texto: "pedido-atras-do-rascunho", em: 1, id: "eeee0001" });
  talvezSoltarFila(s);
  assert.equal(s.semRecibo.length, 0, "a fila não digitou");
  assert.deepEqual(escritas, []);
  await assert.rejects(s.digitarEEnviar("direto-atras-do-rascunho"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:caixa-com-rascunho");
  // Texto vazio e Enter não são rascunho.
  const antes = s.digitacaoSuspensaEm;
  s.registrarEscritaDeFora("");
  assert.equal(s.digitacaoSuspensaEm, antes);
  cancelarReintentoDaFila(s);
  s.filaQuandoIdle.length = 0;
  restaurar();
});

test("lerCaixa: só é borda a linha de moldura com 40 ou mais caracteres; '─ item' e linhas curtas são conteúdo do rascunho", async () => {
  const { estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const L = "─".repeat(42);
  const tela = `╭${L}╮\r\n│ ❯ \r\n─ item da lista\r\n╰${L}╯\r\n? for shortcuts\r\n`;
  assert.equal(caixaVaziaNaTela(tela), false);
  assert.notEqual(estadoDaCaixa(tela, "qualquer"), "vazia");
  const curta = `╭${L}╮\r\n│ ❯ \r\n── lista\r\n╰${L}╯\r\n? for shortcuts\r\n`;
  assert.equal(caixaVaziaNaTela(curta), false, "uma linha curta que começa com traços é conteúdo");
  assert.equal(caixaVaziaNaTela(caixaCom("")), true, "a borda inteira continua sendo borda");
});

test("Enter do dono pendente depois dos 15 s: o recibo que chega com o Enter de um item da fila já escrito retém o item como incerto (não apaga)", async () => {
  const { confirmarRecibos } = await import("./sessao/fila.js");
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.enterManualPendente = { promptsAntes: s.promptsAceitos, em: Date.now() - 20_000 }; // prazo vencido, recibo ainda não chegou
  const { item, entrada } = novoItem("pedido-depois-do-prazo-do-dono");
  entrada.enterEscrito = true;
  entrada.promptsAntes = s.promptsAceitos;
  entrada.entradasNoEnter = s.entradasManuais;
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  s.promptsAceitos += 1; // o recibo: pode ser do Enter do dono
  confirmarRecibos(s);
  assert.equal(s.enterManualPendente, null, "esse recibo consumiu o Enter do dono");
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [[item.texto, true]]);
  assert.deepEqual(filaEmDisco(s).map((i) => [i.texto, i.incerto]), [[item.texto, true]], "não foi apagado do disco");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  // Sem item com Enter escrito, o recibo só limpa o Enter do dono.
  s.enterManualPendente = { promptsAntes: s.promptsAceitos, em: Date.now() - 20_000 };
  s.promptsAceitos += 1;
  confirmarRecibos(s);
  assert.equal(s.enterManualPendente, null);
  assert.equal(s.retidos.length, 1);
});

// --- Rodada 7 da revisão ---

test("rodada 7, item 4: o Enter do dono já pendente vale para o envio inteiro; o recibo que chega só na segunda espera NÃO confirma (entrega incerta)", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  try {
    const { enviarComRecibo } = await import("./sessao/digitacao.js");
    s.enterManualPendente = { promptsAntes: s.promptsAceitos, em: Date.now() }; // o dono deu Enter e o hook dele ainda não veio
    const texto = "pedido-com-enter-do-dono-pendente";
    // O hook (do dono, no fim das contas) chega só depois da 1ª espera, quando a 2ª tentativa já não escreve Enter.
    setTimeout(() => s.receberHook({ agentId: s.id, event: "UserPromptSubmit", nonce: s.nonce ?? undefined }), s.motor.reciboMs + 300);
    const confirmado = await enviarComRecibo(s, { texto, comandoDeBarra: false, envio: null, proc: s.proc! });
    assert.equal(confirmado, false, "recibo sem correlação: não confirma");
    assert.equal(escritas.filter((e) => e === "\r").length, 1, "um só Enter do runner");
    assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação fica suspensa: a entrega é incerta");
  } finally { restaurar(); }
});

test("rodada 7, item 5: comando de barra com leitura de tela inválida (redesenho durante a leitura) NÃO é dado como consumido", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  try {
    const { enviarComRecibo } = await import("./sessao/digitacao.js");
    await alimentarTela(s, "\u001b[2J\u001b[H╭──────────────────────────────────────────╮\r\n│ ❯ \r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n");
    // Toda leitura sincronizada termina com o terminal tendo redesenhado (seq mudou): `valida` fica falso, mesmo com a caixa vazia.
    const original = s.telaAtualSincronizada.bind(s);
    (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
      const t = await original();
      s.seq += 1;
      return t;
    };
    const { item, entrada } = novoItem("/clear");
    s.semRecibo.push(entrada);
    s.itemEmVoo = item;
    const consumido = await enviarComRecibo(s, { texto: "/clear", comandoDeBarra: true, envio: entrada, proc: s.proc! });
    assert.equal(consumido, false, "leitura inválida não conclui sucesso");
    await new Promise((r) => setTimeout(r, 1_500)); // a vigia (passos curtos) também lê com leitura inválida
    assert.ok(s.semRecibo.includes(entrada) || s.retidos.some((i) => i.texto === "/clear"), "o item continua guardado (pendente ou retido), não foi descartado");
    assert.ok(filaEmDisco(s).some((i) => i.texto === "/clear") || s.semRecibo.includes(entrada), "e não foi apagado");
  } finally { restaurar(); }
});

// --- Rodada 4 da revisão ---

test("rodada 4, item 2: menu com UMA opção marcada (pergunta acima, recusa abaixo, sem moldura) NÃO é caixa de composição, no Claude e no Codex", async () => {
  const { caixaIdentificada, estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  for (const m of ["❯", "›"]) {
    const menu = `Escolha como seguir\r\n ${m} Yes\r\n   No\r\n`;
    assert.equal(caixaIdentificada(menu), false, m);
    assert.equal(estadoDaCaixa(menu, "qualquer pedido"), "indeterminada", m);
    assert.equal(caixaVaziaNaTela(menu), false, m);
    // Marcador com moldura em cima mas sem a de baixo: a estrutura não se confirma.
    assert.equal(caixaIdentificada(`╭${"─".repeat(42)}╮\r\n│ ${m} \r\n`), false, "só a borda de cima");
    // Marcador com borda de baixo mas sem a de cima.
    assert.equal(caixaIdentificada(`│ ${m} \r\n╰${"─".repeat(42)}╯\r\n? for shortcuts\r\n`), false, "só a borda de baixo");
  }
  // As caixas de verdade continuam sendo caixas: Claude (com moldura) e Codex (rodapé do TUI no fim).
  assert.equal(caixaIdentificada(CAIXA_VAZIA), true);
  assert.equal(caixaIdentificada("› \r\n? for shortcuts\r\n"), true, "Codex");
  assert.equal(caixaVaziaNaTela("› \r\n? for shortcuts\r\n"), true, "Codex vazia");
});

test("rodada 4, item 3: item da fila que esperava a vez e vê a digitação suspensa por rascunho do dono NÃO escreve e volta intacto à frente da fila", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r));
  const { item, entrada } = novoItem("pedido-na-cadeia-com-rascunho");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  s.soltandoFila = true;
  const envio = s.digitarEEnviar(item.texto, true, entrada);
  // O dono começa a escrever enquanto o item espera a vez, e a sessão continua idle.
  s.registrarEscritaDeFora("rascunho-do-dono");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  await alimentarTela(s, caixaCom("rascunho-do-dono"));
  s.ultimaSaidaEm = Date.now() - 5_000;
  soltar();
  assert.equal(await envio, false);
  assert.deepEqual(escritas, [], "nada foi escrito por cima do rascunho");
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [[item.texto, undefined]]);
  assert.equal(s.semRecibo.length, 0);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  s.soltandoFila = false;
  restaurar();
});

test("rodada 4, item 4: com a vigia de recibo de um ENVIO DIRETO ativa a fila não solta; o recibo atrasado dele não confirma o pedido seguinte", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { vigiarReciboAtrasado } = await import("./sessao/digitacao.js");
  const { talvezSoltarFila, cancelarReintentoDaFila } = await import("./sessao/fila.js");
  s.spawnEm = 0;
  await alimentarTela(s, CAIXA_VAZIA);
  vigiarReciboAtrasado(s, { texto: "envio-direto-em-vigilancia", comandoDeBarra: false, envio: null, proc: s.proc! }, 4, s.entradasManuais);
  assert.notEqual(s.vigiaDoRecibo, null);
  s.filaQuandoIdle.push({ texto: "pedido-da-fila-seguinte", em: 1, id: "ffff0004" });
  talvezSoltarFila(s);
  assert.equal(s.semRecibo.length, 0, "a fila não digitou");
  assert.equal(s.filaQuandoIdle.length, 1);
  assert.deepEqual(escritas, []);
  // O recibo atrasado do envio direto chega: ele não pode dar baixa em nada da fila.
  s.promptsAceitos += 1;
  await esperarAte(() => (escritas as string[]).includes("pedido-da-fila-seguinte"), 4_000, "a fila soltar o pedido DEPOIS de a vigia acabar");
  assert.equal(s.retidos.length, 0);
  assert.equal(s.semRecibo.length, 1, "o pedido da fila está pendente, esperando o recibo DELE");
  assert.equal(s.semRecibo[0].promptsAntes >= 1, true, "o recibo do envio direto já tinha passado quando ele foi digitado");
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 4, item 6: primeira linha da caixa vazia e segunda com cara de rodapé ('Plan mode on') seguida de parágrafos: caixa OCUPADA; limite duvidoso mantém a suspensão", async () => {
  const { caixaIdentificada, estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const borda = (a: string, b: string) => `${a}${"─".repeat(42)}${b}`;
  const comBorda = `${borda("╭", "╮")}\r\n│ ❯ \r\n│ Plan mode on\r\n│ primeiro parágrafo do rascunho\r\n│\r\n│ segundo parágrafo\r\n${borda("╰", "╯")}\r\n? for shortcuts\r\n`;
  assert.equal(caixaIdentificada(comBorda), true, "é uma caixa");
  assert.equal(caixaVaziaNaTela(comBorda), false, "mas não está vazia");
  assert.equal(estadoDaCaixa(comBorda, "qualquer pedido"), "indeterminada");
  // O rodapé de verdade, depois da borda de baixo, continua não sendo conteúdo: a caixa vazia segue vazia.
  assert.equal(caixaVaziaNaTela(`${borda("╭", "╮")}\r\n│ ❯ \r\n${borda("╰", "╯")}\r\n  Plan mode on (shift+tab to cycle)\r\n`), true);
  // Sem moldura (Codex): o rodapé é só o trecho final da tela; uma linha assim no meio do rascunho, com texto depois, é conteúdo.
  const semBorda = "› \r\nPlan mode on\r\nprimeiro parágrafo\r\n\r\nsegundo parágrafo\r\n? for shortcuts\r\n";
  assert.equal(caixaVaziaNaTela(semBorda), false);
  assert.equal(estadoDaCaixa(semBorda, "qualquer pedido"), "indeterminada");
  // Limite duvidoso (borda de cima sem a de baixo): indeterminado, nunca vazio.
  const duvidosa = `${borda("╭", "╮")}\r\n│ ❯ \r\n│ Plan mode on\r\n│ parágrafo\r\n`;
  assert.equal(estadoDaCaixa(duvidosa, "x"), "indeterminada");
  assert.equal(caixaVaziaNaTela(duvidosa), false);
  // No fluxo da fila: a suspensão por rascunho NÃO cai e nada é digitado.
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { talvezSoltarFila, cancelarReintentoDaFila } = await import("./sessao/fila.js");
  s.spawnEm = 0;
  s.digitacaoSuspensaEm = Date.now();
  s.ultimaSaidaEm = Date.now() - 5_000;
  await alimentarTela(s, comBorda);
  s.filaQuandoIdle.push({ texto: "pedido-que-nao-pode-sair", em: 1, id: "ffff0006" });
  talvezSoltarFila(s);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.deepEqual(escritas, []);
  assert.equal(s.semRecibo.length, 0);
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 4, item 7: envio direto que não escreveu nada (agente em waiting_input antes da 1ª escrita) lança NAO_ENTROU; nada de entregaIncerta", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  const antes = s.estado.status;
  (s.estado as { status: string }).status = "waiting_input";
  await assert.rejects(s.digitarEEnviar("direto-com-agente-esperando"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  (s.estado as { status: string }).status = antes;
  assert.deepEqual(escritas, []);
  restaurar();
});

test("rodada 4, item 8: envio direto cuja chamada foi desistida enquanto esperava a vez na cadeia é cancelado sem escrever nada", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r));
  let desistiu = false;
  const envio = s.digitarEEnviar("direto-que-o-cliente-largou", false, null, () => desistiu);
  desistiu = true;
  soltar();
  await assert.rejects(envio, (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, []);
  // Controle: sem desistir, escreve.
  await alimentarTela(s, CAIXA_VAZIA);
  setTimeout(() => (s.promptsAceitos += 1), 250);
  assert.equal(await s.digitarEEnviar("direto-que-segue", false, null, () => false), true);
  assert.equal(escritas[0], "direto-que-segue");
  restaurar();
});

// --- Rodada 5 da revisão ---

const CAIXA_CODEX_PLACEHOLDER = "\u001b[2J\u001b[H› \u001b[2mAsk Codex to do anything\u001b[0m\r\n? for shortcuts\r\n";

test("rodada 5, item 1: dois envios diretos seguidos, o primeiro sem recibo e com o texto na caixa: o segundo é recusado (ENVIO_PENDENTE) e NADA é escrito", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, CAIXA_VAZIA);
  const escreve = s.escrever;
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escreve(t);
    if (t === "primeiro-sem-recibo") s.guardarEEmitir(caixaCom("primeiro-sem-recibo")); // o texto fica na caixa
  };
  assert.equal(await s.digitarEEnviar("primeiro-sem-recibo"), false, "sem recibo: entrega incerta, a vigia segue em segundo plano");
  assert.notEqual(s.vigiaDoRecibo, null, "a vigia está ativa");
  const antes = escritas.length;
  await assert.rejects(
    s.digitarEEnviar("segundo-direto"),
    (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:envio-pendente" && /esperar/.test(e.comoResolver),
  );
  assert.equal(escritas.length, antes, "nenhum byte do segundo");
  assert.ok(!escritas.includes("segundo-direto"));
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 5, item 1: item da fila com uma vigia de OUTRO envio ativa, ou com texto na caixa, volta intacto à frente e nada é escrito", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, CAIXA_VAZIA);
  s.vigiaDoRecibo = setTimeout(() => {}, 60_000);
  s.vigiaDoRecibo.unref();
  const { item, entrada } = novoItem("pedido-da-fila-com-vigia");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false);
  assert.deepEqual(escritas, []);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), [item.texto], "voltou à frente da fila");
  clearTimeout(s.vigiaDoRecibo);
  s.vigiaDoRecibo = null;
  // Sem vigia, mas a caixa tem texto: também não escreve (antes só se exigia caixa identificada).
  await alimentarTela(s, caixaCom("texto-que-sobrou"));
  const dois = novoItem("pedido-com-caixa-suja");
  s.filaQuandoIdle.length = 0;
  s.semRecibo.push(dois.entrada);
  s.itemEmVoo = dois.item;
  assert.equal(await s.digitarEEnviar(dois.item.texto, true, dois.entrada), false);
  assert.deepEqual(escritas, []);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), [dois.item.texto]);
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 5, item 2: a vigia de um envio DIRETO que esgota as tentativas suspende a digitação do terminal; o item da fila não é digitado por cima do texto", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { cancelarReintentoDaFila, talvezSoltarFila } = await import("./sessao/fila.js");
  await alimentarTela(s, CAIXA_VAZIA);
  const escreve = s.escrever;
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escreve(t);
    if (t === "direto-que-fica-na-caixa") s.guardarEEmitir(caixaCom("direto-que-fica-na-caixa"));
  };
  assert.equal(await s.digitarEEnviar("direto-que-fica-na-caixa"), false);
  s.filaQuandoIdle.push({ texto: "pedido-da-fila-depois", em: Date.now(), id: "fila-depois" });
  await esperarAte(() => s.vigiaDoRecibo === null, 5_000, "a vigia acabar as tentativas");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a suspensão é do terminal, mesmo sem item de fila para reter");
  s.ultimaSaidaEm = Date.now() - 5_000;
  talvezSoltarFila(s);
  await dormir(700);
  assert.ok(!escritas.includes("pedido-da-fila-depois"), "o item da fila não foi digitado por cima");
  assert.equal(s.filaQuandoIdle.length, 1, "continua guardado na fila");
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 5, item 3: tecla do dono e logo um item da fila, sem nenhum redesenho do terminal: nada é enviado; depois do redesenho com a caixa vazia, sai", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { cancelarReintentoDaFila, telaServeDeProva } = await import("./sessao/fila.js");
  await alimentarTela(s, CAIXA_VAZIA); // a imagem velha: a caixa ainda aparece vazia
  s.ultimaSaidaEm = Date.now() - 5_000; // o terminal estava quieto havia muito tempo
  s.registrarEscritaDeFora("x"); // a tecla do dono, que o terminal ainda não desenhou
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(telaServeDeProva(s), false, "a tela é de antes da tecla");
  s.filaQuandoIdle.push({ texto: "item-logo-depois-da-tecla", em: Date.now(), id: "logo-depois" });
  const { talvezSoltarFila } = await import("./sessao/fila.js");
  talvezSoltarFila(s);
  await dormir(500);
  assert.deepEqual(escritas, [], "nada foi enviado");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a suspensão não caiu");
  // O terminal desenhou a tecla na caixa: continua suspenso. Depois o dono apaga e o redesenho mostra a caixa vazia: libera.
  await alimentarTela(s, caixaCom("x"));
  s.ultimaSaidaEm = Date.now() - 5_000;
  talvezSoltarFila(s);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now() - 5_000;
  assert.equal(telaServeDeProva(s), true);
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 5, item 4: ehEnterDoDono só reconhece \\r ou \\n puros, ou um \\r final FORA de colagem; colagem multilinha mantém a suspensão e a fila não envia", async () => {
  const { ehEnterDoDono } = await import("./sessao/telas.js");
  assert.equal(ehEnterDoDono("\r"), true);
  assert.equal(ehEnterDoDono("\n"), true);
  assert.equal(ehEnterDoDono("abc\r"), true);
  assert.equal(ehEnterDoDono("\u001b[200~a\nb\nc\u001b[201~\r"), true, "a colagem seguida do Enter");
  assert.equal(ehEnterDoDono("\u001b[200~a\rb\r\u001b[201~"), false, "o \\r final está DENTRO da colagem");
  assert.equal(ehEnterDoDono("\u001b[200~a\nb\nc\u001b[201~"), false);
  assert.equal(ehEnterDoDono("\u001b[200~a\nb"), false, "colagem ainda sem o fim");
  assert.equal(ehEnterDoDono("linha1\nlinha2\nlinha3"), false, "várias quebras sem \\r final");
  assert.equal(ehEnterDoDono("x"), false);
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { cancelarReintentoDaFila, talvezSoltarFila } = await import("./sessao/fila.js");
  s.registrarEscritaDeFora("\u001b[200~primeira\nsegunda\nterceira\u001b[201~");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a colagem é um rascunho, não um Enter");
  assert.equal(s.enterManualPendente, null);
  await alimentarTela(s, caixaCom("primeira"));
  s.ultimaSaidaEm = Date.now() - 5_000;
  s.filaQuandoIdle.push({ texto: "item-depois-da-colagem", em: Date.now() - 20_000, id: "depois-colagem" });
  talvezSoltarFila(s);
  await dormir(400);
  assert.deepEqual(escritas, []);
  cancelarReintentoDaFila(s);
  s.digitacaoSuspensaEm = null;
  restaurar();
});

test("rodada 5, item 5: o rodapé só conta com casamento estrito da linha inteira; 'Plan mode on hold until Monday' é rascunho, não rodapé", async () => {
  const { caixaVaziaNaTela, caixaIdentificada, estadoDaCaixa } = await import("./sessao/telas.js");
  // O caso do Codex: caixa sem moldura, 1ª linha vazia, última linha do rascunho parecida com um rodapé, rodapé real abaixo.
  const rascunho = "› \r\nPlan mode on hold until Monday\r\n? for shortcuts\r\n";
  assert.equal(caixaVaziaNaTela(rascunho), false);
  assert.notEqual(estadoDaCaixa(rascunho, "outro"), "vazia");
  // O mesmo com a última linha do rascunho exatamente igual a um rodapé: indeterminado (duas linhas com cara de rodapé).
  const igual = "› \r\nprimeira linha\r\n⏵⏵ bypass permissions on (shift+tab to cycle)\r\n? for shortcuts\r\n";
  assert.equal(caixaVaziaNaTela(igual), false);
  assert.equal(estadoDaCaixa(igual, "x"), "indeterminada");
  // Os rodapés reais dos dois motores continuam reconhecidos.
  for (const rodape of [
    "? for shortcuts",
    "  ? for shortcuts                                100% context left",
    "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
    "  ⏵⏵ auto mode on (shift+tab to cycle)",
    "  ⏵⏵ accept edits on (shift+tab to cycle)",
    "  ⏸ plan mode on (shift+tab to cycle)",
  ]) {
    assert.equal(caixaVaziaNaTela(`› \r\n${rodape}\r\n`), true, rodape);
    assert.equal(caixaIdentificada(`› \r\n${rodape}\r\n`), true, rodape);
  }
});

test("rodada 5, item 7: o texto de ajuda esmaecido do Codex ('Ask Codex to do anything') é caixa VAZIA; o dono digitando as mesmas palavras, sem esmaecer, NÃO é", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { caixaVaziaNaTela, caixaIdentificada } = await import("./sessao/telas.js");
  await alimentarTela(s, CAIXA_CODEX_PLACEHOLDER);
  assert.equal(caixaIdentificada(s.telaAtual()), true);
  assert.equal(caixaVaziaNaTela(s.telaAtual()), true, "placeholder em dim");
  await alimentarTela(s, "\u001b[2J\u001b[H› \u001b[90mAsk Codex to do anything\u001b[0m\r\n? for shortcuts\r\n");
  assert.equal(caixaVaziaNaTela(s.telaAtual()), true, "placeholder em cinza (bright black)");
  await alimentarTela(s, "\u001b[2J\u001b[H› Ask Codex to do anything\r\n? for shortcuts\r\n");
  assert.equal(caixaVaziaNaTela(s.telaAtual()), false, "as mesmas palavras digitadas pelo dono, sem dim");
  await alimentarTela(s, "\u001b[2J\u001b[H› \u001b[2mAsk\u001b[0m rascunho-do-dono\r\n? for shortcuts\r\n");
  assert.equal(caixaVaziaNaTela(s.telaAtual()), false, "texto normal depois do esmaecido");
  restaurar();
});

test("ajuda esmaecida numa caixa com moldura dos dois lados: a borda direita fica na mesma coluna e a caixa é vazia (inclusive com caractere largo)", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { caixaVaziaNaTela } = await import("./sessao/telas.js");
  const borda = (a: string, b: string) => a + "─".repeat(58) + b;
  for (const ajuda of ["Ask Codex to do anything", "界界 ajuda 界"]) {
    const miolo = `│ › \u001b[2m${ajuda}\u001b[0m`;
    const preenchimento = " ".repeat(60 - 1 - (miolo.replace(/\u001b\[\d+m/g, "").length + [...ajuda].filter((c) => c === "界").length));
    const tela = `\u001b[2J\u001b[H${borda("╭", "╮")}\r\n${miolo}${preenchimento}│\r\n${borda("╰", "╯")}\r\n? for shortcuts\r\n`;
    await alimentarTela(s, tela);
    const linhas = s.telaAtual().split("\n");
    assert.equal(linhas[0].length, 60, "a borda de cima tem 60 colunas");
    assert.equal([...linhas[1]].length, 60, `a linha da caixa continua com 60 colunas (${ajuda})`);
    assert.equal(linhas[1].endsWith("│"), true, "a borda direita continua no fim");
    assert.equal(caixaVaziaNaTela(s.telaAtual()), true, `caixa vazia com ajuda esmaecida (${ajuda})`);
  }
  restaurar();
});

test("caixa antiga: distância física da borda de baixo até a última linha ocupada decide a identificação", async () => {
  const { caixaIdentificada, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const base = `╭${"─".repeat(42)}╮\r\n│ ❯ \r\n╰${"─".repeat(42)}╯\r\n`;
  const saida = "\r\n".repeat(65) + "Trabalho concluído.\r\n";
  assert.equal(caixaIdentificada(base + saida), false);
  assert.equal(caixaVaziaNaTela(base + saida), false);
  // Rodapé na linha 6 depois da borda (5 linhas em branco no meio) => identificada; na 7ª => não.
  const aSeis = base + "\r\n".repeat(5) + "? for shortcuts\r\n";
  const aSete = base + "\r\n".repeat(6) + "? for shortcuts\r\n";
  assert.equal(caixaIdentificada(aSeis), true);
  assert.equal(caixaIdentificada(aSete), false);
  // Linhas em branco no fim da janela não contam.
  assert.equal(caixaIdentificada(base + "? for shortcuts\r\n" + "\r\n".repeat(100)), true);
});

test("rodada 5, item 8: tela irreconhecível com o agente idle não vira laço de regravação: poucas tentativas e poucas gravações do arquivo da fila", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS, reintentoTelaBloqueadaMs: 600 });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, "\u001b[2J\u001b[Hnada que pareça uma caixa de composição aqui\r\n");
  let tentativas = 0;
  const original = s.digitarEEnviar.bind(s);
  (s as unknown as { digitarEEnviar: typeof original }).digitarEEnviar = (...a: Parameters<typeof original>) => {
    tentativas += 1;
    return original(...a);
  };
  let mtimes = 0;
  let ultimo = 0;
  const olhar = setInterval(() => {
    try {
      const m = fs.statSync(s.arquivoDaFila).mtimeMs;
      if (m !== ultimo) {
        ultimo = m;
        mtimes += 1;
      }
    } catch {}
  }, 5);
  s.enfileirarQuandoOcioso("pedido-com-tela-irreconhecivel");
  // A fila só solta depois da janela de prontidão do spawn; a contagem vale a partir da primeira tentativa.
  await esperarAte(() => tentativas >= 1, 12_000, "a primeira tentativa da fila");
  const tentativasIniciais = tentativas;
  mtimes = 0;
  await dormir(2_000);
  tentativas -= tentativasIniciais - 1;
  clearInterval(olhar);
  cancelarReintentoDaFila(s);
  assert.ok(tentativas >= 1 && tentativas <= 5, `tentativas: ${tentativas}`);
  assert.ok(mtimes <= 12, `gravações do arquivo da fila: ${mtimes}`);
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["pedido-com-tela-irreconhecivel"]);
});

test("tela irreconhecível com o agente idle: a fila inalterada não é regravada a cada tentativa; um pedido novo volta a gravar", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS, reintentoTelaBloqueadaMs: 300 });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, "\u001b[2J\u001b[Hnada que pareça uma caixa de composição aqui\r\n");
  let tentativas = 0;
  const original = s.digitarEEnviar.bind(s);
  (s as unknown as { digitarEEnviar: typeof original }).digitarEEnviar = (...a: Parameters<typeof original>) => {
    tentativas += 1;
    return original(...a);
  };
  // Cada gravação termina num rename para o arquivo da fila: é o que se conta.
  let gravacoes = 0;
  const renameOriginal = fs.renameSync;
  fs.renameSync = ((de: fs.PathLike, para: fs.PathLike) => {
    if (String(para) === s.arquivoDaFila) gravacoes += 1;
    return renameOriginal(de, para);
  }) as typeof fs.renameSync;
  try {
    s.enfileirarQuandoOcioso("pedido-com-tela-irreconhecivel-2");
    await esperarAte(() => tentativas >= 1, 12_000, "a primeira tentativa da fila");
    await dormir(200);
    gravacoes = 0;
    const antes = tentativas;
    await dormir(1_500);
    assert.ok(tentativas - antes >= 2, `a fila tentou de novo (${tentativas - antes} tentativas)`);
    assert.equal(gravacoes, 0, "nada mudou: o arquivo da fila não foi regravado");
    s.enfileirarQuandoOcioso("segundo-pedido-novo");
    assert.ok(gravacoes >= 1, "um pedido novo grava de novo");
  } finally {
    fs.renameSync = renameOriginal;
    cancelarReintentoDaFila(s);
  }
  assert.ok(filaEmDisco(s).some((i) => i.texto === "segundo-pedido-novo"), "o pedido novo está no arquivo");
});

test("rodada 5, item 9: o recado de login só é limpo depois de enfileirado; com a fila sem poder gravar ele fica e a entrega é tentada de novo", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS, reintentoTelaBloqueadaMs: 300 });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const { entregarRecadoDeLogin } = await import("./sessao/login.js");
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  const certo = s.arquivoDaFila;
  const bloqueio = path.join(amb.raiz, "arquivo-no-lugar-da-pasta-do-recado");
  fs.writeFileSync(bloqueio, "x");
  s.recadoDeLogin = { expirouEm: Date.now() - 60_000, voltouEm: Date.now() };
  // O agente fica ocupado para o recado não ser digitado assim que gravar.
  const antes = s.estado.status;
  (s.estado as { status: string }).status = "working";
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = path.join(bloqueio, "fila.json");
  entregarRecadoDeLogin(s);
  assert.notEqual(s.recadoDeLogin, null, "o recado continua guardado");
  assert.equal(s.filaQuandoIdle.length, 0);
  (s as unknown as { arquivoDaFila: string }).arquivoDaFila = certo;
  await esperarAte(() => s.recadoDeLogin === null, 3_000, "a nova tentativa entregar o recado");
  assert.equal(s.filaQuandoIdle.length, 1);
  assert.match(s.filaQuandoIdle[0].texto, /login-reconectado/);
  (s.estado as { status: string }).status = antes;
  cancelarReintentoDaFila(s);
});

test("telas reais (sonda com os CLIs): Codex vazio, Codex com rascunho, diálogo de atualização do Codex e Claude real", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const vazia =
    "  /review - review any changes and find issues\n\n› \n\n  GPT-6.2-Astra high · /tmp/sonda-claude\n  ← for agents · ? for shortcuts                                      ⚠ 1 warning · f2 to view\n";
  assert.equal(caixaIdentificada(vazia), true);
  assert.equal(caixaVaziaNaTela(vazia), true);
  const rascunho = "› ola mundolinha um\n  Plan mode on\n  linha tres\n  GPT-6.2-Astra high · /tmp/sonda-claude\n\n";
  assert.equal(caixaIdentificada(rascunho), true);
  assert.equal(caixaVaziaNaTela(rascunho), false);
  assert.equal(estadoDaCaixa(rascunho, "outro texto"), "indeterminada");
  // Codex real com rascunho: os atalhos somem e fica só o aviso da direita na última linha.
  const rascunhoComAviso = "› ola mundo\n  GPT-6.2-Astra high · /tmp/sonda-claude\n                                                  ⚠ 2 warnings · f2 to view\n";
  assert.equal(caixaIdentificada(rascunhoComAviso), true);
  assert.equal(estadoDaCaixa(rascunhoComAviso, "ola mundo"), "mesmo-texto");
  // A última linha do rascunho também parece uma linha de status: nada desempata, tela duvidosa.
  const parecidaComStatus = "› rascunho\n  anotei isto · /tmp/pasta\n  GPT-6.2-Astra high · /tmp/sonda-claude\n\n";
  assert.equal(caixaIdentificada(parecidaComStatus), false);
  assert.equal(caixaVaziaNaTela(parecidaComStatus), false);
  const atualizacao =
    "  Update available · 0.169.0 → 0.172.0\n  Release notes: https://github.com/openai/codex/releases/latest\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version\n  enter continue · esc skip\n";
  assert.equal(caixaIdentificada(atualizacao), false);
  assert.equal(caixaVaziaNaTela(atualizacao), false);
  const borda = "─".repeat(120);
  const claude = `${borda}\n❯  \n${borda}\n  ⚠ Transcript saving is off ...\n  ⏵⏵ auto mode on (shift+tab to cycle)        ◐ medium · /effort\n`;
  assert.equal(caixaIdentificada(claude), true);
  assert.equal(caixaVaziaNaTela(claude), true);
  // Rodada 6, item 0: o Codex 0.169 depois do primeiro turno. A linha de status ganha o título da sessão depois da pasta, e o
  // histórico (pedido anterior, resposta, "Worked for") fica acima da caixa.
  const rodape = "  ← for agents · ? for shortcuts                                         ⚠ 2 warnings · f2 to view";
  const depoisDoTurno = ["", "", "›", "", "  GPT-6.2-Astra high · /tmp/sonda-claude · Responder apenas ok", rodape].join("\n");
  assert.equal(caixaIdentificada(depoisDoTurno), true, "só o fim da tela, com título na linha de status");
  assert.equal(caixaVaziaNaTela(depoisDoTurno), true);
  const comHistorico = ["› responda apenas: ok", "", "• ok", "  Worked for 2s • 13:32", "", "›", "", "  GPT-6.2-Astra high · /tmp/sonda-claude · Responda ok", rodape].join("\n");
  assert.equal(caixaIdentificada(comHistorico), true, "com o pedido anterior no histórico acima da caixa");
  assert.equal(caixaVaziaNaTela(comHistorico), true);
  const comHistoricoSemQuebra = ["› responda apenas: ok", "• ok", "›", "  GPT-6.2-Astra high · /tmp/sonda-claude · Responda ok", rodape].join("\n");
  assert.equal(caixaVaziaNaTela(comHistoricoSemQuebra), true, "a resposta ('• ') encerra a busca mesmo sem linha em branco");
  const comRascunhoDepoisDoTurno = ["› responda apenas: ok", "", "• ok", "", "› meu rascunho", "", "  GPT-6.2-Astra high · /tmp/sonda-claude · Responda ok", "                                  ⚠ 2 warnings · f2 to view"].join("\n");
  assert.equal(caixaIdentificada(comRascunhoDepoisDoTurno), true);
  assert.equal(caixaVaziaNaTela(comRascunhoDepoisDoTurno), false, "o rascunho continua sendo texto");
});

test("rodada 6, item 5: Codex sem moldura com marcadores no histórico acima do editor: a caixa continua identificada e vazia; um marcador colado ao editor ainda é ambíguo", async () => {
  const { caixaIdentificada, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const tela = ["› Pedido anterior", "", "• resposta", "", "› ", "", "  GPT-6.2-Astra high · /tmp/sonda-claude", "  ← for agents · ? for shortcuts"].join("\n");
  assert.equal(caixaIdentificada(tela), true);
  assert.equal(caixaVaziaNaTela(tela), true);
  // Dois marcadores seguidos, sem linha em branco nem histórico entre eles, continuam sendo uma caixa que não dá para delimitar.
  const colados = ["› primeira linha", "› segunda linha", "", "  GPT-6.2-Astra high · /tmp/sonda-claude", "  ← for agents · ? for shortcuts"].join("\n");
  assert.equal(caixaIdentificada(colados), false);
});

test("rodada 6, item 6: marca de diálogo dentro do texto do pedido (caixa do Claude) não torna a caixa irreconhecível; abaixo da caixa ela ainda conta", async () => {
  const { caixaIdentificada, estadoDaCaixa, haDialogoNaTela } = await import("./sessao/telas.js");
  const borda = "─".repeat(60);
  const pedido = "Traduzir esta pergunta:\nDo you want coffee?";
  const tela = `${borda}\n❯ Traduzir esta pergunta:\nDo you want coffee?\n${borda}\n  ? for shortcuts\n`;
  assert.equal(caixaIdentificada(tela), true);
  assert.equal(estadoDaCaixa(tela, pedido), "mesmo-texto");
  assert.equal(haDialogoNaTela(tela), false);
  const comDialogoAbaixo = `${borda}\n❯ Traduzir esta pergunta:\n${borda}\n  Do you want to proceed? Esc to cancel\n`;
  assert.equal(caixaIdentificada(comDialogoAbaixo), false);
  assert.equal(haDialogoNaTela(comDialogoAbaixo), true);
});

test("rodada 6, item 2: separador de 45 traços dentro do rascunho e a borda de verdade abaixo: a tela é duvidosa, a caixa não é vazia nem identificada", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const borda = "─".repeat(120);
  const tela = [borda, "› ", "─".repeat(45), "um parágrafo que o dono ainda estava escrevendo", borda, "  ? for shortcuts"].join("\n");
  assert.equal(caixaVaziaNaTela(tela), false);
  assert.equal(caixaIdentificada(tela), false);
  assert.equal(estadoDaCaixa(tela, "qualquer"), "indeterminada");
  // Controle: sem o separador, a mesma caixa vazia é reconhecida.
  assert.equal(caixaVaziaNaTela([borda, "› ", borda, "  ? for shortcuts"].join("\n")), true);
});

test("rodada 6, item 1: só tecla sem efeito no texto deixa a tela valer por prazo; caractere, colagem, Backspace e Ctrl+U exigem redesenho", async () => {
  const { ehEntradaSemEfeitoNoTexto } = await import("./sessao/telas.js");
  for (const t of ["\u001b[A", "\u001b[B", "\u001b[1;5C", "\u001b[H", "\u001b[F", "\u001b[5~", "\u001b[6~", "\u001b[15~", "\u001bOP", "\u001b", "\u001b[A\u001b[B"]) {
    assert.equal(ehEntradaSemEfeitoNoTexto(t), true, JSON.stringify(t));
  }
  for (const t of ["x", "\u007f", "\b", "\u0015", "\u0017", "\u000b", "\u001b[3~", "\u001b[200~colado\u001b[201~", "\u001bb", "\u001b[Ax", "abc\u001b[A"]) {
    assert.equal(ehEntradaSemEfeitoNoTexto(t), false, JSON.stringify(t));
  }
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { telaServeDeProva } = await import("./sessao/fila.js");
  const seNada = async (tecla: string, esperado: boolean) => {
    s.escritaDeForaSeq = null;
    s.escritaDeForaComEfeito = false;
    s.registrarEscritaDeFora(tecla);
    s.escritaDeForaEm = Date.now() - 3_000; // passaram 3 s sem redesenho
    assert.equal(telaServeDeProva(s), esperado, JSON.stringify(tecla));
  };
  await seNada("\u001b[A", true); // seta: o prazo vale
  await seNada("x", false); // caractere: sem redesenho a suspensão continua, sem prazo
  await seNada("\u007f", false);
  await seNada("\u0015", false);
  await seNada("\u001b[200~colado\u001b[201~", false);
  // Um caractere e, depois, uma seta, sem redesenho entre os dois: continua exigindo o redesenho.
  s.escritaDeForaSeq = null;
  s.escritaDeForaComEfeito = false;
  s.registrarEscritaDeFora("x");
  s.registrarEscritaDeFora("\u001b[D");
  s.escritaDeForaEm = Date.now() - 3_000;
  assert.equal(telaServeDeProva(s), false, "a seta não apaga o efeito do caractere anterior");
  // Redesenho depois da escrita: a tela serve de prova de novo.
  s.seq += 1;
  assert.equal(telaServeDeProva(s), true);
  restaurar();
});

test("rodada 6, item 3: textoConfere compara o texto COMPLETO normalizado; prefixo igual, ou diferença só depois de 200 caracteres, não confere", async () => {
  const { textoConfere, reciboDoTexto } = await import("./sessao/fila.js");
  assert.equal(textoConfere("Verifique o backup", "Verifique o backup da outra máquina"), false);
  assert.equal(textoConfere("Verifique o backup da outra máquina", "Verifique o backup"), false);
  assert.equal(textoConfere("Verifique  o\nbackup", " Verifique o backup "), true, "espaços e quebras repetidos são normalizados");
  assert.equal(textoConfere("", ""), false, "pedido vazio nunca confere");
  const longo = "a".repeat(250);
  assert.equal(textoConfere(longo + " fim um", longo + " fim dois"), false, "diferença só depois dos 200 primeiros caracteres");
  assert.equal(textoConfere(longo + " fim um", longo + " fim um"), true);
  // O texto comparado é o que o runner escreveu, com o aviso que ele acrescenta: o turno só com o texto cru não confere.
  const { avisoDeAtraso } = await import("./sessao/fila.js");
  const cru = "<dgchat>oi</dgchat>";
  const enviado = cru + avisoDeAtraso({ texto: cru, em: Date.now() - 60_000, esperou: true });
  assert.notEqual(enviado, cru);
  const sessaoDeFaz = { motor: { reciboPorRollout: true }, turnosDoCodex: [{ n: 1, textos: [normalizarParaTeste(enviado)] }] } as never;
  assert.equal(reciboDoTexto(sessaoDeFaz, 0, enviado), true);
  assert.equal(reciboDoTexto(sessaoDeFaz, 0, cru), false, "o texto cru do item não é o que foi escrito");
  const soCru = { motor: { reciboPorRollout: true }, turnosDoCodex: [{ n: 1, textos: [cru] }] } as never;
  assert.equal(reciboDoTexto(soCru, 0, enviado), false);
});
const normalizarParaTeste = (t: string) => t.replace(/\s+/g, " ").trim();

test("rodada 6, item 4: saída do terminal chegando durante a leitura da tela descarta a leitura e relê; sem assentar, nada é escrito", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now() - 5_000;
  const original = s.telaAtualSincronizada.bind(s);
  let leituras = 0;
  let quantasBatem = Infinity;
  (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
    leituras += 1;
    const t = await original();
    if (leituras <= quantasBatem) s.seq += 1; // chegou saída do terminal enquanto se esperava o emulador
    return t;
  };
  // Sempre chegando saída: a leitura nunca é de uma tela parada, o texto não é escrito (nem o primeiro byte).
  await assert.rejects(s.digitarEEnviar("pedido-com-saida-chegando"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, [], "nenhum byte");
  assert.ok(leituras >= 5, `a leitura foi refeita (${leituras} leituras)`);
  // Só as duas primeiras leituras são atropeladas: a terceira assenta e o envio segue.
  leituras = 0;
  quantasBatem = 2;
  s.digitacaoSuspensaEm = null;
  setTimeout(() => (s.promptsAceitos += 1), 500);
  assert.equal(await s.digitarEEnviar("pedido-com-saida-que-assenta"), true);
  assert.equal(escritas[0], "pedido-com-saida-que-assenta");
  (s as unknown as { telaAtualSincronizada: unknown }).telaAtualSincronizada = original;
  restaurar();
});

test("rodada 8, item 3: o recibo que chega durante a leitura da tela, antes de repetir o Enter, impede a repetição", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { enviarComRecibo } = await import("./sessao/digitacao.js");
  const { cancelarReintentoDaFila } = await import("./sessao/fila.js");
  await alimentarTela(s, caixaCom("pedido-do-recibo-atrasado"));
  const original = s.telaAtualSincronizada.bind(s);
  let leituras = 0;
  (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
    leituras += 1;
    const t = await original();
    // 1ª leitura: antes do primeiro Enter. 2ª: a da repetição. O recibo chega nela, sem mudar o estado nem o contador de saída
    // (a decisão da tela continua "válida" e mostra o texto antigo na caixa).
    if (leituras === 2) s.promptsAceitos += 1;
    return t;
  };
  const r = await enviarComRecibo(s, { texto: "pedido-do-recibo-atrasado", comandoDeBarra: false, envio: null, proc: s.proc! });
  assert.equal(r, true, "o recibo chegou");
  assert.equal(escritas.filter((e) => e === "\r").length, 1, "só o primeiro Enter: a repetição foi cancelada");
  (s as unknown as { telaAtualSincronizada: unknown }).telaAtualSincronizada = original;
  cancelarReintentoDaFila(s);
  restaurar();
});

test("rodada 8, item 4: o Enter manual do terminal antigo não torna ambíguo o recibo do primeiro pedido do terminal novo", async () => {
  logarClaude(amb);
  const { s } = await nova({}, { ...PASSOS_CURTOS });
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  s.registrarEscritaDeFora("\r");
  assert.notEqual(s.enterManualPendente, null);
  assert.equal(s.enterManualPendente!.proc, s.proc, "a tecla fica ligada ao terminal que a recebeu");
  s.parar("troca de terminal simulada");
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  assert.equal(s.enterManualPendente, null, "zerado na troca de terminal");
  s.digitacaoSuspensaEm = null;
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now() - 5_000;
  const original = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => void (s.entradasManuais += 1, t);
  setTimeout(() => (s.promptsAceitos += 1), 500);
  assert.equal(await s.digitarEEnviar("pedido-no-terminal-novo"), true);
  assert.equal(s.retidos.length, 0, "nada retido como incerto");
  (s as unknown as { escrever: unknown }).escrever = original;
});

test("rodada 8, item 5: a escrita no emulador que lança não derruba o runner; a sessão recria o emulador e não digita até um redesenho completo", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await alimentarTela(s, CAIXA_VAZIA);
  s.ultimaSaidaEm = Date.now() - 5_000;
  const antigo = s.emulador!;
  (antigo as unknown as { write: () => void }).write = () => {
    throw new Error("write data discarded, use flow control to avoid losing data");
  };
  assert.doesNotThrow(() => s.guardarEEmitir("saida que estoura a fila"));
  assert.notEqual(s.emulador, antigo, "emulador recriado");
  assert.notEqual(s.emuladorNaoConfiavel, null);
  assert.equal(s.telaAtual(), "", "a tela não serve de prova");
  // A digitação automática fica suspensa nesta sessão: nem um byte escrito.
  await assert.rejects(s.digitarEEnviar("pedido-com-emulador-perdido"), (e: unknown) => e instanceof ErroDeMotor);
  assert.deepEqual(escritas, []);
  // Redesenho completo (limpeza de tela + caixa): volta a valer.
  await alimentarTela(s, CAIXA_VAZIA);
  assert.equal(s.emuladorNaoConfiavel, null);
  assert.notEqual(s.telaAtual(), "");
  // Rodada 9, item 3: nem muita saída nova nem ESC[3J (só limpa o histórico de rolagem) restabelecem; só limpeza INTEGRAL.
  (s.emulador as unknown as { write: () => void }).write = () => {
    throw new Error("de novo");
  };
  s.guardarEEmitir("x");
  assert.notEqual(s.emuladorNaoConfiavel, null);
  s.guardarEEmitir("y".repeat(200 * 1024));
  assert.notEqual(s.emuladorNaoConfiavel, null, "muita saída nova NÃO restabelece");
  s.guardarEEmitir("\u001b[3J" + CAIXA_VAZIA.replace(/\u001b\[2J|\u001bc/g, ""));
  assert.notEqual(s.emuladorNaoConfiavel, null, "ESC[3J não restabelece");
  await assert.rejects(s.digitarEEnviar("pedido-ainda-suspenso"), (e: unknown) => e instanceof ErroDeMotor);
  assert.deepEqual(escritas, []);
  s.guardarEEmitir("\u001bc");
  assert.equal(s.emuladorNaoConfiavel, null, "ESC c (RIS) restabelece");
  restaurar();
});

test("rodada 9, item 4: o contador de compactações só é recibo do /compact; /model com uma compactação automática no meio NÃO confirma", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  try {
    // O comando continua escrito na caixa depois do Enter (o CLI não o consumiu): só um recibo próprio o liberaria.
    const anota = s.escrever;
    const comTextoNaCaixa = (comando: string) =>
      ((s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
        anota(t);
        if (t === comando) s.guardarEEmitir("\u001b[2J\u001b[H" + caixaCom(comando).replace("\u001b[2J\u001b[H", ""));
      });
    await alimentarTela(s, CAIXA_VAZIA);
    s.ultimaSaidaEm = Date.now() - 5_000;
    comTextoNaCaixa("/model");
    setTimeout(() => (s.compactsIniciados += 1), 250); // compactação automática enquanto /model espera o recibo
    const r = await s.digitarEEnviar("/model").catch(() => "recusado");
    assert.notEqual(r, true, "o contador de compactações não prova que /model foi consumido");
    assert.ok(escritas.includes("/model"));
  } finally {
    restaurar();
  }
});

test("rodada 9, item 4 (controle): o mesmo contador É o recibo do /compact, com argumentos depois do espaço também", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  try {
    const anota = s.escrever;
    (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
      anota(t);
      if (t === "/compact foco no codigo") s.guardarEEmitir(caixaCom(t));
    };
    await alimentarTela(s, CAIXA_VAZIA);
    s.ultimaSaidaEm = Date.now() - 5_000;
    setTimeout(() => (s.compactsIniciados += 1), 250);
    assert.equal(await s.digitarEEnviar("/compact foco no codigo"), true);
    assert.ok(escritas.includes("/compact foco no codigo"));
  } finally {
    restaurar();
  }
});

test("rodada 9, item 4: a vigia em segundo plano também só aceita o contador de compactações para o /compact", async () => {
  const { s, restaurar } = await sessaoComEscritaAnotada();
  const { vigiarReciboAtrasado } = await import("./sessao/digitacao.js");
  try {
    for (const [comando, libera] of [["/model", false], ["/compact", true]] as const) {
      s.digitacaoSuspensaEm = null;
      s.retidos.length = 0;
      s.ultimaSaidaEm = Date.now() - 5_000;
      await alimentarTela(s, caixaCom(comando)); // o comando continua na caixa: o CLI não o consumiu
      const { entrada } = novoItem(comando);
      entrada.barra = true;
      entrada.enterEscrito = true;
      entrada.aguardando = true;
      s.barraPendente = entrada;
      vigiarReciboAtrasado(s, { texto: comando, comandoDeBarra: true, envio: entrada, proc: s.proc! }, 4, s.entradasManuais);
      s.compactsIniciados += 1; // PreCompact do Claude / compactação automática
      await esperarAte(() => s.barraPendente === null, 5_000, "a vigia terminar");
      if (libera) assert.equal(s.retidos.length, 0, "o /compact é liberado pelo contador");
      else assert.deepEqual(s.retidos.map((i) => [i.texto, i.incerto]), [["/model", true]], "/model não é liberado: fica retido como incerto");
    }
  } finally {
    restaurar();
  }
});

test("rodada 9, item 5: pedidos diretos esperando a vez são limitados por quantidade e por bytes; o cancelado que não começou sai da espera na hora", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { MAX_BYTES_DIRETOS_ESPERANDO, MAX_ENVIOS_DIRETOS_ESPERANDO } = await import("./sessao/constantes.js");
  const { ErroEnviosDemais } = await import("./sessao/digitacao.js");
  const { ErroDeMotor } = await import("./provedores/motor.js");
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r)); // um envio longo ocupa o terminal
  const controles = Array.from({ length: MAX_ENVIOS_DIRETOS_ESPERANDO }, () => new AbortController());
  const pendentes = controles.map((c, i) => s.digitarEEnviar(`espera-${i}`, false, null, () => c.signal.aborted, c.signal).catch((e: unknown) => e));
  try {
    assert.equal(s.diretosEsperando.pedidos, MAX_ENVIOS_DIRETOS_ESPERANDO);
    // Um a mais: recusado, sem escrever e sem mexer na contagem.
    await assert.rejects(s.digitarEEnviar("um-a-mais"), (e: unknown) => e instanceof ErroEnviosDemais && /envios demais/.test(e.message) && e.howToFix.length > 0);
    assert.equal(s.diretosEsperando.pedidos, MAX_ENVIOS_DIRETOS_ESPERANDO);
    // Cancelar um que ainda não começou: é respondido na hora, mas a vaga só volta quando o elo dele sai da cadeia.
    const bytesAntes = s.diretosEsperando.bytes;
    controles[0].abort();
    const r0 = await pendentes[0];
    assert.ok(r0 instanceof ErroDeMotor, "o cancelado é respondido na hora, sem esperar a vez");
    assert.equal(s.diretosEsperando.pedidos, MAX_ENVIOS_DIRETOS_ESPERANDO, "o elo cancelado ainda está na cadeia: a vaga não voltou");
    assert.equal(s.diretosEsperando.bytes, bytesAntes);
    // Limite por bytes: um texto que estoura a soma é recusado mesmo com poucos pedidos esperando.
    const grande = "g".repeat(MAX_BYTES_DIRETOS_ESPERANDO);
    await assert.rejects(s.digitarEEnviar(grande), (e: unknown) => e instanceof ErroEnviosDemais);
    assert.deepEqual(escritas, [], "nada foi escrito");
  } finally {
    for (const c of controles) c.abort();
    soltar();
    await Promise.all(pendentes);
    await esperarAte(() => s.diretosEsperando.pedidos === 0, 5_000, "os elos cancelados saírem da cadeia");
    restaurar();
  }
  assert.equal(s.diretosEsperando.pedidos, 0, "a contagem volta a zero");
  assert.equal(s.diretosEsperando.bytes, 0);
});

test("revisão: cancelar e reenviar não acumula elos acima do limite; a vaga só volta quando o elo cancelado sai da cadeia", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { MAX_ENVIOS_DIRETOS_ESPERANDO } = await import("./sessao/constantes.js");
  const { ErroEnviosDemais } = await import("./sessao/digitacao.js");
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r)); // um envio longo ocupa o terminal
  const controles = Array.from({ length: MAX_ENVIOS_DIRETOS_ESPERANDO }, () => new AbortController());
  const pendentes = controles.map((c, i) => s.digitarEEnviar(`cancela-${i}`, false, null, () => c.signal.aborted, c.signal).catch((e: unknown) => e));
  try {
    for (const c of controles) c.abort();
    await Promise.all(pendentes);
    assert.equal(s.diretosEsperando.pedidos, MAX_ENVIOS_DIRETOS_ESPERANDO, "os oito elos cancelados continuam ocupando as vagas");
    await assert.rejects(s.digitarEEnviar("nono"), (e: unknown) => e instanceof ErroEnviosDemais);
    // A cadeia anda: os elos cancelados saem sem digitar e as vagas voltam.
    soltar();
    await esperarAte(() => s.diretosEsperando.pedidos === 0, 5_000, "as vagas voltarem");
    assert.equal(s.diretosEsperando.bytes, 0);
    assert.deepEqual(escritas, [], "nenhum cancelado foi digitado");
    const novo = new AbortController();
    const p = s.digitarEEnviar("depois-que-andou", false, null, () => novo.signal.aborted, novo.signal).catch((e: unknown) => e);
    assert.equal(s.diretosEsperando.pedidos <= 1, true, "um novo pedido é aceito de novo");
    novo.abort();
    await p;
  } finally {
    soltar();
    await Promise.all(pendentes);
    await esperarAte(() => s.diretosEsperando.pedidos === 0, 5_000, "a contagem zerar");
    restaurar();
  }
});

test("rodada 9, item 7: resposta do agente que cita o aviso do Bypass e as duas opções, acima de um editor livre, não é diálogo e o envio sai; o diálogo real continua detectado", async () => {
  const { ehDialogoDeBypass } = await import("./sessao.js");
  const citacao = "⏺ O aviso do modo Bypass Permissions mode aparece assim:\r\n  ❯ 1. No, exit\r\n    2. Yes, I accept\r\nSe quiser pular, ponha a chave no settings.\r\n";
  const editor = "╭──────────────────────────────────────────╮\r\n│ ❯ \r\n╰──────────────────────────────────────────╯\r\n  ? for shortcuts\r\n";
  assert.equal(ehDialogoDeBypass(citacao + editor), false, "a citação fica no histórico, acima do editor");
  // O diálogo real: o aviso, as duas opções e só o rodapé dele depois.
  const real = " WARNING: Claude Code running in Bypass Permissions mode\r\n In Bypass Permissions mode, Claude Code will not ask for your approval.\r\n\r\n ❯ 1. No, exit\r\n   2. Yes, I accept\r\n\r\n Enter to confirm · Esc to cancel\r\n";
  assert.equal(ehDialogoDeBypass(real), true);
  assert.equal(ehDialogoDeBypass(citacao + real), true, "um diálogo real depois de uma citação continua valendo");
  assert.equal(ehDialogoDeBypass(real + editor), false, "diálogo já respondido, com o editor redesenhado depois");
  // O envio sai com a citação acima de um editor livre.
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  try {
    await alimentarTela(s, "\u001b[2J\u001b[H" + citacao + caixaCom("").replace("\u001b[2J\u001b[H", "")); // o editor do Claude real, com o cursor na caixa
    s.ultimaSaidaEm = Date.now() - 5_000;
    setTimeout(() => (s.promptsAceitos += 1), 250);
    assert.equal(await s.digitarEEnviar("pedido-com-citacao-do-aviso"), true);
    assert.deepEqual(escritas, ["pedido-com-citacao-do-aviso", "\r"]);
  } finally {
    restaurar();
  }
});

test("revisão: no Claude a rota de hook continua aceitando o PreCompact (a restrição é só do Codex)", async () => {
  logarClaude(amb);
  const { s } = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000);
  const antes = s.compactsIniciados;
  const r = s.receberHook({ agentId: s.id, event: "PreCompact", nonce: s.nonce as string });
  assert.equal(r.ok, true);
  assert.equal(s.compactsIniciados, antes + 1);
});

test("correção A: item da fila que espera a vez na cadeia NÃO está marcado digitado no disco; a marca é gravada antes do primeiro byte", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  let soltar: () => void = () => {};
  s.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r)); // um envio direto longo segurando o terminal
  let discoNoPrimeiroByte: Array<Record<string, unknown>> | null = null;
  const base = s.escrever.bind(s);
  (s as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    if (discoNoPrimeiroByte === null) discoNoPrimeiroByte = filaEmDisco(s);
    base(t);
  };
  assert.equal(s.enfileirarQuandoOcioso("pedido-da-fila-esperando-a-vez"), "enfileirado");
  await esperarAte(() => s.soltandoFila, 5_000, "o item sair da fila e esperar a vez na cadeia");
  await dormir(300);
  assert.deepEqual(escritas, [], "nada foi escrito enquanto o terminal está ocupado");
  const esperando = filaEmDisco(s).find((i) => i.texto === "pedido-da-fila-esperando-a-vez");
  assert.ok(esperando, "o pedido continua guardado no disco");
  assert.equal(esperando.digitado, undefined, "ainda não está marcado como digitado: uma queda agora não o reteria como incerto");
  assert.equal(s.semRecibo[0]!.item.digitado, undefined);
  soltar();
  await esperarAte(() => escritas.length > 0, 5_000, "o primeiro byte");
  restaurar();
  const noPrimeiroByte = discoNoPrimeiroByte as Array<Record<string, unknown>> | null;
  assert.equal(noPrimeiroByte?.find((i) => i.texto === "pedido-da-fila-esperando-a-vez")?.digitado, true, "a marca já estava no disco quando o primeiro byte saiu");
});

test("correção B: item da fila vê o agente deixar de estar idle durante a leitura da tela: nada é escrito e ele volta intacto à fila", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const item = { texto: "pedido-que-perdeu-o-idle", em: 1, id: "bbbb0001" };
  const entrada: import("./sessao/fila.js").SemRecibo = { item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false };
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  const antes = s.estado.status;
  const lerOriginal = s.telaAtualSincronizada.bind(s);
  (s as unknown as { telaAtualSincronizada: () => Promise<string> }).telaAtualSincronizada = async () => {
    const tela = await lerOriginal();
    (s.estado as { status: string }).status = "working"; // outro turno começou durante a leitura assíncrona
    return tela;
  };
  try {
    assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false);
  } finally {
    (s as unknown as { telaAtualSincronizada: unknown }).telaAtualSincronizada = lerOriginal;
    (s.estado as { status: string }).status = antes;
    restaurar();
  }
  assert.deepEqual(escritas, [], "nenhum byte foi escrito");
  assert.equal(s.semRecibo.length, 0);
  assert.deepEqual(s.filaQuandoIdle.map((i) => [i.texto, i.digitado]), [[item.texto, undefined]], "voltou intacto, sem a marca");
  assert.equal(filaEmDisco(s).find((i) => i.texto === item.texto)?.digitado, undefined);
});

test("correção C: a colagem longa nunca corta um par substituto (emoji) entre dois pedaços", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const texto = "a".repeat(127) + "😀" + "b".repeat(132);
  assert.equal(texto.length, 261);
  assert.equal(texto.charCodeAt(127) >= 0xd800 && texto.charCodeAt(127) <= 0xdbff, true, "o emoji atravessa o primeiro corte de 128");
  try {
    await s.digitarEEnviar(texto);
  } finally {
    restaurar();
  }
  const pedacos: string[] = [];
  let juntado = "";
  for (const e of escritas) {
    if (juntado.length >= texto.length) break;
    pedacos.push(e);
    juntado += e;
  }
  assert.equal(juntado, texto);
  assert.ok(pedacos.length >= 2, "foi colado em mais de um pedaço");
  for (const p of pedacos) assert.equal(Buffer.from(p, "utf8").toString("utf8"), p, "cada pedaço sobrevive a UTF-8 sem virar U+FFFD");
  assert.ok(Buffer.concat(pedacos.map((p) => Buffer.from(p, "utf8"))).equals(Buffer.from(texto, "utf8")), "o que chega ao PTY, juntado, é igual ao original byte a byte");
});

test("correção F: no Codex um título com '? for shortcuts' na linha de status não vira um segundo rodapé: caixa vazia aceita", async () => {
  const { caixaVaziaNaTela, caixaIdentificada } = await import("./sessao/telas.js");
  for (const titulo of ["Anotar dúvidas", "Explicar ? for shortcuts"]) {
    const tela = `› \r\n\r\n  GPT-6.2-Astra high · /tmp/casa · ${titulo}\r\n  ? for shortcuts                                100% context left\r\n`;
    assert.equal(caixaVaziaNaTela(tela), true, titulo);
    assert.equal(caixaIdentificada(tela), true, titulo);
  }
  // Sem a dica real embaixo, só a linha de status com o título: continua sendo a linha de status, não um rodapé.
  assert.equal(caixaVaziaNaTela("› \r\n\r\n  GPT-6.2-Astra high · /tmp/casa · Explicar ? for shortcuts\r\n"), true);
});

// --- Caixa antiga com saída comum abaixo, e rascunho feito só de caracteres de desenho ---

const BORDA_LARGA = "─".repeat(120);
const RODAPE_REAL_DO_CLAUDE = "  ⏵⏵ bypass permissions on (shift+tab to cycle)   ctrl+g to edit in Vim\r\n  ✘ Auto-update failed: no write permission to npm prefix · Run claude doctor\r\n  Tip: use /help para ver os comandos\r\n";
const caixaLarga = (conteudo: string, rodape = RODAPE_REAL_DO_CLAUDE) => `\u001b[2J\u001b[H${BORDA_LARGA}\r\n❯ ${conteudo}\r\n${BORDA_LARGA}\r\n${rodape}`;
const saidaComum = (n: number) => Array.from({ length: n }, (_, i) => `linha ${i + 1} de uma saída comum de comando`).join("\r\n") + "\r\n";

test("caixa antiga vazia com 60 linhas de saída comum abaixo: não é caixa identificada e o estado é indeterminado", async () => {
  const { caixaIdentificada, estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const tela = caixaLarga("", saidaComum(60));
  assert.equal(caixaIdentificada(tela), false);
  assert.equal(estadoDaCaixa(tela, "qualquer pedido"), "indeterminada");
  assert.equal(caixaVaziaNaTela(tela), false);
});

test("caixa com o rodapé real de 3 linhas do Claude continua identificada e vazia", async () => {
  const { caixaIdentificada, estadoDaCaixa } = await import("./sessao/telas.js");
  assert.equal(caixaIdentificada(caixaLarga("")), true);
  assert.equal(estadoDaCaixa(caixaLarga(""), "qualquer pedido"), "vazia");
  assert.equal(estadoDaCaixa(caixaLarga("pedido-x"), "pedido-x"), "mesmo-texto");
});

test("caixa antiga + 60 linhas de saída comum: nenhuma escrita sai para o PTY", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const { ErroDeMotor } = await import("./provedores/motor.js");
  await alimentarTela(s, caixaLarga("", saidaComum(60)));
  await assert.rejects(s.digitarEEnviar("pedido-na-caixa-antiga"), (e: unknown) => e instanceof ErroDeMotor && e.statusReason === "runner:nao-entrou");
  assert.deepEqual(escritas, [], "nada foi escrito");
  restaurar();
});

test("diagrama de 50 linhas só de caracteres de desenho dentro da caixa: indeterminada, nunca vazia", async () => {
  const { caixaIdentificada, estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const diagrama = Array.from({ length: 50 }, (_, i) => (i % 3 === 0 ? "╭──────╮" : i % 3 === 1 ? "│" : "╰──────╯"));
  const [primeira, ...resto] = diagrama;
  const tela = `\u001b[2J\u001b[H${BORDA_LARGA}\r\n❯ ${primeira}\r\n${resto.map((l) => `  ${l}\r\n`).join("")}${BORDA_LARGA}\r\n${RODAPE_REAL_DO_CLAUDE}`;
  assert.equal(estadoDaCaixa(tela, "qualquer pedido"), "indeterminada");
  assert.equal(caixaVaziaNaTela(tela), false);
  assert.equal(caixaIdentificada(tela), true, "é uma caixa, só não está vazia");
});

test("rascunho de uma linha só com │ não é caixa vazia", async () => {
  const { estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  assert.equal(estadoDaCaixa(caixaLarga("│"), "qualquer pedido"), "indeterminada");
  assert.equal(caixaVaziaNaTela(caixaLarga("│")), false);
  assert.equal(caixaVaziaNaTela(caixaLarga("")), true, "a caixa vazia de verdade continua vazia");
});

test("moldura lateral: só o │ na coluna dos cantos da borda de cima é moldura", async () => {
  const { estadoDaCaixa, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const largura = 60;
  const cima = "╭" + "─".repeat(largura - 2) + "╮";
  const baixo = "╰" + "─".repeat(largura - 2) + "╯";
  const linha = (t: string) => ("│ " + t).padEnd(largura - 1) + "│";
  const caixa = (...conteudo: string[]) => [cima, ...conteudo, baixo, "? for shortcuts"].join("\r\n") + "\r\n";
  assert.equal(caixaVaziaNaTela(caixa(linha("❯ "))), true, "caixa vazia de uma linha com moldura dos dois lados");
  assert.equal(caixaVaziaNaTela(caixa(linha("❯ "), linha(""))), true, "caixa vazia de duas linhas com moldura");
  assert.equal(estadoDaCaixa(caixa(linha("❯ │")), "x"), "indeterminada", "│ do dono fora da coluna da moldura");
  assert.equal(estadoDaCaixa(caixa(linha("❯ "), linha("  │")), "x"), "indeterminada", "│ do dono na segunda linha");
});

test("rascunho só de desenho: o pedido seguinte da fila não é digitado em cima dele", async () => {
  const { caixaVaziaNaTela } = await import("./sessao/telas.js");
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  // Linha 0 é a borda de cima e a linha 1 é o ❯ (ESC[2;1H): o cursor dentro da caixa, para só a checagem do desenho decidir.
  await alimentarTela(s, caixaLarga("╭──╮") + "\u001b[2;1H");
  const { item, entrada } = novoItem("pedido-em-cima-do-diagrama");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false, "o item da fila não foi digitado");
  assert.deepEqual(escritas, [], "nada foi escrito por cima do rascunho");
  // Controle positivo: a mesma geometria com a caixa vazia é aceita.
  await alimentarTela(s, caixaLarga("") + "\u001b[2;1H");
  assert.equal(caixaVaziaNaTela(s.telaAtual(), s.contextoDaTela()), true);
  restaurar();
});

// --- Caixa antiga numa tela de 200 linhas (Claude) ---

const BORDA_ANTIGA = "─".repeat(120);
/** Caixa vazia do Claude com as duas bordas e o rodapé; `depois` é o que vem em seguida. */
const caixaAntigaDoClaude = (depois: string) => `${BORDA_ANTIGA}\n❯ \n${BORDA_ANTIGA}\n  ? for shortcuts\n${depois}`;

test("caixa antiga em 200 linhas: com o cursor 100 linhas abaixo da caixa vazia antiga o Claude não a identifica; com o cursor logo abaixo do rodapé sim", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const tela = caixaAntigaDoClaude("\n".repeat(100));
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 104 }), false);
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: 104 }), false);
  assert.equal(estadoDaCaixa(tela, "x", { provedor: "claude", linhaDoCursor: 104 }), "indeterminada");
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 1 }), true);
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: 1 }), true);
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 4 }), false, "cursor abaixo da borda de baixo não está na caixa");
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: null }), false, "Claude com cursor desconhecido: duvidosa");
  // Sem contexto o comportamento é o de antes: as linhas em branco do fim não contam.
  assert.equal(caixaIdentificada(tela), true);
  assert.equal(caixaVaziaNaTela(tela), true);
  // Outro provedor ignora a linha do cursor.
  assert.equal(caixaVaziaNaTela(tela, { provedor: "codex", linhaDoCursor: 104 }), true);
});

test("caixa antiga em 200 linhas: no Claude um › vazio antigo e um '? for shortcuts' 40 linhas abaixo (sem moldura) não valem como caixa; no Codex continua como antes", async () => {
  const { caixaIdentificada, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const tela = "› \n" + "\n".repeat(40) + "  ? for shortcuts\n";
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 42 }), false);
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: 42 }), false);
  assert.equal(caixaIdentificada(tela, { provedor: "claude" }), false);
  const doCodex = caixaIdentificada(tela, { provedor: "codex", linhaDoCursor: 42 });
  assert.equal(doCodex, caixaIdentificada(tela), "Codex igual a hoje");
  assert.equal(caixaVaziaNaTela(tela, { provedor: "codex", linhaDoCursor: 42 }), caixaVaziaNaTela(tela));
});

test("caixa antiga em 200 linhas: sessão Claude com a caixa antiga e 100 quebras de linha depois não escreve nada para o pedido da fila", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, "\u001b[2J\u001b[H" + caixaAntigaDoClaude("").replace(/\n/g, "\r\n") + "\r\n".repeat(100));
  assert.ok((s.contextoDaTela().linhaDoCursor ?? 0) > 60, "o cursor passou das linhas em branco");
  const { item, entrada } = novoItem("pedido-depois-da-caixa-antiga");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false, "o item da fila não foi digitado");
  restaurar();
  assert.deepEqual(escritas, [], "nada foi escrito");
});

test("caixa antiga em 200 linhas: sessão Claude com › vazio antigo e o rodapé 40 linhas abaixo não escreve nada para o pedido da fila", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, "\u001b[2J\u001b[H› \r\n" + "\r\n".repeat(40) + "  ? for shortcuts\r\n");
  const { item, entrada } = novoItem("pedido-depois-do-marcador-antigo");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false, "o item da fila não foi digitado");
  restaurar();
  assert.deepEqual(escritas, [], "nada foi escrito");
});

// --- Rodada 7: cursor dentro da caixa e geometria da caixa do Claude ---

test("rodada 7, achado 1: separador recuado de 60 traços e ❯ literal dentro do rascunho, linhas em branco e a borda real: não é caixa vazia nem identificada", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const recuo = "  " + "─".repeat(60);
  const linhas = ["anotações do dono", recuo, "  ❯ literal", ...Array.from({ length: 50 }, () => ""), BORDA_LARGA, "  ? for shortcuts"];
  // Só a borda real tem 120 traços; o separador de 60 com recuo é ele mesmo uma "borda" plausível para a leitura.
  const tela = linhas.join("\n") + "\n";
  const cursorNaUltimaDoRascunho = 2;
  const ctx = { provedor: "claude", linhaDoCursor: cursorNaUltimaDoRascunho };
  assert.equal(caixaVaziaNaTela(tela, ctx), false);
  assert.equal(caixaIdentificada(tela, ctx), false);
  assert.equal(estadoDaCaixa(tela, "x", ctx), "indeterminada");
  // Variante com o ❯ literal sozinho na linha: sem a geometria, a leitura daria caixa vazia.
  const telaVazia = tela.replace("  ❯ literal", "  ❯ ");
  assert.equal(caixaVaziaNaTela(telaVazia, ctx), false);
  assert.equal(caixaIdentificada(telaVazia, ctx), false);
});

test("rodada 7, achado 2: cursor dezenas de linhas acima de uma caixa vazia residual: duvidosa, não identificada", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const tela = ["Filtro: ", ...Array.from({ length: 60 }, () => ""), BORDA_LARGA, "❯ ", BORDA_LARGA, "  ? for shortcuts"].join("\n") + "\n";
  const ctx = { provedor: "claude", linhaDoCursor: 0 };
  assert.equal(caixaIdentificada(tela, ctx), false);
  assert.equal(caixaVaziaNaTela(tela, ctx), false);
  assert.equal(estadoDaCaixa(tela, "x", ctx), "indeterminada");
});

test("rodada 8: separador dezenas de linhas acima de um ❯ residual, com o cursor no intervalo vazio entre os dois: duvidosa", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const linhas = [BORDA_LARGA, ...Array.from({ length: 40 }, () => ""), "❯ ", BORDA_LARGA, "  ? for shortcuts"];
  const tela = linhas.join("\n") + "\n";
  const ctx = { provedor: "claude", linhaDoCursor: 20 };
  assert.equal(caixaIdentificada(tela, ctx), false);
  assert.equal(caixaVaziaNaTela(tela, ctx), false);
  assert.equal(estadoDaCaixa(tela, "x", ctx), "indeterminada");
  // Borda distante e o cursor NA LINHA do ❯ (linha 41): só a regra da borda colada rejeita.
  const noMarcador = { provedor: "claude", linhaDoCursor: 41 };
  assert.equal(caixaIdentificada(tela, noMarcador), false);
  assert.equal(caixaVaziaNaTela(tela, noMarcador), false);
  // A mesma tela sem o intervalo (borda colada no marcador) e o cursor na linha do ❯ é a caixa real.
  const real = [BORDA_LARGA, "❯ ", BORDA_LARGA, "  ? for shortcuts"].join("\n") + "\n";
  assert.equal(caixaVaziaNaTela(real, { provedor: "claude", linhaDoCursor: 1 }), true);
  // Cursor na borda de cima (acima do ❯) também não vale.
  assert.equal(caixaIdentificada(real, { provedor: "claude", linhaDoCursor: 0 }), false);
});

test("rodada 9: rascunho só de quebras de linha (❯ e 60 linhas em branco) com o cursor na última: identificada, mas indeterminada, nunca vazia", async () => {
  const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa } = await import("./sessao/telas.js");
  const tela = [BORDA_LARGA, "❯ ", ...Array.from({ length: 60 }, () => ""), BORDA_LARGA, "  ? for shortcuts"].join("\n") + "\n";
  const ctx = { provedor: "claude", linhaDoCursor: 61 };
  assert.equal(caixaVaziaNaTela(tela, ctx), false);
  assert.equal(estadoDaCaixa(tela, "x", ctx), "indeterminada");
  assert.equal(caixaIdentificada(tela, ctx), true);
  // Controle: a caixa de uma linha com o cursor no ❯ continua vazia.
  const real = [BORDA_LARGA, "❯ ", BORDA_LARGA, "  ? for shortcuts"].join("\n") + "\n";
  assert.equal(caixaVaziaNaTela(real, { provedor: "claude", linhaDoCursor: 1 }), true);
});

test("rodada 9, sessão: rascunho só de quebras de linha com o cursor na última: o item da fila não é digitado", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  await alimentarTela(s, "\u001b[2J\u001b[H" + [BORDA_LARGA, "❯ ", ...Array.from({ length: 60 }, () => ""), BORDA_LARGA, "  ? for shortcuts"].join("\r\n") + "\u001b[62;1H");
  const { item, entrada } = novoItem("pedido-sobre-quebras-de-linha");
  s.semRecibo.push(entrada);
  s.itemEmVoo = item;
  assert.equal(await s.digitarEEnviar(item.texto, true, entrada), false, "o item da fila não foi digitado");
  restaurar();
  assert.deepEqual(escritas, [], "nada foi escrito");
});

test("rodada 7: caixa real com o cursor na linha do ❯ é identificada e vazia; cursor nulo no Claude não identifica", async () => {
  const { caixaIdentificada, caixaVaziaNaTela } = await import("./sessao/telas.js");
  const tela = `${BORDA_LARGA}\n❯ \n${BORDA_LARGA}\n  ? for shortcuts\n`;
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 1 }), true);
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: 1 }), true);
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: null }), false);
  assert.equal(caixaVaziaNaTela(tela, { provedor: "claude", linhaDoCursor: null }), false);
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 0 }), false, "cursor na própria borda de cima não é dentro");
  assert.equal(caixaIdentificada(tela, { provedor: "claude", linhaDoCursor: 2 }), false, "cursor na própria borda de baixo não é dentro");
  assert.equal(caixaIdentificada(tela), true, "sem contexto vale a leitura de sempre");
});

test("rodada 7: geometria da caixa do Claude: ❯ recuado, borda recuada ou bordas de larguras diferentes são duvidosas", async () => {
  const { caixaIdentificada } = await import("./sessao/telas.js");
  const ctx = { provedor: "claude", linhaDoCursor: 1 };
  const curta = "─".repeat(100);
  const recuada = "  " + "─".repeat(118); // mesma largura útil (120) que BORDA_LARGA: só o recuo a distingue
  assert.equal(caixaIdentificada(`${BORDA_LARGA}\n  ❯ \n${BORDA_LARGA}\n  ? for shortcuts\n`, ctx), false, "marcador recuado");
  assert.equal(caixaIdentificada(`${recuada}\n❯ \n${BORDA_LARGA}\n  ? for shortcuts\n`, ctx), false, "borda de cima recuada");
  assert.equal(caixaIdentificada(`${BORDA_LARGA}\n❯ \n${recuada}\n  ? for shortcuts\n`, ctx), false, "borda de baixo recuada");
  assert.equal(caixaIdentificada(`${BORDA_LARGA}\n❯ \n${curta}\n  ? for shortcuts\n`, ctx), false, "larguras diferentes");
  assert.equal(caixaIdentificada(`${BORDA_LARGA}\n❯ \n${BORDA_LARGA}\n  ? for shortcuts\n`, ctx), true, "controle: a caixa real");
});

test("rodada 7, sessão: rascunho com separador recuado e ❯ literal, e caixa vazia residual com o cursor longe: nada é escrito", async () => {
  const { s, escritas, restaurar } = await sessaoComEscritaAnotada();
  const recuo = "  " + "─".repeat(60);
  // Achado 1: o cursor fica na última linha ocupada do rascunho (linha 2).
  await alimentarTela(s, "\u001b[2J\u001b[H" + ["anotações do dono", recuo, "  ❯ literal", ...Array.from({ length: 50 }, () => ""), BORDA_LARGA, "  ? for shortcuts"].join("\r\n") + "\u001b[H\u001b[2B");
  const a = novoItem("pedido-sobre-o-rascunho");
  s.semRecibo.push(a.entrada);
  s.itemEmVoo = a.item;
  assert.equal(await s.digitarEEnviar(a.item.texto, true, a.entrada), false, "achado 1: o item da fila não foi digitado");
  // Achado 2: "Filtro:" no topo com o cursor na linha 0 e a caixa vazia 60 linhas abaixo.
  await alimentarTela(s, "\u001b[2J\u001b[HFiltro: " + "\r\n".repeat(61) + `${BORDA_LARGA}\r\n❯ \r\n${BORDA_LARGA}\r\n  ? for shortcuts\u001b[H`);
  const b = novoItem("pedido-com-o-cursor-longe");
  s.semRecibo.push(b.entrada);
  s.itemEmVoo = b.item;
  assert.equal(await s.digitarEEnviar(b.item.texto, true, b.entrada), false, "achado 2: o item da fila não foi digitado");
  // Rodada 8: separador no topo, 40 linhas em branco, ❯ residual com a borda de baixo, e o cursor no intervalo vazio (linha 20).
  await alimentarTela(s, "\u001b[2J\u001b[H" + [BORDA_LARGA, ...Array.from({ length: 40 }, () => ""), "❯ ", BORDA_LARGA, "  ? for shortcuts"].join("\r\n") + "\u001b[21;1H");
  const c = novoItem("pedido-com-o-cursor-no-intervalo");
  s.semRecibo.push(c.entrada);
  s.itemEmVoo = c.item;
  assert.equal(await s.digitarEEnviar(c.item.texto, true, c.entrada), false, "rodada 8: o item da fila não foi digitado");
  // Mesma tela com o cursor NA LINHA do ❯ (linha 41): só a regra da borda colada rejeita.
  await alimentarTela(s, "\u001b[2J\u001b[H" + [BORDA_LARGA, ...Array.from({ length: 40 }, () => ""), "❯ ", BORDA_LARGA, "  ? for shortcuts"].join("\r\n") + "\u001b[42;1H");
  const d = novoItem("pedido-com-o-cursor-no-marcador");
  s.semRecibo.push(d.entrada);
  s.itemEmVoo = d.item;
  assert.equal(await s.digitarEEnviar(d.item.texto, true, d.entrada), false, "rodada 8: o item da fila não foi digitado com o cursor no ❯");
  restaurar();
  assert.deepEqual(escritas, [], "nada foi escrito, o rascunho fica como está");
});

test("settings por spawn: tui default no Claude", async () => {
  logarClaude(amb);
  const c = await nova({ permissionMode: "default" });
  await c.s.subir("nova");
  const cfg = JSON.parse(fs.readFileSync(path.join(c.pasta, "runner-hooks", `${c.s.id}.settings.json`), "utf8"));
  assert.equal(cfg.tui, "default");
});

test("trava de publicação: com o autoteste falhando, o card não abre e a conversa principal abre com o aviso (Claude)", async () => {
  logarClaude(amb);
  const { trocarAutotesteParaTeste } = await import("./trava-autoteste.js");
  trocarAutotesteParaTeste(() => ({ ok: false, motivo: "motivo de teste da trava" }));
  try {
    const card = await nova({}, { papel: "paralela", tipo: "card", chat: "c_x" });
    await card.s.subir("nova");
    assert.equal(card.s.estado.status, "errored");
    assert.equal(card.s.estado.statusReason, "runner:trava-publicacao");
    assert.match(card.s.estado.error ?? "", /motivo de teste da trava/);
    assert.match(card.s.estado.error ?? "", /O que fazer: /);
    assert.equal(entradasDe(card.id).length, 0, "o Claude do card não foi aberto");

    const principal = await nova();
    await principal.s.subir("nova");
    await esperarAte(() => entradasDe(principal.id).length >= 1, 5_000, "a principal abrir mesmo assim");
    assert.notEqual(principal.s.estado.status, "errored");
    await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "prompt" && String(l.texto).includes("trava-publicacao")), 15_000, "o aviso chegar à conversa principal");
  } finally {
    trocarAutotesteParaTeste(null);
  }
  // Com o autoteste de verdade (o runner compilado desta árvore), o card abre.
  const ok = await nova({}, { papel: "paralela", tipo: "card", chat: "c_x" });
  await ok.s.subir("nova");
  await esperarAte(() => entradasDe(ok.id).length >= 1, 8_000, "o card abrir com a trava funcionando");
});

test("trava de publicação: sem conseguir gravar o settings do Claude a trava vale como não instalada, o card não abre e a principal abre com o aviso", async () => {
  logarClaude(amb);
  // Os testes rodam como root, que ignora a permissão de pasta: a falha de gravação do settings é simulada.
  const original = fs.writeFileSync;
  const interativos = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "interativo").length;
  (fs as { writeFileSync: unknown }).writeFileSync = function (this: unknown, f: unknown, ...resto: unknown[]) {
    if (String(f).endsWith(".settings.json")) throw Object.assign(new Error("EACCES: permission denied (simulado pelo teste)"), { code: "EACCES" });
    return (original as (...a: unknown[]) => unknown).call(fs, f, ...resto);
  };
  try {
    const antes = interativos();
    const card = await nova({}, { papel: "paralela", tipo: "card", chat: "c_x" });
    await card.s.subir("nova");
    assert.equal(card.s.estado.status, "errored");
    assert.equal(card.s.estado.statusReason, "runner:trava-publicacao");
    assert.match(card.s.estado.error ?? "", /settings/);
    assert.equal(interativos(), antes, "o Claude do card não foi aberto");

    const principal = await nova();
    await principal.s.subir("nova");
    assert.notEqual(principal.s.estado.status, "errored");
    await esperarAte(() => interativos() > antes, 5_000, "a principal abrir mesmo assim");
    await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.modo === "prompt" && String(l.texto).includes("trava-publicacao")), 15_000, "o aviso chegar à conversa principal");
  } finally {
    (fs as { writeFileSync: unknown }).writeFileSync = original;
  }
});

test("caractere invisível: o 1º Enter só o remove, a caixa continua sendo o mesmo texto e o 2º Enter entrega", async () => {
  logarClaude(amb);
  process.env.FAKE_AVISO_INVISIVEL = "1";
  try {
    const { s, id } = await nova();
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "idle", 8_000);
    const texto = "pedido com\u200b um invisível";
    s.enfileirarQuandoOcioso(texto);
    const minhas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`)));
    await esperarAte(() => minhas().some((l) => l.modo === "prompt"), 8_000, "o pedido ser enviado");
    await esperarAte(() => s.pendentesDaFila().length === 0 && s.estado.status === "idle", 8_000, "o recibo dar baixa");
    assert.equal(minhas().filter((l) => l.modo === "prompt").length, 1);
    assert.equal(minhas().filter((l) => l.modo === "enter").length, 2);
    assert.equal(s.retidos.length, 0);
    assert.equal(s.digitacaoSuspensaEm, null);
  } finally {
    delete process.env.FAKE_AVISO_INVISIVEL;
  }
});
