import pty from "node-pty";
import type { Sessao } from "../sessao.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gravarEstado, lerEstado } from "../config-runner.js";
import { log } from "../logger.js";
import { MascaraDeFluxo } from "../mascara.js";
import { type CtxMotor, ErroDeMotor, redigirArgs } from "../provedores/motor.js";
import { motorDe } from "../provedores/motores.js";
import { conferirContaComRestricoes } from "../restricoes-conta.js";
import xtermHeadless from "@xterm/headless";
import { montarCtx, montarIdentidade } from "./configuracao.js";
import { COLUNAS_DO_TERMINAL, linhasDoTerminal, RESUME_MORREU_CEDO_MS } from "./constantes.js";
import { inspecionarRolloutPorId } from "../provedores/codex-rollout.js";
import { configDirDoClaude } from "../provedores/claude.js";
import { codexHomeDe } from "../provedores/codex.js";
import { inspecionarArquivoDaSessao } from "../transcript.js";
import { cancelarQuietoDeBoot, cancelarStopPendente, stopRealPendente } from "./eventos.js";
import { cancelarReintentoDaFila, devolverNaoEnviados, devolverSemRecibo } from "./fila.js";
import { limparFilaTravada, vigiarFilaTravada } from "./fila-travada.js";
import { usarLargurasDoClaude } from "./larguras.js";
import { conferirLoginExpiradoNoTranscript, encerrarIncidenteDeLogin } from "./login.js";
import { semAnsi } from "./telas.js";
import { aoReceberDados, descarregarMascara } from "./terminal.js";
import { pararVigiaDoStopPerdido, vigiarRolloutDoCodex, vigiarStopPerdido } from "./vigias.js";

/**
 * Sobe o agente. `modo`:
 *   "retomar": continua a sessão que já existe (`--resume`). É o caminho de
 *               todo boot do serviço: o cliente não pode perder a conversa
 *               porque a máquina reiniciou.
 *   "nova"   : sessão nova, guardando a anterior em `previousSessionId` para
 *               nada ser perdido sem volta.
 *
 * Devolve o modo com que realmente subiu: "retomar" vira "nova" quando o provedor
 * ou a forma de pagar mudaram desde o último spawn, porque o id da conversa antiga
 * pertence a outro CLI ou a outra conta e não abriria.
 */
export function subir(s: Sessao, modo: "retomar" | "nova"): Promise<"retomar" | "nova"> {
  // Em pausa nada abre o terminal (retomada, mensagem do dono, rotina, login): só o fim da pausa libera, e quem encerra a pausa já decide o que sobe.
  if (s.pausa) return Promise.resolve(recusarPorPausa(s, modo));
  // `geracao` é lida já aqui, antes de qualquer espera: uma parada ou um revive DEPOIS deste pedido cancela a subida, mesmo que ela ainda esteja na fila.
  const geracaoNoPedido = s.geracao;
  const entrar = (): Promise<"retomar" | "nova"> => enfileirarSubida(s, modo, geracaoNoPedido);
  // Um revive em curso decide qual conversa vale: quem chega no meio dele (resume, login, auto-restart)
  // espera ele terminar, senão o resume passava na frente e subia a conversa ORIGINAL.
  return contarSubida(s, s.reviveEmCurso ? s.reviveEmCurso.then(entrar, entrar) : entrar());
}

/** Conta a subida desde o pedido, antes de qualquer espera: o Parar sem terminal sabe que há o que cancelar. */
function contarSubida<T>(s: Sessao, op: Promise<T>): Promise<T> {
  s.subidasPendentes++;
  return op.finally(() => {
    s.subidasPendentes--;
  });
}

/** O boot do serviço: retoma a conversa, a não ser que o dono tenha mandado parar durante o modo seguro. */
export async function subirNoBoot(s: Sessao): Promise<void> {
  if (s.quarentena?.naoReabrir && s.quarentena.sessionId === s.estado.sessionId) {
    log.info(s.a("pty"), "não abro a conversa no boot: o dono apertou Parar durante o modo seguro. A próxima mensagem dele abre uma conversa nova");
    return;
  }
  await s.subir("retomar");
}

/** A pausa do modo seguro: o terminal está parado e nada o reabre enquanto o vigia segura a trava dele (ou até o /revive).
 *  `revisao` é a que o /pausar devolveu; null enquanto a contenção não terminou e na pausa que o próprio runner abriu. */
export interface Pausa {
  revisao: string | null;
  timer: NodeJS.Timeout | null;
}

/** De quanto em quanto tempo a pausa confere se o vigia ainda segura a trava. */
export const SONDA_DA_TRAVA_MS = 5_000;
const PRAZO_DA_SONDA_MS = 3_000;

/** O vigia segura um flock exclusivo nesta trava enquanto grava o modo seguro, e o kernel a solta se ele morrer.
 *  "erro" é não ter conseguido conferir: quem já está em pausa (ou em quarentena) trata como presa, porque abrir o terminal com a
 *  gravação pela metade é o que não pode. */
export function travaDoVigia(s: Sessao): Promise<"livre" | "presa" | "erro"> {
  const trava = path.join(s.descritor.config.cwd, ".dgclaw", "modo-seguro.lock");
  const duvida = (motivo: string): "erro" => {
    log.erro(s.a("pty"), `não consegui conferir a trava do modo seguro (${trava}): ${motivo}`, "conferir se o comando flock existe neste serviço e se ele lê o arquivo");
    return "erro";
  };
  try {
    fs.statSync(trava);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return Promise.resolve(e.code === "ENOENT" ? "livre" : duvida(e.message));
  }
  return new Promise((resolve) => {
    execFile("flock", ["-n", "-s", trava, "true"], { timeout: PRAZO_DA_SONDA_MS }, (err) => {
      if (!err) resolve("livre");
      else resolve((err.code as unknown) === 1 ? "presa" : duvida(err.message));
    });
  });
}

function recusarPorPausa(s: Sessao, modo: "retomar" | "nova"): "retomar" | "nova" {
  log.info(s.a("pty"), `pedido de subir (${modo}) adiado: a sessão está em pausa do modo seguro até o vigia terminar de gravar`);
  return modo;
}

function entrarEmPausa(s: Sessao): Pausa {
  const p: Pausa = { revisao: null, timer: null };
  s.pausa = p;
  log.info(s.a("pty"), "pausa do modo seguro: nada reabre o terminal enquanto o vigia segurar a trava dele");
  return p;
}

/** Vigia a trava enquanto a pausa vale. Livre sem /revive (o vigia morreu ou desistiu): a pausa acaba e a sessão volta. */
function sondarTrava(s: Sessao, p: Pausa): void {
  const olhar = async (): Promise<void> => {
    const trava = await travaDoVigia(s);
    if (s.pausa !== p) return;
    if (trava !== "livre") {
      sondarTrava(s, p);
      return;
    }
    encerrarPausa(s, "o vigia soltou a trava sem o /revive");
    if (!s.quarentena?.naoReabrir) await s.subir("retomar");
  };
  p.timer = setTimeout(() => {
    olhar().catch((err: unknown) =>
      log.erro(s.a("pty"), `não consegui devolver a sessão depois da pausa: ${err instanceof Error ? err.message : String(err)}`, "usar o botão Reiniciar do painel; a conversa continua no disco"),
    );
  }, s.intervaloDaSondaMs);
  p.timer.unref();
}

