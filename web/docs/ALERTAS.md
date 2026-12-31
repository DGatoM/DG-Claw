# Resultados e pedidos

## As marcas

No começo do texto ou da legenda da mesma tool de reply, use `[RESULTADO] ` para uma
entrega importante pronta (o que o dono vai querer ver no fim do dia) e
`[PRECISA DE VOCÊ] ` para trabalho parado esperando decisão, aprovação ou um dado dele.
Um espaço ou quebra de linha deve separar a marca do conteúdo. Também valem as grafias
`[PRECISA DE VOCE]` e `[PRECISA_DE_VOCE]` e, por compatibilidade, os nomes antigos
`[ENTREGA]` (resultado) e `[PEDIDO]` (precisa de você).

```text
[RESULTADO] O arquivo ficou pronto: https://exemplo.com/arquivo
[PRECISA DE VOCÊ] Parei antes de publicar. Você autoriza?
```

Mensagem de rotina, de andamento e confirmação simples não levam marca.

Vale para agentes Claude e Codex e para respostas no DG Chat, Telegram e WhatsApp.
O Web remove o prefixo da exibição e desenha no balão uma borda de 3 px (verde para
resultado, amarelo escuro para "precisa de você"). Texto do dono, saída de comando de
barra, avisos do sistema, emojis sozinhos, marcações no meio da frase e blocos de código
não geram marca. O canal externo original pode mostrar a tag.

Toda mensagem da conversa traz o campo `marca` (`resultado`, `precisa_de_voce` ou
`null`). O campo `alerta` (`entrega` ou `pedido`) continua existindo e acompanha a marca.

A pilha na direita mostra ✅ para resultado e ⚠️ para "precisa de você". Tocar retira o
ícone na hora, carrega a origem e destaca o balão. Se a gravação falhar, o aviso volta com
explicação. A borda continua depois de visto. Não há expiração automática nem tela de
gestão. **Reconhecer um pedido não significa autorizá-lo.** Responda na conversa. O botão
`?` da pilha e o Tutorial da página explicam o uso.

## Modo Resultados

A bolinha com ícone de prancheta, no grupo de atalhos da conversa, fica sempre à mostra,
com o número de avisos que ainda não foram vistos. Tocar nela troca a conversa pela lista
de resultados do dia (`GET /resultados`): só as mensagens marcadas, a faixa "Resultados de
hoje, N resultados, M precisam de você" e o botão "Dia anterior". **A lista mostra só os
resultados que ainda estão na conversa:** depois que a conversa do agente recomeça, o que
saiu dela não aparece mais ali. Tocar numa mensagem sai do modo, leva até ela na conversa e
retira o aviso dela. Tocar na bolinha de novo ou apertar Esc volta exatamente para onde a
conversa estava. Um pedido de senha ou chave não mostra o campo na lista: abra a mensagem na
conversa. Com o modo escondido ligado, a lista mostra apenas o tipo e a hora: o texto nem
entra na página, e a lista é refeita quando o modo é ligado ou desligado. A lista aberta
acompanha a conversa: marca nova, trocada ou retirada e conversa que recomeça atualizam o dia
exibido, sem mudar a posição de quem está lendo.

## Bolinhas por usuário

No menu, em Configurações, o interruptor "Bolinhas de tarefas finalizadas" esconde a pilha
de avisos (a bolinha Resultados continua). A escolha é de cada usuário (o dono e cada
colaborador têm a sua) e fica no servidor, então vale em todos os aparelhos.

## API

A interface usa as mesmas rotas que agentes podem chamar. Todas usam a sessão do
login existente. Escritas exigem também `Origin` aceito pelo Web, como as outras
rotas. O acesso continua restrito ao registro de agentes desta instalação.

- `GET /api/v1/agents/<id>/alertas`: `{ok:true,alertas:[{id,mensagem_id,ep,tipo}],avisos:[]}`.
- `GET /api/v1/agents/<id>/alertas/<id-alerta>/mensagem`: origem e sequência até o
  fim da conversa, para navegar sem lacuna, inclusive fora da janela inicial.
- `POST /api/v1/agents/<id>/alertas/<id-alerta>/visto`: `{ok:true}`, idempotente.
  404 quando não pertence ao agente e 503 quando não conseguiu persistir.
