// A prova de resposta e as travas que o watchdog usa: o card publica quando o agente respondeu de verdade, um pedido preso na
// caixa vira fila travada e /reiniciar e /revive só agem se o mundo ainda for o que quem pediu viu.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  abrirServidorDeHooks, dormir, esperarAte, gravarTranscriptDoClaude, lerTexto, logarClaude, logarCodex, portaLivre, prepararAmbiente,
} from "./apoio-teste.js";

const amb = prepararAmbiente("vigia-escada");
const { caminhosDoSistema } = await import("./provedores/auto-compactacao.js");
caminhosDoSistema.claudeManagedSettings = path.join(amb.raiz, "sistema", "managed-settings.json");
caminhosDoSistema.claudeManagedSettingsD = path.join(amb.raiz, "sistema", "managed-settings.d");
caminhosDoSistema.codexConfig = path.join(amb.raiz, "sistema", "codex.toml");

const SEGREDO = "pessoa.de.teste@example.com";
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `LOGIN_DO_PAINEL='${SEGREDO}'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
process.env.LOGIN_DO_PAINEL = SEGREDO;
process.env.FAKE_REGISTRA_TELA = "1";
process.env.FAKE_GRAVA_TRANSCRIPT = "1";
const TOKEN = "teste-" + "b".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");

const { Sessao } = await import("./sessao.js");
const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { aplicarEvento } = await import("./sessao/eventos.js");
const { caixaVaziaNaTela } = await import("./sessao/telas.js");
const { aoReceberDados } = await import("./sessao/terminal.js");
const { medirConversa, registrarResposta } = await import("./sessao/resposta.js");
const { aindaEspera, estaMudo, estaOcioso } = await import("./sessao/fila-travada.js");
const { abrirArquivoComum, inspecionarArquivoDaSessao, respostaNoFimDoTranscript, turnoEncerradoNoTranscript } = await import("./transcript.js");
const { conferirLoginExpiradoNoTranscript, encerrarIncidenteDeLogin } = await import("./sessao/login.js");
const { STOP_CONFIRM_MS } = await import("./sessao/constantes.js");
const { eventoDoRollout, lerMetaDoRollout } = await import("./provedores/codex-rollout.js");

const RAPIDO = { vigiaFilaTravadaMs: 50, filaTravadaAposMs: 400, reintentoTelaBloqueadaMs: 200, reciboVigiaPassosMs: [100, 100] };
let n = 0;
const abertas: Array<{ parar(m: string): void }> = [];
const fechar: Array<() => void> = [];
test.after(() => {
  for (const s of abertas) s.parar("fim do arquivo de testes");
  for (const f of fechar) f();
});

async function ociosa(provedor: "claude" | "codex" = "claude", opcoes: Record<string, unknown> = {}) {
  if (provedor === "codex") logarCodex(amb);
  else logarClaude(amb);
  n += 1;
  const id = `vig-${n}`;
  const pasta = path.join(amb.estado, id);
  const cwd = path.join(amb.raiz, `casa-${n}`);
  fs.mkdirSync(pasta, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  if (provedor === "codex") gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "codex", auth: "assinatura", modelo: "" } as never);
  const ref: { s?: InstanceType<typeof Sessao> } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  const cfg = { name: id, cwd, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" };
  const s = new Sessao({ id, slug: id, config: cfg as never }, hooks.porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
    ...RAPIDO,
    ...opcoes,
  } as never);
  ref.s = s;
  abertas.push(s);
  fechar.push(() => hooks.fechar());
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
  await dormir(300);
  s.spawnEm -= 60_000;
  return { s, id };
}

const doCli = (id: string) => {
  const bruto = lerTexto(amb.logDosClis);
  return bruto
    .slice(0, bruto.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, any>)
    .filter((l) => l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`) || a.includes(`"--agent","${id}"`)));
};
const prompts = (id: string) => doCli(id).filter((l) => l.modo === "prompt").map((l) => l.texto);
const respondida = (s: InstanceType<typeof Sessao>) => esperarAte(() => s.ultimaRespostaEm !== null, 10_000, "a resposta ser registrada");

async function comAmbiente<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const v of Object.keys(vars)) delete process.env[v];
  }
}

