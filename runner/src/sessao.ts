// A sessão viva do agente: o PTY, o estado e a máquina de status.
//
// Este arquivo é a parte do `agent-manager.ts` do Bunker que um agente ENTREGUE
// realmente usa, reescrita para viver sozinha. O que ficou de fora, e por quê:
// worktree, geometria por aparelho, handoff, mestre, board e o cofre. Um agente de
// cliente não faz nada disso, e cada um deles arrastaria uma dependência do Bunker
// para dentro de uma máquina onde Bunker não existe.
//
// O CLI que roda dentro do PTY é escolhido por sessão (Claude Code ou Codex): o que
// muda de um para o outro fica em `provedores/` (um Motor por CLI). Aqui fica o que
// é igual nos dois.
//
// A classe guarda o estado e a API pública. As operações ficam em `sessao/`, uma área por
// arquivo: ciclo (subir, parar, spawn), configuracao (ambiente, settings, identidade),
// digitacao (Enter com recibo), fila (texto para quando ficar ocioso), eventos (hooks e
// status), terminal (buffer e máscara de segredo) e vigias (Stop perdido, rollout do Codex).
//
// O que foi mantido igual, porque é contrato e não estilo:
//   - `--session-id <uuid>` no spawn novo e `--resume <uuid>` na retomada (Claude);
//   - o `--settings` por spawn com os hooks de status e as regras de permissão (Claude);
//   - a fila de colagem antes do Enter (o bug histórico do "digita mas não envia");
//   - os nomes de status (`spawning`, `idle`, `working`, `waiting_input`,
//     `stopped`, `resumable`, `errored`), que o painel da pessoa já lê.
import { randomUUID } from "node:crypto";
import path from "node:path";
import pty from "node-pty";
import type { Terminal as TerminalXterm } from "@xterm/headless";
import { EventEmitter } from "node:events";
import { type ConfigDoRunner, PASTA_DE_ESTADO, STATE_FILE, gravarEstado, lerEstado } from "./config-runner.js";
import { type ItemDaFila, caminhoDaFila, carregarFila } from "./fila-ocioso.js";
import { log } from "./logger.js";
import { MascaraDeFluxo, segredosConhecidos } from "./mascara.js";
import { type ResultadoDoAmbiente, nomesDoCofre } from "./provedores/ambiente.js";
import type { Catalogo } from "./provedores/catalogo.js";
import { codexHomeDe } from "./provedores/codex.js";
import { type CamposDeEscolha, type Escolha, type EscolhaEfetiva, type SaidaDaEscolha, gravarProvedorJson, resolverEscolha } from "./provedores/escolha.js";
import type { CtxMotor, Motor, Recusa } from "./provedores/motor.js";
import { motorDe } from "./provedores/motores.js";
import { parar, pararEEsperar, recusarPorRestricaoComContencao, reviver, subir, suspender, trocarPorSessaoLimpa } from "./sessao/ciclo.js";
import { conferirContaComRestricoes } from "./restricoes-conta.js";
import { ctxLeve, montarAmbienteBase } from "./sessao/configuracao.js";
import {
  BOOT_TIMER_MS, FILA_TRAVADA_APOS_MS, PRAZO_DO_ECO_MS, PRAZO_TELA_ANTES_DO_ENTER_MS, VIGIA_FILA_TRAVADA_MS, PAUSA_TECLA_PERGUNTA_MS, PRAZO_SEM_HOOKS_MS, QUIETO_PARA_OLHAR_TRANSCRIPT_MS, RECIBO_VIGIA_PASSOS_MS, TETO_BOOT_SEM_SINAL_MS, VIGIA_LOGIN_EXPIRADO_MS,
} from "./sessao/constantes.js";
import { digitarEEnviar, vencerTelaDeConfianca } from "./sessao/digitacao.js";
import { MedidorDeUso } from "./uso.js";
import {
  type PayloadDeHook, type PedidoDePermissao, type ResponderHook, camposDaEspera, encerrarPedidos, publicarPermissao, receberHook, retirarPedidos,
} from "./sessao/eventos.js";
import { type ResultadoDoEnfileirar, type SemRecibo, enfileirarQuandoOcioso, itensNaoEntregues, recuperarDoDisco, retirarMarcaDeNaoEnviado, suspenderPorRascunho, talvezSoltarFila } from "./sessao/fila.js";
import { encerrarIncidenteDeLogin, entregarRecadoDeLogin, marcarLoginExpirado, retomarAposLoginExpirado } from "./sessao/login.js";
import { type ContextoDaTela, ESC, ehEnterDoDono, ehEntradaSemEfeitoNoTexto } from "./sessao/telas.js";

import { guardarEEmitir } from "./sessao/terminal.js";
import { cancelarReleituraDaResposta, medirConversa, type CategoriaDoUltimoErro } from "./sessao/resposta.js";
import type { FilaTravada } from "./sessao/fila-travada.js";
import type { AgentState } from "./tipos.js";

/** Intervalo mínimo entre dois Esc no mesmo PTY (dois em menos de ~1 s abrem o menu de voltar). */
const TRAVA_ESC_MS = 3000;

export { QUIETO_PARA_OLHAR_TRANSCRIPT_MS } from "./sessao/constantes.js";
export { ehDialogoDeBypass, nonceConfere, telaDeConfiancaDoCodex } from "./sessao/telas.js";

/** O que uma Sessao precisa saber sobre quem ela é. Para a principal, o `config`
 *  é o do descritor; para a paralela, o derivado (ver configDaSessao). */
export interface IdentidadeDaSessao {
  id: string;
  slug: string;
  config: ConfigDoRunner;
}

export interface OpcoesDaSessao {
  /** O id do agente a que esta sessão paralela pertence (o card do Admin tem "admin"). */
  agentePaiId?: string;
  /** Onde esta sessão guarda sessionId e status. Padrão: STATE_FILE (a principal). */
  arquivoDeEstado?: string;
  /** A pasta onde o runner GRAVA (runner-hooks/, provedor.json da principal). Padrão: PASTA_DE_ESTADO. */
  pastaDeEstado?: string;
  papel?: "principal" | "paralela";
  tipo?: string;
  chat?: string;
  titulo?: string;
  criadoEm?: number;
  pedidoSha256?: string;
  abertoPor?: string;
  /** Quanto o terminal fica mudo antes de olharmos o transcript (rede do Stop perdido, Claude). Testes usam valor curto. */
  quietoParaOlharTranscriptMs?: number;
  /** De quanto em quanto tempo se olha a credencial com o login expirado. Testes usam valor curto. */
  vigiaLoginExpiradoMs?: number;
  /** De quanto em quanto tempo a fila tenta de novo depois de uma tela que bloqueia a caixa. Testes usam valor curto. */
  reintentoTelaBloqueadaMs?: number;
  /** De quanto em quanto tempo se olha se a fila travou (padrão 10 s) e há quanto tempo bloqueada ela é dada como travada
   *  (padrão 45 s). Testes usam valores curtos. */
  vigiaFilaTravadaMs?: number;
  filaTravadaAposMs?: number;
  /** Quanto se espera a tela parar de mudar antes do primeiro Enter (padrão 5 s). Testes usam valor curto. */
  prazoTelaAntesDoEnterMs?: number;
  /** Quanto se espera o terminal reagir ao texto digitado antes de dá-lo como parado (padrão 60 s). Testes usam valor curto. */
  prazoDoEcoMs?: number;
  /** Pausa entre as teclas da resposta de uma pergunta de escolha (ver responderPergunta). Testes usam valor curto. */
  pausaTeclaPerguntaMs?: number;
  /** Quando o boot-timer olha se o SessionStart chegou (padrão 8 s). Testes usam valor curto. */
  bootTimerMs?: number;
  /** Teto da espera pelo SessionStart ou pela tela pronta antes de soltar a fila sem sinal (padrão 30 s). Testes usam valor curto. */
  tetoBootSemSinalMs?: number;
  /** Quanto tempo depois do spawn, sem nenhum hook, o Claude passa a ser tratado como "agente sem hooks" (padrão 60 s). Testes usam valor curto. */
  prazoSemHooksMs?: number;
  /** Intervalos da vigia que insiste no Enter quando as tentativas normais não geraram recibo. Testes usam valores curtos. */
  reciboVigiaPassosMs?: number[];
  /** Comandos extras do evento UserPromptSubmit, depois do hook do runner. */
  promptHooks?: string[];
  ociosoMinutos?: number;
  /** Arquivos de identidade (relativos ao cwd) concatenados a cada spawn. */
  identidade?: string[];
  /** provider/model/auth da sessão paralela no descritor (nível 2 da escolha de provedor). */
  escolhaDescrita?: CamposDeEscolha;
  /** Ids de sessão do Codex que OUTRAS sessões deste runner já reivindicaram. */
  idsEmUso?: () => ReadonlySet<string>;
}

const JA_MEXIDA =
  "A pergunta já recebeu teclas pelo terminal desde que abriu; a resposta pelo chat poderia cair na etapa errada. Termine pelo terminal, na aba Sessões.";

