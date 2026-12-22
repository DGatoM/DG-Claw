import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import WebSocket from "ws";
import path from "node:path";
import {
  chaveFalsa, chaveFalsaOpenai, dormir, esperarAte, lerLinhasJson, lerTexto, gravarTranscriptDoClaude, logarClaude, logarCodex, portaLivre, prepararAmbiente,
} from "./apoio-teste.js";

const amb = prepararAmbiente("servidor", {
  config: { envExtra: { DGCHAT_OUTBOUND: "/tmp/dgchat-outbound-teste/outbound.jsonl", DGCHAT_AGENT: "agente-teste" } },
  sessoes: [{ id: "bast", tipo: "bastidores", chat: "c_bast" }],
});
const OAI = chaveFalsaOpenai();
const ANT = chaveFalsa();
fs.writeFileSync(path.join(amb.raiz, "cofre.env"), `OPENAI_API_KEY='${OAI}'\n`);
process.env.DGCLAW_COFRE_ARQUIVO = path.join(amb.raiz, "cofre.env");
process.env.OPENAI_API_KEY = OAI;
// O runner cobra o Bearer do RUNNER_TOKEN_FILE em toda rota menos saúde e hook
// (autenticacao.ts, do card 4): o teste fala com ele como o painel fala.
const TOKEN = "teste-" + "a".repeat(40);
fs.writeFileSync(path.join(amb.raiz, "runner.token"), TOKEN + "\n", { mode: 0o600 });
process.env.RUNNER_TOKEN_FILE = path.join(amb.raiz, "runner.token");
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { criarServidor } = await import("./servidor.js");
const { lerDescritor, PASTA_DE_ESTADO } = await import("./config-runner.js");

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
async function req(metodo: string, rota: string, corpo?: unknown): Promise<{ status: number; corpo: any }> {
  const r = await fetch(`http://127.0.0.1:${porta}${rota}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(corpo === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const texto = await r.text();
  let json: any = texto;
  try {
    json = JSON.parse(texto);
  } catch {
    /* corpo que não é JSON fica como texto */
  }
  return { status: r.status, corpo: json };
}
const principal = gerente.principal;
const ptys = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo");

test("a pasta de estado recebe tudo e o descritor continua sozinho na pasta dele", async () => {
  await principal.subir("nova");
  await esperarAte(() => principal.estado.status === "idle", 8_000);
  assert.equal(PASTA_DE_ESTADO, amb.estado);
  assert.ok(fs.existsSync(path.join(amb.estado, "runner-state.json")));
  assert.ok(fs.existsSync(path.join(amb.estado, "runner-hooks", `${ID}.settings.json`)));
  assert.deepEqual(fs.readdirSync(path.dirname(amb.descritor)), ["runner.json"]);
});

test("GET /api/provedor: formato, conferência sem e-mail nem orgId, login e canais", async () => {
  const r = await req("GET", "/api/provedor");
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.corpo).sort(), ["auth", "canais", "conferido", "disponiveis", "login", "modelo", "origem", "provedor", "rotulo", "sessao"]);
  assert.equal(r.corpo.sessao, ID);
  assert.equal(r.corpo.provedor, "claude");
  assert.equal(r.corpo.auth, "assinatura");
  assert.equal(r.corpo.origem, "descritor");
  assert.equal(r.corpo.rotulo, "Claude (modelo padrão), na assinatura");
  assert.deepEqual(r.corpo.conferido.ok, true);
  assert.equal(r.corpo.conferido.metodo, "assinatura");
  assert.equal(r.corpo.conferido.detalhe, "Conta do Claude conectada (plano max).");
  assert.deepEqual(r.corpo.login, { estado: "nenhum" });
  // os CLIs falsos do teste (claude e codex) estão no PATH, então os dois provedores liberados do catálogo aparecem
  assert.deepEqual(r.corpo.disponiveis, ["claude", "codex"]);
  assert.deepEqual(r.corpo.canais, { telegram: "desligado" });
  const texto = JSON.stringify(r.corpo);
  for (const p of ["fulano", "example.com", "org-0123", "Organizacao"]) assert.equal(texto.includes(p), false, p);
});

test("GET /api/provedor?sessao=: a paralela não tem 'canais'; sessão inexistente é 404 com motivo e como resolver", async () => {
  const p = await req("GET", "/api/provedor?sessao=bast");
  assert.equal(p.status, 200);
  assert.equal(p.corpo.sessao, "bast");
  assert.equal("canais" in p.corpo, false);
  const n = await req("GET", "/api/provedor?sessao=nao-existe");
  assert.equal(n.status, 404);
  assert.equal(n.corpo.code, "SESSAO_INEXISTENTE");
  assert.match(n.corpo.error, /não tem a sessão nao-existe/);
  assert.match(n.corpo.howToFix, /GET \/api\/agents\?todas=1/);
});

test("POST /api/provedor recusa chave e segredo com 400, sem repetir o valor", async () => {
  for (const corpo of [
    { provedor: "codex", auth: "api", chave: ANT },
    { provedor: "codex", auth: "api", valor: "x" },
    { provedor: "codex", auth: "api", api_key: "x" },
    { provedor: "codex", auth: "api", modelo: ANT },
  ]) {
    const r = await req("POST", "/api/provedor", corpo);
    assert.equal(r.status, 400, JSON.stringify(Object.keys(corpo)));
    assert.equal(r.corpo.code, "CHAVE_NAO_AQUI");
    assert.match(r.corpo.error, /Cofre do painel/);
    assert.equal(JSON.stringify(r.corpo).includes(ANT), false);
  }
  assert.equal(fs.existsSync(path.join(amb.estado, "provedor.json")), false, "nada foi gravado");
});

test("POST /api/provedor valida pelo catálogo, em português", async () => {
  const casos: Array<[Record<string, unknown>, RegExp]> = [
    [{ provedor: "codex", auth: "token" }, /Forma de pagar 'token' não existe para Codex/],
    [{ provedor: "claude", auth: "assinatura", modelo: "gpt-5" }, /Modelo 'gpt-5' não existe para Claude/],
    [{ provedor: "gemini", auth: "api" }, /Gemini CLI ainda não está disponível/],
    [{ provedor: "xyz" }, /Provedor 'xyz' não existe/],
  ];
  for (const [corpo, esperado] of casos) {
    const r = await req("POST", "/api/provedor", corpo);
    assert.equal(r.status, 400);
    assert.equal(r.corpo.code, "ESCOLHA_INVALIDA");
    assert.match(r.corpo.error, esperado);
    assert.ok(r.corpo.howToFix);
  }
  assert.equal((await req("POST", "/api/provedor", { auth: "api" })).corpo.code, "PROVEDOR_OBRIGATORIO");
  assert.equal((await req("POST", "/api/provedor", { provedor: "claude", reiniciar: "sim" })).corpo.code, "REINICIAR_INVALIDO");
  assert.equal((await req("POST", "/api/provedor", { provedor: "claude", sessao: "nao-existe" })).status, 404);
});

test("POST /api/provedor com reiniciar:false só grava o provedor.json", async () => {
  const antes = ptys().length;
  const r = await req("POST", "/api/provedor", { provedor: "codex", auth: "assinatura", modelo: "", reiniciar: false });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true, sessao: ID, provedor: "codex", auth: "assinatura", modelo: "", rotulo: "Codex (modelo padrão), na assinatura", reiniciou: false });
  const gravado = JSON.parse(fs.readFileSync(path.join(amb.estado, "provedor.json"), "utf8"));
  assert.equal(gravado.provedor, "codex");
  assert.equal(fs.statSync(path.join(amb.estado, "provedor.json")).mode & 0o777, 0o600);
  await dormir(300);
  assert.equal(ptys().length, antes, "ninguém reiniciou");
  assert.equal(principal.temPtyVivo(), true, "o Claude continua rodando até o reinício");
  const g = await req("GET", "/api/provedor");
  assert.equal(g.corpo.origem, "provedor.json");
  assert.equal(g.corpo.provedor, "codex");
  assert.deepEqual(g.corpo.canais, { telegram: "indisponivel_no_codex" });
  assert.equal(g.corpo.conferido.ok, true);
  assert.equal(g.corpo.conferido.detalhe, "Conta do ChatGPT conectada.");
});

test("POST /api/agents/<id>/reiniciar: com o provedor mudado desde o último spawn, abre conversa nova", async () => {
  const idAntigo = principal.estado.sessionId;
  const r = await req("POST", `/api/agents/${ID}/reiniciar`);
  assert.equal(r.status, 202);
  assert.deepEqual(r.corpo, { ok: true, sessao: ID, modo: "nova" });
  assert.equal(principal.estado.previousSessionId, idAntigo);
  await esperarAte(() => ptys().some((l) => l.argv[0] === "--dangerously-bypass-approvals-and-sandbox"), 6_000, "o Codex abrir");
  await esperarAte(() => principal.estado.status === "idle", 6_000);

  // sem mudança desde o último spawn, o reinício retoma a MESMA conversa
  await principal.digitarEEnviar("algo para o codex gravar o rollout");
  await esperarAte(() => principal.estado.sessionId !== null, 6_000);
  const uuid = principal.estado.sessionId;
  const r2 = await req("POST", `/api/agents/${ID}/reiniciar`);
  assert.deepEqual(r2.corpo, { ok: true, sessao: ID, modo: "retomar" });
  await esperarAte(() => ptys().some((l) => l.argv[0] === "resume" && l.argv[1] === uuid), 6_000, "o resume");
  assert.equal(principal.estado.sessionId, uuid);
});

test("POST /api/provedor com reiniciar (padrão) para e sobe NOVA na hora, de volta ao Claude", async () => {
  const antes = ptys().length;
  const r = await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "opus" });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.reiniciou, true);
  assert.equal(r.corpo.modelo, "claude-opus-5-5");
  assert.equal(r.corpo.rotulo, "Claude Opus 5.5, na assinatura");
  await esperarAte(() => ptys().length > antes && ptys().at(-1)!.argv.includes("--session-id"), 6_000, "o Claude novo abrir");
  assert.equal(ptys().at(-1)!.argv[ptys().at(-1)!.argv.indexOf("--model") + 1], "claude-opus-5-5");
});

test("POST /api/provedor com reiniciar: o processo antigo já morreu quando a resposta chega (sem janela com o ambiente do modo antigo)", async () => {
  await esperarAte(() => principal.temPtyVivo(), 6_000, "o PTY do teste anterior");
  const pidAntigo = (principal as unknown as { proc: { pid: number } }).proc.pid;
  const r = await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "" });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.reiniciou, true);
  assert.throws(() => process.kill(pidAntigo, 0), { code: "ESRCH" });
  await esperarAte(() => principal.temPtyVivo(), 6_000, "o PTY novo");
  assert.notEqual((principal as unknown as { proc: { pid: number } }).proc.pid, pidAntigo);
});

test("login assistido pelas rotas: link, código, concluído, e a sessão presa na tela de login é trocada por uma limpa", async () => {
  // O dono ainda não entrou: a sessão sobe, mostra a tela de login e fica errored.
  fs.rmSync(path.join(amb.claudeDir, ".credentials.json"), { force: true });
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.statusReason === "runner:sem-login", 6_000, "errored sem-login");
  const bloqueada = await req("POST", `/api/agents/${ID}/input`, { text: "oi" });
  assert.equal(bloqueada.status, 409);
  assert.equal(bloqueada.corpo.code, "SEM_LOGIN");

  assert.equal((await req("GET", "/api/provedor/login")).corpo.estado, "nenhum");
  assert.equal((await req("POST", "/api/provedor/login/codigo", { codigo: "x" })).status, 409, "fora do estado");
  const ini = await req("POST", "/api/provedor/login", {});
  assert.equal(ini.status, 202);
  assert.equal(ini.corpo.estado, "aguardando_link");
  await esperarAte(async () => (await req("GET", "/api/provedor/login")).corpo.estado === "aguardando_codigo", 6_000, "o link");
  const com = await req("GET", "/api/provedor/login");
  assert.match(com.corpo.link, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?/);
  assert.equal((await req("GET", "/api/provedor")).corpo.login.estado, "aguardando_codigo", "o mesmo objeto aparece no GET /api/provedor");
  const outro = await req("POST", "/api/provedor/login", {});
  assert.equal(outro.status, 409);
  assert.equal(outro.corpo.code, "LOGIN_EM_ANDAMENTO");
  assert.equal((await req("POST", "/api/provedor/login/codigo", { codigo: "com espaço" })).status, 400);
  assert.equal((await req("POST", "/api/provedor/login/codigo", { codigo: "abc123-xyz" })).status, 200);
  await esperarAte(async () => (await req("GET", "/api/provedor/login")).corpo.estado === "concluido", 6_000, "o login concluir");

  // Conta nova: a sessão da tela de login é descartada e sobe uma limpa, sem esperar o relógio de 60 s.
  await esperarAte(() => principal.estado.statusReason !== "runner:sem-login" && principal.temPtyVivo(), 8_000, "a sessão limpa subir");
  await esperarAte(() => principal.estado.status === "idle", 8_000);
  assert.equal(principal.recusaDeEntrada(), null);
  const conf = await req("GET", "/api/provedor");
  assert.equal(conf.corpo.conferido.ok, true, "o cache da conferência foi invalidado pelo login");
  assert.equal(lerTexto(amb.logDoRunner).includes("abc123-xyz"), false);
});

test("login expirado: o turno é recusado com 409 LOGIN_EXPIRADO, a tecla passa, e o login assistido retoma a MESMA sessão", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle com a conta conectada");
  const sessionId = principal.estado.sessionId!;
  gravarTranscriptDoClaude(sessionId);
  (principal as unknown as { marcarLoginExpirado(o: string, q: number | null, d: string | null): void }).marcarLoginExpirado("teste", null, null);

  const g = await req("GET", `/api/agents/${ID}`);
  assert.equal(g.corpo.data.status, "errored");
  assert.equal(g.corpo.data.statusReason, "runner:login-expirado");
  assert.match(g.corpo.data.loginExpiradoEm, /^\d{4}-\d\d-\d\dT/);
  const recusado = await req("POST", `/api/agents/${ID}/input`, { text: "oi" });
  assert.equal(recusado.status, 409);
  assert.equal(recusado.corpo.code, "LOGIN_EXPIRADO");
  assert.match(recusado.corpo.error, /expirou/);
  assert.match(recusado.corpo.howToFix, /reconectar a conta/);
  assert.equal((await req("POST", `/api/agents/${ID}/input`, { text: "x", injectWhenIdle: true })).corpo.code, "LOGIN_EXPIRADO");
  assert.equal((await req("POST", `/api/agents/${ID}/input`, { text: "\u001b", submit: false })).status, 200, "tecla crua continua passando");

  const antes = ptys().length;
  await req("POST", "/api/provedor/login", {});
  await esperarAte(async () => (await req("GET", "/api/provedor/login")).corpo.estado === "aguardando_codigo", 6_000, "o link");
  await req("POST", "/api/provedor/login/codigo", { codigo: "abc123-xyz" });
  // O log dos CLIs falsos é escrito enquanto o teste lê: uma linha pela metade não é erro, é "ainda não".
  const comoEsta = () => {
    try {
      return ptys();
    } catch {
      return [];
    }
  };
  await esperarAte(() => comoEsta().length > antes, 8_000, "o runner reiniciar depois do login");
  await dormir(200);
  const reinicio = ptys().at(-1)!;
  assert.equal(reinicio.argv[reinicio.argv.indexOf("--resume") + 1], sessionId, "retomou a conversa, não abriu outra");
  await esperarAte(() => principal.estado.status === "idle", 8_000);
  assert.equal(principal.estado.sessionId, sessionId);
});

test("login só existe na assinatura: na API responde 409 com o caminho certo", async () => {
  process.env.ANTHROPIC_API_KEY = ANT;
  test.after(() => void delete process.env.ANTHROPIC_API_KEY);
  await req("POST", "/api/provedor", { provedor: "claude", auth: "api", modelo: "", reiniciar: false });
  const r = await req("POST", "/api/provedor/login", {});
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, "LOGIN_SO_NA_ASSINATURA");
  assert.match(r.corpo.howToFix, /Cofre do painel/);
  const g = await req("GET", "/api/provedor");
  assert.equal(g.corpo.conferido.ok, false, "o CLI diz assinatura e o dono escolheu a API");
  assert.match(g.corpo.conferido.detalhe, /configurado para chave de API, mas o Claude está conectado por assinatura/);
  await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "", reiniciar: false });
  assert.equal((await req("DELETE", "/api/provedor/login")).corpo.estado, "nenhum");
});

test("input numa sessão em modo API sem a chave responde 409 SEM_CHAVE com o motivo e o que fazer", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  await req("POST", "/api/provedor", { provedor: "claude", auth: "api", modelo: "" });
  assert.equal(principal.estado.statusReason, "runner:sem-chave");
  const r = await req("POST", `/api/agents/${ID}/input`, { text: "oi" });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, "SEM_CHAVE");
  assert.match(r.corpo.error, /ANTHROPIC_API_KEY/);
  assert.match(r.corpo.howToFix, /Cofre do painel/);
  // submit:false (tecla crua do terminal do dono) continua passando pela guarda de login, como sempre
  await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "" });
  await esperarAte(() => principal.temPtyVivo(), 6_000);
});

test("POST /api/sessoes cria uma sessão Codex sem mexer no runner.json; ela dorme até o primeiro input", async () => {
  const antesDoDescritor = fs.readFileSync(amb.descritor, "utf8");
  const r = await req("POST", "/api/sessoes", { id: "card-teste", titulo: "Meu card", provedor: "codex", auth: "assinatura", modelo: "gpt-5.5" });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.success, true);
  assert.equal(r.corpo.data.id, "card-teste");
  assert.equal(r.corpo.data.sessao.tipo, "card");
  assert.equal(r.corpo.data.sessao.chat, `c_${descritor.slug}-card-teste`);
  assert.equal(r.corpo.data.sessao.titulo, "Meu card");
  assert.equal(r.corpo.data.status, "stopped");
  assert.equal(fs.readFileSync(amb.descritor, "utf8"), antesDoDescritor, "o runner.json não muda");
  const extras = JSON.parse(fs.readFileSync(path.join(amb.estado, "sessoes-extras.json"), "utf8"));
  assert.equal(extras.sessoes[0].id, "card-teste");
  const pj = JSON.parse(fs.readFileSync(path.join(amb.estado, "sessoes", "card-teste", "provedor.json"), "utf8"));
  assert.deepEqual([pj.provedor, pj.auth, pj.modelo], ["codex", "assinatura", "gpt-5.5"]);
  assert.equal(gerente.porId("card-teste")!.temPtyVivo(), false, "não acorda sozinha");
  const todas = await req("GET", "/api/agents?todas=1");
  assert.ok(todas.corpo.data.some((a: any) => a.id === "card-teste"));
  const g = await req("GET", "/api/provedor?sessao=card-teste");
  assert.equal(g.corpo.provedor, "codex");
  assert.equal(g.corpo.modelo, "gpt-5.5");
  assert.equal(g.corpo.origem, "provedor.json");

  // O primeiro input acorda (202) e o texto sai quando ela ficar ociosa.
  const i = await req("POST", `/api/agents/card-teste/input`, { text: "olá card" });
  assert.equal(i.status, 202);
  assert.equal(i.corpo.data.acordando, true);
  await esperarAte(() => gerente.porId("card-teste")!.temPtyVivo(), 6_000, "o card acordar");
  await esperarAte(() => lerLinhasJson(amb.logDosClis).some((l) => l.texto === "olá card"), 15_000, "o texto chegar ao Codex");
  await esperarAte(() => gerente.porId("card-teste")!.estado.sessionId !== null, 8_000);
  const conversa = await req("GET", "/api/agents/card-teste/conversation?limit=10");
  assert.equal(conversa.status, 200);
  await esperarAte(async () => (await req("GET", "/api/agents/card-teste/conversation?limit=10")).corpo.data.some((m: any) => m.role === "assistant"), 8_000, "a resposta no rollout");
  const msgs = (await req("GET", "/api/agents/card-teste/conversation?limit=10")).corpo.data;
  assert.deepEqual(msgs.map((m: any) => m.role), ["user", "assistant"]);
  assert.equal(msgs[0].text, "olá card");
  assert.deepEqual(Object.keys(msgs[0]).sort(), ["role", "text"]);
});

test("POST /input: Esc sozinho com submit padrão numa paralela dormindo => 400 ESC_SO_IMEDIATO e ela não acorda", async () => {
  const c = await req("POST", "/api/sessoes", { id: "card-esc", provedor: "codex", auth: "assinatura", modelo: "gpt-5.5" });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  for (const extra of [{}, { injectWhenIdle: true }, { submit: true }]) {
    const r = await req("POST", "/api/agents/card-esc/input", { text: "\u001b", ...extra });
    assert.equal(r.status, 400, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "ESC_SO_IMEDIATO");
  }
  assert.equal(gerente.porId("card-esc")!.temPtyVivo(), false, "a sessão não acordou");
  assert.equal(gerente.porId("card-esc")!.tamanhoDaFila(), 0);
  assert.equal((await req("DELETE", "/api/sessoes/card-esc")).status, 200, "limpa a sessão extra para não mexer nos outros testes");
});

test("POST /api/sessoes: erros em português, e o id não repete", async () => {
  const casos: Array<[Record<string, unknown>, number, string]> = [
    [{ auth: "assinatura" }, 400, "PROVEDOR_OBRIGATORIO"],
    [{ provedor: "llama" }, 400, "PROVEDOR_INVALIDO"],
    [{ provedor: "claude", modelo: "gpt-5" }, 400, "ESCOLHA_INVALIDA"],
    [{ provedor: "claude", id: "card teste" }, 400, "SESSAO_INVALIDA"],
    [{ provedor: "claude", id: "card-teste" }, 409, "SESSAO_INVALIDA"],
    [{ provedor: "claude", id: ID }, 400, "SESSAO_INVALIDA"],
    [{ provedor: "claude", id: "outra", chat: `c_${descritor.slug}` }, 400, "SESSAO_INVALIDA"],
  ];
  for (const [corpo, status, code] of casos) {
    const r = await req("POST", "/api/sessoes", corpo);
    assert.equal(r.status, status, JSON.stringify(corpo));
    assert.equal(r.corpo.code, code);
    assert.ok(r.corpo.error && r.corpo.howToFix);
  }
  const auto = await req("POST", "/api/sessoes", { provedor: "claude" });
  assert.equal(auto.status, 201);
  assert.match(auto.corpo.data.id, /^card-[0-9a-f]{6}$/);
  assert.equal((await req("DELETE", `/api/sessoes/${auto.corpo.data.id}`)).status, 200);
});

test("no boot as extras sobem junto, dormindo; DELETE só vale para as extras", async () => {
  const outro = new GerenteDeSessoes(descritor, porta);
  const card = outro.porId("card-teste");
  assert.ok(card, "a sessão criada por API volta no próximo boot");
  assert.equal(card!.temPtyVivo(), false);
  assert.equal(card!.estado.status, "resumable", "tem conversa guardada: dá para acordar");
  assert.equal(outro.ehExtra("card-teste"), true);
  assert.equal(outro.ehExtra("bast"), false);

  const doDescritor = await req("DELETE", "/api/sessoes/bast");
  assert.equal(doDescritor.status, 409);
  assert.equal(doDescritor.corpo.code, "SESSAO_DO_DESCRITOR");
  assert.match(doDescritor.corpo.error, /declarada no descritor/);
  assert.equal((await req("DELETE", "/api/sessoes/nao-existe")).status, 404);

  const ok = await req("DELETE", "/api/sessoes/card-teste");
  assert.equal(ok.status, 200);
  assert.equal(gerente.porId("card-teste"), undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(amb.estado, "sessoes-extras.json"), "utf8")).sessoes.length, 0);
  assert.ok(fs.existsSync(path.join(amb.estado, "sessoes", "card-teste", "runner-state.json")), "a conversa fica no disco");
  assert.equal(new GerenteDeSessoes(descritor, porta).porId("card-teste"), undefined);
});

test("o hook de status pelo HTTP: nonce errado é recusado sem dizer o nonce", async () => {
  const r = await req("POST", "/api/agent-hook", { agentId: ID, event: "Stop", nonce: "errado" });
  assert.deepEqual(r.corpo, { success: false, reason: "nonce de um spawn antigo" });
  const naoEh = await req("POST", "/api/agent-hook", { agentId: "outro", event: "Stop", nonce: "x" });
  assert.equal(naoEh.corpo.success, false);
});

test("GET /conversation do Claude mascara o valor do cofre no histórico", async () => {
  await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "" });
  await esperarAte(() => principal.estado.sessionId !== null && principal.temPtyVivo(), 6_000);
  const id = principal.estado.sessionId!;
  const dir = path.join(amb.claudeDir, "projects", "pasta-qualquer");
  fs.mkdirSync(dir, { recursive: true });
  const linha = (role: string, text: string) => JSON.stringify({ message: { role, content: [{ type: "text", text }] } });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), [linha("user", "oi"), linha("assistant", `a chave é ${OAI} mesmo`)].join("\n") + "\n");
  const r = await req("GET", `/api/agents/${ID}/conversation?limit=5`);
  assert.deepEqual(r.corpo.data, [
    { role: "user", text: "oi" },
    { role: "assistant", text: "a chave é [segredo oculto] mesmo" },
  ]);
});

test("GET /api/provedor no Codex na API: a saída do 'codex login status' tem pedaço da chave e nada dela chega na resposta", async () => {
  const chave = chaveFalsaOpenai("PEDACODACHAVE12345");
  const casaDoCard = descritor.config.cwd;
  const home = path.join(casaDoCard, ".plataforma", "codex-api", ID);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ OPENAI_API_KEY: chave }));
  await req("POST", "/api/provedor", { provedor: "codex", auth: "api", modelo: "", reiniciar: false });
  const g = await req("GET", "/api/provedor");
  assert.equal(g.status, 200);
  assert.equal(g.corpo.conferido.ok, true);
  assert.equal(g.corpo.conferido.metodo, "api");
  const texto = JSON.stringify(g.corpo);
  for (const pedaco of [chave.slice(0, 10), chave.slice(-6), "Logged in using an API key"]) assert.equal(texto.includes(pedaco), false, pedaco);
  await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "", reiniciar: false });
});

test("POST /api/sessoes respeita o teto RUNNER_MAX_SESSOES_EXTRAS: a 4ª dá 429 e fechar uma libera vaga", async () => {
  const antes = process.env.RUNNER_MAX_SESSOES_EXTRAS;
  try {
    process.env.RUNNER_MAX_SESSOES_EXTRAS = "3";
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await req("POST", "/api/sessoes", { provedor: "codex", id: `teto-${i}` });
      assert.equal(r.status, 201, JSON.stringify(r.corpo));
      ids.push(r.corpo.data.id);
    }
    const barrada = await req("POST", "/api/sessoes", { provedor: "codex", id: "teto-3" });
    assert.equal(barrada.status, 429);
    assert.equal(barrada.corpo.code, "LIMITE_DE_SESSOES");
    assert.match(barrada.corpo.error, /3 sessões.*limite é 3/);
    assert.match(barrada.corpo.howToFix, /dgclaw-card fechar/);
    assert.match(barrada.corpo.howToFix, /RUNNER_MAX_SESSOES_EXTRAS/);
    assert.equal(gerente.porId("teto-3"), undefined, "a barrada não deixa sessão nem arquivo para trás");

    assert.equal((await req("DELETE", `/api/sessoes/${ids[0]}`)).status, 200);
    const volta = await req("POST", "/api/sessoes", { provedor: "codex", id: "teto-3" });
    assert.equal(volta.status, 201, JSON.stringify(volta.corpo));

    // Valor inválido cai no padrão 3 (e o aviso vai para o log); 0 fecha a porta de vez.
    process.env.RUNNER_MAX_SESSOES_EXTRAS = "muitas";
    assert.equal(gerente.limiteDeExtras(), 3);
    assert.match(lerTexto(amb.logDoRunner), /RUNNER_MAX_SESSOES_EXTRAS="muitas" não é um inteiro.*padrão 3/);
    process.env.RUNNER_MAX_SESSOES_EXTRAS = "0";
    assert.equal((await req("POST", "/api/sessoes", { provedor: "codex" })).status, 429);
  } finally {
    if (antes === undefined) delete process.env.RUNNER_MAX_SESSOES_EXTRAS;
    else process.env.RUNNER_MAX_SESSOES_EXTRAS = antes;
    for (const id of ["teto-0", "teto-1", "teto-2", "teto-3"]) await req("DELETE", `/api/sessoes/${id}`);
  }
});

test("POST /api/agents/:id/permissao: decisão inválida é 400 e agente que não espera permissão é 409, sem digitar nada", async () => {
  const ruim = await req("POST", `/api/agents/${ID}/permissao`, { decisao: "talvez" });
  assert.equal(ruim.status, 400);
  assert.equal(ruim.corpo.code, "DECISAO_INVALIDA");
  assert.ok(principal.estado.status !== "waiting_input");
  const fora = await req("POST", `/api/agents/${ID}/permissao`, { decisao: "aprovar" });
  assert.equal(fora.status, 409);
  assert.equal(fora.corpo.code, "NAO_ESPERA_PERMISSAO");
  assert.match(fora.corpo.howToFix, /atualizar a tela/);
});

test("POST /api/agents/:id/pergunta: corpo inválido é 400, fora da pergunta é 409 sem digitar, e tecla crua é recusada durante a resposta", async () => {
  const semId = await req("POST", `/api/agents/${ID}/pergunta`, { teclas: ["1"] });
  assert.equal(semId.status, 400);
  assert.equal(semId.corpo.code, "TOOL_USE_ID_INVALIDO");
  for (const teclas of [[], "1", [""], [1], Array(41).fill("1"), ["x".repeat(2001)]]) {
    const r = await req("POST", `/api/agents/${ID}/pergunta`, { tool_use_id: "toolu_P", teclas });
    assert.equal(r.status, 400, JSON.stringify(teclas).slice(0, 40));
    assert.equal(r.corpo.code, "TECLAS_INVALIDAS");
  }
  const fora = await req("POST", `/api/agents/${ID}/pergunta`, { tool_use_id: "toolu_P", teclas: ["1"] });
  assert.equal(fora.status, 409);
  assert.equal(fora.corpo.code, "NAO_ESPERA_PERGUNTA");
  assert.match(fora.corpo.howToFix, /atualizar a tela/);

  principal.respondendoPergunta = true;
  try {
    const crua = await req("POST", `/api/agents/${ID}/input`, { text: "1", submit: false });
    assert.equal(crua.status, 409);
    assert.equal(crua.corpo.code, "RESPOSTA_EM_ANDAMENTO");
  } finally {
    principal.respondendoPergunta = false;
  }
  const rota404 = await req("GET", `/api/agents/${ID}/nao-existe`);
  assert.match(JSON.stringify(rota404.corpo), /POST \/pergunta/);
});

function abrirWs(): Promise<{ ws: WebSocket; msgs: any[] }> {
  return new Promise((ok, falha) => {
    const ws = new WebSocket(`ws://127.0.0.1:${porta}/ws?token=${TOKEN}`);
    const msgs: any[] = [];
    ws.on("message", (m) => msgs.push(JSON.parse(m.toString())));
    ws.on("open", () => ok({ ws, msgs }));
    ws.on("error", falha);
  });
}

