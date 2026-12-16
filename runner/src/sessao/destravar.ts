import fs from "node:fs";
import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import type { ItemDaFila } from "../fila-ocioso.js";
import { limparMarcasDeRetido, espelharFilaDetalhado, outroEnvioSemRecibo, levantarSuspensao, talvezSoltarFila, caixaVaziaComProva, telaServeDeProva, escritoDe, registrarEscrito } from "./fila.js";
import { lerTelaSemSaidaNova } from "./digitacao.js";
import { caixaAltaSemDialogo, caixaIdentificada, caixaVaziaNaTela, estadoDaCaixa, haDialogoNaTela } from "./telas.js";
import { TRAVA_CTRL_C_MS, ESPERA_CAIXA_LIMPAR_MS } from "./constantes.js";

export interface PedidoDeDestravar {
  /** Ids dos pedidos retidos que são descartados da fila. Nenhum pedido volta para a fila por aqui: o dono manda de novo pela conversa. */
  descartar: string[];
}

/** O que se sabe da entrega de um pedido descartado: `naoEnviado` = nunca chegou ao CLI; `incerto` = pode ter chegado. */
export type EstadoDeEntrega = "naoEnviado" | "incerto";

export type RespostaDeDestravar =
  | { ok: true; data: { destravado: true; descartados: string[]; estados: Record<string, EstadoDeEntrega> } }
  | { ok: false; status: number; erro: string; comoResolver: string; code: string };

const falha = (status: number, code: string, erro: string, comoResolver: string): RespostaDeDestravar => ({ ok: false, status, erro, comoResolver, code });
const USAR_REINICIAR = "usar o botão Reiniciar do agente (aba Sessões); os pedidos retidos continuam guardados e nada foi perdido";

/** O último Ctrl+C que o destravar mandou, por sessão: dois seguidos fecham o CLI. */
const ultimoCtrlC = new WeakMap<Sessao, number>();

/** Esvazia a caixa do terminal (um Ctrl+C só, e nunca com a caixa vazia), solta a digitação suspensa e DESCARTA os pedidos retidos pedidos.
 *  Nada é reenviado: o texto de um pedido retido não volta para a fila, e quem quiser o pedido de novo manda pela conversa (assim ele passa
 *  pelos mesmos filtros de qualquer envio novo). Roda na cadeia de envio do terminal, então não se intercala com uma digitação. Se qualquer exigência falha, nada muda: os pedidos
 *  seguem retidos e nenhuma tecla foi escrita (a única escrita é o Ctrl+C, e só depois de todas as conferências). */
export function destravar(s: Sessao, pedido: PedidoDeDestravar): Promise<RespostaDeDestravar> {
  // O terminal é o do recebimento do pedido, e a vez na cadeia não se espera: com um envio digitando (uma colagem leva segundos) o
  // pedido seria atendido depois de quem pediu já ter desistido dele, e com um efeito que ninguém mais esperava.
  const procRecebido = s.proc;
  if (s.enviosNaCadeia > 0) {
    return Promise.resolve(falha(409, "ENVIO_EM_CURSO", "Há um envio digitando ou esperando a vez neste agente.", "esperar o envio terminar (até cerca de 2 minutos) e tentar de novo"));
  }
  s.enviosNaCadeia += 1;
  const elo = s.cadeiaDeEnvio.then(() => executar(s, pedido, procRecebido));
  s.cadeiaDeEnvio = elo.then(
    () => undefined,
    () => undefined,
  );
  const saiu = () => {
    s.enviosNaCadeia -= 1;
  };
  elo.then(saiu, saiu);
  return elo;
}

/** Algo mudou desde as conferências? Alguém escreveu no terminal (um Enter do dono em outra aba pode ter aceito o pedido), o agente deixou
 *  de estar ocioso, o terminal foi trocado ou os pedidos já não estão como estavam. Cada passo que age (a tecla, a fila) confere de novo. */