export class Sessao extends EventEmitter {
  proc: pty.IPty | null = null;
  buffer: string[] = [];
  bufferBytes = 0;
  /** O emulador de terminal (headless) do spawn atual, alimentado com a mesma saída que vai para o buffer. Só ele sabe
   *  o que está NA TELA agora: o buffer é o fluxo bruto, e um redesenho parcial com movimento de cursor não se lê nele. */
  emulador: TerminalXterm | null = null;
  /** Não nulo quando a escrita no emulador lançou e ele foi recriado vazio: a tela dele não é prova de nada até um redesenho
   *  completo (só uma limpeza de tela integral, ESC[2J ou ESC c, restabelece). `telaAtual()` devolve vazio nesse período, e vazio nunca é "caixa vazia". */
  emuladorNaoConfiavel: { desde: number; bytesNovos: number } | null = null;
  /** Bytes escritos no emulador que ele ainda não confirmou (controle de fluxo do PTY). */
  emuladorPendente = 0;
  ptyPausadoPeloEmulador = false;
  seq = 0;
  /** Sobe a cada escrita no emulador. É por ele que se sabe se a tela mudou; `seq` é só o número do evento para os clientes,
   *  que a máscara pode atrasar ou segurar. */
  seqDaTela = 0;
  nonce: string | null = null;
  /** Só do hook PermissionRequest, que o lê de um arquivo 0600: o `nonce` dos outros aparece nos argumentos deles. */
  nonceDaPermissao: string | null = null;
  hooksVivos = false;
  /** Quantos prompts o CLI já ACEITOU (hook UserPromptSubmit no Claude; `task_started` ou o
   *  nascimento do rollout no Codex). É o recibo do Enter; ver enviarComRecibo(). */
  promptsAceitos = 0;
  /** Prompts aceitos DESDE que a sessão tem o sessionId atual: zera quando o sessionId troca (conversa nova).
   *  É o que o estado expõe como `turnosAceitosSessao`; `promptsAceitos` segue monotônico por causa dos recibos. */
  turnosDaSessao = 0;
  /** Codex: os turnos que o rollout mostrou (`n` é o `promptsAceitos` logo depois do `task_started` dele) e os textos do
   *  usuário gravados nesse turno. O recibo de um pedido só vale se o texto do turno for o do pedido (ver reciboDoTexto):
   *  dois cards do Codex no mesmo diretório podem ter o rollout trocado, e o `task_started` do vizinho não prova nada.
   *  Guarda só os últimos 50. */
  turnosDoCodex: { n: number; textos: string[] }[] = [];
  /** Codex: textos do usuário vistos antes do primeiro `task_started` (ou antes de o turno novo abrir). */
  textosSoltosDoCodex: string[] = [];
  /** Quantas vezes o CLI começou a compactar (hook PreCompact). É o recibo do Enter de um comando de
   *  barra como `/compact`, que não dispara UserPromptSubmit; ver esperarRecibo(). */
  compactsIniciados = 0;
  /** Codex: já contei um Compactado e ainda não houve turno novo (task_started) nem texto do usuário desde então. O rollout grava
   *  `compacted` e `context_compacted` para a MESMA compactação; o segundo, sem turno no meio, não conta de novo. */
  compactadoSemTurno = false;
  stopPendente: NodeJS.Timeout | null = null;
  /** Até quando um Stop deve ser ignorado porque a trava de resposta devolveu o turno (evento StopBloqueado). */
  stopBloqueadoAte = 0;
  /** A máscara de segredo do spawn atual e o relógio que a descarrega no silêncio. */
  mascaraAtual: MascaraDeFluxo | null = null;
  descargaDaMascara: NodeJS.Timeout | null = null;
  quietoDeBoot: NodeJS.Timeout | null = null;
  vigiaDoStopPerdido: NodeJS.Timeout | null = null;
  readonly quietoParaOlharTranscriptMs: number;
  readonly vigiaLoginExpiradoMs: number;
  readonly pausaTeclaPerguntaMs: number;
  /** true enquanto responderPergunta digita: ninguém mais escreve tecla crua nem permissão nesse intervalo. */
  respondendoPergunta = false;
  /** Relógio da trava do Esc (trocável nos testes). */
  agora: () => number = () => Date.now();
  /** Quando o último Esc foi escrito no PTY (por /interromper ou pela permissão negada); 0 = nunca. */
  ultimoEscEm = 0;
  /** O PTY que está compactando (liga no PreCompact, desliga no SessionStart source=compact, em idle ou na troca de processo). */
  compactando: unknown = null;
  /** Quando o último PreCompact chegou (ms); o transcript só vale como recusa do /compact se for mais novo que isto. */
  compactComecouEm = 0;
  /** O Esc pendente do turno (o PRIMEIRO, de qualquer origem; os seguintes não sobrescrevem): só com ele o transcript prova uma interrupção. Cai quando o turno termina ou outro começa. */
  ultimoEscReal: { em: number; proc?: unknown } | null = null;
  /**
   * A pergunta (processo + tool_use_id) cuja resposta já começou a ser digitada. Fica depois da trava cair:
   * a segunda aba que responde a mesma pergunta chega depois da última tecla e antes do PostToolUse, quando
   * as conferências de estado ainda passam. Vale também para envio interrompido: o terminal ficou em estado
   * desconhecido e repetir as teclas pioraria.
   */
  perguntaTentada: { proc: unknown; toolUseId: string } | null = null;
  /**
   * Quantas escritas no PTY NÃO vieram do responderPergunta (terminal, /input, turno, permissão, telas de sistema).
   * Entradas e comparação com `entradasNaAbertura` provam que ninguém mexeu na pergunta pelo outro caminho.
   */
  entradasManuais = 0;
  /** O valor de `entradasManuais` quando a pergunta de escolha atual abriu (PreToolUse da AskUserQuestion). */
  entradasNaAbertura = 0;
  /** Quantas respostas de pergunta já começaram; deixa o WebSocket avisar uma vez por resposta, não por tecla. */
  respostasDePergunta = 0;
  /** Usos de ferramenta recentes por agente (chave: subagentId, ou "" para a principal), para achar o id do
   *  PermissionRequest, que não o traz. */
  usosRecentes = new Map<string, { id: string; ferramenta: string; hash: string | null; usado?: boolean }[]>();
  /** Pedidos de permissão com o hook esperando a decisão, do mais antigo para o mais novo. */
  pedidosDePermissao: PedidoDePermissao[] = [];
  /** Desde quando há um diálogo que só o terminal responde (Notification sem pedido dele); null fora disso. */
  esperaNoTerminalEm: number | null = null;
  /** Essa espera inclui um diálogo de subagente: evento da principal não diz nada sobre ele, só a caixa na tela a encerra. */
  esperaDeSubagente = false;
  /** Durante uma espera de permissão: a principal já terminou o turno (o pedido é de um subagente). Diz se a espera acaba em idle. */
  principalOciosa = false;
  /** Subagentes (Agent tool) vivos, com o instante (ms) do último sinal: o SubagentStart e cada PreToolUse/PostToolUse
   *  com `agent_id` o gravam, e o SubagentStop o apaga. Enquanto houver um com sinal recente, a sessão ociosa não é
   *  suspensa (suspender mataria o subagente). */
  subagentesAtivos = new Map<string, number>();
  /** true quando um subagente deste terminal saiu do rastreio sem o SubagentStop: o mapa vazio já não prova que todos terminaram. */
  subagentePerdido = false;
  /** Quantas chamadas de digitarEEnviar ainda não terminaram (da fila ou diretas). */
  enviosEmCurso = 0;
  /** Quando o login expirou (ms). Presente só enquanto o estado for runner:login-expirado. */
  loginExpiradoEmMs: number | null = null;
  vigiaDoLoginExpirado: NodeJS.Timeout | null = null;
  /** O incidente que acabou de ser resolvido e ainda não foi contado ao agente (ver entregarRecadoDeLogin). */
  recadoDeLogin: { expirouEm: number; voltouEm: number } | null = null;
  /** Nova tentativa de entregar o recado de login quando a fila não conseguiu gravá-lo (timer único). */
  reentregaDoRecado: NodeJS.Timeout | null = null;
  /** Quando o turno atual começou (UserPromptSubmit/PreToolUse vindo de fora de working): a linha
   *  turn_duration só vale como "acabou" se for posterior a isto. */
  turnoComecouEm = 0;
  /** O mesmo começo, sem recomeçar na volta de uma pergunta ou permissão: a resposta dada antes dela é deste turno. */
  turnoDesdeEm = 0;
  ultimaSaidaEm: number | null = null;
  /** Horário do registro da última resposta desta conversa (ms). É a única prova de que o agente responde. */
  ultimaRespostaEm: number | null = null;
  /** O último turno desta conversa acabou em erro; uma resposta normal apaga. */
  ultimoErro: { categoria: CategoriaDoUltimoErro; em: number } | null = null;
  /** O `promptsAceitos` do turno dessa resposta: diz se ela veio de um turno começado depois de uma tentativa de entrega. */
  turnoRespondido = 0;
  /** Claude: o fim de turno agendado ou provado é de um turno que terminou normal (ver sessao/resposta.ts). */
  respostaPendente = false;
  /** Claude: quando o fim desse turno foi visto. */
  fimDoTurnoEm = 0;
  /** Codex: o `turn_id` do turno aberto no rollout (null sem turno aberto ou se o começo veio sem ele). */
  turnoDoRollout: string | null = null;
  /** O último turno do rollout que terminou sendo o aberto. */
  turnoEncerradoDoRollout: string | null = null;
  /** A nova leitura agendada quando o transcript não deixou conferir o fim do turno. */
  releituraDaResposta: NodeJS.Timeout | null = null;
  /** Bytes do transcript (Claude) ou do rollout (Codex) da conversa atual; null enquanto não há arquivo. */
  tamanhoDaConversa: number | null = null;
  /** O arquivo da conversa já localizado, para medir sem varrer pastas: o do Claude vale para o id dele, o do Codex é o do vigia. */
  arquivoDaConversa: { id: string; caminho: string } | null = null;
  rolloutAtual: string | null = null;
  /** O fim do que o CLI desenhou neste spawn, para reconhecer o diálogo do modo Bypass mesmo chegando em pedaços. */
  caudaDaTela = "";
  encerrando = false;
  /** Fila FIFO de textos para digitar quando o agente ficar ocioso. Era uma vaga
   *  só (o segundo texto apagava o primeiro, e a mensagem do cliente sumia). Cada
   *  mudança é espelhada em disco (ver fila-ocioso.ts), para um reinício do runner
   *  não perder um texto que já foi aceito com 202. */
  filaQuandoIdle: ItemDaFila[] = [];
  readonly arquivoDaFila: string;
  /** O item que está sendo digitado agora. Continua no disco até a digitação terminar:
   *  se o runner cair no meio, no próximo boot ele aparece marcado como digitado e fica retido (incerto):
   *  nunca é digitado de novo sozinho, mas também nunca se perde. */
  itemEmVoo: ItemDaFila | null = null;
  /** Textos já digitados que o CLI ainda não confirmou (sem recibo). Vão junto no arquivo da fila, marcados
   *  como digitados, e ficam retidos (incertos, nunca digitados de novo) se o terminal sair antes do recibo (ver sessao/fila.ts). */
  semRecibo: SemRecibo[] = [];
  /** O comando de barra (/compact, /clear) digitado que ainda espera o recibo próprio (PreCompact para o /compact).
   *  Não entra em `semRecibo` (não tem UserPromptSubmit), mas fica no arquivo da fila até o recibo ou até ser retido
   *  como incerto; a vigia do Enter o enxerga pelo próprio item que recebe. */
  barraPendente: SemRecibo | null = null;
  /** Fim do último texto colado: os envios de texto de um mesmo terminal são serializados nesta cadeia
   *  (ver digitarEEnviar), para a fila e o POST /input não se intercalarem. */
  cadeiaDeEnvio: Promise<void> = Promise.resolve();
  /** Envios diretos esperando a vez na cadeia (pedidos e bytes somados): limitados por sessão (ver digitarEEnviar). */
  diretosEsperando = { pedidos: 0, bytes: 0 };
  /** true depois que o log disse que a suspensão da digitação continua (uma vez por suspensão). */
  suspensaoLogada = false;
  /** Quando o dono escreveu no terminal e um pedido ficou retido por isso: a digitação automática fica suspensa até
   *  chegar um recibo ou um turno começar e terminar (ver suspenderPorRascunho). null quando não está suspensa. */
  digitacaoSuspensaEm: number | null = null;
  /** Pedidos retidos sem confirmação (`incerto`): ficam no arquivo da fila, nunca são enviados sozinhos e não
   *  bloqueiam os próximos. */
  retidos: ItemDaFila[] = [];
  /** Os retidos nesta suspensão da digitação (os do disco e os de uma já encerrada não entram): só eles contam para a fila travada. */
  retidosNesteProcesso = new WeakSet<ItemDaFila>();
  /** true enquanto um item da fila está sendo digitado, para dois idles seguidos
   *  não soltarem dois itens por cima um do outro. */
  soltandoFila = false;
  /** Quando o PTY atual subiu (ver PRONTO_APOS_SPAWN_MS). */
  spawnEm = 0;
  reolharFila: NodeJS.Timeout | null = null;
  /** Nova tentativa da fila depois de uma tela que bloqueia a caixa (timer único) e se o bloqueio já foi logado. */
  reintentoDaFila: NodeJS.Timeout | null = null;
  /** true enquanto se confere a caixa com a tela em movimento (ver caixaVaziaEstavel). */
  provandoCaixaVazia = false;
  bloqueioDaFilaLogado = false;
  /** A última representação da fila gravada com sucesso no disco (a mesma string que a gravação usa), ou null se não há
   *  gravação confiável. Serve para não regravar, com fsync, uma fila que não mudou. */
  ultimaFilaGravada: string | null = null;
  readonly reintentoTelaBloqueadaMs: number;
  /** Não nulo enquanto a entrega automática está travada (ver sessao/fila-travada.ts). */
  filaTravada: FilaTravada | null = null;
  /** `promptsAceitos` de quando a marca acima foi publicada: sem subir, a fila não "voltou a andar". */
  promptsNaTrava = 0;
  readonly vigiaFilaTravadaMs: number;
  readonly filaTravadaAposMs: number;
  readonly prazoTelaAntesDoEnterMs: number;
  readonly prazoDoEcoMs: number;
  /** O `seqDaTela` de quando um texto foi digitado e o terminal não reagiu. Enquanto ele for este, a tela é a de antes do texto e não prova
   *  que a caixa está vazia. */
  seqSemEco: number | null = null;
  /** Vigia do Enter sem recibo (ver vigiarReciboAtrasado): um timer por vez e os intervalos dela. */
  vigiaDoRecibo: NodeJS.Timeout | null = null;
  /** O envio (item da fila) que a vigia atual acompanha; null quando a vigia é de uma chamada direta ou não há vigia. */
  vigiaDoEnvio: SemRecibo | null = null;
  /** Sobe a cada vigia instalada ou cancelada: um passo que esperava a tela sincronizar e acorda numa geração diferente não faz nada. */
  vigiaGeracao = 0;
  readonly reciboVigiaPassosMs: number[];
  readonly bootTimerMs: number;
  readonly tetoBootSemSinalMs: number;
  readonly prazoSemHooksMs: number;
  ultimaAtividade = Date.now();
  /** Quando o último evento do agente chegou (hook do Claude ou evento do rollout do Codex), em ms. Não conta input nem fila:
   *  é o sinal de que o agente anda, e o watchdog o usa para não tomar um turno longo por fila parada. */
  ultimoEventoEm = 0;
  /** Quando o spawn atual foi uma RETOMADA, e quando ele começou. É o que
   *  permite separar "a sessão não abre" de "o agente trabalhou e saiu". */
  retomando: { sessionId: string; em: number; conversaNova?: string } | null = null;
  /** Sessões cuja retomada já falhou. Sem esta marca, um transcript ilegível
   *  daria um laço: retoma, morre, retoma de novo, para sempre. */
  retomadasQueFalharam = new Set<string>();
  /** Faxinas de grupo em curso (uma por PTY que saiu); subir() espera todas terminarem. */
  readonly varreduras = new Set<Promise<void>>();
  /** Fila de subir(): uma subida por vez, para dois pedidos juntos não criarem dois claude. */
  filaDeSubida: Promise<unknown> = Promise.resolve();
  /** O revive em andamento; subir() de fora espera por ele e um segundo revive divide a mesma operação. */
  reviveEmCurso: Promise<void> | null = null;
  /** Sobe a cada parar() e a cada reviver(). Todo subir() guarda o valor na entrada e desiste se ele mudou enquanto esperava. */
  geracao = 0;
  /** Do instante em que parar() larga o PTY até o onExit dele chegar e o grupo ser varrido (ou o prazo vencer). */
  saidaPendente: Promise<void> | null = null;
  /** Pids dos PTYs largados por parar() cuja saída e varredura ainda não terminaram; a contenção por restrição os usa para saber quem matar. */
  readonly pidsPendentes = new Set<number>();
  /** Líder do grupo de um PTY antigo que continuou com processos vivos depois dos sinais. subir() recusa enquanto existir. */
  grupoQueSobrou: number | null = null;