test("durante a resposta da pergunta: /input (com e sem submit) é 409, terminal_input é descartado com aviso, e depois tudo volta", async () => {
  const escritas: string[] = [];
  const realWrite = principal.proc!.write;
  principal.proc!.write = (t: string) => void escritas.push(t);
  const { ws, msgs } = await abrirWs();
  try {
    principal.respondendoPergunta = true;
    for (const corpo of [{ text: "1", submit: false }, { text: "oi", submit: true }, { text: "oi", injectWhenIdle: true }]) {
      const r = await req("POST", `/api/agents/${ID}/input`, corpo);
      assert.equal(r.status, 409, JSON.stringify(corpo));
      assert.equal(r.corpo.code, "RESPOSTA_EM_ANDAMENTO");
      assert.match(r.corpo.howToFix, /esperar alguns segundos/);
    }
    ws.send(JSON.stringify({ type: "terminal_input", data: "a" }));
    ws.send(JSON.stringify({ type: "terminal_input", data: "b" }));
    await esperarAte(() => msgs.filter((m) => m.type === "error").length === 2, 3_000, "os avisos do WebSocket");
    assert.equal(msgs.find((m) => m.type === "error").code, "RESPOSTA_EM_ANDAMENTO");
    assert.match(msgs.find((m) => m.type === "error").message, /alguns segundos/);
    assert.equal(escritas.length, 0, "nada chegou ao PTY");
    principal.respondendoPergunta = false;
    const livre = await req("POST", `/api/agents/${ID}/input`, { text: "1", submit: false });
    assert.equal(livre.status, 200);
    ws.send(JSON.stringify({ type: "terminal_input", data: "c" }));
    await esperarAte(() => escritas.includes("c"), 3_000, "o terminal_input voltar a escrever");
    assert.deepEqual(escritas, ["1", "c"]);
  } finally {
    principal.respondendoPergunta = false;
    principal.proc!.write = realWrite;
    ws.close();
  }
});

