# Trava de publicação sem o dono

Um agente pode trabalhar sozinho: uma rotina de madrugada, um card, um subagente. Ele prepara tudo, e a **publicação**
espera o dono.

## O que conta como publicar

- `git push` para o branch principal (`main`, `master` ou o padrão do repositório remoto), de tag, ou de tudo
  (`--all`, `--mirror`, `--tags`, `--follow-tags`);
- juntar um pull request (`gh pr merge`, ou a mesma chamada por `gh api`);
- criar, editar, apagar ou anexar arquivo a uma release (`gh release`, ou por `gh api`);
- `npm publish` (e `pnpm`, `yarn`, `bun`).

Continua livre: commit, criar branch, `git push` para um branch próprio, abrir e comentar pull request, rodar testes.

## Quando o dono está presente

Só num caso: a **conversa principal**, num turno que começou com uma mensagem do dono no chat do DG Claw. É a mesma regra
que já vale para ação irreversível. Não contam:

- rotina, lembrete, aviso da plataforma e recado de monitor (o turno não começou com o dono);
- card e subagente, mesmo abertos a pedido do dono;
- WhatsApp, Telegram, colaborador convidado e texto que apenas imita a mensagem do dono.

## O que acontece quando a trava age

A chamada é negada antes de rodar, com o motivo e o próximo passo: enviar para um branch próprio, abrir o pull request e
pedir a aprovação. O card entrega o link à conversa principal, ela pergunta ao dono, e a resposta dele abre um turno em
que a publicação é permitida.

## Como funciona

A regra fica na trava que já existe (`runner/src/trava-conversa.ts`), um gancho que roda antes de cada ferramenta no
Claude e no Codex, numa pasta que o agente não grava. O gancho já sabe se a sessão é a principal, um card ou um subagente.
Na principal, ele lê no histórico da conversa a mensagem que abriu o turno atual.

Se não der para saber qual é o branch de destino de um `git push`, a trava pede a forma explícita
(`git push origin HEAD:refs/heads/<branch>`). Se não der para saber quem abriu o turno, vale "sem o dono".

## Quem precisa publicar sozinho

Há rotina legítima que publica, como um site que se atualiza todo dia. O dono libera por agente, pelo Admin:

```bash
sudo dgclaw agente publicar-sozinho <nome> ligar     # libera
sudo dgclaw agente publicar-sozinho <nome> desligar  # volta ao padrão
```

A liberação fica num arquivo do servidor que o agente só lê. O Admin não pode ser liberado.

## Limites

`travaConversa: false` no descritor do agente tira o gancho inteiro, e a regra de publicar junto. O Admin tem a trava sempre ligada.

A trava existe para o descuido. Um programa que faça o envio por dentro (um script que chama `git push`), uma chamada
direta à API do GitHub ou um comando montado para enganar passam por ela. A barreira que não depende do agente é a do
GitHub: proteja o branch principal exigindo pull request com aprovação, e dê ao agente um token sem permissão de
administrador.

O histórico em que a trava confere quem abriu o turno fica numa pasta em que o próprio agente escreve. Por isso ela segura descuido e rotina, e não um agente decidido a enganá-la. O `bash -c "..."` com argumento literal é reanalisado (um nível só); `xargs`, scripts e a API do GitHub chamada por outro programa continuam fora do alcance.
