// A porta do runner: HTTP e WebSocket, no mesmo dialeto do bunker-server.
//
// Falar o MESMO protocolo é a decisão central deste trabalho. Quem consome um
// agente hoje (o `agents-server` pelo `bunker-client.ts`, o painel do DG Claw
// pelo `bunkerUrl` do `config.json`, e o `inject.py` das rotinas pelo
// `DGCLAW_BUNKER_URL`) continua falando exatamente o que já fala: muda o
// endereço, não o vocabulário. A alternativa (protocolo novo) obrigaria a mexer
// nos três ao mesmo tempo, e cada um deles é um jeito diferente de deixar um
// cliente sem agente no meio do caminho.
//
// O que este servidor NÃO tem, de propósito: cofre, criação de card, projetos,
// worktrees, board, handoff. Rota que não existe responde 404 com o motivo, e
// não com um 500 genérico.
import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { Sessao } from "./sessao.js";
import type { GerenteDeSessoes, Recusa } from "./sessoes.js";
import { ultimasMensagens } from "./transcript.js";
import { log } from "./logger.js";
import { carregarTokenDoRunner, exigirTokenDoRunner, verificarClienteWs } from "./autenticacao.js";
import { erro as erroHttp, json, lerCorpo, atenderHook } from "./http-util.js";
import { Conferidor } from "./provedores/conferido.js";
import { LoginAssistido } from "./provedores/login.js";
import { tratarRotasDeProvedor } from "./provedores/rotas.js";
import { MOTIVO_SEM_MEDICAO, deStatusline, paraResposta } from "./uso.js";
import { ESC, nonceConfere } from "./sessao/telas.js";
import { aindaEspera, esperarEnvioEmCurso, estaLivreParaEscrever, estaMudo, estaOcioso, mesmaTrava } from "./sessao/fila-travada.js";
import { ErroDeMotor } from "./provedores/motor.js";
import { ErroEnviosDemais, ErroTextoGrandeDemais } from "./sessao/digitacao.js";
import { MAX_BYTES_DIRETOS_ESPERANDO, SEM_TECLA_PARA_FORCAR_MS } from "./sessao/constantes.js";
import { MOTIVO_CAIXA_COM_RASCUNHO, MOTIVO_ENVIO_PENDENTE, MOTIVO_NAO_ENTROU, MOTIVO_RECUSA_DE_ENTRADA } from "./sessao/fila.js";
import { acharRolloutPorId, mensagensDoRollout } from "./provedores/codex-rollout.js";
import { erroDeLoginSuperado } from "./sessao/login.js";

/** O estado de uma sessão como o painel e a API o veem. A paralela leva o campo
 *  extra `sessao`; a principal só o leva quando pedido (`?todas=1`), para a
 *  resposta de sempre continuar idêntica. */
/** O que ainda espera na fila (lista vazia quando nada espera), sem o texto: o id do item (o de `seEspera`), quando entrou e o id da mensagem
 *  (atributo `msg` do envelope do painel, se houver). O painel usa isto para manter o aviso "na fila" até o agente ler de verdade, mesmo depois de recarregar. */
function naFila(s: Sessao): Array<{ id: string | null; em: number; msg: string | null }> {
  return s.pedidosAEspera().slice(0, 50).map((it) => {
    const m = /^<dgchat\b[^>]*?\bmsg="([^"]{1,80})"/.exec(it.texto.slice(0, 600));
    return { id: it.id ?? null, em: it.em, msg: m ? m[1]! : null };
  });
}

function visao(s: Sessao, comMeta: boolean): Record<string, unknown> {
  const fila = naFila(s);
  const extra = { naFila: fila, naFilaTotal: s.pedidosAEspera().length,
    // Envio sem recibo confirmado (vigia, retido, barra ou item em voo); os retidos como incertos não contam aqui:
    // eles aparecem no campo `retidosIncertos`.
    reciboPendente: s.vigiaDoRecibo !== null || s.semRecibo.length > 0 || s.barraPendente !== null || s.itemEmVoo !== null,
    // Pedidos retidos como entrega incerta (ficam no arquivo da fila e nunca são enviados sozinhos).
    retidosIncertos: s.retidos.filter((it) => !it.naoEnviado).length,
    // null quando a entrega automática anda (ver sessao/fila-travada.ts).
    // Só vale com o agente ocioso: a marca é revista a cada 10 s, e um turno pode ter começado nesse meio tempo.
    filaTravada: s.estado.status === "idle" ? s.filaTravada : null,
    ultimoEventoEm: s.ultimoEventoEm,
    // Para quem vigia: só `ultimaRespostaEm` prova que o agente responde.
    ultimaRespostaEm: s.ultimaRespostaEm,
    reiniciadoEm: s.reiniciadoEm,
    // Login já superado não sai no card: com o PTY morto, é por este campo que quem vigia deixa de reiniciar.
    ultimoErro: erroDeLoginSuperado(s, !s.temPtyVivo()) ? null : s.ultimoErro,
    ultimaSaidaEm: s.ultimaSaidaEm,
    // Quando o processo atual da conversa subiu.
    subiuEm: s.spawnEm > 0 ? s.spawnEm : null,
    tamanhoDaConversa: s.tamanhoDaConversa,
    // Provedor e forma de pagar que o último spawn usou de fato (o painel troca sem mexer no descritor).
    emUso: s.emUso };
  // `codexHome` é só leitura: o CODEX_HOME que o último spawn usou, para quem lê o rollout do disco.
  // `turnosAceitos` é só leitura: quantos pedidos o CLI já aceitou como turno desde que este runner subiu
  // (o recibo do Enter). Zero com a sessão ociosa quer dizer que nenhum pedido virou turno ainda.
  // `turnosAceitosSessao` conta só desde o sessionId atual (zera quando a conversa troca) e vem com o id a que se refere.
  const turnos = { turnosAceitos: s.promptsAceitos, turnosAceitosSessao: s.turnosDaSessao, turnosAceitosSessionId: s.estado.sessionId ?? null };
  if (!comMeta && s.papel === "principal") return { ...s.estado, codexHome: s.codexHome(), ...turnos, ...extra };
  return {
    ...s.estado,
    codexHome: s.codexHome(),
    ...turnos,
    ...extra,
    sessao: {
      papel: s.papel,
      tipo: s.tipo,
      chat: s.chat,
      titulo: s.titulo,
      fila: s.tamanhoDaFila(),
      ociosoHaMin: ociosoHaMin(s),
    },
  };
}

