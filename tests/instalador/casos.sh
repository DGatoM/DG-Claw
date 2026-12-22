# shellcheck shell=bash
# EXTRA_ENV e lida por instalar(), em ajuda.sh; aqui so e preenchida.
# shellcheck disable=SC2034
# Os casos de teste do install.sh e do lib/firewall.sh (carregado com source por rodar.sh).
# Cada funcao caso_* e um cenario isolado: raiz falsa, repositorio falso e stubs no PATH.

# Roda a instalacao completa e padrao: usuario maria, Claude, sem DNS publico (cai no sslip.io).
instalacao_basica() { instalar "$PAINEL_PW" --usuario maria --provedor claude "$@"; }

caso_ensaio_nao_cria_nada() {
    novo_cenario
    afirma "o ensaio termina com sucesso" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    afirma "a raiz continua vazia" vazio "$RAIZ"
    afirma "a saida mostra o que faria" tem "$SAIDA" "[ensaio]"
    afirma "avisa que e ensaio no fim" tem "$SAIDA" "isto foi um ensaio"
    igual "$(contar "$STUB_LOG" 'apt-get')" 0 || { echo "      FALHOU: o ensaio chamou apt-get"; FALHAS=$((FALHAS + 1)); }
    igual "$(contar "$STUB_LOG" 'ufw allow')" 0 || { echo "      FALHOU: o ensaio mexeu no ufw"; FALHAS=$((FALHAS + 1)); }
    igual "$(contar "$STUB_LOG" 'systemctl enable')" 0 || { echo "      FALHOU: o ensaio ligou unidade"; FALHAS=$((FALHAS + 1)); }
}

caso_versao_vem_do_arquivo_VERSION() {
    novo_cenario
    printf '1.2.3\n' >"$FALSO/VERSION"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "a versao do arquivo VERSION ganha do plugin.json" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.2.3"
    afirma "o arquivo VERSION vai junto para o app instalado" tem "$RAIZ/opt/dgclaw/app/VERSION" "1.2.3"
}

caso_instalacao_cria_arquivos_com_os_modos_certos() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica --com-imagem
    local e="$RAIZ/etc/dgclaw" a="$RAIZ/opt/dgclaw" u="$RAIZ/etc/systemd/system"
    afirma "dgclaw.env 644" modo_e "$e/dgclaw.env" 644
    afirma "dominio sslip no dgclaw.env" tem "$e/dgclaw.env" "DGCLAW_DOMINIO=203-0-113-7.sslip.io"
    afirma "versao vem do plugin.json" tem "$e/dgclaw.env" "DGCLAW_VERSAO=1.0.0-teste"
    afirma "provedor do admin no env" tem "$e/dgclaw.env" "DGCLAW_PROVEDOR_ADMIN=claude"
    afirma "web.env 600" modo_e "$e/web.env" 600
    afirma "web.env tem o usuario" tem "$e/web.env" "DGCLAW_PANEL_USER=maria"
    afirma "web.env tem o hash entre aspas simples" grep -qE "^DGCLAW_PANEL_PASSWORD_HASH='scrypt\\\$" "$e/web.env"
    afirma "token do admin 600" modo_e "$e/runner/admin.token" 600
    afirma "token do admin com 64 hex" grep -qE '^[0-9a-f]{64}$' "$e/runner/admin.token"
    afirma "agentes.json 640" modo_e "$e/agentes.json" 640
    afirma "agentes.json com um Admin" jq -e '(.agentes | length) == 1 and .agentes[0].slug == "admin" and .agentes[0].tipo == "admin" and .agentes[0].runner == "http://127.0.0.1:4300" and .agentes[0].chat_id == "c_admin" and .agentes[0].transcripts_dir == "/root/.claude/projects/-opt-dgclaw-admin" and .agentes[0].runner_token_arquivo == "/etc/dgclaw/runner/admin.token" and .agentes[0].porta_painel == null' "$e/agentes.json"
    afirma "Admin no Claude tambem registra o CODEX_HOME (troca para o Codex pelo painel)" jq -e '.agentes[0].codex_home_host == "/root/.codex"' "$e/agentes.json"
    nega "agentes.json sem caminho da raiz de teste" tem "$e/agentes.json" "$RAIZ"
    afirma "pasta do admin 700" modo_e "$a/admin" 700
    afirma "CLAUDE.md do admin" tem "$a/admin/CLAUDE.md" "Admin (Claude)"
    afirma "AGENTS.md do admin" tem "$a/admin/AGENTS.md" "Admin (Codex)"
    afirma "skill criar-agente copiada" test -f "$a/admin/.claude/skills/criar-agente/SKILL.md"
    afirma "skill trocar-dominio copiada" test -f "$a/admin/.claude/skills/trocar-dominio/SKILL.md"
    afirma "runner.json 444" modo_e "$a/admin/.plataforma/runner.json" 444
    afirma "runner.json do admin" jq -e '.id == "admin" and .config.provider == "local-cli" and .config.cwd == "/opt/dgclaw/admin" and .config.identidadeArquivo == "/opt/dgclaw/admin/.plataforma/ambiente.md" and .config.envExtra.CODEX_HOME == "/root/.codex"' "$a/admin/.plataforma/runner.json"
    afirma "dgchat.mcp.json do admin" jq -e '.mcpServers.dgchat.command == "node" and .mcpServers.dgchat.args[0] == "/opt/dgclaw/app/scripts/dgchat-mcp/server.mjs"' "$a/admin/.plataforma/dgchat.mcp.json"
    afirma "instalador reserva IDs de usuário para o navegador" grep -qx 'containers:100000:65536' "$RAIZ/etc/subuid"
    afirma "instalador reserva IDs de grupo para o navegador" grep -qx 'containers:100000:65536' "$RAIZ/etc/subgid"
    afirma "codigo copiado" test -f "$a/app/install.sh"
    nega "tests nao vai para o app" test -e "$a/app/tests"
    nega ".git nao vai para o app" test -e "$a/app/.git"
    nega "node_modules da fonte nao vai para o app" test -e "$a/app/web/node_modules"
    afirma "symlink do comando dgclaw" test -L "$RAIZ/usr/local/bin/dgclaw"
    afirma "Caddyfile com o dominio" tem "$RAIZ/etc/caddy/Caddyfile" "203-0-113-7.sslip.io {"
    afirma "Caddyfile com o proxy" tem "$RAIZ/etc/caddy/Caddyfile" "reverse_proxy 127.0.0.1:8300"
    afirma "pasta do web 700" modo_e "$RAIZ/var/lib/dgclaw/web" 700
    afirma "pasta de log 750" modo_e "$RAIZ/var/log/dgclaw" 750
    local un
    for un in web admin imagem firewall; do
        afirma "unidade dgclaw-$un.service existe" test -f "$u/dgclaw-$un.service"
    done
    afirma "unidade do admin com a porta 4300" tem "$u/dgclaw-admin.service" "RUNNER_PORT=4300"
    afirma "unidade do admin com o arquivo do token" tem "$u/dgclaw-admin.service" "RUNNER_TOKEN_FILE=/etc/dgclaw/runner/admin.token"
    afirma "unidade do admin como root" tem "$u/dgclaw-admin.service" "User=root"
    afirma "unidade do admin com a frase do login (RUNNER_LOGIN_HINT)" tem "$u/dgclaw-admin.service" "RUNNER_LOGIN_HINT=Abra o painel do agente e use o botão Entrar com a assinatura."
    afirma "unidade do web na porta 8300" tem "$u/dgclaw-web.service" "DGCLAW_WEB_PORT=8300"
    # O Web le o agentes.json ao subir: ligar antes de o Admin entrar no registro dava erro vermelho no primeiro boot.
    afirma "Web so e ligado depois do Admin (registro ja existe)" bash -c \
        "a=\$(grep -nE 'systemctl (start|restart) dgclaw-admin.service' '$STUB_LOG' | head -1 | cut -d: -f1); w=\$(grep -nE 'systemctl (start|restart) dgclaw-web.service' '$STUB_LOG' | head -1 | cut -d: -f1); [ -n \"\$a\" ] && [ -n \"\$w\" ] && [ \"\$w\" -gt \"\$a\" ]"
    afirma "a unidade da imagem usa o caminho unico da CLI (o mesmo do atualizar)" tem "$u/dgclaw-imagem.service" "ExecStart=/bin/bash -c 'exec /opt/dgclaw/app/bin/dgclaw imagem construir --agora >>/var/log/dgclaw/imagem.log 2>&1'"
    nega "a unidade nao chama o podman build por conta propria (o corte e calculado so na CLI)" tem "$u/dgclaw-imagem.service" "podman build"
    nega "a unidade nao dispara a si mesma (sem --agora a CLI inicia a unidade)" grep -qE 'imagem construir *(>|.$)' "$u/dgclaw-imagem.service"
    afirma "a unidade da imagem mantem o prazo de uma hora" tem "$u/dgclaw-imagem.service" "TimeoutStartSec=3600"
    afirma "o dgclaw.env tem a versao e a imagem que a CLI le" grep -q '^DGCLAW_IMAGEM=localhost/dgclaw-agente:latest$' "$e/dgclaw.env"
    afirma "unidade-modelo do detector de nomes existe" test -f "$u/dgclaw-anonimizar-instalar@.service"
    afirma "unidade do detector roda o script com o nivel (%i)" tem "$u/dgclaw-anonimizar-instalar@.service" "ExecStart=/bin/bash /opt/dgclaw/app/lib/anonimizar-instalar.sh %i"
    afirma "unidade do detector e oneshot" tem "$u/dgclaw-anonimizar-instalar@.service" "Type=oneshot"
    nega "o detector de nomes nao e instalado sozinho" tem "$STUB_LOG" "dgclaw-anonimizar-instalar"
    afirma "unidade do firewall" tem "$u/dgclaw-firewall.service" "ExecStart=/bin/bash /opt/dgclaw/app/lib/firewall.sh"
    afirma "chave do NodeSource" test -s "$RAIZ/usr/share/keyrings/nodesource.gpg"
    afirma "repo do NodeSource" tem "$RAIZ/etc/apt/sources.list.d/nodesource.list" "node_22.x nodistro main"
    afirma "repo do Caddy" tem "$RAIZ/etc/apt/sources.list.d/caddy-stable.list" "signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg"
    afirma "apt instalou o podman" grep -qE '^apt-get install -y .*podman' "$STUB_LOG"
    afirma "ufw liberou a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    afirma "ufw ligou" tem "$STUB_LOG" "ufw --force enable"
    afirma "caddy validado" tem "$STUB_LOG" "caddy validate --config $RAIZ/etc/caddy/Caddyfile"
    afirma "npm do web" tem "$STUB_LOG" "npm ci --omit=dev (em $a/app/web)"
    afirma "npm do runner (ci)" tem "$STUB_LOG" "npm ci (em $a/app/runner)"
    afirma "npm do runner (build)" tem "$STUB_LOG" "npm run build (em $a/app/runner)"
    afirma "imagem em segundo plano" tem "$STUB_LOG" "systemctl start --no-block dgclaw-imagem.service"
    afirma "primeiro boot por arquivo de configuracao" grep -qE 'curl .*--config .*127\.0\.0\.1:4300/api/agents/admin/input' "$STUB_LOG"
    afirma "marca de primeiro boot" test -f "$RAIZ/var/lib/dgclaw/web/admin-saudado"
    nega "token do admin em argv" tem "$STUB_LOG" "$(cat "$e/runner/admin.token")"
    afirma "mensagem final com o endereco" tem "$SAIDA" "https://203-0-113-7.sslip.io"
    afirma "mensagem final traz o painel" tem "$SAIDA" "Painel:   https://203-0-113-7.sslip.io/"
    afirma "mensagem final orienta sair do terminal" tem "$SAIDA" "Daqui pra frente é pelo painel"
    limpar_cenario
}

caso_admin_claude_pula_o_aviso_do_bypass() {
    novo_cenario
    afirma "instala com claude" instalacao_basica
    local st="$RAIZ/root/.claude/settings.json"
    afirma "settings do HOME do Admin nasce so com a chave" jq -e '. == {skipDangerousModePermissionPrompt: true}' "$st"
    limpar_cenario
}

caso_admin_erros_md_nasce_e_nao_e_sobrescrito() {
    novo_cenario
    local erros="$RAIZ/opt/dgclaw/admin/ERROS.md"
    cp "$REPO/templates/ERROS.md.tmpl" "$FALSO/templates/ERROS.md.tmpl"
    afirma "instala" instalacao_basica
    afirma "ERROS.md do Admin nasce com o cabecalho" grep -q '^# Log de erros' "$erros"
    printf 'linha alheia do Admin\n' >>"$erros"
    afirma "segunda execucao do instalador" instalacao_basica
    afirma "a linha alheia do ERROS.md sobreviveu" grep -qx 'linha alheia do Admin' "$erros"
    limpar_cenario
}

caso_admin_erros_md_link_e_preservado_com_aviso() {
    novo_cenario
    local erros="$RAIZ/opt/dgclaw/admin/ERROS.md"
    cp "$REPO/templates/ERROS.md.tmpl" "$FALSO/templates/ERROS.md.tmpl"
    afirma "instala" instalacao_basica
    rm -f "$erros"
    ln -s "$RAIZ/projeto-alheio/docs/ERROS.md" "$erros"
    afirma "reinstala com o link no lugar" instalacao_basica
    afirma "o link continua la, intocado" test -L "$erros"
    nega "o destino do link nao foi criado" test -e "$RAIZ/projeto-alheio/docs/ERROS.md"
    afirma "o instalador avisa do link" tem "$SAIDA" "e um link simbolico"
    limpar_cenario
}

caso_admin_erros_md_pasta_no_lugar_e_avisada() {
    novo_cenario
    local erros="$RAIZ/opt/dgclaw/admin/ERROS.md"
    cp "$REPO/templates/ERROS.md.tmpl" "$FALSO/templates/ERROS.md.tmpl"
    afirma "instala" instalacao_basica
    rm -f "$erros"; mkdir "$erros"
    afirma "reinstala com uma pasta no lugar" instalacao_basica
    afirma "a pasta continua la" test -d "$erros"
    afirma "o instalador avisa que nao e arquivo comum" tem "$SAIDA" "nao e um arquivo comum"
    limpar_cenario
}

caso_admin_erros_md_corrida_preserva_a_entrada_do_admin() {
    novo_cenario
    local erros="$RAIZ/opt/dgclaw/admin/ERROS.md"
    cp "$REPO/templates/ERROS.md.tmpl" "$FALSO/templates/ERROS.md.tmpl"
    EXTRA_ENV=("DGCLAW_STUB_LN_CORRIDA=$erros")
    afirma "instala com o Admin gravando no meio" instalacao_basica
    EXTRA_ENV=()
    afirma "a entrada do Admin ficou" grep -qx 'entrada do Admin na corrida' "$erros"
    nega "o modelo nao substituiu a entrada" grep -q '^# Log de erros' "$erros"
    nega "nenhum temporario sobrou" compgen -G "$RAIZ/opt/dgclaw/admin/.ERROS.md.*"
    limpar_cenario
}

caso_admin_settings_existente_e_mesclado_sem_perder_nada() {
    novo_cenario
    local st="$RAIZ/root/.claude/settings.json"
    mkdir -p "$RAIZ/root/.claude"
    printf '{"model": "opus", "hooks": {"Stop": []}}\n' >"$st"
    chmod 600 "$st"
    afirma "instala com claude" instalacao_basica
    afirma "a chave entrou" jq -e '.skipDangerousModePermissionPrompt == true' "$st"
    afirma "o resto ficou" jq -e '.model == "opus" and .hooks.Stop == []' "$st"
    afirma "o modo do arquivo foi mantido" modo_e "$st" 600
    limpar_cenario
}

caso_admin_settings_invalido_nao_e_sobrescrito() {
    novo_cenario
    local st="$RAIZ/root/.claude/settings.json"
    mkdir -p "$RAIZ/root/.claude"
    printf '{ isto nao e json' >"$st"
    afirma "a instalacao nao cai por causa disso" instalacao_basica
    afirma "o arquivo ficou como estava" tem "$st" "{ isto nao e json"
    afirma "o aviso diz o caminho" tem "$SAIDA" "root/.claude/settings.json nao e um JSON valido"
    limpar_cenario
}

caso_admin_codex_nao_mexe_no_settings_do_claude() {
    novo_cenario
    afirma "instala com codex" instalar "$PAINEL_PW" --usuario maria --provedor codex
    nega "nenhum settings do Claude criado" test -e "$RAIZ/root/.claude/settings.json"
    limpar_cenario
}

caso_ensaio_nao_cria_settings_do_admin() {
    novo_cenario
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    afirma "a raiz continua vazia" vazio "$RAIZ"
    limpar_cenario
}

