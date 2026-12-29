#!/usr/bin/env bash
# remover, listar, parar/iniciar/reiniciar, imagem, senha.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto"

echo "listar"
igual "listar --json devolve 2 agentes" "2" "$(dgclaw agente listar --json | jq length)"
igual "estado do container vem do podman inspect" "running" "$(dgclaw agente listar --json | jq -r '.[0].estado')"
igual "saude ok quando o runner responde" "ok" "$(dgclaw agente listar --json | jq -r '.[0].saude')"
touch "$STUB_ESTADO/curl-falha"
igual "saude 'sem resposta' quando o runner nao responde" "sem resposta" "$(dgclaw agente listar --json | jq -r '.[0].saude')"
rm -f "$STUB_ESTADO/curl-falha"
afirma "tabela legivel traz o nome" bash -c "'$CLI' agente listar | grep -q Ana"

echo "parar, iniciar, reiniciar"
MARCADOR="$LIB/sentinela/parados/ana"
dgclaw agente parar ana >/dev/null 2>&1
afirma "parar chama podman stop" grep -q '^podman stop dgclaw-ana' "$STUB_LOG"
afirma "parar grava o marcador de parado pelo dono (a sentinela nao alarma)" test -f "$MARCADOR"
igual "o marcador e 600" "600" "$(stat -c %a "$MARCADOR")"
igual "o marcador guarda o StartedAt da execucao parada" "2026-01-01 00:00:00 +0000 UTC" "$(cat "$MARCADOR")"
igual "a pasta do marcador e 700" "700" "$(stat -c %a "$LIB/sentinela/parados")"
nega "reiniciar com o agente parado explica e falha" dgclaw agente reiniciar ana
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "iniciar chama podman start" grep -q '^podman start dgclaw-ana' "$STUB_LOG"
nega "iniciar remove o marcador" test -e "$MARCADOR"
touch "$STUB_ESTADO/stop-erro"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
igual "parar com o podman stop falhando sai com 1" "1" "$?"
nega "se o stop falha, o marcador nao fica" test -e "$MARCADOR"
rm -f "$STUB_ESTADO/stop-erro"
rm -rf "$LIB/sentinela/parados"; mkdir -p "$TMP/alvo-do-link"; ln -s "$TMP/alvo-do-link" "$LIB/sentinela/parados"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
igual "pasta de marcadores atras de link: o parar nao falha" "0" "$?"
afirma "pasta de marcadores atras de link: vira aviso" grep -q 'link simbolico' "$TMP/o.txt"
nega "pasta de marcadores atras de link: nada foi gravado no alvo do link" test -e "$TMP/alvo-do-link/ana"
rm -f "$LIB/sentinela/parados"
dgclaw agente iniciar ana >/dev/null 2>&1
dgclaw --ensaio agente parar ana >"$TMP/o.txt" 2>&1
nega "ensaio nao grava marcador" test -e "$MARCADOR"
dgclaw agente reiniciar ana >/dev/null 2>&1
afirma "reiniciar reinicia so o runner por dentro" grep -q '^podman exec dgclaw-ana systemctl restart dgclaw-runner' "$STUB_LOG"
nega "agente desconhecido recusado" dgclaw agente parar fantasma

echo "remover"
auxiliar="$(printf '%064d' 1)"
printf '%s\n' "$auxiliar" > "$STUB_ESTADO/login-ana"
cp "$ETC/runner/ana.token" "$TMP/token-ana"
dgclaw agente parar ana >/dev/null 2>&1
dgclaw agente remover ana --sim >/dev/null 2>&1
nega "remover tira o marcador de parado" test -e "$MARCADOR"
igual "remover sai com 0" "0" "$?"
nega "a casa saiu do lugar" test -e "$LIB/agentes/ana"
apos="$(find "$LIB/aposentados" -maxdepth 1 -name 'ana-*' | head -1)"
afirma "a casa foi movida para aposentados/ana-<data>" test -f "$apos/home/AGENT.md"
afirma "o token do host foi para dentro da pasta aposentada" test -f "$apos/segredos-do-host/ana.token"
igual "o conteudo nao foi apagado (token intacto)" "$(cat "$TMP/token-ana")" "$(cat "$apos/segredos-do-host/ana.token")"
nega "token do host nao fica mais em /etc/dgclaw/runner" test -e "$ETC/runner/ana.token"
afirma "podman stop e rm do container" bash -c "grep -q '^podman stop dgclaw-ana' '$STUB_LOG' && grep -q '^podman rm dgclaw-ana' '$STUB_LOG'"
afirma "remove o navegador do agente antes de retirar a rede" grep -q "^podman rm --force --ignore $auxiliar" "$STUB_LOG"
afirma "podman network rm" grep -q '^podman network rm dgclaw-ana' "$STUB_LOG"
igual "saiu do agentes.json" "0" "$(jq '[.agentes[] | select(.slug=="ana")] | length' "$ETC/agentes.json")"
igual "beto continua no agentes.json" "1" "$(jq '[.agentes[] | select(.slug=="beto")] | length' "$ETC/agentes.json")"
afirma "a linha do registro.tsv fica (faixa queimada)" grep -q '^ana	' "$ETC/registro.tsv"
nega "remover agente que nao existe falha com explicacao" dgclaw agente remover fantasma --sim

