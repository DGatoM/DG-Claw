# Paridade Claude e Codex

O DG Claw tem dois motores pela assinatura: o **Claude** (Claude Code, login claude.ai) e o
**ChatGPT** (Codex CLI, login ChatGPT). Outras IAs entram só por chave de API. O Claude fica como
está; o objetivo é que o agente no Codex tenha tudo o que o agente no Claude tem, a não ser o que é
produto exclusivo da Anthropic, e que essas exceções tenham um caminho alternativo ou fiquem
registradas aqui.

Esta página é o registro oficial dessa paridade. A regra de projeto (`CLAUDE.md` e `AGENTS.md`)
manda que toda mudança nova funcione nos dois motores ou registre a exceção nesta página.

Levantamento de 06/11/2026 sobre a `main` no commit `15b11ae`, com Codex CLI 0.163.0 e Claude Code
2.1.x. Os testes do Codex rodaram em pastas temporárias, sem tocar em nenhum agente vivo. Base de
pesquisa: o relatório "Login agnóstico com assinatura" (OpenClaw e Hermes) da mesma data.

## O que mudou em relação ao que se sabia

O `docs/PROVEDORES.md` (12/10) dizia "sem hooks do Claude" e listava memória, thread log,
auto-compact e watchdog como perdidos no Codex. Três fatos novos mudam o desenho:

1. **O Codex 0.163 tem hooks nativos** (`codex features list`: `hooks` estável e ligado), com os
   eventos `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` e `Stop`. O hook recebe
   no stdin `hook_event_name`, `session_id`, `transcript_path` (o rollout), `source` e `prompt`, e
   devolve `hookSpecificOutput.additionalContext` no mesmo formato do Claude. Prova: num teste de
   13/10 com `.codex/hooks.json` no projeto, o modelo respondeu as palavras injetadas pelo
   `SessionStart` e pelo `UserPromptSubmit`. A trava: cada hook precisa de **confiança**
   (`trustStatus`); um hook declarado só por `-c` aparece como `untrusted` e não roda.
2. **O Codex lê skills no mesmo formato `SKILL.md` do Claude**, em `.agents/skills/<nome>/` e
   `.codex/skills/<nome>/` do projeto (e nas pastas do usuário). Testado: as duas pastas foram
   listadas e usadas.
3. **O `codex app-server` cobre o que o runner precisa** por JSON-RPC: `thread/start`, `turn/start`,
   `turn/steer`, `turn/interrupt`, `thread/resume`, `thread/compact/start`, `account/rateLimits/read`
   e eventos `turn/started`, `turn/completed`, `item/*`, `thread/tokenUsage/updated`,
   `account/rateLimits/updated`, `hook/*`, além dos pedidos de aprovação e de pergunta
   (`item/*/requestApproval`, `item/tool/requestUserInput`). Testado com um turno real.

Consequência: a proposta da pesquisa de levar memória e skills por MCP deixa de ser necessária. O
caminho mais barato é usar os hooks e as skills nativas do Codex com os mesmos scripts que o Claude
já usa.

## Tabela de paridade

Estados: **funciona**, **parcial**, **não funciona**, **exclusivo Anthropic**. Horas em tempo de
agente (régua: feature de ~2 mil linhas leva 10 a 30 min).

### Execução e sessão (runner)

