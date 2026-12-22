# runner

> Copiado do `apps/agent-runner` do DG AI Bunker em 12/10/2026 (retrato de 09/10, o que roda em
> produção). As seções sobre provisionar a partir de um card do Bunker e sobre o `agents-server`
> descrevem a origem; no DG Claw quem provisiona é o `dgclaw agente criar` (ver `docs/`).


O processo que **é** um agente entregue. Um por agente, com unidade systemd
própria (`dgclaw-agent-<slug>.service`) e `Restart=always`.

## Por que ele existe

Até 19/08/2026 a sessão viva de um agente entregue a um terceiro era um **card
do `bunker-server`**, ou seja, morava dentro do painel de trabalho do dono. Isso
trouxe três problemas, e os três são do mesmo tipo: o agente do cliente dependia
de uma coisa que não é dele.

1. **Todo restart do painel derrubava os agentes dos clientes.** Eles eram
   filhos daquele processo.
2. **Depois do restart o cofre volta trancado**, e com ele trancado toda a rota
   `/api/agents` responde `VAULT_LOCKED`: nenhum agente sobe, e só o dono
   destranca, com a senha mestra, quando aparecer.
3. **O DG Claw é um produto**, e ele tem que rodar na VPS do cliente, onde não
   existe Bunker nenhum para hospedar card.

O corte do cofre por lista (`AgentConfig.cofre`, commit `bfb08d9`) resolveu o
problema das chaves. Este runner resolve o da execução.

## O desenho

O runner é um **mini-Bunker de um agente só**: ele fala o MESMO protocolo HTTP e
WebSocket que o `bunker-server` fala, no subconjunto que um agente entregue usa.

```
agents-server (:4013) ─┐
painel DG Claw (:830x) ─┼─→ http://127.0.0.1:<porta do agente>  ─→  PTY do claude
rotinas (inject.py)   ─┘         (este processo)
```

Consequência prática, e o motivo da escolha: **quem consome não mudou de
vocabulário, só de endereço**. O `agents-server` reaproveita o mesmo
`BunkerClient`; o painel muda uma linha do `config.json` (`bunkerUrl`); as
rotinas mudam uma linha do `config.sh` (`DGCLAW_BUNKER_URL`).

### O que ele implementa

| Rota | Para quê |
|---|---|
| `GET /api/agents` | a lista (com um item só) |
| `GET /api/agents/:id` | o estado, mais `codexHome` (só leitura): o CODEX_HOME do último spawn, para ler o rollout do disco; `null` no Claude e antes do primeiro spawn |
| `POST /api/agents/:id/input` | digitar (`submit`, `injectWhenIdle`) |
| `POST /api/agents/:id/resume` | acordar o terminal caído, MESMA conversa |
| `POST /api/agents/:id/revive` | conversa nova, guardando a anterior |
| `POST /api/agents/:id/pausar` | só a principal, com a `revisao` do card e a trava do vigia presa: para o terminal, põe a conversa em quarentena e segura qualquer reabertura enquanto o vigia grava o modo seguro |
| `DELETE /api/agents/:id/remove` | encerra o terminal (não apaga nada do disco) |
| `GET /api/agents/:id/conversation` | as últimas mensagens |
| `POST /api/agent-hook` | o hook de status, chamado pelo próprio agente |
| `POST /api/agent-uso` | o `statusLine` do Claude manda aqui o `rate_limits` (nonce do spawn, sem Bearer) |
| `GET /api/agents/:id/uso` | o uso da assinatura (janela de 5 horas e semanal), ver "Uso da assinatura" |
| `GET /api/saude` | está de pé? tem PTY? em que sessão? |
| `ws://.../ws` | `full_sync`, `agent_update`, `terminal_data`, `terminal_input` |

### O que ele NÃO tem, de propósito

Cofre, criação de agente, projetos, worktree, board, handoff. Tudo isso é
do Bunker. Rota que não existe responde 404 **com o motivo**, não com 500.

## Sessões paralelas

Além da principal (a conversa do cliente, que sobe no boot, nunca dorme e nunca é
barrada), o descritor pode declarar sessões paralelas: outras conversas do MESMO
agente (mesma casa, mesmo HOME, mesmo login), cada uma com PTY, sessionId, nonce,
settings de hooks e `runner-state.json` próprios
(`<pasta do descritor>/sessoes/<id>/runner-state.json`). A primeira é a de
`bastidores`: o canto escondido onde o dono conserta coisas. Tudo passa pela
MESMA porta (o container publica uma só).

Modo de permissão: a principal roda em `bypassPermissions` (obrigatório) e toda sessão
paralela sobe em `auto`, sem herdar da principal e sem campo para mudar isso. Os pedidos
de permissão da paralela aparecem na tela pelo cartão de permissão
(`web/docs/TRILHA-E-PERMISSAO.md`). No Codex, `auto` vira `--ask-for-approval on-request`.

Campos novos do `runner.json`, todos opcionais: `chatPrincipal` (padrão
`c_<slug>`), `notasPrincipal` (padrão `.plataforma/bastidores/notas.jsonl`),
`capacidade { gbPorSessao = 0.4, reservaGb, avisoFaltando = 0 }`, `config.promptHooks`
(comandos extras do UserPromptSubmit) e `sessoes[] { id, tipo, chat, slug?,
identidade?[], ociosoMinutos = 20, envExtra?, allowTools?, promptHooks? }`. Sessão
inválida é registrada no log e pulada; a principal sobe do mesmo jeito. Sem
`sessoes`, o runner se comporta como antes.

Rotas: as de sempre valem por id (`/api/agents/<id>/...`). Novas:
`GET /api/agents?todas=1` (todas, com o campo `sessao`), `POST /api/agents/<id>/suspend`
(só paralelas; na principal responde 409 `PRINCIPAL_NAO_SUSPENDE`),
`GET /api/capacidade`, e `ws://.../ws?sessao=<id>`. `/ws` sem parâmetro continua
vendo só a principal. Um `POST /input` para paralela dormindo a acorda e enfileira o
texto (202 `acordando:true`).

Capacidade: o teto de conversas acordadas vem do limite de memória do container
(`memory.max` do cgroup, com 25% de reserva) ou, fora de container, do
`MemAvailable` do host (reserva de 2 GB). Sem vaga, a paralela não acorda: 503
`SEM_CAPACIDADE` e o texto NÃO é guardado. Perto do teto (ou numa recusa) o runner
anota um aviso no arquivo de notas da principal, no máximo a cada 30 min.

Suspensão: a cada 60 s, paralela em `idle`, com fila vazia e parada além de
`ociosoMinutos`, é suspensa (`resumable`; a conversa continua no disco e o próximo
input a acorda com `--resume`). `working`, `waiting_input` e `spawning` nunca são
suspensas. A fila de ocioso agora é FIFO (antes o segundo texto apagava o primeiro).

Pedido sem recibo: um texto da fila só conta como entregue quando o CLI confirma que o aceitou
(`UserPromptSubmit` no Claude, `task_started` do rollout no Codex). A fila solta no máximo um texto
sem recibo por vez: enquanto houver um digitado sem confirmação, o próximo espera. Antes da primeira
escrita no terminal o item é gravado no arquivo da fila com `digitado: true`; se a gravação falhar
(disco cheio, por exemplo), nada é digitado, o item volta para a frente da fila e o log diz o arquivo e
o que fazer. A gravação só conta como feita depois do `fsync` do temporário, do `rename` e do `fsync` da
pasta, e o arquivo é escrito com `versao: 2` (a leitura aceita 1 e 2; um item vindo da versão 1 não tem
`digitado` nem `incerto`, e um runner antigo, que só aceita 1, recusa o arquivo em vez de executar um pedido
incerto). O pedido que está digitado sem recibo, o comando de barra à espera do recibo e os que esperam na
fila aparecem juntos (sem repetir) em `naFila` e em `naFilaTotal`, só com os metadados que o painel já recebia.

Comando de barra (`/compact`, `/clear`) também é gravado como `digitado` antes de ser digitado, mas não
entra em `semRecibo` (não dispara `UserPromptSubmit`). Ele fica em `barraPendente`, no arquivo da fila e ligado
à vigia do Enter, até o recibo próprio (o `PreCompact` do `/compact`) ou até ser retido como incerto; o `finally`
do envio não o apaga enquanto a vigia estiver armada. Comando de barra sem recibo próprio (`/clear`) conta como
consumido quando a caixa aparece vazia depois do Enter. Enquanto houver um comando de barra pendente, a fila não
digita outro texto.

