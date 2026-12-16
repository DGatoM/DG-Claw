# Erros conhecidos do DG Claw

Registro curto de erros resolvidos: o sintoma exato, a causa confirmada, a correção e a regra que evita repetir.
Ao bater num erro, procure o sintoma aqui antes de corrigir. Cada erro resolvido vira uma entrada.

## 15/12/2026 - Card de agente novo não arranca: convite do renderizador fullscreen do Claude Code

**Sintoma.** Em agentes recém-criados, as sessões paralelas (cards) ficam paradas na colagem do pedido. O log do runner
mostra `não escrevi nada no terminal: a tela não mostra com clareza a caixa de composição (pode haver um diálogo, um menu
ou outro marcador)` ou, às vezes, `a tela mudou no meio da colagem`. O `dgclaw-card estado` mostra `na fila: 1` e
`primeiro turno ainda não observado`. Agentes antigos funcionam normalmente.

**Causa confirmada.** O Claude Code 2.1.296 (a versão fixada na imagem) abre, em cada sessão nova, o convite
`Try the new fullscreen renderer?` com as opções `1. Yes, try it` e `2. Not now`, até o contador
`fullscreenUpsellSeenCount` do `.claude.json` chegar a 3. Agentes antigos já tinham passado por ele três vezes; os
novos não. Reproduzido no CLI real: com o convite aberto, uma colagem de 4 mil caracteres é engolida inteira, e o foco
padrão está em "Yes, try it", então um Enter trocaria o renderizador para o modo de tela cheia.

Fator secundário: nos containers a imagem instala o Claude Code como root (`npm install -g`), então o auto-update sempre
falha para o usuário `agente` e mostra `Auto-update failed: no write permission to npm prefix`, redesenhando a tela no
começo da sessão. No servidor (o Claude do Admin) o auto-update funciona e fica como a pessoa configurou.

**Como o runner lê a tela, e por que ele travou em vez de errar.** O runner conversa com o CLI por um terminal (PTY):
ele digita o pedido como uma pessoa e confere o resultado lendo a tela. O buffer que ele lê é o fluxo bruto do terminal,
com o histórico todo, e o CLI desenha com movimento de cursor (come espaços e quase não quebra linha). Por isso:

- cada diálogo conhecido tem um detector próprio em `runner/src/sessao/telas.ts`, que compara o texto sem espaços e em
  minúsculas e só considera o diálogo aberto se ele for a última coisa desenhada desde a última limpeza de tela. Um
  diálogo já respondido, ou alguém citando o texto dele na conversa, não pode disparar;
- antes de digitar, `lerCaixa` precisa achar a caixa de composição com evidência positiva (marcador `❯` com bordas, ou o
  rodapé conhecido). Tela que não se confirma é "indeterminada", e aí o runner não digita: o lado do erro escolhido é
  esperar, nunca digitar por cima de um menu ou de um rascunho do dono.

O convite não estava na lista de diálogos conhecidos. O runner viu um marcador `❯` sem a caixa em volta, classificou a
tela como duvidosa e, corretamente, não digitou. Só que ninguém respondia o convite, e o pedido ficava parado para sempre.

**Correção.**

1. Prevenção a cada spawn do Claude (`runner/src/provedores/claude.ts`, `marcarConvitesComoVistos`): grava
   `fullscreenUpsellSeenCount` com 3 no `.claude.json` quando a contagem ainda é menor, preservando as outras chaves.
   Isso acontece uma vez na vida do agente, antes de o CLI subir, como já é feito com o aviso do auto mode e a confiança
   nas pastas. A preferência `autoUpdates` do servidor não é tocada.
2. Settings por sessão (`runner/src/sessao/configuracao.ts`): `tui: "default"`, que some com o convite e mantém o
   renderizador clássico (o fullscreen usa a tela alternativa, que o leitor do runner não entende). O auto-update fica
   desligado só nos containers, por `ENV DISABLE_AUTOUPDATER=1` no `container/Containerfile`; o Claude do servidor
   continua se atualizando.
3. Rede de segurança (`runner/src/sessao/telas.ts`, `conviteDescartavelNaTela`, e `runner/src/sessao/digitacao.ts`,
   `vencerConviteDescartavel`): o runner reconhece só dois convites, `Try the new fullscreen renderer?` (`1. Yes, try
   it`, `2. Not now`) e `Teach auto mode about your environment?` (`1. Yes`, `2. Not now`, `3. Don't show again`), com
   título e opções exatos, nessa ordem, sem opção extra e com a dica de teclas no fim. Qualquer outra tela, mesmo com
   "Not now", não recebe tecla. Vale só no motor Claude. Antes de apertar a tecla ele relê a tela e confere que o agente
   não está trabalhando nem esperando permissão ou pergunta. Então aperta só o número do "Not now", sem Enter, e espera o
   convite sumir ou dar lugar ao outro convite conhecido (isso conta como avanço; o limite é de 3 respostas). Se o mesmo
   convite não fechar em 3 segundos, não digita, não repete a tecla e devolve o erro `runner:convite-nao-fechou`, com o
   que fazer. Para a fila, esse erro é tela bloqueada: o pedido volta para a frente e não fica retido.

Os testes usam a gravação real da tela do 2.1.296 (`runner/test/fixtures/claude-2.1.296-convite-fullscreen-*.raw`).

**Regra.** Todo diálogo novo do Claude Code ou do Codex que aparece na frente da caixa ganha detector em `telas.ts`,
teste com a tela gravada do CLI real e uma resposta segura (ou um erro claro, quando responder mudaria uma escolha do
dono). Ao subir a versão fixada do CLI na imagem, abra uma sessão nova num agente recém-criado e confira se surgiu
algum diálogo de primeira vez.