| Recurso | No Claude | No Codex hoje | Prova | Como fazer no Codex | Horas |
| --- | --- | --- | --- | --- | --- |
| Identidade e instruções | `--append-system-prompt-file` + `CLAUDE.md` do workspace | funciona | `runner/src/provedores/codex.ts:297-309` (`developer_instructions`, teto de 120 KB) | nada | 0 |
| `AGENTS.md` do agente | `CLAUDE.md.tmpl` | funciona | `templates/instrucoes-agente.md.tmpl` é a fonte única; `scripts/gerar-instrucoes.sh` gera `templates/CLAUDE.md.tmpl` e `AGENTS.md.tmpl` (e o par do Admin a partir de `templates/admin/instrucoes-admin.md.tmpl`); `tests/instrucoes/rodar.sh` reprova arquivo desatualizado, seção do Claude ausente no Codex e marcador sobrando; `scripts/doctor.sh` confere e, com `--fix`, completa o `AGENTS.md` do agente | exceção de motor registrada no teste: a seção do canal Telegram (plugin do Claude Code) fica só no Claude; no Codex as skills são abertas pelo nome (`.dgclaw/plugin/skills/<nome>/SKILL.md`) e a memória é lida no começo da sessão, sem o `@` | 0 |
| Envio de mensagem e fila | PTY, recibo pelo hook `UserPromptSubmit` | funciona | `runner/src/sessao/digitacao.ts:14-163`; recibo por `task_started` do rollout | nada (o app-server elimina o Enter duplo) | 0 |
| Altura do terminal | PTY e emulador de 120x200 no Claude, para a caixa de composição caber inteira na janela que o runner lê | funciona | `runner/src/sessao/constantes.ts` (`linhasDoTerminal`): 200 linhas no Claude, 40 no Codex. No Codex a caixa rola por dentro e não estoura, e a janela maior só faria a leitura de tela enxergar coisa antiga demais | nada | 0 |
| Ocioso e ocupado | hooks do `--settings` | funciona | `runner/src/sessao/vigias.ts:282-326`, `codex-rollout.ts:172-185` | nada | 0 |
| Esperando resposta (pergunta ou permissão) | `PermissionRequest`, `Notification` e `AskUserQuestion` | não funciona | `runner/src/sessao.ts:472,506` (`PERMISSAO_SO_CLAUDE`, `PERGUNTA_SO_CLAUDE` = 501) | app-server: `item/tool/requestUserInput` e `item/*/requestApproval` | na linha do app-server |
| Medidor de uso do plano | `statusLine` com `rate_limits` | funciona | `runner/src/uso.ts:121-147`; rollout traz `used_percent`, `window_minutes`, `resets_at` | nada | 0 |
| Retomar após reinício | `--session-id` + `--resume` | funciona | `codex resume <uuid>`; id descoberto no rollout (`vigias.ts:293-304`) | o app-server devolve o id no `thread/start`, sem corrida | na linha do app-server |
| Login assistido | `claude auth login` pelo painel | funciona | `codex login --device-auth` (`provedores/login.ts`, `codex.ts:318-340`) | nada; o PR #86 (Conectar conta) já trata o `provedor` | 0 |
| Login expirado | erro sintético no transcript + vigia de `.credentials.json` | funciona | `runner/src/provedores/codex-rollout.ts` (`erroDeTurnoDoRollout`, `erroDeLoginDoCodex`), `runner/src/sessao/vigias.ts` (`aoErroDeTurno`), `runner/src/sessao/login.ts` (`arquivoDaCredencial` escolhe `auth.json` no Codex); testes `Codex login expirado:` em `sessao-codex.test.ts` e `erro de fim de turno` em `codex-motor.test.ts` | nada. O `task_complete` com `error.codex_error_info` `unauthorized` (ou 401/refresh token quando a categoria é `other`), posterior ao `auth.json`, põe o agente em `errored` com `runner:login-expirado`; o `auth.json` regravado reinicia com `codex resume <id>`. Limite de uso e sobrecarga não contam como login (limite de uso do Codex segue sem estado próprio) | 0 |
| Compactação manual | `/compact`, recibo pelo `PreCompact` | parcial | `/compact` funciona; `digitacao.ts:154-157` espera recibo do `PreCompact`, que não vem | recibo pelo registro `compacted` do rollout ou por `thread/compact/start` | 0,25 |
| Sessão leve (conectores do claude.ai, plugins sincronizados e ferramentas nativas tiradas do contexto) | `conectoresClaudeAi`, `pluginsSincronizados` e `ferramentasDesligadas` no `runner.json`, viram `deniedMcpServers`, `enabledPlugins` (ou `syncClaudeAiPlugins: false` para lista vazia) e `permissions.deny` no settings do spawn (`runner/src/sessao/sessao-leve.ts`) | não se aplica | o Codex não tem conectores do claude.ai nem plugins sincronizados, e a lista de MCP dele já é explícita (`mcp-codex.ts`); o runner ignora as três chaves no motor Codex, e `dgclaw agente sessao-leve` grava para qualquer agente (valem quando ele abrir uma sessão Claude) | exceção de motor: nada a fazer | 0 (exceção) |
| Resumo objetivo na compactação | segundo hook `PreCompact` que faz `cat` de `templates/resumo-compactacao.txt` (lido direto da aplicação) | não se aplica | exceção: o Codex usa o resumo padrão dele (na compactação remota da assinatura, o `compact_prompt` nem é aplicado no Codex 0.167.1 da imagem) | caminho alternativo: a `working-memory.md` e o `MEMORY.md` carregam o essencial depois da compactação | 0 (exceção) |
| `/compact` recusado ("Not enough messages to compact.") | o CLI manda só o `PreCompact`; o runner acha a recusa no transcript (`system/local_command` com `commandRun.command` = `compact`, sem `compact_boundary` depois) e volta para idle só com a recusa confirmada (`runner/src/sessao/vigias.ts`, `conferirCompactSemFim`); sem prova, o aviso de fila parada do watchdog cobre | não se aplica | o Codex não manda `PreCompact`, então o agente não entra no estado "hook:PreCompact" que travava | exceção de motor: nada a fazer enquanto o motor Codex não tiver recibo de compactação (linha acima) | 0 (exceção) |
| Enter conferido do injetor (rotinas por TIOCSTI/tmux) | `scripts/_lib/inject.py` (`enter_conferido`) confere no transcript do Claude (`live_transcript`) que a mensagem digitada saiu e avisa no log quando a sessão não reagiu | não se aplica | os modos tiocsti e tmux acham a sessão `--channels` do Claude Code; o agente Codex recebe rotinas pelo runner (modo bunker), cujo envio tem recibo próprio (`task_started`, linha "Envio de mensagem e fila") | exceção de motor: o leitor já reconhece `user_message` do rollout, então basta `live_transcript` devolver o rollout se um dia houver Codex em tmux | 0 (exceção) |
| Aviso de compactação na conversa | `compact_boundary` no transcript | não funciona | `web/lib/thread.js:47-58`; `web/lib/rollout.js` não trata compactação | traduzir o registro `compacted` em `AVISO_COMPACTANDO`/`AVISO_COMPACTADA` | 0,25 |
| Codex por app-server | (não se aplica) | não existe | o motor Codex digita no PTY e lê o rollout (`codex.ts`, `codex-rollout.ts`) | motor novo por JSON-RPC: eventos estruturados, aprovações, id sem corrida, compactação com evento | 1,5 |
| Subagentes | ferramenta Task | parcial | `templates/ambiente/agente.md:82-85` manda usar card | o Codex tem `multi_agent` estável; testar e documentar no `agente.md` | 0,25 |
| Modelo do subagente pelo trabalho (`dgclaw-leitor` em Haiku para leitura em volume, Sonnet para escrita e código) | o runner abre as sessões dos agentes de trabalho com `--agents` (`dgclaw-leitor`: só `Read`, `Grep` e `Glob`, `runner/src/provedores/claude.ts`); a regra está em `docs/AGENTE-REFERENCIA.md` ("Trabalho longo e custo") | exceção registrada | o Codex não tem os modelos Haiku e Sonnet nem recebe `--agents`; nele o próprio agente faz a leitura em volume, e em tarefa longa é o Codex do card | nada hoje: se o `multi_agent` do Codex aceitar modelo mais barato e lista de ferramentas por subagente, a regra ganha o equivalente | 0 (exceção) |
| Subagente em segundo plano e a fila | os hooks `PreToolUse` e `PostToolUse` de dentro do subagente trazem `agent_id` e `agent_type`; o runner os ignora para o status (`runner/src/sessao/eventos.ts`), e os hooks `SubagentStart` e `SubagentStop` (registrados só no Claude, em `configuracao.ts`) abrem e encerram o rastreio de `subagentesAtivos` (com validade de 2 horas sem sinal), que impede suspender o card com subagente em andamento | exceção registrada | o status do Codex vem do rollout e dos eventos do app, não dos hooks do Claude; `runner/src/sessao/eventos.ts` só filtra o que chega com `subagentId`, e nenhum evento do Codex chega assim | nada hoje: se o `multi_agent` do Codex passar a deixar a sessão principal em `working` depois do fim do turno, o caminho é marcar no rollout o que pertence ao subagente e filtrar do mesmo jeito | 0 (exceção) |
| Convite de primeira vez na frente da caixa | o settings por sessão traz `tui: "default"` (`runner/src/sessao/configuracao.ts`), e com `tui` definido o Claude Code 2.1.296 não abre o convite "Try the new fullscreen renderer?" | exceção registrada | o Codex não tem convite desse formato. O convite "Teach auto mode about your environment?" do Claude fica fora: aparece no meio da sessão e cai no caminho seguro de não digitar numa tela que o runner não reconhece | nada hoje | 0 (exceção) |
| Busca na web | WebSearch nativo | parcial | `codex --search` existe; não está nos argumentos do runner | ligar `-c web_search="live"` no motor Codex | 0,1 |
| Botão Parar (um Esc no terminal) | `POST /api/agents/<id>/interromper` escreve o byte Esc no PTY; interrompe o turno, mata a ferramenta Bash em primeiro plano e mostra "Interrupted" | funciona (18/11) | testado no Codex 0.169.0 num tmux, em pasta vazia: com o comando `sleep 40` rodando a tela mostrava "Working (11s • esc to interrupt)"; depois de UM Esc apareceu "■ Conversation interrupted - use /feedback if something went wrong", o comando ficou como "1 background terminal running" (continua em segundo plano) e a mensagem seguinte entrou normal e foi respondida. O runner escreve o mesmo Esc nos dois motores (`runner/src/sessao.ts`, `interromper`) e a volta ao ocioso depois do Esc usa a detecção normal de fim de turno de cada motor: no Claude, o registro "[Request interrupted by user]" (ou "... for tool use]") no fim do transcript, reconhecido com o terminal quieto; no Codex, `turn_aborted`/`task_aborted` no rollout, tratado como `task_complete`. No Codex real só se confirmou o texto da tela e que a mensagem seguinte entra normal; o registro `turn_aborted` no rollout real depois de um Esc não foi conferido | nada | 0 |

