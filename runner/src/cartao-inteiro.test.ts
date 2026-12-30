// O cartão de permissão diz tudo o que vai acontecer? `inteiro` é o que deixa alguém além do dono decidir o pedido de um card.
import test from "node:test";
import assert from "node:assert/strict";
import { textoDoCartao } from "./sessao/cartao.js";
import { chaveFalsa, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("cartao-inteiro");
const { GerenteDeSessoes } = await import("./sessoes.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");

const PASTA = "/home/agente";
const cartao = (ferramenta: string, entrada: Record<string, unknown>) => textoDoCartao(ferramenta, entrada, PASTA, []);

test("Read: o cartão mostra o caminho e a faixa pedida", () => {
  const c = cartao("Read", { limit: 20, file_path: "/home/agente/notas.md", offset: 3, pages: "1-2" });
  assert.equal(c.comando, "Read\n/home/agente/notas.md\nlimit: 20\noffset: 3\npages: 1-2");
  assert.equal(c.completo, true);
  assert.equal(c.inteiro, true);
});

test("Read: campo desconhecido ou de tipo estranho não mostra o valor e deixa o cartão incompleto", () => {
  for (const extra of [{ outro: "MARCA" }, { offset: "MARCA" }]) {
    const c = cartao("Read", { file_path: "/x", ...extra });
    assert.equal(c.comando.includes("MARCA"), false);
    assert.match(c.comando, /\(valor não mostrado\)/);
    assert.equal(c.completo, false);
    assert.equal(c.inteiro, false);
  }
  assert.equal(cartao("Read", {}).inteiro, false);
});

test("máscara que altera o comando, o título, o caminho ou a pasta: não é inteiro", () => {
  const chave = chaveFalsa();
  assert.equal(cartao("Bash", { command: `echo ${chave}` }).inteiro, false);
  assert.equal(cartao("Bash", { command: "ls", description: `usa ${chave}` }).inteiro, false);
  assert.equal(cartao("Read", { file_path: `/tmp/${chave}` }).inteiro, false);
  assert.equal(cartao("Read", { file_path: `/tmp/${chave}` }).completo, false, "sem id: só o dono decide, também na principal");
  assert.equal(textoDoCartao("Bash", { command: "ls" }, `/tmp/${chave}`, []).inteiro, false);
  assert.equal(textoDoCartao("Bash", { command: "echo valor-do-cofre" }, PASTA, ["valor-do-cofre"]).inteiro, false);
});

test("Bash com os campos conhecidos é inteiro; campo desconhecido não", () => {
  assert.equal(cartao("Bash", { command: "a\n\tb c", description: "d", timeout: 1, run_in_background: true, dangerouslyDisableSandbox: true }).inteiro, true);
  assert.equal(cartao("Bash", { command: "ls", outro: 1 }).inteiro, false);
});

test("Bash em segundo plano ou com prazo: o cartão diz, na frente do comando", () => {
  const c = cartao("Bash", { command: "ls", run_in_background: true, timeout: 600_000, dangerouslyDisableSandbox: true });
  assert.match(c.comando, /^\(executar fora do sandbox\)\n\(em segundo plano\)\n\(prazo de 600 s\)\nls$/);
  assert.equal(c.inteiro, true);
  assert.equal(cartao("Bash", { command: "ls", run_in_background: false }).comando, "ls");
});

test("pedidoSha256: validado, guardado nos reinícios e ausente quando não vem", () => {
  const descritor = { id: "agente-marca", slug: "agente-marca", config: { name: "agente-marca", cwd: amb.casa, envExtra: { DGCHAT_OUTBOUND: `${amb.raiz}/saida-marca.jsonl` } } } as never;
  const pasta = `${amb.raiz}/estado-marca`;
  const g = new GerenteDeSessoes(descritor, 4399, pasta);
  for (const ruim of ["abc", "A".repeat(64), 5]) {
    const r = g.criarExtra({ tipo: "card", provedor: "claude", titulo: "x", pedidoSha256: ruim });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.status, 400);
  }
  for (const ruim of ["curto", "com espaco e mais", 5]) {
    const r = g.criarExtra({ tipo: "card", provedor: "claude", titulo: "x", abertoPor: ruim });
    assert.equal(!r.ok && r.status, 400, JSON.stringify(ruim));
  }
  const marca = "0f".repeat(32);
  const com = g.criarExtra({ tipo: "card", provedor: "claude", titulo: "com", pedidoSha256: marca, abertoPor: "sessao-principal-1" });
  const sem = g.criarExtra({ tipo: "card", provedor: "claude", titulo: "sem" });
  assert.ok(com.ok && sem.ok, JSON.stringify([com, sem]));
  const outro = new GerenteDeSessoes(descritor, 4399, pasta);
  assert.equal(outro.porId(com.sessao.id)!.pedidoSha256, marca);
  assert.equal(outro.porId(sem.sessao.id)!.pedidoSha256, null);
  assert.equal(outro.porId(com.sessao.id)!.abertoPor, "sessao-principal-1");
  assert.equal(outro.porId(sem.sessao.id)!.abertoPor, null);
  g.pararTodas("fim");
  outro.pararTodas("fim");
});

