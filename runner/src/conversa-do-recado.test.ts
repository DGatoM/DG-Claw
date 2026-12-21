import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { dormir, esperarAte, lerLinhasJson, logarClaude, portaLivre, prepararAmbiente } from "./apoio-teste.js";

// O campo `soNaConversa` do item da fila: um texto que só vale numa conversa não chega ao terminal (nem ao Enter) depois de a
// conversa viva mudar. Roda com o Claude falso (runner/test/fixtures/bin).
const amb = prepararAmbiente("conversa-do-recado");
const TOKEN = "teste-" + "c".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
logarClaude(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { gravarFila } = await import("./fila-ocioso.js");
import type { ItemDaFila } from "./fila-ocioso.js";
const { Sessao } = await import("./sessao.js");
const { enfileirarQuandoOcioso, destinoDaSessao, conversaMudou } = await import("./sessao/fila.js");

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
const s = gerente.principal;

const claudes = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude");
const promptsDe = (texto: string) => claudes().filter((l) => l.modo === "prompt" && l.texto === texto).length;
const filaEmDisco = (): Array<Record<string, any>> => {
  try {
    return JSON.parse(fs.readFileSync(s.arquivoDaFila, "utf8")).itens;
  } catch {
    return [];
  }
};

async function subirLimpo(): Promise<string> {
  if (s.proc) {
    (s.proc as { kill(): void }).kill();
    await esperarAte(() => s.proc === null, 8_000, "o terminal antigo sair");
  }
  s.retidos = [];
  s.filaQuandoIdle = [];
  s.digitacaoSuspensaEm = null;
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle" && !!s.estado.sessionId, 8_000, "o SessionStart virar idle com sessionId");
  await esperarAte(() => !s.soltandoFila && s.semRecibo.length === 0 && s.itemEmVoo === null && s.vigiaDoRecibo === null, 15_000, "a fila ficar quieta");
  return s.estado.sessionId as string;
}

test("conversa diferente antes de qualquer escrita: o texto é descartado, nada chega ao terminal e não é retido nem reenviado", async () => {
  await subirLimpo();
  const texto = "recado-de-outra-conversa";
  assert.equal(enfileirarQuandoOcioso(s, texto, false, undefined, destinoDaSessao(s, "sessao-que-nao-existe")), "enfileirado");
  await esperarAte(() => s.filaQuandoIdle.length === 0 && filaEmDisco().length === 0, 10_000, "o item sair da fila e do disco");
  await dormir(1_500);
  assert.equal(promptsDe(texto), 0, "nada foi digitado");
  assert.equal(s.retidos.length, 0, "não ficou retido: nada foi escrito");
  assert.equal(s.digitacaoSuspensaEm, null);
  assert.equal(s.itemEmVoo, null);
});

test("a conversa certa entrega uma vez; o item sem o campo continua sendo entregue como sempre", async () => {
  const sid = await subirLimpo();
  enfileirarQuandoOcioso(s, "com-a-conversa-certa", false, undefined, destinoDaSessao(s, sid));
  await esperarAte(() => promptsDe("com-a-conversa-certa") === 1, 15_000, "o texto da conversa certa chegar");
  await esperarAte(() => !s.soltandoFila && filaEmDisco().length === 0, 10_000, "a fila esvaziar");
  s.enfileirarQuandoOcioso("sem-o-campo");
  await esperarAte(() => promptsDe("sem-o-campo") === 1, 15_000, "o texto sem campo chegar");
  await dormir(500);
  assert.equal(promptsDe("com-a-conversa-certa"), 1);
  assert.equal(promptsDe("sem-o-campo"), 1);
});

test("a conversa muda entre a escrita do texto e o Enter: nenhum Enter, fica retido como incerto, sem naoEnviado, e não volta sozinho", async () => {
  const sid = await subirLimpo();
  const texto = "escrito-e-a-conversa-mudou";
  const original = s.escrever;
  // Logo depois de o texto ser escrito, a conversa viva passa a ser outra (o que um /resume ou /clear faria durante a pausa do Enter).
  s.escrever = function (this: typeof s, t: string): void {
    original.call(this, t);
    if (t === texto) this.estado.sessionId = "conversa-nova-0000";
  };
  try {
    enfileirarQuandoOcioso(s, texto, false, undefined, destinoDaSessao(s, sid));
    await esperarAte(() => s.retidos.some((i) => i.texto === texto), 15_000, "o texto ficar retido");
  } finally {
    s.escrever = original;
  }
  await dormir(1_000);
  const retido = s.retidos.find((i) => i.texto === texto)!;
  assert.equal(retido.incerto, true);
  assert.equal(retido.naoEnviado, undefined, "nunca volta sozinho para a fila");
  assert.equal(retido.soNaConversa, destinoDaSessao(s, sid));
  assert.equal(promptsDe(texto), 0, "o Enter nunca foi dado");
  assert.notEqual(s.digitacaoSuspensaEm, null, "a caixa tem o texto, então a digitação fica parada");
  const noDisco = filaEmDisco().find((i) => i.texto === texto);
  assert.equal(noDisco?.incerto, true);
  assert.equal(noDisco?.naoEnviado, undefined);
  // Um terminal novo não o devolve à fila: ele continua retido.
  s.estado.sessionId = sid;
  (s.proc as { kill(): void }).kill();
  await esperarAte(() => s.proc === null, 8_000, "o terminal sair");
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "o terminal novo ficar ocioso");
  await dormir(1_500);
  assert.equal(promptsDe(texto), 0);
  assert.equal(s.filaQuandoIdle.some((i) => i.texto === texto), false);
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
});

