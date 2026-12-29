# shellcheck shell=bash
# Dono e modo do codigo instalado quando o clone e de uma conta comum (carregado com source por rodar.sh).
# Precisa de root de verdade: sem ele nao ha como criar arquivo de outro dono nem conferir o chown.

_sem_root() {
    [ "$(id -u)" -eq 0 ] && return 1
    printf '      pulado: precisa de root\n'
}

_clone_de_outra_conta() {
    novo_cenario
    chmod -R g+w "$FALSO"
    chown -R 12345:12345 "$FALSO"
}

# Nada de dono diferente de root nem gravavel por grupo ou outros. Em link so o dono conta.
_so_root() { # _so_root <find args: caminhos...>
    [ -z "$(find "$@" \( ! -uid 0 -o ! -gid 0 -o \( ! -type l -perm /022 \) -o \( ! -type l -perm /6000 \) \) -print)" ]
}

_confere_instalado() {
    local opt="$RAIZ/opt/dgclaw"
    afirma "o app inteiro e root:root e sem escrita para grupo e outros" _so_root "$opt/app"
    afirma "a pasta /opt/dgclaw e root:root 755" igual "$(stat -c '%u:%g %a' "$opt")" "0:0 755"
    afirma "a pasta do app e root:root 755" igual "$(stat -c '%u:%g %a' "$opt/app")" "0:0 755"
    afirma "as skills do Admin sao root:root" _so_root "$opt/admin/.claude"
    afirma "o bin/dgclaw continua executavel" test -x "$opt/app/bin/dgclaw"
    afirma "os arquivos continuam legiveis por outros" igual "$(find "$opt/app" -type f ! -perm -004 -print)" ""
}

caso_dono_app_instalacao_nova() {
    _sem_root && return 0
    _clone_de_outra_conta
    afirma "a instalacao termina com sucesso" instalacao_basica
    _confere_instalado
}

caso_dono_app_atualizacao_corrige_o_que_ja_estava_errado() {
    _sem_root && return 0
    _clone_de_outra_conta
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" e="$RAIZ/etc/dgclaw"
    mkdir -p "$app/node_modules/antigo" "$app/tests"
    echo x >"$app/node_modules/antigo/i.js"
    echo x >"$app/tests/velho.sh"
    # Mesmo tamanho e mesma data do clone, conteudo diferente: a copia tem de regravar.
    touch -d '2026-01-02 03:04:05' "$FALSO/web/server.js"
    printf 'console.log("WEB")\n' >"$app/web/server.js"
    touch -r "$FALSO/web/server.js" "$app/web/server.js"
    mkdir -p "$app/web/node_modules/velha"
    echo x >"$app/web/node_modules/velha/i.js"
    # Sobras que a copia nao pode manter.
    mkdir -p "$app/runner/dist/node_modules/x" "$app/web/public/qa"
    echo x >"$app/runner/dist/node_modules/x/index.js"
    echo x >"$app/web/public/qa/velha.html"
    chown -R 12345:12345 "$app" "$RAIZ/opt/dgclaw/admin/.claude/skills/"*
    chmod -R g+w,o+w "$app"
    chmod u+s,g+s "$app/bin/dgclaw"
    echo x >"$TMP/de-fora"; chown 12345:12345 "$TMP/de-fora"; chmod 664 "$TMP/de-fora"
    ln "$TMP/de-fora" "$app/tests/hard"
    chown 12345:12345 "$RAIZ/opt/dgclaw"
    echo 'LINHA_ALHEIA_WEB=1' >>"$e/web.env"
    echo 'LINHA_ALHEIA_ENV=1' >>"$e/dgclaw.env"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    _confere_instalado
    afirma "o conteudo instalado e o do clone" cmp "$FALSO/web/server.js" "$app/web/server.js"
    local sobra
    for sobra in node_modules tests web/node_modules/velha runner/dist/node_modules web/public/qa; do
        nega "nada sobra da instalacao anterior: $sobra" test -e "$app/$sobra"
    done
    afirma "o arquivo de fora com hard link mantem dono e modo" igual "$(stat -c '%u:%g %a' "$TMP/de-fora")" "12345:12345 664"
    afirma "a pasta de trabalho da troca nao fica para tras" igual "$(find "$RAIZ/opt/dgclaw" -name '.dgclaw-troca-*')" ""
    afirma "a linha alheia do web.env sobrevive" tem "$e/web.env" 'LINHA_ALHEIA_WEB=1'
    afirma "a linha alheia do dgclaw.env sobrevive" tem "$e/dgclaw.env" 'LINHA_ALHEIA_ENV=1'
}

