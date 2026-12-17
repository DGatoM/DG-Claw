# Conversa no DG Claw v1

O chat do navegador é o ponto de entrada do DG Claw. Depois de entrar com usuário e senha,
o dono abre a conversa do Admin em `/a/admin` ou escolhe um agente no menu à esquerda.

## Como uma mensagem chega

1. O navegador envia o texto ou anexo para a API autenticada do Web.
2. O Web localiza o agente no registro e encaminha a mensagem ao runner correspondente.
3. O runner entrega a mensagem à sessão Claude Code ou Codex do agente.
4. O agente responde pelo MCP dgchat. O Web acompanha o registro e apresenta a resposta.
5. A conexão de eventos do navegador atualiza a conversa e o estado do agente.

Uma conexão aberta com o painel não significa que o agente está disponível. O cabeçalho
mostra **agente sem sinal** quando o runner não responde. Durante o envio, a gravação de áudio
ou outras ações, ele informa o andamento da ação em curso.

## Admin e primeiro agente

O Admin é a sessão administradora do servidor. O botão **Quero criar meu primeiro agente**
inicia a conversa e o formulário reúne as escolhas do dono. O Admin executa a criação e
acompanha a conexão da assinatura. Uma resposta real de teste libera a apresentação final.

O [fluxo do primeiro agente](../web/docs/PRIMEIRO-AGENTE.md) descreve os estados, o formulário,
a foto e a apresentação com movimento reduzido.

## Conversa, arquivos e visuais

O chat apresenta mensagens, anexos, arquivos e visuais interativos conforme os recursos
habilitados. Os arquivos passam pelas rotas autenticadas do Web. Um visual pode oferecer
botões que enviam uma escolha para a conversa; isso exige a interação da pessoa.

Telegram e outros canais são opcionais. A instalação inicial funciona pelo chat do painel,
sem configurar um bot. O histórico disponível depende dos registros da sessão e das conexões
habilitadas no agente.

## Voz: ouvir a resposta

Com o modo de ouvir (🔊) ligado, a tela manda `voz: true` no corpo do `/send` e o envelope chega ao
agente com `voz="1"` no fim dos atributos: `<dgchat from chat msg ts voz="1">texto</dgchat>`. O
significado é que a resposta vai ser OUVIDA, então o agente responde curto, em frases simples e
faladas, sem tabela, lista longa nem URL. Só o booleano `true` liga (qualquer outro valor sai sem o
atributo) e comando de barra nunca leva a tag. Quem lê o envelope pega `from`, `chat`, `msg` e `ts`
por nome, então o atributo extra passa sem efeito e a tela não o mostra.

Para tocar, a tela pede `POST /api/v1/tts` com `parte`. O servidor limpa o texto (markdown, tabela,
código e link não viram fala), fatia por parágrafo e frase (1º pedaço até 450 caracteres, os demais
até 1200, no máximo 40 pedaços) e devolve o pedaço pedido com `X-TTS-Partes`, `X-TTS-Parte` e
`X-TTS-Chars`. A tela toca em sequência e já pede o próximo enquanto o atual toca. Parar de falar ou
gravar um áudio novo interrompe a fila inteira. O botão 🎧 de cada fala do agente toca ela de novo
(só com o modo de ouvir ligado) e não abre o microfone no fim.

## Modo escondido

O botão 👁 do cabeçalho esconde nomes, valores e contatos de todas as mensagens para mostrar a tela
numa aula. Como funciona, variáveis, cache e limites: [MODO-ESCONDIDO.md](MODO-ESCONDIDO.md).

## Campo de senha na conversa (caixa de cofre)