echo "imagem"
dgclaw imagem status >"$TMP/o.txt" 2>&1
igual "imagem pronta: sai com 0" "0" "$?"
afirma "imagem pronta: diz pronta" grep -q "pronta" "$TMP/o.txt"
touch "$STUB_ESTADO/sem-imagem"
dgclaw imagem status >"$TMP/o.txt" 2>&1
igual "sem imagem: e status, sai com 0" "0" "$?"
afirma "sem imagem e sem construcao: diz que nao esta pronta" grep -q "NAO esta pronta" "$TMP/o.txt"
dgclaw imagem status --exigir-pronta >"$TMP/o.txt" 2>&1
igual "sem imagem com --exigir-pronta: sai com 1" "1" "$?"
echo "ativo" >/dev/null; echo "activating" >"$STUB_ESTADO/svc-dgclaw-imagem.service"
dgclaw imagem status >"$TMP/o.txt" 2>&1
igual "construindo: e status, sai com 0" "0" "$?"
afirma "construindo: diz que esta sendo construida" grep -q "sendo construida" "$TMP/o.txt"
dgclaw imagem status --exigir-pronta >"$TMP/o.txt" 2>&1
igual "construindo com --exigir-pronta: sai com 1" "1" "$?"
mkdir -p "$DGCLAW_RAIZ/var/log/dgclaw"; printf 'linha1\nERRO no passo 7\n' >"$DGCLAW_RAIZ/var/log/dgclaw/imagem.log"
echo failed >"$STUB_ESTADO/svc-dgclaw-imagem.service"
dgclaw imagem status >"$TMP/o.txt" 2>&1
igual "construcao falhou: sai com 1" "1" "$?"
afirma "falhou: mostra a cauda do log" grep -q "ERRO no passo 7" "$TMP/o.txt"
afirma "falhou: diz que falhou" grep -q "FALHOU" "$TMP/o.txt"
dgclaw imagem construir >/dev/null 2>&1
afirma "construir inicia a unidade em segundo plano" grep -q '^systemctl start --no-block dgclaw-imagem.service' "$STUB_LOG"
dgclaw imagem construir --agora >/dev/null 2>&1
afirma "construir --agora: podman build sem o proxy do host" grep -q '^podman build --http-proxy=false ' "$STUB_LOG"
afirma "o identificador gerado fica fora do diretório de configuração preservado" grep -Fq -- "--iidfile $DGCLAW_RAIZ/var/lib/dgclaw-imagens/login-imagem-" "$STUB_LOG"

echo "primeiro-acesso"
printf 'DGCLAW_PANEL_USER=maria\nDGCLAW_PANEL_PASSWORD_HASH=\n' >"$ETC/web.env.pa"
mv "$ETC/web.env" "$ETC/web.env.guardado" 2>/dev/null || true
mv "$ETC/web.env.pa" "$ETC/web.env"
dgclaw primeiro-acesso >"$TMP/pa1.out" 2>"$TMP/pa1.err"
igual "primeiro-acesso sai com 0" "0" "$?"
igual "stdout e so o link (uma linha)" "1" "$(wc -l <"$TMP/pa1.out")"
afirma "o link tem o formato esperado" grep -Eq '^https://teste\.exemplo\.org/primeiro-acesso#[A-Za-z0-9_-]{43}$' "$TMP/pa1.out"
afirma "stderr explica uso unico" grep -q "uso unico" "$TMP/pa1.err"
afirma "arquivo em modo 600" test "$(stat -c %a "$ETC/primeiro-acesso.json")" = 600
afirma "usuario no arquivo" jq -e '.usuario == "maria" and .usado_em == null' "$ETC/primeiro-acesso.json"
igual "sha256 do link bate com o arquivo" "$(cut -d'#' -f2 "$TMP/pa1.out" | tr -d '\n' | sha256sum | cut -d' ' -f1)" "$(jq -r .token_sha256 "$ETC/primeiro-acesso.json")"
h1="$(jq -r .token_sha256 "$ETC/primeiro-acesso.json")"
dgclaw primeiro-acesso >"$TMP/pa2.out" 2>/dev/null
nega "o segundo link invalida o primeiro (hash muda)" test "$h1" = "$(jq -r .token_sha256 "$ETC/primeiro-acesso.json")"
nega "o link nao fica gravado em disco" grep -rqF -- "$(cut -d'#' -f2 "$TMP/pa2.out")" "$DGCLAW_RAIZ"
dgclaw primeiro-acesso --ensaio >"$TMP/pa3.out" 2>&1
afirma "ensaio nao imprime link" bash -c "! grep -q 'primeiro-acesso#' '$TMP/pa3.out'"
rm -f "$ETC/web.env"
nega "sem web.env recusa" dgclaw primeiro-acesso
mv "$ETC/web.env.guardado" "$ETC/web.env" 2>/dev/null || true

