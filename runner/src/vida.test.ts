// A vida da sessão principal: queda, congelamento e retomada (sessao/vida.ts), contra o Claude e o Codex falsos.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  abrirServidorDeHooks, dormir, esperarAte, gravarTranscriptDoClaude, lerLinhasJson, logarClaude, logarCodex, prepararAmbiente,
} from "./apoio-teste.js";

const amb = prepararAmbiente("vida");
const { Sessao } = await import("./sessao.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { gravarEstado } = await import("./config-runner.js");
const { destinoDaSessao } = await import("./sessao/fila.js");
const { ligarVida, recadoDeRetomada, recadoDeConferencia, autoRecoveryDesligado, lerArquivoSeguro } = await import("./sessao/vida.js");
const { gravarFila, caminhoDaFila } = await import("./fila-ocioso.js");
type OpcoesDaVida = import("./sessao/vida.js").OpcoesDaVida;
type VidaLigada = import("./sessao/vida.js").VidaLigada;

delete process.env.DGCLAW_AUTO_RECOVERY;
// O TUI de verdade redesenha ao ser redimensionado, mesmo no meio de uma ferramenta longa e muda: é o que a sonda procura.
// Quem simula congelamento usa SIGSTOP, que não responde nada.
process.env.FAKE_REDESENHA_NO_RESIZE = "1";

type Provedor = "claude" | "codex";
type SessaoT = InstanceType<typeof Sessao>;
interface Montada {
  s: SessaoT;
  id: string;
  pasta: string;
  vida: VidaLigada;
  arquivoVida: string;
  hook(evento: string, extra?: Record<string, unknown>): { ok: boolean; motivo?: string };
}

const OPCOES_DE_VIDA: OpcoesDaVida = {
  esperasMs: [150, 300, 600],
  intervaloMs: 100,
  silencioMs: 600,
  espacoSondasMs: 300,
  atrasoMaximoMs: 3_000,
  restauraTamanhoMs: 30,
  prazoParadaMs: 800,
};

let n = 0;
const abertas: Montada[] = [];
const servidores: Array<{ fechar(): void }> = [];

test.after(() => {
  for (const m of abertas) {
    m.vida.desligar();
    m.s.parar("fim do arquivo de testes");
  }
  for (const h of servidores) h.fechar();
});

async function montar(
  provedor: Provedor = "claude",
  opcoesDaVida: OpcoesDaVida = {},
  extras: { vidaJson?: Record<string, unknown>; sessionId?: string; idFixo?: string; config?: Record<string, unknown> } = {},
): Promise<Montada> {
  n += 1;
  const id = extras.idFixo ?? `vida-${provedor}-${n}`;
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const arquivoVida = path.join(pasta, "vida.json");
  if (extras.vidaJson) fs.writeFileSync(arquivoVida, JSON.stringify(extras.vidaJson));
  if (extras.sessionId) gravarEstado({ sessionId: extras.sessionId }, path.join(pasta, "runner-state.json"));
  if (provedor === "codex") gravarProvedorJson(path.join(pasta, "provedor.json"), { provedor: "codex", auth: "assinatura", modelo: "" } as never);
  const cwd = path.join(amb.raiz, `casa-${id}`);
  fs.mkdirSync(cwd, { recursive: true });
  const ref: { s?: SessaoT } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  const cfg = { name: id, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions", ...extras.config, cwd };
  const s = new Sessao({ id, slug: id, config: cfg as never }, hooks.porta, {
    arquivoDeEstado: path.join(pasta, "runner-state.json"),
    pastaDeEstado: pasta,
  } as never);
  ref.s = s;
  servidores.push(hooks);
  const vida = ligarVida(s, { ...OPCOES_DE_VIDA, ...opcoesDaVida });
  const m: Montada = {
    s, id, pasta, vida, arquivoVida,
    hook: (evento, extra = {}) => s.receberHook({ agentId: s.id, event: evento, nonce: s.nonce ?? undefined, ...extra }),
  };
  abertas.push(m);
  return m;
}

const encerrar = (m: Montada): void => {
  m.vida.desligar();
  m.s.parar("fim do teste");
};

const entradasDe = (m: Montada, provedor: Provedor = "claude") =>
  lerLinhasJson(amb.logDosClis).filter((l) =>
    provedor === "claude"
      ? l.bin === "claude" && l.modo === "interativo" && l.argv.some((a: string) => a.endsWith(`/${m.id}.settings.json`))
      : l.bin === "codex" && l.modo === "interativo" && l.argv.some((a: string) => a.includes(`"--agent","${m.id}"`)),
  );
const prompts = () => lerLinhasJson(amb.logDosClis).filter((l) => l.modo === "prompt").map((l) => String(l.texto));
/** Só o recado de verdade: uma mensagem da pessoa que cita o envelope não conta. */
const recados = () => prompts().filter((t) => t.startsWith('<plataforma recado="retomada">'));
/** Os prompts que chegaram ao CLI falso depois do início do caso (o log é de todo o arquivo de testes). */
const promptsDesde = (inicio: number) => prompts().slice(inicio);
const pid = (m: Montada): number => m.s.proc!.pid;
const matar = (m: Montada, sinal: NodeJS.Signals): void => void process.kill(pid(m), sinal);
const vida = (m: Montada) => m.s.estado.vida ?? null;
const lerArquivo = (m: Montada): Record<string, any> => JSON.parse(fs.readFileSync(m.arquivoVida, "utf8"));

/** Sobe o Claude falso do zero, espera o idle e grava o transcript (sem ele o runner abre sessão NOVA em vez de retomar). */
async function subirClaude(opcoesDaVida: OpcoesDaVida = {}, extras = {}): Promise<Montada> {
  logarClaude(amb);
  const m = await montar("claude", opcoesDaVida, extras);
  // O falso lê FAKE_TURN_MS ao nascer: o primeiro spawn aceita turnos que só terminam muito depois (trabalho longo).
  // Os spawns seguintes (os reinícios) nascem sem a variável e terminam o turno rápido.
  process.env.FAKE_TURN_MS = "600000";
  try {
    await m.s.subir("nova");
  } finally {
    delete process.env.FAKE_TURN_MS;
  }
  await esperarAte(() => m.s.estado.status === "idle", 8_000, "o Claude falso ficar ocioso");
  gravarTranscriptDoClaude(m.s.estado.sessionId!);
  return m;
}

/** Sobe o Codex falso, faz um turno LONGO (o rollout dá o id da conversa) e devolve com o agente em working. */
async function subirCodexTrabalhando(opcoesDaVida: OpcoesDaVida = {}): Promise<{ m: Montada; uuid: string }> {
  logarCodex(amb);
  const m = await montar("codex", opcoesDaVida);
  process.env.FAKE_TURN_MS = "600000";
  try {
    await m.s.subir("nova");
    await esperarAte(() => m.s.estado.status === "idle", 8_000, "o Codex falso ficar ocioso");
    await m.s.digitarEEnviar("tarefa longa do codex");
    await esperarAte(() => m.s.estado.status === "working" && m.s.estado.sessionId !== null, 8_000, "o turno do Codex abrir");
  } finally {
    delete process.env.FAKE_TURN_MS;
  }
  return { m, uuid: m.s.estado.sessionId! };
}

/** Deixa o Claude falso em working por um turno longo de verdade (o primeiro spawn só termina o turno muito depois). */
async function trabalhar(m: Montada, texto = "tarefa longa"): Promise<void> {
  await m.s.digitarEEnviar(texto);
  await esperarAte(() => m.s.estado.status === "working", 8_000, "o turno abrir");
}

/** O sessionId do turno aberto no arquivo de vida; null sem turno ou sem arquivo (nada mudou desde o boot). */
/** Segura a digitação automática da fila (a suspensão por rascunho), para o recado ficar na fila de forma determinística. */
function segurarDigitacao(m: Montada): () => void {
  const t = setInterval(() => {
    m.s.digitacaoSuspensaEm = Date.now();
  }, 5);
  return () => {
    clearInterval(t);
    m.s.digitacaoSuspensaEm = null;
  };
}
const eRecado = (i: { texto: string }): boolean => i.texto.startsWith('<plataforma recado="retomada">');

const turnoAberto = (m: Montada): string | null => (fs.existsSync(m.arquivoVida) ? lerArquivo(m).sessionId : null);

// ---------------------------------------------------------------------------------------------------------------------
// Texto do recado e leitura do DGCLAW_AUTO_RECOVERY
// ---------------------------------------------------------------------------------------------------------------------

test("recado de retomada: uma linha, envelope da plataforma, menos de 900 caracteres e sem travessão", () => {
  for (const esperando of [false, true]) {
    const t = recadoDeRetomada(esperando);
    assert.ok(t.length < 900, `tem ${t.length} caracteres`);
    assert.equal(t.includes("\n"), false);
    assert.ok(t.startsWith('<plataforma recado="retomada">') && t.endsWith("</plataforma>"));
    assert.equal(/[—–]/.test(t), false);
    assert.match(t, /ANTES de repetir qualquer ação com efeito fora/);
    assert.match(t, /nunca a terceiros/);
    assert.equal(/esperava uma decisão da pessoa/.test(t), esperando);
    assert.match(t, /Se este histórico não mostra trabalho interrompido, ignore este recado\./);
  }
});

test("recado de conferência (boot depois da morte do runner): manda conferir e perguntar, nunca continuar", () => {
  const t = recadoDeConferencia();
  assert.ok(t.length < 900, `tem ${t.length} caracteres`);
  assert.equal(t.includes("\n"), false);
  assert.ok(t.startsWith('<plataforma recado="retomada">') && t.endsWith("</plataforma>"));
  assert.equal(/[—–]/.test(t), false);
  assert.match(t, /NÃO repita nem continue nenhuma ação/);
  assert.match(t, /pergunte se você deve continuar/);
  assert.match(t, /nunca a terceiros/);
  assert.match(t, /ignore este recado\./);
  assert.equal(/Depois continue|vai seguir/.test(t), false);
});

test("DGCLAW_AUTO_RECOVERY: lê do ambiente e da linha do config.sh (a última vale), sem executar o arquivo", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vida-cfg-"));
  try {
    fs.mkdirSync(path.join(cwd, ".dgclaw"));
    const cfg = path.join(cwd, ".dgclaw", "config.sh");
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "sem arquivo, ligado");
    fs.writeFileSync(cfg, "# DGCLAW_AUTO_RECOVERY=off\nOUTRA=1\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "comentário não vale");
    fs.writeFileSync(cfg, "DGCLAW_AUTO_RECOVERY=off\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), true);
    fs.writeFileSync(cfg, 'export DGCLAW_AUTO_RECOVERY="OFF"\n');
    assert.equal(autoRecoveryDesligado(cwd, "t"), true);
    fs.writeFileSync(cfg, "DGCLAW_AUTO_RECOVERY='off'\nDGCLAW_AUTO_RECOVERY=on\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "a última atribuição vale");
    const marca = path.join(cwd, "executou");
    fs.writeFileSync(cfg, `touch ${marca}\nDGCLAW_AUTO_RECOVERY=on\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "comando solto num arquivo que mexe na variável é inconclusivo: desligado");
    assert.equal(fs.existsSync(marca), false, "o arquivo nunca é executado");
    process.env.DGCLAW_AUTO_RECOVERY = "off";
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "o ambiente também vale");
  } finally {
    delete process.env.DGCLAW_AUTO_RECOVERY;
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("DGCLAW_AUTO_RECOVERY: o config.sh que o instalador gera (source da base + padrão ${X:-on}) mantém o padrão on e respeita o off da base; comentário depois do source vale; source com $ vale off", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vida-gerado-"));
  try {
    fs.mkdirSync(path.join(cwd, ".dgclaw"));
    const cfg = path.join(cwd, ".dgclaw", "config.sh");
    const base = path.join(cwd, ".dgclaw", "config.base.sh");
    // Texto literal do heredoc de scripts/install-core.sh (bootstrap), já com as variáveis do instalador expandidas.
    const gerado = (b: string): string => `# Config da camada DG Claw de Ana (ana). Gerado por /dgclaw:setup.
# Herda tudo do config de base (DGCLAW_*, TELEGRAM_STATE_DIR, BUN_BIN_DIR, IS_SANDBOX).
source "${b}"

export DGCLAW_SLUG="ana"
export DGCLAW_NAME="Ana"
export DGCLAW_OWNER="Dono"
export DGCLAW_OWNER_TELEGRAM_ID="123"
export DGCLAW_WORKSPACE="\${DGCLAW_WORKSPACE:-/srv/ana}"
export DGCLAW_PLUGIN_ROOT="\${DGCLAW_WORKSPACE}/.dgclaw/plugin"
export DGCLAW_PERSONA_DIR="\${DGCLAW_WORKSPACE}/persona"
# Auto-recovery (Modulo 4): watchdog (ressuscita a sessao viva) + auto-compact (compacta o
# contexto da sessao viva). Default ON pra assinatura flat 24/7. O wizard pergunta na instalacao
# e troca pra "off" aqui se o dono recusar. off = os crons viram no-op puro (so observam/logam).
export DGCLAW_AUTO_RECOVERY="\${DGCLAW_AUTO_RECOVERY:-on}"
export DGCLAW_MODEL="\${DGCLAW_MODEL:-opus}"
export DGCLAW_TZ="\${DGCLAW_TZ:-America/Sao_Paulo}"
`;
    fs.writeFileSync(base, 'export DGCLAW_WORKSPACE="/srv/ana"\n');
    fs.writeFileSync(cfg, gerado(base));
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "a instalação padrão fica ligada");
    fs.writeFileSync(base, "export DGCLAW_AUTO_RECOVERY=off\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "o off da base vale");
    // Comentário depois do caminho: o source continua valendo.
    fs.writeFileSync(cfg, gerado(base).replace(`source "${base}"`, `source "${base}"  # base do wizard`));
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "comentário depois do source não esconde a base");
    fs.writeFileSync(cfg, gerado(base).replace(`source "${base}"`, `. ${base} # base`));
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "ponto e caminho sem aspas, com comentário");
    // Ordem do arquivo: um `source` DEPOIS de um `on` vale (o shell termina com off); um `on` depois do source vale on.
    fs.writeFileSync(base, "export DGCLAW_AUTO_RECOVERY=off\n");
    fs.writeFileSync(cfg, `export DGCLAW_AUTO_RECOVERY='on'\nsource "${base}"\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "o include do fim religa o off");
    fs.writeFileSync(cfg, `source "${base}"\nexport DGCLAW_AUTO_RECOVERY='on'\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "o on depois do source vale");
    fs.writeFileSync(cfg, `source relativo.sh\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "caminho relativo é inconclusivo");
    // Include que não dá para seguir sem executar o shell: desligado, com aviso.
    for (const linha of ['source "$HOME/base.sh"', "source ${DGCLAW_BASE}", '. "$(dirname $0)/x.sh"']) {
      fs.writeFileSync(base, "export OUTRA=1\n");
      fs.writeFileSync(cfg, gerado(base).replace(`source "${base}"`, linha));
      assert.equal(autoRecoveryDesligado(cwd, "t"), true, linha);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("DGCLAW_AUTO_RECOVERY: o ambiente definido vence; senão a última atribuição do config.sh; `${X:-V}` vale o herdado ou V; outra expansão vale off; a base é lida em UM nível e um include dentro dela vale off", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vida-base-"));
  try {
    fs.mkdirSync(path.join(cwd, ".dgclaw"));
    const cfg = path.join(cwd, ".dgclaw", "config.sh");
    const base = path.join(cwd, "base.sh");
    const doTemplate = (b: string, padrao = "on"): string => `source "${b}"\nexport DGCLAW_SLUG="x"\nexport DGCLAW_AUTO_RECOVERY="\${DGCLAW_AUTO_RECOVERY:-${padrao}}"\n`;
    fs.writeFileSync(cfg, doTemplate(base));
    // 1) base off e nada no ambiente: vale o herdado.
    fs.writeFileSync(base, "export DGCLAW_AUTO_RECOVERY=off\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "a base manda off");
    // 2) o ambiente definido vence a base, nos dois sentidos.
    process.env.DGCLAW_AUTO_RECOVERY = "on";
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "ambiente on vence a base off");
    process.env.DGCLAW_AUTO_RECOVERY = "off";
    fs.writeFileSync(base, "export OUTRA=1\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "ambiente off vence");
    delete process.env.DGCLAW_AUTO_RECOVERY;
    // 3) sem valor na base: vale o V do `${X:-V}`.
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "default on");
    fs.writeFileSync(cfg, doTemplate(base, "off"));
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "o V do padrão vale, também off");
    // 4) expansão que não sei avaliar: off. Base ilegível: off.
    fs.writeFileSync(cfg, 'export DGCLAW_AUTO_RECOVERY="$(cat /x)"\n');
    assert.equal(autoRecoveryDesligado(cwd, "t"), true);
    fs.writeFileSync(cfg, doTemplate(base));
    fs.rmSync(base);
    fs.mkdirSync(base);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "base que existe e não dá para ler vale off");
    // 5) um nível só: o `source` dentro da base não é seguido.
    fs.rmSync(base, { recursive: true });
    const outra = path.join(cwd, "outra.sh");
    fs.writeFileSync(outra, "export DGCLAW_AUTO_RECOVERY=off\n");
    fs.writeFileSync(base, `source "${outra}"\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "include dentro do include é inconclusivo: desligado, nunca ligado por engano");
    // O mesmo include na base que NÃO tem source continua valendo normalmente.
    fs.writeFileSync(base, "export OUTRA=1\n");
    assert.equal(autoRecoveryDesligado(cwd, "t"), false, "a base sem source segue valendo");
  } finally {
    delete process.env.DGCLAW_AUTO_RECOVERY;
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("leitura segura: um FIFO no lugar do config.sh não trava o runner e conta como 'off'; um FIFO no lugar do vida.json é ignorado", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vida-fifo-"));
  try {
    fs.mkdirSync(path.join(cwd, ".dgclaw"));
    const cfg = path.join(cwd, ".dgclaw", "config.sh");
    execFileSync("mkfifo", [cfg]);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "não deu para ler o config.sh que existe: desliga, não liga");
    assert.equal(lerArquivoSeguro(cfg).tipo, "erro");
    assert.equal(lerArquivoSeguro(path.join(cwd, "nao-existe")).tipo, "ausente");
    const grande = path.join(cwd, "grande");
    fs.writeFileSync(grande, "x".repeat(200_000));
    const l = lerArquivoSeguro(grande, 1_000);
    assert.equal(l.tipo, "erro", "maior que o teto é inconclusivo, nunca lido pela metade");
    fs.rmSync(cfg, { force: true });
    fs.writeFileSync(cfg, `${"#".repeat(70_000)}\nDGCLAW_AUTO_RECOVERY=off\n`);
    assert.equal(autoRecoveryDesligado(cwd, "t"), true, "config.sh truncado vale como off");
    const alvo = path.join(cwd, "alvo.json");
    fs.writeFileSync(alvo, "{}");
    fs.symlinkSync(alvo, path.join(cwd, "elo.json"));
    assert.equal(lerArquivoSeguro(path.join(cwd, "elo.json"), 1_000, false).tipo, "erro", "sem seguir link");
    assert.equal(lerArquivoSeguro(path.join(cwd, "elo.json")).tipo, "ok");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Queda
// ---------------------------------------------------------------------------------------------------------------------

test("queda por código: reinicia com --resume e o MESMO id, e a vida volta a null", async () => {
  const m = await subirClaude();
  const sid = m.s.estado.sessionId!;
  matar(m, "SIGUSR2");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000, "a vida entrar em esperando");
  assert.deepEqual({ ...vida(m), em: 0, proximaEm: 0 }, { situacao: "esperando", causa: "caiu", codigo: 3, sinal: null, tentativas: 1, maximo: 3, proximaEm: 0, em: 0 });
  await esperarAte(() => entradasDe(m).length === 2, 8_000, "o runner reiniciar sozinho");
  const e = entradasDe(m)[1];
  assert.deepEqual(e.argv.slice(0, 2), ["--resume", sid]);
  assert.equal(e.argv.includes("--session-id"), false);
  await esperarAte(() => m.s.estado.status === "idle", 8_000, "voltar a idle");
  assert.equal(m.s.estado.sessionId, sid);
  assert.equal(vida(m), null);
  assert.equal(m.s.estado.vida, null, "o contrato é null, e não undefined");
  encerrar(m);
});

test("queda por sinal (SIGKILL: o node-pty entrega código 0 e o sinal): reinicia com --resume", async () => {
  const m = await subirClaude();
  const sid = m.s.estado.sessionId!;
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  assert.match(m.s.estado.statusReason ?? "", /^runner:pty-saiu codigo=0 sinal=9$/);
  assert.equal(vida(m)?.sinal, 9);
  assert.equal(vida(m)?.codigo, 0);
  await esperarAte(() => entradasDe(m).length === 2, 8_000);
  assert.deepEqual(entradasDe(m)[1].argv.slice(0, 2), ["--resume", sid]);
  encerrar(m);
});

test("código 0 sem sinal (a pessoa digitou /exit) não reinicia", async () => {
  const m = await subirClaude();
  matar(m, "SIGTERM");
  await esperarAte(() => m.s.estado.status === "resumable", 5_000);
  assert.equal(m.s.estado.statusReason, "runner:pty-saiu codigo=0");
  await dormir(1_200);
  assert.equal(entradasDe(m).length, 1);
  assert.equal(vida(m), null);
  encerrar(m);
});

test("espera crescente (5/30/120 s em escala de teste), teto de 3 e 'desistiu'; reinício manual zera a conta", async () => {
  const esperas = [150, 300, 600];
  const m = await subirClaude({ esperasMs: esperas, janelaMs: 60_000 });
  for (let k = 1; k <= 3; k++) {
    await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, `idle antes da queda ${k}`);
    matar(m, "SIGKILL");
    await esperarAte(() => vida(m)?.situacao === "esperando", 5_000, `a espera da queda ${k}`);
    const v = vida(m)!;
    assert.equal(v.tentativas, k);
    const espera = v.proximaEm! - v.em;
    assert.ok(espera <= esperas[k - 1] && espera >= esperas[k - 1] - 60, `a espera ${k} foi ${espera}ms, queria ${esperas[k - 1]}`);
    await esperarAte(() => entradasDe(m).length === k + 1, 8_000, `o reinício ${k}`);
  }
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir na quarta queda");
  assert.equal(vida(m)?.tentativas, 3);
  assert.equal(vida(m)?.motivo, "limite");
  assert.equal(vida(m)?.maximo, 3);
  assert.equal(vida(m)?.proximaEm, null);
  await dormir(1_500);
  assert.equal(entradasDe(m).length, 4, "nenhuma tentativa depois de desistir");
  assert.equal(vida(m)?.situacao, "desistiu");

  // Reinício manual (a sessão volta a spawning sem ter sido o runner): limpa o 'desistiu' e a conta.
  await m.s.subir("retomar");
  assert.equal(vida(m), null);
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  assert.equal(vida(m)?.tentativas, 1, "a conta recomeçou");
  encerrar(m);
});

test("o limite de reinícios sobrevive a recriar o objeto (o arquivo de vida guarda os instantes)", async () => {
  const agora = Date.now();
  const sid = "11111111-2222-4333-8444-555555555555";
  gravarTranscriptDoClaude(sid);
  logarClaude(amb);
  const m = await montar("claude", {}, { sessionId: sid, vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [agora - 3_000, agora - 2_000, agora - 1_000], retomadas: [], retomadaEmCurso: false } });
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir de cara");
  assert.equal(vida(m)?.tentativas, 3);
  await dormir(800);
  assert.equal(entradasDe(m).length, 1);
  encerrar(m);
});

test("parar() durante a espera cancela o reinício", async () => {
  const m = await subirClaude({ esperasMs: [1_200, 1_200, 1_200] });
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  m.s.parar("a pessoa mandou parar");
  await esperarAte(() => vida(m) === null, 3_000, "a vida limpar logo, sem esperar o prazo");
  await dormir(1_600);
  assert.equal(entradasDe(m).length, 1, "ninguém reiniciou");
  encerrar(m);
});

test("DGCLAW_AUTO_RECOVERY=off: não reinicia, só publica 'desistiu'", async () => {
  const m = await subirClaude();
  process.env.DGCLAW_AUTO_RECOVERY = "off";
  try {
    matar(m, "SIGKILL");
    await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000);
    assert.equal(vida(m)?.causa, "caiu");
    assert.equal(vida(m)?.tentativas, 0);
    assert.equal(vida(m)?.motivo, "desligado");
    await dormir(1_000);
    assert.equal(entradasDe(m).length, 1);
  } finally {
    delete process.env.DGCLAW_AUTO_RECOVERY;
    encerrar(m);
  }
});

test("DGCLAW_AUTO_RECOVERY=off na linha do config.sh da casa também desliga", async () => {
  const m = await subirClaude();
  fs.mkdirSync(path.join(m.s.config.cwd, ".dgclaw"), { recursive: true });
  fs.writeFileSync(path.join(m.s.config.cwd, ".dgclaw", "config.sh"), "export DGCLAW_AUTO_RECOVERY=off\n");
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000);
  await dormir(800);
  assert.equal(entradasDe(m).length, 1);
  encerrar(m);
});

// ---------------------------------------------------------------------------------------------------------------------
// Congelado
// ---------------------------------------------------------------------------------------------------------------------

test("congelado (SIGSTOP): 4 sondas sem byte, para e retoma a mesma conversa, e deixa UM recado", async () => {
  const antes = recados().length;
  {
    const m = await subirClaude();
    const sid = m.s.estado.sessionId!;
    m.hook("UserPromptSubmit");
    assert.equal(m.s.estado.status, "working");
    const velho = pid(m);
    process.kill(velho, "SIGSTOP");
    await esperarAte(() => vida(m)?.situacao === "congelado" || vida(m)?.situacao === "reiniciando", 12_000, "a sonda provar o congelamento");
    assert.equal(vida(m)?.causa, "congelado");
    assert.ok(m.vida.sondas >= 4, `saíram ${m.vida.sondas} sondas`);
    await esperarAte(() => entradasDe(m).length === 2, 10_000, "o reinício do congelado");
    assert.deepEqual(entradasDe(m)[1].argv.slice(0, 2), ["--resume", sid]);
    assert.notEqual(pid(m), velho);
    await esperarAte(() => recados().length === antes + 1, 20_000, "o recado de retomada chegar ao CLI");
    await dormir(1_500);
    assert.equal(recados().length, antes + 1, "uma vez só");
    assert.equal(vida(m), null);
    encerrar(m);
  }
});

test("a sonda devolve o terminal ao tamanho original", async () => {
  {
    const m = await subirClaude();
    m.hook("UserPromptSubmit");
    const p = m.s.proc!;
    const { cols, rows } = p;
    const chamadas: Array<[number, number]> = [];
    const original = p.resize.bind(p);
    p.resize = (c: number, r: number) => { chamadas.push([c, r]); original(c, r); };
    await esperarAte(() => chamadas.length >= 2, 6_000, "a primeira sonda");
    await dormir(150);
    assert.deepEqual(chamadas.slice(0, 2), [[cols + 1, rows], [cols, rows]]);
    assert.deepEqual([p.cols, p.rows], [cols, rows]);
    encerrar(m);
  }
});

// Cada NÃO travamento: o runner nunca reinicia. O processo é parado com SIGSTOP (o pior caso: nem a sonda seria respondida)
// quando o teste quer provar que a sonda nem sai; no caso da ferramenta longa e do subagente o falso responde à sonda.

async function provarQueNaoReinicia(m: Montada, ms = 2_800): Promise<void> {
  const velho = pid(m);
  await dormir(ms);
  assert.equal(entradasDe(m).length, 1, "ninguém reiniciou");
  assert.equal(pid(m), velho);
  assert.equal(vida(m), null);
}

test("NÃO é travamento: ferramenta longa e muda que responde à sonda (várias sondas, nenhuma reinício)", async () => {
  {
    const m = await subirClaude();
    await trabalhar(m);
    await esperarAte(() => m.vida.sondas >= 3, 8_000, "as sondas saírem");
    await provarQueNaoReinicia(m, 1_500);
    assert.equal(m.s.estado.status, "working");
    encerrar(m);
  }
});

test("NÃO é travamento: pergunta aberta (waiting_input) nunca é sondada", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("PreToolUse", { toolName: "AskUserQuestion", toolUseId: "t-pergunta" });
  assert.equal(m.s.estado.status, "waiting_input");
  assert.equal(m.s.estado.motivo, "pergunta");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("NÃO é travamento: permissão aberta (waiting_input) nunca é sondada", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("Notification");
  assert.equal(m.s.estado.status, "waiting_input");
  assert.equal(m.s.estado.motivo, "permissao");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("NÃO é travamento: login pendente (sem login, errored) não sonda nem reinicia", async () => {
  fs.rmSync(path.join(amb.claudeDir, ".credentials.json"), { force: true });
  const m = await montar("claude");
  await m.s.subir("nova");
  assert.equal(m.s.estado.status, "errored");
  assert.match(m.s.estado.statusReason ?? "", /^runner:sem-/);
  // O CLI abre a tela de login: um PTY vivo, que continua o mesmo.
  assert.ok(m.s.proc, "a tela de login é um PTY vivo");
  await esperarAte(() => entradasDe(m).length === 1, 5_000, "o único spawn registrado");
  const velho = m.s.proc.pid;
  await dormir(1_500);
  assert.equal(vida(m), null);
  assert.equal(m.vida.sondas, 0);
  assert.equal(m.s.proc?.pid, velho, "o mesmo PTY");
  assert.equal(entradasDe(m).length, 1, "nenhum segundo spawn");
  encerrar(m);
});

test("NÃO é travamento: login expirado (errored, com o PTY ainda de pé) não sonda nem reinicia", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.s.marcarLoginExpirado("teste", null, null);
  assert.equal(m.s.estado.statusReason, "runner:login-expirado");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("NÃO é travamento: limite da assinatura (StopFailure rate_limit) vira idle e não é sondado", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("StopFailure", { error: "rate_limit" });
  assert.equal(m.s.estado.status, "idle");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("NÃO é travamento: compactação em curso não é sondada", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("PreCompact");
  assert.ok(m.s.compactando !== null);
  assert.equal(m.s.estado.status, "working");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("NÃO é travamento: subagente ativo e mudo que responde à sonda não reinicia", async () => {
  {
    const m = await subirClaude();
    await trabalhar(m);
    m.hook("SubagentStart", { subagentId: "sub-1", subagentType: "general-purpose" });
    assert.equal(m.s.subagentesAtivos.size, 1);
    await esperarAte(() => m.vida.sondas >= 3, 8_000);
    await provarQueNaoReinicia(m, 1_200);
    encerrar(m);
  }
});

test("NÃO é travamento: runner atrasado (o laço da vida chegou tarde) zera a contagem e não sonda", async () => {
  let deslocamento = 0;
  const m = await subirClaude({ agora: () => Date.now() + deslocamento, intervaloMs: 3_600_000, silencioMs: 1_500 });
  m.hook("UserPromptSubmit");
  process.kill(pid(m), "SIGSTOP");
  m.vida.tick();
  // A máquina parou por duas horas: o relógio pulou, o PTY não falou por causa disso, e isso não é congelamento.
  deslocamento += 2 * 60 * 60_000;
  m.vida.tick();
  m.vida.tick();
  assert.equal(m.vida.sondas, 0, "depois do atraso a contagem recomeça: o silêncio de antes não vale");
  assert.equal(vida(m), null);
  deslocamento += 2_000; // agora o silêncio medido DEPOIS do atraso passou do limite
  m.vida.tick();
  assert.equal(m.vida.sondas, 1);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

// ---------------------------------------------------------------------------------------------------------------------
// Retomada
// ---------------------------------------------------------------------------------------------------------------------

test("retomada: queda no meio de um trabalho deixa UM recado (uma linha, envelope, menos de 900 caracteres)", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  assert.equal(lerArquivo(m).sessionId, m.s.estado.sessionId, "o turno aberto foi gravado");
  matar(m, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 20_000, "o recado chegar ao CLI");
  const t = recados().at(-1)!;
  assert.ok(t.length < 900 && !t.includes("\n"));
  assert.equal(t.includes("esperava uma decisão"), false);
  await dormir(1_500);
  assert.equal(recados().length, antes + 1, "uma vez só");
  await esperarAte(() => m.s.estado.status === "idle" && lerArquivo(m).sessionId === null, 20_000, "o turno da retomada terminar e limpar a marca");
  assert.equal(lerArquivo(m).retomadaEmCurso, false);
  encerrar(m);
});

test("retomada: com a pessoa decidindo (waiting_input) o recado manda refazer a pergunta e não decidir", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("Notification");
  assert.equal(lerArquivo(m).esperandoPessoa, true);
  matar(m, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 20_000);
  assert.match(recados().at(-1)!, /esperava uma decisão da pessoa: refaça a pergunta a ela e não decida por ela/);
  encerrar(m);
});

test("retomada: queda com a sessão ociosa (sem trabalho no meio) reinicia mas NÃO deixa recado", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  assert.equal(turnoAberto(m), null);
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2, 8_000);
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
});

test("retomada: parada pedida (parar) limpa o turno aberto e nada é reinjetado depois", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  m.s.parar("a pessoa mandou parar");
  assert.equal(lerArquivo(m).sessionId, null);
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
});

test("retomada: uma mensagem da pessoa que CITA o envelope não suprime o recado verdadeiro", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  m.s.enfileirarQuandoOcioso('mensagem-citando <plataforma recado="retomada"> no meio do texto');
  matar(m, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado verdadeiro");
  await dormir(1_500);
  assert.equal(recados().length, antes + 1);
  encerrar(m);
});

test("retomada: parada pedida com o recado ainda na fila (não digitado) tira o recado da fila", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado ficar na fila, sem ser digitado");
  assert.match(String(lerArquivo(m).recadoId), /^[0-9a-f]{8}$/, "id de 8 hex minúsculos");
  assert.equal(lerArquivo(m).recadoEstado, "na_fila");
  assert.equal(m.s.pendentesDaFila().filter((i) => i.id === lerArquivo(m).recadoId).length, 1, "único na fila");
  m.s.parar("a pessoa mandou parar antes de o recado ser digitado");
  soltar();
  assert.equal(m.s.pendentesDaFila().some(eRecado), false);
  assert.equal(lerArquivo(m).recadoId, null);
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes, "o recado cancelado nunca chegou ao CLI");
  encerrar(m);
});

test("retomada: parada pedida com o recado em voo marca o item como cancelado, para as escritas que faltam", async () => {
  const m = await subirClaude();
  await trabalhar(m);
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado ficar na fila");
  const item = m.s.filaQuandoIdle.find(eRecado)!;
  m.s.itemEmVoo = item;
  m.s.parar("a pessoa mandou parar com o recado em voo");
  soltar();
  assert.equal(item.soNaConversa, "cancelado-pela-parada");
  m.s.itemEmVoo = null;
  encerrar(m);
});

test("o arquivo de vida é gravado inteiro mesmo quando writeSync grava só parte dos bytes", async () => {
  const m = await subirClaude();
  const original = fs.writeSync;
  (fs as unknown as { writeSync: unknown }).writeSync = (fd: number, buf: Buffer, off: number, len: number) =>
    typeof buf === "string" ? original(fd, buf) : original(fd, buf, off, Math.min(7, len));
  try {
    await trabalhar(m, "uma mensagem qualquer");
  } finally {
    (fs as unknown as { writeSync: unknown }).writeSync = original;
  }
  const d = lerArquivo(m);
  assert.equal(d.sessionId, m.s.estado.sessionId, "o JSON está inteiro e legível");
  encerrar(m);
});

test("NÃO é travamento: pergunta aberta do Codex (request_user_input) não é sondada", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("PreToolUse", { toolName: "request_user_input", toolUseId: "t-q" });
  assert.equal(m.s.estado.status, "working");
  process.kill(pid(m), "SIGSTOP");
  await provarQueNaoReinicia(m);
  assert.equal(m.vida.sondas, 0);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("a sonda zera quando chega evento do agente (hook) mesmo sem byte no terminal", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  process.kill(pid(m), "SIGSTOP");
  const feitas = (): number => m.vida.sondas;
  // O agente anda (hooks de ferramenta) sem escrever nada no terminal: nenhuma contagem pode chegar a congelado.
  const ate = Date.now() + 3_500;
  while (Date.now() < ate) {
    m.hook("PreToolUse", { toolName: "Bash", toolUseId: `t-${Date.now()}` });
    await dormir(200);
  }
  assert.equal(entradasDe(m).length, 1, "ninguém reiniciou");
  assert.equal(vida(m), null);
  assert.ok(feitas() <= 1, `saíram ${feitas()} sondas`);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("retomada: a retomada interrompida pela própria queda reinicia mas NÃO reinjeta (sem laço de veneno)", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  // A retomada vai ser digitada, e o falso fica no turno dela por muito tempo.
  process.env.FAKE_TURN_MS = "600000";
  try {
    matar(m, "SIGKILL");
    await esperarAte(() => recados().length === antes + 1, 20_000, "o primeiro recado");
    await esperarAte(() => m.s.estado.status === "working" && lerArquivo(m).retomadaEmCurso === true, 8_000, "o turno da retomada");
  } finally {
    delete process.env.FAKE_TURN_MS;
  }
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 3, 10_000, "o segundo reinício");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes + 1, "o segundo reinício não deixou outro recado");
  encerrar(m);
});