### Hooks, memória e skills

| Recurso | No Claude | No Codex hoje | Prova | Como fazer no Codex | Horas |
| --- | --- | --- | --- | --- | --- |
| Recall de memória a cada mensagem | hook `UserPromptSubmit` (`hooks/memory-recall.sh`) | funciona (07/11) | `runner/src/provedores/codex-hooks.ts` grava o hook nativo; `dispatch.ts user-prompt` com o stdin do Codex devolveu `MEMORIA RELACIONADA ... ABACAXI-7731`; num turno real do `codex exec` o hook rodou (`hook: UserPromptSubmit Completed`) | feito: `CODEX_HOME/hooks.json` + `[hooks.state]` no `config.toml` | 0 (feito) |
| Quadro de avisos | hook `avisos` (`hooks/avisos.py`) | funciona (07/11) | mesmo hook nativo (`avisos` e `avisos-reset`); roda com os mesmos campos (`session_id`, `prompt`), e sai calado sem o retrato local, como no Claude | feito | (incluso) |
| Contexto de início e pós-compactação | hook `SessionStart` (`hooks/session-context.sh`, `avisos-reset`) | funciona (07/11) | turno real: o modelo respondeu o conteúdo da `working-memory.md` sem abrir arquivo; `session-context.sh` lê o `AGENTS.md` (não o `CLAUDE.md`) quando `DGCLAW_MOTOR=codex`, porque o Codex não importa arquivos com `@` | feito (`source` = `compact` aciona `avisos-reset` pelo `matcher` `compact\|clear`; a compactação em si não foi reproduzida num turno real) | (incluso) |
| Fio do Telegram na mensagem | hook `inject-telegram-thread.py` | não se aplica | depende do Telegram | volta junto com a ponte de Telegram | (na ponte) |
| Trava de resposta do chat (devolve o turno que terminou só em texto) | hook `Stop` nativo `trava-resposta.mjs` (`runner/src/trava-resposta-source.ts`, instalado em `escreverSettings`), só nos agentes Claude | não funciona | `runner/src/provedores/codex.ts:173` ignora `stopHooks`; o hook `Stop` do Codex exige confiança por hook e o runner hoje não instala um `Stop` bloqueante lá | exceção registrada: no Codex vale a regra do canal na identidade (`bin/dgclaw`, `regra_canal_dgchat`, e `templates/ambiente/agente.md`), que manda responder pela tool `mcp__dgchat__reply`; instalar um `Stop` bloqueante no `hooks.json` com a confiança resolvida é o caminho se a falha aparecer no Codex | 0 (exceção) |
| Trava da conversa (nega comando em primeiro plano que prende a conversa com o dono) | hook `PreToolUse` `trava-conversa.js` (`runner/src/trava-conversa.ts`, compilado no `dist` do runner e referenciado por `escreverSettings`), modo completo na sessão principal e só autorreinício no card | funciona (03/12), com duas diferenças | teste real no Codex 0.169 com confiança (sem `--dangerously-bypass-hook-trust`): `sleep 25` voltou `Command blocked by PreToolUse hook: ...` e o modelo refez; sem `DGCLAW_TRAVA_CONVERSA=1` o mesmo comando rodou | feito: `PreToolUse` com matcher `Bash` no `hooks.json` do agente, mais `[hooks.state]` no `config.toml`. Diferenças: o Codex não tem `run_in_background` nem subagente, então a trava não olha `Agent`/`Task` nem timeout, e a saída é "abra um card"; e como o `hooks.json` é do agente inteiro, o hook o modo de cada sessão vem de `DGCLAW_TRAVA_CONVERSA` (`1` na principal, `reinicio` no card) | 0 (feito) |
| Skills do DG Claw | link em `~/.claude/skills` (`scripts/biblioteca-links.py`) | funciona como no Claude (29/12) | `~/.agents/skills` é um atalho para a pasta do Claude; no Codex 0.167.1 da imagem, com um servidor de modelo falso, o catálogo da sessão passou de 0 para 15 skills e a leitura do `SKILL.md` funcionou | feito. Nos dois motores, `memory` e `report` ainda procuram os programas nos lugares da versão antiga (`docs/ERROS.md`, 2026-12-29) | 0 |
| Comandos `/dgclaw:*` | namespace do plugin | exclusivo Anthropic | o Codex não tem plugin com namespace de comandos | a skill nativa cobre o mesmo uso (o agente chama a skill pelo nome) | (nas skills) |
| Leitura da conversa (`thread_log`) | transcript JSONL | funciona | `scripts/_lib/thread_log.py:279-281,510`; `test_thread_log_rollout.py` 23/23 verdes | nada | 0 |
| Lista de conversas (working memory, FTS, reflexão) | `glob("*.jsonl")` em `~/.claude/projects` | parcial | `build-working-memory.py:436`, `conversas_fts.py:380`, `reflection.sh:143` | `listar_sessoes()` em `thread_log.py` incluindo `CODEX_HOME/sessions/**/rollout-*.jsonl` | 0,25 |
| Revisão do aprendizado (garimpo de correções e auditoria de skills) | transcript do Claude e índice de conversas | funciona (teste com rollout falso; falta o teste num agente real com o Codex) | `scripts/memory_index/revisar_aprendizado.py` lê os `rollout-*.jsonl` direto (sem depender do índice), só os do workspace, inclusive nas casas por sessão do modo API, e confere a ligação em `.agents/skills`; `scripts/_lib/test_revisar_aprendizado.py` | o índice de conversas ainda não guarda o Codex (linha acima), então a revisão alcança só o que está no disco. O Telegram fica sempre de fora, nos dois motores, e cada motor só revisa os registros dele (`--motor`, decidido pelo `emUso` que o runner informa). No Claude a rotina é uma chamada separada ao Haiku; no Codex não há chamada barata pronta, e ela vira o passo 10 da reflexão, com o modelo do agente | 0 |
| Memória semântica (índice) | arquivos `.md` + embedder | funciona | `scripts/memory_index/reindex.py`, `embedder.py` não dependem do motor | nada | 0 |
| Auto-compact | Compactação nativa do CLI, ligada pelo runner em toda sessão (agente, Admin e card): Claude com `CLAUDE_CODE_AUTO_COMPACT_WINDOW=183000`, Codex com `-c model_auto_compact_token_limit=150000`; os dois compactam perto de 150 mil tokens | funciona (equivalente) | `runner/src/provedores/auto-compactacao.ts`, `claude.ts` e `codex.ts` (`preparar`). `DGCLAW_AUTO_COMPACTACAO_TOKENS` ajusta (70000 a 1000000) ou desliga ("0"/"off"); a escolha do dono vence nos dois (janela ou `DISABLE_AUTO_COMPACT` no Claude, `model_auto_compact_token_limit` na raiz do `config.toml` no Codex). O timer `auto-compact.py` (só Claude, só nos containers) continua como rede de segurança e segue sem funcionar no Codex ("sem usage, no-op") | nada | 0 |
| Watchdog (turno travado) | transcript do Claude | parcial | `scripts/watchdog.py:114-118,328-340` | `ultimo_turno_epoch` ler o rollout | 0,25 |
| Watchdog (fila parada) | estado do card no runner (`naFila`, `updatedAt`, `status`) + transcript mudo | não funciona (só Claude) | `scripts/watchdog.py` (`fila_parada`); o card do runner é igual nos dois motores. No Codex o `ultimo_turno_epoch` não lê o rollout (linha acima), então o watchdog não reinicia em nenhum dos motores: só avisa o dono uma vez por ocorrência e grava `so_observou` no `saude.json`. O aviso exige o transcript do Claude medido e mudo: no Codex (ou sem medição) não há aviso, porque um turno que só escreve texto não renova o card e o aviso sairia com o agente trabalhando | a mesma da linha acima | (na linha acima) |
| Fila travada (agente ocioso com mensagem esperando) | runner publica `filaTravada` no card; `watchdog.py` e o painel leem dali | funciona | `runner/src/sessao/fila-travada.ts` e a escada de `scripts/watchdog.py` (`cuidar_do_travamento`) não dependem do transcript. As larguras de emoji (`larguras.ts`) e o aviso de caractere invisível são só do Claude: o emulador do Codex segue com a tabela padrão, que é a usada para conferir a caixa dele hoje | nada | 0 |
| Escada de recuperação (reiniciar, provar, conversa nova, pedir ajuda) | `ultimaRespostaEm`, `ultimaSaidaEm`, `tamanhoDaConversa` e as travas de `/reiniciar` e `/revive`, todos do runner | funciona | a prova é o fim normal de um turno, que o runner conhece nos dois motores (`Stop` e transcript no Claude, `task_complete` sem erro no rollout do Codex). Exceção: o sinal `sem_resposta` vem do `saude_sessao.py`, que só lê o transcript do Claude; no Codex, a fila travada e o terminal mudo cobrem o caso | nada | 0 |
| Saúde e modo seguro | `saude_sessao.py` + `claude auth status` | não funciona | `scripts/_lib/saude_sessao.py:251-275,561-651` | ramo de rollout e login pelo `codex login status` (já em `conferido.ts`) | 0,5 |
| Aviso de erro do sistema ao dono (login, assinatura, limite, 5xx) | linha sintética `isApiErrorMessage` no transcript, lida por `saude_sessao.py` e avisada pelo `watchdog.py`; o runner devolve o agente a idle quando o terminal cala (`erroDeSistemaNoFimDoTranscript`) | não funciona | O Codex não grava `isApiErrorMessage`. O erro de fim de turno fica em `task_complete.error.codex_error_info` do rollout (`erroDeTurnoDoRollout`, que o runner já lê só para o login), e o `saude_sessao.py` não lê rollout (linha "Saúde e modo seguro"), então o watchdog não enxerga limite nem sobrecarga do Codex | o `saude_sessao.py` ler o rollout e mapear `usage_limit_exceeded`, `server_overloaded` e `unauthorized` para limite, sobrecarga e login. Até lá o login expirado do Codex segue marcando `errored` no runner (linha "Login expirado") e limite e sobrecarga ficam sem aviso ao dono | 0,5 |
| Aviso da equipe (agente retido fora do ar) | `web/lib/vigia-saude-retida.js` lê o `saude.json` | parcial | lê o mesmo `saude.json` da linha acima, então no Codex só funciona até onde ele funciona; o tipo `vigia_parado` (container parado, vigia sem conferir há mais de 30 min) pega os dois motores; texto troca Claude por Codex (`web/test/vigia-saude-retida.test.js`) | o mesmo da linha "Saúde e modo seguro" (ramo de rollout e `codex login status`); até lá o caminho alternativo é o `vigia_parado` | 0 |