echo "senha trocar"
printf "DGCLAW_PANEL_USER=dono\nDGCLAW_PANEL_PASSWORD_HASH='scrypt\$velho\$velho'\nOUTRA=1\n" >"$ETC/web.env"
chmod 600 "$ETC/web.env"
export DGCLAW_SENHA_HASH_CMD="cat >/dev/null; echo 'scrypt\$novo\$novo'"
printf '%s\n' "curta" | dgclaw senha trocar >/dev/null 2>&1
igual "senha curta recusada" "1" "$(grep -c velho "$ETC/web.env")"
printf '%s\n' "uma senha bem grande" | dgclaw senha trocar >"$TMP/o.txt" 2>&1
nega "senha trocar apaga o primeiro-acesso.json" test -e "$ETC/primeiro-acesso.json"
igual "senha trocada: linha do hash atualizada" "DGCLAW_PANEL_PASSWORD_HASH='scrypt\$novo\$novo'" "$(grep ^DGCLAW_PANEL_PASSWORD_HASH "$ETC/web.env")"
igual "as outras linhas do web.env ficam" "2" "$(grep -c -E '^(DGCLAW_PANEL_USER=dono|OUTRA=1)$' "$ETC/web.env")"
igual "web.env continua 600" "600" "$(stat -c %a "$ETC/web.env")"
afirma "dgclaw-web reiniciado" grep -q '^systemctl restart dgclaw-web' "$STUB_LOG"
nega "a senha nao aparece na saida nem no log" grep -rq "uma senha bem grande" "$TMP/o.txt" "$STUB_LOG"
unset DGCLAW_SENHA_HASH_CMD
# Uma copia da CLI numa pasta de app sem panel/: o repo traz o senha-hash.js, entao a
# ausencia dele so se testa fora do repo.
APP_SEM_HASH="$TMP/app-sem-hash"
mkdir -p "$APP_SEM_HASH/bin"
cp "$CLI" "$APP_SEM_HASH/bin/dgclaw"
cp -r "$(dirname "$CLI")/../lib" "$APP_SEM_HASH/lib"
printf '%s\n' 'uma senha bem grande' | "$APP_SEM_HASH/bin/dgclaw" senha trocar >"$TMP/o.txt" 2>&1
nega "sem hash de teste e sem senha-hash.js: sai com erro" test "$?" = 0
afirma "sem senha-hash.js: o erro diz qual arquivo falta" grep -q "panel/bin/senha-hash.js" "$TMP/o.txt"
igual "sem senha-hash.js: o hash antigo fica" "DGCLAW_PANEL_PASSWORD_HASH='scrypt\$novo\$novo'" "$(grep ^DGCLAW_PANEL_PASSWORD_HASH "$ETC/web.env")"
if command -v node >/dev/null; then
    printf '%s\n' 'uma senha bem grande' | dgclaw senha trocar >/dev/null 2>&1
    afirma "com o senha-hash.js do repo: grava um hash scrypt novo" \
        grep -qE "^DGCLAW_PANEL_PASSWORD_HASH='scrypt\\$" "$ETC/web.env"
    nega "com o senha-hash.js do repo: o hash de teste saiu" grep -qF "scrypt\$novo" "$ETC/web.env"
fi

echo "status"
dgclaw status >"$TMP/o.txt" 2>&1
igual "status sem servicos de pe sai com erro" "1" "$?"
afirma "status diz qual servico caiu" grep -q "FALHOU servico dgclaw-web" "$TMP/o.txt"
for u in caddy dgclaw-web dgclaw-admin; do echo active >"$STUB_ESTADO/svc-$u"; done
dgclaw status >"$TMP/o.txt" 2>&1
igual "status com tudo de pe sai com 0" "0" "$?"
nega "status sem cofre antigo nao avisa dele" grep -q 'cofre antigo' "$TMP/o.txt"
igual "o criar grava o nome do container no agentes.json" "dgclaw-beto" \
    "$(jq -r '.agentes[] | select(.slug == "beto") | .container' "$ETC/agentes.json")"

