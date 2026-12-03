import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ctxDeTeste, lerTexto, pastaTemporaria, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("auto-compactacao");
const { argsDoCodex, janelaDoClaude, lerAutoCompactacao, TETO_AUTO_COMPACTACAO } = await import("./provedores/auto-compactacao.js");
const { motorClaude } = await import("./provedores/claude.js");
const { motorCodex } = await import("./provedores/codex.js");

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

function ctxClaude(env: Record<string, string> = {}) {
  return ctxDeTeste({ cwd: amb.casa, env: { CLAUDE_CONFIG_DIR: pastaTemporaria("claude-ac"), HOME: amb.raiz, ...env } });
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