caso_dono_app_links_nao_saem_da_pasta() {
    _sem_root && return 0
    _clone_de_outra_conta
    local app="$RAIZ/opt/dgclaw/app" fora="$TMP/fora"
    mkdir -p "$fora/pasta"
    echo segredo >"$fora/alvo"
    echo x >"$fora/pasta/dentro"
    chmod 666 "$fora/alvo" "$fora/pasta/dentro"
    chown -R 12345:12345 "$fora"
    ln -s server.js "$FALSO/web/interno.js"
    ln -s "$fora/alvo" "$FALSO/web/externo.js"
    chown -h 12345:12345 "$FALSO/web/interno.js" "$FALSO/web/externo.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "o link interno chega" test -L "$app/web/interno.js"
    afirma "o link interno e de root" igual "$(stat -c '%u:%g' "$app/web/interno.js")" "0:0"
    nega "o link para fora nao chega" test -L "$app/web/externo.js"
    afirma "a saida avisa do link deixado de fora" tem "$SAIDA" "apontam para fora da pasta"
    afirma "a saida diz qual link" tem "$SAIDA" "web/externo.js"
    # Sobras de uma instalacao anterior: link no lugar de um que ficou de fora, e links dentro do node_modules.
    ln -s "$fora/alvo" "$app/web/externo.js"
    mkdir -p "$app/node_modules/antigo"
    ln -s "$fora/alvo" "$app/node_modules/antigo/arquivo"
    ln -s "$fora/pasta" "$app/node_modules/antigo/pasta"
    ln -s "$fora/pasta" "$app/runner/node_modules"
    # Nome que imita o separador da mensagem do rsync, e link no lugar da habilidade (no clone e no Admin).
    ln -s "$fora/alvo" "$FALSO/web/a\" -> \"b"
    ln -s "$fora/alvo" "$app/web/a\" -> \"b"
    rm -r "$FALSO/skills/trocar-dominio" "$RAIZ/opt/dgclaw/admin/.claude/skills/criar-agente"
    ln -s "$fora/pasta" "$FALSO/skills/trocar-dominio"
    ln -s "$fora/pasta" "$RAIZ/opt/dgclaw/admin/.claude/skills/criar-agente"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    nega "o link de runner/node_modules sai" test -L "$app/runner/node_modules"
    nega "o link com separador no nome sai" test -L "$app/web/a\" -> \"b"
    nega "habilidade que e link para fora nao fica no app" test -e "$app/skills/trocar-dominio"
    nega "nem chega ao Admin" test -e "$RAIZ/opt/dgclaw/admin/.claude/skills/trocar-dominio/dentro"
    afirma "a habilidade volta a ser pasta" test -f "$RAIZ/opt/dgclaw/admin/.claude/skills/criar-agente/SKILL.md"
    nega "a habilidade nao e mais link" test -L "$RAIZ/opt/dgclaw/admin/.claude/skills/criar-agente"
    afirma "a pasta de fora continua com o conteudo dela" igual "$(ls -A "$fora/pasta")" "dentro"
    nega "o link antigo para fora sai do app" test -L "$app/web/externo.js"
    afirma "o alvo de fora mantem dono e modo" igual "$(stat -c '%u:%g %a' "$fora/alvo")" "12345:12345 666"
    afirma "o que esta na pasta de fora mantem dono e modo" igual "$(stat -c '%u:%g %a' "$fora/pasta/dentro")" "12345:12345 666"
    _confere_instalado
}

