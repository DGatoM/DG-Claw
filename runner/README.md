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
| `POST /api/agents/:id/revive` | conversa nova, guardando a anterior (aceita as travas de "Prova de resposta e travas") |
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
(`web/docs/TRILHA-E-PERMISSAO.md`). No Codex, `auto`
depende da sessão: com `tipo: "card"`, no container de um agente e com `cardsCodexSemSandbox: true` no `config` do
`runner.json` (`dgclaw agente cards-codex`, desligado por padrão), vira `--dangerously-bypass-approvals-and-sandbox`,
porque o sandbox do Codex não funciona ali; no resto (card sem a opção, bastidores, uma sessão aberta com outro `tipo`, mesmo
que o painel a mostre como card, e o Admin, que roda no servidor), vira
`--ask-for-approval on-request` (`cardDispensaSandbox`, `src/provedores/codex.ts`). Ao retomar, o
Codex volta com o acesso salvo na conversa. Por isso, o card de agente que não abre liberado é retomado com
`--sandbox read-only` ou, se o dono escreveu `sandbox_mode` ou `default_permissions` no topo do `config.toml`, com
`-c sandbox_workspace_write={}`, que faz valer o que ele escreveu (`argsSemAcessoSalvo`). Nas outras sessões e no Admin nada
muda na retomada.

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
| `POST /api/agents/<id>/reiniciar` | reinicia o CLI da sessão (aceita as travas de "Prova de resposta e travas") |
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

Com a digitação suspensa (a caixa ficou ocupada), contam também os pedidos retidos como incertos neste processo que
não têm resposta de um turno começado depois da tentativa de entrega: sem isso, um pedido preso na caixa com a fila
vazia não seria percebido.

- grava um retrato da trava em `<pasta de estado>/telas-travadas/` (pasta 0700, arquivo 0600, os 10 mais novos de
  cada sessão), sem nenhum texto da tela: data, motor, status, motivo, total na fila, cursor, tamanho do terminal, se a
  caixa foi reconhecida e está vazia, se há aviso de Enter ou diálogo e quantas linhas não estão vazias;
- publica `filaTravada` no card (`GET /api/agents/:id` e WebSocket): `desde`, `motivo`, `maisAntigoEm`, `total`,
  `aReenviar` (quantos dos pedidos são incertos e não saem sozinhos), `podeReiniciar` e `captura`. O campo é `null`
  quando está tudo normal;
- muda o terminal em uma coluna e volta, para o CLI redesenhar a tela. Nenhuma tecla é escrita.

Antes disso a digitação já evita as causas conhecidas: a comparação da caixa ignora o que não se vê (o Claude apaga
caracteres invisíveis no primeiro Enter), a caixa continua válida com o painel de subagentes abaixo dela, o primeiro
Enter espera até 5 s a tela parar de mudar e, depois do Enter, uma tela que não se consegue ler é só relida, sem tecla.

`podeReiniciar` é falso quando há algo a perder: texto escrito no terminal, subagente aberto ou comando em segundo
plano. Um `sh -c` só é tomado por comando quando é filho direto do CLI; o de um servidor MCP aberto por `npx` ou
`npm exec` não conta.

O runner não reinicia nada: quem reinicia é o watchdog ou o painel. Um pedido que com certeza não saiu (texto na
caixa, Enter nunca escrito e nada mais escrito no terminal desde então) volta sozinho para a frente da fila quando um
terminal novo sobe. Os outros retidos continuam sem reenvio.

## Prova de resposta e travas

Fila vazia, processo de pé e card ocioso não provam que o agente responde. O card (`GET /api/agents/:id` e WebSocket)
publica:

- `ultimaRespostaEm`: horário da última resposta da conversa atual vista pelo runner (ms), ou `null`.
  É o do registro (a mensagem no transcript do Claude, o `task_complete` no rollout do Codex): reler a mesma resposta dá
  o mesmo valor, e trocar de conversa volta a `null`. É gravado junto de `conversa` e de `ultimoErro`: reiniciar o serviço
  do runner devolve os três. Erro de
  sistema, `StopFailure`, interrupção, login, compactação e, no Codex, turno abortado ou fechado com erro não contam.
  No Claude, só conta quando a última mensagem da conversa principal é uma resposta do agente deste turno (recusa e
  mensagem sintética não contam, mesmo com texto) ou, sem esse texto no fim, a última chamada deste turno a uma ferramenta
  de resposta (painel, WhatsApp ou Telegram) com resultado sem erro, no horário da chamada; recusa ou erro posterior têm
  precedência. Enquanto o
  transcript não mostra isso, o runner relê por alguns segundos e depois desiste, sem contar. No Codex, só conta o
  `task_complete` sem erro, com o mesmo `turn_id` (não vazio) do `task_started` aberto, e com texto em
  `last_agent_message` ou uma resposta entregue pelas ferramentas do dgchat nesse turno. O fim de um turno que não é o aberto é ignorado por inteiro, e o que chega por
  `POST /api/agent-hook` nunca prova resposta;
