// A vida da sessão principal: queda, congelamento e retomada do trabalho.
//
// Quando o PTY da principal cai ou congela de verdade, o runner reinicia sozinho (limite e espera
// crescente), retoma a MESMA conversa (`subir("retomar")`) e, se havia trabalho no meio, deixa um recado
// curto na fila para o agente conferir o que fazia antes de seguir.
//
// Três regras que moldam tudo aqui:
//   - Silêncio não prova nada. Um `sleep 45` deixa o PTY sem um byte com o agente trabalhando. A prova de
//     congelamento é a SONDA: redimensionar o PTY (colunas + 1 e de volta) faz um TUI vivo redesenhar, mesmo
//     no meio de uma ferramenta longa. Congelado não responde nada.
//   - Quem mandou parar não quer que continue. Toda parada pedida limpa o turno aberto.
//   - Texto de mensagem nunca é gravado aqui: o arquivo de vida guarda só ids e instantes.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import type { VidaDoAgente } from "../tipos.js";
import { escreverTudo } from "../fila-ocioso.js";
import { stopRealPendente } from "./eventos.js";
import { CONVERSA_CANCELADA, destinoDaSessao, enfileirarQuandoOcioso, espelharFila } from "./fila.js";

export const MAXIMO_DE_REINICIOS = 3;
export const JANELA_DA_VIDA_MS = 30 * 60_000;
export const ESPERAS_DA_VIDA_MS = [5_000, 30_000, 120_000];
export const MAXIMO_DE_RETOMADAS = 2;
/** Quantas vezes seguidas o runner reinicia a conversa sem que NENHUM turno termine entre uma e outra. Sem prazo de validade: o
 *  limite por janela (30 min) não pega uma queda a cada 40 minutos, e ele sozinho deixava o laço eterno. Só um turno concluído zera. */
export const MAXIMO_SEGUIDAS = 5;
/** Há quanto tempo sem NENHUM byte do PTY (com o agente em working) a primeira sonda sai. */
export const SILENCIO_ANTES_DA_SONDA_MS = 5 * 60_000;
/** Cada sonda espera este tempo por um byte; sem byte, vale como "sem resposta". */
export const ESPACO_ENTRE_SONDAS_MS = 30_000;
export const SONDAS_SEM_BYTE_PARA_CONGELAR = 4;
export const INTERVALO_DA_VIDA_MS = 5_000;
/** Se o laço do próprio runner chegou com mais que isto de atraso, a máquina é que parou: nada de sonda nem contagem. */
export const ATRASO_MAXIMO_DO_LACO_MS = 5_000;
export const RESTAURA_TAMANHO_APOS_MS = 150;
export const PRAZO_PARADA_DO_CONGELADO_MS = 5_000;

/** Ferramentas que abrem uma pergunta à pessoa (Claude e Codex): a sessão espera uma decisão, mesmo em working. */
const PERGUNTAS = new Set(["AskUserQuestion", "request_user_input"]);
const MOTIVO_CONGELADO = "vida: sessão congelada";
/** Paradas que não são "a pessoa mandou parar": a nossa do congelado, o `revive` interno do subir e o Reiniciar da API (a pessoa quer a sessão de volta, com o recado). */
const MOTIVOS_INTERNOS = new Set([MOTIVO_CONGELADO, "revive", "reinicio pedido por API"]);

export interface OpcoesDaVida {
  /** Relógio (ms). Padrão: Date.now. */
  agora?: () => number;
  esperasMs?: number[];
  janelaMs?: number;
  intervaloMs?: number;
  silencioMs?: number;
  espacoSondasMs?: number;
  sondasParaCongelar?: number;
  atrasoMaximoMs?: number;
  restauraTamanhoMs?: number;
  prazoParadaMs?: number;
  /** Onde o arquivo de vida fica. Padrão: `vida.json` ao lado do arquivo de estado da sessão. */
  arquivo?: string;
}

export interface VidaLigada {
  /** Uma passada do laço (o setInterval chama; os testes chamam à mão com relógio controlado). */
  tick(): void;
  /** Para o laço, o timer de reinício e a escuta do estado. Não mexe no arquivo. */
  desligar(): void;
  /** Parada limpa do serviço (SIGTERM), passo 1, ANTES de parar as sessões: desliga e apaga o turno aberto. */
  aoDesligarOServico(): void;
  /** Passo 2, DEPOIS de parar as sessões: tira da fila o recado que o parar devolveu a ela (um recado em voo só aparece na fila ali). */
  depoisDePararTudo(): void;
  /** Quantas sondas (redimensionamentos) já saíram nesta vida. */
  readonly sondas: number;
  /** Pode o boot subir a conversa sozinho? Falso quando o runner morreu com um turno aberto e o teto de tentativas seguidas já foi
   *  atingido (ou a contagem não pôde ser gravada): a vida já publicou `desistiu`, e só uma mensagem da pessoa ou o Reiniciar sobe. */
  readonly podeSubirNoBoot: boolean;
}

/** O que o arquivo de vida guarda. Um turno está aberto quando `sessionId` não é null. */
export interface DadosDaVida {
  sessionId: string | null;
  em: number | null;
  esperandoPessoa: boolean;
  reinicios: number[];
  retomadas: number[];
  retomadaEmCurso: boolean;
  /** O id do item do recado na fila (nunca o texto): é como se sabe se ele ainda espera, está em voo ou ficou retido.
   *  É gravado ANTES de o recado entrar na fila (estado "reservado"): se o runner morre entre as duas gravações, o boot vê
   *  uma reserva sem item e não injeta outro (perder o recado é melhor que duplicar). */
  recadoId: string | null;
  recadoEstado: "reservado" | "na_fila" | null;
  /** Quando um Stop real chegou e o idle ainda não o confirmou (6 s): o runner que morre nessa janela não deixa recado no boot. */
  stopEm: number | null;
  /** Tentativas seguidas SEM um turno concluído, sem prazo de validade: soma 1 (gravado ANTES de subir) em cada reinício automático e em
   *  cada partida do runner que encontra um turno aberto. Só volta a 0 quando um turno termina de verdade (Stop real confirmado pelo idle).
   *  Tempo, partida do runner, parada pedida, Reiniciar e mensagem nova não zeram. Arquivo antigo, sem o campo, vale 0. */
  seguidas: number;
}

const VAZIO: DadosDaVida = { sessionId: null, em: null, esperandoPessoa: false, reinicios: [], retomadas: [], retomadaEmCurso: false, recadoId: null, recadoEstado: null, stopEm: null, seguidas: 0 };

/** O recado que o agente recebe depois da retomada: uma linha, sem texto de ninguém. */
export function recadoDeRetomada(esperandoPessoa: boolean): string {
  const base =
    "Sua sessão caiu ou travou no meio de um trabalho e o sistema reiniciou. Confira no histórico o que você estava fazendo. " +
    "ANTES de repetir qualquer ação com efeito fora (mensagem, e-mail, pagamento, publicação, apagar, atualizar ou reiniciar serviço), " +
    "confira se ela já aconteceu e, na dúvida, pergunte. Se a pessoa escreveu algo depois, vale o mais novo. " +
    "Se o histórico mostra que o trabalho terminou ou que a pessoa o interrompeu, não continue: só avise que voltou. " +
    "Se este histórico não mostra trabalho interrompido, ignore este recado. " +
    "Avise o dono em uma frase, no canal onde ele pediu o trabalho e nunca a terceiros, que travou, voltou e vai seguir. Depois continue.";
  const espera = esperandoPessoa
    ? " Você esperava uma decisão da pessoa: refaça a pergunta a ela e não decida por ela."
    : "";
  return `<plataforma recado="retomada">${base}${espera}</plataforma>`;
}

/** O recado do boot depois da morte do RUNNER (o CLI pode ter seguido vivo ou ter caído junto): ninguém sabe o que já foi feito, então
 *  o agente só confere e pergunta ao dono se deve continuar. Nunca manda continuar. */
export function recadoDeConferencia(): string {
  return (
    '<plataforma recado="retomada">' +
    "O serviço reiniciou de repente e pode ter havido um trabalho no meio. Confira no histórico o que você estava fazendo. " +
    "NÃO repita nem continue nenhuma ação. " +
    "Em uma frase ao dono, no canal onde ele pediu o trabalho e nunca a terceiros, diga que o serviço reiniciou no meio de um trabalho e pergunte se você deve continuar. " +
    "Se o trabalho já terminou ou foi interrompido, não faça nada. " +
    "Se este histórico não mostra trabalho interrompido, ignore este recado." +
    "</plataforma>"
  );
}