caso_dono_app_link_e_clone_dentro_do_app_param() {
    _sem_root && return 0
    _clone_de_outra_conta
    local opt="$RAIZ/opt/dgclaw"
    mkdir -p "$TMP/disco/app" "$opt"; echo x >"$TMP/disco/app/meu"; chown -R 12345:12345 "$TMP/disco"
    ln -s "$TMP/disco/app" "$opt/app"
    nega "com o app sendo um link, para" instalacao_basica
    afirma "e diz o motivo" tem "$SAIDA" "e um link para $TMP/disco/app"
    nega "antes de instalar pacotes" tem "$STUB_LOG" "apt-get"
    afirma "sem trocar o link" test -L "$opt/app"
    afirma "o alvo do link nao e mexido" igual "$(stat -c '%u:%g' "$TMP/disco/app/meu")" "12345:12345"
    rm "$opt/app"; echo guardado >"$opt/app"
    nega "com um arquivo no lugar da pasta, para" instalacao_basica
    afirma "e o arquivo fica" igual "$(cat "$opt/app")" guardado
    rm "$opt/app"
    afirma "com uma pasta de verdade, instala" instalacao_basica
    _confere_instalado
    # Clone na propria pasta do programa: trocar apagaria o .git, entao para antes de mexer.
    mkdir "$opt/app/.git"; echo x >"$opt/app/.git/ramo"; : >"$STUB_LOG"
    nega "repositorio git na pasta do programa para" instalacao_basica
    mkdir -p "$opt/app/panel/node_modules/meu"; mv "$opt/app/.git" "$opt/app/panel/node_modules/meu/.git"
    nega "tambem mais fundo" instalacao_basica
    afirma "e diz onde" tem "$SAIDA" "/opt/dgclaw/app/panel/node_modules/meu/.git"
    mv "$opt/app/panel/node_modules/meu/.git" "$opt/app/.git"
    afirma "e o .git fica" test -f "$opt/app/.git/ramo"
    rm -r "$opt/app"; cp -a "$FALSO" "$opt/app"
    FALSO="$opt/app"
    nega "clone dentro da pasta do programa para" instalacao_basica
    afirma "e diz o que fazer" tem "$SAIDA" "copie o repositorio inteiro para uma pasta nova"
    nega "e para antes de instalar pacotes" tem "$STUB_LOG" "apt-get"
    afirma "o .git do clone fica" test -e "$opt/app/.git/nao-deve-ir"
    # A orientacao funciona: copia fora, .git tirado do programa, e o comando dgclaw continua existindo.
    cp -a "$opt/app" "$TMP/fora-dali"; rm -r "$opt/app/.git"; FALSO="$TMP/fora-dali"
    afirma "o comando dgclaw continua no lugar" test -x "$opt/app/bin/dgclaw"
    afirma "e a instalacao a partir da copia termina" instalacao_basica
}

caso_dono_app_guarda_o_que_a_pessoa_pos_em_qa_e_instala_com_umask_002() {
    _sem_root && return 0
    novo_cenario
    mkdir -p "$RAIZ/etc" # num servidor ela ja existe, 755
    local antes; antes="$(umask)"
    umask 002
    rm -rf "$FALSO/.git"; git -C "$FALSO" init -q
    git -C "$FALSO" add -A; git -C "$FALSO" -c user.name=t -c user.email=t@example.com commit -qm base
    afirma "instala do zero com umask 002" instalacao_basica
    afirma "a pasta /etc/dgclaw nasce 755" modo_e "$RAIZ/etc/dgclaw" 755
    umask "$antes"
    mkdir -p "$RAIZ/opt/dgclaw/app/qa"; echo meu >"$RAIZ/opt/dgclaw/app/qa/roteiro.txt"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    nega "o roteiro nao fica no programa" test -e "$RAIZ/opt/dgclaw/app/qa"
    local copia; copia="$(find "$RAIZ/opt/dgclaw/admin/personalizacoes-migracao" -name app-antes.tar.gz | head -n 1)"
    afirma "e fica guardado na copia de antes" igual "$(tar -xOzf "$copia" ./qa/roteiro.txt)" meu
    # Tambem quando qa e um arquivo, e nao uma pasta; e o nome dele nunca vai para a lista.
    rm -r "$RAIZ/opt/dgclaw/admin/personalizacoes-migracao"
    mkdir -p "$RAIZ/opt/dgclaw/app/tests/node_modules/meu" "$RAIZ/opt/dgclaw/app/panel/node_modules/lib"
    echo meu3 >"$RAIZ/opt/dgclaw/app/tests/node_modules/meu/index.js"; echo x >"$RAIZ/opt/dgclaw/app/panel/node_modules/lib/i.js"
    echo meu2 >"$RAIZ/opt/dgclaw/app/qa"
    afirma "outra atualizacao termina com sucesso" instalacao_basica
    copia="$(find "$RAIZ/opt/dgclaw/admin/personalizacoes-migracao" -name app-antes.tar.gz | head -n 1)"
    afirma "o arquivo chamado qa fica guardado" igual "$(tar -xOzf "$copia" ./qa)" meu2
    afirma "e o node_modules de tests tambem" igual "$(tar -xOzf "$copia" ./tests/node_modules/meu/index.js)" meu3
    nega "o node_modules do programa continua fora da copia" grep -q panel/node_modules <<<"$(tar -tzf "$copia")"
    afirma "a lista traz a linha fixa" tem "$(dirname "$copia")/LISTA.txt" "arquivos em tests ou qa"
}

