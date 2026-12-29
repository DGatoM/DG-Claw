#!/usr/bin/env bash
# lib/backup.sh: o backup conferido do DG Claw. Serve a tres comandos:
#   dgclaw backup [--sem-casas] [--simular]      backup manual, em /var/backups/dgclaw/<data>-manual
#   dgclaw backup listar                         lista os backups que existem
#   dgclaw restaurar <backup> [--simular] [--mesmo-assim]
# e ao `dgclaw atualizar` (lib/atualizar.sh), que faz o mesmo backup antes de mexer em qualquer coisa
# e usa o proprio atualizar_backup daqui.
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes dele e da lib/comum.sh
# (falha, ok, info, aviso, passo, executar, estado_container...), por isso as variaveis e funcoes
# "nao definidas aqui" abaixo sao do bin/dgclaw (e personalizacoes_guardar_app / _reservar_pasta, da
# lib/personalizacoes.sh, que o bin/dgclaw tambem carrega; so sao chamadas em tempo de execucao).
# shellcheck disable=SC2154
#
# COMO ESTENDER (a edicao enterprise e quem mais vai precisar): carregue este arquivo e DEPOIS
# redefina, num arquivo seu, qualquer uma destas funcoes. Todas tem um padrao que nao faz nada:
#   backup_caminhos_extras          imprime, um por linha, caminhos absolutos que tambem entram no
#                                   backup (viram o extras.tar.gz e voltam no `restaurar`)
#   backup_aplicar_retencao <pasta> roda depois de cada backup criado, com a pasta dos backups
#                                   (/var/backups/dgclaw). O padrao NAO APAGA NADA: backup so sai
#                                   quando o dono pede. Quem implementar retencao nunca apaga o mais
#                                   recente nem um backup com motivo antes-de-restaurar ou
#                                   antes-de-voltar
#   depois_de_restaurar <pasta>     roda no fim de um `dgclaw restaurar` que deu certo
#   depois_de_atualizar <resultado> roda no fim de um `dgclaw atualizar`; o resultado e "concluida",
#                                   "incompleta" ou "voltou-sozinho"
#
# O que este arquivo NUNCA faz: apagar backup, `git reset --hard`, `git clean` ou apagar pasta de agente.

DG_BACKUPS="$R/var/backups/dgclaw"

# --- pontos de extensao (padrao: nada) ------------------------------------------------------

backup_caminhos_extras() { return 0; }
backup_aplicar_retencao() { return 0; }
depois_de_restaurar() { return 0; }
depois_de_atualizar() { return 0; }

# --- utilitarios ------------------------------------------------------------------------------

# _env_de <arquivo> <CHAVE>: valor de uma linha CHAVE=valor, sem executar o arquivo.
_env_de() {
    [ -f "$1" ] || return 0
    sed -n "s/^$2=//p;T;q" "$1"
}

# Usa o mesmo leitor KEY=VALOR do Web. Do ambiente de um Web em execução
# somente os dois caminhos da configuração são considerados.
_empresa_dados_configurados() {
    local pid=0
    if [ -z "$R" ]; then pid="$(systemctl show -p MainPID --value dgclaw-web.service 2>/dev/null || true)"; fi
    node "$APP_DIR/web/bin/empresa-pasta-dados.js" "$DG_ETC/web.env" "${pid:-0}"
}

# Mesmo diretório de dados em que o Web lê o catálogo. O caminho absoluto do
# arquivo de ambiente é relativo à raiz de instalação durante os testes.
_empresa_dados() {
    local dir="$1" resolvido
    dir="${dir%\"}"; dir="${dir#\"}"; dir="${dir%\'}"; dir="${dir#\'}"
    dir="${dir:-/var/lib/dgclaw/web}"
    [[ "$dir" == /* && "$dir" != *$'\n'* && "$dir" != */../* && "$dir" != */.. ]] || return 1
    if [ -n "$R" ] && [[ "$dir" != "$R/"* ]]; then dir="$R$dir"; fi
    resolvido="$(realpath -m -- "$dir")" || return 1
    [[ "$resolvido" == "$R/"* && "$resolvido" != "$R/" && "$resolvido" != "$R" ]] || return 1
    python3 -I "$APP_DIR/scripts/empresa-caminho-confiavel.py" "${R:-/}" "$dir" "$resolvido" || return 1
    printf '%s' "$resolvido"
}

_backup_conferir_volumes() {
    local acao=montagens extra
    local -a pastas=()
    if [ "${1:-}" = --retomada ]; then acao=montagens-retomada; pastas+=("$2"); shift 2; fi
    while IFS= read -r extra; do
        if [ -n "$extra" ]; then pastas+=("$extra"); fi
    done < <(backup_caminhos_extras)
    python3 -I "$APP_DIR/scripts/empresa-config-backup.py" "$acao" "${R:-/}" "${pastas[@]}" "$DG_LIB" "$DG_ETC" "$DG_ADMIN" "$DG_APP" "$DG_BACKUPS" \
        "$R/root/.claude/projects/-opt-dgclaw-admin" "$R/root/.codex/sessions" "$@" ||
        falha "um volume declarado nao esta montado conforme o fstab, tem outra origem ou nao foi possivel identifica-lo." "confira os volumes de dados e do Web antes de repetir."
}

# A restauração usa o web.env que foi arquivado, inclusive depois de parar o Web.
_empresa_dados_arquivados() {
    local b="$1" configurado
    configurado="$( { tar -xOzf "$b/config.tar.gz" "$(_rel "$DG_ETC/web.env")" 2>/dev/null || true; } | node "$APP_DIR/web/bin/empresa-pasta-dados.js" - 0)" || return 1
    _empresa_dados "$configurado"
}

# _rel <caminho absoluto>: o caminho sem o prefixo da raiz falsa e sem a barra inicial.
_rel() { local p="${1#"$R"}"; printf '%s' "${p#/}"; }

# _sha <arquivo>: so o hash.
_sha() { sha256sum <"$1" | cut -d' ' -f1; }

# _tamanho_humano <kb>
_tamanho_humano() {
    awk -v k="$1" 'BEGIN { if (k >= 1048576) printf "%.1f GB", k / 1048576; else if (k >= 1024) printf "%.0f MB", k / 1024; else printf "%d KB", k }'
}

# atualizar_pasta_backup [sufixo]: imprime a pasta nova (data e hora, com o sufixo se vier um;
# ganha um numero no fim se ja existir).
atualizar_pasta_backup() {
    if [ "$ENSAIO" != 1 ]; then _backup_conferir_volumes "$DG_BACKUPS" || return 1; fi
    personalizacoes_reservar_pasta "$DG_BACKUPS/$(date +%Y%m%d-%H%M%S)${1:+-$1}"
}

# --- o backup -------------------------------------------------------------------------------------

# _tar_backup <arquivo.tar.gz> <opcoes e caminhos do tar, relativos a raiz...>
# Cria o tar.gz relativo a raiz, aceita "arquivo mudou enquanto eu lia" (codigo 1: normal com
# agente ligado), recusa qualquer outro erro e confere que o resultado abre.
_tar_backup() {
    local alvo="$1"; shift
    local rc=0
    ( umask 077; tar --numeric-owner -C "${R:-/}" -czf "$alvo" "$@" ) || rc=$?
    case "$rc" in
        0) ;;
        1) aviso "alguns arquivos mudaram enquanto eu copiava para $(basename "$alvo") (normal com agentes ligados); a copia segue valida." ;;
        *) falha "o tar nao conseguiu criar $alvo (codigo $rc)." "veja se ha espaco em disco (df -h $DG_BACKUPS) e rode de novo; nada foi mudado." ;;
    esac
    tar -tzf "$alvo" >/dev/null 2>&1 \
        || falha "o backup $alvo foi criado, mas o tar nao consegue abri-lo (esta corrompido)." \
                 "nao sigo sem um backup que abre. Veja o espaco em disco (df -h) e rode de novo; nada foi mudado."
    chmod 600 "$alvo"
}

