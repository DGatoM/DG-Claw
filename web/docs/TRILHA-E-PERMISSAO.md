# Trilha de comandos, cartão de permissão e fila

Três coisas que a conversa mostra para que o dono nunca fique no escuro quando o agente mexe na máquina.

## 1. Trilha de comandos (não aparece mais no histórico)

Até 18/10/2026 tudo que o agente rodava no terminal aparecia na conversa como linhas cinzas ("rodou: ...",
"falhou: ...", "rodou 5 comandos"). O dono pediu para tirar: a conversa fica só com as falas. A atividade do
agente continua visível na barrinha de status ("<agente> está trabalhando · Bash"), que some quando ele termina.

O servidor **não empurra mais itens `origin: "trilha"`** em `GET /messages` nem no evento `msgs`. Continua vivo o
controle interno dos comandos ainda sem resultado (`trilhaPend`), que alimenta o cartão de permissão (seção 2):
o `tool_use` entra no controle e o `tool_result` tira. O código que desenha o bloco em `public/conversa.js` e
`public/trilha-tela.js` ficou sem uso, porque a tela nunca recebe o item.

O que a trilha reconhece (vale para o cartão de permissão):

- Entram: `Bash` (usa a `description` que o agente escreveu, ou o próprio comando), `Write`, `Edit`, `MultiEdit` e
  `NotebookEdit` (resumo: "gravou <arquivo>", "editou <arquivo>"). Leituras (`Read`, `Grep`, `Glob`) e as
  ferramentas da própria conversa ficam de fora.
- Fonte: o transcript da sessão (`tool_use` e `tool_result`).
- Limites: comando até 1200 caracteres, resultado até 8 linhas e 700 caracteres (o corte aparece como "…").
- Segredos: comando e resultado passam por `lib/mascara.js` antes de sair do servidor (chaves de API, Bearer,
  token de bot, `NOME_DA_CHAVE=valor`, `"password": "..."`). O runner aplica as mesmas regras ao cartão (`runner/src/mascara-texto.ts`, com um teste que compara as listas); o Web
  não conhece as variáveis do agente, então um segredo fora desses formatos passa. Por isso o bloco é fechado.
- Codex: melhor esforço. Chamadas de shell do rollout (`function_call` e `function_call_output`) viram a mesma
  trilha, mas o formato muda entre versões do CLI e não foi conferido contra um rollout real. Edições de arquivo
  do Codex não entram.

## 2. Cartão de permissão

Quando o agente pede permissão, o runner fica em `waiting_input` (motivo `permissao`) e informa o pedido em
`pendentePermissao`: `{pedido, toolUseId, subagentId, ferramenta, titulo, comando, pasta}`. Vem do hook `PermissionRequest`, que
fica esperando a decisão. A atividade traz `alerta: "permissao"`, `acao: "esperando permissão"`,
`detalhe: "Bash: <descrição>"`, `permissao` (`{id, ferramenta, titulo, comando, pasta}`, onde `id` é o
`tool_use_id`, que pode ser `null`, e `pasta` só vem quando o runner a informa) e `pedido_id`, a identidade do pedido.
`titulo`, `comando` (até 8000 caracteres, com "… (cortado)" quando corta) e `pasta` chegam prontos e mascarados do
runner; o Web passa a máscara de novo. Um `Bash` pedido fora do sandbox
começa com a linha `(executar fora do sandbox)`, um em segundo plano com `(em segundo plano)` e um com prazo com
`(prazo de N s)`. Só `Bash`, `Read` e as edições de arquivo mostram o
conteúdo do pedido. No `Read` vão `file_path` e, quando pedidos, `offset`, `limit` e `pages`. O runner também informa
`inteiro`: verdadeiro só num `Bash` ou `Read` mostrado por completo, sem nada cortado, mascarado, com campo desconhecido ou
com caractere invisível, nem com quebra de linha ou tabulação em
`file_path` ou `pages`. A pasta precisa ser um caminho absoluto, sem quebra, tabulação, espaços dobrados ou espaço nas pontas.
Das outras ferramentas (MCP, por exemplo) vão os nomes dos campos, sem os valores, e `id` vem
`null`: só o dono decide. Vale o mesmo para um comando cortado. O cartão mostra o comando e, embaixo, a pasta. Vale igual para a conversa
principal e para um subagente.

