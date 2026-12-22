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
import { type Pausa, travaDoVigia } from "./sessao/ciclo.js";
import type { Sessao } from "./sessao.js";
import type { GerenteDeSessoes, Recusa } from "./sessoes.js";
import { ultimasMensagens } from "./transcript.js";
import { log } from "./logger.js";
import { carregarTokenDoRunner, exigirTokenDoRunner, verificarClienteWs } from "./autenticacao.js";
import { erro as erroHttp, json, lerCorpo } from "./http-util.js";
import { Conferidor } from "./provedores/conferido.js";
import { LoginAssistido } from "./provedores/login.js";
import { tratarRotasDeProvedor } from "./provedores/rotas.js";
import { MOTIVO_SEM_MEDICAO, deStatusline, paraResposta } from "./uso.js";
import { ESC, nonceConfere } from "./sessao/telas.js";
import { aindaTravada } from "./sessao/fila-travada.js";
import { ErroDeMotor } from "./provedores/motor.js";
import { ErroEnviosDemais, ErroTextoGrandeDemais } from "./sessao/digitacao.js";
import { MAX_BYTES_DIRETOS_ESPERANDO } from "./sessao/constantes.js";
import { MOTIVO_CAIXA_COM_RASCUNHO, MOTIVO_ENVIO_PENDENTE, MOTIVO_NAO_ENTROU, MOTIVO_RECUSA_DE_ENTRADA } from "./sessao/fila.js";
import { acharRolloutPorId, mensagensDoRollout } from "./provedores/codex-rollout.js";

/** O estado de uma sessão como o painel e a API o veem. A paralela leva o campo
 *  extra `sessao`; a principal só o leva quando pedido (`?todas=1`), para a
 *  resposta de sempre continuar idêntica. */
/** O que ainda espera na fila (lista vazia quando nada espera), sem o texto: quando entrou e o id da mensagem (atributo `msg` do envelope do painel,
 *  se houver). O painel usa isto para manter o aviso "na fila" até o agente ler de verdade, mesmo depois de recarregar. */
function naFila(s: Sessao): Array<{ em: number; msg: string | null }> {
  return s.pedidosAEspera().slice(0, 50).map((it) => {
    const m = /^<dgchat\b[^>]*?\bmsg="([^"]{1,80})"/.exec(it.texto.slice(0, 600));
    return { em: it.em, msg: m ? m[1]! : null };
  });
}

function respostaRevisaoDiferente(res: http.ServerResponse, sessao: Sessao, pedida: string): void {
  json(res, { success: false, error: `O estado de ${sessao.id} já não é o que foi diagnosticado (revisão ${pedida}, agora ${sessao.revisao}): a sessão mudou desde o diagnóstico, então não mexi nela.`, howToFix: "reler o estado do agente (GET /api/agents/:id) e decidir de novo; agir só se o problema continuar", code: "REVISAO_DIFERENTE" }, 409);
}

function respostaJaEmPausa(res: http.ServerResponse, sessao: Sessao): void {
  json(res, { success: false, error: `A sessão ${sessao.id} já está em pausa.`, howToFix: "esperar o modo seguro em andamento terminar", code: "JA_EM_PAUSA" }, 409);
}

function respostaSemTrava(res: http.ServerResponse, sessao: Sessao, efeito: string): void {
  json(res, { success: false, error: `Ninguém segura a trava do modo seguro de ${sessao.id}: ${efeito}.`, howToFix: "pedir o modo seguro pelo scripts/modo-seguro.sh, que segura a trava enquanto grava", code: "SEM_TRAVA_DO_VIGIA" }, 409);
}

function respostaTravaNaoConferida(res: http.ServerResponse, sessao: Sessao): void {
  json(res, { success: false, error: `Não consegui conferir a trava do modo seguro de ${sessao.id}: não parei nem gravei nada.`, howToFix: "conferir no servidor se o comando flock existe e se o runner consegue ler .dgclaw/modo-seguro.lock (o motivo está no log do runner)", code: "TRAVA_NAO_CONFERIDA" }, 409);
}

function respostaCancelada(res: http.ServerResponse, sessao: Sessao): void {
  json(res, { success: false, error: `O dono apertou Parar durante o modo seguro de ${sessao.id}: não abri nada.`, howToFix: "a próxima mensagem do dono abre uma conversa nova", code: "CANCELADO_PELO_DONO" }, 409);
}

