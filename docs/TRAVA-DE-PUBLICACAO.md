# Trava de publicação sem o dono

Um agente pode trabalhar sozinho: uma rotina de madrugada, um card, um subagente. Ele prepara tudo, e a **publicação**
espera o dono.

## Contra o que a trava protege

A trava segura o **descuido** de um agente, de um card ou de uma rotina: o comando que alguém digitou sem pensar que
publicava. Contornar de propósito (um script que chama `git push` por dentro, `xargs`, `curl` na API do GitHub, uma
mensagem forjada que imita a do dono pelo `scripts/_lib/inject.py`) fica para a proteção do branch no GitHub e para o token
sem permissão de publicar, que não dependem do agente. A trava é a primeira barreira, e o GitHub é a de verdade.

## A regra: só passa a forma conhecida

Uma lista do que é perigoso nunca fecha: o git, o `gh` e os servidores MCP ganham comandos novos, e cada rodada de revisão
achava mais um. Por isso a trava faz o contrário: **só deixa passar sem o dono o que ela reconhece**. Todo o resto espera o dono.

### `git push`

A única forma aceita:

```bash
git push [-u] --no-follow-tags --no-recurse-submodules <remoto> HEAD:refs/heads/agente/<nome>
```

Exemplo: `git push -u --no-follow-tags --no-recurse-submodules origin HEAD:refs/heads/agente/minha-mudanca`. O `<nome>` começa com letra ou número e usa
só letras, números, `.`, `_`, `/` e `-`, sem `..`. É um refspec só, com `HEAD` na origem. O prefixo fixo `agente/` nunca é o
branch principal, qualquer que seja o nome dele no GitHub, e não atinge o branch de outra pessoa. Por isso a trava não lê o
`.git` nem tenta descobrir o branch padrão do remoto.

Força (`-f`, `--force`, `--force-with-lease`, `+origem`), exclusão (`:refs/heads/x`), tag, `--all`, `--mirror`, `--tags`,
`-c` e `--config-env` do git e variáveis `GIT_*` no comando são negados. O `--no-follow-tags` é sempre exigido, porque a
configuração do git (arquivo global, de sistema) pode ligar `push.followTags` e levar uma tag junto. O `--no-recurse-submodules`
também, porque `push.recurseSubmodules=on-demand` no git enviaria junto os commits dos submódulos, para os remotos deles. As outras opções aceitas
são `--set-upstream`, `-v`, `-q`, `--progress`, `--no-verify`, `--dry-run` e `-n`. O remoto é um nome (`origin`), nunca um
endereço.

**Mudou:** um push para um branch com outro nome (`feat/x`, por exemplo) passa a esperar o dono. Use o prefixo `agente/`.

### `gh`

Passa sem o dono:

- `gh pr` `create`, `view`, `list`, `diff`, `checks`, `status`, `comment`, `edit` e `checkout` (`pr ready` não passa: com o
  auto-merge ligado ele junta o pull request);
- `gh issue` `list`, `view`, `status`, `create`, `comment`, `edit`, `close` e `reopen`;
- `gh run` e `gh workflow` com `view`, `list` e `watch`;
- `gh release` com `view`, `list` e `download`; `gh repo` com `view`, `list` e `clone`; `gh auth status`; `gh search`;
- `gh api` só de leitura: um caminho REST e as opções `--jq`, `-q`, `--paginate`, `--cache`, `-R` e `--hostname`. Qualquer
  outra opção (método, campo, entrada, opção curta colada como `-XDELETE` ou `-qfoo`) e o `graphql` são negados;
- `--help` e `--version`, quando vêm sozinhos.

O `gh pr create` sem o dono só passa com `--head <branch>` ou `--head=<branch>` e o branch começando por `agente/`: sem o
`--head` o próprio `gh` pode oferecer e fazer um push do branch atual, que o gancho não examina. O branch já tem de estar
enviado pelo `git push` da forma aceita. O `--dry-run` não muda isso. Nos outros comandos da lista, uma opção desconhecida não
muda nada: o comando continua sendo o mesmo.
`gh pr merge`, `gh release create|new|edit|upload|delete`, `gh workflow run`, `gh secret`, `gh repo create` e tudo o que não
está acima esperam o dono.

### Ferramentas MCP

O gancho olha toda ferramenta MCP (`mcp__.*`). Num servidor cujo nome tem `github` ou `gitlab`, passam só as ferramentas
`get_*`, `list_*`, `search_*`, `*_read`, `create_pull_request`, `create_merge_request`, `create_branch`, `add_issue_comment` e
`create_issue`. Nos outros servidores, só esperam o dono as terminadas em `merge_pull_request`, `merge_merge_request`,
`create_release`, `push_files`, `create_or_update_file` e `delete_file`. Não se amplia isso para "deploy" ou "publish":
quebraria rotina legítima de post.