caso_provedor_codex() {
    novo_cenario
    afirma "instala com codex" instalar "$PAINEL_PW" --usuario maria --provedor codex
    afirma "runner.json usa codex-cli" jq -e '.config.provider == "codex-cli"' "$RAIZ/opt/dgclaw/admin/.plataforma/runner.json"
    afirma "agentes.json aponta as sessoes do codex" jq -e '.agentes[0].provedor == "codex" and .agentes[0].transcripts_dir == "/root/.codex/sessions"' "$RAIZ/etc/dgclaw/agentes.json"
    afirma "registro do Admin diz onde o Codex grava os rollouts" jq -e '.agentes[0].codex_home_host == "/root/.codex"' "$RAIZ/etc/dgclaw/agentes.json"
    limpar_cenario
}

# Sem --provedor, o login vence o programa instalado: o comando claude pode existir no PATH
# (o caso poe um claude falso nele) sem login, e quem so tem o Codex logado precisa cair no Codex.
caso_sem_opcao_so_codex_logado_escolhe_codex() {
    novo_cenario
    mkdir -p "$RAIZ/root/.codex" "$TMP/bin" && echo '{}' > "$RAIZ/root/.codex/auth.json"
    printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/claude"; chmod +x "$TMP/bin/claude"
    EXTRA_ENV=("PATH=$TMP/bin:$AQUI/stubs:/usr/bin:/bin")
    afirma "instala sem --provedor" instalar "$PAINEL_PW" --usuario maria
    afirma "runner.json usa codex-cli" jq -e '.config.provider == "codex-cli"' "$RAIZ/opt/dgclaw/admin/.plataforma/runner.json"
    afirma "provedor do admin no env" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_PROVEDOR_ADMIN=codex"
    limpar_cenario
}

caso_sem_opcao_os_dois_logados_escolhe_claude() {
    novo_cenario
    mkdir -p "$RAIZ/root/.codex" "$RAIZ/root/.claude"
    echo '{}' > "$RAIZ/root/.codex/auth.json"; echo '{}' > "$RAIZ/root/.claude/.credentials.json"
    afirma "instala sem --provedor" instalar "$PAINEL_PW" --usuario maria
    afirma "runner.json usa local-cli" jq -e '.config.provider == "local-cli"' "$RAIZ/opt/dgclaw/admin/.plataforma/runner.json"
    limpar_cenario
}

caso_admin_ambiente_comeca_pela_regra_numero_1_e_segue_com_o_admin_md() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    local amb="$RAIZ/opt/dgclaw/admin/.plataforma/ambiente.md"
    afirma "primeira linha do ambiente.md do Admin" igual "# REGRA NÚMERO 1: responder primeiro e ficar livre para conversar" "$(head -1 "$amb")"
    afirma "traz o admin.md depois da regra" tem "$amb" "## Onde você está e o que você consegue fazer"
    afirma "a regra manda reiniciar so com --segundo-plano" tem "$amb" "sudo dgclaw atualizar <opções> --segundo-plano"
    afirma "a regra vem antes do admin.md" igual "1" "$(awk '/^# REGRA NÚMERO 1/{a=NR} /^## Onde você está e o que você consegue fazer/{b=NR} END{print (a>0 && b>a) ? 1 : 0}' "$amb")"
    nega "o ambiente.md montado inteiro nao tem pedido em /tmp/pedido (caminho publico e previsivel)" grep -q "/tmp/pedido" "$amb"
    # A atualizacao regrava o arquivo sem duplicar a regra.
    afirma "segunda rodada" instalar "" --usuario maria --provedor claude
    afirma "a regra aparece uma vez so depois de atualizar" igual "1" "$(grep -c '^# REGRA NÚMERO 1' "$amb")"
    afirma "o admin.md aparece uma vez so depois de atualizar" igual "1" "$(grep -c '^## Onde você está e o que você consegue fazer' "$amb")"
}

caso_admin_ambiente_nao_e_publicado_pela_metade_se_a_leitura_falha() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    local amb="$RAIZ/opt/dgclaw/admin/.plataforma/ambiente.md"
    cp "$amb" "$TMP/ambiente-antes.md"
    # admin.md vira uma pasta: existe, mas a leitura falha (vale ate para root, que ignora permissao de arquivo)
    rm -f "$FALSO/templates/ambiente/admin.md" && mkdir "$FALSO/templates/ambiente/admin.md"
    nega "a leitura que falha para a instalacao" instalar "" --usuario maria --provedor claude
    afirma "o ambiente.md do Admin ficou como estava" cmp -s "$amb" "$TMP/ambiente-antes.md"
}

caso_admin_com_admin_md_ou_topo_vazio_recusa_sem_mexer_no_ambiente() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    local amb="$RAIZ/opt/dgclaw/admin/.plataforma/ambiente.md" tpl
    cp "$amb" "$TMP/ambiente-antes.md"
    for tpl in admin.md topo-admin.md; do
        cp "$FALSO/templates/ambiente/$tpl" "$TMP/$tpl.bak"
        printf '  \n\t\n' >"$FALSO/templates/ambiente/$tpl"
        nega "$tpl vazio para a instalacao" instalar "" --usuario maria --provedor claude
        afirma "$tpl vazio: a mensagem diz qual arquivo" tem "$SAIDA" "$tpl esta vazio"
        afirma "$tpl vazio: o ambiente.md do Admin ficou como estava" cmp -s "$amb" "$TMP/ambiente-antes.md"
        cp "$TMP/$tpl.bak" "$FALSO/templates/ambiente/$tpl"
    done
}

caso_admin_sem_topo_admin_sobe_so_com_o_admin_md_e_avisa() {
    novo_cenario
    rm -f "$FALSO/templates/ambiente/topo-admin.md"
    afirma "a instalacao termina com sucesso" instalacao_basica
    local amb="$RAIZ/opt/dgclaw/admin/.plataforma/ambiente.md"
    afirma "avisa que falta o topo-admin.md" tem "$SAIDA" "topo-admin.md nao existe"
    afirma "o ambiente.md comeca pelo admin.md" igual "## Onde você está e o que você consegue fazer" "$(head -1 "$amb")"
}

caso_rodar_duas_vezes_nao_duplica() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    local e="$RAIZ/etc/dgclaw" n1
    cp "$e/runner/admin.token" "$TMP/token1"
    cp "$e/web.env" "$TMP/webenv1"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy1"
    # As restricoes de um agente (e o gancho dele no settings.json) sao do dono: o install.sh regrava o
    # runner.json do Admin, mas nao pode encostar nelas.
    local ra="$RAIZ/var/lib/dgclaw/agentes/ana"
    mkdir -p "$ra/runner" "$ra/home/.claude"
    printf '{"versao":1,"sem_bash":true,"sem_enviar_arquivo":true,"escrita_so_em":["relatorios"],"campo_do_dono":"fica"}\n' >"$ra/runner/restricoes.json"
    printf '{"hooks":{"PreToolUse":[{"matcher":"Write","hooks":[{"type":"command","command":"node /opt/dgclaw/app/scripts/escrita-restrita-hook.mjs"}]}]}}\n' >"$ra/home/.claude/settings.json"
    cp "$ra/runner/restricoes.json" "$TMP/restricoes1"; cp "$ra/home/.claude/settings.json" "$TMP/settings-ana1"
    n1="$(wc -l <"$STUB_LOG")"
    # Segunda rodada: sem senha, e com outro IP (o dominio da primeira precisa ser mantido).
    EXTRA_ENV=(DGCLAW_STUB_IP=198.51.100.9)
    afirma "segunda rodada" instalar "" --usuario maria --provedor claude
    tail -n "+$((n1 + 1))" "$STUB_LOG" >"$TMP/log2"
    afirma "um Admin so no agentes.json" jq -e '(.agentes | length) == 1' "$e/agentes.json"
    afirma "token do admin nao mudou" cmp "$TMP/token1" "$e/runner/admin.token"
    afirma "hash da senha nao mudou" cmp "$TMP/webenv1" "$e/web.env"
    afirma "avisa que a senha atual vale" tem "$SAIDA" "senha atual"
    afirma "Caddyfile nao mudou" cmp "$TMP/caddy1" "$RAIZ/etc/caddy/Caddyfile"
    afirma "restricoes.json de um agente nao mudou" cmp "$TMP/restricoes1" "$ra/runner/restricoes.json"
    afirma "settings.json de um agente nao mudou" cmp "$TMP/settings-ana1" "$ra/home/.claude/settings.json"
    igual "$(contar "$RAIZ/etc/caddy/Caddyfile" reverse_proxy)" 1 || { echo "      FALHOU: reverse_proxy duplicado"; FALHAS=$((FALHAS + 1)); }
    afirma "dominio da primeira rodada mantido" tem "$e/dgclaw.env" "DGCLAW_DOMINIO=203-0-113-7.sslip.io"
    igual "$(contar "$STUB_LOG" 'ufw --force enable')" 1 || { echo "      FALHOU: ufw ligado mais de uma vez"; FALHAS=$((FALHAS + 1)); }
    igual "$(sort -u "$TMP/estado/ufw-regras" | wc -l)" "$(wc -l <"$TMP/estado/ufw-regras")" || { echo "      FALHOU: regra do ufw duplicada"; FALHAS=$((FALHAS + 1)); }
    nega "segunda rodada reinstalou pacote" grep -q '^apt-get install' "$TMP/log2"
    nega "segunda rodada baixou chave de novo" grep -qE "curl .*(gpg\.key|nodesource-repo)" "$TMP/log2"
    afirma "web reiniciado para pegar o codigo novo" tem "$TMP/log2" "systemctl restart dgclaw-web.service"
    nega "admin nao e reiniciado sozinho" tem "$TMP/log2" "systemctl restart dgclaw-admin.service"
    afirma "primeiro boot nao repete" tem "$SAIDA" "ja foi avisado"
    nega "primeiro boot repetido" grep -q 'agents/admin/input' "$TMP/log2"
    limpar_cenario
}

caso_reinstalar_preserva_chaves_do_web_env() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    local e="$RAIZ/etc/dgclaw/web.env"
    printf 'GROQ_API_KEY=x\nDGCLAW_WEB_AVISOS=off\n' >>"$e"
    afirma "segunda rodada sem senha nova" instalar "" --usuario maria --provedor claude
    afirma "GROQ_API_KEY continua" grep -qx 'GROQ_API_KEY=x' "$e"
    afirma "DGCLAW_WEB_AVISOS continua" grep -qx 'DGCLAW_WEB_AVISOS=off' "$e"
    igual "$(contar "$e" 'DGCLAW_PANEL_USER=')" 1 || { echo "      FALHOU: usuario duplicado"; FALHAS=$((FALHAS + 1)); }
    igual "$(contar "$e" 'DGCLAW_PANEL_PASSWORD_HASH=')" 1 || { echo "      FALHOU: hash duplicado"; FALHAS=$((FALHAS + 1)); }
    afirma "usuario certo" grep -qx 'DGCLAW_PANEL_USER=maria' "$e"
    afirma "hash no formato" grep -qE "^DGCLAW_PANEL_PASSWORD_HASH='scrypt[$]teste[$][0-9a-f]{64}'$" "$e"
    afirma "ainda 600" modo_e "$e" 600
    limpar_cenario
}

caso_marca_pasta_nasce_vazia_e_arquivos_alheios_sobrevivem_a_reinstalar() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    local m="$RAIZ/etc/dgclaw/marca"
    afirma "a pasta da marca foi criada" test -d "$m"
    afirma "a pasta da marca nasce legivel (755)" modo_e "$m" 755
    printf '{"nome": "Acme Bot"}\n' >"$m/marca.json"
    printf 'logo-da-pessoa\n' >"$m/logo.svg"
    chmod 700 "$m"
    afirma "segunda rodada (reinstalar/atualizar)" instalar "" --usuario maria --provedor claude
    afirma "o marca.json continua igual" grep -qx '{"nome": "Acme Bot"}' "$m/marca.json"
    afirma "o logo da pessoa continua" grep -qx 'logo-da-pessoa' "$m/logo.svg"
    afirma "o modo que a pessoa escolheu para a pasta nao foi mexido" modo_e "$m" 700
    limpar_cenario
}

caso_marca_pasta_que_ja_existe_nao_e_recriada() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw/marca"
    printf 'alheio\n' >"$RAIZ/etc/dgclaw/marca/arquivo-alheio.txt"
    afirma "instalacao com a pasta ja existente" instalacao_basica
    afirma "o arquivo alheio sobreviveu" grep -qx 'alheio' "$RAIZ/etc/dgclaw/marca/arquivo-alheio.txt"
    limpar_cenario
}

caso_senha_nova_troca_o_hash() {
    novo_cenario
    afirma "primeira rodada" instalacao_basica
    cp "$RAIZ/etc/dgclaw/web.env" "$TMP/webenv1"
    afirma "segunda rodada com senha nova" instalar "outra-frase-comprida-456" --usuario maria --provedor claude
    nega "o hash devia mudar" cmp -s "$TMP/webenv1" "$RAIZ/etc/dgclaw/web.env"
    afirma "ainda 600" modo_e "$RAIZ/etc/dgclaw/web.env" 600
    limpar_cenario
}

caso_dominio_hstgr_quando_o_dns_aponta() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_DIG_IP=203.0.113.7)
    afirma "instala" instalacao_basica
    afirma "dominio hstgr.cloud" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_DOMINIO=vps-teste.hstgr.cloud"
    afirma "Caddyfile com o hstgr.cloud" tem "$RAIZ/etc/caddy/Caddyfile" "vps-teste.hstgr.cloud {"
    afirma "consultou o 1.1.1.1" grep -q '^dig .*@1.1.1.1' "$STUB_LOG"
    afirma "consultou o 8.8.8.8" grep -q '^dig .*@8.8.8.8' "$STUB_LOG"
    limpar_cenario
}

caso_dominio_sslip_quando_o_dns_nao_aponta() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_DIG_IP=192.0.2.55)
    afirma "instala" instalacao_basica
    afirma "dominio sslip.io" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_DOMINIO=203-0-113-7.sslip.io"
    limpar_cenario
}

caso_opcao_dominio_vence() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_DIG_IP=203.0.113.7)
    afirma "instala" instalacao_basica --dominio painel.exemplo.com.br
    afirma "dominio escolhido" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_DOMINIO=painel.exemplo.com.br"
    afirma "Caddyfile com o dominio escolhido" tem "$RAIZ/etc/caddy/Caddyfile" "painel.exemplo.com.br {"
    limpar_cenario
}

caso_dominio_invalido_e_recusado() {
    novo_cenario
    nega "dominio com chave e espaco" instalacao_basica --dominio 'x.com { respond "oi" }'
    afirma "explica o problema" tem "$SAIDA" "nao parece um endereco valido"
    afirma "nada foi criado" vazio "$RAIZ"
    limpar_cenario
}

caso_senha_curta_e_recusada() {
    novo_cenario
    nega "senha de 5 letras" instalar "curta" --usuario maria
    afirma "diz o minimo" tem "$SAIDA" "minimo e 12"
    afirma "nada foi criado" vazio "$RAIZ"
    limpar_cenario
}

caso_sem_senha_gera_link_de_primeiro_acesso() {
    novo_cenario
    afirma "instala sem senha" instalar "" --usuario maria --provedor claude
    local e="$RAIZ/etc/dgclaw" arq="$RAIZ/etc/dgclaw/primeiro-acesso.json" tk hash_impresso
    afirma "criou primeiro-acesso.json" test -f "$arq"
    afirma "arquivo em modo 600" modo_e "$arq" 600
    afirma "campos do contrato" jq -e '.versao == 1 and .usuario == "maria" and (.token_sha256 | test("^[0-9a-f]{64}$")) and .usado_em == null and (.expira - .criado) == 1800000' "$arq"
    afirma "web.env com usuario" tem "$e/web.env" "DGCLAW_PANEL_USER=maria"
    afirma "web.env com hash vazio" tem "$e/web.env" "DGCLAW_PANEL_PASSWORD_HASH=''"
    afirma "a saida traz o link" tem "$SAIDA" "/primeiro-acesso#"
    tk="$(grep -o 'primeiro-acesso#[A-Za-z0-9_-]*' "$SAIDA" | head -1 | cut -d'#' -f2)"
    igual "$(printf '%s' "$tk" | wc -c)" 43 || { echo "      FALHOU: o link nao tem 43 caracteres"; FALHAS=$((FALHAS + 1)); }
    hash_impresso="$(printf '%s' "$tk" | sha256sum | cut -d' ' -f1)"
    igual "$hash_impresso" "$(jq -r .token_sha256 "$arq")" || { echo "      FALHOU: sha256 do link diferente do arquivo"; FALHAS=$((FALHAS + 1)); }
    nega "o link em algum arquivo da raiz" grep -rqF -- "$tk" "$RAIZ"
    nega "o link no registro dos stubs" tem "$STUB_LOG" "$tk"
    nega "a saida mostra uma senha" grep -q "Senha:    [^ae]" "$SAIDA"
    afirma "explica como gerar outro" tem "$SAIDA" "sudo dgclaw primeiro-acesso"
    limpar_cenario
}

