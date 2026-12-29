import path from "node:path";
import fs from "node:fs";
import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import { configDirDoClaude } from "../provedores/claude.js";
import { codexHomeDe } from "../provedores/codex.js";
import { loginExpiradoNoFimDoTranscript } from "../transcript.js";
import { ctxLeve } from "./configuracao.js";
import { cancelarStopPendente } from "./eventos.js";
import { registrarErroDeTurno } from "./resposta.js";

// --- login expirado --------------------------------------------------------
//
// Caso real de 19/10/2026: o OAuth do Claude morreu (token vencido e o refresh falhou), mas o
// .credentials.json continuou no disco. O runner dizia `idle` e o agente parou de responder sem
// que nada aparecesse na conversa. Diferente do "sem login" de primeira vez, aqui a sessão TEM
// conversa: ela nunca é trocada por uma nova, volta por retomada (`--resume`).

/** O arquivo da credencial do motor: `.credentials.json` do Claude ou `auth.json` do CODEX_HOME do Codex. */
export function arquivoDaCredencial(s: Sessao): string {
  const ctx = s.ctxVivo ?? ctxLeve(s);
  if (s.motor.provedor === "codex") {
    const home = ctx.env.CODEX_HOME ?? codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
    return path.join(home, "auth.json");
  }
  return path.join(configDirDoClaude(ctx), ".credentials.json");
}

/** Quando a credencial do motor foi gravada pela última vez (ms); 0 se não dá para saber. */
export function credencialGravadaEm(s: Sessao): number {
  const arquivo = arquivoDaCredencial(s);
  try {
    return fs.statSync(arquivo).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      log.aviso(s.a("login"), `não consegui ler a data de ${arquivo}: ${err instanceof Error ? err.message : err}`);
    }
    return 0;
  }
}