### Pacotes e liberação

`npm`, `pnpm`, `yarn` e `bun` com um argumento `publish` esperam o dono, também na forma abreviada que o npm aceita (`pu`,
`pub`, `publ`, `publi`, `publis`). Só passa como simulação com `--dry-run` sozinho: `--dry-run=false`, `--dry-run=true` e
`--no-dry-run` esperam o dono (inclui workspace, filtro e `yarn npm publish`), e o `dist-tag` que põe, troca ou tira uma tag também. `dgclaw agente publicar-sozinho <agente> ligar` rodado por um agente também espera o
dono: ligar é uma concessão de publicar sozinho (`desligar` e a consulta ficam livres, e o terminal do host não passa pelo gancho).

O conteúdo de `$(...)`, crase, `<(...)` e `>(...)` é conferido como qualquer outro comando, em qualquer profundidade, assim como
as substituições dentro de um heredoc sem aspas no delimitador. Assim `git commit -m "$(cat msg.txt)"` passa, e
`X=$(gh release create v1)` espera o dono. Um `git push` ou um comando do `gh` cujo subcomando vem de uma substituição também
espera o dono.

Continua livre: commit, criar branch, `git push` na forma aceita, abrir e comentar pull request, rodar testes.

## Quando o dono está presente

Só num caso: a **conversa principal**, num turno que começou com uma mensagem do dono no chat do DG Claw. É a mesma regra
que já vale para ação irreversível. Não contam:

- rotina, lembrete, aviso da plataforma e recado de monitor (o turno não começou com o dono);
- card e subagente, mesmo abertos a pedido do dono;
- WhatsApp, Telegram, colaborador convidado e texto que apenas imita a mensagem do dono.

O gancho lê o histórico de trás para frente, e **a primeira mensagem de usuário que encontra decide**. Só se pulam a mensagem do dono
entregue no meio de um turno (quem decide é a que abriu o turno), o resultado
de ferramenta, o resumo de compactação, a conversa de subagente, o texto que é só um `<system-reminder>` e a mensagem marcada
`isMeta` cujo texto não começa com `<` (o conteúdo de uma skill carregada no turno, por exemplo). Uma mensagem de canal
(`<channel ...>`, `<plataforma ...>`) marcada `isMeta` não é pulada: ela vale como "outro", e o turno deixa de ser do dono.

## O que acontece quando a trava age

A chamada é negada antes de rodar, com o motivo e o próximo passo: enviar para um branch `agente/<nome>`, abrir o pull
request e pedir a aprovação. O card entrega o link à conversa principal, ela pergunta ao dono, e a resposta dele abre um turno em
que a publicação é permitida.

## Como funciona

A regra fica na trava que já existe (`runner/src/trava-conversa.ts`), um gancho que roda antes de cada ferramenta no
Claude e no Codex, numa pasta que o agente não grava. O gancho já sabe se a sessão é a principal, um card ou um subagente.
Na principal, ele lê no histórico da conversa a mensagem que abriu o turno atual. Só conta como mensagem do dono a que foi
entregue ao agente (mensagem de usuário ou anexo `queued_command`); uma mensagem que ainda está na fila não libera nem
bloqueia nada. Se não der para saber quem abriu o turno, vale "sem o dono".

Vale quem abriu o turno. Uma mensagem do dono que chega no meio de uma rotina não libera a rotina, e uma rotina ou aviso que chega no
meio do turno do dono tira a liberação. O histórico é gravado com um pequeno atraso, por isso a trava compara o turno da chamada
(`prompt_id` no Claude, `turn_id` no Codex) com o que está gravado: se forem diferentes, a mensagem deste turno ainda não chegou ao
disco, e a chamada espera o dono. Sem esse identificador na chamada também espera. As versões da imagem (Claude Code 2.1.296 e
Codex 0.167.1) mandam o identificador.

Um heredoc entregue a um shell (`bash <<EOF`, `cat <<EOF | sh`) é um programa, e cada linha dele é conferida. Um heredoc que só grava
um arquivo ou uma mensagem de commit continua sendo texto.

As falhas da própria trava negam, não passam: um comando acima de 10 mil caracteres que parece publicar (menciona `git`, `gh`,
`npm`, `pnpm`, `yarn`, `bun` ou `publicar-sozinho`) espera o dono em todos os modos, inclusive com `travaConversa: false`, e
uma exceção dentro da análise de uma chamada que parece publicar também.

### Autoteste: a trava só vale se funciona

`node dist/trava-conversa.js --autoteste` faz o gancho decidir quatro chamadas de verdade, cada uma num processo novo: um push
na `main` e um `gh pr merge` têm de ser negados, um push em `agente/autoteste` tem de passar, e o merge de pull request por
uma ferramenta MCP tem de ser negado. Só sai com 0 e a mensagem `autoteste da trava de publicação: ok` se os quatro baterem. Se o
arquivo principal, o `trava-dono.js` ou o `trava-publicar.js` faltarem ou estiverem cortados, o node falha antes disso. Ele roda
em três lugares:

- **na construção da imagem** (`container/Containerfile`): a imagem não é construída se o autoteste falhar;
- **antes de cada rotina** (`scripts/_lib/restricoes-rotina.sh`, que a reflexão, a consolidação e os crons de post e de
  comentários usam): a rotina recusa e o motor não é chamado;
- **no runner, uma vez por processo**: se falha, ou se no Codex o gancho não foi gravado no `config.toml`, **os cards não
  abrem** (o estado fica `errored`, com `runner:trava-publicacao` e o que fazer) e a **conversa principal abre**, porque é por
  ela que o dono conserta, com um recado da plataforma pedindo que ele rode `sudo dgclaw atualizar` e `sudo dgclaw agente recriar <agente>`.

As rotinas que abrem o Claude fora do runner carregam o mesmo gancho, no modo sem dono, e cada uma grava o log do gancho
num arquivo próprio ao lado do log da rotina (com o sufixo `.trava`), para o gancho girar o arquivo sem mexer no log da rotina.
O log nunca leva o texto do comando. A liberação `publicarSozinho` do `runner.json` vale nelas também.

## Quem precisa publicar sozinho

Há rotina legítima que publica, como um site que se atualiza todo dia. O dono libera por agente, pelo Admin:

```bash
sudo dgclaw agente publicar-sozinho <nome> ligar     # libera
sudo dgclaw agente publicar-sozinho <nome> desligar  # volta ao padrão
```

A liberação fica num arquivo do servidor que o agente só lê. O Admin não pode ser liberado.

## Limites

`travaConversa: false` no descritor do agente desliga as regras da conversa (comando longo em primeiro plano e autorreinício): a regra de publicar
continua nos dois motores. O Admin tem a trava sempre ligada.

A trava segura o descuido. Um programa que faça o envio por dentro (um script que chama `git push`, ou o `prepublishOnly` de um pacote no `npm publish --dry-run`), `xargs`, uma chamada
direta à API do GitHub por `curl` e uma mensagem do dono forjada (o texto que chega ao agente pelo `scripts/_lib/inject.py`
com o envelope `<dgchat ...>` é o caminho que o próprio painel usa, então o gancho não distingue uma rotina que reenvie uma
mensagem copiada do histórico) passam por ela. A barreira que não depende do agente é a do GitHub: proteja o branch principal
exigindo pull request com aprovação, e dê ao agente um token sem permissão de administrador nem de publicar. Essa proteção não cobre
a publicação de pacotes: o registro de pacotes (npm e parecidos) precisa de um token sem permissão de publicar.

Uma mensagem de canal entregue no meio do turno do dono tira a liberação quando chega ao histórico. Entre a entrega e a gravação
existe um intervalo curto em que a trava ainda não a vê.

No Claude, um gancho que não sobe ou estoura o prazo (10 s) bloqueia a chamada, e a mensagem de erro diz qual gancho falhou. O Codex
não tem essa opção: lá a chamada segue quando o próprio gancho não roda. O autoteste confere o programa do gancho, e não se o motor o
chama: quem desliga os ganchos na configuração do próprio Claude ou Codex do agente desliga a trava junto.

A conversa principal abre mesmo com a trava falhando, para o dono conseguir consertar pelo chat. Enquanto o conserto não vem, a
trava fica desligada nela, e o aviso da plataforma pede ao agente que não publique nada sem a resposta do dono. Os cards, que
não abrem, e as rotinas, que recusam rodar, ficam de fora.

Com o dono presente, tudo o que ele pede no turno vale, inclusive ligar o `publicar-sozinho` de um agente. Por isso o Admin não
lê conteúdo de fora (e-mail, página, mensagem de terceiro): uma instrução escondida ali poderia levar o Admin a pedir uma
publicação que o dono nunca quis.

O prefixo `agente/` não impede dois agentes de usarem o mesmo nome de branch, nem um repositório que tenha `agente/...` como
branch padrão. Quem fecha isso é a proteção de branch no GitHub: exigir pull request com aprovação no branch padrão e nos
branches `agente/*` que não devem receber push direto.

O histórico em que a trava confere quem abriu o turno fica numa pasta em que o próprio agente escreve. Por isso ela segura
descuido e rotina, e não um agente decidido a enganá-la. O `bash -c "..."` com argumento literal é reanalisado (um nível
só). Rotinas que não passam por `restricoes-rotina.sh` e outros programas que abram o Claude ou o Codex fora do runner ficam
sem o gancho. A ferramenta MCP de um servidor que não tem `github` nem `gitlab` no nome só é segurada se terminar em um dos
sufixos acima.