# atualizar_backup <pasta destino> <motivo> <sem-homes 0|1>
atualizar_backup() {
    local dest="$1" motivo="$2" sem_homes="$3" agentes="" f commit_manifesto ramo=""
    local caminhos=() transc=() extras=()
    local dados_empresa="${4:-}" parte
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] criaria o backup em $dest com: etc/dgclaw, var/lib/dgclaw$([ "$sem_homes" = 1 ] && printf ' (sem as casas dos agentes)'), opt/dgclaw/admin, transcricoes do Admin e o MANIFESTO.txt"
        return 0
    fi
    [ -n "$dados_empresa" ] || dados_empresa="$(_empresa_dados_configurados)" || falha "nao consegui identificar o diretorio ativo do Web." "confira o servico antes de repetir o backup."
    dados_empresa="$(_empresa_dados "$dados_empresa")" || falha "diretorio do cofre invalido no web.env." "confira DGCLAW_WEB_DATA."
    _backup_conferir_volumes "$dados_empresa" "$dest"
    ( umask 077; mkdir -p "$dest" )
    chmod 700 "$DG_BACKUPS" "$dest"

    # config.tar.gz: /etc/dgclaw inteiro (chaves, hash da senha, agentes.json, tokens).
    [ -d "$DG_ETC" ] || falha "nao existe $DG_ETC; o DG Claw nao parece instalado." "instale primeiro: sudo ./install.sh --usuario <nome>"
    _tar_backup "$dest/config.tar.gz" "--exclude=$(_rel "$DG_ETC")/.dgclaw-restaurar-*" "$(_rel "$DG_ETC")"

    # admin.tar.gz: a pasta do Admin (CLAUDE.md, AGENTS.md, uploads, skills).
    if [ -d "$DG_ADMIN" ]; then _tar_backup "$dest/admin.tar.gz" "$(_rel "$DG_ADMIN")"; fi

    # app.tar.gz: o programa instalado inteiro (vale para atualizar, restaurar e --voltar).
    personalizacoes_guardar_app "$dest"

    # transcricoes-admin.tar.gz: a conversa do Admin (Claude ou Codex).
    for f in "$R/root/.claude/projects/-opt-dgclaw-admin" "$R/root/.codex/sessions"; do
        if [ -d "$f" ]; then transc+=("$(_rel "$f")"); fi
    done
    if [ "${#transc[@]}" -gt 0 ]; then _tar_backup "$dest/transcricoes-admin.tar.gz" "${transc[@]}"; fi

    # dados.tar.gz: /var/lib/dgclaw (casas dos agentes, cofres, web). O pesado.
    local pasta_arquivada
    pasta_arquivada="$(_empresa_dados_arquivados "$dest")" || falha "nao consegui identificar o diretorio do Web no backup." "confira o web.env antes de repetir."
    [ "$dados_empresa" = "$pasta_arquivada" ] || falha "a pasta efetiva do Web diverge do web.env arquivado." "alinhe DGCLAW_WEB_DATA no web.env com o servico antes de criar um backup restauravel."
    if [ -d "$DG_LIB" ]; then
        caminhos+=("$(_rel "$DG_LIB")")
    elif [ -d "$DG_ETC/logins.d" ] || [ -e "$dados_empresa/empresa" ] || [ -e "$dados_empresa/donos.json" ] || [ -e "$dados_empresa/empresa.chave" ]; then
        falha "a pasta de dados do DG Claw esta ausente e existem recursos empresariais." "confira a montagem de $DG_LIB e repita o backup antes de continuar."
    fi
    if [[ "$dados_empresa/" != "$DG_LIB/"* ]]; then
        for parte in empresa empresa.chave donos.json; do
            if [ -e "$dados_empresa/$parte" ]; then caminhos+=("$(_rel "$dados_empresa/$parte")"); fi
        done
    fi
    if [ "${#caminhos[@]}" -gt 0 ]; then
        if [ "$sem_homes" = 1 ]; then
            _tar_backup "$dest/dados.tar.gz" "--exclude=$(_rel "$dados_empresa")/.dgclaw-restaurar-*" "--exclude=$(_rel "$DG_LIB")/agentes/*/home" "--exclude=$(_rel "$DG_LIB")/sentinela/ligar-no-boot" "${caminhos[@]}"
        else
            _tar_backup "$dest/dados.tar.gz" "--exclude=$(_rel "$dados_empresa")/.dgclaw-restaurar-*" "--exclude=$(_rel "$DG_LIB")/sentinela/ligar-no-boot" "${caminhos[@]}"
        fi
    fi

    if [ -n "$dados_empresa" ]; then
        if [ -d "$dados_empresa/empresa" ]; then
            python3 -I "$APP_DIR/scripts/empresa-conferir-casas.py" "$dest" "$DG_ETC" "$DG_CASAS" "$(_rel "$dados_empresa")" --arquivo ||
                falha "o catalogo do backup tem uma versao de skill incompleta." "confira a biblioteca e repita a copia antes de continuar."
        fi
        for parte in empresa/catalogo.json empresa.chave donos.json; do
            if [ -e "$dados_empresa/$parte" ]; then
                tar -tzf "$dest/dados.tar.gz" "$(_rel "$dados_empresa/$parte")" >/dev/null ||
                    falha "o backup nao contem todos os arquivos do cofre." "confira a pasta de dados do Web."
            fi
        done
    fi

    # extras.tar.gz: o que uma edicao que estende o DG Claw quiser guardar junto (ver o topo).
    while IFS= read -r f; do
        if [ -e "$f" ]; then extras+=("$(_rel "$f")"); fi
    done < <(backup_caminhos_extras)
    if [ "${#extras[@]}" -gt 0 ]; then _tar_backup "$dest/extras.tar.gz" "${extras[@]}"; fi

    agentes="$(python3 -I "$APP_DIR/scripts/empresa-config-backup.py" agentes "$dest")" ||
        falha "nao foi possivel conferir o registro de agentes arquivado." "confira o config.tar.gz antes de usar este backup."

    # O commit que estava INSTALADO. Sem clone (backup manual) vem do dgclaw.env.
    commit_manifesto="$ATU_COMMIT_ANTIGO"
    if [ -z "$commit_manifesto" ] && [ -n "$ATU_REPO" ]; then commit_manifesto="$(_git rev-parse HEAD 2>/dev/null || true)"; fi
    if [ -z "$commit_manifesto" ]; then commit_manifesto="$(_env_de "$DG_ETC/dgclaw.env" DGCLAW_COMMIT)"; fi
    if [ -n "$ATU_REPO" ]; then ramo="$(_git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"; fi

    {
        printf 'MANIFESTO do backup do DG Claw\n'
        printf 'criado_em=%s\n' "$(date '+%Y-%m-%d %H:%M:%S %z')"
        printf 'motivo=%s\n' "$motivo"
        printf 'repo=%s\n' "$ATU_REPO"
        printf 'commit=%s\n' "$commit_manifesto"
        printf 'ramo=%s\n' "$ramo"
        printf 'versao=%s\n' "${DGCLAW_VERSAO:-desconhecida}"
        printf 'commit_instalado=%s\n' "$(_env_de "$DG_ETC/dgclaw.env" DGCLAW_COMMIT)"
        printf 'imagem=%s\n' "${DGCLAW_IMAGEM:-}"
        if [ -n "$dados_empresa" ]; then printf 'empresa_dados=/%s\n' "$(_rel "$dados_empresa")"; fi
        printf 'agentes=%s\n' "$agentes"
        if [ -f "$dest/app.tar.gz" ]; then printf 'app_tar_gz_sha256=%s\n' "$(_sha "$dest/app.tar.gz")"; fi
        printf 'casas_dos_agentes_no_backup=%s\n' "$([ "$sem_homes" = 1 ] && printf nao || printf sim)"
        printf 'integridade_pacotes=1\n'
        python3 -I "$APP_DIR/scripts/empresa-config-backup.py" pacotes "$dest" ||
            falha "nao consegui conferir os pacotes do backup." "confira se os arquivos podem ser lidos."
        printf '\n[sha256]\n'
        atualizar_hashes_do_manifesto "$dest"
    } >"$dest/.manifesto-em-preparo"
    chmod 600 "$dest/.manifesto-em-preparo"
    python3 -I "$APP_DIR/scripts/empresa-config-backup.py" conferir "$dest" "$dest/.manifesto-em-preparo" ||
        falha "o manifesto nao permite conferir o backup." "confira os arquivos de configuracao e os pacotes antes de tentar novamente."
    mv -- "$dest/.manifesto-em-preparo" "$dest/MANIFESTO.txt"
    ok "backup conferido em $dest ($(du -sh "$dest" | cut -f1))"
    info "ele guarda as chaves e o hash da senha: so o root le (pasta 700). Para voltar: sudo dgclaw restaurar $dest (mesma versao) ou sudo dgclaw atualizar --voltar $dest (volta tambem o codigo)"
    backup_aplicar_retencao "$DG_BACKUPS"
}