test("tecla manual pelo /input ou pelo terminal antes da resposta pelo chat: 409 PERGUNTA_JA_MEXIDA, nada escrito pela resposta", async () => {
  const escritas: string[] = [];
  const realWrite = principal.proc!.write;
  principal.proc!.write = (t: string) => void escritas.push(t);
  const { ws } = await abrirWs();
  const abrir = () => {
    principal.mudar({ status: "waiting_input", motivo: "pergunta", pendenteId: "toolu_P" });
    principal.entradasNaAbertura = principal.entradasManuais;
  };
  try {
    abrir();
    await req("POST", `/api/agents/${ID}/input`, { text: "2", submit: false });
    let r = await req("POST", `/api/agents/${ID}/pergunta`, { tool_use_id: "toolu_P", teclas: ["2", "1"] });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.code, "PERGUNTA_JA_MEXIDA");
    assert.match(r.corpo.error, /Termine pelo terminal, na aba Sessões/);
    assert.deepEqual(escritas, ["2"], "só a tecla manual");

    escritas.length = 0;
    abrir();
    ws.send(JSON.stringify({ type: "terminal_input", data: "2" }));
    await esperarAte(() => escritas.length === 1, 3_000, "a tecla do terminal");
    r = await req("POST", `/api/agents/${ID}/pergunta`, { tool_use_id: "toolu_P", teclas: ["2", "1"] });
    assert.equal(r.corpo.code, "PERGUNTA_JA_MEXIDA");
    assert.deepEqual(escritas, ["2"]);
  } finally {
    principal.mudar({ status: "idle", motivo: null, pendenteId: null });
    principal.proc!.write = realWrite;
    ws.close();
  }
});

