import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import { limparMarcasDeRetido, espelharFila, outroEnvioSemRecibo, levantarSuspensao, talvezSoltarFila, caixaVaziaComProva } from "./fila.js";
import { lerTelaSemSaidaNova } from "./digitacao.js";
import { caixaAltaSemDialogo, caixaIdentificada, caixaVaziaNaTela, haDialogoNaTela } from "./telas.js";
import { TRAVA_CTRL_C_MS, ESPERA_CAIXA_LIMPAR_MS } from "./constantes.js";

export interface PedidoDeDestravar {
  /** Ids dos pedidos retidos que voltam para a frente da fila, na ordem pedida. */
  reenviar: string[];
  /** Confirma que um pedido com chegada incerta pode ser entregue de novo (o agente pode executá-lo duas vezes). */
  aceitarDuplicar: boolean;
}

export type RespostaDeDestravar =
  | { ok: true; data: { destravado: true; reenfileirados: string[] } }
  | { ok: false; status: number; erro: string; comoResolver: string; code: string };

const falha = (status: number, code: string, erro: string, comoResolver: string): RespostaDeDestravar => ({ ok: false, status, erro, comoResolver, code });
const USAR_REINICIAR = "usar o botão Reiniciar do agente (aba Sessões); os pedidos retidos continuam guardados e nada foi perdido";

/** O último Ctrl+C que o destravar mandou, por sessão: dois seguidos fecham o CLI. */
const ultimoCtrlC = new WeakMap<Sessao, number>();

/** Esvazia a caixa do terminal (um Ctrl+C só, e nunca com a caixa vazia) e devolve para a frente da fila os pedidos retidos pedidos.
 *  Roda na cadeia de envio do terminal, então não se intercala com uma digitação. Se qualquer exigência falha, nada muda: os pedidos
 *  seguem retidos e nenhuma tecla foi escrita (a única escrita é o Ctrl+C, e só depois de todas as conferências). */
export function destravar(s: Sessao, pedido: PedidoDeDestravar): Promise<RespostaDeDestravar> {
  const elo = s.cadeiaDeEnvio.then(() => executar(s, pedido));
  s.cadeiaDeEnvio = elo.then(
    () => undefined,
    () => undefined,
  );
  return elo;
}

