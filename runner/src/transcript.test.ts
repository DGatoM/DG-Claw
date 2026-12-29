import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pastaTemporaria, prepararAmbiente } from "./apoio-teste.js";

prepararAmbiente("transcript");
const { loginExpiradoNoFimDoTranscript, erroDeSistemaNoFimDoTranscript, categoriaDoErroDeSistema, respostaNoFimDoTranscript } = await import("./transcript.js");

const config = pastaTemporaria("transcript-config");
const ID = "11111111-2222-3333-4444-555555555555";
const arquivo = path.join(config, "projects", "proj", `${ID}.jsonl`);
fs.mkdirSync(path.dirname(arquivo), { recursive: true });
const ts = (ms: number) => new Date(ms).toISOString();
const T0 = Date.parse("2026-10-19T12:00:00Z");

function gravar(linhas: Array<Record<string, unknown>>): void {
  fs.writeFileSync(arquivo, linhas.map((l) => JSON.stringify(l)).join("\n") + "\n");
}
const normal = (ms: number) => ({ type: "assistant", timestamp: ts(ms), message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "feito" }] } });
const pedido = (ms: number) => ({ type: "user", timestamp: ts(ms), message: { role: "user", content: "oi" } });
const sintetica = (ms: number) => ({
  type: "assistant",
  timestamp: ts(ms),
  isApiErrorMessage: true,
  error: "authentication_failed",
  message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Login expired · Please run /login" }] },
});

test("o erro sintético depois do último turno normal conta como login expirado, com a hora dele", () => {
  gravar([pedido(T0), normal(T0 + 1000), pedido(T0 + 2000), sintetica(T0 + 3000), { type: "ai-title", timestamp: ts(T0 + 3500) }]);
  const r = loginExpiradoNoFimDoTranscript(ID, 0, config);
  assert.equal(r.expirado, true);
  assert.equal(r.quando, T0 + 3000);
});

test("se o agente falou depois do erro, o login já voltou: não conta", () => {
  gravar([pedido(T0), sintetica(T0 + 1000), pedido(T0 + 2000), normal(T0 + 3000)]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false);
});

test("o erro é mais velho que a credencial atual: não conta (login refeito depois dele)", () => {
  gravar([pedido(T0), sintetica(T0 + 1000)]);
  const r = loginExpiradoNoFimDoTranscript(ID, T0 + 5000, config);
  assert.equal(r.expirado, false);
  assert.match(r.motivo, /anterior à credencial/);
});

