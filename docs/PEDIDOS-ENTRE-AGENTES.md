# Pedidos entre agentes

Um agente passa uma tarefa a outro, o outro aceita, avisa quando bloqueia e devolve o resultado. Quem pediu
acompanha tudo, e o dono não precisa levar recado de um lado para o outro. No comando e na API, cada pedido
desses se chama **repasse**, para não se confundir com a fila de pedidos do dono (`web/docs/PEDIDOS.md`).

## 1. O problema

Numa revisão técnica com três agentes, o dono precisou cobrar o andamento do Admin, perguntar ao revisor o que
faltava, levar o diagnóstico (sete arquivos ausentes) à coordenadora e levar ao Admin o pedido dela. Cada passo
esperou por ele, e nenhum ficou registrado como aceito, bloqueado ou devolvido.

## 2. O que já existia e o que falta

| Peça | O que ela já faz | O que faltava |
| --- | --- | --- |
| [Quadro de avisos](QUADRO-DE-AVISOS.md) | leva um recado curto de um agente a outro | estado: ninguém aceita, bloqueia nem devolve |
| [Mesa de tarefas](MESA-DE-TAREFAS.md) | mostra ao dono o que cada agente faz | ligação entre quem pediu e quem faz |
| Fila de pedidos | acompanha o que o dono pediu a um agente | vale só entre o dono e um agente |
| [Caixa do agente](CAIXA-DO-AGENTE.md) | identifica o agente e leva o pedido dele ao Web | nada, é reaproveitada |
| Runner (`injectWhenIdle`) | entrega um recado quando o agente fica livre, no Claude e no Codex | nada, é reaproveitado |
| Cards (`dgclaw-card`) | abrem um ajudante do próprio agente | não falam com outro agente, e continuam assim |

O repasse é uma frente nova do Web (`web/lib/repasses.js`), com uma aba nova na Mesa e um subcomando novo do
`dgclaw-mesa`. Não há porta, serviço, chave nem canal novo. O quadro continua servindo para contar algo à
equipe. Quando o agente precisa de algo de volta, ele usa o repasse.

## 3. O ciclo

```
criar ──► aguardando_dono ──(dono libera)──► enviado ──► aceito ──► devolvido ──► concluido
   └────────(par já liberado)───────────────────┘          │  ▲         │
                                                 bloquear ▼  │ responder │ reabrir
                                                       bloqueado ◄───────┘ (volta a aceito)
```

| Estado | O que quer dizer | Quem age agora |
| --- | --- | --- |
| `aguardando_dono` | há um texto novo de quem pediu esperando a liberação do dono | dono |
| `enviado` | o destinatário foi avisado e ainda não aceitou | destinatário |
| `aceito` | o destinatário está fazendo | destinatário |
| `bloqueado` | parou, com a categoria, o motivo e o que precisa | quem pediu (ou o dono) |
| `devolvido` | o resultado está pronto para conferência | quem pediu |
| `concluido` | quem pediu conferiu o resultado | ninguém |
| `recusado` | o destinatário não aceitou, ou o dono negou | ninguém |
| `cancelado` | quem pediu desistiu | ninguém |
| `interrompido` | o dono parou | ninguém |
| `expirado` | ficou 7 dias sem movimento | ninguém |

Uma resposta ou reabertura de quem pediu que precise do dono também passa por `aguardando_dono`: liberada, vai a
`aceito`; negada, volta a `bloqueado` ou `devolvido`. Só a negativa do pedido inicial leva a `recusado`. Enquanto
espera, o destinatário vê na lista que o repasse existe, sem o texto e sem receber recado.

Os cinco últimos encerram o repasse. Um `devolvido` sem conferência por 48 horas vira `concluido` sozinho,
e o histórico diz que foi pelo prazo. Categorias do bloqueio (lista fechada): `falta_arquivo`, `falta_acesso`,
`falta_informacao`, `decisao_do_dono`, `erro_tecnico`, `depende_de_outro`.

Tudo o que alguém escreve vira uma **mensagem** do repasse, que não muda depois de gravada. O dono libera
exatamente o texto que leu.

## 4. Quem pode o quê

| Ação | Quem |
| --- | --- |
| criar | agente ou Admin |
| aceitar, recusar, bloquear, devolver | só o destinatário |
| responder (em `bloqueado`), reabrir e concluir (em `devolvido`) | quem pediu, ou o dono |
| cancelar | quem pediu |
| liberar, negar, mostrar ao Admin, interromper, pausar tudo, revogar liberação | **só o dono, logado no painel** |

A identidade vem da caixa (agente), do socket privado do host (Admin) ou do login (dono), nunca de um campo do
pedido. Um agente removido e recriado com o mesmo nome é outra instância: não herda repasses nem liberações.