function respostaModoSeguro(res: http.ServerResponse, sessao: Sessao): void {
  json(res, { success: false, error: `O modo seguro de ${sessao.id} está em andamento: o terminal fica parado até o vigia terminar de gravar.`, howToFix: "esperar até 2 minutos e tentar de novo", code: "MODO_SEGURO_EM_ANDAMENTO" }, 409);
}

/** Reinício e modo seguro pedidos por diagnóstico levam a `revisao` que o vigia leu no card; o runner a confere imediatamente antes de
 *  parar o terminal. Corpo vazio é o reinício manual do dono e segue. Corpo ilegível, truncado, JSON inválido ou `revisao` que não é um
 *  texto no formato `<id>:<contador>` recusa com 400, e uma revisão que já não é a de agora recusa com 409, as duas ANTES de tocar no
 *  terminal. Devolve true quando pode seguir; senão a resposta já foi enviada. */
async function conferirRevisao(req: http.IncomingMessage, res: http.ServerResponse, sessao: Sessao, obrigatoria = false, revive = false): Promise<boolean> {
  let corpo: Record<string, unknown>;
  try {
    corpo = await lerCorpo(req);
  } catch (err) {
    json(res, { success: false, error: `Não consegui ler o corpo do pedido (${err instanceof Error ? err.message : String(err)}); nada foi parado.`, howToFix: "mandar um JSON válido, ou nenhum corpo para o reinício manual", code: "CORPO_ILEGIVEL" }, 400);
    return false;
  }
  // Depois do Parar no modo seguro, o /revive do vigia não abre nada, nem se o runner reiniciou e a pausa sumiu. Sem pausa e sem
  // "revisao" é o pedido manual do dono, que segue.
  // A pausa NÃO acaba aqui: o vigia ainda pode estar gravando, e quem a encerra é a sonda quando a trava soltar, sem abrir nada.
  if (revive && sessao.quarentena?.naoReabrir && (sessao.pausa || (!sessao.temPtyVivo() && "revisao" in corpo))) {
    respostaCancelada(res, sessao);
    return false;
  }
  // Depois de um reinício do runner não há pausa, mas o vigia pode estar gravando ainda: o pedido manual também espera a trava.
  if (revive && sessao.quarentena?.naoReabrir && !sessao.pausa && !sessao.temPtyVivo() && (await travaDoVigia(sessao)) !== "livre") {
    respostaModoSeguro(res, sessao);
    return false;
  }
  // Em pausa do modo seguro, o /revive só vale com a revisão que o /pausar devolveu.
  if (revive && sessao.pausa) {
    if (sessao.pausa.revisao === null || corpo.revisao !== sessao.pausa.revisao) {
      respostaModoSeguro(res, sessao);
      return false;
    }
    return true;
  }
  if (!("revisao" in corpo)) {
    if (!obrigatoria) return true;
    json(res, { success: false, error: 'Este pedido só vale com a "revisao" lida no card; nada foi parado.', howToFix: "ler o campo revisao em GET /api/agents/:id e mandá-lo sem alterar", code: "REVISAO_INVALIDA" }, 400);
    return false;
  }
  const pedida = corpo.revisao;
  if (typeof pedida !== "string" || !/^[0-9a-f]{8}:[0-9]{1,15}$/.test(pedida)) {
    json(res, { success: false, error: '"revisao" precisa ser o texto lido no card (formato "<id>:<número>"); nada foi parado.', howToFix: "ler o campo revisao em GET /api/agents/:id e mandá-lo sem alterar", code: "REVISAO_INVALIDA" }, 400);
    return false;
  }
  if (pedida !== sessao.revisao) {
    respostaRevisaoDiferente(res, sessao, pedida);
    return false;
  }
  return true;
}

/** A mensagem veio do chat do dono? O envelope do painel é `<dgchat ...>texto</dgchat>` e o do colaborador leva `colaborador_id`. Rotina,
 *  `<plataforma>`, canal externo e qualquer outro formato não valem. Os atributos do envelope não têm `>` nem aspas soltas (o painel os
 *  limpa), então o fim da abertura é o primeiro `>`. */
function mensagemDoDono(texto: string): boolean {
  const m = /^<dgchat\b([^>]*)>/.exec(texto.slice(0, 1_000));
  return m !== null && texto.endsWith("</dgchat>") && !/\bcolaborador_id\s*=/.test(m[1]!);
}

