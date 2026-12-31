import fs from "node:fs";
import path from "node:path";
import type { Sessao } from "../sessao.js";
import { randomBytes } from "node:crypto";
import { HOOK_HANDLER_SOURCE } from "../hook-handler-source.js";
import { log } from "../logger.js";
import { TRAVA_RESPOSTA_SOURCE } from "../trava-resposta-source.js";
import { USO_HANDLER_SOURCE } from "../uso-handler-source.js";
import { type ResultadoDoAmbiente, montarAmbiente, nomesDoCofre } from "../provedores/ambiente.js";
import { isoladoPorContainer } from "../provedores/codex.js";
import { caminhoDaTravaConversa, citarParaShell } from "../provedores/codex-hooks.js";
import { lerCanais, pastaTelegramDesligado } from "../provedores/canais.js";
import type { Catalogo } from "../provedores/catalogo.js";
import type { Escolha, EscolhaEfetiva } from "../provedores/escolha.js";
import type { CtxMotor } from "../provedores/motor.js";
import { spawn, subir } from "./ciclo.js";
import { type AjustesLeves, ajustesDeSessaoLeve, caminhoDoResumoDeCompactacao } from "./sessao-leve.js";

export function montarAmbienteBase(s: Sessao, escolha: Escolha, catalogo: Catalogo): ResultadoDoAmbiente {
  const cfg = s.descritor.config;
  const amb = montarAmbiente({
    base: process.env,
    envExtra: cfg.envExtra,
    provedor: escolha.provedor,
    auth: escolha.auth,
    catalogo,
    cofre: nomesDoCofre(),
  });
  // O que destrava o modo "não pergunte nada" quando o processo é root.
  //
  // O runner roda como root, e o Claude Code recusa QUALQUER forma de pular permissão
  // sob root com "cannot be used with root/sudo privileges for security
  // reasons". Ele não pede nada e não espera: sai com código 1 em segundos, e
  // como quem morre é o PTY e não o serviço, o `Restart=always` da unidade não
  // pega. O agente some sem ninguém entender por quê (custou um agente de cliente fora do ar
  // em 24/08/2026, no primeiro agente em que isto foi ligado).
  //
  // `IS_SANDBOX=1` é a saída que o próprio CLI oferece, e já era o padrão desta
  // casa antes deste arquivo existir. Só entra no modo bypass, de propósito: num
  // agente que ainda pergunta, esta variável não muda nada. O Codex não precisa
  // dela (aceita o flag de bypass como root; testado em 12/10/2026).
  if (escolha.provedor === "claude" && cfg.permissionMode === "bypassPermissions") amb.env.IS_SANDBOX = "1";
  return amb;
}