test("retomada: mais de 2 retomadas em 30 min não deixam outro recado", async () => {
  const antes = recados().length;
  const agora = Date.now();
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [agora - 2_000, agora - 1_000], retomadaEmCurso: false } });
  await trabalhar(m);
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2, 8_000);
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
});

test("retomada: a fila segue em ordem e cada mensagem sai UMA vez (a já aceita não volta, as da fila não se perdem)", async () => {
  const antes = recados().length;
  const inicio = prompts().length;
  const m = await subirClaude();
  await trabalhar(m, "mensagem-aceita-1");
  m.s.enfileirarQuandoOcioso("mensagem-da-fila-A");
  m.s.enfileirarQuandoOcioso("mensagem-da-fila-B");
  matar(m, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado chegar depois das mensagens da fila");
  await dormir(1_500);
  const todas = promptsDesde(inicio);
  const conta = (trecho: string) => todas.filter((t) => t.includes(trecho)).length;
  assert.equal(conta("mensagem-aceita-1"), 1, "a mensagem já aceita não foi reenviada");
  assert.equal(conta("mensagem-da-fila-A"), 1);
  assert.equal(conta("mensagem-da-fila-B"), 1);
  const pos = (trecho: string) => todas.findIndex((t) => t.includes(trecho));
  assert.ok(pos("mensagem-da-fila-A") < pos("mensagem-da-fila-B"), "na ordem em que entraram");
  assert.ok(pos("mensagem-da-fila-B") < todas.findIndex((t) => t.startsWith('<plataforma recado="retomada">')), "o recado não fura a fila");
  encerrar(m);
});

test("o arquivo de vida é 0600, atômico e guarda só ids e instantes (nunca texto de mensagem)", async () => {
  const m = await subirClaude();
  await trabalhar(m, "SEGREDO-NO-TEXTO-DA-MENSAGEM");
  const bruto = fs.readFileSync(m.arquivoVida, "utf8");
  assert.equal(bruto.includes("SEGREDO-NO-TEXTO-DA-MENSAGEM"), false);
  assert.equal(fs.statSync(m.arquivoVida).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(`${m.arquivoVida}.tmp`), false);
  const d = lerArquivo(m);
  assert.deepEqual(Object.keys(d).sort(), ["em", "esperandoPessoa", "recadoEstado", "recadoId", "reinicios", "retomadaEmCurso", "retomadas", "seguidas", "sessionId", "stopEm"]);
  assert.equal(d.recadoEstado, null);
  assert.equal(d.stopEm, null);
  assert.equal(d.sessionId, m.s.estado.sessionId);
  assert.equal(typeof d.em, "number");
  encerrar(m);
});

test("'desistiu' por congelado com o PTY vivo: se o CLI volta a falar, a vida volta a null, sem reinício e sem recado", async () => {
  const antes = recados().length;
  const agora = Date.now();
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [agora - 3_000, agora - 2_000, agora - 1_000], retomadas: [], retomadaEmCurso: false } });
  m.hook("UserPromptSubmit");
  process.kill(pid(m), "SIGSTOP");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 12_000, "desistir do congelado");
  assert.equal(vida(m)?.causa, "congelado");
  assert.equal(entradasDe(m).length, 1, "o processo congelado não foi morto");
  process.kill(pid(m), "SIGCONT");
  const { cols, rows } = m.s.proc!;
  m.s.proc!.resize(cols + 1, rows);
  m.s.proc!.resize(cols, rows);
  await esperarAte(() => vida(m) === null, 5_000, "a vida voltar a null");
  await dormir(7_500);
  assert.equal(entradasDe(m).length, 1);
  assert.equal(recados().length, antes, "o turno segue vivo: nada de recado");
  encerrar(m);
});