A conversa mostra o cartão "O agente está esperando a sua permissão" com os botões Aprovar e Negar. Com vários
pedidos abertos, aparece um de cada vez, o mais antigo primeiro, e cada decisão vale só para o pedido mostrado.

Com `pendentePermissao: null`, o runner não identificou o pedido. A atividade traz `sem_pedido: true`,
`permissao: null` e `pedido_id: null`. O dono vê só o botão Negar (o agente segue e pode pedir de novo), e o clique vai
sem `pedido_id` nem `tool_use_id`. O colaborador não vê botão e é orientado a pedir ao dono.

Com um runner antigo (sem a chave `pendentePermissao`), o cartão mostra o último `tool_use` do transcript que ainda
não tem `tool_result`, e a atividade não traz `pedido_id`.

Quem pode decidir: o dono, sempre. O colaborador, só com o `permissao.id` do pedido aberto e só se a transcrição
provar que o pedido nasceu de uma mensagem dele. No pedido de um subagente, a prova é a mensagem que o lançou
(`toolUseId` do `agent-<id>.meta.json`), o resultado desse lançamento precisa trazer o mesmo `agentId`, e depois dele
só pode haver mensagens do mesmo colaborador e linhas automáticas do Claude Code (o retorno da trava de resposta e o aviso
de que outra tarefa terminou). Por isso ficam com o dono: o pedido de um subagente em primeiro plano (ainda sem
resultado), o de um subagente lançado por outro, o de um lançado em resposta ao fim de outra tarefa e o de um que recebeu
outra instrução depois do lançamento (pelo terminal dá para falar direto com ele, e só a conversa dele registra).

### `POST /api/v1/agents/<slug>/permissao`

Corpo: `{"decisao":"aprovar"}` ou `{"decisao":"negar"}`, com `pedido_id` (o da atividade, texto de até 100), obrigatório
quando há um pedido, e `tool_use_id` (o `permissao.id`) só como conferência a mais. O runner recusa se não achar o pedido, e uma aba com o cartão antigo não aprova o
pedido novo. O Web repassa o que o cliente mandou e não preenche o `pedido_id`: sem ele, o runner novo
recusa (`PEDIDO_NAO_INFORMADO`) e o antigo segue como antes. Exige sessão e `Origin`, como as outras escritas.

| Status | Quando | O que fazer |
| --- | --- | --- |
| 200 | `{ok:true, decisao}` | Nada. O agente continua sozinho. |
| 400 | `decisao` diferente de aprovar/negar, ou `pedido_id`/`tool_use_id` que não é texto no tamanho aceito | Corrigir o corpo. |
| 409 | O agente não está esperando permissão (o pedido já foi resolvido), está esperando a resposta de uma pergunta de escolha (`E_PERGUNTA_NAO_PERMISSAO`), o `pedido_id` ou o `tool_use_id` não é de um pedido aberto (`PERMISSAO_DIFERENTE`), faltou o `pedido_id` (`PEDIDO_NAO_INFORMADO`) ou pediram para aprovar um pedido não identificado (`RESPONDER_NO_TERMINAL`) | Atualizar a conversa; no último caso, negar. Nada foi enviado. |
| 501 | O runner do agente é antigo e não tem `POST /api/agents/<id>/permissao` | Atualizar o agente pelo Admin. Até lá, responder pelo terminal. |
| 429 `MUITO_RAPIDO` | Runner antigo, ou pedido não identificado: negar cai num Esc, e o runner recusa dois Esc em menos de 3 s. Vem `espere_s` com os segundos que faltam. A decisão não foi enviada | Esperar `espere_s` e negar de novo. |
| 502 | O runner recusou (`error` e `howToFix` dele vêm na mensagem) | Seguir o `howToFix`. |
| 503 | Não consegui falar com o runner | Conferir se o serviço do agente está rodando e tentar de novo. Nada foi enviado. |

Antes de repassar, o Web lê o estado do runner na hora (sem cache) e só segue se for `waiting_input`. O runner novo
entrega a decisão na resposta do hook que está esperando, sem digitar nada (só a negativa de um pedido não identificado é um `Esc`); negar manda ao agente a
mensagem "A pessoa negou este pedido pelo painel.". O runner antigo digita `1` para aprovar e `Esc` para negar.
No Codex o runner responde 501 (`PERMISSAO_SO_CLAUDE`); a aprovação continua pelo terminal.