test("pedido com um valor do cofre cujo primeiro Enter não vira turno: o Enter se repete e ele é entregue; para fora, só mascarado", async () => {
  const { s, id } = await comAmbiente({ FAKE_IGNORA_ENTER: "1" }, () => ociosa());
  let saida = "";
  s.on("terminal", (t: string) => (saida += t));
  s.enfileirarQuandoOcioso(`entre no painel com ${SEGREDO} e confira`);
  await esperarAte(() => prompts(id).length === 1, 15_000, "o Enter repetido virar turno");
  await esperarAte(() => s.pendentesDaFila().length === 0 && s.ultimaRespostaEm !== null, 10_000, "a entrega e a resposta");
  assert.equal(doCli(id).filter((l) => l.modo === "enter").length, 2);
  assert.equal(s.retidos.length, 0);
  await dormir(300);
  assert.equal(saida.includes(SEGREDO), false, "o evento do terminal sai mascarado");
  assert.equal(s.telaInteira().includes(SEGREDO), false, "o buffer do painel sai mascarado");
  assert.match(saida, /segredo oculto/);
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: pedido preso na caixa como incerto, sem nada na fila, vira fila travada com aReenviar; uma resposta posterior a desfaz`, async () => {
    const variavel = provedor === "codex" ? "FAKE_CODEX_IGNORE_ENTERS" : "FAKE_IGNORA_ENTER";
    const { s } = await comAmbiente({ [variavel]: "99" }, () => ociosa(provedor));
    s.enfileirarQuandoOcioso("pedido que fica na caixa");
    await esperarAte(() => s.filaTravada !== null, 20_000, "a trava");
    assert.equal(s.filaQuandoIdle.length, 0);
    assert.equal(s.filaTravada!.total, 1);
    assert.equal(s.filaTravada!.aReenviar, 1);
    s.turnoRespondido = s.promptsAceitos + 1;
    await esperarAte(() => s.filaTravada === null, 3_000, "a marca sair");
    const log = lerTexto(amb.logDoRunner);
    assert.match(log, /a marca de fila travada saiu .* sem nenhuma entrega confirmada/);
    assert.equal(log.includes("a fila voltou a andar"), false);
  });

  test(`${provedor}: só o turno que termina normal conta como resposta, e o tamanho da conversa é medido`, async () => {
    const { s } = await ociosa(provedor);
    assert.equal(s.ultimaRespostaEm, null);
    s.enfileirarQuandoOcioso("um pedido");
    await respondida(s);
    const antes = s.ultimaRespostaEm;
    if (provedor === "codex") {
      await esperarAte(() => (s.tamanhoDaConversa ?? 0) > 0, 8_000, "o tamanho do rollout");
    } else {
      // O Claude falso não grava transcript: o teste grava e o próximo idle mede.
      const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
      s.mudar({ status: "idle" });
      assert.equal(s.tamanhoDaConversa, fs.statSync(arquivo).size);
    }
    await dormir(50);
    if (provedor === "claude") {
      aplicarEvento(s, { event: "UserPromptSubmit" });
      aplicarEvento(s, { event: "StopFailure", error: "server_error" });
      assert.equal(s.estado.status, "idle");
      // Compactação: termina em idle pelo SessionStart, sem resposta nenhuma.
      aplicarEvento(s, { event: "PreCompact" });
      aplicarEvento(s, { event: "SessionStart", source: "compact" });
      await esperarAte(() => s.estado.status === "idle", 10_000, "o fim do compact");
    } else {
      process.env.FAKE_CODEX_ERRO_NO_TURNO = "1";
      s.parar("teste");
      await s.subir("retomar");
      delete process.env.FAKE_CODEX_ERRO_NO_TURNO;
      await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão voltar");
      const turnos = s.promptsAceitos;
      s.enfileirarQuandoOcioso("um pedido que dá erro");
      await esperarAte(() => s.promptsAceitos > turnos && s.estado.status === "idle", 25_000, "o turno com erro acabar");
      await dormir(2_500);
    }
    assert.equal(s.ultimaRespostaEm, antes);
  });
}

test("interrupção provada no transcript encerra o turno sem contar como resposta; no rollout, aborto e erro são anormais", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  const em = Date.now();
  fs.writeFileSync(arquivo, JSON.stringify({ type: "user", timestamp: new Date(em).toISOString(), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } }) + "\n");
  assert.equal(turnoEncerradoNoTranscript(id, 0, amb.claudeDir, em - 10).interrompido, true);
  const linha = (payload: Record<string, unknown>) => eventoDoRollout({ type: "event_msg", timestamp: new Date(em).toISOString(), payload });
  assert.equal(linha({ type: "task_complete", last_agent_message: "ok" })!.anormal, undefined);
  for (const fala of [undefined, null, "", "  \n", 3]) assert.equal(linha({ type: "task_complete", last_agent_message: fala })!.anormal, true, String(fala));
  for (const type of ["turn_aborted", "task_complete"]) assert.equal(linha({ type, turn_id: "t" })!.turno, "t");
  assert.equal(linha({ type: "turn_aborted" })!.anormal, true);
  assert.equal(linha({ type: "task_complete", error: { message: "x" } })!.anormal, true);
});

/** Processos de mentira no /proc, todos no grupo do CLI e nascidos junto com ele. */
function processosFalsos(pid: number, lista: Array<{ pid: string; pai: string | number; cmd: string }>): () => void {
  const real = fs.readFileSync;
  const listar = fs.readdirSync;
  const linha = String(real(`/proc/${pid}/stat`));
  const campos = linha.slice(linha.lastIndexOf(")") + 2).split(" ");
  const stat = (pai: string | number) => `1 (x) ${[campos[0], String(pai), String(pid), ...campos.slice(3)].join(" ")}`;
  (fs as { readdirSync: unknown }).readdirSync = (a: string, ...r: unknown[]) => {
    const l = (listar as (...x: unknown[]) => string[])(a, ...r);
    return a === "/proc" ? [...l, ...lista.map((p) => p.pid)] : l;
  };
  (fs as { readFileSync: unknown }).readFileSync = (a: string, ...r: unknown[]) => {
    for (const p of lista) {
      if (a === `/proc/${p.pid}/stat`) return stat(p.pai);
      if (a === `/proc/${p.pid}/cmdline`) return p.cmd;
    }
    return (real as (...x: unknown[]) => unknown)(a, ...r);
  };
  return () => {
    (fs as { readFileSync: unknown }).readFileSync = real;
    (fs as { readdirSync: unknown }).readdirSync = listar;
  };
}

test("servidor MCP aberto por npm exec e sh -c não segura o reinício; bash -c filho direto do CLI segura", async () => {
  const { s } = await ociosa();
  const pid = s.proc!.pid;
  const com = (lista: Parameters<typeof processosFalsos>[1]): boolean => {
    const desfazer = processosFalsos(pid, lista);
    try {
      return estaOcioso(s, false);
    } finally {
      desfazer();
    }
  };
  const mcp = [
    { pid: "999999901", pai: pid, cmd: "npm exec servidor-mcp\0" },
    { pid: "999999902", pai: "999999901", cmd: "sh\0-c\0servidor-mcp\0" },
  ];
  assert.equal(com(mcp), true);
  assert.equal(com([...mcp, { pid: "999999903", pai: pid, cmd: "/bin/bash\0-c\0backup\0" }]), false);
});

test("Codex instalado por npm: bash -lc filho do binário codex segura o reinício; o sh -c do MCP não", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => !!s.estado.sessionId && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 10_000, "o turno");
  // Os rollouts dos testes anteriores, na mesma CODEX_HOME, não contam como subagente deste terminal.
  s.spawnEm = Date.now();
  const pid = s.proc!.pid;
  const com = (lista: Parameters<typeof processosFalsos>[1]): boolean => {
    const desfazer = processosFalsos(pid, lista);
    try {
      return estaOcioso(s, false);
    } finally {
      desfazer();
    }
  };
  const base = [
    { pid: "999999911", pai: pid, cmd: "/usr/lib/codex/codex\0" },
    { pid: "999999912", pai: "999999911", cmd: "npm exec servidor-mcp\0" },
    { pid: "999999913", pai: "999999912", cmd: "sh\0-c\0servidor-mcp\0" },
  ];
  assert.equal(com(base), true);
  assert.equal(com([...base, { pid: "999999914", pai: "999999911", cmd: "bash\0-lc\0backup\0" }]), false);
});

test("POST /reiniciar e /revive: cada trava aceita e recusa, valor malformado é 400 e o card publica os campos", async () => {
  logarClaude(amb);
  const porta = await portaLivre();
  const gerente = new GerenteDeSessoes(lerDescritor(), porta);
  const servidor: http.Server = criarServidor(gerente);
  await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
  fechar.push(() => {
    gerente.pararTodas("fim do teste");
    servidor.closeAllConnections();
    servidor.close();
  });
  const s = gerente.principal;
  const req = async (metodo: string, rota: string) => {
    const r = await fetch(`http://127.0.0.1:${porta}/api/agents/${s.id}${rota}`, { method: metodo, headers: { Authorization: `Bearer ${TOKEN}` } });
    return { status: r.status, corpo: (await r.json()) as any };
  };
  const pronta = async () => {
    await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
    await dormir(300);
  };
  await s.subir("nova");
  await pronta();

  const card = (await req("GET", "")).corpo.data;
  assert.equal(card.ultimaRespostaEm, null);
  assert.equal(typeof card.ultimaSaidaEm, "number");
  assert.equal(card.tamanhoDaConversa, null);

  for (const acao of ["/reiniciar", "/revive"]) {
    for (const q of ["seFilaTravada=abc", "seMudoHa=-1", "seMudoHa=", "seOcioso=sim", "seOcioso=1&forcar=2"]) {
      const r = await req("POST", `${acao}?${q}`);
      assert.equal(r.status, 400, `${acao} ${q}`);
      assert.equal(r.corpo.code, "TRAVA_INVALIDA");
    }
    const pid = s.proc!.pid;
    assert.equal((await req("POST", `${acao}?seFilaTravada=1`)).corpo.code, "FILA_NAO_TRAVADA");
    assert.equal((await req("POST", `${acao}?seMudoHa=0`)).corpo.code, "NAO_ESTA_MUDO", "ocioso nunca é mudo");
    s.mudar({ status: "waiting_input", motivo: "permissao" });
    assert.equal((await req("POST", `${acao}?seMudoHa=0`)).status, 409, "esperando o dono nunca é mudo");
    s.mudar({ status: "working" });
    s.ultimaSaidaEm = Date.now();
    assert.equal((await req("POST", `${acao}?seMudoHa=600000`)).status, 409);
    assert.equal((await req("POST", `${acao}?seOcioso=1&forcar=1`)).corpo.code, "NAO_ESTA_OCIOSO");
    assert.equal(s.proc!.pid, pid, "recusado não para nada");

    s.ultimaSaidaEm = Date.now() - 700_000;
    s.ultimoEventoEm = Date.now() - 700_000;
    assert.equal((await req("POST", `${acao}?seMudoHa=600000`)).status < 300, true);
    await pronta();
    assert.notEqual(s.proc!.pid, pid);

    // Rascunho do dono no terminal: sem forcar não é ocioso o bastante; com forcar só importa estar idle e sem envio.
    s.escritaDeForaEm = Date.now();
    assert.equal((await req("POST", `${acao}?seOcioso=1`)).status, 409);
    const segundo = s.proc!.pid;
    // Mensagem digitada à espera do recibo: nem a força passa.
    const relogio = setTimeout(() => {}, 60_000);
    s.vigiaDoRecibo = relogio;
    assert.equal((await req("POST", `${acao}?seOcioso=1&forcar=1`)).corpo.code, "NAO_ESTA_OCIOSO");
    clearTimeout(relogio);
    s.vigiaDoRecibo = null;
    assert.equal((await req("POST", `${acao}?seOcioso=1&forcar=1`)).status < 300, true);
    await pronta();
    assert.notEqual(s.proc!.pid, segundo);
    const terceiro = s.proc!.pid;
    // Passada a janela de prontidão e sem rascunho neste terminal.
    s.spawnEm -= 60_000;
    s.escritaDeForaEm = 0;
    assert.equal((await req("POST", `${acao}?seOcioso=1`)).status < 300, true);
    await pronta();
    assert.notEqual(s.proc!.pid, terceiro);
  }

  // seFilaTravada: com um subagente aberto só passa com forcar=1.
  s.spawnEm -= 60_000;
  s.guardarEEmitir("\u001b[2J\u001b[Htela sem caixa\r\n");
  s.subagentesAtivos.set("sub", Date.now());
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada !== null || false, 120_000, "a trava");
  const desde = s.filaTravada!.desde;
  assert.equal((await req("POST", `/reiniciar?seFilaTravada=${desde}`)).status, 409);
  s.registrarEscritaDeFora("\u001b[A"); // o dono recuperou um pedido do histórico: nem a força passa
  assert.equal((await req("POST", `/reiniciar?seFilaTravada=${desde}&forcar=1`)).corpo.code, "FILA_NAO_TRAVADA");
  s.teclaDoDonoEm = Date.now() - 16 * 60_000; // rascunho largado
  assert.equal((await req("POST", `/reiniciar?seFilaTravada=${desde}&forcar=1`)).status, 202);

  s.mudar({ status: "working" });
  assert.equal(estaMudo(s, 3_600_000), false);
});

/** Tela sem caixa e um pedido na fila, até a trava ser publicada. */
async function travar(s: InstanceType<typeof Sessao>, texto = "") {
  s.guardarEEmitir("\u001b[2J\u001b[Htela sem caixa\r\n");
  if (texto) aoReceberDados(s, texto, s.mascaraAtual!);
  await dormir(200);
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada !== null, 20_000, "a trava");
  return s.filaTravada!;
}

/** O retrato em disco: cada linha é um rótulo fixo com um valor de um conjunto fechado. */
const RETRATO = [
  /^data: \d{4}-\d\d-\d\dT[\d:.]+Z$/,
  /^motor: (claude|codex)$/,
  /^status: idle$/,
  /^motivo: (aviso-enter|sem-caixa|caixa-vazia|caixa-com-texto|dialogo|tela-ilegivel)$/,
  /^total na fila: \d+$/,
  /^linha do cursor: (\d+|\?)$/,
  /^terminal: \d+x\d+$/,
  /^caixa reconhecida: (sim|não)$/,
  /^caixa vazia: (sim|não)$/,
  /^aviso de Enter: (sim|não)$/,
  /^diálogo: (sim|não)$/,
  /^linhas não vazias: \d+$/,
];

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: a captura da fila travada não leva nenhum texto da tela`, async () => {
    const { s } = await ociosa(provedor);
    const chave = "sk-proj-" + "Ab3dEf6hIj9k".repeat(5);
    const t = await travar(s, `conversa do cliente ${SEGREDO}\r\n│ ${chave.slice(0, 34)} │\r\n│ ${chave.slice(34)} │\r\n${"QUJDRA+/".repeat(8)}\r\n`);
    const linhas = lerTexto(t.captura!).trimEnd().split("\n");
    assert.equal(linhas.length, RETRATO.length);
    RETRATO.forEach((re, i) => assert.match(linhas[i]!, re));
    assert.ok(linhas.includes("caixa reconhecida: não"));
  });
}

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: seMudoHa sem forcar não mata subagente nem comando, e sem pedido na fila o turno precisa ter a idade`, async () => {
    const { s } = await ociosa(provedor);
    if (provedor === "codex") {
      // Sem um turno o Codex não tem conversa para conferir, e a trava não libera.
      s.enfileirarQuandoOcioso("um turno");
      await respondida(s);
      await esperarAte(() => !!s.estado.sessionId && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 10_000, "o turno");
    }
    s.spawnEm = Date.now();
    s.mudar({ status: "working" });
    s.ultimaSaidaEm = Date.now() - 700_000;
    s.ultimoEventoEm = Date.now() - 700_000;
    s.turnoComecouEm = Date.now() - 700_000;
    assert.equal(estaMudo(s, 600_000), true);
    s.subagentesAtivos.set("sub", Date.now());
    assert.equal(estaMudo(s, 600_000), false);
    assert.equal(estaMudo(s, 600_000, true), true);
    s.subagentesAtivos.clear();
    s.escritaDeForaEm = Date.now();
    assert.equal(estaMudo(s, 600_000), false, "pode haver um rascunho do dono no terminal");
    assert.equal(estaMudo(s, 600_000, true), true);
    s.escritaDeForaEm = 0;
    const desfazer = processosFalsos(s.proc!.pid, [{ pid: "999999921", pai: s.proc!.pid, cmd: "/bin/bash\0-lc\0backup\0" }]);
    try {
      assert.equal(estaMudo(s, 600_000), false);
      assert.equal(estaMudo(s, 600_000, true), true);
    } finally {
      desfazer();
    }
    s.enviosEmCurso++;
    assert.equal(estaMudo(s, 600_000, true), false, "envio em curso");
    s.enviosEmCurso--;
    s.soltandoFila = true;
    assert.equal(estaMudo(s, 600_000, true), false, "pedido da fila sendo digitado");
    s.soltandoFila = false;
    assert.equal(estaMudo(s, 600_000, true), true);
    s.turnoComecouEm = Date.now();
    assert.equal(estaMudo(s, 600_000, true), false, "turno novo e nada na fila");
    s.filaQuandoIdle.push({ texto: "esperando", em: Date.now() - 700_000 } as never);
    assert.equal(estaMudo(s, 600_000), true, "com pedido esperando, o que conta é o silêncio");
    s.filaQuandoIdle.length = 0;
  });
}

