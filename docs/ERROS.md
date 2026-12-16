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

## 16/12/2026 - Janela "Seu ambiente está em risco" na cara do cliente por falha de Windows

**Sintoma.** Em clientes instalados (um deles com o 1.2.1 de 12/12) o painel abria sozinho a janela "Seu ambiente está em
risco", com falhas marcadas como Crítica e Alta. Três delas eram do `cross-spawn` (GHSA-GHV9-86VM-4V8M,
GHSA-W3GC-668G-RF8F, GHSA-M6QR-M48X-3XHH), cujo próprio texto começa com "On Windows, ...". O servidor é Ubuntu.

**Como o aviso é montado (entendimento, lido de ponta a ponta).**

1. A ronda (`seguranca/ronda/ronda.py`, duas vezes por dia) faz o inventário do servidor: pacotes do dpkg, kernel em
   execução, portas abertas, MCPs dos agentes e **todo `package-lock.json` do app** (`inventario_app`), mais o Python e a
   imagem base do `Containerfile`.
2. Ela busca falhas no OSV.dev, GitHub Advisories, NVD, Ubuntu USN, Hacker News e X, e só vira achado o que casa
   nome e versão com o inventário (`casar_registro`, `versao_afetada`). A CISA KEV marca o que está sendo explorado.
3. `critico()` decide a gravidade: KEV, ou CRITICAL/HIGH com versão casada, vira **nível 2**. Nível 2 em estado
   `aberto` é o que o painel chama de "falha crítica".
4. No painel, `web/public/seguranca-resumo.js` junta os boletins do GitHub (`boletins.json`, curados pela equipe) com os
   achados de nível 2 abertos (`criticasEmAberto` em `ronda-comum.js`) e abre a janela quando aparece um id novo, a
   gravidade piora ou passam 24 h. O selo discreto fica no alto enquanto houver pontos.
5. Por que foi desenhado assim: a janela única (de 26/11) substituiu uma janela por boletim e outra por falha. A ideia era
   não deixar falha grave passar despercebida. Faltou um filtro de relevância: "grave na fonte" virou "grave aqui".

**Causa confirmada.** Dois buracos na relevância, mais uma regra de janela larga demais:

- O `package-lock.json` da raiz do repositório é só da ferramenta de lint (`eslint`, `devDependencies`). Ele nunca é
  instalado no servidor, e a imagem dos agentes instala tudo com `--omit=dev`. A ronda lia o lockfile inteiro sem olhar o
  campo `"dev": true` de cada pacote, então o `cross-spawn` do eslint virou "pacote instalado".
- A ronda não compara a plataforma da falha com a do servidor: falha que só existe no Windows entrou com a gravidade da
  fonte (Crítica/Alta).
- Qualquer nível 2 aberto abria a janela, mesmo sem exploração ativa. O PR #192 (carência de 72 h e `so_dgclaw`) aliviava
  instalação nova, mas não foi mergeado e não resolvia o critério.

**Correção.** (PR `fix/popup-risco-relevancia`)

- A ronda classifica a relevância de cada achado antes do nível: `aplica`, `a-confirmar` ou `nao-se-aplica`. Pacote só
  de desenvolvimento (`dev` no lockfile) e falha restrita a Windows/macOS vão para "não se aplica a este servidor"
  (fora dos níveis, numa lista recolhida da tela Segurança). Quando não dá para confirmar, `a-confirmar` com a gravidade
  limitada a Média, nunca Alta. A equipe pode corrigir a classificação de um id em `seguranca/relevancia.json`.
- A janela só abre sozinha com `janela: true`, que a ronda calcula: CRÍTICA, explorada ativamente (KEV) e relevante; ou
  um boletim/id marcado manualmente como `emergencia`. Todo o resto fica no selo e na tela Segurança.
- "Tirar do ar" só aparece no cartão do achado que é emergência.

**Regra que evita repetir.** Achado de segurança só ganha gravidade alta e janela depois de comparado com o que o
servidor usa de verdade (plataforma, pacote instalado em produção, versão). Janela é para emergência; o resto é selo.