export function horaDe(ms: number): string {
  return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** Procura o erro sintético de login no fim do transcript e, se estiver lá, entra em login expirado. */
export function conferirLoginExpiradoNoTranscript(s: Sessao, desdeMs: number, origem: string): boolean {
  if (s.motor.provedor !== "claude" || !s.estado.sessionId) return false;
  const prova = loginExpiradoNoFimDoTranscript(
    s.estado.sessionId,
    Math.max(desdeMs, credencialGravadaEm(s)),
    s.estado.config.envExtra?.CLAUDE_CONFIG_DIR,
  );
  if (!prova.expirado) return false;
  marcarLoginExpirado(s, `transcript (${origem})`, prova.quando, null);
  return true;
}

/**
 * O Claude não consegue mais autenticar: tira o agente de `working`/`idle` para `errored` e começa a
 * vigiar a credencial. `quando` é a hora do erro quando se sabe (transcript); sem ela vale agora.
 */
export function marcarLoginExpirado(s: Sessao, origem: string, quando: number | null, detalhe: string | null): void {
  const em = quando ?? Date.now();
  // Vale para toda origem (hook, transcript, rollout): o card guarda o erro mesmo que o processo caia depois.
  registrarErroDeTurno(s, "login", em);
  if (s.estado.statusReason === "runner:login-expirado") return;
  cancelarStopPendente(s);
  s.loginExpiradoEmMs = em;
  const assinatura = s.escolhaVigente.auth === "assinatura";
  const hora = horaDe(em);
  const codex = s.motor.provedor === "codex";
  const mensagem = codex
    ? assinatura
      ? `O login da conta do ChatGPT de ${s.slug} expirou às ${hora}: a credencial existe, mas o Codex não conseguiu renová-la. ` +
        `Desde então ele não responde. O que fazer: reconectar a conta pelo cartão de login da conversa ou rodando ` +
        `\`codex login --device-auth\` no terminal do agente; o runner reinicia a mesma sessão sozinho depois do login.`
      : `O Codex recusou a chave de API de ${s.slug} às ${hora}. Desde então ele não responde. ` +
        `O que fazer: conferir a chave da OpenAI no Cofre do painel e reiniciar o agente.`
    : assinatura
    ? `O login da conta do Claude de ${s.slug} expirou às ${hora}: a credencial existe, mas o Claude não conseguiu renová-la. ` +
      `Desde então ele não responde. O que fazer: reconectar a conta pela conversa (cartão "Conectar o seu Claude") ou digitando ` +
      `/login no terminal dele; o runner reinicia a mesma sessão sozinho depois do login.`
    : `O Claude recusou a credencial de ${s.slug} às ${hora} (modo ${s.escolhaVigente.auth}). Desde então ele não responde. ` +
      `O que fazer: conferir a chave ou o token no Cofre do painel e reiniciar o agente.`;
  s.mudar({
    status: "errored",
    error: mensagem,
    statusReason: "runner:login-expirado",
    motivo: "login",
    loginExpiradoEm: new Date(em).toISOString(),
    hookLatched: true,
    currentTool: null,
  });
  log.erro(
    s.a("login"),
    `login expirado detectado por ${origem} (${hora})${detalhe ? `: "${detalhe}"` : ""}`,
    assinatura
      ? `reconectar a conta pelo cartão de login da conversa ou ${codex ? "por `codex login --device-auth`" : "pelo /login"} no terminal; quando o ${codex ? "auth.json" : ".credentials.json"} ficar mais novo que este aviso, o runner reinicia a mesma sessão sozinho`
      : "conferir a chave ou o token no Cofre e reiniciar o agente",
  );
  if (assinatura) vigiarCredencial(s);
}

/** De 30 em 30 s: a credencial ficou mais nova que o erro? Cobre login pelo terminal e várias agentes na mesma conta. */
export function vigiarCredencial(s: Sessao): void {
  pararVigiaDoLoginExpirado(s);
  s.vigiaDoLoginExpirado = setInterval(() => {
    if (s.estado.statusReason !== "runner:login-expirado" || s.loginExpiradoEmMs === null) {
      pararVigiaDoLoginExpirado(s);
      return;
    }
    if (credencialGravadaEm(s) > s.loginExpiradoEmMs) retomarAposLoginExpirado(s, "credencial renovada no disco");
  }, s.vigiaLoginExpiradoMs);
  s.vigiaDoLoginExpirado.unref();
}

export function pararVigiaDoLoginExpirado(s: Sessao): void {
  if (s.vigiaDoLoginExpirado) {
    clearInterval(s.vigiaDoLoginExpirado);
    s.vigiaDoLoginExpirado = null;
  }
}

/** Reinicia RETOMANDO a mesma conversa (o mesmo `parar` + `subir("retomar")` do POST /reiniciar). */
export function retomarAposLoginExpirado(s: Sessao, motivo: string): void {
  pararVigiaDoLoginExpirado(s);
  log.info(s.a("login"), `${motivo}: reiniciando a sessão ${s.estado.sessionId ?? "(sem id)"} por retomada`);
  s.parar("login reconectado: retomando a mesma sessão");
  setTimeout(() => {
    s.subir("retomar").catch((err) =>
      log.erro(
        s.a("login"),
        `a retomada depois do login falhou: ${err instanceof Error ? err.message : err}`,
        "reiniciar o agente pelo painel (POST /api/agents/:id/reiniciar); a conversa continua no disco",
      ),
    );
  }, 1_500).unref();
}

/** O erro de login guardado já deixou de valer? Na assinatura, a credencial foi regravada depois dele (também vale quando o
 *  serviço reinicia). Com chave ou token não há arquivo com data: sem PTY, a próxima subida relê o cofre. */
export function erroDeLoginSuperado(s: Sessao, semPty: boolean): boolean {
  if (s.ultimoErro?.categoria !== "login") return false;
  return s.escolhaVigente.auth === "assinatura" ? credencialGravadaEm(s) > s.ultimoErro.em : semPty;
}

/** Fecha o incidente ao subir de novo. Se a credencial renovou, guarda o recado para o agente. */
export function encerrarIncidenteDeLogin(s: Sessao): void {
  pararVigiaDoLoginExpirado(s);
  if (erroDeLoginSuperado(s, true)) {
    s.ultimoErro = null;
    s.gravarNoDisco();
  }
  if (s.loginExpiradoEmMs === null) return;
  const expirouEm = s.loginExpiradoEmMs;
  s.loginExpiradoEmMs = null;
  if (credencialGravadaEm(s) > expirouEm) {
    s.recadoDeLogin = { expirouEm, voltouEm: Date.now() };
  } else {
    log.aviso(
      s.a("login"),
      `a sessão voltou a subir sem que a credencial tenha sido renovada desde ${horaDe(expirouEm)}; ` +
        `se o login ainda estiver expirado, o próximo turno vai falhar de novo e o aviso reaparece`,
    );
  }
  s.mudar({ loginExpiradoEm: null });
}

/** Um recado só por incidente, depois que a sessão voltou a idle, para o agente responder o que ficou pendente. */
export function entregarRecadoDeLogin(s: Sessao): void {
  const r = s.recadoDeLogin;
  if (!r) return;
  const texto =
    `<plataforma recado="login-reconectado" tipo="aviso" ts="${new Date().toISOString()}">` +
    `Aviso da plataforma, não do dono. O login expirou às ${horaDe(r.expirouEm)} e voltou às ${horaDe(r.voltouEm)}. ` +
    "Confira as últimas mensagens do dono e responda as pendentes.</plataforma>";
  log.info(s.a("login"), "entregando ao agente o recado de login reconectado");
  // O recado só deixa de existir depois de gravado na fila: se o disco falhou ("nao-gravado"), ele continua aqui e a entrega
  // é tentada de novo daqui a pouco (uma nova tentativa por vez), para o aviso não se perder numa falha passageira.
  if (s.enfileirarQuandoOcioso(texto) === "nao-gravado") {
    log.aviso(
      s.a("login"),
      "não consegui gravar o recado de login reconectado no arquivo da fila; ele continua guardado e tento de novo em alguns segundos",
    );
    if (!s.reentregaDoRecado) {
      s.reentregaDoRecado = setTimeout(() => {
        s.reentregaDoRecado = null;
        if (s.proc) entregarRecadoDeLogin(s);
      }, s.reintentoTelaBloqueadaMs);
      s.reentregaDoRecado.unref();
    }
    return;
  }
  s.recadoDeLogin = null;
}
