import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  abrirServidorDeHooks, chaveFalsa, dormir, esperarAte, logarClaude, logarCodex, prepararAmbiente,
} from "./apoio-teste.js";

const amb = prepararAmbiente("fila-travada");
const { caminhosDoSistema } = await import("./provedores/auto-compactacao.js");
caminhosDoSistema.claudeManagedSettings = path.join(amb.raiz, "sistema", "managed-settings.json");
caminhosDoSistema.claudeManagedSettingsD = path.join(amb.raiz, "sistema", "managed-settings.d");
caminhosDoSistema.codexConfig = path.join(amb.raiz, "sistema", "codex.toml");
const { Sessao } = await import("./sessao.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { esperarEnvioEmCurso, mesmaTrava } = await import("./sessao/fila-travada.js");
// Como o servidor: espera a tentativa de envio em curso e só então confere.
const aindaTravada = async (s: Parameters<typeof mesmaTrava>[0], desde: number) => {
  await esperarEnvioEmCurso(s);
  return mesmaTrava(s, desde);
};
const { avisoDeAtraso, reter, suspenderPorRascunho, talvezSoltarFila } = await import("./sessao/fila.js");
const { caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa, haAvisoDeEnterNoRodape, haDialogoNaTela } = await import("./sessao/telas.js");

const SEGREDO = chaveFalsa("SEGREDODATELA123456");
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `OPENAI_API_KEY='${SEGREDO}'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
process.env.OPENAI_API_KEY = SEGREDO;
process.env.FAKE_REGISTRA_TELA = "1";

const BORDA = "─".repeat(120);
const SEM_CAIXA = "\u001b[2J\u001b[Htela sem caixa\r\n";
const caixaCom = (texto: string, rodape = "") => `\u001b[2J\u001b[H${BORDA}\r\n❯ ${texto}\r\n${BORDA}\r\n? for shortcuts${rodape}\r\n\u001b[3A\u001b[3G`;
const RAPIDO = { vigiaFilaTravadaMs: 50, filaTravadaAposMs: 500, reintentoTelaBloqueadaMs: 200, reciboVigiaPassosMs: [100, 100] };

let n = 0;
const abertas: Array<{ parar(m: string): void }> = [];
const servidores: Array<{ fechar(): void }> = [];
test.after(() => {
  for (const s of abertas) s.parar("fim do arquivo de testes");
  for (const h of servidores) h.fechar();
});

async function nova(provedor: "claude" | "codex" = "claude", preparar?: (pasta: string, id: string) => void, opcoes: Record<string, unknown> = {}) {
  n += 1;
  const id = `trv-${n}`;
  const pasta = path.join(amb.estado, id);
  const cwd = path.join(amb.raiz, `casa-${n}`);
  fs.mkdirSync(pasta, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  if (provedor === "codex") gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "codex", auth: "assinatura", modelo: "" } as never);
  preparar?.(pasta, id);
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
  servidores.push(hooks);
  return { s, pasta, id };
}

// O CLI falso escreve no log enquanto o teste lê: uma última linha ainda pela metade fica para a próxima leitura.
// A linha de um CLI morto no meio da escrita (SIGKILL na troca de terminal) nunca se completa, e a seguinte gruda nela: ignorada.
const linhaDoCli = (l: string): Array<Record<string, any>> => {
  try {
    return [JSON.parse(l)];
  } catch {
    return [];
  }
};
const doCli = (id: string) => {
  const bruto = fs.existsSync(amb.logDosClis) ? fs.readFileSync(amb.logDosClis, "utf8") : "";
  return bruto
    .slice(0, bruto.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((l) => l.trim())
    .flatMap(linhaDoCli)
    .filter((l) => l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`) || a.includes(`"--agent","${id}"`)));
};
const prompts = (id: string) => doCli(id).filter((l) => l.modo === "prompt").map((l) => l.texto);
const noDisco = (s: InstanceType<typeof Sessao>) => JSON.parse(fs.readFileSync(s.arquivoDaFila, "utf8")).itens as Array<Record<string, unknown>>;

async function ociosa(provedor: "claude" | "codex" = "claude", preparar?: (pasta: string, id: string) => void, opcoes: Record<string, unknown> = {}) {
  if (provedor === "codex") logarCodex(amb);
  else logarClaude(amb);
  const r = await nova(provedor, preparar, opcoes);
  await r.s.subir("nova");
  await esperarAte(() => r.s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
  await dormir(300);
  // Passada a janela de prontidão do spawn (a fila espera o TUI terminar de desenhar), para ela não contar como trava.
  r.s.spawnEm -= 60_000;
  return r;
}

test("tela sem caixa: captura 0600 com segredo mascarado, filaTravada publicado, redesenho e nenhuma tecla; a caixa volta e a fila sai na ordem", async () => {
  const antigas = Array.from({ length: 12 }, (_, i) => `202001${String(i + 1).padStart(2, "0")}-000000`);
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s, id, pasta } = await ociosa("claude", (p, ident) => {
    fs.mkdirSync(path.join(p, "telas-travadas"), { recursive: true });
    for (const c of antigas) fs.writeFileSync(path.join(p, "telas-travadas", `${ident}-${c}.txt`), "velha");
    fs.writeFileSync(path.join(p, "telas-travadas", `${ident}-outro-20200101-000000.txt`), "de outra sessão");
  }).finally(() => delete process.env.FAKE_NAO_REDESENHA);
  let estados = 0;
  s.on("estado", () => (estados += 1));
  s.guardarEEmitir(`${SEM_CAIXA}chave ${SEGREDO}\r\n`);
  s.enfileirarQuandoOcioso("primeiro");
  s.enfileirarQuandoOcioso("segundo");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a fila ser dada como travada");
  const t = s.filaTravada!;
  assert.equal(t.motivo, "sem-caixa");
  assert.equal(t.total, 2);
  assert.equal(t.podeReiniciar, true);
  assert.ok(t.maisAntigoEm <= Date.now() && t.desde <= Date.now());
  assert.ok(estados > 0);
  assert.equal(fs.statSync(t.captura!).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(t.captura!)).mode & 0o777, 0o700);
  const captura = fs.readFileSync(t.captura!, "utf8");
  assert.match(captura, /motivo: sem-caixa/);
  assert.match(captura, /caixa reconhecida: não/);
  assert.equal(captura.includes("tela sem caixa"), false);
  assert.equal(captura.includes(SEGREDO), false);
  const arquivos = fs.readdirSync(path.join(pasta, "telas-travadas"));
  assert.equal(arquivos.filter((f) => !f.includes("-outro-")).length, 10);
  assert.ok(arquivos.includes(path.basename(t.captura!)));
  assert.ok(arquivos.some((f) => f.includes("-outro-")));
  await esperarAte(() => doCli(id).filter((l) => l.modo === "redimensionou").some((l) => l.colunas === 120), 5_000, "o redesenho");
  assert.equal(s.entradasManuais, 0);
  assert.equal(doCli(id).filter((l) => l.modo === "entrada").length, 0);
  assert.ok(noDisco(s).every((i) => i.travadaDesde === t.desde));

  s.subagentesAtivos.set("sub", Date.now());
  await esperarAte(() => s.filaTravada?.podeReiniciar === false, 3_000, "o subagente segurar o reinício");

  s.guardarEEmitir(caixaCom(""));
  await esperarAte(() => prompts(id).length === 2, 20_000, "a fila sair");
  assert.deepEqual(prompts(id), ["primeiro", "segundo"]);
  await esperarAte(() => s.filaTravada === null, 3_000, "a marca sair");
});