export type ResultadoDaPausa = "pausada" | "cancelada" | "nao-morreu" | "sem-trava" | "nao-gravou";

/** Entra em pausa, põe a conversa atual em quarentena e para o terminal, tudo na parte síncrona (nenhum await entre a conferência
 *  da revisão, feita por quem chama, e a pausa). Só responde "pausada" com a contenção confirmada e o vigia segurando a trava.
 *  Nas falhas a pausa acaba e a quarentena fica, a não ser que ela não tenha sido gravada: aí nada muda e o terminal segue. */
export function pausar(s: Sessao): Promise<ResultadoDaPausa> {
  const p = entrarEmPausa(s);
  const anterior = s.quarentena;
  const jaParado = anterior?.naoReabrir && anterior.sessionId === s.estado.sessionId;
  if (!s.guardarQuarentena({ sessionId: s.estado.sessionId, ...(jaParado ? { naoReabrir: true as const } : {}) })) {
    // Se só o fsync da pasta falhou, o arquivo novo já está no lugar: regrava o anterior.
    s.guardarQuarentena(anterior);
    encerrarPausa(s, "não consegui gravar a quarentena");
    return Promise.resolve("nao-gravou");
  }
  let parada: Promise<boolean> = Promise.resolve(true);
  if (s.proc) parada = pararEEsperar(s, "pausa a pedido do vigia");
  else s.parar("pausa a pedido do vigia");
  return conferirPausa(s, p, parada);
}

async function conferirPausa(s: Sessao, p: Pausa, parada: Promise<boolean>): Promise<ResultadoDaPausa> {
  let morreu = await parada;
  while (s.saidaPendente || s.varreduras.size > 0) {
    await Promise.all([s.saidaPendente, ...s.varreduras]);
  }
  if ((await conterProcessosLargados(s, "pausa a pedido do vigia")).length > 0) morreu = false;
  const trava = morreu ? await travaDoVigia(s) : "presa";
  if (s.pausa !== p) return "cancelada";
  if (!morreu) {
    encerrarPausa(s, "o terminal não morreu");
    return "nao-morreu";
  }
  if (trava === "livre") {
    encerrarPausa(s, "ninguém segura a trava do vigia");
    return "sem-trava";
  }
  p.revisao = s.revisao;
  sondarTrava(s, p);
  return "pausada";
}

/** Encerra a pausa sem abrir a sessão. Devolve true se havia uma. */
export function encerrarPausa(s: Sessao, motivo: string): boolean {
  const p = s.pausa;
  if (!p) return false;
  if (p.timer) clearTimeout(p.timer);
  s.pausa = null;
  log.info(s.a("pty"), `a pausa do modo seguro acabou (${motivo})`);
  return true;
}

/** Fila reservada ANTES de qualquer await: duas chamadas que esperavam a mesma faxina passavam juntas
 *  pela guarda `s.proc` ainda nula e faziam dois spawn. A segunda agora só roda depois da primeira
 *  e cai em "pedido de subir ignorado". O erro da anterior vai para o chamador dela, não envenena a fila. */
function enfileirarSubida(s: Sessao, modo: "retomar" | "nova", geracaoNoPedido: number): Promise<"retomar" | "nova"> {
  const seguir = (): Promise<"retomar" | "nova"> => subirSerializado(s, modo, geracaoNoPedido);
  const minha = s.filaDeSubida.then(seguir, seguir);
  s.filaDeSubida = minha;
  return minha;
}

/**
 * Sessão NOVA guardando a anterior, como uma operação só: espera o claude antigo morrer (e o grupo dele
 * ser varrido) e sobe o novo. Com os dois vivos ao mesmo tempo o novo caiu com código 129 meio segundo
 * depois de subir (Wells, 30/10/2026). Dois revives simultâneos dividem a mesma operação.
 * Um parar() (remove, suspender) durante a espera cancela a subida, inclusive antes de o PTY antigo sair.
 */
export function reviver(s: Sessao): Promise<void> {
  if (s.reviveEmCurso) return s.reviveEmCurso;
  encerrarPausa(s, "revive");
  s.geracao++;
  const op = contarSubida(s, (async () => {
    // O parar() roda na parte síncrona de pararEEsperar: a marca lida logo depois já o inclui,
    // e qualquer parada posterior (a do remove) a torna velha. Pedidos de subir anteriores ao revive ficam velhos também.
    const parada = pararEEsperar(s, "revive");
    const marca = s.geracao;
    await parada;
    // Direto na fila, sem passar pela espera do revive: esperar por si mesmo seria um deadlock.
    await enfileirarSubida(s, "nova", marca);
  })()).finally(() => {
    if (s.reviveEmCurso === op) s.reviveEmCurso = null;
  });
  s.reviveEmCurso = op;
  return op;
}

/** O histórico do id existe no disco? Claude: o mesmo transcript que o painel lê (transcript.ts), procurado na pasta de
 *  configuração que o motor realmente usa (configDirDoClaude). Codex: o rollout, em qualquer dia com sessão (o limite
 *  de 45 dias da busca do vigia não serve aqui, porque uma conversa antiga ainda abre e abandoná-la por engano é pior
 *  que a falha de 4 s); o caminho achado vai para o vigia, que não o procuraria de novo só nos últimos 45 dias.
 *  Só a ausência comprovada (ENOENT) leva à sessão nova. Qualquer outro erro de leitura (permissão, pasta que não
 *  abre) conta como existente e mantém o --resume, como era antes, com um aviso no log. */
function conversaNoDisco(s: Sessao, ctx: CtxMotor, sessionId: string): { existe: boolean; rollout: string | null } {
  if (s.motor.provedor === "codex") {
    const home = ctx.env.CODEX_HOME ?? codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
    const r = inspecionarRolloutPorId(sessionId, home);
    if (r.estado === "inconclusivo") {
      log.aviso(
        s.a("pty"),
        `não consegui conferir se o rollout da sessão ${sessionId} está no disco (${r.motivo}); mantenho o --resume em vez de abandonar a conversa`,
      );
      return { existe: true, rollout: null };
    }
    return { existe: r.estado === "achou", rollout: r.estado === "achou" ? r.arquivo : null };
  }
  const r = inspecionarArquivoDaSessao(sessionId, configDirDoClaude(ctx));
  if (r.estado === "inconclusivo") {
    log.aviso(
      s.a("pty"),
      `não consegui conferir se o histórico da sessão ${sessionId} está no disco (${r.motivo}); mantenho o --resume em vez de abandonar a conversa`,
    );
    return { existe: true, rollout: null };
  }
  return { existe: r.estado === "achou", rollout: null };
}