caso_senha_por_pipe_grava_hash_e_nao_gera_link() {
    novo_cenario
    local pw='Segredo-Unico-ZXQ-98765'
    afirma "instala" instalar "$pw" --usuario maria --provedor claude
    afirma "hash gravado" grep -q "^DGCLAW_PANEL_PASSWORD_HASH='scrypt" "$RAIZ/etc/dgclaw/web.env"
    nega "nao cria primeiro-acesso.json" test -e "$RAIZ/etc/dgclaw/primeiro-acesso.json"
    nega "saida com link" tem "$SAIDA" "/primeiro-acesso#"
    nega "senha na saida" tem "$SAIDA" "$pw"
    nega "senha no registro de argv dos stubs" tem "$STUB_LOG" "$pw"
    nega "senha em algum arquivo da raiz" grep -rqF -- "$pw" "$RAIZ"
    limpar_cenario
}

caso_senha_stdin_funciona() {
    novo_cenario
    local pw='Outra-Senha-Longa-4455'
    afirma "instala com --senha-stdin" instalar "$pw" --usuario maria --provedor claude --senha-stdin
    afirma "hash gravado" grep -q "^DGCLAW_PANEL_PASSWORD_HASH='scrypt" "$RAIZ/etc/dgclaw/web.env"
    nega "sem link" test -e "$RAIZ/etc/dgclaw/primeiro-acesso.json"
    nega "senha na saida" tem "$SAIDA" "$pw"
    limpar_cenario
}

caso_senha_stdin_vazia_falha() {
    novo_cenario
    nega "--senha-stdin sem senha" instalar "" --usuario maria --senha-stdin
    afirma "explica" tem "$SAIDA" "--senha-stdin"
    limpar_cenario
}

caso_reinstalar_sem_senha_mantem_a_atual() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    cp "$RAIZ/etc/dgclaw/web.env" "$TMP/webenv1"
    afirma "segunda rodada sem senha" instalar "" --usuario maria --provedor claude
    afirma "hash igual" cmp "$TMP/webenv1" "$RAIZ/etc/dgclaw/web.env"
    nega "nao gerou link" test -e "$RAIZ/etc/dgclaw/primeiro-acesso.json"
    nega "saida sem link" tem "$SAIDA" "/primeiro-acesso#"
    limpar_cenario
}

caso_senha_preservada_nao_toca_na_linha_do_hash() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    local e="$RAIZ/etc/dgclaw/web.env"
    # web.env com linha alheia, hash "trocado pelo painel" (com caracteres especiais) e usuario no meio.
    printf '%s\n' 'ALHEIA=a b # c' 'DGCLAW_PANEL_USER=maria' "DGCLAW_PANEL_PASSWORD_HASH='scrypt\$teste\$p4in3l\$x\\y'" 'FIM=1' >"$e"
    cp "$e" "$TMP/antes"
    afirma "rodada sem senha, mesmo usuario" instalar "" --usuario maria --provedor claude
    afirma "arquivo byte a byte igual" cmp "$TMP/antes" "$e"
    afirma "rodada sem senha, outro usuario" instalar "" --usuario joana --provedor claude
    afirma "linha do hash intacta" grep -qxF "DGCLAW_PANEL_PASSWORD_HASH='scrypt\$teste\$p4in3l\$x\\y'" "$e"
    afirma "linha alheia intacta" grep -qxF 'ALHEIA=a b # c' "$e"
    afirma "FIM intacta" grep -qxF 'FIM=1' "$e"
    afirma "usuario trocado" grep -qxF 'DGCLAW_PANEL_USER=joana' "$e"
    igual "$(sed -n 1p "$e")|$(sed -n 2p "$e")|$(sed -n 4p "$e")" "ALHEIA=a b # c|DGCLAW_PANEL_USER=joana|FIM=1" || { echo "      FALHOU: ordem das linhas mudou"; FALHAS=$((FALHAS + 1)); }
    afirma "ainda 600" modo_e "$e" 600
    limpar_cenario
}

caso_novo_primeiro_acesso_gera_link_e_mantem_hash() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    cp "$RAIZ/etc/dgclaw/web.env" "$TMP/webenv1"
    afirma "segunda rodada com --novo-primeiro-acesso" instalar "" --usuario maria --provedor claude --novo-primeiro-acesso
    afirma "criou o arquivo" test -f "$RAIZ/etc/dgclaw/primeiro-acesso.json"
    afirma "hash antigo mantido" cmp "$TMP/webenv1" "$RAIZ/etc/dgclaw/web.env"
    afirma "saida com link" tem "$SAIDA" "/primeiro-acesso#"
    limpar_cenario
}

caso_ensaio_sem_senha_nao_cria_nada() {
    novo_cenario
    afirma "ensaio sem senha" instalar "" --usuario maria --provedor claude --ensaio
    afirma "a raiz continua vazia" vazio "$RAIZ"
    nega "nao imprime link" tem "$SAIDA" "/primeiro-acesso#"
    limpar_cenario
}

caso_senha_nunca_e_impressa_nem_gravada_nem_em_argv() {
    novo_cenario
    local pw='Segredo-Unico-ZXQ-98765'
    afirma "instala" instalar "$pw" --usuario maria --provedor claude
    nega "senha no registro de argv dos stubs" tem "$STUB_LOG" "$pw"
    nega "senha na saida" tem "$SAIDA" "$pw"
    nega "senha em algum arquivo da raiz" grep -rqF -- "$pw" "$RAIZ"
    afirma "so o hash foi gravado" grep -q "^DGCLAW_PANEL_PASSWORD_HASH='scrypt" "$RAIZ/etc/dgclaw/web.env"
    limpar_cenario
}

# --- versao do Ubuntu (so a checagem de versao roda quando ha os-release na raiz falsa) ---
os_release() { # os_release <id> <versao>
    mkdir -p "$RAIZ/etc"
    printf 'ID=%s\nVERSION_ID="%s"\n' "$1" "$2" >"$RAIZ/etc/os-release"
}

caso_versao_ubuntu_24_passa_sem_aviso() {
    novo_cenario
    os_release ubuntu 24.04
    afirma "instala no 24.04" instalacao_basica
    afirma "mostra o sistema" tem "$SAIDA" "sistema: ubuntu 24.04"
    nega "sem aviso de versao" tem "$SAIDA" "tem funcionado"
    limpar_cenario
}

caso_versao_ubuntu_26_passa_com_aviso() {
    novo_cenario
    os_release ubuntu 26.04
    afirma "instala no 26.04" instalacao_basica
    afirma "avisa que o 26.04 tem funcionado" tem "$SAIDA" "O 26.04 tem funcionado"
    limpar_cenario
}

caso_versao_ubuntu_25_10_falha() {
    novo_cenario
    os_release ubuntu 25.10
    nega "o 25.10 e recusado" instalacao_basica
    afirma "mensagem de versao" tem "$SAIDA" "este sistema e 'ubuntu 25.10'"
    afirma "diz o que fazer" tem "$SAIDA" "O que fazer:"
    limpar_cenario
}

caso_versao_debian_12_falha() {
    novo_cenario
    os_release debian 12
    nega "o debian 12 e recusado" instalacao_basica
    afirma "mensagem de versao" tem "$SAIDA" "este sistema e 'debian 12'"
    limpar_cenario
}

caso_sem_slirp4netns_nem_passt_falha_explicando() {
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_PASST=0")
    nega "sem slirp4netns nem passt a instalacao falha" instalacao_basica
    afirma "mensagem da rede dos agentes" tem "$SAIDA" "nem o pacote slirp4netns nem o passt"
    limpar_cenario
}

# --- comando claude fora do PATH ---
# PATH sem o stub do claude: copia dos outros stubs por link simbolico.
esconder_claude() {
    mkdir -p "$TMP/stubs-sem-claude"
    local f
    for f in "$AQUI"/stubs/*; do
        [ "$(basename "$f")" = claude ] && continue
        ln -s "$f" "$TMP/stubs-sem-claude/$(basename "$f")"
    done
    ENV_BASE=("${ENV_BASE[@]/PATH=*/PATH=$TMP/stubs-sem-claude:/usr/bin:/bin}")
}

caso_claude_fora_do_path_mas_em_local_bin_instala_e_avisa() {
    novo_cenario
    esconder_claude
    mkdir -p "$RAIZ/root/.local/bin"
    printf '#!/bin/sh\nexit 0\n' >"$RAIZ/root/.local/bin/claude"; chmod +x "$RAIZ/root/.local/bin/claude"
    afirma "instala mesmo assim" instalacao_basica
    afirma "diz onde achou" tem "$SAIDA" "Claude Code encontrado em $RAIZ/root/.local/bin"
    afirma "ensina a linha do bashrc" tem "$SAIDA" ">> ~/.bashrc && source ~/.bashrc"
    limpar_cenario
}

caso_claude_inexistente_com_provedor_claude_falha() {
    novo_cenario
    esconder_claude
    nega "sem claude a instalacao falha" instalacao_basica
    afirma "diz que nao encontrou o Claude Code" tem "$SAIDA" "o Claude Code nao foi encontrado"
    afirma "aponta a pagina de instalacao" tem "$SAIDA" "https://code.claude.com/docs/en/setup"
    afirma "ensina a linha do bashrc" tem "$SAIDA" ">> ~/.bashrc && source ~/.bashrc"
    limpar_cenario
}

caso_claude_inexistente_com_provedor_codex_nao_exige() {
    novo_cenario
    esconder_claude
    afirma "codex instala sem claude" instalar "$PAINEL_PW" --usuario maria --provedor codex
    nega "nao reclama do claude" tem "$SAIDA" "o Claude Code nao foi encontrado"
    limpar_cenario
}

caso_reinstalar_preserva_linhas_alheias_do_dgclaw_env_e_anota_o_clone() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_DOMINIO=antigo.exemplo.org\nLINHA_DA_MARTA=oi\nDGCLAW_VERSAO=0.9\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    chmod 640 "$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "reinstala" instalacao_basica
    local env="$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a linha alheia sobreviveu" grep -qx 'LINHA_DA_MARTA=oi' "$env"
    afirma "o dominio de antes foi mantido" grep -qx 'DGCLAW_DOMINIO=antigo.exemplo.org' "$env"
    afirma "a versao foi trocada no lugar" grep -qx 'DGCLAW_VERSAO=1.0.0-teste' "$env"
    afirma "so uma linha de versao" igual 1 "$(grep -c '^DGCLAW_VERSAO=' "$env")"
    afirma "a ordem das linhas antigas foi mantida" bash -c "[ \"\$(grep -n -e '^DGCLAW_DOMINIO=' -e '^LINHA_DA_MARTA=' -e '^DGCLAW_VERSAO=' '$env' | cut -d: -f1 | tr '\n' ' ')\" = '1 2 3 ' ]"
    afirma "anota onde esta o clone" grep -qx "DGCLAW_REPO=$FALSO" "$env"
    afirma "o modo do arquivo que ja existia foi mantido" modo_e "$env" 640
    limpar_cenario
}

caso_admin_personalizado_nao_e_sobrescrito_e_o_de_fabrica_e_atualizado() {
    novo_cenario
    rm -rf "$FALSO/.git"
    local g=(git -C "$FALSO" -c user.name=t -c user.email=t@t)
    "${g[@]}" init -q
    "${g[@]}" add -A
    "${g[@]}" commit -q -m v1
    afirma "primeira instalacao" instalacao_basica
    local adm="$RAIZ/opt/dgclaw/admin"
    afirma "CLAUDE.md de fabrica" tem "$adm/CLAUDE.md" "# Admin (Claude)"
    printf '# Meu Admin personalizado\nDona Marta.\n' >"$adm/CLAUDE.md"
    printf '# Admin (Claude) v2\n' >"$FALSO/templates/admin/CLAUDE.md"
    printf '# Admin (Codex) v2\n' >"$FALSO/templates/admin/AGENTS.md"
    "${g[@]}" add -A
    "${g[@]}" commit -q -m v2
    afirma "segunda instalacao" instalacao_basica
    afirma "o CLAUDE.md personalizado nao foi tocado" tem "$adm/CLAUDE.md" "Dona Marta"
    nega "o CLAUDE.md personalizado nao virou o modelo novo" tem "$adm/CLAUDE.md" "v2"
    afirma "o modelo novo ficou ao lado" tem "$adm/CLAUDE.md.novo" "# Admin (Claude) v2"
    afirma "o aviso diz que foi personalizado" tem "$SAIDA" "foi personalizado"
    afirma "o AGENTS.md de fabrica (versao antiga do historico) foi atualizado" tem "$adm/AGENTS.md" "# Admin (Codex) v2"
    nega "o AGENTS.md atualizado nao deixa .novo" test -e "$adm/AGENTS.md.novo"
    # Rodar de novo com o modelo ja igual limpa o .novo de um arquivo que voltou ao modelo.
    cp "$FALSO/templates/admin/CLAUDE.md" "$adm/CLAUDE.md"
    afirma "terceira instalacao" instalacao_basica
    nega "arquivo igual ao modelo apaga o .novo" test -e "$adm/CLAUDE.md.novo"
    limpar_cenario
}

caso_admin_sem_historico_git_e_diferente_do_modelo_vira_novo() {
    novo_cenario
    afirma "primeira instalacao" instalacao_basica
    local adm="$RAIZ/opt/dgclaw/admin"
    printf '# Admin (Claude) v2\n' >"$FALSO/templates/admin/CLAUDE.md"
    afirma "segunda instalacao (zip, sem historico)" instalacao_basica
    afirma "sem como provar que e de fabrica, o lado seguro: nao troca" tem "$adm/CLAUDE.md" "# Admin (Claude)"
    afirma "e deixa o novo ao lado" tem "$adm/CLAUDE.md.novo" "v2"
    limpar_cenario
}

# --- personalizacoes: o rsync --delete nao pode levar embora o que o Admin mexeu no app ---------

# repo_git_falso: torna o repositorio falso um git de verdade (com PERSONALIZAR.md no oficial).
repo_git_falso() {
    rm -rf "$FALSO/.git"
    mkdir -p "$FALSO/docs"
    echo '# personalizar' >"$FALSO/docs/PERSONALIZAR.md"
    printf '# Personalizações do meu DG Claw\n\nCaderno.\n' >"$FALSO/templates/admin/PERSONALIZACOES.md"
    echo 'oficial' >"$FALSO/web/apagar-depois.js"
    GIT_F=(git -C "$FALSO" -c user.name=t -c user.email=t@t)
    "${GIT_F[@]}" init -q
    "${GIT_F[@]}" add -A
    "${GIT_F[@]}" commit -q -m v1
}

caso_app_alterado_a_mao_vai_para_a_pasta_de_migracao() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin"
    afirma "instalacao nova nao cria pasta de migracao" test ! -e "$adm/personalizacoes-migracao"
    printf '// editado pelo Admin\n' >>"$app/web/server.js"
    echo 'novo' >"$app/web/extra.js"
    rm -f "$app/web/apagar-depois.js"
    afirma "segunda instalacao" instalacao_basica
    local pasta lista
    pasta="$(find "$adm/personalizacoes-migracao" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    lista="$pasta/LISTA.txt"
    afirma "criou a pasta de migracao" test -d "$pasta"
    afirma "a pasta e so do root (700)" modo_e "$pasta" 700
    afirma "LISTA tem M do arquivo editado" grep -qxP 'M\tweb/server.js' "$lista"
    afirma "LISTA tem A do arquivo acrescentado" grep -qxP 'A\tweb/extra.js' "$lista"
    afirma "LISTA tem D do arquivo apagado" grep -qxP 'D\tweb/apagar-depois.js' "$lista"
    afirma "LISTA so tem as 3 linhas" igual 3 "$(grep -c . "$lista")"
    afirma "o patch tem a edicao" tem "$pasta/diff.patch" "+// editado pelo Admin"
    afirma "o tar abre e guarda o arquivo novo" bash -c "tar -tzf '$pasta/app-antes.tar.gz' | grep -q 'web/extra.js'"
    afirma "o tar guarda a edicao" bash -c "tar -xzOf '$pasta/app-antes.tar.gz' ./web/server.js | grep -q 'editado pelo Admin'"
    afirma "tem o LEIA.txt" test -s "$pasta/LEIA.txt"
    afirma "o PENDENTE existe" test -s "$adm/personalizacoes-migracao/PENDENTE"
    afirma "o aviso aparece na saida" tem "$SAIDA" "dgclaw personalizacoes levantar"
    afirma "o app voltou a ser igual ao oficial (editado)" bash -c "! grep -q 'editado pelo Admin' '$app/web/server.js'"
    afirma "o app voltou a ser igual ao oficial (acrescentado)" test ! -e "$app/web/extra.js"
    afirma "o app voltou a ser igual ao oficial (apagado)" test -f "$app/web/apagar-depois.js"
    limpar_cenario
}