test("provedoresDisponiveis: precisa estar liberado no catálogo E ter o programa no PATH", async () => {
  const { provedoresDisponiveis } = await import("./provedores/rotas.js");
  const { carregar } = await import("./provedores/catalogo.js");
  const cat = carregar();
  const pasta = fs.mkdtempSync(path.join(amb.raiz, "bins-"));
  fs.writeFileSync(path.join(pasta, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(pasta, "codex"), "#!/bin/sh\n", { mode: 0o644 }); // sem permissão de executar: não conta
  assert.deepEqual(provedoresDisponiveis(cat, pasta), ["claude"]);
  fs.chmodSync(path.join(pasta, "codex"), 0o755);
  assert.deepEqual(provedoresDisponiveis(cat, pasta), ["claude", "codex"]);
  assert.deepEqual(provedoresDisponiveis(cat, ""), [], "PATH vazio: nenhum");
  assert.deepEqual(provedoresDisponiveis(cat, undefined), []);
  // gemini está no catálogo como indisponível: nunca entra, mesmo com o programa instalado
  fs.writeFileSync(path.join(pasta, "gemini"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(provedoresDisponiveis(cat, pasta).includes("gemini"), false);
});

test("GET /api/provedor?fresco=1: refaz a conferência sem o cache e diz `fresco: true`; sem o pedido o campo não existe", async () => {
  const normal = await req("GET", "/api/provedor");
  assert.equal("fresco" in normal.corpo, false);
  const fresco = await req("GET", "/api/provedor?fresco=1");
  assert.equal(fresco.status, 200);
  assert.equal(fresco.corpo.fresco, true);
  assert.equal(fresco.corpo.conferido.ok, true);
  assert.equal("fresco" in (await req("GET", "/api/provedor?fresco=0")).corpo, false);
});

test("POST /input com injectWhenIdle: se o arquivo da fila não pode ser gravado, responde 507 FILA_NAO_GRAVADA e o pedido NÃO fica na fila", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const certo = principal.arquivoDaFila;
  const bloqueio = path.join(amb.raiz, "arquivo-no-lugar-da-pasta");
  fs.writeFileSync(bloqueio, "x"); // um arquivo no lugar da pasta: a gravação falha (ENOTDIR), até como root
  (principal as unknown as { arquivoDaFila: string }).arquivoDaFila = path.join(bloqueio, "fila.json");
  try {
    const r = await req("POST", `/api/agents/${ID}/input`, { text: "pedido-que-nao-grava", injectWhenIdle: true });
    assert.equal(r.status, 507);
    assert.equal(r.corpo.code, "FILA_NAO_GRAVADA");
    assert.match(r.corpo.error, /NÃO foi enfileirado/);
    assert.match(r.corpo.howToFix, /espaço em disco e as permissões/);
    assert.equal(principal.filaQuandoIdle.length, 0, "nada na fila em memória");
  } finally {
    (principal as unknown as { arquivoDaFila: string }).arquivoDaFila = certo;
  }
  const ok = await req("POST", `/api/agents/${ID}/input`, { text: "pedido-que-grava", injectWhenIdle: true });
  assert.equal(ok.status, 202);
});

test("POST /input direto com a digitação suspensa e rascunho na caixa => 409 CAIXA_COM_RASCUNHO; tecla crua com Enter registra o Enter do dono e continua livre", async () => {
  const { alimentarTela } = await import("./apoio-teste.js");
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  principal.digitacaoSuspensaEm = Date.now();
  principal.ultimaSaidaEm = Date.now() - 5_000;
  await alimentarTela(principal, "\u001b[2J\u001b[H╭──────────────────────────────────────────╮\r\n│ ❯ rascunho-do-dono\r\n╰──────────────────────────────────────────╯\r\n? for shortcuts\r\n");
  const r = await req("POST", `/api/agents/${ID}/input`, { text: "mensagem-direta" });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_COM_RASCUNHO");
  assert.match(r.corpo.howToFix, /terminal do agente/);
  const crua = await req("POST", `/api/agents/${ID}/input`, { text: "x\r", submit: false });
  assert.equal(crua.status, 200, "tecla crua continua livre");
  assert.notEqual(principal.enterManualPendente, null);
  principal.digitacaoSuspensaEm = null;
  principal.enterManualPendente = null;
});

test("POST /input direto com entrega incerta responde 202 success:true com entregaIncerta e aviso (nunca erro, para ninguém reenviar sozinho)", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const original = principal.digitarEEnviar.bind(principal);
  (principal as unknown as { digitarEEnviar: () => Promise<boolean> }).digitarEEnviar = async () => false;
  try {
    const r = await req("POST", `/api/agents/${ID}/input`, { text: "mensagem-de-entrega-incerta" });
    assert.equal(r.status, 202);
    assert.equal(r.corpo.success, true);
    assert.equal(r.corpo.data.enviado, false);
    assert.equal(r.corpo.data.entregaIncerta, true);
    assert.equal(r.corpo.data.chars, "mensagem-de-entrega-incerta".length);
    assert.match(r.corpo.data.aviso, /Não sei se o agente .* recebeu o texto/);
    assert.match(r.corpo.data.aviso, /confira a conversa do agente e só reenvie se o pedido não aparecer/);
  } finally {
    (principal as unknown as { digitarEEnviar: unknown }).digitarEEnviar = original;
  }
});

test("tecla crua sem Enter pelo POST /input suspende a digitação; depois dela o envio direto recebe 409 CAIXA_COM_RASCUNHO enquanto a tela mostra o rascunho", async () => {
  const { alimentarTela } = await import("./apoio-teste.js");
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  principal.digitacaoSuspensaEm = null;
  principal.ultimaSaidaEm = Date.now() - 5_000;
  const crua = await req("POST", `/api/agents/${ID}/input`, { text: "abc", submit: false });
  assert.equal(crua.status, 200);
  assert.notEqual(principal.digitacaoSuspensaEm, null);
  await alimentarTela(principal, "\u001b[2J\u001b[H╭" + "─".repeat(42) + "╮\r\n│ ❯ abc\r\n╰" + "─".repeat(42) + "╯\r\n? for shortcuts\r\n");
  const r = await req("POST", `/api/agents/${ID}/input`, { text: "mensagem-direta" });
  assert.equal(r.status, 409, JSON.stringify(r.corpo));
  assert.equal(r.corpo.code, "CAIXA_COM_RASCUNHO");
  principal.digitacaoSuspensaEm = null;
});

test("rodada 4, item 7: POST /input direto que NÃO escreveu nada (diálogo na tela) responde 409 NAO_ENTROU, nunca 202 entregaIncerta; com algo escrito e sem recibo continua 202", async () => {
  const { alimentarTela } = await import("./apoio-teste.js");
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  principal.digitacaoSuspensaEm = null;
  const escritas: string[] = [];
  const original = principal.escrever.bind(principal);
  (principal as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
  };
  try {
    await alimentarTela(principal, "\u001b[2J\u001b[H╭" + "─".repeat(42) + "╮\r\n│ ❯ \r\n╰" + "─".repeat(42) + "╯\r\n Do you want to proceed?\r\n   1. Yes\r\n   2. No\r\n Esc to cancel\r\n");
    const r = await req("POST", `/api/agents/${ID}/input`, { text: "mensagem-com-dialogo" });
    assert.equal(r.status, 409, JSON.stringify(r.corpo));
    assert.equal(r.corpo.code, "NAO_ENTROU");
    assert.match(r.corpo.howToFix, /pode ser reenviada/);
    assert.deepEqual(escritas, [], "nenhum byte escrito");
  } finally {
    (principal as unknown as { escrever: unknown }).escrever = original;
  }
});

test("rodada 4, item 8: o cliente HTTP que desiste do POST /input enquanto o envio espera a vez NÃO deixa o texto ser escrito depois", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  principal.digitacaoSuspensaEm = null;
  const escritas: string[] = [];
  const original = principal.escrever.bind(principal);
  (principal as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
  };
  let soltar: () => void = () => {};
  principal.cadeiaDeEnvio = new Promise<void>((r) => (soltar = r));
  try {
    const ctl = new AbortController();
    const chamada = fetch(`http://127.0.0.1:${porta}/api/agents/${ID}/input`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "mensagem-que-o-cliente-largou" }),
      signal: ctl.signal,
    }).catch(() => null);
    await dormir(300);
    ctl.abort();
    await chamada;
    await dormir(300); // o servidor percebe o fechamento da conexão
    soltar();
    await dormir(500);
    assert.deepEqual(escritas, [], "o texto não foi escrito depois da desistência");
  } finally {
    soltar();
    (principal as unknown as { escrever: unknown }).escrever = original;
    principal.cadeiaDeEnvio = Promise.resolve();
  }
});