async function subirSerializado(s: Sessao, modo: "retomar" | "nova", geracaoNoPedido: number): Promise<"retomar" | "nova"> {
  // Se o PTY anterior saiu sozinho, o grupo dele pode ainda ter filhos vivos: espera a faxina
  // terminar para nunca ter dois claude na mesma sessão (Layla, 30/10/2026).
  // Em laço: enquanto se espera, a saída de outro PTY pode ter começado uma varredura nova.
  while (s.saidaPendente || s.varreduras.size > 0) {
    await Promise.all([s.saidaPendente, ...s.varreduras]);
  }
  // parar() com s.proc nulo (revive esperando a faxina) não tinha o que matar e respondia "parado",
  // mas o claude subia mesmo assim quando a faxina acabava.
  if (s.geracao !== geracaoNoPedido) {
    log.info(
      s.a("pty"),
      `pedido de subir (${modo}) cancelado: chegou uma parada ou um revive enquanto ele esperava a faxina do PTY anterior`,
    );
    return modo;
  }
  if (s.pausa) return recusarPorPausa(s, modo);
  if (s.grupoQueSobrou !== null) {
    const pgid = s.grupoQueSobrou;
    if (grupoVivo(pgid)) {
      const cmd = `ps -o pid,pgid,stat,cmd -g ${pgid}`;
      log.erro(
        s.a("pty"),
        `não subo outro ${s.motor.binario}: o processo antigo (pid/pgid ${pgid}) continuou com processos vivos depois do SIGTERM e do SIGKILL, e um segundo agente na mesma sessão corrompe a conversa`,
        `conferir com "${cmd}" e encerrar à mão; na próxima tentativa de subir o runner confere de novo`,
      );
      s.mudar({
        status: "errored",
        error: `O processo antigo do agente (pid/pgid ${pgid}) não morreu e ainda segura a sessão. Para conferir: ${cmd}. Quando ele sumir, tente subir de novo.`,
        statusReason: "runner:antigo-vivo",
      });
      return modo;
    }
    log.info(s.a("pty"), `o grupo antigo (pgid ${pgid}) sumiu; sigo com o spawn`);
    s.grupoQueSobrou = null;
  }
  if (s.proc) {
    log.info(s.a("pty"), `pedido de subir ignorado: já existe PTY vivo (pid ${s.proc.pid})`);
    return s.modoDoUltimoSpawn ?? modo;
  }
  // Conversa em quarentena nunca é retomada: com o vigia ainda gravando, espera em pausa; com a trava livre, sobe uma nova.
  if (modo === "retomar" && s.quarentena) {
    if (s.quarentena.sessionId !== s.estado.sessionId) {
      s.guardarQuarentena(null);
    } else {
      const trava = await travaDoVigia(s);
      if (s.geracao !== geracaoNoPedido) {
        log.info(s.a("pty"), `pedido de subir (${modo}) cancelado: chegou uma parada ou um revive durante a conferência da trava do modo seguro`);
        return modo;
      }
      if (s.pausa) return recusarPorPausa(s, modo);
      if (trava !== "livre") {
        sondarTrava(s, entrarEmPausa(s));
        return recusarPorPausa(s, modo);
      }
      log.info(s.a("pty"), `a sessão ${s.quarentena.sessionId ?? "(sem id)"} está em quarentena pelo modo seguro: subo uma conversa nova`);
      modo = "nova";
    }
  }
  s.marcarAtividade();
  encerrarIncidenteDeLogin(s);

  const { escolha, problemas, catalogo } = s.lerEscolha();
  for (const p of problemas) log.erro(s.a("escolha"), p.motivo, p.comoResolver);
  s.escolhaVigente = escolha;
  s.motor = motorDe(escolha.provedor);

  // O id guardado só abre no CLI e na conta que o criaram. Sem `escolha` gravada (estado
  // de antes desta função existir) o CLI era o Claude.
  const gravada = lerEstado(s.arquivoDeEstado).escolha ?? (s.estado.sessionId ? { provedor: "claude", auth: "", modelo: "" } : null);
  if (
    modo === "retomar" &&
    s.estado.sessionId &&
    gravada &&
    (gravada.provedor !== escolha.provedor || (gravada.auth && gravada.auth !== escolha.auth))
  ) {
    log.info(
      s.a("pty"),
      `o provedor ou a forma de pagar mudou (de ${gravada.provedor}${gravada.auth ? `/${gravada.auth}` : ""} ` +
        `para ${escolha.provedor}/${escolha.auth}): o id ${s.estado.sessionId} é de outro CLI ou de outra conta, ` +
        `então subo uma conversa NOVA e guardo a antiga em previousSessionId`,
    );
    modo = "nova";
  }

  // Restrições do dono: a conta conectada pode ser de uma organização com política remota, que vence a trava
  // local. Vale para abrir e para retomar (as duas passam por aqui). Sem restrição ativa nada muda.
  if (escolha.provedor === "claude") {
    const conf = await conferirContaComRestricoes(s.ambienteDaEscolha(escolha, catalogo).env, s.descritor.config.cwd);
    if (!conf.ok) {
      recusarPorRestricao(s, conf.mensagem, conf.comoResolver);
      s.modoDoUltimoSpawn = modo;
      return modo;
    }
    // A conferência é um await: uma parada ou um revive que chegaram nela cancelam a subida.
    if (s.geracao !== geracaoNoPedido) {
      log.info(s.a("pty"), `pedido de subir (${modo}) cancelado: chegou uma parada ou um revive durante a conferência da conta`);
      return modo;
    }
  }

  // O card do Admin não abre sem as regras de segurança do Admin (vale nos dois motores).
  // A decisão usa o resultado da própria montagem (leitura e gravação), a mesma que o motor vai receber.
  const identidade = montarIdentidade(s);
  if (identidade.problema) {
    s.mudar({ status: "errored", error: identidade.problema, statusReason: "runner:identidade-admin" });
    log.erro(s.a("spawn"), `card do Admin não abriu: ${identidade.problema}`, "ver o que fazer na própria mensagem");
    s.modoDoUltimoSpawn = modo;
    return modo;
  }

  const ctx = montarCtx(s, escolha, catalogo, identidade);
  s.ctxVivo = ctx;

  // SEM LOGIN, O PTY SOBE ASSIM MESMO, E ISSO É DELIBERADO.
  //
  // A primeira versão desta guarda barrava o spawn, e ela consertava um
  // problema criando outro. O que ela consertava continua valendo: um agente
  // sem credencial parava na tela de escolha de conta, reportava `idle`, e
  // engolia em silêncio tudo o que o cliente escrevesse.
  //
  // O que ela quebrou: sem PTY, o terminal do cartão fica PRETO, e a tela de
  // login era justamente por onde o dono logava: pelo cartão, sem precisar de
  // terminal na máquina. A guarda tirou o único caminho de login de quem não
  // tem ssh, que é o motivo de o cartão existir.
  //
  // Então agora são as duas coisas ao mesmo tempo, que nunca foram opostas:
  // o PTY nasce e o dono vê a tela de login no cartão, E o estado vai para
  // `errored` com o motivo, o que faz o `POST /input` do cliente ser recusado
  // com 409 SEM_LOGIN em vez de virar texto digitado numa tela de login.
  // Quem digita PELO TERMINAL (terminal_input, o dono) continua passando: é
  // outro caminho, e é o caminho do login.
  //
  // A FALTA DE CHAVE é outro caso: nos modos `api` e `token` não há tela de login
  // para mostrar, e subir o CLI sem a chave o faria cair na assinatura sem ninguém
  // pedir. Aí o PTY NÃO sobe: a sessão fica `errored` com o motivo.
  const recusa = s.motor.motivoSemLogin(ctx);
  if (recusa?.tipo === "chave") {
    // O erro do estado é o que o painel mostra: precisa dizer também o que fazer.
    s.mudar({ status: "errored", error: `${recusa.mensagem} O que fazer: ${recusa.comoResolver}.`, statusReason: "runner:sem-chave" });
    log.erro(s.a("pty"), recusa.mensagem, recusa.comoResolver);
    s.modoDoUltimoSpawn = modo;
    return modo;
  }
  if (recusa) {
    log.erro(s.a("pty"), recusa.mensagem, "logar pelo terminal do cartão; o runner assume assim que a credencial aparecer");
  }

  // O preparo pode demorar (o login por chave do Codex leva alguns segundos): já é `spawning`.
  s.mudar({ status: "spawning", error: null, statusReason: "runner:preparando" });
  try {
    await s.motor.preparar(ctx);
    s.codexHomeUsado = s.motor.provedor === "codex" ? (ctx.env.CODEX_HOME ?? null) : null;
  } catch (err) {
    for (const f of ctx.limpezas) f();
    const erro =
      err instanceof ErroDeMotor
        ? err
        : new ErroDeMotor(
            `O preparo do ${s.motor.binario} falhou: ${err instanceof Error ? err.message : String(err)}`,
            "runner:preparo-falhou",
            "ver o log do runner e tentar de novo",
          );
    s.mudar({ status: "errored", error: erro.message, statusReason: erro.statusReason });
    log.erro(s.a("pty"), erro.message, erro.comoResolver);
    s.modoDoUltimoSpawn = modo;
    return modo;
  }

  // O preparo é um await de segundos (login por chave do Codex): uma parada ou um revive que cheguem
  // nele também cancelam a subida. Ainda não mexemos no sessionId, então nada da conversa muda.
  if (s.geracao !== geracaoNoPedido) {
    for (const f of ctx.limpezas) f();
    log.info(s.a("pty"), `pedido de subir (${modo}) cancelado: chegou uma parada ou um revive durante o preparo do ${s.motor.binario}`);
    s.mudar({ status: s.estado.sessionId ? "resumable" : "stopped", statusReason: "runner:subida-cancelada" });
    return modo;
  }

  // Um id que nunca gravou conversa (a sessão morreu antes de o primeiro pedido virar turno) não abre: o
  // `--resume` falharia em segundos e só então subiria uma sessão nova. Já sobe a nova, sem a falha.
  let rolloutDaRetomada: string | null = null;
  const conversa = modo === "retomar" && s.estado.sessionId ? conversaNoDisco(s, ctx, s.estado.sessionId) : null;
  if (conversa) rolloutDaRetomada = conversa.rollout;
  if (conversa && !conversa.existe) {
    log.aviso(
      s.a("pty"),
      `não retomo a sessão ${s.estado.sessionId}: o histórico dela não está no disco (${s.motor.provedor === "codex" ? "rollout do Codex" : "transcript do Claude"} sem esse id), ` +
        `o que quase sempre quer dizer que ela morreu antes de o primeiro pedido virar turno. ` +
        `Subo uma sessão NOVA e guardo a antiga em previousSessionId`,
    );
    modo = "nova";
  }

  let args: string[];
  if (modo === "retomar" && s.estado.sessionId) {
    args = s.motor.argsRetomar(ctx, s.estado.sessionId);
    s.spawnSemRetomada = false;
    s.retomando = { sessionId: s.estado.sessionId, em: Date.now() };
    s.mudar({ status: "spawning", error: null, statusReason: "runner:resume" });
    log.info(s.a("pty"), `retomando a sessão ${s.estado.sessionId}`);
  } else {
    s.retomando = null;
    if (modo === "retomar") {
      log.info(s.a("pty"), "não há sessão anterior registrada; subindo uma sessão nova");
    }
    // O Codex não aceita pré-fixar o id: ele é descoberto no rollout depois do spawn.
    const novo = s.motor.provedor === "claude" ? randomUUID() : null;
    ctx.novoId = novo;
    s.mudar({
      status: "spawning",
      error: null,
      sessionId: novo,
      previousSessionId: s.estado.sessionId ?? s.estado.previousSessionId ?? null,
      statusReason: "runner:sessao-nova",
    });
    args = s.motor.argsNova(ctx);
    s.spawnSemRetomada = true;
    log.info(
      s.a("pty"),
      `sessão nova ${novo ?? "(o id será descoberto no rollout do Codex)"}` +
        (s.estado.previousSessionId ? ` (anterior guardada: ${s.estado.previousSessionId})` : ""),
    );
  }
  s.modoDoUltimoSpawn = modo;
  await spawn(s, ctx, args, modo === "retomar" ? rolloutDaRetomada : null);

  // Depois do spawn, e não antes: o `mudar` do spawn põe `spawning`, e este
  // aqui é que fica valendo. Sem isto o boot-timer de 8s marcaria `idle` e o
  // painel voltaria a dizer que está tudo bem.
  if (recusa && s.proc) {
    s.mudar({ status: "errored", error: recusa.mensagem, statusReason: "runner:sem-login" });
    esperarLogin(s);
  }
  return modo;
}