  /** O motor e a escolha do último spawn (ou a resolvida no construtor, antes do primeiro). */
  motor: Motor;
  escolhaVigente: EscolhaEfetiva;
  /** O contexto do último spawn: dele saem o ambiente e a checagem de login/chave. */
  ctxVivo: CtxMotor | null = null;
  modoDoUltimoSpawn: "retomar" | "nova" | null = null;
  /** O último spawn escolheu os argumentos de sessão nova (true) ou de retomada (false). Difere do modo quando se pede
   *  "retomar" sem id anterior (o primeiro uso, via acordar()): o modo fica "retomar" mas os argumentos são de sessão nova. */
  spawnSemRetomada = false;

  readonly estado: AgentState;
  readonly papel: "principal" | "paralela";
  readonly tipo: string | null;
  readonly chat: string | null;
  readonly titulo: string | null;
  /** Quando foi criada por API (ms), preservado nos reinícios. null: principal, descritor ou sessão anterior a este campo. */
  readonly criadoEm: number | null;
  /** Resumo do pedido com que foi criada; null quando quem criou não informou (painel, versão anterior). */
  readonly pedidoSha256: string | null;
  /** Sessão do Claude que a abriu; null quando quem criou não informou. */
  readonly abertoPor: string | null;
  readonly ociosoMinutos: number | null;
  readonly pastaDeEstado: string;
  readonly arquivoDeEstado: string;
  readonly promptHooks: string[];
  readonly identidade: string[];
  readonly agentePaiId: string | null;
  readonly escolhaDescrita: CamposDeEscolha | undefined;
  readonly idsEmUso: () => ReadonlySet<string>;
  /** O último uso da assinatura medido nesta sessão (ver uso.ts). */
  readonly uso: MedidorDeUso;

