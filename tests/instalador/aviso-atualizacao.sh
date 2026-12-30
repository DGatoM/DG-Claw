# shellcheck shell=bash
# shellcheck disable=SC2034
# Casos do AVISO DE NOVA VERSAO no instalador (carregado com source por rodar.sh, junto de casos.sh):
# o timer de 6 h, a unidade endurecida e, acima de tudo, a regra "atualizar nunca apaga configuracao".

caso_aviso_instala_unidade_endurecida_e_liga_o_timer() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    local u="$RAIZ/etc/systemd/system" s
    s="$u/dgclaw-checar-atualizacao.service"
    afirma "unidade de servico existe" test -f "$s"
    afirma "oneshot" tem "$s" "Type=oneshot"
    afirma "como root" tem "$s" "User=root"
    afirma "roda o script do app sob flock, esperando ate 90 s pela trava" tem "$s" "ExecStart=/usr/bin/flock -w 90 -E 75 /var/lib/dgclaw/web/atualizacao/.trava /usr/bin/node /opt/dgclaw/app/scripts/checar-atualizacao.mjs"
    afirma "o alvo do flock existe com modo 600" modo_e "$RAIZ/var/lib/dgclaw/web/atualizacao/.trava" 600
    for linha in NoNewPrivileges=yes ProtectSystem=strict PrivateTmp=yes ProtectHome=yes ProtectKernelTunables=yes \
                 ProtectControlGroups=yes RestrictSUIDSGID=yes TimeoutStartSec=120 \
                 "ReadWritePaths=/var/lib/dgclaw/web/atualizacao /var/log/dgclaw"; do
        afirma "endurecimento: $linha" tem "$s" "$linha"
    done
    nega "a unidade nao enxerga o clone nem pasta nenhuma do root" grep -q '^BindReadOnlyPaths=' "$s"
    nega "nada de /root em leitura" tem "$s" "ProtectHome=read-only"
    afirma "unidade do timer existe" test -f "$u/dgclaw-checar-atualizacao.timer"
    for linha in OnBootSec=15min OnUnitActiveSec=6h RandomizedDelaySec=30min Persistent=true; do
        afirma "timer: $linha" tem "$u/dgclaw-checar-atualizacao.timer" "$linha"
    done
    afirma "o timer foi ligado" tem "$STUB_LOG" "systemctl enable dgclaw-checar-atualizacao.timer"
    afirma "confere logo depois de instalar" tem "$STUB_LOG" "systemctl start --no-block dgclaw-checar-atualizacao.service"
    afirma "pasta do estado 700" modo_e "$RAIZ/var/lib/dgclaw/web/atualizacao" 700
    nega "o instalador nao cria a linha DGCLAW_AVISO_ATUALIZACAO (padrao = ligado)" grep -q '^DGCLAW_AVISO_ATUALIZACAO=' "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_aviso_clone_na_branch_personalizacoes_grava_a_base_oficial_e_preserva_linhas_alheias() {
    novo_cenario
    rm -rf "$FALSO/.git"
    local g=(git -C "$FALSO" -c user.name=t -c user.email=t@t) base topo
    "${g[@]}" init -q -b main
    "${g[@]}" add -A; "${g[@]}" commit -q -m oficial
    base="$("${g[@]}" rev-parse HEAD)"
    "${g[@]}" update-ref refs/remotes/origin/main "$base"
    "${g[@]}" switch -q -c personalizacoes
    printf 'a\n' >"$FALSO/minha-a.txt"; "${g[@]}" add minha-a.txt; "${g[@]}" commit -q -m pers-1
    printf 'b\n' >"$FALSO/minha-b.txt"; "${g[@]}" add minha-b.txt; "${g[@]}" commit -q -m pers-2
    topo="$("${g[@]}" rev-parse HEAD)"
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'LINHA_DA_MARTA=oi\nDGCLAW_VERSAO=0.9\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a instalacao termina" instalacao_basica
    local env="$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "grava o commit instalado" grep -qx "DGCLAW_COMMIT=$topo" "$env"
    afirma "grava a base oficial (merge-base com a origin/main)" grep -qx "DGCLAW_BASE_OFICIAL=$base" "$env"
    afirma "grava quantas personalizacoes ha por cima" grep -qx 'DGCLAW_PERSONALIZACOES_LOCAIS=2' "$env"
    afirma "a linha alheia sobreviveu" grep -qx 'LINHA_DA_MARTA=oi' "$env"
    igual "cada linha nova aparece uma vez so" 1 "$(grep -c '^DGCLAW_BASE_OFICIAL=' "$env")"
    # Fora da branch de personalizacoes as duas linhas que ja existiam voltam a ficar vazias.
    "${g[@]}" switch -q main
    afirma "reinstala na main" instalacao_basica
    afirma "a base oficial foi zerada" grep -qx 'DGCLAW_BASE_OFICIAL=' "$env"
    afirma "as personalizacoes foram zeradas" grep -qx 'DGCLAW_PERSONALIZACOES_LOCAIS=0' "$env"
    afirma "a linha alheia continua la" grep -qx 'LINHA_DA_MARTA=oi' "$env"
    limpar_cenario
}