function mudouDesde(s: Sessao, proc: Sessao["proc"], entradas: number, itens: ItemDaFila[]): RespostaDeDestravar | null {
  if (s.proc !== proc || !proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante o destravar.", "tentar de novo");
  if (s.entradasManuais !== entradas) {
    return falha(409, "ALGUEM_ESCREVEU", "Alguém escreveu no terminal enquanto eu conferia, e a tela que li já não vale.", "olhar o terminal do agente e tentar de novo");
  }
  if (s.estado.status !== "idle") {
    return falha(409, "AGENTE_OCUPADO", `O agente está ${s.estado.status} e não ocioso, e só se destrava com ele parado.`, "esperar o agente terminar o que está fazendo e tentar de novo");
  }
  for (const item of itens) {
    if (!s.retidos.includes(item)) {
      return falha(409, "PEDIDO_MUDOU", `O pedido ${item.id ?? "?"} mudou enquanto eu conferia (já foi descartado).`, "atualizar a tela e conferir os pedidos retidos");
    }
  }
  return null;
}

async function executar(s: Sessao, pedido: PedidoDeDestravar, procRecebido: Sessao["proc"]): Promise<RespostaDeDestravar> {
  const proc = s.proc;
  if (!proc) return falha(409, "SEM_TERMINAL", "O agente não tem um terminal vivo para destravar.", "subir o agente (Retomar ou Reiniciar) e tentar de novo; os pedidos retidos continuam guardados e nada volta sozinho nem pelo botão: o dono manda de novo pela conversa o que ainda quiser");
  if (proc !== procRecebido) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado desde que o pedido chegou.", "tentar de novo");
  if (s.estado.status !== "idle") {
    return falha(409, "AGENTE_OCUPADO", `O agente está ${s.estado.status} e não ocioso, e só se destrava com ele parado.`, "esperar o agente terminar o que está fazendo e tentar de novo");
  }
  const emCurso = outroEnvioSemRecibo(s, null) ?? (s.soltandoFila ? "a fila está digitando um pedido" : null);
  if (emCurso) return falha(409, "ENVIO_EM_CURSO", `Há um envio em curso neste agente (${emCurso}).`, "esperar o envio terminar (até cerca de 2 minutos) e tentar de novo");

  const entradas = s.entradasManuais;
  const itens: ItemDaFila[] = [];
  for (const id of pedido.descartar) {
    const item = s.retidos.find((it) => it.id === id);
    if (!item) return falha(409, "PEDIDO_NAO_RETIDO", `O pedido ${id} não está entre os retidos deste agente (já foi descartado).`, "atualizar a tela e conferir quais pedidos ainda aparecem como retidos");
    itens.push(item);
  }

  // A prova é uma leitura de agora, feita depois deste pedido, e só vale se o terminal já redesenhou depois da última tecla do dono (uma tecla
  // sem redesenho deixa a tela como era antes dela). Com a tecla ainda sem redesenho espera um pouco; se não vem, recusa.
  if (!(await esperarTelaDeProva(s, proc))) {
    if (s.proc !== proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante a conferência da tela.", "tentar de novo");
    return falha(409, "TELA_ANTIGA", "O dono escreveu no terminal e a tela ainda não mostra o redesenho depois da tecla, então ela não prova o que está na caixa.", "esperar alguns segundos e tentar de novo");
  }
  const tela = await lerTelaSemSaidaNova(s, proc);
  if (s.proc !== proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante a conferência da tela.", "tentar de novo");
  if (!telaServeDeProva(s)) return falha(409, "TELA_ANTIGA", "O dono escreveu no terminal enquanto eu lia a tela, e a leitura já não vale.", "esperar alguns segundos e tentar de novo");
  if (tela === "") return falha(409, "TELA_INSTAVEL", "A saída do terminal não parou de mudar e não deu para ler a tela com segurança.", "esperar alguns segundos e tentar de novo");
  if (haDialogoNaTela(tela)) {
    return falha(409, "DIALOGO_ABERTO", "O terminal está com um diálogo ou pergunta aberto, e um Ctrl+C ali poderia respondê-lo.", "responder o diálogo no terminal do agente (aba Sessões, botão Terminal) e tentar de novo");
  }
  const mudou1 = mudouDesde(s, proc, entradas, itens);
  if (mudou1) return mudou1;

  let entradasDepois = entradas;
  if (!caixaVaziaComProva(s, tela)) {
    // O que está na caixa precisa ser o trecho que o runner REALMENTE escreveu (até onde a colagem chegou), em qualquer formato de tela.
    // Só vale como prova o trecho escrito NESTE terminal e sem nenhuma outra escrita depois dele: com outro terminal ou com uma tecla do dono
    // no meio, o que está na caixa pode ser outra coisa (uma edição à mão), e um Ctrl+C ali apagaria texto que não é do runner.
    const todos = s.retidos.map((it) => escritoDe(it)).filter((e): e is NonNullable<ReturnType<typeof escritoDe>> => e !== undefined && e.trecho.trim() !== "");
    const validos = todos.filter((e) => e.proc === proc && e.entradas === s.entradasManuais);
    const itensValidos = s.retidos.filter((it) => validos.includes(escritoDe(it) as NonNullable<ReturnType<typeof escritoDe>>));
    if (validos.length === 0 && todos.length > 0) {
      log.aviso(s.a("entrada"), "destravar: o texto da caixa foi escrito em outro terminal ou houve escrita de fora depois dele; não mandei Ctrl+C");
      return falha(
        409,
        "CAIXA_MEXIDA",
        "A caixa do terminal pode ter sido editada à mão, ou o terminal foi trocado desde que o pedido foi escrito, e por isso não mando Ctrl+C: ele poderia apagar texto que não é do pedido.",
        "abrir o terminal do agente (aba Sessões, botão Terminal), limpar a caixa à mão e tentar de novo; com a caixa vazia o Destravar solta a digitação",
      );
    }
    const escritos = validos.map((e) => e.trecho);
    const comTexto = (caixaIdentificada(tela) && !caixaVaziaNaTela(tela) && escritos.some((e) => estadoDaCaixa(tela, e) === "mesmo-texto")) || caixaAltaSemDialogo(tela, escritos);
    if (!comTexto) {
      return falha(409, "CAIXA_NAO_RECONHECIDA", "A tela do terminal não mostra com clareza a caixa de composição, e não vou mandar tecla nenhuma sem ter certeza do que está nela.", USAR_REINICIAR);
    }
    const desde = Date.now() - (ultimoCtrlC.get(s) ?? 0);
    if (desde < TRAVA_CTRL_C_MS) {
      return falha(409, "AGUARDE", `Já mandei um Ctrl+C há ${Math.ceil(desde / 1000)}s e um segundo seguido fecharia o agente.`, `esperar ${Math.ceil((TRAVA_CTRL_C_MS - desde) / 1000)}s e tentar de novo, ou usar Reiniciar`);
    }
    const mudou2 = mudouDesde(s, proc, entradas, itens);
    if (mudou2) return mudou2;
    ultimoCtrlC.set(s, Date.now());
    log.aviso(s.a("entrada"), "destravar: a caixa do terminal tem texto que ninguém vai enviar; mandando um Ctrl+C só para esvaziá-la");
    s.escrever("\u0003");
    entradasDepois = s.entradasManuais;
    // O Ctrl+C é escrita nossa, sabida: a prova dos retidos que a justificaram segue valendo para uma nova tentativa (se a caixa não limpou,
    // o AGUARDE segura o segundo Ctrl+C seguido).
    for (const it of itensValidos) registrarEscrito(it, escritoDe(it)!.trecho, proc, entradasDepois);
    if (!(await caixaEsvaziou(s, proc))) {
      log.erro(
        s.a("entrada"),
        "destravar: mandei um Ctrl+C e a caixa do terminal não apareceu vazia em duas leituras seguidas; não mexi em mais nada e os pedidos continuam retidos",
        USAR_REINICIAR,
      );
      return falha(409, "CAIXA_NAO_LIMPOU", "Mandei um Ctrl+C e a caixa do terminal não ficou vazia.", USAR_REINICIAR);
    }
  }

  const mudou3 = mudouDesde(s, proc, entradasDepois, itens);
  if (mudou3) return mudou3;
  // O estado de entrega de cada pedido, lido ANTES de as marcas de retido saírem dele.
  const estados: Record<string, EstadoDeEntrega> = {};
  for (const it of itens) estados[it.id as string] = it.naoEnviado ? "naoEnviado" : "incerto";
  // Descarta os pedidos escolhidos. Só solta a digitação e responde sucesso depois de gravar: com o disco falhando o estado anterior volta inteiro.
  if (itens.length > 0) {
    // Um arquivo da fila que existe e não dá para abrir como arquivo comum não pode ser tratado como fila vazia: gravar por cima apagaria o que há nele.
    // Abre sem seguir link e sem bloquear (um FIFO no lugar do arquivo travaria a leitura), confere pelo descritor que é arquivo regular e fecha.
    const ilegivel = await conferirArquivoDaFila(s);
    if (ilegivel) {
      log.erro(s.a("entrada"), `destravar: não consegui abrir o arquivo da fila ${s.arquivoDaFila} como arquivo comum (${ilegivel}); não gravei nada e os pedidos continuam retidos`, `conferir o tipo e as permissões de ${s.arquivoDaFila} e tentar de novo`);
      return falha(503, "FILA_ILEGIVEL", "Não consegui abrir o arquivo da fila no disco como arquivo comum, e não vou gravar por cima dele.", "conferir o tipo e as permissões do arquivo da fila e o espaço em disco do runner e tentar de novo; os pedidos continuam retidos");
    }
    if (s.proc !== proc) return falha(409, "TERMINAL_TROCADO", "O terminal foi trocado durante o destravar.", "tentar de novo");
    const mudou4 = mudouDesde(s, proc, entradasDepois, itens);
    if (mudou4) return mudou4;
    const retidosAntes = [...s.retidos];
    const copias = itens.map((it) => ({ ...it }));
    for (const item of itens) {
      s.retidos.splice(s.retidos.indexOf(item), 1);
      limparMarcasDeRetido(item);
    }
    const gravacao = espelharFilaDetalhado(s);
    if (gravacao !== "gravado") {
      s.retidos = retidosAntes;
      itens.forEach((item, k) => Object.assign(item, copias[k]));
      espelharFilaDetalhado(s);
      if (gravacao === "falhou") {
        log.erro(s.a("entrada"), "destravar: não consegui gravar a fila no disco; os pedidos continuam retidos e a digitação não foi solta", `conferir o espaço em disco e as permissões de ${s.arquivoDaFila} e tentar de novo`);
        return falha(503, "FILA_NAO_GRAVADA", "Não consegui gravar a fila no disco, então nada foi descartado.", "conferir o espaço em disco do runner e tentar de novo; os pedidos continuam retidos");
      }
      // O arquivo novo foi publicado, mas a pasta não foi confirmada no disco: não dá para afirmar o que um reinício encontraria.
      log.erro(s.a("entrada"), "destravar: a fila foi gravada, mas o disco não confirmou a pasta (sem fsync); o resultado do descarte é incerto, e voltei os pedidos para retidos e a digitação não foi solta", `conferir a conversa e o espaço em disco do runner, atualizar a tela e tentar de novo`);
      return falha(503, "DESCARTE_INCERTO", "Gravei a fila, mas o disco não confirmou a gravação, então não sei se o descarte valeu.", "atualizar a tela, conferir se o pedido ainda aparece como retido e tentar de novo");
    }
  }
  levantarSuspensao(s);
  log.info(s.a("entrada"), `destravar: a caixa está vazia e a digitação voltou; ${itens.length} pedido(s) retido(s) descartado(s) (${itens.map((it) => it.id ?? "?").join(", ") || "nenhum"}), nenhum reenviado`);
  talvezSoltarFila(s);
  return { ok: true, data: { destravado: true, descartados: itens.map((it) => it.id as string), estados } };
}

/** O arquivo da fila, se existe, é um arquivo comum que se consegue abrir? Devolve o motivo em palavras quando não, ou null. Sem ler o
 *  conteúdo: abre sem seguir link (O_NOFOLLOW) e sem bloquear (O_NONBLOCK, para um FIFO não travar), confere pelo descritor e fecha. */
async function conferirArquivoDaFila(s: Sessao): Promise<string | null> {
  let fd: fs.promises.FileHandle | null = null;
  try {
    fd = await fs.promises.open(s.arquivoDaFila, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = await fd.stat();
    return st.isFile() ? null : "não é um arquivo comum";
  } catch (err) {
    const codigo = (err as NodeJS.ErrnoException).code;
    if (codigo === "ENOENT" || codigo === "ENOTDIR") return null;
    return err instanceof Error ? err.message : String(err);
  } finally {
    if (fd) await fd.close().catch((err: unknown) => log.aviso(s.a("entrada"), `destravar: não consegui fechar o arquivo da fila depois de conferir (${err instanceof Error ? err.message : String(err)})`));
  }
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

/** Espera (até ESPERA_CAIXA_LIMPAR_MS) o terminal redesenhar depois da última tecla do dono. false = não veio, ou o terminal foi trocado. */
async function esperarTelaDeProva(s: Sessao, proc: Sessao["proc"]): Promise<boolean> {
  const limite = Date.now() + ESPERA_CAIXA_LIMPAR_MS;
  while (!telaServeDeProva(s)) {
    if (s.proc !== proc || Date.now() >= limite) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return s.proc === proc;
}