caso_dono_app_sem_base_guarda_qa_mesmo_com_o_resto_igual() {
    _sem_root && return 0
    novo_cenario
    local app="$RAIZ/opt/dgclaw/app" mig="$RAIZ/opt/dgclaw/admin/personalizacoes-migracao" n
    rm -rf "$FALSO/.git" # como quem instala por ZIP: sem commit para comparar
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    afirma "a segunda guarda a copia sem base" instalacao_basica
    n="$(find "$mig" -name app-antes.tar.gz | wc -l)"
    afirma "ha uma copia" igual "$n" 1
    mkdir -p "$app/runner/dist/qa"; echo meu >"$app/runner/dist/qa/roteiro.json"
    afirma "a terceira termina com sucesso" instalacao_basica
    afirma "o arquivo da pessoa esta numa copia nova" igual \
        "$(find "$mig" -name app-antes.tar.gz -exec tar -xOzf {} ./runner/dist/qa/roteiro.json \; 2>/dev/null)" meu
    n="$(find "$mig" -name app-antes.tar.gz | wc -l)"
    afirma "a quarta termina com sucesso" instalacao_basica
    afirma "e, sem nada novo, nao acumula copias" igual "$(find "$mig" -name app-antes.tar.gz | wc -l)" "$n"
}

caso_dono_app_nao_abre_leitura_que_o_clone_nao_dava() {
    _sem_root && return 0
    novo_cenario
    local m
    for m in 700 750; do
        chmod "$m" "$FALSO"
        afirma "instala de um clone $m" instalacao_basica
        afirma "a pasta do app fica $m" modo_e "$RAIZ/opt/dgclaw/app" "$m"
    done
}

caso_dono_app_uma_instalacao_por_vez() {
    _sem_root && return 0
    novo_cenario
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    afirma "a trava e so do root" modo_e "$RAIZ/run/dgclaw-travas/programa.lock" 600
    exec 7>>"$RAIZ/run/dgclaw-travas/programa.lock"; flock -n 7
    nega "com outra em andamento, para" instalacao_basica
    afirma "e diz o motivo" tem "$SAIDA" "outra instalacao do DG Claw esta em andamento"
    exec 7>&-
    afirma "solta a trava, instala" instalacao_basica
}

caso_dono_app_habilidade_sem_origem_so_avisa() {
    _sem_root && return 0
    novo_cenario
    local c="$RAIZ/opt/dgclaw/admin/.claude"
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    rm -r "$FALSO/skills/criar-agente"; ln -s nao-existe "$FALSO/skills/criar-agente"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "a habilidade que ja estava la fica" test -f "$c/skills/criar-agente/SKILL.md"
    afirma "e a saida avisa" tem "$SAIDA" "nao atualizei essa habilidade do Admin"
    afirma "a outra continua" test -f "$c/skills/trocar-dominio/SKILL.md"
    # Colecao da pessoa, em outro lugar, e nenhuma origem no clone: nada nela muda.
    rm -r "$c" "$FALSO/skills/trocar-dominio"; mkdir -p "$TMP/colecao/skills/trocar-dominio"
    echo meu >"$TMP/colecao/skills/trocar-dominio/SKILL.md"; chmod 700 "$TMP/colecao/skills"
    chown -R 12345:12345 "$TMP/colecao"; ln -s "$TMP/colecao" "$c"
    afirma "a atualizacao com a colecao termina" instalacao_basica
    afirma "a colecao mantem dono e modo" igual "$(stat -c '%u %a' "$TMP/colecao/skills")" "12345 700"
    afirma "e o conteudo" igual "$(cat "$TMP/colecao/skills/trocar-dominio/SKILL.md")" meu
}