O recibo só tira o pendente da frente se o Enter dele já foi escrito; um recibo que chega antes é de outro
turno. Confirmar o recibo não solta a fila: o próximo texto só sai no próximo idle, depois que o turno
começou e terminou.

Cada envio de texto recebe o item dele explicitamente (a rotina do Enter não consulta um campo global da
sessão para saber de quem é o Enter), e os envios de texto de um mesmo terminal são serializados: a fila e o
`POST /input` com `submit: true` não colam um texto no meio do outro. O terminal é capturado no começo do
envio e conferido antes de cada escrita (colagem, tela de confiança, primeiro Enter e repetições): se foi
trocado, o runner para de escrever e retém o pedido.

O Enter só se repete se a tela mostrar que o MESMO texto (o final dele, sem contar quebras de linha e moldura)
continua na caixa de composição. Diálogo (permissão, menu, confiança), tela que não se reconhece ou caixa com
outro texto: nenhum Enter é escrito e o pedido fica retido como incerto, com a digitação do terminal suspensa.
Caixa vazia: o texto saiu dela, então o runner só espera o recibo, sem Enter. Quando a tela pode ter ficado com
um paste colapsado (o TUI troca o texto longo por um marcador), o runner não consegue provar que é o mesmo texto
e também não repete o Enter.

No Claude o terminal tem 120x200 (colunas x linhas) para que a caixa de composição caiba inteira na janela que o runner lê, mesmo com uma mensagem de dezenas de linhas. Num terminal de 40 linhas, a borda de cima e o `❯` saíam da tela no meio da digitação. O Codex continua com 120x40: a caixa dele rola por dentro. A altura sai de `linhasDoTerminal()` em `src/sessao/constantes.ts`, a mesma para o PTY e o emulador.

Um item digitado sem recibo NUNCA é digitado de novo sozinho. Terminal que sai, terminal trocado no meio do
envio, retomada que falha, sessão nova, troca de provedor ou de conta, runner reiniciado com item `digitado` no
arquivo, outra escrita no terminal durante a repetição do Enter, caixa que mudou, vigia do Enter esgotada sem
recibo e Claude sem nenhum hook além do prazo de 60 s levam o item para `retidos`, marcado `incerto: true` no
arquivo da fila. Retido não trava os próximos. O log avisa com o id e o tamanho (nunca o texto), diz onde o
texto está guardado e o que fazer: conferir na conversa se o pedido foi executado e, se não foi, reenviá-lo pelo
chat. Passados 60 s do spawn sem nenhum hook, o pedido NÃO é declarado entregue: não existe recibo possível,
então o runner escreve o Enter, espera uma vez e retém o pedido como incerto.

Suspensão da digitação: quando a caixa pode ter texto (rascunho do dono, pedido que ficou na caixa) ou um
diálogo, a digitação automática do terminal fica suspensa. Um recibo NÃO a encerra (pode ser de outro turno).
Ela só acaba quando, num idle, a tela mostra a caixa de composição vazia; enquanto isso o log avisa uma vez e
a fila olha de novo a cada poucos segundos. Um pedido que entra com um item sem recibo ou com a suspensão ativa
recebe o aviso de atraso (`esperou`). O Claude só é tratado como agente sem hooks (sem recibo possível) depois
de 60 s do spawn sem nenhum hook, e a prova de hooks vivos é zerada a cada spawn. A fila não é solta no boot
sem o `SessionStart` ou o prompt na tela (teto de 30 s, com aviso no log). Antes de `--resume`, o runner
confere se o transcript (Claude, na pasta de configuração do motor) ou o rollout (Codex, entregue ao vigia)
do id existe: só a ausência comprovada (ENOENT) sobe direto a sessão nova. Um erro de leitura em uma pasta de
projeto (permissão, link em laço) não interrompe a busca nas outras pastas; só se o arquivo não for achado em
nenhuma o resultado é "inconclusivo" e o `--resume` é mantido, com aviso no log.

## Provedores (Claude e Codex)

Cada sessão (a principal e as paralelas) roda o CLI que o dono escolheu: **Claude Code**
(`claude`) ou **Codex** (`codex`). O que muda de um para o outro mora em `src/provedores/`
(um `Motor` por CLI); o resto da `Sessao` é igual. O catálogo de provedores, formas de pagar
e modelos é `providers/catalogo.json` (caminho por `DGCLAW_CATALOGO`; sem ela, `../providers/`
a partir da pasta do runner).

**Vocabulário.** No painel e no catálogo: `claude`, `codex`. No `runner.json`
(`config.provider`): `local-cli`, `codex-cli`. Forma de pagar (`auth`): `assinatura` (padrão),
`token` (só Claude, `CLAUDE_CODE_OAUTH_TOKEN`) e `api`. `modelo` vazio = o padrão do provedor
(não passa `--model`/`-m`).

**Precedência da escolha** (a primeira válida vence; uma inválida é registrada com o que veio,
de onde, e o que fazer, e cai para a seguinte, sem derrubar a principal):

1. `provedor.json` da sessão (`<pasta de estado>/provedor.json`; paralela em
   `sessoes/<id>/provedor.json`), escrito só pelo runner;
2. `sessoes[].provider/model/auth` no descritor (só paralelas);
3. `config.provider/model/auth` do descritor;
4. padrão: Claude, assinatura, modelo padrão.

**Troca de provedor.** O `runner-state.json` grava `escolha {provedor, auth, modelo}` a cada
spawn. No boot (`subir("retomar")`), se o provedor OU a forma de pagar mudaram, o id guardado
é de outro CLI ou de outra conta e a sessão sobe **nova** (o id antigo vai para
`previousSessionId`). Só o modelo diferente retoma a mesma conversa com a flag nova.

**Ambiente por modo.** Parte do `process.env` (que traz o cofre do agente) mais o `envExtra`:
sai o que for da lista `limpar` do modo escolhido no catálogo, e sai a chave de LLM
**herdada** que não esteja no cofre (`DGCLAW_COFRE_ARQUIVO`, padrão
`/run/dgclaw/cofre/cofre.env`, só os nomes são lidos). A variável do modo (`api`, `token`)
fica. Modo `api`/`token` sem a variável: a sessão vai para `errored` com
`statusReason: "runner:sem-chave"`, o PTY **não** sobe e nunca cai na assinatura; `POST /input`
responde 409 `SEM_CHAVE`. Limitação conhecida: no Codex na assinatura a `OPENAI_API_KEY` sai
(está no `limpar`), mesmo vinda do cofre.

**O que muda no Codex.** Sem hooks do Claude: o status vem do `notify` (`-c notify=[...]`) e
da leitura do rollout (`<CODEX_HOME>/sessions/AAAA/MM/DD/`, a cada 1 s). O id da sessão é
descoberto no rollout (cwd + hora do spawn), e retomar é `codex resume <uuid>`. MCP e
identidade (`developer_instructions`) entram por `-c`. A confiança de pasta também vai por `-c`, mas
o Codex 0.162.1 a ignora na tela "Trust this folder?" (B6, 12/10/2026), então o runner acrescenta
`[projects."<cwd>"]` com `trust_level = "trusted"` ao fim do `<CODEX_HOME>/config.toml` (sem reescrever
o resto) e, por garantia, responde 1 + Enter se essa tela aparecer antes de digitar um texto. O servidor MCP não recebe o ambiente do Codex: cada servidor de comando ganha,
na pasta de hooks, um `.env` (600) e um `.sh` (700) apagados quando o PTY sai. O Enter vai
500 ms depois do texto e é repetido (até 3 vezes) se o rollout não mostrar o turno. Ignorados
com um aviso por spawn: `stopHooks`, `promptHooks`, `allowTools/askTools/denyTools`,
`extraArgs` e `--channels`. Identidade acima de 120 000 bytes: `errored`
(`runner:identidade-grande`), nunca trunca.

**Canal Telegram na principal.** Fonte única: `<casa>/.dgclaw/canais.json` (lista fechada de
campos, `estado_dir` tem que ficar dentro de `<casa>/.dgclaw/`). Principal Claude com canal
ligado leva `--channels` e `TELEGRAM_STATE_DIR`; todos os outros casos tiram o
`TELEGRAM_BOT_TOKEN`. `POST /api/agents/<id>/reiniciar` para e sobe de novo com `retomar`
(responde 202 `{ok, sessao, modo}`; `modo` é `nova` se o provedor mudou).