### Pedido de um card (sessão paralela)

O dono decide na aba Sessões, como antes. O colaborador decide pelo Web, e só quando tudo isto vale:

1. O card é do agente dele, é um card (nunca a principal nem os bastidores), está em `waiting_input` por permissão e o pedido
   tem identidade, `tool_use_id`, não vem de subagente e tem `inteiro: true`.
2. O card foi aberto pela sessão principal atual: o `dgclaw-card abrir` grava na criação o `abertoPor` (o id da sessão do
   Claude), e o Web confere. A transcrição dela (lida só nos últimos 4 MB) tem um único `Bash` com `dgclaw-card abrir` e o título
   do card escrito no comando (4 caracteres ou mais), um resultado sem erro que cita o id do card e a criação do card entre os
   dois, em até 180 segundos.
3. A última mensagem de usuário antes do comando é dele, sem pergunta respondida nem recusa com orientação entre ela e o comando.
4. O Web, na própria memória, tem essa mensagem despachada em nome dele antes de o card nascer, com a entrega confirmada pelo
   runner, e nenhuma de outra pessoa depois dela até o card nascer (com 2 segundos de folga). O Web guarda as últimas 200 mensagens de cada agente, e perde o registro quando reinicia.
5. A transcrição do card (até 4 MB) tem uma única instrução e o `tool_use` pendente. A instrução é o pedido com que o card foi
   criado: o `dgclaw-card abrir` grava na criação o `pedidoSha256` (SHA-256 do texto sem os espaços ASCII do começo e do fim,
   com as quebras de linha como LF), e o Web confere. Um texto que o terminal altere ao digitar (tabulação, por exemplo) não
   confere, e o pedido fica com o dono.
6. O `pedido_id` enviado é o conferido. O runner recusa se o pedido mudou.
7. O Web não aceitou outra entrada para o card pelo painel (qualquer ação da aba Sessões nele, salvo arquivar, desarquivar,
   renomear e favoritar). Depois de todas as esperas, e antes de enviar a decisão, o Web confere isso de novo, junto com a
   conversa principal (409 se algo mudou), o acesso (401) e o cadeado do aparelho (423).

Na dúvida, o pedido fica com o dono. Também ficam com ele: card antigo, depois de o Web reiniciar; card criado antes desta
versão ou por runner antigo (sem a data de criação gravada); card sem `abertoPor` ou `pedidoSha256` (criado pelo painel, pelo
terminal ou por versão anterior); card aberto por outra sessão, retomado ou limpo; agente no Codex; pergunta de escolha ou
recusa com orientação dentro do card; um `abrir` que ficou mais de 4 MB para trás na conversa; e transcrição com mais de 20
mil linhas no trecho examinado.

| Rota | Quem | Resposta |
| --- | --- | --- |
| `GET /api/v1/agents/<slug>/cards/permissoes` | Dono, colaborador do agente | `{ok, cards: [{id, decide: "voce" \| "dono", pedido_id?, permissao?}]}`, só os cards esperando permissão. `pedido_id` e `permissao` (`{ferramenta, titulo, comando, pasta}`) só com `decide: "voce"`. |
| `POST /api/v1/agents/<slug>/cards/<id>/permissao` | Dono, colaborador do agente | Corpo `{"decisao": "aprovar" \| "negar", "pedido_id": "…"}`, com sessão e `Origin`. 200 `{ok, decisao}`; 403 quando o pedido é do dono; 409 quando o pedido, a conversa principal ou o card mudou; 423 com o cadeado do aparelho vencido. |

Chave de API e a caixa de um agente não usam o `POST`.

