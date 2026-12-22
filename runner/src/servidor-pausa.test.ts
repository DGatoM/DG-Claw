import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { dormir, esperarAte, lerLinhasJson, logarClaude, logarCodex, portaLivre, prepararAmbiente, chaveFalsaOpenai, gravarTranscriptDoClaude } from "./apoio-teste.js";

const amb = prepararAmbiente("pausa", {});
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `OPENAI_API_KEY='${chaveFalsaOpenai()}'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
const TOKEN = "teste-" + "b".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor } = await import("./config-runner.js");
const { aplicarEvento } = await import("./sessao/eventos.js");
const { ligarVida } = await import("./sessao/vida.js");

const porta = await portaLivre();
const descritor = lerDescritor();
/** Uma partida do runner sobre o mesmo arquivo de estado; `reiniciarRunner` chama de novo, como um serviço que reiniciou. */
async function partir() {
  const gerente = new GerenteDeSessoes(descritor, porta);
  const servidor: http.Server = criarServidor(gerente);
  await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
  const principal = gerente.principal;
  principal.intervaloDaSondaMs = 300;
  // A vida liga a retomada automática: com ela o teste vê a retomada agendada que a pausa precisa cancelar.
  const vida = ligarVida(principal, { esperasMs: [1_500, 1_500, 1_500], arquivo: path.join(amb.raiz, "vida-teste.json") });
  return { gerente, servidor, principal, vida };
}
let { gerente, servidor, principal, vida } = await partir();
function derrubarRunner(): void {
  vida.desligar();
  gerente.pararTodas("fim desta partida");
  servidor.closeAllConnections?.();
  servidor.close();
}
async function reiniciarRunner(): Promise<void> {
  derrubarRunner();
  await dormir(500);
  ({ gerente, servidor, principal, vida } = await partir());
}

const TRAVA = path.join(amb.casa, ".dgclaw", "modo-seguro.lock");
let donoDaTrava: ChildProcess | null = null;
/** O "vigia": um processo de teste segurando o flock exclusivo, como o reinicio.py durante a gravação. */
async function prenderTrava(): Promise<void> {
  fs.mkdirSync(path.dirname(TRAVA), { recursive: true });
  const p = spawn("flock", ["-x", TRAVA, "sh", "-c", "echo presa; exec cat"], { stdio: ["pipe", "pipe", "inherit"] });
  await new Promise<void>((ok, falha) => {
    p.stdout!.once("data", () => ok());
    p.once("error", falha);
  });
  donoDaTrava = p;
}
async function soltarTrava(): Promise<void> {
  const p = donoDaTrava;
  if (!p) return;
  donoDaTrava = null;
  const fim = new Promise<void>((ok) => p.once("exit", () => ok()));
  p.stdin!.end();
  await fim;
}
test.after(async () => {
  await soltarTrava();
  derrubarRunner();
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
  await soltarTrava();
  principal.encerrarPausa("preparo do teste");
  principal.guardarQuarentena(null);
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

/** O argv do último CLI aberto: é nele que aparece o id retomado. */
const ultimoArgv = (): string => (ptys().at(-1)?.argv ?? []).join(" ");

/** Uma conversa retomada de verdade: histórico no disco, id no estado e o CLI aberto com ele. */
async function comConversa(provedor: "claude" | "codex"): Promise<string> {
  await pronta(provedor);
  const id = crypto.randomUUID();
  if (provedor === "claude") gravarTranscriptDoClaude(id);
  else {
    const dia = new Date().toISOString().slice(0, 10).split("-");
    const pasta = path.join(amb.codexHome, "sessions", ...dia);
    fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(path.join(pasta, `rollout-${dia.join("-")}T00-00-00-${id}.jsonl`), JSON.stringify({ type: "session_meta", payload: { id, cwd: amb.casa } }) + "\n");
  }
  principal.parar("preparo do teste");
  principal.mudar({ sessionId: id });
  const feitos = ptys().length;
  await principal.subir("retomar");
  await esperarAte(() => ptys().length > feitos && principal.estado.status === "idle", 40_000, "a conversa retomada");
  assert.ok(ultimoArgv().includes(id), `o CLI abriu a conversa: ${ultimoArgv()}`);
  return id;
}

async function pausarComVigia(): Promise<{ revisao: string }> {
  await prenderTrava();
  const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
  assert.equal(p.status, 200, JSON.stringify(p.corpo));
  return { revisao: p.corpo.data.revisao };
}

async function abriuConversaNova(antiga: string, feitos: number): Promise<void> {
  await esperarAte(() => ptys().length > feitos && principal.proc !== null, 40_000, "a conversa nova");
  assert.equal(ptys().length, feitos + 1);
  assert.ok(!ultimoArgv().includes(antiga), `a conversa isolada não volta: ${ultimoArgv()}`);
  assert.equal(principal.quarentena, null);
  assert.notEqual(principal.estado.sessionId, antiga);
}

const quarentenaNoDisco = () => JSON.parse(fs.readFileSync(path.join(amb.estado, "runner-state.json"), "utf8")).quarentena;
const quarentenaNaMemoria = () => principal.quarentena;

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

  test(`${provedor}: em pausa nada abre a sessão, /reiniciar e /resume recusam, e o /revive abre uma conversa nova`, async () => {
    const antiga = await comConversa(provedor);
    // A principal cai e a vida agenda a retomada automática (1,5 s).
    process.kill(principal.proc!.pid, "SIGKILL");
    await esperarAte(() => principal.estado.vida?.situacao === "esperando", 40_000, "a retomada agendada");
    const feitos = ptys().length;
    const aceitosAntes = principal.promptsAceitos;
    const { revisao } = await pausarComVigia();
    assert.equal(principal.proc, null);
    assert.equal(quarentenaNoDisco().sessionId, antiga);
    principal.estado.vida = { situacao: "desistiu", causa: "caiu", codigo: 3, sinal: null, tentativas: 5, maximo: 3, proximaEm: null, motivo: "sem_progresso", em: Date.now() };
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("voltou?"), injectWhenIdle: true });
    assert.equal(dono.status, 202, JSON.stringify(dono.corpo));
    assert.equal(dono.corpo.data.acordando, undefined, "não acordou a sessão");
    await principal.subir("retomar");
    for (const rota of ["reiniciar", "resume", "revive"]) {
      const r = await req("POST", `/api/agents/${ID}/${rota}`);
      assert.equal(r.status, 409, rota);
      assert.equal(r.corpo.code, "MODO_SEGURO_EM_ANDAMENTO", rota);
    }
    // Várias sondas e o tempo da retomada agendada passam com a trava presa.
    await dormir(2_200);
    assert.equal(principal.proc, null, "nada abriu a sessão durante a pausa");
    assert.equal(ptys().length, feitos, "nenhum CLI novo");
    const rv = await req("POST", `/api/agents/${ID}/revive`, { revisao });
    assert.equal(rv.status, 200, JSON.stringify(rv.corpo));
    assert.equal(principal.pausa, null);
    await abriuConversaNova(antiga, feitos);
    await esperarAte(() => principal.promptsAceitos > aceitosAntes, 40_000, "a mensagem do dono ser entregue");
  });

  test(`${provedor}: o vigia morre depois do /pausar: a trava solta abre uma conversa nova, e a queda dela não volta à antiga`, async () => {
    const antiga = await comConversa(provedor);
    const { revisao } = await pausarComVigia();
    const feitos = ptys().length;
    await soltarTrava();
    await abriuConversaNova(antiga, feitos);
    assert.equal(principal.pausa, null);
    const tarde = await req("POST", `/api/agents/${ID}/revive`, { revisao });
    assert.equal(tarde.status, 409);
    assert.equal(tarde.corpo.code, "REVISAO_DIFERENTE");
    // O CLI cai logo depois do spawn: a retomada automática não volta à conversa isolada.
    process.kill(principal.proc!.pid, "SIGKILL");
    await esperarAte(() => principal.proc === null, 40_000, "a queda");
    await esperarAte(() => ptys().length === feitos + 2, 40_000, "a retomada automática");
    assert.ok(!ultimoArgv().includes(antiga), ultimoArgv());
  });

  test(`${provedor}: runner reiniciado com o vigia ainda gravando não abre nada até a trava soltar, e depois abre conversa nova`, async () => {
    const antiga = await comConversa(provedor);
    await pausarComVigia();
    const feitos = ptys().length;
    await reiniciarRunner();
    await principal.subirNoBoot();
    await dormir(1_200);
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos, "nenhum spawn com a trava presa");
    assert.notEqual(principal.pausa, null);
    await soltarTrava();
    await abriuConversaNova(antiga, feitos);
  });

  test(`${provedor}: Parar durante a pausa: o /revive é cancelado, o boot não abre, e a mensagem do dono abre conversa nova`, async () => {
    const antiga = await comConversa(provedor);
    const { revisao } = await pausarComVigia();
    const feitos = ptys().length;
    const parar = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
    assert.equal(parar.corpo.data.cancelou, "a pausa do vigia");
    assert.notEqual(principal.pausa, null, "o Parar não encerra a pausa");
    const parado = async () => (await req("GET", `/api/agents/${ID}`)).corpo.data.paradoPeloDono;
    assert.equal(await parado(), true, "logo depois do Parar");
    // Duas tentativas manuais durante a gravação e o /revive do vigia: todas recusadas, e a pausa continua.
    for (const corpo of [undefined, undefined, { revisao }]) {
      const rv = await req("POST", `/api/agents/${ID}/revive`, corpo);
      assert.equal(rv.status, 409, JSON.stringify(rv.corpo));
      assert.equal(rv.corpo.code, "CANCELADO_PELO_DONO");
      assert.notEqual(principal.pausa, null, "a pausa dura enquanto o vigia segura a trava");
    }
    assert.equal(ptys().length, feitos, "nada abriu com o vigia gravando");
    // Evento atrasado do terminal que já saiu, com outra conversa: não tira a quarentena nem a ordem do dono.
    aplicarEvento(principal, { event: "Stop", sessionId: "conversa-atrasada" });
    assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
    await soltarTrava();
    await esperarAte(() => principal.pausa === null, 40_000, "a pausa acabar com a trava solta");
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos, "a sonda encerrou a pausa sem abrir o terminal");
    await reiniciarRunner();
    await principal.subirNoBoot();
    await dormir(1_200);
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos, "nenhum spawn depois do Parar");
    assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
    assert.equal(await parado(), true, "logo depois do boot");
    // Um novo /pausar da mesma conversa não apaga o Parar.
    const outra = await pausarComVigia();
    assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
    assert.equal((await req("POST", `/api/agents/${ID}/revive`, { revisao: outra.revisao })).corpo.code, "CANCELADO_PELO_DONO");
    await soltarTrava();
    await esperarAte(() => principal.pausa === null, 40_000, "a pausa acabar com a trava solta");
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
    assert.equal(dono.corpo.data.acordando, true, JSON.stringify(dono.corpo));
    assert.equal(await parado(), false, "a mensagem do dono desfaz o Parar");
    await abriuConversaNova(antiga, feitos);
    assert.equal(await parado(), false, "a conversa nova nasceu");
  });

  test(`${provedor}: Parar na pausa e runner reiniciado antes do /revive: o /revive do vigia é cancelado, e o pedido manual abre`, async () => {
    const antiga = await comConversa(provedor);
    const { revisao } = await pausarComVigia();
    const feitos = ptys().length;
    assert.equal((await req("POST", `/api/agents/${ID}/interromper`)).status, 200);
    await reiniciarRunner();
    await principal.subirNoBoot();
    assert.equal(principal.pausa, null);
    const rv = await req("POST", `/api/agents/${ID}/revive`, { revisao });
    assert.equal(rv.status, 409, JSON.stringify(rv.corpo));
    assert.equal(rv.corpo.code, "CANCELADO_PELO_DONO");
    const cedo = await req("POST", `/api/agents/${ID}/revive`);
    assert.equal(cedo.status, 409, JSON.stringify(cedo.corpo));
    assert.equal(cedo.corpo.code, "MODO_SEGURO_EM_ANDAMENTO", "o pedido manual espera o vigia terminar de gravar");
    assert.equal(ptys().length, feitos, "nada abriu");
    await soltarTrava();
    const manual = await req("POST", `/api/agents/${ID}/revive`);
    assert.equal(manual.status, 200, JSON.stringify(manual.corpo));
    await abriuConversaNova(antiga, feitos);
    assert.equal(manual.corpo.data.paradoPeloDono, false);
  });

  test(`${provedor}: /pausar sem a trava do vigia recusa sem parar nem gravar nada`, async () => {
    await comConversa(provedor);
    await dormir(300);
    const proc = principal.proc;
    const antes = arvore(amb.estado);
    const semTrava = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
    assert.equal(semTrava.status, 409);
    assert.equal(semTrava.corpo.code, "SEM_TRAVA_DO_VIGIA");
    assert.equal(principal.pausa, null);
    assert.equal(principal.proc, proc, "o terminal continua vivo");
    assert.equal(principal.quarentena, null);
    assert.deepEqual(arvore(amb.estado), antes);
  });

  test(`${provedor}: trava que não dá para conferir: /pausar recusa sem tocar no terminal, e a pausa em curso continua contida`, async () => {
    const antiga = await comConversa(provedor);
    await dormir(300);
    // Um flock quebrado na frente do PATH: sai com erro que não é o de "trava presa".
    const quebrado = path.join(amb.raiz, "flock-quebrado");
    fs.mkdirSync(quebrado, { recursive: true });
    fs.writeFileSync(path.join(quebrado, "flock"), "#!/bin/sh\nexit 70\n", { mode: 0o755 });
    const caminho = process.env.PATH;
    await prenderTrava();
    try {
      const proc = principal.proc;
      const antes = arvore(amb.estado);
      process.env.PATH = `${quebrado}${path.delimiter}${caminho}`;
      const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
      assert.equal(p.status, 409, JSON.stringify(p.corpo));
      assert.equal(p.corpo.code, "TRAVA_NAO_CONFERIDA");
      assert.equal(principal.proc, proc, "o terminal continua vivo");
      assert.equal(principal.pausa, null);
      assert.equal(principal.quarentena, null);
      assert.deepEqual(arvore(amb.estado), antes);
      process.env.PATH = caminho;
      await soltarTrava();
      await pausarComVigia();
      const feitos = ptys().length;
      process.env.PATH = `${quebrado}${path.delimiter}${caminho}`;
      await dormir(1_200);
      assert.notEqual(principal.pausa, null, "o erro na sonda mantém a pausa");
      assert.equal(ptys().length, feitos);
      process.env.PATH = caminho;
      await soltarTrava();
      await abriuConversaNova(antiga, feitos);
    } finally {
      process.env.PATH = caminho;
    }
  });

  test(`${provedor}: quarentena que não grava: /pausar recusa sem parar o terminal, e o Parar na pausa vale na memória`, async () => {
    await comConversa(provedor);
    const proc = principal.proc;
    // O rename para o arquivo de estado falhando faz toda gravação dele falhar.
    const renomear = fs.renameSync;
    const quebrar = (): void => {
      fs.renameSync = (de, para) => {
        if (String(para).endsWith("runner-state.json")) throw new Error("disco cheio de teste");
        renomear(de, para);
      };
    };
    await prenderTrava();
    quebrar();
    try {
      const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
      assert.equal(p.status, 409, JSON.stringify(p.corpo));
      assert.equal(p.corpo.code, "QUARENTENA_NAO_GRAVADA");
      assert.equal(principal.proc, proc, "o terminal continua vivo");
      assert.equal(principal.pausa, null);
      assert.equal(principal.quarentena, null);
      fs.renameSync = renomear;
      await soltarTrava();
      await pausarComVigia();
      quebrar();
      const parar = await req("POST", `/api/agents/${ID}/interromper`);
      assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
      assert.equal(parar.corpo.data.cancelou, "a pausa do vigia");
      assert.equal(quarentenaNaMemoria()?.naoReabrir, true);
    } finally {
      fs.renameSync = renomear;
    }
  });

  test(`${provedor}: a quarentena só vale depois do fsync do arquivo e da pasta; sem o da pasta o /pausar recusa`, async () => {
    await comConversa(provedor);
    const proc = principal.proc;
    const sincronizar = fs.fsyncSync;
    const feitos: string[] = [];
    let pastaQuebrada = true;
    await prenderTrava();
    fs.fsyncSync = (fd) => {
      const tipo = fs.fstatSync(fd).isDirectory() ? "pasta" : "arquivo";
      if (tipo === "pasta" && pastaQuebrada) throw new Error("fsync de teste");
      feitos.push(tipo);
      sincronizar(fd);
    };
    try {
      const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
      assert.equal(p.status, 409, JSON.stringify(p.corpo));
      assert.equal(p.corpo.code, "QUARENTENA_NAO_GRAVADA");
      assert.equal(principal.proc, proc, "o terminal continua vivo");
      assert.equal(principal.quarentena, null);
      assert.equal(quarentenaNoDisco(), null);
      pastaQuebrada = false;
      feitos.length = 0;
      await soltarTrava();
      await pausarComVigia();
      assert.deepEqual(feitos.slice(0, 2), ["arquivo", "pasta"]);
    } finally {
      fs.fsyncSync = sincronizar;
    }
  });

  test(`${provedor}: depois da desistência, o Parar responde NO_PTY sem apagar o desistiu, e a mensagem do dono abre o terminal`, async () => {
    const antiga = await comConversa(provedor);
    principal.parar("preparo do teste");
    await esperarAte(() => principal.proc === null && principal.saidaPendente === null && principal.varreduras.size === 0, 40_000, "o terminal sair");
    principal.mudar({ vida: { situacao: "desistiu", causa: "caiu", codigo: null, sinal: null, tentativas: 3, maximo: 3, proximaEm: null, em: Date.now() } });
    const feitos = ptys().length;
    const parar = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(parar.status, 409, JSON.stringify(parar.corpo));
    assert.equal(parar.corpo.code, "NO_PTY");
    assert.equal(principal.estado.vida?.situacao, "desistiu");
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
    assert.equal(dono.corpo.data.acordando, true, JSON.stringify(dono.corpo));
    await esperarAte(() => ptys().length > feitos && principal.proc !== null, 40_000, "a conversa de volta");
    assert.ok(ultimoArgv().includes(antiga), ultimoArgv());
  });

  test(`${provedor}: mensagem do dono que a fila não grava (507) não desfaz o Parar; o card mostra a pausa`, async () => {
    const antiga = await comConversa(provedor);
    const emPausa = async () => (await req("GET", `/api/agents/${ID}`)).corpo.data.emPausa;
    assert.equal(await emPausa(), false);
    await pausarComVigia();
    assert.equal(await emPausa(), true);
    assert.equal((await req("POST", `/api/agents/${ID}/interromper`)).status, 200);
    await soltarTrava();
    await esperarAte(() => principal.pausa === null, 40_000, "a pausa acabar com a trava solta");
    const feitos = ptys().length;
    // Uma pasta no lugar do temporário da fila faz a gravação dela falhar.
    const tmp = `${principal.arquivoDaFila}.${process.pid}.tmp`;
    fs.mkdirSync(tmp, { recursive: true });
    try {
      const falhou = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
      assert.equal(falhou.status, 507, JSON.stringify(falhou.corpo));
      assert.equal(quarentenaNaMemoria()?.naoReabrir, true);
      assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
      assert.equal(ptys().length, feitos, "nada abriu");
    } finally {
      fs.rmdirSync(tmp);
    }
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
    assert.equal(dono.corpo.data.acordando, true, JSON.stringify(dono.corpo));
    await abriuConversaNova(antiga, feitos);
  });

  test(`${provedor}: /remove em pausa mantém a pausa e o /revive do vigia é cancelado`, async () => {
    const antiga = await comConversa(provedor);
    const { revisao } = await pausarComVigia();
    const feitos = ptys().length;
    assert.equal((await req("DELETE", `/api/agents/${ID}/remove`)).status, 200);
    assert.notEqual(principal.pausa, null, "o /remove não encerra a pausa");
    assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
    const rv = await req("POST", `/api/agents/${ID}/revive`, { revisao });
    assert.equal(rv.status, 409, JSON.stringify(rv.corpo));
    assert.equal(rv.corpo.code, "CANCELADO_PELO_DONO");
    await soltarTrava();
    await esperarAte(() => principal.pausa === null, 40_000, "a pausa acabar com a trava solta");
    assert.equal(ptys().length, feitos);
  });

  test(`${provedor}: Parar no preparo da subida do /revive do vigia: o /revive é cancelado e o boot não abre`, async () => {
    const antiga = await comConversa(provedor);
    const { revisao } = await pausarComVigia();
    const feitos = ptys().length;
    let liberar: () => void = () => {};
    const segura = new Promise<void>((r) => { liberar = r; });
    const original = principal.motor.preparar.bind(principal.motor);
    principal.motor.preparar = async (ctx) => {
      await segura;
      return original(ctx);
    };
    try {
      const revive = req("POST", `/api/agents/${ID}/revive`, { revisao });
      await esperarAte(() => principal.estado.status === "spawning" && principal.proc === null, 40_000, "a subida em preparo");
      const parar = await req("POST", `/api/agents/${ID}/interromper`);
      assert.equal(parar.corpo.data.cancelou, "a subida em preparo", JSON.stringify(parar.corpo));
      liberar();
      const rv = await revive;
      assert.equal(rv.status, 409, JSON.stringify(rv.corpo));
      assert.equal(rv.corpo.code, "CANCELADO_PELO_DONO");
      assert.deepEqual(quarentenaNoDisco(), { sessionId: antiga, naoReabrir: true });
    } finally {
      principal.motor.preparar = original;
      liberar();
    }
    await soltarTrava();
    await reiniciarRunner();
    await principal.subirNoBoot();
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos, "nenhum spawn depois do Parar");
  });

  test(`${provedor}: Parar na espera da retomada automática responde sucesso e a mensagem do dono acorda a principal`, async () => {
    const antiga = await comConversa(provedor);
    process.kill(principal.proc!.pid, "SIGKILL");
    await esperarAte(() => principal.estado.vida?.situacao === "esperando", 40_000, "a retomada agendada");
    const feitos = ptys().length;
    const parar = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
    assert.equal(parar.corpo.data.cancelou, "a retomada automática");
    await dormir(2_000);
    assert.equal(ptys().length, feitos, "nada abriu depois do Parar");
    const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
    assert.equal(dono.corpo.data.acordando, true, JSON.stringify(dono.corpo));
    await esperarAte(() => ptys().length > feitos && principal.proc !== null, 40_000, "a conversa de volta");
    assert.ok(ultimoArgv().includes(antiga), ultimoArgv());
  });

  test(`${provedor}: /pausar sem contenção recusa, a quarentena fica e o /reiniciar abre conversa nova`, async () => {
    const antiga = await comConversa(provedor);
    let feitos = 0;
    // Um processo do agente que não morre (os sinais para o grupo dele são engolidos aqui no teste).
    await prenderTrava();
    const teimoso = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    const matar = process.kill.bind(process);
    process.kill = ((pid: number, sinal?: string | number) => (Math.abs(pid) === teimoso.pid && sinal !== 0 ? true : matar(pid, sinal))) as typeof process.kill;
    try {
      principal.grupoQueSobrou = teimoso.pid!;
      const p = await req("POST", `/api/agents/${ID}/pausar`, { revisao: principal.revisao });
      assert.equal(p.status, 409, JSON.stringify(p.corpo));
      assert.equal(p.corpo.code, "TERMINAL_NAO_MORREU");
      assert.equal(principal.pausa, null);
      assert.equal(quarentenaNoDisco().sessionId, antiga);
    } finally {
      process.kill = matar as typeof process.kill;
      teimoso.kill("SIGKILL");
    }
    await soltarTrava();
    await esperarAte(() => !pidVivo(teimoso.pid!), 40_000, "o processo teimoso sair");
    feitos = ptys().length;
    assert.equal((await req("POST", `/api/agents/${ID}/reiniciar`)).status, 202);
    await abriuConversaNova(antiga, feitos);
  });

  test(`${provedor}: Parar com a subida ainda esperando a faxina, antes de spawning, cancela e o CLI não abre`, async () => {
    await pronta(provedor);
    principal.parar("teste");
    await esperarAte(() => principal.proc === null && principal.saidaPendente === null && principal.varreduras.size === 0, 40_000, "o terminal sair");
    const feitos = ptys().length;
    let liberar: () => void = () => {};
    const faxina = new Promise<void>((r) => { liberar = r; }).then(() => { principal.varreduras.delete(faxina); });
    principal.varreduras.add(faxina);
    const subida = principal.subir("retomar");
    assert.notEqual(principal.estado.status, "spawning");
    const parar = await req("POST", `/api/agents/${ID}/interromper`);
    assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
    assert.equal(parar.corpo.data.cancelou, "a subida em preparo");
    liberar();
    await subida;
    assert.equal(principal.proc, null);
    assert.equal(ptys().length, feitos);
  });

  test(`${provedor}: Parar durante o preparo da subida cancela a retomada e o CLI não abre depois`, async () => {
    await pronta(provedor);
    principal.parar("teste");
    await esperarAte(() => principal.proc === null, 40_000, "o terminal sair");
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
      await esperarAte(() => principal.estado.status === "spawning" && principal.proc === null, 40_000, "a subida em preparo");
      const parar = await req("POST", `/api/agents/${ID}/interromper`);
      assert.equal(parar.status, 200, JSON.stringify(parar.corpo));
      assert.equal(parar.corpo.data.cancelou, "a subida em preparo");
      liberar();
      await subida;
      assert.equal(principal.proc, null, "o CLI não abriu depois do Parar");
      assert.equal(ptys().length, feitos);
      assert.notEqual(principal.estado.status, "spawning");
      principal.motor.preparar = original;
      const aceitos = principal.promptsAceitos;
      const dono = await req("POST", `/api/agents/${ID}/input`, { text: noDono("pode voltar"), injectWhenIdle: true });
      assert.equal(dono.corpo.data.acordando, true, JSON.stringify(dono.corpo));
      await esperarAte(() => ptys().length > feitos && principal.proc !== null, 40_000, "o terminal de volta");
      await esperarAte(() => principal.promptsAceitos > aceitos, 40_000, "a mensagem do dono ser entregue");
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
    await esperarAte(() => sessao.vagaReservada && sessao.estado.status === "spawning", 40_000, "a subida em preparo");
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