const TETO_DE_LEITURA_BYTES = 64 * 1024;

export type LeituraSegura = { tipo: "ok"; texto: string } | { tipo: "ausente" } | { tipo: "erro"; motivo: string };

/** Lê um arquivo pequeno sem poder travar: abre sem bloquear (um FIFO no lugar do arquivo travaria o runner no open),
 *  exige arquivo regular e lê no máximo `teto` bytes. */
export function lerArquivoSeguro(arquivo: string, teto = TETO_DE_LEITURA_BYTES, seguirLink = true): LeituraSegura {
  let fd: number;
  try {
    fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (seguirLink ? 0 : fs.constants.O_NOFOLLOW));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { tipo: "ausente" };
    return { tipo: "erro", motivo: err instanceof Error ? err.message : String(err) };
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return { tipo: "erro", motivo: "não é um arquivo regular" };
    const buf = Buffer.alloc(teto + 1);
    const n = fs.readSync(fd, buf, 0, teto + 1, 0);
    // Lido pela metade não é prova de nada: o que ficou depois do teto poderia mudar o resultado.
    if (n > teto) return { tipo: "erro", motivo: `maior que ${teto} bytes` };
    return { tipo: "ok", texto: buf.subarray(0, n).toString("utf8") };
  } catch (err) {
    return { tipo: "erro", motivo: err instanceof Error ? err.message : String(err) };
  } finally {
    fs.closeSync(fd);
  }
}

function lerDados(arquivo: string, area: string): DadosDaVida {
  const leitura = lerArquivoSeguro(arquivo, TETO_DE_LEITURA_BYTES, false);
  if (leitura.tipo === "erro") {
    log.aviso(area, `não consegui ler ${arquivo} (${leitura.motivo}); começo sem turno aberto e sem histórico de reinícios`);
  }
  if (leitura.tipo !== "ok") return { ...VAZIO, reinicios: [], retomadas: [] };
  const bruto = leitura.texto;
  try {
    const j = JSON.parse(bruto) as Partial<DadosDaVida>;
    const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : []);
    return {
      sessionId: typeof j.sessionId === "string" && j.sessionId !== "" ? j.sessionId : null,
      em: typeof j.em === "number" ? j.em : null,
      esperandoPessoa: j.esperandoPessoa === true,
      reinicios: nums(j.reinicios),
      retomadas: nums(j.retomadas),
      retomadaEmCurso: j.retomadaEmCurso === true,
      recadoId: typeof j.recadoId === "string" && j.recadoId !== "" ? j.recadoId : null,
      recadoEstado: j.recadoEstado === "reservado" || j.recadoEstado === "na_fila" ? j.recadoEstado : null,
      stopEm: typeof j.stopEm === "number" ? j.stopEm : null,
      seguidas: typeof j.seguidas === "number" && Number.isInteger(j.seguidas) && j.seguidas >= 0 ? j.seguidas : 0,
    };
  } catch {
    // A mensagem do parser pode citar um trecho do arquivo: não entra no log.
    log.aviso(area, `${arquivo} não é um JSON válido; começo sem turno aberto e sem histórico de reinícios`);
    return { ...VAZIO, reinicios: [], retomadas: [] };
  }
}