/** Monta o contexto de um spawn: ambiente por modo, canal Telegram, identidade e hooks. */
export function montarCtx(s: Sessao, escolha: EscolhaEfetiva, catalogo: Catalogo, identidadeMontada?: { arquivo: string | null; texto: string | null }): CtxMotor {
  const cfg = s.descritor.config;
  const amb = montarAmbienteBase(s, escolha, catalogo);
  // Só os NOMES vão para o log, nunca os valores.
  if (amb.aplicadas.length) log.info(s.a("env"), `envExtra aplicado: ${amb.aplicadas.join(", ")}`);
  if (amb.recusadas.length) {
    log.erro(
      s.a("env"),
      `envExtra recusado: ${amb.recusadas.join(", ")}`,
      "nome de variável inválido ou valor que não é texto; corrigir config.envExtra no descritor",
    );
  }
  if (amb.removidas.length) {
    log.info(
      s.a("env"),
      `fora do ambiente (${escolha.provedor}/${escolha.auth}): ` + amb.removidas.map((r) => `${r.nome} (${r.motivo})`).join(", "),
    );
  }

  const env = amb.env;
  const principal = s.papel === "principal";
  let canalTelegram = false;
  // Um agente antigo que já declara `--channels` no extraArgs continua do jeito dele:
  // tirar o TELEGRAM_BOT_TOKEN dele derrubaria um canal que funciona.
  const canalLegado = principal && (cfg.extraArgs ?? []).includes("--channels");
  if (!canalLegado) {
    const canais = principal ? lerCanais(cfg.cwd) : null;
    if (principal && escolha.provedor === "claude" && canais?.telegram.ligado && canais.telegram.estadoDir) {
      env.TELEGRAM_STATE_DIR = canais.telegram.estadoDir;
      canalTelegram = true;
    } else {
      // O plugin faz polling mesmo sem `--channels`. Sem isto uma sessão paralela
      // (ou um Codex) consumiria as mensagens do bot e as jogaria fora.
      delete env.TELEGRAM_BOT_TOKEN;
      env.TELEGRAM_STATE_DIR = pastaTelegramDesligado(cfg.cwd);
      if (principal && escolha.provedor === "codex" && canais?.telegram.ligado) {
        log.aviso(
          s.a("canais"),
          "o canal do Telegram está ligado para este agente, mas o Telegram oficial só existe no Claude; " +
            "com o Codex como provedor o agente conversa pelo painel",
        );
      }
    }
  }

  const nonce = randomBytes(32).toString("hex");
  s.nonce = nonce;
  const identidade = identidadeMontada ?? montarIdentidade(s);
  const settings = s.motor.usaHooks ? escreverSettings(s, nonce) : null;

  return {
    id: s.descritor.id,
    slug: s.descritor.slug,
    papel: s.papel,
    doAdmin: s.descritor.id === "admin" || ehCardDoAdmin(s),
    tipo: s.tipo,
    noContainer: isoladoPorContainer(),
    cardDoAdmin: ehCardDoAdmin(s),
    porta: s.porta,
    cwd: cfg.cwd,
    config: cfg,
    escolha: { provedor: escolha.provedor, auth: escolha.auth, modelo: escolha.modelo },
    catalogo,
    env,
    chaveDoModoPresente: amb.chaveDoModoPresente,
    variavelDoModo: amb.variavelDoModo,
    pastaDeHooks: pastaDeHooks(s),
    pastaDeEstado: s.pastaDeEstado,
    identidade,
    settings,
    nonce,
    canalTelegram,
    novoId: null,
    extrasDoMotor: [],
    limpezas: [],
    a: (area) => s.a(area),
  };
}

/** Um contexto sem efeito colateral, para perguntar "tem login?" antes de qualquer spawn. */
export function ctxLeve(s: Sessao): CtxMotor {
  const { escolha, catalogo } = s.lerEscolha();
  const amb = montarAmbienteBase(s, escolha, catalogo);
  const cfg = s.descritor.config;
  return {
    id: s.descritor.id,
    slug: s.descritor.slug,
    papel: s.papel,
    doAdmin: s.descritor.id === "admin" || ehCardDoAdmin(s),
    tipo: s.tipo,
    noContainer: isoladoPorContainer(),
    cardDoAdmin: ehCardDoAdmin(s),
    porta: s.porta,
    cwd: cfg.cwd,
    config: cfg,
    escolha: { provedor: escolha.provedor, auth: escolha.auth, modelo: escolha.modelo },
    catalogo,
    env: amb.env,
    chaveDoModoPresente: amb.chaveDoModoPresente,
    variavelDoModo: amb.variavelDoModo,
    pastaDeHooks: pastaDeHooks(s),
    pastaDeEstado: s.pastaDeEstado,
    identidade: { arquivo: null, texto: null },
    settings: null,
    nonce: "",
    canalTelegram: false,
    novoId: null,
    extrasDoMotor: [],
    limpezas: [],
    a: (area) => s.a(area),
  };
}

export function pastaDeHooks(s: Sessao): string {
  // Dentro da pasta de ESTADO (que é gravável), e não ao lado do descritor (que no
  // container é só leitura) nem em /tmp: um settings apagado pela limpeza de /tmp
  // deixaria o agente sem hook de status no meio da vida, e o sintoma seria um
  // agente eternamente "trabalhando".
  return path.join(s.pastaDeEstado, "runner-hooks");
}

/** O descritor pode declarar um statusLine próprio; aí o medidor não entra. O settings do usuário
 *  e o do projeto não contam: conferido em 19/10/2026 com o Claude Code 2.1.304, o `--settings` do
 *  spawn ganha deles, e o terminal do agente nem aparece para ninguém. Recuar por causa deles só
 *  deixaria o Status em "sem dado" sem motivo. */