### Canais e integrações

| Recurso | No Claude | No Codex hoje | Prova | Como fazer no Codex | Horas |
| --- | --- | --- | --- | --- | --- |
| Painel (DG Chat) | MCP `dgchat` | funciona | `runner/src/provedores/mcp-codex.ts:93-180`; `web/lib/rollout.js:229` | nada | 0 |
| WhatsApp | ponte própria + MCP `whatsapp_*` | funciona (sem teste ao vivo) | `docs/CANAL-WHATSAPP.md:236`; `scripts/dgchat-mcp/server.mjs:150-170` | teste ao vivo num agente Codex | 0,1 |
| Telegram | `--channels plugin:telegram@claude-plugins-official` | exclusivo Anthropic | `codex.ts:221` ignora `--channels` | ponte própria no molde do WhatsApp (Bot API, `/input`, MCP `telegram_reply`); serve aos dois motores | 1,25 |
| Gmail, Agenda e Drive | conectores do claude.ai | exclusivo Anthropic | `docs/GMAIL-NO-AGENTE.md:15-30` | MCP próprio com OAuth do dono, só leitura e rascunho; a trava vira `enabled_tools` do MCP no Codex | 2 + espera do OAuth do Google |
| Trava do Gmail (`deny`) | `permissions.deny` em `.claude/settings.local.json` | não se aplica hoje | `scripts/gmail-permissao.sh:44`; `codex.ts:219` ignora `denyTools` | `mcp_servers.<n>.enabled_tools`/`disabled_tools` do Codex | (no MCP do Gmail) |
| Prova de resposta do `dgclaw implantacao verificar` | card descartável no provedor do agente | funciona | `lib/implantacao.sh`; `tests/cli/implantacao.sh` (stubs nos dois motores) | nada: o card usa o provedor, a forma de pagar e o modelo que o agente usa de verdade (o `provedor.json` da sessão principal ou o config do `runner.json`); o login da assinatura é conferido com `claude auth status --json` ou `codex login status`, e fora da assinatura (API, token) o login fica INCONCLUSIVO e a prova de resposta decide | 0 |
| Cofre no shell do agente | variáveis do PTY | funciona | teste de 06/11: `FOO_API_KEY` e `BAR_SECRET` chegaram ao `env` do shell | nada | 0 |
| Cofre nos MCPs | o Claude repassa o ambiente | parcial | o Codex não repassa; `mcp-codex.ts:133-143` só leva `DGCHAT_*` e o `env` literal | campo `envDoCofre` no `mcpConfig`, ou `mcp_servers.<n>.env_vars` (aceito no 0.163) | 0,25 |
| Cofre na conversa | bloco `dgcofre` | funciona | `templates/AGENTS.md.tmpl:179` | nada | 0 |
| Cards em outro provedor | `bin/dgclaw-card` | funciona, com a opção do dono | `bin/dgclaw-card:178,192-216` | nada no código. No container do agente, com a configuração padrão do Codex, os comandos do card falham até o dono ligar a opção `cards-codex` (desligada por padrão), que dispensa o sandbox interno do Codex (`cardDispensaSandbox`, `runner/src/provedores/codex.ts`; ver `docs/SEGURANCA.md`) | 0 |
| Lembretes | agendador do Web + `/input` | funciona | `web/lib/lembretes.js:207` | nada | 0 |
| Pokes e heartbeat | `inject.py` em modo bunker | funciona | `scripts/_lib/inject.py:442-474,552`; `poke_ledger.py` não depende do motor | nada | 0 |
| Crons headless (reflexão headless, post, comentários, poderes) | `claude --print` | não funciona | `reflection.sh:303-313`, `scripts/cron/dgclaw-post.sh:105`, `dgclaw-comentarios.sh:101` | um `motor-headless` que escolhe `claude -p` ou `codex exec ... </dev/null` | 0,5 |
| Busca do eco do passado (`memory_search.py`, Haiku sem ferramentas e sem MCP) | `claude --print --model haiku` | não funciona | `scripts/memory_index/memory_search.py` (`call_haiku`) | usar o mesmo `motor-headless` dos crons; até lá a busca com Codex cai no termo exato do índice | 0,25 |
| Custos (tokens por mensagem) | `channels-tokens-logger.py` lê o transcript | não funciona | `scripts/channels-tokens-logger.py:76-80,119-136` | ler `token_count` do rollout; na assinatura do ChatGPT não há custo em dólar, só tokens | 0,25 |
| Mesa de tarefas | `dgclaw-mesa` | funciona | `templates/AGENTS.md.tmpl:155` | nada | 0 |
| Pedidos entre agentes | `dgclaw-mesa repasse` pela caixa; recado pelo runner com `injectWhenIdle` | funciona nos dois pelo mesmo caminho; falta o ciclo ao vivo com um agente em cada motor | `bin/dgclaw-mesa`, `templates/ambiente/agente.md`, `docs/PEDIDOS-ENTRE-AGENTES.md` | rodar o ciclo ao vivo | 0 |
| Modo monitor | `dgclaw-monitor` | funciona | `docs/MODO-MONITOR.md:40` | nada | 0 |
| Relatório noturno de uso | `scripts/relatorio-noturno/relatorio.py` lê os transcripts em `<casa>/.claude/projects` | funciona | lê também os rollouts do Codex (`<casa>/.codex/sessions/**/rollout-*.jsonl`, `.plataforma/codex-api/<id>/sessions` e, no Admin, só `<home_host>/.plataforma/codex-api`), junta as duas famílias de registro (`item_completed` e `response_item`) e dá as mesmas métricas nos dois motores; `tests/relatorio-noturno/test_relatorio.py` (`test_e_os_dois_motores_dao_as_mesmas_metricas`) usa a mesma conversa nos dois formatos. O erro de fim de turno (`task_complete.error`) é lido como o runner o lê (`erroDeTurnoDoRollout`); o formato dos testes foi montado de rollout fabricado, sem conferência num erro real | O Admin no Codex autenticado pela assinatura usa a pasta `<codex_home_host>/sessions`, compartilhada com outras sessões do root, e por isso aparece `sem_medida` (`fonte_compartilhada`); só o Admin com chave de API é medido | 0 |
| Modo escondido, voz, anexos, visuais | rodam no Web | funciona | `web/lib/sigilo.js`, `voz.js`, `uploads.js`, `rollout.js:34` (`send_file`) | a seção da lousa já está no `AGENTS.md.tmpl` | 0 |
| Ronda de segurança | lê configs de Claude e Codex | funciona | `seguranca/ronda/ronda.py:986,1141` | nada | 0 |
| Radiografia | texto fixo | funciona | `docs/RADIOGRAFIA.md:117` diz "assinatura do Claude" | texto neutro | 0,05 |

