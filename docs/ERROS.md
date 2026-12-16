# Erros conhecidos do DG Claw

Registro curto de erros resolvidos: o sintoma exato, a causa confirmada, a correção e a regra que evita repetir.
Ao bater num erro, procure o sintoma aqui antes de corrigir. Cada erro resolvido vira uma entrada.

## 15/12/2026 - Card de agente novo não arranca: convite do renderizador fullscreen do Claude Code

**Sintoma.** Em agentes recém-criados, as sessões paralelas (cards) ficam paradas na colagem do pedido. O log do runner
mostra `não escrevi nada no terminal: a tela não mostra com clareza a caixa de composição (pode haver um diálogo, um menu
ou outro marcador)`. O `dgclaw-card estado` mostra `na fila: 1` e `primeiro turno ainda não observado`. Agentes antigos
funcionam normalmente.

**Causa.** O Claude Code 2.1.296 (a versão fixada na imagem) abre, em sessões novas, o convite
`Try the new fullscreen renderer?` até vê-lo 3 vezes. Agentes antigos já tinham passado por ele; os novos não. Com o
convite aberto, a colagem é engolida, e o runner, que só digita quando reconhece a caixa de mensagem na tela, esperava
para sempre.

**Correção.** O settings por sessão (`runner/src/sessao/configuracao.ts`) define `tui: "default"`. Com `tui` definido o
CLI não abre o convite, e "default" mantém o renderizador clássico (o fullscreen usa tela alternativa, que o leitor de
tela do runner não entende).

**Fora desta correção.** O convite "Teach auto mode about your environment?" do mesmo CLI aparece no meio da sessão e cai
no caminho seguro que já existe: o runner não digita numa tela que não reconhece.

**Regra.** Convite de preferência visual do CLI (como a escolha do renderizador) se resolve pelo settings da sessão, em vez
de o runner apertar teclas. Isso vale só para preferências: confirmações de confiança e de permissão continuam com o dono. Ao
subir a versão fixada do CLI na imagem, abra uma sessão nova num agente recém-criado e confira se surgiu algum diálogo
de primeira vez.