caso_reinstalar_sem_diferenca_nao_cria_pasta_nem_pendente() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local adm="$RAIZ/opt/dgclaw/admin"
    afirma "o registro nasceu do modelo" test -s "$adm/PERSONALIZACOES.md"
    afirma "segunda instalacao" instalacao_basica
    afirma "terceira instalacao" instalacao_basica
    afirma "nenhuma pasta de migracao" test ! -e "$adm/personalizacoes-migracao"
    afirma "nenhum PENDENTE" test ! -e "$adm/personalizacoes-migracao/PENDENTE"
    limpar_cenario
}

caso_instalacao_anterior_ao_registro_deixa_pendente() {
    novo_cenario
    repo_git_falso
    # versao do programa sem docs/PERSONALIZAR.md (como as distribuidas antes desta funcionalidade)
    "${GIT_F[@]}" rm -q -f docs/PERSONALIZAR.md
    "${GIT_F[@]}" commit -q -m sem-doc
    afirma "primeira instalacao" instalacao_basica
    local adm="$RAIZ/opt/dgclaw/admin"
    rm -f "$adm/PERSONALIZACOES.md"
    afirma "segunda instalacao" instalacao_basica
    afirma "o PENDENTE existe" test -s "$adm/personalizacoes-migracao/PENDENTE"
    afirma "o PENDENTE diz o motivo" tem "$adm/personalizacoes-migracao/PENDENTE" "instalacao anterior ao registro de personalizacoes"
    afirma "sem diferenca no app nao cria pasta datada" test -z "$(find "$adm/personalizacoes-migracao" -mindepth 1 -type d)"
    afirma "o registro foi criado" test -s "$adm/PERSONALIZACOES.md"
    limpar_cenario
}

caso_registro_existente_nao_e_sobrescrito() {
    novo_cenario
    repo_git_falso
    mkdir -p "$RAIZ/opt/dgclaw/admin"
    printf '# meu registro\n## 2026-10-19 - Algo\n' >"$RAIZ/opt/dgclaw/admin/PERSONALIZACOES.md"
    afirma "instalacao" instalacao_basica
    afirma "o registro existente foi mantido" tem "$RAIZ/opt/dgclaw/admin/PERSONALIZACOES.md" "# meu registro"
    nega "e nao virou o modelo" tem "$RAIZ/opt/dgclaw/admin/PERSONALIZACOES.md" "Personalizações do meu DG Claw"
    limpar_cenario
}

caso_versao_sem_hash_guarda_copia_sem_base() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" env="$RAIZ/etc/dgclaw/dgclaw.env"
    sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=v1/; /^DGCLAW_COMMIT=/d' "$env"
    printf '// editado\n' >>"$app/web/server.js"
    # Simula a instalacao de antes do registro (zip de 17/10): o app ainda nao tinha o guia.
    rm -f "$app/docs/PERSONALIZAR.md"
    afirma "segunda instalacao" instalacao_basica
    local pasta
    pasta="$(find "$adm/personalizacoes-migracao" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    afirma "criou a pasta" test -d "$pasta"
    afirma "LISTA diz que nao ha base" tem "$pasta/LISTA.txt" "sem base de comparacao"
    nega "nao ha diff.patch" test -e "$pasta/diff.patch"
    afirma "o tar do app abre e tem a edicao" bash -c "tar -xzOf '$pasta/app-antes.tar.gz' ./web/server.js | grep -q editado"
    afirma "o PENDENTE existe" test -s "$adm/personalizacoes-migracao/PENDENTE"
    limpar_cenario
}

# sem_base: apaga o commit anotado no dgclaw.env (a instalacao seguinte nao tem com o que comparar).
sem_base() { sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=v1/; /^DGCLAW_COMMIT=/d' "$RAIZ/etc/dgclaw/dgclaw.env"; }


caso_sem_base_com_guia_guarda_copia_e_nao_acumula_copias_iguais() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" mig
    mig="$adm/personalizacoes-migracao"
    sem_base
    afirma "segunda instalacao" instalacao_basica
    afirma "sem base, mesmo com o guia, guarda uma copia" igual 1 "$(find "$mig" -mindepth 1 -maxdepth 1 -type d | wc -l)"
    local pasta; pasta="$(find "$mig" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    afirma "a copia tem a IMPRESSAO" test -s "$pasta/IMPRESSAO"
    afirma "a copia tem o tar" bash -c "tar -tzf '$pasta/app-antes.tar.gz' >/dev/null"
    afirma "o PENDENTE existe" test -s "$mig/PENDENTE"
    sem_base
    afirma "terceira instalacao (app igual)" instalacao_basica
    afirma "app igual: nao cria outra copia" igual 1 "$(find "$mig" -mindepth 1 -maxdepth 1 -type d | wc -l)"
    afirma "diz numa linha que e identico" tem "$SAIDA" "identico ao da ultima copia"
    printf '// mexido\n' >>"$app/web/server.js"
    sem_base
    afirma "quarta instalacao (app mudou)" instalacao_basica
    afirma "app diferente: cria outra copia" igual 2 "$(find "$mig" -mindepth 1 -maxdepth 1 -type d | wc -l)"
    limpar_cenario
}

caso_env_e_banco_nao_somem_sem_copia_mas_artefatos_regeneraveis_sim() {
    novo_cenario
    repo_git_falso
    # O .gitignore do repositorio ignora .env e *.db: isso NAO pode esconder o arquivo da copia.
    printf '.env\n*.db\nrunner/dist/\n' >"$FALSO/.gitignore"
    "${GIT_F[@]}" add -A
    "${GIT_F[@]}" commit -q -m gitignore
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" lista
    printf 'CHAVE=segredo\n' >"$app/.env"
    printf 'dados\n' >"$app/web/dados.db"
    mkdir -p "$app/runner/dist" "$app/web/__pycache__"
    printf 'js\n' >"$app/runner/dist/x.js"
    printf 'pyc\n' >"$app/web/__pycache__/a.pyc"
    printf 'pyc\n' >"$app/web/solto.pyc"
    afirma "segunda instalacao" instalacao_basica
    lista="$(find "$adm/personalizacoes-migracao" -mindepth 2 -maxdepth 2 -name LISTA.txt | head -n 1)"
    afirma "LISTA.txt existe" test -s "$lista"
    afirma ".env entra na lista" grep -qxP 'A\t\.env' "$lista"
    afirma "*.db entra na lista" grep -qxP 'A\tweb/dados.db' "$lista"
    nega "runner/dist nao entra" grep -q 'runner/dist' "$lista"
    nega "__pycache__ nao entra" grep -q '__pycache__' "$lista"
    nega "*.pyc nao entra" grep -q 'pyc' "$lista"
    afirma ".env esta no tar da copia" bash -c "tar -xzOf '$(dirname "$lista")/app-antes.tar.gz' ./.env | grep -q segredo"
    limpar_cenario
}

caso_permissao_e_link_trocado_sao_detectados() {
    novo_cenario
    repo_git_falso
    ln -s server.js "$FALSO/web/atalho"
    ln -s server.js "$FALSO/web/atalho2"
    "${GIT_F[@]}" add -A
    "${GIT_F[@]}" commit -q -m links
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" lista
    chmod +x "$app/web/package.json"
    ln -sfn outro-alvo.js "$app/web/atalho"
    rm -f "$app/web/atalho2"
    ln -s server.js "$app/web/novo-link"
    afirma "segunda instalacao" instalacao_basica
    lista="$(find "$adm/personalizacoes-migracao" -mindepth 2 -maxdepth 2 -name LISTA.txt | head -n 1)"
    afirma "a mudanca so de permissao e P" grep -qxP 'P\tweb/package.json' "$lista"
    afirma "link trocado e L" grep -qxP 'L\tweb/atalho' "$lista"
    afirma "link apagado e L" grep -qxP 'L\tweb/atalho2' "$lista"
    afirma "link novo e L" grep -qxP 'L\tweb/novo-link' "$lista"
    afirma "so essas 4 linhas" igual 4 "$(grep -c . "$lista")"
    afirma "o LEIA.txt explica as letras" tem "$(dirname "$lista")/LEIA.txt" "P  so a permissao mudou"
    afirma "o app voltou ao oficial (sem o +x)" test ! -x "$app/web/package.json"
    limpar_cenario
}

caso_comparacao_que_falha_guarda_copia_e_marca_pendente() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" pasta
    mkdir -p "$TMP/bin"
    printf '#!/bin/sh\ncase "$*" in *-rlpcni*) echo "rsync: falha de mentira" >&2; exit 23 ;; esac\nexec /usr/bin/rsync "$@"\n' >"$TMP/bin/rsync"
    chmod +x "$TMP/bin/rsync"
    printf '// editado\n' >>"$app/web/server.js"
    EXTRA_ENV=("PATH=$TMP/bin:$AQUI/stubs:/usr/bin:/bin")
    afirma "segunda instalacao (comparacao falha)" instalacao_basica
    pasta="$(find "$adm/personalizacoes-migracao" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    afirma "guardou a copia" test -s "$pasta/app-antes.tar.gz"
    afirma "a LISTA diz que nao deu para comparar" tem "$pasta/LISTA.txt" "nao deu para comparar"
    afirma "o PENDENTE existe" test -s "$adm/personalizacoes-migracao/PENDENTE"
    afirma "o aviso cita o codigo do rsync" tem "$SAIDA" "codigo 23"
    nega "nao ha diff.patch" test -e "$pasta/diff.patch"
    limpar_cenario
}

caso_link_quebrado_no_app_nao_trava_a_reinstalacao() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    local app="$RAIZ/opt/dgclaw/app" adm="$RAIZ/opt/dgclaw/admin" pasta
    ln -s /nao/existe/mesmo "$app/web/quebrado"
    printf '// editado\n' >>"$app/web/server.js"
    afirma "segunda instalacao termina" instalacao_basica
    pasta="$(find "$adm/personalizacoes-migracao" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    afirma "o tar guardou o link quebrado" bash -c "tar -tzf '$pasta/app-antes.tar.gz' | grep -q 'web/quebrado'"
    afirma "o link quebrado esta na LISTA como L" grep -qxP 'L\tweb/quebrado' "$pasta/LISTA.txt"
    afirma "o patch tem a edicao do arquivo regular" tem "$pasta/diff.patch" "+// editado"
    nega "o patch nao fala do link" tem "$pasta/diff.patch" "quebrado"
    limpar_cenario
}

caso_ensaio_nao_grava_pasta_de_migracao() {
    novo_cenario
    repo_git_falso
    afirma "primeira instalacao" instalacao_basica
    printf '// editado\n' >>"$RAIZ/opt/dgclaw/app/web/server.js"
    afirma "ensaio" instalacao_basica --ensaio
    afirma "o ensaio anuncia a copia" tem "$SAIDA" "guardaria uma copia"
    afirma "nenhuma pasta de migracao" test ! -e "$RAIZ/opt/dgclaw/admin/personalizacoes-migracao"
    afirma "a edicao continua no app" tem "$RAIZ/opt/dgclaw/app/web/server.js" "// editado"
    limpar_cenario
}

caso_unidade_do_web_endurecida_com_motivos_das_que_ficaram_de_fora() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    local s="$RAIZ/etc/systemd/system/dgclaw-web.service" d
    afirma "unidade do web existe" test -f "$s"
    for d in ProtectSystem=full ReadWritePaths=-/etc/dgclaw PrivateTmp=yes ProtectKernelModules=yes \
        ProtectKernelLogs=yes RestrictSUIDSGID=yes RestrictRealtime=yes LockPersonality=yes \
        SystemCallArchitectures=native; do
        afirma "web com $d" grep -qxF -- "$d" "$s"
    done
    # As diretivas que quebrariam podman exec, sudo no container ou o Node nao podem entrar.
    for d in NoNewPrivileges ProtectSystem=strict ProtectHome PrivateDevices ProtectKernelTunables \
        ProtectControlGroups ProtectClock ProtectHostname RestrictNamespaces RestrictAddressFamilies \
        CapabilityBoundingSet MemoryDenyWriteExecute UMask; do
        nega "web sem $d ativo" grep -qE "^${d}[=]?" "$s"
        afirma "web explica por que $d ficou de fora" grep -qE "^# .*${d%%=*}.* fica(m)? de fora" "$s"
    done
    # Cada caminho de gravacao do Web fora de /etc precisa continuar gravavel: ProtectSystem=full
    # so deixa /usr, /boot e /etc somente leitura, e o unico caminho ali dentro e /etc/dgclaw.
    afirma "dados do web fora das pastas protegidas" bash -c "grep -q '^Environment=DGCLAW_WEB_DATA=/var/lib/dgclaw/web$' '$s'"
    afirma "web.env em /etc/dgclaw coberto" bash -c "grep -q '^Environment=DGCLAW_WEB_ENV=/etc/dgclaw/web.env$' '$s' && grep -q '^ReadWritePaths=-/etc/dgclaw$' '$s'"
    if command -v systemd-analyze >/dev/null 2>&1; then
        local v="$TMP/verify"
        mkdir -p "$v" && sed 's#^ExecStart=.*#ExecStart=/bin/true#;s#^WorkingDirectory=.*#WorkingDirectory=/#;/^EnvironmentFile=/d' "$s" >"$v/dgclaw-web.service"
        afirma "systemd-analyze verify aceita a unidade" bash -c "! systemd-analyze verify '$v/dgclaw-web.service' 2>&1 | grep 'dgclaw-web' | grep -iE 'unknown (key|section)|bad|invalid|failed to parse'"
    fi
}

caso_instalacao_padrao_sem_tunel_continua_igual() {
    novo_cenario
    afirma "instala" instalacao_basica
    nega "Caddyfile sem tls internal" tem "$RAIZ/etc/caddy/Caddyfile" "tls internal"
    nega "dgclaw.env sem o modo de tunel" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_ATRAS_DE_TUNEL"
    afirma "ufw liberou a 80" tem "$STUB_LOG" "ufw allow 80/tcp"
    afirma "ufw liberou a 443" tem "$STUB_LOG" "ufw allow 443/tcp"
    afirma "usou o IP publico" tem "$STUB_LOG" "curl"
    nega "a mensagem final nao fala de tunel" tem "$SAIDA" "Atras de tunel"
    limpar_cenario
}