  constructor(
    readonly descritor: IdentidadeDaSessao,
    readonly porta: number,
    opcoes: OpcoesDaSessao = {},
  ) {
    super();
    this.papel = opcoes.papel ?? "principal";
    this.tipo = opcoes.tipo ?? null;
    this.chat = opcoes.chat ?? null;
    this.titulo = opcoes.titulo ?? null;
    this.criadoEm = opcoes.criadoEm ?? null;
    this.pedidoSha256 = opcoes.pedidoSha256 ?? null;
    this.abertoPor = opcoes.abertoPor ?? null;
    this.ociosoMinutos = opcoes.ociosoMinutos ?? null;
    this.quietoParaOlharTranscriptMs = opcoes.quietoParaOlharTranscriptMs ?? QUIETO_PARA_OLHAR_TRANSCRIPT_MS;
    this.vigiaLoginExpiradoMs = opcoes.vigiaLoginExpiradoMs ?? VIGIA_LOGIN_EXPIRADO_MS;
    this.reintentoTelaBloqueadaMs = opcoes.reintentoTelaBloqueadaMs ?? 5_000;
    this.vigiaFilaTravadaMs = opcoes.vigiaFilaTravadaMs ?? VIGIA_FILA_TRAVADA_MS;
    this.filaTravadaAposMs = opcoes.filaTravadaAposMs ?? FILA_TRAVADA_APOS_MS;
    this.prazoDoEcoMs = opcoes.prazoDoEcoMs ?? PRAZO_DO_ECO_MS;
    this.prazoTelaAntesDoEnterMs = opcoes.prazoTelaAntesDoEnterMs ?? PRAZO_TELA_ANTES_DO_ENTER_MS;
    this.reciboVigiaPassosMs = opcoes.reciboVigiaPassosMs ?? RECIBO_VIGIA_PASSOS_MS;
    this.bootTimerMs = opcoes.bootTimerMs ?? BOOT_TIMER_MS;
    this.tetoBootSemSinalMs = opcoes.tetoBootSemSinalMs ?? TETO_BOOT_SEM_SINAL_MS;
    this.prazoSemHooksMs = opcoes.prazoSemHooksMs ?? PRAZO_SEM_HOOKS_MS;
    this.pausaTeclaPerguntaMs = opcoes.pausaTeclaPerguntaMs ?? PAUSA_TECLA_PERGUNTA_MS;
    this.arquivoDeEstado = opcoes.arquivoDeEstado ?? STATE_FILE;
    this.pastaDeEstado = opcoes.pastaDeEstado ?? PASTA_DE_ESTADO;
    this.arquivoDaFila = caminhoDaFila(this.pastaDeEstado, descritor.id);
    this.filaQuandoIdle = carregarFila(this.arquivoDaFila, this.a("fila"));
    recuperarDoDisco(this);
    if (this.filaQuandoIdle.length) {
      log.info(
        this.a("fila"),
        `${this.filaQuandoIdle.length} texto(s) voltaram do disco (${this.arquivoDaFila}) e saem quando a sessão ficar ociosa`,
      );
    }
    this.promptHooks = opcoes.promptHooks ?? descritor.config.promptHooks ?? [];
    this.identidade = opcoes.identidade ?? [];
    this.agentePaiId = opcoes.agentePaiId ?? null;
    this.escolhaDescrita = opcoes.escolhaDescrita;
    this.idsEmUso = opcoes.idsEmUso ?? (() => new Set());
    this.uso = new MedidorDeUso(path.join(path.dirname(this.arquivoDeEstado), "uso.json"), Date.now, this.a("uso"));
    const inicial = this.lerEscolha();
    this.escolhaVigente = inicial.escolha;
    this.motor = motorDe(inicial.escolha.provedor);
    const salvo = lerEstado(this.arquivoDeEstado);
    this.ultimaRespostaEm = salvo.ultimaRespostaEm ?? null;
    this.ultimoErro = salvo.ultimoErro ?? null;
    const agora = Date.now();
    this.estado = {
      id: descritor.id,
      config: descritor.config,
      // Nasce `stopped` e não `idle`: até o PTY subir, dizer "ocioso" seria
      // mentir para o painel, que mostraria o agente pronto para conversar.
      // A paralela não sobe no boot: com conversa guardada ela nasce
      // `resumable`, que é o que o painel entende como "dá para acordar".
      status: this.papel === "paralela" && salvo.sessionId ? "resumable" : "stopped",
      sessionId: salvo.sessionId,
      conversa: salvo.conversa || randomUUID(),
      pendentePermissao: null,
      previousSessionId: salvo.previousSessionId,
      currentTask: null,
      currentTool: null,
      todoItems: [],
      lastMessage: null,
      pendingPermission: null,
      createdAt: agora,
      updatedAt: agora,
      costUsd: 0,
      turns: 0,
      toolCallsCount: 0,
      messagesCount: 0,
      error: null,
      hookActive: false,
      hookLatched: false,
      statusReason: "runner:boot",
      worktree: null,
    };
  }

  // --- leitura ---------------------------------------------------------------

  /** Id curto na área do log, só para a paralela: os logs das duas dividem o
   *  mesmo arquivo, e sem isto não dá para saber de quem é cada linha. A
   *  principal mantém as áreas de sempre. */
  a(area: string): string {
    return this.papel === "principal" ? area : `${area}[${this.descritor.id.slice(0, 12)}]`;
  }

  get id(): string {
    return this.descritor.id;
  }

  get slug(): string {
    return this.descritor.slug;
  }

  get config(): ConfigDoRunner {
    return this.descritor.config;
  }

  /** Quando houve a última coisa que conta como "estão usando esta sessão": input,
   *  turno, ferramenta, fim de turno, compact, subida. Base da suspensão. */
  ultimaAtividadeEm(): number {
    return this.ultimaAtividade;
  }

  /** A fila de texto que ainda não foi entregue ao agente: o item em digitação e os que esperam. */
  pendentesDaFila(): ItemDaFila[] {
    return itensNaoEntregues(this);
  }

  /** Tudo o que ainda vai ser entregue: a fila e o retido que com certeza não saiu (volta para ela no próximo terminal ou com a caixa vazia). */
  pedidosAEspera(): ItemDaFila[] {
    return [...this.retidos.filter((it) => it.naoEnviado), ...this.pendentesDaFila()];
  }

  tamanhoDaFila(): number {
    return itensNaoEntregues(this).length;
  }

  marcarAtividade(): void {
    this.ultimaAtividade = Date.now();
  }

  /** true quando existe PTY vivo agora. É a diferença que o painel do DG Claw
   *  usa para decidir entre "não alcancei a plataforma" (o runner está fora) e
   *  "o terminal caiu" (o runner respondeu, mas não há sessão), e só a segunda
   *  mostra o botão de acordar. Responder errado aqui esconde o botão
   *  exatamente na hora em que ele é necessário. */
  temPtyVivo(): boolean {
    return this.proc !== null;
  }

  /** O CODEX_HOME do último spawn (o que `preparar` pôs no ambiente); null no Claude e antes do primeiro spawn. */
  codexHomeUsado: string | null = null;
  /** O que o último spawn usou de fato; null antes do primeiro. */
  emUso: { provedor: "claude" | "codex"; auth: string } | null = null;

  codexHome(): string | null {
    return this.codexHomeUsado;
  }

  telaInteira(): string {
    return this.buffer.join("");
  }

