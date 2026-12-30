// O motor do Codex CLI (OpenAI).
//
// Porta, para o runner do DG Claw, do que o Bunker faz em `codex-cli.ts`. O que o
// Codex tem de diferente do Claude Code, e que este arquivo absorve:
//   - o id da sessão não pode ser pré-fixado: é DESCOBERTO no rollout depois do spawn;
//   - retomar é subcomando (`codex resume <uuid>`), não flag;
//   - não há `--settings` com hooks: o status vem do `notify` e do rollout;
//   - MCP e identidade entram por `-c`; a confiança de pasta também vai por `-c`, mas o Codex 0.162
//     a ignora na tela de confiança, então `instalarHooksNoCodex` (codex-hooks.ts) grava a seção no config.toml;
//   - na API, a chave vai para um CODEX_HOME separado por `codex login --with-api-key`.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "../logger.js";
import { CODEX_NOTIFY_SOURCE } from "./codex-notify-source.js";
import { caminhoDaTravaConversa, instalarHooksNoCodex } from "./codex-hooks.js";
import { argsDoCodex, caminhosDoSistema, lerArquivoDoDono, lerAutoCompactacao, pastaEAncestrais } from "./auto-compactacao.js";
import { prepararMcpDoCodex } from "./mcp-codex.js";
import { recusaDeChave, ErroDeMotor, type CtxMotor, type Motor, type Recusa } from "./motor.js";
import { dicaDeLogin } from "./claude.js";

/** Um argumento de linha de comando no Linux aceita no máximo 128 KB (MAX_ARG_STRLEN). */
const LIMITE_DA_IDENTIDADE_BYTES = 120_000;
const TEMPO_DO_LOGIN_POR_CHAVE_MS = 30_000;

type ModoDePermissao = CtxMotor["config"]["permissionMode"];

/**
 * O `permissionMode` do descritor traduzido para a política de aprovação do Codex.
 * O painel guarda UM conceito de autonomia e cada CLI recebe o dialeto dele.
 *
 *   auto             -> card no container do agente, com cardsCodexSemSandbox ligado: igual ao bypassPermissions
 *                       no resto: --ask-for-approval on-request (o modelo decide se pergunta)
 *   default          -> --ask-for-approval untrusted    (só comando confiável passa)
 *   acceptEdits      -> --ask-for-approval on-request   (sem equivalente exato)
 *   bypassPermissions-> --dangerously-bypass-approvals-and-sandbox
 *
 * Testado em 12/10/2026: o Codex 0.162 aceita o flag de bypass rodando como root (ao
 * contrário do Claude, que o recusa e por isso usa `--permission-mode`).
 */
export function argsDeAprovacao(modo: ModoDePermissao, soOContainerIsola = false): string[] {
  if (modo === "auto" && soOContainerIsola) modo = "bypassPermissions";
  switch (modo) {
    case "bypassPermissions":
      return ["--dangerously-bypass-approvals-and-sandbox"];
    case "default":
      return ["--ask-for-approval", "untrusted"];
    default:
      return ["--ask-for-approval", "on-request"];
  }
}

/**
 * Esta sessão roda no container de um agente, sem ser root? O sandbox do Codex (bwrap) precisa mudar a propagação de
 * montagens, e o AppArmor do Podman proíbe: lá dentro todo comando do card falhava. A barreira do agente é o container,
 * como já é na conversa principal. O `/run/.containerenv` é criado pelo Podman. O Admin roda como root no servidor, sem
 * container, e por isso o card dele continua com o sandbox. Na dúvida, a resposta é não.
 */
export function isoladoPorContainer(marca = "/run/.containerenv", uid = process.getuid?.() ?? 0): boolean {
  return uid !== 0 && fs.existsSync(marca);
}

/**
 * O CODEX_HOME desta sessão.
 *   assinatura: envExtra.CODEX_HOME > process.env.CODEX_HOME (o `env` já traz os dois, nessa
 *               ordem) > $HOME/.codex, que é o volume persistente do container;
 *   api:        uma pasta por sessão em `<casa>/.plataforma/codex-api/<id>`, para a conta da
 *               API nunca se misturar com a da assinatura.
 */