caso_tunel_sem_dominio_falha_com_mensagem() {
    novo_cenario
    nega "tunel sem dominio recusa" instalacao_basica --atras-de-tunel
    afirma "diz que falta o dominio" tem "$SAIDA" "precisa de um dominio"
    afirma "mostra o exemplo do comando" tem "$SAIDA" "--dominio painel.exemplo.com --atras-de-tunel"
    nega "nao gravou o dgclaw.env" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_tunel_com_dominio_usa_certificado_interno_e_nao_abre_80_443() {
    novo_cenario
    afirma "instala" instalacao_basica --dominio x.exemplo.org --atras-de-tunel
    local e="$RAIZ/etc/dgclaw/dgclaw.env" cf="$RAIZ/etc/caddy/Caddyfile"
    afirma "grava o modo de tunel" tem "$e" "DGCLAW_ATRAS_DE_TUNEL=1"
    afirma "grava o dominio" tem "$e" "DGCLAW_DOMINIO=x.exemplo.org"
    afirma "Caddyfile com o dominio" tem "$cf" "x.exemplo.org {"
    afirma "Caddyfile com tls internal" tem "$cf" "tls internal"
    afirma "Caddyfile continua com o proxy" tem "$cf" "reverse_proxy 127.0.0.1:8300"
    afirma "ufw liberou a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    nega "ufw nao liberou a 80" tem "$STUB_LOG" "ufw allow 80/tcp"
    nega "ufw nao liberou a 443" tem "$STUB_LOG" "ufw allow 443/tcp"
    nega "nao consultou o IP publico" grep -qE '^curl .*(ipify|ifconfig)' "$STUB_LOG"
    nega "nao consultou o DNS publico" grep -q '^dig ' "$STUB_LOG"
    afirma "testou o HTTPS local com -k" grep -qE '^curl .*-k .*--resolve x.exemplo.org:443:127.0.0.1' "$STUB_LOG"
    afirma "mensagem final cita o tunel" tem "$SAIDA" "https://127.0.0.1:443"
    afirma "mensagem final cita o nome do servidor de origem" tem "$SAIDA" "nome do servidor de origem igual a x.exemplo.org"
    limpar_cenario
}

caso_tunel_sobrevive_a_reinstalacao_e_preserva_linha_alheia() {
    novo_cenario
    afirma "primeira instalacao" instalacao_basica --dominio x.exemplo.org --atras-de-tunel
    printf 'LINHA_DA_MARTA=oi\n' >>"$RAIZ/etc/dgclaw/dgclaw.env"
    : >"$STUB_LOG"
    afirma "reinstala sem a opcao" instalar "" --usuario maria --provedor claude
    local e="$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "mantem o modo de tunel" tem "$e" "DGCLAW_ATRAS_DE_TUNEL=1"
    afirma "mantem o dominio" tem "$e" "DGCLAW_DOMINIO=x.exemplo.org"
    afirma "a linha alheia sobreviveu" tem "$e" "LINHA_DA_MARTA=oi"
    afirma "Caddyfile segue com tls internal" tem "$RAIZ/etc/caddy/Caddyfile" "tls internal"
    nega "segue sem abrir a 443" tem "$STUB_LOG" "ufw allow 443/tcp"
    # --sem-tunel desliga, e a 80/443 voltam
    afirma "reinstala com --sem-tunel" instalar "" --usuario maria --provedor claude --sem-tunel
    afirma "modo de tunel desligado no env" tem "$e" "DGCLAW_ATRAS_DE_TUNEL=0"
    nega "Caddyfile sem tls internal" tem "$RAIZ/etc/caddy/Caddyfile" "tls internal"
    afirma "ufw liberou a 443" tem "$STUB_LOG" "ufw allow 443/tcp"
    afirma "a linha alheia ainda sobreviveu" tem "$e" "LINHA_DA_MARTA=oi"
    limpar_cenario
}

caso_firewall_libera_a_porta_real_do_ssh() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=2222)
    afirma "instala com sshd na 2222" instalacao_basica
    afirma "ufw liberou a 2222" tem "$STUB_LOG" "ufw allow 2222/tcp"
    nega "ufw nao liberou a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    afirma "o aviso cita a 2222" tem "$SAIDA" "porta do SSH (2222)"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_SSHD_PORTAS=22 2222")
    afirma "instala com sshd na 22 e na 2222" instalacao_basica
    afirma "ufw liberou a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    afirma "ufw liberou a 2222" tem "$STUB_LOG" "ufw allow 2222/tcp"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=)
    afirma "instala com sshd sem dizer porta" instalacao_basica
    afirma "cai para a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_SSHD_PORTAS=0 99999 abc 2200")
    afirma "instala com portas invalidas na saida" instalacao_basica
    afirma "so a valida passa ao ufw" tem "$STUB_LOG" "ufw allow 2200/tcp"
    nega "porta invalida nao vai ao ufw" tem "$STUB_LOG" "ufw allow 99999/tcp"
    limpar_cenario
}

caso_cpu_sem_sse4_2_falha_com_mensagem() {
    novo_cenario
    mkdir -p "$RAIZ/proc"
    printf 'processor\t: 0\nflags\t\t: fpu vme sse sse2 ssse3 sse4_1 popcnt\n' >"$RAIZ/proc/cpuinfo"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=x86_64)
    nega "CPU sem SSE4.2 recusa" instalacao_basica
    afirma "explica o recurso que falta" tem "$SAIDA" "SSE4.2"
    afirma "diz o que fazer no hipervisor" tem "$SAIDA" "Type = host"
    limpar_cenario
    novo_cenario
    mkdir -p "$RAIZ/proc"
    printf 'processor\t: 0\nflags\t\t: fpu sse4_1 sse4_2 popcnt\n' >"$RAIZ/proc/cpuinfo"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=x86_64)
    afirma "CPU com SSE4.2 passa" instalacao_basica
    limpar_cenario
    novo_cenario
    mkdir -p "$RAIZ/proc"
    printf 'processor\t: 0\nflags\t\t: fpu sse2\n' >"$RAIZ/proc/cpuinfo"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=aarch64)
    afirma "fora do x86_64 nao confere" instalacao_basica
    limpar_cenario
}

caso_claude_ausente_com_sudo_cita_o_caminho_do_root() {
    novo_cenario
    esconder_claude
    EXTRA_ENV=(SUDO_USER=maria)
    nega "sem claude a instalacao falha" instalacao_basica
    afirma "cita o CLAUDE_INSTALL_ALLOW_SUDO" tem "$SAIDA" "CLAUDE_INSTALL_ALLOW_SUDO=1"
    afirma "cita o sudo -i" tem "$SAIDA" "sudo -i"
    limpar_cenario
}

# proc_falso <pid> <uid> <exe> [ppid=1]: um processo de mentira em $RAIZ/proc (so o status e o exe).
proc_falso() {
    mkdir -p "$RAIZ/proc/$1"
    printf 'Name:\tqualquer\nPPid:\t%s\nUid:\t%s\t%s\t%s\t%s\n' "${4:-1}" "$2" "$2" "$2" "$2" >"$RAIZ/proc/$1/status"
    ln -sfn "$3" "$RAIZ/proc/$1/exe"
}

# sock_falso <pid> <fd> <inode>: o fd do processo de mentira apontando para um socket.
sock_falso() {
    mkdir -p "$RAIZ/proc/$1/fd"
    ln -sfn "socket:[$3]" "$RAIZ/proc/$1/fd/$2"
}
# tcp_falso <tcp|tcp6> <HEXPORTA> <estado> <inode>: acrescenta uma linha a $RAIZ/proc/net/<tabela>.
tcp_falso() {
    mkdir -p "$RAIZ/proc/net"
    [ -s "$RAIZ/proc/net/$1" ] || printf '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' >"$RAIZ/proc/net/$1"
    printf '   0: 00000000:%s 00000000:0000 %s 00000000:00000000 00:00000000 00000000     0        0 %s 1 0000000000000000 100 0 0 10 0\n' "$2" "$3" "$4" >>"$RAIZ/proc/net/$1"
}

caso_firewall_uniao_de_fontes_do_ssh() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=2222 DGCLAW_STUB_SSHD_LISTEN=0.0.0.1:22)
    afirma "instala (Port 2222 + ListenAddress :22)" instalacao_basica
    afirma "libera a 22 do listenaddress" tem "$STUB_LOG" "ufw allow 22/tcp"
    afirma "libera a 2222 do port" tem "$STUB_LOG" "ufw allow 2222/tcp"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=2222 "DGCLAW_STUB_SSHD_LISTEN=[::]:2300 10.0.0.5 [::1]")
    afirma "instala (listenaddress com colchetes e sem porta)" instalacao_basica
    afirma "libera a 2300 de [::]:2300" tem "$STUB_LOG" "ufw allow 2300/tcp"
    nega "sem porta explicita nao acrescenta a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    limpar_cenario
    novo_cenario
    proc_falso 10 0 /usr/sbin/sshd 1
    proc_falso 12 0 /usr/lib/openssh/sshd-session 10
    proc_falso 13 0 /usr/sbin/sshd 500
    proc_falso 14 0 /usr/sbin/sshd 500
    sock_falso 10 4 7001; tcp_falso tcp 08AE 0A 7001   # 08AE = 2222, daemon com PPid 1
    sock_falso 12 4 7002; tcp_falso tcp 1538 0A 7002   # 1538 = 5432, ssh -R de uma sessao
    sock_falso 13 4 7003; tcp_falso tcp 1F90 0A 7003   # 1F90 = 8080, filho sshd (PPid 500)
    sock_falso 10 5 7004; tcp_falso tcp 1538 01 7004   # 5432 ESTABLISHED aceita no encaminhamento
    sock_falso 14 4 7005; tcp_falso tcp 2328 0A 7005   # 2328 = 9000, MainPID do servico
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS= DGCLAW_STUB_MAINPID=14)
    afirma "instala (daemon, sessao e encaminhamentos)" instalacao_basica
    afirma "libera a porta do daemon sshd (PPid 1)" tem "$STUB_LOG" "ufw allow 2222/tcp"
    afirma "libera a do MainPID do servico mesmo com PPid diferente de 1" tem "$STUB_LOG" "ufw allow 9000/tcp"
    nega "LISTEN de sshd-session (ssh -R) nao vira regra" tem "$STUB_LOG" "ufw allow 5432/tcp"
    nega "filho sshd que nao e daemon nem MainPID nao vira regra" tem "$STUB_LOG" "ufw allow 8080/tcp"
    limpar_cenario
    novo_cenario
    proc_falso 10 0 /usr/sbin/sshd 1
    sock_falso 10 4 7011; tcp_falso tcp 1538 01 7011   # so ESTABLISHED na 5432
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=2222)
    afirma "instala (so conexao estabelecida do sshd)" instalacao_basica
    nega "conexao ESTABLISHED nao vira regra" tem "$STUB_LOG" "ufw allow 5432/tcp"
    afirma "libera a do sshd -T" tem "$STUB_LOG" "ufw allow 2222/tcp"
    limpar_cenario
    novo_cenario
    proc_falso 1 0 /usr/sbin/sshd
    proc_falso 2 0 /usr/bin/node
    sock_falso 1 3 7101
    sock_falso 2 3 7102
    tcp_falso tcp 0960 0A 7101   # 0960 = 2400, LISTEN
    tcp_falso tcp 205C 0A 7102   # 205C = 8284, de outro processo
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=)
    afirma "instala (sshd em escuta so pelo /proc)" instalacao_basica
    afirma "libera a porta em escuta do sshd" tem "$STUB_LOG" "ufw allow 2400/tcp"
    nega "nao libera a de outro processo" tem "$STUB_LOG" "ufw allow 8284/tcp"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS= DGCLAW_STUB_ATIVOS=ssh.socket "DGCLAW_STUB_SOCKET_LISTEN=[::]:2500 (Stream)")
    afirma "instala (ativacao por socket)" instalacao_basica
    afirma "libera a porta do ssh.socket ativo" tem "$STUB_LOG" "ufw allow 2500/tcp"
    limpar_cenario
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS= "DGCLAW_STUB_SOCKET_LISTEN=[::]:2500 (Stream)")
    afirma "instala (socket inativo, nada em lugar nenhum)" instalacao_basica
    afirma "tudo vazio cai para a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    nega "socket inativo nao conta" tem "$STUB_LOG" "ufw allow 2500/tcp"
    limpar_cenario
}

caso_tunel_caddy_so_no_loopback_com_ip_do_cliente() {
    novo_cenario
    afirma "instala em modo tunel" instalacao_basica --dominio x.exemplo.org --atras-de-tunel
    local cf="$RAIZ/etc/caddy/Caddyfile"
    afirma "bind so no loopback" tem "$cf" "bind 127.0.0.1"
    afirma "repassa o IP do cliente no X-Forwarded-For" tem "$cf" "header_up X-Forwarded-For {http.request.header.Cf-Connecting-IP}"
    afirma "so confia quando o cabecalho vem" tem "$cf" "@tunel header Cf-Connecting-IP *"
    limpar_cenario
    novo_cenario
    afirma "instala no modo padrao" instalacao_basica
    nega "padrao sem bind" tem "$RAIZ/etc/caddy/Caddyfile" "bind "
    nega "padrao sem header_up" tem "$RAIZ/etc/caddy/Caddyfile" "header_up"
    limpar_cenario
}

caso_cpu_sem_sse4_2_so_bloqueia_quem_usa_claude() {
    novo_cenario
    mkdir -p "$RAIZ/proc"
    printf 'flags\t\t: fpu sse2\n' >"$RAIZ/proc/cpuinfo"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=x86_64)
    nega "claude sem sse4_2 falha" instalar "$PAINEL_PW" --usuario maria --provedor claude
    afirma "explica o SSE4.2" tem "$SAIDA" "SSE4.2"
    limpar_cenario
    novo_cenario
    mkdir -p "$RAIZ/proc"
    printf 'flags\t\t: fpu sse2\n' >"$RAIZ/proc/cpuinfo"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=x86_64)
    afirma "codex sem sse4_2 instala" instalar "$PAINEL_PW" --usuario maria --provedor codex
    afirma "avisa que o Claude Code nao roda" tem "$SAIDA" "o Claude Code nao roda aqui"
    limpar_cenario
    novo_cenario
    mkdir -p "$RAIZ/proc" "$RAIZ/etc/dgclaw"
    printf 'flags\t\t: fpu sse2\n' >"$RAIZ/proc/cpuinfo"
    printf 'DGCLAW_PROVEDOR_ADMIN=codex\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    EXTRA_ENV=(DGCLAW_ARQUITETURA=x86_64)
    afirma "reinstalar com provedor codex gravado passa" instalar "$PAINEL_PW" --usuario maria
    limpar_cenario
}

caso_firewall_nao_confia_no_nome_do_processo() {
    novo_cenario
    proc_falso 20 65534 /tmp/x
    proc_falso 21 0 /usr/bin/python3
    sock_falso 20 3 7201; tcp_falso tcp A1F8 0A 7201   # 41464
    sock_falso 21 3 7202; tcp_falso tcp A410 0A 7202   # 42000
    sock_falso 22 3 7203; tcp_falso tcp A7F8 0A 7203   # 43000, pid 22 sem status/exe
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=)
    afirma "instala com processos que nao sao o sshd" instalacao_basica
    nega "uid 65534 com exe /tmp/x nao vira regra" tem "$STUB_LOG" "ufw allow 41464/tcp"
    nega "uid 0 com exe python3 nao vira regra" tem "$STUB_LOG" "ufw allow 42000/tcp"
    nega "pid sem status e exe nao vira regra" tem "$STUB_LOG" "ufw allow 43000/tcp"
    afirma "sem nada confiavel cai para a 22" tem "$STUB_LOG" "ufw allow 22/tcp"
    limpar_cenario
}

caso_firewall_ataque_do_nome_com_pid_e_estados_e_tcp6() {
    novo_cenario
    # sshd real na 22; o atacante (uid 1000) se chama "pid=1398" e escuta na 45955 (B383)
    proc_falso 1398 0 /usr/sbin/sshd
    sock_falso 1398 3 7301; tcp_falso tcp 0016 0A 7301
    proc_falso 4182 1000 /home/atacante/escuta
    printf 'pid=1398\n' >"$RAIZ/proc/4182/comm"
    sock_falso 4182 3 7302; tcp_falso tcp B383 0A 7302
    # socket do sshd em TIME_WAIT (06) na 3333 (0D05): nao conta
    sock_falso 1398 4 7303; tcp_falso tcp 0D05 06 7303
    # tcp6 com porta 2600 (0A28), LISTEN, do sshd real
    sock_falso 1398 5 7304; tcp_falso tcp6 0A28 0A 7304
    EXTRA_ENV=(DGCLAW_STUB_SSHD_PORTAS=)
    afirma "instala" instalacao_basica
    afirma "libera a 22 do sshd real" tem "$STUB_LOG" "ufw allow 22/tcp"
    nega "porta do atacante com nome pid=1398 nao entra" tem "$STUB_LOG" "ufw allow 45955/tcp"
    nega "socket em TIME_WAIT nao entra" tem "$STUB_LOG" "ufw allow 3333/tcp"
    afirma "porta do tcp6 entra" tem "$STUB_LOG" "ufw allow 2600/tcp"
    limpar_cenario
}

caso_rede_containers_grava_o_arquivo_do_netavark() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    local conf="$RAIZ/etc/containers/containers.conf.d/50-dgclaw-firewall-iptables.conf"
    afirma "o arquivo existe" test -f "$conf"
    afirma "traz o driver iptables" tem "$conf" 'firewall_driver = "iptables"'
    afirma "traz a secao network" tem "$conf" '[network]'
    afirma "rodar de novo termina com sucesso" instalacao_basica
    igual "$(contar "$conf" 'firewall_driver')" 1 || { echo "      FALHOU: o arquivo foi duplicado ao reinstalar"; FALHAS=$((FALHAS + 1)); }
    nega "sem a tabela netavark, nada de nft delete" tem "$STUB_LOG" "nft delete"
}

caso_rede_containers_nao_sobrescreve_arquivo_alheio() {
    novo_cenario
    local dir="$RAIZ/etc/containers/containers.conf.d"
    mkdir -p "$dir"
    printf '# minha config\n[network]\nfirewall_driver = "nftables"\n' >"$dir/50-dgclaw-firewall-iptables.conf"
    printf '[network]\nfirewall_driver = "nftables"\n' >"$dir/10-meu.conf"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "o conteudo alheio sobreviveu" tem "$dir/50-dgclaw-firewall-iptables.conf" '# minha config'
    nega "o arquivo nao ganhou o driver iptables" tem "$dir/50-dgclaw-firewall-iptables.conf" '"iptables"'
    afirma "avisa do arquivo existente" tem "$SAIDA" "ja existe com outro conteudo"
    afirma "avisa do outro arquivo com driver diferente" tem "$SAIDA" "/etc/containers/containers.conf.d/10-meu.conf"
    afirma "o outro arquivo continua igual" tem "$dir/10-meu.conf" 'firewall_driver = "nftables"'
}