Aviso: a cada 10 segundos o Web lê os cards. Um pedido novo que só o dono pode decidir vira uma notificação "<agente> precisa
de você", sem o conteúdo do pedido, no máximo uma por minuto para cada agente. A primeira leitura depois de o Web subir só
registra. Enquanto o pedido de um colaborador está aberto, o Web refaz a prova a cada volta: se ela deixa de valer (acesso
revogado, conversa principal trocada), o dono é avisado. Um runner sem resposta não muda nada. Se o envio falha e nenhum
aparelho recebe, inclusive quando as inscrições não puderam ser lidas, o Web tenta de novo na janela seguinte. O link abre as
Sessões do agente; num agente sem painel (o Admin), abre `/`. As consultas ao runner têm teto de 4 MB e 5 segundos, na decisão
também: se o prazo acaba depois de a decisão sair, a resposta é 504 e manda conferir a tela.

### Pergunta de escolha (`AskUserQuestion`)

Quando o agente chama a ferramenta de pergunta, o runner fica em `waiting_input` com `motivo: "pergunta"` e a
atividade traz `alerta: "pergunta"` e `pergunta`: `{id, perguntas:[{pergunta, cabecalho, multipla, opcoes:[{rotulo, descricao}]}]}`
lida do transcript (o `id` é o `tool_use_id`), ou `null` se não deu para ler (a tela manda responder pelo terminal,
na aba Sessões). O Codex não tem essa ferramenta: lá é sempre `null`. Textos passam pela máscara de segredos.

#### `POST /api/v1/agents/<slug>/pergunta`

Corpo: `{"tool_use_id":"<pergunta.id>","respostas":[...]}` com uma resposta por pergunta, na ordem:
`{"opcao":2}` (escolha única, número de 1 a N), `{"opcoes":[1,3]}` (múltipla escolha, sem repetir) ou
`{"texto":"..."}` (escolha única com outra resposta: uma linha, até 2000 caracteres, sem caractere de controle).
Para cancelar: `{"tool_use_id":"...","cancelar":true}`. Exige sessão e `Origin`.

| Status | Quando | O que fazer |
| --- | --- | --- |
| 200 | `{ok:true, agente, tool_use_id}` | Nada. O agente continua sozinho. |
| 400 | Corpo inválido (resposta faltando, número fora do intervalo, texto vazio/longo/com quebra de linha, texto numa pergunta de múltipla escolha) | Corrigir o corpo. Nada foi digitado. |
| 409 | O agente não está esperando uma pergunta, ou o `tool_use_id` não é o da pergunta atual | Atualizar a conversa. Nada foi digitado. |
| 409 `PERGUNTA_JA_MEXIDA` | Alguém digitou no terminal depois que a pergunta abriu; a sequência do chat poderia cair na etapa errada (numa pergunta dupla, a primeira escolha viraria a da segunda). Nada foi digitado | Terminar a resposta pelo terminal, na aba Sessões. A tela mostra o motivo e o link. |
| 409 `PERGUNTA_JA_RESPONDIDA` | A resposta desta pergunta (mesmo `tool_use_id`, mesmo processo) já começou a ser digitada, por esta ou outra aba, inclusive se ficou pela metade. Nada foi digitado agora | Atualizar a conversa. Se o terminal ficou no meio, terminar pela aba Sessões. |
| 409 (do runner, no meio) | O terminal saiu da pergunta durante a digitação (`PERGUNTA_MUDOU`; o erro diz em que tecla parou) | Conferir o terminal na aba Sessões: a pergunta pode ter ficado pela metade. |
| 501 | O runner do agente é antigo e não tem `POST /api/agents/<id>/pergunta` | Atualizar o agente pelo Admin. Até lá, responder pelo terminal. |
| 502 | O runner recusou por outro motivo | Seguir o `howToFix` da mensagem. |
| 504 | O pedido saiu e a resposta do runner não voltou | Conferir o terminal na aba Sessões antes de tentar de novo. |
| 503 | Não consegui falar com o runner | Conferir o serviço do agente e tentar de novo. Nada foi enviado. |

