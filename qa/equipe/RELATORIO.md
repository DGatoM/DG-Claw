# QA de navegador da tela Equipe (PR #197)

Data: 04/12/2026. Branch `feat/equipe-integracoes-por-funcao`.

## Como foi testado

- Ambiente: `node qa/montar-ambiente.mjs` (DG Claw Web de produção, sem modo dev, com o agente falso Tina e
  um runner falso), numa pasta temporária.
- Navegador: Playwright 1.60 com Chromium headless, uma instância por vez, nas larguras 1440x900 e 390x844
  (no 390 com `isMobile` e toque).
- Roteiros e prints ficam fora do git, em `/tmp/qa-equipe/` (`roteiro.mjs`, `verifica.mjs`, `1440/`, `390/`,
  e o `log.txt` de cada largura).
- Dados só de exemplo: Maria Souza, João Lima, Ana Costa, Bia Ramos, com e-mails `@empresa.com`.

Fluxo exercitado nas duas larguras:

1. Abrir `/equipe` com a lista vazia.
2. Tutorial da página inteiro (botão Tutorial, 4 passos; 5 com as seções abertas) e o `?` de cada seção
   (Pessoas, Cadastro, Funções).
3. Erros: enviar vazio, nome só com espaços, e-mail sem `@`, e-mail sem domínio (`maria@empresa`),
   e-mail repetido.
4. Cadastrar 3 pessoas: Maria (Atendimento, Claude, agente novo), João (Financeiro, ChatGPT, agente Tina
   já existente, com Instagram como extra) e Ana (Marketing, Claude, agente novo).
5. Editar a Ana (nome e motor).
6. Abrir Editar funções.
7. Desligar o João (duas etapas: Desligar, depois Confirmar).
8. Pedir ao Admin na linha da Maria.
9. Medir em cada etapa: rolagem horizontal, tabela ou cartão, alvos de toque abaixo de 32 px, erro de
   JavaScript no console.

## O que passou sem correção

- Nenhum erro de JavaScript na tela Equipe nas duas larguras. Os 502/503 do console vêm do runner falso
  (uso da assinatura, estado do agente), não da Equipe.
- Sem rolagem horizontal no 390 em nenhuma etapa (lista, formulário, funções, tutorial).
- No 390 a tabela vira cartão (`thead` escondido, rótulo em cima de cada campo).
- Nenhum botão, campo ou caixa de marcar com menos de 32 px nas duas larguras (os botões pequenos têm 36 px).
- Tutorial: todos os passos abrem com holofote, a caixa cabe na tela nas duas larguras e cada passo
  responde o que é, como funciona e por que está aqui.