test("a conversa muda no meio da colagem em pedaços: o resto não é escrito, nenhum Enter, fica retido como incerto e não volta sozinho", async () => {
  const sid = await subirLimpo();
  const texto = "colagem-longa-" + "x".repeat(400);
  const original = s.escrever;
  let pedacos = 0;
  s.escrever = function (this: typeof s, t: string): void {
    original.call(this, t);
    if (texto.includes(t) && t.length > 0) {
      pedacos += 1;
      if (pedacos === 1) this.estado.sessionId = "conversa-nova-1111";
    }
  };
  try {
    enfileirarQuandoOcioso(s, texto, false, undefined, destinoDaSessao(s, sid));
    await esperarAte(() => s.retidos.some((i) => i.texto === texto), 15_000, "o texto ficar retido");
  } finally {
    s.escrever = original;
  }
  await dormir(1_000);
  assert.equal(pedacos, 1, "só o primeiro pedaço foi escrito");
  const retido = s.retidos.find((i) => i.texto === texto)!;
  assert.equal(retido.incerto, true);
  assert.equal(retido.naoEnviado, undefined);
  assert.equal(promptsDe(texto), 0, "o Enter nunca foi dado");
  s.estado.sessionId = sid;
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
});

test("a conversa muda com o Enter engolido: a repetição do Enter não acontece, o item fica retido como incerto", async () => {
  const sid = await subirLimpo();
  const texto = "enter-engolido-e-conversa-mudou";
  const original = s.escrever;
  let enters = 0;
  // O primeiro Enter é engolido (não envia). Antes da repetição, a conversa passa a ser outra.
  s.escrever = function (this: typeof s, t: string): void {
    if (t === "\r") {
      enters += 1;
      if (enters === 1) {
        this.estado.sessionId = "conversa-nova-2222";
        return;
      }
    }
    original.call(this, t);
  };
  try {
    enfileirarQuandoOcioso(s, texto, false, undefined, destinoDaSessao(s, sid));
    await esperarAte(() => s.retidos.some((i) => i.texto === texto), 20_000, "o texto ficar retido");
  } finally {
    s.escrever = original;
  }
  await dormir(1_000);
  assert.equal(enters, 1, "o Enter não foi repetido");
  const retido = s.retidos.find((i) => i.texto === texto)!;
  assert.equal(retido.incerto, true);
  assert.equal(retido.naoEnviado, undefined);
  assert.equal(promptsDe(texto), 0);
  s.estado.sessionId = sid;
  s.retidos = [];
  s.digitacaoSuspensaEm = null;
});

