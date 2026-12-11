#!/usr/bin/env bash
# lib/assinatura.sh: o `dgclaw atualizar` so instala versao (tag vX.Y.Z) assinada pela chave que
# JA estava no codigo instalado. Usa chaves SSH descartaveis, um "GitHub" local e git de verdade.
# A ancora fica FORA do clone ($DG_ETC/assinatura). Cobre: tag valida; sem assinatura; chave errada;
# atacante que troca a chave no commit novo ou no clone (a ancora e a gravada, nao a do clone); tag
# leve; assinatura OpenPGP; versao que remove a chave, deixa o arquivo vazio ou traz cert-authority;
# sem ancora (adocao, impressao digital, --exigir-assinatura, --chave-assinatura); volta a adocao
# depois de ativada; HEAD nunca autenticado; skip-worktree; personalizacoes; estado gravado depois da
# instalacao; config hostil no clone; tag que muda depois da conferencia; HEAD diferente do assinado.
# shellcheck disable=SC2030,SC2031,SC2034 # variaveis lidas pelas funcoes de lib/assinatura.sh e lib/personalizacoes.sh
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar
export GIT_AUTHOR_NAME=teste GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=teste GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# shellcheck source=lib/comum.sh
. "$REPO/lib/comum.sh"
# shellcheck source=lib/assinatura.sh
. "$REPO/lib/assinatura.sh"
_git() { git_do_clone "$ATU_REPO" "$@"; }
# lib/comum.sh tem o proprio ok() (saida do dgclaw); aqui volta o do teste, que conta.
ok() { TESTES=$((TESTES + 1)); printf '  ok     %s\n' "$1"; }
ENSAIO=0

KD="$TMP/k-dono"; KA="$TMP/k-atacante"
ssh-keygen -q -t ed25519 -N '' -C dono -f "$KD"
ssh-keygen -q -t ed25519 -N '' -C atacante -f "$KA"
signers() { printf 'releases namespaces="git" %s\n' "$(cut -d' ' -f1,2 "$1.pub")"; }
assinar() { git -C "$TRAB" -c gpg.format=ssh -c "user.signingkey=$1" tag -s -m "versao" "$2" "${3:-HEAD}"; }

# monta: um "GitHub" (bare), o repositorio de quem publica (TRAB) e o clone instalado (CLONE), no commit 1.
# $1 = com-chave | sem-chave
monta() {
    rm -rf "$TMP/o.git" "$TMP/trab" "$TMP/clone"
    TRAB="$TMP/trab"; CLONE="$TMP/clone"
    git init -q -b main "$TRAB"
    echo v1 >"$TRAB/arquivo.txt"
    if [ "$1" = com-chave ]; then
        mkdir -p "$TRAB/seguranca/assinatura"
        signers "$KD" >"$TRAB/seguranca/assinatura/allowed_signers"
    fi
    git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m v1
    git clone -q --bare "$TRAB" "$TMP/o.git"
    git -C "$TRAB" remote add origin "$TMP/o.git"
    git -C "$TRAB" fetch -q origin; git -C "$TRAB" branch -q --set-upstream-to=origin/main main
    git clone -q "$TMP/o.git" "$CLONE"
    ATU_REPO="$CLONE"; ATU_EXIGIR_ASSINATURA=0; ATU_CHAVE_EXTERNA=""; ATU_ASSINATURA=""; PERS_ATIVO=0
    # O estado da maquina: com-chave = a protecao ja esta ligada (chave gravada fora do clone, commit instalado = v1).
    rm -rf "$ASS_DIR"; rm -f "$ASS_MARCO_EXTERNO"
    if [ "$1" = com-chave ]; then
        mkdir -p "$ASS_DIR"; signers "$KD" >"$ASS_ANCORA"; date +%F >"$ASS_ATIVADA"
        git -C "$CLONE" rev-parse HEAD >"$ASS_INSTALADO"
    fi
}
novo_commit() { echo "$1" >"$TRAB/arquivo.txt"; git -C "$TRAB" commit -q -am "$1"; }
publicar() { git -C "$TRAB" push -q origin main --tags 2>/dev/null || git -C "$TRAB" push -q origin main; git -C "$TRAB" push -q origin --tags; }
# resolver: roda assinatura_resolver num subshell; saida em $TMP/s.txt, codigo em RC, destino em DEST.
resolver() {
    RC=0; DEST=""; rm -f "$TMP/vars.txt"
    ( assinatura_resolver "${1:-}"; printf 'DEST=%s\nSTATUS=%s\nTAG=%s\n' "$ASS_DESTINO" "$ATU_ASSINATURA" "$ATU_ASSINATURA_TAG" >"$TMP/vars.txt"; assinatura_limpar ) >"$TMP/s.txt" 2>&1 || RC=$?
    DEST="$(sed -n 's/^DEST=//p' "$TMP/vars.txt" 2>/dev/null)"
}

echo "tag assinada pela chave do projeto: aceita"
monta com-chave; rm -f "$TMP/vars.txt"
novo_commit v2; assinar "$KD" v1.1.0; publicar
C2="$(git -C "$TRAB" rev-parse HEAD)"
resolver
igual "sai com 0 ($(tail -n 2 "$TMP/s.txt" | tr '\n' ' '))" "0" "$RC"
igual "o destino e o commit da tag" "$C2" "$DEST"
afirma "modo ativa" grep -q '^STATUS=ativa' "$TMP/vars.txt"
afirma "diz que a assinatura e valida" grep -q 'assinatura valida' "$TMP/s.txt"
afirma "o texto mostra a impressao digital da chave" grep -q 'SHA256:' "$TMP/s.txt"

echo "ja na versao mais nova assinada: nada a instalar"
git -C "$CLONE" -c gpg.format=ssh pull -q --ff-only 2>/dev/null || git -C "$CLONE" pull -q --ff-only
resolver
afirma "sai com 0 e diz que nao ha versao mais nova" grep -q 'nenhuma versao assinada mais nova' "$TMP/s.txt"
igual "o destino e o proprio HEAD" "$C2" "$DEST"

echo "tag anotada SEM assinatura: recusa e explica"
monta com-chave
novo_commit v2; git -C "$TRAB" tag -a -m "sem assinar" v1.1.0; publicar
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "diz que nao tem assinatura valida" grep -q 'SEM assinatura valida' "$TMP/s.txt"
afirma "diz o que fazer" grep -q 'Nao contorne' "$TMP/s.txt"
nega "nao chegou a definir destino" test -s "$TMP/vars.txt"

echo "tag leve (sem objeto de tag): recusa"
monta com-chave
novo_commit v2; git -C "$TRAB" tag v1.1.0; publicar
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "diz tag sem assinatura" grep -q 'tag sem assinatura' "$TMP/s.txt"

