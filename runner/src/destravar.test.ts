import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { alimentarTela, dormir, esperarAte, lerLinhasJson, logarClaude, portaLivre, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("destravar");
const TOKEN = "teste-" + "b".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
logarClaude(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { destinoDaSessao, devolverNaoEnviadosParaAFila, devolverSemRecibo, espelharFila, talvezSoltarFila } = await import("./sessao/fila.js");
const { gravarFila } = await import("./fila-ocioso.js");
const { Sessao } = await import("./sessao.js");

const porta = await portaLivre();
const descritor = lerDescritor();
const gerente = new GerenteDeSessoes(descritor, porta);
const servidor: http.Server = criarServidor(gerente);
await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
test.after(() => {
  gerente.pararTodas("fim dos testes");
  servidor.closeAllConnections?.();
  servidor.close();
});
const ID = descritor.id;
const s = gerente.principal;

async function req(metodo: string, rota: string, corpo?: unknown): Promise<{ status: number; corpo: any }> {
  const r = await fetch(`http://127.0.0.1:${porta}${rota}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(corpo === undefined ? {} : { "Content-Type": "application/json" }) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const texto = await r.text();
  try {
    return { status: r.status, corpo: JSON.parse(texto) };
  } catch {
    return { status: r.status, corpo: texto };
  }
}
const destravar = (corpo: unknown) => req("POST", `/api/agents/${ID}/destravar`, corpo);

const claudes = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude");
const promptsDe = (texto: string) => claudes().filter((l) => l.modo === "prompt" && l.texto === texto).length;
const ctrlCs = () => claudes().filter((l) => l.modo === "ctrl-c").length;
const filaEmDisco = (): Array<Record<string, any>> => {
  try {
    return JSON.parse(fs.readFileSync(s.arquivoDaFila, "utf8")).itens;
  } catch {
    return [];
  }
};

const BLOCO = "Ajuste o painel conforme a lista abaixo, com cuidado.\n- item de teste com acentuação e vírgulas\n\nSegundo parágrafo normal, explicando o contexto.\n";
function textoLongo(n: number): string {
  let t = "";
  while (t.length < n) t += BLOCO;
  return t.slice(0, n - 1) + ".";
}

/** O agente falso com a caixa que cresce com as linhas, como o Claude de verdade, e o Ctrl+C que apaga o texto. */
async function subirComCaixaAlta(extra: Record<string, string> = {}): Promise<void> {
  if (s.proc) {
    (s.proc as { kill(): void }).kill();
    await esperarAte(() => s.proc === null, 8_000, "o terminal antigo sair");
  }
  process.env.FAKE_CAIXA_ALTA = "1";
  for (const [k, v] of Object.entries(extra)) process.env[k] = v;
  try {
    await s.subir("nova");
  } finally {
    delete process.env.FAKE_CAIXA_ALTA;
    for (const k of Object.keys(extra)) delete process.env[k];
  }
  await esperarAte(() => s.estado.status === "idle", 8_000, "o SessionStart virar idle");
  await esperarSemEnvio();
}

/** Espera o envio do teste anterior acabar de vez (a fila e a vigia de recibo), para o destravar não pegar um envio em curso. */
const esperarSemEnvio = () =>
  esperarAte(() => !s.soltandoFila && s.semRecibo.length === 0 && s.itemEmVoo === null && s.vigiaDoRecibo === null, 15_000, "o envio anterior terminar");

test("colagem de 2425 caracteres em muitas linhas (caixa mais alta que a tela): entregue uma vez, inteira, sem reter nada", async () => {
  await subirComCaixaAlta();
  const texto = textoLongo(2425);
  assert.ok(texto.split("\n").length > 60);
  s.enfileirarQuandoOcioso(texto);
  await esperarAte(() => promptsDe(texto) === 1, 25_000, "o texto inteiro chegar ao agente");
  await esperarAte(() => !s.soltandoFila && filaEmDisco().length === 0, 15_000, "a fila esvaziar");
  await dormir(500);
  assert.equal(promptsDe(texto), 1, "entregue uma vez só");
  assert.equal(s.retidos.length, 0);
  assert.equal(s.digitacaoSuspensaEm, null);
  // O terminal ficou alto o bastante para a caixa inteira (linhas do texto + folga) e voltou a 40 linhas.
  const tamanhos = claudes().filter((l) => l.modo === "tamanho").map((l) => l.linhas as number);
  assert.equal(tamanhos.length, 2, JSON.stringify(tamanhos));
  assert.ok(tamanhos[0] >= Math.ceil(texto.split("\n").length * 1.8), `o terminal alto tinha só ${tamanhos[0]} linhas`);
  assert.equal(tamanhos[1], 40);
  assert.equal(s.emulador?.rows, 40);
});

test("o pedido retido por tela que mudou no meio da colagem é marcado como não enviado e aparece em retidosLista", async () => {
  const { s: sessao } = { s };
  const texto = "pedido-que-ficou-na-caixa";
  sessao.filaQuandoIdle = [];
  const item = { texto, em: 1, digitado: true, id: "aaaa0001" };
  sessao.semRecibo.push({ item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false, escreveuAlgo: true, entradasAposEscrita: sessao.entradasManuais });
  const proc = sessao.proc;
  devolverSemRecibo(sessao, "teste");
  assert.equal(sessao.proc, proc);
  assert.deepEqual(sessao.retidos.map((i) => [i.id, i.incerto, i.naoEnviado]), [["aaaa0001", true, true]]);
  assert.deepEqual(filaEmDisco().map((i) => [i.id, i.incerto, i.naoEnviado]), [["aaaa0001", true, true]]);
  const visao = (await req("GET", `/api/agents/${ID}`)).corpo.data;
  assert.equal(visao.retidosIncertos, 1);
  assert.deepEqual(visao.retidosLista, [{ id: "aaaa0001", em: 1, msg: null, chegou: "nao" }]);
  assert.equal(JSON.stringify(visao).includes(texto), false, "a lista não leva o texto");

  // Alguém de fora escreve no terminal com efeito no texto: o pedido vira incerto comum, também no disco.
  sessao.registrarEscritaDeFora("x");
  assert.equal(sessao.retidos[0].naoEnviado, undefined);
  assert.equal(filaEmDisco()[0].naoEnviado, undefined);
  assert.equal((await req("GET", `/api/agents/${ID}`)).corpo.data.retidosLista[0].chegou, "incerto");
  sessao.retidos = [];
  sessao.digitacaoSuspensaEm = null;
});

test("o retido não enviado NÃO é marcado se alguém de fora escreveu depois do texto, nem se o Enter já foi dado", async () => {
  s.retidos = [];
  s.semRecibo.push(
    { item: { texto: "a", em: 1, digitado: true, id: "aaaa0002" }, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false, escreveuAlgo: true, entradasAposEscrita: s.entradasManuais - 1 },
    { item: { texto: "b", em: 2, digitado: true, id: "aaaa0003" }, promptsAntes: 0, aguardando: false, enterEscrito: true, interrompido: false, escreveuAlgo: true, entradasAposEscrita: s.entradasManuais },
  );
  devolverSemRecibo(s, "teste");
  assert.deepEqual(s.retidos.map((i) => [i.id, i.incerto, i.naoEnviado]), [["aaaa0002", true, undefined], ["aaaa0003", true, undefined]]);
  s.retidos = [];
});

test("terminal novo: o retido não enviado volta para a frente da fila e é entregue uma vez; o incerto comum continua retido", async () => {
  await subirComCaixaAlta();
  s.retidos = [];
  s.filaQuandoIdle = [];
  const destino = destinoDaSessao(s);
  s.retidos.push(
    { texto: "incerto-comum", em: 1, digitado: true, incerto: true, id: "bbbb0001", destino },
    { texto: "nunca-chegou-1", em: 2, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0002", destino },
    { texto: "nunca-chegou-2", em: 3, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0003", destino },
    { texto: "com-\rcontrole", em: 4, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0004", destino },
  );
  (s.proc as { kill(): void }).kill();
  await esperarAte(() => s.proc === null, 8_000, "o terminal antigo sair");
  // Sem transcript no disco o "retomar" abre uma conversa NOVA: o destino mudou, e nenhum pedido volta sozinho.
  await s.subir("retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000, "o terminal novo ficar ocioso");
  await dormir(500);
  assert.equal(promptsDe("nunca-chegou-1"), 0, "outra conversa: o pedido não vai sozinho");
  assert.equal(s.retidos.length, 4);
  // Na mesma conversa (mesmo destino) o não enviado volta para a frente da fila e é entregue uma vez.
  const agora = destinoDaSessao(s);
  for (const it of s.retidos) it.destino = agora;
  devolverNaoEnviadosParaAFila(s);
  talvezSoltarFila(s);
  await esperarAte(() => promptsDe("nunca-chegou-1") === 1 && promptsDe("nunca-chegou-2") === 1, 25_000, "os dois voltarem e serem entregues");
  assert.equal(promptsDe("incerto-comum"), 0, "o incerto comum nunca vai sozinho");
  assert.deepEqual(s.retidos.map((i) => i.texto), ["incerto-comum", "com-\rcontrole"], "o texto com caractere de controle nunca volta sozinho");
  const ordem = claudes().filter((l) => l.modo === "prompt" && /^nunca-chegou/.test(l.texto)).map((l) => l.texto);
  assert.deepEqual(ordem.slice(-2), ["nunca-chegou-1", "nunca-chegou-2"], "na ordem em que estavam");
  s.retidos = [];
});

test("reinício do runner: o item não enviado do disco volta limpo para a frente da fila; o incerto comum fica retido", async () => {
  const id = "sess-reinicio";
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const arquivo = path.join(pasta, "fila-ocioso", `${id}.json`);
  const nova = (): InstanceType<typeof Sessao> =>
    new Sessao({ id, slug: id, config: { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" } as never }, porta, {
      arquivoDeEstado: path.join(pasta, "runner-state.json"),
      pastaDeEstado: pasta,
    } as never);
  const destino = destinoDaSessao(nova());
  gravarFila(arquivo, [
    { texto: "incerto-antigo", em: 1, digitado: true, incerto: true, id: "cccc0001" },
    { texto: "comum-na-fila", em: 2, id: "cccc0002" },
    { texto: "nao-enviado-antigo", em: 3, digitado: true, incerto: true, naoEnviado: true, id: "cccc0003", destino },
    { texto: "de-outro-destino", em: 4, digitado: true, incerto: true, naoEnviado: true, id: "cccc0004", destino: "codex|assinatura|outra-conversa" },
    { texto: "sem-destino", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "cccc0005" },
  ], "teste");
  const s2 = new Sessao({ id, slug: id, config: { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" } as never }, porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
  } as never);
  assert.deepEqual(s2.filaQuandoIdle.map((i) => [i.texto, i.digitado, i.incerto, i.naoEnviado]), [["nao-enviado-antigo", undefined, undefined, undefined], ["comum-na-fila", undefined, undefined, undefined]]);
  assert.deepEqual(s2.retidos.map((i) => [i.texto, i.naoEnviado]), [["incerto-antigo", undefined], ["de-outro-destino", true], ["sem-destino", true]], "destino diferente ou ausente continua retido");
  const noDisco = JSON.parse(fs.readFileSync(arquivo, "utf8")).itens;
  assert.deepEqual(noDisco.map((i: any) => [i.texto, i.naoEnviado]), [["nao-enviado-antigo", undefined], ["comum-na-fila", undefined], ["incerto-antigo", undefined], ["de-outro-destino", true], ["sem-destino", true]]);
  s2.parar("fim do teste");
});

test("POST /destravar: corpo inválido é 400 com o motivo", async () => {
  for (const corpo of [{ reenviar: "aaaa0001" }, { reenviar: ["../x"] }, { reenviar: ["aaaa0001", "aaaa0001"] }, { reenviar: Array(21).fill("aaaa0001") }, { aceitarDuplicar: "sim" }]) {
    const r = await destravar(corpo);
    assert.equal(r.status, 400, JSON.stringify(corpo).slice(0, 50));
    assert.match(r.corpo.error, /reenviar|aceitarDuplicar/);
    assert.ok(r.corpo.code);
  }
});

test("destravar: caixa com texto que ninguém vai enviar leva UM Ctrl+C, o pedido volta para a frente da fila e é entregue uma vez", async () => {
  await subirComCaixaAlta();
  s.retidos = [];
  const texto = "reenviado-depois-do-destravar";
  const sujo = textoLongo(2000);
  const antes = ctrlCs();
  // O que ficou na caixa: um texto multilinha, mais alto que a tela, que ninguém vai enviar.
  s.escrever(sujo);
  await dormir(600);
  s.retidos.push({ texto, em: 5, digitado: true, incerto: true, naoEnviado: true, id: "dddd0001" });
  s.digitacaoSuspensaEm = Date.now();
  assert.equal((await req("GET", `/api/agents/${ID}`)).corpo.data.digitacaoSuspensa, true);

  const r = await destravar({ reenviar: ["dddd0001"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo, { success: true, data: { destravado: true, reenfileirados: ["dddd0001"] } });
  assert.equal(ctrlCs() - antes, 1, "um Ctrl+C só");
  assert.equal(s.digitacaoSuspensaEm, null);
  await esperarAte(() => promptsDe(texto) === 1, 25_000, "o pedido ser entregue");
  await esperarSemEnvio();
  assert.equal(claudes().filter((l) => l.modo === "prompt" && l.texto === sujo.trim()).length, 0, "o texto que ficou na caixa nunca foi enviado");
  assert.equal(s.retidos.length, 0);
});

test("destravar com a caixa vazia: nenhuma tecla é escrita, e o pedido volta para a fila", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [{ texto: "caixa-vazia-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "dddd0002" }];
  s.digitacaoSuspensaEm = Date.now();
  const antes = ctrlCs();
  const r = await destravar({ reenviar: ["dddd0002"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(ctrlCs(), antes, "com a caixa vazia o Ctrl+C nunca é mandado");
  await esperarAte(() => promptsDe("caixa-vazia-1") === 1, 25_000, "o pedido ser entregue");
  await esperarSemEnvio();
});

test("destravar recusa com 409 e SEM escrever nada: diálogo aberto, pedido de chegada incerta sem aceitarDuplicar, id desconhecido", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [
    { texto: "incerto-1", em: 5, digitado: true, incerto: true, id: "eeee0001" },
    { texto: "nao-enviado-1", em: 6, digitado: true, incerto: true, naoEnviado: true, id: "eeee0002" },
  ];
  espelharFila(s);
  const antes = ctrlCs();
  const incerto = await destravar({ reenviar: ["eeee0001"] });
  assert.equal(incerto.status, 409);
  assert.equal(incerto.corpo.code, "CHEGADA_INCERTA");
  assert.match(incerto.corpo.howToFix, /aceitarDuplicar/);
  const desconhecido = await destravar({ reenviar: ["ffff9999"] });
  assert.equal(desconhecido.status, 409);
  assert.equal(desconhecido.corpo.code, "PEDIDO_NAO_RETIDO");

  // Diálogo de permissão na tela: um Ctrl+C ali poderia responder.
  await alimentarTela(s, "\u001b[2J\u001b[HMake auto mode your default permission mode?\r\n\r\n Auto mode lets Claude handle permission prompts automatically.\r\n ❯ Yes, set auto mode as my default permission mode\r\n   No, keep Default\r\n");
  const dialogo = await destravar({ reenviar: ["eeee0002"] });
  assert.equal(dialogo.status, 409);
  assert.equal(dialogo.corpo.code, "DIALOGO_ABERTO");
  // Um menu que o leitor não reconhece como diálogo também é recusado, sem tecla nenhuma.
  await alimentarTela(s, "\u001b[2J\u001b[H Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n");
  const menu = await destravar({ reenviar: ["eeee0002"] });
  assert.equal(menu.status, 409);
  assert.match(menu.corpo.code, /^(DIALOGO_ABERTO|CAIXA_NAO_RECONHECIDA)$/);
  assert.equal(ctrlCs(), antes, "nenhuma tecla foi escrita");
  assert.deepEqual(s.retidos.map((i) => i.id), ["eeee0001", "eeee0002"], "tudo continua retido");
  assert.equal(filaEmDisco().length, 2);

  // Com aceitarDuplicar o incerto passa (caixa vazia na tela falsa).
  await alimentarTela(s, "\u001b[2J\u001b[H❯ \r\n? for shortcuts\r\n");
  const ok = await destravar({ reenviar: ["eeee0001"], aceitarDuplicar: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  await esperarAte(() => promptsDe("incerto-1") === 1, 25_000, "o pedido ser entregue");
  await esperarSemEnvio();
  s.retidos = [];
});

test("destravar: se o Ctrl+C não esvazia a caixa, 409 CAIXA_NAO_LIMPOU, tudo continua retido; um segundo Ctrl+C dentro de 5 s é recusado", async () => {
  await subirComCaixaAlta({ FAKE_CTRLC_NAO_LIMPA: "1" });
  await esperarSemEnvio();
  s.retidos = [{ texto: "preso-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "ffff0001" }];
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  s.escrever("texto que fica na caixa mesmo com Ctrl+C");
  await dormir(600);
  const antes = ctrlCs();
  const r = await destravar({ reenviar: ["ffff0001"] });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_NAO_LIMPOU");
  assert.match(r.corpo.howToFix, /Reiniciar/);
  assert.equal(ctrlCs() - antes, 1);
  assert.deepEqual(s.retidos.map((i) => i.id), ["ffff0001"]);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(filaEmDisco().length, 1);

  const segundo = await destravar({ reenviar: ["ffff0001"] });
  assert.equal(segundo.status, 409);
  assert.equal(segundo.corpo.code, "AGUARDE");
  assert.equal(ctrlCs() - antes, 1, "o segundo Ctrl+C não foi mandado");
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
});

test("destravar recusa na hora (409 ENVIO_EM_CURSO) se a cadeia de envio está ocupada, sem esperar a vez e sem escrever", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "espera-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a001" }];
  espelharFila(s);
  s.enviosNaCadeia = 1;
  const antes = ctrlCs();
  try {
    const r = await destravar({ reenviar: ["1111a001"] });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.code, "ENVIO_EM_CURSO");
  } finally {
    s.enviosNaCadeia = 0;
  }
  assert.equal(ctrlCs(), antes);
  assert.deepEqual(s.retidos.map((i) => i.id), ["1111a001"]);
  s.retidos = [];
  espelharFila(s);
});

test("destravar: se a fila não grava no disco, 503 FILA_NAO_GRAVADA, o pedido continua retido e nada é reenviado", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "nao-grava-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a002" }];
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  const arquivo = s.arquivoDaFila;
  (s as { arquivoDaFila: string }).arquivoDaFila = "/dev/null/fila-que-nao-grava.json";
  try {
    const r = await destravar({ reenviar: ["1111a002"] });
    assert.equal(r.status, 503, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "FILA_NAO_GRAVADA");
  } finally {
    (s as { arquivoDaFila: string }).arquivoDaFila = arquivo;
  }
  assert.deepEqual(s.retidos.map((i) => [i.id, i.naoEnviado]), [["1111a002", true]]);
  assert.equal(s.filaQuandoIdle.length, 0);
  assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação continua suspensa");
  await dormir(300);
  assert.equal(promptsDe("nao-grava-1"), 0);
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  espelharFila(s);
});

test("escrita de fora com a fila sem gravar: a marca de não enviado fica como estava e o motivo é devolvido", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "marca-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a003", destino: destinoDaSessao(s) }];
  espelharFila(s);
  const arquivo = s.arquivoDaFila;
  (s as { arquivoDaFila: string }).arquivoDaFila = "/dev/null/fila-que-nao-grava.json";
  try {
    const motivo = s.registrarEscritaDeFora("x");
    assert.equal(typeof motivo, "string");
    assert.equal(s.retidos[0].naoEnviado, true, "a marca não foi tirada");
  } finally {
    (s as { arquivoDaFila: string }).arquivoDaFila = arquivo;
  }
  assert.equal(s.registrarEscritaDeFora("x"), null);
  assert.equal(s.retidos[0].naoEnviado, undefined);
  s.retidos = [];
  espelharFila(s);
});

test("destravar sem terminal vivo é 409 SEM_TERMINAL", async () => {
  (s.proc as { kill(): void }).kill();
  await esperarAte(() => s.proc === null, 8_000, "o terminal sair");
  const r = await destravar({});
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, "SEM_TERMINAL");
});