test("o destino do recado vale por provedor, conta e conversa; destino sem conversa conhecida não escreve; o vínculo sobrevive a reter e a destravar", async () => {
  const sid = await subirLimpo();
  const destino = destinoDaSessao(s, sid);
  assert.match(destino, /^[^|]+\|[^|]+\|.+$/, "formato provedor|conta|conversa");
  const item: ItemDaFila = { texto: "x", em: 1, id: "dest0001", soNaConversa: destino };
  assert.equal(conversaMudou(s, item), false, "o mesmo destino vale");
  const escolha = s.escolhaAtual();
  const original = s.escolhaAtual;
  try {
    s.escolhaAtual = () => ({ ...escolha, provedor: escolha.provedor === "claude" ? "codex" : "claude" }) as typeof escolha;
    assert.equal(conversaMudou(s, item), true, "outro provedor");
    s.escolhaAtual = () => ({ ...escolha, auth: escolha.auth === "assinatura" ? "api" : "assinatura" }) as typeof escolha;
    assert.equal(conversaMudou(s, item), true, "outra conta");
  } finally {
    s.escolhaAtual = original;
  }
  s.estado.sessionId = "conversa-nova-3333";
  assert.equal(conversaMudou(s, item), true, "outra conversa");
  s.estado.sessionId = sid;
  assert.equal(conversaMudou(s, { ...item, soNaConversa: destinoDaSessao(s, "") }), true, "destino do pedido sem conversa conhecida");
  s.estado.sessionId = null;
  assert.equal(conversaMudou(s, item), true, "sem conversa viva conhecida");
  s.estado.sessionId = sid;
  // Reter e destravar não apagam o vínculo (limparMarcasDeRetido só limpa as marcas de retido).
  const { reter, limparMarcasDeRetido } = await import("./sessao/fila.js");
  reter(s, item, "teste do vínculo");
  assert.equal(item.soNaConversa, destino, "o vínculo sobrevive a reter");
  assert.equal(item.destino, destino, "o destino do retido segue a regra dele");
  limparMarcasDeRetido(item);
  assert.equal(item.soNaConversa, destino, "o vínculo sobrevive a destravar");
  assert.equal(item.destino, undefined);
  s.retidos = [];
  s.filaQuandoIdle = [];
});

test("recuperação do disco: o campo sobrevive ao boot e, com a conversa diferente, o item é descartado antes de qualquer escrita", async () => {
  const id = "sess-so-na-conversa";
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const arquivo = path.join(pasta, "fila-ocioso", `${id}.json`);
  gravarFila(arquivo, [
    { texto: "do-disco-com-campo", em: 1, id: "dddd0001", soNaConversa: "conversa-antiga-1111" },
    { texto: "do-disco-sem-campo", em: 2, id: "dddd0002" },
  ], "teste");
  const s2 = new Sessao({ id, slug: id, config: { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" } as never }, porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
  } as never);
  assert.deepEqual(s2.filaQuandoIdle.map((i) => [i.texto, i.soNaConversa]), [["do-disco-com-campo", "conversa-antiga-1111"], ["do-disco-sem-campo", undefined]]);
  s2.parar("fim do teste");
});

// O ponto que o PR #189 deixou aberto: o recado já em digitação (o item já saiu da fila e a caixa está sendo lida) tem de conferir a
// conversa de novo logo antes da primeira escrita, e não só quando entra na fila. A conferência fica em `antesDoPrimeiroByte`, sem
// nenhum await entre ela e `escrever`.
for (const [rotulo, texto] of [["texto curto", "recado-em-digitacao-curto"], ["colagem em pedaços", "recado-em-digitacao-longo-" + "x".repeat(400)]] as const) {
  test(`a conversa muda DEPOIS de o recado começar a ser digitado e ANTES da primeira escrita (${rotulo}): nada é escrito, nada fica retido, nada é reenviado`, async () => {
    const sid = await subirLimpo();
    const original = s.contextoDaTela;
    const escritas: string[] = [];
    const escreverOriginal = s.escrever;
    let leituras = 0;
    // `contextoDaTela` é lido durante a conferência da caixa, que acontece depois de o item sair da fila e antes de qualquer byte.
    s.contextoDaTela = function (this: typeof s) {
      leituras += 1;
      if (leituras === 1) this.estado.sessionId = "conversa-nova-2222";
      return original.call(this);
    };
    s.escrever = function (this: typeof s, t: string): void {
      if (texto.includes(t) && t.length > 0) escritas.push(t);
      escreverOriginal.call(this, t);
    };
    try {
      enfileirarQuandoOcioso(s, texto, false, undefined, destinoDaSessao(s, sid));
      await esperarAte(() => leituras > 0, 10_000, "a leitura da caixa começar");
      await esperarAte(() => s.filaQuandoIdle.length === 0 && s.itemEmVoo === null && filaEmDisco().length === 0, 15_000, "o item sair da fila e do disco");
      await dormir(1_000);
    } finally {
      s.contextoDaTela = original;
      s.escrever = escreverOriginal;
      s.estado.sessionId = sid;
    }
    assert.deepEqual(escritas, [], "nenhum byte do recado chegou ao terminal");
    assert.equal(promptsDe(texto), 0);
    assert.equal(s.retidos.length, 0, "nada foi escrito, então nada ficou retido como incerto");
    assert.equal(s.digitacaoSuspensaEm, null);
  });
}