caso_rede_containers_nao_grava_se_o_dono_ja_define_o_driver() {
    novo_cenario
    local dir="$RAIZ/etc/containers/containers.conf.d" conf
    conf="$dir/50-dgclaw-firewall-iptables.conf"
    mkdir -p "$dir" "$RAIZ/usr/share/containers"
    printf '[network]\nfirewall_driver = "nftables"\n' >"$RAIZ/usr/share/containers/containers.conf"
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "nao gravou o meu arquivo" test -e "$conf"
    afirma "avisa do driver divergente e do arquivo" tem "$SAIDA" "/usr/share/containers/containers.conf:2 (firewall_driver = \"nftables\")"
    limpar_cenario

    novo_cenario
    mkdir -p "$RAIZ/etc/containers"
    printf '[network]\nfirewall_driver="iptables"\n' >"$RAIZ/etc/containers/containers.conf"
    afirma "a instalacao com driver iptables do dono termina com sucesso" instalacao_basica
    nega "nao gravou o meu arquivo (o dono ja usa iptables)" test -e "$RAIZ/etc/containers/containers.conf.d/50-dgclaw-firewall-iptables.conf"
    afirma "diz que ja e iptables" tem "$SAIDA" "firewall_driver ja e iptables"
}

caso_rede_containers_apaga_tabela_netavark_so_com_tudo_parado() {
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1" "DGCLAW_STUB_PS=dgclaw-ana exited\nlixo created")
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apagou a tabela (so exited e created)" tem "$STUB_LOG" "nft delete table inet netavark"
    afirma "informa que apagou" tem "$SAIDA" "apaguei a tabela inet netavark"
    limpar_cenario

    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1")
    afirma "lista vazia termina com sucesso" instalacao_basica
    afirma "lista vazia tambem apaga" tem "$STUB_LOG" "nft delete table inet netavark"
}

caso_rede_containers_preserva_tabela_com_container_ativo() {
    local estado
    for estado in running paused stopping restarting unknown; do
        novo_cenario
        EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1" "DGCLAW_STUB_PS=dgclaw-ana exited\ndgclaw-beto $estado\noutro-servico running")
        afirma "estado $estado: a instalacao termina com sucesso" instalacao_basica
        nega "estado $estado: a tabela fica" tem "$STUB_LOG" "nft delete"
        afirma "estado $estado: manda parar o agente" tem "$SAIDA" "sudo dgclaw agente parar <slug>"
        afirma "estado $estado: lista o agente que nao esta parado" tem "$SAIDA" "dgclaw-beto"
        afirma "estado $estado: manda rodar o install.sh" tem "$SAIDA" "rode sudo ./install.sh de novo"
        afirma "estado $estado: manda iniciar de novo" tem "$SAIDA" "sudo dgclaw agente iniciar <slug>"
        afirma "estado $estado: container de fora tambem precisa parar" tem "$SAIDA" "nao sao do DG Claw tambem precisam estar parados"
        limpar_cenario
    done
}

caso_rede_containers_driver_do_dono_nao_iptables_preserva_a_tabela() {
    # Com o driver efetivo em nftables, a tabela e a rede viva dos containers: nem a lista e consultada.
    novo_cenario
    mkdir -p "$RAIZ/usr/share/containers"
    printf '[network]\nfirewall_driver = "nftables"\n' >"$RAIZ/usr/share/containers/containers.conf"
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1")
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "a tabela fica" tem "$STUB_LOG" "nft delete"
    nega "nem lista os containers para migrar" tem "$STUB_LOG" "podman ps"
    limpar_cenario

    novo_cenario
    mkdir -p "$RAIZ/etc/containers/containers.conf.d"
    printf '# meu\n' >"$RAIZ/etc/containers/containers.conf.d/50-dgclaw-firewall-iptables.conf"
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1")
    afirma "arquivo nosso com outro conteudo: termina com sucesso" instalacao_basica
    nega "arquivo nosso com outro conteudo: a tabela fica" tem "$STUB_LOG" "nft delete"
}

caso_rede_containers_podman_falhando_preserva_a_tabela() {
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1" "DGCLAW_STUB_PS_FALHA=1")
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "a tabela fica" tem "$STUB_LOG" "nft delete"
    afirma "avisa com o erro do podman" tem "$SAIDA" "podman: erro simulado"
}

caso_rede_containers_ensaio_nao_muda_nada() {
    novo_cenario
    EXTRA_ENV=("DGCLAW_STUB_NFT_NETAVARK=1")
    afirma "o ensaio termina com sucesso" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    nega "o ensaio nao gravou o arquivo" test -e "$RAIZ/etc/containers"
    nega "o ensaio nao apagou a tabela" tem "$STUB_LOG" "nft delete"
    afirma "mostra que apagaria" tem "$SAIDA" "[ensaio] nft delete table inet netavark"
}

# Roda o lib/firewall.sh de verdade contra o iptables de mentira (que guarda cadeias e regras em
# arquivos). Devolve o estado em $TMP/estado/ipt-regras.
rodar_firewall_falso() {
    env -i "HOME=$TMP" "PATH=$AQUI/stubs:/usr/bin:/bin" "DGCLAW_RAIZ=$RAIZ" "DGCLAW_STUB_LOG=$STUB_LOG" "DGCLAW_STUB_ESTADO=$TMP/estado" \
        ${EXTRA_ENV[@]+"${EXTRA_ENV[@]}"} "DGCLAW_FIREWALL_TRAVA=$TMP/firewall.lock" "DGCLAW_FIREWALL_TRAVA_ESPERA=${FW_ESPERA:-120}" \
        bash "$REPO/lib/firewall.sh" >"$SAIDA" 2>&1
}

caso_firewall_cerca_do_host_tambem_no_mangle_input() {
    novo_cenario
    local regras="$TMP/estado/ipt-regras"
    mkdir -p "$TMP/estado"
    # O netavark empurrando o proprio salto para o topo do INPUT da filter antes de a cerca rodar.
    printf '|INPUT| -j NETAVARK_INPUT\n' >"$regras"
    afirma "o firewall termina com sucesso" rodar_firewall_falso
    afirma "mangle INPUT salta para DGCLAW_HOST" tem "$regras" "|mangle/INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST"
    afirma "mangle DGCLAW_HOST aceita o que ja estava estabelecido" tem "$regras" "|mangle/DGCLAW_HOST| -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
    afirma "mangle DGCLAW_HOST derruba o resto" tem "$regras" "|mangle/DGCLAW_HOST| -j DROP"
    afirma "a filter continua como segunda trava" tem "$regras" "|INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST"
    afirma "na filter o salto fica antes do NETAVARK_INPUT" bash -c "grep '^|INPUT|' '$regras' | head -n 1 | grep -q 'DGCLAW_HOST'"
    rodar_firewall_falso
    igual "$(contar "$regras" '|mangle/INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST')" 1 || { echo "      FALHOU: salto do mangle duplicado ao reaplicar"; FALHAS=$((FALHAS + 1)); }
    igual "$(contar "$regras" '|mangle/DGCLAW_HOST| -j DROP')" 1 || { echo "      FALHOU: DROP do mangle duplicado ao reaplicar"; FALHAS=$((FALHAS + 1)); }
}

caso_firewall_troca_de_cadeia_sem_janela() {
    novo_cenario
    local regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias" viol="$TMP/estado/violacoes"
    mkdir -p "$TMP/estado"
    afirma "a primeira aplicacao termina com sucesso" rodar_firewall_falso
    afirma "a segunda aplicacao (a troca) termina com sucesso" rodar_firewall_falso
    nega "nenhum -F/-X em cadeia com salto e nenhum salto para cadeia sem DROP/RETURN final" test -s "$viol"
    nega "nao sobrou cadeia _NOVA" tem "$cadeias" "_NOVA"
    nega "nao sobrou regra apontando para _NOVA" tem "$regras" "_NOVA"
    local t pre
    for t in mangle filter; do
        pre=""; [ "$t" = mangle ] && pre="mangle/"
        igual "$(contar "$regras" "|${pre}FORWARD| -s 10.89.0.0/16 -j DGCLAW_EGRESS")" 1 || { echo "      FALHOU: $t: salto do EGRESS nao e unico"; FALHAS=$((FALHAS + 1)); }
        afirma "$t: EGRESS termina em RETURN" tem "$regras" "|${pre}DGCLAW_EGRESS| -j RETURN"
        afirma "$t: o salto do EGRESS e a primeira regra do FORWARD" bash -c "grep '^|${pre}FORWARD|' '$regras' | head -n 1 | grep -q 'DGCLAW_EGRESS'"
        afirma "$t: o salto do HOST e a primeira regra do INPUT" bash -c "grep '^|${pre}INPUT|' '$regras' | head -n 1 | grep -q 'DGCLAW_HOST'"
        afirma "$t: HOST termina em DROP" tem "$regras" "|${pre}DGCLAW_HOST| -j DROP"
    done
    local antes depois
    antes="$(cat "$regras")"
    rodar_firewall_falso
    depois="$(cat "$regras")"
    igual "$antes" "$depois" || { echo "      FALHOU: reaplicar mudou o estado final"; FALHAS=$((FALHAS + 1)); }
    nega "a terceira aplicacao tambem sem violacao" test -s "$viol"
}

caso_firewall_limpa_nova_sobrada_de_execucao_interrompida() {
    novo_cenario
    local regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias" viol="$TMP/estado/violacoes"
    mkdir -p "$TMP/estado"
    afirma "a primeira aplicacao termina com sucesso" rodar_firewall_falso
    # execucao interrompida no meio: sobrou DGCLAW_HOST_NOVA (ja com salto) e DGCLAW_EGRESS_NOVA (vazia)
    printf 'DGCLAW_HOST_NOVA\nDGCLAW_EGRESS_NOVA\n' >>"$cadeias"
    printf '|DGCLAW_HOST_NOVA| -j DROP\n|INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST_NOVA\n' >>"$regras"
    afirma "a aplicacao seguinte termina com sucesso" rodar_firewall_falso
    nega "nao sobrou _NOVA nas cadeias" tem "$cadeias" "_NOVA"
    nega "nao sobrou regra com _NOVA" tem "$regras" "_NOVA"
    nega "sem violacao" test -s "$viol"
    afirma "a cerca em uso continua montada" tem "$regras" "|mangle/DGCLAW_HOST| -j DROP"
}

caso_rede_containers_entende_toml_do_dono() {
    local conf nosso caso
    local casos=(
        "aspas simples nftables|[network]\nfirewall_driver = 'nftables'\n|grava=nao|avisa=sim"
        "chave entre aspas|[network]\n\"firewall_driver\" = \"nftables\"\n|grava=nao|avisa=sim"
        "valor nao identificado|[network]\nfirewall_driver = \$VALOR\n|grava=nao|avisa=sim"
        "iptables com aspas simples|[network]\nfirewall_driver = 'iptables'\n|grava=nao|avisa=nao"
        "linha comentada|[network]\n# firewall_driver = \"nftables\"\n|grava=sim|avisa=nao"
    )
    for caso in "${casos[@]}"; do
        novo_cenario
        conf="$RAIZ/etc/containers/containers.conf"
        nosso="$RAIZ/etc/containers/containers.conf.d/50-dgclaw-firewall-iptables.conf"
        mkdir -p "$RAIZ/etc/containers"
        printf '%b' "$(cut -d'|' -f2 <<<"$caso")" >"$conf"
        afirma "$(cut -d'|' -f1 <<<"$caso"): a instalacao termina com sucesso" instalacao_basica
        case "$caso" in
            *grava=nao*) nega "$(cut -d'|' -f1 <<<"$caso"): nao grava o nosso" test -e "$nosso" ;;
            *) afirma "$(cut -d'|' -f1 <<<"$caso"): grava o nosso" test -e "$nosso" ;;
        esac
        case "$caso" in
            *avisa=sim*)
                afirma "$(cut -d'|' -f1 <<<"$caso"): avisa citando arquivo e linha" tem "$SAIDA" "/etc/containers/containers.conf:2 (" ;;
            *) nega "$(cut -d'|' -f1 <<<"$caso"): nao avisa de driver divergente" tem "$SAIDA" "firewall_driver ja definido por voce" ;;
        esac
        afirma "$(cut -d'|' -f1 <<<"$caso"): o arquivo do dono sobreviveu" test -s "$conf"
        limpar_cenario
    done
}

# estado_interrompido <prefixo-da-tabela> <cadeia> <origem> <etapa 1..6>: a partir de uma cerca
# completa no estado falso, reproduz uma troca interrompida logo depois da etapa:
# 1 _NOVA criada vazia, 2 _NOVA preenchida, 3 salto para a _NOVA inserido (o antigo ainda la),
# 4 saltos antigos removidos, 5 antiga com -F, 6 antiga com -X.
estado_interrompido() {
    local pre="$1" n="$2" o="$3" etapa="$4"
    local regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias" salto novo copia
    salto="|${pre}${o}| -s 10.89.0.0/16 -j $n"
    novo="${n}_NOVA"
    echo "${pre}${novo}" >>"$cadeias"
    if [ "$etapa" -ge 2 ]; then
        copia="$(grep -F "|${pre}${n}| " "$regras" | sed "s#^|${pre}${n}|#|${pre}${novo}|#")"
        printf '%s\n' "$copia" >>"$regras"
    fi
    if [ "$etapa" -ge 3 ]; then
        awk -v k="|${pre}${o}|" -v nova="|${pre}${o}| -s 10.89.0.0/16 -j $novo" '
            index($0, k) == 1 && !feito { print nova; feito = 1 } { print }
            END { if (!feito) print nova }' "$regras" >"$regras.novo" && mv -f "$regras.novo" "$regras"
    fi
    if [ "$etapa" -ge 4 ]; then grep -vxF "$salto" "$regras" >"$regras.novo" || true; mv -f "$regras.novo" "$regras"; fi
    if [ "$etapa" -ge 5 ]; then grep -vF "|${pre}${n}| " "$regras" >"$regras.novo" || true; mv -f "$regras.novo" "$regras"; fi
    if [ "$etapa" -ge 6 ]; then grep -vxF "${pre}${n}" "$cadeias" >"$cadeias.novo" || true; mv -f "$cadeias.novo" "$cadeias"; fi
}

caso_firewall_recupera_troca_interrompida_em_cada_etapa() {
    local fam t pre n o fim etapa regras cadeias viol
    for fam in "DGCLAW_HOST INPUT DROP" "DGCLAW_EGRESS FORWARD RETURN"; do
        read -r n o fim <<<"$fam"
        for t in mangle filter; do
            pre=""; [ "$t" = mangle ] && pre="mangle/"
            for etapa in 1 2 3 4 5 6; do
                novo_cenario
                regras="$TMP/estado/ipt-regras"; cadeias="$TMP/estado/ipt-cadeias"; viol="$TMP/estado/violacoes"
                mkdir -p "$TMP/estado"
                rodar_firewall_falso
                estado_interrompido "$pre" "$n" "$o" "$etapa"
                printf 'mangle INPUT\nmangle FORWARD\nfilter INPUT\nfilter FORWARD\n' >"$TMP/estado/exige-protecao"
                afirma "$n $t etapa $etapa: a recuperacao termina com sucesso" rodar_firewall_falso
                nega "$n $t etapa $etapa: sem violacao nem instante sem protecao" test -s "$viol"
                nega "$n $t etapa $etapa: sem _NOVA sobrando" bash -c "grep -q _NOVA '$cadeias' '$regras'"
                igual "$(contar "$regras" "|${pre}${o}| -s 10.89.0.0/16 -j $n")" 1 || { echo "      FALHOU: $n $t etapa $etapa: salto nao e unico"; FALHAS=$((FALHAS + 1)); }
                afirma "$n $t etapa $etapa: o salto e a primeira regra da origem" bash -c "grep '^|${pre}${o}|' '$regras' | head -n 1 | grep -q -- '-j $n\$'"
                afirma "$n $t etapa $etapa: a cadeia termina em $fim" bash -c "grep -F '|${pre}${n}| ' '$regras' | tail -n 1 | grep -q -- '-j $fim\$'"
                afirma "$n $t etapa $etapa: a cadeia definitiva existe" grep -qxF "${pre}${n}" "$cadeias"
                limpar_cenario
            done
        done
    done
}

