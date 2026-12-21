# Trava de publicação sem o dono

Um agente pode trabalhar sozinho: uma rotina de madrugada, um card, um subagente. Ele prepara tudo, e a **publicação**
espera o dono.

## O que conta como publicar

- todo `git push` que não tenha a forma aceita descrita abaixo (isso cobre o branch principal, tag e envio de tudo);
- juntar um pull request (`gh pr merge`, ou a mesma chamada por `gh api`);
- criar, editar, apagar ou anexar arquivo a uma release (`gh release`, ou por `gh api`);
- `npm`, `pnpm`, `yarn` ou `bun` com um argumento exatamente `publish` (inclui workspace, filtro e `yarn npm publish`), a menos que seja `--dry-run`;
- `gh api` que escreve em `git/refs`, em `contents` (grava um arquivo com um commit), em `merges`, no merge de um pull request ou em releases, e `gh api graphql` com a palavra
  `mutation` (ou com a consulta em arquivo ou na entrada padrão);
- `dgclaw agente publicar-sozinho <agente> ligar` rodado por um agente (ligar é uma concessão de publicar sozinho; `desligar` e a
  consulta ficam livres, e o terminal do host não passa pelo gancho).

Continua livre: commit, criar branch, `git push` na forma aceita, abrir e comentar pull request, rodar testes.

## A única forma de `git push` aceita sem o dono

```bash
git push [-u] --no-follow-tags <remoto> HEAD:refs/heads/<seu-branch>
```

Exemplo: `git push -u --no-follow-tags origin HEAD:refs/heads/feat/minha-mudanca`. A forma só cria ou avança um branch: força
(`-f`, `--force`, `--force-with-lease`, `+origem`) e exclusão (`:refs/heads/x`) são negadas sem o dono. O `--no-follow-tags` é sempre
exigido, porque a configuração efetiva do git (arquivo global, de sistema, `includeIf`) pode ligar `push.followTags` e levar uma tag
junto. As outras opções aceitas são `--set-upstream`, `-v`, `-q`, `--progress`, `--no-verify`, `--dry-run` e `-n`. O remoto é um nome
(`origin`), nunca um endereço, e o branch é escrito por inteiro e não pode ser `main`, `master`, `trunk` nem o padrão do
remoto (lido de `refs/remotes/<remoto>/HEAD` quando esse arquivo existe). Todo o resto é negado, com uma mensagem que mostra
essa forma: destino ausente (`git push`, `git push origin HEAD`), nome curto de branch, variável, `-c` de configuração, pasta ou
repositório que a trava não consegue identificar (por exemplo, depois de um `cd` para uma variável) e qualquer opção fora da lista.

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

A trava não tenta adivinhar o que o git faria (`push.default`, upstream, branch atual, nome que parece tag): ela só reconhece a
forma acima. Só conta como mensagem do dono a que foi entregue ao agente (mensagem de usuário ou anexo `queued_command`); uma
mensagem que ainda está na fila não libera nem bloqueia nada. Se não der para saber quem abriu o turno, vale "sem o dono".

As rotinas que abrem o Claude fora do runner (reflexão, consolidação, crons de post e de comentários) carregam o mesmo gancho,
no modo sem dono, por `scripts/_lib/restricoes-rotina.sh`. A liberação `publicarSozinho` do `runner.json` vale nelas também.
`gh api graphql` com a consulta em arquivo (`--input`, `query=@arquivo`) ou na entrada padrão é negado sem o dono, porque não dá
para saber o que ele faz.

## Quem precisa publicar sozinho

Há rotina legítima que publica, como um site que se atualiza todo dia. O dono libera por agente, pelo Admin:

```bash
sudo dgclaw agente publicar-sozinho <nome> ligar     # libera
sudo dgclaw agente publicar-sozinho <nome> desligar  # volta ao padrão
```

A liberação fica num arquivo do servidor que o agente só lê. O Admin não pode ser liberado.

## Limites

`travaConversa: false` no descritor do agente desliga só as regras de duração (comando longo em primeiro plano): a regra de publicar
continua nos dois motores. O Admin tem a trava sempre ligada.

A trava existe para o descuido. Um programa que faça o envio por dentro (um script que chama `git push`), uma chamada
direta à API do GitHub ou um comando montado para enganar passam por ela. A barreira que não depende do agente é a do
GitHub: proteja o branch principal exigindo pull request com aprovação, e dê ao agente um token sem permissão de
administrador.

O histórico em que a trava confere quem abriu o turno fica numa pasta em que o próprio agente escreve. Por isso ela segura descuido e rotina, e não um agente decidido a enganá-la. O `bash -c "..."` com argumento literal é reanalisado (um nível só); `xargs`, scripts e a API do GitHub chamada por outro programa continuam fora do alcance.

Quando o repositório não tem `refs/remotes/<remoto>/HEAD`, o padrão do remoto não é conhecido e vale só a lista fixa
(`main`, `master`, `trunk`): um remoto cujo branch padrão tem outro nome precisa ser protegido no GitHub. O texto que chega ao
agente pelo `scripts/_lib/inject.py` com o envelope `<dgchat ...>` é o caminho que o próprio painel usa para entregar a mensagem do
dono, então o gancho não consegue distinguir uma rotina que reenvie uma mensagem copiada do histórico; quem fecha esse caminho
é a proteção do branch no GitHub. Essa proteção não cobre a publicação de pacotes: o registro de pacotes (npm e parecidos) precisa de um
token sem permissão de publicar. Rotinas que não passam por `restricoes-rotina.sh` e outros programas que abram o Claude ou o
Codex fora do runner ficam sem o gancho.