echo "tag assinada por OUTRA chave: recusa"
monta com-chave
novo_commit v2; assinar "$KA" v1.1.0; publicar
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "diz assinatura invalida, de outra chave ou de outro formato" grep -q 'assinatura invalida, de outra chave ou de outro formato' "$TMP/s.txt"

echo "atacante troca a chave no commit novo e assina com a dele: a ancora e a instalada, recusa"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; signers "$KA" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "troca a chave"; assinar "$KA" v1.1.0; publicar
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "recusa a versao" grep -q 'SEM assinatura valida' "$TMP/s.txt"

echo "uma versao nova assinada e uma ainda mais nova sem assinatura: instala a assinada e avisa"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; novo_commit v3; git -C "$TRAB" tag -a -m x v1.2.0; publicar
C_V110="$(git -C "$TRAB" rev-parse "v1.1.0^{commit}")"
resolver
igual "sai com 0" "0" "$RC"
igual "o destino e a v1.1.0" "$C_V110" "$DEST"
afirma "avisa da versao ignorada" grep -q 'v1.2.0(assinatura invalida' "$TMP/s.txt"

echo "versao assinada que REMOVE o arquivo de chaves: recusa"
monta com-chave
git -C "$TRAB" rm -q -r seguranca; git -C "$TRAB" commit -q -m "sem chave"; assinar "$KD" v1.1.0; publicar
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "explica que a chave nao pode sumir" grep -q 'nao pode remover a chave' "$TMP/s.txt"

echo "a rotacao de chave assinada pela chave antiga e aceita"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; { signers "$KD"; signers "$KA"; } >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "chave nova junto"; assinar "$KD" v1.1.0; publicar
resolver
igual "sai com 0" "0" "$RC"

echo "config hostil no clone nao executa programa nenhum"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
printf '#!/bin/sh\ntouch %s/EXECUTOU\nexit 1\n' "$TMP" >"$TMP/pwn.sh"; chmod +x "$TMP/pwn.sh"
git -C "$CLONE" config gpg.ssh.program "$TMP/pwn.sh"; git -C "$CLONE" config gpg.program "$TMP/pwn.sh"; git -C "$CLONE" config core.hooksPath "$TMP"
git -C "$CLONE" config gpg.ssh.allowedSignersFile /dev/null
resolver
igual "mesmo assim aceita a tag valida" "0" "$RC"
nega "o programa do clone nao rodou" test -e "$TMP/EXECUTOU"

echo "sem chave instalada (instalacao antiga): adocao, com a impressao digital da chave nova"
monta sem-chave
novo_commit v2; mkdir -p "$TRAB/seguranca/assinatura"; signers "$KD" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "traz a chave"; assinar "$KD" v1.1.0; publicar
CAND="$(git -C "$TRAB" rev-parse HEAD)"
git -C "$CLONE" fetch -q
resolver "$CAND"
igual "sai com 0 ($(tail -n 2 "$TMP/s.txt" | tr '\n' ' '))" "0" "$RC"
afirma "modo adocao" grep -q '^STATUS=adocao' "$TMP/vars.txt"
FP="$(ssh-keygen -lf "$KD.pub" | awk '{print $2}')"
afirma "mostra a impressao digital da chave que passa a valer" grep -qF "$FP" "$TMP/s.txt"
afirma "diz onde conferir (grupo ou aula oficial)" grep -qF 'grupo oficial do DG Claw (ou na aula oficial da CPDF)' "$TMP/s.txt"
afirma "explica o motivo (so versoes oficiais)" grep -qF 'só instala versões oficiais' "$TMP/s.txt"
afirma "nao promete que esta primeira versao foi conferida" grep -qF 'não prova que esta versão foi conferida' "$TMP/s.txt"
afirma "avisa que a conferencia e uma vez so" grep -qF 'Isto não vai se repetir' "$TMP/s.txt"
afirma "oferece conferir antes de rodar" grep -qF -- '--exigir-assinatura --chave-assinatura' "$TMP/s.txt"
afirma "destino nao e imposto (segue o fluxo de hoje)" test -z "$DEST"
afirma "instalador ja iniciado conta como incidente" grep -qF 'ou se você não tem certeza de que parou antes disso' "$TMP/s.txt"
afirma "pede para conferir a quantidade de chaves" grep -qF 'também a quantidade de chaves' "$TMP/s.txt"
afirma "mostra quantas chaves vao ficar guardadas" grep -qF '(1 chave(s);' "$TMP/s.txt"
afirma "uma chave a mais conta como copia nao oficial" grep -qF 'ou uma chave a mais' "$TMP/s.txt"
afirma "no terminal, interromper e com Ctrl+C" grep -qF 'interromper agora com Ctrl+C' "$TMP/s.txt"
nega "no terminal, nao fala em systemctl stop" grep -qF 'systemctl stop' "$TMP/s.txt"

echo "adocao em --segundo-plano: o aviso diz como parar a unidade do systemd"
DGCLAW_ATUALIZAR_LOG="/var/log/dgclaw/dgclaw-atualizar-20261210-120000.log" resolver "$CAND"
afirma "diz para parar a unidade" grep -qF 'sudo systemctl stop dgclaw-atualizar-20261210-120000' "$TMP/s.txt"
afirma "explica que Ctrl+C no log nao para" grep -qF 'Ctrl+C no acompanhamento do log não a para' "$TMP/s.txt"
nega "nao manda interromper so com Ctrl+C" grep -qF 'interromper agora com Ctrl+C' "$TMP/s.txt"

echo "sem chave instalada e --exigir-assinatura: recusa e explica"
ATU_EXIGIR_ASSINATURA=1
resolver "$CAND"
nega "sai com erro" test "$RC" -eq 0
afirma "explica o que fazer" grep -q 'allowed_signers' "$TMP/s.txt"
afirma "diz que nada foi mudado" grep -q 'Nada foi mudado' "$TMP/s.txt"

echo "sem chave instalada, mas com a chave entregue de fora: confere como no modo ativo"
ATU_CHAVE_EXTERNA="$TMP/de-fora"; signers "$KD" >"$ATU_CHAVE_EXTERNA"
resolver "$CAND"
igual "sai com 0 ($(tail -n 2 "$TMP/s.txt" | tr '\n' ' '))" "0" "$RC"
afirma "modo ativa" grep -q '^STATUS=ativa' "$TMP/vars.txt"
igual "destino e o commit da tag" "$CAND" "$DEST"
signers "$KA" >"$ATU_CHAVE_EXTERNA"
resolver "$CAND"
nega "com a chave de fora ERRADA recusa" test "$RC" -eq 0
ATU_CHAVE_EXTERNA="$TMP/nao-existe"
resolver "$CAND"
nega "arquivo de chave inexistente: recusa" test "$RC" -eq 0
afirma "diz qual arquivo" grep -q 'nao-existe' "$TMP/s.txt"