test("terminal novo: o que com certeza não saiu volta na frente e a fila sai na ordem; o incerto comum não", async () => {
  process.env.FAKE_PERDE_CAIXA_AO_DIGITAR = "1";
  const { s, id } = await ociosa().finally(() => delete process.env.FAKE_PERDE_CAIXA_AO_DIGITAR);
  s.retidos.push({ texto: "incerto comum", em: 1, id: "0000aaaa", incerto: true });
  s.enfileirarQuandoOcioso("primeiro");
  s.enfileirarQuandoOcioso("segundo");
  s.enfileirarQuandoOcioso("terceiro");
  await esperarAte(() => s.retidos.some((i) => i.naoEnviado), 6_000, "o primeiro ficar retido sem Enter");
  assert.equal(noDisco(s).find((i) => i.texto === "primeiro")!.naoEnviado, true);
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  assert.equal(s.filaTravada!.total, 3);
  s.parar("teste");
  assert.equal(s.filaTravada, null);
  await s.subir("retomar");
  await esperarAte(() => prompts(id).length === 3, 40_000, "os três saírem");
  assert.deepEqual(prompts(id), ["primeiro", "segundo", "terceiro"]);
  assert.deepEqual(s.retidos.map((i) => i.texto), ["incerto comum"]);
});

test("aviso longo com emoji parado no meio da colagem: o reinício é liberado sozinho, e o aviso e a mensagem do dono saem na ordem", async () => {
  process.env.FAKE_PERDE_CAIXA_AO_DIGITAR = "1";
  const { s, id } = await ociosa().finally(() => delete process.env.FAKE_PERDE_CAIXA_AO_DIGITAR);
  const aviso = `🛡️ RONDA DE SEGURANÇA ⚠️ PARCIAL ${"🔴 falha nova no servidor 📅 publicada hoje ✅ há correção ".repeat(10)}fim`;
  s.enfileirarQuandoOcioso(aviso);
  await esperarAte(() => s.retidos.some((i) => i.naoEnviado), 6_000, "a colagem parar no meio");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  s.enfileirarQuandoOcioso("mensagem do dono");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava ser percebida");
  assert.equal(s.filaTravada!.total, 2);
  assert.equal(await aindaTravada(s, s.filaTravada!.desde), true, "o painel pode reiniciar sem ninguém pedir");
  assert.equal(prompts(id).length, 0);
  s.parar("teste");
  await s.subir("retomar");
  await esperarAte(() => prompts(id).length === 2, 40_000, "os dois saírem");
  assert.deepEqual(prompts(id), [aviso, "mensagem do dono"]);
  assert.equal(s.retidos.length, 0);
});