caso_dono_app_copia_que_falha_mantem_a_instalada() {
    _sem_root && return 0
    novo_cenario
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    mkdir "$TMP/ruim"
    printf '#!/bin/sh\ncase "$*" in *--safe-links*) echo falhou; exit 23;; esac\nexec /usr/bin/rsync "$@"\n' >"$TMP/ruim/rsync"; chmod +x "$TMP/ruim/rsync"
    # shellcheck disable=SC2034 # usada por instalar(), em ajuda.sh
    EXTRA_ENV=("PATH=$TMP/ruim:$AQUI/stubs:/usr/bin:/bin")
    nega "a copia que falha para a instalacao" instalacao_basica
    afirma "o programa instalado continua la" test -f "$RAIZ/opt/dgclaw/app/install.sh"
    afirma "sem pasta de trabalho sobrando" igual "$(find "$RAIZ/opt/dgclaw" -name '.dgclaw-troca-*')" ""
}

caso_dono_app_troca_nao_apaga_o_que_e_da_pessoa() {
    _sem_root && return 0
    novo_cenario
    local opt="$RAIZ/opt/dgclaw"
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    mkdir "$opt/app.velha.backup"; echo x >"$opt/app.velha.backup/meu"
    # Sobra de uma rodada interrompida: sai, e so ela.
    mkdir -p "$opt/.dgclaw-troca-app/nova"; echo x >"$opt/app/marca"
    mkdir "$TMP/ruim"
    printf '#!/bin/sh\ncase "$*" in *--safe-links*) exit 23;; esac\nexec /usr/bin/rsync "$@"\n' >"$TMP/ruim/rsync"; chmod +x "$TMP/ruim/rsync"
    # shellcheck disable=SC2034 # usada por instalar(), em ajuda.sh
    EXTRA_ENV=("PATH=$TMP/ruim:$AQUI/stubs:/usr/bin:/bin")
    nega "a copia falha" instalacao_basica
    afirma "o que estava instalado continua" test -f "$opt/app/marca"
    # shellcheck disable=SC2034 # idem
    EXTRA_ENV=()
    afirma "a rodada seguinte termina com sucesso" instalacao_basica
    nega "e troca a anterior inteira" test -e "$opt/app/marca"
    afirma "a copia da pessoa ao lado continua" test -f "$opt/app.velha.backup/meu"
}

caso_dono_app_para_em_montagem() {
    _sem_root && return 0
    novo_cenario
    local opt="$RAIZ/opt/dgclaw"
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    # Montagem so visivel neste processo: um namespace proprio, desfeito no fim dele.
    mkdir -p "$TMP/cache" "$opt/app/runner/node_modules"; echo x >"$TMP/cache/meu"
    if unshare -m true 2>/dev/null; then
        # shellcheck disable=SC2016 # os $ sao do bash -c
        nega "para com pasta montada dentro do app" unshare -m bash -c 'exec >"$1" 2>&1; mount --bind "$2" "$3" && shift 3 && exec env -i "$@"' _ \
            "$SAIDA" "$TMP/cache" "$opt/app/runner/node_modules" "${ENV_BASE[@]}" bash "$FALSO/install.sh" --usuario maria --provedor claude
        mkdir -p "$opt/.dgclaw-troca-app/nova/x"
        # shellcheck disable=SC2016 # idem
        nega "para com pasta montada na area de troca" unshare -m bash -c 'exec >"$1.2" 2>&1; mount --bind "$2" "$3" && shift 3 && exec env -i "$@"' _ \
            "$SAIDA" "$TMP/cache" "$opt/.dgclaw-troca-app/nova/x" "${ENV_BASE[@]}" bash "$FALSO/install.sh" --usuario maria --provedor claude
        afirma "e diz qual e, tambem ali" tem "$SAIDA.2" "montada em $opt/.dgclaw-troca-app/nova/x"
        afirma "e diz qual e a montagem" tem "$SAIDA" "montada em $opt/app/runner/node_modules"
        rm -r "$opt/.dgclaw-troca-app"; echo antes >"$opt/app/marca"
        # shellcheck disable=SC2016 # idem
        nega "para com uma habilidade do Admin montada" unshare -m bash -c 'exec >"$1.3" 2>&1; mount --bind "$2" "$3" && shift 3 && exec env -i "$@"' _ \
            "$SAIDA" "$TMP/cache" "$opt/admin/.claude/skills/criar-agente" "${ENV_BASE[@]}" bash "$FALSO/install.sh" --usuario maria --provedor claude
        afirma "e antes de trocar o programa" test -f "$opt/app/marca"
        afirma "o que estava montado continua" test -f "$TMP/cache/meu"
    fi
}

