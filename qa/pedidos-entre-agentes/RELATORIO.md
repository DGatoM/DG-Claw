# QA de tela - Pedidos entre agentes

Data: 29/12/2026. Servidor real do painel, agentes simulados, dados inventados. Navegador Chromium sem janela.
Os prints ficam fora do repositório.

| Tamanho e tema | Rolagem horizontal | Botão menor que 32 px | Erro no console |
| --- | --- | --- | --- |
| 1440 x 900, claro | não | nenhum | nenhum |
| 390 x 844, claro | não | nenhum | nenhum |
| 390 x 844, escuro | não | nenhum | nenhum |

## O que foi exercitado, conferindo o estado no servidor

- Pedido entre dois agentes, bloqueio por falta de sete arquivos e resposta do dono: volta para "fazendo".
- Pedido ao Admin: aviso de que ele tem acesso ao servidor inteiro, sem a opção "Liberar sempre".
- Liberar só este, liberar sempre (com confirmação), negar e interromper.
- Mostrar ao Admin um texto de agente.
- Pausar tudo e retomar, ver encerrados, lista de liberações e visita guiada.
- Título e texto com HTML aparecem como texto e não executam. Endereço comprido quebra a linha.

## Corrigido nesta rodada

- Botão "Tutorial" repetido na aba: ficou só o do cabeçalho.
- Selos "enviado", "recusado" e "interrompido" com pouco contraste no tema escuro.