test("sessão caída acordada por mensagem da pessoa (sem parada pedida): o recado sai UMA vez, depois da mensagem", async () => {
  const antes = recados().length;
  const inicio = prompts().length;
  const m = await subirClaude({ esperasMs: [30_000, 30_000, 30_000] });
  await trabalhar(m);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  // O runner entrega a mensagem da pessoa e acorda a sessão por retomada, antes do reinício agendado.
  m.s.enfileirarQuandoOcioso("mensagem-da-pessoa-que-acordou");
  await m.s.subir("retomar");
  assert.equal(vida(m), null, "o reinício agendado foi cancelado");
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado depois da mensagem");
  await dormir(2_000);
  assert.equal(recados().length, antes + 1, "uma vez só");
  const todas = promptsDesde(inicio);
  assert.equal(todas.filter((x) => x.includes("mensagem-da-pessoa-que-acordou")).length, 1);
  assert.ok(todas.findIndex((x) => x.includes("mensagem-da-pessoa-que-acordou")) < todas.findIndex((x) => x.startsWith('<plataforma recado="retomada">')));
  encerrar(m);
});

test("depois de 'desistiu', o reinício manual zera os reinícios e o recado pendente ainda sai", async () => {
  const antes = recados().length;
  const agora = Date.now();
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [agora - 3_000, agora - 2_000, agora - 1_000], retomadas: [], retomadaEmCurso: false } });
  await trabalhar(m);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000);
  await m.s.subir("retomar");
  assert.equal(vida(m), null);
  assert.deepEqual(lerArquivo(m).reinicios, []);
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado depois do reinício manual");
  await dormir(2_000);
  assert.equal(recados().length, antes + 1);
  encerrar(m);
});