caso_dono_app_ensaio_nao_muda_dono_nem_modo() {
    _sem_root && return 0
    _clone_de_outra_conta
    afirma "a primeira instalacao termina com sucesso" instalacao_basica
    chown -R 12345:12345 "$RAIZ/opt/dgclaw"
    chmod -R g+w "$RAIZ/opt/dgclaw"
    local antes depois
    antes="$(find "$RAIZ/opt/dgclaw" -printf '%U:%G %m %p\n' | LC_ALL=C sort)"
    afirma "o ensaio termina com sucesso" instalacao_basica --ensaio
    depois="$(find "$RAIZ/opt/dgclaw" -printf '%U:%G %m %p\n' | LC_ALL=C sort)"
    afirma "dono e modo ficam como estavam" igual "$antes" "$depois"
}

caso_dono_app_proteger_nao_muda_o_outro_nome_de_um_hard_link() {
    _sem_root && return 0
    novo_cenario
    mkdir "$TMP/app"; echo x >"$TMP/fora"; ln "$TMP/fora" "$TMP/app/dentro"
    chown -R 12345:12345 "$TMP/fora" "$TMP/app"; chmod 664 "$TMP/fora"; chmod 775 "$TMP/app"
    echo outro >"$TMP/outro"; ln -s "$TMP/outro" "$TMP/app/dentro.dgclaw-copia"
    # shellcheck disable=SC2016 # os $ sao do bash -c
    afirma "protege" bash -c '. "$1/lib/comum.sh"; ENSAIO=0; proteger_codigo "$2"' _ "$REPO" "$TMP/app"
    afirma "o de dentro e do root" _so_root "$TMP/app"
    afirma "com o mesmo conteudo" cmp "$TMP/fora" "$TMP/app/dentro"
    afirma "um link ao lado nao recebe a copia" igual "$(cat "$TMP/outro")" outro
    afirma "o de fora mantem dono e modo" igual "$(stat -c '%u:%g %a' "$TMP/fora")" "12345:12345 664"
}