echo "status: cofre antigo do painel que sobrou na casa"
VELHO="$LIB/agentes/beto/home/.dgclaw"
mkdir -p "$VELHO/cofre/segredos"
printf 'sk-teste-chave-de-cifra' >"$VELHO/cofre.chave"
printf 'sk-teste-conteudo-cifrado' >"$VELHO/cofre/segredos/OPENAI_API_KEY.enc"
printf 'sk-teste-conteudo-cifrado' >"$VELHO/cofre/segredos/GEMINI_API_KEY.enc"
dgclaw status >"$TMP/o.txt" 2>&1
igual "cofre antigo e aviso, nao falha: status sai 0" "0" "$?"
afirma "avisa o cofre antigo com o nome do agente" grep -q 'aviso  agente beto: sobrou o cofre antigo' "$TMP/o.txt"
afirma "lista os nomes das chaves" grep -q 'chaves: GEMINI_API_KEY, OPENAI_API_KEY' "$TMP/o.txt"
afirma "diz como guardar de novo" grep -q 'dgclaw agente cofre beto guardar NOME' "$TMP/o.txt"
afirma "diz o que apagar" grep -q "apague $VELHO/cofre.chave" "$TMP/o.txt"
nega "nao imprime o conteudo dos arquivos" grep -q 'sk-teste' "$TMP/o.txt"
afirma "nao apaga nada sozinho" test -f "$VELHO/cofre/segredos/OPENAI_API_KEY.enc"
nega "nao avisa de agente sem cofre antigo" grep -q 'agente cida: sobrou' "$TMP/o.txt"
rm -rf "$VELHO/cofre" "$VELHO/cofre.chave"

echo "status: cofre antigo trocado por atalho nao e seguido"
mkdir -p "$TMP/fora-da-casa/segredos"
printf 'x' >"$TMP/fora-da-casa/segredos/SEGREDO_DE_FORA.enc"
ln -s "$TMP/fora-da-casa" "$VELHO/cofre"
dgclaw status >"$TMP/o.txt" 2>&1
igual "atalho no cofre: status sai 0" "0" "$?"
afirma "avisa que e um atalho e nao seguiu" grep -q "agente beto: $VELHO/cofre e um atalho" "$TMP/o.txt"
nega "nao lista nomes de fora da casa" grep -q 'SEGREDO_DE_FORA' "$TMP/o.txt"
rm -f "$VELHO/cofre"
mkdir -p "$VELHO/cofre"
ln -s "$TMP/fora-da-casa/segredos" "$VELHO/cofre/segredos"
dgclaw status >"$TMP/o.txt" 2>&1
afirma "atalho em cofre/segredos tambem nao e seguido" grep -q "$VELHO/cofre/segredos e um atalho" "$TMP/o.txt"
nega "nem lista os nomes de la" grep -q 'SEGREDO_DE_FORA' "$TMP/o.txt"
rm -rf "$VELHO/cofre"

echo "reparar: regrava o config.sh"
rm -f "$STUB_ESTADO/sem-imagem"
criar_agente cida --nome "Cida" --dono "Marta"
CFG="$LIB/agentes/cida/home/.dgclaw/config.sh"
cp "$CFG" "$TMP/config-original.sh"
sed -i '/^export DGCLAW_INJECT_MODE=/d;/^export DGCLAW_BUNKER_URL=/d;/^export DGCLAW_BUNKER_CARD=/d' "$CFG"
nega "config.sh antigo nao tem DGCLAW_INJECT_MODE" grep -q DGCLAW_INJECT_MODE "$CFG"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar sai com 0" "0" "$?"
afirma "reparar diz que regravou" grep -q "config.sh do agente regravado" "$TMP/o.txt"
afirma "DGCLAW_INJECT_MODE voltou" grep -q "^export DGCLAW_INJECT_MODE='bunker'" "$CFG"
afirma "DGCLAW_BUNKER_URL voltou" grep -q "^export DGCLAW_BUNKER_URL=" "$CFG"
afirma "DGCLAW_BUNKER_CARD voltou" grep -q "^export DGCLAW_BUNKER_CARD='cida'" "$CFG"
afirma "DGCLAW_NAME continua o do criar" grep -q "^export DGCLAW_NAME='Cida'" "$CFG"
afirma "DGCLAW_OWNER continua o do criar" grep -q "^export DGCLAW_OWNER='Marta'" "$CFG"
igual "o arquivo ficou igual ao do criar" "$(cat "$TMP/config-original.sh")" "$(cat "$CFG")"
igual "modo 644" "644" "$(stat -c '%a' "$CFG")"
touch -d '2020-01-01' "$CFG"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "segundo reparar diz que ja estava atualizado" grep -q "config.sh do agente ja estava atualizado" "$TMP/o.txt"
igual "segundo reparar nao mexe no arquivo (mtime)" "2020-01-01" "$(date -r "$CFG" +%F)"