test("parada pedida com o PTY vivo ainda limpa o turno (o reinício manual depois não deixa recado)", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  m.s.parar("a pessoa mandou parar");
  assert.equal(turnoAberto(m), null);
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
});

/** Uma sessão sem PTY cujo `subir` é uma costura: imita o spawn (spawning e depois errored `runner:spawn-falhou`) ou lança. */
async function comSubirFalso(modo: "falha-no-spawn" | "lanca", opcoesDaVida: OpcoesDaVida = {}) {
  logarClaude(amb);
  const m = await montar("claude", { esperasMs: [80, 80, 80], ...opcoesDaVida });
  let chamadas = 0;
  (m.s as unknown as { subir: () => Promise<string> }).subir = async () => {
    chamadas += 1;
    if (modo === "lanca") throw new Error("falha simulada do subir");
    m.s.mudar({ status: "spawning", statusReason: "runner:preparando" });
    m.s.mudar({ status: "errored", error: "falha simulada", statusReason: "runner:spawn-falhou" });
    return "retomar";
  };
  return { m, chamadas: () => chamadas };
}

test("spawn-falhou: cada falha gasta UMA tentativa e agenda UM reinício (3 subidas, depois desiste)", async () => {
  const { m, chamadas } = await comSubirFalso("falha-no-spawn");
  m.s.mudar({ status: "errored", error: "falha simulada", statusReason: "runner:spawn-falhou" });
  assert.equal(vida(m)?.situacao, "esperando");
  assert.equal(vida(m)?.causa, "nao_abriu");
  assert.equal(vida(m)?.tentativas, 1);
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir depois de 3 tentativas");
  assert.equal(chamadas(), 3, "uma subida por tentativa");
  assert.equal(lerArquivo(m).reinicios.length, 3);
  encerrar(m);
});

test("subir que lança: gasta UMA tentativa e agenda UM reinício", async () => {
  const { m, chamadas } = await comSubirFalso("lanca");
  m.s.mudar({ status: "errored", error: "falha simulada", statusReason: "runner:spawn-falhou" });
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000);
  assert.equal(chamadas(), 3);
  assert.equal(lerArquivo(m).reinicios.length, 3);
  encerrar(m);
});

test("reiniciando + errored que pede a pessoa (sem-login) publica null", async () => {
  const { m } = await comSubirFalso("falha-no-spawn");
  m.s.mudar({ status: "errored", error: "x", statusReason: "runner:spawn-falhou" });
  (m.s as unknown as { subir: () => Promise<string> }).subir = async () => {
    m.s.mudar({ status: "spawning", statusReason: "runner:preparando" });
    m.s.mudar({ status: "errored", error: "sem login", statusReason: "runner:sem-login" });
    return "retomar";
  };
  await esperarAte(() => m.s.estado.statusReason === "runner:sem-login", 5_000);
  assert.equal(vida(m), null);
  encerrar(m);
});

test("executável ausente: o filho sai com código 1 logo depois do spawn (saída precoce) e a queda entra na política", async () => {
  const m = await subirClaude();
  const pathOriginal = process.env.PATH;
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  process.env.PATH = "/nonexistent-vida";
  try {
    await esperarAte(() => vida(m)?.codigo === 1, 25_000, "o filho sem executável sair com código 1");
    assert.equal(vida(m)?.causa, "caiu");
  } finally {
    process.env.PATH = pathOriginal;
  }
  encerrar(m);
});