const { Terminal } = xtermHeadless;

export async function spawn(s: Sessao, ctx: CtxMotor, args: string[], rolloutDaRetomada: string | null = null): Promise<void> {
  const cwd = ctx.cwd;
  const binario = s.motor.binario;

  log.info(s.a("pty"), `subindo: ${binario} ${redigirArgs(args).join(" ")}`);
  log.info(s.a("pty"), `casa: ${cwd}`);
  let esteProc: pty.IPty;
  try {
    esteProc = pty.spawn(binario, args, {
      name: "xterm-256color",
      cols: COLUNAS_DO_TERMINAL,
      rows: linhasDoTerminal(s.motor.provedor),
      cwd,
      env: ctx.env,
    });
  } catch (err) {
    for (const f of ctx.limpezas) f();
    const motivo = err instanceof Error ? err.message : String(err);
    s.mudar({ status: "errored", error: motivo, statusReason: "runner:spawn-falhou" });
    log.erro(
      s.a("pty"),
      `pty.spawn("${binario}") falhou em ${cwd}: ${motivo}`,
      `conferir se o executável "${binario}" está no PATH DESTE serviço ` +
        `(systemctl show dgclaw-agent-${s.descritor.slug} -p Environment) e se a casa do agente existe`,
    );
    return;
  }
  s.proc = esteProc;
  s.subagentesAtivos.clear();

  log.info(s.a("pty"), `PTY de pé, pid ${esteProc.pid}`);
  s.buffer = [];
  s.bufferBytes = 0;
  // Um emulador por spawn, do mesmo tamanho do PTY: a tela do terminal novo começa limpa, e o anterior é descartado.
  s.emulador?.dispose();
  s.emulador = new Terminal({ cols: COLUNAS_DO_TERMINAL, rows: linhasDoTerminal(s.motor.provedor), scrollback: 200, allowProposedApi: true });
  if (s.motor.provedor === "claude") usarLargurasDoClaude(s.emulador);
  s.emuladorNaoConfiavel = null;
  s.emuladorPendente = 0;
  s.ptyPausadoPeloEmulador = false;
  s.caudaDaTela = "";
  s.spawnEm = Date.now();
  s.mudouODiagnostico();
  // Hooks vivos é uma prova DESTE terminal: o do spawn anterior não vale para o novo (semHooksDeVerdade e o
  // recibo dependem disso).
  s.hooksVivos = false;
  s.subagentePerdido = false;
  s.estado.hookActive = false;
  // A caixa do terminal novo está vazia: o rascunho do dono no terminal antigo não suspende mais nada.
  s.digitacaoSuspensaEm = null;
  // O terminal novo ainda não confirmou qual conversa abriu.
  s.conversaAberta = null;
  // O Enter que o dono deu no terminal ANTIGO nunca vira recibo do novo: sem isto o primeiro pedido do terminal novo seria
  // tratado como ambíguo e retido como incerto.
  s.enterManualPendente = null;
  s.mudar({ status: "spawning", statusReason: "runner:spawn" });
  // O terminal é novo e a caixa dele está vazia: o que com certeza não saiu no anterior volta para a frente da fila.
  devolverNaoEnviados(s);
  // O id da conversa só vale para este CLI e esta conta: grava de quem é, para o boot seguinte decidir.
  gravarEstado({ escolha: ctx.escolha }, s.arquivoDeEstado);

  const pararVigias: Array<() => void> = [];
  if (s.motor.provedor === "codex") pararVigias.push(vigiarRolloutDoCodex(s, esteProc, ctx, rolloutDaRetomada));
  pararVigias.push(vigiarFilaTravada(s, esteProc));

  // Uma máscara por spawn: o que o CLI escreve passa por ela antes de chegar ao buffer da tela e ao painel.
  const mascara = new MascaraDeFluxo(s.segredosParaMascara());
  s.mascaraAtual = mascara;
  esteProc.onData((d) => {
    // PTY largado por parar(): o que ele ainda escreve não pode sujar o buffer nem o status do atual.
    if (s.proc !== esteProc) return;
    aoReceberDados(s, d, mascara);
  });
  esteProc.onExit(({ exitCode, signal }) => {
    for (const parar of pararVigias) parar();
    for (const f of ctx.limpezas) f();
    // O líder do grupo morreu, mas o claude cria filhos (servidores MCP, subshells) no mesmo grupo,
    // e eles não morrem junto quando o líder cai por sinal. Sem varrer o grupo aqui, o runner subia
    // um claude novo ao lado dos órfãos. Vale para toda saída, pedida ou não.
    // Conjunto, não slot único: o onExit atrasado de um PTY largado pode chegar com a varredura do PTY
    // novo em curso, e sobrescrever a marca deixaria o subir() seguir com o grupo novo ainda vivo.
    const minha: Promise<void> = varrerGrupoOrfao(s, esteProc.pid, exitCode, signal).finally(() => {
      s.varreduras.delete(minha);
    });
    s.varreduras.add(minha);
    varreduraDoPty.set(esteProc, minha);
    // Saída de um PTY que parar() já tinha largado: o kill é assíncrono, e o
    // evento chega depois que a sessão pode ter subido outro PTY (suspensa e
    // acordada logo em seguida, ou revive). Tratar como saída "do atual"
    // apagaria o PTY novo e marcaria a sessão como caída.
    if (s.proc !== esteProc) {
      log.info(s.a("pty"), `PTY antigo (pid ${esteProc.pid}) terminou depois de ter sido encerrado de propósito (código ${exitCode})`);
      return;
    }
    descarregarMascara(s, mascara);
    pararVigiaDoStopPerdido(s);
    aoSair(s, exitCode, signal);
  });

  if (s.motor.usaHooks) vigiarStopPerdido(s, esteProc);

  // Rede de segurança do boot: se nenhum hook chegar (settings recusado, versão
  // do CLI sem hooks), o agente não pode ficar preso em "spawning" para sempre.
  // Mas "quieto" não é "pronto": um Claude travado (hooks sem processos no cgroup, 18/11/2026) também fica
  // quieto, e soltar a fila ali digita o pedido numa caixa que nunca vira turno. No Claude o idle sem hook
  // exige o prompt na tela ou o teto de espera, e o teto avisa no log.
  let avisouEspera = false;
  const olharBoot = (primeira: boolean): void => {
    if (s.estado.status !== "spawning" || s.proc !== esteProc) return;
    if (primeira) {
      // Um agente sem credencial não está `idle`: ele está parado numa tela de
      // login. Dizer `idle` aqui foi o que fez o painel mentir por horas.
      const semLogin = s.recusaDoMotor();
      if (semLogin) {
        s.mudar({ status: "errored", error: semLogin.mensagem, statusReason: "runner:sem-login" });
        return;
      }
      // A credencial existe, mas o fim do transcript pode já dizer que ela morreu (runner reiniciado
      // com a conta expirada): idle aqui seria o mesmo silêncio que este incidente nasceu para acabar.
      if (conferirLoginExpiradoNoTranscript(s, 0, "boot-timer")) return;
    }
    if (s.motor.usaHooks && !s.hooksVivos) {
      if (semAnsi(s.caudaDaTela).includes("? for shortcuts")) {
        s.mudar({ status: "idle", statusReason: "runner:boot-timer (prompt na tela, sem SessionStart)" });
        return;
      }
      const desdeSpawn = Date.now() - s.spawnEm;
      if (desdeSpawn < s.tetoBootSemSinalMs) {
        if (!avisouEspera) {
          avisouEspera = true;
          log.info(
            s.a("estado"),
            `o SessionStart não chegou em ${Math.round(desdeSpawn / 1000)}s e a tela ainda não mostra o prompt pronto; ` +
              `espero até ${Math.round(s.tetoBootSemSinalMs / 1000)}s antes de liberar a fila`,
          );
        }
        setTimeout(() => olharBoot(false), 500).unref();
        return;
      }
      log.aviso(
        s.a("estado"),
        `nenhum hook chegou em ${Math.round(desdeSpawn / 1000)}s desde o spawn e a tela não mostra o prompt pronto; ` +
          `marquei idle assim mesmo para a fila não ficar presa, e o primeiro texto pode cair num ${s.motor.binario} travado. ` +
          `Conferir os hooks do agente (limite de processos do container, runner-hook.mjs e a porta do runner) e a tela do terminal (GET /api/agents/:id/terminal)`,
      );
      s.mudar({ status: "idle", statusReason: `runner:boot-timer ${Math.round(s.tetoBootSemSinalMs / 1000)}s sem hook` });
      return;
    }
    s.mudar({ status: "idle", statusReason: `runner:boot-timer ${Math.round(s.bootTimerMs / 1000)}s` });
  };
  setTimeout(() => olharBoot(true), s.bootTimerMs).unref();
}

