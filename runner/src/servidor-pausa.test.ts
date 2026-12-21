import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { dormir, esperarAte, lerLinhasJson, logarClaude, logarCodex, portaLivre, prepararAmbiente, chaveFalsaOpenai } from "./apoio-teste.js";

const amb = prepararAmbiente("pausa", {});
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `OPENAI_API_KEY='${chaveFalsaOpenai()}'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
const TOKEN = "teste-" + "b".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
// Prazo curto da pausa só para os testes que esperam o prazo vencer.
process.env.RUNNER_PAUSA_PRAZO_MS = "6000";
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { aplicarEvento } = await import("./sessao/eventos.js");
const { ligarVida } = await import("./sessao/vida.js");

const porta = await portaLivre();
const descritor = lerDescritor();
const gerente = new GerenteDeSessoes(descritor, porta);
const servidor: http.Server = criarServidor(gerente);
await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
const principal = gerente.principal;
// A vida liga a retomada automática: com ela o teste vê a retomada agendada que a pausa precisa cancelar.
const vida = ligarVida(principal, { esperasMs: [1_500, 1_500, 1_500], arquivo: path.join(amb.raiz, "vida-teste.json") });
test.after(() => {
  vida.desligar();
  principal.encerrarPausa("fim dos testes");
  gerente.pararTodas("fim dos testes");
  servidor.closeAllConnections?.();
  servidor.close();
});

const ID = descritor.id;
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
const ptys = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo");
const noDono = (texto: string) => `<dgchat from="pessoa" chat="c1" msg="m-${Math.random().toString(16).slice(2, 8)}" ts="2026-12-21T12:00:00Z">${texto}</dgchat>`;
const pidVivo = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Hash de todos os arquivos de uma pasta (caminho, tamanho, conteúdo): se nada mudou, a árvore inteira é igual. */
function arvore(raiz: string): Record<string, string> {
  const r: Record<string, string> = {};
  const andar = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const c = path.join(d, e.name);
      if (e.isDirectory()) andar(c);
      else if (e.isFile()) r[path.relative(raiz, c)] = crypto.createHash("sha256").update(fs.readFileSync(c)).digest("hex");
    }
  };
  andar(raiz);
  return r;
}

async function pronta(provedor: "claude" | "codex"): Promise<void> {
  principal.encerrarPausa("preparo do teste");
  principal.estado.vida = null;
  const atual = await req("GET", "/api/provedor");
  if (atual.corpo.provedor !== provedor) {
    const t = await req("POST", "/api/provedor", { provedor, auth: "assinatura", modelo: "" });
    assert.equal(t.status, 200, JSON.stringify(t.corpo));
  } else if (principal.proc === null) {
    await principal.subir("retomar");
  }
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 10_000, `o ${provedor} ocioso`);
  principal.filaQuandoIdle = [];
}

for (const provedor of ["claude", "codex"] as const) {
  test(`${provedor}: a revisão muda com a troca real de conversa e com o turno novo mesmo com o status igual`, async () => {
    await pronta(provedor);
    // O agente já está trabalhando: a troca de conversa abaixo não muda o status (working continua working).
    aplicarEvento(principal, { event: "UserPromptSubmit" });
    assert.equal(principal.estado.status, "working");
    const r0 = principal.revisao;
    // Um /resume dentro do mesmo terminal: o evento traz outro session_id e o terminal e o status continuam iguais.
    aplicarEvento(principal, { event: "PreToolUse", toolName: "Bash", toolUseId: "t1", sessionId: "conversa-b" });
    assert.equal(principal.estado.status, "working", "o status não mudou");
    assert.equal(principal.estado.sessionId, "conversa-b");
    const r1 = principal.revisao;
    assert.notEqual(r1, r0, "a troca de conversa invalida a revisão");
    // O /revive atrasado, com a revisão da conversa A, é recusado e o terminal fica como está.
    const proc = principal.proc;
    const atrasado = await req("POST", `/api/agents/${ID}/revive`, { revisao: r0 });
    assert.equal(atrasado.status, 409);
    assert.equal(atrasado.corpo.code, "REVISAO_DIFERENTE");
    assert.equal(principal.proc, proc);
    // Turno novo aceito com o status já em working: a revisão avança de novo.
    const r2 = principal.revisao;
    aplicarEvento(principal, { event: "UserPromptSubmit" });
    assert.equal(principal.estado.status, "working");
    assert.notEqual(principal.revisao, r2, "o turno novo avança a revisão");
    aplicarEvento(principal, { event: "UserPromptSubmit" });
    assert.notEqual(principal.revisao, r2, "outro turno aceito, mesmo com working em cima de working");
    aplicarEvento(principal, { event: "Stop" });
  });

  test(`${provedor}: pausar com revisão velha, ausente ou ilegível recusa e nenhum arquivo do agente muda`, async () => {
    await pronta(provedor);
    await dormir(300);
    const proc = principal.proc;
    const antes = { casa: arvore(amb.casa), estado: arvore(amb.estado) };
    const cru = (corpo: string) =>
      fetch(`http://127.0.0.1:${porta}/api/agents/${ID}/pausar`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: corpo }).then(async (r) => ({ status: r.status, corpo: await r.json() as any }));
    const velha = await req("POST", `/api/agents/${ID}/pausar`, { revisao: "00000000:0" });
    assert.equal(velha.status, 409);
    assert.equal(velha.corpo.code, "REVISAO_DIFERENTE");
    const semRevisao = await req("POST", `/api/agents/${ID}/pausar`, {});
    assert.equal(semRevisao.status, 400);
    assert.equal(semRevisao.corpo.code, "REVISAO_INVALIDA");
    assert.equal((await req("POST", `/api/agents/${ID}/pausar`, { revisao: 5 })).corpo.code, "REVISAO_INVALIDA");
    assert.equal((await cru("{ não é json")).corpo.code, "CORPO_ILEGIVEL");
    assert.equal(principal.proc, proc, "o terminal continua vivo");
    assert.equal(principal.pausa, null, "não entrou em pausa");
    assert.deepEqual({ casa: arvore(amb.casa), estado: arvore(amb.estado) }, antes, "a árvore inteira do agente é a mesma");
  });

  test(`${provedor}: em pausa, a mensagem do dono e a retomada agendada não abrem a sessão, e o /revive abre e entrega a mensagem`, async () => {
    await pronta(provedor);
    // A principal cai e a vida agenda a retomada automática (1,5 s).
    const pid = principal.proc!.pid;
    process.kill(pid, "SIGKILL");
    await esperarAte(() => principal.estado.vida?.situacao === "esperando", 5_000, "a retomada agendada");
    const feitos = ptys().length;
    const aceitosAntes = principal.promptsAceitos;
    const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
    assert.equal(p.status, 200, JSON.stringify(p.corpo));
    assert.equal(p.corpo.data.pausada, true);
    assert.equal(p.corpo.data.revisao, principal.revisao);
    assert.equal(principal.proc, null);
    // A desistência publicada faria a mensagem do dono acordar a principal: em pausa ela só entra na fila.
    principal.estado.vida = { situacao: "desistiu", causa: "caiu", codigo: 3, sinal: null, tentativas: 5, maximo: 3, proximaEm: null, motivo: "sem_progresso", em: Date.now() };
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("voltou?"), injectWhenIdle: true });
    assert.equal(dono.status, 202, JSON.stringify(dono.corpo));
    assert.equal(dono.corpo.data.acordando, undefined, "não acordou a sessão");
    const rotina = await req("POST", `/api/agents/${ID}/input`, { text: '<plataforma recado="rotina">confira a agenda</plataforma>', injectWhenIdle: true });
    assert.equal(rotina.status, 202);
    // Qualquer outro caminho que peça para subir (login, rotina, acordar) também espera o fim da pausa.
    await principal.subir("retomar");
    assert.equal(principal.proc, null, "o pedido direto de subir não abre a sessão em pausa");
    // Passa do tempo da retomada agendada (1,5 s) e fica abaixo do prazo da pausa (6 s).
    await dormir(2_600);
    assert.equal(principal.proc, null, "nada abriu a sessão durante a pausa");
    assert.equal(ptys().length, feitos, "nenhum CLI novo");
    assert.equal(principal.tamanhoDaFila(), 2, "as duas mensagens esperam na fila");
    // O /revive encerra a pausa e abre a conversa nova; a fila sai quando ela fica ociosa.
    const rv = await req("POST", `/api/agents/${ID}/revive`, { revisao: p.corpo.data.revisao });
    assert.equal(rv.status, 200, JSON.stringify(rv.corpo));
    assert.equal(principal.pausa, null);
    await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 10_000, "a conversa nova ociosa");
    // A mensagem do dono foi entregue na conversa nova: saiu da fila de espera (a segunda fica atrás dela, como sempre) e o CLI aceitou um turno. O recibo do envio no Codex falso é lento e não importa aqui.
    await esperarAte(() => principal.filaQuandoIdle.length < 2 && principal.promptsAceitos > aceitosAntes, 40_000, "a mensagem do dono ser entregue");
    assert.equal(ptys().length, feitos + 1);
  });

  test(`${provedor}: o vigia que gravou a marca e morreu: o prazo vencido devolve a sessão sozinho`, async () => {
    await pronta(provedor);
    const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
    assert.equal(p.status, 200, JSON.stringify(p.corpo));
    const pid = principal.pausa ? principal.proc?.pid : undefined;
    assert.equal(pid, undefined);
    await dormir(1_000);
    assert.equal(principal.proc, null, "ainda em pausa");
    // Ninguém chama o /revive: o prazo (6 s no teste) devolve a sessão pelo caminho normal de retomada.
    await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 12_000, "o prazo devolver a sessão");
    assert.equal(principal.pausa, null);
    // O /revive que chegasse depois do prazo, com a revisão da pausa, já não vale.
    const tarde = await req("POST", `/api/agents/${ID}/revive`, { revisao: p.corpo.data.revisao });
    assert.equal(tarde.status, 409);
    assert.equal(tarde.corpo.code, "REVISAO_DIFERENTE");
  });

  test(`${provedor}: Parar durante a pausa encerra a pausa sem abrir a sessão, e o /revive seguinte é recusado`, async () => {
    await pronta(provedor);
    const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
    assert.equal(p.status, 200, JSON.stringify(p.corpo));
    const feitos = ptys().length;
    const parar = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
    assert.equal(parar.corpo.data.cancelou, "a pausa do vigia");
    assert.equal(principal.pausa, null);
    const rv = await req("POST", `/api/agents/${ID}/revive`, { revisao: p.corpo.data.revisao });
    assert.equal(rv.status, 409, "o Parar mudou a revisão: o /revive do vigia não vale");
    // O prazo da pausa já não existe: depois dele nada abre.
    await dormir(6_800);
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos);
    // Sem pausa e sem preparo, o Parar sem terminal volta a ser o NO_PTY de sempre.
    const de_novo = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(de_novo.status, 409);
    assert.equal(de_novo.corpo.code, "NO_PTY");
  });

  test(`${provedor}: Parar durante o preparo da subida cancela a retomada e o CLI não abre depois`, async () => {
    await pronta(provedor);
    principal.parar("teste");
    await esperarAte(() => principal.proc === null, 5_000, "o terminal sair");
    const feitos = ptys().length;
    let liberar: () => void = () => {};
    const trava = new Promise<void>((r) => { liberar = r; });
    const original = principal.motor.preparar.bind(principal.motor);
    principal.motor.preparar = async (ctx) => {
      await trava;
      return original(ctx);
    };
    try {
      const subida = principal.subir("retomar");
      await esperarAte(() => principal.estado.status === "spawning" && principal.proc === null, 5_000, "a subida em preparo");
      const parar = await req("POST", `/api/agents/${ID}/interromper`);
      assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
      assert.equal(parar.corpo.data.cancelou, "a subida em preparo");
      liberar();
      await subida;
      assert.equal(principal.proc, null, "o CLI não abriu depois do Parar");
      assert.equal(ptys().length, feitos);
      assert.notEqual(principal.estado.status, "spawning");
    } finally {
      principal.motor.preparar = original;
      liberar();
    }
  });
}