echo "reparar: nome com aspas e cifrao"
criar_agente duda --nome "D'Avila \$HOME \`x\`" --dono "O'Neil \$USER"
CFG2="$LIB/agentes/duda/home/.dgclaw/config.sh"
cp "$CFG2" "$TMP/config-duda.sh"
dgclaw agente reparar duda >"$TMP/o.txt" 2>&1
igual "reparar de nome estranho sai com 0" "0" "$?"
afirma "nome com aspas e cifrao ja estava atualizado (ida e volta exata)" grep -q "ja estava atualizado" "$TMP/o.txt"
igual "config.sh identico" "$(cat "$TMP/config-duda.sh")" "$(cat "$CFG2")"
igual "o nome lido do arquivo e o original" "D'Avila \$HOME \`x\`" "$(bash -c ". '$CFG2'; printf '%s' \"\$DGCLAW_NAME\"")"

echo "reparar: o runner.json manda"
rm -f "$CFG".antigo-*
RJ="$LIB/agentes/cida/runner/runner.json"
jq '.config.provider = "codex-cli"' "$RJ" >"$TMP/rj.json" && cat "$TMP/rj.json" >"$RJ"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar com runner.json trocado sai com 0" "0" "$?"
afirma "config.sh reflete o provedor do runner.json" grep -q "^export DGCLAW_PROVEDOR='codex'" "$CFG"

echo "reparar: mantem os ajustes do vigia que o dono mudou, e mais nada do arquivo do agente"
cp "$CFG" "$TMP/config-antes.sh"
copias() { find "$(dirname "$CFG")" -maxdepth 1 -name 'config.sh.antigo-*'; }
copia() { copias | head -n 1; }
sem_copias() { rm -f "$CFG".antigo-*; }
sem_copias
cat >>"$CFG" <<'AJUSTES'
# manutencao
export DGCLAW_AUTO_RECOVERY=off # "ate" d'amanha
export DGCLAW_SESSAO_TETO_MB=muito
export DGCLAW_SESSAO_TETO_MB="50"   
DGCLAW_PROVA_MIN='5'
export PATH=/tmp
AJUSTES
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "desligar sobrevive" "off" "$(env -u DGCLAW_AUTO_RECOVERY bash -c ". '$CFG'; printf '%s' \"\$DGCLAW_AUTO_RECOVERY\"")"
afirma "o teto da conversa sobrevive (aspas duplas e espaco no fim)" grep -qx "export DGCLAW_SESSAO_TETO_MB='50'" "$CFG"
afirma "atribuicao sem export, com aspas simples, sobrevive" grep -qx "export DGCLAW_PROVA_MIN='5'" "$CFG"
nega "o resto do arquivo do agente fica de fora" grep -q 'PATH=' "$CFG"
afirma "a linha fora da lista fica na copia, mesmo sem nada ininterpretavel" grep -qx 'export PATH=/tmp' "$(copia)"
afirma "a copia e feita dentro do container, como o usuario agente" grep -q '^podman exec --user agente dgclaw-cida sh -c .*config.sh.*antigo' "$STUB_LOG"
afirma "o nome da copia e datado" grep -Eq 'config\.sh\.antigo-[0-9]{8}-[0-9]{6}$' <<<"$(copia)"
afirma "a mensagem diz onde esta a copia" grep -q "Guardei o anterior em $(copia)" "$TMP/o.txt"
igual "fica uma atribuicao so do reinicio automatico" "1" "$(grep -c DGCLAW_AUTO_RECOVERY "$CFG")"
sem_copias
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
nega "config.sh igual nao gera copia" test -n "$(copias)"
printf '\n  # anotacao\n' >>"$CFG"; cp "$CFG" "$TMP/config-mudado.sh"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "qualquer diferenca gera a copia do arquivo inteiro" "$(cat "$TMP/config-mudado.sh")" "$(cat "$(copia)")"
afirma "com uma linha informativa, sem aviso" grep -q "o config.sh do agente cida mudou. Guardei o anterior em $(copia)" "$TMP/o.txt"
nega "sem aviso do config.sh" grep -q 'aviso.*config.sh' "$TMP/o.txt"
sem_copias
echo 'export PATH=/tmp' >>"$CFG"; cp "$CFG" "$TMP/config-sem-copia.sh"; touch "$STUB_ESTADO/copia-falha"
nega "copia falhou: o reparar falha" dgclaw agente reparar cida
igual "copia falhou: nada foi regravado" "$(cat "$TMP/config-sem-copia.sh")" "$(cat "$CFG")"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "copia falhou: a mensagem explica" grep -q 'nao consegui guardar uma copia.*nada foi regravado' "$TMP/o.txt"
rm -f "$STUB_ESTADO/copia-falha"
mkdir -p "$TMP/cmp-ruim"; printf '#!/bin/sh\nexit 2\n' >"$TMP/cmp-ruim/cmp"; chmod 755 "$TMP/cmp-ruim/cmp"
PATH="$TMP/cmp-ruim:$PATH" "$CLI" agente reparar cida >"$TMP/o.txt" 2>&1
nega "cmp com erro: o reparar falha" test "$?" -eq 0
afirma "cmp com erro: a mensagem explica" grep -q 'nao consegui comparar.*nada foi regravado' "$TMP/o.txt"
igual "cmp com erro: o arquivo fica" "$(cat "$TMP/config-sem-copia.sh")" "$(cat "$CFG")"
nega "cmp com erro: sem copia" test -n "$(copias)"
# shellcheck disable=SC2016 # o $(id) vai literal para o arquivo
for linha in 'export DGCLAW_MODEL=x; alias ll=ls' 'export DGCLAW_MODEL=$(id)' 'umask 022'; do
    cp "$TMP/config-antes.sh" "$CFG"; sem_copias; echo "$linha" >>"$CFG"
    dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
    afirma "linha do dono vai para a copia ($linha)" grep -qxF "$linha" "$(copia)"