### Rotas de provedor

Todas aceitam `?sessao=<id>` (GET/DELETE) ou `sessao` no corpo (POST); sem isso, a principal.
Erro sempre `{success:false, error, howToFix, code}`.

| Rota | Para quê |
|---|---|
| `GET /api/provedor` | escolha efetiva, rótulo, origem, `conferido` (comando do próprio CLI, cache de 60 s, nunca espera mais de 3 s), `login` e, na principal, `canais` |
| `POST /api/provedor` | `{provedor, auth, modelo, reiniciar=true}`: valida pelo catálogo, grava o `provedor.json` e reinicia (conversa nova). Recusa com 400 qualquer corpo com chave ou segredo: a chave vai pelo Cofre do painel |
| `POST /api/provedor/login` | inicia o login assistido (só `assinatura`) num PTY à parte |
| `GET /api/provedor/login` | `{estado, link?, codigoDispositivo?, mensagem?}` |
| `POST /api/provedor/login/codigo` | `{codigo}`: só em `aguardando_codigo` (Claude) |
| `DELETE /api/provedor/login` | cancela |
| `POST /api/agents/<id>/reiniciar` | reinicia o CLI da sessão |
| `POST /api/agents/<id>/interromper` | botão Parar: escreve um único Esc no PTY (o mesmo que apertar Esc no terminal). Corpo ignorado. Trava de 3 s por sessão (dois Esc colados abrem o menu de voltar): `429 MUITO_RAPIDO` com `espereS`. Sem PTY vivo: `409 NO_PTY` (a sessão não é acordada). Sucesso: `{enviado, enviadoEm, statusAntes, provedor}` |
| `POST /api/sessoes` | cria uma sessão paralela em tempo de execução (ver abaixo) |
| `DELETE /api/sessoes/<id>` | remove uma sessão criada por API |

O `conferido` nunca repassa a saída crua do CLI: do `claude auth status --json` só entram
`loggedIn`, `authMethod` e `subscriptionType` (e-mail, orgId e nome da organização são
descartados); do `codex login status` (que escreve no stderr) só se procura a palavra `ChatGPT` ou `API key` (a linha
da API traz um pedaço da chave).

### Login assistido

Claude: `claude auth login` num PTY à parte, com `BROWSER=/bin/true`; o runner lê o link de
autorização (tirando as sequências ANSI e OSC 8), o estado vai de `aguardando_link` para
`aguardando_codigo`, e o painel manda o código colado pela página. Codex:
`codex login --device-auth`; o estado é `aguardando_navegador` com `link` e `codigoDispositivo`.
Um login por vez no runner (outro: 409 `LOGIN_EM_ANDAMENTO`); 15 min sem concluir mata o
processo. Saída 0: `concluido`, o cache da conferência é invalidado e, se a sessão estava
parada por falta de login, ela é trocada por uma limpa na hora. A saída do CLI fica só em
memória e nunca vai para o log (só "login iniciado/concluído/falhou, código de saída N").

### Sessões criadas em tempo de execução

`POST /api/sessoes {id?, tipo="card", titulo?, chat?, provedor, auth?, modelo?, identidade?}`
cria uma paralela sem mexer no `runner.json` (que é só leitura): ela vai para
`<pasta de estado>/sessoes-extras.json` (atômico), passa pela mesma validação das sessões do
descritor, e nasce dormindo (acorda no primeiro `POST /input`, com a mesma regra de capacidade).
`id` padrão `card-<6 hex>`, `chat` padrão `c_<slug>-<id>`. Resposta 201 no formato de
`GET /api/agents/<id>`. `DELETE /api/sessoes/<id>` só vale para as criadas por API (as do
descritor: 409) e a conversa fica no disco. No boot as extras sobem junto, dormindo.

O teto de sessões criadas por API é `RUNNER_MAX_SESSOES_EXTRAS` (inteiro >= 0, padrão 3, lido a cada
criação): a que passa do limite recebe 429 `LIMITE_DE_SESSOES`, com o jeito de liberar vaga
(`DELETE /api/sessoes/<id>` ou `dgclaw-card fechar <id>`); valor inválido cai no 3 e vai para o log.

### Testes

`npm test` (compila e roda `node --test` sobre `dist/**/*.test.js`). Os CLIs falsos ficam em
`test/fixtures/bin/` e vão na frente do PATH; os testes usam chave falsa montada sem o
literal do prefixo real e provam que nenhum valor de chave aparece em log, argv ou resposta HTTP.

## Fila travada

A fila trava quando há pedido esperando, o agente está ocioso e a entrega automática não sai (a tela não mostra a
caixa de composição, há um diálogo, sobrou texto na caixa). `sessao/fila-travada.ts` olha cada terminal a cada 10 s e,
depois de 45 s seguidos assim:

- grava a tela, com os segredos mascarados, em `<pasta de estado>/telas-travadas/` (pasta 0700, arquivo 0600, as 10
  mais novas de cada sessão);
- publica `filaTravada` no card (`GET /api/agents/:id` e WebSocket): `desde`, `motivo`, `maisAntigoEm`, `total`,
  `podeReiniciar` e `captura`. O campo é `null` quando está tudo normal;
- muda o terminal em uma coluna e volta, para o CLI redesenhar a tela. Nenhuma tecla é escrita.

Antes disso a digitação já evita as causas conhecidas: a comparação da caixa ignora o que não se vê (o Claude apaga
caracteres invisíveis no primeiro Enter), a caixa continua válida com o painel de subagentes abaixo dela, o primeiro
Enter espera até 5 s a tela parar de mudar e, depois do Enter, uma tela que não se consegue ler é só relida, sem tecla.

O runner não reinicia nada: quem reinicia é o watchdog ou o painel. Um pedido que com certeza não saiu (texto na
caixa, Enter nunca escrito e nada mais escrito no terminal desde então) volta sozinho para a frente da fila quando um
terminal novo sobe. Os outros retidos continuam sem reenvio.

## Uso da assinatura

O runner guarda quanto da janela de 5 horas e da janela semanal já foi gasto, sem consultar a conta
e sem rede. Duas fontes, as duas só leem o que o próprio CLI já entrega:

- **Claude:** o settings de cada spawn ganha um `statusLine` que chama `runner-uso.mjs` (gravado ao
  lado de `runner-hook.mjs`). O Claude Code (2.1.80 ou mais novo) passa no stdin um JSON que inclui
  `rate_limits.five_hour` e `rate_limits.seven_day`. O handler envia **só** o `rate_limits` (o resto do
  JSON tem caminho e custo e nunca sai do processo), no máximo um POST a cada 15 s (carimbo
  `<id>.uso.carimbo`), sempre sai com 0 e imprime nada. Se o descritor declara um `statusLine` próprio,
  o runner não instala o dele e avisa no log (o Status do painel então mostra "sem dado"). O settings
  do usuário e o do projeto não contam: o `--settings` do spawn ganha deles (conferido em 19/10/2026
  com o Claude Code 2.1.304, que entrega `rate_limits.five_hour` e `seven_day` ao statusLine).
- **Codex:** o vigia do rollout lê os eventos `token_count` com `rate_limits`. Cada janela é
  classificada pela duração (`window_minutes` <= 360 é a de 5 horas, >= 1440 é a semanal), não pela
  posição. Aceita `resets_at` (epoch em segundos) e o antigo `resets_in_seconds` (somado ao horário do
  evento).

Valor fora de 0 a 100, não numérico ou sem horário vira "não medido" (`null`) com um aviso no log;
nunca vira 0. Uma leitura nova substitui as duas janelas de uma vez. O último valor fica em
`uso.json` (modo 600, gravação atômica) e sobrevive a reinício. Medição de outro provedor não vale
depois de uma troca de Claude para Codex.

`GET /api/agents/:id/uso` (com Bearer):

```json
{"ok":true,"uso":{"provedor":"claude",
  "sessao_5h":{"usado_pct":37.5,"zera_em":"2026-10-19T21:40:00.000Z","vencida":false},
  "semanal":null,"plano":null,"medido_em":"2026-10-19T18:02:11.000Z","fonte":"statusline"}}
```