test("seEspera, seResposta e seConversa: valem com forcar=1, vêm antes das outras recusas; malformado é 400", async () => {
  logarClaude(amb);
  const porta = await portaLivre();
  const gerente = new GerenteDeSessoes(lerDescritor(), porta);
  const servidor: http.Server = criarServidor(gerente);
  await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
  fechar.push(() => {
    gerente.pararTodas("fim do teste");
    servidor.closeAllConnections();
    servidor.close();
  });
  const s = gerente.principal;
  const req = async (rota: string, metodo = "POST") => {
    const r = await fetch(`http://127.0.0.1:${porta}/api/agents/${s.id}${rota}`, { method: metodo, headers: { Authorization: `Bearer ${TOKEN}` } });
    return { status: r.status, corpo: (await r.json()) as any };
  };
  const pronta = async () => {
    await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
    await dormir(300);
  };
  await s.subir("nova");
  await pronta();
  for (const acao of ["/reiniciar", "/revive"]) {
    for (const q of ["seEspera=abc", "seEspera=123", "seEspera=", "seResposta=x", "seResposta=", "seConversa=", "seConversa=a%20b"]) {
      assert.equal((await req(`${acao}?${q}`)).corpo.code, "TRAVA_INVALIDA", q);
    }
    s.mudar({ status: "working" });
    s.ultimaSaidaEm = Date.now() - 700_000;
    s.ultimoEventoEm = Date.now() - 700_000;
    s.turnoComecouEm = Date.now() - 700_000;
    const em = Date.now() - 700_000;
    // Dois pedidos no mesmo milissegundo: só o id os separa.
    s.filaQuandoIdle.length = 0;
    s.retidos.length = 0;
    s.filaQuandoIdle.push({ id: "0000000a", texto: "esperando", em } as never, { id: "0000000b", texto: "outro", em } as never);
    assert.deepEqual((await req("", "GET")).corpo.data.naFila.map((x: any) => x.id), ["0000000a", "0000000b"]);
    s.filaQuandoIdle.shift();
    s.ultimaRespostaEm = 1234;
    const sid = s.estado.conversa;
    const pid = s.proc!.pid;
    const casos: Array<[string, string]> = [
      ["seEspera=0000000a", "PEDIDO_JA_SAIU"],
      ["seMudoHa=600000&forcar=1&seEspera=0000000a", "PEDIDO_JA_SAIU"],
      ["seFilaTravada=1&seEspera=0000000a", "PEDIDO_JA_SAIU"],
      ["seResposta=0&forcar=1", "JA_RESPONDEU"],
      ["seFilaTravada=1&seEspera=0000000a&seResposta=1233", "JA_RESPONDEU"],
      ["seConversa=outra&forcar=1", "CONVERSA_MUDOU"],
      ["seOcioso=1&seResposta=0&seConversa=outra", "CONVERSA_MUDOU"],
      [`seMudoHa=999999999&seEspera=0000000b&seResposta=1234&seConversa=${sid}`, "NAO_ESTA_MUDO"],
    ];
    for (const [q, code] of casos) {
      const r = await req(`${acao}?${q}`);
      assert.equal(r.status, 409, `${acao} ${q}`);
      assert.equal(r.corpo.code, code, `${acao} ${q}`);
    }
    assert.equal(s.proc!.pid, pid);
    assert.equal((await req(`${acao}?seMudoHa=600000&forcar=1&seEspera=0000000b&seResposta=1234&seConversa=${sid}`)).status < 300, true);
    s.filaQuandoIdle.length = 0;
    s.ultimaRespostaEm = null;
    await pronta();
    assert.equal((await req(`${acao}?seResposta=0&seConversa=${s.estado.conversa}`)).status < 300, true, "null vale como 0");
    await pronta();
  }
});

test("claude: transcript só com o pedido, vazio ou de um turno anterior não conta como resposta", async () => {
  const { s } = await ociosa();
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  const velho = JSON.stringify({ type: "assistant", timestamp: new Date(Date.now() - 3_600_000).toISOString(), message: { role: "assistant", content: [] } }) + "\n";
  for (const conteudo of ["", null, velho]) {
    if (conteudo !== null) fs.writeFileSync(arquivo, conteudo);
    else gravarTranscriptDoClaude(s.estado.sessionId!);
    s.respostaPendente = true;
    registrarResposta(s);
    assert.equal(s.ultimaRespostaEm, null);
    assert.notEqual(s.releituraDaResposta, null, "relê antes de desistir");
    s.respostaPendente = false;
  }
});

function doRollout(s: InstanceType<typeof Sessao>, type: string, turn_id?: string, fala: string | null = "ok") {
  const payload = { type, ...(turn_id ? { turn_id } : {}), ...(type === "task_complete" ? { last_agent_message: fala } : {}) };
  const e = eventoDoRollout({ type: "event_msg", timestamp: new Date().toISOString(), payload })!;
  aplicarEvento(s, { event: e.evento, ...(e.turno ? { turnoId: e.turno } : {}), ...(e.evento === "Stop" ? { fimNormal: !e.anormal, fimEm: e.em } : {}) });
}

test("codex: o fim de outro turno é ignorado por inteiro; só o do turno aberto, com texto, prova resposta", async () => {
  const { s } = await ociosa("codex");
  const fim = () => dormir(STOP_CONFIRM_MS + 500);
  doRollout(s, "task_started", "turno-2");
  doRollout(s, "task_complete", "turno-1");
  s.filaQuandoIdle.push({ id: "0000000e", texto: "esperando", em: Date.now() });
  await fim();
  assert.equal(s.estado.status, "working", "o turno aberto segue");
  assert.equal(s.filaQuandoIdle.length, 1, "a fila não saiu");
  s.filaQuandoIdle.length = 0;
  // Sem texto, ou sem `turn_id` num dos dois ou nos dois: libera o estado e não prova.
  for (const [comeco, termino, fala] of [["a", "a", null], ["a", undefined, "ok"], [undefined, "a", "ok"], [undefined, undefined, "ok"]] as const) {
    doRollout(s, "task_started", comeco);
    doRollout(s, "task_complete", termino, fala);
    await fim();
    assert.equal(s.estado.status, "idle");
    assert.equal(s.ultimaRespostaEm, null, `${comeco}/${termino}/${fala}`);
  }
  // Sem começo conhecido (o turno já tinha sido fechado): libera e não prova.
  s.mudar({ status: "working" });
  doRollout(s, "task_complete", "perdido");
  await fim();
  assert.equal(s.estado.status, "idle");
  assert.equal(s.ultimaRespostaEm, null);
  // O fim sem `turn_id` não apaga o do turno aberto: o fim dele, depois, ainda prova.
  doRollout(s, "task_started", "turno-3");
  doRollout(s, "task_complete");
  doRollout(s, "task_complete", "turno-3");
  await respondida(s);
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: resposta de um turno anterior à tentativa de entrega não esconde o pedido retido`, async () => {
    const variavel = provedor === "codex" ? "FAKE_CODEX_IGNORE_ENTERS" : "FAKE_IGNORA_ENTER";
    const { s } = await comAmbiente({ [variavel]: "99" }, () => ociosa(provedor));
    if (provedor === "codex") doRollout(s, "task_started", "turno-a");
    else aplicarEvento(s, { event: "UserPromptSubmit" });
    s.enfileirarQuandoOcioso("pedido que fica na caixa");
    await dormir(20);
    // O turno que já estava aberto responde depois de o pedido entrar na fila, e antes de ele ser digitado.
    if (provedor === "codex") doRollout(s, "task_complete", "turno-a");
    else {
      fs.writeFileSync(gravarTranscriptDoClaude(s.estado.sessionId!), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }) + "\n");
      aplicarEvento(s, { event: "Stop" });
    }
    await respondida(s);
    // No Codex, as três tentativas iniciais e a verificação final consomem até 12 s só à espera do recibo.
    await esperarAte(() => s.filaTravada !== null, 60_000, "a trava");
    assert.equal(s.filaTravada!.aReenviar, 1);
  });
}

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: pedido já digitado e sem recibo ainda conta como esperando para seMudoHa e seEspera`, async () => {
    const { s } = await ociosa(provedor);
    if (provedor === "codex") {
      s.enfileirarQuandoOcioso("um turno");
      await respondida(s);
      await esperarAte(() => !!s.estado.sessionId && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 10_000, "o turno");
    }
    s.spawnEm = Date.now();
    s.mudar({ status: "working" });
    s.ultimaSaidaEm = Date.now() - 700_000;
    s.ultimoEventoEm = Date.now() - 700_000;
    s.turnoComecouEm = Date.now();
    const em = Date.now() - 700_000;
    s.semRecibo.push({ item: { id: "0000000c", texto: "digitado", em }, promptsAntes: s.promptsAceitos, aguardando: true, enterEscrito: true, interrompido: false });
    try {
      assert.equal(s.pedidosAEspera()[0]!.em, em, "é o que o card publica em naFila");
      assert.equal(estaMudo(s, 600_000), true);
      assert.equal(aindaEspera(s, "0000000c"), true);
      assert.equal(aindaEspera(s, "0000000d"), false);
    } finally {
      s.semRecibo.length = 0;
    }
  });
}