done
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "o segundo reparar nao muda nada" grep -q "config.sh do agente ja estava atualizado" "$TMP/o.txt"

echo "reparar: nome do dono com varias linhas, a ultima imitando o reinicio automatico"
PC="$LIB/agentes/cida/home/.dgclaw/panel/config.json"; cp "$PC" "$TMP/pc.json"
jq '.creatorName = "Marta\nexport DGCLAW_AUTO_RECOVERY=on"' "$TMP/pc.json" >"$PC"
for n in 1 2; do
    dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
    afirma "reparar $n: o arquivo e valido (bash -n)" bash -n "$CFG"
    igual "reparar $n: o nome do dono sai numa linha so" 'Marta export DGCLAW_AUTO_RECOVERY=on' "$(bash -c ". '$CFG'; printf '%s' \"\$DGCLAW_OWNER\"")"
done
cp "$TMP/pc.json" "$PC"; cp "$TMP/config-antes.sh" "$CFG"; sem_copias

echo "reparar: os demais ajustes numericos do vigia tambem sobrevivem"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias
printf 'export DGCLAW_WATCHDOG_MAX_RESTARTS=1\nexport DGCLAW_WATCHDOG_WINDOW_MIN=120\n' >>"$CFG"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "o teto de reinicios sobrevive" grep -qx "export DGCLAW_WATCHDOG_MAX_RESTARTS='1'" "$CFG"
afirma "a janela sobrevive" grep -qx "export DGCLAW_WATCHDOG_WINDOW_MIN='120'" "$CFG"

# Fora da gramatica o arquivo inteiro e ambiguo: nenhum ajuste passa e o reinicio
# automatico fica off. O arquivo e regravado do mesmo jeito e o antigo fica ao lado. Nada dele e executado.
auto_de() { env -u DGCLAW_AUTO_RECOVERY bash -c ". '$CFG'; printf '%s' \"\$DGCLAW_AUTO_RECOVERY\""; }
# shellcheck disable=SC2016 # o $(id) vai literal para o arquivo
for ruim in "DGCLAW_PROVA_MIN=5 DGCLAW_AUTO_RECOVERY=off" "true && export DGCLAW_AUTO_RECOVERY=off" \
    "export DGCLAW_AUTO_RECOVERY=\$(touch $TMP/nao-pode)" "export DGCLAW_PROVA_MIN=5; touch $TMP/nao-pode" \
    "export DGCLAW_AUTO_RECOVERY=on#x" "  export DGCLAW_PROVA_MIN=5" 'export NOTA="um' \
    'export DGCLAW_MUDO_MIN="$(id)"'; do
    cp "$TMP/config-antes.sh" "$CFG"; sem_copias
    printf 'export DGCLAW_SESSAO_TETO_MB=50\n%s\n' "$ruim" >>"$CFG"; cp "$CFG" "$TMP/config-ruim.sh"
    antigo="$(stat -c '%i %a' "$CFG")"
    linha="$(wc -l <"$CFG")"
    dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
    igual "ambiguo ($ruim): o reparar termina com 0" "0" "$?"
    nega "o conteudo do agente sai do config.sh ($ruim)" grep -q 'nao-pode\|PATH=\|true &&' "$CFG"
    nega "nenhum ajuste e transportado ($ruim)" grep -q 'DGCLAW_SESSAO_TETO_MB\|DGCLAW_PROVA_MIN' "$CFG"
    igual "reinicio automatico off ($ruim)" "off" "$(auto_de)"
    igual "o antigo fica guardado ao lado" "$(cat "$TMP/config-ruim.sh")" "$(cat "$(copia)")"
    igual "a copia e o proprio arquivo retirado (mesmo inode e modo)" "$antigo" "$(stat -c '%i %a' "$(copia)")"
    afirma "o aviso diz a linha e onde esta a copia" grep -q "aviso.*arquivo ambiguo: linha $linha.*$(copia)" "$TMP/o.txt"
    afirma "e como religar" grep -q 'DESLIGADO.*Para religar' "$TMP/o.txt"
    nega "sem o conteudo da linha no aviso" grep -q 'nao-pode\|true &&' "$TMP/o.txt"
    nega "nada do arquivo foi executado" test -e "$TMP/nao-pode"