# atualizar_hashes_do_manifesto: "<sha256>  <caminho relativo>" de tudo o que a conferencia
# final compara. Arquivos de configuracao, do Admin, cofres e os .md de identidade e memoria.
atualizar_hashes_do_manifesto() {
    python3 -I "$APP_DIR/scripts/empresa-config-backup.py" hashes "$1" ||
        falha "nao foi possivel calcular os hashes dos arquivos do backup." "confira os pacotes antes de usar este backup."
}

# backup_conferir_pasta <pasta>: a pasta e um backup do DG Claw e todo tar dele abre. Sai da CLI
# com a explicacao se nao for. Imprime o caminho absoluto da pasta.
backup_conferir_pasta() {
    local b="$1" t
    if [ ! -d "$b" ] || [ ! -f "$b/MANIFESTO.txt" ] || [ ! -f "$b/config.tar.gz" ]; then
        falha "'$b' nao parece um backup do DG Claw (falta a pasta, o MANIFESTO.txt ou o config.tar.gz)." \
              "veja os backups que existem: sudo dgclaw backup listar"
    fi
    b="$(cd "$b" && pwd -P)"
    for t in "$b"/*.tar.gz; do
        tar -tzf "$t" >/dev/null 2>&1 \
            || falha "o arquivo $t do backup nao abre (esta corrompido ou incompleto). Nada foi mudado." \
                     "use outro backup (sudo dgclaw backup listar) ou, se este e o unico, copie-o para fora do servidor antes de mexer: tar -tzf $t mostra o erro."
    done
    python3 -I "$APP_DIR/scripts/empresa-config-backup.py" conferir "$b" ||
        falha "os arquivos do backup divergem do manifesto." "escolha um backup com todos os hashes dos arquivos arquivados."
    printf '%s' "$b"
}

# backup_agentes_novos <MANIFESTO>: imprime (separados por espaco) os agentes que existem agora e
# nao existiam no backup. Restaurar o agentes.json do backup os tiraria do painel.
backup_agentes_novos() {
    local manifesto="$1" slug novos=""
    while read -r slug; do
        [ -n "$slug" ] || continue
        if ! printf ',%s,' "$(_env_de "$manifesto" agentes)" | grep -qF ",$slug,"; then novos+=" $slug"; fi
    done < <(agentes_ler | jq -r '.agentes[] | select(.tipo == "agente") | .slug')
    printf '%s' "$novos"
}

# --- dgclaw backup ----------------------------------------------------------------------------------

backup_main() {
    local sem_homes=0 a
    if [ "${1:-}" = listar ]; then shift; backup_listar "$@"; return; fi
    while [ $# -gt 0 ]; do
        a="$1"
        case "$a" in
            --sem-casas) sem_homes=1 ;;
            --simular) ENSAIO=1 ;;
            *) falha "a opcao '$a' nao existe em 'backup'." "use: sudo dgclaw backup [--sem-casas] [--simular]  ou  sudo dgclaw backup listar" ;;
        esac
        shift
    done
    exigir_ferramentas jq tar sha256sum python3 node findmnt
    carregar_env_dgclaw
    [ -f "$DG_ETC/dgclaw.env" ] || falha "o DG Claw nao parece instalado aqui: falta $DG_ETC/dgclaw.env." "instale primeiro: sudo ./install.sh --usuario <nome>"
    if [ "$ENSAIO" = 1 ]; then printf 'SIMULACAO: nada sera mudado; so mostro o que seria feito.\n'; fi
    if [ "$sem_homes" = 1 ]; then aviso "--sem-casas: as casas dos agentes (memoria e conversas) NAO entram no backup."; fi

    local dest
    dest="$(atualizar_pasta_backup manual)"
    passo "Fazendo o backup"
    atualizar_backup "$dest" manual "$sem_homes"
    if [ "$ENSAIO" = 1 ]; then printf '\nSimulacao terminada: nada foi mudado.\n'; return 0; fi
    printf '\nBackup pronto.\n'
    printf '  Pasta:      %s\n' "$dest"
    printf '  Tamanho:    %s\n' "$(du -sh "$dest" | cut -f1)"
    printf '  Para voltar: sudo dgclaw restaurar %s\n' "$dest"
    printf '  Ele guarda chaves e senhas: copie para fora do servidor so por canal seguro (scp ou rsync, ver docs/BACKUP.md).\n'
}

# backup_listar: uma linha por backup, do mais antigo ao mais novo.
backup_listar() {
    [ $# -eq 0 ] || falha "'backup listar' nao tem opcoes (recebi: $*)." "use: sudo dgclaw backup listar"
    if [ ! -d "$DG_BACKUPS" ] || [ -z "$(find "$DG_BACKUPS" -mindepth 1 -maxdepth 1 ! -name '.*' -type d -print -quit)" ]; then
        printf 'Ainda nao ha backups em %s. Para fazer um: sudo dgclaw backup\n' "$DG_BACKUPS"
        return 0
    fi
    local d m tam casas
    printf '%-34s %-19s %-18s %-12s %-8s %s\n' PASTA DATA MOTIVO VERSAO TAMANHO CASAS
    while IFS= read -r d; do
        m="$d/MANIFESTO.txt"
        tam="$(du -sh "$d" | cut -f1)"
        if [ ! -f "$m" ]; then
            printf '%-34s %-19s %-18s %-12s %-8s %s\n' "$(basename "$d")" - "incompleto (sem MANIFESTO.txt)" - "$tam" -
            continue
        fi
        casas="$(_env_de "$m" casas_dos_agentes_no_backup)"
        printf '%-34s %-19s %-18s %-12s %-8s %s\n' "$(basename "$d")" "$(_env_de "$m" criado_em | cut -c1-19)" \
            "$(_env_de "$m" motivo)" "$(_env_de "$m" versao)" "$tam" "${casas:--}"
    done < <(find "$DG_BACKUPS" -mindepth 1 -maxdepth 1 ! -name '.*' -type d | sort)
    printf '\nPara voltar a um deles: sudo dgclaw restaurar %s/<pasta>\n' "$DG_BACKUPS"
}

# --- dgclaw restaurar ---------------------------------------------------------------------------------

# _restaurar_extrair <tar> <rotulo> <backup agora>: extrai por cima, sem apagar o que for mais novo.
_restaurar_extrair() {
    local -a filtro=()
    if [ -n "${lista_restauracao:-}" ]; then
        filtro=(--anchored --no-wildcards --exclude-from "$lista_restauracao" --wildcards --no-anchored)
    fi
    tar -xzf "$1" -C "${R:-/}" --numeric-owner "${filtro[@]}" --anchored --no-wildcards-match-slash --exclude="$(_rel "$DG_CASAS")/*/config/youtube-conta-dedicada" \
        || falha "nao consegui restaurar $1 ($2)." "os agentes ja foram parados; o estado de antes de restaurar esta em $3. Veja a mensagem do tar acima e rode de novo,"
}

