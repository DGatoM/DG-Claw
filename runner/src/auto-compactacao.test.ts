import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ctxDeTeste, lerTexto, pastaTemporaria, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("auto-compactacao");
const { argsDoCodex, janelaDoClaude, lerAutoCompactacao, TETO_AUTO_COMPACTACAO } = await import("./provedores/auto-compactacao.js");
const { motorClaude } = await import("./provedores/claude.js");
const { motorCodex, donoDefiniuLimite } = await import("./provedores/codex.js");

const JANELA = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

test("o teto padrão é 150 mil e vira 183000 no Claude e -c model_auto_compact_token_limit no Codex", () => {
  assert.equal(TETO_AUTO_COMPACTACAO, 150_000);
  assert.equal(janelaDoClaude(150_000), "183000");
  assert.deepEqual(argsDoCodex(150_000), ["-c", "model_auto_compact_token_limit=150000"]);
});

test("leitura da variável: padrão, valor válido, limites, inválido (com aviso) e desligada", () => {
  assert.deepEqual(lerAutoCompactacao({}, "t"), { ligada: true, teto: 150_000 });
  assert.deepEqual(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "200000" }, "t"), { ligada: true, teto: 200_000 });
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "50000" }, "t").teto, 50_000);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "1000000" }, "t").teto, 1_000_000);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "0" }, "t").ligada, false);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "OFF" }, "t").ligada, false);
  for (const ruim of ["49999", "1000001", "abc", "1e5", "150000.5", "-5"]) {
    assert.deepEqual(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: ruim }, "area-ruim"), { ligada: true, teto: 150_000 }, ruim);
  }
  assert.match(lerTexto(amb.logDoRunner), /DGCLAW_AUTO_COMPACTACAO_TOKENS tem um valor que não é um inteiro entre 50000 e 1000000/);
});

function ctxClaude(env: Record<string, string> = {}, cwd = amb.casa) {
  return ctxDeTeste({ cwd, env: { CLAUDE_CONFIG_DIR: pastaTemporaria("claude-ac"), HOME: amb.raiz, ...env } });
}

test("Claude: a janela entra no ambiente; a do dono, o valor do dono e o 'off' vencem", async () => {
  const padrao = ctxClaude();
  await motorClaude.preparar(padrao);
  assert.equal(padrao.env[JANELA], "183000");

  const custom = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "200000" });
  await motorClaude.preparar(custom);
  assert.equal(custom.env[JANELA], "233000");

  const dono = ctxClaude({ [JANELA]: "400000" });
  await motorClaude.preparar(dono);
  assert.equal(dono.env[JANELA], "400000");

  const off = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "off" });
  await motorClaude.preparar(off);
  assert.equal(off.env[JANELA], undefined);

  const inval = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "lixo" });
  await motorClaude.preparar(inval);
  assert.equal(inval.env[JANELA], "183000");
});

test("Claude: DISABLE_AUTO_COMPACT do dono desliga o ajuste e fica registrado no log", async () => {
  for (const v of ["DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"]) {
    const ctx = ctxClaude({ [v]: "1" });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, v);
    assert.match(lerTexto(amb.logDoRunner), new RegExp(`compactação automática desligada pelo dono \\(${v}\\)`));
  }
});

test("Claude: DISABLE_* com 0, false, no, off ou vazio não contam como desligado; 1, true, yes e on contam", async () => {
  for (const v of ["0", "false", "No", "OFF", ""]) {
    const ctx = ctxClaude({ DISABLE_AUTO_COMPACT: v, DISABLE_COMPACT: v });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], "183000", `valor "${v}"`);
  }
  for (const v of ["1", "true", "Yes", "on"]) {
    const ctx = ctxClaude({ DISABLE_COMPACT: v });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, `valor "${v}"`);
  }
});

function escrever(arquivo: string, conteudo: string) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, conteudo);
}