caso_aviso_clone_na_main_nao_cria_as_linhas_da_base_oficial() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    nega "sem branch de personalizacoes nao cria DGCLAW_BASE_OFICIAL" grep -q '^DGCLAW_BASE_OFICIAL=' "$RAIZ/etc/dgclaw/dgclaw.env"
    nega "nem DGCLAW_PERSONALIZACOES_LOCAIS" grep -q '^DGCLAW_PERSONALIZACOES_LOCAIS=' "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_aviso_desligado_no_dgclaw_env_nao_liga_o_timer_e_preserva_as_linhas() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_AVISO_ATUALIZACAO=0\nLINHA_DA_MARTA=oi\nDGCLAW_VERSAO=0.9\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    chmod 640 "$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a instalacao termina" instalacao_basica
    local env="$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a linha que desliga o aviso sobreviveu" grep -qx 'DGCLAW_AVISO_ATUALIZACAO=0' "$env"
    igual "e continua uma so" 1 "$(grep -c '^DGCLAW_AVISO_ATUALIZACAO=' "$env")"
    afirma "a linha alheia sobreviveu" grep -qx 'LINHA_DA_MARTA=oi' "$env"
    afirma "o modo do arquivo foi mantido" modo_e "$env" 640
    afirma "as unidades foram instaladas mesmo assim" test -f "$RAIZ/etc/systemd/system/dgclaw-checar-atualizacao.timer"
    nega "o timer NAO foi ligado" tem "$STUB_LOG" "systemctl enable dgclaw-checar-atualizacao.timer"
    nega "nenhuma checagem foi disparada" tem "$STUB_LOG" "dgclaw-checar-atualizacao.service"
    afirma "o timer foi desligado" tem "$STUB_LOG" "systemctl disable --now dgclaw-checar-atualizacao.timer"
    afirma "a saida explica como ligar" tem "$SAIDA" "dgclaw atualizar --aviso ligar"
    limpar_cenario
}

caso_aviso_desligado_com_aspas_tambem_vale() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw"
    printf "DGCLAW_AVISO_ATUALIZACAO='0'\n" >"$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a instalacao termina" instalacao_basica
    nega "o timer NAO foi ligado" tem "$STUB_LOG" "systemctl enable dgclaw-checar-atualizacao.timer"
    limpar_cenario
}

caso_aviso_ensaio_so_descreve() {
    novo_cenario
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    afirma "anuncia a unidade do aviso" tem "$SAIDA" "dgclaw-checar-atualizacao.service"
    afirma "a raiz continua vazia" vazio "$RAIZ"
    nega "nenhum systemctl enable" tem "$STUB_LOG" "systemctl enable"
    limpar_cenario
}

caso_suporte_instala_a_limpeza_diaria_endurecida() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    local u="$RAIZ/etc/systemd/system" s
    s="$u/dgclaw-suporte-limpar.service"
    afirma "unidade de servico existe" test -f "$s"
    afirma "oneshot como root" tem "$s" "Type=oneshot"
    afirma "chama o dgclaw suporte limpar" tem "$s" "ExecStart=/usr/local/bin/dgclaw suporte limpar"
    for linha in NoNewPrivileges=yes ProtectSystem=strict PrivateTmp=yes ProtectKernelTunables=yes \
                 ProtectControlGroups=yes RestrictSUIDSGID=yes "ReadWritePaths=/root/.ssh /var/log/dgclaw /var/lib/dgclaw/suporte"; do
        afirma "endurecimento: $linha" tem "$s" "$linha"
    done
    nega "nao esconde o /root (o arquivo mora la)" tem "$s" "ProtectHome=yes"
    afirma "timer diario" tem "$u/dgclaw-suporte-limpar.timer" "OnCalendar=daily"
    afirma "timer persistente" tem "$u/dgclaw-suporte-limpar.timer" "Persistent=true"
    afirma "o timer foi ligado" tem "$STUB_LOG" "systemctl enable dgclaw-suporte-limpar.timer"
    limpar_cenario
}