/**
 * Fica de olho até a credencial aparecer, e então sobe sozinho.
 *
 * O login é interativo e acontece FORA deste processo: alguém abre um terminal
 * na casa do agente e escolhe a conta (ou usa o login assistido do painel). Sem
 * isto aqui, o runner ficaria parado para sempre depois de logar, e a pessoa que
 * acabou de logar não teria como saber que ainda falta um passo: que era
 * justamente a reclamação de 27/08.
 *
 * Um minuto entre olhadas, e olhar custa um `stat`.
 */
export function esperarLogin(s: Sessao): void {
  if (s.esperandoLogin) return;
  s.esperandoLogin = setInterval(() => {
    if (s.recusaDoMotor()) return;
    trocarPorSessaoLimpa(s);
  }, 60_000);
  // Não segura o processo de pé só por causa deste relógio.
  s.esperandoLogin.unref?.();
}

/** A conta conectada não serve com as restrições do dono: a sessão fica sem abrir, com o motivo e o que fazer. */
export function recusarPorRestricao(s: Sessao, mensagem: string, comoResolver: string): void {
  s.mudar({ status: "errored", error: `${mensagem} O que fazer: ${comoResolver}.`, statusReason: "runner:restricao-conta" });
  log.erro(s.a("restricoes"), mensagem, comoResolver);
}