function statusLineDeOutroDono(s: Sessao): string | null {
  return s.descritor.config.statusLine ? "campo statusLine do descritor" : null;
}

type HookCmd = { type: string; command: string; timeout?: number };
/** Segundos que o Claude espera por um hook do runner antes de matá-lo (ver escreverSettings). */
export const HOOK_TIMEOUT_S = 10;
const HOOK_TIMEOUT_PERMISSAO_S = 86_400;

export function escreverSettings(s: Sessao, nonce: string): string | null {
  try {
    const dir = pastaDeHooks(s);
    fs.mkdirSync(dir, { recursive: true });
    const handler = path.join(dir, "runner-hook.mjs");
    const atual = fs.existsSync(handler) ? fs.readFileSync(handler, "utf8") : "";
    if (atual !== HOOK_HANDLER_SOURCE) fs.writeFileSync(handler, HOOK_HANDLER_SOURCE, "utf8");

    const cfg = s.descritor.config;
    const base = `"${process.execPath}" "${handler}" --agent ${s.descritor.id} --port ${s.porta} --nonce ${nonce}`;
    // Teto de cada hook do runner, em segundos. O handler saudável termina em até 2,5 s pelo cinto de
    // segurança, mas um node que trava ANTES de executar o JavaScript (deadlock no arranque quando o
    // serviço está no teto de tarefas) não roda timer nenhum. Sem `timeout` no settings o Claude espera o
    // padrão dele, que é longo: o SessionStart ou o UserPromptSubmit fica em "running hook" e o pedido de
    // um card fica parado na caixa. Com o teto o Claude mata o processo, registra o erro do hook (não
    // bloqueante) e segue. A folga acima dos 2,5 s cobre a partida do node numa máquina carregada.
    const para = (ev: string, matcher = "") => [
      { matcher, hooks: [{ type: "command", command: `${base} --event ${ev}`, timeout: HOOK_TIMEOUT_S } as HookCmd] },
    ];
    const stop: HookCmd[] = [
      { type: "command", command: `${base} --event Stop`, timeout: HOOK_TIMEOUT_S },
    ];
    // A trava de resposta (só Claude; o Codex ignora stopHooks) vem logo depois do hook do runner e antes
    // dos stopHooks do descritor. Falha ao gravar o arquivo tira só a trava, e o resto do settings segue.
    if (s.motor.provedor === "claude") {
      const trava = path.join(dir, "trava-resposta.mjs");
      try {
        const travaAtual = fs.existsSync(trava) ? fs.readFileSync(trava, "utf8") : "";
        if (travaAtual !== TRAVA_RESPOSTA_SOURCE) fs.writeFileSync(trava, TRAVA_RESPOSTA_SOURCE, "utf8");
        stop.push({ type: "command", command: `"${process.execPath}" "${trava}" --agent ${s.descritor.id} --port ${s.porta} --nonce ${nonce}`, timeout: 10 });
      } catch (err) {
        log.erro(
          s.a("hook"),
          `não consegui preparar ${trava}: ${err instanceof Error ? err.message : err}`,
          `o agente sobe normalmente, mas sem a trava que devolve o turno quando ele responde só em texto ` +
            `(a resposta fica no terminal e não chega ao dono). Conferir se esse caminho é um arquivo gravável e reiniciar o agente`,
        );
      }
    }
    // A trava da conversa (PreToolUse, só Claude): nega o comando em primeiro plano que deixaria a mensagem do dono
    // na fila. A principal recebe todas as regras; card (paralela) recebe só as de autorreinício. É o arquivo
    // compilado do runner (dist), na pasta do aplicativo que o agente não grava; só o log fica na pasta de estado.
    // `travaConversa: false` no descritor a desliga.
    const preToolUse = para("PreToolUse");
    if (s.motor.provedor === "claude" && cfg.travaConversa !== false) {
      const { escolha } = s.lerEscolha();
      const principal = s.papel === "principal";
      const trava = caminhoDaTravaConversa();
      if (fs.existsSync(trava)) {
        const arquivoLog = path.join(dir, "trava-conversa.log");
        preToolUse.push({
          matcher: principal ? "Bash|Agent|Task|Monitor" : "Bash|Monitor",
          hooks: [{ type: "command", command: `"${process.execPath}" "${trava}" --log "${arquivoLog}" --provedor ${escolha.provedor} --auth ${escolha.auth}${principal ? "" : " --so-reinicio"}`, timeout: 5 } as HookCmd],
        });
      } else {
        log.erro(
          s.a("hook"),
          `não achei ${trava}`,
          `o agente sobe normalmente, mas sem a trava que nega comando em primeiro plano que prende a conversa com o dono. ` +
            `O runner instalado está incompleto: reconstruir com "npm run build" na pasta runner e reiniciar o agente`,
        );
      }
    }
    for (const extra of cfg.stopHooks ?? []) {
      if (typeof extra === "string" && extra.trim()) {
        stop.push({ type: "command", command: extra.trim() });
      } else {
        log.erro(
          s.a("hook"),
          `stopHooks tem um item que não é texto: ${JSON.stringify(extra)}`,
          "corrigir stopHooks no descritor do agente; sem a trava de fim de turno o canal " +
            "escreve a resposta como texto e quem está do outro lado vê uma janela muda",
        );
      }
    }
    // O hook do runner vem sempre primeiro; os promptHooks só entram quando
    // existem, e sem eles o settings fica idêntico ao de antes.
    const prompt = para("UserPromptSubmit");
    for (const extra of s.promptHooks) {
      if (typeof extra === "string" && extra.trim()) {
        prompt[0].hooks.push({ type: "command", command: extra.trim() });
      } else {
        log.erro(
          s.a("hook"),
          `promptHooks tem um item que não é texto: ${JSON.stringify(extra)}`,
          "corrigir promptHooks no descritor; o comando é ignorado e o resto dos hooks segue",
        );
      }
    }
    const settings: Record<string, unknown> = {
      hooks: {
        SessionStart: para("SessionStart"),
        UserPromptSubmit: prompt,
        PreToolUse: preToolUse,
        Notification: para("Notification", "permission_prompt"),
        // Só a ferramenta de pergunta: a resposta da pessoa é o que tira o agente de waiting_input.
        PostToolUse: para("PostToolUse", "AskUserQuestion"),
        PreCompact: para("PreCompact"),
        Stop: [{ matcher: "", hooks: stop }],
        StopFailure: para("StopFailure"),
      },
    };
    if (s.motor.provedor === "claude") {
      // Só o Claude tem SubagentStart e SubagentStop: dizem ao runner que o subagente começou e terminou (ver subagentesAtivos).
      (settings.hooks as Record<string, unknown>).SubagentStart = para("SubagentStart");
      (settings.hooks as Record<string, unknown>).SubagentStop = para("SubagentStop");
      // O handler espera a decisão do painel: o teto é de um dia, e o nonce vai por arquivo, fora dos argumentos.
      // Falha ao gravar tira só este hook: o diálogo fica no terminal.
      s.nonceDaPermissao = randomBytes(32).toString("hex");
      const arquivoDoNonce = path.join(dir, `${s.descritor.id}.nonce`);
      try {
        // Criação exclusiva: um atalho deixado nesse caminho é removido, nunca seguido.
        fs.rmSync(`${arquivoDoNonce}.tmp`, { force: true });
        fs.writeFileSync(`${arquivoDoNonce}.tmp`, s.nonceDaPermissao, { mode: 0o600, flag: "wx" });
        fs.renameSync(`${arquivoDoNonce}.tmp`, arquivoDoNonce);
        const command = `"${process.execPath}" "${handler}" --agent ${s.descritor.id} --port ${s.porta} --nonce-arquivo "${arquivoDoNonce}" --event PermissionRequest`;
        (settings.hooks as Record<string, unknown>).PermissionRequest = [{ matcher: "", hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_PERMISSAO_S }] }];
      } catch (err) {
        log.erro(
          s.a("hook"),
          `não consegui gravar ${arquivoDoNonce}: ${err instanceof Error ? err.message : err}`,
          "o agente sobe normalmente, mas os pedidos de permissão só podem ser respondidos no terminal. Conferir se a pasta é gravável e reiniciar o agente",
        );
      }
      const dono = statusLineDeOutroDono(s);
      if (dono) {
        log.aviso(
          s.a("uso"),
          `o agente já tem um statusLine próprio (${dono}); não instalei o medidor de uso da assinatura, ` +
            `então o Status do painel vai mostrar "sem dado". Para medir, tire o statusLine de lá`,
        );
      } else {
        // O medidor é opcional: falha aqui desliga só o statusLine. Deixar a exceção subir derrubaria
        // o settings inteiro, e o agente nasceria sem as regras de permissão (revisão adversarial, PR #58).
        const usoHandler = path.join(dir, "runner-uso.mjs");
        try {
          const usoAtual = fs.existsSync(usoHandler) ? fs.readFileSync(usoHandler, "utf8") : "";
          if (usoAtual !== USO_HANDLER_SOURCE) fs.writeFileSync(usoHandler, USO_HANDLER_SOURCE, "utf8");
          settings.statusLine = {
            type: "command",
            command: `"${process.execPath}" "${usoHandler}" --agent ${s.descritor.id} --port ${s.porta} --nonce ${nonce}`,
          };
        } catch (err) {
          log.erro(
            s.a("uso"),
            `não consegui preparar ${usoHandler}: ${err instanceof Error ? err.message : err}`,
            `o agente sobe normalmente, com as regras de permissão, mas sem o medidor de uso ` +
              `(o Status mostra "sem dado"). Conferir se esse caminho é um arquivo gravável e reiniciar o agente`,
          );
        }
      }
    }
    const limpar = (r?: string[] | null) =>
      (r ?? []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
    const allow = limpar(cfg.allowTools);
    const ask = limpar(cfg.askTools);
    const deny = limpar(cfg.denyTools);
    let leve: AjustesLeves | null = null;
    if (s.motor.provedor === "claude") {
      // A sessão leve é opcional: um erro aqui vira aviso e não derruba o settings (as regras de permissão seguem).
      try {
        leve = ajustesDeSessaoLeve(cfg, s.a("sessao-leve"));
        if (leve.deniedMcpServers || leve.enabledPlugins || leve.syncClaudeAiPlugins === false || leve.deny.length) {
          log.info(
            s.a("sessao-leve"),
            `sessão leve: ${leve.deniedMcpServers?.length ?? 0} conector(es) do claude.ai bloqueado(s), ` +
              `${leve.syncClaudeAiPlugins === false ? "todos os" : Object.keys(leve.enabledPlugins ?? {}).length} plugin(s) sincronizado(s) desligado(s), ${leve.deny.length} ferramenta(s) nativa(s) tirada(s)`,
          );
        }
      } catch (err) {
        log.aviso(
          s.a("sessao-leve"),
          `não consegui aplicar a sessão leve: ${err instanceof Error ? err.message : err}; as regras de permissão seguem valendo`,
        );
      }
      // O hook só faz cat do template que vem com a aplicação: nada é copiado para a pasta do agente.
      const resumo = caminhoDoResumoDeCompactacao(s.a("hook"));
      if (resumo) {
        (settings.hooks as Record<string, Array<{ hooks: HookCmd[] }>>).PreCompact[0].hooks.push({
          type: "command",
          command: `cat ${citarParaShell(resumo)}`,
          timeout: HOOK_TIMEOUT_S,
        });
      }
    }
    // O Claude Code 2.1.296 abre o convite "Try the new fullscreen renderer?" em sessões novas e ele engole a colagem.
    // Com `tui` definido no settings o CLI não mostra o convite, e "default" mantém o renderizador clássico: o
    // fullscreen usa tela alternativa, que o leitor de tela do runner não entende.
    if (s.motor.provedor === "claude") settings.tui = "default";
    // `comLeve` junta os ajustes da sessão leve ao settings; sem ele sai o settings que a main gravava.
    // `reduzido` é a segunda tentativa de gravação: mantém as ferramentas negadas e os bloqueios globais e
    // troca as listas detalhadas (conectores bloqueados, plugins) por desligar TODOS os conectores.
    const finalizar = (comLeve: boolean, reduzido = false): Record<string, unknown> => {
      const st: Record<string, unknown> = { ...settings };
      const denyFinal = [...deny];
      if (comLeve && leve) {
        for (const f of leve.deny) if (!denyFinal.includes(f)) denyFinal.push(f);
        if (reduzido) {
          if (leve.deniedMcpServers || leve.disableClaudeAiConnectors) st.disableClaudeAiConnectors = true;
          // Sem a lista detalhada de plugins, nenhum plugin sincronizado carrega nesta sessão.
          if (leve.enabledPlugins) st.syncClaudeAiPlugins = false;
        } else {
          if (leve.deniedMcpServers) st.deniedMcpServers = leve.deniedMcpServers;
          if (leve.disableClaudeAiConnectors) st.disableClaudeAiConnectors = true;
          if (leve.enabledPlugins) st.enabledPlugins = leve.enabledPlugins;
        }
        if (leve.syncClaudeAiPlugins === false) st.syncClaudeAiPlugins = false;
        if (leve.enableArtifact === false) st.enableArtifact = false;
      }
      if (allow.length || ask.length || denyFinal.length) {
        st.permissions = {
          ...(denyFinal.length ? { deny: denyFinal } : {}),
          ...(ask.length ? { ask } : {}),
          ...(allow.length ? { allow } : {}),
        };
      }
      // 16/10/2026: o Claude Code 2.x, em bypassPermissions, abre um diálogo interativo
      // ("WARNING: Bypass Permissions mode ... 1. No, exit / 2. Yes, I accept") a cada boot.
      // O Enter que o runner manda para soltar a fila escolhe o padrão, "No, exit", e o
      // CLI sai com código 1 em loop. `bypassPermissionsModeAccepted` no ~/.claude.json
      // não resolve; esta chave resolve.
      if (s.motor.provedor === "claude" && cfg.permissionMode === "bypassPermissions") {
        st.skipDangerousModePermissionPrompt = true;
      }
      // 28/10/2026: o mesmo vale para o auto mode (Claude 2.1.312). Na primeira vez ele abre a pergunta
      // "Make auto mode your default permission mode?" / o aviso de entrada, que ficam na frente da caixa
      // e engolem o texto digitado. `skipAutoPermissionPrompt` ("o usuário já aceitou o opt-in do auto
      // mode") é lida também do settings por spawn (flagSettings); a marca global fica no .claude.json.
      if (s.motor.provedor === "claude" && cfg.permissionMode === "auto") {
        st.skipAutoPermissionPrompt = true;
      }
      return st;
    };
    const arquivo = path.join(dir, `${s.descritor.id}.settings.json`);
    // Modo 600: o nonce está dentro do comando de cada hook.
    const completo = finalizar(true);
    let denyEscritas = ((completo.permissions as { deny?: string[] } | undefined)?.deny ?? []).length;
    try {
      fs.writeFileSync(arquivo, JSON.stringify(completo), { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      if (!leve) throw err;
      // A gravação com a sessão leve falhou: tenta o settings básico (mesmo arquivo, sobrescrito inteiro) para não perder as permissões.
      log.aviso(
        s.a("sessao-leve"),
        `não consegui gravar o settings com a sessão leve: ${err instanceof Error ? err.message : err}; gravo o settings reduzido, com as regras de permissão, as ferramentas negadas e todos os conectores desligados`,
      );
      const reduzido = finalizar(true, true);
      fs.writeFileSync(arquivo, JSON.stringify(reduzido), { encoding: "utf8", mode: 0o600 });
      denyEscritas = ((reduzido.permissions as { deny?: string[] } | undefined)?.deny ?? []).length;
    }
    log.info(s.a("hook"), `settings escrito (${allow.length} allow, ${ask.length} ask, ${denyEscritas} deny)`);
    return arquivo;
  } catch (err) {
    log.erro(
      s.a("hook"),
      `não consegui escrever o settings de hooks: ${err instanceof Error ? err.message : err}`,
      `o agente vai subir SEM status determinístico e SEM as regras de permissão do ` +
        `descritor, o que é mais permissivo do que o desenhado: conferir permissão de ` +
        `escrita em ${pastaDeHooks(s)} e reiniciar o serviço`,
    );
    return null;
  }
}

/** O card do Admin é a sessão paralela cujo agente pai é o Admin (id "admin"). */
export function ehCardDoAdmin(s: Sessao): boolean {
  return s.papel !== "principal" && s.agentePaiId === "admin";
}

/** Junta os arquivos de identidade da sessão num só, a cada spawn (o dono pode ter
 *  editado um deles entre uma subida e outra). Na principal entra o
 *  `config.identidadeArquivo`; na paralela, a lista `identidade` dela (a persona da
 *  principal não se herda). Arquivo que falta é registrado e os outros seguem: uma
 *  persona incompleta ainda é melhor que uma sessão que nem sobe.
 *  Exceção: o card do Admin (que roda no host como root) mantém a identidade do Admin, porque
 *  é nela que ficam as regras de segurança do servidor; as dos agentes de trabalho não se herdam. */
export function montarIdentidade(s: Sessao): { arquivo: string | null; texto: string | null; problema?: string } {
  const exigida = ehCardDoAdmin(s);
  const comoResolver = "regravar o ambiente do Admin com sudo dgclaw atualizar (ou ./install.sh) e abrir o card de novo; nenhum processo foi aberto";
  const relativos = [
    ...(s.descritor.config.identidadeArquivo?.trim()
      ? [s.descritor.config.identidadeArquivo.trim()]
      : []),
    ...s.identidade,
  ];
  if (exigida && !s.descritor.config.identidadeArquivo?.trim()) {
    return { arquivo: null, texto: null, problema: `o descritor do Admin não tem o campo identidadeArquivo, então o card não tem as regras de segurança do Admin. O que fazer: ${comoResolver}.` };
  }
  if (!relativos.length) return { arquivo: null, texto: null };
  const partes: string[] = [];
  let leitura: string | null = null;
  let obrigatorioVazio = false;
  for (const [indice, rel] of relativos.entries()) {
    const caminho = path.resolve(s.descritor.config.cwd, rel);
    try {
      const lido = fs.readFileSync(caminho, "utf8").trim();
      // O arquivo obrigatório (o primeiro, identidadeArquivo) é conferido à parte: a persona do card não pode mascarar um vazio.
      if (exigida && indice === 0 && !lido.replace(/[\s-]/g, "")) obrigatorioVazio = true;
      partes.push(lido);
    } catch (err) {
      leitura ??= `não consegui ler o arquivo de identidade do Admin (${caminho}): ${err instanceof Error ? err.message : err}`;
      log.erro(
        s.a("spawn"),
        `não consegui ler o arquivo de identidade ${caminho}: ${err instanceof Error ? err.message : err}`,
        "conferir o caminho em identidade/identidadeArquivo no descritor (relativo à casa do agente); a sessão sobe sem esse trecho",
      );
    }
  }
  // O card do Admin só abre com a identidade montada e gravada de verdade: o resultado desta montagem decide.
  if (exigida && leitura) return { arquivo: null, texto: null, problema: `${leitura}. O que fazer: ${comoResolver}.` };
  if (!partes.length) return { arquivo: null, texto: null };
  const texto = partes.join("\n\n---\n\n");
  if (exigida && (obrigatorioVazio || !texto.replace(/[\s-]/g, ""))) {
    return { arquivo: null, texto: null, problema: `o arquivo de identidade do Admin está vazio. O que fazer: ${comoResolver}.` };
  }
  try {
    const dir = pastaDeHooks(s);
    fs.mkdirSync(dir, { recursive: true });
    const arquivo = path.join(dir, `${s.descritor.id}.identidade.md`);
    fs.writeFileSync(arquivo, texto, "utf8");
    return { arquivo, texto };
  } catch (err) {
    log.erro(
      s.a("spawn"),
      `não consegui gravar a identidade concatenada: ${err instanceof Error ? err.message : err}`,
      `conferir permissão de escrita em ${pastaDeHooks(s)}; a sessão sobe sem a identidade`,
    );
    if (exigida) {
      return { arquivo: null, texto: null, problema: `não consegui gravar a identidade do Admin em ${pastaDeHooks(s)}: ${err instanceof Error ? err.message : err}. O que fazer: conferir a permissão de escrita nessa pasta e abrir o card de novo; nenhum processo foi aberto.` };
    }
    return { arquivo: null, texto: null };
  }
}