test("claude: turno novo logo depois do Stop não apaga a resposta do anterior; turno devolvido pela trava não prova", async () => {
  const { s } = await ociosa();
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  const linha = (type: string, em: number) =>
    JSON.stringify({ type, timestamp: new Date(em).toISOString(), message: { role: type, content: [{ type: "text", text: "ok" }] } }) + "\n";
  const turno = async (fim: () => void, depois: () => void = () => {}) => {
    s.ultimaRespostaEm = null;
    aplicarEvento(s, { event: "UserPromptSubmit" });
    await dormir(20);
    const em = Date.now();
    fs.writeFileSync(arquivo, linha("assistant", em));
    fim();
    await dormir(20);
    // O pedido seguinte já está gravado quando o evento dele chega.
    fs.appendFileSync(arquivo, linha("user", Date.now()));
    depois();
    aplicarEvento(s, { event: "UserPromptSubmit" });
    return em;
  };
  const stop = () => void aplicarEvento(s, { event: "Stop" });
  // Recusa no lugar da resposta: o erro do turno anterior também não se perde.
  await turno(() => {
    const recusa = JSON.parse(fs.readFileSync(arquivo, "utf8"));
    recusa.message.stop_reason = "refusal";
    fs.writeFileSync(arquivo, JSON.stringify(recusa) + "\n");
    stop();
  });
  assert.equal(s.ultimaRespostaEm, null);
  assert.equal(s.ultimoErro?.categoria, "outro");
  const em = await turno(stop);
  assert.equal(s.ultimoErro, null);
  assert.equal(s.ultimaRespostaEm, em);
  assert.equal(s.turnoRespondido, s.promptsAceitos - 1);
  assert.equal(s.estado.status, "working");

  // Transcript ainda incompleto na hora: a releitura vale para o turno anterior.
  let inteiro = "";
  const outro = await turno(stop, () => {
    inteiro = fs.readFileSync(arquivo, "utf8");
    fs.writeFileSync(arquivo, inteiro.slice(0, 20));
  });
  assert.equal(s.ultimaRespostaEm, null);
  // O turno seguinte já falhou quando a resposta deste é lida: ficam as duas coisas.
  const erro = { categoria: "limite" as const, em: outro + 60_000 };
  s.ultimoErro = erro;
  fs.writeFileSync(arquivo, inteiro);
  await respondida(s);
  assert.equal(s.ultimaRespostaEm, outro);
  assert.equal(s.ultimoErro, erro);
  s.ultimoErro = null;

  await turno(() => {
    stop();
    aplicarEvento(s, { event: "StopBloqueado" });
  });
  await dormir(700);
  assert.equal(s.ultimaRespostaEm, null);
});

test("claude: transcript inconclusivo não conta como resposta; a releitura conta quando ele fica legível, no mesmo turno", async () => {
  const { s } = await ociosa();
  const sid = s.estado.sessionId!;
  const arquivo = gravarTranscriptDoClaude(sid);
  const normal = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }) + "\n";
  const fim = () => {
    s.respostaPendente = true;
    registrarResposta(s);
  };

  // Última linha pela metade, que se completa depois.
  fs.writeFileSync(arquivo, normal.slice(0, 20));
  fim();
  assert.equal(s.ultimaRespostaEm, null);
  await dormir(700);
  assert.equal(s.ultimaRespostaEm, null);
  fs.writeFileSync(arquivo, normal);
  await respondida(s);
  assert.equal(s.ultimaRespostaEm, Date.parse(JSON.parse(normal).timestamp), "vale o horário do registro");

  // Arquivo ausente e outro turno no meio: a releitura não vale mais.
  s.ultimaRespostaEm = null;
  fs.rmSync(arquivo);
  fim();
  s.turnoComecouEm = Date.now();
  fs.writeFileSync(arquivo, normal);
  await dormir(900);
  assert.equal(s.ultimaRespostaEm, null);

  // Esgotadas as releituras, só o log.
  fs.rmSync(arquivo);
  fim();
  await esperarAte(() => !s.respostaPendente, 8_000, "as releituras acabarem");
  assert.equal(s.ultimaRespostaEm, null);
  assert.match(lerTexto(amb.logDoRunner), /não vou contar como resposta/);

  // Parar limpa o relógio.
  fim();
  assert.notEqual(s.releituraDaResposta, null);
  s.parar("teste");
  assert.equal(s.releituraDaResposta, null);
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: POST /input com travas recusa com 409 sem escrever nem enfileirar, inclusive entre a rota e o primeiro byte`, async () => {
    const { s, id } = await ociosa(provedor);
    const escritas = s.entradasManuais;
    const req = await servir(s);
    assert.equal((await req("?seOcioso=1", { text: "sonda", injectWhenIdle: true })).corpo.code, "TRAVA_INVALIDA");
    for (const corpo of [{ text: "sonda" }, { text: "s", submit: false }]) {
      assert.equal((await req("?seOcioso=sim", corpo)).corpo.code, "TRAVA_INVALIDA");
      for (const [q, code] of [["?seConversa=outra", "CONVERSA_MUDOU"], ["?seResposta=5", "JA_RESPONDEU"], ["?seMudoHa=0", "NAO_ESTA_MUDO"]]) {
        const r = await req(q!, corpo);
        assert.equal(r.status, 409, q);
        assert.equal(r.corpo.code, code);
      }
      // Digitação suspensa, pedido esperando ou envio em curso: recusa na hora, sem esperar o envio acabar.
      const tela = s.telaAtualSincronizada;
      s.telaAtualSincronizada = async () => "sem caixa";
      s.telaAtual = () => "sem caixa";
      s.digitacaoSuspensaEm = Date.now();
      assert.equal((await req("?seOcioso=1", corpo)).corpo.code, "NAO_ESTA_OCIOSO");
      s.digitacaoSuspensaEm = null;
      s.telaAtualSincronizada = tela;
      delete (s as { telaAtual?: unknown }).telaAtual;
      s.filaQuandoIdle.push({ id: "0000000f", texto: "na frente", em: Date.now() });
      assert.equal((await req("?seOcioso=1", corpo)).corpo.code, "NAO_ESTA_OCIOSO");
      s.filaQuandoIdle.length = 0;
      s.enviosEmCurso += 1;
      const antes = Date.now();
      assert.equal((await req("?seOcioso=1", corpo)).corpo.code, "NAO_ESTA_OCIOSO");
      assert.ok(Date.now() - antes < 3_000, "não espera o envio em curso");
      s.enviosEmCurso -= 1;
    }
    assert.equal(s.filaQuandoIdle.length, 0);
    assert.equal(s.entradasManuais, escritas);
    // A conversa muda depois de a rota aceitar o pedido, enquanto a tela é lida para o primeiro byte.
    const original = s.telaAtualSincronizada.bind(s);
    let mudou = false;
    s.telaAtualSincronizada = async () => {
      if (!mudou) s.ultimaRespostaEm = 7;
      mudou = true;
      return original();
    };
    const r = await req("?seOcioso=1&seResposta=0", { text: "sonda que não pode sair" });
    s.telaAtualSincronizada = original;
    assert.equal(mudou, true);
    assert.equal(r.status, 409);
    assert.equal(r.corpo.code, "JA_RESPONDEU");
    assert.equal(s.entradasManuais, escritas);
    // Valendo, o texto sai: o próprio envio não conta como trabalho em andamento.
    const ok = await req(`?seOcioso=1&seResposta=7&seConversa=${s.estado.conversa}`, { text: "sonda que sai" });
    assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
    await esperarAte(() => prompts(id).includes("sonda que sai"), 10_000, "o texto virar turno");
    assert.equal(prompts(id).includes("sonda que não pode sair"), false);
  });
}

/** O servidor do runner só com esta sessão. */
async function servir(s: InstanceType<typeof Sessao>) {
  const gerente = { principal: s, todas: () => [s], porId: () => s, aoNovaSessao: () => {}, idsAtendidos: () => [s.id], paralelas: () => [] };
  const porta = await portaLivre();
  const servidor: http.Server = criarServidor(gerente as never);
  await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
  fechar.push(() => {
    servidor.closeAllConnections();
    servidor.close();
  });
  const chamar = async (q: string, corpo: Record<string, unknown> | null, rota = "/input") => {
    const r = await fetch(`http://127.0.0.1:${porta}/api/agents/${s.id}${rota}${q}`, { method: corpo ? "POST" : "GET", headers: { Authorization: `Bearer ${TOKEN}` }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });
    return { status: r.status, corpo: (await r.json()) as any };
  };
  return Object.assign(chamar, { base: `http://127.0.0.1:${porta}` });
}

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: a sonda como primeira mensagem depois de /revive entra e prova resposta`, async () => {
    const { s, id } = await ociosa(provedor);
    const req = await servir(s);
    assert.equal((await req("", {}, "/revive")).status, 200);
    await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão nova ficar ociosa");
    await dormir(300);
    assert.equal(s.ultimaRespostaEm, null);
    // O card tem `conversa` nos dois motores, mesmo no Codex ainda sem sessionId.
    const sid = s.estado.sessionId;
    assert.equal(!!sid, provedor === "claude");
    if (provedor === "claude") gravarTranscriptDaResposta(sid!);
    const r = await req(`?seOcioso=1&seResposta=0&seConversa=${s.estado.conversa}`, { text: "sonda depois do revive" });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    await esperarAte(() => prompts(id).includes("sonda depois do revive"), 10_000, "a sonda virar turno");
    await respondida(s);
  });
}

function gravarTranscriptDaResposta(sessionId: string): void {
  const linha = { type: "assistant", timestamp: new Date(Date.now() + 1_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
  fs.writeFileSync(gravarTranscriptDoClaude(sessionId), JSON.stringify(linha) + "\n");
}

test("codex: a sonda com travas não responde o diálogo de confiança: nenhuma tecla, 409", async () => {
  const { s } = await ociosa("codex");
  const req = await servir(s);
  s.guardarEEmitir("\u001b[2J\u001b[HTrust this folder?\r\n  \u203a 1. Trust and continue\r\n    2. Quit\r\n");
  const escritas = s.entradasManuais;
  const r = await req("?seOcioso=1&seResposta=0", { text: "sonda no diálogo" });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(s.entradasManuais, escritas);
});

test("o card publica em `emUso` o provedor do último spawn, mesmo trocado pelo provedor.json", async () => {
  const { s } = await ociosa("claude");
  const req = await servir(s);
  const emUso = async () => (await req("", null, "")).corpo.data.emUso;
  assert.deepEqual(await emUso(), { provedor: "claude", auth: "assinatura" });
  logarCodex(amb);
  gravarProvedorJson(s.arquivoDoProvedor(), { provedor: "codex", auth: "assinatura", modelo: "" } as never);
  assert.deepEqual(await emUso(), { provedor: "claude", auth: "assinatura" }, "só o spawn muda");
  assert.equal((await req("", {}, "/revive")).status, 200);
  assert.deepEqual(await emUso(), { provedor: "codex", auth: "assinatura" });
  assert.equal(s.descritor.config.provider, "local-cli");
  // O modo `token` sai como está na escolha: quem vigia só consulta o login local quando é `assinatura`.
  gravarProvedorJson(s.arquivoDoProvedor(), { provedor: "claude", auth: "token", modelo: "" });
  await comAmbiente({ CLAUDE_CODE_OAUTH_TOKEN: "oauth-de-teste" }, async () => assert.equal((await req("", {}, "/revive")).status, 200));
  assert.deepEqual(await emUso(), { provedor: "claude", auth: "token" });
  const nova = new Sessao({ id: "vig-sem-spawn", slug: "vig-sem-spawn", config: s.descritor.config as never }, 1, { arquivoDeEstado: path.join(amb.estado, "vig-sem-spawn", "runner-state.json") } as never);
  assert.equal(nova.emUso, null);
});

test("codex: conversa trocada por dentro zera o tamanho e passa a acompanhar o rollout do id novo", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && (s.tamanhoDaConversa ?? 0) > 0, 10_000, "o tamanho de A");
  const deA = s.rolloutAtual!;
  const b = "22222222-3333-4444-8555-666666666666";
  const deB = path.join(path.dirname(deA), `rollout-2026-01-01T00-00-00-${b}.jsonl`);
  const linha = (payload: Record<string, unknown>) => JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload }) + "\n";
  fs.writeFileSync(deB, linha({ type: "task_started", turn_id: "antigo" }) + linha({ type: "task_complete", turn_id: "antigo", last_agent_message: "velha" }));
  s.ultimaRespostaEm = null;
  const turnos = s.promptsAceitos;
  // O `notify` é quem conta a troca (o dono deu /resume no terminal).
  aplicarEvento(s, { event: "Stop", sessionId: b });
  assert.equal(s.tamanhoDaConversa, null, "o tamanho de A não vale para B");
  await esperarAte(() => s.rolloutAtual === deB, 8_000, "o vínculo com B");
  await dormir(2_500);
  assert.equal(s.promptsAceitos, turnos, "o que já estava em B não vira turno de novo");
  assert.equal(s.tamanhoDaConversa === null || s.tamanhoDaConversa === fs.statSync(deB).size, true);
  fs.appendFileSync(deB, linha({ type: "task_started", turn_id: "novo" }) + linha({ type: "task_complete", turn_id: "novo", last_agent_message: "ok" }));
  await respondida(s);
  await esperarAte(() => s.tamanhoDaConversa === fs.statSync(deB).size, 8_000, "o tamanho de B");
});

/** A caixa do Claude com o miolo dado em bytes, o cursor na linha dela. */
const caixaComBytes = (miolo: string) => `\u001b[2J\u001b[H${"─".repeat(120)}\r\n❯ ${miolo}\r\n${"─".repeat(120)}\r\n? for shortcuts\r\n\u001b[3A\u001b[3G`;
/** Os bytes do Claude Code 2.1.296 num agente recém-criado: cursor inverso na 1ª letra da sugestão, o resto esmaecido. */
const SUGESTAO = `\u001b[7mT\u001b[27m\u001b[2mry \u001b[7G"write a test for <filepath>"\u001b[22m`;

test("claude: a sugestão da caixa vazia com o cursor na 1ª letra é caixa vazia; texto do dono não é", async () => {
  const { s, id } = await ociosa();
  const vazia = async (miolo: string): Promise<boolean> => {
    s.guardarEEmitir(caixaComBytes(miolo));
    return caixaVaziaNaTela(await s.telaAtualSincronizada(), s.contextoDaTela());
  };
  assert.equal(await vazia("\u001b[7mT\u001b[27mry"), false, "o dono digitou Try, cursor sobre o T");
  assert.equal(await vazia("/re\u001b[7ms\u001b[27m\u001b[2mume\u001b[22m"), false, "/re com o fantasma depois");
  assert.equal(await vazia("\u001b[7ma\u001b[27m"), false, "uma letra só sob o cursor");
  assert.equal(await vazia(SUGESTAO), true);
  assert.equal(await s.digitarEEnviar("pedido com a sugestão na caixa"), true);
  await esperarAte(() => prompts(id).includes("pedido com a sugestão na caixa"), 10_000, "o texto virar turno");
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: a conversa muda com conversa nova, usa o id de conversaNova, e retomar a mesma o ignora`, async () => {
    const { s } = await ociosa(provedor);
    const req = await servir(s);
    const card = async () => (await req("", null, "")).corpo.data;
    const primeira = (await card()).conversa as string;
    assert.match(primeira, /^[a-z0-9-]{8,40}$/);
    for (const rota of ["/reiniciar", "/revive", "/resume"]) {
      for (const ruim of ["curta", "MAIUSCULA-1234", "a".repeat(41), ""]) {
        const r = await req(`?conversaNova=${ruim}`, {}, rota);
        assert.equal(r.status, 400, `${rota} ${ruim}`);
        assert.equal(r.corpo.code, "TRAVA_INVALIDA");
      }
    }
    const pronta = async () => {
      await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
      await dormir(300);
    };
    // Codex sem turno nenhum: não há sessionId, e o reinício abre outra conversa com o id pedido.
    // Claude sem transcript: o "retomar" vira "nova" e também usa o id.
    const r = await req("?conversaNova=pedida-pelo-vigia-1", {}, "/reiniciar");
    assert.equal(r.status, 202);
    assert.equal(r.corpo.data.conversa, "pedida-pelo-vigia-1");
    await pronta();
    const revive = await req("?conversaNova=pedida-pelo-vigia-2", {}, "/revive");
    assert.equal(revive.corpo.data.conversa, "pedida-pelo-vigia-2");
    await pronta();
    assert.equal(lerTexto(s.arquivoDeEstado).includes("pedida-pelo-vigia-2"), true, "gravada junto do sessionId");

    // Retomar a mesma conversa: o parâmetro é ignorado. Codex: o id descoberto no 1º turno também não a muda.
    s.enfileirarQuandoOcioso("um turno");
    await esperarAte(() => s.ultimaRespostaEm !== null && !!s.estado.sessionId && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 40_000, "o turno");
    assert.equal(s.estado.conversa, "pedida-pelo-vigia-2");
    if (provedor === "claude") gravarTranscriptDaResposta(s.estado.sessionId!);
    for (const rota of ["/reiniciar", "/resume"]) {
      const mesma = await req("?conversaNova=ignorada-123", {}, rota);
      assert.equal(mesma.corpo.data.conversa, "pedida-pelo-vigia-2", rota);
      await pronta();
    }

    // Por dentro: outro id, ou nenhum, é outra conversa.
    s.respostaPendente = true;
    s.turnoDoRollout = "aberto";
    s.mudar({ sessionId: "33333333-3333-4444-8555-666666666666" });
    const outra = s.estado.conversa;
    assert.notEqual(outra, "pedida-pelo-vigia-2");
    assert.equal(s.respostaPendente, false);
    assert.equal(s.turnoDoRollout, null);
    assert.equal(s.tamanhoDaConversa, null);
    s.mudar({ sessionId: null });
    assert.notEqual(s.estado.conversa, outra);
    const semId = s.estado.conversa;
    s.mudar({ sessionId: "44444444-3333-4444-8555-666666666666" });
    assert.equal(s.estado.conversa, semId, "null para id é a mesma conversa");
  });

  test(`${provedor}: o hook que chega por HTTP com fimNormal e turnoId não prova resposta`, async () => {
    const { s } = await ociosa(provedor);
    const req = await servir(s);
    const hook = (event: string) =>
      fetch(req.base + "/api/agent-hook", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ agentId: s.id, nonce: s.nonce, event, fimNormal: true, turnoId: "forjado" }) });
    await hook("UserPromptSubmit");
    assert.equal(s.turnoDoRollout, null);
    s.turnoDoRollout = provedor === "codex" ? "forjado" : null;
    await hook("Stop");
    await dormir(STOP_CONFIRM_MS + 500);
    assert.equal(s.ultimaRespostaEm, null);
  });

  test(`${provedor}: /input com trava não combina com injectWhenIdle e, sem terminal, é 409 NO_PTY sem acordar`, async () => {
    const { s } = await ociosa(provedor);
    const req = await servir(s);
    const q = `?seConversa=${s.estado.conversa}`;
    const adiado = await req(q, { text: "x", injectWhenIdle: true });
    assert.equal(adiado.status, 400);
    assert.equal(adiado.corpo.code, "TRAVA_INVALIDA");
    s.parar("teste");
    // Paralela dormindo: sem a recusa, o pedido a acordaria.
    (s as { papel: string }).papel = "paralela";
    const semPty = await req(q, { text: "x" });
    assert.equal(semPty.status, 409);
    assert.equal(semPty.corpo.code, "NO_PTY");
    assert.equal(s.temPtyVivo(), false);
    assert.equal(s.filaQuandoIdle.length, 0);
  });
}

test("claude: recusa e mensagem sintética com texto não provam resposta", () => {
  const id = "55555555-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  for (const extra of [{ stop_reason: "refusal" }, { model: "<synthetic>" }]) {
    const linha = { type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "não posso" }], ...extra } };
    fs.writeFileSync(arquivo, JSON.stringify(linha) + "\n");
    assert.equal(respostaNoFimDoTranscript(id, 0, amb.claudeDir).estado, "erro", JSON.stringify(extra));
  }
});