// ---------------------------------------------------------------------------------------------------------------------
// Boot do runner: morte abrupta x parada limpa
// ---------------------------------------------------------------------------------------------------------------------

const SID_BOOT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

async function bootarComArquivo(vidaJson: Record<string, unknown>, sessionId = SID_BOOT): Promise<Montada> {
  gravarTranscriptDoClaude(sessionId);
  logarClaude(amb);
  const m = await montar("claude", {}, { sessionId, vidaJson });
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000, "o boot ficar ocioso");
  return m;
}

test("retomada: o recado entra na fila com o sessionId da conversa e, se a conversa mudar antes de digitar, é descartado sem chegar ao CLI", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const sid = m.s.estado.sessionId;
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado ficar na fila, sem ser digitado");
  const item = m.s.pendentesDaFila().find(eRecado)!;
  assert.equal(item.soNaConversa, destinoDaSessao(m.s, sid), "o recado leva o destino (provedor, conta e conversa) para o qual ele vale");
  const noDisco = JSON.parse(fs.readFileSync(m.s.arquivoDaFila, "utf8")).itens.find((i: { id?: string }) => i.id === item.id);
  assert.equal(noDisco.soNaConversa, destinoDaSessao(m.s, sid));
  // A conversa viva muda antes de a fila digitar: nada é escrito e o recado some (sem ficar retido).
  m.s.estado.sessionId = "conversa-trocada-0000";
  m.s.conversaAberta = "conversa-trocada-0000";
  soltar();
  await esperarAte(() => !m.s.pendentesDaFila().some(eRecado), 10_000, "o recado ser descartado");
  await dormir(1_500);
  assert.equal(recados().length, antes, "o recado nunca chegou ao CLI");
  assert.equal(m.s.retidos.some(eRecado), false);
  encerrar(m);
});

test("boot depois de morte abrupta (SIGKILL, OOM): o turno aberto com o mesmo sessionId vira UM recado", async () => {
  const antes = recados().length;
  const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false });
  assert.deepEqual(entradasDe(m)[0].argv.slice(0, 2), ["--resume", SID_BOOT]);
  await esperarAte(() => recados().length === antes + 1, 20_000, "o recado do boot");
  await dormir(1_500);
  assert.equal(recados().length, antes + 1);
  assert.equal(recados().at(-1), recadoDeConferencia(), "o boot só manda conferir e perguntar, nunca continuar");
  encerrar(m);
});

test("boot: recado retido (entrega incerta) fica retido e não se cria outro; retido antigo de outro pedido não bloqueia o recado de conferência", async () => {
  // Parte 1: o recado do runner anterior voltou como incerto.
  const antes = recados().length;
  const gravarRetidos = (id: string, itens: Array<Record<string, unknown>>): void => {
    gravarFila(caminhoDaFila(path.join(amb.estado, id), id), itens as never, "t");
  };
  const idA = `vida-retido-${Date.now()}`;
  gravarRetidos(idA, [{ texto: recadoDeRetomada(false), em: Date.now(), id: "ae123456", digitado: true }]);
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const a = await montar("claude", {}, {
    idFixo: idA, sessionId: SID_BOOT,
    vidaJson: { sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [Date.now() - 1_000], retomadaEmCurso: true, recadoId: "ae123456", recadoEstado: "na_fila" },
  });
  assert.equal(a.s.retidos.some((i) => i.id === "ae123456"), true, "o recado incerto segue retido");
  await a.s.subir("retomar");
  await esperarAte(() => a.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes, "nenhum segundo recado");
  assert.equal(a.s.retidos.some((i) => i.id === "ae123456"), true);
  encerrar(a);
  // Parte 2: um retido antigo qualquer não impede o recado de conferência do trabalho em aberto.
  const idB = `vida-retido-b-${Date.now()}`;
  gravarRetidos(idB, [{ texto: "mensagem antiga da pessoa", em: Date.now() - 60_000, id: "ce123456", incerto: true }]);
  const b = await montar("claude", {}, {
    idFixo: idB, sessionId: SID_BOOT,
    vidaJson: { sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false },
  });
  await b.s.subir("retomar");
  await esperarAte(() => recados().length === antes + 1, 20_000, "o recado de conferência apesar do retido antigo");
  assert.equal(b.s.retidos.some((i) => i.id === "ce123456"), true, "o retido antigo continua guardado");
  encerrar(b);
});

test("boot: sessionId diferente (a conversa é outra) não deixa recado e limpa a marca", async () => {
  const antes = recados().length;
  const m = await bootarComArquivo({ sessionId: "99999999-9999-4999-8999-999999999999", em: Date.now(), esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false });
  await dormir(7_500);
  assert.equal(recados().length, antes);
  assert.equal(lerArquivo(m).sessionId, null);
  encerrar(m);
});

test("boot: se a retomada anterior foi a interrompida, sobe mas não reinjeta", async () => {
  const antes = recados().length;
  const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now(), esperandoPessoa: false, reinicios: [], retomadas: [Date.now() - 1_000], retomadaEmCurso: true });
  await dormir(7_500);
  assert.equal(recados().length, antes);
  assert.equal(lerArquivo(m).retomadaEmCurso, false);
  encerrar(m);
});

test("SIGTERM (parada limpa do serviço) apaga o turno aberto: o boot seguinte não é queda e não deixa recado", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const sid = m.s.estado.sessionId!;
  assert.equal(lerArquivo(m).sessionId, sid);
  m.vida.aoDesligarOServico(); // é o que o desligar() do index.ts faz antes de pararTodas
  m.s.parar("sinal SIGTERM");
  m.vida.depoisDePararTudo();
  assert.equal(lerArquivo(m).sessionId, null);
  const m2 = await montar("claude", {}, { idFixo: m.id, sessionId: sid });
  await m2.s.subir("retomar");
  await esperarAte(() => m2.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m2);
});

test("SIGTERM com o recado na fila: depois de parar tudo o recado sai da fila e do arquivo, e o boot seguinte não o devolve", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const sid = m.s.estado.sessionId!;
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado entrar na fila, sem ser digitado");
  m.vida.aoDesligarOServico();
  m.s.parar("sinal SIGTERM");
  m.vida.depoisDePararTudo();
  soltar();
  assert.equal(m.s.pendentesDaFila().some(eRecado), false, "fora da fila");
  assert.equal(m.s.retidos.some(eRecado), false, "fora dos retidos");
  assert.equal(lerArquivo(m).recadoId, null);
  const antesDoBoot = recados().length;
  const m2 = await montar("claude", {}, { idFixo: m.id, sessionId: sid });
  await m2.s.subir("retomar");
  await esperarAte(() => m2.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antesDoBoot, "o boot seguinte não entregou o recado");
  assert.equal(recados().length, antes, "e nenhum recado chegou ao CLI");
  encerrar(m2);
});

test("botão Parar com o PTY congelado: o turno fecha na hora e a queda seguinte não deixa recado", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  process.kill(pid(m), "SIGSTOP");
  const r = m.s.interromper();
  assert.equal(r.ok, true, "o Esc foi aceito");
  assert.equal(turnoAberto(m), null, "quem mandou parar não quer que continue");
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2, 10_000, "o reinício");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
});

test("/compact com a sessão ociosa não abre turno (PreCompact e SessionStart não são trabalho da pessoa)", async () => {
  const m = await subirClaude();
  m.hook("PreCompact");
  assert.equal(m.s.estado.status, "working");
  assert.equal(turnoAberto(m), null);
  m.hook("SessionStart", { source: "compact" });
  assert.equal(turnoAberto(m), null);
  encerrar(m);
});

test("/compact no meio de um turno aberto: o turno continua aberto", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  const sid = m.s.estado.sessionId;
  assert.equal(turnoAberto(m), sid);
  m.hook("PreCompact");
  assert.equal(turnoAberto(m), sid);
  encerrar(m);
});

test("Codex request_user_input: a resposta (PostToolUse do rollout) encerra a espera e a sonda volta a valer", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("PreToolUse", { toolName: "request_user_input", toolUseId: "t-q" });
  assert.equal(m.s.estado.currentTool, "request_user_input");
  assert.equal(lerArquivo(m).esperandoPessoa, true);
  m.hook("PostToolUse", { toolUseId: "outra-ferramenta" });
  assert.equal(m.s.estado.currentTool, "request_user_input", "o resultado de outra ferramenta não encerra a espera pela pessoa");
  assert.equal(lerArquivo(m).esperandoPessoa, true);
  m.hook("PostToolUse", { toolUseId: "t-q" });
  assert.equal(m.s.estado.currentTool, null);
  assert.equal(lerArquivo(m).esperandoPessoa, false);
  process.kill(pid(m), "SIGSTOP");
  await esperarAte(() => m.vida.sondas >= 1, 10_000, "a sonda voltar a valer");
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("boot: recado reservado que não chegou à fila (o runner morreu entre as duas gravações) não é injetado de novo", async () => {
  const antes = recados().length;
  const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [Date.now() - 1_000], retomadaEmCurso: true, recadoId: "res12345", recadoEstado: "reservado" });
  await dormir(7_500);
  assert.equal(recados().length, antes);
  assert.equal(lerArquivo(m).sessionId, null);
  assert.equal(lerArquivo(m).recadoId, null);
  encerrar(m);
});

test("'desistiu' por congelado com o PTY vivo: um evento do agente (hook) sem byte no terminal também desfaz o 'desistiu'", async () => {
  const antes = recados().length;
  const agora = Date.now();
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [agora - 3_000, agora - 2_000, agora - 1_000], retomadas: [], retomadaEmCurso: false } });
  m.hook("UserPromptSubmit");
  process.kill(pid(m), "SIGSTOP");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 12_000, "desistir do congelado");
  await dormir(20);
  m.hook("PreToolUse", { toolName: "Bash", toolUseId: "t-vivo" });
  await esperarAte(() => vida(m) === null, 5_000, "a vida voltar a null");
  assert.equal(entradasDe(m).length, 1);
  assert.equal(recados().length, antes);
  process.kill(pid(m), "SIGCONT");
  encerrar(m);
});

test("Parar fecha o turno e um evento atrasado do mesmo trabalho não o reabre; só um prompt novo", async () => {
  const m = await subirClaude();
  await trabalhar(m);
  assert.equal(m.s.interromper().ok, true);
  assert.equal(turnoAberto(m), null);
  m.hook("PreToolUse", { toolName: "Bash", toolUseId: "atrasado" });
  assert.equal(turnoAberto(m), null, "o evento atrasado não reabre o turno cancelado");
  m.hook("UserPromptSubmit");
  assert.equal(turnoAberto(m), m.s.estado.sessionId, "um prompt novo abre outro turno");
  encerrar(m);
});

test("Stop real persiste stopEm (o boot depois da morte do runner não manda continuar); StopBloqueado o desfaz", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("Stop");
  assert.equal(typeof lerArquivo(m).stopEm, "number");
  m.hook("StopBloqueado");
  assert.equal(lerArquivo(m).stopEm, null);
  encerrar(m);
  const antes = recados().length;
  const m2 = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, stopEm: Date.now() - 500 });
  await dormir(7_500);
  assert.equal(recados().length, antes);
  assert.equal(lerArquivo(m2).sessionId, null);
  encerrar(m2);
});