  /** As linhas VISÍVEIS do terminal agora (o que a pessoa vê), sem escapes, unidas por "\n". Vazio sem emulador.
   *
   *  Na linha da caixa de composição (a que começa com o marcador ❯ ou ›) o texto de ajuda do CLI, que é desenhado esmaecido
   *  (atributo dim, ou cinza "bright black"), é trocado por espaços (um por coluna ocupada, o caractere largo vira 2): ele é o
   *  placeholder ("Ask Codex to do anything"), não texto de ninguém, e a caixa com ele continua vazia. Os espaços mantêm as
   *  colunas seguintes no lugar, para a borda direita │ de uma caixa com moldura continuar sendo reconhecida como moldura. Texto digitado pelo dono, mesmo com as mesmas palavras, usa a cor normal e
   *  continua contando como texto. A sugestão do Claude tem a 1ª letra sob o cursor (inversa, sem esmaecer) e o resto
   *  esmaecido: essa 1ª célula também vira espaço quando a célula logo depois é texto esmaecido. */
  telaAtual(): string {
    const t = this.emulador;
    if (!t || this.emuladorNaoConfiavel) return "";
    const b = t.buffer.active;
    const linhas: string[] = [];
    for (let i = 0; i < t.rows; i++) {
      const linha = b.getLine(b.viewportY + i);
      if (!linha) {
        linhas.push("");
        continue;
      }
      const texto = linha.translateToString(true);
      // No Claude o ❯ recuado é de um menu, e não da caixa: o que está esmaecido ali é texto que a leitura precisa ver.
      if (!/^[\s│┃|]*[❯›]/.test(texto) || (this.motor.provedor === "claude" && /^\s/.test(texto))) {
        linhas.push(texto);
        continue;
      }
      // Linha da caixa: reconstrói célula a célula, trocando por espaços o texto esmaecido que vem depois do marcador.
      let saida = "";
      let marcou = false;
      let primeira = true;
      const esmaecida = (c: NonNullable<ReturnType<typeof linha.getCell>>): boolean => c.isDim() !== 0 || (c.isFgPalette() && c.getFgColor() === 8);
      let cel = linha.getCell(0);
      for (let x = 0; x < t.cols; x++) {
        cel = linha.getCell(x, cel) ?? cel;
        if (!cel || cel.getWidth() === 0) continue;
        const ch = cel.getChars() || " ";
        let cursorNaSugestao = false;
        if (marcou && primeira && ch.trim() !== "") {
          primeira = false;
          const depois = linha.getCell(x + cel.getWidth());
          cursorNaSugestao = cel.isInverse() !== 0 && !esmaecida(cel) && !!depois && depois.getChars().trim() !== "" && esmaecida(depois);
        }
        if (marcou && (cursorNaSugestao || esmaecida(cel)) && ch.trim() !== "") {
          saida += " ".repeat(cel.getWidth());
          continue;
        }
        saida += ch;
        if (!marcou && (ch === "❯" || ch === "›")) marcou = true;
      }
      linhas.push(saida.replace(/\s+$/, ""));
    }
    return linhas.join("\n");
  }

  /** O contexto que a leitura da caixa precisa além do texto da tela: o provedor e a linha do cursor, relativa ao topo da janela
   *  visível de `telaAtual()` (null sem emulador, ou se o cursor cair fora da janela). Leia logo depois da tela usada. */
  contextoDaTela(): ContextoDaTela {
    const t = this.emulador;
    const provedor = this.motor.provedor;
    if (!t || this.emuladorNaoConfiavel) return { provedor, linhaDoCursor: null };
    const b = t.buffer.active;
    const linha = b.baseY + b.cursorY - b.viewportY;
    return { provedor, linhaDoCursor: linha >= 0 && linha <= t.rows - 1 ? linha : null };
  }

  /** O mesmo que `telaAtual()`, depois de o emulador processar tudo o que já recebeu (a escrita nele é assíncrona). Toda
   *  decisão que leva a uma escrita no terminal lê a tela por aqui. A tela é CRUA (sem máscara): quem a levar para fora do
   *  runner (arquivo, log, API) passa por `mascarar` antes. */
  async telaAtualSincronizada(): Promise<string> {
    const t = this.emulador;
    if (!t) return "";
    try {
      await new Promise<void>((resolve) => t.write("", resolve));
    } catch {
      // A fila do emulador está estourada: a tela não é prova de nada (o terminal.ts já recria o emulador na próxima saída).
      return "";
    }
    return this.telaAtual();
  }

  /** Um Enter vindo de fora (o dono, pelo terminal) pode virar um turno cujo recibo chega depois: até ele chegar, ou
   *  até vencer o prazo, a fila não solta um pedido que o recibo poderia confirmar por engano. */
  enterManualPendente: { promptsAntes: number; em: number; proc?: unknown } | null = null;

  /** O número da última saída do terminal (`seqDaTela`) quando o dono escreveu por último, e o instante dessa escrita. A tela só
   *  vale como prova de "caixa vazia" se o terminal desenhou alguma coisa DEPOIS dela: antes disso a tela é a imagem velha,
   *  de antes da tecla. null = o dono nunca escreveu neste terminal. */
  escritaDeForaSeq: number | null = null;
  escritaDeForaEm = 0;
  /** A última tecla do dono, inclusive seta, que recupera o histórico (o runner nunca marca aqui): com ela recente, ninguém força reinício. */
  teclaDoDonoEm = 0;
  /** true quando, desde o último redesenho do terminal, o dono escreveu algo que PODE ter mudado o texto da caixa (caractere,
   *  colagem, Backspace, Ctrl+U...). Só enquanto for false a regra do prazo (REDESENHO_DEPOIS_DA_TECLA_MS) vale. */
  escritaDeForaComEfeito = false;
  /** Chamado por toda escrita que vem de fora do runner (tecla do terminal, entrada crua). */
  registrarEscritaDeFora(texto: string): void {
    if (texto !== "") {
      retirarMarcaDeNaoEnviado(this);
      // Um redesenho depois da escrita anterior já provou o efeito dela: o que vale daqui em diante é só esta nova escrita.
      if (this.escritaDeForaSeq !== null && this.seqDaTela > this.escritaDeForaSeq) this.escritaDeForaComEfeito = false;
      if (!ehEntradaSemEfeitoNoTexto(texto)) this.escritaDeForaComEfeito = true;
      this.teclaDoDonoEm = Date.now();
      this.escritaDeForaSeq = this.seqDaTela;
      this.escritaDeForaEm = Date.now();
    }
    if (ehEnterDoDono(texto)) {
      // `proc` é o terminal que recebeu a tecla: o recibo de outro terminal não pode ser dela (zerado também na troca, em ciclo.ts).
      this.enterManualPendente = { promptsAntes: this.promptsAceitos, em: Date.now(), proc: this.proc };
    } else if (texto !== "" && this.digitacaoSuspensaEm === null) {
      // Um rascunho do dono (digitado ou colado), sem Enter, já está na caixa: nada é digitado por cima até a caixa
      // aparecer vazia.
      suspenderPorRascunho(this);
    }
  }

  /** Os valores do cofre que não podem aparecer na tela nem no histórico. */
  segredosParaMascara(): string[] {
    return segredosConhecidos(nomesDoCofre());
  }

  quandoFalouPorUltimo(): number | null {
    return this.ultimaSaidaEm;
  }

  /** Com que modo o último spawn subiu (pode ser "nova" mesmo tendo sido pedido "retomar"). */
  ultimoModo(): "retomar" | "nova" | null {
    return this.modoDoUltimoSpawn;
  }

  // --- provedor --------------------------------------------------------------

  /** O provedor.json desta sessão: principal em `<pasta de estado>/provedor.json`,
   *  paralela em `<pasta de estado>/sessoes/<id>/provedor.json`. */
  arquivoDoProvedor(): string {
    return path.join(path.dirname(this.arquivoDeEstado), "provedor.json");
  }

  /** O CODEX_HOME usado pelo runner para listar modelos: o do envExtra, o do ambiente ou o padrão. */
  codexHomeParaModelos(): string | undefined {
    return this.descritor.config.envExtra?.CODEX_HOME?.trim() || process.env.CODEX_HOME?.trim() || undefined;
  }

  /** Resolve a escolha efetiva AGORA (lê provedor.json e o catálogo do disco). Não registra nada. */
  lerEscolha(): SaidaDaEscolha {
    const cfg = this.descritor.config;
    return resolverEscolha({
      arquivoProvedor: this.arquivoDoProvedor(),
      sessao: this.escolhaDescrita,
      config: { provider: cfg.provider, model: cfg.model, auth: cfg.auth },
      codexHome: this.codexHomeParaModelos(),
    });
  }

  /** A escolha do último spawn (ou a resolvida no construtor, antes do primeiro). */
  escolhaAtual(): EscolhaEfetiva {
    return this.escolhaVigente;
  }

  /** Grava a escolha no provedor.json desta sessão. Não reinicia nada. */
  definirEscolha(e: Escolha): void {
    gravarProvedorJson(this.arquivoDoProvedor(), e);
    log.info(this.a("escolha"), `provedor definido: ${e.provedor}, ${e.auth}${e.modelo ? `, modelo ${e.modelo}` : ""}`);
  }

  /** O ambiente que o spawn de `escolha` usaria, sem efeito colateral nenhum (serve à conferência). */
  ambienteDaEscolha(escolha: Escolha, catalogo: Catalogo): ResultadoDoAmbiente & { codexHome: string | null } {
    const amb = montarAmbienteBase(this, escolha, catalogo);
    let codexHome: string | null = null;
    if (escolha.provedor === "codex") {
      codexHome = codexHomeDe({ auth: escolha.auth, env: amb.env, cwd: this.descritor.config.cwd, id: this.id });
      amb.env.CODEX_HOME = codexHome;
    }
    return { ...amb, codexHome };
  }


  /** O CODEX_HOME desta sessão (onde ficam os rollouts), para o `GET /conversation` do Codex. */
  codexHomeAtual(): string {
    const e = this.escolhaVigente;
    const amb = this.ambienteDaEscolha({ ...e, provedor: "codex" }, this.lerEscolha().catalogo);
    return amb.codexHome as string;
  }