caso_dono_app_voltar_roda_o_instalador_antigo_de_uma_copia_do_root() {
    _sem_root && return 0
    novo_cenario
    local clone="$TMP/clone" opt="$RAIZ/opt/dgclaw" e="$RAIZ/etc/dgclaw"
    mkdir -p "$clone/lib" "$opt/app" "$e"; : >"$clone/lib/comum.sh" # versao antiga: sem publicar_codigo
    echo certo >"$clone/a.js"; echo 'OUTRA=fica' >"$e/dgclaw.env"
    cat >"$clone/install.sh" <<'ANTIGO'
aqui="$(cd "$(dirname "$0")" && pwd)"
rsync -a --delete "$aqui/" "$DGCLAW_RAIZ/opt/dgclaw/app/"
echo "DGCLAW_REPO=$aqui" >>"$DGCLAW_RAIZ/etc/dgclaw/dgclaw.env"
find "$DGCLAW_RAIZ/opt/dgclaw/app" "$aqui" \( ! -uid 0 -o ! -type l -perm /022 \) >"$DGCLAW_RAIZ/durante"
stat -c %a "$(dirname "$aqui")" >"$DGCLAW_RAIZ/privada"
exit "${SAIR_COM:-0}"
ANTIGO
    chown -R 12345:12345 "$clone"; chmod -R g+w "$clone"
    # shellcheck disable=SC2317 # chamada pelo afirma
    _volta() { # sempre no ambiente isolado: sem ele o systemctl seria o da maquina
        # shellcheck disable=SC2016 # os $ sao do bash -c
        env -i "${ENV_BASE[@]}" "$@" bash -c 'set -euo pipefail; . "$1/lib/comum.sh"; . "$1/lib/backup.sh"; . "$1/lib/atualizar.sh"
            ENSAIO=0; ATU_REPO="$2"; DGCLAW_USUARIO=dono; for f in exigir_head persistir_antes gravar_estado; do eval "assinatura_$f() { :; }"; done; atualizar_rodar_install' _ "$REPO" "$clone" >"$SAIDA" 2>&1
    }
    afirma "a volta termina com sucesso" _volta
    afirma "o programa e o do clone" igual "$(cat "$opt/app/a.js")" certo
    afirma "em nenhum momento houve arquivo de outra conta" igual "$(cat "$RAIZ/durante")" ""
    afirma "a copia fica numa pasta privada" igual "$(cat "$RAIZ/privada")" 700
    afirma "que sai no fim" igual "$(find "$opt" -maxdepth 1 -name '.dgclaw-*')" ""
    afirma "o clone registrado e o da pessoa" igual "$(grep '^DGCLAW_REPO=' "$e/dgclaw.env" | tail -n 1)" "DGCLAW_REPO=$clone"
    afirma "a linha alheia fica" tem "$e/dgclaw.env" "OUTRA=fica"
    afirma "o clone mantem o dono" igual "$(stat -c %u "$clone/a.js")" 12345
    nega "se o instalador falha, a volta falha" _volta SAIR_COM=3
    afirma "e o clone registrado tambem e o da pessoa" igual "$(grep '^DGCLAW_REPO=' "$e/dgclaw.env" | tail -n 1)" "DGCLAW_REPO=$clone"
    afirma "sem sobrar a copia" igual "$(find "$opt" -maxdepth 1 -name '.dgclaw-*')" ""
    mkdir "$opt/.dgclaw-volta.outra"; echo x >"$opt/.dgclaw-volta.outra/a"
    afirma "a volta com outra em andamento termina" _volta
    afirma "e a copia da outra fica" test -f "$opt/.dgclaw-volta.outra/a"
    # Clone num caminho que o instalador nao registra: vale o que ja estava anotado.
    mv "$clone" "$TMP/meu clone"; clone="$TMP/meu clone"; echo 'DGCLAW_REPO=/root/DG-Claw' >"$e/dgclaw.env"
    afirma "a volta de um caminho com espaco termina" _volta
    afirma "e o registro anterior fica" igual "$(cat "$e/dgclaw.env")" "DGCLAW_REPO=/root/DG-Claw"
}

caso_dono_app_repo_novo_so_vale_se_for_o_clone_usado() {
    novo_cenario
    mkdir -p "$TMP/etc/dgclaw"
    # shellcheck disable=SC2317 # chamada pelo afirma
    _muda() { # <valor final do DGCLAW_REPO ou vazio>
        if [ -n "$1" ]; then echo "DGCLAW_REPO=$1"; fi >"$TMP/etc/dgclaw/dgclaw.env"
        # shellcheck disable=SC2016 # os $ sao do bash -c
        DGCLAW_RAIZ="$TMP" bash -c '. "$1/lib/comum.sh"; . "$1/lib/backup.sh"; . "$1/lib/atualizar.sh"; ATU_REPO=/srv/novo; _chave_que_muda DGCLAW_REPO' _ "$REPO"
    }
    afirma "o lugar novo, passado em --repo, pode entrar" _muda /srv/novo
    nega "outro lugar conta como problema" _muda /srv/outro
    nega "e a linha perdida tambem" _muda ""
}