test("Claude: autoCompactWindow ou autoCompactEnabled=false do dono, em qualquer arquivo, impedem a variável", async () => {
  const casos: Array<[string, (dir: string, cwd: string) => string, string]> = [
    ["settings do usuário", (dir) => path.join(dir, "settings.json"), '{"autoCompactWindow": 300000}'],
    ["settings do projeto", (_d, cwd) => path.join(cwd, ".claude", "settings.json"), '{"autoCompactWindow": "400000"}'],
    ["settings local por modelo", (_d, cwd) => path.join(cwd, ".claude", "settings.local.json"), '{"autoCompactWindow": {"opus": 300000}}'],
    ["autoCompactEnabled false", (dir) => path.join(dir, "settings.json"), '{"autoCompactEnabled": false}'],
    [".claude.json", (dir) => path.join(dir, ".claude.json"), '{"autoCompactEnabled": false}'],
  ];
  for (const [nome, onde, texto] of casos) {
    const cwd = pastaTemporaria("cwd-ac");
    const ctx = ctxClaude({}, cwd);
    escrever(onde(ctx.env.CLAUDE_CONFIG_DIR, cwd), texto);
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, nome);
  }
  assert.match(lerTexto(amb.logDoRunner), /escolha do dono mantida \(autoCompactWindow definido em /);
  assert.match(lerTexto(amb.logDoRunner), /escolha do dono mantida \(autoCompactEnabled=false em /);
});

test("Claude: autoCompactWindow 'auto' ou autoCompactEnabled true não impedem; arquivo ausente é silêncio; JSON ruim avisa sem conteúdo", async () => {
  const cwd = pastaTemporaria("cwd-ac2");
  const a = ctxClaude({}, cwd);
  escrever(path.join(a.env.CLAUDE_CONFIG_DIR, "settings.json"), '{"autoCompactWindow": "auto", "autoCompactEnabled": true}');
  await motorClaude.preparar(a);
  assert.equal(a.env[JANELA], "183000");

  const segredo = "SEGREDO-NO-ARQUIVO-123";
  const b = ctxClaude({}, cwd);
  escrever(path.join(cwd, ".claude", "settings.json"), `{"token": "${segredo}", `);
  await motorClaude.preparar(b);
  assert.equal(b.env[JANELA], "183000");
  const log = lerTexto(amb.logDoRunner);
  assert.match(log, /settings\.json não é um objeto JSON válido/);
  assert.equal(log.includes(segredo), false);

  const c = ctxClaude({}, cwd);
  escrever(path.join(c.env.CLAUDE_CONFIG_DIR, "settings.json"), "[1]");
  fs.rmSync(path.join(cwd, ".claude"), { recursive: true });
  await motorClaude.preparar(c);
  assert.equal(c.env[JANELA], "183000");
});

function ctxCodex(env: Record<string, string> = {}, home = pastaTemporaria("codex-ac")) {
  return ctxDeTeste({
    escolha: { provedor: "codex", auth: "assinatura", modelo: "" },
    cwd: amb.casa,
    pastaDeHooks: pastaTemporaria("hooks-ac"),
    env: { CODEX_HOME: home, HOME: amb.raiz, ...env },
    config: { name: "x", cwd: amb.casa, initialPrompt: "", provider: "codex-cli", permissionMode: "bypassPermissions" },
  } as never);
}
const limites = (args: string[]) => args.filter((a) => a.startsWith("model_auto_compact_token_limit="));

test("Codex: sessão nova e retomada levam -c model_auto_compact_token_limit=150000", async () => {
  const ctx = ctxCodex();
  await motorCodex.preparar(ctx);
  for (const args of [motorCodex.argsNova(ctx), motorCodex.argsRetomar(ctx, "01a1305e-424b-7700-98b7-332e82b8d09b")]) {
    const i = args.indexOf("model_auto_compact_token_limit=150000");
    assert.ok(i > 0 && args[i - 1] === "-c");
  }
});

test("Codex: valor da variável, 'off' e inválido", async () => {
  const c1 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "120000" });
  await motorCodex.preparar(c1);
  assert.deepEqual(limites(motorCodex.argsNova(c1)), ["model_auto_compact_token_limit=120000"]);

  const c2 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "off" });
  await motorCodex.preparar(c2);
  assert.deepEqual(limites(motorCodex.argsNova(c2)), []);

  const c3 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "xyz" });
  await motorCodex.preparar(c3);
  assert.deepEqual(limites(motorCodex.argsNova(c3)), ["model_auto_compact_token_limit=150000"]);
});

test("Codex: limite do dono na raiz do config.toml vence; o de dentro de uma [tabela] não conta", async () => {
  const home = pastaTemporaria("codex-dono");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"\nmodel_auto_compact_token_limit = 300000\n\n[projects."/a"]\ntrust_level = "trusted"\n');
  const dono = ctxCodex({}, home);
  await motorCodex.preparar(dono);
  assert.deepEqual(limites(motorCodex.argsNova(dono)), []);
  assert.deepEqual(limites(motorCodex.argsRetomar(dono, "01a1305e-424b-7700-98b7-332e82b8d09b")), []);
  assert.match(fs.readFileSync(path.join(home, "config.toml"), "utf8"), /model_auto_compact_token_limit = 300000/, "o config do dono não é reescrito");

  const home2 = pastaTemporaria("codex-tabela");
  fs.writeFileSync(path.join(home2, "config.toml"), 'model = "x"\n[profiles.p]\nmodel_auto_compact_token_limit = 1\n');
  const dentro = ctxCodex({}, home2);
  await motorCodex.preparar(dentro);
  assert.deepEqual(limites(motorCodex.argsNova(dentro)), ["model_auto_compact_token_limit=150000"]);
});

test("Codex: a chave do dono entre aspas conta; config.toml ilegível (não ENOENT) vai para o log e não sobrepõe", async () => {
  const home = pastaTemporaria("codex-aspas");
  fs.writeFileSync(path.join(home, "config.toml"), '"model_auto_compact_token_limit" = 300000\n');
  const aspas = ctxCodex({}, home);
  await motorCodex.preparar(aspas);
  assert.deepEqual(limites(motorCodex.argsNova(aspas)), []);

  const home2 = pastaTemporaria("codex-ilegivel");
  // um diretório no lugar do arquivo: a leitura falha com EISDIR, que não é "não existe"
  fs.mkdirSync(path.join(home2, "config.toml"));
  assert.equal(donoDefiniuLimite(home2, "teste"), true, "o que não deu para ler conta como 'o dono pode ter definido'");
  assert.equal(donoDefiniuLimite(pastaTemporaria("codex-sem-config"), "teste"), false, "sem config.toml o runner ajusta");
  assert.match(lerTexto(amb.logDoRunner), /não consegui ler .*config\.toml \(EISDIR\)/);
});