- `GET /api/v1/alertas/docs.md`: este documento.
- `PATCH /api/v1/agents/<id>/messages/<id da mensagem>/marca`, corpo
  `{"ep": <número>, "marca": "resultado" | "precisa_de_voce" | null}`: marca uma mensagem
  que já está na conversa. `ep` é obrigatório. Resposta
  `{ok:true, mensagem:{id, ep, marca, alerta}}`. 404 quando nenhuma mensagem tem aquele
  `ep` (e `id`), 400 para mensagem do dono, de comando ou de sistema, e para marca ou `ep`
  inválidos. A marca gravada vale por cima do prefixo, e `null` tira inclusive a marca que
  veio do prefixo. **A marca feita à mão muda o balão e a lista de resultados, e não cria
  aviso na pilha.** Num aviso que já existe (o das marcas postas pelo agente), trocar a marca
  troca o ícone e desmarcar o esconde. Quem pode:
  quem está logado e já vê aquela conversa (o dono, e o colaborador só no agente dele). O
  agente, pela caixa, não alcança essa rota.
- `GET /api/v1/agents/<id>/resultados?dia=AAAA-MM-DD&tipos=resultado,precisa_de_voce`: as
  mensagens marcadas do dia, em ordem, no formato de `/messages`, tiradas só da conversa atual. Sem `dia`, vale hoje no
  fuso do Web. Dia inválido, futuro ou com mais de 60 dias: 400 com o motivo. Resposta
  `{ok, dia, mensagens, contagem:{resultado, precisa_de_voce}, dia_anterior, avisos}`. A
  `contagem` é do dia inteiro, mesmo com `tipos`. `dia_anterior` é o último dia anterior
  ainda na conversa que esta rota aceita, ou `null`.
- Nas duas rotas acima, o acesso é conferido de novo depois que a conversa é lida: sessão
  encerrada ou acesso revogado dá 401, tela travada dá 423, e agente removido ou recriado no
  meio do pedido dá 409.
- `GET` e `POST /api/v1/preferencias/bolinhas`: `{bolinhas_tarefas}`,
  padrão `true`. O `POST` aceita esse campo booleano. Campo
  desconhecido ou valor que não é booleano: 400 dizendo quais existem. A caixa dos agentes
  recebe 403.

As mensagens em `/messages`, `/stream` e `/wait` incluem `marca`, `alerta: entrega|pedido`
(quando marcadas) e texto limpo. O reconhecimento é compartilhado entre aparelhos, com atualização
em até 10 segundos enquanto a página está aberta. Falha na fonte aparece em
`avisos`, sem apagar os lembretes já guardados.

## Estado e distribuição

Os avisos ficam em `<DGCLAW_WEB_DATA>/alertas/<slug>.json` e as marcas feitas à mão em
`<DGCLAW_WEB_DATA>/marcas/<slug>.json`, os dois escritos por substituição atômica com modo
0600. O arquivo de marcas guarda só a referência (id da mensagem, instância do agente, marca
e hora), sem o texto, que é sempre lido da conversa. Mensagem que saiu da conversa não
aparece na lista e não volta pela marca. Um agente removido e criado de novo com o mesmo nome
não herda marcas. As preferências das bolinhas ficam em
`<DGCLAW_WEB_DATA>/preferencias/bolinhas.json`. O `dgclaw backup` leva as marcas e
as preferências também quando a pasta de dados do Web fica fora de `/var/lib/dgclaw`.
Arquivo inválido gera erro explícito e nunca é substituído por uma lista vazia. Enquanto o de
marcas estiver inválido, as marcas feitas à mão ficam suspensas (os balões e a pilha mostram só
o que o agente marcou) e marcar responde 503; os avisos das marcas do agente continuam entrando. Uma entrada isolada
inválida é ignorada, com registro no log, e as outras continuam valendo.

O transcript continua como fonte da conversa. Os avisos da pilha guardam uma cópia da mensagem
marcada pelo agente, para que o toque ainda funcione após a troca de sessão. O modo Resultados
não lê essa cópia. Na leitura inicial, os alertas de todo o transcript disponível são
registrados antes da paginação. A leitura incremental existente é preservada.

A implementação comum em `web/` vale para todos os agentes e instalações do
produto, sem nomes, credenciais ou caminhos de clientes fixos. Os templates de
instruções dos agentes também ensinam a marcação.

Validação: `node --test --test-concurrency=1 web/test/*.test.js`, `node --check` nos arquivos JS e smoke por curl.
O Web usa Node nativo, sem dependências ou bundler; seus fontes são o artefato de
produção. A suíte geral é `bash tests/rodar.sh`.
