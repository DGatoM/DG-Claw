#!/usr/bin/env bash
# `dgclaw atualizar` com personalizacoes do programa E versoes assinadas: o destino e a tag assinada (nao a ponta
# da main), a versao nova entra por merge e o `instalado` guarda o commit oficial (issue #273).
#
# Mesmo molde do personalizacoes.sh: raiz falsa, install.sh de verdade, "GitHub" local (repo bare), stubs; e as
# chaves SSH descartaveis do assinatura.sh. Tudo pelo comando `dgclaw`, de ponta a ponta.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

PATH="$AQUI/stubs:$REPO/tests/instalador/stubs:$PATH"
export PATH
export DGCLAW_STUB_LOG="$TMP/instalador.log" DGCLAW_STUB_ESTADO="$TMP/estado-instalador"
export DGCLAW_PULAR_CHECAGENS=1 DGCLAW_ESPERA_CERT=5 DGCLAW_ATUALIZAR_LIVRE_MIN_MB=1
export DGCLAW_SENHA_HASH_CMD="$REPO/tests/instalador/senha-hash-falso.sh"
export GIT_AUTHOR_NAME=teste GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=teste GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
RAIZ="$DGCLAW_RAIZ"
APP="$RAIZ/opt/dgclaw/app"
BACKUPS="$RAIZ/var/backups/dgclaw"
INSTALADO="$RAIZ/etc/dgclaw/assinatura/instalado"
TRAB="$TMP/trabalho"; ORIGEM="$TMP/origem.git"; CLONE="$TMP/clone"

KD="$TMP/k-dono"; KA="$TMP/k-outra"
ssh-keygen -q -t ed25519 -N '' -C dono -f "$KD"
ssh-keygen -q -t ed25519 -N '' -C outra -f "$KA"
assinar() { git -C "$TRAB" -c gpg.format=ssh -c "user.signingkey=$1" tag -s -m "versao" "$2"; }
commit_de() { git -C "$TRAB" rev-parse "$1^{commit}"; }

# montar: zera tudo, publica a v1.0.0 assinada e instala de um clone novo.
montar() {
    rm -rf "$RAIZ" "$TRAB" "$ORIGEM" "$CLONE" "$STUB_ESTADO"
    mkdir -p "$RAIZ/etc/dgclaw" "$STUB_ESTADO" "$TRAB/bin" "$TRAB/web" "$TRAB/runner" "$TRAB/container" \
        "$TRAB/templates/admin" "$TRAB/skills/criar-agente" "$TRAB/skills/trocar-dominio" "$TRAB/scripts/dgchat-mcp" \
        "$TRAB/seguranca/assinatura"
    printf 'DGCLAW_DOMINIO=teste.exemplo.org\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    : >"$DGCLAW_STUB_LOG"; : >"$STUB_LOG"
    printf 'releases namespaces="git" %s\n' "$(cut -d' ' -f1,2 "$KD.pub")" >"$TRAB/seguranca/assinatura/allowed_signers"
    cp "$REPO/install.sh" "$TRAB/install.sh"
    cp "$REPO/scripts/podman-subids.py" "$TRAB/scripts/podman-subids.py"
    cp -r "$REPO/lib" "$TRAB/lib"
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$REPO/bin/dgclaw" >"$TRAB/bin/dgclaw"; chmod +x "$TRAB/bin/dgclaw"
    echo 'console.log("web v1")' >"$TRAB/web/server.js"
    echo 'const titulo = "oficial";' >"$TRAB/web/extra.js"
    echo '{"name":"web"}' >"$TRAB/web/package.json"
    echo '{"name":"runner"}' >"$TRAB/runner/package.json"
    echo 'FROM scratch' >"$TRAB/container/Containerfile"
    echo '# Admin (Claude) v1' >"$TRAB/templates/admin/CLAUDE.md"
    echo '# Admin (Codex) v1' >"$TRAB/templates/admin/AGENTS.md"
    echo '# criar-agente' >"$TRAB/skills/criar-agente/SKILL.md"
    echo '# trocar-dominio' >"$TRAB/skills/trocar-dominio/SKILL.md"
    echo '//' >"$TRAB/scripts/dgchat-mcp/server.mjs"
    echo 'DG Claw de mentira' >"$TRAB/README.md"
    git -C "$TRAB" init -q -b main
    git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m v1
    assinar "$KD" v1.0.0
    git clone -q --bare "$TRAB" "$ORIGEM"
    git -C "$TRAB" remote add origin "$ORIGEM"
    git -C "$TRAB" fetch -q origin
    git -C "$TRAB" branch -q --set-upstream-to=origin/main main
    git clone -q "$ORIGEM" "$CLONE"
    mkdir -p "$RAIZ/var/lib/dgclaw/web"
    echo ok >"$RAIZ/var/lib/dgclaw/web/admin-saudado"
    echo active >"$STUB_ESTADO/svc-caddy"; echo active >"$STUB_ESTADO/svc-dgclaw-web"; echo active >"$STUB_ESTADO/svc-dgclaw-admin"
    if ! printf '%s\n' 'uma-frase-comprida-123' | bash "$CLONE/install.sh" --usuario maria --provedor claude --dominio teste.exemplo.org >"$TMP/instalar.txt" 2>&1; then
        mal "install.sh v1 falhou: $(tail -n 5 "$TMP/instalar.txt" | tr '\n' ' ')"
    fi
    : >"$STUB_LOG"
}