echo "sem chave em nenhum lugar (versao ainda sem a chave): segue como hoje, avisando"
monta sem-chave
novo_commit v2; publicar
resolver "$(git -C "$TRAB" rev-parse HEAD)"
igual "sai com 0" "0" "$RC"
afirma "avisa que ainda nao confere assinatura" grep -q 'ainda nao traz a chave' "$TMP/s.txt"

echo "reconferir: tag que mudou depois da conferencia"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
(
    assinatura_resolver ""
    git -C "$CLONE" commit -q --allow-empty -m "outro commit"; git -C "$CLONE" tag -f v1.1.0 HEAD >/dev/null 2>&1
    assinatura_reconferir
) >"$TMP/s.txt" 2>&1
nega "tag trocada: recusa" test "$?" -eq 0
afirma "explica" grep -q 'mudou (ou deixou de ser valida)' "$TMP/s.txt"

echo "exigir_head: o clone nao esta na versao assinada"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
(
    assinatura_resolver ""
    ENSAIO=0
    assinatura_exigir_head
) >"$TMP/s.txt" 2>&1
nega "HEAD antigo (nao e o assinado): recusa" test "$?" -eq 0
afirma "diz que nao rodou o instalador" grep -q 'Nao rodei o instalador' "$TMP/s.txt"
(
    assinatura_resolver ""
    git -C "$CLONE" merge -q --ff-only "$ASS_DESTINO"
    assinatura_exigir_head
) >"$TMP/s.txt" 2>&1
afirma "HEAD na versao assinada: passa" test "$?" -eq 0

echo "assinatura OpenPGP (nao SSH): recusa, mesmo com a chave no chaveiro"
if command -v gpg >/dev/null 2>&1; then
    monta com-chave
    export GNUPGHOME="$TMP/gnupg"; mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME"
    gpg --batch -q --passphrase '' --quick-generate-key "a <a@a>" default default never >/dev/null 2>&1
    novo_commit v2
    git -C "$TRAB" -c gpg.format=openpgp -c user.signingkey=a@a tag -s -m "versao" v1.1.0 HEAD; publicar
    resolver
    nega "sai com erro" test "$RC" -eq 0
    afirma "diz que e de outro formato" grep -q 'outro formato' "$TMP/s.txt"
    unset GNUPGHOME
else
    echo "  (gpg nao instalado: caso OpenPGP pulado)"
fi

echo "o clone com chave do atacante no HEAD nao vira ancora"
monta com-chave
signers "$KA" >"$CLONE/atacante.pub"
mkdir -p "$CLONE/seguranca/assinatura"; signers "$KA" >"$CLONE/seguranca/assinatura/allowed_signers"
git -C "$CLONE" add -A; git -C "$CLONE" commit -q -m "chave do atacante"
novo_commit v2; assinar "$KA" v1.1.0; publicar
resolver
nega "tag assinada pela chave do atacante: recusa" test "$RC" -eq 0

echo "protecao ja ativada e chave gravada sumiu: nao volta para a adocao"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
rm -f "$ASS_ANCORA"
resolver "$(git -C "$TRAB" rev-parse HEAD)"
nega "recusa" test "$RC" -eq 0
afirma "explica que voltar a adocao nao e permitido" grep -q 'nao e permitido' "$TMP/s.txt"
: >"$ASS_ANCORA"
resolver "$(git -C "$TRAB" rev-parse HEAD)"
nega "arquivo de chave vazio tambem recusa" test "$RC" -eq 0

echo "versao assinada com allowed_signers vazio ou com cert-authority: recusa"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; : >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "chave vazia"; assinar "$KD" v1.1.0; publicar
resolver
nega "vazio: recusa" test "$RC" -eq 0
afirma "explica" grep -q 'nao pode remover a chave\|arquivo de chaves valido' "$TMP/s.txt"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; printf 'releases namespaces="git" cert-authority %s\n' "$(cut -d' ' -f1,2 "$KA.pub")" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "cert-authority"; assinar "$KD" v1.1.0; publicar
resolver
nega "cert-authority: recusa" test "$RC" -eq 0

echo "sem versao nova, HEAD nunca autenticado (chave de fora, sem tags): recusa"
monta sem-chave
echo extra >"$CLONE/arquivo.txt"; git -C "$CLONE" commit -q -am "commit local sem assinatura"
ATU_CHAVE_EXTERNA="$TMP/de-fora"; signers "$KD" >"$ATU_CHAVE_EXTERNA"
resolver ""
nega "recusa o HEAD sem assinatura" test "$RC" -eq 0
afirma "explica" grep -q 'nao e uma versao assinada' "$TMP/s.txt"
ATU_CHAVE_EXTERNA=""

echo "HEAD igual ao commit gravado como instalado: segue sem versao nova"
monta com-chave
resolver
igual "sai com 0" "0" "$RC"
igual "o destino e o proprio HEAD" "$(git -C "$CLONE" rev-parse HEAD)" "$DEST"

echo "personalizacoes: commit do dono por cima da versao instalada e aceito; versao nova assinada tambem"
monta com-chave
echo meu >"$CLONE/meu.txt"; git -C "$CLONE" add meu.txt; git -C "$CLONE" commit -q -m "personalizacao do dono"
PERS_ATIVO=1
resolver
igual "sem versao nova: sai com 0" "0" "$RC"
novo_commit v2; assinar "$KD" v1.1.0; publicar
resolver
igual "com versao nova assinada: sai com 0" "0" "$RC"
igual "o destino e a tag, nao o HEAD do dono" "$(git -C "$TRAB" rev-parse HEAD)" "$DEST"
PERS_ATIVO=0

echo "skip-worktree escondendo alteracao de arquivo rastreado: o instalador nao roda"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
(
    assinatura_resolver ""
    git -C "$CLONE" fetch -q; git -C "$CLONE" merge -q --ff-only "$ASS_DESTINO"
    ENSAIO=0
    assinatura_exigir_head
) >"$TMP/s.txt" 2>&1
igual "limpo: passa" "0" "$?"
(
    assinatura_resolver ""
    git -C "$CLONE" merge -q --ff-only "$ASS_DESTINO" 2>/dev/null
    echo adulterado >"$CLONE/arquivo.txt"; git -C "$CLONE" update-index --skip-worktree arquivo.txt
    ENSAIO=0
    assinatura_exigir_head
) >"$TMP/s.txt" 2>&1
nega "alterado e escondido: recusa" test "$?" -eq 0
afirma "diz que ha arquivo diferente do commit" grep -q 'diferente do commit' "$TMP/s.txt"