Nunca medido: janelas `null`, `medido_em: null` e um `motivo` em português. Janela cujo `zera_em` já
passou continua com o valor velho e `vencida: true`; quem mostra não deve exibir esse percentual como
atual. `POST /api/agent-uso` é livre de Bearer (o nonce do spawn autentica, como no hook) e responde
401 com `howToFix` se o nonce for de um spawn antigo. Código: `src/uso.ts`, `src/uso-handler-source.ts`.

## Os arquivos de um agente

```
/etc/dgclaw/agents/<slug>.env          o COFRE dele (modo 600). O que está aqui
                                       entra no ambiente do claude, e nada mais.
<casa>/.plataforma/runner.json         o QUE ele é (id, slug, AgentConfig).
                                       Escrito pelo provisionamento; só leitura.
<pasta de estado>/runner-state.json    o que ele VIVEU (sessão atual e anterior,
                                       e a escolha de provedor do último spawn).
                                       Escrito só pelo runner.
<pasta de estado>/runner-hooks/        handler e settings de hook por spawn, e os
                                       arquivos de MCP do Codex (apagados na saída).
<pasta de estado>/provedor.json        a escolha de provedor feita pelo painel.
<pasta de estado>/uso.json             o último uso da assinatura medido (modo 600).
<pasta de estado>/sessoes/<id>/        estado (e provedor.json) das paralelas.
<pasta de estado>/sessoes-extras.json  as sessões criadas por POST /api/sessoes.
<casa>/.dgclaw/canais.json             canais ligados na principal (Telegram).
/var/log/dg-bunker/runner-<slug>.log   o log (RUNNER_LOG_DIR muda a pasta).
```

A **pasta de estado** é `dirname(RUNNER_STATE_FILE)`: tudo o que o runner GRAVA vai
para ela, nunca para a pasta do descritor. No container o descritor fica numa
montagem só leitura (`RUNNER_AGENT_FILE=/etc/dgclaw-runner/runner.json`) e o estado
em `RUNNER_STATE_FILE=/home/agente/.plataforma/runner-state.json`; no Admin (host) as
duas pastas coincidem.

A separação entre `runner.json` e `runner-state.json` não é organização: quem
provisiona reescreve o descritor, e se o `sessionId` morasse lá o agente
perderia a conversa inteira no próximo restart, sem erro nenhum no caminho.

## Provisionar

```bash
node scripts/provisionar-runner.mjs --agente <id do card> --porta 4311
```

Ele lê a configuração REAL do card no Bunker (nunca um chute), escreve os quatro
arquivos e **imprime a ordem da troca**. Não liga nem desliga nada: o card
precisa morrer antes de o runner subir, porque dois processos na mesma sessão
corrompem o transcript, e essa ordem pede uma mão humana.

## Operar

```bash
systemctl status dgclaw-agent-<slug>
journalctl -u dgclaw-agent-<slug> -n 50
curl -s --noproxy '*' 127.0.0.1:<porta>/api/saude
tail -f /var/log/dg-bunker/runner-<slug>.log
```

## Compactação automática nativa (ligada por padrão)

Toda sessão que o runner sobe (agente, Admin e card, Claude e Codex) compacta sozinha perto de 150 mil tokens, pelo
recurso do próprio CLI. No `preparar` de cada motor (`src/provedores/auto-compactacao.ts`):

- **Claude:** `CLAUDE_CODE_AUTO_COMPACT_WINDOW=183000` no ambiente do spawn (a janela efetiva fica em 163000 e o gatilho
  uns 13 mil abaixo). Só entra se o dono não escolheu nada: a variável já definida, `DISABLE_AUTO_COMPACT` ou
  `DISABLE_COMPACT` ligados (como o Claude lê booleanos: `1`, `true`, `yes`, `on`), `autoCompactWindow` diferente de
  `auto` ou `autoCompactEnabled: false` nos `settings.json` (do `CLAUDE_CONFIG_DIR`, de `.claude` no cwd e nos ancestrais até a raiz Git, e o `.local`), ou
  `autoCompactEnabled: false` no `.claude.json` (nele só essa chave conta), ou `--settings`, `--autocompact` ou `--project-config-root` no `extraArgs` do descritor, ou `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` no ambiente da sessão
  (inclusive `envExtra`) ou no bloco `env` dos settings (que também conta com `CLAUDE_CODE_AUTO_COMPACT_WINDOW`).
  As configurações gerenciadas do sistema (`/etc/claude-code/managed-settings.json` e os `*.json` de `managed-settings.d`,
  até 50) também são lidas; pasta ilegível ou com mais de 50 arquivos faz o runner não ajustar. Um `"auto"` explícito em
  `modelSettings.<modelo>` conta como escolha.
  Arquivo que existe e não pôde ser lido (FIFO, diretório, mais de 1 MiB, JSON inválido) também faz o runner não
  ajustar, com aviso no log. Isso porque no Claude Code a variável vence o `autoCompactWindow` dos settings. O runner registra no
  log quando mantém a escolha do dono.
- **Codex:** `-c model_auto_compact_token_limit=150000`, na sessão nova e na retomada. Se o `config.toml` do `CODEX_HOME`
  já tem essa chave (qualquer linha que comece com ela, nua ou entre aspas), ou o `.codex/config.toml` do cwd ou de uma pasta ancestral, ou o `/etc/codex/config.toml`, vale a do
  dono; sem parser de TOML, na dúvida o runner não ajusta.
- **Ajuste:** `DGCLAW_AUTO_COMPACTACAO_TOKENS` no ambiente da sessão (inteiro de 70000 a 1000000; o CLI do Claude tem piso de 100000 na janela). Valor inválido volta ao
  padrão com um aviso no log; `0` ou `off` desliga o ajuste do runner (e, depois de reiniciar a sessão, libera o `/autocompact` interativo do Claude, que a variável bloqueia).

**Limites conhecidos:** os `settings` do projeto são procurados no cwd e nos ancestrais até a raiz do projeto Git (fora de um projeto Git, só no cwd); um worktree git cujos
settings ficam no checkout principal (fora dessas pastas) não é visto. Nesse caso use `DGCLAW_AUTO_COMPACTACAO_TOKENS=off`. A política remota
de uma organização só conta depois que o CLI a guarda em `remote-settings.json`.
Valor de `autoCompactWindow` em qualquer nível dos settings (inclusive `modelSettings.<modelo>`) e `--autocompact` no
`extraArgs` também contam como escolha do dono.

A mudança só vale no próximo reinício da sessão. O `auto-compact.py` descrito abaixo é outro mecanismo (timer, só Claude).

## Auto-compact: como o poke de retomada chega aqui

**Os agentes entregues rodam o timer `auto-compact.py`** (instalado pelo
`scripts/install-timers.sh`, por padrão, com a recuperação automática ligada; a cada 30 min, só com a sessão ociosa e só no Claude). Esta
seção explica como o poke de retomada dele chega aqui, para quem for mexer nisso.

O auto-compact pode compactar **no meio de uma tarefa** (é deliberado, no nível
crítico; é a exceção à regra de só agir com a sessão ociosa), e por isso ele manda um *poke* devolvendo a tarefa à persona. Num
agente do runner esse poke não tem transporte nenhum por conta própria: aqui não
existe Bunker, não existe tmux e o TIOCSTI está morto. Duas coisas resolvem:

### Qual modo NÃO usar: `restart`

```sh
# NÃO faça isto. Ver o porquê abaixo.
DGCLAW_COMPACT_MODE=restart
```

O modo `restart` do auto-compact existe para os agentes cujo launcher sobe
`claude --channels` **sem `--resume`**: lá, derrubar e subir devolve a sessão
history-zero, e é isso que compacta. **No runner essa premissa é falsa.** O boot
chama `subir("retomar")` (`src/index.ts`) e, havendo sessão registrada, monta
`--resume <sessionId>` (`src/sessao.ts`). Confirmado nos processos vivos: os
agentes entregues rodam `claude --resume <id>`, e esses ids são os transcripts
que estão crescendo.

Consequência de ligar `restart` aqui: o terminal do cliente morre e a sessão
volta **com o mesmo contexto**. Custo alto, benefício zero.

