# QA do valor do modelo fora dos erros e logs (PR #249)

Data: 21/12/2026. Commit testado: `6a64ae05`. KVM 8 de teste, Ubuntu 24.04, Claude Code 2.1.354 no terminal,
Codex CLI 0.167.1 na imagem dos agentes, Chromium headless em 1440x900 e 390x844.

## Resultado

| Item | Resultado |
| --- | --- |
| Instalação do branch pelo assistente, sem o aluno digitar comando | passou |
| Painel em 1440 e 390 | passou |
| Codex com modelo fora da lista | passou |
| Claude com modelo fora da lista | passou |
| Troca pelo painel para modelo fora da lista | passou, com a observação abaixo |
| Codex CLI real com modelo válido | passou |

## 1. Instalação

A instalação foi feita **por cima** de uma 1.2.2 de teste, com backup antes. Não foi uma VPS limpa.

1. O aluno pediu ao Claude Code, em português, para baixar, analisar e instalar o branch, com a imagem dos agentes.
2. O assistente clonou, leu as mudanças, rodou o ensaio, fez o próprio backup e rodou o `install.sh`.
3. Ele pediu autorização para reiniciar o Admin e recriar a agente. O `dgclaw agente recriar` parou para mostrar 15
   arquivos de sistema que só existiam no container, e o assistente pediu um segundo ok antes de seguir.
4. `dgclaw status` mostrou `DG Claw 1.2.2 (commit 6a64ae05f24a)`. Segundo a comparação do assistente, a senha do
   painel, o cadastro dos agentes e as instruções do Admin ficaram idênticos.

## 2. Painel no navegador

Login, lista de agentes, conversa, Admin, cartão "Modelo e autenticação" e janela "Trocar", nas duas larguras.

- Nenhuma rolagem horizontal e nenhuma tela em branco.
- Zero erros de console na navegação, igual à medição feita na versão anterior antes de instalar. Os únicos erros
  registrados foram provocados: respostas 4xx/5xx dos testes de recusa e as consultas com o runner parado de propósito.

A agente que já existia não tem login do Claude, então a conversa dela mostra o convite para conectar. Uma resposta
real do Claude **não** foi testada.

## 3. Modelo fora da lista

Foram usados dois marcadores fictícios: um com formato de chave (`sk-teste-` e 24 letras x) e um sem (`marcador-ficticio-249`).
O segundo é necessário porque o painel já mascarava textos com formato `sk-`, e o primeiro sozinho passaria também na main.

| Cenário | O que aconteceu |
| --- | --- |
| Agente criado com `--provedor codex --auth api --modelo <marcador>` | abriu no Claude (origem `padrao`); log: "O modelo informado não existe para Codex na API. Os válidos: ..." |
| `provedor.json` com Codex e marcador | abriu no Claude |
| `provedor.json` com Claude e cada marcador | "O modelo informado não existe para Claude na assinatura. Os válidos: ..." |
| Troca pelo painel, Codex e Claude | HTTP 400 com a mesma mensagem, sem o valor |
| Conversa aberta com o runner parado | log do Web: "Uso a reserva do registro de agentes.", sem o valor |

Busca por texto exato dos dois marcadores no fim dos testes: **0 ocorrências** no log do runner (139 linhas), no journal
do container, que inclui o painel (802), no journal do Web e do Admin (223), em `/var/log/dgclaw` e no `GET /api/provedor`
do runner. O valor continua nos arquivos de configuração do agente (`runner.json`, `config.sh`, `agentes.json`), como
na main: o PR trata de erros e logs.

### Observação sobre o `(informado)`

Um modelo fora da lista é recusado com 400 pela validação e não gera linha no log do painel. O `(informado)` só é gravado
quando a troca quebra com um erro inesperado. Para exercitar esse caminho, a requisição foi feita direto ao painel do
agente com um `provedor` malformado, porque o Web atende essa rota antes e, com o mesmo pedido, falha sem citar o modelo:

```
[provedor] trocar o modelo do agente quebrou (entrada: {..., "modelo":"(informado)","temChave":false}): TypeError: ...
```

## 4. Codex CLI real

Feito na própria KVM 8 de teste, em modo chave de API. O mesmo agente dos testes acima foi trocado pela janela
"Trocar" para Codex, na API, `gpt-5.6-terra`. O cartão mostrou "GPT-5.6-Terra, na API", e o agente respondeu a uma
pergunta pela conversa em cerca de 9 segundos. A chave usada não apareceu no log do runner, no journal do container nem
no do Web. O login do Codex pela assinatura não foi testado.

## Mudanças feitas depois deste teste

O QA acima vale para `6a64ae05`. Depois dele, o Web deixou de copiar o corpo de erro do runner na lista de comandos, e o
runner deixou de citar um trecho do `provedor.json` malformado. Esses dois casos não foram refeitos no navegador: são
cobertos por `web/test/api.test.js`, `web/test/comandos.test.js` e `runner/src/escolha.test.ts`, que rodam na CI de cada commit.

## Depois do teste

O agente de teste foi removido, e a chave dele saiu do cofre e do disco.