done

echo "reparar: atribuicao repetida, vale a ultima, como no shell"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias
printf 'export DGCLAW_AUTO_RECOVERY=off\nexport DGCLAW_MUDO_MIN=30\nexport DGCLAW_AUTO_RECOVERY=on\nexport DGCLAW_MUDO_MIN=40 # testar\n' >>"$CFG"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "o on depois do off religa" "on" "$(auto_de)"
afirma "o ultimo numero vale" grep -qx "export DGCLAW_MUDO_MIN='40'" "$CFG"
nega "sem aviso do config.sh" grep -q 'aviso.*config.sh' "$TMP/o.txt"

echo "reparar: linha que se le mas traz valor invalido perde so o proprio ajuste"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias
printf "export DGCLAW_SESSAO_TETO_MB=50\nexport DGCLAW_MUDO_MIN='\$(touch %s)'\n" "$TMP/nao-pode" >>"$CFG"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "o ajuste entendido fica" grep -qx "export DGCLAW_SESSAO_TETO_MB='50'" "$CFG"
nega "o invalido sai" grep -q 'DGCLAW_MUDO_MIN' "$CFG"
afirma "avisa a linha sem desligar" grep -q "aviso.*(DGCLAW_MUDO_MIN).*padrao" "$TMP/o.txt"
nega "sem dizer que desligou" grep -q 'DESLIGADO' "$TMP/o.txt"

echo "reparar: nome do agente em varias linhas sai numa so"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias; cp "$RJ" "$TMP/rj-nome.json"
jq '.config.name = "Ci\nda"' "$TMP/rj-nome.json" >"$TMP/rj2.json" && cat "$TMP/rj2.json" >"$RJ"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar com nome em duas linhas termina com 0" "0" "$?"
afirma "o nome sai numa linha so" grep -qx "export DGCLAW_NAME='Ci da'" "$CFG"
cat "$TMP/rj-nome.json" >"$RJ"

echo "reparar: link recusado pelo sistema, a copia sai por temporario sem sobrescrever"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias; echo 'export PATH=/tmp' >>"$CFG"; cp "$CFG" "$TMP/config-ruim.sh"
antigo="$(stat -c '%i' "$CFG")"
mkdir -p "$TMP/sem-link"
printf '#!/bin/sh\ncase "$*" in *config.sh.antigo-*) exit 1 ;; esac\nexec %s "$@"\n' "$(command -v ln)" >"$TMP/sem-link/ln"; chmod 755 "$TMP/sem-link/ln"
PATH="$TMP/sem-link:$PATH" "$CLI" agente reparar cida >"$TMP/o.txt" 2>&1
igual "sem link: o reparar termina com 0" "0" "$?"
igual "sem link: a copia traz o arquivo anterior" "$(cat "$TMP/config-ruim.sh")" "$(cat "$(copia)")"
nega "sem link: e uma copia, nao o mesmo arquivo" test "$(stat -c '%i' "$(copia)")" = "$antigo"
igual "sem link: nenhum temporario sobra" "1" "$(copias | wc -l)"
sem_copias

echo "reparar: reinicio automatico dentro de um if fica off"
grep -v '^export DGCLAW_AUTO_RECOVERY=' "$TMP/config-antes.sh" >"$CFG"; sem_copias
printf 'export DGCLAW_AUTO_RECOVERY=off\nif false; then\n  export DGCLAW_AUTO_RECOVERY=on\nfi\n' >>"$CFG"; cp "$CFG" "$TMP/config-ruim.sh"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "o on dentro do if false nao religa" "off" "$(auto_de)"
igual "a copia e o arquivo anterior" "$(cat "$TMP/config-ruim.sh")" "$(cat "$(copia)")"
afirma "com o aviso de desligado" grep -q 'aviso.*arquivo ambiguo.*DESLIGADO' "$TMP/o.txt"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "o segundo reparar nao muda nada" grep -q "config.sh do agente ja estava atualizado" "$TMP/o.txt"