export function codexHomeDe(p: { auth: string; env: Record<string, string>; cwd: string; id: string }): string {
  if (p.auth === "api") return path.join(p.cwd, ".plataforma", "codex-api", p.id);
  return p.env.CODEX_HOME?.trim() || path.join(p.env.HOME?.trim() || os.homedir(), ".codex");
}

export function shaDaChave(chave: string): string {
  return createHash("sha256").update(chave).digest("hex");
}

/**
 * Registra a chave de API no `auth.json` do CODEX_HOME da sessão, SÓ quando falta ou
 * mudou (compara o sha256 com o de `.dgclaw-chave.sha256`). A chave entra pelo stdin: nunca
 * pelo argv, que qualquer um na máquina lê, e nunca por shell. A saída do `codex login` pode
 * trazer um pedaço da chave, então ela é descartada sem ser lida nem guardada.
 */
export async function registrarChaveNoCodex(opts: {
  chave: string;
  home: string;
  env: Record<string, string>;
  area: string;
}): Promise<void> {
  const { chave, home } = opts;
  const authJson = path.join(home, "auth.json");
  const marca = path.join(home, ".dgclaw-chave.sha256");
  const sha = shaDaChave(chave);
  let gravado = "";
  try {
    gravado = fs.readFileSync(marca, "utf8").trim();
  } catch {
    /* nunca registrada: segue para o login */
  }
  if (fs.existsSync(authJson) && gravado === sha) return;

  const env: Record<string, string> = { ...opts.env, CODEX_HOME: home };
  delete env.OPENAI_API_KEY; // o login lê do stdin; não há motivo para a chave estar também no ambiente do filho
  const codigo = await new Promise<number | string>((resolve) => {
    const filho = spawn("codex", ["login", "--with-api-key"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const prazo = setTimeout(() => {
      filho.kill("SIGKILL");
      resolve("tempo");
    }, TEMPO_DO_LOGIN_POR_CHAVE_MS);
    filho.stdout.resume();
    filho.stderr.resume();
    filho.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(prazo);
      resolve(err.code === "ENOENT" ? "sem-binario" : `erro ${err.code ?? "desconhecido"}`);
    });
    filho.on("close", (c) => {
      clearTimeout(prazo);
      resolve(c ?? "sinal");
    });
    filho.stdin.on("error", () => undefined); // o filho pode sair antes de ler: o código de saída diz o que houve
    filho.stdin.end(chave);
  });
  if (codigo !== 0) {
    log.erro(
      opts.area,
      `o 'codex login --with-api-key' não concluiu (resultado: ${codigo})`,
      "a saída dele é descartada de propósito (pode ter pedaço da chave); conferir se a chave OPENAI_API_KEY do Cofre é válida e se o 'codex' está no PATH",
    );
    throw new ErroDeMotor(
      `Não consegui registrar a chave de API no Codex (resultado do 'codex login --with-api-key': ${codigo}). ` +
        `A saída do comando não é mostrada porque pode conter parte da chave.`,
      "runner:login-por-chave-falhou",
      "conferir no Cofre do painel se a OPENAI_API_KEY está correta, ou trocar a forma de pagar deste agente para a assinatura",
    );
  }
  fs.writeFileSync(marca, sha + "\n", { mode: 0o600 });
  fs.chmodSync(marca, 0o600);
  log.info(opts.area, `chave de API registrada no Codex (${home})`);
}

/**
 * Apaga o que o shell snapshot do Codex deixou em CODEX_HOME/shell_snapshots antes do
 * `features.shell_snapshot=false`: cada arquivo é um `declare -x` do ambiente inteiro, com as
 * chaves do cofre. Não segue link (nem a pasta, nem os arquivos) e não desce em subpasta.
 * Devolve quantos apagou.
 */