# _restaurar_conferir <backup>: depois de extrair, confere por sha256 o que o manifesto guardou
# de configuracao, Admin e cofres. Define RES_PROBLEMAS.
RES_PROBLEMAS=0
_restaurar_conferir() {
    local b="$1" hash rel arq
    RES_PROBLEMAS=0
    while read -r hash rel; do
        [ -n "$rel" ] || continue
        case "$rel" in
            etc/dgclaw/*|opt/dgclaw/admin/*|var/lib/dgclaw/agentes/*/cofre/cofre.env) ;;
            *) continue ;;
        esac
        arq="$R/$rel"
        if [ ! -f "$arq" ]; then
            RES_PROBLEMAS=$((RES_PROBLEMAS + 1)); printf '   FALHOU  %s deveria ter voltado e nao esta aqui\n' "$rel" >&2
        elif [ "$(_sha "$arq")" != "$hash" ]; then
            RES_PROBLEMAS=$((RES_PROBLEMAS + 1)); printf '   FALHOU  %s voltou diferente do que estava no backup\n' "$rel" >&2
        fi
    done < <(sed -n '/^\[sha256\]$/,$p' "$b/MANIFESTO.txt" | tail -n +2)
    if [ "$RES_PROBLEMAS" -eq 0 ]; then ok "configuracao, Admin e cofres estao identicos aos do backup"; fi
}