- `ultimoErro`: `{categoria, em}` quando o último turno da conversa atual acabou em erro, senão `null`. `categoria` é
  `login`, `limite`, `sobrecarga` ou `outro`, sem o texto do erro; `em` é em ms. No Claude vem do `StopFailure` ou da
  resposta de sistema ou recusa (`outro`) no transcript; no Codex, do `task_complete` com erro (`usage_limit_exceeded` é `limite`,
  `server_overloaded` é `sobrecarga`), e o de um turno que não é o aberto nem o último encerrado é ignorado (o de `login`
  vale de qualquer turno). Uma resposta normal ou a troca de conversa o apaga. O de `login` também sai
  do card quando a credencial é renovada (assinatura) ou, com chave ou token, quando o PTY morre;
- `ultimaSaidaEm`: a última saída do terminal (ms), ou `null`;
- `subiuEm`: quando o processo atual da conversa subiu (ms), ou `null` antes do primeiro. Sai também em `GET /api/saude`;
- `tamanhoDaConversa`: bytes do transcript (Claude) ou do rollout (Codex) da conversa atual, medido no spawn e a cada
  volta a ocioso; `null` enquanto não há arquivo;
- `conversa`: identidade opaca da conversa, sempre presente e gravada junto do `sessionId`. Muda quando um spawn abre
  conversa nova e quando o `sessionId` conhecido vira outro (ou nenhum) por dentro. Retomar a mesma conversa não a
  muda, nem o Codex descobrir o id no primeiro turno;
- `emUso`: `{provedor, auth}` (`claude`|`codex`, `assinatura`|`token`|`api`) do último spawn, ou `null` antes do primeiro.

Cada item de `naFila` traz `id`, `em` e `msg`, e `filaTravada` traz `maisAntigoId`.

`POST /reiniciar`, `POST /revive` e `POST /input` aceitam travas na query, conferidas no instante da ação. Se não valem,
a resposta é 409 com `code` e nada é parado nem escrito. No `/input` elas valem só para o envio direto: são conferidas
na chegada e outra vez antes do primeiro byte, sem esperar envio nenhum e sem responder diálogo do CLI. Trava com
`injectWhenIdle` é 400, e sem terminal vivo é 409 `NO_PTY`, sem acordar a sessão. Valor
malformado é 400 (`TRAVA_INVALIDA`). Sem parâmetro a ação vale como sempre.
As travas combinam. No `/reiniciar` e no `/revive`, o runner antes espera a tentativa de envio em curso. A conferência
começa por `seConversa`, `seResposta` e `seEspera`, nessa ordem, e só então vêm as outras; essas três valem também com
`forcar=1`.

`POST /reiniciar`, `POST /revive` e `POST /resume` aceitam `conversaNova=<id>` (8 a 40 caracteres entre `a-z`, `0-9` e
hífen; fora disso 400 `TRAVA_INVALIDA`). Não é trava: se a ação abrir conversa nova, a `conversa` passa a ser esse id;
se retomar a mesma, é ignorado. As três respostas trazem o card em `data`, já com a `conversa` de depois da ação.

| Parâmetro | Só age se | Recusa |
|---|---|---|
| `seFilaTravada=<desde>` | a trava vista ainda é a de agora e `podeReiniciar` (com `forcar=1`, dispensa só o `podeReiniciar`) | `FILA_NAO_TRAVADA` |
| `seMudoHa=<ms>` | status `working` (nunca `waiting_input`), nenhuma saída do terminal nem evento do CLI há pelo menos esse tempo, sem pedido esperando o turno ter essa idade, e `podeReiniciar` (com `forcar=1`, dispensa só o `podeReiniciar`) | `NAO_ESTA_MUDO` |
| `seOcioso=1` | no `/reiniciar` e no `/revive`: `idle`, sem envio em curso, nada na fila nem retido na caixa e nada a perder (com `forcar=1`, só `idle` e sem envio em curso). No `/input`: `idle`, nada na fila, nenhum envio em curso, sem recibo ou suspenso | `NAO_ESTA_OCIOSO` |
| `seEspera=<id>` | o pedido visto esperando (o `id` do `naFila` do card, inclusive o já digitado sem recibo, ou o `maisAntigoId` da `filaTravada`) ainda espera; 8 caracteres hexadecimais | `PEDIDO_JA_SAIU` |
| `seResposta=<ms>` | `ultimaRespostaEm` ainda é exatamente esse valor (`0` quando era `null`) | `JA_RESPONDEU` |
| `seConversa=<conversa>` | a `conversa` do card ainda é essa | `CONVERSA_MUDOU` |

A tela que o runner lê recebe a saída crua do CLI, para um pedido com um valor do cofre ser comparado com o texto
original. A máscara vale para tudo o que sai do runner: o buffer e o evento `terminal` e o log. A captura da fila
travada não leva texto da tela.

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