test("escrita do dono no terminal tira a marca de não enviado, também no disco", async () => {
  process.env.FAKE_PERDE_CAIXA_AO_DIGITAR = "1";
  const { s } = await ociosa().finally(() => delete process.env.FAKE_PERDE_CAIXA_AO_DIGITAR);
  s.enfileirarQuandoOcioso("primeiro");
  await esperarAte(() => s.retidos.some((i) => i.naoEnviado), 6_000, "o pedido ficar retido sem Enter");
  s.registrarEscritaDeFora("x");
  assert.equal(s.retidos[0].naoEnviado, undefined);
  assert.equal(s.retidos[0].incerto, true);
  assert.equal(noDisco(s)[0].naoEnviado, undefined);
});

test("boot do runner: naoEnviado lido do disco não vale; o pedido segue como incerto e não é reenviado", async () => {
  logarClaude(amb);
  const { s } = await nova("claude", (p, id) => {
    fs.mkdirSync(path.join(p, "fila-ocioso"), { recursive: true });
    const itens = [
      { texto: "novo", em: 30, id: "00000003" },
      { texto: "b", em: 20, id: "00000002", incerto: true, digitado: true, naoEnviado: true, travadaDesde: 25 },
      { texto: "a", em: 10, id: "00000001", incerto: true, naoEnviado: true },
      { texto: "incerto", em: 5, id: "00000004", incerto: true },
    ];
    fs.writeFileSync(path.join(p, "fila-ocioso", `${id}.json`), JSON.stringify({ versao: 2, itens }));
  });
  assert.deepEqual(s.filaQuandoIdle.map((i) => i.texto), ["novo"]);
  assert.deepEqual(s.retidos.map((i) => i.texto).sort(), ["a", "b", "incerto"]);
  assert.ok(s.retidos.every((i) => i.naoEnviado === undefined));
});

test("rascunho na caixa depois de alguém escrever no terminal: não libera o reinício, nem horas depois", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  s.registrarEscritaDeFora("rascunho");
  s.guardarEEmitir(caixaCom("rascunho"));
  s.escritaDeForaEm = Date.now() - 20_000;
  s.spawnEm = Date.now() - 3 * 3_600_000;
  // O sinal vem do próprio runner: um CLI parado durante o vai e volta da largura não receberia evento nenhum.
  const emulador = s.emulador!;
  const redimensionar = emulador.resize.bind(emulador);
  let voltas = 0;
  emulador.resize = (colunas: number, linhas: number) => { redimensionar(colunas, linhas); if (colunas === 120) voltas += 1; };
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  // Depois da trava o runner estreita e alarga o terminal para o CLI redesenhar. Este CLI falso não redesenha: o teste espera a
  // largura voltar e devolve a tela, como o CLI de verdade faria.
  await esperarAte(() => voltas > 0, 6_000, "o terminal voltar à largura");
  s.guardarEEmitir(caixaCom("rascunho"));
  const { desde } = s.filaTravada!;
  // A permissão muda junto com o motivo na mesma leitura da tela: assim o motivo conferido é posterior ao redesenho.
  const publicado = (podeReiniciar: boolean) => () =>
    s.filaTravada?.desde === desde && s.filaTravada.motivo === "caixa-com-texto" && s.filaTravada.podeReiniciar === podeReiniciar;
  // Só a hora da escrita muda entre as duas conferências: antes de o terminal subir, o reinício sairia; depois, não sai.
  s.escritaDeForaEm = s.spawnEm - 1;
  assert.equal(await aindaTravada(s, desde), true, "sem escrita neste terminal, o reinício seria liberado");
  await esperarAte(publicado(true), 6_000, "o painel oferecer o reinício");
  s.escritaDeForaEm = Date.now() - 3_600_000;
  assert.equal(await aindaTravada(s, desde), false, "a escrita de uma hora atrás ainda segura o reinício");
  await esperarAte(publicado(false), 6_000, "o painel deixar de oferecer o reinício");
});