test("codex: o lote do rollout lido antes de a conversa mudar é descartado", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  await dormir(1_500);
  const deA = s.rolloutAtual!;
  const turnos = s.promptsAceitos;
  const abrir = fs.promises.open;
  let trocou = false;
  // Entre o começo da leitura e a entrega do lote o dono troca de conversa.
  (fs.promises as { open: unknown }).open = async (a: string, ...r: unknown[]) => {
    const fd = await (abrir as (...x: unknown[]) => Promise<unknown>)(a, ...r);
    if (a === deA && !trocou) {
      trocou = true;
      s.mudar({ sessionId: "66666666-3333-4444-8555-666666666666" });
    }
    return fd;
  };
  try {
    fs.appendFileSync(deA, JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "task_started", turn_id: "velho" } }) + "\n");
    await esperarAte(() => trocou, 5_000, "a leitura");
    await dormir(500);
  } finally {
    (fs.promises as { open: unknown }).open = abrir;
  }
  assert.equal(s.promptsAceitos, turnos);
  assert.equal(s.turnoDoRollout, null);
});

const linhaDeResposta = (quando: number) =>
  JSON.stringify({ type: "assistant", timestamp: new Date(quando).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }) + "\n";

test("claude: o horário da prova é o do registro, dois Stops do mesmo turno repetem, e a troca de conversa zera prova e erro", async () => {
  const { s } = await ociosa();
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  const quando = Date.now() - 1_234;
  fs.writeFileSync(arquivo, linhaDeResposta(quando));
  for (let i = 0; i < 2; i++) {
    aplicarEvento(s, { event: "Stop" });
    await dormir(STOP_CONFIRM_MS + 500);
    assert.equal(s.ultimaRespostaEm, quando, `Stop ${i + 1}`);
  }
  aplicarEvento(s, { event: "StopFailure", error: "rate_limit" });
  assert.notEqual(s.ultimoErro, null);
  s.mudar({ sessionId: "77777777-3333-4444-8555-666666666666" });
  assert.equal(s.ultimaRespostaEm, null);
  assert.equal(s.ultimoErro, null);
});