  // --- ciclo de vida ---------------------------------------------------------




  /**
   * Por que esta sessão não pode conversar agora (falta login ou falta a chave do modo).
   *
   * Existe porque um agente SEM login não falha: ele sobe, o CLI abre a tela
   * de escolha de conta e fica lá, com o PTY vivo e o status `idle`. Do lado de
   * fora tudo parece bem, e quem manda mensagem não recebe nada nem descobre por
   * quê, a mensagem é digitada na tela de login e se perde. Foi assim em
   * 27/08/2026, com o dono esperando resposta de um agente que nunca ia responder.
   */
  recusaDeEntrada(): Recusa | null {
    if (this.estado.status === "errored" && this.estado.statusReason === "runner:login-expirado") {
      return {
        tipo: "login-expirado",
        mensagem: this.estado.error ?? `O login da conta de ${this.slug} expirou.`,
        comoResolver: this.motor.provedor === "codex"
          ? "reconectar a conta do agente pela conversa (cartão de login) ou rodando `codex login --device-auth` no terminal dele"
          : "reconectar a conta do agente pela conversa (cartão de login) ou digitando /login no terminal dele",
      };
    }
    if (this.estado.status === "errored" && this.estado.statusReason === "runner:restricao-conta") {
      return {
        tipo: "restricao",
        mensagem: this.estado.error ?? `A conta de IA de ${this.slug} não serve com as restrições do dono.`,
        comoResolver: "conectar uma conta pessoal (Pro ou Max) ou uma chave de API, ou desligar as restrições (dgclaw agente restricoes)",
      };
    }
    return this.recusaDoMotor();
  }

  /** Só a falta de login ou de chave (a checagem do motor), sem o login expirado, que tem ciclo próprio. */
  recusaDoMotor(): Recusa | null {
    const motor = this.ctxVivo ? this.motor : motorDe(this.lerEscolha().escolha.provedor);
    return motor.motivoSemLogin(this.ctxVivo ?? ctxLeve(this));
  }

  /** O mesmo motivo como texto (login ou chave), para quem só quer a mensagem. */
  motivoSemLogin(): string | null {
    return this.recusaDeEntrada()?.mensagem ?? null;
  }



  /**
   * Chamado quando o login assistido termina bem. Com restrição ativa a conta nova é conferida na hora, mesmo
   * que a sessão já esteja de pé: conta de organização com política remota derruba a sessão. Sessão parada por
   * falta de login ou por restrição volta a tentar (o subir confere de novo).
   */
  aposLoginConcluido(): void {
    const { escolha, catalogo } = this.lerEscolha();
    if (escolha.provedor === "claude") {
      void conferirContaComRestricoes(this.ambienteDaEscolha(escolha, catalogo).env, this.descritor.config.cwd)
        .catch((err): { ok: false; mensagem: string; comoResolver: string } => ({
          ok: false,
          mensagem: `Não consegui conferir a conta depois do login (${err instanceof Error ? err.message : err}).`,
          comoResolver: "tentar o login de novo; se persistir, ver o log do runner",
        }))
        .then(async (conf) => {
          if (!conf.ok) {
            // As sessões do agente (principal e paralelas) dividem as credenciais: a conta nova vale para todas,
            // então a recusa também. As rotinas autônomas fora do runner (reflexão headless, crons de publicação
            // e de comentários) não dependem deste estado: cada execução consulta a conta atual por
            // scripts/_lib/restricoes-rotina.sh (conferir-conta-cli.ts) e recusa com o mesmo critério.
            await Promise.all(this.sessoesDaMesmaConta().map((x) => recusarPorRestricaoComContencao(x, conf.mensagem, conf.comoResolver)));
            return;
          }
          this.aposLoginConferido();
          // Quem estava recusada por restrição (por um login anterior incompatível) volta a tentar com a conta aprovada.
          for (const x of this.sessoesDaMesmaConta()) {
            if (x !== this && x.estado.status === "errored" && x.estado.statusReason === "runner:restricao-conta") x.aposLoginConferido();
          }
        });
      return;
    }
    this.aposLoginConferido();
  }

  /** Todas as sessões Claude do agente (a principal e as paralelas): elas dividem o mesmo CLAUDE_CONFIG_DIR, então a mesma conta. A própria vem primeiro. */
  private sessoesDaMesmaConta(): Sessao[] {
    return [this, ...this.irmas().filter((x) => x !== this && x.motor.provedor === "claude")];
  }

  /** Quem lista as sessões do mesmo agente; o gerente de sessões preenche. Sozinha, a sessão só conhece a si mesma. */
  irmas: () => Sessao[] = () => [];

  private aposLoginConferido(): void {
    if (this.estado.status === "errored" && (this.estado.statusReason === "runner:sem-login" || this.estado.statusReason === "runner:restricao-conta")) {
      trocarPorSessaoLimpa(this);
    } else if (this.estado.status === "errored" && this.estado.statusReason === "runner:login-expirado") {
      retomarAposLoginExpirado(this, "login assistido concluído");
    }
  }

  /** O relógio que espera o login aparecer. Nulo quando não há espera em curso. */
  esperandoLogin: ReturnType<typeof setInterval> | null = null;









  // --- entrada ---------------------------------------------------------------

  /**
   * O ponto central de escrita no PTY. Tudo o que passa por aqui conta como entrada manual: na dúvida o
   * responderPergunta recusa, e recusar é o lado seguro. Só a resposta da pergunta escreve sem contar.
   */
  escrever(texto: string): void {
    this.entradasManuais += 1;
    this.escreverSemContar(texto);
  }

  private escreverSemContar(texto: string): void {
    if (!this.proc) {
      log.aviso(this.a("entrada"), `descartei ${texto.length} caracteres: não há PTY vivo`);
      return;
    }
    this.marcarAtividade();
    // Qualquer escrita (do runner ou de fora) pode ter enviado o que estava na caixa.
    retirarMarcaDeNaoEnviado(this);
    // Todo Esc sozinho, venha de onde vier (Parar, negar permissão sem pedido, cancelar pergunta), entra na trava de 3 s.
    if (texto === ESC) {
      this.ultimoEscEm = this.agora();
      if (!this.ultimoEscReal || this.ultimoEscReal.proc !== this.proc) this.ultimoEscReal = { em: Date.now(), proc: this.proc };
    }
    this.proc.write(texto);
  }

  /**
   * Responde a um pedido de permissão do Claude Code: a decisão volta pela resposta HTTP que o hook PermissionRequest
   * está esperando, então vale para aquele pedido exato. Só negar um diálogo
   * sem pedido anotado escreve no PTY (Esc). O Codex não tem este hook.
   */
  responderPermissao(
    decisao: "aprovar" | "negar",
    { toolUseId, pedido }: { toolUseId?: string | null; pedido?: string | null } = {},
  ): { ok: true } | { ok: false; status: number; erro: string; comoResolver: string; code: string; espereS?: number } {
    if (this.motor.provedor !== "claude") {
      return { ok: false, status: 501, code: "PERMISSAO_SO_CLAUDE", erro: `O provedor ${this.motor.provedor} não expõe o pedido de permissão ao runner.`, comoResolver: "responder pelo terminal do agente" };
    }
    if (this.estado.status !== "waiting_input") {
      return { ok: false, status: 409, code: "NAO_ESPERA_PERMISSAO", erro: `O agente ${this.slug} não está esperando permissão (status=${this.estado.status}).`, comoResolver: "atualizar a tela: o pedido já foi resolvido" };
    }
    if (this.estado.motivo === "pergunta") {
      return { ok: false, status: 409, code: "E_PERGUNTA_NAO_PERMISSAO", erro: `O agente ${this.slug} está esperando a resposta de uma pergunta de escolha, não uma permissão.`, comoResolver: "responder no cartão da pergunta (POST /api/agents/:id/pergunta)" };
    }
    if (this.respondendoPergunta) {
      return { ok: false, status: 409, code: "RESPOSTA_EM_ANDAMENTO", erro: `O agente ${this.slug} está recebendo a resposta de uma pergunta de escolha.`, comoResolver: "esperar alguns segundos e atualizar a tela" };
    }
    if (!this.pedidosDePermissao.length) {
      // Diálogo sem pedido anotado: negar qualquer um é seguro (Esc), aprovar sem saber o quê não é.
      if (decisao === "aprovar" || toolUseId || pedido) {
        return { ok: false, status: 409, code: "RESPONDER_NO_TERMINAL", erro: `O pedido de permissão do agente ${this.slug} não foi identificado, então não dá para aprovar por aqui.`, comoResolver: "atualizar a tela; se o pedido continuar sem identificação, negar: o agente segue e pode pedir de novo" };
      }
      if (!this.proc) {
        return { ok: false, status: 409, code: "NO_PTY", erro: `O agente ${this.slug} não tem terminal vivo agora.`, comoResolver: "chamar POST /api/agents/:id/resume antes" };
      }
      const trava = this.travaDoEsc();
      if (trava) return trava;
      log.info(this.a("entrada"), "permissão sem pedido identificado negada por API (Esc)");
      this.escrever(ESC);
      return { ok: true };
    }
    // O tool_use_id é só conferência: quem identifica o pedido é a identidade do hook.
    if (!pedido) {
      return { ok: false, status: 409, code: "PEDIDO_NAO_INFORMADO", erro: `A resposta não diz a qual pedido de permissão do agente ${this.slug} ela se refere.`, comoResolver: "atualizar a tela e responder o pedido atual" };
    }
    const alvo = this.pedidosDePermissao.find((p) => p.pedido === pedido);
    if (!alvo || (toolUseId && alvo.toolUseId !== toolUseId)) {
      return { ok: false, status: 409, code: "PERMISSAO_DIFERENTE", erro: `O pedido de permissão que a tela mostra não está mais aberto no agente ${this.slug}.`, comoResolver: "atualizar a tela e responder o pedido atual" };
    }
    log.info(this.a("entrada"), `permissão ${decisao === "aprovar" ? "aprovada" : "negada"} por API`);
    this.pedidosDePermissao = this.pedidosDePermissao.filter((p) => p !== alvo);
    this.marcarAtividade();
    alvo.responder(decisao);
    publicarPermissao(this, "runner:permissão respondida");
    return { ok: true };
  }