# personalizar_novo: o dono cria um arquivo so dele. personalizar_linha: o dono muda uma linha que ja existia.
personalizar_novo() {
    git -C "$CLONE" switch -q -c personalizacoes
    mkdir -p "$CLONE/web/public"
    echo '// minha personalizacao' >"$CLONE/web/public/meu.js"
    git -C "$CLONE" add -A; git -C "$CLONE" commit -q -m "personalizacao: meu.js"
}
personalizar_linha() {
    git -C "$CLONE" switch -q -c personalizacoes
    echo 'const titulo = "do dono";' >"$CLONE/web/extra.js"
    git -C "$CLONE" commit -q -am "personalizacao: titulo"
}

# versao <tag>: commit novo na main com a tag assinada, tudo publicado.
versao() {
    printf '%s\n' "// $1" >>"$TRAB/web/server.js"
    git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m "$1"
    assinar "$KD" "$1"
    git -C "$TRAB" push -q origin main "refs/tags/$1"
}
# main_adiante <arquivo>: dois commits na main, ainda sem versao assinada.
main_adiante() {
    printf '%s\n' '// ainda sem versao 1' >>"$TRAB/$1"; git -C "$TRAB" commit -q -am "adiante 1"
    printf '%s\n' '// ainda sem versao 2' >>"$TRAB/$1"; git -C "$TRAB" commit -q -am "adiante 2"
    git -C "$TRAB" push -q origin main
}