test("claude: o StopFailure vira ultimoErro no card, só com a categoria, e uma resposta normal o apaga", async () => {
  const { s } = await ociosa();
  const req = await servir(s);
  for (const [error, categoria] of [["rate_limit", "limite"], ["server_error", "sobrecarga"], ["oauth_org_not_allowed", "outro"], ["desconhecido", "outro"]] as const) {
    const antes = Date.now();
    aplicarEvento(s, { event: "StopFailure", error, lastAssistantMessage: "texto do provedor" });
    assert.deepEqual(Object.keys(s.ultimoErro!), ["categoria", "em"]);
    assert.equal(s.ultimoErro!.categoria, categoria, error);
    assert.ok(s.ultimoErro!.em >= antes);
  }
  const card = (await req("", null, "")).corpo;
  assert.equal((card.data ?? card).ultimoErro.categoria, "outro");
  fs.writeFileSync(gravarTranscriptDoClaude(s.estado.sessionId!), linhaDeResposta(Date.now()));
  s.respostaPendente = true;
  registrarResposta(s);
  assert.equal(s.ultimoErro, null);
  // Por último: login expirado trava o agente.
  aplicarEvento(s, { event: "StopFailure", error: "authentication_failed" });
  assert.equal(s.ultimoErro!.categoria, "login");
});

test("codex: o erro terminal do rollout vira ultimoErro por categoria, a prova leva o horário do task_complete e apaga o erro", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  const gravar = (payload: Record<string, unknown>, quando = Date.now()) => {
    fs.appendFileSync(s.rolloutAtual!, JSON.stringify({ timestamp: new Date(quando).toISOString(), type: "event_msg", payload }) + "\n");
    return quando;
  };
  for (const [info, categoria] of [["usage_limit_exceeded", "limite"], ["server_overloaded", "sobrecarga"], ["other", "outro"],
    [{ http_connection_failed: { http_status_code: 429 } }, "limite"], [{ http_connection_failed: { http_status_code: 503 } }, "sobrecarga"],
    [{ http_connection_failed: { http_status_code: 400 } }, "outro"]] as const) {
    const turno = JSON.stringify(info);
    gravar({ type: "task_started", turn_id: turno });
    const em = gravar({ type: "task_complete", turn_id: turno, error: { message: "falhou", codex_error_info: info } });
    await esperarAte(() => s.ultimoErro?.em === em, 10_000, turno);
    assert.equal(s.ultimoErro!.categoria, categoria, turno);
  }
  gravar({ type: "task_started", turn_id: "bom" });
  const quando = gravar({ type: "task_complete", turn_id: "bom", last_agent_message: "ok" }, Date.now() + 7);
  await esperarAte(() => s.ultimaRespostaEm === quando, 10_000, "a resposta");
  assert.equal(s.ultimoErro, null);
});

const gravado = (s: InstanceType<typeof Sessao>) => JSON.parse(fs.readFileSync(s.arquivoDeEstado, "utf8")) as Record<string, any>;

/** O serviço do runner reiniciado: outra Sessao sobre o mesmo arquivo de estado. */
function reiniciada(s: InstanceType<typeof Sessao>): InstanceType<typeof Sessao> {
  s.parar("o serviço reiniciou");
  const nova = new Sessao(s.descritor, 1, { arquivoDeEstado: s.arquivoDeEstado, pastaDeEstado: path.dirname(s.arquivoDeEstado), ...RAPIDO } as never);
  abertas.push(nova);
  return nova;
}

test("claude: /resume logo depois do Stop: o card volta a idle e a fila sai, sem prova para a conversa retomada", async () => {
  const { s, id } = await ociosa();
  aplicarEvento(s, { event: "UserPromptSubmit" });
  aplicarEvento(s, { event: "Stop" });
  s.mudar({ sessionId: "88888888-3333-4444-8555-666666666666" });
  assert.equal(s.estado.status, "working");
  await esperarAte(() => s.estado.status === "idle", STOP_CONFIRM_MS + 3_000, "voltar a idle");
  assert.equal(s.ultimaRespostaEm, null);
  s.enfileirarQuandoOcioso("na conversa retomada");
  await esperarAte(() => prompts(id).includes("na conversa retomada"), 15_000, "a fila sair");
});

test("codex: conversa antiga retomada por dentro, fora dos dias recentes, tem o rollout achado e a resposta conta", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  const antiga = "99999999-3333-4444-8555-666666666666";
  const sessoes = path.join(amb.codexHome, "sessions");
  const pasta = path.join(sessoes, "2020", "01", "01");
  fs.mkdirSync(pasta, { recursive: true });
  for (let d = 1; d <= 50; d++) fs.mkdirSync(path.join(sessoes, "2025", "01", String(d).padStart(2, "0")), { recursive: true });
  const arquivo = path.join(pasta, `rollout-2020-01-01T00-00-00-${antiga}.jsonl`);
  const linha = (tipo: string, payload: object, em: number) => JSON.stringify({ timestamp: new Date(em).toISOString(), type: tipo, payload }) + "\n";
  fs.writeFileSync(arquivo, linha("session_meta", { id: antiga, cwd: "/", timestamp: "2020-01-01T00:00:00.000Z" }, Date.parse("2020-01-01T00:00:00Z")));
  s.mudar({ sessionId: antiga });
  await esperarAte(() => s.rolloutAtual === arquivo, 10_000, "o rollout antigo");
  await dormir(1_500);
  const quando = Date.now();
  fs.appendFileSync(arquivo, linha("event_msg", { type: "task_started", turn_id: "x" }, quando - 1) + linha("event_msg", { type: "task_complete", turn_id: "x", last_agent_message: "ok" }, quando));
  await esperarAte(() => s.ultimaRespostaEm === quando, 10_000, "a resposta");
});

test("codex: dois turnos no mesmo lote do rollout, a resposta do primeiro vale mesmo com o segundo já aberto", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  const quando = Date.now() + 5;
  const linha = (payload: Record<string, unknown>, em: number) => JSON.stringify({ timestamp: new Date(em).toISOString(), type: "event_msg", payload }) + "\n";
  fs.appendFileSync(
    s.rolloutAtual!,
    linha({ type: "task_started", turn_id: "um" }, quando - 1) +
      linha({ type: "task_complete", turn_id: "um", last_agent_message: "ok" }, quando) +
      linha({ type: "task_started", turn_id: "dois" }, quando + 1),
  );
  await esperarAte(() => s.turnoDoRollout === "dois", 10_000, "o lote");
  assert.equal(s.ultimaRespostaEm, quando);
  assert.equal(gravado(s).ultimaRespostaEm, quando);
  await dormir(STOP_CONFIRM_MS + 500);
  assert.equal(s.estado.status, "working", "o segundo turno segue");
});

test("reiniciar o serviço devolve conversa, prova e erro; trocar de conversa grava os três juntos", async () => {
  const { s } = await ociosa();
  const quando = Date.now() - 500;
  fs.writeFileSync(gravarTranscriptDoClaude(s.estado.sessionId!), linhaDeResposta(quando));
  s.respostaPendente = true;
  registrarResposta(s);
  assert.equal(gravado(s).ultimaRespostaEm, quando);
  aplicarEvento(s, { event: "StopFailure", error: "rate_limit" });
  const erro = s.ultimoErro!;
  const nova = reiniciada(s);
  assert.equal(nova.estado.conversa, s.estado.conversa);
  assert.equal(nova.ultimaRespostaEm, quando);
  assert.deepEqual(nova.ultimoErro, erro);
  nova.mudar({ conversa: "conversa-nova" });
  const { conversa, ultimaRespostaEm, ultimoErro } = gravado(nova);
  assert.deepEqual({ conversa, ultimaRespostaEm, ultimoErro }, { conversa: "conversa-nova", ultimaRespostaEm: null, ultimoErro: null });
});

test("FIFO e link no lugar do transcript ou do rollout não prendem o runner nem são lidos", () => {
  const pasta = path.dirname(gravarTranscriptDoClaude("aaaaaaaa-0000-4000-8000-000000000000"));
  const real = path.join(pasta, "real.jsonl");
  fs.writeFileSync(real, linhaDeResposta(Date.now()));
  const fifo = "bbbbbbbb-0000-4000-8000-000000000000";
  const link = "cccccccc-0000-4000-8000-000000000000";
  execFileSync("mkfifo", [path.join(pasta, `${fifo}.jsonl`)]);
  fs.symlinkSync(real, path.join(pasta, `${link}.jsonl`));
  for (const id of [fifo, link]) {
    const arquivo = path.join(pasta, `${id}.jsonl`);
    assert.equal(inspecionarArquivoDaSessao(id, amb.claudeDir).estado, "inconclusivo", "não é prova de ausência");
    assert.equal(respostaNoFimDoTranscript(id, 0, amb.claudeDir).estado, "inconclusivo");
    // Trocado depois de achado: quem abre também recusa.
    assert.throws(() => abrirArquivoComum(arquivo));
    assert.equal(lerMetaDoRollout(arquivo), null);
  }
});

test("login renovado apaga o erro de login, na hora e depois de reiniciar o serviço; sem renovar, ele fica", async () => {
  const { s } = await ociosa("claude", { vigiaLoginExpiradoMs: 100 });
  const credencial = path.join(amb.claudeDir, ".credentials.json");
  const datar = (ms: number) => fs.utimesSync(credencial, new Date(ms), new Date(ms));
  datar(Date.now() - 60_000);
  aplicarEvento(s, { event: "StopFailure", error: "authentication_failed" });
  assert.equal(s.ultimoErro!.categoria, "login");
  const erro = s.ultimoErro!;
  const parada = reiniciada(s);
  encerrarIncidenteDeLogin(parada);
  assert.deepEqual(parada.ultimoErro, erro, "credencial velha");
  const noCofre = reiniciada(s);
  noCofre.escolhaVigente = { ...noCofre.escolhaVigente, auth: "api" };
  encerrarIncidenteDeLogin(noCofre);
  assert.equal(noCofre.ultimoErro, null, "com chave não há credencial com data: a subida nova recomeça");
  aplicarEvento(s, { event: "StopFailure", error: "authentication_failed" });
  datar(Date.now() + 1_000);
  encerrarIncidenteDeLogin(parada);
  assert.equal(parada.ultimoErro, null);
  assert.equal(gravado(parada).ultimoErro, null);
  // Na hora: a vigia da credencial retoma a sessão.
  datar(Date.now() - 60_000);
  const outra = (await ociosa("claude", { vigiaLoginExpiradoMs: 100 })).s;
  aplicarEvento(outra, { event: "StopFailure", error: "authentication_failed" });
  datar(Date.now() + 1_000);
  await esperarAte(() => outra.ultimoErro === null, 10_000, "a renovação");
});