test("mensagem sintética que não é de login (outro erro de API) não conta", () => {
  gravar([pedido(T0), { ...sintetica(T0 + 1000), error: "rate_limit", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Rate limit reached" }] } }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false);
});

test("sem arquivo ou com linha truncada no fim: não afirma nada, e diz por quê", () => {
  assert.equal(loginExpiradoNoFimDoTranscript("nao-existe", 0, config).expirado, false);
  fs.writeFileSync(arquivo, JSON.stringify(pedido(T0)) + "\n" + JSON.stringify(sintetica(T0 + 1000)) + "\n{\"type\":\"assis");
  const r = loginExpiradoNoFimDoTranscript(ID, 0, config);
  assert.equal(r.expirado, false, "linha final incompleta é sem prova: a próxima leitura decide");
  assert.match(r.motivo, /incompleta/);
});

test("login expirado segue as regras do leitor novo: subagente ignorado, outro registro depois do erro é sem prova", () => {
  gravar([pedido(T0), sintetica(T0 + 1000), { ...normal(T0 + 2000), isSidechain: true }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, true, "resposta de subagente não encerra o erro");
  gravar([pedido(T0), normal(T0 + 500), { ...sintetica(T0 + 1000), isSidechain: true }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false, "erro de subagente não é o desfecho");
  gravar([pedido(T0), sintetica(T0 + 1000), { type: "system", subtype: "compact_boundary", timestamp: ts(T0 + 2000) }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false);
  gravar([pedido(T0), sintetica(T0 + 1000), { type: "queue-operation", operation: "dequeue", timestamp: ts(T0 + 2000) }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false, "a fila puxou a próxima mensagem");
});

test("a contabilidade que o Claude Code grava depois do erro (cauda real) não esconde o erro", () => {
  const t = (ms: number) => ts(T0 + ms);
  gravar([
    pedido(T0),
    sintetica(T0 + 1000),
    { type: "queue-operation", operation: "enqueue", timestamp: t(1100), content: "mensagem nova" },
    { type: "system", subtype: "informational", timestamp: t(1200), content: "Automatic continue stopped" },
    { type: "cost-state", timestamp: t(1300) },
    { type: "file-history-snapshot", messageId: "x" },
    { type: "last-prompt", lastPrompt: "oi" },
    { type: "session-owner", timestamp: t(1400) },
    { type: "attachment", timestamp: t(1500) },
  ]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, true);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).categoria, "login");
});

test("server_error que fala em 'Failed to authenticate' não é login expirado", () => {
  gravar([pedido(T0), { ...sintetica(T0 + 1000), error: "server_error", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: 500 Failed to authenticate with the upstream service" }] } }]);
  assert.equal(loginExpiradoNoFimDoTranscript(ID, 0, config).expirado, false);
});

test("acharArquivoDaSessao: erro numa pasta de projeto não interrompe a busca; só é inconclusivo se não achar em nenhuma", async () => {
  const { inspecionarArquivoDaSessao } = await import("./transcript.js");
  const cfg = pastaTemporaria("transcript-eloop");
  const raiz = path.join(cfg, "projects");
  fs.mkdirSync(raiz, { recursive: true });
  const id = "99999999-aaaa-bbbb-cccc-dddddddddddd";
  // "a" é um link para si mesmo: olhar a/<id>.jsonl dá ELOOP (um erro que não é "não existe").
  fs.symlinkSync("a", path.join(raiz, "a"));
  assert.equal(inspecionarArquivoDaSessao(id, cfg).estado, "inconclusivo", "sem o arquivo em nenhuma pasta: não deu para olhar tudo");
  fs.mkdirSync(path.join(raiz, "z"));
  fs.writeFileSync(path.join(raiz, "z", `${id}.jsonl`), "{}\n");
  const r = inspecionarArquivoDaSessao(id, cfg);
  assert.equal(r.estado, "achou", "o erro da pasta 'a' não impediu de achar na pasta 'z' (que vem depois)");
  fs.rmSync(path.join(raiz, "z", `${id}.jsonl`));
  const vazio = inspecionarArquivoDaSessao(id, cfg);
  assert.equal(vazio.estado, "inconclusivo");
  assert.match((vazio as { motivo: string }).motivo, /ELOOP|too many/i);
});

const sistema = (ms: number, error: string, texto: string, extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  timestamp: ts(ms),
  isApiErrorMessage: true,
  error,
  message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: texto }] },
  ...extra,
});
const LIMITE = "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits";
const ASSINATURA = "Your organization's payment is past due · Pay or renew at https://claude.ai/settings/billing";

test("categoriaDoErroDeSistema: os casos reais, com as mesmas categorias do saude_sessao.py", () => {
  const casos: Array<[string | null, string, string]> = [
    ["authentication_failed", "Login expired · Please run /login", "login"],
    ["rate_limit", LIMITE, "limite"],
    ["rate_limit", "You've hit your 5-hour limit", "limite"],
    [null, "You've hit your session limit", "limite"],
    ["server_error", "API Error: 529 Overloaded. This is a server-side issue, usually temporary", "sobrecarga"],
    ["server_error", "API Error: 500 Internal server error", "sobrecarga"],
    ["server_error", "The response stopped arriving before it finished.", "sobrecarga"],
    ["oauth_org_not_allowed", ASSINATURA, "assinatura"],
    ["server_error", "API Error: 500 authentication backend unavailable", "sobrecarga"],
    ["rate_limit", "Pay or renew; you've hit your limit", "limite"],
    ["oauth_org_not_allowed", "Login expired", "assinatura"],
    ["codigo_novo", "Your organization's payment is past due", "assinatura"],
    [null, "see settings/billing", "limite"],
    [null, ASSINATURA, "assinatura"],
    [null, "prompt is too long: 250000 tokens > 200000 maximum", "erro_api"],
    [null, "algo que ninguém classificou", "erro_api"],
  ];
  for (const [error, texto, categoria] of casos) assert.equal(categoriaDoErroDeSistema(error, texto), categoria, texto);
});

test("erroDeSistemaNoFimDoTranscript: o limite semanal no fim conta, com categoria, texto e hora", () => {
  gravar([pedido(T0), normal(T0 + 1000), pedido(T0 + 2000), sistema(T0 + 3000, "rate_limit", LIMITE)]);
  const r = erroDeSistemaNoFimDoTranscript(ID, T0, config);
  assert.equal(r.erro, true);
  assert.equal(r.categoria, "limite");
  assert.equal(r.texto, LIMITE);
  assert.equal(r.quando, T0 + 3000);
});

test("erroDeSistemaNoFimDoTranscript: assinatura pendente vira assinatura, não login", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "oauth_org_not_allowed", ASSINATURA)]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).categoria, "assinatura");
});