### Quem vê

- **Agente:** só os repasses em que ele é uma das pontas. Para os outros a resposta é "não existe". O
  destinatário não vê texto que ainda espera liberação.
- **Dono:** todos, com o texto inteiro e o histórico. O colaborador não vê a aba nem a API.
- **Admin:** o estado, as pontas, os horários e a categoria do bloqueio de todos. O texto livre escrito por um
  agente só aparece para ele depois que o dono libera aquela mensagem (seção 6).

## 5. Um agente não usa outro para driblar permissão

Cada agente continua com as permissões, as restrições, o cofre e a casa que o dono deu a ele. O repasse leva
texto e nada mais. Ele nunca conta como autorização do dono. Além disso:

1. **O par precisa de liberação.** O primeiro pedido de A para B espera o dono, que escolhe **Liberar só este**,
   **Liberar sempre de A para B** ou **Negar**. A liberação vale num sentido só e pode ser revogada.
2. **"Só este" vale para o texto lido.** Se quem pediu escrever de novo no mesmo repasse (resposta ou reabertura)
   e o par não estiver liberado, o texto novo também espera o dono.
3. **Toda origem precisa de liberação.** Se A pediu a B, e B quer pedir a C por causa disso, não basta B estar
   liberado para C: A também precisa estar. Sem isso, A alcançaria C por meio de B. O servidor não sabe se B copiou o
   texto, mas sabe o que B podia ler. Então cada mensagem guarda, na hora em que é escrita, as suas **origens**: o
   autor e as origens de tudo que ele podia ler de outros naquele momento, em repasse aberto ou encerrado há menos de
   1 hora. O agente não declara nem omite nada, e o que ficou gravado não muda depois.
   - **A resposta de um agente comum não traz o nome dele** a quem perguntou, para um coordenador poder consultar
     vários. O que ela traz de terceiros conta. A tela avisa disso na hora de liberar sempre.
   - **Agente com restrição ou com colaborador conta sempre**, também quando só respondeu. Vale o mais rígido entre o
     que ele era ao escrever e o que é agora.
   - **Texto preso por causa de um terceiro só tem "Liberar só este".** A liberação permanente de B para C não cobriria o
     que veio de A, então a tela diz de quem é o conteúdo e não oferece o "sempre" ali.
   - **O Admin não é ponte.** Ele não precisa de liberação própria, mas conta tudo que o dono mostrou a ele, por 1 hora
     a partir da exibição ou enquanto o repasse estiver aberto.
   - **O destinatário** não precisa de liberação para receber o que ele mesmo escreveu. Um agente recriado com o
     mesmo nome é outro.
4. **Agente com restrição ou com colaborador passa sempre pelo dono.** Se o dono limitou o que A pode fazer
   (`dgclaw agente restricoes`), ou se A atende um colaborador, a opção "sempre" não existe para A. Um
   `restricoes.json` ilegível conta como restrição.
5. **As instruções dizem o mesmo.** O recado, o comando e o guia do agente dizem que o repasse é pedido de outro
   agente e não ordem do dono, que o destinatário só aceita o que já poderia fazer sozinho, que o que depende de
   aprovação do dono vira bloqueio `decisao_do_dono`, e que é proibido pedir a outro o que foi negado a você.

**O que isto não resolve.** Um agente enganado por uma mensagem de fora pode escrever um pedido que parece
legítimo, e num par liberado para sempre o dono não lê antes. Por isso a tela lembra, na hora de liberar, que o
"sempre" é para agentes em cuja fonte de trabalho o dono confia. O item 3 tem prazo: o
agente guarda na conversa e na memória o que leu, e depois de uma hora o servidor não liga mais uma coisa à outra. A
garantia permanente é a liberação do par (itens 1, 2 e 4), e este item reforça o uso em cadeia. E a resposta de B (bloqueio ou resultado) chega a A sem
liberação, porque foi A quem pediu: por isso ela também é apresentada como texto de outro agente, e não como ordem.

## 6. O Admin

O Admin roda como root e não lê texto que venha de fora (`docs/AVISOS-AO-ADMIN.md`). Os agentes leem WhatsApp,
e-mail e páginas, então o que eles escrevem é tratado como texto de fora.

- **Agente pede ao Admin:** sempre espera o dono, a cada texto. Não existe "sempre" para o Admin.
- **Admin pede a um agente:** segue direto, porque o Admin só conversa com o dono. Se ele estiver tratando o pedido de
  um agente (seção 5, item 3), espera o dono.
- **Agente responde ao Admin:** o Admin fica sabendo na hora do estado e da categoria. O texto aparece quando o
  dono toca em **Mostrar ao Admin** naquela mensagem. Texto que o dono não liberou, ou negou, não pode ser mostrado.