test("claude: 403 que não é credencial vencida fica como outro erro, pelo hook e pelo transcript, e não segura o reinício", async () => {
  const { s } = await ociosa();
  const negado = { error: "permission_error", texto: "API Error: HTTP 403: model access denied" };
  aplicarEvento(s, { event: "UserPromptSubmit" });
  aplicarEvento(s, { event: "StopFailure", error: negado.error, lastAssistantMessage: negado.texto });
  assert.equal(s.estado.status, "idle");
  assert.equal(s.ultimoErro?.categoria, "outro");
  const linha = (error: string, text: string) =>
    JSON.stringify({ type: "assistant", isApiErrorMessage: true, error, timestamp: new Date().toISOString(), message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text }] } }) + "\n";
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  for (const [error, texto, categoria] of [[negado.error, negado.texto, "outro"], ["authentication_failed", "401", "login"]] as const) {
    fs.writeFileSync(arquivo, linha(error, texto));
    const r = respostaNoFimDoTranscript(s.estado.sessionId!, 0, amb.claudeDir) as { categoria?: string };
    assert.equal(r.categoria, categoria);
  }
});

test("claude: login vencido achado só pelo transcript fica no card, sobrevive à queda e some com o login renovado", async () => {
  const { s } = await ociosa("claude", { vigiaLoginExpiradoMs: 60_000 });
  const credencial = path.join(amb.claudeDir, ".credentials.json");
  const datar = (ms: number) => fs.utimesSync(credencial, new Date(ms), new Date(ms));
  datar(Date.now() - 60_000);
  const linha = {
    type: "assistant", isApiErrorMessage: true, error: "authentication_failed", timestamp: new Date().toISOString(),
    message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Please run /login · API Error: 401 authentication_error" }] },
  };
  fs.writeFileSync(gravarTranscriptDoClaude(s.estado.sessionId!), JSON.stringify(linha) + "\n");
  assert.equal(conferirLoginExpiradoNoTranscript(s, 0, "teste"), true);
  assert.equal(gravado(s).ultimoErro?.categoria, "login");
  const nova = reiniciada(s);
  assert.equal(nova.ultimoErro?.categoria, "login");
  datar(Date.now() + 1_000);
  encerrarIncidenteDeLogin(nova);
  assert.equal(nova.ultimoErro, null);
  assert.equal(gravado(nova).ultimoErro, null);
});

test("codex: erro atrasado de um turno largado não vale para o atual; sem turno, turno casado ou login, vale", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  let relogio = Date.now();
  const gravar = (payload: Record<string, unknown>) => {
    relogio = Math.max(Date.now(), relogio + 1);
    fs.appendFileSync(s.rolloutAtual!, JSON.stringify({ timestamp: new Date(relogio).toISOString(), type: "event_msg", payload }) + "\n");
    return relogio;
  };
  const falha = (turno: string | undefined, info = "usage_limit_exceeded") =>
    gravar({ type: "task_complete", ...(turno ? { turn_id: turno } : {}), error: { message: "falhou", codex_error_info: info } });
  const chegou = (em: number, rotulo: string) => esperarAte(() => s.ultimoErro?.em === em, 10_000, rotulo);
  gravar({ type: "task_started", turn_id: "largado" });
  gravar({ type: "task_started", turn_id: "atual" });
  await esperarAte(() => s.turnoDoRollout === "atual", 10_000, "o turno aberto");
  falha("largado");
  await dormir(2_500);
  assert.equal(s.ultimoErro, null);
  await chegou(falha(undefined), "erro sem turno");
  // O erro do próprio turno chega depois do evento que o encerra.
  await chegou(falha("atual", "server_overloaded"), "erro do turno casado");
  falha("largado");
  await dormir(2_500);
  assert.equal(s.ultimoErro!.categoria, "sobrecarga");
  // Reinício no meio: o runner não conhece turno nenhum.
  s.turnoDoRollout = null;
  s.turnoEncerradoDoRollout = null;
  await chegou(falha("qualquer"), "erro sem turno conhecido");
  gravar({ type: "task_started", turn_id: "outro" });
  await chegou(falha("largado", "unauthorized"), "login de qualquer turno");
  assert.equal(s.ultimoErro!.categoria, "login");
});