test("queda logo depois de um Stop real não deixa recado; logo depois do fim de um /compact automático deixa", async () => {
  const antes = recados().length;
  const a = await subirClaude();
  a.hook("UserPromptSubmit");
  a.hook("Stop");
  matar(a, "SIGKILL");
  await esperarAte(() => entradasDe(a).length === 2, 10_000, "o reinício");
  await esperarAte(() => a.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes, "o turno tinha acabado");
  encerrar(a);
  const b = await subirClaude();
  b.hook("UserPromptSubmit");
  b.hook("PreCompact");
  b.hook("SessionStart", { source: "compact" });
  matar(b, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado do trabalho que a compactação interrompeu");
  encerrar(b);
});

test("diálogo de bypass recusado (o CLI sai com código 1): é parada pedida, não reinicia", async () => {
  const m = await subirClaude();
  m.s.mudar({ status: "errored", statusReason: "runner:dialogo-bypass" });
  process.kill(pid(m), "SIGUSR2");
  await esperarAte(() => m.s.proc === null, 8_000, "o CLI sair");
  await dormir(1_500);
  assert.equal(entradasDe(m).length, 1, "nenhum novo spawn");
  assert.equal(vida(m), null);
  encerrar(m);
});

test("diálogo de bypass recusado numa sessão RETOMADA (saída precoce de --resume): é parada pedida, não abre sessão nova", async () => {
  const a = await subirClaude();
  const sid = a.s.estado.sessionId!;
  encerrar(a);
  const antes = entradasDe(a).length;
  const m = await montar("claude", {}, { idFixo: a.id, sessionId: sid });
  await m.s.subir("retomar");
  // O falso só trata o SIGUSR2 (sai com código 3) depois de subir; antes disso o sinal o mata.
  await esperarAte(() => m.s.estado.status === "idle", 8_000, "o CLI retomado ficar ocioso");
  assert.notEqual(m.s.retomando, null, "é uma retomada recém-aberta");
  const spawns = antes + 1;
  m.s.mudar({ status: "errored", statusReason: "runner:dialogo-bypass" });
  process.kill(pid(m), "SIGUSR2");
  await esperarAte(() => m.s.proc === null, 8_000, "o CLI sair");
  await dormir(2_500);
  assert.equal(entradasDe(m).length, spawns, "nenhuma sessão nova depois da recusa");
  assert.equal(m.s.estado.sessionId, sid, "a conversa escolhida continua a mesma");
  assert.equal(vida(m), null);
  encerrar(m);
});

test("boot: duas falhas de subida seguidas não transformam o recado de conferência em ordem de continuar", async () => {
  const antes = recados().length;
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const m = await montar("claude", {}, {
    sessionId: SID_BOOT,
    vidaJson: { sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false },
  });
  m.s.mudar({ status: "errored", statusReason: "runner:spawn-falhou" });
  await esperarAte(() => vida(m)?.situacao === "esperando", 3_000, "a primeira espera");
  m.s.mudar({ status: "errored", statusReason: "runner:spawn-falhou", error: "de novo" });
  await esperarAte(() => m.s.proc !== null && m.s.estado.status === "idle", 10_000, "a subida depois das duas falhas");
  await esperarAte(() => recados().length === antes + 1, 20_000, "o recado");
  assert.equal(recados().at(-1), recadoDeConferencia());
  encerrar(m);
});

test("Esc ou Ctrl+C digitado no terminal durante o trabalho fecha o turno; texto comum, pergunta aberta e Esc fora de trabalho não", async () => {
  const a = await subirClaude();
  await trabalhar(a);
  a.s.escrever("uma letra qualquer");
  assert.ok(turnoAberto(a), "texto comum não fecha");
  a.s.escrever("\x1b");
  assert.equal(turnoAberto(a), null, "Esc sozinho durante o trabalho fecha o turno");
  encerrar(a);
  const b = await subirClaude();
  await trabalhar(b);
  b.s.escrever("\x03");
  assert.equal(turnoAberto(b), null, "Ctrl+C durante o trabalho fecha o turno");
  encerrar(b);
  const c = await subirClaude();
  c.hook("UserPromptSubmit");
  c.hook("PreToolUse", { toolName: "request_user_input", toolUseId: "q9" });
  assert.ok(turnoAberto(c));
  c.s.escrever("\x1b");
  assert.ok(turnoAberto(c), "com pergunta aberta o Esc é do cartão, não um pedido de parar");
  encerrar(c);
});

test("retido antigo: um pedido novo aceito desvincula o recado retido, e a queda seguinte deixa o recado", async () => {
  const antes = recados().length;
  const id = `vida-retido-c-${Date.now()}`;
  gravarFila(caminhoDaFila(path.join(amb.estado, id), id), [{ texto: recadoDeRetomada(false), em: Date.now(), id: "ae123456", digitado: true }] as never, "t");
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const m = await montar("claude", {}, {
    idFixo: id, sessionId: SID_BOOT,
    vidaJson: { sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [Date.now() - 1_000], retomadaEmCurso: true, recadoId: "ae123456", recadoEstado: "na_fila" },
  });
  process.env.FAKE_TURN_MS = "600000";
  try {
    await m.s.subir("retomar");
  } finally {
    delete process.env.FAKE_TURN_MS;
  }
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await trabalhar(m, "trabalho novo");
  assert.equal(lerArquivo(m).recadoId, null, "o pedido novo desvinculou o recado retido");
  assert.equal(m.s.retidos.some((i) => i.id === "ae123456"), true, "o item segue guardado");
  matar(m, "SIGKILL");
  await esperarAte(() => recados().length === antes + 1, 25_000, "o recado da queda posterior");
  encerrar(m);
});

test("troca de conta: pararEEsperar sem PTY invalida a geração (a subida em curso não cria um PTY com a escolha antiga)", async () => {
  const m = await montar("claude");
  const g = m.s.geracao;
  assert.equal(await m.s.pararEEsperar("troca de provedor"), true);
  assert.equal(m.s.geracao, g + 1);
  encerrar(m);
});

test("parada explícita SEM PTY (durante a espera do reinício) fecha o turno e o recado; o Reiniciar da API não", async () => {
  const antes = recados().length;
  const m = await subirClaude({ esperasMs: [1_500, 1_500, 1_500] });
  await trabalhar(m);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  assert.ok(turnoAberto(m), "o turno ainda está aberto na espera");
  m.s.parar("remove pedido por API");
  assert.equal(turnoAberto(m), null, "quem mandou parar não quer que continue");
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes);
  encerrar(m);
  const b = await subirClaude({ esperasMs: [1_500, 1_500, 1_500] });
  await trabalhar(b);
  matar(b, "SIGKILL");
  await esperarAte(() => vida(b)?.situacao === "esperando", 5_000);
  b.s.parar("reinicio pedido por API");
  assert.ok(turnoAberto(b), "o Reiniciar mantém o turno: a pessoa quer a sessão de volta, com o recado");
  encerrar(b);
});

test("troca de conversa por dentro (/resume): o recado da conversa anterior sai da fila e o turno é limpo", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado ficar na fila");
  m.hook("SessionStart", { sessionId: "77777777-7777-4777-8777-777777777777", source: "resume" });
  assert.equal(m.s.pendentesDaFila().some(eRecado), false, "o recado era da outra conversa");
  assert.equal(turnoAberto(m), null);
  soltar();
  await dormir(2_000);
  assert.equal(recados().length, antes);
  encerrar(m);
});

test("gravação que falhou não passa por feita: o tick grava de novo quando o disco volta", async () => {
  const id = `vida-regrava-${Date.now()}`;
  const arq = path.join(amb.estado, id, "vida.json");
  fs.mkdirSync(arq, { recursive: true });
  const m = await subirClaude({}, { idFixo: id });
  m.hook("UserPromptSubmit");
  const sid = m.s.estado.sessionId;
  fs.rmSync(arq, { recursive: true, force: true });
  await esperarAte(() => fs.existsSync(arq) && !fs.statSync(arq).isDirectory(), 5_000, "o tick regravar o arquivo");
  assert.equal(lerArquivo(m).sessionId, sid);
  encerrar(m);
});

test("Codex: uma segunda ferramenta no meio não desfaz a pergunta aberta (por call_id) até o resultado do mesmo id", async () => {
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  m.hook("PreToolUse", { toolName: "request_user_input", toolUseId: "q1" });
  m.hook("PreToolUse", { toolName: "shell", toolUseId: "s1" });
  assert.equal(lerArquivo(m).esperandoPessoa, true, "a pergunta q1 continua aberta");
  m.hook("PostToolUse", { toolUseId: "s1" });
  assert.equal(lerArquivo(m).esperandoPessoa, true, "o resultado de outra ferramenta não responde a pergunta");
  m.hook("PostToolUse", { toolUseId: "q1" });
  assert.equal(lerArquivo(m).esperandoPessoa, false);
  encerrar(m);
});

test("contador de reinícios que não grava: não sobe outro processo e desiste com a causa", async () => {
  const id = `vida-contador-${Date.now()}`;
  fs.mkdirSync(path.join(amb.estado, id, "vida.json"), { recursive: true });
  const m = await subirClaude({}, { idFixo: id });
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 10_000, "desistir sem o contador gravado");
  assert.equal(vida(m)?.motivo, "sem_gravar");
  await dormir(1_500);
  assert.equal(entradasDe(m).length, 1, "nenhum segundo spawn");
  encerrar(m);
});

test("boot: o recado que voltou do disco sai da fila mesmo assim, e com DGCLAW_AUTO_RECOVERY=off a vida não deixa outro", async () => {
  const antes = recados().length;
  const m = await subirClaude();
  await trabalhar(m);
  const sid = m.s.estado.sessionId!;
  const soltar = segurarDigitacao(m);
  matar(m, "SIGKILL");
  await esperarAte(() => m.s.pendentesDaFila().some(eRecado), 10_000, "o recado na fila");
  const vidaJson = lerArquivo(m);
  encerrar(m);
  soltar();
  // O dono desligou a recuperação entre a queda do runner e o boot.
  fs.mkdirSync(path.join(amb.raiz, `casa-${m.id}`, ".dgclaw"), { recursive: true });
  fs.writeFileSync(path.join(amb.raiz, `casa-${m.id}`, ".dgclaw", "config.sh"), "DGCLAW_AUTO_RECOVERY=off\n");
  const m2 = await montar("claude", {}, { idFixo: m.id, sessionId: sid, vidaJson });
  assert.equal(m2.s.pendentesDaFila().some(eRecado), false, "o recado do disco foi tirado da fila no boot");
  await m2.s.subir("retomar");
  await esperarAte(() => m2.s.estado.status === "idle", 8_000);
  await dormir(7_500);
  assert.equal(recados().length, antes, "off: nada é reinjetado");
  encerrar(m2);
  fs.rmSync(path.join(amb.raiz, `casa-${m.id}`, ".dgclaw", "config.sh"), { force: true });
});

// ---------------------------------------------------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------------------------------------------------

test("Codex: queda por sinal reinicia com 'codex resume <uuid>' e deixa UM recado", async () => {
  const antes = recados().length;
  const { m, uuid } = await subirCodexTrabalhando();
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000);
  assert.equal(vida(m)?.sinal, 9);
  await esperarAte(() => entradasDe(m, "codex").length === 2, 10_000, "o Codex reabrir");
  assert.deepEqual(entradasDe(m, "codex")[1].argv.slice(0, 2), ["resume", uuid]);
  assert.equal(m.s.estado.sessionId, uuid);
  await esperarAte(() => recados().length === antes + 1, 25_000, "o recado chegar ao Codex");
  await dormir(1_500);
  assert.equal(recados().length, antes + 1);
  encerrar(m);
});