test("Codex: só libera o reinício sem outro rollout mexido desde que o terminal subiu", async () => {
  const { s } = await ociosa("codex");
  s.enfileirarQuandoOcioso("um turno");
  await esperarAte(() => !!s.estado.sessionId && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 15_000, "o primeiro turno");
  s.guardarEEmitir(SEM_CAIXA);
  s.enfileirarQuandoOcioso("pedido do codex");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  const d = new Date();
  const dia = path.join(amb.codexHome, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  for (const f of fs.readdirSync(dia)) if (!f.endsWith(`-${s.estado.sessionId}.jsonl`)) fs.rmSync(path.join(dia, f));
  await esperarAte(() => s.filaTravada?.podeReiniciar === true, 3_000, "liberar o reinício");
  // Silêncio não é prova: o rollout do subagente parado há uma hora, mas mexido depois da subida, ainda segura.
  const rollout = path.join(dia, "rollout-de-subagente.jsonl");
  fs.writeFileSync(rollout, "{}\n");
  s.spawnEm = Date.now() - 2 * 3_600_000;
  const antes = new Date(Date.now() - 3_600_000);
  fs.utimesSync(rollout, antes, antes);
  await esperarAte(() => s.filaTravada?.podeReiniciar === false, 3_000, "o subagente segurar o reinício");
});

test("telas-travadas trocada por um link: não grava nem muda a permissão do destino", async () => {
  const fora = path.join(amb.raiz, "fora-do-estado");
  fs.mkdirSync(fora, { mode: 0o755 });
  fs.chmodSync(fora, 0o755);
  const { s } = await ociosa("claude", (p) => fs.symlinkSync(fora, path.join(p, "telas-travadas")));
  s.guardarEEmitir(SEM_CAIXA);
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  assert.equal(s.filaTravada!.captura, null);
  assert.deepEqual(fs.readdirSync(fora), []);
  assert.equal(fs.statSync(fora).mode & 0o777, 0o755);
});

test("agente trabalhando ou turno longo nunca publica fila travada", async () => {
  const { s } = await ociosa();
  s.mudar({ status: "working" });
  s.enfileirarQuandoOcioso("espera o turno");
  await dormir(1_200);
  assert.equal(s.filaTravada, null);
});

test("Codex: tela sem caixa também publica a trava e grava a captura", async () => {
  const { s, id } = await ociosa("codex");
  s.guardarEEmitir(SEM_CAIXA);
  s.enfileirarQuandoOcioso("pedido do codex");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava no Codex");
  assert.equal(s.filaTravada!.motivo, "sem-caixa");
  assert.match(fs.readFileSync(s.filaTravada!.captura!, "utf8"), /motor: codex/);
  assert.equal(doCli(id).filter((l) => l.modo === "prompt").length, 0);
});

test("comparação da caixa ignora o que não se vê; o aviso de Enter só vale no rodapé", () => {
  const ctx = { provedor: "claude", linhaDoCursor: 1 };
  const tela = (conteudo: string, rodape = "") => `${BORDA}\n❯ ${conteudo}\n${BORDA}\n? for shortcuts${rodape}`;
  for (const invisivel of ["\u200b", "\u2060", "\ufeff", "\u00ad", "\ufe0f"]) {
    assert.equal(estadoDaCaixa(tela("um pedido"), `um${invisivel} pedido`, ctx), "mesmo-texto", JSON.stringify(invisivel));
    assert.equal(estadoDaCaixa(tela(`um${invisivel} pedido`), "um pedido", ctx), "mesmo-texto", JSON.stringify(invisivel));
  }
  assert.equal(estadoDaCaixa(tela("outro pedido"), "um pedido", ctx), "indeterminada");
  assert.equal(haAvisoDeEnterNoRodape(tela("x", "  review and press Enter to send")), true);
  assert.equal(haAvisoDeEnterNoRodape(tela("press Enter to send")), false);
});

test("aviso de atraso: duração em horas e texto próprio para a fila travada", () => {
  const agora = new Date(2026, 0, 10, 15, 0, 0).getTime();
  const item = { texto: '<dgchat msg="1">oi</dgchat>', em: agora - 88 * 60_000, esperou: true };
  assert.match(avisoDeAtraso(item, agora), /esperou cerca de 1 h 28 min na fila, enquanto você respondia outras coisas\./);
  const travado = avisoDeAtraso({ ...item, travadaDesde: agora - 30 * 60_000 }, agora);
  assert.match(travado, /porque a entrega automática de mensagens ficou travada desde 14:30 \(cerca de 30 min\); você não estava ocupado nesse tempo\./);
  assert.equal(travado.includes("respondia outras coisas"), false);
});

const PAINEL = (quantos: number, descricao = "Conferir parte") => [
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents · ↓ to manage",
  "  ● main",
  ...Array.from({ length: Math.min(quantos, 5) }, (_, i) => `  ◯ general-purpose  ${descricao} ${i + 1}          12s · ↑ 72 tokens`),
  ...(quantos > 5 ? [`  ↓ ${quantos - 5} more`] : []),
];
const comPainel = (conteudo: string, linhas: string[]) => [BORDA, `❯ ${conteudo}`, BORDA, ...linhas].join("\n");

test("painel de subagentes abaixo da caixa: ela continua lida no Claude, com o cursor dentro", () => {
  const ctx = { provedor: "claude", linhaDoCursor: 1 };
  for (const n of [2, 5, 8]) {
    for (const descricao of ["Conferir parte", "Yes, conferir"]) {
      const vazia = comPainel("", PAINEL(n, descricao));
      assert.equal(caixaVaziaNaTela(vazia, ctx), true, `${n} subagentes, ${descricao}`);
      assert.equal(haDialogoNaTela(vazia, ctx), false);
      assert.equal(estadoDaCaixa(comPainel("um pedido", PAINEL(n, descricao)), "um pedido", ctx), "mesmo-texto", `${n} subagentes com texto`);
    }
  }
  const oito = comPainel("um pedido", PAINEL(8));
  assert.equal(caixaIdentificada(oito, { provedor: "claude", linhaDoCursor: 9 }), false, "cursor fora da caixa");
  assert.equal(caixaIdentificada(oito), false, "sem contexto o limite de linhas continua");
  assert.equal(caixaIdentificada(oito, { provedor: "codex", linhaDoCursor: 1 }), false, "no Codex o limite continua");
  assert.equal(haDialogoNaTela(comPainel("", [...PAINEL(5), " Do you want to proceed?", " 1. Yes", " Esc to cancel"]), ctx), true);
  const focoNoPainel = comPainel("", ["  ⏵⏵ bypass permissions on", "  ● main", "  ❯ ◯ general-purpose  Conferir parte 1"]);
  assert.equal(caixaVaziaNaTela(focoNoPainel, ctx), false);
  assert.equal(caixaIdentificada(focoNoPainel, ctx), false);
});

test("saída contínua por 1 s depois da colagem: o Enter sai e o pedido é entregue uma vez", async () => {
  const { s, id } = await ociosa();
  // Depois do texto escrito, por 1 s toda leitura da tela vê chegar saída nova enquanto espera o emulador.
  let fim = 0;
  const escrever = s.escrever.bind(s);
  s.escrever = (t: string) => {
    escrever(t);
    if (t !== "\r") fim = Date.now() + 1_000;
  };
  const ler = s.telaAtualSincronizada.bind(s);
  s.telaAtualSincronizada = async () => {
    const tela = await ler();
    if (Date.now() < fim) s.seqDaTela += 1;
    return tela;
  };
  s.enfileirarQuandoOcioso("pedido com a tela mudando");
  await esperarAte(() => prompts(id).length === 1, 8_000, "o Enter sair");
  await esperarAte(() => s.pendentesDaFila().length === 0, 8_000, "o recibo");
  await dormir(500);
  assert.equal(prompts(id).length, 1);
  assert.equal(s.retidos.length, 0);
});

const enters = (id: string) => doCli(id).filter((l) => l.modo === "enter").length;
const PASSOS = { reciboVigiaPassosMs: [400, 400, 400, 400] };

async function comAmbiente(vars: Record<string, string>) {
  Object.assign(process.env, vars);
  try {
    return await ociosa("claude", undefined, PASSOS);
  } finally {
    for (const v of Object.keys(vars)) delete process.env[v];
  }
}

test("tela ilegível depois de um Enter aceito, com o recibo após 4 s: entregue uma vez, um Enter só, nada retido", async () => {
  const { s, id } = await comAmbiente({ FAKE_ILEGIVEL_APOS_ENTER: "1", FAKE_ACEITA_APOS_MS: "4000" });
  s.enfileirarQuandoOcioso("pedido de recibo atrasado");
  await esperarAte(() => s.estado.status === "working", 12_000, "o recibo atrasado");
  await esperarAte(() => s.pendentesDaFila().length === 0, 8_000, "a baixa");
  assert.equal(enters(id), 1);
  assert.equal(prompts(id).length, 1);
  assert.equal(s.retidos.length, 0);
  assert.equal(s.digitacaoSuspensaEm, null);
});

test("tela ilegível sem recibo até o fim: retido e suspenso, nenhuma tecla a mais", async () => {
  const { s, id } = await comAmbiente({ FAKE_ILEGIVEL_APOS_ENTER: "1", FAKE_NAO_CONFIRMA: "1" });
  s.enfileirarQuandoOcioso("pedido sem recibo");
  await esperarAte(() => s.retidos.length === 1, 20_000, "o pedido ficar retido");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(s.retidos[0].naoEnviado, undefined);
  assert.equal(enters(id), 1);
});

test("tela ilegível e a caixa volta com o mesmo texto: o Enter se repete e o pedido é entregue", async () => {
  const { s, id } = await comAmbiente({ FAKE_ILEGIVEL_POR_MS: "2000", FAKE_IGNORA_ENTER: "1" });
  s.enfileirarQuandoOcioso("pedido que ficou na caixa");
  await esperarAte(() => prompts(id).length === 1, 15_000, "o Enter repetido");
  await esperarAte(() => s.pendentesDaFila().length === 0, 8_000, "a baixa");
  assert.equal(enters(id), 2);
  assert.equal(s.retidos.length, 0);
});

test("digitação suspensa e a tela mudando sem parar (contadores de subagentes): com texto na caixa nada sai; com ela vazia o pedido sai", async () => {
  const { s, id } = await ociosa();
  let texto = "rascunho";
  let n = 0;
  const contadores = setInterval(() => s.guardarEEmitir(caixaCom(texto, `  ${(n += 1)} tokens`)), 60);
  try {
    await dormir(200);
    suspenderPorRascunho(s);
    s.enfileirarQuandoOcioso("pedido com subagentes");
    await dormir(1_500);
    assert.equal(prompts(id).length, 0, "nada é digitado por cima do rascunho");
    assert.notEqual(s.digitacaoSuspensaEm, null);
    texto = "";
    await esperarAte(() => s.digitacaoSuspensaEm === null, 5_000, "a suspensão acabar sem o terminal ficar mudo");
  } finally {
    clearInterval(contadores);
  }
  await esperarAte(() => prompts(id).length === 1, 8_000, "o pedido sair");
});

test("a caixa volta vazia no mesmo terminal: o retido que não saiu sai primeiro, depois os outros", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s, id } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  s.retidos.push({ texto: "primeiro", em: 1, id: "0000bbbb", incerto: true, naoEnviado: true });
  suspenderPorRascunho(s);
  s.guardarEEmitir(caixaCom("primeiro"));
  s.enfileirarQuandoOcioso("segundo");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  await esperarAte(() => doCli(id).some((l) => l.modo === "redimensionou" && l.colunas === 120), 5_000, "o redesenho");
  assert.equal(prompts(id).length, 0);
  s.guardarEEmitir(caixaCom(""));
  await esperarAte(() => prompts(id).length === 2, 20_000, "os dois saírem");
  assert.deepEqual(prompts(id), ["primeiro", "segundo"]);
  assert.equal(s.retidos.length, 0);
});