function visao(s: Sessao, comMeta: boolean): Record<string, unknown> {
  const fila = naFila(s);
  const extra = { naFila: fila, naFilaTotal: s.pedidosAEspera().length,
    // Envio sem recibo confirmado (vigia, retido, barra ou item em voo); os retidos como incertos não contam aqui:
    // eles aparecem no campo `retidosIncertos`.
    reciboPendente: s.vigiaDoRecibo !== null || s.semRecibo.length > 0 || s.barraPendente !== null || s.itemEmVoo !== null,
    // Pedidos retidos como entrega incerta (ficam no arquivo da fila e nunca são enviados sozinhos).
    retidosIncertos: s.retidos.length,
    // null quando a entrega automática anda (ver sessao/fila-travada.ts).
    // Só vale com o agente ocioso: a marca é revista a cada 10 s, e um turno pode ter começado nesse meio tempo.
    filaTravada: s.estado.status === "idle" ? s.filaTravada : null,
    ultimoEventoEm: s.ultimoEventoEm };
  // `codexHome` é só leitura: o CODEX_HOME que o último spawn usou, para quem lê o rollout do disco.
  // `turnosAceitos` é só leitura: quantos pedidos o CLI já aceitou como turno desde que este runner subiu
  // (o recibo do Enter). Zero com a sessão ociosa quer dizer que nenhum pedido virou turno ainda.
  // `turnosAceitosSessao` conta só desde o sessionId atual (zera quando a conversa troca) e vem com o id a que se refere.
  const turnos = { turnosAceitos: s.promptsAceitos, turnosAceitosSessao: s.turnosDaSessao, turnosAceitosSessionId: s.estado.sessionId ?? null,
    // A revisão do estado a que este card se refere: o vigia a compara entre o diagnóstico e a releitura e a manda no pedido de reinício.
    revisao: s.revisao,
    // Pausa do modo seguro em andamento: o painel oferece o Parar.
    emPausa: s.pausa !== null,
    // O dono apertou Parar no modo seguro e nada abriu depois: o vigia só observa.
    paradoPeloDono: !s.temPtyVivo() && s.quarentena?.naoReabrir === true && s.quarentena.sessionId === s.estado.sessionId };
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
        const r = dona.receberHook(corpo as Parameters<Sessao["receberHook"]>[0]);
        json(res, { success: r.ok, ...(r.motivo ? { reason: r.motivo } : {}) });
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
            // O dono voltou a escrever depois do Parar no modo seguro: a conversa nova pode abrir. Só com a mensagem já guardada.
            if (sessao.quarentena?.naoReabrir && mensagemDoDono(texto)) sessao.guardarQuarentena({ sessionId: sessao.quarentena.sessionId });
            // Depois do teto de reinícios ou da desistência da retomada automática, a principal está sem terminal e nada a acordaria: a
            // mensagem do dono (e só ela) entra na fila E sobe a conversa, e sai quando a sessão ficar ociosa. Não zera as tentativas
            // seguidas: se cair de novo sem concluir um turno, a vida desiste na hora.
            // O mesmo vale para quem saiu com /exit: o vigia não reabre uma saída limpa, e a mensagem ficaria presa.
            const saiuLimpa = (sessao.estado.status === "resumable" || sessao.estado.status === "stopped") && !sessao.estado.vida && /^runner:pty-saiu codigo=0$/.test(sessao.estado.statusReason ?? "");
            const acordaPrincipal = sessao.papel === "principal" && !sessao.temPtyVivo() && !sessao.pausa && (sessao.estado.vida?.situacao === "desistiu" || sessao.quarentena !== null || sessao.retomadaCancelada || saiuLimpa) && mensagemDoDono(texto);
            if (acordaPrincipal) {
              log.info(sessao.a("entrada"), "mensagem do dono com a principal parada: subo a conversa (a mensagem sai quando ela ficar ociosa)");
              sessao.subir("retomar").catch((err: unknown) =>
                log.erro(sessao.a("entrada"), `não consegui subir a conversa por causa da mensagem do dono: ${err instanceof Error ? err.message : String(err)}`, "usar o botão Reiniciar do painel; a mensagem continua na fila"),
              );
            }
            json(res, { success: true, data: { enfileirado: true, aguardando: "idle", ...(resultado === "deduplicado" ? { deduplicado: true } : {}), ...(acordaPrincipal ? { acordando: true } : {}) } }, 202);
            return;
          }
          if (!sessao.temPtyVivo()) {
            // 409 com code NO_PTY, igual ao Bunker. É este código que faz o
            // painel mostrar o botão de acordar em vez de dizer que a
            // plataforma não respondeu, e é por isso que ele não pode virar 503.
            json(
              res,
              {
                success: false,
                error: `O agente ${sessao.slug} não tem terminal vivo agora (status=${sessao.estado.status}), o texto seria descartado em silêncio.`,
                howToFix: "Chamar POST /api/agents/:id/resume (ou /revive) antes de digitar.",
                code: "NO_PTY",
              },
              409,
            );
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
            try {
              confirmado = await sessao.digitarEEnviar(texto, false, null, () => desistiu, aborto.signal);
            } catch (err) {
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
          const r = sessao.responderPermissao(decisao, idDaTela ?? null);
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
          if (r.cancelou) {
            json(res, { success: true, data: { enviado: false, cancelou: r.cancelou, statusAntes: r.statusAntes, provedor: r.provedor }, aviso: `Não havia terminal vivo: o Parar cancelou ${r.cancelou}, e o terminal não abre depois.` });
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
          if (sessao.papel === "paralela") {
            const r = await gerente.acordar(sessao.id, "resume pedido por API");
            if (!r.ok) {
              if ("recusa" in r) respostaDeRecusa(res, r.recusa);
              else json(res, { success: false, error: r.falha, howToFix: "ver o log do runner", code: "NAO_ACORDOU" }, 500);
              return;
            }
          } else {
            if (!sessao.pausa) await sessao.subir("retomar");
            if (sessao.pausa) {
              respostaModoSeguro(res, sessao);
              return;
            }
          }
          json(res, { success: true, data: visao(sessao, false) });
          return;
        }

        if (acao === "/reiniciar" && metodo === "POST") {
          // A MESMA conversa, com argumentos e ambiente remontados (pega o canais.json novo, a
          // chave nova do cofre, o provedor.json). Se o provedor ou a forma de pagar mudou desde
          // o último spawn, Sessao.subir abre conversa nova sozinha e o `modo` diz isso.
          // O corpo é lido e conferido ANTES da capacidade, e da conferência até o início da subida não há await: a vaga que a
          // conferência viu livre ainda está livre quando a subida começa. A reserva cobre os awaits de dentro da subida.
          if (!(await conferirRevisao(req, res, sessao))) return;
          // Reinício automático da fila travada: só vale se a trava que o vigia viu ainda for a de agora. Por último, depois do corpo lido.
          const desde = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("seFilaTravada");
          const revisaoConferida = sessao.revisao;
          if (desde !== null && (!(await aindaTravada(sessao, Number(desde))) || sessao.revisao !== revisaoConferida)) {
            json(res, { success: false, error: `A fila da sessão ${sessao.id} já não está travada (ou há trabalho em andamento), então não reiniciei.`,
              howToFix: "nada a fazer: consulte o card de novo se a fila voltar a parar", code: "FILA_NAO_TRAVADA" }, 409);
            return;
          }
          if (sessao.pausa) {
            respostaModoSeguro(res, sessao);
            return;
          }
          const reservou = sessao.papel === "paralela" && !sessao.temPtyVivo();
          if (reservou) {
            const recusa = gerente.verificarCapacidade(sessao);
            if (recusa) {
              respostaDeRecusa(res, recusa);
              return;
            }
            sessao.vagaReservada = true;
          }
          try {
            sessao.parar("reinicio pedido por API");
            const modo = await sessao.subir("retomar");
            if (sessao.pausa) respostaModoSeguro(res, sessao);
            else json(res, { ok: true, sessao: sessao.id, modo }, 202);
          } finally {
            if (reservou) sessao.vagaReservada = false;
          }
          return;
        }

        if (acao === "/pausar" && metodo === "POST") {
          // O vigia pede a pausa ANTES de gravar qualquer coisa do modo seguro, já com a trava dele na mão: o terminal para e nada o
          // reabre enquanto ele a segurar. Recusada, nada foi gravado.
          if (sessao.papel !== "principal") {
            json(res, { success: false, error: `A sessão ${sessao.id} é uma paralela: só a principal do agente pode ser pausada.`, howToFix: "pausar só a sessão principal", code: "PAUSA_SO_PRINCIPAL" }, 409);
            return;
          }
          if (!(await conferirRevisao(req, res, sessao, true))) return;
          const conferida = sessao.revisao;
          if (sessao.pausa) {
            respostaJaEmPausa(res, sessao);
            return;
          }
          // A trava é conferida antes de tocar na sessão: um pedido atrasado, com o vigia já fora, não derruba o trabalho.
          const trava = await travaDoVigia(sessao);
          if (trava === "livre") {
            respostaSemTrava(res, sessao, "não parei nem gravei nada");
            return;
          }
          if (trava === "erro") {
            respostaTravaNaoConferida(res, sessao);
            return;
          }
          // A sessão pode ter mudado durante a conferência. Daqui até o começo de pausar() não há await.
          if (sessao.revisao !== conferida) {
            respostaRevisaoDiferente(res, sessao, conferida);
            return;
          }
          if ((sessao.pausa as Pausa | null) !== null) {
            respostaJaEmPausa(res, sessao);
            return;
          }
          const resultado = await sessao.pausar();
          if (resultado === "cancelada") {
            json(res, { success: false, error: `A pausa de ${sessao.id} foi encerrada antes de o terminal parar de vez: nada foi gravado.`, howToFix: "ler o estado do agente de novo e decidir se ainda precisa pausar", code: "PAUSA_CANCELADA" }, 409);
          } else if (resultado === "nao-morreu") {
            json(res, { success: false, error: `O terminal de ${sessao.id} não morreu a tempo: a pausa foi desfeita e nada foi gravado.`, howToFix: "conferir o processo do agente no servidor e tentar de novo", code: "TERMINAL_NAO_MORREU" }, 409);
          } else if (resultado === "sem-trava") {
            respostaSemTrava(res, sessao, "a pausa foi desfeita");
          } else if (resultado === "nao-gravou") {
            json(res, { success: false, error: `Não consegui gravar a quarentena de ${sessao.id}: não parei o terminal.`, howToFix: "conferir o espaço em disco e a permissão da pasta de estado do agente e pedir de novo", code: "QUARENTENA_NAO_GRAVADA" }, 409);
          } else {
            json(res, { success: true, data: { pausada: true, revisao: (sessao.pausa as Pausa | null)?.revisao } });
          }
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
          // do cliente sem aviso. Mesma ordem do /reiniciar: corpo e revisão primeiro, capacidade depois, sem await até o início.
          if (!(await conferirRevisao(req, res, sessao, false, true))) return;
          const reservou = sessao.papel === "paralela" && !sessao.temPtyVivo();
          if (reservou) {
            const recusa = gerente.verificarCapacidade(sessao);
            if (recusa) {
              respostaDeRecusa(res, recusa);
              return;
            }
            sessao.vagaReservada = true;
          }
          try {
            const jaParado = sessao.quarentena?.naoReabrir === true;
            // Uma operação só (espera o claude antigo morrer, sobe o novo): ver reviver() em sessao/ciclo.ts, que também encerra a pausa.
            await sessao.reviver();
            // O Parar chegou com a subida deste pedido ainda em preparo: nada abriu, e o vigia precisa saber.
            if (!jaParado && sessao.quarentena?.naoReabrir) {
              respostaCancelada(res, sessao);
              return;
            }
            json(res, { success: true, data: visao(sessao, false) });
          } finally {
            if (reservou) sessao.vagaReservada = false;
          }
          return;
        }

        if (acao === "/remove" && metodo === "DELETE") {
          // Para o PTY e responde. NÃO apaga casa, descritor nem conversa: apagar
          // o trabalho de um cliente por uma chamada de API é exatamente o tipo
          // de coisa que precisa de uma mão humana e de um caminho separado.
          // Em pausa o vigia ainda grava: a pausa continua até ele terminar, e o /revive dele vem cancelado.
          if (sessao.pausa) sessao.naoReabrirSozinha();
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
              "POST /input, POST /permissao, POST /interromper, POST /pergunta, POST /resume, POST /revive, POST /reiniciar, POST /pausar (só a principal), POST /suspend (só paralelas), DELETE /remove, " +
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
