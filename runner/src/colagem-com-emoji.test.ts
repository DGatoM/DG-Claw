// Aviso longo, com emojis e várias linhas, colado enquanto o painel de subagentes do Claude Code redesenha a tela sem parar.
// Na 1.2.2 o emulador via o cursor fora da caixa no meio da colagem, e a fila do Admin ficava suspensa por horas.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { abrirServidorDeHooks, dormir, esperarAte, logarClaude, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("colagem-com-emoji");
const { Sessao } = await import("./sessao.js");

const AVISO = [
  '<plataforma recado="ronda-de-seguranca">🛡️ RONDA DE SEGURANÇA 21/12/2026 17:27',
  "⚠️ RONDA PARCIAL: fonte NVD fora",
  "🔴 AÇÃO NECESSÁRIA",
  "📅 Publicada em 20/12/2026",
  "🎯 Onde afeta: painel e servidor web desta instalação",
  "💥 O que faz: permite ler arquivos sem senha",
  "✅ Como corrigir: atualizar o pacote pelo apt com o ok do dono",
  "🟢 JÁ TRATADAS NAS RONDAS ANTERIORES",
  "👨‍💻 Conte ao dono, em palavras simples, o que mudou e pergunte se ele quer aplicar agora ou agendar para a madrugada.",
  "Rode `sudo dgclaw seguranca resumo` para ver os achados novos.</plataforma>",
].join("\n");

test("aviso longo com emojis e painel de subagentes redesenhando: a colagem termina, o aviso chega uma vez e o pedido seguinte sai", async () => {
  assert.ok(AVISO.length > 512, "o aviso precisa passar por vários pedaços da colagem");
  logarClaude(amb);
  const pasta = path.join(amb.estado, "colagem");
  const cwd = path.join(amb.raiz, "casa-colagem");
  fs.mkdirSync(pasta, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const ref: { s?: InstanceType<typeof Sessao> } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  const config = { name: "colagem", cwd, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions" };
  const s = new Sessao({ id: "colagem", slug: "colagem", config: config as never }, hooks.porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"), pastaDeEstado: pasta, reintentoTelaBloqueadaMs: 200,
  } as never);
  ref.s = s;
  try {
    process.env.FAKE_PAINEL_MS = "20";
    await s.subir("nova").finally(() => delete process.env.FAKE_PAINEL_MS);
    await esperarAte(() => s.estado.status === "idle", 8_000, "a sessão ficar ociosa");
    await dormir(300);
    s.spawnEm -= 60_000;
    const prompts = () =>
      (fs.existsSync(amb.logDosClis) ? fs.readFileSync(amb.logDosClis, "utf8") : "").split("\n").slice(0, -1).filter((l) => l.trim()).map((l) => JSON.parse(l) as { modo?: string; texto?: string })
        .filter((l) => l.modo === "prompt").map((l) => l.texto);
    s.enfileirarQuandoOcioso(AVISO);
    s.enfileirarQuandoOcioso("mensagem do dono");
    await esperarAte(() => prompts().length >= 2 || s.digitacaoSuspensaEm !== null, 20_000, "os dois pedidos saírem");
    await esperarAte(() => s.pendentesDaFila().length === 0, 8_000, "a confirmação do último pedido");
    assert.equal(s.digitacaoSuspensaEm, null, "a digitação automática não pode ficar suspensa");
    assert.equal(s.retidos.length, 0);
    assert.deepEqual(prompts(), [AVISO, "mensagem do dono"]);
  } finally {
    s.parar("fim do teste");
    hooks.fechar();
  }
});