test("trava conferida na hora de reiniciar: vale só a mesma trava, ociosa e sem rascunho; o motivo acompanha a tela", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s, id } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  s.guardarEEmitir(SEM_CAIXA);
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada !== null, 6_000, "a trava");
  const desde = s.filaTravada!.desde;
  assert.equal(await aindaTravada(s, desde), true);
  assert.equal(await aindaTravada(s, desde - 1), false);
  assert.equal(await aindaTravada(s, NaN), false);
  s.hooksVivos = false;
  assert.equal(await aindaTravada(s, desde), false, "sem eventos dos hooks os subagentes não são contados");
  s.hooksVivos = true;
  s.subagentePerdido = true;
  assert.equal(await aindaTravada(s, desde), false, "o rastreio perdeu um subagente");
  s.subagentePerdido = false;
  await esperarAte(() => !s.soltandoFila && s.filaQuandoIdle.length === 1, 3_000, "a tentativa terminar");
  const frente = s.filaQuandoIdle[0];
  frente.em += 1;
  assert.equal(await aindaTravada(s, desde), false, "outro pedido na frente: a fila andou");
  frente.em -= 1;
  await esperarAte(() => doCli(id).some((l) => l.modo === "redimensionou" && l.colunas === 120), 5_000, "o redesenho");
  // O dono escreve depois da primeira captura, e o rascunho fica lá.
  s.registrarEscritaDeFora("rascunho");
  s.guardarEEmitir(caixaCom("rascunho"));
  s.escritaDeForaEm = Date.now() - 3_600_000;
  s.spawnEm = Date.now() - 2 * 3_600_000;
  await esperarAte(() => s.filaTravada?.motivo === "caixa-com-texto", 3_000, "o motivo acompanhar a tela");
  assert.equal(s.filaTravada!.podeReiniciar, false);
  assert.equal(await aindaTravada(s, desde), false);
});