test("erroDeSistemaNoFimDoTranscript: 'No response requested.' (sintética sem isApiErrorMessage) não conta", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "", "No response requested.", { isApiErrorMessage: false })]);
  const r = erroDeSistemaNoFimDoTranscript(ID, 0, config);
  assert.equal(r.erro, false);
  assert.equal(r.categoria, null);
});

test("erroDeSistemaNoFimDoTranscript: linha mais velha que o começo do turno não conta", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE)]);
  const r = erroDeSistemaNoFimDoTranscript(ID, T0 + 5000, config);
  assert.equal(r.erro, false);
  assert.match(r.motivo, /anterior ao começo do turno/);
});

test("erroDeSistemaNoFimDoTranscript: se o agente falou depois do erro, o incidente acabou", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), pedido(T0 + 2000), normal(T0 + 3000)]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).erro, false);
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), pedido(T0 + 2000)]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).erro, false, "mensagem nova do usuário: o turno segue");
});

test("erroDeSistemaNoFimDoTranscript: sem arquivo não afirma nada", () => {
  const r = erroDeSistemaNoFimDoTranscript("nao-existe", 0, config);
  assert.equal(r.erro, false);
  assert.equal(r.categoria, null);
});

test("erroDeSistemaNoFimDoTranscript: linha de subagente (isSidechain) depois do erro é ignorada", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), { ...normal(T0 + 2000), isSidechain: true }]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).categoria, "limite");
  gravar([pedido(T0), normal(T0 + 500), { ...sistema(T0 + 1000, "rate_limit", LIMITE), isSidechain: true }]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).erro, false, "erro de subagente não é o desfecho do turno");
});

test("erroDeSistemaNoFimDoTranscript: contabilidade depois do erro é pulada; compact e fila puxando a próxima mensagem não", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), { type: "ai-title", timestamp: ts(T0 + 1500) }, { type: "last-prompt" }]);
  assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).erro, true);
  for (const outro of [
    { type: "system", subtype: "compact_boundary", timestamp: ts(T0 + 2000) },
    { type: "queue-operation", operation: "dequeue", timestamp: ts(T0 + 2000) },
  ]) {
    gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), outro]);
    const r = erroDeSistemaNoFimDoTranscript(ID, 0, config);
    assert.equal(r.erro, false, JSON.stringify(outro));
    assert.match(r.motivo, /sem prova/);
  }
});

test("erroDeSistemaNoFimDoTranscript: depois do erro, user (com ou sem isMeta), assistant e 'No response requested.' são sem prova", () => {
  for (const outro of [
    pedido(T0 + 2000),
    { ...pedido(T0 + 2000), isMeta: true },
    normal(T0 + 2000),
    sistema(T0 + 2000, "", "No response requested.", { isApiErrorMessage: false }),
  ]) {
    gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), outro]);
    assert.equal(erroDeSistemaNoFimDoTranscript(ID, 0, config).erro, false, JSON.stringify(outro));
  }
});

