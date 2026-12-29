# Verificação do painel Recursos da empresa

Em 9 de dezembro de 2026, o roteiro de bancada abriu a tela pelo menu do Admin em Chromium. Nas duas larguras foi possível abrir o tutorial, publicar uma skill, atribuí-la ao agente e editar o arquivo-mestre. O roteiro confirmou a nova versão e mediu a largura da página.

| Ambiente de teste | Resultado |
| --- | --- |
| Painel em 1440 × 900 e 390 × 844 | Aprovado nos dois tamanhos, sem rolagem horizontal |
| Dois containers Podman descartáveis | A nova versão ficou disponível no container em execução. O segundo agente ficou sem acesso. A montagem somente leitura e a retirada da permissão foram verificadas. |
| Chromium na imagem de agente, com provedor simulado | Login, renovação após expiração, desafio humano e pausa após senha recusada passaram sem uso de conta ou crédito externo. |
| Unidade systemd com UID/GID subordinados em Podman | A conferência da unidade aceitou a revisão aplicada, leu o ambiente global sintético e recusou a partida quando o selo foi retirado. |
| Backup e restauração | 81 verificações passaram em raízes temporárias, incluindo as casas com o mesmo nome e identidades diferentes, um caminho personalizado do cofre e uma versão de skill incompleta. |
| Dois donos da instalação | Login individual, rotação de senha, acesso ao cofre, identificação na auditoria e revogação de um dono mantendo a sessão do outro passaram nos testes Web. |
| Atualização pelo Admin em VPS de teste | No commit `2bfc537`, o Admin atualizou a instalação após o backup integral. Login pelo formulário, menu do Admin, tutorial, catálogo, manual, cadastro e revogação de token passaram em Chrome a 1440 e 390 px. A revogação do segundo dono encerrou sua sessão. |

O navegador abriu `/empresa` no próprio domínio do painel. A prova da interface usou o servidor Web, as rotas reais da aplicação e registros sintéticos. A ativação do agente foi simulada nessa prova. O teste de distribuição em Podman usou a imagem instalada com a rede desligada.

## Capturas

[Captura em 1440 × 900](https://raw.githubusercontent.com/DGatoM/DG-Claw/699773b08b92b1c3e4ab43eb9e7088750125e949/qa/evidencias/empresa/empresa-1440.png)

[Captura em 390 × 844](https://raw.githubusercontent.com/DGatoM/DG-Claw/699773b08b92b1c3e4ab43eb9e7088750125e949/qa/evidencias/empresa/empresa-390.png)