test("rodada 5, item 1: dois POST /input diretos; o primeiro fica sem recibo e com o texto na caixa, o segundo recebe 409 ENVIO_PENDENTE e nada dele é escrito", async () => {
  const { alimentarTela } = await import("./apoio-teste.js");
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  principal.digitacaoSuspensaEm = null;
  const caixa = (t: string) => "\u001b[2J\u001b[H" + "─".repeat(120) + "\r\n❯ " + t + "\r\n" + "─".repeat(120) + "\r\n? for shortcuts\r\n\u001b[3A\u001b[3G"; // como o Claude real: o cursor na linha do ❯
  await alimentarTela(principal, caixa(""));
  const escritas: string[] = [];
  const original = principal.escrever.bind(principal);
  (principal as unknown as { escrever: (t: string) => void }).escrever = (t: string) => {
    escritas.push(t);
    if (t === "primeira-mensagem-direta") principal.guardarEEmitir(caixa(t));
  };
  try {
    const primeira = await req("POST", `/api/agents/${ID}/input`, { text: "primeira-mensagem-direta" });
    assert.equal(primeira.status, 202, JSON.stringify(primeira.corpo));
    assert.equal(primeira.corpo.data.entregaIncerta, true);
    const antes = escritas.length;
    const segunda = await req("POST", `/api/agents/${ID}/input`, { text: "segunda-mensagem-direta" });
    assert.equal(segunda.status, 409, JSON.stringify(segunda.corpo));
    assert.equal(segunda.corpo.code, "ENVIO_PENDENTE");
    assert.match(segunda.corpo.howToFix, /esperar/);
    assert.equal(escritas.length, antes, "nada do segundo foi escrito");
    assert.ok(!escritas.includes("segunda-mensagem-direta"));
  } finally {
    (principal as unknown as { escrever: unknown }).escrever = original;
  }
});