O Web confere o estado e a pergunta e entrega a sequência de teclas ao runner (`POST /api/agents/<id>/pergunta`, abaixo).
O runner digita com 350 ms entre uma e outra: escolha única = o dígito da opção; texto livre = o dígito `opções+1` ("Type something"), o texto e
Enter; múltipla = um dígito por opção marcada e Tab; com mais de uma pergunta, ou com a última de múltipla
escolha, a tela "Review your answers" aparece e o `1` envia; cancelar = Esc. Protocolo conferido no Claude Code
2.1.304. Antes de CADA tecla o runner confere, no mesmo instante da escrita, que o agente
continua em `waiting_input` com `motivo: "pergunta"`, no mesmo `tool_use_id` e no mesmo processo; se a pessoa respondeu pelo
terminal no meio e surgiu um pedido de permissão, o `1` que sobraria aprovaria um comando, então ele para sem escrever o resto.
Enquanto a pergunta está aberta, `POST /send` responde 409 `PERGUNTA_PENDENTE` e não enfileira
a mensagem (ela nunca seria lida, porque o agente só fica ocioso depois da resposta).

#### Rota do runner: `POST /api/agents/<id>/pergunta`

Corpo: `{"tool_use_id":"<id da pergunta>","teclas":["2","\r","1"]}`, de 1 a 40 teclas, cada uma um texto não vazio de até
2000 caracteres. Só Claude (Codex responde 501 `PERGUNTA_SO_CLAUDE`). Sucesso: `{success:true, data:{teclas:N}}`.
Erros: 400 (`TOOL_USE_ID_INVALIDO`, `TECLAS_INVALIDAS`, inclusive um Esc misturado com outras teclas: o Esc só vale sozinho, como `["\u001b"]`); 409 `NO_PTY`, `NAO_ESPERA_PERGUNTA`, `PERGUNTA_DIFERENTE` (nada
escrito), `PERGUNTA_JA_RESPONDIDA` (a mesma pergunta já recebeu teclas, mesmo que pela metade; nada escrito), `PERGUNTA_MUDOU` (parou no meio; o erro diz "tecla N de M") e `RESPOSTA_EM_ANDAMENTO` (uma resposta por vez por sessão;
enquanto dura, `/permissao` e `/input` (com ou sem `submit`, com ou sem `injectWhenIdle`) também respondem 409, e o `terminal_input` do WebSocket é descartado com um aviso `{type:"error", code:"RESPOSTA_EM_ANDAMENTO"}`).
Regra: a resposta pelo chat só vale se ninguém mexeu na pergunta pelo terminal. O runner conta toda escrita no PTY que não é da própria resposta
(`Sessao.escrever`: terminal, `/input`, turnos, permissão) e guarda o contador quando a pergunta abre; se mudou, responde 409 `PERGUNTA_JA_MEXIDA` antes da primeira
tecla, e se mudar no meio da sequência para com `PERGUNTA_MUDOU`. O estado do agente (`GET /api/agents/<id>`) traz
`pendenteId`: o `tool_use_id` da pergunta (ou, em permissão, do pedido mais antigo ainda aberto).
O log registra só a quantidade de teclas e de caracteres, nunca o conteúdo.

## 3. Fila

O Web sempre entrega pelo `/input` com `injectWhenIdle`, e o runner responde 202 mesmo quando vai segurar o
texto. Por isso o `POST /send` consulta o estado do runner na hora e, se ele está `working` ou `waiting_input`,
devolve `fila: {motivo: "resposta" | "permissao"}` junto com `ep_enviado`. O balão da mensagem mostra
"na fila: o agente ainda está respondendo a anterior" ou "na fila: o agente está esperando a sua permissão" e o
aviso some quando a mensagem aparece na conversa (entregue ao agente) ou quando o agente fica ocioso.
Limite: a decisão "foi para a fila" é tirada do estado no instante do envio; se o agente mudar de estado nessa
fração de segundo, o aviso pode faltar ou sobrar.

## Se algo falha

- Trilha vazia com o agente trabalhando: confira `transcripts_dir` no registro (o aviso da conversa já diz).
- Cartão só com Negar: o runner não identificou o pedido (`sem_pedido`). Com um runner antigo, um cartão sem o comando
  quer dizer que o transcript não tinha `tool_use` pendente.
- Arquivos: `lib/trilha.js`, `lib/mascara.js`, `lib/thread.js`, `lib/conversa.js` (`permissao`, `responderPergunta`, `teclasDaResposta`, `entregar`),
  `lib/permissao-card.js` e `lib/vigia-permissao-card.js` (pedido de card),
  `public/trilha-tela.js` (parte pura), `public/conversa.js` e `conversa.css` (desenho). Testes em
  `test/trilha.test.js`.