export function trocarPorSessaoLimpa(s: Sessao): void {
  if (s.esperandoLogin) {
    clearInterval(s.esperandoLogin);
    s.esperandoLogin = null;
  }
  // A sessão em que o login foi feito é DESCARTÁVEL: ela nasceu na tela de
  // escolha de conta e não tem conversa nenhuma. Trocar por uma limpa aqui é
  // o que evita o estrago de 27/08, quando logar dentro da sessão viva do
  // agente matou a conversa dele junto.
  log.info(s.a("pty"), "a credencial apareceu: trocando a sessão do login por uma limpa");
  s.parar("login concluído: trocando por uma sessão limpa");
  setTimeout(() => void s.subir("nova"), 1_500).unref();
}

/** Encerra o PTY sem matar o serviço. O agente fica `resumable` se tem sessão
 *  para voltar: é o estado que faz o painel mostrar o botão de acordar em vez
 *  de dizer que a plataforma sumiu. */
export function parar(s: Sessao, motivo: string, statusReason?: string): void {
  // Antes da guarda: com s.proc nulo ainda pode haver um subir() esperando a faxina, e é ele que cancelamos.
  s.geracao++;
  if (!s.proc) return;
  // Parada pedida nunca é "retomada que falhou". O kill é assíncrono e o `encerrando` volta a
  // false antes de a saída chegar; sem esquecer a retomada aqui, o SIGTERM no meio de uma
  // retomada (restart logo depois do boot) virava "a sessão não abriu" e o runner trocava a
  // conversa por uma sessão nova (Layla, jaula, 31/10/2026: código 143 em 5s).
  s.retomando = null;
  const antigoProc = s.proc;
  s.encerrando = true;
  try {
    s.proc.kill();
  } catch (err) {
    log.aviso(s.a("pty"), `kill do pid ${s.proc.pid} reclamou: ${err instanceof Error ? err.message : err}`);
  }
  registrarSaidaPendente(s, antigoProc);
  s.proc = null;
  s.subagentesAtivos.clear();
  s.encerrando = false;
  limparFilaTravada(s, "o terminal foi encerrado");
  cancelarQuietoDeBoot(s);
  cancelarReintentoDaFila(s);
  devolverSemRecibo(s, "o terminal foi encerrado antes do recibo");
  if (s.mascaraAtual) descarregarMascara(s, s.mascaraAtual);
  s.mudar({
    status: s.estado.sessionId ? "resumable" : "stopped",
    statusReason: statusReason ?? `runner:parado ${motivo}`,
  });
}

/** Como parar(), mas só volta depois que o processo antigo morreu de verdade.
 *  Na troca de forma de pagar o CLI antigo carrega no ambiente a chave do modo
 *  antigo (ex.: ANTHROPIC_API_KEY): subir o novo com o velho ainda vivo deixa uma
 *  janela em que o dono escolheu um modo e outro continua gastando (B6, card 4,
 *  12/10/2026). O SIGHUP do parar() não basta se o CLI o ignora; passado o prazo,
 *  vai SIGKILL no grupo inteiro (o node-pty faz o filho líder de sessão, então
 *  -pid pega também os servidores MCP). Nunca lança. Devolve true quando a morte
 *  foi confirmada (evento de saída ou grupo sem processos) e false quando o
 *  processo continua vivo depois do SIGKILL. */
export async function pararEEsperar(s: Sessao, motivo: string, prazoMs = 5_000): Promise<boolean> {
  const antigo = s.proc;
  if (!antigo) {
    // Sem PTY ainda pode haver um subir() esperando o preparo: invalida a geração dele, como parar() faz, para ele não criar
    // um PTY (com a escolha antiga) depois de quem pediu a parada já ter seguido.
    s.geracao++;
    return true;
  }
  const pid = antigo.pid;
  let saiu = false;
  let acordar: () => void = () => {};
  const saida = new Promise<void>((resolve) => {
    acordar = resolve;
  });
  antigo.onExit(() => {
    saiu = true;
    acordar();
  });
  s.parar(motivo);

  const esperar = async (ms: number): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const limite = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref();
    });
    await Promise.race([saida, limite]);
    if (timer) clearTimeout(timer);
  };

  await esperar(prazoMs);
  if (saiu) return true;

  let forcou = "mandei SIGKILL no grupo do processo";
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    forcou = "mandei SIGKILL só no processo";
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      forcou = `tentei o SIGKILL e não consegui (${err instanceof Error ? err.message : err})`;
    }
  }
  log.aviso(
    s.a("pty"),
    `o processo antigo (pid ${pid}) não saiu em ${prazoMs / 1000}s com o SIGHUP na parada (${motivo}); ${forcou}`,
  );

  await esperar(2_000);
  if (saiu) return true;
  // Sem o evento de saída, o grupo sem processos (ESRCH) também prova que o processo morreu.
  if (!grupoVivo(pid)) return true;
  s.grupoQueSobrou = pid;
  log.erro(
    s.a("pty"),
    `o processo antigo (pid ${pid}) continuou vivo mesmo depois do SIGKILL (${motivo}); ele pode estar rodando com o ambiente do modo antigo`,
    `conferir com "ps -o pid,cmd -p ${pid}" e encerrar esse processo à mão antes de confiar na troca`,
  );
  return false;
}