- Erros da API em português e com causa: e-mail sem domínio ("não parece um e-mail válido. Use o formato
  nome@dominio.com."), e-mail repetido ("Já existe uma pessoa ativa na Equipe com o e-mail ...").
- Desligar pede confirmação, e a mensagem diz o que aconteceu com o login e com o agente.
- Pedir ao Admin abre `/a/admin` com o pedido inteiro no campo de mensagem, sem enviar sozinho.
- Nenhuma tela em branco: a lista vazia tem texto explicando o primeiro passo.

## Achados e correções

Todos corrigidos no commit `7c5e9d36` ("Correção na tela Equipe: erros perto do botão, desligadas visíveis
e textos para quem não é técnico"). Só arquivos da tela (`web/public/equipe.{html,js,css}`); a API e o
formato do JSON não mudaram.

| # | Achado | Onde | Correção |
| --- | --- | --- | --- |
| 1 | No celular, o erro do cadastro (e-mail repetido, nome vazio) aparecia no topo da página, uns 3 mil px acima do botão Cadastrar. Quem toca em Cadastrar não vê nada acontecer e acha que travou. | 390, também no 1440 com a lista longa | O erro do formulário aparece logo acima do botão Cadastrar e rola até a vista. As mensagens do topo (cadastro feito, desligamento) também vêm até a vista. Conferido nas duas larguras: "NA VISTA" para vazio, sem e-mail, repetido e sucesso. |
| 2 | Campo vazio dependia da validação do navegador; no Chromium sem idioma configurado saiu "Please fill out this field." e "Please include an '@'...". Nome só com espaços passava pelo navegador e voltava da API como `Informe o campo "nome".` (cara de mensagem técnica). | form | O formulário não usa mais a validação do navegador. Nome vazio: "Escreva o nome da pessoa." E-mail vazio: "Escreva o e-mail da pessoa. Ele vira o login dela no painel." O formato do e-mail continua sendo julgado pela API, que já responde em português. |
| 3 | Quem é desligado sumia da lista sem rastro, embora o tutorial diga que a data fica guardada. Um leigo acharia que apagou a pessoa. | lista | Botão "Ver desligadas" (alterna para "Esconder desligadas"), usando o `?desligadas=1` que a API já tinha. A linha aparece apagada, com "Desligada(o) em 04/12/2026". |
| 4 | Na tabela do desktop as palavras quebravam no meio: "Atendi/mento", "Finance/iro", "Marketi/ng" e o e-mail em três linhas. | 1440 | A célula usa `overflow-wrap: break-word` (a coluna cresce até caber a palavra) e a coluna Pessoa tem largura mínima. Só o e-mail continua podendo quebrar em qualquer ponto. |
| 5 | "O Web não cria agentes": "o Web" é nome interno do componente. | form, dica do Agente | "Esta tela não cria o agente. Se escolher "Criar um agente novo", toque depois em Pedir ao Admin na linha da pessoa." |
| 6 | "Sem login próprio" embaixo de "Funcionando" não deixa claro de quem é o login. | lista, coluna Estado | "Ainda sem login no painel". |
| 7 | A lista de Integrações extras tem 17 itens, vários técnicos (Groq, OpenRouter, Anthropic, ElevenLabs, Pluggy). O leigo não sabe se precisa marcar. | form | Dica acima das caixas: "Só marque se a pessoa precisa de algum sistema além dos da função. Na dúvida, deixe tudo desmarcado." |
| 8 | Pedir ao Admin leva para a conversa do Admin com o texto no campo, mas ninguém avisa que ainda falta tocar em enviar. No celular o campo mostra só o fim do pedido ("Não apague nada nem mude outros agentes..."). | Pedir ao Admin | O aviso depois do cadastro e o passo "Lista da equipe" do tutorial dizem que a conversa abre com o pedido escrito e que é preciso conferir e tocar em enviar. |
| 9 | As etiquetas "Sem leitura" e "Sem uso recente" não estavam no tutorial; a explicação só existia no `title` da etiqueta, que não aparece no toque. | tutorial | O passo "Pessoas e agentes" explica as duas. |

## Observações não corrigidas (fora do escopo desta tela ou da API)

- **Catálogo de integrações com itens repetidos para o leigo:** "Agenda" e "Google Agenda", "E-mail" e
  "Gmail". O catálogo vem da API (`integracoes_catalogo`, lido do mapa de integrações); mudar exigiria mexer
  no catálogo compartilhado com o mapa de integrações. Sugestão para outro PR: agrupar as chaves de IA
  (Groq, OpenAI, Gemini, OpenRouter, Anthropic, ElevenLabs) fora da lista de integrações de pessoa.
- **Mensagem de desligamento cita comando:** "Para apagá-lo, peça ao Admin: dgclaw agente remover tina."
  O texto vem da API (`agente_mantido`). Para o leigo bastaria "Para apagá-lo, peça ao Admin". Não mudei
  porque é texto da API e o comando ajuda quem cola o pedido no Admin.
- **Etiqueta "Sem leitura" com detalhe técnico:** o `title` diz "este agente não é medido (sem casa
  registrada, ou é o Admin)". Vem de `web/lib/integracoes-leitura.js`. A mesma frase aparece na faixa de
  integrações do topo (`integracoes-faixa.js`) em todas as telas do agente falso; com um agente real
  registrado ela não aparece.
- **"Desligada(o)" duas vezes** na linha desligada (Estado e O que falta). Legível, deixei.
- **"ChatGPT (assinatura ChatGPT, Codex)"** na coluna Motor de IA: o "Codex" vem da API (`motor_nome`).
- **Uma pessoa pode ser ligada a um agente que já é de outra pessoa ativa** (no teste, dois João com a Tina).
  Não é erro de tela; fica a pergunta de produto se a API deveria avisar.

## Testes

- `node --test web/test/equipe.test.js web/test/equipe-tela.test.js web/test/menu-lado.test.js
  web/test/design-system.test.js`: 58 de 58 passaram, depois das correções.
- `bash tests/cli/pessoa.sh`: 77 verificações, 0 falharam. O `rodar.sh` não aceita filtro; a bateria
  inteira foi iniciada, mas a VPS reiniciou no meio (por volta das 13h45). Até cair, ela passou sem falha
  por versao, backup, criar, validacao, gestao, cofre, chave-api, tela e tela-diagnostico. A correção
  não toca a CLI, então rodei só o `pessoa.sh`, que cobre o comando da Equipe.

## Prints

Em `/tmp/qa-equipe/1440/` e `/tmp/qa-equipe/390/`, 14 em cada largura, todos do estado já corrigido
(roteiro `/tmp/qa-equipe/prints.mjs`): tela inicial, os 4 passos do tutorial, erro de nome vazio, e-mail
inválido, cadastro feito, e-mail repetido, confirmação de desligar, depois de desligar, lista com as
desligadas, funções e a conversa do Admin com o pedido. Nesta última rodada também não houve rolagem
horizontal nem erro de JavaScript nas duas larguras. Os prints de antes da correção se perderam no
reboot, que limpou o `/tmp`; os achados acima foram anotados a partir deles antes da queda.