test("rodada 9, item 1: TextoDoUsuario e Compactado pelo POST /api/agent-hook (nonce válido) são recusados com o motivo e não mudam nada", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const antes = principal.compactsIniciados;
  for (const event of ["TextoDoUsuario", "Compactado"]) {
    const r = await req("POST", "/api/agent-hook", { agentId: ID, event, nonce: principal.nonce, texto: "qualquer" });
    assert.equal(r.corpo.success, false, event);
    assert.match(r.corpo.reason, new RegExp(`${event}.*rollout`));
  }
  assert.equal(principal.compactsIniciados, antes, "nenhuma compactação contada");
});

test("rodada 9, item 5: envio direto com pedidos ou bytes demais esperando a vez => 429 ENVIOS_DEMAIS, motivo e howToFix, e nada é escrito", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const { MAX_BYTES_DIRETOS_ESPERANDO, MAX_ENVIOS_DIRETOS_ESPERANDO } = await import("./sessao/constantes.js");
  const original = principal.diretosEsperando;
  const entradas = principal.entradasManuais;
  try {
    for (const cheio of [{ pedidos: MAX_ENVIOS_DIRETOS_ESPERANDO, bytes: 10 }, { pedidos: 1, bytes: MAX_BYTES_DIRETOS_ESPERANDO }]) {
      principal.diretosEsperando = { ...cheio };
      const r = await req("POST", `/api/agents/${ID}/input`, { text: "mensagem-que-nao-cabe" });
      assert.equal(r.status, 429, JSON.stringify(r.corpo));
      assert.equal(r.corpo.code, "ENVIOS_DEMAIS");
      assert.match(r.corpo.error, /envios demais/);
      assert.match(r.corpo.howToFix, /reenviar/);
      assert.equal(principal.entradasManuais, entradas, "nada foi escrito");
      assert.deepEqual(principal.diretosEsperando, cheio, "a contagem não mudou com a recusa");
    }
  } finally {
    principal.diretosEsperando = original;
  }
});