echo "reparar: config.sh maior que o lido nao religa o reinicio automatico"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias
{ printf 'export DGCLAW_SESSAO_TETO_MB=50\n'; yes '# enchimento' | head -n 100000; printf 'export DGCLAW_AUTO_RECOVERY=off\n'; } >>"$CFG"
cp "$CFG" "$TMP/config-ruim.sh"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar de arquivo grande termina com 0" "0" "$?"
igual "reinicio automatico off" "off" "$(auto_de)"
nega "nenhum ajuste e transportado" grep -q 'DGCLAW_SESSAO_TETO_MB' "$CFG"
afirma "a copia e inteira" cmp -s "$TMP/config-ruim.sh" "$(copia)"
afirma "o aviso diz o tamanho" grep -q 'passa de 65536 bytes.*DESLIGADO' "$TMP/o.txt"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
afirma "o segundo reparar nao muda nada" grep -q "config.sh do agente ja estava atualizado" "$TMP/o.txt"

echo "reparar: a copia nao segue um link plantado pelo agente"
cp "$TMP/config-antes.sh" "$CFG"; sem_copias; mkdir -p "$TMP/fora"
for n in $(seq 0 30); do ln -s "$TMP/fora/alvo" "$CFG.antigo-$(date -d "+$n sec" +%Y%m%d-%H%M%S)"; done
printf 'true && export DGCLAW_AUTO_RECOVERY=off\n' >>"$CFG"
cp "$CFG" "$TMP/config-ruim.sh"
nega "nome ja ocupado: o reparar falha" dgclaw agente reparar cida
nega "nada gravado fora da casa" test -n "$(ls -A "$TMP/fora")"
igual "o config.sh fica como estava" "$(cat "$TMP/config-ruim.sh")" "$(cat "$CFG")"
sem_copias

echo "reparar: sem panel/config.json o dono vem do config.sh antigo"
rm -f "$LIB/agentes/duda/home/.dgclaw/panel/config.json"
dgclaw agente reparar duda >"$TMP/o.txt" 2>&1
igual "dono com aspas e cifrao sobrevive pelo config.sh antigo" "O'Neil \$USER" "$(bash -c ". '$CFG2'; printf '%s' \"\$DGCLAW_OWNER\"")"

echo "reparar: garante o gancho do Modo foco no runner.json"
GANCHO="node /opt/dgclaw/app/scripts/foco-hook.mjs"
igual "agente novo ja nasce com o gancho" "1" "$(jq --arg g "$GANCHO" '[.config.promptHooks[] | select(. == $g)] | length' "$RJ")"
jq '.config.promptHooks = ["echo meu-gancho"]' "$RJ" >"$TMP/rj.json" && cat "$TMP/rj.json" >"$RJ"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar sem o gancho sai com 0" "0" "$?"
igual "acrescenta o gancho que faltava" "1" "$(jq --arg g "$GANCHO" '[.config.promptHooks[] | select(. == $g)] | length' "$RJ")"
igual "agente reparado ganha tambem o gancho de novidades" "1" "$(jq '[.config.promptHooks[] | select(. == "node /opt/dgclaw/app/scripts/novidades-hook.mjs")] | length' "$RJ")"
igual "preserva os outros promptHooks" "echo meu-gancho" "$(jq -r '.config.promptHooks[0]' "$RJ")"
igual "preserva o resto do runner.json" "codex-cli" "$(jq -r .config.provider "$RJ")"
afirma "diz o que fez e como reiniciar" grep -q "dgclaw agente reiniciar cida" "$TMP/o.txt"
igual "runner.json segue 444" "444" "$(stat -c %a "$RJ")"
cp "$RJ" "$TMP/rj-antes.json"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
igual "reparar de novo sai com 0" "0" "$?"
igual "idempotente: o arquivo nao muda" "$(cat "$TMP/rj-antes.json")" "$(cat "$RJ")"
nega "idempotente: nao repete a mensagem" grep -q "gancho do Modo foco acrescentado" "$TMP/o.txt"
printf '{quebrado' >"$RJ"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
nega "runner.json quebrado nao sai com 0" test "$?" = 0
afirma "explica o que, onde e o que fazer" grep -q "runner.json.*nao mexi nele" "$TMP/o.txt"
igual "runner.json quebrado nao foi sobrescrito" "{quebrado" "$(cat "$RJ")"
cp "$TMP/rj-antes.json" "$RJ"

echo "reparar: .dgclaw trocada por link e recusada"
H3="$LIB/agentes/cida/home"
mkdir -p "$TMP/fora"
mv "$H3/.dgclaw" "$TMP/dgclaw-cida-guardada"
ln -s "$TMP/fora" "$H3/.dgclaw"
dgclaw agente reparar cida >"$TMP/o.txt" 2>&1
nega "reparar com .dgclaw em link nao sai com 0" test "$?" = 0
afirma "explica que a pasta e um link" grep -q "nao gravo como root fora da casa" "$TMP/o.txt"
nega "nada foi gravado fora da casa" test -e "$TMP/fora/config.sh"
rm "$H3/.dgclaw" && mv "$TMP/dgclaw-cida-guardada" "$H3/.dgclaw"

fim