# _restaurar_desligar_youtube: o perfil da Tela que volta de um backup pode nao ser o da conta dedicada que o dono
# declarou, entao a declaracao (dgclaw agente youtube <nome> conta-dedicada sim) cai em todos os agentes e o dono liga de novo.
_restaurar_desligar_youtube() {
    local marcador_yt
    for marcador_yt in "$DG_CASAS"/*/config/youtube-conta-dedicada; do
        [ -e "$marcador_yt" ] || [ -L "$marcador_yt" ] || continue
        rm -f -- "$marcador_yt" || falha "nao consegui desligar a conta dedicada do YouTube em $marcador_yt." "apague esse arquivo e rode de novo."
        aviso "conta dedicada do YouTube desligada no agente $(basename "$(dirname "$(dirname "$marcador_yt")")") por causa da restauracao. Confira a conta na Tela e ligue de novo com: dgclaw agente youtube <nome> conta-dedicada sim"
    done
}

# _restaurar_extrair_tudo <backup> <backup agora>: extrai os arquivos do backup por cima, com a conta dedicada do
# YouTube desligada antes e depois.
_restaurar_extrair_tudo() {
    local b="$1" antes="$2" lista_restauracao="${3:-}"
    _restaurar_desligar_youtube || return 1
    (
        _restaurar_extrair "$b/config.tar.gz" "a configuracao em /etc/dgclaw" "$antes" || return 1
        if [ -f "$b/admin.tar.gz" ]; then _restaurar_extrair "$b/admin.tar.gz" "a pasta do Admin" "$antes" || return 1; fi
        if [ -f "$b/dados.tar.gz" ]; then _restaurar_extrair "$b/dados.tar.gz" "os dados em /var/lib/dgclaw" "$antes" || return 1; fi
        if [ -f "$b/extras.tar.gz" ]; then _restaurar_extrair "$b/extras.tar.gz" "os arquivos extras" "$antes" || return 1; fi
    ) || { local rc=$?; boot_autorizacao_apagar_pasta || true; _restaurar_desligar_youtube; return "$rc"; }
    # O dados.tar.gz pode trazer $DG_LIB inteiro, com autorizacoes de ligar no boot de outra epoca (as de agora foram revogadas
    # antes de parar os agentes). Elas nao valem mais: os agentes religados no fim da restauracao gravam as suas.
    boot_autorizacao_apagar_pasta || { _restaurar_desligar_youtube; return 1; }
    _restaurar_desligar_youtube
}

# O preparo ocorre depois de parar os escritores e antes da primeira extração.
_restaurar_registro() {
    local b="$1" antes="$2" dados="${3:-}" extra acao=iniciar
    local -a bases=()
    if [ -n "$dados" ]; then
        acao=iniciar-empresa
        bases+=("$(_rel "$dados")")
    fi
    while IFS= read -r extra; do
        [ -z "$extra" ] || bases+=("$(_rel "$extra")")
    done < <(backup_caminhos_extras)
    if [ "$(dirname "$b")" = "$DG_BACKUPS" ]; then
        python3 -I "$APP_DIR/scripts/restauracao-pendente.py" recuperar "${R:-/}" "$b" "$b" >"$antes/agentes-recuperados" ||
            falha "nao consegui recolher os arquivos da tentativa interrompida." "preserve $b e confira a quarentena antes de repetir."
    fi
    printf '%s\n' "$ligados" | python3 -I "$APP_DIR/scripts/restauracao-pendente.py" "$acao" "${R:-/}" "$antes" "$b" "${bases[@]}" ||
        falha "nao consegui preparar o registro da restauracao." "confira os pacotes e os caminhos configurados."
    info "se esta restauracao for interrompida, o comando de recuperacao e: sudo dgclaw restaurar $antes"
}

_restaurar_guardar_servicos() {
    if systemctl is-active --quiet dgclaw-web.service; then web_ligado=1; fi
    printf '%s\n' "$ligados" | "${registro[@]}" pausar "${R:-/}" "$antes" "$b" "$web_ligado" || return 1
    info "se esta restauracao for interrompida, o comando de recuperacao e: sudo dgclaw restaurar $antes"
}

_restaurar_conferir_casas() {
    local b="$1" destino="$2" modo_casas=--sem-casas
    if [ "$(_env_de "$b/MANIFESTO.txt" casas_dos_agentes_no_backup)" = sim ]; then modo_casas=--com-casas; fi
    python3 -I "$APP_DIR/scripts/empresa-conferir-casas.py" "$b" "$DG_ETC" "$DG_CASAS" "$(_rel "$destino")" "$modo_casas" ||
        falha "o backup concede recursos a uma casa diferente da que seria usada." "confira os agentes antes de liberar as concessoes."
}

_restaurar_destinos_anteriores() {
    local acao="$1" backup="$2" diario="$3" dados
    dados="$(_env_de "$backup/MANIFESTO.txt" empresa_dados)"
    dados="$(_empresa_dados "$dados")" || return 1
    python3 -I "$APP_DIR/scripts/empresa-conferir-casas.py" "$acao" "$backup" "$DG_CASAS" "$(_rel "$dados")" "$diario/destinos-empresa.json"
}

# Mantém o Web parado até que configuração, autoridade e projeções formem um conjunto.
_restaurar_empresa() (
    set -e
    local b="$1" antes="$2" atual="$3" destino="$4" ligado=0 extraindo=0 dir i
    local -a dirs=("$atual") alvos=() movidos=() parados=() reservas=() pastas_reserva=()
    if [ "$destino" != "$atual" ]; then
        [[ "$destino/" != "$atual/"* && "$atual/" != "$destino/"* ]] ||
            falha "as pastas de dados do Web se sobrepoem." "use caminhos independentes e confira a configuracao antes de restaurar."
        dirs+=("$destino")
    fi
    encerrar_reservas() {
        for i in "${!pastas_reserva[@]}"; do
            # Em outra montagem a reserva deve ficar íntegra no próprio volume.
            python3 -I -c 'import os, sys; os.rename(*sys.argv[1:])' "${pastas_reserva[i]}" "$antes/reserva-encerrada-$i" 2>/dev/null ||
                aviso "os dados estao restaurados. A reserva ficou no caminho listado em $antes/originais-locais."
        done
    }
    # A função é chamada pela trap EXIT abaixo.
    # shellcheck disable=SC2317
    recuperar_empresa() {
        local codigo="$?" erro=0 i
        trap - EXIT
        [ "$codigo" -ne 0 ] || return 0
        if [ "$extraindo" = 1 ]; then
            if ! _restaurar_destinos_anteriores conferir-destinos "$antes" "$antes"; then
                aviso "o destino de uma concessao mudou. Os servicos permanecem parados; confira as casas e containers em $antes antes de retomar."
                exit 1
            fi
            python3 -I "$APP_DIR/scripts/restauracao-pendente.py" recuperar "${R:-/}" "$antes" "$antes" >/dev/null || erro=1
            # Mesmo que o tar falhe, todos os originais protegidos precisam ser repostos.
            ( _restaurar_extrair_tudo "$antes" "$antes" ) || erro=1
        fi
        for ((i=0; i<${#alvos[@]}; i++)); do
            if [ "$extraindo" = 1 ] && { [ -e "${alvos[i]}" ] || [ -L "${alvos[i]}" ]; }; then
                mv -T -- "${alvos[i]}" "${reservas[i]}/parcial-$i" || { erro=1; continue; }
            fi
            if [ "${movidos[i]:-0}" = 1 ]; then
                mv -T -- "${reservas[i]}/original-$i" "${alvos[i]}" || erro=1
            fi
        done
        if [ "$extraindo" = 1 ] && [ "$erro" = 0 ]; then
            if _restaurar_destinos_anteriores conferir-destinos "$antes" "$antes"; then
                node "$APP_DIR/web/bin/empresa-restaurar.js" "$DG_AGENTES_JSON" "$atual" "$DG_CASAS" || erro=1
            else
                erro=1
            fi
            _restaurar_conferir "$antes"
            if [ "$RES_PROBLEMAS" != 0 ]; then erro=1; fi
        fi
        if [ "$erro" != 0 ]; then
            aviso "recuperacao incompleta; servicos permanecem parados. Confira o backup em $antes e os originais listados em $antes/originais-locais."
            exit 1
        fi
        encerrar_reservas
        if [ "$ligado" = 1 ]; then executar systemctl start dgclaw-web.service || exit 1; fi
        for slug in "${parados[@]}"; do agente_acao iniciar "$slug" || exit 1; done
        python3 -I "$APP_DIR/scripts/restauracao-pendente.py" concluir "${R:-/}" "$antes" "$antes" || exit 1
        aviso "a restauracao falhou; o estado empresarial anterior foi recuperado. Confira o backup em $antes."
        exit "$codigo"
    }
    _restaurar_guardar_servicos || exit 1
    trap recuperar_empresa EXIT
    if systemctl is-active --quiet dgclaw-web.service; then
        executar systemctl stop dgclaw-web.service || exit 1
        ligado=1
    fi
    boot_autorizacao_revogar_todas || true # cada falha ja foi avisada e deixou a marca de bloqueio de reserva; a restauracao nao espera por isso
    for slug in $ligados; do agente_acao parar "$slug" || exit 1; parados+=("$slug"); done
    atualizar_backup "$antes" antes-de-restaurar 0 "$atual"
    _restaurar_destinos_anteriores registrar-destinos "$antes" "$antes" || falha "nao consegui registrar os destinos das concessoes." "confira as casas e os containers antes de restaurar."
    _restaurar_conferir_casas "$b" "$destino"
    _restaurar_registro "$b" "$antes" "$destino"
    reservar_grupo() {
        local dir="$1" parte reserva
        shift
        if [ ! -d "$dir" ]; then (umask 077; mkdir -p -- "$dir"); fi
        reserva="$(mktemp -d -- "$dir/.dgclaw-restaurar-XXXXXXXX")"
        pastas_reserva+=("$reserva")
        printf '%s\n' "$reserva" >>"$antes/originais-locais"
        for parte in "$@"; do
            [ ! -L "$dir/$parte" ] || exit 1
            alvos+=("$dir/$parte")
            reservas+=("$reserva")
        done
    }
    for dir in "${dirs[@]}"; do reservar_grupo "$dir" empresa empresa.chave donos.json; done
    reservar_grupo "$DG_ETC" logins.d
    local -a plano=()
    for i in "${!alvos[@]}"; do plano+=("${alvos[i]}" "${reservas[i]}"); done
    python3 -I "$APP_DIR/scripts/restauracao-pendente.py" grupos "${R:-/}" "$antes" "$antes" "${plano[@]}" || exit 1
    for ((i=0; i<${#alvos[@]}; i++)); do
        if [ -e "${alvos[i]}" ]; then
            mv -T -- "${alvos[i]}" "${reservas[i]}/original-$i" || exit 1
            movidos[i]=1
        fi
    done
    extraindo=1
    python3 -I "$APP_DIR/scripts/restauracao-pendente.py" publicar "${R:-/}" "$antes" "$b" || return 1
    _restaurar_extrair_tudo "$b" "$antes" "$antes/adicoes-lista" || return 1
    python3 -I "$APP_DIR/scripts/restauracao-pendente.py" hardlinks "${R:-/}" "$antes" "$b" || return 1
    # Os hardlinks do pacote tambem podem trazer autorizacoes de ligar no boot de outra epoca: limpa de novo, depois da ULTIMA publicacao.
    boot_autorizacao_apagar_pasta || return 1
    local configurado
    configurado="$(_empresa_dados_configurados)"
    [ "$(_empresa_dados "$configurado")" = "$destino" ] || falha "a pasta efetiva do Web mudou durante a restauracao." "confira o ambiente do servico."
    node "$APP_DIR/web/bin/empresa-restaurar.js" "$DG_AGENTES_JSON" "$destino" "$DG_CASAS" ||
        falha "os recursos da empresa nao puderam ser reconstruidos." "confira o catalogo e as casas antes de religar."
    _restaurar_conferir "$b"
    [ "$RES_PROBLEMAS" -eq 0 ] || falha "a integridade do estado restaurado diverge do manifesto." "a restauracao vai recuperar o estado anterior."
    if [ "$ligado" = 1 ]; then executar systemctl start dgclaw-web.service; fi
    trap - EXIT
    encerrar_reservas
)

# _agentes_com_opcao_dos_cards: os agentes que tem a chave cardsCodexSemSandbox no runner.json (o dono ja ligou a opcao um dia).
_agentes_com_opcao_dos_cards() {
    local arq
    for arq in "$DG_CASAS"/*/runner/runner.json; do
        if [ -f "$arq" ] && [ ! -L "$arq" ] && jq -e '.config | has("cardsCodexSemSandbox")' "$arq" >/dev/null 2>&1; then
            basename -- "${arq%/runner/runner.json}"
        fi
    done
}