test("um só pedido retido que não saiu: a caixa volta vazia e ele sai, sem outro pedido e sem reinício", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s, id } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  s.retidos.push({ texto: "sozinho", em: 1, id: "0000cccc", incerto: true, naoEnviado: true });
  s.guardarEEmitir(caixaCom("sozinho"));
  await dormir(100);
  suspenderPorRascunho(s);
  talvezSoltarFila(s);
  await dormir(700);
  assert.equal(prompts(id).length, 0);
  await esperarAte(() => doCli(id).some((l) => l.modo === "redimensionou" && l.colunas === 120), 6_000, "o redesenho");
  s.guardarEEmitir(caixaCom(""));
  await esperarAte(() => prompts(id).length === 1, 15_000, "o pedido sair");
  assert.deepEqual(prompts(id), ["sozinho"]);
});

test("comando em segundo plano: um processo nascido bem depois do CLI segura o reinício até terminar", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  s.guardarEEmitir(SEM_CAIXA);
  s.enfileirarQuandoOcioso("um pedido");
  await esperarAte(() => s.filaTravada?.podeReiniciar === true, 6_000, "a trava com o reinício liberado");
  const real = fs.readFileSync;
  const pid = s.proc!.pid;
  const linha = String(real(`/proc/${pid}/stat`));
  const campos = linha.slice(linha.lastIndexOf(")") + 2).split(" ");
  // O pai já saiu (adotado pelo processo 1), mas ele continua no grupo que o encerramento sinaliza.
  campos[1] = "1";
  campos[2] = String(pid);
  campos[19] = String(Number(campos[19]) + 300 * 100);
  // O /proc mostra um filho (com espaço e parêntese no nome) que nasceu 5 minutos depois do CLI.
  const falso = `999 (sh -c (x) y) ${campos.join(" ")}`;
  const alvo = "999999999";
  const listar = fs.readdirSync;
  (fs as { readdirSync: unknown }).readdirSync = (a: string, ...r: unknown[]) => {
    const l = (listar as (...x: unknown[]) => string[])(a, ...r);
    return a === "/proc" ? [...l, alvo] : l;
  };
  let texto = falso;
  let linhaDeComando = "";
  (fs as { readFileSync: unknown }).readFileSync = (a: string, ...r: unknown[]) =>
    a === `/proc/${alvo}/stat` ? texto : a === `/proc/${alvo}/cmdline` ? linhaDeComando : (real as (...x: unknown[]) => unknown)(a, ...r);
  try {
    await esperarAte(() => s.filaTravada?.podeReiniciar === false, 3_000, "o comando segurar o reinício");
    // Nascido junto com o CLI: um servidor MCP não segura, um comando do agente segura.
    campos[19] = linha.slice(linha.lastIndexOf(")") + 2).split(" ")[19];
    campos[1] = String(pid);
    texto = `999 (node) ${campos.join(" ")}`;
    linhaDeComando = "node\0/srv/mcp/servidor.js\0";
    await esperarAte(() => s.filaTravada?.podeReiniciar === true, 3_000, "o servidor MCP não segurar");
    // Mesma idade, mas o shell que o lançou já saiu: é um comando, qualquer que seja o nome.
    campos[1] = "1";
    texto = `999 (rsync) ${campos.join(" ")}`;
    linhaDeComando = "rsync\0-a\0origem\0destino\0";
    await esperarAte(() => s.filaTravada?.podeReiniciar === false, 3_000, "o órfão do grupo segurar");
    campos[1] = String(pid);
    texto = `999 (bash) ${campos.join(" ")}`;
    linhaDeComando = "node\0/srv/mcp/servidor.js\0";
    await esperarAte(() => s.filaTravada?.podeReiniciar === true, 3_000, "liberar sem o órfão");
    linhaDeComando = "/bin/bash\0-c\0source /casa/.claude/shell-snapshots/snapshot-bash-1.sh && backup\0";
    await esperarAte(() => s.filaTravada?.podeReiniciar === false, 3_000, "o comando do primeiro minuto segurar");
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = real;
    (fs as { readdirSync: unknown }).readdirSync = listar;
  }
  await esperarAte(() => s.filaTravada?.podeReiniciar === true, 3_000, "liberar de novo");
});