O modo conceitualmente certo é o `inject` (mandar um `/compact` de verdade para a
sessão viva). O que fazia o `inject` não servir neste host era só o transporte:
sem TIOCSTI, sem tmux e sem Bunker. Mas o runner **tem** transporte, e melhor que
os três: o `POST /api/agents/:id/input` escreve direto no PTY do qual ele é dono,
e um slash-command digitado no terminal EXECUTA (diferente de mensagem de canal,
que chega como texto). Falta só o lado do plugin aceitar um transporte de host
para o compact, uma env irmã da `DGCLAW_RESUME_POKE_CMD` (algo como
`DGCLAW_INJECT_CMD`), que **ainda não existe**. Enquanto não existir, não há modo
de auto-compact que sirva a um agente do runner.

```sh
# Um agente entregue, na porta dele. O envelope <plataforma recado="..."> é cheio
# de aspas duplas, então usar {text_json}, que já entrega a string JSON escapada.
# Troque <porta> pela porta do runner e <id-do-agente> pelo id do card.
DGCLAW_RESUME_POKE_CMD='curl -sf --noproxy "*" -X POST 127.0.0.1:<porta>/api/agents/<id-do-agente>/input -H "Content-Type: application/json" -d "{\"text\": {text_json}}"'
```

Versão à prova de aspas, que não depende de template de shell (usa a env que o
auto-compact exporta):

```sh
DGCLAW_RESUME_POKE_CMD='jq -n --arg t "$DGCLAW_POKE_TEXT" "{text:\$t}" | curl -sf --noproxy "*" -X POST 127.0.0.1:4311/api/agents/<id>/input -H "Content-Type: application/json" --data-binary @-'
```

Quatro coisas que não podem ser trocadas por engano:

- **`{text_json}`, não `{file}`.** O `{file}` é o caminho de um arquivo de ~30
  linhas em texto puro; mandá-lo com `--data-binary @{file}` põe texto cru onde o
  runner espera JSON.
- **O `-f` do `curl` não é enfeite.** Sem ele o `curl` sai 0 mesmo quando o
  runner devolve 500, e aí o auto-compact entende que entregou, apaga o poke
  pendente e nunca mais tenta. Perdeu o envio uma vez, calou para sempre. Com
  `-f` ele sai diferente de zero, o poke continua pendente e sai no ciclo
  seguinte.
- **NADA de `injectWhenIdle: true` aqui.** Isto estava recomendado e era o
  contrário do certo. A fila de ocioso tem UMA VAGA (`promptQuandoIdle` em
  `sessao.ts`) e cada novo enfileiramento apaga o anterior sem dizer nada: um cron
  que dispare no intervalo atropela o poke, e o `curl` devolve 200 do mesmo jeito.
  O `/compact` pode viver com isso, porque se repete a cada ciclo e um despejo se
  cura sozinho. O poke dispara UMA VEZ, então despejo ali é perda definitiva, e o
  agente fica esperando calado, que é a mesma assinatura da trava de 8 dias de
  um agente de cliente em setembro. Também é redundante: o auto-compact só escreve na sessão depois de já ter
  decidido que ela está ociosa.
- **O `text` é uma linha só** (`rode cat <caminho do poke> no terminal e execute o que ele pede`). O conteúdo
  pesado fica no arquivo, que a persona lê com `cat`: a saída do terminal não volta depois da compactação.

## Vida da sessão principal: queda, congelamento e retomada

`runner/src/sessao/vida.ts`, ligado por `ligarVida(gerente.principal)` no `index.ts` antes do primeiro `subir`. Vale para os dois
motores (Claude e Codex): ele só olha o status da sessão, o PTY e a fila. A paralela não tem vida. O estado sai em
`estado.vida` (no `GET /api/agents/:id` e no WebSocket): `null` quando está tudo normal, ou
`{ situacao, causa, codigo, sinal, tentativas, maximo: 3, proximaEm, em }`.

| Campo | Valores |
| --- | --- |
| `situacao` | `esperando` (reinício agendado para `proximaEm`), `reiniciando`, `congelado` (provado, encerrando o PTY), `desistiu` |
| `causa` | `caiu`, `congelado`, `nao_abriu` (o `pty.spawn` falhou) |
| `codigo`, `sinal` | como o PTY saiu; o node-pty entrega morte por sinal com código 0, e o `aoSair` acrescenta ` sinal=N` ao `statusReason` (`runner:pty-saiu codigo=0 sinal=9`) |
| `tentativas` | o número da tentativa em curso (1 a 3) em `esperando` e `reiniciando`; em `desistiu`, quantas foram feitas (0 com `DGCLAW_AUTO_RECOVERY=off`) |
| `motivo` | opcional, só em `desistiu`: `desligado` (`DGCLAW_AUTO_RECOVERY=off`), `limite` (3 reinícios na janela de 30 min), `sem_progresso` (5 reinícios seguidos sem nenhum turno concluído, mesmo espaçados) ou `sem_gravar` (o contador de reinícios não pôde ser gravado). O vigia escolhe o aviso por ele; runner antigo não o publica e o vigia cai na contagem de tentativas |

- **Queda.** Status `resumable` ou `stopped` com `runner:pty-saiu` e (código diferente de 0 ou sinal), ou `errored` com
  `runner:spawn-falhou`. Código 0 sem sinal (a pessoa digitou `/exit`) não reinicia; a próxima mensagem do dono no chat reabre a conversa. Esperas de 5 s, 30 s e 120 s; no máximo 3 em
  30 min; depois `desistiu`, sem mais tentativas até um reinício manual (a sessão voltar a `spawning` sem ter sido o runner).
  No disparo confere que não há PTY e que a `geracao` é a de quando agendou (parar, remover, reviver e login cancelam). Reinicia
  com `subir("retomar")`.
- **Congelado.** Silêncio não prova nada (um `sleep 45` deixa zero byte). Só com `working`, 5 min sem nenhum byte do PTY, sem
  compactação, sem o PTY pausado pelo emulador, sem login expirado e com o laço do próprio runner em dia, sai uma sonda: o PTY é
  redimensionado (colunas + 1 e de volta, sempre restaurando o tamanho). Um TUI vivo redesenha, mesmo no meio de uma ferramenta
  longa; qualquer byte zera a contagem. 4 sondas seguidas sem byte, espaçadas por 30 s, valem como congelado: `pararEEsperar` e
  `subir("retomar")`, dentro do mesmo limite. Pergunta, permissão, `idle` e `errored` nunca são sondados, e o tempo de
  trabalho nunca reinicia.
- **Turno aberto.** `<pasta de estado>/vida.json`, 0600, gravação atômica, só ids e instantes (nunca texto de mensagem):
  `{ sessionId, em, esperandoPessoa, reinicios, retomadas, retomadaEmCurso, recadoId, recadoEstado, stopEm, seguidas }`. Abre só quando o
  contador `promptsAceitos` avança (um prompt novo, no Claude e no Codex); um evento atrasado do turno que o Parar fechou não
  reabre, e um `/compact` com a sessão ociosa (PreCompact e SessionStart) não abre turno. Um turno aberto antes de compactar continua.
  `stopEm` guarda um Stop real ainda por confirmar (o evento `fimDeTurno` de eventos.ts): se o próprio runner morre nessa janela,
  o boot não manda continuar. O timer de Stop do fim de um `/compact` não conta como Stop real. Limpa em
  `idle`, em toda parada pedida (`runner:parado ...`, exceto a do congelado) e quando o botão Parar é aceito (`interromper()` é
  envolvido por `ligarVida`, sem mudar o contrato, porque com o PTY congelado o Esc nunca vira Stop). Os limites sobrevivem a um reinício do runner.
  Morte abrupta do RUNNER (SIGKILL, OOM, queda de energia) deixa o arquivo, e no boot seguinte, com o mesmo `sessionId`, sai o recado
  de CONFERÊNCIA (abaixo), que nunca manda continuar: ninguém sabe o que o agente já fez antes da morte.
  O SIGTERM (parada limpa do serviço) limpa o turno em dois passos: `aoDesligarOServico()` antes de parar as sessões e
  `depoisDePararTudo()` depois, porque um recado em voo só volta à fila dentro do parar. Não é queda.