/**
 * Recusa por restrição com contenção confirmada: encerra o PTY (SIGHUP, 3 s de espera, SIGKILL no grupo) e só
 * marca `runner:restricao-conta` depois de provada a morte do processo. Se não der para provar, a sessão fica
 * em `runner:restricao-sem-contencao`: falha de segurança explícita, porque um processo com a conta
 * incompatível pode continuar trabalhando mesmo com a recusa aparecendo no painel.
 */
export async function recusarPorRestricaoComContencao(s: Sessao, mensagem: string, comoResolver: string): Promise<void> {
  let pid = s.proc?.pid;
  // Sem PTY, pararEEsperar() volta na hora sem tocar na geração. Um subir() que ainda espera a conferência da
  // conta (feita antes do login incompatível) não pode seguir para o spawn depois da recusa: a marca velha o cancela.
  s.geracao++;
  let morreu = await pararEEsperar(s, "conta incompatível com as restrições", 3_000);
  // pararEEsperar() devolve true na hora quando s.proc já é nulo, mas um PTY largado antes (saída pendente) ou um
  // grupo que sobrou podem continuar vivos: só vale a recusa com todos confirmadamente mortos.
  const vivos = await conterProcessosLargados(s, "recusa por restrição da conta");
  if (vivos.length > 0) {
    morreu = false;
    pid = vivos[0];
  }
  if (morreu) {
    recusarPorRestricao(s, mensagem, comoResolver);
    return;
  }
  const quemReiniciar = `dgclaw agente reiniciar ${s.descritor.slug}`;
  const detalhe = `Recusei a conta incompatível com as restrições, mas não consegui confirmar que o processo do agente (pid ${pid}) parou: ele pode continuar trabalhando com a conta nova.`;
  s.mudar({
    status: "errored",
    error: `${detalhe} O que fazer: reiniciar o agente com ${quemReiniciar}.`,
    statusReason: "runner:restricao-sem-contencao",
  });
  log.erro(s.a("restricoes"), `${detalhe} Motivo da recusa: ${mensagem}`, `reiniciar o agente com ${quemReiniciar}; conferir com "ps -o pid,pgid,stat,cmd -g ${pid}"`);
}

/** Dorme uma sessão PARALELA para devolver memória. Ela fica `resumable` e a
 *  conversa continua no disco: o próximo input a acorda com --resume. A
 *  principal nunca dorme, porque é a conversa do cliente. */
export function suspender(s: Sessao, motivo: string): boolean {
  if (s.papel !== "paralela") {
    log.erro(
      s.a("pty"),
      `pedido de suspender a sessão principal ${s.descritor.id} (${motivo})`,
      "a principal fica sempre acordada; só sessões paralelas são suspensas",
    );
    return false;
  }
  if (!s.proc) return false;
  if (s.filaQuandoIdle.length) {
    log.aviso(
      s.a("entrada"),
      `suspendendo com ${s.filaQuandoIdle.length} texto(s) ainda na fila; eles ficam guardados e saem na próxima vez que a sessão acordar e ficar ociosa`,
    );
  }
  s.parar(motivo, `runner:suspensa ${motivo}`);
  return true;
}

/** Garante a morte dos processos que parar() largou (saída pendente) e do grupo que sobrou de uma parada anterior:
 *  espera a saída pendente por até 3 s, manda SIGKILL no grupo (ou no pid) de quem ainda vive e confirma a morte
 *  por até 2 s. Devolve os pids que continuam vivos (e deixa `grupoQueSobrou` apontando para o primeiro). Nunca lança. */
async function conterProcessosLargados(s: Sessao, motivo: string): Promise<number[]> {
  const pids = new Set<number>(s.pidsPendentes);
  if (s.grupoQueSobrou !== null) pids.add(s.grupoQueSobrou);
  if (s.saidaPendente) {
    let timer: NodeJS.Timeout | undefined;
    const limite = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 3_000);
      timer.unref();
    });
    await Promise.race([s.saidaPendente, limite]);
    if (timer) clearTimeout(timer);
  }
  if (s.grupoQueSobrou !== null) pids.add(s.grupoQueSobrou);
  const vivos: number[] = [];
  for (const pid of pids) {
    if (pid <= 1 || pid === process.pid || !grupoVivo(pid)) {
      if (s.grupoQueSobrou === pid) s.grupoQueSobrou = null;
      continue;
    }
    let forcou = "mandei SIGKILL no grupo do processo";
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      forcou = "mandei SIGKILL só no processo";
      try {
        process.kill(pid, "SIGKILL");
      } catch (err) {
        forcou = `tentei o SIGKILL e não consegui (${err instanceof Error ? err.message : err})`;
      }
    }
    log.aviso(s.a("pty"), `o processo largado (pid ${pid}) ainda estava vivo na ${motivo}; ${forcou}`);
    const limite = Date.now() + 2_000;
    while (Date.now() < limite && grupoVivo(pid)) await new Promise((r) => setTimeout(r, 50));
    if (grupoVivo(pid)) {
      vivos.push(pid);
      s.grupoQueSobrou = pid;
      log.erro(
        s.a("pty"),
        `o processo largado (pid ${pid}) continuou vivo mesmo depois do SIGKILL na ${motivo}`,
        `conferir com "ps -o pid,pgid,stat,cmd -g ${pid}" e encerrar à mão`,
      );
    } else if (s.grupoQueSobrou === pid) {
      s.grupoQueSobrou = null;
    }
  }
  return vivos;
}

/** O grupo `-pgid` ainda tem algum processo? (EPERM também conta como vivo.) */
function grupoVivo(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Prazo máximo que subir() espera um PTY largado por parar() sair e ter o grupo varrido. */
const PRAZO_SAIDA_PENDENTE_MS = 8_000;
/** Um CLI parado não atende ao SIGHUP de parar(): passado este prazo sem sair, o grupo dele recebe SIGKILL. O mesmo prazo de pararEEsperar(). */
const PRAZO_ATE_O_SIGKILL_MS = 5_000;

/** A varredura de cada PTY, para o onExit dele esperar a DELE e não a que estiver em curso. */
const varreduraDoPty = new WeakMap<object, Promise<void>>();

/** Chamada por parar() NO MOMENTO em que larga o PTY: cria a promessa que subir() espera, para nenhum
 *  segundo claude nascer antes de o antigo sair e o grupo dele ser varrido. Se o prazo vence com o
 *  grupo ainda vivo, anota em `grupoQueSobrou` e subir() recusa. */
function registrarSaidaPendente(s: Sessao, antigo: Sessao["proc"]): void {
  if (!antigo) return;
  const pid = antigo.pid;
  s.pidsPendentes.add(pid);
  const pend = new Promise<void>((resolve) => {
    let saiu = false;
    const forcar = setTimeout(() => {
      if (saiu || !grupoVivo(pid)) return;
      log.aviso(s.a("pty"), `o processo antigo (pid ${pid}) não saiu em ${PRAZO_ATE_O_SIGKILL_MS / 1000}s com o SIGHUP; mandei SIGKILL no grupo dele`);
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // o grupo pode ter acabado entre o teste e o kill; o prazo abaixo confere
      }
    }, PRAZO_ATE_O_SIGKILL_MS);
    const prazo = setTimeout(() => {
      // Saída já chegou: a varredura está em curso e é ela que resolve (o prazo não pode passar na frente).
      if (saiu) return;
      if (grupoVivo(pid)) s.grupoQueSobrou = pid;
      resolve();
    }, PRAZO_SAIDA_PENDENTE_MS);
    // O listener do spawn (que inicia a varredura) foi registrado antes deste, então já rodou.
    antigo.onExit(() => {
      saiu = true;
      clearTimeout(forcar);
      void (async () => {
        await varreduraDoPty.get(antigo);
        clearTimeout(prazo);
        resolve();
      })();
    });
  }).finally(() => {
    s.pidsPendentes.delete(pid);
    if (s.saidaPendente === pend) s.saidaPendente = null;
  });
  s.saidaPendente = pend;
}

