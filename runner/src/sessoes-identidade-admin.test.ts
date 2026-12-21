import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { esperarAte, lerLinhasJson, logarClaude, logarCodex, prepararAmbiente } from "./apoio-teste.js";

// Card do Admin: a identidade efetiva do card nos dois motores, com o card criado pelo GerenteDeSessoes (id card-..., nunca o do agente).
const amb = prepararAmbiente("identidade-admin", { id: "admin", slug: "admin", config: { identidadeArquivo: "regras.md", name: "admin" } });
fs.writeFileSync(path.join(amb.casa, "regras.md"), "Regras de seguranca do host: autorizacao antes de abrir log.");
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { lerDescritor } = await import("./config-runner.js");
const gerente = new GerenteDeSessoes(lerDescritor(), 4399);
test.after(() => gerente.pararTodas("fim dos testes"));

const ESPERADO = true;
const REGRAS = /Regras de seguranca do host: autorizacao antes de abrir log\./;

async function abrirCard(provedor: "claude" | "codex") {
  const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "" });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) throw new Error("card não criado");
  assert.match(r.sessao.descritor.id, /^card-/, "o id do card não é o do agente");
  await r.sessao.subir("nova");
  return r.sessao.descritor.id;
}

test("card Claude: traz as regras do agente pai na identidade efetiva", async () => {
  const id = await abrirCard("claude");
  const entradas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "interativo" && l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`)));
  await esperarAte(() => entradas().length > 0, 8_000, "o card Claude abrir");
  const argv: string[] = entradas()[0].argv;
  const i = argv.indexOf("--append-system-prompt-file");
  assert.equal(i >= 0, ESPERADO);
  if (ESPERADO) assert.match(fs.readFileSync(argv[i + 1], "utf8"), REGRAS);
});

test("card Codex: traz as regras do agente pai na identidade efetiva", async () => {
  const id = await abrirCard("codex");
  const entradas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "codex" && l.modo === "interativo" && l.argv.some((a: string) => a.includes(`"--agent","${id}"`)));
  await esperarAte(() => entradas().length > 0, 8_000, "o card Codex abrir");
  const di = entradas()[0].argv.find((a: string) => a.startsWith("developer_instructions=")) ?? "";
  assert.equal(REGRAS.test(di), ESPERADO);
});

test("card do Admin NÃO sobe se o arquivo de identidade está ausente, vazio ou ilegível, nos dois motores", async () => {
  const arquivo = path.join(amb.casa, "regras.md");
  const original = fs.readFileSync(arquivo, "utf8");
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length;
  const variantes: Array<[string, () => void]> = [
    ["ausente", () => fs.rmSync(arquivo, { force: true })],
    ["vazio", () => fs.writeFileSync(arquivo, "  \n")],
    ["ilegível", () => { fs.rmSync(arquivo, { force: true }); fs.mkdirSync(arquivo); }],
  ];
  for (const provedor of ["claude", "codex"] as const) {
    for (const [rotulo, preparar] of variantes) {
      preparar();
      const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "" });
      assert.equal(r.ok, true, JSON.stringify(r));
      if (!r.ok) throw new Error("card não criado");
      await r.sessao.subir("nova");
      assert.equal(r.sessao.estado.status, "errored", `${provedor} ${rotulo}`);
      assert.equal(r.sessao.estado.statusReason, "runner:identidade-admin", `${provedor} ${rotulo}`);
      assert.match(r.sessao.estado.error ?? "", /identidade do Admin/);
      assert.equal(r.sessao.temPtyVivo(), false, `${provedor} ${rotulo}: nenhum processo aberto`);
      fs.rmSync(arquivo, { recursive: true, force: true });
      assert.equal(gerente.removerExtra(r.sessao.descritor.id).ok, true, "libera a vaga (o teto de cards por API é 3)");
    }
  }
  assert.equal(lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length, antes, "nenhum CLI foi aberto");
  fs.writeFileSync(arquivo, original);
});

test("card do Admin NÃO sobe se a identidade não pode ser gravada, nos dois motores", async () => {
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length;
  for (const provedor of ["claude", "codex"] as const) {
    const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "" });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) throw new Error("card não criado");
    // A pasta de hooks vira um arquivo: a gravação da identidade montada falha (vale até para root).
    const pasta = path.join(r.sessao.pastaDeEstado, "runner-hooks");
    fs.rmSync(pasta, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(pasta), { recursive: true });
    fs.writeFileSync(pasta, "nao e pasta");
    await r.sessao.subir("nova");
    assert.equal(r.sessao.estado.status, "errored", provedor);
    assert.equal(r.sessao.estado.statusReason, "runner:identidade-admin", provedor);
    assert.match(r.sessao.estado.error ?? "", /não consegui gravar a identidade do Admin.*O que fazer/, provedor);
    assert.equal(r.sessao.temPtyVivo(), false, `${provedor}: nenhum processo aberto`);
    fs.rmSync(pasta, { force: true });
    assert.equal(gerente.removerExtra(r.sessao.descritor.id).ok, true);
  }
  assert.equal(lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length, antes, "nenhum CLI foi aberto");
});

test("card do Admin NÃO sobe se o arquivo obrigatório está vazio, mesmo com persona própria com conteúdo, nos dois motores", async () => {
  const arquivo = path.join(amb.casa, "regras.md");
  const persona = path.join(amb.casa, "persona-card.md");
  const original = fs.readFileSync(arquivo, "utf8");
  fs.writeFileSync(persona, "Persona do card com conteudo valido.");
  fs.writeFileSync(arquivo, "  \n");
  const antes = lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length;
  for (const provedor of ["claude", "codex"] as const) {
    const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "", identidade: "persona-card.md" });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) throw new Error("card não criado");
    await r.sessao.subir("nova");
    assert.equal(r.sessao.estado.status, "errored", provedor);
    assert.equal(r.sessao.estado.statusReason, "runner:identidade-admin", provedor);
    assert.match(r.sessao.estado.error ?? "", /identidade do Admin está vazio/, provedor);
    assert.equal(r.sessao.temPtyVivo(), false, `${provedor}: nenhum processo aberto`);
    assert.equal(gerente.removerExtra(r.sessao.descritor.id).ok, true);
  }
  assert.equal(lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "interativo").length, antes, "nenhum CLI foi aberto");
  fs.writeFileSync(arquivo, original);
  fs.rmSync(persona, { force: true });
});
