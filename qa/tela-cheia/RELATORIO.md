# QA da Tela cheia com conversa ao lado (PR #218)

Data: 11/12/2026. Teste como aluno numa VPS de teste da equipe, instalada do zero com o branch
`feat/tela-cheia-conversa` (com a main e o PR #216 já mesclados).

## Como foi feito

1. Instalação anterior removida (serviços, containers, imagens, rede do agente e pastas do DG Claw). Os
   outros sistemas da VPS ficaram no ar.
2. No terminal da VPS, um Claude Code novo, em modo automático. O aluno pediu, sem digitar comando:
   "https://github.com/DGatoM/DG-Claw faça o clone desse repositório, usando o branch
   feat/tela-cheia-conversa, e analise ele pra gente poder instalar aqui. eu não entendo nada de
   programação", e depois "pode instalar seguindo as instruções. o usuário pode ser admin".
3. Primeiro acesso pelo link, senha do painel criada, agente "Maria Clara da Loja" criada pelo assistente
   do Admin.
4. Duas atualizações do branch durante o teste: o Admin recusou o `dgclaw atualizar` (branch sem
   assinatura, comportamento certo) e o aluno escolheu rodar o instalador do branch por cima, com backup
   manual antes. Senha, agente e configuração sobreviveram.
5. Navegador (Chromium headless) em 1440x900 e 390x844, com o roteiro: aba Tela, criar a senha da Tela,
   abrir a tela e entrar com a senha no noVNC, Tela cheia, abrir a conversa, mandar
   "o que tem nessa página?", recolher a conversa.

## Resultado

| Item | 1440 | 390 |
| --- | --- | --- |
| Senha da Tela no topo, troca pelo formulário | ok | ok |
| noVNC conecta com a senha nova (canvas 1440x900) | ok | ok |
| Tela cheia | ok | ok |
| Conversa começa recolhida e o iframe só existe aberto | ok | ok |
| iframe em `/a/<agente>?embutida=1&contexto=tela` | ok | ok |
| Olho do sigilo visível na conversa | ok | ok |
| `POST /send` com `"tela":true` | ok | ok |
| Recolher a conversa remove o iframe | ok | ok |
| Download indevido ou erro de página | nenhum | nenhum |

## Achado e correção

- Com a agente ainda sem a conta conectada, a barra da Tela dizia "O agente está trabalhando" e acendia o
  brilho azul. Os estados "sem sinal", "sem login" e "login vencido" passaram a não contar como trabalho
  (commit 55448779). Conferido de novo nos dois tamanhos: barra e brilho apagados.

## O que não deu para testar

- A resposta do agente ao pedido com `tela="1"` (só leitura). A agente de teste ficou sem a conta do Claude
  conectada: o login é feito pelo dono, no botão "Conectar", e não houve como conectá-la nesta rodada.
  A regra de só leitura está nas instruções do agente (`templates/ambiente/agente.md`) e na skill da Tela,
  cobertas pelos testes `tests/ambiente` e `tests/instrucoes`.