/** Garante que não sobra processo no grupo `-pid` de um PTY que saiu: SIGTERM, curta espera, SIGKILL.
 *  O node-pty faz o filho líder de uma sessão nova, então o grupo é só dele (nunca o do runner).
 *  Nunca lança. */
async function varrerGrupoOrfao(s: Sessao, pid: number, exitCode: number, signal?: number): Promise<void> {
  const vivo = (): boolean => grupoVivo(pid);
  const esperarMorrer = async (ms: number): Promise<boolean> => {
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
      if (!vivo()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return !vivo();
  };
  if (pid <= 1 || pid === process.pid || !vivo()) return;
  const sobrou = (): void => {
    s.grupoQueSobrou = pid;
  };
  const area = s.a("pty");
  const saida = `código ${exitCode}${signal ? `, sinal ${signal}` : ""}`;
  try {
    process.kill(-pid, "SIGTERM");
  } catch (err) {
    log.erro(area, `o PTY (pid ${pid}) saiu (${saida}) deixando processos no grupo, e o SIGTERM no grupo falhou: ${err instanceof Error ? err.message : err}`, `conferir com "ps -o pid,pgid,cmd -g ${pid}" e encerrar à mão antes de confiar que só há um claude`);
    sobrou();
    return;
  }
  if (await esperarMorrer(1_500)) {
    log.aviso(area, `o PTY (pid ${pid}) saiu (${saida}) deixando processos no grupo; encerrei o grupo com SIGTERM`);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // o grupo pode ter acabado entre o teste e o kill; a conferência abaixo decide
  }
  if (await esperarMorrer(1_000)) {
    log.aviso(area, `o PTY (pid ${pid}) saiu (${saida}) deixando processos no grupo que ignoraram o SIGTERM; encerrei o grupo com SIGKILL`);
    return;
  }
  sobrou();
  log.erro(area, `o grupo do PTY (pid ${pid}) continuou com processos vivos depois do SIGTERM e do SIGKILL (saída: ${saida})`, `conferir com "ps -o pid,pgid,stat,cmd -g ${pid}"; processo em estado D (disco) não morre, e o claude novo pode ter um irmão antigo na mesma sessão`);
}

export function aoSair(s: Sessao, exitCode: number, signal?: number): void {
  log.info(s.a("pty"), `PTY saiu (código ${exitCode}${signal ? `, sinal ${signal}` : ""})`);
  s.proc = null;
  s.subagentesAtivos.clear();
  // O fim de turno que estava por confirmar quando o terminal saiu: a vida (vida.ts) precisa saber que o turno já tinha acabado.
  // Só um Stop real vale (o timer do fim de um /compact não prova que o trabalho acabou), e o motivo de antes da saída diz se o
  // CLI saiu porque a pessoa recusou o diálogo de bypass.
  Object.assign(s, { stopPendenteNaSaida: stopRealPendente(s), recusouBypassNaSaida: s.estado.statusReason === "runner:dialogo-bypass" });
  limparFilaTravada(s, "o terminal saiu");
  cancelarStopPendente(s);
  cancelarQuietoDeBoot(s);
  cancelarReintentoDaFila(s);
  devolverSemRecibo(s, `o terminal saiu com código ${exitCode} antes do recibo`);
  const retomada = s.retomando;
  s.retomando = null;
  if (s.encerrando) return;

  // A retomada que morre na largada. O caso real: o transcript daquela sessão
  // não existe (ou não abre), e o CLI sai com código 1 em dois segundos. Sem
  // este ramo o agente ficaria `resumable` para sempre e o `Restart=always`
  // não ajudaria, porque quem está de pé é o runner, não o PTY. Para o cliente
  // isso é o agente simplesmente mudo.
  //
  // A saída é subir uma sessão NOVA, guardando a que não abriu em
  // `previousSessionId`: a conversa antiga continua no disco e pode ser
  // reapontada depois. Perder o histórico é ruim; ficar sem agente é pior, e
  // só um dos dois é reversível.
  if (
    retomada &&
    exitCode !== 0 &&
    !signal &&
    // "No, exit" no diálogo de bypass é escolha da pessoa: não é retomada que não abriu, e a vida trata como parada pedida.
    s.estado.statusReason !== "runner:dialogo-bypass" &&
    Date.now() - retomada.em < RESUME_MORREU_CEDO_MS &&
    !s.retomadasQueFalharam.has(retomada.sessionId)
  ) {
    s.retomadasQueFalharam.add(retomada.sessionId);
    log.erro(
      s.a("pty"),
      `a sessão ${retomada.sessionId} não abriu: o ${s.motor.binario} saiu com código ${exitCode} em ` +
        `${Math.round((Date.now() - retomada.em) / 1000)}s. A causa quase sempre é o histórico ` +
        `dela não estar no disco (Claude: ~/.claude/projects/<pasta>/${retomada.sessionId}.jsonl; ` +
        `Codex: <CODEX_HOME>/sessions/AAAA/MM/DD/rollout-*-${retomada.sessionId}.jsonl)`,
      `estou subindo uma sessão NOVA para o agente não ficar mudo, e guardando a antiga em ` +
        `previousSessionId (nada foi apagado). Para investigar: conferir se o arquivo existe e ` +
        `se este serviço tem permissão de leitura nele`,
    );
    s.subir("nova").catch((err) =>
      log.erro(
        s.a("pty"),
        `nem a sessão nova subiu: ${err instanceof Error ? err.message : err}`,
        `conferir o executável ${s.motor.binario} e a casa do agente; o serviço vai continuar tentando a cada restart`,
      ),
    );
    return;
  }

  // Saída não pedida. `resumable` e não `errored`: a conversa continua no
  // disco e o botão de acordar tem que aparecer. `errored` mandaria o painel
  // mostrar falha onde há só um terminal fechado.
  s.mudar({
    status: s.estado.sessionId ? "resumable" : "stopped",
    statusReason: `runner:pty-saiu codigo=${exitCode}${signal ? ` sinal=${signal}` : ""}`,
    error: exitCode === 0 ? null : `o processo ${s.motor.binario} saiu com código ${exitCode}`,
  });
}