test("sessão paralela com um pedido que ainda vai sair não é suspensa por ociosidade", async () => {
  const { GerenteDeSessoes } = await import("./sessoes.js");
  const { s } = await ociosa();
  (s as any).ociosoMinutos = 20;
  s.ultimaAtividadeEm = () => Date.now() - 3_600_000;
  const suspensoes: string[] = [];
  s.suspender = (motivo: string) => { suspensoes.push(motivo); return true; };
  const passar = () => (GerenteDeSessoes.prototype as any).suspenderOciosas.call({ mapaParalelas: new Map([[s.id, s]]) });
  s.retidos.push({ texto: "nao saiu", em: Date.now(), incerto: true, naoEnviado: true });
  assert.equal(s.tamanhoDaFila(), 0);
  passar();
  assert.deepEqual(suspensoes, []);
  s.retidos.length = 0;
  passar();
  assert.equal(suspensoes.length, 1);
});

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor} com o processo parado: nenhum Enter às cegas, a fila é dada como travada e o terminal novo entrega tudo na ordem`, async () => {
    const { s, id } = await ociosa(provedor, undefined, { prazoDoEcoMs: 400 });
    if (provedor === "codex") {
      s.enfileirarQuandoOcioso("aquecimento");
      await esperarAte(() => prompts(id).length === 1 && s.estado.status === "idle" && s.pendentesDaFila().length === 0, 15_000, "o primeiro turno");
      await dormir(500);
    }
    const antes = prompts(id).length;
    const escritas: string[] = [];
    const proc = s.proc!;
    const escrever = proc.write.bind(proc);
    (proc as { write: unknown }).write = (t: string) => { escritas.push(t); escrever(t); };
    process.kill(proc.pid, "SIGSTOP");
    s.enfileirarQuandoOcioso("primeiro");
    s.enfileirarQuandoOcioso("segundo");
    await esperarAte(() => s.filaTravada !== null, 8_000, "a trava");
    await dormir(1_000); // a caixa vazia da tela antiga não pode levantar a suspensão e digitar de novo
    assert.deepEqual(escritas, ["primeiro"]);
    assert.equal(s.filaTravada!.total, 2);
    assert.ok(s.retidos.every((i) => i.naoEnviado));
    if (provedor === "claude") assert.equal(s.filaTravada!.podeReiniciar, true);
    s.parar("teste");
    await s.subir("retomar");
    await esperarAte(() => prompts(id).length === antes + 2, 40_000, "os dois saírem");
    assert.deepEqual(prompts(id).slice(antes), ["primeiro", "segundo"]);
    assert.equal(s.retidos.length, 0);
  });
}

test("CLI lento: o terminal que reage dentro do prazo recebe o Enter uma vez só", async () => {
  const { s, id } = await ociosa("claude", undefined, { prazoDoEcoMs: 10_000 });
  const pid = s.proc!.pid;
  process.kill(pid, "SIGSTOP");
  s.enfileirarQuandoOcioso("devagar");
  await dormir(1_500);
  process.kill(pid, "SIGCONT");
  await esperarAte(() => prompts(id).length === 1, 10_000, "o pedido sair");
  await dormir(500);
  assert.deepEqual(prompts(id), ["devagar"]);
  assert.equal(s.retidos.length, 0);
});

for (const comIncerto of [false, true]) {
  test(`digitação suspensa sem pedido na fila${comIncerto ? ", com um incerto" : ""}: a caixa vazia encerra a suspensão, e o rascunho a mantém`, async () => {
    process.env.FAKE_NAO_REDESENHA = "1";
    const { s, id } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
    // Como no PTY de verdade: a hora da saída muda junto com a tela, e a leitura espera o emulador.
    const desenha = (texto: string) => {
      s.ultimaSaidaEm = Date.now();
      s.guardarEEmitir(caixaCom(texto));
    };
    if (comIncerto) {
      const it = { texto: "incerto", em: 1, id: "0000dddd", incerto: true, turnosAntes: s.promptsAceitos };
      s.retidos.push(it);
      s.retidosNesteProcesso.add(it);
    }
    s.registrarEscritaDeFora("rascunho");
    desenha("rascunho");
    await dormir(1_500);
    assert.notEqual(s.digitacaoSuspensaEm, null, "o rascunho segura");
    if (comIncerto) await esperarAte(() => s.filaTravada !== null, 5_000, "a trava pelo incerto");
    s.registrarEscritaDeFora("\u007f");
    desenha("");
    await esperarAte(() => s.digitacaoSuspensaEm === null, 8_000, "a suspensão acabar");
    await esperarAte(() => s.filaTravada === null, 3_000, "a trava sair");
    assert.equal(s.retidos.length, comIncerto ? 1 : 0, "o incerto fica para conferência");
    assert.equal(prompts(id).length, 0, "e não é digitado de novo");
    if (!comIncerto) return;
    s.registrarEscritaDeFora("outro rascunho");
    desenha("outro rascunho");
    await dormir(1_500);
    assert.notEqual(s.digitacaoSuspensaEm, null);
    assert.equal(s.filaTravada, null, "o incerto de antes não conta no rascunho novo");
  });
}

test("pedido retido com a caixa vazia (digitação livre): um rascunho posterior do dono não faz dele uma fila travada", async () => {
  process.env.FAKE_NAO_REDESENHA = "1";
  const { s } = await ociosa().finally(() => delete process.env.FAKE_NAO_REDESENHA);
  assert.equal(s.digitacaoSuspensaEm, null);
  reter(s, { texto: "sem recibo", em: 1, id: "0000eeee", turnosAntes: s.promptsAceitos }, "teste");
  assert.equal(s.retidos.length, 1);
  s.registrarEscritaDeFora("rascunho");
  s.ultimaSaidaEm = Date.now();
  s.guardarEEmitir(caixaCom("rascunho"));
  await dormir(1_500);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(s.filaTravada, null);
  assert.equal(noDisco(s).length, 1, "segue guardado");
});
