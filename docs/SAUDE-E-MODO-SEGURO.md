# Saúde do agente e modo de segurança

Este documento explica como o DG Claw sabe se o agente está **respondendo** (e não só
"de pé"), o que o dono vê na tela, o que fazer em cada caso e como funciona o modo de
segurança. Cada agente roda no seu container; tudo o que está aqui vale por agente.

## Por que isto existe

Um processo de pé que só devolve recusa, ou "faça login", está tão fora do ar quanto um
processo morto, para quem fala com ele. Dois casos mostraram isso:

- **A resposta cortada pelo filtro de segurança.** Quando o filtro da Anthropic lê uma mensagem
  como ataque, a resposta é cortada no meio e a sessão congela. Reiniciar do jeito normal não
  resolve: a retomada manda o agente reler a mesma conversa, o texto volta e o filtro corta de
  novo. Nesse caso o sinal de "está vivo" continua verde, porque o processo está de pé.
- **O login vencido** (`Login expired · Please run /login`). O runner continua dizendo
  "working", mas cada mensagem do dono se perde numa tela de login e nenhum aviso chega.

Por isso o DG Claw mede também a **resposta**: ele olha o último turno do agente e diz se foi
normal.

## Os quatro estados

| Estado | Cor no selo | O que quer dizer |
| --- | --- | --- |
| `ativo` | verde | O último turno do agente foi normal. Ou ele está trabalhando na sua mensagem agora. |
| `atencao` | amarelo | Algo fora do normal, mas que pode passar sozinho (sobrecarga da Anthropic, um bloqueio que acabou de acontecer, mensagem sem resposta há mais de 10 minutos). |
| `inativo` | vermelho | Ele não vai responder até alguém agir (ou até o limite voltar). |
| `indeterminado` | amarelo ("Sem contato") | Não foi possível medir (sem contato com o runner, sessão que acabou de subir e ainda não conversou). Nunca vira "ativo" por falta de dado. |

## Os tipos (o que deu errado) e o que fazer

| Tipo | Estado | Recomendação | Por quê |
| --- | --- | --- | --- |
| `ok` | ativo | `nada` | |
| `recusa` | inativo (atenção nos primeiros 2 minutos) | `modo_seguro` | O filtro de segurança da Anthropic bloqueou uma resposta. Reiniciar do jeito normal recarrega a mesma conversa e o bloqueio volta. |
| `contexto` | inativo | `modo_seguro` | A conversa ficou grande demais ("prompt is too long"). Só uma conversa nova resolve. |
| `login` | inativo | `refazer_login` | O login venceu. Reiniciar não resolve: ele volta sem login do mesmo jeito. Quem cuida do servidor refaz o login da conta do agente (passo a passo no manual de emergência, seção 3.4). |
| `assinatura` | inativo | `regularizar_assinatura` | O pagamento da assinatura do Claude está pendente ("Your organization's payment is past due"). Só quem paga a conta resolve, em `claude.ai/settings/billing`. Reiniciar não ajuda. |
| `limite` | inativo | `esperar` | O limite de uso da conta acabou (semanal, de 5 horas ou da sessão). A frase diz quando volta, se a mensagem trouxer o horário. |
| `sobrecarga` | atenção (inativo depois de 30 minutos) | `esperar` | 529, 500, "connection lost". Passa sozinho. **Não reinicie**: reiniciar zera o cache e cada resposta fica mais lenta e mais cara enquanto a falha durar. |
| `erro_api` | atenção (inativo depois de 30 minutos) | `esperar`, depois `reiniciar` | Um erro da Anthropic que não foi possível classificar. |
| `sem_resposta` | atenção | `reiniciar` | O dono mandou mensagem há mais de 10 minutos, a sessão está parada e não houve resposta. |
| `sessao_caida` | inativo | `reiniciar` (ou `modo_seguro`, ou `refazer_login`) | O terminal do agente não está rodando. Se a última coisa antes da queda foi uma recusa, a recomendação vira modo de segurança. Se foi um login vencido ou uma chave recusada, reiniciar não basta: refaça o login ou atualize a chave no Cofre antes. |
| `desconhecido` | atenção | `esperar` | Uma resposta fora do normal que o sistema não reconhece. Ela é sinalizada mesmo assim: qualquer coisa diferente do normal aparece. |

O resumo que o `/compact` grava na conversa não conta como mensagem do dono, mesmo citando mensagens antigas dele: ele nunca dispara `sem_resposta`.