- O recado ao Admin tem só o número do repasse e um rótulo de lista fechada.
- O Admin usa `sudo dgclaw repasse ...`, com as mesmas ações do `dgclaw-mesa repasse`. Por esse caminho não dá
  para liberar nada. Quem tem root no servidor sempre poderia alterar o arquivo de dados; a trava impede o
  engano, não um root malicioso.

## 7. Limites contra loop

| Limite | Valor |
| --- | --- |
| repasses criados por agente | 10 por hora e 30 por dia |
| repasses abertos por quem pede | 10 no total e 3 para o mesmo destinatário |
| tamanho da corrente aberta (A pede a B, que pede a C...), contando os dois lados | 3 |
| pedir a alguém que já está na corrente aberta | recusado, também quando um agente responde ou reabre e quando o dono libera: use `bloquear` ou `devolver` |
| textos de quem pediu depois do primeiro (respostas e reaberturas) | 5 por repasse; o dono pode escrever além disso |
| lembrete ao destinatário parado (60 min em `enviado`, 4 h em `aceito`) | um por repasse |
| tentativas de entregar um recado que o runner recusou | 10, uma por minuto |

As contas saem do arquivo gravado, então reiniciar o Web não zera limite. A recusa diz qual limite foi atingido
e o que fazer.

## 8. Como o dono acompanha e interrompe

Na Mesa, aba **Entre agentes** (`/mesa#repasses`):

- os que esperam o dono vêm primeiro, com o texto inteiro e os botões **Liberar só este**, **Liberar sempre de A
  para B** e **Negar**. Chega também um aviso no aparelho, sem o texto;
- depois os bloqueados, os parados, os em andamento e os encerrados;
- cada cartão mostra quem pediu, para quem, o estado, há quanto tempo, de quem mais pode haver conteúdo e a conversa completa;
- **Interromper** encerra o repasse e avisa as duas pontas, que param no próximo momento livre. Para parar na hora
  o que um agente está fazendo, use o botão **Parar** da conversa dele;
- **Pausar tudo** recusa qualquer ação dos agentes e do Admin nos repasses e segura os recados até **Retomar**. Um recado
  já entregue à fila do agente ainda pode aparecer, mas tem só texto fixo, e qualquer ação dele é recusada;
- **Liberações** lista os pares liberados, com **Revogar**. Revogar não encerra o que já está aberto.

## 9. Entrega

O Web grava primeiro e avisa depois. O recado vai pelo runner com `injectWhenIdle`, igual no Claude e no Codex, e
tem **só texto fixo** e o número do repasse. O conteúdo o agente lê com
`dgclaw-mesa repasse ver <id>`. Se o runner recusar, o repasse continua valendo e o recado é tentado de novo;
entrega incerta não é repetida, para não duplicar.

Dados em `<dados do Web>/repasses/repasses.json` (0600, gravação segura). Arquivo ilegível ou com campo faltando nunca é sobrescrito: as
rotas respondem 503 com o motivo. Encerrados saem depois de 90 dias.

## 10. O comando

```bash
dgclaw-mesa repasse criar --para revisor --titulo "Revisar o módulo de login" --texto "..." [--link URL]
dgclaw-mesa repasse aceitar 12
dgclaw-mesa repasse bloquear 12 --categoria falta_arquivo --texto "Faltam sete arquivos: ..."
dgclaw-mesa repasse responder 12 --texto "Os arquivos estão em ..."
dgclaw-mesa repasse devolver 12 --texto "Revisado, dois ajustes" [--link URL]
dgclaw-mesa repasse concluir 12
dgclaw-mesa repasse reabrir 12 --texto "Faltou o caso X"
dgclaw-mesa repasse recusar 12 --texto "Não tenho acesso a esse sistema"
dgclaw-mesa repasse cancelar 12 [--texto "..."]
dgclaw-mesa repasse ver 12
dgclaw-mesa repasse listar [--todos]
```

No servidor, o Admin troca `dgclaw-mesa repasse` por `sudo dgclaw repasse`.

## 11. A API

Erros seguem o padrão do Web: `{ "ok": false, "erro": "frase em português", "erros": { "campo": "motivo" } }`.