caso_dono_app_abre_a_leitura_so_do_que_e_publico() {
    novo_cenario
    local app="$RAIZ/opt/dgclaw/app" privada
    rm -rf "$FALSO/.git"; git -C "$FALSO" init -q
    mkdir -p "$FALSO/skills/agenda" "$FALSO/aberta" "$FALSO/trocada/sub"; echo x | tee "$FALSO/trocada/sub/oficial" "$FALSO/skills/agenda/SKILL.md" "$FALSO/web/mudado.js" "$FALSO/aberta/oficial" >"$FALSO/web/vira-link"
    git -C "$FALSO" add -A; git -C "$FALSO" -c user.name=t -c user.email=t@example.com commit -qm base
    git -C "$FALSO" update-ref refs/remotes/origin/main HEAD
    echo segredo | tee "$FALSO/web/web.env" "$FALSO/web/cliente.env" "$FALSO/web/solto" >>"$FALSO/web/mudado.js"
    ln -sf solto "$FALSO/web/vira-link"
    # Uma pasta do programa trocada por um link para outra, com os mesmos nomes dentro.
    mkdir -p "$FALSO/minha/sub"; echo x >"$FALSO/minha/sub/oficial"; rm -r "$FALSO/trocada"; ln -s minha "$FALSO/trocada"
    # Uma troca local de objeto (git replace) e um commit da pessoa nao fazem o arquivo dela parecer publico.
    git -C "$FALSO" add web/cliente.env; privada="$(git -C "$FALSO" write-tree)"
    git -C "$FALSO" replace -f 'origin/main^{tree}' "$privada"
    git -C "$FALSO" --no-replace-objects -c user.name=t -c user.email=t@example.com commit -qm pessoal
    # Um programa configurado no clone nao roda.
    printf '#!/bin/sh\ntouch "%s/rodou"\n' "$TMP" >"$TMP/gancho"; chmod +x "$TMP/gancho"; git -C "$FALSO" config core.fsmonitor "$TMP/gancho"
    git -C "$FALSO" config filter.meu.smudge "$TMP/gancho"; git -C "$FALSO" config filter.meu.clean "$TMP/gancho"; echo '* filter=meu' >"$FALSO/.git/info/attributes"
    chmod -R go= "$FALSO"; chmod 644 "$FALSO/web/solto"
    rm -f "$TMP/rodou"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "a pasta de cima abre" modo_e "$app" 755
    afirma "a skill abre" modo_e "$app/skills/agenda/SKILL.md" 644
    afirma "e a pasta dela" modo_e "$app/skills/agenda" 755
    afirma "comando abre e executa" modo_e "$app/bin/dgclaw" 755
    afirma "o nao versionado continua fechado" modo_e "$app/web/web.env" 600
    afirma "o versionado so pela pessoa tambem" modo_e "$app/web/cliente.env" 600
    afirma "o que a pessoa mudou tambem" modo_e "$app/web/mudado.js" 600
    afirma "o que a pasta fechada protegia, e o link nao e seguido" modo_e "$app/web/solto" 600
    afirma "nada muda atras de uma pasta trocada por link" modo_e "$app/minha/sub" 700
    afirma "nem o arquivo de mesmo conteudo" modo_e "$app/minha/sub/oficial" 600
    nega "nada configurado no clone rodou" test -e "$TMP/rodou"
    # Com as permissoes comuns nada muda, nem o que a pessoa fechou.
    chmod -R u=rwX,go=rX "$FALSO"; chmod 600 "$FALSO/web/web.env"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "o que a pessoa mudou segue aberto" modo_e "$app/web/mudado.js" 644
    afirma "e o particular segue fechado" modo_e "$app/web/web.env" 600
}

caso_dono_app_sem_git_avisa_que_nao_comparou() {
    novo_cenario
    local fora; fora="$(dirname "$FALSO")"
    rm -rf "$FALSO/.git"; chmod 700 "$FALSO"; echo x >"$FALSO/solto"; chmod 644 "$FALSO/solto"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "a pasta de cima continua fechada" modo_e "$RAIZ/opt/dgclaw/app" 700
    afirma "e avisa" tem "$SAIDA" "nao consegui comparar"
    # ZIP extraido dentro do repositorio de outra pessoa
    git -C "$fora" init -q; git -C "$fora" add -A "$FALSO"
    git -C "$fora" -c user.name=t -c user.email=t@example.com commit -qm outro; git -C "$fora" update-ref refs/remotes/origin/main HEAD
    afirma "a instalacao de dentro de outro repositorio termina" instalacao_basica
    afirma "e o outro repositorio nao vira a versao publica" tem "$SAIDA" "nao consegui comparar"
}