Um turno normal **depois** do erro apaga o erro: o problema é passado, volta a `ativo`. Vários erros
seguidos do mesmo tipo são um incidente só, e o "desde" é o do primeiro deles.
As regras acima estão no cabeçalho de `scripts/_lib/saude_sessao.py`.

## De onde vem o dado e onde o dono vê

`scripts/_lib/saude_sessao.py` lê os **últimos ~300 KB** do transcript da sessão (nunca o
arquivo inteiro; um transcript longo passa de 50 MB) e acha o último turno do agente depois da
última mensagem do dono. As assinaturas que ele reconhece:

- **Recusa:** `message.stop_reason == "refusal"` com `stop_details.explanation`, ou o aviso
  `system/informational` "safeguards stopped the response above", ou o companheiro
  `turnCompanion` "stopped by a safety classifier". Os três contam porque, num dos casos
  reais, o primeiro registro nem chegou a ser gravado.
- **Erro de API:** a mensagem sintética do Claude Code (`model: "<synthetic>"`,
  `isApiErrorMessage: true`), classificada pelo `error`, pelo `apiErrorStatus` e pelo texto.
- **Login:** além do transcript, o script consulta `claude auth status --json` sem gastar turno
  (resultado guardado por 5 minutos). Como esse comando olha o diretório de configuração do
  próprio processo, "sem login" só por ele vira `atencao`, nunca `inativo` sozinho.
  Textos reais já vistos, pelo valor de `error`: `rate_limit` ("You've hit your weekly limit",
  "5-hour limit", "session limit"), `server_error` ("API Error: 529 Overloaded", "API Error: 500",
  "The response stopped arriving") e `oauth_org_not_allowed` ("Your organization's payment is past
  due", que é o tipo `assinatura`). A linha "No response requested." também é sintética, mas
  tem `isApiErrorMessage` falso e não é erro.
- **"Prompt is too long":** a expressão que reconhece esse é inferida do texto que o Claude Code
  costuma mostrar e larga de propósito, porque ainda não apareceu num transcript real.

**Na tela do agente** (`panel/lib/rotas-saude.js` e `panel/lib/saude.js`): a rota
`GET /api/saude` do painel traz o campo `diagnostico`, medido na hora e guardado em cache por
20 segundos. Com ele, o painel mostra:

- o **selo** no cabeçalho, com a cor do estado e a frase do motivo;
- a **faixa na aba Conversa**, quando o agente está mal, com o botão certo para aquele caso
  (`panel/public/js/app.js`): **Reiniciar**, **Reiniciar em modo de segurança** ou, para
  `esperar`, **Tentar agora mesmo assim**. Para `login` não há botão: a faixa diz que quem cuida
  do servidor precisa refazer o login.

Quem administra roda o diagnóstico direto no transcript do agente, a partir do servidor:

```bash
F=$(ls -t /var/lib/dgclaw/agentes/<slug>/home/.claude/projects/-home-agente/*.jsonl | head -1)
python3 /opt/dgclaw/app/scripts/_lib/saude_sessao.py --json --jsonl "$F" --sem-checar-vida
```

## O aviso "Erro do sistema" ao dono

Quando o Claude devolve uma resposta de sistema em vez de responder (tipos `login`, `assinatura`,
`limite`, `sobrecarga` e `erro_api`), o `scripts/watchdog.py` avisa o dono pelo `scripts/notify-owner.sh`
**na primeira rodada que vê o incidente** (o timer roda a cada 5 minutos). A mensagem, sem markdown:

```text
⚠️ Erro do sistema · Agente Teste
O Claude devolveu uma resposta de sistema em vez de responder:

"You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits"

O que fazer: esperar a renovação do limite (volta: Dec 5, 1pm (America/Sao_Paulo)) ou trocar de conta ou de plano.
Desde 07h10.
```

- **Um aviso por incidente.** Um incidente é a sequência de erros do mesmo tipo depois da última resposta
  normal. Aviso que não chegou ao dono é tentado de novo na rodada seguinte.
- **Só com a linha real do Claude Code.** O aviso só sai quando o diagnóstico vem da linha sintética de
  verdade (`isApiErrorMessage` e `model: "<synthetic>"`). Um registro intermediário, como a tentativa que o
  CLI ainda vai repetir, não avisa. O login que vem de `claude auth status` ou do Remote Control (sem turno)
  usa o aviso próprio de login ("🔑 ... está sem login ..."), uma vez por incidente.
- **Resfriamento.** Se o mesmo tipo já foi avisado há menos de 15 minutos
  (`DGCLAW_ERRO_SISTEMA_RESFRIA_MIN`), o incidente novo fica pendente: se ainda persistir na primeira rodada
  depois dos 15 minutos, avisa; se recuperar antes, nada sai. Isso evita uma rajada quando a pessoa insiste
  e o erro se repete.
- **Volta.** Quando o diagnóstico volta a `ativo`, há uma resposta normal do assistente (com texto ou chamada de ferramenta, que não seja de subagente) mais nova que o último erro
  avisado e o aviso chegou ao dono, sai uma única mensagem, "✅ Agente Teste voltou a responder.". Uma sessão
  nova que só recebeu a mensagem do dono não conta. Os outros avisos do watchdog não geram esse recado.
- **O texto do Claude é de fora.** O aviso nunca repassa texto livre: ele é reconstruído de moldes conhecidos
  (login vencido, limite semanal, de 5 horas ou da sessão com o horário de volta, API Error com o código e o
  nome padrão, resposta que parou de chegar, conexão perdida, pagamento pendente). Cada pedaço só entra se casar
  uma regra fechada; o que não casa vira só o código "API Error: NNN" ou a categoria em português. A mensagem vai ao
  `notify-owner.sh` pelo stdin, e o registro de falha nunca leva o corpo dela.
- **O erro mais recente vale.** Para os erros de API, vale o último erro terminal, e o "desde" é o início da
  sequência seguida desse mesmo tipo. O código estruturado do `error` (`authentication_failed`, `rate_limit`,
  `server_error`, `oauth_org_not_allowed`) manda sobre o texto.
- **Nunca reinicia.** Reiniciar não resolve nenhum desses tipos, e o aviso vale mesmo com
  `DGCLAW_AUTO_RECOVERY=off`.
- **No runner.** Se o terminal do agente calar e o fim do transcript for essa resposta de sistema, o runner
  devolve o agente a `idle` (motivo `transcript:erro do sistema (<categoria>)`) e solta a fila, em vez de
  deixar o painel mostrando "trabalhando". O hook `StopFailure` também leva a categoria no motivo.
- **Só no Claude.** O Codex não grava essa linha; a exceção está em `docs/PARIDADE-CODEX.md`.

## A fila travada

O agente está ocioso, há mensagem esperando e o runner não consegue digitar (a caixa de texto do terminal não
aparece, tem outra coisa nela ou o programa pediu um Enter a mais). O que acontece, em ordem:

1. **O runner percebe.** Depois de cerca de 45 segundos seguidos assim, ele grava um retrato do momento em
   `telas-travadas/`, na pasta de estado do runner (só o dono do processo lê, os 10 mais novos por conversa): o
   motivo e o que a tela mostrava em sim ou não, sem nenhum texto dela. Depois pede ao terminal para se redesenhar e
   publica `filaTravada` no card. Se a caixa voltar, a fila anda e o caso acaba aqui.
2. **O painel mostra.** A conversa diz há quanto tempo o agente parou de receber mensagens, e o dono recebe um
   aviso no aparelho ao travar e ao voltar.
3. **O agente se recupera sozinho.** O `scripts/watchdog.py` cuida disso, pela escada da próxima seção.
4. **A fila sai na ordem.** As mensagens que esperavam estão no disco e são entregues quando a conversa volta.
   Uma mensagem que chegou a receber Enter, mas ficou sem confirmação, não é reenviada sozinha, para o agente não
   receber duas vezes: ela continua no painel para o dono decidir. Enquanto ela ocupar a caixa, conta como fila travada.

## A escada: o que o vigia faz quando o agente para de responder

O `scripts/watchdog.py` roda a cada 5 minutos dentro do agente. Três sinais abrem um incidente: a fila travada
(acima), o agente que diz estar trabalhando sem saída no terminal nem evento (com mensagem esperando ou, no runner
atual, também sem fila), e a mensagem que ficou sem resposta. Fora a fila, um sinal anterior à última resposta do
agente é descartado.

1. **Reiniciar.** Depois de 3 minutos, quando há prova de que não se perde nada: nenhuma tarefa paralela, nenhum comando em
   segundo plano e ninguém escreveu no terminal. Sem essa prova ele espera 15 minutos e reinicia mesmo assim, porque um
   agente surdo não está fazendo nada pelo dono. O runner confere na hora se a trava ainda é a mesma e se a conversa
   ainda é a que o vigia viu. Se o agente tiver andado ou o dono tiver aberto outra conversa, ele recusa, e nada é
   reiniciado.
2. **Provar.** Processo de pé, fila vazia e agente ocioso não provam nada. O incidente só fecha quando um turno termina
   normalmente depois do reinício (recusa e resposta de sistema não contam, e um erro mais novo no card desfaz a prova).
   Se ninguém escrever, o vigia manda um recado curto pedindo só um "ok" na sessão.
3. **Conversa nova.** Sem prova em 10 minutos, o agente começa outra conversa, com o contexto da anterior (próxima seção). A
   anterior fica guardada. O recado de contexto já pede uma resposta, então o vigia não manda o "ok" depois dele. Num agente que
   ainda não voltou com a versão nova, a conversa nova começa sem o recado e o vigia manda o "ok".
4. **Pedir ajuda.** Sem prova de novo, o vigia avisa que é preciso alguém olhar e para de tentar. Se o recado do "ok" não
   chegou em 3 tentativas, ele não troca a conversa: avisa que não conseguiu confirmar a volta.

**Travou de novo logo depois de um reinício.** Se a trava começou até 5 minutos depois de um reinício pedido (pelo botão ou pela
API) que voltou para a mesma conversa, o vigia pula o passo 1 e vai direto para a conversa nova. O card mostra essa
hora em `reiniciadoEm`. Ligar o servidor, atualizar ou uma queda não contam como reinício pedido.

No runner atual, um passo só conta quando o card confirma, mesmo depois de o runner aceitar o pedido: o processo do
agente subiu depois dele e, na conversa nova, ela aparece com o id pedido. Card com erro, ou processo que subiu e já saiu, é falha. Sem
confirmação o vigia diz ao dono que ainda não confirmou, espera até 10 minutos sem agir e então decide de novo. A
tentativa continua contando no teto.

O dono recebe um aviso quando o vigia age e outro quando há prova de que o agente voltou. O Admin recebe um recado curto de
cada passo (`docs/AVISOS-AO-ADMIN.md`, seção `agente-travado`). Login vencido, assinatura, recusa e contexto param a escada,
porque reiniciar não resolve. Se o último turno acabou em erro de login, limite ou sobrecarga, o vigia espera até 60 minutos,
a não ser que haja mensagem parada na fila; vencido o prazo, o primeiro passo é um recado de "ok" novo. Com o terminal
fechado e o login vencido, ele espera a reconexão. Cada passo conta no teto de 3 reinícios por hora. O Admin não tem este
vigia: quem o reinicia é o painel, com o mesmo teto.

**A escada só existe no runner atual.** No modo clássico, num card do Bunker ou num runner antigo, os mesmos sinais levam só
ao reinício, com o mesmo teto e o aviso de que reiniciou: não há recado de "ok", conversa nova nem aviso de volta. Ali a
fila só leva a reinício quando o runner marcou a trava, e o aviso pede para conferir a conversa antes de reenviar. Sem a
marca (agente ocioso com a fila parada há 15 minutos), o vigia só avisa o dono. Ele também avisa,
uma vez, quando o runner continua recusando o reinício depois de 15 minutos.

**Conversa muito grande.** Acima de 30 MB, e com o agente ocioso há mais de 30 minutos, o vigia abre uma conversa nova antes
que a antiga trave. Isso não conta como problema, e o dono não recebe aviso.

| Ajuste (linha `export NOME=valor` no `.dgclaw/config.sh` do agente) | Padrão | O que muda |
| --- | --- | --- |
| `DGCLAW_AUTO_RECOVERY` | `on` | `off`: só avisa e observa; não reinicia, não abre conversa nova nem manda o recado do "ok" |
| `DGCLAW_FILA_TRAVADA_MIN` | 3 | minutos de trava antes do reinício com prova de que nada se perde |
| `DGCLAW_TRAVADA_FORCA_MIN` | 15 | minutos de trava antes do reinício sem essa prova |
| `DGCLAW_MUDO_MIN` | 10 | minutos sem saída no terminal nem evento, "trabalhando", para contar como travado |
| `DGCLAW_PROVA_MIN` | 10 | minutos de espera pela resposta antes do passo seguinte |
| `DGCLAW_SESSAO_TETO_MB` | 30 | tamanho da conversa que leva a uma nova; `0` desliga |
| `DGCLAW_SESSAO_OCIOSO_MIN` | 30 | minutos ocioso exigidos para essa troca |

O `dgclaw agente reparar` regrava esse arquivo com o padrão. Se você mudou um ajuste, confira o arquivo depois do reparo.

Vale para o Claude e para o Codex. O histórico da falha que deu origem a isto está em `docs/ERROS.md`.

## O botão "Reiniciar em modo de segurança" na conversa

Com o agente sem receber mensagens (a fila travada, acima), a conversa mostra uma faixa com dois botões:

- **Reiniciar em modo de segurança** (o principal): abre uma conversa nova, com contexto. Só o dono pode usar.
- **Reiniciar normal**: refaz o processo e volta para a mesma conversa.

O modo de segurança usa `POST /api/agents/<id>/revive?contexto=1`, o mesmo pedido da escada. O runner encerra a sessão, guarda a
conversa e põe na frente da fila da nova um recado `<plataforma recado="modo-seguranca">` (`runner/src/sessao/contexto.ts`):

| O que havia | O que acontece |
| --- | --- |
| Falas do dono e respostas do agente no painel | As últimas 20, cortadas se longas, vão no recado como registro, não como ordem. |
| Mensagem que comprovadamente não chegou | Continua na fila e é entregue logo depois do recado, inteira. |
| Mensagem que pode ter chegado | Não é repetida. Aparece como pedido sem resposta, com a instrução de conferir o que já foi feito. |
| Mensagens de colaborador, WhatsApp, Telegram e de outro chat | Só a origem, a quantidade e a hora da última. O texto nunca entra. |
| Mensagem do dono retida em uma conversa mais antiga | Só a quantidade e a hora: ela pode ter sido deixada de fora lá por uma recusa. |
| Conversa de outro provedor ou de outra forma de pagar (a escolha mudou antes do reinício) | Só as contagens: o texto não vai para um provedor que não o tinha recebido. Trocar a chave ou o login por outro na mesma forma de pagar não é percebido, como no reinício comum. |
| Conversa em que o filtro de segurança do provedor recusou algo | Nenhum texto dela vai no recado, só as contagens: o motivo pode estar em qualquer fala. |

Os segredos do cofre saem mascarados, e também o que tem cara de segredo: um trecho longo que mistura letras e números, uma chave
privada e o resto da linha depois de um rótulo, como a palavra senha com dois-pontos (a linha de baixo também, quando o valor está nela). Limite: passa uma senha curta que não venha logo depois dessa palavra (por exemplo, "a senha temporária é tal"). Caracteres invisíveis e marcas de envelope são neutralizados. O log registra só contagens.

Pela API do painel: `POST /api/v1/agents/<slug>/reiniciar` com `{"modo": "seguro"}`. Sem o campo, ou com `"normal"`, a conversa
é a mesma. Com `travada_desde` (a data que o estado do agente mostra), o pedido só vale para aquela trava: se ela já acabou, a
resposta é 409 e nada é reiniciado. A faixa sempre manda essa data.

Se a conversa nova travar antes de qualquer fala, o próximo recado repete o contexto da conversa que ela contava. Uma conversa
nova aberta de outro jeito não busca a anterior, porque ela pode ter ido para a quarentena.

Este botão é para o agente que travou. Quando o filtro de segurança recusou a conversa, ou ela ficou grande demais, vale o modo de
segurança com quarentena, descrito mais abaixo.

## O que o dono faz

- **Selo verde:** nada.
- **Selo amarelo:** ler a frase. Na maior parte das vezes é esperar alguns minutos.
- **Selo vermelho:** usar o botão que a faixa oferece (reiniciar, ou reiniciar em modo de
  segurança), ou avisar quem cuida do servidor para refazer o login.
- **Não entendeu o que houve:** abrir a aba **Socorro** (ver `panel/docs/SOCORRO.md`). Ela abre
  um Claude neutro, que lê os registros, explica e pergunta antes de mexer em qualquer coisa.
  Para quem administra, o passo a passo está em `docs/EMERGENCIA.md`.

## O modo de segurança

Quando o problema **está na conversa**, o agente volta numa conversa nova, sem carregar a
anterior. O código é um só (`scripts/_lib/reinicio.py`, ação `seguro`) e serve ao botão do
painel e ao `scripts/modo-seguro.sh`. Passo a passo:

1. **Quarentena.** A mensagem do dono que abriu o turno que travou vai para
   `.dgclaw/quarentena/<data>.json`. Ela fica guardada, nunca é reenviada ao agente, e o painel
   mostra ao dono qual foi (para ele reescrever, se ainda quiser).
2. **O fio.** O `chat-tail.md` antigo é movido para `.dgclaw/modo-seguro/<data>/` e um novo é
   escrito só com a conversa até o último turno bom (`cortarDepoisDe`). Nada é apagado.
3. **A marca.** `.dgclaw/modo-seguro.json` registra motivo, tipo, sessão anterior e o ponto de
   corte. Quem lê a marca: `hooks/session-context.sh` (que, com a marca, só reinjeta o fio
   refeito e avisa o agente que ele está em modo de segurança) e `scripts/auto-compact.py`
   (que descarta qualquer recado de retomada nascido antes da marca).
4. **Sessão nova.** O código pede ao runner do agente `POST /api/agents/<slug>/revive`
   (`runner/src/servidor.ts`): a sessão atual é encerrada e sobe uma nova, e a anterior fica
   guardada em `previousSessionId`.
5. **O recado.** Quando a sessão nova fica ociosa, o agente recebe um recado curto: foi
   reiniciado em modo de segurança por tal motivo, a conversa anterior ficou guardada mas não foi
   carregada, ele deve ler a working-memory, **não** retomar o último assunto sozinho, **não**
   abrir o transcript anterior nem reprocessar anexos e áudios daquela conversa, avisar o dono
   que voltou e perguntar como ele quer seguir. O texto do recado está em
   `scripts/_lib/reinicio.py` (`recado_modo_seguro`).

### As portas que a quarentena fecha

Tirar o fio do caminho não basta: a conversa antiga continua no disco, e várias tarefas agendadas leem o
disco e entregam o que acharam ao agente. Todas consultam a mesma regra,
`scripts/_lib/quarentena.py`:

| Porta | Como ela traria o texto de volta | Onde a regra é aplicada |
| --- | --- | --- |
| Working memory ("Agora", "Últimas conversas", "Ontem") | É montada do transcript e lida em todo boot | `scripts/build-working-memory.py` |
| Reflexão da noite | Digita na sessão "o que se falou hoje" | `scripts/reflection.sh` |
| Busca em conversas | Acha a mensagem pela palavra rara | `scripts/memory_index/conversas_fts.py` |
| Recall de memória | Monta um recado com falas antigas | `hooks/memory-recall.sh` |
| Recado de retomada do auto-compact | Cita o último pedido ao pé da letra | `scripts/auto-compact.py` |

A regra tem dois critérios. **Sessão e horário:** o que a sessão anterior gravou depois do ponto
de corte (corte vazio é a sessão inteira). **Texto:** qualquer trecho que repita 6 palavras
seguidas da mensagem em quarentena (ou a mensagem inteira, se ela for curta), para as fontes que
só guardam o texto. Ela vem de todo `.dgclaw/quarentena/*.json`, **para sempre**, e da marca
enquanto ela existir. Se o dono mandar o mesmo pedido de novo numa conversa nova, a escolha é
dele: a regra só barra o que veio da conversa antiga.

**O que o modo de segurança não protege:** se o próprio agente escreveu o assunto que travou na
working-memory dele (na seção de hoje, por exemplo), ele vai ler isso de novo. Se travar outra
vez, o próximo passo é a aba Socorro, ou quem cuida do servidor olhar a working-memory.

## Para quem administra

Os comandos rodam dentro do container do agente, como o usuário `agente`. O `modo-seguro.sh`
lê do `config.sh` do agente o endereço do runner (gravado pelo `dgclaw agente criar`):

```bash
SLUG=meuagente
podman exec --user agente dgclaw-$SLUG bash /opt/dgclaw/app/scripts/modo-seguro.sh /home/agente/.dgclaw/config.sh --motivo "texto" --dry-run
```

Tire o `--dry-run` para executar (com ele, o script mostra o plano sem mudar nada). Também aceita `--json`.
Os outros dois comandos precisam do mesmo ambiente, então carregam o `config.sh` antes:

```bash
podman exec --user agente dgclaw-$SLUG bash -c '. /home/agente/.dgclaw/config.sh; python3 /opt/dgclaw/app/scripts/_lib/reinicio.py encerrar-modo-seguro'   # encerra a marca à mão
podman exec --user agente dgclaw-$SLUG bash -c '. /home/agente/.dgclaw/config.sh; python3 /opt/dgclaw/app/scripts/_lib/quarentena.py status'              # o que está em quarentena
```

Testes: `python3 scripts/_lib/test_saude_sessao.py`, `python3 scripts/_lib/test_reinicio.py` e
`python3 scripts/_lib/test_quarentena.py` (runner falso, nunca tocam agente real).