- **Teto de tentativas seguidas (`seguidas`).** O limite por janela (3 em 30 min) não pega uma queda a cada 40 minutos, e a morte do
  próprio runner na partida não contava em lugar nenhum: cada boot com turno aberto subia a conversa de novo, sem limite (o defeito do
  Hermes, cujo contador era apagado a cada partida e nunca disparava). `seguidas` (inteiro >= 0, sem prazo de validade, em `vida.json`)
  conta as tentativas seguidas SEM um turno concluído. Soma 1, gravado ANTES de subir, em cada reinício automático (queda, congelado,
  não abriu) e em cada partida do runner que encontra um turno aberto (morte abrupta; um turno que só esperava a confirmação do Stop,
  `stopEm`, não conta). `MAXIMO_SEGUIDAS = 5`: com 5 na conta, a queda seguinte desiste com o motivo `sem_progresso`, sem reiniciar, e o vigia
  avisa o dono uma vez. Volta a 0 por um único motivo: um turno terminou de verdade, ou seja, o Stop real foi confirmado pelo idle
  (`fimDeTurno`, igual no Claude e no Codex). O turno do recado de conferência (o que só pergunta ao dono se deve continuar) não conta. Tempo, partida do runner, parada pedida, Reiniciar e mensagem nova NÃO zeram: depois do
  teto, o Reiniciar da pessoa (ou uma mensagem) sobe a sessão normalmente, e o primeiro turno concluído libera o automático de novo. O
  `reinicios: []` de `aoParadaPedida` e `aoSpawningDeFora` zera só a janela: uma rotina que acorda a sessão caída não zera `seguidas`,
  então não abre caminho para um laço sem fim. Na partida do runner com o teto atingido e turno aberto, `ligarVida` devolve
  `podeSubirNoBoot: false`: o `index.ts` não chama `subir("retomar")` (a porta HTTP abre normalmente), a vida publica `desistiu` e o turno
  aberto fica como estava no arquivo. Sem conseguir gravar a conta, vale o mesmo (motivo `sem_gravar`). O SIGTERM não soma nem zera. Arquivo
  antigo, sem o campo, vale 0. Limite conhecido: um `vida.json` ilegível recomeça de zero (com aviso no log).
- **Recado de retomada.** `<plataforma recado="retomada">...</plataforma>`, uma linha, pela fila normal (`enfileirarQuandoOcioso`),
  depois do primeiro `idle` da sessão que voltou. Não sai: sem turno aberto; `sessionId` diferente; já há um recado na fila, em
  voo ou retido; a retomada anterior foi interrompida (`retomadaEmCurso`, contra o laço de veneno); mais de 2 retomadas em 30 min.
  Os dois textos terminam com "Se este histórico não mostra trabalho interrompido, ignore este recado." O item leva o `sessionId`
  da conversa (`soNaConversa`, gravado no arquivo da fila) e a fila o confere antes da primeira escrita e antes do primeiro Enter:
  se a conversa viva mudou antes de qualquer escrita, o texto é descartado com erro no log (nunca é reenviado); se já estava
  escrito e sem Enter, fica retido como incerto, sem Enter, com a digitação suspensa como para qualquer texto parado na caixa (nunca volta sozinho). Sem `sessionId` conhecido
  vale como "mudou". Item sem o campo (qualquer outro pedido) segue como sempre.
  Só quem pode enfileirar é a fila quieta: sem nada na fila, em voo, sem recibo ou como comando de barra; retidos antigos de outros
  pedidos não bloqueiam (só o retido do próprio recado conta, pelo id).
- **Esc e Ctrl+C no terminal.** `escrever` é envolvido por `ligarVida` como `interromper`: o texto exato `\x1b` ou `\x03` com o agente em `working` e sem pergunta, permissão, comando de barra, compactação ou segundo Esc em menos de 3 s fecha o turno (mesmo caminho do Parar). A digitação interna nunca escreve essas teclas sozinhas.
- **Config na ordem do arquivo.** Atribuições e `source` (um nível, caminho absoluto) são avaliados na ordem em que aparecem; caminho relativo, `$` no source ou um source dentro da base (include aninhado) vale desligado, com aviso no log. Um pedido novo aceito desvincula o recado retido do turno anterior, e um recado de conferência ainda pendente sobrevive a falhas de subida.
- **Dois recados, um envelope.** Queda do PTY com o runner vivo (`aoQueda`): `recadoDeRetomada`, que manda conferir, não repetir
  ação com efeito fora e continuar. Boot depois da morte do runner: `recadoDeConferencia`, que manda conferir, NÃO repetir nem
  continuar nada e perguntar ao dono, em uma frase e no canal onde ele pediu, se deve continuar (se o trabalho acabou ou foi
  interrompido, não faz nada). Mesmo envelope `<plataforma recado="retomada">` e mesmo limite de 2 em 30 min. No boot, o recado
  que voltou em `retidos` (entrega incerta: o CLI pode ter recebido o Enter) fica retido e não se cria outro; só o item da fila
  sem nenhuma escrita é removido e decidido de novo.
- **Recado: identificação e cancelamento.** O id nasce e é gravado em `vida.json` (`recadoEstado: "reservado"`) ANTES de o item
  entrar na fila (com fsync do arquivo e da pasta; se a gravação falha, o recado não entra), e o mesmo id é passado a `enfileirarQuandoOcioso` (quarto parâmetro opcional em `sessao/fila.ts`; a vida gera 8 hex minúsculos e únicos na fila); depois vira
  `na_fila`. No boot, reserva sem item na fila significa que o runner morreu entre as duas gravações: não injeta outro (perder o
  recado é melhor que duplicar). O item é achado pelo id, nunca pelo texto (uma mensagem da pessoa que cita o envelope não o
  suprime) e conferido na fila, em voo e nos retidos. Queda com o recado ainda na fila: ele segue lá e não se cria outro; recado já
  entregue e trabalho interrompido: reinicia sem reinjetar.
  Parada pedida (ou SIGTERM) com o recado ainda na fila tira o item da fila e do arquivo. A troca de conversa entre o enfileirar e o
  digitar é pega pela fila (`soNaConversa`, acima). `enfileirarQuandoOcioso` recebe o `sessionId` como quinto parâmetro opcional.
- **Limites conhecidos da sonda.** O progresso conta por byte do terminal OU por evento do agente (hook, rollout), e é revalidado
  antes de encerrar. Não há sinal confiável de `/compact` do Codex nem de pergunta aberta fora da ferramenta
  (`AskUserQuestion` e `request_user_input` são reconhecidas): com um `/compact` digitado e sem recibo, ou com uma dessas
  ferramentas como a última vista, a sessão não é sondada; a resposta da pergunta do Codex (`function_call_output` no rollout,
  evento `PostToolUse`, com o mesmo `call_id` da pergunta) limpa a ferramenta; o resultado de outra ferramenta não. O Stop por confirmar na hora da queda é capturado em `aoSair` (ciclo.ts, campo
  transitório `stopPendenteNaSaida`) antes de o timer ser cancelado.
- **Revisão do estado (`revisao`).** O card publica `revisao`, no formato `<id sorteado na partida do runner>:<contador>`. O contador
  muda em todo spawn, em toda parada pedida (a mesma `geracao` do cancelamento), em toda troca de status (começo e fim de turno), em
  toda troca de conversa dentro do mesmo terminal (um `/resume`, mesmo com o status igual) e em todo turno novo aceito (mesmo com o
  status igual). O vigia manda a revisão que diagnosticou em `POST /reiniciar`, em `POST /pausar` e em `POST /revive`, e o runner a
  confere imediatamente antes de parar o terminal: outra revisão dá 409 `REVISAO_DIFERENTE`; `revisao` que não é texto no formato
  certo, corpo truncado ou JSON inválido dá 400, tudo antes de tocar no terminal. O corpo é lido e conferido antes da conferência de
  capacidade da sessão paralela, e a vaga fica reservada até a subida terminar. Corpo vazio é o reinício manual do dono e segue como
  sempre (no `/pausar` a revisão é obrigatória).
- **Pausa e quarentena (`POST /pausar`).** É o primeiro passo do modo seguro pelo vigia. Com a revisão certa, o runner grava no arquivo
  de estado `quarentena: {sessionId}`, para o terminal e só responde 200 com a contenção confirmada (saídas, varreduras e processos
  largados) e com a trava do vigia (`<casa>/.dgclaw/modo-seguro.lock`, flock exclusivo) presa. A resposta traz a `revisao` que o
  `/revive` seguinte precisa mandar. A trava é conferida antes de tocar na sessão: solta, a resposta é 409 `SEM_TRAVA_DO_VIGIA` sem parar
  nem gravar nada; se o runner não conseguir conferir a trava, a resposta é 409
  `TRAVA_NAO_CONFERIDA`, também sem tocar no terminal. Se a quarentena não puder ser gravada, o terminal segue e a resposta é 409 `QUARENTENA_NAO_GRAVADA`. Depois da pausa,
  409 `TERMINAL_NAO_MORREU` ou `SEM_TRAVA_DO_VIGIA` encerram a pausa e a quarentena fica.