/** Grava com fsync do arquivo e da pasta (queda de energia). Devolve false se não conseguiu: quem depende da gravação confere. */
function gravarDados(arquivo: string, dados: DadosDaVida, area: string, logar = true): boolean {
  // Temporário exclusivo (nome aleatório, O_EXCL, sem seguir link): um FIFO ou um link no lugar dele não trava nem
  // sobrescreve outro arquivo.
  const tmp = `${arquivo}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      // writeSync pode gravar menos bytes que o pedido (disco quase cheio, sinal): escreverTudo insiste até o fim, e o rename só vem depois.
      escreverTudo(fd, Buffer.from(JSON.stringify(dados) + "\n"));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, arquivo);
    const pasta = fs.openSync(path.dirname(arquivo), fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(pasta);
    } finally {
      fs.closeSync(pasta);
    }
    return true;
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Já falhou a gravação e isso vai ao log abaixo; o temporário sobrando é só lixo.
    }
    if (logar) log.erro(
      area,
      `não consegui gravar ${arquivo}: ${err instanceof Error ? err.message : err}`,
      "conferir espaço em disco e permissão da pasta de estado do runner; sem o arquivo, o limite de reinícios e a retomada não sobrevivem a um reinício do runner",
    );
    return false;
  }
}

/** `[export ]NOME=valor` sem ;, &&, ||, $( ), crase nem comando depois do valor (só comentário). */
const RX_ATRIBUICAO_SIMPLES = /^\s*(?:export\s+)?[A-Za-z_]\w*=(?:"(?:[^"`\\$]|\$(?!\())*"|'[^']*'|[^\s"'`;&|()<>#\\]*)\s*(?:#.*)?$/;
/** `source` ou `.` seguido de um só caminho. O caminho com `$` ou relativo é tratado depois, em lerConfig. */
const RX_SOURCE_SIMPLES = /^\s*(?:source|\.)\s+(?:"[^"`]*"|'[^']*'|[^\s"'`;&|()<>#]+)\s*(?:#.*)?$/;

type ValorDoConfig = { tipo: "valor"; valor: string | null } | { tipo: "erro" };

/** Avalia um arquivo de config na ORDEM em que o shell o executaria, sem executar nada: cada atribuição de DGCLAW_AUTO_RECOVERY
 *  e cada `source`/`.` (um nível: um include dentro do include é inconclusivo e vale desligado) mexe no valor corrente. `${X:-V}` mantém o valor
 *  corrente se houver, senão vale V. Qualquer coisa que dependa de executar o shell (expansão que não é o padrão, source com `$` ou
 *  com caminho relativo) é inconclusiva e vale desligado. `inicial` é o valor que já valia antes do arquivo. */
function lerConfig(arquivo: string, area: string, inicial: string | null, nivel = 0): ValorDoConfig {
  const leitura = lerArquivoSeguro(arquivo);
  if (leitura.tipo === "ausente") return { tipo: "valor", valor: inicial };
  if (leitura.tipo === "erro") {
    log.aviso(area, `não consegui ler ${arquivo} (${leitura.motivo}); por segurança trato DGCLAW_AUTO_RECOVERY como off até o arquivo voltar a ser legível`);
    return { tipo: "erro" };
  }
  let valor = inicial;
  // Lista branca: se o arquivo mexe em DGCLAW_AUTO_RECOVERY (ou inclui outro), cada linha tem que ser uma atribuição simples no topo ou um
  // source de caminho literal. Qualquer outra (if, case, função, &&, ;, heredoc...) pode ou não rodar no shell: inconclusivo, desligado.
  // O aviso é fixo: nada do conteúdo do arquivo vai para o log.
  const estrito = /DGCLAW_AUTO_RECOVERY/.test(leitura.texto) || /(?:^|[^\w])(?:source|\.)\s/m.test(leitura.texto);
  for (const linha of leitura.texto.split("\n")) {
    if (estrito && !/^\s*(?:#.*)?$/.test(linha) && !RX_ATRIBUICAO_SIMPLES.test(linha) && !RX_SOURCE_SIMPLES.test(linha)) {
      log.aviso(area, `${arquivo} tem uma linha que não é atribuição simples nem include simples, e só o shell sabe se ela roda; trato DGCLAW_AUTO_RECOVERY como off`);
      return { tipo: "erro" };
    }
    const s1 = linha.match(/^\s*(?:source|\.)\s+(?:"([^"$]+)"|'([^'$]+)'|([^\s"'$#]+))\s*(?:#.*)?$/);
    if (s1) {
      if (nivel > 0) {
        // Um include dentro do include não é seguido (um nível só) e pode esconder um `off`: inconclusivo vale desligado.
        log.aviso(area, `${arquivo} inclui outro arquivo, e include dentro de include eu não sigo (poderia esconder um off); trato DGCLAW_AUTO_RECOVERY como off`);
        return { tipo: "erro" };
      }
      const alvo = s1[1] ?? s1[2] ?? s1[3];
      if (!path.isAbsolute(alvo)) {
        log.aviso(area, `${arquivo} inclui "${alvo}" com caminho relativo, que só o shell resolve; trato DGCLAW_AUTO_RECOVERY como off`);
        return { tipo: "erro" };
      }
      if (/[*?[~]/.test(alvo) || !fs.existsSync(alvo)) {
        log.aviso(area, `${arquivo} inclui um caminho com curinga, til ou que não existe, que só o shell resolve; trato DGCLAW_AUTO_RECOVERY como off`);
        return { tipo: "erro" };
      }
      const r = lerConfig(alvo, area, valor, nivel + 1);
      if (r.tipo === "erro") return r;
      valor = r.valor;
      continue;
    }
    if (/^\s*(?:source|\.)\s/.test(linha) && linha.includes("$")) {
      // Um include que não dá para seguir sem executar o shell pode esconder um `off`: inconclusivo vale desligado.
      log.aviso(area, `${arquivo} tem um source com expansão ($) que não sei avaliar sem executar o arquivo; trato DGCLAW_AUTO_RECOVERY como off`);
      return { tipo: "erro" };
    }
    const m = linha.match(/^\s*(?:export\s+)?DGCLAW_AUTO_RECOVERY=(?:"([^"]*)"|'([^']*)'|([^\s#;"']*))\s*(?:#.*)?$/);
    if (!m) continue;
    const bruto = m[1] ?? m[2] ?? m[3] ?? "";
    if (!bruto.includes("$")) {
      valor = bruto;
      continue;
    }
    const padrao = bruto.match(/^\$\{DGCLAW_AUTO_RECOVERY:?-([^$}]*)\}$/);
    if (!padrao) {
      log.aviso(area, `${arquivo} define DGCLAW_AUTO_RECOVERY com uma expansão que não sei avaliar sem executar o arquivo; trato como off`);
      return { tipo: "erro" };
    }
    valor = valor !== null && valor !== "" ? valor : padrao[1];
  }
  return { tipo: "valor", valor };
}

/** DGCLAW_AUTO_RECOVERY sem executar nada: o ambiente do processo, se definido e não vazio, vence (off desliga, outro liga). Senão o
 *  resultado de avaliar o config.sh na ordem do arquivo, com os includes de um nível (ver lerConfig). Sem valor em lugar nenhum, on. */
export function autoRecoveryDesligado(cwd: string, area: string): boolean {
  const amb = (process.env.DGCLAW_AUTO_RECOVERY ?? "").trim().toLowerCase();
  if (amb !== "") return amb === "off";
  const r = lerConfig(path.join(cwd, ".dgclaw", "config.sh"), area, null);
  if (r.tipo === "erro") return true;
  return (r.valor ?? "").trim().toLowerCase() === "off";
}

/** Liga a vida na sessão principal. Chamar antes do primeiro subir(). */
export function ligarVida(s: Sessao, opcoes: OpcoesDaVida = {}): VidaLigada {
  const agora = opcoes.agora ?? (() => Date.now());
  const esperas = opcoes.esperasMs ?? ESPERAS_DA_VIDA_MS;
  const janelaMs = opcoes.janelaMs ?? JANELA_DA_VIDA_MS;
  const intervaloMs = opcoes.intervaloMs ?? INTERVALO_DA_VIDA_MS;
  const silencioMs = opcoes.silencioMs ?? SILENCIO_ANTES_DA_SONDA_MS;
  const espacoMs = opcoes.espacoSondasMs ?? ESPACO_ENTRE_SONDAS_MS;
  const sondasMax = opcoes.sondasParaCongelar ?? SONDAS_SEM_BYTE_PARA_CONGELAR;
  const atrasoMaxMs = opcoes.atrasoMaximoMs ?? ATRASO_MAXIMO_DO_LACO_MS;
  const restauraMs = opcoes.restauraTamanhoMs ?? RESTAURA_TAMANHO_APOS_MS;
  const prazoParadaMs = opcoes.prazoParadaMs ?? PRAZO_PARADA_DO_CONGELADO_MS;
  const arquivo = opcoes.arquivo ?? path.join(path.dirname(s.arquivoDeEstado), "vida.json");
  const area = s.a("vida");

  let dados = lerDados(arquivo, area);
  /** O que o disco tem de verdade (a última gravação confirmada, ou o que foi lido no boot). `dados` é a versão em memória:
   *  uma gravação que falhou não pode passar por feita. */
  let ultimoGravado = JSON.stringify(dados);
  const pendenteDeGravar = (): boolean => JSON.stringify(dados) !== ultimoGravado;
  let ultimoErroLogado = 0;
  const tentarGravar = (deTick = false): boolean => {
    if (!pendenteDeGravar()) return true;
    const texto = JSON.stringify(dados);
    // A regravação do laço (a cada 5 s) loga no máximo um erro por minuto.
    const logar = !deTick || agora() - ultimoErroLogado >= 60_000;
    if (!gravarDados(arquivo, dados, area, logar)) {
      if (logar) ultimoErroLogado = agora();
      return false;
    }
    ultimoGravado = texto;
    return true;
  };
  /** Devolve false só se a gravação falhou (o valor novo fica em memória, e o tick tenta de novo). */
  const atualizar = (parcial: Partial<DadosDaVida>): boolean => {
    dados = { ...dados, ...parcial };
    return tentarGravar();
  };
  /** Um cancelamento (Parar, parada pedida) que não chegou ao disco: avisa, porque um runner que cair agora o desfaz. */
  const avisarSeNaoDurou = (o: string): void => {
    if (pendenteDeGravar()) log.aviso(area, `${o} não ficou gravado em ${arquivo}; se o runner cair antes de eu conseguir gravar, o boot seguinte pode mandar o agente continuar`);
  };
  const podar = (): void => {
    const corte = agora() - janelaMs;
    const reinicios = dados.reinicios.filter((t) => t > corte);
    const retomadas = dados.retomadas.filter((t) => t > corte);
    atualizar({ reinicios, retomadas });
  };
  /** O tipo do recado que está na fila ou cujo turno está em curso (só na memória: o Stop que o confirma também só vive nela). */
  let tipoDoRecado: "retomada" | "conferencia" | null = null;
  const limparTurno = (): void => {
    perguntas.clear();
    atualizar({
      sessionId: null,
      em: null,
      esperandoPessoa: false,
      retomadaEmCurso: false,
      stopEm: null,
      ...(temRecado(true) ? {} : { recadoId: null, recadoEstado: null }),
    });
    if (!temRecado(true)) tipoDoRecado = null;
  };

  /** Retidos antigos (entrega incerta de outro pedido) não bloqueiam: só o do próprio recado, conferido por `temRecado`. */
  const filaQuieta = (): boolean =>
    s.filaQuandoIdle.length === 0 && s.itemEmVoo === null && s.semRecibo.length === 0 && s.barraPendente === null;

  /** 8 hex minúsculos e único entre os itens da fila (formato que fila.ts aceita em `idFixo`). */
  const novoIdDoRecado = (): string => {
    const usados = new Set([...s.filaQuandoIdle, s.itemEmVoo, ...s.semRecibo.map((e) => e.item), s.barraPendente?.item, ...s.retidos].map((i) => i?.id));
    for (;;) {
      const id = randomBytes(4).toString("hex");
      if (!usados.has(id)) return id;
    }
  };

  /** O turno que, ao subir de novo, vai gerar o recado de retomada (decidido na queda ou no boot). */
  let pendente: { sessionId: string; esperandoPessoa: boolean; tipo: "retomada" | "conferencia" } | null = null;
  let agendado: { geracao: number; causa: VidaDoAgente["causa"]; codigo: number | null; sinal: number | null; tentativa: number } | null = null;
  let timer: NodeJS.Timeout | null = null;
  let nossoSubir = false;
  let congelando = false;
  let statusVisto: string | null = null;
  let chaveVista: string | null = null;
  let totalDeSondas = 0;
  let desligada = false;
  /** Perguntas à pessoa abertas por `call_id` (Codex `request_user_input`), até a resposta do mesmo id ou o fim do turno. */
  const perguntas = new Set<string>();
  /** `promptsAceitos` na última olhada: só um prompt NOVO (UserPromptSubmit) abre turno. Um evento atrasado de um turno que o
   *  Parar fechou (PreToolUse com o motivo antigo) não reabre. */
  let promptsVistos = s.promptsAceitos;
  let sidVisto: string | null = s.estado.sessionId ?? null;
  let idParaTirar: string | null = null;

  // Estado da sonda.
  let sonda: { em: number; saidaAntes: number; eventoAntes: number; proc: unknown } | null = null;
  /** Progresso visto desde a primeira sonda da série: saída do PTY ou evento do agente (hook, rollout). */
  let serie: { saida: number; evento: number } | null = null;
  let semByte = 0;
  let ultimoTick: number | null = null;
  let silencioBase = 0;

  const vidaAtual = (): VidaDoAgente | null => s.estado.vida ?? null;
  const publicar = (v: VidaDoAgente | null): void => {
    if (v === null && vidaAtual() === null) return;
    s.mudar({ vida: v });
  };
  const nova = (situacao: VidaDoAgente["situacao"], causa: VidaDoAgente["causa"], codigo: number | null, sinal: number | null, tentativas: number, proximaEm: number | null, motivo?: VidaDoAgente["motivo"]): VidaDoAgente =>
    ({ situacao, causa, codigo, sinal, tentativas, maximo: MAXIMO_DE_REINICIOS, proximaEm, ...(motivo ? { motivo } : {}), em: agora() });

  const cancelarTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    agendado = null;
  };

  const retomadasNaJanela = (): number => {
    podar();
    return dados.retomadas.length;
  };

  const reiniciosNaJanela = (): number => {
    podar();
    return dados.reinicios.length;
  };

  /** O teto de tentativas seguidas sem turno concluído (ver MAXIMO_SEGUIDAS). */
  const seguidasNoTeto = (): boolean => dados.seguidas >= MAXIMO_SEGUIDAS;
  const PORQUE_SEM_PROGRESSO = `${MAXIMO_SEGUIDAS} reinícios seguidos sem nenhum turno concluído entre eles`;

  const desistir = (causa: VidaDoAgente["causa"], codigo: number | null, sinal: number | null, feitos: number, porque: string, motivo: NonNullable<VidaDoAgente["motivo"]>): void => {
    cancelarTimer();
    log.erro(
      area,
      `${porque}: a sessão de ${s.slug} não volta sozinha (causa=${causa}, tentativas=${feitos})`,
      `reiniciar o agente pelo painel (POST /api/agents/${s.id}/reiniciar); a conversa continua no disco. ` +
        "Se quiser que o runner volte a tentar sozinho, ver DGCLAW_AUTO_RECOVERY",
    );
    publicar(nova("desistiu", causa, codigo, sinal, feitos, null, motivo));
  };

  /** O item do recado, pelo id guardado (nunca pelo texto: uma mensagem da pessoa pode citar o envelope). */
  const temRecado = (incluirRetidos: boolean): boolean => {
    const id = dados.recadoId;
    if (!id) return false;
    const itens = [...s.filaQuandoIdle, s.itemEmVoo, ...s.semRecibo.map((e) => e.item), s.barraPendente?.item];
    if (incluirRetidos) itens.push(...s.retidos);
    return itens.some((i) => i?.id === id);
  };

  /** Parada pedida: o recado de retomada não pode mais ser entregue, onde quer que esteja. Sai da fila; e, se está sendo digitado ou
   *  espera recibo, é marcado como de uma conversa que não existe (`CONVERSA_CANCELADA`), o que interrompe as escritas que
   *  faltam. O arquivo da fila é regravado AQUI, antes de o chamador limpar o turno e de a sessão poder ser retomada. */
  const descartarRecadoNaoDigitado = (): void => {
    const id = dados.recadoId;
    if (!id) return;
    let mudou = false;
    const i = s.filaQuandoIdle.findIndex((x) => x.id === id && x !== s.itemEmVoo);
    if (i >= 0) { s.filaQuandoIdle.splice(i, 1); mudou = true; }
    const emVoo = [s.itemEmVoo, ...s.semRecibo.map((e) => e.item), s.barraPendente?.item].find((x) => x?.id === id);
    if (emVoo && emVoo.soNaConversa !== CONVERSA_CANCELADA) { emVoo.soNaConversa = CONVERSA_CANCELADA; mudou = true; }
    if (!mudou) return;
    if (!espelharFila(s)) {
      log.aviso(area, "cancelei o recado de retomada, mas não consegui gravar o arquivo da fila; ele pode voltar no próximo boot");
    }
  };

  /** Decide, na queda ou no congelamento, se haverá recado de retomada quando a sessão voltar a ficar ociosa.
   *  `stopPendente`: o fim do turno (Stop) já tinha chegado e só faltava a confirmação do idle. */
  const decidirPendente = (stopPendente: boolean): void => {
    if (!dados.sessionId) {
      pendente = null;
      return;
    }
    if (stopPendente) {
      log.info(area, "a queda veio depois do fim do turno (Stop por confirmar): não há trabalho a retomar");
      limparTurno();
      pendente = null;
      return;
    }
    if (dados.retomadaEmCurso) {
      pendente = null;
      if (temRecado(true)) {
        // A queda pegou o recado ainda na fila (ou retido): ele segue lá e não se cria outro.
        log.info(area, "a queda veio com o recado de retomada ainda na fila: ele segue lá, sem outro recado");
        return;
      }
      // O recado já tinha sido entregue e o trabalho da retomada foi interrompido: reinicia, mas não reinjeta (evita o laço de veneno).
      log.aviso(area, "a retomada anterior foi interrompida por esta queda; reinicio a sessão mas não deixo outro recado");
      limparTurno();
      return;
    }
    // Um recado de conferência ainda não entregue (o boot deixou, e a subida falhou antes do idle) não vira ordem de continuar.
    const tipo = pendente?.tipo === "conferencia" && pendente.sessionId === dados.sessionId ? "conferencia" : "retomada";
    pendente = { sessionId: dados.sessionId, esperandoPessoa: dados.esperandoPessoa, tipo };
  };

  /** O que ciclo.ts (aoSair) deixou sobre a saída do PTY, lido e zerado: se havia um Stop REAL por confirmar (não o do fim de um
   *  /compact) e se o CLI saiu logo depois de o diálogo de bypass ser recusado. */
  const saidaDoPty = (): { stop: boolean; recusouBypass: boolean } => {
    const c = s as unknown as { stopPendenteNaSaida?: boolean; recusouBypassNaSaida?: boolean };
    const v = { stop: c.stopPendenteNaSaida === true, recusouBypass: c.recusouBypassNaSaida === true };
    c.stopPendenteNaSaida = false;
    c.recusouBypassNaSaida = false;
    return v;
  };

  const subirPorNos = async (causa: VidaDoAgente["causa"], codigo: number | null, sinal: number | null, tentativa: number): Promise<void> => {
    publicar(nova("reiniciando", causa, codigo, sinal, tentativa, null));
    nossoSubir = true;
    try {
      await s.subir("retomar");
    } catch (err) {
      log.erro(
        area,
        `o reinício automático de ${s.slug} falhou: ${err instanceof Error ? err.message : err}`,
        `conferir o executável ${s.motor.binario} e a casa do agente; o runner tenta de novo se ainda houver tentativas`,
      );
      nossoSubir = false;
      aoFalhaDeSubida();
    } finally {
      nossoSubir = false;
    }
  };

  const agendar = (causa: VidaDoAgente["causa"], codigo: number | null, sinal: number | null, feitos: number): void => {
    cancelarTimer();
    const espera = esperas[Math.min(feitos, esperas.length - 1)] ?? 0;
    const alvo = { geracao: s.geracao, causa, codigo, sinal, tentativa: feitos + 1 };
    agendado = alvo;
    log.info(
      area,
      `a sessão de ${s.slug} caiu (causa=${causa}${codigo !== null ? `, código=${codigo}` : ""}${sinal ? `, sinal=${sinal}` : ""}); ` +
        `reinício ${alvo.tentativa} de ${MAXIMO_DE_REINICIOS} em ${Math.round(espera / 1000)}s, retomando a mesma conversa`,
    );
    publicar(nova("esperando", causa, codigo, sinal, alvo.tentativa, agora() + espera));
    timer = setTimeout(() => {
      timer = null;
      const a = agendado;
      agendado = null;
      if (!a || desligada) return;
      if (s.proc !== null || s.geracao !== a.geracao || s.estado.status === "spawning") {
        log.info(area, "o reinício agendado foi cancelado: alguém parou, reiniciou ou já subiu a sessão antes do prazo");
        if (vidaAtual()?.situacao === "esperando") publicar(null);
        return;
      }
      if (autoRecoveryDesligado(s.config.cwd, area)) return desistir(a.causa, a.codigo, a.sinal, 0, "DGCLAW_AUTO_RECOVERY=off", "desligado");
      // Sem o contador gravado não sobe outro processo: com o disco cheio e o runner reiniciado, a conta voltaria atrás e o limite de 3 seria passado.
      // A contagem de seguidas vai no mesmo arquivo e na mesma gravação do contador da janela.
      if (!atualizar({ reinicios: [...dados.reinicios, agora()], seguidas: dados.seguidas + 1 })) return desistir(a.causa, a.codigo, a.sinal, dados.reinicios.length - 1, "não consegui gravar o contador de reinícios", "sem_gravar");
      void subirPorNos(a.causa, a.codigo, a.sinal, a.tentativa);
    }, espera);
    timer.unref();
  };

  function aoFalhaDeSubida(): void {
    // Falha de spawn já passou por aoQueda (evento errored) e agendou: não gasta outra tentativa.
    if (agendado || vidaAtual()?.situacao === "desistiu") return;
    const feitos = reiniciosNaJanela();
    if (autoRecoveryDesligado(s.config.cwd, area)) return desistir("nao_abriu", null, null, 0, "DGCLAW_AUTO_RECOVERY=off", "desligado");
    if (feitos >= MAXIMO_DE_REINICIOS) return desistir("nao_abriu", null, null, feitos, "o limite de reinícios foi atingido", "limite");
    if (seguidasNoTeto()) return desistir("nao_abriu", null, null, dados.seguidas, PORQUE_SEM_PROGRESSO, "sem_progresso");
    agendar("nao_abriu", null, null, feitos);
  }

  /** Queda ou falha de spawn: decide entre agendar o reinício e desistir. */
  const aoQueda = (causa: VidaDoAgente["causa"], codigo: number | null, sinal: number | null, stop: boolean): void => {
    const v = vidaAtual();
    if (v?.situacao === "desistiu") {
      // Desistiu por congelado e o CLI voltou a falar antes de cair de novo: é uma queda nova, com o limite vigente.
      if (v.causa === "congelado" && voltouAFalar(v)) {
        log.info(area, "o CLI voltou a falar depois de eu ter desistido do congelamento e caiu de novo: trato como queda nova");
        publicar(null);
      } else {
        return;
      }
    }
    decidirPendente(stop);
    if (autoRecoveryDesligado(s.config.cwd, area)) return desistir(causa, codigo, sinal, 0, "DGCLAW_AUTO_RECOVERY=off", "desligado");
    const feitos = reiniciosNaJanela();
    if (feitos >= MAXIMO_DE_REINICIOS) return desistir(causa, codigo, sinal, feitos, "o limite de reinícios na janela foi atingido", "limite");
    if (seguidasNoTeto()) return desistir(causa, codigo, sinal, dados.seguidas, PORQUE_SEM_PROGRESSO, "sem_progresso");
    agendar(causa, codigo, sinal, feitos);
  };

  /** Parada pedida (botão, API, login, SIGTERM, /exit): quem pediu não quer que continue. */
  const aoParadaPedida = (): void => {
    saidaDoPty();
    cancelarTimer();
    pendente = null;
    descartarRecadoNaoDigitado();
    limparTurno();
    avisarSeNaoDurou("o fim do trabalho pedido pela pessoa");
    const v = vidaAtual();
    if (v) {
      if (v.situacao === "desistiu") atualizar({ reinicios: [] });
      publicar(null);
    }
  };

  /** A sessão voltou a spawning sem ter sido nós (a mensagem da pessoa ou o botão Reiniciar acordou uma sessão caída).
   *  Ninguém mandou parar: o turno e o recado pendente ficam, e o recado sai quando a sessão ficar ociosa (a mensagem
   *  da pessoa vem antes, e um sessionId diferente descarta o recado em tentarInjetar). */
  const aoSpawningDeFora = (): void => {
    const v = vidaAtual();
    if (!v) return;
    cancelarTimer();
    if (v.situacao === "desistiu") atualizar({ reinicios: [] });
    publicar(null);
  };

  const abrirTurno = (esperandoPessoa: boolean): void => {
    const sid = s.estado.sessionId;
    if (!sid) return;
    if (dados.sessionId === sid) {
      if (dados.esperandoPessoa !== esperandoPessoa) atualizar({ esperandoPessoa });
      return;
    }
    // O turno do recado de retomada: o recado conhecido já saiu da fila (foi digitado e aceito). Um turno aberto por outra
    // mensagem enquanto ele ainda espera não é o dele.
    atualizar({ sessionId: sid, em: agora(), esperandoPessoa, retomadaEmCurso: dados.recadoId !== null && !temRecado(true), stopEm: null });
  };

  const tentarInjetar = (): void => {
    const p = pendente;
    pendente = null;
    if (!p) {
      limparTurno();
      return;
    }
    // Só entra na fila com a sessão ociosa e a fila toda quieta (nada na fila, em voo, retido, sem recibo ou como comando de barra):
    // assim o recado não fica atrás de pedidos de outra conversa nem passa por cima de um envio. Senão segue pendente (o turno
    // aberto em vida.json também), e o laço e o idle tentam de novo. Limite: um item que a fila já tenha tirado da fila para
    // digitar não dá para cancelar daqui (depende de um campo da fila).
    if (s.estado.status !== "idle" || !filaQuieta()) {
      pendente = p;
      return;
    }
    let motivo: string | null = null;
    if (s.estado.sessionId !== p.sessionId) motivo = "a conversa é outra (sessionId diferente)";
    else if (dados.sessionId !== p.sessionId) motivo = "o turno já foi encerrado";
    else if (temRecado(true)) motivo = "já há um recado de retomada na fila, em voo ou retido";
    else if (retomadasNaJanela() >= MAXIMO_DE_RETOMADAS) motivo = `já houve ${dados.retomadas.length} retomadas nos últimos ${Math.round(janelaMs / 60_000)} min`;
    else if (autoRecoveryDesligado(s.config.cwd, area)) motivo = "DGCLAW_AUTO_RECOVERY=off";
    if (motivo) {
      log.info(area, `não deixei o recado de retomada: ${motivo}`);
      limparTurno();
      return;
    }
    const texto = p.tipo === "conferencia" ? recadoDeConferencia() : recadoDeRetomada(p.esperandoPessoa);
    // O id nasce e é gravado ANTES de o recado entrar na fila: se o runner morrer entre as duas gravações, o boot vê a
    // reserva sem item na fila e não injeta outro.
    const id = novoIdDoRecado();
    const antesDados = dados;
    // Sem a reserva gravada não enfileira: se o runner morresse depois, o boot não saberia que o recado existe e deixaria outro.
    if (!atualizar({ retomadas: [...dados.retomadas, agora()], retomadaEmCurso: true, recadoId: id, recadoEstado: "reservado" })) {
      dados = antesDados;
      log.erro(
        area,
        "não consegui gravar a reserva do recado de retomada, então não o deixei na fila",
        "conferir espaço em disco e permissão da pasta de estado do runner; o agente voltou, mas sem o recado: confira com a pessoa o que ele estava fazendo",
      );
      limparTurno();
      return;
    }
    const antes = antesDados.retomadas;
    const r = enfileirarQuandoOcioso(s, texto, false, id, destinoDaSessao(s, p.sessionId));
    if (r !== "enfileirado") {
      log.erro(
        area,
        `o recado de retomada não entrou na fila (${r})`,
        "conferir espaço em disco e permissão da pasta de estado do runner; o agente voltou, mas sem o recado: confira com a pessoa o que ele estava fazendo",
      );
      atualizar({ retomadas: antes, retomadaEmCurso: false, recadoId: null, recadoEstado: null });
      limparTurno();
      return;
    }
    log.info(area, `recado de retomada na fila${p.esperandoPessoa ? " (o agente esperava uma decisão da pessoa)" : ""}`);
    tipoDoRecado = p.tipo;
    atualizar({ recadoEstado: "na_fila" });
  };

  /** Um Stop real chegou e o idle ainda não o confirmou: o próximo idle é o fim de um turno de verdade, e só ele zera `seguidas`. O idle do
   *  SessionStart (depois de um reinício) nunca é isto: o cancelamento do Stop na saída do PTY apaga a marca. */
  let fimDeTurnoVisto = false;

  const aoOcioso = (): void => {
    if (fimDeTurnoVisto) {
      fimDeTurnoVisto = false;
      // O turno do recado de conferência só pergunta ao dono se deve continuar: não é trabalho concluído, então não zera a contagem.
      const turnoDaConferencia = tipoDoRecado === "conferencia" && dados.retomadaEmCurso;
      if (dados.seguidas !== 0 && !turnoDaConferencia) atualizar({ seguidas: 0 });
    }
    if (pendente) return tentarInjetar();
    // O recado ainda espera na fila: o turno e a marca dele ficam.
    if (dados.retomadaEmCurso && temRecado(false)) return;
    limparTurno();
  };

  const voltouAFalar = (v: VidaDoAgente): boolean => (s.ultimaSaidaEm ?? 0) > v.em || s.ultimoEventoEm > v.em;

  const rodandoDeNovo = (): void => {
    if (vidaAtual()?.situacao === "reiniciando") publicar(null);
  };

  const aoEstado = (): void => {
    if (desligada) return;
    const st = s.estado.status;
    const razao = s.estado.statusReason ?? "";
    const chave = `${st}|${razao}|${s.estado.sessionId ?? ""}|${s.estado.currentTool ?? ""}`;
    // Antes da deduplicação: um prompt novo com o mesmo status e motivo de antes (o Parar fechou o turno e o agente seguiu em
    // working) também abre turno.
    const sid = s.estado.sessionId ?? null;
    if (sidVisto !== null && sid !== null && sid !== sidVisto) {
      // A conversa viva mudou por dentro (/resume): o recado e o turno eram da outra. A checagem na hora de digitar fica com a fila.
      log.info(area, "a conversa viva mudou: descarto o turno aberto e o recado de retomada da conversa anterior");
      pendente = null;
      const id = dados.recadoId;
      if (id) {
        s.filaQuandoIdle = s.filaQuandoIdle.filter((i) => i.id !== id || i === s.itemEmVoo);
        if (!espelharFila(s)) log.aviso(area, "tirei o recado de retomada da fila, mas não consegui gravar o arquivo da fila; ele pode voltar no próximo boot");
      }
      limparTurno();
    }
    if (sid !== null) sidVisto = sid;
    const promptNovo = s.promptsAceitos > promptsVistos;
    promptsVistos = s.promptsAceitos;
    // Um prompt novo aceito enquanto o recado antigo só existe retido (entrega incerta): o item fica guardado para conferência, mas
    // deixa de valer como "já há recado" para os trabalhos seguintes.
    if (promptNovo && dados.recadoId !== null && !temRecado(false) && temRecado(true)) {
      log.info(area, "um pedido novo foi aceito: o recado de retomada retido deixa de contar para os próximos trabalhos (continua guardado)");
      atualizar({ recadoId: null, recadoEstado: null, retomadaEmCurso: false });
    }
    const mudouStatus = st !== statusVisto;
    statusVisto = st;
    const pergunta = PERGUNTAS.has(s.estado.currentTool ?? "") || perguntas.size > 0;
    if (promptNovo && (st === "working" || st === "waiting_input")) abrirTurno(st === "waiting_input" || pergunta);
    if (chave === chaveVista) return;
    chaveVista = chave;

    switch (st) {
      case "spawning":
        if (mudouStatus && !nossoSubir) aoSpawningDeFora();
        break;
      case "working":
        // Só um prompt novo abre turno (o contador promptsAceitos, acima). Um /compact com a sessão ociosa também põe working
        // (PreCompact e, ao fim, SessionStart) e não é trabalho da pessoa. Um turno que já estava aberto continua, e a pergunta
        // aberta é atualizada nele.
        if (dados.sessionId === s.estado.sessionId) abrirTurno(pergunta);
        rodandoDeNovo();
        break;
      case "waiting_input":
        if (dados.sessionId === s.estado.sessionId) abrirTurno(true);
        rodandoDeNovo();
        break;
      case "idle":
      case "completed":
        if (mudouStatus) aoOcioso();
        rodandoDeNovo();
        break;
      case "resumable":
      case "stopped": {
        if (razao.startsWith("runner:pty-saiu")) {
          const cod = razao.match(/codigo=(-?\d+)/);
          const sig = razao.match(/sinal=(\d+)/);
          const codigo = cod ? Number(cod[1]) : null;
          const sinal = sig ? Number(sig[1]) : null;
          const saida = saidaDoPty();
          if (codigo === 0 && !sinal) {
            // A pessoa digitou /exit: não é queda.
            aoParadaPedida();
          } else if (saida.recusouBypass && !sinal) {
            // "No, exit" no diálogo de bypass: a saída foi escolha da pessoa, e reiniciar reabriria o diálogo.
            log.info(area, "o CLI saiu depois de a pessoa recusar o diálogo de bypass: tratado como parada pedida");
            aoParadaPedida();
          } else {
            aoQueda("caiu", codigo, sinal, saida.stop);
          }
        } else if (razao.startsWith("runner:parado") && razao !== `runner:parado ${MOTIVO_CONGELADO}`) {
          aoParadaPedida();
        }
        break;
      }
      case "errored":
        if (razao === "runner:spawn-falhou") aoQueda("nao_abriu", null, null, false);
        // Login, restrição, diálogo de confiança: a subida chegou a um erro que pede a pessoa, não há mais o que "reiniciar".
        else if (vidaAtual()?.situacao === "reiniciando") publicar(null);
        break;
    }
  };

  // --- congelado -------------------------------------------------------------

  const zerarSonda = (): void => {
    sonda = null;
    semByte = 0;
    serie = null;
  };

  /** Hook ou rollout de ferramenta e subagente chegam sem passar pelo terminal, mas provam que o agente anda. */
  const houveProgresso = (): boolean => !!serie && ((s.ultimaSaidaEm ?? 0) > serie.saida || s.ultimoEventoEm > serie.evento);

  const elegivelParaSonda = (): boolean => {
    const p = s.proc;
    if (!p || nossoSubir || congelando) return false;
    if (s.estado.status !== "working") return false;
    if (s.compactando !== null && s.compactando === p) return false;
    if (s.ptyPausadoPeloEmulador) return false;
    // Sem sinal confiável de pergunta aberta (Codex) nem de /compact digitado e ainda sem recibo: não encerra sozinho.
    if (PERGUNTAS.has(s.estado.currentTool ?? "") || perguntas.size > 0 || s.barraPendente !== null) return false;
    if (s.loginExpiradoEmMs !== null || s.estado.statusReason === "runner:login-expirado") return false;
    if (vidaAtual()?.situacao === "desistiu") return false;
    return true;
  };

  const enviarSonda = (): boolean => {
    const p = s.proc;
    if (!p) return false;
    const { cols, rows } = p;
    try {
      p.resize(cols + 1, rows);
    } catch (err) {
      log.aviso(area, `a sonda não conseguiu redimensionar o terminal de ${s.slug}: ${err instanceof Error ? err.message : err}`);
      return false;
    }
    totalDeSondas += 1;
    // Volta ao tamanho original sempre, mesmo que a sonda seguinte nunca venha.
    const volta = setTimeout(() => {
      try {
        if (s.proc === p) p.resize(cols, rows);
      } catch (err) {
        log.aviso(area, `não consegui devolver o terminal de ${s.slug} ao tamanho ${cols}x${rows}: ${err instanceof Error ? err.message : err}`);
      }
    }, restauraMs);
    volta.unref();
    return true;
  };

  const tratarCongelado = async (): Promise<void> => {
    congelando = true;
    try {
      log.erro(
        area,
        `a sessão de ${s.slug} está congelada: ${sondasMax} sondas de redimensionamento seguidas sem nenhum byte de resposta`,
        "o runner encerra e retoma a mesma conversa; se acontecer de novo, ver os logs do CLI e a memória da máquina",
      );
      if (autoRecoveryDesligado(s.config.cwd, area)) return desistir("congelado", null, null, 0, "DGCLAW_AUTO_RECOVERY=off", "desligado");
      const feitos = reiniciosNaJanela();
      if (feitos >= MAXIMO_DE_REINICIOS) return desistir("congelado", null, null, feitos, "o limite de reinícios na janela foi atingido", "limite");
      if (seguidasNoTeto()) return desistir("congelado", null, null, dados.seguidas, PORQUE_SEM_PROGRESSO, "sem_progresso");
      // Só agora, com o reinício autorizado: se o runner desiste e o PTY volta a andar, não há recado.
      if (houveProgresso()) {
        log.info(area, "o agente deu sinal de vida antes do encerramento: não é congelado");
        zerarSonda();
        return;
      }
      zerarSonda();
      decidirPendente(stopRealPendente(s));
      // O PTY congelado continua vivo se o contador não gravou: nada é encerrado sem a conta confirmada.
      if (!atualizar({ reinicios: [...dados.reinicios, agora()], seguidas: dados.seguidas + 1 })) return desistir("congelado", null, null, feitos, "não consegui gravar o contador de reinícios", "sem_gravar");
      publicar(nova("congelado", "congelado", null, null, feitos + 1, null));
      const geracao = s.geracao;
      const morreu = await s.pararEEsperar(MOTIVO_CONGELADO, prazoParadaMs);
      if (s.geracao !== geracao + 1) {
        log.info(area, "o reinício do congelado foi cancelado: alguém parou ou reiniciou a sessão no meio");
        if (vidaAtual()?.situacao === "congelado") publicar(null);
        return;
      }
      if (!morreu) log.erro(area, `o processo congelado de ${s.slug} não morreu nem com SIGKILL`, "conferir com ps e encerrar à mão; o reinício automático vai recusar enquanto ele existir");
      await subirPorNos("congelado", null, null, feitos + 1);
    } finally {
      congelando = false;
    }
  };

  const tick = (): void => {
    if (desligada) return;
    const t = agora();
    tentarGravar(true);
    if (pendente && s.proc && s.estado.status === "idle") tentarInjetar();

    // Reinício agendado que alguém cancelou por baixo dos panos (parar() sem PTY não emite evento).
    // Não dá para distinguir de um Reiniciar (parar e subir): só cancela o timer, e o recado pendente fica.
    if (agendado && s.geracao !== agendado.geracao) {
      cancelarTimer();
      if (vidaAtual()?.situacao === "esperando") publicar(null);
    }
    // "desistiu" por congelado com o PTY de pé: se o CLI voltou a falar, ele acordou e o turno segue vivo.
    const v = vidaAtual();
    if (v && v.situacao === "desistiu" && v.causa === "congelado" && s.proc && voltouAFalar(v)) {
      log.info(area, `o ${s.motor.binario} de ${s.slug} voltou a responder depois de eu ter desistido do congelamento: a sessão segue, sem reinício e sem recado`);
      pendente = null;
      zerarSonda();
      publicar(null);
    }
    // "reiniciando" sem ninguém subindo e sem PTY: a subida foi cancelada.
    if (vidaAtual()?.situacao === "reiniciando" && !nossoSubir && !s.proc && s.estado.status !== "spawning") publicar(null);

    const atraso = ultimoTick === null ? 0 : t - ultimoTick - intervaloMs;
    ultimoTick = t;
    if (atraso > atrasoMaxMs) {
      // O laço do runner parou (máquina suspensa, CPU saturada): o silêncio medido não vale.
      log.aviso(area, `o laço da vida atrasou ${Math.round(atraso / 1000)}s além do intervalo; zerei a contagem de silêncio`);
      zerarSonda();
      silencioBase = t;
      return;
    }
    if (!elegivelParaSonda()) {
      zerarSonda();
      return;
    }

    if (sonda && sonda.proc !== s.proc) zerarSonda();
    if (sonda) {
      if ((s.ultimaSaidaEm ?? 0) > sonda.saidaAntes || s.ultimoEventoEm > sonda.eventoAntes) {
        zerarSonda();
        return;
      }
      if (t - sonda.em < espacoMs) return;
      semByte += 1;
      sonda = null;
      if (semByte >= sondasMax) {
        void tratarCongelado();
        return;
      }
    } else {
      const ultimoByte = Math.max(s.ultimaSaidaEm ?? 0, s.ultimoEventoEm, s.spawnEm, silencioBase);
      if (semByte === 0 && t - ultimoByte < silencioMs) return;
    }
    if (enviarSonda()) {
      sonda = { em: t, saidaAntes: s.ultimaSaidaEm ?? 0, eventoAntes: s.ultimoEventoEm, proc: s.proc };
      serie ??= { saida: sonda.saidaAntes, evento: sonda.eventoAntes };
    }
  };

  // --- boot ------------------------------------------------------------------

  // O recado de retomada que voltou do disco. O que ainda estava na fila (sem nenhuma escrita) sai e a vida decide de novo do zero:
  // pode ser de uma decisão antiga (config mudou para off, conversa outra). O que voltou em `retidos` teve entrega incerta (o CLI
  // pode ter recebido o Enter): fica retido, não se remove nem se cria outro, para o agente não receber duas ordens.
  const recadosDoDisco = (): { naFila: boolean; retido: boolean } => {
    const id = dados.recadoId;
    const textos = new Set([recadoDeRetomada(true), recadoDeRetomada(false), recadoDeConferencia()]);
    const ehRecado = (i: { id?: string; texto: string }): boolean => (id !== null && i.id === id) || textos.has(i.texto);
    const naFila = s.filaQuandoIdle.some(ehRecado);
    if (naFila) {
      s.filaQuandoIdle = s.filaQuandoIdle.filter((i) => !ehRecado(i));
      if (!espelharFila(s)) log.aviso(area, "tirei o recado de retomada da fila recuperada, mas não consegui gravar o arquivo da fila; ele pode voltar no próximo boot");
    }
    return { naFila, retido: s.retidos.some(ehRecado) };
  };
  const doDisco = recadosDoDisco();

  // Morte abrupta do runner (SIGKILL, OOM, queda de energia) deixa o turno aberto no arquivo. Aqui ninguém sabe o que o agente já
  // fez (o rollout do Codex nem é lido antes de a sessão subir), então o recado do boot é de CONFERÊNCIA: o agente não continua
  // nada, só pergunta ao dono. A queda do PTY com o runner vivo, em aoQueda, é que manda retomar.
  // Cada partida que encontra um turno aberto (morte abrupta) conta como uma tentativa seguida sem turno concluído, gravada ANTES de a
  // conversa subir. Sem isto um runner que morre a cada partida subiria a conversa de novo para sempre. Um Stop real por confirmar
  // (`stopEm`) é um turno que já tinha acabado: não conta. Com o teto atingido, ou sem conseguir gravar a conta, a conversa não sobe sozinha.
  let bootBloqueado: { feitos: number; porque: string; motivo: "sem_progresso" | "sem_gravar" } | null = null;
  // Com DGCLAW_AUTO_RECOVERY=off a partida é a de sempre: não soma, não bloqueia e a conversa sobe.
  if (dados.sessionId && dados.stopEm === null && !autoRecoveryDesligado(s.config.cwd, area)) {
    if (seguidasNoTeto()) {
      bootBloqueado = { feitos: dados.seguidas, porque: `o runner anterior morreu com um trabalho em aberto e já foram ${PORQUE_SEM_PROGRESSO}`, motivo: "sem_progresso" };
    } else if (!atualizar({ seguidas: dados.seguidas + 1 })) {
      bootBloqueado = { feitos: dados.seguidas - 1, porque: "o runner anterior morreu com um trabalho em aberto e não consegui gravar a contagem de tentativas", motivo: "sem_gravar" };
    }
  }
  if (bootBloqueado) {
    // O turno aberto fica como está no arquivo: o próximo boot chega à mesma decisão, e a primeira mensagem da pessoa ou o Reiniciar sobe a conversa.
  } else if (dados.sessionId) {
    if (dados.stopEm !== null) {
      // O Stop real já tinha chegado e só faltava a confirmação do idle quando o runner morreu: o turno tinha acabado.
      log.info(area, "o runner anterior caiu logo depois do fim do turno (Stop por confirmar): não há trabalho a retomar");
      limparTurno();
    } else if (doDisco.retido) {
      log.aviso(area, "o recado de retomada do runner anterior voltou retido (entrega incerta): fica retido para conferência e não deixo outro");
      limparTurno();
    } else if (dados.retomadaEmCurso && !doDisco.naFila) {
      // A retomada já tinha sido entregue (ou se perdeu entre a reserva e a fila): sobe a mesma conversa, sem outro recado.
      log.aviso(area, "o runner caiu no meio de uma retomada: sobe a mesma conversa, mas não deixa outro recado");
      limparTurno();
    } else if (dados.sessionId === s.estado.sessionId) {
      // Inclui o recado que não chegou a ser digitado: foi tirado da fila acima e a vida decide de novo (off e limites valem de novo).
      atualizar({ retomadaEmCurso: false, recadoId: null, recadoEstado: null });
      pendente = { sessionId: dados.sessionId, esperandoPessoa: dados.esperandoPessoa, tipo: "conferencia" };
      log.info(area, "o runner anterior caiu com um trabalho em aberto: vou deixar um recado de conferência (sem mandar continuar) quando a sessão ficar ociosa");
    } else {
      limparTurno();
    }
  }
  podar();

  // O botão Parar (interromper, em sessao.ts) não emite evento nem muda o status por si: o Esc só vira Stop depois, e com o PTY
  // congelado nunca vira. Por isso o método da instância é envolvido (o contrato dele não muda): Parar aceito fecha o turno e
  // tira o recado ainda não digitado. O próximo prompt (UserPromptSubmit) abre outro turno.
  const interromperOriginal = s.interromper;
  s.interromper = function (this: Sessao, ...args: Parameters<Sessao["interromper"]>) {
    const r = interromperOriginal.apply(this, args);
    if (r.ok && r.cancelou && !desligada) {
      // Parar sem terminal que cancelou uma subida em preparo ou a pausa do vigia: o mesmo que a parada sem terminal abaixo.
      aoParadaPedida();
    } else if (r.ok && !desligada) {
      pendente = null;
      descartarRecadoNaoDigitado();
      limparTurno();
      avisarSeNaoDurou("o Parar");
    } else if (!r.ok && r.code === "NO_PTY" && !desligada) {
      // Parar sem terminal vivo (a espera do reinício automático): a retomada pendente e o temporizador do reinício são cancelados e
      // o cancelamento é gravado antes de a rota confirmar a parada.
      aoParadaPedida();
    }
    return r;
  };

  // Esc ou Ctrl+C digitado pelo dono no terminal do painel (terminal_input) ou pela API de input passa por `escrever`, não por
  // `interromper`. Com o agente trabalhando e sem pergunta, permissão, menu ou compactação, é um pedido de parar: fecha o turno na
  // hora, como o Parar (com o PTY congelado o Stop nunca viria). Só o texto EXATO conta: a digitação interna (texto, "\r", "1") e a
  // limpeza da caixa nunca escrevem um Esc ou Ctrl+C sozinhos. O Esc que `interromper` escreve passa por aqui e fecha o turno de novo, sem efeito extra.
  const escreverOriginal = s.escrever;
  s.escrever = function (this: Sessao, texto: string): void {
    const ehTeclaDeParar = texto === "\x1b" || texto === "\x03";
    const aplicavel =
      ehTeclaDeParar && !desligada && this.proc !== null && this.estado.status === "working" &&
      perguntas.size === 0 && !PERGUNTAS.has(this.estado.currentTool ?? "") && !this.respondendoPergunta &&
      this.barraPendente === null && !(this.compactando !== null && this.compactando === this.proc) &&
      // Um segundo Esc em menos de 3 s já pode estar dentro do menu de voltar: não é "parar".
      (texto !== "\x1b" || this.travaDoEsc() === null);
    escreverOriginal.call(this, texto);
    if (!aplicavel) return;
    pendente = null;
    descartarRecadoNaoDigitado();
    limparTurno();
    avisarSeNaoDurou("o Esc ou Ctrl+C do terminal");
  };

  // Parada explícita SEM PTY (a API de remover, o Admin que caiu e foi parado durante a espera do reinício): não emite evento
  // algum, então nada limparia o turno e o recado, e a mesma conversa reaberta depois receberia a ordem de continuar. Com PTY o
  // evento de estado (`runner:parado ...`) já faz isso. Ficam de fora o congelado (parada nossa), o Reiniciar da API (a pessoa
  // quer a sessão de volta, com o recado) e o `revive`. Uma troca de provedor e as outras paradas pedidas perdem o recado: aceito.
  const pararOriginal = s.parar;
  s.parar = function (this: Sessao, motivo: string, statusReason?: string): void {
    const tinhaPty = this.proc !== null;
    pararOriginal.call(this, motivo, statusReason);
    // Lista fechada dos motivos que são nossos ou internos. Qualquer outro é parada pedida, mesmo com um subir() nosso em preparo.
    if (tinhaPty || desligada || MOTIVOS_INTERNOS.has(motivo)) return;
    aoParadaPedida();
  };

  // O fim de turno (Stop) que ainda espera a confirmação do idle: persistido, para a morte do próprio runner nessa janela.
  const aoFimDeTurno = (ativo: boolean): void => {
    if (desligada) return;
    fimDeTurnoVisto = ativo;
    if (ativo) {
      if (dados.sessionId) atualizar({ stopEm: agora() });
    } else if (s.proc) {
      // Sem PTY o cancelamento é o da própria saída: aoQueda decide pelo que aoSair capturou.
      atualizar({ stopEm: null });
    }
  };
  s.on("fimDeTurno", aoFimDeTurno);
  // Perguntas por call_id: uma segunda ferramenta no mesmo turno troca `currentTool`, mas a pergunta continua aberta.
  const aoPerguntaAberta = (id: string): void => {
    if (desligada) return;
    perguntas.add(id);
    if (dados.sessionId === s.estado.sessionId) atualizar({ esperandoPessoa: true });
  };
  const aoPerguntaRespondida = (id: string): void => {
    if (desligada || !perguntas.delete(id)) return;
    if (perguntas.size === 0 && s.estado.status !== "waiting_input" && dados.sessionId === s.estado.sessionId) atualizar({ esperandoPessoa: false });
  };
  s.on("perguntaAberta", aoPerguntaAberta);
  s.on("perguntaRespondida", aoPerguntaRespondida);

  s.estado.vida = null;
  s.on("estado", aoEstado);
  aoEstado();
  if (bootBloqueado) desistir("caiu", null, null, bootBloqueado.feitos, bootBloqueado.porque, bootBloqueado.motivo);
  const laco = setInterval(tick, intervaloMs);
  laco.unref();

  return {
    tick,
    desligar(): void {
      desligada = true;
      clearInterval(laco);
      cancelarTimer();
      s.off("estado", aoEstado);
      s.off("fimDeTurno", aoFimDeTurno);
      s.off("perguntaAberta", aoPerguntaAberta);
      s.off("perguntaRespondida", aoPerguntaRespondida);
    },
    aoDesligarOServico(): void {
      desligada = true;
      clearInterval(laco);
      cancelarTimer();
      s.off("estado", aoEstado);
      s.off("fimDeTurno", aoFimDeTurno);
      s.off("perguntaAberta", aoPerguntaAberta);
      s.off("perguntaRespondida", aoPerguntaRespondida);
      idParaTirar = dados.recadoId;
      atualizar({ sessionId: null, em: null, esperandoPessoa: false, retomadaEmCurso: false, recadoId: null, recadoEstado: null, stopEm: null });
    },
    depoisDePararTudo(): void {
      const id = idParaTirar;
      idParaTirar = null;
      if (!id) return;
      const antes = s.filaQuandoIdle.length + s.retidos.length;
      s.filaQuandoIdle = s.filaQuandoIdle.filter((i) => i.id !== id);
      s.retidos = s.retidos.filter((i) => i.id !== id);
      if (s.filaQuandoIdle.length + s.retidos.length !== antes && !espelharFila(s)) {
        log.aviso(area, "tirei o recado de retomada da fila, mas não consegui gravar o arquivo da fila; ele pode voltar no próximo boot");
      }
    },
    get sondas(): number {
      return totalDeSondas;
    },
    podeSubirNoBoot: bootBloqueado === null,
  };
}
