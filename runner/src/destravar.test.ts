import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { alimentarTela, dormir, esperarAte, lerLinhasJson, logarClaude, portaLivre, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("destravar");
process.env.DGCLAW_ESPERA_CAIXA_MS = "2000";   // a espera de 30 s pela caixa com o texto inteiro, encurtada para o teste do Enter retido
const TOKEN = "teste-" + "b".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
logarClaude(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { devolverSemRecibo, escritoDe, espelharFila, registrarEscrito, talvezSoltarFila, textoSemControle } = await import("./sessao/fila.js");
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
  sessao.semRecibo.push({ item, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false, escreveuAlgo: true, entradasAposEscrita: sessao.entradasManuais, textoEnviado: texto, escritoAte: texto.length });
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

test("terminal novo: NENHUM retido volta sozinho para a fila (nem o não enviado, nem na conversa retomada); os pedidos seguintes saem normalmente", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [];
  s.filaQuandoIdle = [];
  s.retidos.push(
    { texto: "incerto-comum", em: 1, digitado: true, incerto: true, id: "bbbb0001" },
    { texto: "nunca-chegou-1", em: 2, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0002" },
    { texto: "nunca-chegou-2", em: 3, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0003" },
  );
  espelharFila(s);
  (s.proc as { kill(): void }).kill();
  await esperarAte(() => s.proc === null, 8_000, "o terminal antigo sair");
  await s.subir("retomar");
  await esperarAte(() => s.estado.status === "idle", 8_000, "o terminal novo ficar ocioso");
  // Mesmo com a conversa original marcada como retomada, nada volta sozinho.
  s.retomando = { sessionId: s.estado.sessionId as string, em: Date.now() };
  s.enfileirarQuandoOcioso("pedido-seguinte");
  talvezSoltarFila(s);
  await esperarAte(() => promptsDe("pedido-seguinte") === 1, 25_000, "o pedido seguinte ser entregue apesar dos retidos");
  await dormir(500);
  for (const t of ["incerto-comum", "nunca-chegou-1", "nunca-chegou-2"]) assert.equal(promptsDe(t), 0, `${t} não vai sozinho`);
  assert.deepEqual(s.retidos.map((i) => i.texto), ["incerto-comum", "nunca-chegou-1", "nunca-chegou-2"]);
  assert.deepEqual(filaEmDisco().map((i) => i.texto), ["incerto-comum", "nunca-chegou-1", "nunca-chegou-2"], "continuam guardados no disco");
  s.retomando = null;
  s.retidos = [];
  espelharFila(s);
});

test("retido que não é o primeiro da fila de retidos não trava os pedidos seguintes (vários pedidos, em ordem)", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.filaQuandoIdle = [];
  s.retidos = [{ texto: "preso", em: 1, digitado: true, incerto: true, naoEnviado: true, id: "bbbb0010" }];
  s.enfileirarQuandoOcioso("seguinte-1");
  s.enfileirarQuandoOcioso("seguinte-2");
  await esperarAte(() => promptsDe("seguinte-1") === 1 && promptsDe("seguinte-2") === 1, 30_000, "os dois pedidos seguintes saírem");
  assert.equal(promptsDe("preso"), 0);
  assert.equal(s.retidos.length, 1);
  s.retidos = [];
  espelharFila(s);
});

test("reinício do runner: NENHUM retido volta sozinho para a fila; o não enviado fica retido e só o pedido comum fica na fila", async () => {
  const id = "sess-reinicio";
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const arquivo = path.join(pasta, "fila-ocioso", `${id}.json`);
  fs.writeFileSync(path.join(pasta, "runner-state.json"), JSON.stringify({ sessionId: "11111111-2222-3333-4444-555555555555", escolha: { provedor: "claude", auth: "assinatura", modelo: "" } }));
  gravarFila(arquivo, [
    { texto: "incerto-antigo", em: 1, digitado: true, incerto: true, id: "cccc0001" },
    { texto: "comum-na-fila", em: 2, id: "cccc0002" },
    { texto: "nao-enviado-antigo", em: 3, digitado: true, incerto: true, naoEnviado: true, id: "cccc0003" },
  ], "teste");
  const s2 = new Sessao({ id, slug: id, config: { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" } as never }, porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
  } as never);
  assert.deepEqual(s2.filaQuandoIdle.map((i) => i.texto), ["comum-na-fila"], "só o pedido comum fica na fila");
  assert.deepEqual(s2.retidos.map((i) => [i.texto, i.naoEnviado]), [["incerto-antigo", undefined], ["nao-enviado-antigo", true]]);
  const noDisco = JSON.parse(fs.readFileSync(arquivo, "utf8")).itens;
  assert.deepEqual(noDisco.map((i: any) => [i.texto, i.naoEnviado]), [["incerto-antigo", undefined], ["comum-na-fila", undefined], ["nao-enviado-antigo", true]]);
  s2.parar("fim do teste");
});

test("destravar: se o terminal mudou ou alguém escreveu depois do texto, NÃO manda Ctrl+C (409 CAIXA_MEXIDA); com a caixa vazia só descarta o pedido (nada volta à fila)", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [];
  const sujo = textoLongo(2000);
  s.escrever(sujo);
  await dormir(600);
  const item = { texto: sujo + "\nCAUDA", em: 5, digitado: true, incerto: true, naoEnviado: true as const, id: "dddd0009" };
  s.retidos.push(item);
  registrarEscrito(item, sujo, s.proc, s.entradasManuais);
  s.digitacaoSuspensaEm = Date.now();
  // Edição manual depois da escrita: o contador andou.
  s.escrever(" edição do dono");
  await dormir(600);
  let antes = ctrlCs();
  let r = await destravar({ descartar: ["dddd0009"] });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_MEXIDA");
  assert.match(r.corpo.howToFix ?? r.corpo.comoResolver ?? "", /limpar a caixa à mão/);
  assert.equal(ctrlCs(), antes, "nenhuma tecla foi escrita");
  assert.equal(s.retidos.length, 1, "o pedido continua retido");
  // Outro terminal: o PTY guardado já não é o de agora.
  registrarEscrito(item, sujo, {} as never, s.entradasManuais);
  r = await destravar({ descartar: ["dddd0009"] });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_MEXIDA");
  assert.equal(ctrlCs(), antes);
  // O dono limpou a caixa à mão: com a caixa vazia o pedido é descartado e NÃO volta para a fila, sem Ctrl+C.
  s.escrever("\u0003");
  await dormir(600);
  antes = ctrlCs();
  r = await destravar({ descartar: ["dddd0009"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(ctrlCs(), antes, "caixa vazia: sem Ctrl+C");
  await dormir(500);
  assert.equal(promptsDe(item.texto), 0, "o pedido descartado nunca é enviado");
  assert.equal(s.retidos.length, 0);
  assert.equal(s.filaQuandoIdle.length, 0);
  await esperarSemEnvio();
  s.retidos = [];
});

test("POST /destravar: corpo inválido é 400 com o motivo", async () => {
  for (const corpo of [{ descartar: "aaaa0001" }, { descartar: ["../x"] }, { descartar: ["aaaa0001", "aaaa0001"] }, { descartar: Array(21).fill("aaaa0001") }]) {
    const r = await destravar(corpo);
    assert.equal(r.status, 400, JSON.stringify(corpo).slice(0, 50));
    assert.match(r.corpo.error, /descartar/);
    assert.ok(r.corpo.code);
  }
});

test("destravar: caixa com texto que ninguém vai enviar leva UM Ctrl+C, o pedido é descartado, não volta à fila e a fila seguinte anda", async () => {
  await subirComCaixaAlta();
  s.retidos = [];
  const sujo = textoLongo(2000);
  // O pedido foi escrito até o fim e a digitação parou ali: o que está na caixa é o que o runner escreveu, sem Enter.
  const texto = sujo + "\nCAUDA-QUE-NAO-FOI-ESCRITA";
  const antes = ctrlCs();
  s.escrever(sujo);
  await dormir(600);
  const item = { texto, em: 5, digitado: true, incerto: true, naoEnviado: true as const, id: "dddd0001" };
  s.retidos.push(item);
  registrarEscrito(item, sujo, s.proc, s.entradasManuais);
  s.digitacaoSuspensaEm = Date.now();
  assert.equal((await req("GET", `/api/agents/${ID}`)).corpo.data.digitacaoSuspensa, true);

  const r = await destravar({ descartar: ["dddd0001"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo, { success: true, data: { destravado: true, descartados: ["dddd0001"], estados: { dddd0001: "naoEnviado" } } });
  assert.equal(ctrlCs() - antes, 1, "um Ctrl+C só");
  assert.equal(s.digitacaoSuspensaEm, null);
  assert.equal(s.retidos.length, 0);
  assert.equal(s.filaQuandoIdle.length, 0, "nada voltou para a fila");
  assert.deepEqual(filaEmDisco(), [], "o arquivo da fila não guarda o pedido descartado");
  // A fila seguinte anda: um pedido novo, depois do destravar, é digitado e entregue uma vez.
  s.enfileirarQuandoOcioso("pedido-seguinte-depois-do-destravar");
  await esperarAte(() => promptsDe("pedido-seguinte-depois-do-destravar") === 1, 25_000, "o pedido seguinte ser entregue");
  await esperarSemEnvio();
  assert.equal(promptsDe(texto), 0, "o pedido descartado nunca foi enviado");
  assert.equal(claudes().filter((l) => l.modo === "prompt" && l.texto === sujo.trim()).length, 0, "o texto parcial que ficou na caixa nunca foi enviado");
});

test("destravar: o que está na caixa precisa ser o trecho que o runner escreveu, também com borda e rodapé; texto de outra origem recusa sem tecla", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [];
  const item = { texto: "pedido que o runner escreveu e não é o da caixa", em: 5, digitado: true, incerto: true, naoEnviado: true as const, id: "dddd0003" };
  s.retidos.push(item);
  s.digitacaoSuspensaEm = Date.now();
  const antes = ctrlCs();
  s.escrever(textoLongo(2000).replace(/item/g, "coisa"));   // texto de outra origem, mais alto que a tela (tela com borda e rodapé do Claude)
  registrarEscrito(item, item.texto, s.proc, s.entradasManuais);
  await dormir(600);
  const r = await destravar({ descartar: ["dddd0003"] });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_NAO_RECONHECIDA");
  assert.equal(ctrlCs(), antes, "nenhuma tecla foi escrita");
  assert.deepEqual(s.retidos.map((i) => i.id), ["dddd0003"]);
  // Sem trecho escrito conhecido (o terminal em que o pedido foi escrito já não existe), a caixa com texto nunca é apagada por palpite.
  s.retidos = [{ texto: "sem-trecho", em: 6, digitado: true, incerto: true, naoEnviado: true, id: "dddd0004" }];
  const r2 = await destravar({ descartar: ["dddd0004"] });
  assert.equal(r2.status, 409);
  assert.equal(r2.corpo.code, "CAIXA_NAO_RECONHECIDA");
  assert.equal(ctrlCs(), antes);
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  s.escrever("\u0003");
  await dormir(600);
});

test("destravar: tecla do dono sem redesenho depois dela é tela antiga (409 TELA_ANTIGA), e nenhum Ctrl+C sai", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [];
  const sujo = textoLongo(2000);
  s.escrever(sujo);
  await dormir(600);
  const item = { texto: sujo, em: 5, digitado: true, incerto: true, id: "dddd0005" };
  s.retidos.push(item);
  registrarEscrito(item, sujo, s.proc, s.entradasManuais);
  const antes = ctrlCs();
  s.registrarEscritaDeFora("x");   // o dono digitou e o terminal ainda não redesenhou: a tela é a imagem de antes da tecla
  try {
    const r = await destravar({ descartar: ["dddd0005"] });
    assert.equal(r.status, 409, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "TELA_ANTIGA");
    assert.equal(ctrlCs(), antes, "nenhuma tecla foi escrita");
    assert.deepEqual(s.retidos.map((i) => i.id), ["dddd0005"]);
  } finally {
    s.escritaDeForaSeq = null;
    s.escritaDeForaComEfeito = false;
    s.retidos = [];
    s.digitacaoSuspensaEm = null;
    s.escrever("\u0003");
    await dormir(600);
  }
});

test("destravar com a caixa vazia: nenhuma tecla é escrita, e o pedido é só descartado", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [{ texto: "caixa-vazia-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "dddd0002" }];
  s.digitacaoSuspensaEm = Date.now();
  const antes = ctrlCs();
  const r = await destravar({ descartar: ["dddd0002"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(ctrlCs(), antes, "com a caixa vazia o Ctrl+C nunca é mandado");
  await dormir(500);
  assert.equal(promptsDe("caixa-vazia-1"), 0, "o pedido descartado nunca é enviado");
  assert.equal(s.filaQuandoIdle.length, 0);
  await esperarSemEnvio();
});

test("destravar recusa com 409 e SEM escrever nada: diálogo aberto e id desconhecido", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [
    { texto: "incerto-1", em: 5, digitado: true, incerto: true, id: "eeee0001" },
    { texto: "nao-enviado-1", em: 6, digitado: true, incerto: true, naoEnviado: true, id: "eeee0002" },
  ];
  espelharFila(s);
  const antes = ctrlCs();
  const desconhecido = await destravar({ descartar: ["ffff9999"] });
  assert.equal(desconhecido.status, 409);
  assert.equal(desconhecido.corpo.code, "PEDIDO_NAO_RETIDO");

  // Diálogo de permissão na tela: um Ctrl+C ali poderia responder.
  await alimentarTela(s, "\u001b[2J\u001b[HMake auto mode your default permission mode?\r\n\r\n Auto mode lets Claude handle permission prompts automatically.\r\n ❯ Yes, set auto mode as my default permission mode\r\n   No, keep Default\r\n");
  const dialogo = await destravar({ descartar: ["eeee0002"] });
  assert.equal(dialogo.status, 409);
  assert.equal(dialogo.corpo.code, "DIALOGO_ABERTO");
  // Um menu que o leitor não reconhece como diálogo também é recusado, sem tecla nenhuma.
  await alimentarTela(s, "\u001b[2J\u001b[H Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n");
  const menu = await destravar({ descartar: ["eeee0002"] });
  assert.equal(menu.status, 409);
  assert.match(menu.corpo.code, /^(DIALOGO_ABERTO|CAIXA_NAO_RECONHECIDA)$/);
  assert.equal(ctrlCs(), antes, "nenhuma tecla foi escrita");
  assert.deepEqual(s.retidos.map((i) => i.id), ["eeee0001", "eeee0002"], "tudo continua retido");
  assert.equal(filaEmDisco().length, 2);

  // Com a caixa vazia na tela falsa, o incerto também é só descartado (nunca reenviado).
  await alimentarTela(s, "\u001b[2J\u001b[H❯ \r\n? for shortcuts\r\n");
  const ok = await destravar({ descartar: ["eeee0001"] });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  await dormir(500);
  assert.equal(promptsDe("incerto-1"), 0, "o pedido incerto descartado nunca é reenviado");
  assert.deepEqual(s.retidos.map((i) => i.id), ["eeee0002"], "só o escolhido saiu dos retidos");
  assert.equal(s.filaQuandoIdle.length, 0);
  await esperarSemEnvio();
  s.retidos = [];
});

test("destravar: se o Ctrl+C não esvazia a caixa, 409 CAIXA_NAO_LIMPOU, tudo continua retido; um segundo Ctrl+C dentro de 5 s é recusado", async () => {
  await subirComCaixaAlta({ FAKE_CTRLC_NAO_LIMPA: "1" });
  await esperarSemEnvio();
  s.retidos = [{ texto: "preso-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "ffff0001" }];
  s.escrever("texto que fica na caixa mesmo com Ctrl+C");
  registrarEscrito(s.retidos[0], "texto que fica na caixa mesmo com Ctrl+C", s.proc, s.entradasManuais);
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  await dormir(600);
  const antes = ctrlCs();
  const r = await destravar({ descartar: ["ffff0001"] });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_NAO_LIMPOU");
  assert.match(r.corpo.howToFix, /Reiniciar/);
  assert.equal(ctrlCs() - antes, 1);
  assert.deepEqual(s.retidos.map((i) => i.id), ["ffff0001"]);
  assert.notEqual(s.digitacaoSuspensaEm, null);
  assert.equal(filaEmDisco().length, 1);

  const segundo = await destravar({ descartar: ["ffff0001"] });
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
    const r = await destravar({ descartar: ["1111a001"] });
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

test("destravar: se a fila não grava no disco, 503 FILA_NAO_GRAVADA, o pedido continua retido e nada é descartado", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "nao-grava-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a002" }];
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  const arquivo = s.arquivoDaFila;
  (s as { arquivoDaFila: string }).arquivoDaFila = "/dev/null/fila-que-nao-grava.json";
  try {
    const r = await destravar({ descartar: ["1111a002"] });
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

test("destravar sem nenhum pedido a descartar: não grava a fila (mesmo com o disco falhando), solta a digitação e responde 200", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [];
  s.digitacaoSuspensaEm = Date.now();
  const arquivo = s.arquivoDaFila;
  (s as { arquivoDaFila: string }).arquivoDaFila = "/dev/null/fila-que-nao-grava.json";
  try {
    const r = await destravar({});
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.deepEqual(r.corpo, { success: true, data: { destravado: true, descartados: [], estados: {} } });
  } finally {
    (s as { arquivoDaFila: string }).arquivoDaFila = arquivo;
  }
  assert.equal(s.digitacaoSuspensaEm, null);
});

test("destravar: arquivo da fila que existe e não dá para ler NÃO é fila vazia: 503 FILA_ILEGIVEL, nada é gravado e o pedido continua retido", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [{ texto: "ilegivel-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a006" }];
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  const arquivo = s.arquivoDaFila;
  const pasta = fs.mkdtempSync(path.join(amb.raiz, "fila-ilegivel-"));   // um diretório no lugar do arquivo: a leitura falha com EISDIR
  (s as { arquivoDaFila: string }).arquivoDaFila = pasta;
  try {
    const r = await destravar({ descartar: ["1111a006"] });
    assert.equal(r.status, 503, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "FILA_ILEGIVEL");
    assert.match(r.corpo.error, /abrir o arquivo da fila/);
  } finally {
    (s as { arquivoDaFila: string }).arquivoDaFila = arquivo;
  }
  assert.deepEqual(s.retidos.map((i) => i.id), ["1111a006"]);
  assert.deepEqual(fs.readdirSync(pasta), [], "nada foi gravado no lugar do arquivo");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação continua suspensa");
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  espelharFila(s);
});

test("destravar devolve o estado de entrega de cada pedido descartado: naoEnviado (nunca chegou ao CLI) ou incerto (pode ter chegado)", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [
    { texto: "estado-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111b001" },
    { texto: "estado-2", em: 6, digitado: true, incerto: true, id: "1111b002" },
  ];
  s.digitacaoSuspensaEm = Date.now();
  const r = await destravar({ descartar: ["1111b001", "1111b002"] });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo.data.estados, { "1111b001": "naoEnviado", "1111b002": "incerto" });
  assert.equal(JSON.stringify(r.corpo).includes("estado-1"), false, "a resposta não leva o texto dos pedidos");
  assert.equal(s.retidos.length, 0);
  espelharFila(s);
});

test("destravar: um FIFO no lugar do arquivo da fila não trava a leitura: 503 FILA_ILEGIVEL, nada é gravado e o pedido continua retido", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [{ texto: "fifo-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a007" }];
  s.digitacaoSuspensaEm = Date.now();
  const arquivo = s.arquivoDaFila;
  const fifo = path.join(fs.mkdtempSync(path.join(amb.raiz, "fila-fifo-")), "fila.json");
  execFileSync("mkfifo", [fifo]);
  (s as { arquivoDaFila: string }).arquivoDaFila = fifo;
  try {
    const r = await Promise.race([destravar({ descartar: ["1111a007"] }), dormir(10_000).then(() => "travou" as const)]);
    assert.notEqual(r, "travou", "a conferência do arquivo da fila travou num FIFO");
    assert.equal((r as { status: number }).status, 503, JSON.stringify((r as { corpo: unknown }).corpo));
    assert.equal((r as { corpo: { code: string } }).corpo.code, "FILA_ILEGIVEL");
  } finally {
    (s as { arquivoDaFila: string }).arquivoDaFila = arquivo;
  }
  assert.deepEqual(s.retidos.map((i) => i.id), ["1111a007"]);
  assert.equal(fs.statSync(fifo).isFIFO(), true, "o FIFO continua no lugar, sem ser sobrescrito");
  assert.notEqual(s.digitacaoSuspensaEm, null);
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  espelharFila(s);
});

test("destravar: gravação da fila sem o fsync da pasta não é sucesso: 503 DESCARTE_INCERTO, o pedido continua retido e a digitação suspensa", async () => {
  await subirComCaixaAlta();
  await esperarSemEnvio();
  s.retidos = [{ texto: "sem-fsync-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a008" }];
  espelharFila(s);
  s.digitacaoSuspensaEm = Date.now();
  const original = fs.fsyncSync;
  // Só o fsync da pasta falha (o do arquivo temporário passa).
  fs.fsyncSync = ((fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) throw new Error("fsync da pasta falhou de propósito");
    return original(fd);
  }) as typeof fs.fsyncSync;
  try {
    const r = await destravar({ descartar: ["1111a008"] });
    assert.equal(r.status, 503, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "DESCARTE_INCERTO");
    assert.match(r.corpo.error, /não sei se o descarte valeu/);
  } finally {
    fs.fsyncSync = original;
  }
  assert.deepEqual(s.retidos.map((i) => [i.id, i.naoEnviado]), [["1111a008", true]]);
  assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação continua suspensa");
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  espelharFila(s);
});

test("colagem longa em que a caixa nunca mostra a mensagem inteira (Claude): o Enter NÃO é dado, o pedido fica retido como incerto e nada é enviado", async () => {
  await subirComCaixaAlta({ FAKE_CAIXA_SO_O_FIM: "1" });
  s.retidos = [];
  const texto = textoLongo(1500);
  assert.ok(texto.split("\n").length > 15);
  const promptsAntes = claudes().filter((l) => l.modo === "prompt").length;
  s.enfileirarQuandoOcioso(texto);
  await esperarAte(() => s.retidos.length === 1, 20_000, "o pedido ficar retido");
  await dormir(600);
  assert.equal(promptsDe(texto), 0, "o Enter não foi dado");
  assert.equal(claudes().filter((l) => l.modo === "prompt").length, promptsAntes, "nenhum prompt chegou ao agente");
  const item = s.retidos[0]!;
  assert.equal(item.incerto, true);
  assert.equal(item.naoEnviado, undefined, "sem prova do texto inteiro, o pedido é incerto, nunca \"não enviado\"");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação fica suspensa com a caixa suja");
  const visao = (await req("GET", `/api/agents/${ID}`)).corpo.data;
  assert.equal(visao.retidosLista[0].chegou, "incerto");
  // Limpa a caixa para os testes seguintes.
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
  s.escrever("\u0003");
  await dormir(600);
  espelharFila(s);
});

test("vigia que esgota os Enters: o pedido retido guarda trecho, terminal e contador da última tecla do runner, e o Destravar limpa a caixa com um Ctrl+C", async () => {
  const passosOriginais = s.reciboVigiaPassosMs;
  (s as { reciboVigiaPassosMs: number[] }).reciboVigiaPassosMs = [200, 200];
  try {
    await subirComCaixaAlta({ FAKE_IGNORA_ENTER: "99" });
    s.retidos = [];
    const texto = textoLongo(1200);
    s.enfileirarQuandoOcioso(texto);
    await esperarAte(() => s.retidos.length === 1, 30_000, "a vigia esgotar e reter o pedido");
    const item = s.retidos[0];
    const escrito = escritoDe(item);
    assert.ok(escrito, "a vigia preservou o trecho escrito");
    assert.equal(escrito!.proc, s.proc, "e o terminal onde foi escrito");
    assert.equal(escrito!.entradas, s.entradasManuais, "e o contador logo depois da última tecla do próprio runner");
    assert.equal(escrito!.trecho, texto.slice(0, escrito!.trecho.length));
    assert.ok(escrito!.trecho.length > 1000);
    assert.notEqual(s.digitacaoSuspensaEm, null, "a digitação ficou suspensa");
    await dormir(600);
    const antes = ctrlCs();
    const r = await destravar({ descartar: [item.id!] });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(ctrlCs() - antes, 1, "um Ctrl+C só, sem a limpeza à mão");
    assert.deepEqual(r.corpo.data.descartados, [item.id]);
    assert.equal(s.retidos.length, 0);
    assert.equal(s.digitacaoSuspensaEm, null);
    assert.equal(promptsDe(texto.trim()), 0, "nada foi reenviado");
  } finally {
    (s as { reciboVigiaPassosMs: number[] }).reciboVigiaPassosMs = passosOriginais;
  }
});

test("escrita de fora com a fila sem gravar: a marca de não enviado fica como estava e o motivo é devolvido", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "marca-1", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a003" }];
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

test("escrita de fora: com 'sem-fsync-da-pasta' a tecla também é recusada e a marca fica; só a gravação durável libera", async () => {
  await subirComCaixaAlta();
  s.retidos = [{ texto: "marca-2", em: 5, digitado: true, incerto: true, naoEnviado: true, id: "1111a004" }];
  espelharFila(s);
  const original = fs.fsyncSync;
  fs.fsyncSync = ((fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) throw new Error("fsync da pasta falhou de propósito");
    return original(fd);
  }) as typeof fs.fsyncSync;
  try {
    const motivo = s.registrarEscritaDeFora("x");
    assert.equal(typeof motivo, "string", "a tecla não pode seguir sem a gravação durável");
    assert.match(motivo as string, /não consegui gravar/);
    assert.equal(s.retidos[0].naoEnviado, true, "a marca não foi tirada");
  } finally {
    fs.fsyncSync = original;
  }
  assert.equal(s.registrarEscritaDeFora("x"), null, "com a gravação durável a tecla segue");
  assert.equal(s.retidos[0].naoEnviado, undefined);
  s.escritaDeForaSeq = null;
  s.escritaDeForaComEfeito = false;
  s.retidos = [];
  espelharFila(s);
});

test("texto com quebra de linha escrito cru: no Codex o pedido fica INCERTO, no Claude continua não enviado; antes da quebra, nos dois, não enviado", async () => {
  await subirComCaixaAlta();
  assert.equal(textoSemControle("a\nb", "claude"), true);
  assert.equal(textoSemControle("a\nb", "codex"), false);
  assert.equal(textoSemControle("a b", "codex"), true);
  assert.equal(textoSemControle("a\rb", "claude"), false);
  const motorOriginal = s.motor;
  const texto = "linha1\nlinha2";
  try {
    for (const provedor of ["claude", "codex"] as const) {
      (s as { motor: unknown }).motor = Object.create(motorOriginal, { provedor: { value: provedor } });
      for (const [escritoAte, esperado] of [[7, provedor === "claude" ? true : undefined], [5, true]] as const) {
        s.retidos = [];
        s.semRecibo = [{ item: { texto, em: 1, digitado: true, id: "1111a005" }, promptsAntes: 0, aguardando: false, enterEscrito: false, interrompido: false, escreveuAlgo: true, entradasAposEscrita: s.entradasManuais, textoEnviado: texto, escritoAte }];
        devolverSemRecibo(s, "teste");
        assert.deepEqual(s.retidos.map((i) => [i.incerto, i.naoEnviado]), [[true, esperado]], `${provedor}, escrito até ${escritoAte}`);
      }
    }
  } finally {
    (s as { motor: unknown }).motor = motorOriginal;
    s.retidos = [];
    espelharFila(s);
  }
});

test("destravar sem terminal vivo é 409 SEM_TERMINAL", async () => {
  (s.proc as { kill(): void }).kill();
  await esperarAte(() => s.proc === null, 8_000, "o terminal sair");
  const r = await destravar({});
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, "SEM_TERMINAL");
});