test("Codex: congelado (SIGSTOP) é detectado pela sonda, reiniciado com resume e a ferramenta longa que responde não é", async () => {
  {
    // Responde à sonda: nada de reinício.
    const a = await subirCodexTrabalhando();
    await esperarAte(() => a.m.vida.sondas >= 3, 8_000, "as sondas saírem");
    assert.equal(entradasDe(a.m, "codex").length, 1);
    assert.equal(vida(a.m), null);
    // Congelado: não responde nada.
    process.kill(pid(a.m), "SIGSTOP");
    await esperarAte(() => entradasDe(a.m, "codex").length === 2, 15_000, "o reinício do Codex congelado");
    assert.deepEqual(entradasDe(a.m, "codex")[1].argv.slice(0, 2), ["resume", a.uuid]);
    encerrar(a.m);
  }
});

test("DGCLAW_AUTO_RECOVERY: atribuição ou source dentro de ramo, função, bloco, linha composta ou heredoc é inconclusivo e vale desligado; o topo simples segue valendo", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vida-estrutura-"));
  try {
    fs.mkdirSync(path.join(cwd, ".dgclaw"));
    const cfg = path.join(cwd, ".dgclaw", "config.sh");
    const base = path.join(cwd, "base.sh");
    fs.writeFileSync(base, "export OUTRA=1\n");
    const vale = (conteudo: string): boolean => {
      fs.writeFileSync(cfg, conteudo);
      return autoRecoveryDesligado(cwd, "t");
    };
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nif false; then export DGCLAW_AUTO_RECOVERY=on; fi\n"), true, "o caso do Codex: off no topo e on num if que não roda");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nif false\nthen\n  export DGCLAW_AUTO_RECOVERY=on\nfi\n"), true, "if em várias linhas");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\ncase x in\n  y) DGCLAW_AUTO_RECOVERY=on ;;\nesac\n"), true, "case");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nligar() {\n  DGCLAW_AUTO_RECOVERY=on\n}\n"), true, "função");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\n( DGCLAW_AUTO_RECOVERY=on )\n"), true, "subshell");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\n{ DGCLAW_AUTO_RECOVERY=on; }\n"), true, "bloco");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nfalse && export DGCLAW_AUTO_RECOVERY=on\n"), true, "&&");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\ntrue || DGCLAW_AUTO_RECOVERY=on\n"), true, "||");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nX=1; DGCLAW_AUTO_RECOVERY=on\n"), true, "; seguido de outra coisa");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\ncat <<EOF\nDGCLAW_AUTO_RECOVERY=on\nEOF\n"), true, "heredoc");
    assert.equal(vale(`DGCLAW_AUTO_RECOVERY=off\nif false; then source "${base}"; fi\n`), true, "source dentro de if");
    assert.equal(vale(`DGCLAW_AUTO_RECOVERY=off\ntrue && source "${base}"\n`), true, "source com &&");
    assert.equal(vale(`DGCLAW_AUTO_RECOVERY=off\nincluir() {\n  . "${base}"\n}\n`), true, "source em função");
    // Include com curinga, til ou caminho que não existe: o shell resolveria (ou falharia), o runner não sabe.
    fs.writeFileSync(path.join(cwd, "recuperacao1.sh"), "export DGCLAW_AUTO_RECOVERY=off\n");
    assert.equal(vale(`source ${cwd}/recuperacao*.sh\n`), true, "curinga que casa com um arquivo que desliga");
    assert.equal(vale(`source ${cwd}/recuperacao?.sh\n`), true, "curinga ?");
    assert.equal(vale(`source ${cwd}/recuperacao[0-9].sh\n`), true, "curinga [");
    assert.equal(vale(`source ~/config.sh\n`), true, "til");
    assert.equal(vale(`source ${cwd}/nao-existe.sh\n`), true, "caminho que não existe");
    assert.equal(vale(`source "${cwd}/recuperacao1.sh"\n`), true, "caminho literal que existe e desliga");
    assert.equal(vale(`source "${base}"\n`), false, "caminho literal que existe e não mexe na variável");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=on cmd\n"), true, "prefixo de comando não define a variável do shell");
    // O que é simples no topo continua valendo, nos dois sentidos, e o que não toca na variável dentro de bloco não atrapalha.
    // O config.sh que o instalador gera (scripts/install-core.sh), com a linha da mesa ligada, passa na lista branca.
    const gerado = (padrao: string) => `# Config da camada DG Claw de Ana (ana). Gerado por /dgclaw:setup.
# Herda tudo do config de base (DGCLAW_*, TELEGRAM_STATE_DIR, BUN_BIN_DIR, IS_SANDBOX).
source "${base}"

export DGCLAW_SLUG="ana"
export DGCLAW_NAME="Ana"
export DGCLAW_OWNER="Dono"
export DGCLAW_OWNER_TELEGRAM_ID="123"
export DGCLAW_WORKSPACE="\${DGCLAW_WORKSPACE:-/srv/ana}"
export DGCLAW_PLUGIN_ROOT="\${DGCLAW_WORKSPACE}/.dgclaw/plugin"
export DGCLAW_PERSONA_DIR="\${DGCLAW_WORKSPACE}/persona"
# Auto-recovery (Modulo 4): watchdog (ressuscita a sessao viva) + auto-compact (compacta o
# e troca pra "off" aqui se o dono recusar. off = os crons viram no-op puro (so observam/logam).
export DGCLAW_AUTO_RECOVERY="\${DGCLAW_AUTO_RECOVERY:-${padrao}}"
# Pra trocar: mude aqui e reinicie o servico. Vazio ("") = usa o modelo padrao da conta.
export DGCLAW_MODEL="\${DGCLAW_MODEL:-opus}"
export DGCLAW_TZ="\${DGCLAW_TZ:-America/Sao_Paulo}"
#   export DGCLAW_MESA_URL="http://127.0.0.1:4045/api/v1/tarefas"
export DGCLAW_MESA_URL="http://127.0.0.1:4045/api/v1/tarefas"
export DGCLAW_MESA_KEY="chave-de-teste"
`;
    assert.equal(vale(gerado("on")), false, "o config gerado passa na lista branca e fica ligado");
    assert.equal(vale(gerado("off")), true, "e o off do wizard vale");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\n"), true);
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nexport DGCLAW_AUTO_RECOVERY=on\n"), false);
    assert.equal(vale(`source "${base}"\nexport DGCLAW_AUTO_RECOVERY="\${DGCLAW_AUTO_RECOVERY:-on}"\n`), false);
    assert.equal(vale("if true; then echo oi; fi\nDGCLAW_AUTO_RECOVERY=off\n"), true, "arquivo que menciona a variável só aceita linhas simples");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=on\nif true; then echo oi; fi\n"), true, "o if depois do on também é inconclusivo: desligado, nunca ligado por engano");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\n  if false\n  then\n    DGCLAW_AUTO_RECOVERY=on\n  fi\n"), true, "if indentado");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\n\tif false; then\n\t\texport DGCLAW_AUTO_RECOVERY=on\n\tfi\n"), true, "if com tabulação");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nX=$(echo oi)\n"), true, "substituição de comando");
    assert.equal(vale("DGCLAW_AUTO_RECOVERY=off\nX=`echo oi`\n"), true, "crase");
    assert.equal(vale("OUTRA=1\nOUTRO=2\n"), false, "arquivo que não menciona a variável e não inclui nada segue como antes");
    assert.equal(vale("if true; then echo oi; fi\n"), false, "idem, mesmo com estrutura");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("retomada: Parar durante a espera do reinício (sem PTY) responde sucesso, cancela o reinício e a retomada, e nada é injetado", async () => {
  const antes = recados().length;
  const m = await subirClaude({ esperasMs: [1_500, 1_500, 1_500] });
  await trabalhar(m);
  matar(m, "SIGUSR2");
  await esperarAte(() => vida(m)?.situacao === "esperando", 5_000, "a vida entrar em esperando");
  const r = m.s.interromper();
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.cancelou, "a retomada automática");
  assert.equal(m.s.retomadaCancelada, true, "a próxima mensagem do dono pode acordar a principal");
  assert.equal(lerArquivo(m).sessionId, null, "o cancelamento já está gravado no vida.json antes de a rota responder");
  assert.equal(lerArquivo(m).retomadaEmCurso, false);
  await dormir(4_000);
  assert.equal(m.s.proc, null, "o temporizador do reinício não subiu o terminal");
  assert.equal(entradasDe(m).length, 1);
  assert.equal(recados().length, antes, "nenhum recado foi injetado");
  await m.s.subir("retomar");
  assert.equal(m.s.retomadaCancelada, false, "a subida desfaz a marca");
  encerrar(m);
});

// ---------------------------------------------------------------------------------------------------------------------
// O teto de tentativas seguidas sem turno concluído (`seguidas`): sobrevive a reinícios espaçados e ao runner reiniciado.
// O defeito do Hermes: o contador era apagado a cada partida, ou valia só numa janela, e nunca disparava.
// ---------------------------------------------------------------------------------------------------------------------

const QUARENTA_MIN = 40 * 60_000;
/** Um relógio que só anda quando o teste manda: as quedas "espaçadas" acontecem em segundos de verdade, mas minutos para a vida. */
function relogioControlado(): { agora: () => number; avancar(ms: number): void } {
  let t = Date.now();
  return { agora: () => t, avancar: (ms) => void (t += ms) };
}
const seguidasNoArquivo = (m: Montada): number => lerArquivo(m).seguidas;

test("seguidas: quedas a cada 40 minutos (a janela de 30 minutos nunca as junta) param no teto de 5, com o motivo sem_progresso", async () => {
  const rel = relogioControlado();
  const m = await subirClaude({ agora: rel.agora });
  for (let k = 1; k <= 5; k++) {
    await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, `idle antes da queda ${k}`);
    rel.avancar(QUARENTA_MIN);
    matar(m, "SIGKILL");
    await esperarAte(() => entradasDe(m).length === k + 1, 8_000, `o reinício ${k}`);
    assert.equal(seguidasNoArquivo(m), k, "a conta está no disco antes de a conversa subir");
  }
  await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, "idle antes da queda 6");
  rel.avancar(QUARENTA_MIN);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir no teto de seguidas");
  assert.equal(vida(m)?.motivo, "sem_progresso");
  assert.equal(vida(m)?.tentativas, 5);
  await dormir(1_000);
  assert.equal(entradasDe(m).length, 6, "nenhuma tentativa depois do teto");
  assert.equal(seguidasNoArquivo(m), 5);
  encerrar(m);
});

test("seguidas: o mesmo teto vale com o runner reiniciado (a vida recriada do arquivo) entre as quedas", async () => {
  const rel = relogioControlado();
  const id = `vida-seguidas-runner-${Date.now()}`;
  logarClaude(amb);
  let sid: string | undefined;
  let m!: Montada;
  for (let k = 1; k <= 5; k++) {
    if (k === 1) {
      m = await subirClaude({ agora: rel.agora }, { idFixo: id });
      sid = m.s.estado.sessionId!;
    } else {
      gravarTranscriptDoClaude(sid!);
      m = await montar("claude", { agora: rel.agora }, { idFixo: id, sessionId: sid });
      assert.equal(m.vida.podeSubirNoBoot, true);
      await m.s.subir("retomar");
    }
    await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, `idle da partida ${k}`);
    const antes = entradasDe(m).length;
    rel.avancar(QUARENTA_MIN);
    matar(m, "SIGKILL");
    await esperarAte(() => entradasDe(m).length === antes + 1, 8_000, `o reinício da partida ${k}`);
    assert.equal(seguidasNoArquivo(m), k);
    // O runner morre aqui: a vida e a sessão somem, o arquivo fica.
    m.vida.desligar();
    m.s.parar("o runner morreu");
  }
  gravarTranscriptDoClaude(sid!);
  m = await montar("claude", { agora: rel.agora }, { idFixo: id, sessionId: sid });
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, "idle da partida 6");
  const antes = entradasDe(m).length;
  rel.avancar(QUARENTA_MIN);
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir no teto, com o contador vindo do arquivo");
  assert.equal(vida(m)?.motivo, "sem_progresso");
  await dormir(1_000);
  assert.equal(entradasDe(m).length, antes, "nenhuma tentativa depois do teto");
  encerrar(m);
});