- **Quanto a pausa dura.** Enquanto o vigia segura a trava (não há prazo). O runner confere a trava a cada 5 s (`flock -n -s`); solta
  sem `/revive`, ele abre a sessão. Se a conferência falhar durante a pausa, ela continua. Na pausa nada abre o terminal: mensagens e rotinas entram na fila; `/reiniciar`, `/resume` e o
  `/revive` sem a revisão da pausa respondem 409 `MODO_SEGURO_EM_ANDAMENTO`; `/remove` para o terminal,
  marca `naoReabrir` e deixa a pausa até o vigia terminar (o `/revive` dele recebe 409 `CANCELADO_PELO_DONO`). Se o runner reiniciar no
  meio da gravação, o vigia recebe esse 409 no `/revive`, não trata como falha e avisa que o recado não foi entregue.
- **Quarentena.** A conversa em quarentena nunca é retomada: qualquer pedido de retomar (boot, mensagem, `/resume`, `/reiniciar`)
  abre uma conversa nova, ou entra em pausa se o vigia ainda segura a trava. Ela sai do estado na mesma gravação que registra a conversa
  nova.
- **Parar na pausa.** Responde 200 com `cancelou` e marca `naoReabrir`: o `/revive` do vigia recebe 409 `CANCELADO_PELO_DONO`, e nem
  o fim da pausa nem o boot abrem a sessão. A recusa não encerra a pausa: ela acaba quando o vigia solta a trava. Se o runner reiniciou e a pausa sumiu, o `/revive` com `revisao` recebe o mesmo 409 (sem
  `revisao` é o pedido manual do dono, que abre). Enquanto isso o card leva `paradoPeloDono: true` e o vigia só observa. A próxima
  mensagem do dono abre a conversa nova. O Parar durante o preparo de uma subida
  também responde com `cancelou`, e o terminal não abre depois; com quarentena, marca `naoReabrir`, e o `/revive` cuja subida foi
  cancelada recebe 409 `CANCELADO_PELO_DONO`; sem quarentena, a próxima mensagem do dono sobe a conversa.
- **Parar na espera da retomada automática.** Responde 200 com `cancelou: "a retomada automática"`, e a próxima mensagem do dono
  sobe a conversa. Vale em memória: se o runner reiniciar, o boot retoma sozinho.
- **Parar no painel sem terminal.** O card leva `emPausa: true` durante a pausa. Com ela (sem `paradoPeloDono`) ou com a vida em
  `esperando`, o painel mostra o botão Parar.
- **Mensagem do dono depois da desistência.** Com a vida em `desistiu` e a principal sem terminal, a mensagem do dono pelo chat
  (`POST /input` com `injectWhenIdle` e o envelope `<dgchat ...>` sem `colaborador_id`) entra na fila e sobe a conversa
  (`acordando: true` na resposta); ela sai quando a sessão ficar ociosa. Rotina, `<plataforma>`, canal externo e colaborador só
  entram na fila. A mensagem não zera `seguidas`: se a sessão cair de novo sem concluir um turno, a vida desiste na hora.
- **Diálogo de bypass recusado.** O CLI que sai com código depois de `runner:dialogo-bypass` é tratado como parada pedida (o
  motivo anterior é capturado em `aoSair`), para não reabrir o diálogo. **Troca de conta:** `pararEEsperar` sem PTY também invalida
  a geração, para uma subida em curso não criar um PTY com a escolha antiga.
- **Parada sem PTY, troca de conversa, gravação e config.** `ligarVida` também envolve `s.parar` na instância: uma parada
  explícita sem PTY (a API de remover, o Admin parado durante a espera do reinício) fecha o turno e o recado, porque sem PTY nenhum
  evento de estado o faria. Ficam de fora o congelado, o `revive` e o Reiniciar da API (`reinicio pedido por API`, que mantém o
  recado); uma troca de provedor e as demais paradas pedidas perdem o recado, o que é aceito. Se a conversa viva muda por dentro
  (`/resume`), o recado sai da fila por id e o turno é limpo; a checagem do `sessionId` no instante da digitação continua sendo um
  limite conhecido (é código da fila). `vida.json` guarda separadas a versão em memória e a última gravação confirmada, e o laço
  tenta gravar de novo a cada passada enquanto houver diferença; um cancelamento que não ficou gravado vai ao log. As perguntas
  pendentes do Codex são rastreadas por `call_id` (eventos `perguntaAberta` e `perguntaRespondida`) até o resultado do mesmo id
  ou o fim do turno. `DGCLAW_AUTO_RECOVERY`, sem recursão: o ambiente definido e não vazio vence (`off` desliga, outro valor liga); senão a última
  atribuição do `config.sh` (literal vale; `${X:-V}` mantém o valor herdado da base ou vale V; qualquer outra expansão com `$`
  vale `off` com aviso). O config de base (`source "<caminho literal>"`) é lido em UM nível, e só para o herdado.
  O recado só entra na fila com a sessão ociosa e a fila toda quieta (nada na fila, em voo, retido, sem recibo ou como comando de
  barra); antes disso fica pendente (memória e o turno aberto em `vida.json`) e o laço e o idle tentam de novo. Limite: um item que
  a fila já tirou para digitar não dá para cancelar daqui (precisa de um campo da fila). No boot, todo recado que voltou do disco
  sai da fila (por id e pelo texto exato) e a vida decide do zero, com `off` e os limites valendo de novo; o Codex tem o fim do turno
  (`task_complete`, `turn_aborted`) no rollout, mas o runner não o lê no boot antes de a sessão subir, então o recado manda o
  agente conferir o histórico e não continuar se o trabalho terminou ou foi interrompido. O contador de reinícios só vale gravado:
  se a gravação falha, o runner não sobe nem encerra processo e desiste com a causa; a regravação do laço loga no máximo um
  erro por minuto. A parada explícita limpa o turno sempre, exceto os motivos internos (`MOTIVOS_INTERNOS` em `vida.ts`).
  O vigia só deixa de reiniciar quando `vida` não é null ou a sessão está `resumable` ou `stopped`; `errored` com `vida` null
  (preparo falhou, por exemplo) segue o comportamento antigo do vigia.
- **Saída precoce do `--resume` (ciclo.ts).** Comportamento antigo, mantido: um `--resume` que sai com código diferente de 0 nos
  primeiros 15 s sobe uma sessão NOVA (uma vez por conversa) fora da contagem da vida e mesmo com `DGCLAW_AUTO_RECOVERY=off`.
  Morte por sinal nunca troca de conversa: cai na política normal de queda.
- **Sessão caída acordada de fora.** Se uma mensagem da pessoa ou o botão Reiniciar sobe a sessão antes do reinício agendado
  (nenhuma parada pedida), o runner só cancela o timer e a vida (e zera os reinícios se estava em `desistiu`): o turno e o recado
  pendente ficam, e o recado sai uma vez, depois da mensagem. Parada pedida continua limpando tudo.
- **`desistiu` por congelado com o PTY vivo.** Se o CLI volta a falar (byte do terminal ou evento do agente) depois da desistência,
  a vida volta a `null` e o recado pendente é descartado (o turno seguiu vivo).
- **`DGCLAW_AUTO_RECOVERY=off`** (no ambiente ou numa linha de `<cwd>/.dgclaw/config.sh`, lida sem executar, sem bloquear, só
  arquivo regular e até 64 KB): não reinicia, só publica `desistiu`. Se o `config.sh` existe e não dá para lê-lo, vale como `off`,
  com aviso no log. O `source "<caminho>"` do config de base aceita comentário depois do caminho; um `source` ou `.` com `$`
  (que só o shell avalia) é inconclusivo e vale `off`, com aviso. O `config.sh` que o instalador gera (`source` literal da base e
  `${DGCLAW_AUTO_RECOVERY:-on}`) continua ligado, e há teste com esse texto.