### Exclusivos da Anthropic (limites registrados)

| Recurso | Caminho alternativo no Codex |
| --- | --- |
| Telegram oficial por `--channels` | ponte própria de Telegram pelo runner (Fase 4) |
| Conectores do claude.ai (Gmail, Agenda, Drive e outros) | MCP próprio por serviço; até lá, o que precisa deles fica num agente Claude ou num card Claude |
| Namespace de comandos de plugin (`/dgclaw:x`) | skills nativas do Codex pelo nome |
| `statusLine` | o rollout e o app-server já trazem o uso do plano |
| Diálogo de confiança por `--add-dir` (Claude Code 2.1.326: marcação de `hasTrustDialogAccepted` antes do boot e erro `runner:tela-de-confianca`) | Sem equivalente a fazer: o Codex não pergunta por pasta extra, só tem o menu "Trust this folder?" do cwd, que já é tratado por `telaDeConfiancaDoCodex` e pelo `trust_level` gravado. A correção é específica do Claude porque a pergunta nasce no CLI dele |
| Regras `allow`/`ask`/`deny` por ferramenta | `enabled_tools`/`disabled_tools` por servidor MCP e a política de aprovação do Codex |

## Total

| Fase | O que entra | Horas de agente |
| --- | --- | --- |
| 1. Fundação | `AGENTS.md` de fonte única e `doctor.sh`; skills em `.agents/skills`; hooks nativos do Codex (recall, avisos, `SessionStart`) com a confiança resolvida | 2 |
| 2. Ciclo de vida | `listar_sessoes()`; auto-compact, aviso e recibo de compactação; login expirado; watchdog e saúde | 2 |
| 3. Headless e custos | `motor-headless` para crons e poderes; tokens do rollout; cofre nos MCPs; busca na web; radiografia | 1,25 |
| 4. Telegram | ponte própria, para os dois motores | 1,25 |
| 5. App-server | motor Codex por JSON-RPC, com perguntas e aprovações no painel | 1,5 |
| 6. Google | MCP próprio de Gmail, Agenda e Drive (opcional; senão fica como limite) | 2 |
| **Total** | | **10 h** (8 h sem a Fase 6) |