export function apagarSnapshotsAntigos(home: string, area: string): number {
  const pasta = path.join(home, "shell_snapshots");
  let apagados = 0;
  try {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(pasta);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw err;
    }
    if (!st.isDirectory()) {
      log.aviso(area, `${pasta} não é uma pasta (é ${st.isSymbolicLink() ? "um atalho" : "um arquivo"}): não mexi. Conferir à mão quem criou`);
      return 0;
    }
    for (const e of fs.readdirSync(pasta, { withFileTypes: true })) {
      if (!e.isFile() && !e.isSymbolicLink()) continue;
      fs.unlinkSync(path.join(pasta, e.name)); // unlink num atalho apaga o atalho, nunca o alvo
      apagados++;
    }
  } catch (err) {
    log.aviso(
      area,
      `não consegui apagar os snapshots antigos do Codex em ${pasta} (apaguei ${apagados} antes do erro): ` +
        `${err instanceof Error ? err.message : String(err)}. Eles podem conter as chaves do cofre; ` +
        `conferir a permissão de escrita em ${pasta} e apagar os arquivos de lá à mão`,
    );
    return apagados;
  }
  if (apagados) log.info(area, `apaguei ${apagados} snapshot(s) antigo(s) do shell do Codex em ${pasta} (guardavam o ambiente, com as chaves)`);
  return apagados;
}

function avisarIgnorados(ctx: CtxMotor): void {
  const cfg = ctx.config;
  const ignorados: string[] = [];
  if ((cfg.stopHooks ?? []).length) ignorados.push("stopHooks");
  if ([cfg.allowTools, cfg.askTools, cfg.denyTools].some((l) => (l ?? []).length)) ignorados.push("allowTools/askTools/denyTools");
  if ((cfg.extraArgs ?? []).length) ignorados.push("extraArgs (são flags do Claude)");
  if (ctx.canalTelegram) ignorados.push("--channels");
  if (!ignorados.length) return;
  log.aviso(
    ctx.a("spawn"),
    `este agente usa o Codex, que não tem hooks por --settings (os promptHooks rodam por um hook nativo fixo em CODEX_HOME/hooks.json), regras de permissão por ferramenta nem canais: ` +
      `ignorei ${ignorados.join(", ")}. Nada quebra, mas o que dependia disso não acontece neste motor`,
  );
}

function argsComuns(ctx: CtxMotor): string[] {
  return [
    ...argsDeAprovacao(ctx.config.permissionMode, cardDispensaSandbox(ctx)),
    "-c",
    `projects.${JSON.stringify(ctx.cwd)}.trust_level="trusted"`,
    ...(ctx.escolha.modelo ? ["-m", ctx.escolha.modelo] : []),
    // Sem isto, quando sai versão nova o Codex abre a tela "atualizar agora?" na partida, e o
    // Enter da primeira mensagem escolhe atualizar e encerra o Codex (B6, 12/10: saída 0 no 1º turno).
    "-c",
    "check_for_update_on_startup=false",
    // O shell snapshot grava `declare -x` de todo o ambiente em CODEX_HOME/shell_snapshots (644),
    // e as chaves do cofre estão no ambiente: iam parar em disco e no backup da casa (B6, 12/10).
    "-c",
    "features.shell_snapshot=false",
    ...ctx.extrasDoMotor,
  ];
}

/** O dono já escolheu o limite? Sem parser de TOML: se QUALQUER linha do config.toml do CODEX_HOME ou do
 *  `.codex/config.toml` do cwd e das pastas ancestrais, ou o `/etc/codex/config.toml` começa (após o trim) com a chave (ou com `project_root_markers`), nua ou entre aspas, seguida de "=", ou com uma chave entre aspas com escape, o runner não
 *  ajusta (vale até a linha de dentro de uma [tabela] ou de um texto multilinha: errar para esse lado só deixa o
 *  padrão do Codex). Arquivo que existe e não deu para ler também conta como "o dono pode ter definido". */