caso_firewall_duas_execucoes_sobrepostas_nao_esvaziam_a_cerca() {
    novo_cenario
    local e="$TMP/estado" regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias" i
    mkdir -p "$e"
    afirma "a primeira aplicacao termina com sucesso" rodar_firewall_falso
    printf 'mangle INPUT\nmangle FORWARD\nfilter INPUT\nfilter FORWARD\n' >"$e/exige-protecao"
    # A pausa logo antes de pôr o salto na _NOVA (ela ja esta preenchida); B nasce nesse instante.
    touch "$e/pausa"
    ( rodar_firewall_falso ) &
    local pid_a=$!
    for i in $(seq 1 100); do [ -f "$e/pausado" ] && break; sleep 0.1; done
    afirma "A parou no ponto combinado" test -f "$e/pausado"
    local saida_b="$TMP/saida-b.txt"
    ( env -i "HOME=$TMP" "PATH=$AQUI/stubs:/usr/bin:/bin" "DGCLAW_RAIZ=$RAIZ" "DGCLAW_STUB_LOG=$STUB_LOG" "DGCLAW_STUB_ESTADO=$e" \
        "DGCLAW_FIREWALL_TRAVA=$TMP/firewall.lock" bash "$REPO/lib/firewall.sh" >"$saida_b" 2>&1 ) &
    local pid_b=$!
    sleep 1
    touch "$e/liberar"
    wait "$pid_a"; igual "$?" 0 || { echo "      FALHOU: A terminou com erro"; FALHAS=$((FALHAS + 1)); }
    wait "$pid_b"; igual "$?" 0 || { echo "      FALHOU: B terminou com erro"; FALHAS=$((FALHAS + 1)); }
    nega "sem violacao nem instante sem protecao" test -s "$e/violacoes"
    nega "sem _NOVA sobrando" bash -c "grep -q _NOVA '$cadeias' '$regras'"
    igual "$(contar "$regras" '|mangle/INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST')" 1 || { echo "      FALHOU: salto do HOST nao e unico"; FALHAS=$((FALHAS + 1)); }
    afirma "a cadeia do HOST termina em DROP" bash -c "grep -F '|mangle/DGCLAW_HOST| ' '$regras' | tail -n 1 | grep -q -- '-j DROP\$'"
}

caso_firewall_sem_a_trava_sai_sem_mexer_em_regra() {
    novo_cenario
    mkdir -p "$TMP/estado"
    exec 8>"$TMP/firewall.lock"
    flock 8
    FW_ESPERA=1
    local rc=0
    rodar_firewall_falso 8>&- || rc=$?
    nega "sai com erro quando nao consegue a trava" igual "$rc" 0
    afirma "a mensagem diz o que travou e como ver quem segura" tem "$SAIDA" "fuser -v $TMP/firewall.lock"
    afirma "diz que nao mexeu em regra" tem "$SAIDA" "Nao mexi em nenhuma regra"
    nega "nenhum comando iptables foi chamado" tem "$STUB_LOG" "iptables"
    exec 8>&-
}

caso_firewall_consulta_que_falha_interrompe_a_troca_sem_esvaziar_cadeia() {
    novo_cenario
    local e="$TMP/estado" regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias"
    mkdir -p "$e"
    afirma "a primeira aplicacao termina com sucesso" rodar_firewall_falso
    printf 'mangle INPUT\nmangle FORWARD\nfilter INPUT\nfilter FORWARD\n' >"$e/exige-protecao"
    # o 3o `iptables -S` do mangle (a leitura dos saltos da antiga, logo depois de pôr o salto na _NOVA) falha uma vez
    echo "mangle 2" >"$e/falha-S"
    local rc=0
    rodar_firewall_falso || rc=$?
    nega "a execucao com a consulta falha sai com erro" igual "$rc" 0
    afirma "a mensagem diz qual comando falhou" tem "$SAIDA" "iptables -w -t mangle -S"
    afirma "a mensagem diz que nada protetor foi esvaziado" tem "$SAIDA" "Parei antes de esvaziar ou apagar"
    nega "nenhum -F nem -X em cadeia referenciada" test -s "$e/violacoes"
    afirma "a cadeia antiga ainda tem as duas regras" bash -c "[ \$(grep -cF '|mangle/DGCLAW_HOST| ' '$regras') -eq 2 ]"
    afirma "a proxima execucao termina com sucesso" rodar_firewall_falso
    nega "sem violacao nem instante sem protecao" test -s "$e/violacoes"
    nega "sem _NOVA sobrando" bash -c "grep -q _NOVA '$cadeias' '$regras'"
    igual "$(contar "$regras" '|mangle/INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST')" 1 || { echo "      FALHOU: salto do HOST nao e unico"; FALHAS=$((FALHAS + 1)); }
    afirma "a cadeia do HOST termina em DROP" bash -c "grep -F '|mangle/DGCLAW_HOST| ' '$regras' | tail -n 1 | grep -q -- '-j DROP\$'"
}

caso_firewall_recupera_a_favor_da_nova_quando_a_antiga_esta_vazia() {
    novo_cenario
    local e="$TMP/estado" regras="$TMP/estado/ipt-regras" cadeias="$TMP/estado/ipt-cadeias" t pre
    mkdir -p "$e"
    for t in mangle filter; do
        pre=""; [ "$t" = mangle ] && pre="mangle/"
        : >"$regras"; : >"$cadeias"
        rodar_firewall_falso
        # _NOVA completa com salto, o salto antigo ainda la, mas a antiga ficou VAZIA (o -F do erro antigo)
        estado_interrompido "$pre" DGCLAW_HOST INPUT 3
        grep -vF "|${pre}DGCLAW_HOST| " "$regras" >"$regras.novo" || true; mv -f "$regras.novo" "$regras"
        printf 'mangle INPUT\nmangle FORWARD\nfilter INPUT\nfilter FORWARD\n' >"$e/exige-protecao"
        afirma "$t: a recuperacao termina com sucesso" rodar_firewall_falso
        nega "$t: sem violacao nem instante sem protecao" test -s "$e/violacoes"
        nega "$t: sem _NOVA sobrando" bash -c "grep -q _NOVA '$cadeias' '$regras'"
        afirma "$t: a cadeia definitiva tem as duas regras (a _NOVA foi mantida)" bash -c "[ \$(grep -cF '|${pre}DGCLAW_HOST| ' '$regras') -eq 2 ]"
        afirma "$t: termina em DROP" bash -c "grep -F '|${pre}DGCLAW_HOST| ' '$regras' | tail -n 1 | grep -q -- '-j DROP\$'"
        igual "$(contar "$regras" "|${pre}INPUT| -s 10.89.0.0/16 -j DGCLAW_HOST")" 1 || { echo "      FALHOU: $t: salto nao e unico"; FALHAS=$((FALHAS + 1)); }
        rm -f "$e/exige-protecao" "$e/violacoes"
    done
}

# --- Caddy: compressao no site gerado e o que acontece com arquivo que ja existe ---------------

DOM_CADDY="203-0-113-7.sslip.io"

caso_caddy_bloco_novo_comprime_e_deixa_o_stream_de_fora() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    local cf="$RAIZ/etc/caddy/Caddyfile"
    afirma "encode com zstd" grep -qE '^[[:space:]]+zstd$' "$cf"
    afirma "encode com gzip" grep -qE '^[[:space:]]+gzip$' "$cf"
    afirma "comprime o javascript" tem "$cf" "header Content-Type application/javascript*"
    afirma "comprime o css" tem "$cf" "header Content-Type text/css*"
    afirma "comprime o json" tem "$cf" "header Content-Type application/json*"
    nega "o stream da conversa nao entra" tem "$cf" "event-stream"
    nega "nada de text/* generico" grep -qE 'Content-Type text/\*' "$cf"
    afirma "o proxy continua" tem "$cf" "reverse_proxy 127.0.0.1:8300"
    limpar_cenario
}

caso_caddy_arquivo_antigo_identico_e_atualizado() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos" # o Caddy ja esta no ar, como numa atualizacao de verdade
    printf '# DG Claw: gerado pelo install.sh. Rodar o instalador de novo reescreve este arquivo.\n%s {\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "ganhou a compressao" tem "$RAIZ/etc/caddy/Caddyfile" "zstd"
    igual "$(contar "$RAIZ/etc/caddy/Caddyfile" reverse_proxy)" 1 || { echo "      FALHOU: reverse_proxy duplicado"; FALHAS=$((FALHAS + 1)); }
    afirma "caddy validado" tem "$STUB_LOG" "caddy validate --config $RAIZ/etc/caddy/Caddyfile"
    afirma "caddy recarregado" tem "$STUB_LOG" "systemctl reload caddy"
    limpar_cenario
}

caso_caddy_arquivo_personalizado_simples_ganha_so_o_encode() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos" # o Caddy ja esta no ar, como numa atualizacao de verdade
    printf '# DG Claw: gerado pelo install.sh. Rodar o instalador de novo reescreve este arquivo.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "a linha do dono continua la" tem "$RAIZ/etc/caddy/Caddyfile" 'header X-Minha-Linha "do dono"'
    afirma "ganhou a compressao" tem "$RAIZ/etc/caddy/Caddyfile" "zstd"
    nega "o stream da conversa nao entra" tem "$RAIZ/etc/caddy/Caddyfile" "event-stream"
    nega "nada de text/* generico" grep -qE 'Content-Type text/\*' "$RAIZ/etc/caddy/Caddyfile"
    igual "$(contar "$RAIZ/etc/caddy/Caddyfile" reverse_proxy)" 1 || { echo "      FALHOU: reverse_proxy duplicado"; FALHAS=$((FALHAS + 1)); }
    # shellcheck disable=SC2016
    afirma "so linhas novas foram acrescentadas" bash -c 'diff "$1" "$2" | grep -c "^<" | grep -qx 0' _ "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    afirma "caddy validado" tem "$STUB_LOG" "caddy validate --config $RAIZ/etc/caddy/Caddyfile"
    afirma "caddy recarregado" tem "$STUB_LOG" "systemctl reload caddy"
    afirma "avisa o que fez" tem "$SAIDA" "acrescentei so o bloco de compressao"
    # Segunda rodada: ja tem encode, nao duplica.
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-depois"
    afirma "segunda rodada termina com sucesso" instalacao_basica
    afirma "arquivo igual ao da primeira rodada" cmp "$TMP/caddy-depois" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
}

caso_caddy_encode_preserva_modo_copia_ao_lado_e_quebras_finais() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos"
    local cf="$RAIZ/etc/caddy/Caddyfile"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n\n\n' "$DOM_CADDY" >"$cf"
    chmod 640 "$cf"
    cp -p "$cf" "$TMP/caddy-antes"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "ganhou a compressao" tem "$cf" "zstd"
    igual "$(stat -c %a "$cf")" 640 || { echo "      FALHOU: o modo 0640 do dono nao foi mantido"; FALHAS=$((FALHAS + 1)); }
    # shellcheck disable=SC2016
    afirma "o arquivo termina com as 2 linhas em branco de antes" bash -c '[ "$(tail -c 4 "$1" | od -An -tx1 | tr -d " \n")" = 7d0a0a0a ]' _ "$cf"
    local bak
    bak="$(find "$RAIZ/etc/dgclaw/caddy-copias" -maxdepth 1 -name 'Caddyfile.antes-encode-*' | head -n 1)"
    afirma "a copia de antes ficou na pasta privada do root" test -n "$bak"
    igual "$(stat -c %a "$RAIZ/etc/dgclaw/caddy-copias")" 700 || { echo "      FALHOU: a pasta das copias nao e 0700"; FALHAS=$((FALHAS + 1)); }
    afirma "a copia e igual ao arquivo de antes" cmp "$TMP/caddy-antes" "$bak"
    igual "$(stat -c %a "$bak")" 640 || { echo "      FALHOU: a copia de antes nao tem o modo do original"; FALHAS=$((FALHAS + 1)); }
    # shellcheck disable=SC2016
    nega "nenhuma sobra temporaria em /etc/caddy" bash -c 'ls -A "$1" | grep -E "^\.Caddyfile"' _ "$RAIZ/etc/caddy"
    # shellcheck disable=SC2016
    nega "nenhuma copia solta em /etc/caddy" bash -c 'ls "$1" | grep -q antes-encode' _ "$RAIZ/etc/caddy"
    limpar_cenario
}

caso_caddy_encode_nao_troca_link_simbolico() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado" "$TMP/real"
    echo caddy >"$TMP/estado/ativos"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$TMP/real/Caddyfile"
    ln -s "$TMP/real/Caddyfile" "$RAIZ/etc/caddy/Caddyfile"
    cp "$TMP/real/Caddyfile" "$TMP/caddy-antes"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "continua sendo link" test -L "$RAIZ/etc/caddy/Caddyfile"
    afirma "o destino do link ficou intacto" cmp "$TMP/caddy-antes" "$TMP/real/Caddyfile"
    afirma "avisa o que acrescentar" tem "$SAIDA" "personalizacoes suas"
    limpar_cenario
}

