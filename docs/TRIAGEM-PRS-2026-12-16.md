# Triagem dos PRs abertos do DG Claw, 16/12/2026

Base: main em b4f00f51 (versão 1.2.1, 12/12). 39 PRs abertos. Triagem só de leitura: nada foi mergeado, comentado ou empurrado.

## Resumo

1. **Prontos para mergear agora (3):** #230, #229, #219 (CI verde, sem conflito, Codex registrado). Os Dependabot #224, #225, #226 têm CI verde e mudança pequena, mas ainda dependem da revisão do Codex no commit exato e do ok do dono. O #227 fica a uma rodada do Codex de estar pronto.
2. **Falta só atualizar com a main (conflito apenas no CHANGELOG, 17 PRs):** #218, #207, #205, #204, #198, #196, #195, #194, #192, #190, #186, #185, #179, #175, #220 e, com o Codex ainda pendente, #188 e #217. Resolver por união do CHANGELOG, sem force-push.
3. **Travados por trabalho de verdade (11):** conflito em código (#197, #191, #189, #193, #152, #122, #107), CI vermelho (#221 cobertura, #210 painel, #217 shell, #193, #152), Codex pendente ou sem rodada no head (#232, #188, #175, #194, #124, #210, #191).
4. **Obsoletos ou para decidir o fim (4):** #33 (Enterprise, marcado NÃO MERGEAR, 131 commits atrás), #107 (demonstração, rascunho, 76 atrás), #152 (OpenCode, 33 atrás, 3 rodadas sem sair limpa), #163 (contribuição externa de i18n, sem CI rodando). Nenhum foi superado por PR já mergeado; estão parados e defasados.
5. **Urgentes para o cliente que já instalou:** #230 (agentes voltam sozinhos depois de reiniciar o servidor), #229 (agente parado no convite do renderizador do Claude Code), #232 (áudio no iPhone), #228 (falha de segurança alta no `ws` do WhatsApp), #221 e #190 (digitação travando em mensagem longa ou caixa alta), #207 (Enter perdido), #189 (reinício automático da sessão que cai). O #192 (aviso de risco na instalação nova) está em retrabalho por outra sessão e não foi avaliado aqui.

## Tabela

Idade em dias desde a abertura. "Segurança" = seção "Revisão de segurança e credenciais" no corpo. "Codex" = revisão adversarial registrada.

| Nº | Título (resumo) | Idade | CI | Conflito | Segurança | Codex | Veredito |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 232 | Áudio e avisos de conexão no celular (iOS) | 0 | 6 ok, 6 rodando | não | sim | pendente | Falta CI terminar, Codex e teste como aluno |
| 230 | Agentes voltam sozinhos após reiniciar o servidor | 0 | verde | não | sim | 8 rodadas, lista branca | **Pronto** (conferir a nota da última rodada) |
| 229 | Convite do renderizador fullscreen do Claude Code | 0 | verde | não | sim | limpo | **Pronto** |
| 228 | ws 8.23.2 e cross-spawn (segurança de dependências) | 1 | cobertura cancelada | não | sim | não registrado | Falta rodar a cobertura de novo e Codex |
| 227 | sort e comm com LC_ALL=C na conferência de personalizações | 1 | verde | não | sim | não registrado | Falta Codex |
| 226 | Dependabot: actions (3 atualizações) | 2 | verde | não | n/a | pendente | Pendente: Codex no commit exato e ok do dono (minor) |
| 225 | Dependabot: runner (ws 8.23.2, @types/node) | 2 | verde | não | n/a | pendente | Pendente: Codex no commit exato e ok do dono (patch) |
| 224 | Dependabot: express-rate-limit 8.7.6 | 2 | verde | não | n/a | pendente | Pendente: Codex no commit exato e ok do dono (patch) |
| 223 | Dependabot: baileys 6.7.24 para 7.2.1 | 2 | verde | não | n/a | n/a | Cuidado (major) |
| 221 | Caixa de composição do Claude mais alta que a tela | 5 | cobertura vermelha | não (1 atrás) | sim | limpo | Falta cobertura verde |
| 220 | Modo Resultados na conversa | 5 | sem checks | CHANGELOG | sim | limpo | Falta atualizar com a main e rodar CI |
| 219 | Conferência da assinatura: chave oficial publicada | 5 | verde | não | sim | limpo | **Pronto** |
| 218 | Tela do agente: tela cheia e conversa ao lado | 5 | verde | CHANGELOG | sim | limpo (rodada 18) | Falta atualizar com a main |
| 217 | Aviso de assinatura que se explica sozinho (rascunho) | 5 | shell vermelho | CHANGELOG | sim | limpa nas rodadas citadas | Falta atualizar, corrigir shell e sair de rascunho |
| 210 | Gravação a prova de queda (rascunho) | 7 | painel vermelho | CHANGELOG | sim | não saiu limpo, decisões do dono pendentes | Falta Codex limpo, painel e decisão do dono |
| 207 | Injetor: Enter conferido no transcript | 9 | verde | CHANGELOG | sim | fechado na 6ª rodada por decisão do dono | Falta atualizar com a main |
| 205 | Primeiros passos de quem instala sozinho | 11 | verde | CHANGELOG e INSTALL.md | sim | limpa | Falta atualizar e marcar teste no Codex |
| 204 | Log de erros e escada de resolução nas instruções | 11 | verde | CHANGELOG | sim | limpo | Falta atualizar com a main |
| 198 | Relatório noturno de uso (desligado por padrão) | 12 | verde | CHANGELOG | sim | 3 rodadas, pontos tratados | Falta atualizar e confirmar rodada final limpa |
| 197 | Tela Equipe, integrações por função | 12 | shell vermelho | CHANGELOG, menu-lado.js, server.js, teste | sim | rodadas registradas | Falta resolver conflito em código e shell |
| 196 | `dgclaw implantacao verificar` (frota) | 12 | verde | CHANGELOG | sim | limpa | Falta atualizar com a main |
| 195 | Playbook de implantação (documentação) | 12 | verde | CHANGELOG | sim | rodadas registradas | Falta atualizar com a main |
| 194 | Z-API Omni ao lado da clássica | 12 | verde | CHANGELOG | sim | pendente | Falta Codex e atualizar |
| 193 | Envio de arquivos: erro claro com nomes ocupados | 12 | runner e cobertura vermelhos | uploads.js | sim | 1 rodada, função não usada pela rota | Falta conflito, CI e decidir se vale (função não usada) |
| 192 | Aviso de risco em instalação nova | 12 | verde | CHANGELOG | sim | 2 rodadas | **Em retrabalho por outra sessão** |
| 191 | Estado da conversa sempre verdadeiro e botão Reiniciar (rascunho) | 12 | verde | CHANGELOG e ciclo.ts | sim | rodada nova pendente, mockup sem aprovação | Falta conflito, Codex e aprovação do dono |
| 190 | Digitação: mensagens longas presas | 12 | verde | CHANGELOG | sim | 6 rodadas, todas BLOQUEANTE | Falta Codex limpo (ver nota) |
| 189 | Reinício automático com retomada (rascunho) | 13 | runner vermelho | CHANGELOG, ciclo.ts, watchdog.py | sim | última BLOQUEANTE | Falta conflito, runner e Codex |
| 188 | Instalador confere a versão da pasta | 13 | cobertura cancelada | CHANGELOG, README, install.sh | sim | pendente | Falta tudo: conflito, CI e Codex |
| 186 | Auto-compactação padrão perto de 150 mil | 13 | verde | CHANGELOG e codex.ts | sim | 5 rodadas, AJUSTES | Falta conflito em código e confirmar Codex final |
| 185 | Aviso de segurança no primeiro acesso (rascunho) | 13 | verde | CHANGELOG | sim | 14 rodadas, última AJUSTES | Sobreposto ao #192, ver nota |
| 179 | App Android oficial | 16 | verde | CHANGELOG, admin.md, rodar.sh | sim | 8 rodadas BLOQUEANTE, pendências de lançamento | Falta atualizar e decisão do dono (impressão da chave do Google Play) |
| 175 | Sessão do agente mais leve (conectores e plugins) | 18 | verde | CHANGELOG e 3 arquivos de templates | sim | head sem rodada do Codex | Falta conflito e rodada no head |
| 163 | i18n pt/en (contribuição externa) | 21 | sem checks | não verificável (branch de fork) | não | registra rodadas locais | Falta CI aprovado, seção de segurança e revisão do dono |
| 152 | Provedor OpenCode | 27 | runner e cobertura vermelhos | 5 arquivos | sim | 3 rodadas, nenhuma limpa | Parado, ver nota |
| 124 | Termo de contribuição (CLA) | 30 | verde | não (57 atrás) | sim | AJUSTES, rodada limpa pendente | Falta Codex limpo e decisão do dono |
| 122 | Isolamento da origem dos painéis | 34 | verde | CHANGELOG, web/lib/auth.js, proxy.js, server.js, teste | sim | AJUSTES corrigidos | Falta conflito em código e Codex no head |
| 107 | Modo demonstração (rascunho) | 37 | verde | muitos arquivos, 76 atrás | não | em andamento | Obsoleto na prática |
| 33 | Enterprise (NÃO MERGEAR) | 59 | 4 vermelhos | 131 atrás | não | não | Obsoleto, decidir fechar |

## Dependabot

| PR | O que muda | Tipo | CI | Recomendação |
| --- | --- | --- | --- | --- |
| #224 | express-rate-limit 8.7.5 para 8.7.6 (painel) | patch | verde | Seguro |
| #225 | ws 8.23.1 para 8.23.2 e @types/node 26.6.11 para 26.6.12 (runner) | patch | verde | Seguro |
| #226 | actions/setup-node 7.1.0 para 7.2.0 e codeql-action (3 atualizações) | minor | verde | Seguro |
| #223 | @whiskeysockets/baileys 6.7.24 para 7.2.1 (WhatsApp) | **major** | verde | **Cuidado:** troca de versão maior da biblioteca do canal de WhatsApp. CI verde não prova que o pareamento, o envio e as travas anti-banimento seguem funcionando. Só entra depois de teste real com número de teste, nos dois motores, e revisão do Codex. |

Observação: o #225 e o #228 sobem o mesmo `ws` 8.23.2 em lockfiles diferentes (runner e canal de WhatsApp). Não conflitam entre si.

## Notas por PR

**Prontos**
- **#230:** reescrito de lista negra para lista branca depois de três rodadas voltarem com a mesma classe de achado; vieram mais cinco rodadas (4 a 8). Confirmar no corpo que a rodada 8 saiu limpa antes do merge. Corrige agente que fica parado depois de reiniciar o servidor.
- **#229:** corrige o agente do Claude Code parado no convite do renderizador fullscreen. Exceção registrada em `docs/PARIDADE-CODEX.md` (o Codex não tem esse convite).
- **#219:** 18 commits, Codex com rodadas 1 a 9 BLOQUEANTE e fechamento limpo. Tem 1 commit de atraso da main, sem conflito.

**Falta pouco**
- **#227:** correção pequena e útil (conferência de personalizações quebrava em ambientes com `comm` do uutils, ordem de locale). Falta só a revisão adversarial registrada.
- **#228:** a cobertura foi cancelada, não falhou. Rodar de novo. A correção é para a GHSA-37g9-w4hg-h9qr (DoS por pong no `ws`, severidade alta), por isso vale tratar com prioridade. Falta o Codex.
- **#221:** o único vermelho é a cobertura (11 min, falha); verificar se é falha real ou limite de tempo antes de culpar o código. Codex limpo.
- **#218:** Codex limpo na rodada 18, CI verde, só CHANGELOG em conflito.
- **#217:** o corpo diz "rascunho até a revisão sair limpa". Shell vermelho precisa de correção.

**Parados por decisão ou por defasagem**
- **#190:** seis rodadas, todas BLOQUEANTE; a mesma família voltou nas rodadas 3 e 4 e o desenho foi simplificado. Pela regra do projeto (3ª rodada com a mesma classe), parar de corrigir caso a caso e revisar o plano. Corrige digitação travada, que o cliente sente.
- **#191 e #189:** os dois mexem em `runner/src/sessao/ciclo.ts`; tende a um conflito cruzado quando um entrar. Resolver na ordem e testar juntos.
- **#185 e #192:** ambos tratam do aviso de segurança no primeiro acesso e de instalação nova. O #192 está em retrabalho por outra sessão. O #185 (rascunho, 14 rodadas, visual sem aprovação do dono) provavelmente fica superado pelo #192; decidir qual dos dois segue antes de gastar mais rodadas.
- **#186 e #175:** os dois mexem na compactação automática (o #175 leva o teto de 0,75 e resumo objetivo no Claude; o #186 define o gatilho padrão perto de 150 mil). Hoje a main não tem o `AUTO_COMPACT_WINDOW` do #186. Mergear um e refazer o outro sobre ele.
- **#193:** o corpo registra que a função nova não é usada pela rota, então o ganho prático é baixo. Avaliar se vale o conflito em `uploads.js` e a falha do runner.
- **#152:** três rodadas sem sair limpa, pontos estruturais abertos listados no corpo para decisão do dono. Provedor só de cards. Sem urgência.
- **#163:** vem de colaborador externo. O corpo traz testes locais e rodadas próprias, mas o CI não rodou (precisa de aprovação do workflow) e falta a seção "Revisão de segurança e credenciais". Pela regra do repositório público, o diff e o histórico precisam de revisão de segurança antes de qualquer merge. Também falta passar o termo de contribuição (#124).
- **#124:** sem conflito, mas 57 commits atrás e Codex com AJUSTES (vulnerabilidade apontada: a ação do CLA aceitava nome de autor do commit que poderia ser forjado). Precisa de rodada limpa.
- **#107 e #33:** defasados demais (76 e 131 commits). O #33 tem cabeçalho "NÃO MERGEAR" e 4 checks vermelhos; sugerimos fechar ou reabrir como branch de referência. O #107 é rascunho com Codex em andamento desde novembro.
- **#179 (Android):** a pendência de lançamento conhecida (`APP_OFICIAL_IMPRESSOES` vazia até a Google Play fornecer a impressão da chave) é decisão do dono, não bug.

## O que corrige algo que o cliente sente hoje

| PR | Sintoma do cliente | Situação |
| --- | --- | --- |
| #230 | Agente mudo depois de reiniciar o servidor | Pronto |
| #229 | Agente do Claude parado em convite de tela | Pronto |
| #232 | Falha de áudio no iPhone ("Load failed") | Falta CI, Codex e teste como aluno |
| #228 | Falha de segurança no WhatsApp (`ws`) | Falta cobertura e Codex |
| #227 | Atualização conferindo personalizações com erro em alguns sistemas | Falta Codex |
| #221 | Digitação no Claude com caixa de composição alta | Falta cobertura |
| #190 | Mensagem longa presa na digitação | Codex pendente |
| #207 | Enter perdido no injetor | Atualizar com a main |
| #189 | Sessão que cai ou congela sem voltar | Rascunho travado |
| #188 | Instalação com versão defasada da pasta | Travado |
| #219 e #217 | Conferência da assinatura e aviso na atualização | #219 pronto; #217 rascunho |
| #205 | Login e primeiros passos de quem instala sozinho | Atualizar com a main |
| #192 | Pop-up de risco em instalação nova | Em retrabalho por outra sessão |
| #186 e #175 | Contexto estourando e memória, sessão pesada | Atualizar e revisar |
