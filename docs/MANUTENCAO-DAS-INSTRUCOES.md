# Manutenção das instruções do agente

As instruções que o agente carrega em toda sessão engordam com o tempo: regra nova no `MEMORY.md`,
parágrafo a mais no `CLAUDE.md`, o mesmo assunto contado em dois arquivos. Sessão pesada custa caro e
volta pior da compactação. Esta doc é o roteiro da reorganização que a reflexão noturna pede quando os
arquivos passam do teto.

## Quando isso acontece

A reflexão noturna mede, toda noite, os arquivos de instrução que o motor atual carrega sempre (Claude:
`CLAUDE.md`, `MEMORY.md`, `AGENT.md`; Codex: `AGENTS.md`, `MEMORY.md`, `AGENT.md`) e grava uma linha em
`.dgclaw/logs/reflection.log` com os tamanhos e o total. O teto é de 30000 bytes. Ele não tem ajuste
persistente: o `config.sh` do agente é regravado por `dgclaw agente reparar`, então uma linha posta ali
não sobreviveria.

Passou do teto, a reflexão faz uma cópia datada em `.dgclaw/backup-instrucoes/AAAA-MM-DD-HHMMSS/`
(`CLAUDE.md`, `AGENTS.md`, `MEMORY.md`, `AGENT.md` e `working-memory.md`, os que existirem; ficam as 14
cópias mais novas) e acrescenta um pedido curto ao prompt, mandando seguir esta doc. Sem a cópia, o pedido
não entra.

## O roteiro

1. **Leia os arquivos e ache o que se repete** entre `CLAUDE.md`/`AGENTS.md`, `MEMORY.md`, `AGENT.md` e a
   `working-memory.md`: o mesmo assunto contado em dois lugares, regra duplicada, histórico que já está nos
   diários.
2. **Junte o que se repete** em um lugar só: o arquivo onde a regra muda o comportamento. Os destinos possíveis são
   só `CLAUDE.md`/`AGENTS.md`, `MEMORY.md` e `~/referencias/`. Nenhuma regra é movida para o `AGENT.md`, porque a
   sessão seguinte não o lê direto.
3. **O detalhe vai para `~/referencias/<tema>.md`** (crie a pasta se faltar), e no arquivo de origem fica uma
   linha de índice no formato
   ``- <tema>: `~/referencias/<tema>.md` (ler quando <situação>)``. Passo a passo, tabela, lista de comandos,
   histórico e exemplo longo são detalhe. A regra que muda o comportamento fica no arquivo
   de origem, curta.
4. **Nunca apague conteúdo do dono: só mova.** Cada linha que sai de um arquivo precisa estar inteira em
   algum outro (a referência, ou o arquivo onde ficou a regra). Na dúvida, deixe onde está.
5. **Se existem `CLAUDE.md` e `AGENTS.md`**, reorganize só o conteúdo comum aos dois. Preserve os trechos exclusivos de cada
   motor (por exemplo, os imports de memória do Claude) e as personalizações do dono, mesmo que isso deixe os dois
   arquivos diferentes.
6. **Não edite** a `working-memory.md` (é gerada pelo DG Claw) nem `.plataforma/identidade.md` (é derivada do
   `AGENT.md` e das regras da plataforma). Não mexa em bloco gerado pelo DG Claw: se
   um trecho tiver marcador de seção gerada, ele fica como está.
7. **Pare quando chegar a uns 80% do teto.** Não espremer além disso: texto cortado demais perde regra.
8. **Registre no diário do dia** a linha `Instruções: X KB -> Y KB`, com o total antes e depois.

## O que a guarda do MEMORY.md faz com isso

A consolidação da noite restaura o `MEMORY.md` se ele encolher mais de 25%
(`scripts/_lib/memoria_guarda.py`). Na noite em que a reflexão pede esta reorganização, ela antes faz a cópia
completa em `.dgclaw/backup-instrucoes/<data>-<hora>/`, e a guarda aceita o encolhimento dessa noite, porque há
cópia inteira para voltar. Essa aceitação vale uma vez só por pasta datada, e nunca cobre um `MEMORY.md` que sumiu ou ficou sem nenhuma
entrada: nesses casos a guarda sempre devolve a versão anterior. Sem essa cópia do dia, o encolhimento acima do
limite é desfeito.

## Desfazer

A cópia em `.dgclaw/backup-instrucoes/` tem os arquivos como estavam antes. Para desfazer, copie o arquivo
de volta para a casa do agente e reinicie o agente quando ele estiver parado.
