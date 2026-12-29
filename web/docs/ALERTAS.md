# Resultados, pedidos e citação de mensagens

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
hoje, N resultados, M precisam de você" e o botão "Dia anterior". Tocar numa mensagem sai
do modo, leva até ela na conversa e retira o aviso dela. Tocar na bolinha de novo ou
apertar Esc volta exatamente para onde a conversa estava. Com o modo escondido ligado,
a lista mostra apenas o tipo e a hora: o texto nem entra na página, e a lista é refeita quando
o modo é ligado ou desligado. Toque no resultado para ler a mensagem com o filtro de
privacidade da conversa.

## Bolinhas por usuário

No menu, em Configurações, o interruptor "Bolinhas de tarefas finalizadas" esconde a pilha
de avisos (a bolinha Resultados continua). A escolha é de cada usuário (o dono e cada
colaborador têm a sua) e fica no servidor, então vale em todos os aparelhos.

## Citar uma mensagem antiga

O ícone de seta no balão copia o trecho daquela mensagem para o campo de texto, como citação
Markdown: até 200 caracteres, uma linha `> ...` por linha, seguidos de uma linha em branco. O que
já estava digitado continua lá, depois da citação. É o mesmo que copiar e colar: a pessoa vê,
edita e envia como uma mensagem comum, pela rota `/send` de sempre. Nada é enviado sozinho.

Com o modo escondido ligado, ou quando a mensagem tem um token do Telegram, a seta não copia nada
e a tela avisa.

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
  veio do prefixo. Marcar cria o alerta não visto dela, e desmarcar o remove. Quem pode:
  quem está logado e já vê aquela conversa (o dono, e o colaborador só no agente dele). O
  agente, pela caixa, não alcança essa rota.
- `GET /api/v1/agents/<id>/resultados?dia=AAAA-MM-DD&tipos=resultado,precisa_de_voce`: as
  mensagens marcadas do dia, em ordem, no formato de `/messages`. Sem `dia`, vale hoje no
  fuso do Web. Dia inválido, futuro ou com mais de 60 dias: 400 com o motivo. Resposta
  `{ok, dia, mensagens, contagem:{resultado, precisa_de_voce}, dia_anterior, avisos}`. A
  `contagem` é do dia inteiro, mesmo com `tipos`. `dia_anterior` é o último dia anterior
  com conversa que esta rota ainda aceita, ou `null`.
- `GET` e `POST /api/v1/preferencias/bolinhas`: `{bolinhas_tarefas}`,
  padrão `true`. O `POST` aceita esse campo booleano. Campo
  desconhecido ou valor que não é booleano: 400 dizendo quais existem. A caixa dos agentes
  recebe 403.

As mensagens em `/messages`, `/stream` e `/wait` incluem `marca`, `alerta: entrega|pedido`
(quando marcadas) e texto limpo. O reconhecimento é compartilhado entre aparelhos, com atualização
em até 10 segundos enquanto a página está aberta. Falha na fonte aparece em
`avisos`, sem apagar os lembretes já guardados.

## Estado e distribuição

O estado fica em `<DGCLAW_WEB_DATA>/alertas/<slug>.json`, escrito por substituição
atômica com modo 0600. A mesma gravação atualiza a marca retroativa e seu aviso. As preferências das bolinhas ficam em `<DGCLAW_WEB_DATA>/preferencias/bolinhas.json`.
Preserve os dois arquivos em backups e atualizações. Arquivo inválido gera
erro explícito; nunca é silenciosamente substituído por uma lista vazia.

Cada aviso pertence à instância do agente (o campo `instancia` do registro ou, nos agentes
antigos, a casa dele). Aviso gravado por versão anterior não tem instância: ele continua no
arquivo e aparece na pilha e em `/resultados`, mas só para o dono. O colaborador vê apenas os
avisos da instância atual. Quando a mensagem de um aviso antigo ainda está na conversa, a
instância atual registra o aviso dela e mantém o que já tinha sido visto. Agente sem `instancia`
e sem casa legível fica sem instância: todos os avisos dele aparecem só para o dono.
O transcript continua como fonte da conversa. Somente as mensagens marcadas têm
uma cópia da origem no estado do alerta, para que o toque ainda funcione após a
troca de sessão. Essa cópia guarda o necessário para mostrar a mensagem: do anexo ficam só o
tipo e o nome. O arquivo abre enquanto a mensagem está na conversa; depois disso, a tela mostra a
mensagem e avisa que o arquivo não está mais disponível. Isso só retira o link do resultado: não
revoga o acesso a uma URL já obtida, que continua valendo enquanto o Web mantiver o registro da
mídia e as permissões permitirem, e passa a servir o conteúdo novo se outro arquivo ocupar o mesmo
caminho. Na leitura inicial, os alertas de todo o transcript disponível
são registrados antes da paginação. A leitura incremental existente é preservada.

A implementação comum em `web/` vale para todos os agentes e instalações do
produto, sem nomes, credenciais ou caminhos de clientes fixos. Os templates de
instruções dos agentes também ensinam a marcação.

Validação: `node --test web/test/`, `node --check` nos arquivos JS e smoke por curl.
O Web usa Node nativo, sem dependências ou bundler; seus fontes são o artefato de
produção. A suíte geral é `bash tests/rodar.sh`.