# --- versao na mensagem final -------------------------------------------------------------------------------------

# estado_da_checagem <json>: o que a checagem teria gravado (aqui o systemctl e falso e nao roda nada).
estado_da_checagem() {
    mkdir -p "$RAIZ/var/lib/dgclaw/web/atualizacao"
    printf '%s\n' "$1" >"$RAIZ/var/lib/dgclaw/web/atualizacao/estado.json"
}

caso_aviso_a_mensagem_final_mostra_a_versao() {
    novo_cenario
    printf '1.0.0\n' >"$FALSO/VERSION"
    afirma "a instalacao termina" instalacao_basica
    afirma "a mensagem final mostra a versao instalada" tem "$SAIDA" "Versao:   1.0.0"
    nega "sem resultado da checagem nao fala em versao nova" tem "$SAIDA" "ja anuncia a"
    limpar_cenario
}

caso_aviso_versao_mais_nova_aparece_no_fim_e_so_se_for_maior() {
    local estado diz
    while IFS='|' read -r diz estado; do
        novo_cenario
        printf '1.0.0\n' >"$FALSO/VERSION"
        git -C "$FALSO" init -q -b main && git -C "$FALSO" -c user.name=t -c user.email=t@exemplo.invalid -c commit.gpgsign=false commit -q --allow-empty -m base
        estado_da_checagem "${estado//COMMIT/$(git -C "$FALSO" rev-parse HEAD)}"
        afirma "$diz: a instalacao termina" instalacao_basica
        case "$diz" in
            maior*) afirma "$diz: avisa e diz o que fazer" tem "$SAIDA" "O projeto ja anuncia a 9999.0.0. Para trocar quando ela estiver liberada, peca ao Admin, no painel: atualiza o DG Claw" ;;
            *) nega "$diz: nao avisa" tem "$SAIDA" "ja anuncia a" ;;
        esac
        limpar_cenario
    done <<'FIM'
maior|{"disponivel":true,"erro":null,"instalado":{"commit":"COMMIT"},"publicado":{"versao":"9999.0.0"}}
menor|{"disponivel":true,"erro":null,"instalado":{"commit":"COMMIT"},"publicado":{"versao":"0.9.9"}}
nao disponivel|{"disponivel":false,"erro":null,"instalado":{"commit":"COMMIT"},"publicado":{"versao":"9999.0.0"}}
igual|{"disponivel":true,"erro":null,"instalado":{"commit":"COMMIT"},"publicado":{"versao":"1.0.0"}}
fora do formato|{"disponivel":true,"erro":null,"instalado":{"commit":"COMMIT"},"publicado":{"versao":"9999.0.0; rode isto"}}
checagem que falhou|{"disponivel":true,"erro":"sem rede","instalado":{"commit":"COMMIT"},"publicado":{"versao":"9999.0.0"}}
de outro commit|{"disponivel":true,"erro":null,"instalado":{"commit":"0000000"},"publicado":{"versao":"9999.0.0"}}
arquivo quebrado|{"disponivel":
FIM
}

caso_aviso_desligado_nao_fala_em_versao_nova() {
    # O mesmo estado nas duas execucoes: so a opcao muda, entao so ela pode explicar o aviso sumir.
    local opcao
    for opcao in 1 0; do
        novo_cenario
        printf '1.0.0\n' >"$FALSO/VERSION"
        git -C "$FALSO" init -q -b main && git -C "$FALSO" -c user.name=t -c user.email=t@exemplo.invalid -c commit.gpgsign=false commit -q --allow-empty -m base
        estado_da_checagem '{"disponivel":true,"erro":null,"instalado":{"commit":"'"$(git -C "$FALSO" rev-parse HEAD)"'"},"publicado":{"versao":"9999.0.0"}}'
        mkdir -p "$RAIZ/etc/dgclaw"
        printf 'DGCLAW_AVISO_ATUALIZACAO=%s\n' "$opcao" >>"$RAIZ/etc/dgclaw/dgclaw.env"
        afirma "opcao $opcao: a instalacao termina" instalacao_basica
        if [ "$opcao" = 1 ]; then
            afirma "com o aviso ligado, a mensagem final o mostra" tem "$SAIDA" "ja anuncia a"
        else
            nega "com o aviso desligado, a mensagem final nao o mostra" tem "$SAIDA" "ja anuncia a"
        fi
        limpar_cenario
    done
}