test("Read: quebra ou tabulação no caminho ou nas páginas não é inteiro", () => {
  for (const ruim of ["\n", "\r", "\t"]) {
    assert.equal(cartao("Read", { file_path: `/tmp/a${ruim}limit: 1` }).inteiro, false, JSON.stringify(ruim));
    assert.equal(cartao("Read", { file_path: "/tmp/a", pages: `1${ruim}2` }).inteiro, false, JSON.stringify(ruim));
  }
});

test("pasta que a tela não mostra sem dúvida: não é inteiro", () => {
  for (const pasta of ["", "relativa/x", "/a\nb", "/a\tb", "/a\rb", "/a  b", " /a", "/a "]) {
    assert.equal(textoDoCartao("Bash", { command: "ls" }, pasta, []).inteiro, false, JSON.stringify(pasta));
    assert.equal(textoDoCartao("Read", { file_path: "/x" }, pasta, []).inteiro, false, JSON.stringify(pasta));
  }
  assert.equal(textoDoCartao("Bash", { command: "ls" }, "/home/agente/meu projeto", []).inteiro, true);
});

test("Write, Edit e ferramenta de fora nunca são inteiros", () => {
  assert.equal(cartao("Write", { file_path: "/x", content: "y" }).inteiro, false);
  assert.equal(cartao("Edit", { file_path: "/x", old_string: "a", new_string: "b" }).inteiro, false);
  assert.equal(cartao("mcp__loja__comprar", {}).inteiro, false);
});

test("caractere de controle, invisível ou bidirecional no comando ou no caminho: não é inteiro", () => {
  for (const ruim of ["\r", "\u001b[2K", "\u0007", "\u200b", "\u202e", "\u2066", "\u00a0", "\u2028", "\u3164", "\u2800", "\ufe0f"]) {
    assert.equal(cartao("Bash", { command: `ls ${ruim}x` }).inteiro, false, JSON.stringify(ruim));
    assert.equal(cartao("Read", { file_path: `/tmp/a${ruim}b` }).inteiro, false, JSON.stringify(ruim));
  }
});

test("cartão cortado não é inteiro", () => {
  assert.equal(cartao("Bash", { command: "x".repeat(9_000) }).inteiro, false);
  assert.equal(cartao("Read", { file_path: "/" + "x".repeat(9_000) }).inteiro, false);
});

test("sessão criada por API guarda a data de criação nos reinícios; a do descritor não tem", () => {
  gravarProvedorJson(`${amb.estado}/provedor.json`, { provedor: "claude", auth: "assinatura", modelo: "" } as never);
  const descritor = { id: "agente-teste", slug: "agente-teste", config: { name: "agente-teste", cwd: amb.casa, envExtra: { DGCHAT_OUTBOUND: `${amb.raiz}/saida.jsonl` } }, sessoes: [{ id: "fixa", tipo: "bastidores", chat: "c_fixa", criadoEm: 5 }] } as never;
  const antes = Date.now();
  const g = new GerenteDeSessoes(descritor, 4399, amb.estado);
  const r = g.criarExtra({ tipo: "card", provedor: "claude", titulo: "Revisão" });
  assert.ok(r.ok, JSON.stringify(r));
  const criado = r.sessao.criadoEm!;
  assert.ok(criado >= antes && criado <= Date.now());
  const outro = new GerenteDeSessoes(descritor, 4399, amb.estado);
  assert.equal(outro.porId(r.sessao.id)!.criadoEm, criado);
  assert.equal(outro.porId("fixa")!.criadoEm, null);
  g.pararTodas("fim");
  outro.pararTodas("fim");
});