test("revisão rodada 12, item E: texto sozinho acima do limite => 413 TEXTO_GRANDE_DEMAIS com a cadeia vazia e nada escrito; 429 ENVIOS_DEMAIS só quando a soma passa", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const { MAX_BYTES_DIRETOS_ESPERANDO } = await import("./sessao/constantes.js");
  const entradas = principal.entradasManuais;
  assert.deepEqual(principal.diretosEsperando, { pedidos: 0, bytes: 0 }, "cadeia vazia");
  const r = await req("POST", `/api/agents/${ID}/input`, { text: "g".repeat(MAX_BYTES_DIRETOS_ESPERANDO + 1) });
  assert.equal(r.status, 413, JSON.stringify(r.corpo).slice(0, 300));
  assert.equal(r.corpo.code, "TEXTO_GRANDE_DEMAIS");
  assert.match(r.corpo.error, /passa do limite/);
  assert.match(r.corpo.howToFix, /reduzir o texto ou mandá-lo como arquivo/);
  assert.equal(principal.entradasManuais, entradas, "nada foi escrito");
  assert.deepEqual(principal.diretosEsperando, { pedidos: 0, bytes: 0 }, "a contagem não mudou");
  // Texto que cabe sozinho, mas com a soma acima do limite: continua 429.
  const original = principal.diretosEsperando;
  try {
    principal.diretosEsperando = { pedidos: 1, bytes: MAX_BYTES_DIRETOS_ESPERANDO - 5 };
    const r2 = await req("POST", `/api/agents/${ID}/input`, { text: "dez bytes!" });
    assert.equal(r2.status, 429, JSON.stringify(r2.corpo));
    assert.equal(r2.corpo.code, "ENVIOS_DEMAIS");
    assert.equal(principal.entradasManuais, entradas, "nada foi escrito");
  } finally {
    principal.diretosEsperando = original;
  }
});

test("revisão rodada 14, item B: 2 MiB no envio direto recebe 413 TEXTO_GRANDE_DEMAIS com o card acordado e com o card dormindo; no dormindo a sessão não acorda e a fila não muda", async () => {
  logarClaude(amb);
  await req("POST", `/api/agents/${ID}/reiniciar`);
  await esperarAte(() => principal.estado.status === "idle", 8_000, "idle");
  const enorme = "h".repeat(2 * 1024 * 1024);
  const acordado = await req("POST", `/api/agents/${ID}/input`, { text: enorme });
  assert.equal(acordado.status, 413, JSON.stringify(acordado.corpo).slice(0, 300));
  assert.equal(acordado.corpo.code, "TEXTO_GRANDE_DEMAIS");
  const c = await req("POST", "/api/sessoes", { id: "card-grande", provedor: "claude", auth: "assinatura", modelo: "" });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  try {
    const dorm = gerente.porId("card-grande")!;
    assert.equal(dorm.temPtyVivo(), false, "o card começa dormindo");
    const r = await req("POST", "/api/agents/card-grande/input", { text: enorme });
    assert.equal(r.status, 413, JSON.stringify(r.corpo).slice(0, 300));
    assert.equal(r.corpo.code, "TEXTO_GRANDE_DEMAIS");
    assert.match(r.corpo.howToFix, /reduzir o texto ou mandá-lo como arquivo/);
    assert.equal(dorm.temPtyVivo(), false, "a sessão não acordou");
    assert.equal(dorm.tamanhoDaFila(), 0, "a fila não mudou");
    const ok = await req("POST", "/api/agents/card-grande/input", { text: "pedido-pequeno", injectWhenIdle: true });
    assert.equal(ok.status, 202, "o pedido da fila (injectWhenIdle) segue o caminho de sempre");
  } finally {
    assert.equal((await req("DELETE", "/api/sessoes/card-grande")).status, 200);
  }
});

test("revisão rodada 14, item D: no Codex, Enter manual numa caixa vazia e depois o envio direto => 200 enviado; com outro texto no turno continua 202 incerto", async () => {
  const { aplicarEvento } = await import("./sessao/eventos.js");
  const trocar = await req("POST", "/api/provedor", { provedor: "codex", auth: "assinatura", modelo: "" });
  assert.equal(trocar.status, 200, JSON.stringify(trocar.corpo));
  try {
    await esperarAte(() => principal.estado.status === "idle", 8_000, "o Codex ocioso");
    const priv = principal as unknown as { escrever: (t: string) => void };
    const original = priv.escrever;
    const rodar = async (texto: string, textoDoTurno: string) => {
      // O dono deu Enter numa caixa vazia: a marca ficou, sem turno nenhum.
      principal.enterManualPendente = { promptsAntes: principal.promptsAceitos, em: Date.now(), proc: principal.proc } as never;
      let abriu = false;
      priv.escrever = (t: string) => {
        // O Enter não chega ao Codex falso (que abriria um turno de verdade com o texto do pedido): o turno é simulado aqui.
        if (t !== "\r") original.call(principal, t);
        if (t === "\r" && !abriu) {
          abriu = true;
          setTimeout(() => aplicarEvento(principal, { event: "UserPromptSubmit" }), 100); // task_started, sem texto ainda
          setTimeout(() => aplicarEvento(principal, { event: "TextoDoUsuario", texto: textoDoTurno }), 400);
        }
      };
      try {
        return await req("POST", `/api/agents/${ID}/input`, { text: texto });
      } finally {
        priv.escrever = original;
      }
    };
    const ok = await rodar("pedido-direto-depois-do-enter-vazio", "pedido-direto-depois-do-enter-vazio");
    assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
    assert.equal(ok.corpo.data.enviado, true);
    assert.equal(principal.enterManualPendente, null, "a marca caiu");
    // O texto do primeiro pedido ficou na caixa do Codex falso (o Enter foi simulado): um reinício devolve a caixa vazia.
    await req("POST", `/api/agents/${ID}/reiniciar`);
    await esperarAte(() => principal.estado.status === "idle", 8_000, "o Codex ocioso de novo");
    principal.digitacaoSuspensaEm = null;
    const incerto = await rodar("pedido-direto-que-nao-bate", "mensagem que o dono escreveu no terminal");
    assert.equal(incerto.status, 202, JSON.stringify(incerto.corpo));
    assert.equal(incerto.corpo.data.entregaIncerta, true);
  } finally {
    principal.enterManualPendente = null;
    principal.digitacaoSuspensaEm = null;
    await req("POST", "/api/provedor", { provedor: "claude", auth: "assinatura", modelo: "" });
    await esperarAte(() => principal.estado.status === "idle", 8_000, "idle de volta no Claude");
  }
});

test("POST /input: cliente que desiste durante o despertar da paralela dormindo não deixa o pedido na fila", async () => {
  const c = await req("POST", "/api/sessoes", { id: "card-desiste", provedor: "codex", auth: "assinatura", modelo: "gpt-5.5" });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  const sessao = gerente.porId("card-desiste")!;
  const acordarOriginal = gerente.acordar.bind(gerente);
  let chamado = false;
  let liberar: () => void = () => {};
  const trava = new Promise<void>((resolve) => { liberar = resolve; });
  (gerente as any).acordar = async () => {
    chamado = true;
    await trava;
    return { ok: true };
  };
  const aborto = new AbortController();
  try {
    const pedido = new Promise<void>((resolve) => {
      const rq = http.request(
        { host: "127.0.0.1", port: porta, method: "POST", path: "/api/agents/card-desiste/input", signal: aborto.signal, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" } },
        () => resolve(),
      );
      rq.on("error", () => resolve());
      rq.end(JSON.stringify({ text: "pedido que o cliente abandona" }));
    });
    await esperarAte(() => chamado, 5_000, "o acordar ser chamado");
    aborto.abort();
    await pedido;
    await new Promise((r) => setTimeout(r, 300)); // deixa o servidor perceber o fechamento antes de o despertar terminar
    liberar();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sessao.tamanhoDaFila(), 0, "o pedido de quem desistiu não pode ficar na fila");
  } finally {
    liberar();
    (gerente as any).acordar = acordarOriginal;
  }
});