echo "estado gravado depois da instalacao: chave, marcador e commit, fora do clone"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; { signers "$KD"; signers "$KA"; } >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "chave nova junto"; assinar "$KD" v1.1.0; publicar
(
    assinatura_resolver ""
    git -C "$CLONE" fetch -q; git -C "$CLONE" merge -q --ff-only "$ASS_DESTINO"
    ENSAIO=0
    assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
igual "a ancora ganhou a chave nova" "2" "$(grep -c namespaces "$ASS_ANCORA")"
igual "commit instalado gravado" "$(git -C "$TRAB" rev-parse HEAD)" "$(cat "$ASS_INSTALADO")"
monta sem-chave
novo_commit v2; mkdir -p "$TRAB/seguranca/assinatura"; signers "$KD" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "traz a chave"; publicar
(
    git -C "$CLONE" fetch -q; git -C "$CLONE" merge -q --ff-only origin/main
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    ENSAIO=0
    assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
afirma "a adocao grava a chave da versao instalada" test -s "$ASS_ANCORA"
afirma "e liga o marcador ativada" test -e "$ASS_ATIVADA"

echo "tag leve falsa em ancestral nao congela as atualizacoes"
monta com-chave
C1="$(git -C "$TRAB" rev-parse HEAD)"
git -C "$TRAB" tag v999.0.0 "$C1"
novo_commit v2; assinar "$KD" v1.1.0; publicar
C2="$(git -C "$TRAB" rev-parse HEAD)"
resolver
igual "sai com 0" "0" "$RC"
igual "ainda acha a versao assinada" "$C2" "$DEST"

echo "falha ao gravar a primeira ancora (chave de fora): nao instala"
monta com-chave; rm -rf "$ASS_DIR"
novo_commit v2; assinar "$KD" v1.1.0; publicar
ATU_CHAVE_EXTERNA="$TMP/de-fora"; signers "$KD" >"$ATU_CHAVE_EXTERNA"
(
    assinatura_resolver ""
    ENSAIO=0
    DG_ETC_BAK="$ASS_DIR"; ASS_DIR="/proc/nao-existe/assinatura"; ASS_ANCORA="$ASS_DIR/allowed_signers"; ASS_ATIVADA="$ASS_DIR/ativada"
    assinatura_persistir_antes
) >"$TMP/s.txt" 2>&1
nega "falha de escrita aborta antes do instalador" test "$?" -eq 0
afirma "explica que nada foi instalado" grep -q 'Nada foi instalado' "$TMP/s.txt"
(
    assinatura_resolver ""
    ENSAIO=0
    assinatura_persistir_antes
) >"$TMP/s.txt" 2>&1
igual "com a pasta gravavel grava" "0" "$?"
afirma "a ancora e o marcador existem" bash -c "[ -s '$ASS_ANCORA' ] && [ -e '$ASS_ATIVADA' ]"
ATU_CHAVE_EXTERNA=""


echo "tag antiga assinada republicada com outro nome nao esconde a versao nova"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
C2="$(git -C "$TRAB" rev-parse HEAD)"
novo_commit v3; assinar "$KD" v1.2.0
git -C "$TRAB" update-ref refs/tags/v999.0.0 "$(git -C "$TRAB" rev-parse refs/tags/v1.1.0)"
publicar
C3="$(git -C "$TRAB" rev-parse "v1.2.0^{commit}")"
resolver
igual "sai com 0" "0" "$RC"
igual "o destino e a v1.2.0, nao a tag renomeada" "$C3" "$DEST"
afirma "a conferencia de arquivos aceita a regravacao do estado de assinatura" grep -q 'etc/dgclaw/assinatura/\*)' "$REPO/lib/atualizar.sh"


echo "impressao digital de arquivo de chaves sem newline final"
printf 'releases namespaces="git" %s' "$(cut -d' ' -f1,2 "$KD.pub")" >"$TMP/sem-newline"
afirma "mostra a impressao digital mesmo sem newline" bash -c ". '$REPO/lib/comum.sh'; . '$REPO/lib/assinatura.sh'; _ass_impressoes '$TMP/sem-newline' | grep -q '^SHA256:'"

echo "volta (rollback): nao repete a conferencia da atualizacao"
afirma "atualizar_voltar zera o estado de assinatura antes de reinstalar" bash -c "sed -n '/^atualizar_voltar()/,/^}/p' '$REPO/lib/atualizar.sh' | grep -q 'ATU_ASSINATURA=\"\"; ASS_DESTINO=\"\"'"
afirma "o estado so e gravado depois que o instalador termina com sucesso" bash -c "sed -n '/^atualizar_rodar_install()/,/^}/p' '$REPO/lib/atualizar.sh' | tail -n 3 | grep -q assinatura_gravar_estado"

echo "atualização confere permissões antes de ler a chave"
monta com-chave
chmod 666 "$ASS_ANCORA"
resolver HEAD
nega "chave gravável por outro usuário é recusada" test "$RC" -eq 0
afirma "o diagnóstico explica a permissão" grep -q 'permissões inseguros' "$TMP/s.txt"
chmod 644 "$ASS_ANCORA"

echo "recuperação com âncora local corrompida e chave externa verificada"
monta com-chave
printf 'chave ilegível\n' >"$ASS_ANCORA"
novo_commit proxima; assinar "$KD" v2.0.0; publicar
ATU_CHAVE_EXTERNA="$TMP/externa-valida"; signers "$KD" >"$ATU_CHAVE_EXTERNA"
assinatura_resolver HEAD >/dev/null 2>&1
igual "selecionou a tag assinada pela chave externa" v2.0.0 "$ATU_ASSINATURA_TAG"
assinatura_persistir_antes
afirma "a chave local corrompida foi recuperada" cmp "$ATU_CHAVE_EXTERNA" "$ASS_ANCORA"
assinatura_limpar

echo "instalação nova: o aviso diz o que é conferido e a exceção do --sem-baixar"
INI="$TMP/inicializar"; mkdir -p "$INI/etc"; chmod 755 "$INI" "$INI/etc"; signers "$KD" >"$TMP/dist-signers"
( DG_ETC="$INI/etc"; ASS_DIR="$DG_ETC/assinatura"; ASS_ANCORA="$ASS_DIR/allowed_signers"; ASS_ATIVADA="$ASS_DIR/ativada"
  ASS_MARCO_EXTERNO="$DG_ETC/assinatura-ativada"; ASS_INSTALADO="$ASS_DIR/instalado"; ENSAIO=0
  assinatura_inicializar_instalacao "$TMP/dist-signers" ) >"$TMP/ini.txt" 2>&1
afirma "a garantia vale para o comando de atualizar" grep -qF 'o comando de atualizar (sudo dgclaw atualizar, ou pedir ao Admin)' "$TMP/ini.txt"
afirma "avisa que --sem-baixar e as personalizações ficam fora da garantia" grep -qF 'a opção --sem-baixar, que instala o que já está na pasta' "$TMP/ini.txt"
afirma "cita as personalizações locais" grep -qF 'personalizações locais (dgclaw personalizar)' "$TMP/ini.txt"
afirma "mostra a impressão digital da chave" grep -qF "$(ssh-keygen -lf "$KD.pub" | awk '{print $2}')" "$TMP/ini.txt"

echo "parser unico do allowed_signers: recusa tudo que foge do formato oficial"
KE="$TMP/k-ecdsa"; ssh-keygen -q -t ecdsa -N '' -C ecdsa -f "$KE"
CD="$(cut -d' ' -f1,2 "$KD.pub")"; CA="$(cut -d' ' -f1,2 "$KA.pub")"; CE="$(cut -d' ' -f1,2 "$KE.pub")"
recusa_arq() {
    local nome="$1"; shift
    # shellcheck disable=SC2059 # o formato vem do chamador, de proposito (precisa de \r e \t)
    printf "$@" >"$TMP/cand"
    rm -f "$TMP/saida-can"
    nega "$nome (_ass_canonico)" _ass_canonico "$TMP/cand" "$TMP/saida-can"
    nega "$nome (nao deixa saida)" test -e "$TMP/saida-can"
    nega "$nome (_ass_chaves_validas)" _ass_chaves_validas "$TMP/cand"
}
recusa_arq "cert-authority" 'releases namespaces="git" cert-authority %s\n' "$CD"
recusa_arq "opcao extra" 'releases namespaces="git" valid-after="20260101" %s\n' "$CD"
recusa_arq "aspas extras no namespaces" 'releases namespaces=""git"" %s\n' "$CD"
recusa_arq "chave do dono dentro das aspas e a do atacante depois" 'releases namespaces="git %s" %s\n' "$CD" "$CA"
recusa_arq "CRLF" 'releases namespaces="git" %s\r\n' "$CD"
recusa_arq "tab no lugar de espaco" 'releases\tnamespaces="git" %s\n' "$CD"
recusa_arq "espaco duplo" 'releases  namespaces="git" %s\n' "$CD"
recusa_arq "chave duplicada" 'releases namespaces="git" %s\nreleases namespaces="git" %s\n' "$CD" "$CD"
recusa_arq "arquivo vazio" ''
recusa_arq "so comentario" '# so um comentario\n'
recusa_arq "linha em branco no meio" 'releases namespaces="git" %s\n\nreleases namespaces="git" %s\n' "$CD" "$CA"
recusa_arq "principal diferente" 'outro namespaces="git" %s\n' "$CD"
recusa_arq "outro tipo de chave (ecdsa)" 'releases namespaces="git" %s\n' "$CE"
recusa_arq "comentario no fim da linha" 'releases namespaces="git" %s dono\n' "$CD"
recusa_arq "base64 que nao e chave" 'releases namespaces="git" ssh-ed25519 AAAAAAAA\n'
MUITAS=""; for _i in $(seq 1 17); do ssh-keygen -q -t ed25519 -N '' -f "$TMP/m$_i"; MUITAS="${MUITAS}releases namespaces=\"git\" $(cut -d' ' -f1,2 "$TMP/m$_i.pub")\n"; done
recusa_arq "mais de 16 chaves" "$MUITAS"
printf 'releases namespaces="git" ssh-ed25519 AAAAAAAA\n' >"$TMP/cand"
SAIDA="$(_ass_impressoes "$TMP/cand")"
nega "arquivo recusado nao imprime nenhuma impressao" grep -q 'SHA256:' <<<"$SAIDA"
afirma "arquivo recusado explica que esta fora do formato" grep -qF 'fora do formato oficial' <<<"$SAIDA"

echo "parser unico: aceita o arquivo oficial do repositorio e duas chaves, sem newline final"
afirma "arquivo oficial do repo" _ass_canonico "$REPO/seguranca/assinatura/allowed_signers" "$TMP/saida-can"
afirma "arquivo oficial passa em _ass_chaves_validas" _ass_chaves_validas "$REPO/seguranca/assinatura/allowed_signers"
afirma "a versao canonica do oficial e igual a ele" cmp "$REPO/seguranca/assinatura/allowed_signers" "$TMP/saida-can"
printf 'releases namespaces="git" %s\nreleases namespaces="git" %s' "$CD" "$CA" >"$TMP/cand"
afirma "duas chaves distintas, sem newline final" _ass_canonico "$TMP/cand" "$TMP/saida-can"
igual "a versao canonica termina em newline e tem 2 linhas" "2" "$(wc -l <"$TMP/saida-can")"
igual "impressoes: uma por chave" "2" "$(_ass_impressoes "$TMP/cand" | grep -c '^SHA256:')"

echo "ancora gravada e a versao canonica, byte a byte"
signers "$KD" >"$TMP/dist-ok"
cp "$TMP/dist-ok" "$TMP/dist-ok-sem-nl"; printf '%s' "$(cat "$TMP/dist-ok")" >"$TMP/dist-ok-sem-nl"
INI2="$TMP/inicializar2"; mkdir -p "$INI2/etc"; chmod 755 "$INI2" "$INI2/etc"
( DG_ETC="$INI2/etc"; ASS_DIR="$DG_ETC/assinatura"; ASS_ANCORA="$ASS_DIR/allowed_signers"; ASS_ATIVADA="$ASS_DIR/ativada"
  ASS_MARCO_EXTERNO="$DG_ETC/assinatura-ativada"; ASS_INSTALADO="$ASS_DIR/instalado"; ENSAIO=0
  assinatura_inicializar_instalacao "$TMP/dist-ok-sem-nl" ) >/dev/null 2>&1
afirma "inicializar grava a versao canonica" cmp "$TMP/dist-ok" "$INI2/etc/assinatura/allowed_signers"
igual "inicializar mantem modo 644" "644" "$(stat -c %a "$INI2/etc/assinatura/allowed_signers")"
INI3="$TMP/inicializar3"; mkdir -p "$INI3/etc"; chmod 755 "$INI3" "$INI3/etc"
printf 'releases namespaces="git" %s dono\n' "$CD" >"$TMP/dist-ruim"
( DG_ETC="$INI3/etc"; ASS_DIR="$DG_ETC/assinatura"; ASS_ANCORA="$ASS_DIR/allowed_signers"; ASS_ATIVADA="$ASS_DIR/ativada"
  ASS_MARCO_EXTERNO="$DG_ETC/assinatura-ativada"; ASS_INSTALADO="$ASS_DIR/instalado"; ENSAIO=0
  assinatura_inicializar_instalacao "$TMP/dist-ruim" ) >"$TMP/ini3.txt" 2>&1
nega "inicializar recusa fonte fora do formato" test -e "$INI3/etc/assinatura/allowed_signers"
afirma "e diz que esta fora do formato oficial" grep -qF 'fora do formato oficial' "$TMP/ini3.txt"
monta com-chave
rm -rf "$ASS_DIR"
( ENSAIO=0; _ass_persistir "$TMP/dist-ok-sem-nl" "" )
afirma "_ass_persistir grava a versao canonica" cmp "$TMP/dist-ok" "$ASS_ANCORA"
rm -rf "$ASS_DIR"
nega "_ass_persistir recusa arquivo fora do formato" _ass_persistir "$TMP/dist-ruim" ""
nega "e nao grava ancora" test -e "$ASS_ANCORA"

echo "--chave-assinatura fora do formato: recusa"
monta com-chave
novo_commit v2; assinar "$KD" v1.1.0; publicar
ATU_CHAVE_EXTERNA="$TMP/dist-ruim"
resolver
nega "sai com erro" test "$RC" -eq 0
afirma "explica o formato oficial" grep -qF 'fora do formato oficial' "$TMP/s.txt"
ATU_CHAVE_EXTERNA=""

echo "adocao com arquivo candidato fora do formato: falha sem instalar"
monta sem-chave
novo_commit v2; mkdir -p "$TRAB/seguranca/assinatura"; printf 'releases namespaces="git" %s dono\n' "$CD" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "chave fora do formato"; publicar
CAND_RUIM="$(git -C "$TRAB" rev-parse HEAD)"; git -C "$CLONE" fetch -q
resolver "$CAND_RUIM"
nega "sai com erro" test "$RC" -eq 0
afirma "diz que nao instalou nada" grep -qF 'nao instalei nada' "$TMP/s.txt"
afirma "diz o que fazer" grep -qF -- '--exigir-assinatura --chave-assinatura' "$TMP/s.txt"
nega "nao definiu modo" grep -q '^STATUS=' "$TMP/vars.txt"

# prep_adocao <com|sem>: instalacao sem chave; o clone avanca para a versao nova (com ou sem o arquivo de chaves).
prep_adocao() {
    monta sem-chave
    novo_commit v2
    if [ "$1" = com ]; then
        mkdir -p "$TRAB/seguranca/assinatura"; signers "$KD" >"$TRAB/seguranca/assinatura/allowed_signers"
        git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "traz a chave"
    fi
    publicar
    git -C "$CLONE" fetch -q; git -C "$CLONE" merge -q --ff-only origin/main
}
# no clone: troca a chave do HEAD (outra) ou remove o arquivo ou poe o arquivo
clone_chave() {
    mkdir -p "$CLONE/seguranca/assinatura"
    case "$1" in
        atacante) signers "$KA" >"$CLONE/seguranca/assinatura/allowed_signers" ;;
        dono) signers "$KD" >"$CLONE/seguranca/assinatura/allowed_signers" ;;
        remove) rm -f "$CLONE/seguranca/assinatura/allowed_signers" ;;
    esac
    git -C "$CLONE" add -A; git -C "$CLONE" commit -q -m "mexe na chave"
}
conferir() { # roda resolver + (mexida opcional) + conferir; saida em s.txt, codigo em RC
    local mexe="$1"; RC=0
    ( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
      ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"
      [ -z "$mexe" ] || { clone_chave "$mexe"; ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"; }
      ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1 || RC=$?
}

echo "assinatura_conferir_adocao: so deixa o instalador rodar com a chave que foi mostrada"
prep_adocao com; conferir ""
igual "chave igual a mostrada: passa" "0" "$RC"
prep_adocao com; conferir atacante
nega "chave diferente: falha" test "$RC" -eq 0
afirma "diz que o instalador nao rodou" grep -qF 'Nao rodei o instalador' "$TMP/s.txt"
afirma "diz o que fazer" grep -qF -- '--exigir-assinatura --chave-assinatura' "$TMP/s.txt"
afirma "diz que os dados estao no backup" grep -qF 'backup' "$TMP/s.txt"
prep_adocao sem; conferir dono
nega "candidato sem chave e HEAD com chave: falha" test "$RC" -eq 0
afirma "explica que a chave nao foi mostrada" grep -qF 'nao foi mostrada antes' "$TMP/s.txt"
prep_adocao com; conferir remove
nega "candidato com chave e HEAD sem chave: falha" test "$RC" -eq 0
prep_adocao sem; conferir ""
igual "ambos sem chave: passa" "0" "$RC"
prep_adocao com; RC=0
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
  signers "$KA" >"$CLONE/seguranca/assinatura/allowed_signers"   # muda so a pasta, sem commit
  ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"; ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1 || RC=$?
nega "pasta com chave diferente do commit: falha" test "$RC" -eq 0
afirma "explica que a pasta difere da chave mostrada" grep -qE 'na pasta do DG Claw|diferente do commit' "$TMP/s.txt"
prep_adocao sem; RC=0
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
  mkdir -p "$CLONE/seguranca/assinatura"; signers "$KA" >"$CLONE/seguranca/assinatura/allowed_signers"
  ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"; ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1 || RC=$?
nega "commit sem chave e pasta com chave: falha" test "$RC" -eq 0
prep_adocao com
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1; clone_chave atacante; ENSAIO=0; ATU_MODO=voltar; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1
igual "ATU_MODO=voltar nao confere" "0" "$?"

echo "conferir_adocao: grava a ancora com a chave mostrada ANTES do instalador"
prep_adocao com; conferir ""
igual "conferencia passa" "0" "$RC"
afirma "a ancora e a chave mostrada, byte a byte" cmp "$ASS_ANCORA" <(signers "$KD")
afirma "o marcador ativada foi gravado" test -e "$ASS_ATIVADA"
clone_chave atacante
( ENSAIO=0; assinatura_inicializar_instalacao "$CLONE/seguranca/assinatura/allowed_signers" ) >"$TMP/s.txt" 2>&1
afirma "o instalador com a fonte trocada mantem a ancora gravada" cmp "$ASS_ANCORA" <(signers "$KD")
rm -f "$ASS_MARCO_EXTERNO"   # o instalador cria este marcador fora de $ASS_DIR; os proximos casos partem do zero

echo "conferir_adocao: arquivo da pasta ausente falha, HEAD intacto"
prep_adocao com
rm -f "$CLONE/seguranca/assinatura/allowed_signers"
conferir ""
nega "falha" test "$RC" -eq 0
afirma "diz que esta ausente ou diferente" grep -qE 'ausente ou e diferente|diferente do commit' "$TMP/s.txt"
nega "nao gravou a ancora" test -e "$ASS_ANCORA"

echo "conferir_adocao: o clone tem que estar no commit mostrado e a pasta igual a ele"
prep_adocao com
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
  ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"
  echo extra >"$CLONE/extra.txt"; git -C "$CLONE" add extra.txt; git -C "$CLONE" commit -q -m "um commit a frente"
  ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1
nega "HEAD um commit a frente do destino, mesma chave: falha" test "$?" -eq 0
afirma "diz que nao e o commit mostrado" grep -qF 'nao no commit que foi mostrado' "$TMP/s.txt"
prep_adocao com
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
  ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"
  echo alterado >"$CLONE/arquivo.txt"
  ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1
nega "arquivo rastreado alterado sem commit: falha" test "$?" -eq 0
afirma "diz que ha arquivo diferente do commit" grep -qF 'diferente do commit' "$TMP/s.txt"
prep_adocao com; conferir ""
igual "tudo igual: passa" "0" "$RC"
prep_adocao com
( assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
  ATU_DESTINO="0000000000000000000000000000000000000001"; PERS_ATIVO=1
  ENSAIO=0; assinatura_conferir_adocao ) >"$TMP/s.txt" 2>&1
nega "personalizacoes: commit mostrado fora do historico falha" test "$?" -eq 0

echo "atualizar_aplicar: a recusa vem antes do instalador e sem rollback"
eval "$(sed -n '/^atualizar_aplicar() {/,/^}/p' "$REPO/lib/atualizar.sh")"
prep_adocao com
rm -f "$TMP/instalador-rodou"
(
    passo() { :; }; carregar_env_dgclaw() { :; }; atualizar_rodar_install() { : >"$TMP/instalador-rodou"; }
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    clone_chave atacante; ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"
    ENSAIO=0; ATU_VOLTAR_SOZINHO=1; ATU_INSTALL_FALHOU=0
    atualizar_aplicar
) >"$TMP/s.txt" 2>&1
nega "com chave divergente, atualizar_aplicar falha" test "$?" -eq 0
nega "o instalador nao foi chamado" test -e "$TMP/instalador-rodou"
nega "e nao houve rollback (ATU_INSTALL_FALHOU nao foi marcado)" grep -q 'INSTALL_FALHOU=1' "$TMP/s.txt"

echo "repetir sem versao nova nao reautoriza chave tirada de fora"
monta com-chave
echo v2 >"$TRAB/arquivo.txt"; { signers "$KD"; signers "$KA"; } >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" commit -q -am "duas chaves"; assinar "$KD" v1.1.0; publicar
git -C "$CLONE" fetch -q; git -C "$CLONE" merge -q --ff-only origin/main
signers "$KD" >"$ASS_ANCORA"   # o dono tirou a chave KA entregando o arquivo oficial de fora
(
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    ENSAIO=0
    assinatura_reconferir && assinatura_exigir_head && assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
igual "reconferir, exigir_head e gravar passam" "0" "$?"
afirma "a ancora continua so com a chave do dono" cmp "$ASS_ANCORA" <(signers "$KD")

echo "adocao: so o commit conferido antes do instalador vira instalado"
prep_adocao com
( ATU_DESTINO="$(git -C "$CLONE" rev-parse HEAD)"; assinatura_resolver "$ATU_DESTINO" >/dev/null 2>&1
  ENSAIO=0; assinatura_conferir_adocao >/dev/null 2>&1 || exit 9
  echo mais >"$CLONE/arquivo.txt"; git -C "$CLONE" commit -q -am "andou durante a instalacao"
  assinatura_gravar_estado ) >"$TMP/s.txt" 2>&1
RC=$?
nega "commit que andou: falha" test "$RC" -eq 0
nega "commit que andou: nao foi gravado como instalado" test -e "$ASS_INSTALADO"
afirma "explica que o clone mudou" grep -qF 'mudou de commit durante a instalacao' "$TMP/s.txt"
afirma "a adocao criou o marcador externo antes do instalador" test -e "$ASS_MARCO_EXTERNO"
rm -f "$ASS_MARCO_EXTERNO"

echo "adocao com personalizacoes: o aviso diz que elas ficam sob responsabilidade do dono"
prep_adocao com
PERS_ATIVO=1; ENSAIO=0; resolver "$(git -C "$CLONE" rev-parse HEAD)"
afirma "terminal: tem a linha das personalizacoes" grep -qF 'Você tem personalizações locais (dgclaw personalizar)' "$TMP/s.txt"
ENSAIO=1; resolver "$(git -C "$CLONE" rev-parse HEAD)"
afirma "ensaio: tem a linha das personalizacoes" grep -qF 'Você tem personalizações locais (dgclaw personalizar)' "$TMP/s.txt"
PERS_ATIVO=0; resolver "$(git -C "$CLONE" rev-parse HEAD)"
nega "sem personalizacoes: nao tem a linha" grep -qF 'Você tem personalizações locais' "$TMP/s.txt"
ENSAIO=0

echo "orientacao final: nunca sugere --sem-baixar para tentar de novo"
eval "$(sed -n '/^_atualizar_ao_sair() {/,/^}/p' "$REPO/lib/atualizar.sh")"
BK="$TMP/backup-fake"; mkdir -p "$BK"; : >"$BK/MANIFESTO.txt"
( ATU_BACKUP="$BK"; ATU_ETAPA=teste; (exit 3); _atualizar_ao_sair ) >"$TMP/s.txt" 2>&1
nega "a orientacao nunca sugere --sem-baixar" grep -qF -- '--sem-baixar' "$TMP/s.txt"
afirma "manda rodar sudo dgclaw atualizar de novo" grep -qF 'sudo dgclaw atualizar' "$TMP/s.txt"
afirma "mantem a linha do --voltar" grep -qF -- '--voltar' "$TMP/s.txt"

echo "gravar_estado: falha ao criar temporario nao e silenciosa"
monta com-chave
( ATU_ASSINATURA=ativa; ENSAIO=0; _git() { echo abc123; }; mktemp() { return 1; }; assinatura_gravar_estado ) >"$TMP/s.txt" 2>&1
nega "falha em vez de seguir" test "$?" -eq 0
afirma "explica que nao gravou a chave" grep -qF 'nao consegui gravar a chave de assinatura' "$TMP/s.txt"

echo "adocao: arquivo de chaves do candidato existe mas esta vazio: falha antes de instalar"
monta sem-chave
novo_commit v2; mkdir -p "$TRAB/seguranca/assinatura"; : >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "chave vazia"; publicar
CAND_VAZIO="$(git -C "$TRAB" rev-parse HEAD)"; git -C "$CLONE" fetch -q
resolver "$CAND_VAZIO"
nega "sai com erro" test "$RC" -eq 0
afirma "diz que nao instalou nada" grep -qF 'nao instalei nada' "$TMP/s.txt"

echo "gravar_estado na adocao: sem chave mostrada antes, nao grava ancora"
prep_adocao sem
(
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    clone_chave dono
    ENSAIO=0
    assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
nega "nao gravou a ancora" test -e "$ASS_ANCORA"
prep_adocao com
(
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    clone_chave atacante
    ENSAIO=0
    assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
nega "chave diferente da mostrada: nao grava a ancora" test -e "$ASS_ANCORA"
afirma "avisa que nao gravou" grep -qF 'nao gravei a chave de assinatura' "$TMP/s.txt"
prep_adocao com
(
    assinatura_resolver "$(git -C "$CLONE" rev-parse HEAD)" >/dev/null 2>&1
    ENSAIO=0
    assinatura_gravar_estado
) >"$TMP/s.txt" 2>&1
afirma "chave igual a mostrada: grava a versao canonica" cmp "$ASS_ANCORA" <(signers "$KD")

echo "NUL no arquivo de chaves: recusa e nao toca na saida"
printf 'rel\0eases namespaces="git" %s\n' "$CD" >"$TMP/cand"
printf 'intacta\n' >"$TMP/saida-nul"
nega "arquivo com NUL e recusado" _ass_canonico "$TMP/cand" "$TMP/saida-nul"
igual "a saida nao foi alterada" "intacta" "$(cat "$TMP/saida-nul")"
rm -f "$TMP/saida-nul"
nega "com saida inexistente, nao cria" _ass_canonico "$TMP/cand" "$TMP/saida-nul"
nega "e nao cria o arquivo de saida" test -e "$TMP/saida-nul"

echo "impressoes: a contagem e igual ao numero de chaves"
printf 'releases namespaces="git" %s\nreleases namespaces="git" %s\n' "$CD" "$CA" >"$TMP/cand"
_ass_canonico "$TMP/cand" "$TMP/saida-can"
igual "ASS_CANON_IMPRESSOES tem 2 linhas" "2" "$(printf '%s\n' "$ASS_CANON_IMPRESSOES" | grep -c .)"
_ass_impressoes "$TMP/cand" >"$TMP/imps.txt"
igual "_ass_impressoes imprime 2" "2" "$(grep -c '^SHA256:' "$TMP/imps.txt")"

echo "migracao: ancora ja gravada fora do formato oficial explica como trocar"
INI4="$TMP/inicializar4"; mkdir -p "$INI4/etc/assinatura"; chmod 755 "$INI4" "$INI4/etc" "$INI4/etc/assinatura"
printf '# comentario\nreleases namespaces="git" %s\n' "$CD" >"$INI4/etc/assinatura/allowed_signers"; chmod 644 "$INI4/etc/assinatura/allowed_signers"
RC=0
( DG_ETC="$INI4/etc"; ASS_DIR="$DG_ETC/assinatura"; ASS_ANCORA="$ASS_DIR/allowed_signers"; ASS_ATIVADA="$ASS_DIR/ativada"
  ASS_MARCO_EXTERNO="$DG_ETC/assinatura-ativada"; ASS_INSTALADO="$ASS_DIR/instalado"; ENSAIO=0
  assinatura_inicializar_instalacao "$TMP/dist-ok" ) >"$TMP/ini4.txt" 2>&1 || RC=$?
nega "inicializar falha" test "$RC" -eq 0
afirma "a mensagem ensina o install -m 644" grep -qF 'install -m 644' "$TMP/ini4.txt"

echo "aviso por modo: --simular e --parecer (ENSAIO=1) nao mandam interromper"
monta sem-chave
novo_commit v2; mkdir -p "$TRAB/seguranca/assinatura"; signers "$KD" >"$TRAB/seguranca/assinatura/allowed_signers"
git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "traz a chave"; publicar
CAND="$(git -C "$TRAB" rev-parse HEAD)"; git -C "$CLONE" fetch -q
ENSAIO=1; ATU_MODO=atualizar; resolver "$CAND"
igual "simular: sai com 0" "0" "$RC"
afirma "simular: fala em chaves candidatas" grep -qF 'candidatas' "$TMP/s.txt"
afirma "simular: diz que nada foi gravado nem instalado nesta simulacao" grep -qF 'Nada foi gravado nem instalado nesta simulação' "$TMP/s.txt"
afirma "simular: diz que o aviso volta na atualizacao de verdade" grep -qF 'volta a aparecer na atualização de verdade' "$TMP/s.txt"
nega "simular: nao manda interromper agora" grep -qF 'interromper agora' "$TMP/s.txt"
ATU_MODO=parecer; resolver "$CAND"
afirma "parecer: fala em chaves candidatas" grep -qF 'candidatas' "$TMP/s.txt"
afirma "parecer: diz que nada foi gravado nem instalado neste parecer" grep -qF 'Nada foi gravado nem instalado neste parecer' "$TMP/s.txt"
nega "parecer: nao manda interromper agora" grep -qF 'interromper agora' "$TMP/s.txt"
ENSAIO=0; unset ATU_MODO

echo "aviso do --sem-baixar e das personalizacoes"
ATU_REPO="$CLONE" assinatura_aviso_sem_baixar >"$TMP/s.txt" 2>&1
afirma "sem-baixar: fala em responsabilidade do dono" grep -qF 'sob responsabilidade do dono' "$TMP/s.txt"
afirma "sem-baixar: fala na pasta do DG Claw" grep -qF 'pasta do DG Claw' "$TMP/s.txt"
afirma "sem-baixar: diz o que fazer" grep -qF 'sudo dgclaw atualizar sem essa opção' "$TMP/s.txt"
monta com-chave
PERS_ATIVO=1; resolver
afirma "personalizacoes: o info aparece" grep -qF 'ninguém da equipe as assinou' "$TMP/s.txt"
PERS_ATIVO=0; resolver
nega "sem personalizacoes: o info nao aparece" grep -qF 'ninguém da equipe as assinou' "$TMP/s.txt"

fim
