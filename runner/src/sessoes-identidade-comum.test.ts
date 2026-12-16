import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { esperarAte, lerLinhasJson, logarClaude, logarCodex, prepararAmbiente } from "./apoio-teste.js";

// Card de agente de trabalho: a identidade efetiva do card nos dois motores, com o card criado pelo GerenteDeSessoes (id card-..., nunca o do agente).
const amb = prepararAmbiente("identidade-comum", { id: "agente-comum", slug: "agente-comum", config: { identidadeArquivo: "regras.md", name: "agente-comum" } });
fs.writeFileSync(path.join(amb.casa, "regras.md"), "Regras de seguranca do host: autorizacao antes de abrir log.");
logarClaude(amb);
logarCodex(amb);

const { GerenteDeSessoes } = await import("./sessoes.js");
const { lerDescritor } = await import("./config-runner.js");
const gerente = new GerenteDeSessoes(lerDescritor(), 4399);
test.after(() => gerente.pararTodas("fim dos testes"));

const ESPERADO = false;
const REGRAS = /Regras de seguranca do host: autorizacao antes de abrir log\./;

async function abrirCard(provedor: "claude" | "codex") {
  const r = gerente.criarExtra({ provedor, auth: "assinatura", modelo: "" });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) throw new Error("card não criado");
  assert.match(r.sessao.descritor.id, /^card-/, "o id do card não é o do agente");
  await r.sessao.subir("nova");
  return r.sessao.descritor.id;
}

test("card Claude: NÃO traz as regras do agente pai na identidade efetiva", async () => {
  const id = await abrirCard("claude");
  const entradas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "claude" && l.modo === "interativo" && l.argv.some((a: string) => a.endsWith(`/${id}.settings.json`)));
  await esperarAte(() => entradas().length > 0, 8_000, "o card Claude abrir");
  const argv: string[] = entradas()[0].argv;
  const i = argv.indexOf("--append-system-prompt-file");
  assert.equal(i >= 0, ESPERADO);
  if (ESPERADO) assert.match(fs.readFileSync(argv[i + 1], "utf8"), REGRAS);
});

test("card Codex: NÃO traz as regras do agente pai na identidade efetiva", async () => {
  const id = await abrirCard("codex");
  const entradas = () => lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "codex" && l.modo === "interativo" && l.argv.some((a: string) => a.includes(`"--agent","${id}"`)));
  await esperarAte(() => entradas().length > 0, 8_000, "o card Codex abrir");
  const di = entradas()[0].argv.find((a: string) => a.startsWith("developer_instructions=")) ?? "";
  assert.equal(REGRAS.test(di), ESPERADO);
});