test("reiniciar e revive com revisao: o card publica a revisao, a velha dá 409, a ilegível dá 400 e nada é parado antes da conferência", async () => {
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 8_000, "o agente ficar ocioso");
  const card = await req("GET", `/api/agents/${ID}`);
  assert.match(card.corpo.data.revisao, /^[0-9a-f]{8}:[0-9]+$/);
  assert.equal(card.corpo.data.revisao, principal.revisao);
  const procAntes = principal.proc;
  const antes = ptys().length;
  const intacto = () => {
    assert.equal(principal.proc, procAntes, "o terminal não foi parado");
    assert.equal(ptys().length, antes);
  };
  const cru = (rota: string, corpo: string) =>
    fetch(`http://127.0.0.1:${porta}${rota}`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: corpo }).then(async (r) => ({ status: r.status, corpo: await r.json() as any }));
  for (const rota of [`/api/agents/${ID}/reiniciar`, `/api/agents/${ID}/revive`]) {
    // Revisão de outra partida ou de outro momento: 409.
    const velha = await req("POST", rota, { revisao: "00000000:0" });
    assert.equal(velha.status, 409, rota);
    assert.equal(velha.corpo.code, "REVISAO_DIFERENTE");
    // Mudou o turno ou o terminal desde a leitura do card: a revisão lida deixa de valer.
    principal.mudouODiagnostico();
    const atrasada = await req("POST", rota, { revisao: card.corpo.data.revisao });
    assert.equal(atrasada.status, 409, rota);
    // Não é texto no formato certo: 400.
    for (const ruim of [{ revisao: 5 }, { revisao: "abc" }, { revisao: null }, { revisao: ["x:1"] }, { revisao: "" }]) {
      const r = await req("POST", rota, ruim);
      assert.equal(r.status, 400, `${rota} ${JSON.stringify(ruim)}`);
      assert.equal(r.corpo.code, "REVISAO_INVALIDA");
    }
    // Corpo truncado ou JSON inválido: 400, antes de tocar no terminal.
    for (const quebrado of ['{"revisao": "0000', "{", "não é json"]) {
      const r = await cru(rota, quebrado);
      assert.equal(r.status, 400, `${rota} ${quebrado}`);
      assert.equal(r.corpo.code, "CORPO_ILEGIVEL");
    }
    intacto();
  }
  // A revisão de agora vale: o pedido segue (aqui só conferimos o reinício, que sobe de novo o terminal).
  const certa = await req("POST", `/api/agents/${ID}/reiniciar`, { revisao: principal.revisao });
  assert.equal(certa.status, 202);
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 10_000, "o agente voltar a ficar ocioso");
});

test("depois da desistência da retomada automática, só a mensagem do dono pelo chat (injectWhenIdle) sobe a principal; o resto só entra na fila", async () => {
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 8_000, "o agente ficar ocioso");
  const desistiu = { situacao: "desistiu", causa: "caiu", codigo: 3, sinal: null, tentativas: 5, maximo: 3, proximaEm: null, motivo: "sem_progresso", em: Date.now() } as const;
  const derrubar = async () => {
    principal.parar("teste: sessão sem terminal depois da desistência");
    await esperarAte(() => principal.proc === null, 8_000, "o terminal sair");
    principal.estado.vida = { ...desistiu };
    principal.filaQuandoIdle = [];
  };
  const env = (extra: string, texto: string) => `<dgchat from="pessoa" chat="c1" msg="m-${Math.random().toString(16).slice(2, 8)}" ts="2026-12-21T12:00:00Z"${extra}>${texto}</dgchat>`;
  const semDono: Array<[string, string]> = [
    ["rotina", "<plataforma recado=\"rotina\">confira a agenda</plataforma>"],
    ["texto solto", "mensagem sem envelope"],
    ["colaborador", env(' colaborador_id="c_9"', "oi do colaborador")],
    ["canal externo", "<canal origem=\"whatsapp\">oi</canal>"],
  ];
  for (const [nome, texto] of semDono) {
    await derrubar();
    const r = await req("POST", `/api/agents/${ID}/input`, { text: texto, injectWhenIdle: true });
    assert.equal(r.status, 202, nome);
    assert.equal(r.corpo.data.acordando, undefined, nome);
    await dormir(400);
    assert.equal(principal.proc, null, `${nome}: não pode subir a sessão`);
    assert.equal(principal.tamanhoDaFila(), 1, `${nome}: a mensagem fica na fila`);
  }
  // Sem a desistência publicada, a mensagem do dono também só entra na fila (como na main).
  await derrubar();
  principal.estado.vida = null;
  const comum = await req("POST", `/api/agents/${ID}/input`, { text: env("", "mensagem do dono sem desistência"), injectWhenIdle: true });
  assert.equal(comum.status, 202);
  assert.equal(comum.corpo.data.acordando, undefined);
  await dormir(400);
  assert.equal(principal.proc, null);
  // Saída limpa (/exit): o vigia não reabre, então a mensagem do dono sobe a conversa; a de uma rotina não.
  await derrubar();
  Object.assign(principal.estado, { vida: null, status: "resumable", statusReason: "runner:pty-saiu codigo=0" });
  const rotinaNaSaida = await req("POST", `/api/agents/${ID}/input`, { text: semDono[0]![1], injectWhenIdle: true });
  assert.equal(rotinaNaSaida.corpo.data.acordando, undefined);
  principal.filaQuandoIdle = [];
  const naSaida = await req("POST", `/api/agents/${ID}/input`, { text: env("", "saí com /exit, e agora?"), injectWhenIdle: true });
  assert.equal(naSaida.corpo.data.acordando, true);
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle" && principal.tamanhoDaFila() === 0, 15_000, "a principal subir e as mensagens saírem");
  // Com a desistência e o envelope do dono: entra na fila E sobe a conversa, e sai quando ela ficar ociosa.
  await derrubar();
  const texto = env("", "voltou?");
  const r = await req("POST", `/api/agents/${ID}/input`, { text: texto, injectWhenIdle: true });
  assert.equal(r.status, 202);
  assert.equal(r.corpo.data.acordando, true);
  await esperarAte(() => principal.proc !== null && principal.estado.status === "idle", 10_000, "a principal subir e ficar ociosa");
  await esperarAte(() => principal.tamanhoDaFila() === 0, 10_000, "a mensagem sair da fila quando a sessão ficou ociosa");
  principal.filaQuandoIdle = [];
});

test("DELETE /remove + POST /resume (o reinício do watchdog): a fila e o que não saiu sobrevivem e saem na ordem", async () => {
  await principal.subir("retomar");
  await esperarAte(() => principal.estado.status === "idle", 8_000, "a principal ociosa");
  // Trabalhando, a fila segura os pedidos.
  principal.mudar({ status: "working" });
  // O que os testes anteriores deixaram esperando não entra na conta.
  principal.filaQuandoIdle.length = 0;
  principal.retidos.length = 0;
  principal.retidos.push({ texto: "nao-saiu", em: 1, id: "0000bbbb", incerto: true, naoEnviado: true });
  principal.enfileirarQuandoOcioso("fila-um");
  principal.enfileirarQuandoOcioso("fila-dois");
  const antes = await req("GET", `/api/agents/${ID}`);
  assert.equal(antes.corpo.data.naFilaTotal, 3);
  assert.equal(antes.corpo.data.naFila[0].em, 1);
  assert.equal(antes.corpo.data.filaTravada, null);
  // Reinício condicionado à trava: sem trava, nada para.
  const recusado = await req("POST", `/api/agents/${ID}/reiniciar?seFilaTravada=123`);
  assert.equal(recusado.status, 409);
  assert.equal(recusado.corpo.code, "FILA_NAO_TRAVADA");
  assert.equal(principal.temPtyVivo(), true);
  assert.equal((await req("DELETE", `/api/agents/${ID}/remove`)).status, 200);
  assert.equal((await req("POST", `/api/agents/${ID}/resume`)).status, 200);
  const meus = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").map((l) => l.texto as string).filter((t) => /^(nao-saiu|fila-um|fila-dois)/.test(t));
  await esperarAte(() => meus().length === 3, 40_000, "os três saírem");
  assert.deepEqual(meus().map((t) => t.split("\n")[0]), ["nao-saiu", "fila-um", "fila-dois"]);
});