test("o tamanho da conversa não segue link nem lê FIFO no lugar do arquivo: fica sem medida", async () => {
  const { s } = await ociosa();
  const id = s.estado.sessionId!;
  const real = gravarTranscriptDoClaude(id);
  const link = `${real}.link`;
  const fifo = `${real}.fifo`;
  fs.symlinkSync(real, link);
  execFileSync("mkfifo", [fifo]);
  const medir = (caminho: string) => {
    s.arquivoDaConversa = { id, caminho };
    medirConversa(s);
    return s.tamanhoDaConversa;
  };
  assert.equal(medir(real), fs.statSync(real).size);
  assert.equal(medir(link), null);
  assert.equal(medir(fifo), null);
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: com o PTY morto, o login renovado tira o erro do card e a subida seguinte funciona`, async () => {
    const credencial = provedor === "codex" ? path.join(amb.codexHome, "auth.json") : path.join(amb.claudeDir, ".credentials.json");
    const datar = (ms: number) => fs.utimesSync(credencial, new Date(ms), new Date(ms));
    const { s, id } = await ociosa(provedor, { vigiaLoginExpiradoMs: 60_000 });
    const req = await servir(s);
    const noCard = async () => (await req("", null, "")).corpo.data.ultimoErro;
    datar(Date.now() - 60_000);
    if (provedor === "codex") {
      s.enfileirarQuandoOcioso("um turno");
      await respondida(s);
      await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
      const payload = { type: "task_complete", error: { message: "401 Unauthorized", codex_error_info: "unauthorized" } };
      fs.appendFileSync(s.rolloutAtual!, JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload }) + "\n");
    } else {
      gravarTranscriptDoClaude(s.estado.sessionId!);
      aplicarEvento(s, { event: "UserPromptSubmit" });
      aplicarEvento(s, { event: "StopFailure", error: "authentication_failed" });
    }
    await esperarAte(() => s.estado.statusReason === "runner:login-expirado", 10_000, "o login expirar");
    s.proc!.kill("SIGKILL");
    await esperarAte(() => !s.temPtyVivo(), 8_000, "o PTY cair");
    assert.equal((await noCard())?.categoria, "login");
    // Com chave ou token não há data para comparar: sem PTY o erro já não vale.
    const escolha = s.escolhaVigente;
    s.escolhaVigente = { ...escolha, auth: "api" };
    assert.equal(await noCard(), null);
    s.escolhaVigente = escolha;
    datar(Date.now() + 1_000);
    assert.equal(await noCard(), null);
    const antes = prompts(id).length;
    assert.equal((await req("", {}, "/revive")).status, 200);
    await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão voltar");
    assert.equal(s.ultimoErro, null);
    s.enfileirarQuandoOcioso("um pedido depois do login");
    await esperarAte(() => prompts(id).length > antes, 15_000, "o pedido virar turno");
  });
}

test("claude: recusa depois de uma resposta normal troca a prova por erro no card", async () => {
  const { s } = await ociosa();
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  const turno = (quando: number, extra: Record<string, unknown>) => {
    const message = { role: "assistant", content: [{ type: "text", text: "texto" }], ...extra };
    fs.writeFileSync(arquivo, JSON.stringify({ type: "assistant", timestamp: new Date(quando).toISOString(), message }) + "\n");
    s.respostaPendente = true;
    registrarResposta(s);
  };
  const boa = Date.now() - 100;
  turno(boa, {});
  assert.equal(s.ultimaRespostaEm, boa);
  assert.equal(s.ultimoErro, null);
  turno(boa + 50, { stop_reason: "refusal" });
  assert.deepEqual(s.ultimoErro, { categoria: "outro", em: boa + 50 });
  assert.equal(s.ultimaRespostaEm, boa);
  assert.deepEqual(gravado(s).ultimoErro, s.ultimoErro);
});

test("claude: recusa com o companheiro e o aviso de sistema depois dela vira erro no card", () => {
  const id = "66666666-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  const em = Date.now();
  const linha = (o: Record<string, unknown>, ms: number) => JSON.stringify({ timestamp: new Date(em + ms).toISOString(), ...o });
  const boa = linha({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }, 0);
  const recusa = linha({ type: "assistant", message: { role: "assistant", content: [], stop_reason: "refusal" } }, 1);
  const aviso = linha({ type: "system", subtype: "informational", content: "safeguards stopped the response above" }, 2);
  const companheiro = linha({ type: "user", isMeta: true, turnCompanion: true, message: { role: "user", content: "Your response above was stopped by a safety classifier" } }, 3);
  const outroCompanheiro = linha({ type: "user", isMeta: true, turnCompanion: true, message: { role: "user", content: "outro lembrete" } }, 4);
  const de = (...linhas: string[]) => {
    fs.writeFileSync(arquivo, linhas.join("\n") + "\n");
    return respostaNoFimDoTranscript(id, em, amb.claudeDir) as { estado: string; categoria?: string; quando?: number };
  };
  for (const [fim, quando] of [[[recusa, outroCompanheiro], 1], [[recusa, aviso, companheiro], 3], [[aviso], 2], [[companheiro], 3]] as const) {
    const r = de(boa, ...fim);
    assert.deepEqual([r.estado, r.categoria, r.quando], ["erro", "outro", em + quando], fim.join(" "));
  }
  assert.equal(de(boa, outroCompanheiro).estado, "respondeu");
});

test("claude: resposta entregue só por uma ferramenta de resposta conta; com erro, outra ferramenta ou de turno anterior, não", () => {
  const id = "77777777-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  const em = Date.now();
  const de = (name: string, extra: Record<string, unknown> = {}, chamadaEm = em + 1) => {
    const linhas = [
      { type: "assistant", timestamp: new Date(chamadaEm).toISOString(), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input: {} }] } },
      { type: "user", timestamp: new Date(em + 2).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "enviado", ...extra }] } },
    ];
    fs.writeFileSync(arquivo, linhas.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return respostaNoFimDoTranscript(id, em, amb.claudeDir) as { estado: string; quando?: number };
  };
  assert.deepEqual([de("mcp__dgchat__reply").estado, de("mcp__dgchat__reply").quando], ["respondeu", em + 1]);
  assert.equal(de("mcp__dgchat__reply", { is_error: true }).estado, "inconclusivo");
  for (const nome of ["mcp__dgchat__send_file", "mcp__dgchat__whatsapp_reply", "mcp__dgchat__whatsapp_send_file", "mcp__plugin_telegram_telegram__reply"]) {
    assert.equal(de(nome).estado, "respondeu", nome);
  }
  for (const nome of ["Bash", "mcp__dgchat__react", "mcp__outro__reply"]) assert.equal(de(nome).estado, "inconclusivo", nome);
  assert.equal(de("mcp__dgchat__reply", {}, em - 1).estado, "inconclusivo");
});

test("codex: task_complete sem texto conta quando o mesmo turno entregou um reply pelo dgchat", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await respondida(s);
  await esperarAte(() => s.estado.status === "idle" && s.pendentesDaFila().length === 0 && s.rolloutAtual !== null, 10_000, "o turno");
  let relogio = Date.now();
  const turno = async (turn_id: string, item: Record<string, unknown>, turnoDoItem = turn_id) => {
    const linha = (payload: Record<string, unknown>) => {
      relogio = Math.max(Date.now(), relogio + 1);
      return JSON.stringify({ timestamp: new Date(relogio).toISOString(), type: "event_msg", payload }) + "\n";
    };
    const chamada = { type: "McpToolCall", server: "dgchat", tool: "reply", status: "completed", result: { content: [], isError: false }, ...item };
    fs.appendFileSync(s.rolloutAtual!, linha({ type: "task_started", turn_id }) + linha({ type: "item_completed", turn_id: turnoDoItem, item: chamada }) + linha({ type: "task_complete", turn_id }));
    const fim = relogio;
    await esperarAte(() => s.turnoEncerradoDoRollout === turn_id, 10_000, turn_id);
    return fim;
  };
  const antes = s.ultimaRespostaEm;
  await turno("falhou", { status: "failed" });
  await turno("com-erro", { result: { content: [], isError: true } });
  await turno("outra-tool", { tool: "react" });
  await turno("de-outro", {}, "falhou");
  assert.equal(s.ultimaRespostaEm, antes);
  const fim = await turno("entregue", {});
  assert.equal(s.ultimaRespostaEm, fim);
  const peloWhatsapp = await turno("whatsapp", { tool: "whatsapp_reply" });
  assert.equal(s.ultimaRespostaEm, peloWhatsapp);
});

test("claude: a entrega por ferramenta vale no turno inteiro, no horário da chamada; recusa posterior vence e sidechain não conta", () => {
  const id = "88888888-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  const em = Date.now();
  const linha = (type: string, ms: number, content: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type, timestamp: new Date(em + ms).toISOString(), message: { role: type, content, ...extra } });
  const chamada = (i: string, name: string, ms: number) => linha("assistant", ms, [{ type: "tool_use", id: i, name, input: {} }]);
  const resultado = (i: string, ms: number) => linha("user", ms, [{ type: "tool_result", tool_use_id: i, content: "ok" }]);
  const reply = [chamada("r1", "mcp__dgchat__reply", 1), resultado("r1", 2)];
  const write = [chamada("w1", "Write", 3), resultado("w1", 4)];
  const de = (linhas: string[], desde = em) => {
    fs.writeFileSync(arquivo, linhas.join("\n") + "\n");
    const r = respostaNoFimDoTranscript(id, desde, amb.claudeDir) as { estado: string; quando?: number };
    return [r.estado, r.quando === undefined ? null : r.quando - em];
  };
  assert.deepEqual(de([...reply, ...write]), ["respondeu", 1], "reply, Write e fim sem texto");
  assert.deepEqual(de([...reply, ...write, linha("assistant", 5, [{ type: "thinking", thinking: "" }])]), ["respondeu", 1]);
  assert.deepEqual(de([...reply, chamada("r2", "mcp__dgchat__send_file", 3), resultado("r2", 4), ...write]), ["respondeu", 3], "vale a última");
  assert.deepEqual(de([...reply, linha("assistant", 5, [], { stop_reason: "refusal" })]), ["erro", 5], "recusa depois");
  assert.deepEqual(de([...reply, linha("assistant", 3, [], { stop_reason: "refusal" }), ...write]), ["erro", 3], "recusa e mais ferramenta depois");
  const lateral = reply.map((l) => JSON.stringify({ ...JSON.parse(l), isSidechain: true }));
  assert.deepEqual(de([...lateral, ...write]), ["inconclusivo", null], "sidechain");
  assert.deepEqual(de([linha("assistant", 0, "vou gravar"), ...write]), ["inconclusivo", null], "texto do meio do turno não é o desfecho");
  const meio = { type: "text", text: "Vou verificar o arquivo" };
  assert.deepEqual(de([linha("assistant", 1, [meio, { type: "tool_use", id: "l1", name: "Read", input: {} }])]), ["inconclusivo", null], "texto junto da ferramenta");
  assert.deepEqual(de([linha("assistant", 1, [meio], { stop_reason: "tool_use" })]), ["inconclusivo", null], "texto antes da ferramenta");
  assert.deepEqual(de([linha("assistant", 1, [meio], { stop_reason: "end_turn" })]), ["respondeu", 1]);
  // A pergunta nova fica depois da prova: o horário é o da chamada, anterior a ela.
  assert.deepEqual(de([...reply, linha("user", 10, "e agora?")]), ["respondeu", 1]);
  assert.deepEqual(de([...reply, linha("user", 10, "e agora?")], em + 10), ["inconclusivo", null], "turno novo não herda a entrega");
});

test("o card e o /api/saude publicam subiuEm, que muda no reinício e não é gravado no estado", async () => {
  const { s } = await ociosa();
  const req = await servir(s);
  const noCard = async () => (await req("", null, "")).corpo.data.subiuEm as number;
  const saude = async () => ((await (await fetch(req.base + "/api/saude")).json()) as { subiuEm: number }).subiuEm;
  s.spawnEm += 60_000; // desfaz o recuo de `ociosa`
  const antes = await noCard();
  assert.equal(antes, s.spawnEm);
  assert.equal(await saude(), antes);
  await dormir(20);
  assert.equal((await req("", {}, "/revive")).status, 200);
  assert.ok((await noCard()) > antes);
  assert.equal("subiuEm" in gravado(s), false);
  s.spawnEm = 0;
  assert.equal(await noCard(), null);
});

test("claude: a entrega vale mesmo com um Write de 300 KiB depois dela, e a recusa posterior continua vencendo", () => {
  const id = "99999999-2222-4333-8444-555555555555";
  const arquivo = gravarTranscriptDoClaude(id);
  const em = Date.now();
  const linha = (type: string, ms: number, content: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type, timestamp: new Date(em + ms).toISOString(), message: { role: type, content, ...extra } });
  const entrega = [
    linha("assistant", 1, [{ type: "tool_use", id: "r1", name: "mcp__dgchat__reply", input: {} }]),
    linha("user", 2, [{ type: "tool_result", tool_use_id: "r1", content: "ok" }]),
    linha("assistant", 3, [{ type: "tool_use", id: "w1", name: "Write", input: { content: "x".repeat(300 * 1024) } }]),
    linha("user", 4, [{ type: "tool_result", tool_use_id: "w1", content: "ok" }]),
  ];
  const de = (linhas: string[]) => {
    fs.writeFileSync(arquivo, linhas.join("\n") + "\n");
    const r = respostaNoFimDoTranscript(id, em, amb.claudeDir) as { estado: string; quando?: number };
    return [r.estado, r.quando === undefined ? null : r.quando - em];
  };
  assert.deepEqual(de(entrega), ["respondeu", 1]);
  assert.deepEqual(de([...entrega, linha("assistant", 5, [], { stop_reason: "refusal" })]), ["erro", 5]);
  // O último registro sozinho já não cabe na primeira leitura.
  assert.deepEqual(de([...entrega.slice(0, 3), linha("user", 4, [{ type: "tool_result", tool_use_id: "w1", content: "x".repeat(300 * 1024) }])]), ["respondeu", 1]);
  // A recusa fica antes do Write grande: só a releitura a encontra, e ela vence a entrega.
  assert.deepEqual(de([...entrega.slice(0, 2), linha("assistant", 3, [], { stop_reason: "refusal" }), ...entrega.slice(2)]), ["erro", 3]);
});

test("seMudoHa: um evento recente do CLI segura o turno mesmo com o terminal calado, com forcar e com fila", async () => {
  const { s } = await ociosa();
  s.mudar({ status: "working" });
  s.turnoComecouEm = s.spawnEm = Date.now() - 700_000;
  s.ultimaSaidaEm = Date.now() - 700_000;
  for (const fila of [[], [{ id: "p1", em: Date.now() - 700_000, texto: "pedido" }]]) {
    s.filaQuandoIdle.splice(0, s.filaQuandoIdle.length, ...(fila as never[]));
    s.ultimoEventoEm = Date.now() - 700_000;
    assert.equal(estaMudo(s, 600_000, true), true);
    s.ultimoEventoEm = Date.now() - 1_000;
    assert.equal(estaMudo(s, 600_000), false);
    assert.equal(estaMudo(s, 600_000, true), false);
  }
  s.filaQuandoIdle.length = 0;
});

test("claude: a entrega feita antes de uma pergunta ao dono continua valendo quando o turno acaba sem texto", async () => {
  const { s } = await ociosa();
  const req = await servir(s);
  const arquivo = gravarTranscriptDoClaude(s.estado.sessionId!);
  const hook = async (event: string, extra: Record<string, unknown> = {}) =>
    assert.ok((await fetch(req.base + "/api/agent-hook", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ agentId: s.id, nonce: s.nonce, event, ...extra }) })).ok);
  const antes = s.ultimaRespostaEm ?? 0;
  await hook("UserPromptSubmit");
  await dormir(5);
  const em = Date.now();
  const linha = (type: string, ms: number, content: unknown) => JSON.stringify({ type, timestamp: new Date(em + ms).toISOString(), message: { role: type, content } }) + "\n";
  await dormir(10);
  await hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "q1" });
  assert.equal(s.estado.status, "waiting_input");
  await hook("PostToolUse", { toolName: "AskUserQuestion", toolUseId: "q1" });
  fs.writeFileSync(arquivo,
    linha("assistant", 0, [{ type: "tool_use", id: "r1", name: "mcp__dgchat__reply", input: {} }]) +
    linha("user", 1, [{ type: "tool_result", tool_use_id: "r1", content: "ok" }]) +
    linha("assistant", 12, [{ type: "tool_use", id: "q1", name: "AskUserQuestion", input: {} }]) +
    linha("user", 14, [{ type: "tool_result", tool_use_id: "q1", content: "sim" }]));
  await hook("Stop");
  await esperarAte(() => (s.ultimaRespostaEm ?? 0) > antes, 10_000, "a prova da resposta");
  assert.equal(s.ultimaRespostaEm, em);
});