- **Vigia (`scripts/watchdog.py`).** Com `vida` em `esperando`, `reiniciando` ou `congelado` não reinicia na rodada, mas só por 10
  minutos contados do `em` da vida publicada: depois disso o runner pode estar travado, e o vigia volta a agir. Com `desistiu` não
  reinicia e avisa o dono uma vez por incidente. O diagnóstico que pede o modo seguro (quarentena da conversa) vence tudo isso: o vigia
  não espera o runner, e o `/revive` do modo seguro cancela a retomada pendente dele (a geração do terminal muda), uma vez por incidente. Com um runner que publica a chave `vida` (mesmo `null`), o vigia nunca reinicia o
  serviço por "sem terminal vivo", inclusive na releitura do card antes de agir: quem cuida é o runner, e uma sessão parada a pedido fica parada. Com runner antigo (sem a chave)
  o comportamento anterior continua. O `saude.json` é gravado também nesses retornos. `alive` e `vida` saem do mesmo card (se a
  primeira consulta falhou, relê uma vez e usa o mesmo nos dois), e antes de qualquer reinício decidido pelo diagnóstico de saúde
  o card é relido: se o runner já assumiu a vida (ou desistiu), não reinicia. O aviso de `desistiu` é escolhido pelo campo `motivo`.
- **Diálogo de bypass recusado.** A recusa ("No, exit") é conferida antes do fallback de `--resume` precoce em `ciclo.ts`: é
  parada pedida, não abre sessão nova nem troca a conversa, mesmo numa sessão recém-retomada.

Testes: `runner/src/vida.test.ts` (Claude e Codex falsos; `FAKE_REDESENHA_NO_RESIZE=1` faz o falso redesenhar ao ser
redimensionado, e `SIGUSR2` o faz sair com código 3).

## Armadilhas já pagas

- **`--resume` de uma sessão sem transcript no disco sai com código 1 em ~2s.**
  O runner detecta (a queda dentro de 15s de uma retomada), sobe uma sessão NOVA
  para o agente não ficar mudo, guarda a que não abriu em `previousSessionId` e
  **grita no log**. Sem esse ramo o agente ficaria `resumable` para sempre, e o
  `Restart=always` não ajudaria: quem está de pé é o runner, não o PTY.
- **O transcript de uma sessão nova demora a ser descarregado no disco.** Nos
  primeiros minutos, `--resume` daquela sessão ainda falha. É o caso acima.
- **`409 NO_PTY` não pode virar 503.** O painel do DG Claw separa "não alcancei a
  plataforma" de "o terminal caiu", e só o segundo mostra o botão de acordar.
  Responder o código errado esconde o botão exatamente quando ele é necessário.
- **O `snapshot` do watcher do agents-server é tratado como lista COMPLETA.** Por
  isso `backends.ts` nunca repassa snapshot de runner como snapshot: vira evento
  `agent`, um por agente. Repassar apagaria do banco todos os cards do Bunker.
- **O mesmo agente no Bunker E no runner** é o pior estado possível (dois PTYs na
  mesma conversa). O `backends.ts` detecta e loga como erro.
- **A trava da conversa** (`runner/src/trava-conversa.ts`, compilado em `dist/trava-conversa.js`; hook
  `PreToolUse` do Claude e do Codex). O settings e o `hooks.json` apontam direto para esse arquivo, na pasta do
  aplicativo, que o agente não grava (no container é `root:root` 644 em `/opt/dgclaw/app/runner/dist`); só o
  `trava-conversa.log` fica na pasta de estado (`--log`). Dois modos. **Completo** (sessão principal, matcher
  `Bash|Agent|Task|Monitor`): nega, com motivo em português e o jeito de refazer, o comando em primeiro plano que
  deixaria a mensagem do dono na fila (o runner só digita com o agente ocioso): Bash com `timeout` acima de
  60000, `sleep` somando 20 s ou mais, laço com `sleep`, `tail -f`, `journalctl -f`, `watch`,
  `dgclaw-card esperar` (a negativa manda consultar `estado`, `ler` e o monitor do card existente, nunca abrir outro), `dgclaw imagem construir`, `apt`, `npm ci|install|run build`, `docker|podman build`,
  o `install.sh` (que não reinicia o Admin: é só um comando longo, liberado em segundo plano), e `Agent`/`Task` com `run_in_background: false` explícito (sem o parâmetro o Claude
  2.1.335 já sobe o subagente em segundo plano, medido). **Só reinício** (card, `--so-reinicio`, matcher `Bash|Monitor`; e qualquer evento
  com `agent_id`, que é subagente): só as regras de autorreinício, porque `dgclaw atualizar` (sem
  `--segundo-plano`, `--simular`, `--checar`, `--parecer`, `--aviso`, `--ajuda`) reiniciam o Admin e matariam o próprio processo; são negados até com `run_in_background`. Cada ocorrência
  na chamada é avaliada. O comando do `Monitor` (que roda shell por conta própria) passa só por essas regras. A atualização
  real com `--segundo-plano` só é despachada na conversa principal: card e subagente ficam com consulta e simulação e
  devolvem a etapa à principal. `dgclaw restaurar` real (também por `systemd-run`) é negado nos dois modos, sem receita:
  a restauração reinicia o Admin e fica com o dono, no terminal do servidor; a simulação é livre. Opções globais antes do
  subcomando (`--ensaio`, `-h`) valem. `systemctl stop|restart|try-restart|reload-or-restart|kill dgclaw-admin`
  também é negado nos dois modos. O despacho com `--segundo-plano` só escapa do timeout se for o único comando da
  chamada. A orientação de abrir um card usa o provedor e a autenticação da sessão (`--provedor`/`--auth` no
  Claude; `DGCLAW_TRAVA_PROVEDOR`/`DGCLAW_TRAVA_AUTH` no Codex) e entrega o pedido por `--pedido-arquivo`. Ignora o que está entre aspas e em heredoc (não é um parser de
  shell). Falha aberta: erro dela deixa passar. Cada negativa sai antes do log; o log abre sem seguir link simbólico nem bloquear e só recebe a regra e a ferramenta, nunca
  o texto do comando. `config.travaConversa: false` no descritor a desliga, só para os agentes de trabalho: o `runner.json` do Admin é regravado pelo `install.sh` a cada atualização, então o Admin tem a trava sempre ligada. O card do Admin mantém a identidade do Admin (as regras de segurança do host), na frente da persona do próprio card; os cards dos agentes de trabalho não herdam a identidade da principal. No Codex o mesmo script roda como `PreToolUse` do `hooks.json` do agente
  (com confiança, `--motor codex`), sem as partes de `run_in_background` e `Agent`; o modo de cada sessão vem de
  `DGCLAW_TRAVA_CONVERSA` no ambiente do Codex (`1` na principal, `reinicio` no card).
- **O `Stop` tem hooks em série**, nesta ordem: o `runner-hook.mjs` (o status), a trava de
  resposta nativa (`trava-resposta.mjs`, só nos agentes Claude) e depois cada comando de
  `config.stopHooks`. A trava cobra UMA vez por turno: se a fala que abriu o turno veio num
  envelope `<dgchat>` (ou `<canal-externo>`) e o agente terminou só com texto, sem chamar
  `mcp__dgchat__reply`/`send_file` (ou `whatsapp_reply`/`whatsapp_send_file`), ela devolve o
  turno pedindo o reenvio pela tool. Deixa passar na segunda parada do mesmo turno, em recado
  `<plataforma>`, texto cru, turno sem nenhum texto do agente e em qualquer erro dela. Registra
  Só conta a chamada da tool do canal certo (`reply`/`send_file` para `<dgchat>`, as de WhatsApp para
  `<canal-externo>`) cujo `tool_result` não veio com `is_error`; erro de entrega incerta ("Pode ou não
  ter saído") conta como entregue, para não duplicar a mensagem. Ao bloquear, ela avisa o runner com o
  evento `StopBloqueado` (`/api/agent-hook`, mesmo nonce do runner-hook), que cancela o idle agendado
  pelo `Stop` e a soltura da fila (`stopBloqueadoAte` cobre o aviso chegar antes do `Stop`). Registra
  as decisões (sem o conteúdo das mensagens) em `trava-resposta.log`, ao lado do script, na
  pasta `runner-hooks` do estado. O antigo `stop-force-reply.py` do Bunker não existe aqui.
- **Recado de operação mandado à mão precisa de envelope.** A trava de resposta distingue a fala
  da PESSOA (`<dgchat `) do recado da PLATAFORMA (`<plataforma `, o `envelope()` do poker.ts) e
  só cobra a primeira. Texto cru enviado por `curl` no `/input` passa sem cobrança, então o agente
  não é lembrado de responder pela tool: use o envelope certo para o que espera resposta.