Quando o dono vai guardar uma chave de API, o agente responde com um bloco ```` ```dgcofre ````
contendo o nome da variável (ex. `GROQ_API_KEY`) e, na segunda linha, um rótulo opcional. A tela
(`web/public/campo-cofre.js`) troca o bloco por um cartão com campo de senha, botão de mostrar,
**Salvar no cofre** e a linha fixa "O valor vai direto para o cofre. Não entra na conversa nem chega
ao agente. Salvar reinicia o agente para a chave valer; a conversa continua de onde parou." O valor
vai por `POST /p/<agente>/api/cofre` (com `aplicar: true`) e nunca entra na conversa, no histórico nem
no `localStorage`; este guarda só o marcador `dgcofre-salvo:<agente>:<hash>`. Nome fora de
`^[A-Z_][A-Z0-9_]{1,63}$` vira bloco de código comum.

- Se a chave já existe, o cartão diz "Já tem uma guardada (final xxxx). Salvar de novo substitui." O
  estado vem do servidor (`GET /p/<agente>/api/cofre`, só nomes e finais), então vale também depois de
  recarregar a página.
- Depois de salvar, o servidor manda ao agente `[cofre] NOME guardada (final xxxx).` (a tela só pede com
  `avisar:true`; o servidor monta o texto e tenta de novo enquanto o agente reinicia). Na conversa a
  mensagem aparece com a etiqueta "do cofre".
- O campo tem `autocorrect="off"`, `data-1p-ignore` e `data-lpignore`; Enter salva, Esc limpa; o que se
  digita ou cola nele não chega aos atalhos da conversa; o alvo de toque é de 44 px e cabe em 320 px.
- A mesma caixa abre pela peça `dv-cofre` da lousa: [VISUAIS.md](VISUAIS.md) e
  [COFRE-NA-CONVERSA.md](COFRE-NA-CONVERSA.md).

## O que a conversa diz depois de enviar

Depois que você envia, a faixa acima do campo de texto mostra um estado verdadeiro. Ela nunca diz "pronto" por falta de
informação: o que o painel não mediu aparece como "ainda não confirmei".

| O que aparece | Quando |
| --- | --- |
| Recebida, o agente vai começar | a mensagem chegou e o agente ainda não confirmou que começou (até 60 s) |
| Na fila | o agente está terminando outra coisa e vai ler a mensagem em seguida |
| O agente ainda não começou a responder | passou de 60 s sem começar e sem fila; aparece o botão **Reiniciar o agente** |
| 1 mensagem não chegou | só quando a recusa é comprovada: o painel ou o runner recusou o pedido, ou o runner confirmou que ele ficou retido sem ser escrito (o balão da conversa tem o reenvio) |
| 1 mensagem sem confirmação de entrega | o pedido pode ter chegado: a resposta do runner se perdeu depois do envio, ou ele não conseguiu provar que o agente recebeu. Olhe a conversa antes de reenviar; o reenvio pede uma confirmação, porque o agente pode executar o pedido duas vezes |
| O painel não conseguiu se autenticar no agente | o agente respondeu, mas recusou a chave do painel (401 ou 403). Ele pode estar trabalhando normalmente; a faixa orienta pedir ao Admin para conferir a chave e não oferece o botão, porque reiniciar não resolve |
| Sem conexão com o painel, reconectando | o stream fechou ou ficou 40 s sem sinal do servidor |
| Conferindo o agente, Enviando | logo depois de enviar, enquanto ainda não chegou a foto do agente ou a mensagem está saindo |
| A sessão do agente caiu e vai reiniciar em N s | a sessão caiu e o runner vai tentar de novo; o botão reinicia na hora |
| A sessão do agente parou, congelou, está suspensa ou foi encerrada | o runner desistiu, a sessão parou de responder ou saiu; o texto só diz "suspensa" ou "parada a pedido" quando o motivo prova, e o botão reinicia |
| A sessão não abriu por causa das restrições, ou parou num aviso do Claude Code | são ajustes de quem administra o DG Claw; a faixa explica e não oferece o botão, porque reiniciar não resolve |
| A última mensagem não foi respondida | limite da assinatura, sobrecarga do provedor ou outro erro de API; sem botão, porque reiniciar não resolve |

O botão **Reiniciar o agente** pede uma confirmação curta e usa o mesmo reinício do menu (`POST /reiniciar`); o agente
tenta retomar a conversa. Depois do pedido a tela diz só que ele foi enviado: ela não acompanha a volta, e a faixa mostra o
estado do agente assim que ele responde. Há um reinício por agente por vez (409 `REINICIO_EM_ANDAMENTO`); se o acesso de quem
pediu cair ou a tela travar antes de o pedido sair, o servidor não o envia. Uma mensagem sem prova de início depois de 10 minutos
vira "Sem confirmação de que o agente começou", sem botão de reinício, até chegar uma prova ou a pessoa dispensar no ×. Quando o serviço do agente não responde, a faixa não oferece botão: diz que ele costuma voltar
sozinho e pede ao Admin para conferir (para o próprio Admin, o comando `systemctl restart dgclaw-admin`).

Comando cru (como `/context`) não vira turno, então não gera o aviso de "ainda não começou". Para o colaborador a faixa não traz comando de servidor nem a fila do dono. Os textos vêm de uma lista fechada em `web/lib/vida-agente.js`. Mensagem de erro do runner, da API ou do terminal nunca
aparece na tela. A decisão da faixa fica em `web/public/estado-agente.js` e o selo do menu (`web/lib/estados.js`) usa a
mesma lista, então os dois concordam. Vale para agentes e para o Admin, no Claude e no Codex (a lacuna do código de erro
de API no Codex está em [PARIDADE-CODEX.md](PARIDADE-CODEX.md)).

## Componentes

| Componente | Responsabilidade |
| --- | --- |
| `web/server.js` | API autenticada, páginas e encaminhamento |
| `web/lib/` | Registro, conversa, mídia e serviços do Web |
| `web/public/conversa.js` | Interface do chat e eventos |
| `runner/` | Sessões dos provedores |
| `scripts/dgchat-mcp/` | Respostas e anexos enviados pelos agentes |

O botão **Tutorial** explica a interface. A [arquitetura](ARQUITETURA.md) descreve os serviços
instalados e a separação entre Admin e agentes.