  /** O hook que esperava este pedido fechou a conexão: ninguém mais vai ler a decisão. */
  desistirPermissao(pedido: string): void {
    // Sem o hook, o diálogo fica (ou abre) no terminal: a espera segue até a caixa de mensagem aparecer na tela.
    const p = this.pedidosDePermissao.find((x) => x.pedido === pedido);
    if (p) {
      this.esperaNoTerminalEm = Date.now();
      if (p.subagentId) this.esperaDeSubagente = true;
    }
    retirarPedidos(this, (p) => p.pedido === pedido, "runner:o hook da permissão encerrou");
  }

  /** null se pode escrever um Esc agora; senão o 429 MUITO_RAPIDO (dois Esc em menos de ~1 s abrem o menu de voltar). */
  travaDoEsc(): { ok: false; status: number; erro: string; comoResolver: string; code: string; espereS: number } | null {
    const falta = this.ultimoEscEm + TRAVA_ESC_MS - this.agora();
    if (!(this.ultimoEscEm > 0 && falta > 0)) return null;
    const espereS = Math.round(falta / 100) / 10 || 0.1;
    return {
      ok: false,
      status: 429,
      code: "MUITO_RAPIDO",
      espereS,
      erro: `O Esc anterior foi há menos de ${TRAVA_ESC_MS / 1000} s. Dois Esc seguidos abrem o menu de voltar do terminal e travam a sessão.`,
      comoResolver: `esperar ${espereS} s e tentar de novo`,
    };
  }

  /**
   * O botão Parar: escreve um único Esc no PTY, o mesmo que apertar Esc no terminal. Dois Esc em menos de
   * ~1 s abrem o menu de voltar do Claude Code e travam a sessão; por isso a trava de 3 s.
   * Nada do pedido HTTP chega ao PTY. Sessão sem PTY não é acordada.
   */
  interromper():
    | { ok: true; enviadoEm: string; statusAntes: string; provedor: string }
    | { ok: false; status: number; erro: string; comoResolver: string; code: string; espereS?: number } {
    if (!this.proc) {
      return { ok: false, status: 409, code: "NO_PTY", erro: `O agente ${this.slug} não tem terminal vivo agora, então não há o que parar.`, comoResolver: "nada a fazer: o próximo envio de mensagem abre a sessão" };
    }
    if (this.respondendoPergunta) {
      return { ok: false, status: 409, code: "RESPOSTA_EM_ANDAMENTO", erro: `O agente ${this.slug} está recebendo a resposta de uma pergunta de escolha.`, comoResolver: "esperar alguns segundos e tentar de novo" };
    }
    // Esperando permissão ou pergunta: o Esc cairia no cartão (negaria). Conferência síncrona, logo antes de escrever.
    if (this.estado.status === "waiting_input") {
      return { ok: false, status: 409, code: "ESPERANDO_DECISAO", erro: `O agente ${this.slug} está esperando uma decisão sua (permissão ou pergunta de escolha).`, comoResolver: "responda no cartão da permissão ou da pergunta" };
    }
    // Só se escreve o Esc com o agente trabalhando. Conferência síncrona, imediatamente antes da escrita.
    if (this.estado.status !== "working") {
      return { ok: false, status: 409, code: "NAO_TRABALHANDO", erro: `O agente ${this.slug} não está trabalhando agora (status=${this.estado.status}); nada foi enviado.`, comoResolver: "esperar o agente começar um trabalho e apertar Parar de novo" };
    }
    // Compactando (o PreCompact pôs working): um Esc cortaria a compactação.
    if (this.compactando !== null && this.compactando === this.proc) {
      return { ok: false, status: 409, code: "COMPACTANDO", erro: `O agente ${this.slug} está compactando a conversa; nada foi enviado.`, comoResolver: "esperar a compactação terminar e apertar Parar de novo" };
    }
    const trava = this.travaDoEsc();
    if (trava) return trava;
    const statusAntes = this.estado.status;
    this.escrever(ESC);
    log.info(this.a("entrada"), `Esc enviado por API (parar): status antes=${statusAntes}, provedor=${this.motor.provedor}`);
    return { ok: true, enviadoEm: new Date(this.ultimoEscEm).toISOString(), statusAntes, provedor: this.motor.provedor };
  }

  /**
   * Responde a pergunta de escolha (AskUserQuestion) digitando as `teclas` no diálogo, uma por vez, com pausa
   * entre elas. O runner é quem confere o estado ANTES DE CADA tecla, de forma síncrona logo antes de escrever:
   * se a pessoa respondeu pelo terminal no meio e surgiu um pedido de permissão, a tecla seguinte (um "1")
   * aprovaria um comando sem consentimento. Parar sem escrever é sempre o lado seguro.
   */
  async responderPergunta(
    toolUseId: string,
    teclas: string[],
  ): Promise<{ ok: true; teclas: number } | { ok: false; status: number; erro: string; comoResolver: string; code: string; espereS?: number }> {
    if (this.motor.provedor !== "claude") {
      return { ok: false, status: 501, code: "PERGUNTA_SO_CLAUDE", erro: `O provedor ${this.motor.provedor} não expõe a pergunta de escolha ao runner.`, comoResolver: "responder pelo terminal do agente" };
    }
    const proc = this.proc;
    if (!proc) {
      return { ok: false, status: 409, code: "NO_PTY", erro: `O agente ${this.slug} não tem terminal vivo agora.`, comoResolver: "chamar POST /api/agents/:id/resume antes" };
    }
    if (this.respondendoPergunta) {
      return { ok: false, status: 409, code: "RESPOSTA_EM_ANDAMENTO", erro: `O agente ${this.slug} já está recebendo a resposta de uma pergunta.`, comoResolver: "esperar alguns segundos e atualizar a tela" };
    }
    if (this.perguntaTentada && this.perguntaTentada.proc === proc && this.perguntaTentada.toolUseId === toolUseId) {
      return { ok: false, status: 409, code: "PERGUNTA_JA_RESPONDIDA", erro: "A resposta desta pergunta já foi enviada (por esta ou outra aba). Atualize a conversa; se o terminal ficou no meio, termine pela aba Sessões.", comoResolver: "atualizar a conversa; se o terminal ficou no meio, terminar pela aba Sessões" };
    }
    // Cancelar a pergunta é um Esc sozinho: a lista é exatamente [ESC], ou nenhum item contém ESC. A trava vale ANTES de
    // escrever qualquer tecla e de marcar a pergunta como tentada.
    const soEsc = teclas.length === 1 && teclas[0] === ESC;
    if (!soEsc && teclas.some((t) => t.includes(ESC))) {
      return { ok: false, status: 400, code: "TECLAS_INVALIDAS", erro: "Um Esc só vale sozinho: a lista de teclas precisa ser exatamente [Esc] ou nenhum item pode conter Esc. Nada foi digitado.", comoResolver: "mandar o Esc numa resposta própria, sem outras teclas" };
    }
    if (soEsc) {
      const trava = this.travaDoEsc();
      if (trava) return trava;
    }
    const mudou = (): { status: number; code: string; erro: string; comoResolver: string } | null => {
      if (this.proc !== proc) {
        return { status: 409, code: "PERGUNTA_MUDOU", erro: `O terminal do agente ${this.slug} foi reiniciado durante a resposta.`, comoResolver: "conferir o terminal na aba Sessões" };
      }
      if (this.estado.status !== "waiting_input" || this.estado.motivo !== "pergunta") {
        return { status: 409, code: "NAO_ESPERA_PERGUNTA", erro: `O agente ${this.slug} não está esperando a resposta de uma pergunta (status=${this.estado.status}, motivo=${this.estado.motivo ?? "nenhum"}).`, comoResolver: "atualizar a tela: a pergunta já foi resolvida" };
      }
      if (this.entradasManuais !== this.entradasNaAbertura) {
        return { status: 409, code: "PERGUNTA_JA_MEXIDA", erro: JA_MEXIDA, comoResolver: "terminar pelo terminal, na aba Sessões" };
      }
      if (this.estado.pendenteId !== toolUseId) {
        return { status: 409, code: "PERGUNTA_DIFERENTE", erro: `A pergunta que a tela mostra (${toolUseId}) não é a que o agente ${this.slug} espera agora (${this.estado.pendenteId ?? "id desconhecido"}).`, comoResolver: "atualizar a tela e responder a pergunta atual" };
      }
      return null;
    };
    this.respondendoPergunta = true;
    this.respostasDePergunta += 1;
    let escritas = 0;
    try {
      for (const tecla of teclas) {
        const problema = mudou();
        if (problema) {
          if (escritas === 0) return { ok: false, ...problema };
          log.aviso(this.a("entrada"), `resposta da pergunta interrompida depois de ${escritas} de ${teclas.length} teclas (${problema.code})`);
          return {
            ok: false,
            status: 409,
            code: "PERGUNTA_MUDOU",
            erro: `A resposta parou na tecla ${escritas} de ${teclas.length}: o terminal saiu da pergunta (${problema.code}). As teclas restantes não foram enviadas.`,
            comoResolver: "conferir o terminal do agente na aba Sessões e terminar por lá",
          };
        }
        if (escritas === 0) this.perguntaTentada = { proc, toolUseId };
        this.escreverSemContar(tecla);
        escritas += 1;
        if (escritas < teclas.length) await new Promise((r) => setTimeout(r, this.pausaTeclaPerguntaMs));
      }
      log.info(this.a("entrada"), `pergunta respondida por API: ${escritas} teclas, ${teclas.reduce((n, t) => n + t.length, 0)} caracteres`);
      return { ok: true, teclas: escritas };
    } finally {
      this.respondendoPergunta = false;
    }
  }