async function executar(s: Sessao, pedido: PedidoDeDestravar): Promise<RespostaDeDestravar> {
  const proc = s.proc;
  if (!proc) return falha(409, "SEM_TERMINAL", "O agente não tem um terminal vivo para destravar.", "subir o agente (Retomar ou Reiniciar) e tentar de novo; os pedidos retidos voltam sozinhos quando o terminal novo subir, se nunca chegaram ao agente");
  if (s.estado.status !== "idle") {
    return falha(409, "AGENTE_OCUPADO", `O agente está ${s.estado.status} e não ocioso, e só se destrava com ele parado.`, "esperar o agente terminar o que está fazendo e tentar de novo");
  }
  const emCurso = outroEnvioSemRecibo(s, null) ?? (s.soltandoFila ? "a fila está digitando um pedido" : null);
  if (emCurso) return falha(409, "ENVIO_EM_CURSO", `Há um envio em curso neste agente (${emCurso}).`, "esperar o envio terminar (até cerca de 2 minutos) e tentar de novo");

  const itens = [];
  for (const id of pedido.reenviar) {
    const item = s.retidos.find((it) => it.id === id);
    if (!item) return falha(409, "PEDIDO_NAO_RETIDO", `O pedido ${id} não está entre os retidos deste agente (já foi reenviado ou descartado).`, "atualizar a tela e conferir quais pedidos ainda aparecem como retidos");
    if (!item.naoEnviado && !pedido.aceitarDuplicar) {
      return falha(409, "CHEGADA_INCERTA", `Não sei se o pedido ${id} chegou ao agente. Reenviá-lo pode fazer o agente executá-lo duas vezes.`, 'conferir a conversa do agente e, se for reenviar mesmo assim, repetir o pedido com "aceitarDuplicar": true');
    }
    itens.push(item);
  }

  const tela = await lerTelaSemSaidaNova(s, proc);
  if (s.proc !== proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante a conferência da tela.", "tentar de novo");
  if (tela === "") return falha(409, "TELA_INSTAVEL", "A saída do terminal não parou de mudar e não deu para ler a tela com segurança.", "esperar alguns segundos e tentar de novo");
  if (haDialogoNaTela(tela)) {
    return falha(409, "DIALOGO_ABERTO", "O terminal está com um diálogo ou pergunta aberto, e um Ctrl+C ali poderia respondê-lo.", "responder o diálogo no terminal do agente (aba Sessões, botão Terminal) e tentar de novo");
  }

  if (!caixaVaziaComProva(s, tela)) {
    const comTexto = (caixaIdentificada(tela) && !caixaVaziaNaTela(tela)) || caixaAltaSemDialogo(tela);
    if (!comTexto) {
      return falha(409, "CAIXA_NAO_RECONHECIDA", "A tela do terminal não mostra com clareza a caixa de composição, e não vou mandar tecla nenhuma sem ter certeza do que está nela.", USAR_REINICIAR);
    }
    const desde = Date.now() - (ultimoCtrlC.get(s) ?? 0);
    if (desde < TRAVA_CTRL_C_MS) {
      return falha(409, "AGUARDE", `Já mandei um Ctrl+C há ${Math.ceil(desde / 1000)}s e um segundo seguido fecharia o agente.`, `esperar ${Math.ceil((TRAVA_CTRL_C_MS - desde) / 1000)}s e tentar de novo, ou usar Reiniciar`);
    }
    ultimoCtrlC.set(s, Date.now());
    log.aviso(s.a("entrada"), "destravar: a caixa do terminal tem texto que ninguém vai enviar; mandando um Ctrl+C só para esvaziá-la");
    s.escrever("\u0003");
    if (!(await caixaEsvaziou(s, proc))) {
      log.erro(
        s.a("entrada"),
        "destravar: mandei um Ctrl+C e a caixa do terminal não apareceu vazia em duas leituras seguidas; não mexi em mais nada e os pedidos continuam retidos",
        USAR_REINICIAR,
      );
      return falha(409, "CAIXA_NAO_LIMPOU", "Mandei um Ctrl+C e a caixa do terminal não ficou vazia.", USAR_REINICIAR);
    }
  }

  if (s.proc !== proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante o destravar.", "tentar de novo");
  levantarSuspensao(s);
  for (const item of itens) {
    s.retidos.splice(s.retidos.indexOf(item), 1);
    limparMarcasDeRetido(item);
  }
  s.filaQuandoIdle.unshift(...itens);
  espelharFila(s);
  log.info(s.a("entrada"), `destravar: a caixa está vazia e a digitação voltou; ${itens.length} pedido(s) retido(s) (${itens.map((it) => it.id ?? "?").join(", ") || "nenhum"}) voltaram para a frente da fila`);
  talvezSoltarFila(s);
  return { ok: true, data: { destravado: true, reenfileirados: itens.map((it) => it.id as string) } };
}

/** Espera a tela assentar (até ESPERA_CAIXA_LIMPAR_MS) e exige a caixa vazia em duas leituras seguidas. */
async function caixaEsvaziou(s: Sessao, proc: Sessao["proc"]): Promise<boolean> {
  const limite = Date.now() + ESPERA_CAIXA_LIMPAR_MS;
  let seguidas = 0;
  while (Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 150));
    if (s.proc !== proc) return false;
    const tela = await lerTelaSemSaidaNova(s, proc);
    seguidas = tela !== "" && caixaVaziaNaTela(tela) && s.estado.status === "idle" ? seguidas + 1 : 0;
    if (seguidas >= 2) return true;
  }
  return false;
}