caso_caddy_encode_recusa_proxy_aninhado_mesmo_com_indentacao_de_site() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n    handle /api/* {\n    reverse_proxy 127.0.0.1:8300\n    }\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "arquivo intacto" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    # shellcheck disable=SC2016
    # shellcheck disable=SC2016
    afirma "nenhuma copia sobrou" bash -c '[ -z "$(find "$1" -type f 2>/dev/null)" ]' _ "$RAIZ/etc/dgclaw/caddy-copias"
    limpar_cenario
}

caso_caddy_encode_recusa_comentario_no_fim_da_linha_e_arquivo_sem_quebra_final() {
    # 1) comentario no fim da linha escondendo o bloco aninhado
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n    handle /api/* { # inicio\n    reverse_proxy 127.0.0.1:8300\n    } # fim\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (comentario)" instalacao_basica
    afirma "arquivo intacto (comentario)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
    # 2) arquivo que termina direto em "}", sem quebra de linha
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (sem quebra final)" instalacao_basica
    afirma "arquivo intacto (sem quebra final)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
}

caso_caddy_encode_validacao_que_falha_volta_o_arquivo_do_dono() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp -p "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    touch "$TMP/estado/caddy-falha"
    nega "a instalacao para quando o Caddy recusa" instalacao_basica
    afirma "o arquivo do dono voltou ao que era" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    nega "nao recarregou o Caddy" tem "$STUB_LOG" "systemctl reload caddy"
    limpar_cenario
}

caso_caddy_encode_recusa_formas_que_o_instalador_nao_interpreta() {
    local c
    # 1) site sem chaves externas, com handle: o unico bloco e do handle
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh.\n%s\nhandle /api/* {\n    reverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (sem chaves do site)" instalacao_basica
    afirma "intacto (sem chaves do site)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
    # 2) respond com texto multilinha que contem a linha de exemplo
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\trespond <<EOT\n\treverse_proxy 127.0.0.1:8300\n\tEOT\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (heredoc)" instalacao_basica
    afirma "intacto (heredoc)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
    # 3) arquivo com dois nomes (hard link): o mv romperia o vinculo
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/outro"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    ln "$RAIZ/etc/caddy/Caddyfile" "$TMP/outro/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (hard link)" instalacao_basica
    afirma "intacto (hard link)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
    # 4) pasta das copias que e um link simbolico: nao segue
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$RAIZ/etc/dgclaw" "$TMP/alvo-do-link"
    ln -s "$TMP/alvo-do-link" "$RAIZ/etc/dgclaw/caddy-copias"
    printf '# DG Claw: gerado pelo install.sh.\n%s {\n\theader X-Minha-Linha "do dono"\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "termina com sucesso (pasta e link)" instalacao_basica
    afirma "intacto (pasta e link)" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    c="$(find "$TMP/alvo-do-link" -type f | wc -l)"
    igual "$c" 0 || { echo "      FALHOU: gravou copias atras do link"; FALHAS=$((FALHAS + 1)); }
    limpar_cenario
}

caso_caddy_arquivo_personalizado_complexo_e_preservado() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf '# DG Claw: gerado pelo install.sh. Rodar o instalador de novo reescreve este arquivo.\n%s {\n\thandle /api/* {\n\t\treverse_proxy 127.0.0.1:8300\n\t}\n\theader X-Minha-Linha "do dono"\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "a atualizacao termina com sucesso" instalacao_basica
    afirma "arquivo personalizado intacto" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    afirma "avisa o que acrescentar" tem "$SAIDA" "personalizacoes suas"
    afirma "o aviso explica o perigo do text/*" tem "$SAIDA" "event-stream"
    limpar_cenario
}

caso_tunel_caddy_personalizado_sempre_para() {
    local cf base
    base="$(printf '%s {\n\tbind 127.0.0.1\n\ttls internal\n\theader X-Minha-Linha "do dono"\n' "$DOM_CADDY")"
    # 1) so o bind: para e explica
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"; cf="$RAIZ/etc/caddy/Caddyfile"
    printf '# DG Claw: gerado pelo install.sh.\n%s\n\treverse_proxy 127.0.0.1:8300\n}\n' "$base" >"$cf"
    cp "$cf" "$TMP/caddy-antes"
    nega "personalizado so com bind: a instalacao para" instalacao_basica --dominio "$DOM_CADDY" --atras-de-tunel
    afirma "explica o porque" tem "$SAIDA" "so aceita o site que ele mesmo gera"
    afirma "diz como sair (copia e apaga)" tem "$SAIDA" "/root/caddy-site-antes-do-tunel"
    afirma "o Caddyfile do dono ficou intacto" cmp "$TMP/caddy-antes" "$cf"
    limpar_cenario
    # 2) bind + header, mas com um segundo bind externo (os binds acumulam no Caddy): tambem para
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"; cf="$RAIZ/etc/caddy/Caddyfile"
    printf '# DG Claw: gerado pelo install.sh.\n%s\tbind 0.0.0.0\n\t@tunel header Cf-Connecting-IP *\n\thandle @tunel {\n\t\treverse_proxy 127.0.0.1:8300 {\n\t\t\theader_up X-Forwarded-For {http.request.header.Cf-Connecting-IP}\n\t\t}\n\t}\n\thandle {\n\t\treverse_proxy 127.0.0.1:8300\n\t}\n}\n' "$base" >"$cf"
    cp "$cf" "$TMP/caddy-antes"
    nega "personalizado com bind extra: a instalacao para" instalacao_basica --dominio "$DOM_CADDY" --atras-de-tunel
    afirma "o Caddyfile do dono ficou intacto" cmp "$TMP/caddy-antes" "$cf"
    limpar_cenario
    # 3) gerado (publico, sem edicao): e reescrito para o modo tunel
    novo_cenario
    afirma "instala em modo publico" instalacao_basica --dominio "$DOM_CADDY"
    nega "sem bind no modo publico" tem "$RAIZ/etc/caddy/Caddyfile" "bind 127.0.0.1"
    afirma "reinstala em modo tunel" instalar "" --usuario maria --provedor claude --atras-de-tunel
    afirma "reescrito com bind" tem "$RAIZ/etc/caddy/Caddyfile" "bind 127.0.0.1"
    afirma "reescrito com o IP real" tem "$RAIZ/etc/caddy/Caddyfile" "header_up X-Forwarded-For {http.request.header.Cf-Connecting-IP}"
    limpar_cenario
}

caso_caddy_site_de_outros_continua_preservado() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy"
    printf 'import conf.d/*\n\nloja.exemplo.com {\n\trespond "oi"\n}\n' >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "Caddyfile dos outros intacto" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    afirma "site do DG Claw em conf.d com a compressao" tem "$RAIZ/etc/caddy/conf.d/dgclaw.caddy" "zstd"
    nega "o conf.d nao ganhou event-stream" tem "$RAIZ/etc/caddy/conf.d/dgclaw.caddy" "event-stream"
    limpar_cenario
}

caso_caddy_validacao_que_falha_nao_recarrega_e_restaura() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos"
    printf '# DG Claw: gerado pelo install.sh. Rodar o instalador de novo reescreve este arquivo.\n%s {\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    touch "$TMP/estado/caddy-falha"
    nega "a instalacao para quando o Caddy recusa" instalacao_basica
    afirma "o arquivo voltou ao que era" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    nega "nao recarregou o Caddy" tem "$STUB_LOG" "systemctl reload caddy"
    afirma "explica o que fazer" tem "$SAIDA" "O que fazer"
    limpar_cenario
}

caso_caddy_segunda_rodada_recarrega_de_novo() {
    novo_cenario
    mkdir -p "$TMP/estado"
    afirma "primeira rodada" instalacao_basica
    : >"$STUB_LOG"
    afirma "segunda rodada" instalar "" --usuario maria --provedor claude
    # um reload anterior pode ter falhado com o arquivo ja certo no disco: recarrega sempre
    afirma "recarregou o Caddy de novo" tem "$STUB_LOG" "systemctl reload caddy"
    afirma "mas validou" tem "$STUB_LOG" "caddy validate"
    limpar_cenario
}

caso_caddy_caddyfile_padrao_do_pacote_e_substituido() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    printf ':80 {\n\t# Set this path to your site'"'"'s directory.\n\troot * /usr/share/caddy\n\tfile_server\n}\n' >"$RAIZ/etc/caddy/Caddyfile"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "o site do DG Claw foi gravado" tem "$RAIZ/etc/caddy/Caddyfile" "$DOM_CADDY {"
    afirma "com o proxy" tem "$RAIZ/etc/caddy/Caddyfile" "reverse_proxy 127.0.0.1:8300"
    afirma "e a compressao" tem "$RAIZ/etc/caddy/Caddyfile" "zstd"
    nega "o file_server do pacote saiu" tem "$RAIZ/etc/caddy/Caddyfile" "file_server"
    limpar_cenario
}

caso_caddy_caddyfile_padrao_com_validacao_que_falha_restaura() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    printf ':80 {\n\troot * /usr/share/caddy\n\tfile_server\n}\n' >"$RAIZ/etc/caddy/Caddyfile"
    cp "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    touch "$TMP/estado/caddy-falha"
    nega "a instalacao para" instalacao_basica
    afirma "o Caddyfile padrao voltou" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    limpar_cenario
}

caso_caddy_restauracao_mantem_modo_do_arquivo() {
    novo_cenario
    mkdir -p "$RAIZ/etc/caddy" "$TMP/estado"
    echo caddy >"$TMP/estado/ativos"
    printf '# DG Claw: gerado pelo install.sh. Rodar o instalador de novo reescreve este arquivo.\n%s {\n\treverse_proxy 127.0.0.1:8300\n}\n' "$DOM_CADDY" >"$RAIZ/etc/caddy/Caddyfile"
    chmod 640 "$RAIZ/etc/caddy/Caddyfile"
    cp -p "$RAIZ/etc/caddy/Caddyfile" "$TMP/caddy-antes"
    touch "$TMP/estado/caddy-falha"
    nega "a instalacao para quando o Caddy recusa" instalacao_basica
    afirma "conteudo restaurado" cmp "$TMP/caddy-antes" "$RAIZ/etc/caddy/Caddyfile"
    igual "$(stat -c %a "$RAIZ/etc/caddy/Caddyfile")" 640 || { echo "      FALHOU: modo do arquivo restaurado"; FALHAS=$((FALHAS + 1)); }
    limpar_cenario
}

caso_apt_update_falhando_vira_aviso_e_nao_aborta() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_APT_UPDATE_FALHA=1)
    afirma "a instalacao termina com sucesso mesmo com o apt-get update falhando" instalacao_basica
    afirma "o aviso diz o que aconteceu" tem "$SAIDA" "o 'apt-get update' terminou com codigo 100"
    afirma "o aviso diz que a instalacao segue" tem "$SAIDA" "Sigo com a instalacao"
    afirma "os pacotes continuaram a ser instalados" tem "$TMP/estado/instalados" "podman"
    afirma "o detalhe do repositorio que falhou ficou no registro" tem "$RAIZ/var/log/dgclaw/instalar.log" "repo-de-terceiro.invalid"
}

caso_apt_update_falhando_com_node_velho_aborta_e_explica() {
    novo_cenario
    EXTRA_ENV=(DGCLAW_STUB_APT_UPDATE_FALHA=1 DGCLAW_STUB_APT_NAO_INSTALA=nodejs)
    nega "a instalacao para quando o Node continua velho" instalacao_basica
    afirma "o aviso do apt aparece" tem "$SAIDA" "o 'apt-get update' terminou com codigo 100"
    afirma "a mensagem diz que o Node continua velho" tem "$SAIDA" "o Node do servidor continua na versao 18"
    afirma "a mensagem diz o que fazer" tem "$SAIDA" "rode ./install.sh de novo"
    nega "nao chegou a copiar o codigo" test -e "$RAIZ/opt/dgclaw/app/install.sh"
}

# --- trava do web.env (instalador, CLI e painel gravam o mesmo arquivo) ---------------------------

caso_reinstalar_com_o_mesmo_usuario_nao_regrava_o_web_env() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    local w="$RAIZ/etc/dgclaw/web.env" ino1
    ino1="$(stat -c %i "$w")"
    cp "$w" "$TMP/webenv1"
    afirma "segunda rodada sem senha, mesmo usuario" instalar "" --usuario maria --provedor claude
    igual "$(stat -c %i "$w")" "$ino1" || { echo "      FALHOU: o web.env foi regravado (inode mudou)"; FALHAS=$((FALHAS + 1)); }
    afirma "web.env igual" cmp "$TMP/webenv1" "$w"
    nega "a trava nao fica para tras" test -e "$RAIZ/etc/dgclaw/.web.env.trava"
    limpar_cenario
}

caso_reinstalar_com_a_trava_do_web_env_ocupada_falha_sem_mexer_no_arquivo() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    local w="$RAIZ/etc/dgclaw/web.env"
    cp "$w" "$TMP/webenv1"
    mkdir "$RAIZ/etc/dgclaw/.web.env.trava"
    EXTRA_ENV=(DGCLAW_TRAVA_ESPERA_S=1)
    nega "a reinstalacao com a trava fresca" instalar "" --usuario joao --provedor claude
    afirma "explica o que travou" tem "$SAIDA" "outro processo esta gravando web.env"
    afirma "diz o que fazer" tem "$SAIDA" "rmdir"
    afirma "web.env nao mudou" cmp "$TMP/webenv1" "$w"
    afirma "a trava de outro processo continua la" test -d "$RAIZ/etc/dgclaw/.web.env.trava"
    limpar_cenario
}

caso_trava_do_web_env_abandonada_e_removida() {
    novo_cenario
    afirma "primeira rodada com senha" instalacao_basica
    local w="$RAIZ/etc/dgclaw/web.env"
    mkdir "$RAIZ/etc/dgclaw/.web.env.trava"
    touch -d '2 minutes ago' "$RAIZ/etc/dgclaw/.web.env.trava"
    EXTRA_ENV=(DGCLAW_TRAVA_ESPERA_S=1)
    afirma "a reinstalacao segue" instalar "" --usuario joao --provedor claude
    afirma "usuario novo gravado" tem "$w" "DGCLAW_PANEL_USER=joao"
    nega "a trava abandonada saiu" test -e "$RAIZ/etc/dgclaw/.web.env.trava"
    limpar_cenario
}

caso_assinatura_primeira_atualizacao() {
    novo_cenario
    local estado="$RAIZ/etc/dgclaw/assinatura" fonte="$FALSO/seguranca/assinatura/allowed_signers"
    local resultado="$TMP/atualizacao" cli="$REPO/bin/dgclaw"
    export GIT_AUTHOR_NAME=teste GIT_AUTHOR_EMAIL=teste@localhost GIT_COMMITTER_NAME=teste GIT_COMMITTER_EMAIL=teste@localhost
    git init -q -b main "$FALSO" || { afirma "preparação Git da instalação" false; return 1; }
    ssh-keygen -q -t ed25519 -N '' -f "$TMP/assinante" || { afirma "preparação Git da instalação" false; return 1; }
    printf 'releases namespaces="git" %s\n' "$(cut -d' ' -f1,2 "$TMP/assinante.pub")" > "$fonte"
    git -C "$FALSO" add . || { afirma "preparação Git da instalação" false; return 1; }
    git -C "$FALSO" commit -qm inicial || { afirma "preparação Git da instalação" false; return 1; }
    git clone -q --bare "$FALSO" "$TMP/oficial.git" || { afirma "preparação Git da instalação" false; return 1; }
    git -C "$FALSO" remote add origin "$TMP/oficial.git"
    git -C "$FALSO" fetch -q origin && git -C "$FALSO" branch -qu origin/main
    afirma "instalação nova termina" instalacao_basica
    afirma "instalador grava chave da distribuição" cmp "$fonte" "$estado/allowed_signers"
    afirma "instalador ativa verificação" test -s "$estado/ativada"
    nega "instalação direta não autentica o HEAD" test -e "$estado/instalado"
    afirma "chave pública protegida de escrita" modo_e "$estado/allowed_signers" 644
    git clone -q "$TMP/oficial.git" "$TMP/publicador"
    git -C "$TMP/publicador" commit -q --allow-empty -m proxima
    git -C "$TMP/publicador" tag -a v2.0.0 -m candidata
    git -C "$TMP/publicador" push -q origin main --tags || { afirma "preparação Git da instalação" false; return 1; }
    if env "${ENV_BASE[@]}" DGCLAW_ATUALIZAR_LIVRE_MIN_MB=1 "$cli" atualizar --simular >"$resultado" 2>&1; then
        afirma "primeira atualização recusa a candidata sem assinatura" false
    fi
    afirma "causa da recusa é a assinatura" tem "$resultado" "SEM assinatura valida"
    git -C "$TMP/publicador" -c gpg.format=ssh -c user.signingkey="$TMP/assinante" tag -s v2.0.1 -m assinada
    git -C "$TMP/publicador" push -q origin refs/tags/v2.0.1 || { afirma "preparação Git da instalação" false; return 1; }
    afirma "a candidata assinada passa na simulação" env "${ENV_BASE[@]}" DGCLAW_ATUALIZAR_LIVRE_MIN_MB=1 "$cli" atualizar --simular
    # Reinstalar com outra distribuição não pode trocar a âncora já estabelecida.
    cp "$estado/allowed_signers" "$TMP/chave-estabelecida"
    cp "$REPO/seguranca/assinatura/allowed_signers" "$fonte"
    afirma "reinstalação preserva a instalação" instalacao_basica
    afirma "a chave anterior continua valendo" cmp "$TMP/chave-estabelecida" "$estado/allowed_signers"
    rm "$estado/allowed_signers"
    nega "perda de chave após ativação exige recuperação externa" instalacao_basica
    nega "não reconstitui chave perdida do clone" test -e "$estado/allowed_signers"
    mv "$estado" "$TMP/estado-anterior"
    nega "perda da pasta inteira após a troca de chave exige recuperação externa" instalacao_basica
    nega "conserva a recusa mesmo sem a pasta" test -e "$estado/allowed_signers"
}

# A primeira instalacao constroi pela unidade, que chama a CLI: o corte de data e os urgentes tem de chegar ao podman build.
caso_primeira_instalacao_passa_o_corte_dos_pacotes() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica --com-imagem
    local a="$RAIZ/opt/dgclaw" u="$RAIZ/etc/systemd/system" cmd
    # O repositorio falso traz um bin/dgclaw de mentira: troca pelo de verdade, so para esta conferencia.
    cp "$REPO/bin/dgclaw" "$a/app/bin/dgclaw"
    mkdir -p "$RAIZ/var/lib/dgclaw/seguranca"
    printf '{"formato":1,"gerado_em":"2026-12-21T12:00:00Z","urgentes":[{"pacote":"openssl","versao_minima":"3.0.13-0ubuntu3.9","aviso":"USN-1","fonte":"ubuntu","gravidade":"alta"}]}\n' >"$RAIZ/var/lib/dgclaw/seguranca/imagem-urgentes.json"
    cmd="$(sed -n "s|^ExecStart=/bin/bash -c '\(.*\)'\$|\1|p" "$u/dgclaw-imagem.service" | sed "s|/opt/dgclaw|$RAIZ/opt/dgclaw|g; s|/var/log/dgclaw|$RAIZ/var/log/dgclaw|g")"
    : >"$STUB_LOG"
    afirma "o comando da unidade termina com sucesso" env -i "${ENV_BASE[@]}" DGCLAW_AGORA_EPOCH=1798000000 DGCLAW_ARQUITETURA=amd64 bash -c "$cmd"
    afirma "o podman build recebe o corte da semana" grep -q -- '--build-arg PACOTES_CORTE=[0-9]\{8\}T000000Z' "$STUB_LOG"
    afirma "o podman build recebe o urgente apontado pela ronda" grep -q -- '--build-arg PACOTES_URGENTES=openssl=3.0.13-0ubuntu3.9 ' "$STUB_LOG"
    afirma "mantem a etiqueta da versao instalada" grep -q 'podman build .* -t localhost/dgclaw-agente:1.0.0-teste ' "$STUB_LOG"
    afirma "constroi tambem a imagem privativa do login com o identificador da versao" grep -q 'login-imagem-1.0.0-teste --pull=never' "$STUB_LOG"
    nega "nao disparou a propria unidade (sem recursao)" grep -q 'systemctl start.*dgclaw-imagem' "$STUB_LOG"
    afirma "o log da construcao foi criado" test -f "$RAIZ/var/log/dgclaw/imagem.log"
    nega "cada linha do log aparece uma vez so" bash -c "sort '$RAIZ/var/log/dgclaw/imagem.log' | uniq -d | grep -q ."
    # Sem o arquivo de urgentes da ronda (primeira instalacao de verdade): constroi, com a lista vazia.
    rm -f "$RAIZ/var/lib/dgclaw/seguranca/imagem-urgentes.json"
    : >"$STUB_LOG"
    afirma "sem imagem-urgentes.json o comando termina com sucesso" env -i "${ENV_BASE[@]}" DGCLAW_AGORA_EPOCH=1798000000 DGCLAW_ARQUITETURA=amd64 bash -c "$cmd"
    afirma "sem imagem-urgentes.json a lista vai vazia" grep -q -- '--build-arg PACOTES_URGENTES= ' "$STUB_LOG"
}