export function donoDefiniuLimite(arquivos: string | string[], area: string): boolean {
  for (const arquivo of Array.isArray(arquivos) ? arquivos : [arquivos]) {
    const l = lerArquivoDoDono(arquivo);
    if (l.estado === "ausente") continue;
    if (l.estado === "ilegivel") {
      log.aviso(area, `não consegui ler ${arquivo} (${l.motivo}); o runner não ajusta o limite de compactação do Codex para não passar por cima do dono`);
      return true;
    }
    // `project_root_markers` também conta: com marcadores próprios a raiz do projeto pode não ser a que o runner
    // acha (só por `.git`), então o runner deixa o Codex resolver o limite sozinho.
    if (l.texto.split(/\r?\n/).some((linha) => /^(?:["']?(?:model_auto_compact_token_limit|project_root_markers)["']?\s*=|"[^"=]*\\)/.test(linha.trim()))) return true;
  }
  return false;
}

/** Só o card, só no container do agente e só com a opção do dono ligada (cardsCodexSemSandbox, desligada por padrão).
 *  Bastidores e a principal seguem o modo do descritor. Com a opção ligada, como na principal, o `sandbox_mode` do
 *  config.toml não vale aqui: com ele ligado nenhum comando roda no container. */
export function cardDispensaSandbox(ctx: Pick<CtxMotor, "tipo" | "noContainer" | "config">): boolean {
  return ctx.tipo === "card" && ctx.noContainer === true && ctx.config.cardsCodexSemSandbox === true;
}

/** O dono escreveu um acesso no topo de algum config.toml? Só conta antes da primeira [tabela]. Arquivo que não deu para
 *  ler, ou chave que não reconhecemos, conta como "não definiu": aqui a dúvida fica no lado mais fechado. */
export function donoDefiniuAcesso(arquivos: string[]): boolean {
  return arquivos.some((arquivo) => {
    const l = lerArquivoDoDono(arquivo);
    if (l.estado !== "conteudo") return false;
    return /^[ \t]*["']?(?:sandbox_mode|default_permissions)["']?[ \t]*=/m.test(l.texto.split(/^[ \t]*\[/m)[0] ?? "");
  });
}

/** Ao retomar, o Codex volta com o acesso salvo na conversa, a menos que a linha de comando traga alguma opção de
 *  sandbox. Sem isto, um card aberto com a opção ligada continuava liberado depois de o dono desligá-la. O card de agente
 *  que não abre liberado volta com o acesso que o dono escreveu no config.toml (a tabela vazia conta como opção e não muda
 *  valor nenhum) ou, se ele não escreveu nenhum, só com leitura: o padrão do Codex numa pasta confiável dá escrita, e um
 *  card que o dono deixou em leitura ganharia acesso sozinho. Conferido no Codex 0.167.1; repetir a prova ao trocar a versão
 *  (docs/ERROS.md). O card do Admin não entra. A marca do container não conta: a dúvida não pode devolver o acesso. */
function argsSemAcessoSalvo(ctx: CtxMotor): string[] {
  const cardDeAgente = ctx.tipo === "card" && ctx.cardDoAdmin !== true;
  if (!cardDeAgente || cardDispensaSandbox(ctx) || ctx.config.permissionMode === "bypassPermissions") return [];
  const home = codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
  return donoDefiniuAcesso(arquivosDeConfigDoCodex(home, ctx.cwd)) ? ["-c", "sandbox_workspace_write={}"] : ["--sandbox", "read-only"];
}

/** O config.toml do CODEX_HOME, o `.codex/config.toml` do cwd e de cada pasta ancestral, e o do sistema. */
export function arquivosDeConfigDoCodex(home: string, cwd: string): string[] {
  return [path.join(home, "config.toml"), ...pastaEAncestrais(cwd).map((d) => path.join(d, ".codex", "config.toml")), caminhosDoSistema.codexConfig];
}

function aplicarAutoCompactacao(ctx: CtxMotor, home: string): void {
  const area = ctx.a("spawn");
  const c = lerAutoCompactacao(ctx.env, area);
  if (!c.ligada) return;
  if (donoDefiniuLimite(arquivosDeConfigDoCodex(home, ctx.cwd), area)) return;
  ctx.extrasDoMotor.push(...argsDoCodex(c.teto));
}

export const motorCodex: Motor = {
  provedor: "codex",
  binario: "codex",
  usaHooks: false,
  pausaAntesDoEnterMs: 500,
  reciboMs: 3_000,
  reciboPorRollout: true,

  argsNova(ctx) {
    return argsComuns(ctx);
  },

  argsRetomar(ctx, sessionId) {
    return ["resume", sessionId, ...argsComuns(ctx), ...argsSemAcessoSalvo(ctx)];
  },

  async preparar(ctx) {
    const home = codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
    ctx.env.CODEX_HOME = home;
    delete ctx.env.DGCLAW_SESSAO_ID;
    delete ctx.env.DGCLAW_TRAVA_CONVERSA;
    delete ctx.env.DGCLAW_TRAVA_PROVEDOR;
    delete ctx.env.DGCLAW_TRAVA_AUTH;
    ctx.extrasDoMotor = [];

    if (ctx.escolha.auth === "api") {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      fs.chmodSync(home, 0o700);
      const chave = ctx.env[ctx.variavelDoModo ?? "OPENAI_API_KEY"];
      if (chave) {
        await registrarChaveNoCodex({ chave, home, env: ctx.env, area: ctx.a("spawn") });
      }
      // A OPENAI_API_KEY continua no ambiente da sessão: ela veio do cofre, e as ferramentas
      // do agente (gerar imagem, por exemplo) podem precisar dela. O Codex lê do auth.json.
    }

    apagarSnapshotsAntigos(home, ctx.a("spawn"));
    // A trava da conversa: o hook (no hooks.json do agente) vale para todas as sessões. O script é o compilado do
    // runner (dist), que o agente não grava; o modo de cada sessão vai na variável DGCLAW_TRAVA_CONVERSA ("1" na
    // principal, "reinicio" no card). `travaConversa: false` no descritor tira o hook.
    let travaConversa: { node: string; script: string; log: string } | undefined;
    if (ctx.config.travaConversa !== false) {
      const script = caminhoDaTravaConversa();
      if (fs.existsSync(script)) {
        travaConversa = { node: process.execPath, script, log: path.join(ctx.pastaDeHooks, "trava-conversa.log") };
      } else {
        log.erro(
          ctx.a("spawn"),
          `não achei ${script}`,
          "o agente sobe normalmente, mas sem a trava que nega comando em primeiro plano que prende a conversa com o dono. O runner instalado está incompleto: reconstruir com npm run build na pasta runner e reiniciar o agente",
        );
      }
    }
    // Hooks nativos do Codex (recall, avisos, contexto de início, promptHooks), com confiança só neles.
    const hooks = instalarHooksNoCodex({
      travaConversa,
      home,
      env: ctx.env,
      cwd: ctx.cwd,
      promptHooks: (ctx.config.promptHooks ?? []).filter((p): p is string => typeof p === "string"),
      area: ctx.a("spawn"),
      sessaoId: ctx.id,
      pastaDeEstado: ctx.pastaDeEstado,
      raiz: ctx.raizDoPlugin,
      // A confiança da pasta e a dos hooks são UMA transação sob a mesma trava (um config.toml, uma gravação).
      confiancaDaPasta: ctx.cwd,
    });
    // Quem é esta sessão, para o hook fixo do agente (um hooks.json só, no CODEX_HOME dele) achar o
    // arquivo de promptHooks dela; o processo do hook herda o ambiente do Codex. Se o arquivo não pôde
    // ser gravado, a variável NÃO vai: sem ela o despachante sai calado e nenhum promptHook (nem um
    // velho, já revogado) roda nesta sessão. O motivo já foi para o log.
    if (hooks.promptHooksOk !== false) ctx.env.DGCLAW_SESSAO_ID = ctx.id;
    if (hooks.instalados > 0 && travaConversa) {
      ctx.env.DGCLAW_TRAVA_CONVERSA = ctx.papel === "principal" ? "1" : "reinicio";
      // O provedor e a autenticação desta sessão, para a orientação do hook abrir o card com os mesmos valores.
      ctx.env.DGCLAW_TRAVA_PROVEDOR = ctx.escolha.provedor;
      ctx.env.DGCLAW_TRAVA_AUTH = ctx.escolha.auth;
    }

    const mcp = ctx.config.mcpConfig?.trim();
    if (mcp) {
      const m = prepararMcpDoCodex({
        mcpConfig: mcp,
        cwd: ctx.cwd,
        env: ctx.env,
        idDaSessao: ctx.id,
        pastaDeHooks: ctx.pastaDeHooks,
        tag: ctx.nonce.slice(0, 12),
        area: ctx.a("spawn"),
      });
      ctx.limpezas.push(m.limpar);
      ctx.extrasDoMotor.push(...m.args);
    }

    if (ctx.identidade.texto) {
      const valor = JSON.stringify(ctx.identidade.texto);
      const bytes = Buffer.byteLength(valor);
      if (bytes > LIMITE_DA_IDENTIDADE_BYTES) {
        throw new ErroDeMotor(
          `A identidade deste agente (${ctx.identidade.arquivo ?? "arquivos de identidade"}) tem ${Buffer.byteLength(ctx.identidade.texto)} ` +
            `bytes (${bytes} depois de escapada), acima do limite de ${LIMITE_DA_IDENTIDADE_BYTES}. O Codex recebe a identidade num ` +
            `argumento de linha de comando, e o Linux aceita no máximo 128 KB por argumento. Não vou cortar o texto em silêncio.`,
          "runner:identidade-grande",
          "encurtar o arquivo de identidade (mover o que é consulta para a memória do agente) ou usar o Claude como provedor",
        );
      }
      ctx.extrasDoMotor.push("-c", `developer_instructions=${valor}`);
    }

    fs.mkdirSync(ctx.pastaDeHooks, { recursive: true });
    const handler = path.join(ctx.pastaDeHooks, "runner-codex-notify.mjs");
    const atual = fs.existsSync(handler) ? fs.readFileSync(handler, "utf8") : "";
    if (atual !== CODEX_NOTIFY_SOURCE) fs.writeFileSync(handler, CODEX_NOTIFY_SOURCE, "utf8");
    const notify = [process.execPath, handler, "--agent", ctx.id, "--port", String(ctx.porta), "--nonce", ctx.nonce];
    ctx.extrasDoMotor.push("-c", `notify=${JSON.stringify(notify)}`);

    aplicarAutoCompactacao(ctx, home);

    avisarIgnorados(ctx);
  },

  motivoSemLogin(ctx): Recusa | null {
    if (ctx.escolha.auth === "api") {
      return ctx.chaveDoModoPresente ? null : recusaDeChave(ctx, "Codex");
    }
    const home = codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
    const credencial = path.join(home, "auth.json");
    try {
      if (fs.statSync(credencial).size > 0) return null;
    } catch {
      /* não existe: é o caso que este método serve para nomear */
    }
    return {
      tipo: "login",
      mensagem:
        `O agente ${ctx.slug} ainda não entrou no Codex: não achei ${credencial}. ` +
        `Enquanto isso ele não responde nada, e a mensagem de quem escrever se perde na tela de login. ` +
        `O que fazer: usar o login assistido do painel (POST /api/provedor/login) ou rodar ` +
        `"CODEX_HOME=${home} codex login --device-auth", e o runner sobe sozinho assim que a credencial aparecer.` +
        dicaDeLogin(),
      comoResolver: "fazer o login da conta do ChatGPT deste agente pelo painel (Provedor do agente)",
    };
  },
};