test("erroDeSistemaNoFimDoTranscript: última linha incompleta (JSON cortado) é sem prova", () => {
  fs.writeFileSync(arquivo, [pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE)].map((l) => JSON.stringify(l)).join("\n") + '\n{"type":"assistant","timest');
  const r = erroDeSistemaNoFimDoTranscript(ID, 0, config);
  assert.equal(r.erro, false);
  assert.match(r.motivo, /incompleta/);
});

test("erroDeSistemaNoFimDoTranscript: devolve o código estruturado", () => {
  gravar([pedido(T0), sistema(T0 + 1000, "server_error", "API Error: 529 Overloaded")]);
  const r = erroDeSistemaNoFimDoTranscript(ID, 0, config);
  assert.equal(r.codigo, "server_error");
  assert.equal(r.categoria, "sobrecarga");
});

test("erroDeSistemaNoFimDoTranscript: um attachment grande gravado depois do erro não esconde a linha", () => {
  const grande = { type: "attachment", timestamp: ts(T0 + 1500), attachment: { type: "file", content: "x".repeat(18000) } };
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE), grande]);
  const r = erroDeSistemaNoFimDoTranscript(ID, 0, config);
  assert.equal(r.erro, true);
  assert.equal(r.categoria, "limite");
});

test("respostaNoFimDoTranscript: 'No response requested.' não apaga a entrega por ferramenta do mesmo turno, e sozinha não prova", () => {
  const de = () => respostaNoFimDoTranscript(ID, T0, config).estado;
  const chamada = { type: "assistant", timestamp: ts(T0 + 1000), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "mcp__dgchat__reply", input: {} }] } };
  const resultado = { type: "user", timestamp: ts(T0 + 1100), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } };
  const vazia = sistema(T0 + 2000, "", "No response requested.", { isApiErrorMessage: false });
  gravar([pedido(T0 - 1), chamada, resultado, vazia]);
  assert.equal(de(), "respondeu");
  gravar([pedido(T0 - 1), vazia]);
  assert.equal(de(), "erro");
  gravar([pedido(T0 - 1), chamada, resultado, sistema(T0 + 1500, "rate_limit", LIMITE), vazia]);
  assert.equal(de(), "erro", "o erro de verdade depois da entrega continua valendo");
});

test("respostaNoFimDoTranscript: só a resposta do agente neste turno conta; erro é erro e o resto é inconclusivo", () => {
  const de = () => respostaNoFimDoTranscript(ID, T0, config).estado;
  assert.equal(respostaNoFimDoTranscript("nao-existe", 0, config).estado, "inconclusivo");
  fs.rmSync(arquivo, { force: true });
  fs.mkdirSync(arquivo);
  assert.equal(de(), "inconclusivo", "uma pasta no lugar do arquivo não é lida");
  fs.rmdirSync(arquivo);
  fs.writeFileSync(arquivo, "");
  assert.equal(de(), "inconclusivo", "vazio");
  gravar([pedido(T0)]);
  assert.equal(de(), "inconclusivo", "só o pedido (ou a saída de uma ferramenta)");
  gravar([normal(T0 - 1000)]);
  assert.equal(de(), "inconclusivo", "resposta de um turno anterior");
  fs.writeFileSync(arquivo, JSON.stringify(normal(T0 + 1000)) + '\n{"type":"assistant","timest');
  assert.equal(de(), "inconclusivo", "última linha pela metade");
  gravar([pedido(T0), normal(T0 + 1000), { type: "system", subtype: "stop_hook_summary" }, { ...pedido(T0 + 2000), isSidechain: true }]);
  assert.equal(de(), "respondeu");
  gravar([pedido(T0), { ...normal(T0 + 1000), message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }] } }]);
  assert.equal(de(), "inconclusivo", "só raciocínio");
  gravar([pedido(T0), sistema(T0 + 1000, "rate_limit", LIMITE)]);
  assert.equal(de(), "erro");
});