  // --- hooks -----------------------------------------------------------------






  // --- terminal --------------------------------------------------------------





  // --- estado ----------------------------------------------------------------

  mudar(campos: Partial<AgentState>): void {
    // O motivo só vale enquanto o status que o pediu vale: trocou de status sem dizer o motivo, ele cai.
    if (campos.status && campos.status !== this.estado.status && !("motivo" in campos)) campos = { ...campos, motivo: null };
    if (campos.status && campos.status !== this.estado.status && !("pendenteId" in campos)) campos = { ...campos, pendenteId: null };
    // Com pedido esperando decisão, nenhum evento tira de waiting_input (e a fila não vê idle). Estado terminal os encerra.
    if (campos.status && this.pedidosDePermissao.length) {
      if (["stopped", "resumable", "errored", "spawning"].includes(campos.status)) encerrarPedidos(this);
      else if (campos.status !== "waiting_input") {
        this.principalOciosa = campos.status === "idle";
        campos = { ...campos, ...camposDaEspera(this) };
      }
    } else if (this.esperaNoTerminalEm !== null && (this.esperaDeSubagente || this.estado.motivo === "pergunta") && (campos.status === "working" || campos.status === "idle")) {
      // Ainda há um diálogo que só o terminal responde, e este evento não é dele: a espera segue até a caixa voltar à tela.
      this.principalOciosa = campos.status === "idle";
      campos = { ...campos, status: "waiting_input", motivo: "permissao", pendenteId: null, hookLatched: false };
    }
    // O Esc pendente é do turno: acaba quando ele termina (idle) e quando outro começa (working vindo de outro estado).
    if (campos.status === "idle" || (campos.status === "working" && this.estado.status !== "working")) this.ultimoEscReal = null;
    if (campos.status === "idle") this.compactando = null;
    // Outra conversa: o spawn que abre uma nova manda `conversa`; por dentro, o id conhecido muda (ou some).
    // Descobrir o id pela primeira vez (null para um id) não conta: é a mesma conversa.
    const outroId = "sessionId" in campos && this.estado.sessionId && campos.sessionId !== this.estado.sessionId;
    if (outroId || campos.conversa) this.trocarConversa(campos.conversa);
    Object.assign(this.estado, campos, { updatedAt: Date.now() });
    if (this.estado.status !== "waiting_input") {
      this.esperaNoTerminalEm = null;
      this.esperaDeSubagente = false;
    }
    if (this.estado.status !== "waiting_input" || this.estado.motivo !== "permissao") this.estado.pendentePermissao = null;
    if ("sessionId" in campos || "previousSessionId" in campos || "status" in campos || "conversa" in campos) this.gravarNoDisco();
    if (campos.status === "idle") medirConversa(this);
    if (campos.status) {
      log.info(this.a("estado"), `${campos.status}${campos.statusReason ? ` (${campos.statusReason})` : ""}`);
    }
    this.emit("estado", this.estado);
    if (campos.status === "idle") {
      entregarRecadoDeLogin(this);
      talvezSoltarFila(this);
    }
  }

  /** A conversa, a prova de resposta e o erro vão para o disco juntos: quem reinicia o serviço recebe os três. */
  gravarNoDisco(): void {
    gravarEstado(
      {
        sessionId: this.estado.sessionId,
        conversa: this.estado.conversa,
        previousSessionId: this.estado.previousSessionId ?? null,
        status: this.estado.status,
        ultimaRespostaEm: this.ultimaRespostaEm,
        ultimoErro: this.ultimoErro,
      },
      this.arquivoDeEstado,
    );
  }

  /** O único lugar que troca a identidade: cancela tudo o que era da conversa anterior. */
  private trocarConversa(conversa: string = randomUUID()): void {
    this.estado.conversa = conversa;
    this.turnosDaSessao = 0;
    // Codex: o rollout é o da conversa anterior; o vigia vincula o do id novo.
    this.rolloutAtual = null;
    this.tamanhoDaConversa = null;
    this.turnoDoRollout = null;
    this.turnoEncerradoDoRollout = null;
    this.respostaPendente = false;
    this.ultimaRespostaEm = null;
    this.ultimoErro = null;
    // O fim de turno agendado fica: sem a resposta pendente ele não prova nada, e é ele que devolve o card a idle.
    cancelarReleituraDaResposta(this);
  }

  // --- montagem do spawn -----------------------------------------------------

  // --- operações implementadas em sessao/*.ts ---------------------------------
  // A classe guarda o estado; o que cada operação faz fica no módulo da sua área.

  /** Sobe o PTY (ver sessao/ciclo.ts). */
  subir(modo: "retomar" | "nova", conversaNova?: string): Promise<"retomar" | "nova"> {
    return subir(this, modo, conversaNova);
  }

  /** Sessão nova guardando a anterior, numa operação só (ver sessao/ciclo.ts). */
  reviver(conversaNova?: string): Promise<void> {
    return reviver(this, conversaNova);
  }

  /** Encerra o PTY sem matar o serviço (ver sessao/ciclo.ts). */
  parar(motivo: string, statusReason?: string): void {
    parar(this, motivo, statusReason);
  }

  /** Como parar(), mas só volta depois que o processo morreu (ver sessao/ciclo.ts). */
  pararEEsperar(motivo: string, prazoMs = 5_000): Promise<boolean> {
    return pararEEsperar(this, motivo, prazoMs);
  }

  /** Dorme uma sessão paralela (ver sessao/ciclo.ts). */
  suspender(motivo: string): boolean {
    return suspender(this, motivo);
  }

  /** Digita e envia, com recibo do Enter (ver sessao/digitacao.ts). */
  digitarEEnviar(texto: string, daFila = false, envio: SemRecibo | null = null, cancelado: () => boolean = () => false, sinal?: AbortSignal, antesDeEscrever?: () => void): Promise<boolean> {
    this.enviosEmCurso += 1;
    return digitarEEnviar(this, texto, daFila, envio, cancelado, sinal, antesDeEscrever).finally(() => {
      this.enviosEmCurso -= 1;
    });
  }

  /** Responde à tela de confiança de pasta do Codex (ver sessao/digitacao.ts). */
  vencerTelaDeConfianca(daFila = false, proc: Sessao["proc"] = this.proc, envio: SemRecibo | null = null): Promise<void> {
    return vencerTelaDeConfianca(this, daFila, proc, envio);
  }

  /** Guarda um texto para digitar quando o agente ficar ocioso (ver sessao/fila.ts). */
  enfileirarQuandoOcioso(texto: string, esperou = false): ResultadoDoEnfileirar {
    return enfileirarQuandoOcioso(this, texto, esperou);
  }

  /** Guarda no buffer da tela e entrega a quem ouve (ver sessao/terminal.ts). Os testes de tela chamam por aqui. */
  guardarEEmitir(texto: string): void {
    guardarEEmitir(this, texto);
  }

  /** Entra em login expirado e passa a vigiar a credencial (ver sessao/login.ts). */
  marcarLoginExpirado(origem: string, quando: number | null, detalhe: string | null): void {
    marcarLoginExpirado(this, origem, quando, detalhe);
  }

  /** Recebe o POST do handler de hook (ver sessao/eventos.ts). */
  receberHook(payload: PayloadDeHook, responder?: ResponderHook): { ok: boolean; motivo?: string; pedido?: string } {
    return receberHook(this, payload, responder);
  }
}

