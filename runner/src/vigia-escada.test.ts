// A prova de resposta e as travas que o watchdog usa: o card publica quando o agente respondeu de verdade, um pedido preso na
// caixa vira fila travada e /reiniciar e /revive só agem se o mundo ainda for o que quem pediu viu.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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
const { aoReceberDados } = await import("./sessao/terminal.js");
const { registrarResposta } = await import("./sessao/resposta.js");
const { aindaEspera, estaMudo, estaOcioso } = await import("./sessao/fila-travada.js");
const { turnoEncerradoNoTranscript } = await import("./transcript.js");
const { STOP_CONFIRM_MS, SILENCIO_DA_MASCARA_MS } = await import("./sessao/constantes.js");
const { eventoDoRollout } = await import("./provedores/codex-rollout.js");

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
    s.ultimaRespostaEm = Date.now() + 1;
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
  assert.equal(linha({ type: "task_complete" })!.anormal, undefined);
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
    assert.equal((await req("POST", `${acao}?seMudoHa=600000`)).status < 300, true);
    await pronta();
    assert.notEqual(s.proc!.pid, pid);

    // Rascunho do dono no terminal: sem forcar não é ocioso o bastante; com forcar só importa estar idle e sem envio.
    s.escritaDeForaEm = Date.now();
    assert.equal((await req("POST", `${acao}?seOcioso=1`)).status, 409);
    const segundo = s.proc!.pid;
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

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: chave fora do cofre quebrada na margem não vai para a captura em disco`, async () => {
    const { s } = await ociosa(provedor);
    const chave = "sk-proj-" + "Ab3dEf6hIj9k".repeat(5);
    const t = await travar(s, `${"x".repeat(100)} ${chave}\r\n`);
    const captura = lerTexto(t.captura!);
    const corrida = captura.replace(/\n/g, "");
    assert.equal(corrida.includes("sk-proj-"), false);
    assert.equal(corrida.includes("Ab3dEf6hIj9k"), false);
    assert.match(captura, /segredo oculto/);
  });
}

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: chave publicada em duas saídas com pausa e quebrada na margem não vai para a captura`, async () => {
    const { s } = await ociosa(provedor);
    const chave = "sk-proj-" + "Ab3dEf6hIj9k".repeat(5);
    s.guardarEEmitir("\u001b[2J\u001b[Htela sem caixa\r\n");
    aoReceberDados(s, `${"x".repeat(100)} ${chave.slice(0, 28)}`, s.mascaraAtual!);
    await dormir(SILENCIO_DA_MASCARA_MS + 200);
    assert.equal(s.telaInteira().includes(chave.slice(0, 28)), true, "o fluxo publicou o começo sozinho");
    aoReceberDados(s, `${chave.slice(28)}\r\n`, s.mascaraAtual!);
    await dormir(SILENCIO_DA_MASCARA_MS + 200);
    s.enfileirarQuandoOcioso("um pedido");
    await esperarAte(() => s.filaTravada !== null, 20_000, "a trava");
    const corrida = lerTexto(s.filaTravada!.captura!).replace(/\n/g, "");
    assert.equal(corrida.includes("sk-proj-"), false);
    assert.equal(corrida.includes("Ab3dEf6hIj9k"), false);
    assert.match(corrida, /segredo oculto/);
  });
}

test("chave partida por moldura, que a máscara não alcança: não há captura", async () => {
  const { s } = await ociosa();
  const chave = "sk-proj-" + "Ab3dEf6hIj9k".repeat(5);
  const t = await travar(s, `│ ${chave.slice(0, 34)} │\r\n│ ${chave.slice(34)} │\r\n`);
  assert.equal(t.captura, null);
  const log = lerTexto(amb.logDoRunner);
  assert.match(log, /segredo partido depois da máscara/);
  assert.equal(log.includes("Ab3dEf6hIj9k"), false);
});

test("se a tela mascarada não puder ser desenhada, não há captura: a tela crua nunca vai para o disco", async () => {
  const { s } = await ociosa();
  // Só o desenho da captura falha: a digitação também lê o buffer.
  const inteira = s.telaInteira.bind(s);
  s.telaInteira = () => {
    if (new Error().stack!.includes("telaMascarada")) throw new Error("falha de propósito");
    return inteira();
  };
  const t = await travar(s);
  assert.equal(t.captura, null);
  assert.match(lerTexto(amb.logDoRunner), /a captura fica sem tela/);
});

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
    s.turnoComecouEm = Date.now() - 700_000;
    assert.equal(estaMudo(s, 600_000), true);
    s.subagentesAtivos.set("sub", Date.now());
    assert.equal(estaMudo(s, 600_000), false);
    assert.equal(estaMudo(s, 600_000, true), true);
    s.subagentesAtivos.clear();
    const desfazer = processosFalsos(s.proc!.pid, [{ pid: "999999921", pai: s.proc!.pid, cmd: "/bin/bash\0-lc\0backup\0" }]);
    try {
      assert.equal(estaMudo(s, 600_000), false);
      assert.equal(estaMudo(s, 600_000, true), true);
    } finally {
      desfazer();
    }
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
    s.turnoComecouEm = Date.now() - 700_000;
    const em = Date.now() - 700_000;
    // Dois pedidos no mesmo milissegundo: só o id os separa.
    s.filaQuandoIdle.length = 0;
    s.retidos.length = 0;
    s.filaQuandoIdle.push({ id: "0000000a", texto: "esperando", em } as never, { id: "0000000b", texto: "outro", em } as never);
    assert.deepEqual((await req("", "GET")).corpo.data.naFila.map((x: any) => x.id), ["0000000a", "0000000b"]);
    s.filaQuandoIdle.shift();
    s.ultimaRespostaEm = 1234;
    const sid = s.estado.sessionId!;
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
    assert.equal((await req(`${acao}?seResposta=0&seConversa=${s.estado.sessionId}`)).status < 300, true, "null vale como 0");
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

test("codex: o task_complete de outro turno não conta como resposta", async () => {
  const { s } = await ociosa("codex");
  const em = new Date().toISOString();
  const doRollout = (type: string, turn_id: string) => {
    const e = eventoDoRollout({ type: "event_msg", timestamp: em, payload: { type, turn_id } })!;
    aplicarEvento(s, { event: e.evento, turnoId: e.turno, ...(e.evento === "Stop" ? { fimNormal: !e.anormal } : {}) });
  };
  doRollout("task_started", "turno-2");
  doRollout("task_complete", "turno-1");
  assert.equal(s.respostaPendente, false);
  await dormir(STOP_CONFIRM_MS + 500);
  assert.equal(s.ultimaRespostaEm, null);
  doRollout("task_started", "turno-3");
  doRollout("task_complete", "turno-3");
  await respondida(s);
});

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
  const antes = Date.now();
  fim();
  assert.equal(s.ultimaRespostaEm, null);
  await dormir(700);
  assert.equal(s.ultimaRespostaEm, null);
  fs.writeFileSync(arquivo, normal);
  await respondida(s);
  assert.ok(s.ultimaRespostaEm! >= antes && s.ultimaRespostaEm! < antes + 200, "vale a hora do fim do turno");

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