test("seguidas: partida do runner com turno aberto soma 1 antes de subir; no teto não sobe, publica desistiu, e a pessoa sobe a conversa", async () => {
  const antes = recados().length;
  for (let k = 0; k < 5; k++) {
    const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: k });
    assert.equal(m.vida.podeSubirNoBoot, true);
    assert.equal(seguidasNoArquivo(m), k + 1, `a partida ${k + 1} foi contada`);
    encerrar(m);
  }
  // A sexta partida com turno aberto: o teto foi atingido.
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const m = await montar("claude", {}, { sessionId: SID_BOOT, vidaJson: { sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 5 } });
  assert.equal(m.vida.podeSubirNoBoot, false);
  assert.equal(vida(m)?.situacao, "desistiu");
  assert.equal(vida(m)?.motivo, "sem_progresso");
  assert.equal(entradasDe(m).length, 0, "nenhum CLI subiu");
  assert.equal(seguidasNoArquivo(m), 5, "no teto não soma de novo");
  assert.equal(lerArquivo(m).sessionId, SID_BOOT, "o turno aberto fica como estava");
  // A mensagem da pessoa (ou o Reiniciar) sobe a conversa: o runner de fora acorda a sessão, e a vida sai de desistiu.
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle", 8_000, "a conversa subir por pedido da pessoa");
  assert.equal(vida(m), null);
  assert.equal(entradasDe(m).length, 1);
  assert.equal(seguidasNoArquivo(m), 5, "subir por pedido da pessoa não zera");
  assert.equal(recados().length, antes, "nenhum recado foi deixado nas partidas bloqueadas");
  encerrar(m);
});

test("seguidas: partida cujo turno só esperava a confirmação do Stop (stopEm) não soma", async () => {
  const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, stopEm: Date.now() - 2_000, seguidas: 2 });
  assert.equal(seguidasNoArquivo(m), 2);
  encerrar(m);
});

test("seguidas: partida com turno aberto e a contagem que não grava: a conversa não sobe sozinha e a causa é sem_gravar", async () => {
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const original = fs.renameSync;
  fs.renameSync = () => {
    throw new Error("disco cheio simulado");
  };
  let m: Montada;
  try {
    m = await montar("claude", {}, { sessionId: SID_BOOT, vidaJson: { sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 1 } });
  } finally {
    fs.renameSync = original;
  }
  assert.equal(m.vida.podeSubirNoBoot, false);
  assert.equal(vida(m)?.situacao, "desistiu");
  assert.equal(vida(m)?.motivo, "sem_gravar");
  assert.equal(entradasDe(m).length, 0);
  encerrar(m);
});

test("seguidas: arquivo antigo, sem o campo, vale 0", async () => {
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false } });
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2, 8_000, "o reinício");
  assert.equal(seguidasNoArquivo(m), 1);
  encerrar(m);
});

test("seguidas: um turno concluído no meio zera a contagem (Claude)", async () => {
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 3 } });
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2 && m.s.estado.status === "idle", 8_000, "o reinício ocioso");
  assert.equal(seguidasNoArquivo(m), 4);
  await m.s.digitarEEnviar("trabalho curto");
  await esperarAte(() => seguidasNoArquivo(m) === 0, 20_000, "o turno terminar e zerar a contagem");
  encerrar(m);
});

test("seguidas: um turno concluído no meio zera a contagem (Codex, pelo turno do recado de retomada)", async () => {
  logarCodex(amb);
  const m = await montar("codex", {}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 3 } });
  process.env.FAKE_TURN_MS = "600000";
  try {
    await m.s.subir("nova");
    await esperarAte(() => m.s.estado.status === "idle", 8_000, "o Codex falso ficar ocioso");
    await m.s.digitarEEnviar("tarefa longa do codex");
    await esperarAte(() => m.s.estado.status === "working" && m.s.estado.sessionId !== null, 8_000, "o turno do Codex abrir");
  } finally {
    delete process.env.FAKE_TURN_MS;
  }
  const antes = recados().length;
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m, "codex").length === 2, 8_000, "o reinício do Codex");
  assert.equal(seguidasNoArquivo(m), 4);
  await esperarAte(() => recados().length === antes + 1, 30_000, "o recado de retomada");
  await esperarAte(() => seguidasNoArquivo(m) === 0, 30_000, "o turno do recado terminar e zerar a contagem");
  encerrar(m);
});

test("seguidas: o turno do recado de conferência (que só pergunta ao dono) não zera a contagem", async () => {
  const antes = recados().length;
  gravarTranscriptDoClaude(SID_BOOT);
  logarClaude(amb);
  const m = await montar("claude", {}, {
    sessionId: SID_BOOT,
    vidaJson: { sessionId: SID_BOOT, em: Date.now() - 1_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 2 },
  });
  await m.s.subir("retomar");
  await esperarAte(() => recados().length === antes + 1, 20_000, "o recado de conferência");
  assert.equal(recados().at(-1), recadoDeConferencia());
  assert.equal(seguidasNoArquivo(m), 3, "a partida com turno aberto somou 1");
  // O turno do recado termina (Stop real confirmado pelo idle): o trabalho de verdade não foi concluído, então nada zera.
  await esperarAte(() => m.s.estado.status === "working", 8_000, "o turno do recado abrir");
  await esperarAte(() => m.s.estado.status === "idle", 20_000, "o turno do recado terminar");
  await dormir(1_500);
  assert.equal(seguidasNoArquivo(m), 3, "o turno de conferência não zera");
  // Um trabalho de verdade depois dele zera.
  await m.s.digitarEEnviar("trabalho curto");
  await esperarAte(() => seguidasNoArquivo(m) === 0, 20_000, "o trabalho de verdade zerar a contagem");
  encerrar(m);
});

test("seguidas: desligamento limpo (SIGTERM) entre as quedas não soma e não zera", async () => {
  const id = `vida-seguidas-sigterm-${Date.now()}`;
  const m = await subirClaude({}, { idFixo: id });
  const sid = m.s.estado.sessionId!;
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 2 && m.s.estado.status === "idle", 8_000, "o primeiro reinício");
  assert.equal(seguidasNoArquivo(m), 1);
  m.vida.aoDesligarOServico();
  m.s.parar("sinal SIGTERM");
  m.vida.depoisDePararTudo();
  assert.equal(seguidasNoArquivo(m), 1, "o SIGTERM não mexeu na contagem");
  gravarTranscriptDoClaude(sid);
  const m2 = await montar("claude", {}, { idFixo: id, sessionId: sid });
  assert.equal(m2.vida.podeSubirNoBoot, true);
  assert.equal(seguidasNoArquivo(m2), 1, "a partida depois do SIGTERM não soma: não havia turno aberto");
  await m2.s.subir("retomar");
  await esperarAte(() => m2.s.estado.status === "idle", 8_000);
  assert.equal(seguidasNoArquivo(m2), 1, "e subir a conversa também não zera");
  matar(m2, "SIGKILL");
  await esperarAte(() => lerArquivo(m2).seguidas === 2, 8_000, "a queda seguinte soma a partir do que havia");
  encerrar(m2);
});

test("seguidas: depois do teto, o Reiniciar da pessoa sobe a conversa e o primeiro turno concluído libera o reinício automático", async () => {
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 5 } });
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir de cara, no teto");
  assert.equal(vida(m)?.motivo, "sem_progresso");
  assert.equal(entradasDe(m).length, 1);
  // O Reiniciar da pessoa (a API) sobe a sessão normalmente.
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, "a sessão subir pelo Reiniciar");
  assert.equal(vida(m), null);
  assert.equal(entradasDe(m).length, 2);
  assert.equal(seguidasNoArquivo(m), 5, "o Reiniciar não zera");
  // Cai de novo antes de qualquer turno concluído: continua sem reinício automático.
  matar(m, "SIGKILL");
  await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, "desistir de novo");
  await dormir(800);
  assert.equal(entradasDe(m).length, 2);
  // A pessoa sobe de novo, conversa e o turno termina: o automático volta.
  await m.s.subir("retomar");
  await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000);
  await m.s.digitarEEnviar("mensagem da pessoa");
  await esperarAte(() => seguidasNoArquivo(m) === 0, 20_000, "o turno terminar");
  matar(m, "SIGKILL");
  await esperarAte(() => entradasDe(m).length === 4, 8_000, "o reinício automático de volta");
  encerrar(m);
});

test("seguidas: uma rotina que acorda a sessão caída depois do teto não religa o automático (a janela zera, a contagem não)", async () => {
  const m = await subirClaude({}, { vidaJson: { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 5 } });
  for (let volta = 1; volta <= 3; volta++) {
    matar(m, "SIGKILL");
    await esperarAte(() => vida(m)?.situacao === "desistiu", 5_000, `desistir na queda ${volta}`);
    assert.equal(vida(m)?.motivo, "sem_progresso");
    // A rotina acorda a sessão (spawn que não foi do runner): limpa a janela, mas nunca a contagem.
    await m.s.subir("retomar");
    await esperarAte(() => m.s.estado.status === "idle" && m.s.proc !== null, 8_000, `a rotina acordar a sessão ${volta}`);
    assert.deepEqual(lerArquivo(m).reinicios, []);
    assert.equal(seguidasNoArquivo(m), 5);
  }
  assert.equal(entradasDe(m).length, 4, "só os spawns da rotina: o runner não subiu nenhum por conta própria");
  encerrar(m);
});

test("seguidas: a sonda de congelado devolve o terminal alto do Claude (120x200) ao tamanho certo", async () => {
  const { linhasDoTerminal, COLUNAS_DO_TERMINAL } = await import("./sessao/constantes.js");
  const m = await subirClaude();
  m.hook("UserPromptSubmit");
  const p = m.s.proc!;
  assert.deepEqual([p.cols, p.rows], [COLUNAS_DO_TERMINAL, linhasDoTerminal("claude")]);
  const chamadas: Array<[number, number]> = [];
  const original = p.resize.bind(p);
  p.resize = (c: number, r: number) => { chamadas.push([c, r]); original(c, r); };
  await esperarAte(() => chamadas.length >= 2, 6_000, "a primeira sonda");
  await dormir(150);
  assert.deepEqual(chamadas.slice(0, 2), [[COLUNAS_DO_TERMINAL + 1, 200], [COLUNAS_DO_TERMINAL, 200]]);
  assert.deepEqual([p.cols, p.rows], [COLUNAS_DO_TERMINAL, 200]);
  encerrar(m);
});

test("seguidas: com DGCLAW_AUTO_RECOVERY=off a partida com turno aberto não soma nem bloqueia (sobe como na main)", async () => {
  process.env.DGCLAW_AUTO_RECOVERY = "off";
  try {
    const m = await bootarComArquivo({ sessionId: SID_BOOT, em: Date.now() - 5_000, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, seguidas: 5 });
    assert.equal(m.vida.podeSubirNoBoot, true);
    assert.equal(seguidasNoArquivo(m), 5, "não somou");
    assert.equal(vida(m), null);
    assert.equal(entradasDe(m).length, 1, "a conversa subiu");
    encerrar(m);
  } finally {
    delete process.env.DGCLAW_AUTO_RECOVERY;
  }
});