# _restaurar_opcao_dos_cards <agentes de antes>: um backup de antes da primeira liberacao traz o runner.json sem a chave, e as
# conversas criadas depois dele continuam no disco. Sem a chave o runner aceitaria o acesso total que um card guardou. Regrava a
# opcao como desligada, depois de o backup ser conferido e antes de religar qualquer agente.
_restaurar_opcao_dos_cards() {
    local slug com_opcao
    com_opcao=" $(_agentes_com_opcao_dos_cards | tr '\n' ' ') "
    for slug in $1; do
        if [[ "$com_opcao" == *" $slug "* ]] || [ ! -f "$DG_CASAS/$slug/runner/runner.json" ]; then continue; fi
        python3 -I "$APP_DIR/scripts/_lib/sessao_leve.py" --casa "$DG_CASAS/$slug" --slug "$slug" --cards-codex revogar >/dev/null || return 1
        info "a liberacao dos cards do Codex do agente $slug ficou desligada: o backup e de antes de voce usar essa opcao."
    done
}

restaurar_main() (
    local pasta="" mesmo_assim=0 a b versao_backup versao_atual novos antes slug ligados="" resumo_arq log_arq
    while [ $# -gt 0 ]; do
        a="$1"
        case "$a" in
            --simular) ENSAIO=1 ;;
            --mesmo-assim) mesmo_assim=1 ;;
            -*) falha "a opcao '$a' nao existe em 'restaurar'." "use: sudo dgclaw restaurar <pasta-do-backup> [--simular] [--mesmo-assim]" ;;
            *) [ -z "$pasta" ] || falha "recebi duas pastas ('$pasta' e '$a') e so restauro uma por vez." "use: sudo dgclaw restaurar <pasta-do-backup>"; pasta="$a" ;;
        esac
        shift
    done
    [ -n "$pasta" ] || falha "faltou dizer qual backup restaurar." "veja os que existem com 'sudo dgclaw backup listar' e rode: sudo dgclaw restaurar /var/backups/dgclaw/<pasta>"
    exigir_ferramentas jq tar sha256sum python3 node findmnt podman flock
    if [ "$ENSAIO" = 1 ]; then printf 'SIMULACAO: nada sera mudado; so mostro o que seria feito.\n'; fi

    local trava_restaurar pendente="" pasta_pendente="" web_ligado=0
    local -a registro=(python3 -I "$APP_DIR/scripts/restauracao-pendente.py")
    _backup_conferir_volumes "$pasta"
    if [ "$ENSAIO" != 1 ]; then
        (umask 077; mkdir -p -- "$DG_BACKUPS")
        exec {trava_restaurar}>"$DG_BACKUPS/.restaurar.lock"
        flock -n "$trava_restaurar" || falha "ja existe uma restauracao em andamento." "acompanhe a primeira tentativa."
    fi
    if [ -d "$DG_BACKUPS" ]; then DG_BACKUPS="$(cd "$DG_BACKUPS" && pwd -P)"; fi
    b="$(cd -- "$pasta" 2>/dev/null && pwd -P)" || falha "a pasta do backup nao existe." "confira o caminho com dgclaw backup listar."
    if [ "$(dirname "$b")" = "$DG_BACKUPS" ]; then
        pasta_pendente="$b"
        pendente="$("${registro[@]}" estado "${R:-/}" "$b" "$b")" || return 1
    fi
    if [ "$pendente" = preparando ]; then
        info "A tentativa parou antes da primeira extracao. Retomando os servicos do registro local."
        [ "$ENSAIO" != 1 ] || return 0
        ligados="$("${registro[@]}" ligados "${R:-/}" "$b" "$b")" || return 1
        web_ligado="$("${registro[@]}" web "${R:-/}" "$b" "$b")" || return 1
        local pasta_preparo
        pasta_preparo="$(_empresa_dados_configurados)" || return 1
        pasta_preparo="$(_empresa_dados "$pasta_preparo")" || return 1
        _backup_conferir_volumes "$pasta_preparo"
        carregar_env_dgclaw
        if [ "$web_ligado" = 1 ]; then executar systemctl start dgclaw-web.service || return 1; fi
        for slug in $ligados; do agente_acao iniciar "$slug" || return 1; done
        "${registro[@]}" concluir "${R:-/}" "$b" "$b"
        return
    fi
    passo "Conferindo o backup $pasta"
    if [ "$ENSAIO" != 1 ]; then
        local fixa
        fixa="$("${registro[@]}" fixar "${R:-/}" "$DG_BACKUPS" "$b")" ||
            falha "nao foi possivel fixar a origem da restauracao." "confira os pacotes e o espaco na pasta de backups."
        if [ "$fixa" != "$b" ]; then
            # Nome criado por mkdtemp na raiz privada. Limpa só a cópia desta execução.
            [[ "$(dirname -- "$fixa")" = "$DG_BACKUPS" && "$(basename -- "$fixa")" = .dgclaw-importacao-* ]] || return 1
            trap '"${registro[@]}" encerrar-importacao "${R:-/}" "$DG_BACKUPS" "$fixa"' EXIT
            b="$fixa"
        fi
    fi
    b="$(backup_conferir_pasta "$b")"
    ok "o backup tem MANIFESTO.txt e todos os arquivos abrem"

    if [ "$pendente" = iniciar ] || [ "$pendente" = iniciar-empresa ]; then
        info "Recuperando a restauracao interrompida a partir do registro local."
        local caminho_anterior
        caminho_anterior="$(_empresa_dados "$(_env_de "$b/MANIFESTO.txt" empresa_dados)")" || return 1
        _backup_conferir_volumes --retomada "$pasta_pendente" "$caminho_anterior"
        [ "$ENSAIO" != 1 ] || return 0
        ligados="$("${registro[@]}" ligados "${R:-/}" "$pasta_pendente" "$b")" || return 1
        web_ligado="$("${registro[@]}" web "${R:-/}" "$pasta_pendente" "$b")" || return 1
        if systemctl is-active --quiet dgclaw-web.service; then executar systemctl stop dgclaw-web.service || return 1; fi
        local candidatos slug_ativo casa_recuperada
        candidatos="$( { printf '%s\n' "$ligados" | tr ' ' '\n'; _env_de "$b/MANIFESTO.txt" agentes | tr ',' '\n'
            for casa_recuperada in "$DG_CASAS"/*; do
                if [ -d "$casa_recuperada" ] && [ ! -L "$casa_recuperada" ]; then basename -- "$casa_recuperada"; fi
            done
            if [ -f "$DG_AGENTES_JSON" ]; then jq -r '.agentes[] | select(.tipo == "agente") | .slug' "$DG_AGENTES_JSON" 2>/dev/null || true; fi
        } | sort -u)"
        boot_autorizacao_revogar_todas || true # cada falha ja foi avisada e deixou a marca de bloqueio de reserva; a recuperacao nao espera por isso
        while IFS= read -r slug_ativo; do
            if [[ ! "$slug_ativo" =~ ^[a-z0-9][a-z0-9-]*$ || "$slug_ativo" = admin ]]; then continue; fi
            if [ "$(estado_container "$slug_ativo")" = running ]; then agente_acao parar "$slug_ativo" || return 1; fi
        done <<<"$candidatos"
        if [ "$pendente" = iniciar-empresa ]; then
            _restaurar_destinos_anteriores conferir-destinos "$b" "$pasta_pendente" ||
                falha "a identidade de uma casa ou container diverge da copia anterior." "os servicos continuam parados. Preserve o backup e confira os destinos originais antes de repetir."
        fi
        "${registro[@]}" recuperar "${R:-/}" "$pasta_pendente" "$b" >/dev/null || return 1
        if [ "$pendente" = iniciar-empresa ]; then
            "${registro[@]}" repor-grupos "${R:-/}" "$pasta_pendente" "$b" || return 1
        fi
        _restaurar_extrair_tudo "$b" "$b" || return 1
        if [ "$pendente" = iniciar-empresa ]; then
            local dados_recuperados esperado
            dados_recuperados="$(_empresa_dados_configurados)" || return 1
            dados_recuperados="$(_empresa_dados "$dados_recuperados")" || return 1
            esperado="$(_env_de "$b/MANIFESTO.txt" empresa_dados)"
            if [ -z "$esperado" ] || [ "$dados_recuperados" != "$(_empresa_dados "$esperado")" ]; then
                falha "o diretorio do Web diverge do registro da recuperacao." "confira DGCLAW_WEB_DATA antes de religar os servicos."
            fi
            _restaurar_destinos_anteriores conferir-destinos "$b" "$pasta_pendente" ||
                falha "o destino de uma concessao mudou durante a extracao." "os servicos continuam parados. Confira a casa, o cofre e o container antes de repetir."
            node "$APP_DIR/web/bin/empresa-restaurar.js" "$DG_AGENTES_JSON" "$dados_recuperados" "$DG_CASAS" || return 1
        fi
        _restaurar_conferir "$b"
        [ "$RES_PROBLEMAS" = 0 ] || falha "a recuperacao ainda diverge do manifesto." "preserve o backup e repita: sudo dgclaw restaurar $b"
        carregar_env_dgclaw
        if [ "$web_ligado" = 1 ]; then executar systemctl start dgclaw-web.service || return 1; fi
        for slug in $ligados; do agente_acao iniciar "$slug" || return 1; done
        "${registro[@]}" concluir "${R:-/}" "$pasta_pendente" "$b" || return 1
        log_arq="${DGCLAW_ATUALIZAR_LOG:-$DG_LOG/dgclaw-recuperar-$(date +%Y%m%d-%H%M%S).log}"
        resumo_arq="${log_arq%.log}.resumo.txt"
        (umask 027; mkdir -p "$DG_LOG"; printf 'Recuperado o estado anterior em %s.\n' "$b" >"$resumo_arq")
        atualizar_agendar_reinicio_do_admin "$resumo_arq" "$log_arq"
        depois_de_restaurar "$b"
        ok "estado anterior recuperado e agentes religados"
        return 0
    fi
    "${registro[@]}" formato "${R:-/}" "$b" "$b" || falha "o formato do pacote impede a restauracao." "confira tipos especiais, caminhos duplicados, espaco final e quebras de linha nos nomes. Os servicos ainda estao como estavam."
    carregar_env_dgclaw
    [ -f "$DG_ETC/dgclaw.env" ] || falha "o DG Claw nao parece instalado aqui: falta $DG_ETC/dgclaw.env." "instale primeiro: sudo ./install.sh --usuario <nome>"
    versao_backup="$(_env_de "$b/MANIFESTO.txt" versao)"
    versao_atual="${DGCLAW_VERSAO:-desconhecida}"
    if [ "$versao_backup" != "$versao_atual" ] && [ "$mesmo_assim" != 1 ]; then
        falha "o backup e da versao '${versao_backup:-desconhecida}' e o DG Claw instalado e '$versao_atual'. Restaurar so os dados e a configuracao de uma versao no codigo de outra pode deixar o sistema inconsistente. Nada foi mudado." \
              "para voltar codigo e dados juntos: sudo dgclaw atualizar --voltar $pasta. Se tem certeza de que quer so os dados e a configuracao: sudo dgclaw restaurar $pasta --mesmo-assim"
    fi
    if [ "$versao_backup" != "$versao_atual" ]; then aviso "versao do backup ($versao_backup) diferente da instalada ($versao_atual); sigo por causa do --mesmo-assim."; fi

    novos="$(backup_agentes_novos "$b/MANIFESTO.txt")"
    if [ -n "$novos" ] && [ "$mesmo_assim" != 1 ]; then
        falha "estes agentes foram criados DEPOIS desse backup:$novos. Restaurar o agentes.json do backup os tiraria do painel (as pastas deles ficam, mas eles somem da lista). Nada foi mudado." \
              "se quer restaurar mesmo assim: sudo dgclaw restaurar $pasta --mesmo-assim. Se nao, escolha um backup mais recente: sudo dgclaw backup listar"
    fi

    while IFS= read -r slug; do
        [ -n "$slug" ] || continue
        if [ "$(estado_container "$slug")" = running ]; then ligados+=" $slug"; fi
    done < <(agentes_ler | jq -r '.agentes[] | select(.tipo == "agente") | .slug')

    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] faria antes um backup do estado de agora (motivo antes-de-restaurar), com as casas dos agentes"
        info "[ensaio] pararia os agentes que estao ligados:${ligados:- nenhum}"
        info "[ensaio] restauraria etc/dgclaw, opt/dgclaw/admin e var/lib/dgclaw$([ "$(_env_de "$b/MANIFESTO.txt" casas_dos_agentes_no_backup)" = sim ] || printf ' (sem as casas, que o backup nao tem)') por cima do que esta aqui, sem apagar arquivos novos"
        info "[ensaio] religaria os agentes e agendaria o reinicio do Admin para o fim"
        printf '\nSimulacao terminada: nada foi mudado.\n'
        return 0
    fi

    passo "Guardando o estado de agora (para poder desfazer a restauracao)"
    antes="$(atualizar_pasta_backup antes-de-restaurar)"
    local com_opcao_dos_cards
    com_opcao_dos_cards="$(_agentes_com_opcao_dos_cards)"
    local recuperando="" retorno

    local empresa=0 dados_atuais dados_destino dir
    dados_atuais="$(_empresa_dados_configurados)" || falha "nao consegui identificar a pasta de dados do Web." "confira o servico antes de restaurar."
    dados_atuais="$(_empresa_dados "$dados_atuais")" || falha "pasta ativa do Web invalida." "confira os caminhos e links antes de restaurar."
    local configurado manifesto parte
    configurado="$(_empresa_dados_arquivados "$b")" || falha "pasta arquivada invalida." "confira o backup."
    manifesto="$(_env_de "$b/MANIFESTO.txt" empresa_dados)"
    dados_destino="$configurado"
    if [ -n "$manifesto" ]; then
        dados_destino="$(_empresa_dados "$manifesto")" || falha "pasta invalida no manifesto." "confira o backup."
        [ "$dados_destino" = "$configurado" ] || falha "manifesto e configuracao divergem sobre a pasta do Web." "confira o diretorio da instalacao."
    fi
    _backup_conferir_volumes "$dados_atuais" "$dados_destino"
    for dir in "$dados_atuais" "$dados_destino"; do
        [[ "$dir/" != "$DG_ETC/logins.d/"* && "$DG_ETC/logins.d/" != "$dir/empresa/"* ]] ||
            falha "as pastas de dados do Web se sobrepoem ao diretorio de perfis." "separe os caminhos antes de restaurar."
        for parte in empresa empresa.chave donos.json; do
            [ ! -L "$dir/$parte" ] || falha "um arquivo empresarial e link simbolico." "confira o diretorio antes de restaurar."
            if [ -e "$dir/$parte" ]; then empresa=1; fi
        done
    done
    [ ! -L "$DG_ETC/logins.d" ] || falha "o diretorio de perfis e um link." "confira os perfis antes de restaurar."
    if [ -d "$DG_ETC/logins.d" ] || tar -tzf "$b/config.tar.gz" "$(_rel "$DG_ETC")/logins.d" >/dev/null 2>&1; then empresa=1; fi
    if [ "$empresa" = 1 ] && [ ! -f "$b/dados.tar.gz" ]; then
        falha "o backup nao tem o pacote de dados do Web." "escolha um backup integral antes de restaurar."
    fi
    if [ -f "$b/dados.tar.gz" ] && { [ "$empresa" = 1 ] || tar -tzf "$b/dados.tar.gz" | awk -v pasta="$(_rel "$dados_destino")/" 'index($0,pasta)==1 {nome=substr($0,length(pasta)+1); if(nome ~ /^empresa\// || nome=="empresa.chave" || nome=="donos.json") achou=1} END {exit !achou}'; }; then
        empresa=1
        _restaurar_conferir_casas "$b" "$dados_destino"
    fi


    passo "Restaurando configuracao, Admin e dados do backup"
    if [ "$empresa" = 1 ]; then
        _restaurar_empresa "$b" "$antes" "$dados_atuais" "$dados_destino"
    else
        _restaurar_guardar_servicos || return 1
        if [ "$web_ligado" = 1 ]; then executar systemctl stop dgclaw-web.service || return 1; fi
        boot_autorizacao_revogar_todas || true # cada falha ja foi avisada e deixou a marca de bloqueio de reserva; a restauracao nao espera por isso
        for slug in $ligados; do agente_acao parar "$slug" || return 1; done
        atualizar_backup "$antes" antes-de-restaurar 0 "$dados_atuais"
        _restaurar_registro "$b" "$antes"
        python3 -I "$APP_DIR/scripts/restauracao-pendente.py" publicar "${R:-/}" "$antes" "$b" || return 1
        _restaurar_extrair_tudo "$b" "$antes" "$antes/adicoes-lista" || return 1
        python3 -I "$APP_DIR/scripts/restauracao-pendente.py" hardlinks "${R:-/}" "$antes" "$b" || return 1
        # Os hardlinks do pacote tambem podem trazer autorizacoes de ligar no boot de outra epoca: limpa de novo, depois da ULTIMA publicacao.
        boot_autorizacao_apagar_pasta || return 1
    fi
    ok "restaurado (a conversa do Admin nao e tocada, para nao voltar o chat em que voce esta)"
    if [ "$(_env_de "$b/MANIFESTO.txt" casas_dos_agentes_no_backup)" != sim ]; then
        aviso "esse backup foi feito sem as casas dos agentes (--sem-casas): a memoria e as conversas dos agentes ficaram como estavam."
    fi
    if [ "$empresa" != 1 ]; then _restaurar_conferir "$b"; fi

    [ "$RES_PROBLEMAS" = 0 ] || falha "a conferencia do backup restaurado encontrou divergencias." "os agentes continuam parados. Para recuperar: sudo dgclaw restaurar $antes"
    _restaurar_opcao_dos_cards "$com_opcao_dos_cards" || falha "nao consegui manter desligada a liberacao dos cards do Codex." "os agentes continuam parados. Para recuperar: sudo dgclaw restaurar $antes"
    if [ -f "$antes/agentes-recuperados" ]; then recuperando="$(cat "$antes/agentes-recuperados")"; fi
    for retorno in $recuperando; do
        [[ " $ligados " == *" $retorno "* ]] || ligados+=" $retorno"
    done
    if [ "$web_ligado" = 1 ] && [ "$empresa" != 1 ]; then executar systemctl start dgclaw-web.service || return 1; fi
    passo "Religando os agentes que estavam ligados"
    for slug in $ligados; do agente_acao iniciar "$slug"; done
    if [ -z "$ligados" ]; then info "nenhum a religar"; fi

    python3 -I "$APP_DIR/scripts/restauracao-pendente.py" concluir "${R:-/}" "$antes" "$antes"
    if [ "$(dirname "$b")" = "$DG_BACKUPS" ]; then
        python3 -I "$APP_DIR/scripts/restauracao-pendente.py" concluir "${R:-/}" "$b" "$b"
    fi

    log_arq="${DGCLAW_ATUALIZAR_LOG:-$DG_LOG/dgclaw-restaurar-$(date +%Y%m%d-%H%M%S).log}"
    resumo_arq="${log_arq%.log}.resumo.txt"
    ( umask 027; mkdir -p "$DG_LOG"
      printf 'Restaurei o backup %s (feito em %s, versao %s).\n  Backup do estado de antes de restaurar: %s\n  Para desfazer esta restauracao: sudo dgclaw restaurar %s\n  Se o painel (dgclaw-web) ainda mostrar valores antigos, reinicie-o de fora do chat: sudo systemctl restart dgclaw-web\n' \
          "$pasta" "$(_env_de "$b/MANIFESTO.txt" criado_em)" "$versao_backup" "$antes" "$antes" >"$resumo_arq" ) \
        || falha "nao consegui gravar o resumo em $resumo_arq." "confira o espaco e a permissao de $DG_LOG; a restauracao em si ja terminou."

    passo "Reiniciando o Admin (por ultimo)"
    atualizar_agendar_reinicio_do_admin "$resumo_arq" "$log_arq"
    depois_de_restaurar "$b"
    printf '\nRestaurado o backup %s.\n' "$pasta"
    printf '  Backup do estado de antes: %s\n' "$antes"
    printf '  Para desfazer: sudo dgclaw restaurar %s\n' "$antes"
    printf '  Apos a conclusao, esse comando repoe o conteudo anterior e preserva os arquivos adicionais.\n'
    printf '  O Admin reinicia em alguns segundos. O painel (dgclaw-web) so le o web.env ao subir: se ele mostrar valores antigos, rode sudo systemctl restart dgclaw-web de fora do chat.\n'
)