Fora do tempo de agente: o teste ao vivo num agente Codex de verdade a cada fase, a aprovação do
Danilo do desenho, e, na Fase 6, a configuração e a verificação do app OAuth no Google, que pode
levar dias.

## Ordem recomendada

1. **Fundação primeiro**, porque é a que o dono sente: com o `AGENTS.md` completo, as skills e os
   hooks nativos, o agente no Codex já lembra, lê o quadro de avisos e conhece as ferramentas.
2. **Ciclo de vida** em seguida, porque hoje um Codex pode estourar o contexto sem aviso e ficar
   parado com o login vencido sem ninguém saber.
3. **Headless e custos**, que são trocas pequenas e mecânicas.
4. **Telegram**, que é trabalho novo mas segue um molde que já existe (WhatsApp).
5. **App-server**, que troca a base do motor. Fica depois das outras para não misturar duas
   mudanças grandes, e porque o PTY atual já funciona.
6. **Google** só se o Danilo quiser; o caminho barato é deixar registrado como limite.

## Riscos

1. **A confiança dos hooks do Codex.** Hook sem confiança não roda, e isso é uma proteção que o
   DG Claw tem de manter. A única saída aceita é dar confiança explícita só aos hooks que o próprio
   DG Claw distribui e revisa: gravar o hash de cada um no `config.toml` do `CODEX_HOME` do agente
   na instalação e na atualização. **`--dangerously-bypass-hook-trust` não pode ser usado**, nem no
   container: com ele, um `.codex/hooks.json` que chegue num repositório clonado ou numa pasta de
   terceiro roda comandos sozinho no começo da sessão, sem o modelo precisar aceitar nada, e leva as
   credenciais e os arquivos do container. Hooks de projetos externos continuam bloqueados. No
   **Admin, que roda como root**, vale o mesmo, e o arquivo de hooks do DG Claw tem de ser de root e
   ficar fora de qualquer pasta em que um agente escreva. A Fase 1 só fecha com um teste que põe um
   hook externo malicioso num projeto e confere que ele **não** roda.

   **Feito em 07/11 (hooks nativos do Codex).** Onde o Codex 0.163 lê: `<CODEX_HOME>/hooks.json` (fonte
   `user`); a chave de cada hook é `<caminho do hooks.json>:<evento em snake_case>:<grupo>:<posição>`.
   A confiança mora no `config.toml`, em `[hooks.state."<chave>"]` com `trusted_hash = "sha256:..."`,
   e o hash é o sha256 do JSON compacto, de chaves ordenadas, de `{event_name, matcher, hooks:[{type,
   command, timeout, async:false}]}` (conferido contra o `currentHash` do `hooks/list` do app-server).
   O runner (`runner/src/provedores/codex-hooks.ts`, chamado em `preparar` do motor Codex) mescla no
   `hooks.json` os hooks do DG Claw (`dispatch.ts session-start`, `avisos-reset`, `user-prompt`,
   `avisos`, com os timeouts do `hooks/hooks.json`) mais um hook fixo, `hooks/prompt-hooks-sessao.py`,
   que roda os `promptHooks` da sessão. O conjunto sai só de dados do runner e é igual para todas as
   sessões do agente; o que já estava no arquivo e tem a marca do DG Claw mas não é um desses
   comandos é descartado, e a pessoa mantém os hooks dela, sem confiança nossa. Os `promptHooks` de
   cada sessão ficam em `<pasta de estado do runner>/prompt-hooks/<id da sessão>.json` (0600, gravado
   no preparo; o id só aceita letras, números, `_` e `-`), e o despachante os lê pelo
   `DGCLAW_SESSAO_ID` que o runner põe no ambiente do Codex. A confiança é gravada SÓ para esses
   comandos, regravando o hash quando o conteúdo muda; a leitura e a gravação rodam sob uma trava de
   pasta e, sem a trava, nada é gravado. O plugin é achado a partir do
   próprio runner (`/opt/dgclaw/app`, da imagem, de root), nunca em `.dgclaw/plugin`, que o agente
   escreve. Nada passa `--dangerously-bypass-hook-trust`. Prova: `hooks/list` mostra os cinco como
   `trusted`; um turno real com `.codex/hooks.json` malicioso no projeto (pasta confiada) não
   executou o hook externo (ele fica `untrusted`), e o teste `codex-hooks.test.ts` repete isso com o
   codex real. No Admin o arquivo é o `/root/.codex/hooks.json`, de root; atalho no lugar do arquivo
   é recusado. Fica de fora: a prova de uma compactação real (só o `source=compact` simulado) e o
   hook `post-tool` do fio do Telegram (depende da ponte).