pastas_de_backup() { find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l; }
hash_app() { (cd "$APP" && find . -type f -not -path '*/node_modules/*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) | sha256sum; }
mostrar() { [ "$1" -eq 0 ] || sed 's/^/      | /' "$2" | tail -n 25; }
# simular <saida>: define RC.
simular() { RC=0; dgclaw atualizar --simular >"$1" 2>&1 || RC=$?; }
# shellcheck disable=SC2119 # parecer sem opcoes extras
atualizar() { parecer_segura; RC=0; dgclaw atualizar --ok-do-dono >"$1" 2>&1 || RC=$?; }

echo "a. versao assinada nova, personalizacao em arquivo do dono e a main a frente da tag mexendo nele"
montar
personalizar_linha
ANTIGO="$(git -C "$CLONE" rev-parse HEAD)"
versao v1.1.0
Y="$(commit_de v1.1.0)"
main_adiante web/extra.js
for h in post-checkout pre-merge-commit commit-msg post-merge; do
    printf '#!/bin/sh\necho %s >>"%s/ganchos.txt"\n' "$h" "$TMP" >"$CLONE/.git/hooks/$h"; chmod +x "$CLONE/.git/hooks/$h"
done
simular "$TMP/a1.txt"
igual "simular sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/a1.txt"
igual "o destino e o commit da tag, nao a ponta da main" "$Y" "$(sed -n 's/^DESTINO=//p' "$TMP/a1.txt" | head -n 1)"
atualizar "$TMP/a2.txt"
igual "atualizar sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/a2.txt"
afirma "o app tem a versao nova" grep -q '^// v1.1.0' "$APP/web/server.js"
afirma "o app tem a personalizacao" grep -q 'do dono' "$APP/web/extra.js"
nega "o app nao tem os commits da main sem versao" grep -q 'ainda sem versao' "$APP/web/extra.js"
afirma "o commit personalizado antigo segue no historico" git -C "$CLONE" merge-base --is-ancestor "$ANTIGO" HEAD
igual "instalado guarda o commit da tag" "$Y" "$(cat "$INSTALADO" 2>/dev/null)"
afirma "existe a branch de copia" bash -c "git -C '$CLONE' branch --list 'personalizacoes-antes-*' | grep -q ."

echo "b. segunda atualizacao sem versao nova, e depois a v1.2.0"
RC=0; dgclaw atualizar >"$TMP/b1.txt" 2>&1 || RC=$?
igual "sem versao nova sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/b1.txt"
afirma "diz que nao ha nada novo" grep -q 'nada novo' "$TMP/b1.txt"
igual "instalado continua no commit da tag" "$Y" "$(cat "$INSTALADO" 2>/dev/null)"
# os commits sem versao sao desfeitos na main antes da v1.2.0, que assim nao toca o arquivo do dono
git -C "$TRAB" revert --no-edit HEAD HEAD~1 >/dev/null 2>&1
versao v1.2.0
atualizar "$TMP/b2.txt"
igual "atualizar para a v1.2.0 sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/b2.txt"
afirma "o app tem a v1.2.0" grep -q '^// v1.2.0' "$APP/web/server.js"
afirma "a personalizacao continua no app" grep -q 'do dono' "$APP/web/extra.js"
igual "instalado passou para a v1.2.0" "$(commit_de v1.2.0)" "$(cat "$INSTALADO" 2>/dev/null)"

nega "nenhum gancho do git do clone roda, nem na simulacao nem na atualizacao" test -e "$TMP/ganchos.txt"
echo "c. cruzamento de verdade: a versao nova mexe na mesma linha"
montar
personalizar_linha
echo 'const titulo = "novo oficial";' >"$TRAB/web/extra.js"
versao v1.1.0
Y="$(commit_de v1.1.0)"
simular "$TMP/c1.txt"
igual "simular sai com 21" "21" "$RC"; [ "$RC" -eq 21 ] || mostrar 1 "$TMP/c1.txt"
afirma "a mensagem traz o merge com o hash da tag" grep -qF "merge --no-ff --no-edit $Y" "$TMP/c1.txt"
git -C "$CLONE" merge --no-ff --no-edit "$Y" >/dev/null 2>&1
echo 'const titulo = "resolvido";' >"$CLONE/web/extra.js"
git -C "$CLONE" add -A; git -C "$CLONE" commit -q --no-edit
simular "$TMP/c2.txt"
igual "depois do merge a mao, simular sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/c2.txt"
atualizar "$TMP/c3.txt"
igual "atualizar sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/c3.txt"
afirma "o app tem o resultado resolvido" grep -q 'resolvido' "$APP/web/extra.js"
versao v1.2.0
atualizar "$TMP/c4.txt"
igual "a v1.2.0, que nao toca o arquivo, sai com 0 sem pedir de novo" "0" "$RC"; mostrar "$RC" "$TMP/c4.txt"
afirma "o app tem a v1.2.0 e continua com a resolucao" bash -c "grep -q '^// v1.2.0' '$APP/web/server.js' && grep -q resolvido '$APP/web/extra.js'"

echo "voltar a branch: o relatorio mostra tambem o que foi ajustado so na juncao"
montar
personalizar_novo
versao v1.1.0
git -C "$CLONE" fetch -q --tags origin
git -C "$CLONE" merge -q --no-ff --no-commit v1.1.0 >/dev/null 2>&1
echo 'const titulo = "ajustado na juncao";' >"$CLONE/web/extra.js"
git -C "$CLONE" commit -q -am "juncao com ajuste"
atualizar "$TMP/j1.txt"
afirma "o relatorio de entrada mostra o ajuste feito na juncao" grep -qE '^  M\s+web/extra.js' "$TMP/j1.txt"
igual "a juncao com ajuste instala" "0" "$RC"; mostrar "$RC" "$TMP/j1.txt"
git -C "$CLONE" reset -q --hard HEAD^1
simular "$TMP/j2.txt"
igual "simular sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/j2.txt"
afirma "o arquivo ajustado aparece no que muda, para quem deixa de valer" grep -qE '^  M\s+web/extra.js' "$TMP/j2.txt"

echo "voltar a branch para antes da juncao: o relatorio mostra o arquivo que volta a ser o oficial"
montar
personalizar_novo
mkdir -p "$TRAB/lib"; echo '# regra nova' >>"$TRAB/lib/firewall.sh"
versao v1.1.0
git -C "$CLONE" fetch -q --tags origin
git -C "$CLONE" merge -q --no-ff --no-commit v1.1.0 >/dev/null 2>&1
git -C "$CLONE" checkout -q HEAD -- lib/firewall.sh   # na juncao, o dono manteve o arquivo de antes
git -C "$CLONE" commit -q -am "juncao mantendo o firewall de antes"
simular "$TMP/w0.txt"
afirma "o relatorio avisa que o firewall instalado nao sera o oficial" bash -c "sed -n '/NAO e o oficial/,/Itens novos/p' '$TMP/w0.txt' | grep -q 'lib/firewall.sh'"
atualizar "$TMP/w1.txt"
igual "instala" "0" "$RC"; mostrar "$RC" "$TMP/w1.txt"
git -C "$CLONE" reset -q --hard HEAD^1
simular "$TMP/w2.txt"
afirma "o arquivo aparece como mudanca" grep -qE '^  M\s+lib/firewall.sh' "$TMP/w2.txt"
afirma "e nos pontos de atencao" grep -q 'lib/firewall.sh: regras de rede' "$TMP/w2.txt"

# refeita <instalado: antigo|ausente>: versoes antigas gravavam o commit personalizado, e o dono refez a branch.
refeita() {
    montar
    personalizar_novo
    mkdir -p "$(dirname "$INSTALADO")"
    if [ "$1" = antigo ]; then git -C "$CLONE" rev-parse HEAD >"$INSTALADO"; else rm -f "$INSTALADO"; fi
    versao v1.1.0
    Y="$(commit_de v1.1.0)"
    git -C "$CLONE" fetch -q --tags origin
    git -C "$CLONE" rebase -q v1.1.0 >/dev/null 2>&1 || mal "o rebase de preparo falhou"
    simular "$TMP/d1.txt"
    igual "instalado $1: simular sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/d1.txt"
    atualizar "$TMP/d2.txt"
    igual "instalado $1: atualizar sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/d2.txt"
    afirma "instalado $1: o app tem a versao nova e a personalizacao" bash -c "grep -q '^// v1.1.0' '$APP/web/server.js' && grep -q 'minha personalizacao' '$APP/web/public/meu.js'"
    igual "instalado $1: instalado passa a ser o commit da tag" "$Y" "$(cat "$INSTALADO" 2>/dev/null)"
}
echo "d. branch refeita com rebase sobre a versao assinada (issue #273)"
refeita antigo
refeita ausente

# recusa <nome> <texto esperado>: nem a simulacao nem a atualizacao passam, e nada muda.
recusa() {
    local antes rc
    antes="$(hash_app)"
    simular "$TMP/e-sim.txt"
    nega "$1: simular recusa" test "$RC" -eq 0
    afirma "$1: explica o motivo" grep -q -- "$2" "$TMP/e-sim.txt"
    rc=0; dgclaw atualizar --ok-do-dono >"$TMP/e-atu.txt" 2>&1 || rc=$?
    nega "$1: atualizar recusa" test "$rc" -eq 0
    afirma "$1: atualizar recusa pelo mesmo motivo" grep -q -- "$2" "$TMP/e-atu.txt"
    igual "$1: nenhuma pasta de backup" "0" "$(pastas_de_backup)"
    igual "$1: o app instalado nao mudou" "$antes" "$(hash_app)"
}

echo "a simulacao nao executa nada do clone"
montar
git -C "$CLONE" switch -q -c personalizacoes
sed -i "1a touch '$TMP/install-do-clone-rodou'" "$CLONE/install.sh"
git -C "$CLONE" commit -q -am "personalizacao: install.sh"
versao v1.1.0
simular "$TMP/s1.txt"
igual "simular sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/s1.txt"
nega "o install.sh do clone nao rodou" test -e "$TMP/install-do-clone-rodou"
afirma "diz o que seria rodado" grep -q 'rodaria: bash .*install.sh' "$TMP/s1.txt"

echo "personalizacao gravada durante o backup: nao entra sem parecer"
montar
personalizar_novo
versao v1.1.0
antes_app="$(hash_app)"
mkdir -p "$TMP/tar-que-demora"
printf '#!/usr/bin/env bash\nif mkdir "%s/uma-vez" 2>/dev/null; then echo "// depois" >>"%s/web/extra.js"; git -C "%s" commit -q -am depois; fi\nexec "%s" "$@"\n' \
    "$TMP" "$CLONE" "$CLONE" "$(command -v tar)" >"$TMP/tar-que-demora/tar"
chmod +x "$TMP/tar-que-demora/tar"
# shellcheck disable=SC2119 # parecer sem opcoes extras
parecer_segura
RC=0; PATH="$TMP/tar-que-demora:$PATH" dgclaw atualizar --ok-do-dono >"$TMP/t1.txt" 2>&1 || RC=$?
rm -rf "$TMP/uma-vez.2"; sed "s|uma-vez|uma-vez.2|; s|echo \"// depois.*depois;|git -C \"$CLONE\" switch -q -c copia-no-mesmo-hash;|" "$TMP/tar-que-demora/tar" >"$TMP/tar2"
afirma "o preparo gravou o commit no meio" test -d "$TMP/uma-vez"
nega "atualizar para" test "$RC" -eq 0
afirma "diz que mudou depois do parecer" grep -q 'mudaram depois do parecer' "$TMP/t1.txt"
igual "o app instalado nao mudou" "$antes_app" "$(hash_app)"
atualizar "$TMP/t2.txt"
igual "com parecer novo, instala" "0" "$RC"; mostrar "$RC" "$TMP/t2.txt"
versao v1.2.0
cp "$TMP/tar2" "$TMP/tar-que-demora/tar"; chmod +x "$TMP/tar-que-demora/tar"
# shellcheck disable=SC2119 # parecer sem opcoes extras
parecer_segura
RC=0; PATH="$TMP/tar-que-demora:$PATH" dgclaw atualizar --ok-do-dono >"$TMP/t3.txt" 2>&1 || RC=$?
nega "clone em outra branch no mesmo commit: para" test "$RC" -eq 0
afirma "e diz que saiu da branch" grep -q 'saiu da branch' "$TMP/t3.txt"

echo "atualizador extraido da versao nova: a imagem sai do programa instalado, com a personalizacao"
montar
git -C "$CLONE" switch -q -c personalizacoes
echo '// do dono' >"$CLONE/runner/meu.js"; git -C "$CLONE" add -A; git -C "$CLONE" commit -q -m "personalizacao: runner"
cp "$REPO/bin/dgclaw" "$TRAB/bin/dgclaw"; cp -r "$REPO/scripts/." "$TRAB/scripts/"
versao v1.1.0
mkdir -p "$TMP/novo"; git -C "$TRAB" archive v1.1.0 | tar -x -C "$TMP/novo"
CLI_ANTES="$CLI"; CLI="$TMP/novo/bin/dgclaw"; : >"$STUB_LOG"
atualizar "$TMP/n1.txt"
CLI="$CLI_ANTES"
igual "atualizar sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/n1.txt"
afirma "o contexto da imagem e o programa instalado" grep -qE "^podman build .* $APP\$" "$STUB_LOG"
afirma "e ele tem a personalizacao" test -f "$APP/runner/meu.js"
nega "o reinicio do Admin nao depende da pasta extraida" grep -q "^systemd-run.*$TMP/novo" "$STUB_LOG"
ln -sf "$REPO/bin/dgclaw" "$CLONE/bin/dgclaw"; git -C "$CLONE" commit -q -am "dgclaw como link"
simular "$TMP/n3.txt"
nega "bin/dgclaw como link, que o instalador nao publica: para" test "$RC" -eq 0
git -C "$CLONE" reset -q --hard HEAD~1
git -C "$CLONE" rm -q bin/dgclaw; mkdir -p "$CLONE/bin/dgclaw"; echo x >"$CLONE/bin/dgclaw/arquivo"
git -C "$CLONE" add bin; git -C "$CLONE" commit -q -m "dgclaw como pasta"
simular "$TMP/n5.txt"
nega "bin/dgclaw como pasta: para" test "$RC" -eq 0
afirma "bin/dgclaw como pasta: para antes do backup" grep -q 'sem ele a imagem dos agentes' "$TMP/n5.txt"
git -C "$CLONE" reset -q --hard HEAD~1
chmod -x "$CLONE/bin/dgclaw"; git -C "$CLONE" commit -q -am "dgclaw sem execucao"
CLI="$TMP/novo/bin/dgclaw"; : >"$STUB_LOG"
atualizar "$TMP/n2.txt"
CLI="$CLI_ANTES"
nega "sem o dgclaw instalado executavel, para" test "$RC" -eq 0
afirma "antes do backup" grep -q 'sem ele a imagem dos agentes' "$TMP/n2.txt"
nega "e nao monta imagem com outra copia" grep -q '^podman build' "$STUB_LOG"

montar
personalizar_novo
chmod -x "$TRAB/bin/dgclaw"
versao v1.1.0
simular "$TMP/n4.txt"
nega "a versao nova traz o dgclaw sem execucao: a simulacao ja para" test "$RC" -eq 0
afirma "e diz por que" grep -q 'depois de juntar a versao nova, bin/dgclaw' "$TMP/n4.txt"

echo "e. recusas"
montar
personalizar_novo
versao v1.1.0
git -C "$TRAB" switch -q -c correcao; echo 'nova' >"$TRAB/web/lateral.js"; git -C "$TRAB" add -A; git -C "$TRAB" commit -q -m lateral
git -C "$TRAB" push -q origin correcao; git -C "$TRAB" switch -q main
git -C "$CLONE" config remote.origin.fetch '+refs/heads/main:refs/remotes/origin/main'
git -C "$CLONE" fetch -q origin correcao; git -C "$CLONE" merge -q --no-ff --no-edit FETCH_HEAD >/dev/null 2>&1
git -C "$CLONE" update-ref -d refs/remotes/origin/correcao 2>/dev/null || true
recusa "clone so com a main, com commit de outra branch do GitHub" 'Nao instalei nada'

montar
personalizar_novo
versao v1.1.0
main_adiante web/server.js
git -C "$CLONE" fetch -q --tags origin
git -C "$CLONE" rebase -q origin/main >/dev/null 2>&1 || mal "o rebase de preparo falhou"
recusa "refeita sobre a main sem versao" 'Nao instalei nada'

montar
personalizar_novo
versao v1.1.0
main_adiante web/server.js
git -C "$CLONE" fetch -q --tags origin
git -C "$CLONE" rebase -q origin/main >/dev/null 2>&1 || mal "o rebase de preparo falhou"
recusa "refeita sobre a main, com versao nova mais atras" 'ainda nao saiu em versao assinada'

montar
echo '// commit local' >>"$CLONE/web/server.js"; git -C "$CLONE" commit -q -am "local sem assinatura"
recusa "commit local na main" 'nao e uma versao assinada'

montar
personalizar_novo
git -C "$TRAB" switch -q -c lateral
echo '// de outra chave' >>"$TRAB/web/server.js"; git -C "$TRAB" commit -q -am "outra"
assinar "$KA" v9.9.9
git -C "$TRAB" push -q origin refs/tags/v9.9.9
git -C "$CLONE" fetch -q --tags origin
git -C "$CLONE" rebase -q v9.9.9 >/dev/null 2>&1 || mal "o rebase de preparo falhou"
recusa "base em tag de outra chave" 'Nao instalei nada'

montar
personalizar_novo
echo '// sem assinar' >>"$TRAB/web/server.js"; git -C "$TRAB" commit -q -am "sem assinar"
git -C "$TRAB" tag -a -m "sem assinar" v1.1.0
git -C "$TRAB" push -q origin main refs/tags/v1.1.0
recusa "versao nova sem assinatura" 'SEM assinatura valida'

echo "f. personalizacoes conferir"
montar
personalizar_linha
versao v1.1.0
main_adiante web/extra.js
HEAD_ANTES="$(git -C "$CLONE" rev-parse HEAD)"
mkdir -p "$TMP/tmp-conferir"
RC=0; TMPDIR="$TMP/tmp-conferir" dgclaw personalizacoes conferir >"$TMP/f1.txt" 2>&1 || RC=$?
igual "conferir sai com 0" "0" "$RC"; mostrar "$RC" "$TMP/f1.txt"
afirma "diz que nao ha cruzamento" grep -q 'nenhum arquivo personalizado e mexido pela versao nova' "$TMP/f1.txt"
igual "o HEAD nao mudou" "$HEAD_ANTES" "$(git -C "$CLONE" rev-parse HEAD)"
igual "nao sobrou arquivo temporario" "" "$(find "$TMP/tmp-conferir" -mindepth 1)"

fim