function ociosoHaMin(s: Sessao): number {
  return Math.round(((Date.now() - s.ultimaAtividadeEm()) / 60_000) * 100) / 100;
}

/** As travas de /reiniciar, /revive e /input, conferidas no instante da ação: quem pede diz o que viu, e se já não é assim
 *  nada é feito. Sem parâmetro, a ação vale como sempre. Devolve null quando já respondeu 400; `conferir` é síncrona e
 *  devolve o código e o motivo da recusa, ou null. */
function lerTravas(req: http.IncomingMessage, res: http.ServerResponse, s: Sessao, paraEscrever = false): { tem: boolean; conferir: () => [string, string] | null } | null {
  const q = new URL(req.url || "/", "http://127.0.0.1").searchParams;
  const travada = q.get("seFilaTravada");
  const mudo = q.get("seMudoHa");
  const ocioso = q.get("seOcioso");
  const espera = q.get("seEspera");
  const resposta = q.get("seResposta");
  const conversa = q.get("seConversa");
  const forcarCru = q.get("forcar");
  const numero = (v: string | null): boolean => v === null || /^\d{1,15}$/.test(v);
  const um = (v: string | null): boolean => v === null || v === "1";
  if (!numero(travada) || !numero(mudo) || !um(ocioso) || !numero(resposta) || !um(forcarCru)
    || (espera !== null && !/^[0-9a-f]{8}$/.test(espera)) || (conversa !== null && !/^[A-Za-z0-9-]{1,64}$/.test(conversa))) {
    erroHttp(res, 400, "TRAVA_INVALIDA", "Parâmetro de trava malformado. Nada foi feito.", "usar seFilaTravada=<desde em ms>, seMudoHa=<ms>, seOcioso=1, seEspera=<id do pedido>, seResposta=<ms, 0 se nenhuma>, seConversa=<conversa do card> e forcar=1");
    return null;
  }
  return {
    tem: [travada, mudo, ocioso, espera, resposta, conversa].some((v) => v !== null),
    conferir: () => {
      // Dono escrevendo no terminal agora: vale a trava sem força, que protege o rascunho dele.
      const forcar = forcarCru === "1" && Date.now() - s.teclaDoDonoEm >= SEM_TECLA_PARA_FORCAR_MS;
      // O que mudou no mundo vem antes das outras travas, para não aparecer como uma recusa genérica.
      if (conversa !== null && s.estado.conversa !== conversa) return ["CONVERSA_MUDOU", "A conversa já é outra"];
      if (resposta !== null && (s.ultimaRespostaEm ?? 0) !== Number(resposta)) return ["JA_RESPONDEU", "O agente respondeu depois do que foi visto"];
      if (espera !== null && !aindaEspera(s, espera)) return ["PEDIDO_JA_SAIU", "O pedido que estava esperando já saiu da fila"];
      if (travada !== null && !mesmaTrava(s, Number(travada), forcar)) return ["FILA_NAO_TRAVADA", "A fila já não está travada (ou há trabalho em andamento)"];
      if (mudo !== null && !estaMudo(s, Number(mudo), forcar)) return ["NAO_ESTA_MUDO", "O agente não está trabalhando sem saída no terminal há esse tempo (ou há trabalho em andamento)"];
      // No /input a pergunta é outra: dá para escrever sem atropelar ninguém? Escrever não mata nada no terminal.
      if (ocioso !== null && !(paraEscrever ? estaLivreParaEscrever(s) : estaOcioso(s, forcar))) return ["NAO_ESTA_OCIOSO", "O agente não está ocioso e sem nada pendente"];
      return null;
    },
  };
}

/** 409 com code NO_PTY, igual ao Bunker. É este código que faz o painel mostrar o botão de acordar em vez de dizer que a
 *  plataforma não respondeu, e é por isso que ele não pode virar 503. */
function responderSemPty(res: http.ServerResponse, s: Sessao): void {
  json(
    res,
    {
      success: false,
      error: `O agente ${s.slug} não tem terminal vivo agora (status=${s.estado.status}), o texto seria descartado em silêncio.`,
      howToFix: "Chamar POST /api/agents/:id/resume (ou /revive) antes de digitar.",
      code: "NO_PTY",
    },
    409,
  );
}

/** `conversaNova` de /reiniciar, /revive e /resume: a identidade que a conversa recebe SE a ação abrir uma nova. Não é trava.
 *  Devolve null quando já respondeu 400. */
function lerConversaNova(req: http.IncomingMessage, res: http.ServerResponse): { id: string | undefined } | null {
  const id = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("conversaNova");
  if (id !== null && !/^[a-z0-9-]{8,40}$/.test(id)) {
    erroHttp(res, 400, "TRAVA_INVALIDA", "conversaNova malformada. Nada foi feito.", "mandar de 8 a 40 caracteres entre a-z, 0-9 e hífen");
    return null;
  }
  return { id: id ?? undefined };
}

/** Sobe o processo de um /reiniciar ou /resume e anota a hora quando ele é outro, na mesma conversa da principal. */
async function subirAnotandoReinicio(s: Sessao, conversaNova: string | undefined): Promise<"retomar" | "nova"> {
  const antes = { proc: s.proc, conversa: s.estado.conversa };
  const modo = await s.subir("retomar", conversaNova);
  if (s.papel === "principal" && s.proc && s.proc !== antes.proc && s.estado.conversa === antes.conversa) s.reiniciadoEm = Date.now();
  return modo;
}

function recusarPelaTrava(res: http.ServerResponse, [code, motivo]: [string, string], naoFiz: string): void {
  erroHttp(res, 409, code, `${motivo}, então ${naoFiz}.`, "nada a fazer: consultar o card de novo se o problema continuar");
}

/** Para /reiniciar e /revive: espera a tentativa de envio em curso (a única espera) e confere; daqui até a ação não há mais
 *  await. Devolve false quando já respondeu 409. O /input confere na hora, sem esperar (um envio em curso já o recusa). */
async function passaPelasTravas(res: http.ServerResponse, s: Sessao, travas: { tem: boolean; conferir: () => [string, string] | null }): Promise<boolean> {
  if (travas.tem) await esperarEnvioEmCurso(s);
  const recusa = travas.conferir();
  if (recusa) recusarPelaTrava(res, recusa, `não parei a sessão ${s.id}`);
  return !recusa;
}