2. **O Codex muda toda semana.** Hooks, skills e app-server são recentes, e o protocolo do
   app-server muda de versão em versão. Fixar a versão testada no instalador e o `doctor` avisar
   quando sair dela.
3. **O `notify` não disparou no `codex exec` nem no app-server** no teste de 06/11. O runner usa o
   `notify` na tela interativa, onde ele é documentado, e tem o rollout como segunda fonte. Com o
   app-server, o `turn/completed` substitui os dois.
4. **`codex exec` pendura sem stdin fechado** ("Reading additional input from stdin"). Todo script
   headless tem de chamar com `</dev/null`.
5. **Duas fontes de instrução.** O Codex lê o `AGENTS.md` e usa o `CLAUDE.md` só quando não existe
   `AGENTS.md` na pasta (`project_doc_fallback_filenames`). Por isso os dois saem de uma fonte só
   (`scripts/gerar-instrucoes.sh`); antes, escritos à mão, eles divergiram (218 contra 288 linhas).
6. **Prova de campo.** A maior parte das linhas "funciona" vem do código e de testes com rollouts
   fabricados. Cada fase só fecha depois de rodar num agente Codex de verdade.
7. **Gmail sem trava equivalente.** Um MCP próprio de Gmail só pode ser liberado com a lista de
   ferramentas restrita a leitura e rascunho; sem isso o agente poderia mandar e-mail sozinho.

## Como registrar uma exceção nova

Quando um PR depender de algo que só o Claude Code tem e o equivalente no Codex não couber nele,
acrescente uma linha na tabela da seção certa com o estado, a prova (arquivo:linha) e o caminho
alternativo, e cite esta página no corpo do PR. O item "Testado no Codex" do checklist só se marca
depois de rodar de verdade com o Codex.