| Rota | O que faz |
| --- | --- |
| `GET /api/v1/repasses?estado=abertos\|todos` | lista o que quem chama pode ver (padrão `abertos`; `todos` traz os 100 encerrados mais recentes, e `encerrados_fora` diz quantos ficaram de fora). Só o dono recebe `mensagens` na lista; os demais leem em `GET /<id>` |
| `POST /api/v1/repasses` | cria: `{para, titulo, texto, link?}` |
| `GET /api/v1/repasses/<id>` | um repasse, com as mensagens |
| `POST /api/v1/repasses/<id>/<ação>` | `aceitar`, `recusar`, `bloquear`, `responder`, `devolver`, `reabrir`, `concluir`, `cancelar` com `{texto?, link?, categoria?}` |
| `POST /api/v1/repasses/<id>/liberar` | dono: `{modo: "este"\|"sempre", mensagem: n}` |
| `POST /api/v1/repasses/<id>/negar` | dono: `{mensagem: n, texto?}` |
| `POST /api/v1/repasses/<id>/interromper` | dono: `{texto?}` |
| `POST /api/v1/repasses/<id>/mostrar-admin` | dono: `{mensagem: n}` |
| `GET` e `PUT /api/v1/repasses/pausa` | dono: `{pausado: true\|false}` |
| `GET /api/v1/repasses/liberacoes` | dono: os pares liberados |
| `DELETE /api/v1/repasses/liberacoes/<de>/<para>` | dono: revoga |
| `GET /api/v1/repasses/docs.md` | este documento |

Título até 120 caracteres; texto até 2000; link `http(s)` até 500. O texto do dono passa pela
anonimização do agente que lê, quando ela vale para o que o dono digita. Caracteres de controle e os que escondem ou
invertem texto são recusados, para o dono ler o mesmo que o agente.

`liberar` e `mostrar-admin` levam o número da mensagem que o dono leu; `negar` também; `responder`, `reabrir` e `concluir`
feitos por ele levam em `mensagem` o número da última que estava na tela. Se já houver outra pendente, a resposta é
409 e a tela recarrega.

```json
{
  "ok": true, "pausado": false, "agora": "2026-12-29T20:10:00-03:00",
  "contagem": { "aguardando_dono": 1, "bloqueados": 1, "parados": 0, "abertos": 3 },
  "repasses": [{
    "id": 12, "de": "coordenadora", "de_nome": "Coordenadora", "para": "revisor", "para_nome": "Revisor",
    "para_admin": false, "de_admin": false,
    "titulo": "Revisar o módulo de login", "estado": "bloqueado", "aberto": true, "parado": false,
    "categoria": "falta_arquivo",
    "origens": [{ "slug": "gerente", "nome": "Gerente" }],
    "pendente": null,
    "sempre_permitido": true, "sempre_motivo": null,
    "acoes": ["responder", "interromper"],
    "criado_em": "2026-12-29T19:40:00-03:00", "atualizado_em": "2026-12-29T19:58:00-03:00",
    "recado": { "situacao": "entregue", "erro": null },
    "mensagens": [
      { "n": 1, "por": "coordenadora", "por_tipo": "agente", "por_nome": "Coordenadora", "tipo": "pedido", "texto": "...", "link": null,
        "categoria": null, "em": "2026-12-29T19:40:00-03:00", "liberada": true, "admin_ve": false, "oculta": false }
    ]
  }]
}
```

`origens` diz de quem mais, além de quem pediu, pode haver conteúdo no que ele escreveu e foi liberado ou espera o dono; só o dono e o Admin a recebem.
`pendente` é o número da mensagem que espera o dono, ou `null`. `por_tipo` é `dono`, `admin`, `agente` ou `sistema`, e é
ele, nunca o nome, que diz quem escreveu. `acoes` é o que quem chama pode fazer agora.
`sempre_permitido` diz se a opção "sempre" existe, e `sempre_motivo` explica em português quando não existe.
`recado.situacao` é `pendente`, `entregue`, `incerta` ou `falhou`. Mensagem que quem chama não pode ler vem com `oculta: true`, `texto: null` e
`link: null`; o título também vem `null` para o Admin enquanto a mensagem 1 estiver oculta. Tipos de mensagem: `pedido`,
`bloqueio`, `resposta`, `resultado`, `reabertura`, `recusa`, `cancelamento`, `interrupcao`, `sistema`.

## 12. Critério de pronto

1. `web/test/repasses.test.js` passa pelo ciclo criar, liberar, aceitar, bloquear, responder, devolver e concluir
   pela caixa de verdade, com runner falso, e confere que nenhum recado leva texto livre.
2. Há um teste para cada linha das seções 4, 5, 6 e 7, inclusive a corrente A, B, C e o reinício do Web.
3. `bin/test/dgclaw-mesa.test.sh` cobre o subcomando, e `tests/cli` cobre o `dgclaw repasse`.
4. `tests/rodar.sh` verde, sem root.
5. A aba funciona em 1440 e em 390 pixels de largura, sem rolagem horizontal.
6. O ciclo roda com um agente no Claude e um no Codex.