/** A trava que deixou de valer entre a rota e o primeiro byte do texto. */
class ErroDeTrava extends Error {
  constructor(readonly recusa: [string, string]) {
    super(recusa[1]);
  }
}

function respostaDeRecusa(res: http.ServerResponse, r: Recusa): void {
  json(res, { success: false, error: r.error, howToFix: r.howToFix, code: "SEM_CAPACIDADE" }, 503);
}

/** O pedido NÃO entrou na fila porque o arquivo dela não pôde ser gravado: dizer 202 seria prometer algo que um reinício apaga. */
function respostaFilaNaoGravada(res: http.ServerResponse): void {
  json(
    res,
    {
      success: false,
      error: "O pedido NÃO foi enfileirado: o arquivo da fila não pôde ser gravado, e só em memória ele se perderia num reinício.",
      howToFix: "Conferir o espaço em disco e as permissões da pasta de estado do runner e reenviar o pedido depois.",
      code: "FILA_NAO_GRAVADA",
    },
    507,
  );
}

export function criarServidor(gerente: GerenteDeSessoes): http.Server {
  const principal = gerente.principal;
  const id = principal.id;
  const slug = principal.slug;
  // Bearer do RUNNER_TOKEN_FILE, lido uma vez aqui (ver autenticacao.ts).
  const credencial = carregarTokenDoRunner();
  const autorizado = exigirTokenDoRunner(credencial);
  const login = new LoginAssistido();
  const conferidor = new Conferidor();
  const servidor = http.createServer((req, res) => {
    if (!autorizado(req, res)) return;
    const rota = (req.url || "/").split("?")[0].replace(/\/+$/, "") || "/";
    const metodo = req.method || "GET";

    const responder = async (): Promise<void> => {
      // --- saúde: sem segredo, para o watchdog e para o `curl` de plantão ---
      if (rota === "/api/saude" || rota === "/saude") {
        const temParalelas = gerente.paralelas().length > 0;
        const cap = temParalelas ? gerente.capacidade() : null;
        json(res, {
          ok: true,
          agente: { id, slug, status: principal.estado.status, ptyVivo: principal.temPtyVivo() },
          sessionId: principal.estado.sessionId,
          ultimaSaidaEm: principal.quandoFalouPorUltimo(),
          subiuEm: principal.spawnEm > 0 ? principal.spawnEm : null,
          // Só aparecem quando há paralelas: sem elas a resposta é a de sempre.
          ...(cap
            ? {
                sessoes: gerente.todas().map((x) => ({
                  id: x.id,
                  tipo: x.tipo ?? "principal",
                  status: x.estado.status,
                  ptyVivo: x.temPtyVivo(),
                  sessionId: x.estado.sessionId,
                })),
                capacidade: { teto: cap.teto, acordadas: cap.acordadas },
              }
            : {}),
        });
        return;
      }

      if (rota === "/api/capacidade" && metodo === "GET") {
        const cap = gerente.capacidade();
        json(res, {
          success: true,
          data: {
            fonte: cap.fonte,
            ...(cap.limiteBytes !== undefined ? { limiteBytes: cap.limiteBytes } : {}),
            ...(cap.usoBytes !== undefined ? { usoBytes: cap.usoBytes } : {}),
            ...(cap.disponivelBytes !== undefined ? { disponivelBytes: cap.disponivelBytes } : {}),
            reservaBytes: cap.reservaBytes,
            porSessaoBytes: cap.porSessaoBytes,
            teto: cap.teto,
            acordadas: cap.acordadas,
            idsAcordadas: cap.idsAcordadas,
            folga: cap.folga,
            pertoDoTeto: cap.pertoDoTeto,
            sessoes: gerente.todas().map((x) => ({
              id: x.id,
              papel: x.papel,
              tipo: x.tipo ?? "principal",
              status: x.estado.status,
              ptyVivo: x.temPtyVivo(),
              ociosoHaMin: ociosoHaMin(x),
              ociosoMinutos: x.ociosoMinutos,
            })),
          },
        });
        return;
      }

      // --- o hook de status, que o próprio agente chama a cada evento ---
      if (rota === "/api/agent-hook" && metodo === "POST") {
        const corpo = await lerCorpo(req).catch(() => ({}));
        const alvo = (corpo as { agentId?: unknown }).agentId;
        const dona = typeof alvo === "string" ? gerente.porId(alvo) : undefined;
        if (!dona) {
          json(res, {
            success: false,
            reason: `agentId ${String(alvo)} não é de nenhuma sessão deste runner`,
          });
          return;
        }
        // Só o leitor do rollout, por dentro, diz que um turno terminou normal: de fora estes campos não entram.
        const { fimNormal: _fim, turnoId: _turno, fimEm: _em, ...doHook } = corpo as Record<string, unknown>;
        atenderHook(dona, doHook as unknown as Parameters<Sessao["receberHook"]>[0], res);
        return;
      }

      // --- o medidor de uso: o statusLine do Claude manda só o rate_limits, com o nonce do spawn ---
      if (rota === "/api/agent-uso" && metodo === "POST") {
        const corpo = await lerCorpo(req).catch((err: Error) => ({ __erro: err.message }));
        if (typeof (corpo as { __erro?: string }).__erro === "string") {
          erroHttp(res, 400, "CORPO_INVALIDO", (corpo as { __erro: string }).__erro, "mandar um objeto JSON { agentId, nonce, rate_limits }");
          return;
        }
        const alvo = (corpo as { agentId?: unknown }).agentId;
        const dona = typeof alvo === "string" ? gerente.porId(alvo) : undefined;
        if (!dona) {
          erroHttp(res, 404, "AGENTE_DE_OUTRO_RUNNER", `agentId ${String(alvo)} não é de nenhuma sessão deste runner`, "conferir o --agent do comando statusLine no settings do agente");
          return;
        }
        if (!nonceConfere(dona.nonce, (corpo as { nonce?: unknown }).nonce)) {
          erroHttp(res, 401, "NONCE_INVALIDO", "nonce de um spawn antigo ou de outro processo", "reiniciar o agente para o Claude pegar o settings novo");
          return;
        }
        const leitura = deStatusline({ rate_limits: (corpo as { rate_limits?: unknown }).rate_limits });
        const guardou = leitura ? dona.uso.registrar("claude", leitura, "statusline") : false;
        json(res, { ok: true, guardou });
        return;
      }

      // --- provedor (Claude/Codex), login assistido e sessões criadas por API ---
      if (await tratarRotasDeProvedor(req, res, rota, metodo, { gerente, login, conferidor })) return;

      if (rota === "/api/sessoes" && metodo === "POST") {
        const corpo = await lerCorpo(req).catch((err: Error) => ({ __erro: err.message }));
        if (typeof (corpo as { __erro?: string }).__erro === "string") {
          erroHttp(res, 400, "CORPO_INVALIDO", (corpo as { __erro: string }).__erro, "mandar um objeto JSON { provedor, auth, modelo, ... }");
          return;
        }
        const r = gerente.criarExtra(corpo);
        if (!r.ok) {
          erroHttp(res, r.status, r.code, r.error, r.howToFix);
          return;
        }
        json(res, { success: true, data: visao(r.sessao, false) }, 201);
        return;
      }

      const casaSessao = rota.match(/^\/api\/sessoes\/([^/]+)$/);
      if (casaSessao && metodo === "DELETE") {
        const r = gerente.removerExtra(decodeURIComponent(casaSessao[1]));
        if (!r.ok) {
          erroHttp(res, r.status, r.code, r.error, r.howToFix);
          return;
        }
        json(res, {
          success: true,
          data: { removida: true },
          aviso: "O terminal foi encerrado e a sessão saiu da lista. A conversa continua no disco.",
        });
        return;
      }

      // --- a lista, que para um runner tem sempre um item ---
      if (rota === "/api/agents" && metodo === "GET") {
        const todas = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("todas") === "1";
        json(res, {
          success: true,
          data: todas ? gerente.todas().map((x) => visao(x, true)) : [principal.estado],
        });
        return;
      }

      if (rota === "/api/agents" && metodo === "POST") {
        // Recusa explícita, e não 404: quem chegou aqui esperava criar um agente,
        // e precisa saber que criar é papel de quem provisiona.
        json(
          res,
          {
            success: false,
            error:
              "Este runner serve UM agente, que já existe. Criar agente é papel de quem provisiona " +
              "(o agents-server, ou o instalador do DG Claw na máquina do cliente): ele escreve o " +
              "descritor e sobe a unidade dgclaw-agent-<slug>.",
            code: "RUNNER_DE_UM_AGENTE",
          },
          405,
        );
        return;
      }

      const casa = rota.match(/^\/api\/agents\/([^/]+)(\/[a-z-]+)?$/);
      if (casa) {
        const pedido = casa[1];
        const acao = casa[2] ?? "";
        const sessao = gerente.porId(pedido);
        if (!sessao) {
          const paralelas = gerente.paralelas();
          json(
            res,
            {
              success: false,
              error:
                `Este runner serve o agente ${id} (${slug})` +
                (paralelas.length ? ` e as sessões paralelas ${paralelas.map((x) => x.id).join(", ")}` : "") +
                `, e o pedido veio para ${pedido}.`,
              howToFix:
                "conferir o bunkerCard do painel e o backend registrado no agents-server: " +
                "cada agente tem o runner dele, numa porta própria",
              code: "AGENTE_DE_OUTRO_RUNNER",
            },
            404,
          );
          return;
        }

        if (acao === "" && metodo === "GET") {
          json(res, { success: true, data: visao(sessao, false) });
          return;
        }

        if (acao === "/uso" && metodo === "GET") {
          const uso = sessao.uso.atual(sessao.escolhaAtual().provedor);
          json(res, {
            ok: true,
            uso: paraResposta(uso, Date.now()),
            ...(uso.medido_em === null ? { motivo: MOTIVO_SEM_MEDICAO } : {}),
          });
          return;
        }

        if (acao === "/input" && metodo === "POST") {
          const corpo = await lerCorpo(req).catch((err: Error) => ({ __erro: err.message }));
          if (typeof (corpo as { __erro?: string }).__erro === "string") {
            json(res, { success: false, error: (corpo as { __erro: string }).__erro }, 400);
            return;
          }
          const texto = (corpo as { text?: unknown }).text;
          if (typeof texto !== "string") {
            json(res, { success: false, error: `Corpo precisa de "text" (string). Recebido: ${typeof texto}` }, 400);
            return;
          }
          const enviar = (corpo as { submit?: boolean }).submit !== false;
          const quandoOcioso = (corpo as { injectWhenIdle?: boolean }).injectWhenIdle === true;
          // O painel viu o agente ocupado quando o dono escreveu; no caminho até aqui ele pode ter ficado ocioso, e a
          // mensagem ainda assim foi escrita antes das falas dele que o dono não viu (ver avisoDeAtraso).
          const esperouNoPainel = (corpo as { esperou?: boolean }).esperou === true;
          // Um Esc sozinho só vale como tecla imediata (submit false, sem fila): antes de acordar paralela, enfileirar ou checar login.
          if (texto === ESC && (enviar || quandoOcioso)) {
            json(res, { success: false, error: "Um Esc sozinho só vale como tecla imediata.", howToFix: "mandar o Esc com submit:false e sem injectWhenIdle", code: "ESC_SO_IMEDIATO" }, 400);
            return;
          }

          // As mesmas travas de /reiniciar, para quem só quer escrever se o mundo ainda for o que viu. Daqui até o texto
          // entrar na fila não há await; o envio direto confere de novo antes do primeiro byte.
          const travas = lerTravas(req, res, sessao, true);
          if (!travas) return;
          // Trava só vale para o que sai agora: na fila o texto perderia a condição, e acordar abriria o que não foi visto.
          if (travas.tem && quandoOcioso) {
            erroHttp(res, 400, "TRAVA_INVALIDA", "Trava não combina com injectWhenIdle. Nada foi feito.", "mandar as travas sem injectWhenIdle, ou o injectWhenIdle sem travas");
            return;
          }
          if (travas.tem && !sessao.temPtyVivo()) {
            responderSemPty(res, sessao);
            return;
          }
          const naoEnviei = `não enviei o texto à sessão ${sessao.id}`;
          const recusaAgora = travas.conferir();
          if (recusaAgora) {
            recusarPelaTrava(res, recusaAgora, naoEnviei);
            return;
          }

          // Qualquer entrada no meio da resposta de uma pergunta intercalaria com as teclas dela (e Enter de turno
          // escolheria opção). Vale para tecla crua, turno e fila de ocioso.
          if (sessao.respondendoPergunta) {
            json(res, { success: false, error: `O agente ${sessao.slug} está recebendo a resposta de uma pergunta de escolha; a entrada não foi enviada.`, howToFix: "esperar alguns segundos e reenviar", code: "RESPOSTA_EM_ANDAMENTO" }, 409);
            return;
          }

          // A GUARDA DE LOGIN VALE PARA O TURNO, NUNCA PARA A TECLA.
          //
          // Esta rota é a porta de duas coisas que precisam de tratamento
          // OPOSTO quando falta credencial:
          //
          //   - turno de conversa (`submit` verdadeiro, ou `injectWhenIdle`): é
          //     o cliente ou um cron falando. Tem que ser recusado, senão vira
          //     texto digitado numa tela de login e some;
          //   - tecla crua (`submit: false`): é o DONO digitando no terminal do
          //     cartão, e é o único jeito de fazer o login sem ter um terminal na
          //     máquina. Barrar isso trava a única saída — cada tecla virava um
          //     409 que a fachada mostrava como 502, e a pessoa ficava presa numa
          //     tela preta com um número.
          //
          // `submit: false` é o que a fachada do painel manda em cada tecla
          // (entrega-rotas.ts: `digitar(id, tecla, { submit: false })`), e é por
          // isso que ele serve como a distinção: quem manda tecla não está
          // fechando um turno.
          if (enviar || quandoOcioso) {
            const recusa = sessao.recusaDeEntrada();
            if (recusa) {
              json(
                res,
                {
                  success: false,
                  error: recusa.mensagem,
                  howToFix:
                    recusa.tipo === "chave"
                      ? `${recusa.comoResolver}. Depois disso a mensagem pode ser reenviada.`
                      : recusa.tipo === "restricao"
                        ? `${recusa.comoResolver}. Depois disso a sessão abre de novo e a mensagem pode ser reenviada.`
                        : recusa.tipo === "login-expirado"
                        ? `${recusa.comoResolver}. Depois disso o runner reinicia a mesma sessão sozinho, e a mensagem pode ser reenviada.`
                        : "Fazer o login da conta deste agente, pelo painel (Provedor do agente), pelo terminal do cartão ou por " +
                          "lib/login-agente.sh. Depois disso o runner troca a sessão do login por uma " +
                          "limpa sozinho, e a mensagem pode ser reenviada.",
                  code: recusa.tipo === "chave" ? "SEM_CHAVE" : recusa.tipo === "restricao" ? "RESTRICAO_CONTA" : recusa.tipo === "login-expirado" ? "LOGIN_EXPIRADO" : "SEM_LOGIN",
                },
                409,
              );
              return;
            }
          }

          // O limite de tamanho do envio direto vale ANTES de acordar a paralela e de gravar qualquer coisa na fila: com a sessão
          // dormindo, o texto iria para a fila e a resposta seria 202 sem nunca passar pela conferência de digitarEEnviar.
          if (enviar && !quandoOcioso) {
            const bytes = Buffer.byteLength(texto);
            if (bytes > MAX_BYTES_DIRETOS_ESPERANDO) {
              log.aviso(sessao.a("entrada"), `recusei um envio direto de ${bytes} bytes: o texto sozinho passa do limite de ${MAX_BYTES_DIRETOS_ESPERANDO} bytes. Nada foi escrito, a sessão não foi acordada e a fila não mudou`);
              const e = new ErroTextoGrandeDemais(bytes);
              erroHttp(res, 413, "TEXTO_GRANDE_DEMAIS", e.message, e.howToFix);
              return;
            }
          }

          // Paralela dormindo e um pedido de TURNO: acorda e enfileira. O texto só é
          // guardado depois que a capacidade deixou acordar; recusado, ele não fica
          // em fila nenhuma (quem enviou precisa saber, para reenviar depois).
          if (sessao.papel === "paralela" && !sessao.temPtyVivo() && (enviar || quandoOcioso)) {
            // Se o cliente desconectar durante o despertar, o pedido não é guardado: ele vai reenviar, e a fila ficaria com duas cópias.
            let desistiuNoDespertar = false;
            res.on("close", () => {
              if (!res.writableEnded) desistiuNoDespertar = true;
            });
            const r = await gerente.acordar(sessao.id, "input recebido");
            if (!r.ok) {
              if ("recusa" in r) respostaDeRecusa(res, r.recusa);
              else json(res, { success: false, error: r.falha, howToFix: "ver o log do runner e tentar POST /api/agents/:id/resume", code: "NAO_ACORDOU" }, 500);
              return;
            }
            // Sem await entre esta conferência e a gravação na fila.
            if (desistiuNoDespertar) {
              log.aviso(sessao.a("entrada"), `o cliente desistiu durante o despertar da sessão: o pedido de ${texto.length} caracteres não foi guardado na fila`);
              return;
            }
            if (sessao.enfileirarQuandoOcioso(texto, esperouNoPainel) === "nao-gravado") {
              respostaFilaNaoGravada(res);
              return;
            }
            json(res, { success: true, data: { enfileirado: true, acordando: true } }, 202);
            return;
          }

          // Um Esc sozinho, venha de onde vier, respeita a trava de 3 s (dois Esc colados abrem o menu de voltar).
          if (texto === ESC) {
            const trava = sessao.travaDoEsc();
            if (trava) {
              json(res, { success: false, error: trava.erro, howToFix: trava.comoResolver, code: trava.code, espereS: trava.espereS }, trava.status);
              return;
            }
          }

          if (quandoOcioso) {
            // false = /compact repetido: já havia um na fila, sendo digitado ou em andamento. Esse /compact pendente
            // atende o pedido (quem chamou queria a sessão compactada, e o recibo dele vem do mesmo compact_boundary),
            // então a resposta é a mesma do enfileirado, só com `deduplicado` para quem quiser saber.
            const resultado = sessao.enfileirarQuandoOcioso(texto, esperouNoPainel);
            if (resultado === "nao-gravado") {
              respostaFilaNaoGravada(res);
              return;
            }
            json(res, { success: true, data: { enfileirado: true, aguardando: "idle", ...(resultado === "deduplicado" ? { deduplicado: true } : {}) } }, 202);
            return;
          }
          if (!sessao.temPtyVivo()) {
            responderSemPty(res, sessao);
            return;
          }
          if (enviar) {
            let confirmado: boolean;
            // O cliente desistiu (timeout da CLI, conexão fechada) antes de a resposta sair: um envio que ainda espera a vez e não
            // escreveu nada é cancelado, para o reenvio do cliente não deixar duas cópias aptas a rodar.
            let desistiu = false;
            const aborto = new AbortController();
            res.on("close", () => {
              if (!res.writableEnded) {
                desistiu = true;
                aborto.abort(); // tira o pedido da espera na hora, liberando o texto e a contagem
              }
            });
            // O próprio envio conta em `enviosEmCurso`: sai da conta para as travas não o verem como trabalho alheio.
            const antesDeEscrever = (): void => {
              sessao.enviosEmCurso -= 1;
              try {
                const recusa = travas.conferir();
                if (recusa) throw new ErroDeTrava(recusa);
              } finally {
                sessao.enviosEmCurso += 1;
              }
            };
            try {
              confirmado = await sessao.digitarEEnviar(texto, false, null, () => desistiu, aborto.signal, travas.tem ? antesDeEscrever : undefined);
            } catch (err) {
              if (err instanceof ErroDeTrava) {
                recusarPelaTrava(res, err.recusa, naoEnviei);
                return;
              }
              if (err instanceof ErroTextoGrandeDemais) {
                erroHttp(res, 413, "TEXTO_GRANDE_DEMAIS", err.message, err.howToFix);
                return;
              }
              if (err instanceof ErroEnviosDemais) {
                erroHttp(res, 429, "ENVIOS_DEMAIS", err.message, err.howToFix);
                return;
              }
              // O agente deixou de poder conversar (ou uma tela bloqueia a caixa) depois de o pedido ser aceito: nada foi
              // digitado, e a resposta diz o motivo e o que fazer em vez de um erro interno sem orientação.
              if (!(err instanceof ErroDeMotor)) throw err;
              json(res, { success: false, error: err.message, howToFix: `${err.comoResolver}. Nada foi digitado: depois disso a mensagem pode ser reenviada.`, code: err.statusReason === MOTIVO_RECUSA_DE_ENTRADA ? "ENTRADA_RECUSADA" : err.statusReason === MOTIVO_CAIXA_COM_RASCUNHO ? "CAIXA_COM_RASCUNHO" : err.statusReason === MOTIVO_ENVIO_PENDENTE ? "ENVIO_PENDENTE" : err.statusReason === MOTIVO_NAO_ENTROU ? "NAO_ENTROU" : "TELA_BLOQUEADA" }, 409);
              return;
            }
            if (!confirmado) {
              // 202 com entregaIncerta, e não erro: o texto PODE ter sido escrito no terminal (quando nada foi escrito a rota já respondeu 409 acima). Um erro faria quem chama (scripts que
              // repetem o POST quando ele falha, a CLI e o painel, que mandam reenviar) repetir o pedido e executá-lo duas vezes.
              json(
                res,
                {
                  success: true,
                  data: {
                    enviado: false,
                    entregaIncerta: true,
                    submit: enviar,
                    chars: texto.length,
                    aviso:
                      `Não sei se o agente ${sessao.slug} recebeu o texto: o terminal mudou ou o envio foi interrompido (por um diálogo, outro texto na caixa ou um reinício) depois de o texto poder ter sido digitado. A entrega é incerta. ` +
                      "O runner ainda pode concluir a entrega nos próximos ~2 minutos: espere, confira a conversa do agente e só reenvie se o pedido não aparecer.",
                  },
                },
                202,
              );
              return;
            }
          } else {
            sessao.registrarEscritaDeFora(texto);
            sessao.escrever(texto);
          }
          json(res, { success: true, data: { enviado: true, submit: enviar, chars: texto.length } });
          return;
        }

        if (acao === "/permissao" && metodo === "POST") {
          const corpo = await lerCorpo(req).catch((err: Error) => ({ __erro: err.message }));
          if (typeof (corpo as { __erro?: string }).__erro === "string") {
            json(res, { success: false, error: (corpo as { __erro: string }).__erro }, 400);
            return;
          }
          const decisao = (corpo as { decisao?: unknown }).decisao;
          if (decisao !== "aprovar" && decisao !== "negar") {
            json(res, { success: false, error: `Corpo precisa de "decisao": "aprovar" ou "negar". Recebido: ${JSON.stringify(decisao ?? null)}`, code: "DECISAO_INVALIDA" }, 400);
            return;
          }
          const idDaTela = (corpo as { tool_use_id?: unknown }).tool_use_id;
          if (idDaTela !== undefined && idDaTela !== null && (typeof idDaTela !== "string" || idDaTela === "" || idDaTela.length > 200)) {
            json(res, { success: false, error: `"tool_use_id" precisa ser texto de 1 a 200 caracteres. Recebido: ${typeof idDaTela}`, code: "TOOL_USE_ID_INVALIDO" }, 400);
            return;
          }
          const pedido = (corpo as { pedido?: unknown }).pedido;
          if (pedido !== undefined && pedido !== null && typeof pedido !== "string") {
            json(res, { success: false, error: `"pedido" precisa ser texto. Recebido: ${typeof pedido}`, code: "PEDIDO_INVALIDO" }, 400);
            return;
          }
          const r = sessao.responderPermissao(decisao, { toolUseId: idDaTela ?? null, pedido: pedido ?? null });
          if (!r.ok) {
            json(res, { success: false, error: r.erro, howToFix: r.comoResolver, code: r.code, ...(r.espereS !== undefined ? { espereS: r.espereS } : {}) }, r.status);
            return;
          }
          json(res, { success: true, data: { decisao } });
          return;
        }

        if (acao === "/interromper" && metodo === "POST") {
          // O corpo do pedido é ignorado de propósito: o que vai para o PTY é um Esc fixo, nunca algo do pedido.
          const r = sessao.interromper();
          if (!r.ok) {
            json(res, { success: false, error: r.erro, howToFix: r.comoResolver, code: r.code, ...(r.espereS !== undefined ? { espereS: r.espereS } : {}) }, r.status);
            return;
          }
          json(res, { success: true, data: { enviado: true, enviadoEm: r.enviadoEm, statusAntes: r.statusAntes, provedor: r.provedor } });
          return;
        }

        if (acao === "/pergunta" && metodo === "POST") {
          const corpo = await lerCorpo(req).catch((err: Error) => ({ __erro: err.message }));
          if (typeof (corpo as { __erro?: string }).__erro === "string") {
            json(res, { success: false, error: (corpo as { __erro: string }).__erro }, 400);
            return;
          }
          const { tool_use_id: id, teclas } = corpo as { tool_use_id?: unknown; teclas?: unknown };
          if (typeof id !== "string" || id === "" || id.length > 200) {
            json(res, { success: false, error: `Corpo precisa de "tool_use_id" (texto de 1 a 200 caracteres). Recebido: ${typeof id}`, code: "TOOL_USE_ID_INVALIDO" }, 400);
            return;
          }
          if (!Array.isArray(teclas) || teclas.length < 1 || teclas.length > 40 || teclas.some((t) => typeof t !== "string" || t === "" || t.length > 2000)) {
            json(res, { success: false, error: `Corpo precisa de "teclas": lista de 1 a 40 textos não vazios de até 2000 caracteres. Recebido: ${Array.isArray(teclas) ? `${teclas.length} itens` : typeof teclas}`, code: "TECLAS_INVALIDAS" }, 400);
            return;
          }
          const r = await sessao.responderPergunta(id, teclas as string[]);
          if (!r.ok) {
            json(res, { success: false, error: r.erro, howToFix: r.comoResolver, code: r.code, ...(r.espereS !== undefined ? { espereS: r.espereS } : {}) }, r.status);
            return;
          }
          json(res, { success: true, data: { teclas: r.teclas } });
          return;
        }

        if (acao === "/resume" && metodo === "POST") {
          const nova = lerConversaNova(req, res);
          if (!nova) return;
          if (sessao.papel === "paralela") {
            const r = await gerente.acordar(sessao.id, "resume pedido por API", nova.id);
            if (!r.ok) {
              if ("recusa" in r) respostaDeRecusa(res, r.recusa);
              else json(res, { success: false, error: r.falha, howToFix: "ver o log do runner", code: "NAO_ACORDOU" }, 500);
              return;
            }
          } else {
            await subirAnotandoReinicio(sessao, nova.id);
          }
          json(res, { success: true, data: visao(sessao, false) });
          return;
        }

        if (acao === "/reiniciar" && metodo === "POST") {
          // A MESMA conversa, com argumentos e ambiente remontados (pega o canais.json novo, a
          // chave nova do cofre, o provedor.json). Se o provedor ou a forma de pagar mudou desde
          // o último spawn, Sessao.subir abre conversa nova sozinha e o `modo` diz isso.
          if (sessao.papel === "paralela" && !sessao.temPtyVivo()) {
            const recusa = gerente.verificarCapacidade(sessao);
            if (recusa) {
              respostaDeRecusa(res, recusa);
              return;
            }
          }
          const travas = lerTravas(req, res, sessao);
          const nova = travas && lerConversaNova(req, res);
          if (!travas || !nova || !(await passaPelasTravas(res, sessao, travas))) return;
          sessao.parar("reinicio pedido por API");
          const modo = await subirAnotandoReinicio(sessao, nova.id);
          json(res, { ok: true, sessao: sessao.id, modo, data: visao(sessao, false) }, 202);
          return;
        }

        if (acao === "/suspend" && metodo === "POST") {
          if (sessao.papel === "principal") {
            json(
              res,
              {
                success: false,
                error: `A sessão ${sessao.id} é a principal deste agente (a conversa do cliente) e não pode ser suspensa.`,
                howToFix: "suspender só sessões paralelas (ver GET /api/agents?todas=1); a principal fica sempre acordada",
                code: "PRINCIPAL_NAO_SUSPENDE",
              },
              409,
            );
            return;
          }
          sessao.suspender("pedido por API");
          json(res, { success: true, data: visao(sessao, false) });
          return;
        }

        if (acao === "/revive" && metodo === "POST") {
          // Sessão NOVA, guardando a anterior. O painel chama isto quando a
          // conversa não volta; perder o histórico aqui seria perder o trabalho
          // do cliente sem aviso.
          const contexto = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("contexto");
          if (contexto !== null && (contexto !== "1" || sessao.papel === "paralela")) {
            const motivo = contexto !== "1" ? "Parâmetro contexto malformado" : "O contexto da conversa anterior só vale para a sessão principal";
            erroHttp(res, 400, "TRAVA_INVALIDA", `${motivo}. Nada foi feito.`, "usar contexto=1 na sessão principal, ou /revive sem contexto");
            return;
          }
          if (sessao.papel === "paralela" && !sessao.temPtyVivo()) {
            const recusa = gerente.verificarCapacidade(sessao);
            if (recusa) {
              respostaDeRecusa(res, recusa);
              return;
            }
          }
          const travas = lerTravas(req, res, sessao);
          const nova = travas && lerConversaNova(req, res);
          if (!travas || !nova || !(await passaPelasTravas(res, sessao, travas))) return;
          // Uma operação só (espera o claude antigo morrer, sobe o novo): ver reviver() em sessao/ciclo.ts.
          const antes = sessao.estado.conversa;
          await sessao.reviver(nova.id, contexto === "1");
          if (contexto === "1" && sessao.estado.status === "errored") {
            erroHttp(res, 503, "SUBIDA_FALHOU", sessao.estado.error || "O agente não subiu.", "resolver o motivo acima e pedir de novo");
            return;
          }
          if (contexto === "1" && sessao.estado.conversa === antes) {
            erroHttp(res, 409, "REVIVE_CANCELADO", "Outro pedido parou ou reiniciou o agente ao mesmo tempo, então a conversa nova não foi aberta.", "conferir o agente e pedir de novo se ele continuar travado");
            return;
          }
          json(res, { success: true, data: visao(sessao, false) });
          return;
        }

        if (acao === "/remove" && metodo === "DELETE") {
          // Para o PTY e responde. NÃO apaga casa, descritor nem conversa: apagar
          // o trabalho de um cliente por uma chamada de API é exatamente o tipo
          // de coisa que precisa de uma mão humana e de um caminho separado.
          sessao.parar("remove pedido por API");
          json(res, {
            success: true,
            data: { parado: true },
            aviso:
              "O terminal foi encerrado. A casa do agente, o descritor e a conversa continuam no disco, " +
              "e a unidade systemd continua instalada: para desligar de vez, " +
              `systemctl disable --now dgclaw-agent-${slug}`,
          });
          return;
        }

        if (acao === "/conversation" && metodo === "GET") {
          const url = new URL(req.url || "/", "http://127.0.0.1");
          const quantas = Number.parseInt(url.searchParams.get("limit") || "6", 10);
          if (!sessao.estado.sessionId) {
            json(res, { success: true, data: [], aviso: "este agente ainda não tem sessão registrada" });
            return;
          }
          const limite = Number.isFinite(quantas) ? quantas : 6;
          let msgs;
          if (sessao.escolhaAtual().provedor === "codex") {
            // O Codex grava a conversa no rollout, e não no transcript do Claude.
            const arquivo = acharRolloutPorId(sessao.estado.sessionId, sessao.codexHomeAtual());
            msgs = arquivo ? mensagensDoRollout(arquivo, limite, sessao.segredosParaMascara()) : null;
          } else {
            msgs = ultimasMensagens(sessao.estado.sessionId, limite, sessao.estado.config.envExtra?.CLAUDE_CONFIG_DIR, sessao.segredosParaMascara());
          }
          json(res, { success: true, data: msgs ?? [] });
          return;
        }

        json(
          res,
          {
            success: false,
            error: `O runner não tem a rota ${metodo} ${rota}.`,
            howToFix:
              "o runner implementa o que um agente entregue usa: GET /api/agents, GET /api/agents/:id, " +
              "POST /input, POST /permissao, POST /interromper, POST /pergunta, POST /resume, POST /revive, POST /reiniciar, POST /suspend (só paralelas), DELETE /remove, " +
              "GET /conversation, GET /api/capacidade, GET /api/saude, POST /api/agent-hook, " +
              "GET/POST /api/provedor (+ /login), POST /api/sessoes e DELETE /api/sessoes/<id>. " +
              "O resto (cofre, worktree, board, handoff) é do Bunker e não existe aqui",
            code: "ROTA_INEXISTENTE",
          },
          404,
        );
        return;
      }

      json(
        res,
        {
          success: false,
          error: `Rota desconhecida: ${metodo} ${rota}`,
          howToFix: `este processo serve só o agente ${slug} (e suas sessões paralelas, se houver); ver GET /api/saude e GET /api/capacidade`,
          code: "ROTA_INEXISTENTE",
        },
        404,
      );
    };

    responder().catch((err: unknown) => {
      const motivo = err instanceof Error ? err.message : String(err);
      log.erro(
        "http",
        `${metodo} ${rota} estourou: ${motivo}`,
        "ver o log acima para o passo que falhou; a resposta 500 já saiu com o motivo",
      );
      json(res, { success: false, error: motivo, code: "ERRO_INTERNO" }, 500);
    });
  });

  // --- WebSocket: o mesmo broadcast do Bunker -------------------------------
  // `/ws` sem parâmetro vê SÓ a principal, como sempre: o painel do cliente não
  // pode receber o terminal dos bastidores. `/ws?sessao=<id>` vê só aquela sessão.
  const wss = new WebSocketServer({ server: servidor, path: "/ws", verifyClient: verificarClienteWs(credencial) });
  const clientes = new Map<WebSocket, string>();

  const paraSessao = (alvo: string, msg: unknown): void => {
    const texto = JSON.stringify(msg);
    for (const [c, dele] of clientes) {
      if (dele === alvo && c.readyState === 1) c.send(texto);
    }
  };

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pedida = url.searchParams.get("sessao");
    const sessao = pedida ? gerente.porId(pedida) : principal;
    if (!sessao) {
      ws.send(
        JSON.stringify({
          type: "error",
          message: `Este runner não tem a sessão ${pedida}. Sessões servidas: ${gerente.idsAtendidos().join(", ")}.`,
        }),
      );
      ws.close();
      return;
    }
    clientes.set(ws, sessao.id);
    log.info("ws", `cliente conectado (${clientes.size} no total)${sessao === principal ? "" : ` na sessão ${sessao.id}`}`);
    // O socket só-terminal do painel não quer a fotografia inicial, igual ao Bunker.
    const soTerminal = url.searchParams.get("terminal") === "1" || (typeof req.url === "string" && req.url.includes("terminal=1"));
    if (!soTerminal) {
      ws.send(JSON.stringify({ type: "full_sync", agents: [visao(sessao, false)], projects: [] }));
    }
    // Para logar uma vez por resposta, não por tecla; zera na primeira tecla aceita depois da resposta.
    let avisadoNaResposta = 0;
    ws.on("message", (cru) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(cru.toString()) as Record<string, unknown>;
      } catch {
        ws.send(JSON.stringify({ type: "error", message: "mensagem não é JSON válido" }));
        return;
      }
      switch (msg.type) {
        case "ping":
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: "pong" }));
          return;
        case "subscribe_output":
        case "unsubscribe_output":
          // Aceitas e ignoradas: cada socket já vê só a sessão dele, e recusar
          // faria o front do painel achar que o socket está quebrado.
          return;
        case "terminal_input":
          if (typeof msg.data !== "string") return;
          // Tecla do terminal no meio da resposta de uma pergunta intercalaria com as teclas dela: descarta e avisa.
          if (sessao.respondendoPergunta) {
            if (avisadoNaResposta !== sessao.respostasDePergunta) {
              avisadoNaResposta = sessao.respostasDePergunta;
              log.aviso("ws", `terminal_input descartado: o agente ${sessao.slug} está recebendo a resposta de uma pergunta de escolha`);
            }
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ type: "error", code: "RESPOSTA_EM_ANDAMENTO", message: "Uma resposta de pergunta está sendo digitada neste agente; a tecla foi descartada. Tente de novo em alguns segundos." }));
            }
            return;
          }
          sessao.registrarEscritaDeFora(msg.data);
          sessao.escrever(msg.data);
          return;
        case "request_terminal_buffer": {
          const tela = sessao.telaInteira();
          ws.send(
            JSON.stringify({
              type: "terminal_buffer",
              agentId: sessao.id,
              data: tela.length ? [tela] : [],
              segments: tela.length ? [{ data: tela }] : [],
            }),
          );
          return;
        }
        default:
          log.debug("ws", `mensagem sem tratamento: ${String(msg.type)}`);
      }
    });
    ws.on("close", () => {
      clientes.delete(ws);
      log.info("ws", `cliente saiu (${clientes.size} restantes)`);
    });
    ws.on("error", (err) => log.aviso("ws", `socket reclamou: ${err.message}`));
  });

  const ligar = (s: Sessao): void => {
    s.on("estado", () => paraSessao(s.id, { type: "agent_update", agent: visao(s, false) }));
    s.on("terminal", (dados: string, seq: number) =>
      paraSessao(s.id, { type: "terminal_data", agentId: s.id, data: dados, seq }),
    );
  };
  for (const s of gerente.todas()) ligar(s);
  // As criadas por POST /api/sessoes depois do boot também precisam dos eventos.
  gerente.aoNovaSessao(ligar);
  servidor.on("close", () => login.pararTudo());

  return servidor;
}