test("pausar numa sessão paralela é recusado", async () => {
  const c = await req("POST", "/api/sessoes", { id: "card-pausa", provedor: "codex", auth: "assinatura", modelo: "gpt-5.5" });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  try {
    const sessao = gerente.porId("card-pausa")!;
    const r = await req("POST", "/api/agents/card-pausa/pausar", { revisao: sessao.revisao });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.code, "PAUSA_SO_PRINCIPAL");
  } finally {
    await req("DELETE", "/api/sessoes/card-pausa");
  }
});

test("reiniciar e revive de paralela: o corpo é lido e conferido antes da capacidade, e a vaga fica reservada durante a subida", async () => {
  const c = await req("POST", "/api/sessoes", { id: "card-vaga", provedor: "codex", auth: "assinatura", modelo: "gpt-5.5" });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  const sessao = gerente.porId("card-vaga")!;
  const verificar = gerente.verificarCapacidade.bind(gerente);
  let chamadas = 0;
  (gerente as any).verificarCapacidade = (s: unknown) => {
    chamadas++;
    return verificar(s as never);
  };
  let liberar: () => void = () => {};
  const trava = new Promise<void>((r) => { liberar = r; });
  const original = sessao.motor.preparar.bind(sessao.motor);
  try {
    for (const rota of ["reiniciar", "revive"]) {
      // Revisão velha ou corpo quebrado: recusa antes de a capacidade ser perguntada.
      assert.equal((await req("POST", `/api/agents/card-vaga/${rota}`, { revisao: "00000000:0" })).status, 409, rota);
      assert.equal((await req("POST", `/api/agents/card-vaga/${rota}`, { revisao: 7 })).status, 400, rota);
      assert.equal(chamadas, 0, `${rota}: a capacidade só é conferida depois do corpo`);
    }
    sessao.motor.preparar = async (ctx) => {
      await trava;
      return original(ctx);
    };
    const pedido = req("POST", "/api/agents/card-vaga/reiniciar", { revisao: sessao.revisao });
    await esperarAte(() => sessao.vagaReservada && sessao.estado.status === "spawning", 5_000, "a subida em preparo");
    assert.ok(gerente.idsAcordadas().includes("card-vaga"), "a vaga reservada conta antes de o terminal existir");
    assert.equal(chamadas, 1);
    liberar();
    assert.equal((await pedido).status, 202);
    assert.equal(sessao.vagaReservada, false, "a reserva acaba com a subida");
  } finally {
    (gerente as any).verificarCapacidade = verificar;
    sessao.motor.preparar = original;
    liberar();
    await req("DELETE", "/api/sessoes/card-vaga");
  }
});
