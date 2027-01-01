# Lançar uma versão do DG Claw

Este documento é para quem mantém o repositório. Cada release sobe o número da versão, e a tag e a
release no GitHub saem do mesmo commit. Quem só usa o DG Claw não precisa dele: o roteiro da atualização
está em [ATUALIZAR.md](ATUALIZAR.md).

## Quando subir, e quanto

A versão segue o [Versionamento Semântico](https://semver.org/lang/pt-BR/) (`X.Y.Z`):

| Mudança | Nível | Exemplo |
| --- | --- | --- |
| Correção, sem recurso novo | `patch` | 1.0.0 -> 1.0.1 |
| Recurso novo, que não quebra o que já existe | `minor` | 1.0.1 -> 1.1.0 |
| Mudança que quebra (comando removido, formato de dado que exige migração) | `major` | 1.1.0 -> 2.0.0 |

## Leva mergeada = versão assinada no mesmo dia

Toda leva de PRs mergeada na `main` que for anunciada a quem usa o DG Claw vira versão assinada (tag e release,
pelo passo a passo abaixo) no mesmo dia e **antes** do anúncio. Sem a tag assinada publicada, o anúncio não sai:
com a conferência de assinatura ativa, o `dgclaw atualizar` só instala versão assinada, e quem tentasse atualizar não
receberia nada do que foi anunciado. Uma instalação antiga, que ainda não gravou a chave, segue a primeira adoção de
[ASSINATURA.md](ASSINATURA.md).

Antes de anunciar, confira que a tag está no repositório oficial, que a assinatura é válida (o passo 3 faz as duas
conferências) e que uma instalação de teste atualizou para a versão nova. Nesse teste, use
`sudo dgclaw atualizar --exigir-assinatura` e confira a linha `versao vX.Y.Z: assinatura valida`: o número da versão
sozinho não prova que a assinatura foi conferida.

## Passo a passo

### 1. No PR de release

Antes, confira o CHANGELOG: a seção `## [Não lançado]` precisa descrever o que mudou, em português técnico
e falando com a pessoa dona do DG Claw (o `tests/changelog` confere). Se algo exige passo manual na
atualização, a subseção `### Como atualizar` tem que estar lá.

Numa branch `release/vX.Y.Z`, a partir da `main` atualizada e com a árvore limpa, troque o número em cinco
arquivos. Nos comandos, `X.Y.Z` é a versão nova. Cada edição usa um temporário criado ao lado do arquivo
(nada de nome fixo em `/tmp`) e só troca o arquivo se o `jq` terminou bem:

```bash
printf '%s\n' "X.Y.Z" > VERSION
t="$(mktemp runner/.versao.XXXXXX)" && jq --indent 2 --arg v "X.Y.Z" '.version = $v' runner/package.json >"$t" && mv "$t" runner/package.json
t="$(mktemp panel/.versao.XXXXXX)" && jq --indent 2 --arg v "X.Y.Z" '.version = $v' panel/package.json >"$t" && mv "$t" panel/package.json
t="$(mktemp runner/.versao.XXXXXX)" && jq --indent 2 --arg v "X.Y.Z" '.version = $v | .packages[""].version = $v' runner/package-lock.json >"$t" && mv "$t" runner/package-lock.json
```

No `CHANGELOG.md`, troque a linha `## [Não lançado]` por três linhas: `## [Não lançado]`, uma linha vazia e
`## [X.Y.Z] - AAAA-MM-DD` (a data de hoje). O que estava em Não lançado passa a ser da versão nova, e Não
lançado fica vazio.

Depois confira, adicione só esses cinco arquivos, olhe o que entra e faça o commit:

```bash
bash tests/versao/rodar.sh
git add VERSION CHANGELOG.md runner/package.json panel/package.json runner/package-lock.json
git diff --cached
git commit -m "Versão X.Y.Z"
```

Abra o PR, siga a revisão de [REVISAO-ADVERSARIAL.md](REVISAO-ADVERSARIAL.md) e espere o ok do dono do
projeto. Nenhum agente faz o merge sozinho.

### 2. Depois do merge: a tag no SHA do merge

A tag vai no commit do merge aprovado, não no HEAD da `main` (que pode ter andado depois do merge). O bloco
usa as variáveis `VERSAO` e `PR` (e o passo 3 também `NOTAS`), definidas antes no terminal, por exemplo
`VERSAO=1.1.0 PR=145 NOTAS=notas-1.1.0.md`. O bloco roda num subshell com `set -euo pipefail`: para na primeira conferência que falhar, sem fechar o terminal, e
nesse caso não crie a tag.

```bash
(
  set -euo pipefail
  : "${VERSAO:?defina VERSAO=X.Y.Z antes}"
  : "${PR:?defina PR=<número do PR de release> antes}"
  SHA="$(gh pr view "$PR" -R DGatoM/DG-Claw --json mergeCommit,state,baseRefName,headRefName \
    -q "select(.state==\"MERGED\" and .baseRefName==\"main\" and .headRefName==\"release/v$VERSAO\").mergeCommit.oid")"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]                       # o PR está mergeado e o SHA veio
  git fetch https://github.com/DGatoM/DG-Claw.git main
  git merge-base --is-ancestor "$SHA" FETCH_HEAD       # o merge está na main oficial
  ANTES="$(git show "$SHA^1":VERSION)"                  # para se o pai do merge não estiver no clone
  [ "$ANTES" != "$VERSAO" ]                                                      # o número mudou
  [ "$(printf '%s\n%s\n' "$ANTES" "$VERSAO" | sort -V | tail -n 1)" = "$VERSAO" ]  # e subiu
  [ "$(git cat-file -t "$SHA")" = commit ]
  [ "$(git show "$SHA":VERSION)" = "$VERSAO" ]         # o commit tem a versão certa
  : "${CHAVE_SSH:?defina o caminho da chave privada de releases na máquina que assina}"
  git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c user.signingkey="$CHAVE_SSH" tag -s "v$VERSAO" "$SHA" -m "DG Claw $VERSAO"
  echo "tag v$VERSAO criada em $SHA"
)
```

### 3. Publicar a tag e a release

Também para no primeiro erro. O `SHA` esperado vem de novo do PR de release (e não da tag local, que pode
ser de outro clone), e a tag local é conferida contra ele antes do push.

```bash
(
  set -euo pipefail
  : "${VERSAO:?defina VERSAO=X.Y.Z antes}"
  : "${PR:?defina PR=<número do PR de release> antes}"
  : "${NOTAS:?defina NOTAS=<arquivo com as notas da release> antes}"
  SHA="$(gh pr view "$PR" -R DGatoM/DG-Claw --json mergeCommit,state,baseRefName,headRefName \
    -q "select(.state==\"MERGED\" and .baseRefName==\"main\" and .headRefName==\"release/v$VERSAO\").mergeCommit.oid")"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]
  OFICIAL=https://github.com/DGatoM/DG-Claw.git
  TAG_OID="$(git rev-parse --verify "refs/tags/v$VERSAO")"
  [ "$(git cat-file -t "$TAG_OID")" = tag ]                  # tag anotada, não leve
  [ "$(git rev-parse "$TAG_OID^{commit}")" = "$SHA" ]       # a tag local aponta para o SHA do merge
  [ -s "$NOTAS" ]                                                 # o arquivo de notas existe e tem texto
  : "${SIGNATARIOS:?informe o caminho absoluto do allowed_signers oficial, baixado de https://cpdf.ai/dgclaw/allowed_signers e conferido}"
  [[ "$SIGNATARIOS" = /* && -s "$SIGNATARIOS" ]]
  [ "$(git cat-file tag "$TAG_OID" | sed -n '1,/^$/{s/^tag //p;}')" = "v$VERSAO" ]
  git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c gpg.program=/bin/false -c gpg.x509.program=/bin/false -c gpg.ssh.allowedSignersFile="$SIGNATARIOS" verify-tag "$TAG_OID"
  git push --no-follow-tags "$OFICIAL" "$TAG_OID:refs/tags/v$VERSAO"
  [ "$(git ls-remote --refs "$OFICIAL" "refs/tags/v$VERSAO" | cut -f1)" = "$TAG_OID" ]
  [ "$(git ls-remote "$OFICIAL" "refs/tags/v$VERSAO^{}" | cut -f1)" = "$SHA" ]   # a tag no repositório oficial também
  gh release create "v$VERSAO" -R DGatoM/DG-Claw --verify-tag --title "DG Claw $VERSAO" --notes-file "$NOTAS"
)
```

As notas saem do CHANGELOG da versão, em português técnico, sem frase de efeito.

O teste `tests/versao` confere que `VERSION`, as versões dos `package.json` do runner e do painel, o lock do
runner e o primeiro cabeçalho lançado do CHANGELOG dizem o mesmo número. O `package.json` da raiz (só o lint,
`0.0.0`) e o de `canais/whatsapp` (sem campo de versão) não seguem o número do produto.

## Assinatura da tag

Toda versão usa uma tag assinada com a chave SSH do projeto. A chave privada fica na máquina
que assina. A impressão digital pública acompanha as notas de release e é divulgada também em
https://cpdf.ai/dgclaw/allowed_signers (fonte fora do GitHub). Consulte o [procedimento de assinatura](ASSINATURA.md). Se a chave for trocada, o hash e a impressão digital escritos no bloco de conferência (README.md, INSTALL.md e ASSINATURA.md) e na mensagem de primeira adoção do `lib/assinatura.sh` também precisam ser atualizados.

## Por que o aviso às vezes mostra o commit

O aviso de versão nova (terminal, recado ao Admin e faixa do painel) compara a versão instalada com a
publicada. Se os números são diferentes, mostra só eles ("1.0.0 -> 1.1.0"). Se são iguais, o número sozinho
não diria nada, e o aviso mostra o commit curto (7 caracteres) dos dois lados ("1.0.0 (abc1234) -> 1.0.0
(def5678)"). Isso acontece quando a `main` ganhou mudanças depois da última release. Sem número de versão,
aparece só o commit.
