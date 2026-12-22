#!/usr/bin/env bash
# Pacotes da imagem dos agentes em duas vias (docs/ATUALIZACAO-DE-PACOTES.md): o corte de data que vai no
# podman build, os urgentes lidos do arquivo da ronda, o snapshot fora do ar, o "imagem status", os scripts
# de dentro da imagem (apt-corte.sh e pacotes-urgentes.sh, com apt de mentira) e o Containerfile.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar
CF="$REPO/container/Containerfile"
URG="$LIB/seguranca/imagem-urgentes.json"
epoch() { date -u -d "$1" +%s; }
construir() { dgclaw imagem construir --agora >"$TMP/o.txt" 2>&1; }
ultimo_build() { grep '^podman build --http-proxy' "$STUB_LOG" | grep -- '--build-arg PACOTES_CORTE=' | tail -n 1; }
export DGCLAW_ARQUITETURA=amd64

echo "corte: segunda-feira 00:00 UTC mais recente com 7 dias completos"
corte_de() { DGCLAW_AGORA_EPOCH="$(epoch "$1")" construir; ultimo_build | grep -o 'PACOTES_CORTE=[0-9TZ]*' | cut -d= -f2; }
igual "segunda 00:00 em ponto: exatamente 7 dias antes" "20261214T000000Z" "$(corte_de '2026-12-21 00:00:00')"
igual "segunda um segundo antes: a segunda anterior" "20261207T000000Z" "$(corte_de '2026-12-20 23:59:59')"
igual "domingo" "20261207T000000Z" "$(corte_de '2026-12-20 12:00:00')"
igual "quarta" "20261214T000000Z" "$(corte_de '2026-12-23 08:00:00')"
igual "virada de ano (segunda 04/01)" "20261228T000000Z" "$(corte_de '2027-01-04 00:00:00')"
igual "virada de ano (domingo 03/01)" "20261221T000000Z" "$(corte_de '2027-01-03 23:00:00')"
igual "virada de ano (quinta 31/12)" "20261221T000000Z" "$(corte_de '2026-12-31 10:00:00')"
a="$(corte_de '2026-12-22 03:00:00')"; b="$(corte_de '2026-12-27 22:00:00')"
igual "duas construcoes na mesma semana: mesmo corte" "$a" "$b"
c1="$(DGCLAW_AGORA_EPOCH="$(epoch '2026-12-22 03:00:00')" construir; ultimo_build | sed 's/agente-imagem-iid\.[A-Za-z0-9]*/iid/')"
c2="$(DGCLAW_AGORA_EPOCH="$(epoch '2026-12-27 22:00:00')" construir; ultimo_build | sed 's/agente-imagem-iid\.[A-Za-z0-9]*/iid/')"
igual "a linha do podman build e a mesma nas duas construcoes" "$c1" "$c2"
afirma "o build leva PACOTES_URGENTES (vazio sem arquivo)" bash -c "echo '$c1' | grep -q -- '--build-arg PACOTES_URGENTES= '"

echo "snapshot fora do ar"
DGCLAW_AGORA_EPOCH="$(epoch "2026-12-22 03:00:00")"; export DGCLAW_AGORA_EPOCH
touch "$STUB_ESTADO/snapshot-fora"
: >"$STUB_LOG"
construir; rc=$?
igual "com imagem pronta: a construcao para com erro" "1" "$rc"
afirma "o erro diz que a imagem atual continua em uso" grep -q "imagem atual continua em uso" "$TMP/o.txt"
nega "com imagem pronta: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
touch "$STUB_ESTADO/sem-imagem"
: >"$STUB_LOG"
construir; rc=$?
igual "sem imagem nenhuma: constroi" "0" "$rc"
afirma "sem imagem: avisa que constroi sem a espera" grep -q "sem a espera de 7 dias" "$TMP/o.txt"
afirma "sem imagem: PACOTES_CORTE vazio" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '--build-arg PACOTES_CORTE= '"
rm -f "$STUB_ESTADO/snapshot-fora" "$STUB_ESTADO/sem-imagem"

echo "fora do amd64: nao confere o snapshot"
touch "$STUB_ESTADO/snapshot-fora"
: >"$STUB_LOG"
DGCLAW_ARQUITETURA=arm64 construir; rc=$?
igual "arm64 com snapshot fora do ar: constroi" "0" "$rc"
nega "arm64: nao consultou o snapshot" grep -q 'snapshot.ubuntu.com' "$STUB_LOG"
afirma "arm64: avisa que entra sem a espera" grep -q "so atende amd64" "$TMP/o.txt"
afirma "arm64: PACOTES_CORTE vazio" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '--build-arg PACOTES_CORTE= '"
afirma "arm64: PACOTES_SEMANA e a segunda-feira da semana" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '--build-arg PACOTES_SEMANA=20261214T000000Z '"
sem1="$(DGCLAW_ARQUITETURA=arm64 corte_de '2026-12-23 08:00:00' >/dev/null; ultimo_build | grep -o 'PACOTES_SEMANA=[0-9TZ]*')"
sem2="$(DGCLAW_ARQUITETURA=arm64 corte_de '2026-12-30 08:00:00' >/dev/null; ultimo_build | grep -o 'PACOTES_SEMANA=[0-9TZ]*')"
afirma "arm64: a semana muda de uma semana para a outra (refaz a camada do apt)" test "$sem1" != "$sem2" -a -n "$sem1" -a -n "$sem2"
rm -f "$STUB_ESTADO/snapshot-fora"

echo "urgentes"
mkdir -p "$LIB/seguranca"
cat >"$URG" <<'JSON'
{"formato":1,"gerado_em":"2026-12-21T12:00:00Z","urgentes":[
 {"pacote":"openssl","versao_minima":"3.0.13-0ubuntu3.9","aviso":"USN-1","fonte":"ubuntu","gravidade":"alta","visto_em":"2026-12-21T12:00:00Z"},
 {"pacote":"libssl3t64","versao_minima":"3.0.13-0ubuntu3.9","aviso":"USN-1","fonte":"ubuntu","gravidade":"alta"},
 {"pacote":"curl","versao_minima":"8.5.0-2ubuntu10.9","aviso":"CVE-2026-1","fonte":"ubuntu","gravidade":"critica"}
]}
JSON
chmod 600 "$URG"
: >"$STUB_LOG"
construir; rc=$?
igual "com urgentes validos: constroi" "0" "$rc"
ln_="$(ultimo_build)"
afirma "os tres itens entram, em ordem estavel" bash -c "echo '$ln_' | grep -q -- '--build-arg PACOTES_URGENTES=curl=8.5.0-2ubuntu10.9 libssl3t64=3.0.13-0ubuntu3.9 openssl=3.0.13-0ubuntu3.9 '"
# Arquivo que existe mas nao serve: com imagem pronta a construcao PARA (seguir sem urgentes trocaria a imagem
# corrigida por outra sem as correcoes); sem imagem nenhuma avisa e segue sem urgentes.
item_ruim() {
    local rotulo="$1" conteudo="$2" esperado="$3"
    printf '%s\n' "$conteudo" >"$URG"
    : >"$STUB_LOG"
    construir; rc=$?
    igual "$rotulo: com imagem pronta a construcao para" "1" "$rc"
    afirma "$rotulo: o erro diz que a imagem atual continua e manda rodar a ronda" bash -c "grep -q 'imagem atual continua em uso' '$TMP/o.txt' && grep -q 'dgclaw seguranca rodar' '$TMP/o.txt'"
    afirma "$rotulo: o erro diz o que estava errado" grep -q "$esperado" "$TMP/o.txt"
    nega "$rotulo: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
    touch "$STUB_ESTADO/sem-imagem"
    : >"$STUB_LOG"
    construir; rc=$?
    igual "$rotulo: sem imagem nenhuma constroi" "0" "$rc"
    afirma "$rotulo: sem imagem avisa" grep -q "construo sem pacotes urgentes" "$TMP/o.txt"
    afirma "$rotulo: sem imagem a lista vai vazia" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '--build-arg PACOTES_URGENTES= '"
    rm -f "$STUB_ESTADO/sem-imagem"
}
item_ruim "nome com ponto e virgula" '{"formato":1,"urgentes":[{"pacote":"x; rm -rf /","versao_minima":"1.0"}]}' "fora do formato"
item_ruim "versao com opcao extra" '{"formato":1,"urgentes":[{"pacote":"git","versao_minima":"1.0 --build-arg X=1"}]}' "fora do formato"
# shellcheck disable=SC2016 # o $(id) entre aspas simples e de proposito: o teste confere que ele nao e executado
item_ruim "versao com substituicao" '{"formato":1,"urgentes":[{"pacote":"vim","versao_minima":"$(id)"}]}' "fora do formato"
item_ruim "nome com quebra de linha" '{"formato":1,"urgentes":[{"pacote":"nano\nOUTRA","versao_minima":"1.0"}]}' "fora do formato"
item_ruim "versao que nao e texto" '{"formato":1,"urgentes":[{"pacote":"jq","versao_minima":7}]}' "fora do formato"
item_ruim "item sem gravidade valida" '{"formato":1,"urgentes":[{"pacote":"curl","versao_minima":"8.5","gravidade":7}]}' "fora do formato"
item_ruim "item sem pacote" '{"formato":1,"urgentes":[{"versao_minima":"1.0"}]}' "fora do formato"
item_ruim "um bom e um ruim" '{"formato":1,"urgentes":[{"pacote":"curl","versao_minima":"8.5"},"texto"]}' "fora do formato"
item_ruim "formato desconhecido" '{"formato":2,"urgentes":[]}' "nao consegui ler"
item_ruim "arquivo que nao e json" 'isto nao e json' "nao consegui ler"
item_ruim "dois documentos" '{"formato":1,"urgentes":[]}{"formato":1,"urgentes":[]}' "nao consegui ler"
item_ruim "so espaco" '   ' "nao consegui ler"
item_ruim "sem a chave urgentes" '{"formato":1}' "nao consegui ler"
item_ruim "lista que nao e lista" '{"formato":1,"urgentes":{}}' "nao consegui ler"
# ruim por causa da leitura, nao do formato: UTF-8 invalido, diretorio, link quebrado, tamanho acima do limite
item_ruim "UTF-8 invalido" $'{"formato":1,"urgentes":[],"x":"\xff\xfe"}' "nao consegui ler"
item_ruim "lista no lugar de objeto" '[]' "nao consegui ler"
item_ruim "campo urgentes com tipo errado" '{"formato":1,"urgentes":"x"}' "nao consegui ler"
ruim_especial() {
    local rotulo="$1"
    : >"$STUB_LOG"
    construir; rc=$?
    igual "$rotulo: com imagem pronta a construcao para" "1" "$rc"
    afirma "$rotulo: o erro diz que nao conseguiu ler" grep -q "nao consegui ler" "$TMP/o.txt"
    nega "$rotulo: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
}
n_urgentes() { jq -nc --argjson n "$1" '{formato:1,urgentes:[range($n) | {pacote:"p\(.)",versao_minima:"1.0",gravidade:"alta"}]}' >"$URG"; }
n_urgentes 500
construir; rc=$?
igual "500 urgentes (o teto): constroi" "0" "$rc"
n_urgentes 501
: >"$STUB_LOG"
construir; rc=$?
igual "501 urgentes: a construcao para" "1" "$rc"
afirma "501 urgentes: o erro diz o teto" grep -q "mais que o teto de 500" "$TMP/o.txt"
nega "501 urgentes: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
rm -f "$URG"
printf '{"formato":1,"urgentes":[]}\n' >"$TMP/lista-antiga.json"
ln -s "$TMP/lista-antiga.json" "$URG"
ruim_especial "link para arquivo valido"
rm -f "$URG"; mkdir "$URG"
ruim_especial "diretorio no lugar do arquivo"
rmdir "$URG"
ln -s "$TMP/nao-existe" "$URG"
ruim_especial "link quebrado"
rm -f "$URG"
head -c 1048577 /dev/zero | tr '\0' ' ' >"$URG"
ruim_especial "arquivo acima de 1 MiB"
rm -f "$URG"
: >"$STUB_LOG"
: >"$URG"
: >"$STUB_LOG"
construir; rc=$?
igual "arquivo com zero bytes: com imagem pronta a construcao para" "1" "$rc"
nega "arquivo com zero bytes: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
touch "$STUB_ESTADO/imagem-exists-erro"
printf 'isto nao e json\n' >"$URG"
: >"$STUB_LOG"
construir; rc=$?
igual "podman image exists com erro (125) e arquivo ruim: para, nao trata como primeira instalacao" "1" "$rc"
afirma "erro do exists: a mensagem diz o codigo" grep -q "codigo 125" "$TMP/o.txt"
nega "erro do exists: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
printf '{"formato":1,"urgentes":[]}\n' >"$URG"
touch "$STUB_ESTADO/snapshot-fora"
: >"$STUB_LOG"
construir; rc=$?
igual "podman image exists com erro e snapshot fora: para em vez de construir sem corte" "1" "$rc"
nega "erro do exists com snapshot fora: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
rm -f "$STUB_ESTADO/imagem-exists-erro" "$STUB_ESTADO/snapshot-fora"
printf '{"formato":1,"urgentes":[]}\n' >"$URG"
construir; rc=$?
igual "lista vazia e valida: constroi" "0" "$rc"
rm -f "$URG"
: >"$STUB_LOG"
construir; rc=$?
igual "arquivo ausente: constroi" "0" "$rc"
afirma "arquivo ausente: lista vazia, sem aviso" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '--build-arg PACOTES_URGENTES= ' && ! grep -q 'fora do formato\|nao consegui ler' '$TMP/o.txt'"
rm -f "$URG"

echo "inventario da imagem para a ronda (guardado na construcao, um arquivo por id)"
INV="$LIB/seguranca/imagens/0123456789ab.json"
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n' >"$STUB_ESTADO/imagem-id"
rm -f "$INV"; : >"$STUB_LOG"
construir; rc=$?
igual "construcao com inventario: termina com 0" "0" "$rc"
afirma "grava <id>.json com o ecossistema e os pacotes da imagem" bash -c "jq -e '.formato == 1 and .eco == \"Ubuntu:24.04:LTS\" and (.dpkg | test(\"openssl\"))' '$INV' >/dev/null"
igual "o arquivo e 0600" "600" "$(stat -c %a "$INV")"
afirma "a construcao leu a imagem sem rede e sem baixar nada" grep -q 'run --rm --pull=never --network=none --http-proxy=false --user=65534:65534 --cap-drop=all --security-opt=no-new-privileges --entrypoint' "$STUB_LOG"
rm -f "$INV"; touch "$STUB_ESTADO/os-release-falha"
construir; rc=$?
igual "leitura do os-release que falha: a construcao termina com 0 (imagem nao e desfeita)" "0" "$rc"
afirma "os-release que falha: avisa" grep -q "nao consegui ler o os-release" "$TMP/o.txt"
nega "os-release que falha: nao grava arquivo" test -e "$INV"
rm -f "$STUB_ESTADO/os-release-falha"; touch "$STUB_ESTADO/dpkg-falha"
construir; rc=$?
igual "dpkg-query que falha: termina com 0" "0" "$rc"
afirma "dpkg-query que falha: avisa" grep -q "dpkg-query na imagem" "$TMP/o.txt"
nega "dpkg-query que falha: nao grava arquivo" test -e "$INV"
rm -f "$STUB_ESTADO/dpkg-falha"
printf 'NAME="Outro"\nID=debian\nVERSION_ID="12"\n' >"$STUB_ESTADO/os-release-imagem"
construir; rc=$?
igual "imagem que nao e Ubuntu: termina com 0" "0" "$rc"
afirma "imagem que nao e Ubuntu: avisa" grep -q "nao e um Ubuntu reconhecido" "$TMP/o.txt"
rm -f "$STUB_ESTADO/os-release-imagem" "$STUB_ESTADO/imagem-id"

echo "inventario da imagem: o id completo vem do --iidfile, uma vez so (a tag pode andar durante a construcao)"
IID_A="aaaaaaaaaaaa1111111111111111111111111111111111111111111111111111"
IID_B="bbbbbbbbbbbb2222222222222222222222222222222222222222222222222222"
printf '%s\n' "$IID_B" >"$STUB_ESTADO/imagem-id"       # o que a tag aponta agora (outra construcao a moveu)
printf '%s\n' "$IID_A" >"$STUB_ESTADO/iid-conteudo"    # o que ESTA construcao gerou
rm -f "$LIB/seguranca/imagens/"*.json; : >"$STUB_LOG"
construir; rc=$?
igual "tag que andou: termina com 0" "0" "$rc"
afirma "tag que andou: o arquivo leva o id da construcao (aaaaaaaaaaaa), nao o da tag" test -f "$LIB/seguranca/imagens/aaaaaaaaaaaa.json"
nega "tag que andou: nenhum arquivo com o id da tag (bbbbbbbbbbbb)" test -e "$LIB/seguranca/imagens/bbbbbbbbbbbb.json"
afirma "as leituras (os-release, dpkg-query, venv e pip) usam o id completo, nunca a tag" bash -c "grep -c -- '$IID_A' '$STUB_LOG' | grep -qx 4 && ! grep 'entrypoint' '$STUB_LOG' | grep -q 'dgclaw-agente'"
rm -f "$LIB/seguranca/imagens/"*.json
printf 'sha256:%s\n' "$IID_A" >"$STUB_ESTADO/iid-conteudo"
construir; rc=$?
afirma "id com prefixo sha256: e aceito" test -f "$LIB/seguranca/imagens/aaaaaaaaaaaa.json"
# "ruim" nunca vira id: arquivo vazio, lixo, duas linhas e id curto avisam e nao gravam nada
for ruim in "" "isto nao e um id" "$IID_A"$'\n'"$IID_B" "${IID_A:0:32}"$'\n'"${IID_A:32}" "${IID_A:0:40}"; do
    rm -f "$LIB/seguranca/imagens/"*.json
    printf '%s' "$ruim" >"$STUB_ESTADO/iid-conteudo"
    construir; rc=$?
    igual "id ruim ($(printf '%s' "$ruim" | head -c 12 | tr '\n' '|')): termina com 0 (a imagem nao e desfeita)" "0" "$rc"
    afirma "id ruim: avisa o que fazer" grep -q "nao consegui o id completo da imagem" "$TMP/o.txt"
    nega "id ruim: nao grava inventario" bash -c "ls '$LIB/seguranca/imagens/'*.json >/dev/null 2>&1"
done
rm -f "$STUB_ESTADO/iid-conteudo" "$STUB_ESTADO/imagem-id" "$LIB/seguranca/imagens/"*.json

echo "inventario: pacotes Python da imagem, imagem sem venv e lista acima de 128 KiB"
printf '%s\n' "$IID_A" >"$STUB_ESTADO/imagem-id"
INVA="$LIB/seguranca/imagens/aaaaaaaaaaaa.json"
construir; rc=$?
afirma "o inventario leva o pip list da imagem, sem semVenv" bash -c "jq -e '.pip == \"requests==2.34.2\" and (has(\"semVenv\") | not)' '$INVA' >/dev/null"
rm -f "$INVA"; touch "$STUB_ESTADO/sem-venv"
construir; rc=$?
afirma "imagem sem /opt/venv: pip vazio com semVenv" bash -c "jq -e '.pip == \"\" and .semVenv == true' '$INVA' >/dev/null"
rm -f "$STUB_ESTADO/sem-venv" "$INVA"
for falha_ in pip-falha venv-erro; do
    touch "$STUB_ESTADO/$falha_"
    construir; rc=$?
    igual "$falha_: a construcao termina com 0" "0" "$rc"
    afirma "$falha_: avisa" grep -q "nao guardei a lista de pacotes" "$TMP/o.txt"
    nega "$falha_: nao grava inventario" test -e "$INVA"
    rm -f "$STUB_ESTADO/$falha_"
done
awk 'BEGIN { for (i = 0; i < 4000; i++) printf "pacote%d\t1.0-%d\tfonte%d\t1.0-%d\n", i, i, i, i }' >"$STUB_ESTADO/dpkg-imagem"
afirma "a lista do teste passa de 128 KiB" bash -c "[ \"\$(wc -c <'$STUB_ESTADO/dpkg-imagem')\" -gt 131072 ]"
construir; rc=$?
afirma "lista grande: guardada inteira" bash -c "jq -e '.dpkg | split(\"\\n\") | map(select(. != \"\")) | length == 4000' '$INVA' >/dev/null"
nega "nao sobra arquivo temporario" bash -c "ls '$LIB/seguranca/imagens/'.gravando.* >/dev/null 2>&1"
rm -f "$STUB_ESTADO/dpkg-imagem" "$STUB_ESTADO/imagem-id" "$LIB/seguranca/imagens/"*.json

echo "duas construcoes ao mesmo tempo: uma por vez, e a segunda le os urgentes so depois"
urg_de() { printf '{"formato":1,"urgentes":[{"pacote":"%s","versao_minima":"1.0","gravidade":"alta"}]}\n' "$1" >"$URG"; }
printf '3' >"$STUB_ESTADO/build-demora"
urg_de primeiro; : >"$STUB_LOG"
dgclaw imagem construir --agora >"$TMP/o1.txt" 2>&1 &
p1=$!
for _ in $(seq 100); do grep -q build-inicio "$STUB_LOG" && break; sleep 0.1; done
urg_de segundo
dgclaw imagem construir --agora >"$TMP/o2.txt" 2>&1; rc2=$?
wait "$p1"; rc1=$?
igual "as duas terminam com 0" "0 0" "$rc1 $rc2"
igual "nunca duas construcoes juntas" "build-inicio build-fim build-inicio build-fim" "$(grep -x 'build-inicio\|build-fim' "$STUB_LOG" | tr '\n' ' ' | sed 's/ $//')"
afirma "a segunda avisa que esta esperando" grep -q "outra construcao da imagem esta em andamento" "$TMP/o2.txt"
afirma "a segunda usa a lista lida depois da espera" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | tail -n 1 | grep -q 'PACOTES_URGENTES=segundo=1.0 '"
nega "nao sobra iidfile da construcao" bash -c "ls '$DGCLAW_RAIZ/var/lib/dgclaw-imagens/'agente-imagem-iid* >/dev/null 2>&1"
rm -f "$STUB_ESTADO/build-demora" "$URG"

echo "duas construcoes com respostas diferentes do snapshot: a segunda decide so depois de pegar a trava"
printf '3' >"$STUB_ESTADO/build-demora"
touch "$STUB_ESTADO/sem-imagem"; : >"$STUB_LOG"
dgclaw imagem construir --agora >"$TMP/o1.txt" 2>&1 &
p1=$!
for _ in $(seq 100); do grep -q build-inicio "$STUB_LOG" && break; sleep 0.1; done
touch "$STUB_ESTADO/snapshot-fora"
dgclaw imagem construir --agora >"$TMP/o2.txt" 2>&1 &
p2=$!
for _ in $(seq 100); do grep -q "outra construcao da imagem esta em andamento" "$TMP/o2.txt" && break; sleep 0.1; done
rm -f "$STUB_ESTADO/sem-imagem"   # a primeira construcao publicou a imagem
wait "$p1"; rc1=$?; wait "$p2"; rc2=$?
igual "a primeira constroi e a segunda para" "0 1" "$rc1 $rc2"
afirma "a segunda diz que a imagem atual continua em uso" grep -q "imagem atual continua em uso" "$TMP/o2.txt"
nega "nenhuma construcao sem corte" grep -q -- '--build-arg PACOTES_CORTE= ' "$STUB_LOG"
rm -f "$STUB_ESTADO/build-demora" "$STUB_ESTADO/snapshot-fora"

echo "imagem personalizada em DGCLAW_IMAGEM nunca e sobrescrita"
: >"$STUB_LOG"
DGCLAW_IMAGEM=registro.exemplo.org/minha/imagem:1 construir; rc=$?
igual "imagem personalizada: constroi" "0" "$rc"
afirma "imagem personalizada: publica nas tags do DG Claw" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '-t localhost/dgclaw-agente:latest '"
nega "imagem personalizada: nao vira tag do build" grep -q -- '-t registro.exemplo.org/minha/imagem:1' "$STUB_LOG"
: >"$STUB_LOG"
DGCLAW_IMAGEM=localhost/dgclaw-agente:meu construir
afirma "tag administrada propria continua publicada" bash -c "grep '^podman build --http-proxy' '$STUB_LOG' | grep -q -- '-t localhost/dgclaw-agente:meu '"
touch "$STUB_ESTADO/snapshot-fora"; : >"$STUB_LOG"
DGCLAW_IMAGEM=registro.exemplo.org/minha/imagem:1 construir
afirma "ja existe imagem? olha a tag do DG Claw, nao a personalizada" grep -q '^podman image exists localhost/dgclaw-agente:latest' "$STUB_LOG"
rm -f "$STUB_ESTADO/snapshot-fora"

echo "primeira instalacao: nenhuma tag de agente que a construcao sobrescreve pode existir"
so_existe() { printf '%s\n' "$@" >"$STUB_ESTADO/imagens-existentes"; }
touch "$STUB_ESTADO/snapshot-fora"
for t in localhost/dgclaw-agente:meu localhost/dgclaw-agente:9.9.9; do
    so_existe "$t"; : >"$STUB_LOG"
    DGCLAW_IMAGEM=localhost/dgclaw-agente:meu DGCLAW_VERSAO=9.9.9 construir; rc=$?
    igual "so $t existe e snapshot fora: a construcao para" "1" "$rc"
    nega "so $t existe: nao chamou o podman build" grep -q '^podman build --http-proxy' "$STUB_LOG"
done
rm -f "$STUB_ESTADO/snapshot-fora"
printf 'isto nao e json\n' >"$URG"
so_existe localhost/dgclaw-agente:meu; : >"$STUB_LOG"
DGCLAW_IMAGEM=localhost/dgclaw-agente:meu construir; rc=$?
igual "lista urgente ruim e so a tag configurada existe: a construcao para" "1" "$rc"
so_existe localhost/dgclaw-login-base:instalada; : >"$STUB_LOG"
construir; rc=$?
igual "so o login-base existe: nao e imagem de agente, constroi sem urgentes" "0" "$rc"
rm -f "$URG" "$STUB_ESTADO/imagens-existentes"

echo "ensaio mostra os build-arg"
dgclaw --ensaio imagem construir --agora >"$TMP/o.txt" 2>&1
afirma "o ensaio mostra PACOTES_CORTE e PACOTES_URGENTES" bash -c "grep -q 'PACOTES_CORTE=[0-9]\{8\}T000000Z' '$TMP/o.txt' && grep -q 'PACOTES_URGENTES=' '$TMP/o.txt'"

echo "imagem status mostra o corte"
printf '20261214T000000Z' >"$STUB_ESTADO/corte-imagem"
dgclaw imagem status >"$TMP/o.txt" 2>&1
afirma "status mostra a data de corte" grep -q "14/12/2026" "$TMP/o.txt"
: >"$STUB_ESTADO/corte-imagem"
dgclaw imagem status >"$TMP/o.txt" 2>&1
afirma "sem etiqueta: diz que nao ha data de corte" grep -q "sem data de corte" "$TMP/o.txt"

echo "apt-corte.sh (apt de mentira)"
F="$TMP/falsos"; mkdir -p "$F" "$TMP/aptconf" "$TMP/listas"
cat >"$F/apt-get" <<'SH'
#!/bin/sh
echo "apt-get $*" >>"$APT_LOG"
if [ "$1" = update ] && [ -e "$DGCLAW_APT_CONF" ] && [ -z "${APT_SEM_LISTA:-}" ]; then
    c="$(sed -n 's/^APT::Snapshot "\(.*\)";$/\1/p' "$DGCLAW_APT_CONF")"
    : >"$DGCLAW_APT_LISTAS/snapshot.ubuntu.com_ubuntu_${c}_dists_noble_InRelease"
    [ -n "${APT_SEM_SEGURANCA:-}" ] || : >"$DGCLAW_APT_LISTAS/snapshot.ubuntu.com_ubuntu_${c}_dists_noble-security_main_binary-amd64_Packages.lz4"
fi
exit 0
SH
# shellcheck disable=SC2016 # o ${ARQ:-amd64} e do dpkg de mentira que o printf grava, nao deste script
printf '#!/bin/sh\necho "${ARQ:-amd64}"\n' >"$F/dpkg"
chmod 755 "$F"/*
corte_sh() { env -i PATH="$F:/usr/bin:/bin" ARQ="${ARQ:-}" APT_SEM_LISTA="${APT_SEM_LISTA:-}" APT_SEM_SEGURANCA="${APT_SEM_SEGURANCA:-}" APT_LOG="$TMP/apt.log" DGCLAW_APT_CONF="$TMP/aptconf/50dgclaw-corte" DGCLAW_APT_LISTAS="$TMP/listas" sh "$REPO/container/apt-corte.sh" "$CORTE"; }
CORTE=20261214T000000Z; : >"$TMP/apt.log"; rm -f "$TMP/aptconf"/*
corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "amd64 com corte: termina com 0" "0" "$rc"
igual "todo update falha com qualquer erro, mesmo transitorio" "2" "$(grep -cx 'apt-get update --error-on=any' "$TMP/apt.log")"
igual "grava a configuracao do snapshot" 'APT::Snapshot "20261214T000000Z";' "$(cat "$TMP/aptconf/50dgclaw-corte")"
igual "ordem: update, ca-certificates, update, upgrade" "update|install|update|upgrade" "$(sed 's/^apt-get //' "$TMP/apt.log" | awk '{printf "%s%s", (NR>1?"|":""), ($1=="-y"?"upgrade":$1)}')"
afirma "ca-certificates vem antes da configuracao (arquivo atual)" bash -c "sed -n 2p '$TMP/apt.log' | grep -q 'ca-certificates'"
afirma "o upgrade roda com -y" grep -q 'apt-get -y .*upgrade' "$TMP/apt.log"
CORTE=20261214T000000Z; : >"$TMP/apt.log"; rm -f "$TMP/aptconf"/*
ARQ=arm64 corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "arm64: termina com 0" "0" "$rc"
nega "arm64: nao grava a configuracao" test -e "$TMP/aptconf/50dgclaw-corte"
afirma "arm64: avisa" grep -q "so atende amd64" "$TMP/err"
afirma "arm64: o upgrade roda do mesmo jeito" grep -q 'upgrade' "$TMP/apt.log"
CORTE=""; : >"$TMP/apt.log"; rm -f "$TMP/aptconf"/*
corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "sem corte: termina com 0" "0" "$rc"
nega "sem corte: nao grava a configuracao" test -e "$TMP/aptconf/50dgclaw-corte"
afirma "sem corte: avisa" grep -q "sem PACOTES_CORTE" "$TMP/err"
afirma "sem corte: o upgrade roda do mesmo jeito" grep -q 'upgrade' "$TMP/apt.log"
CORTE='2026-12-14; rm -rf /'; : >"$TMP/apt.log"
corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "corte fora do formato: falha" "1" "$rc"
afirma "corte fora do formato: o erro diz o formato" grep -q "AAAAMMDDTHHMMSSZ" "$TMP/err"
nega "corte fora do formato: nao chamou o apt" test -s "$TMP/apt.log"
CORTE=20261214T000000Z; : >"$TMP/apt.log"
env -i PATH="$F:/usr/bin:/bin" ARQ=arm64 APT_LOG="$TMP/apt.log" DGCLAW_APT_CONF="$TMP/aptconf/50dgclaw-corte" DGCLAW_APT_LISTAS="$TMP/listas" sh "$REPO/container/apt-corte.sh" "" "20261214T000000Z" >/dev/null 2>"$TMP/err"; rc=$?
igual "segundo argumento (semana) valido, sem corte: termina com 0" "0" "$rc"
env -i PATH="$F:/usr/bin:/bin" APT_LOG="$TMP/apt.log" DGCLAW_APT_CONF="$TMP/aptconf/50dgclaw-corte" DGCLAW_APT_LISTAS="$TMP/listas" sh "$REPO/container/apt-corte.sh" "" "amanha; id" >/dev/null 2>"$TMP/err"; rc=$?
igual "semana fora do formato: falha" "1" "$rc"
afirma "semana fora do formato: o erro diz o formato" grep -q "PACOTES_SEMANA" "$TMP/err"
CORTE=20261214T000000Z; rm -f "$TMP/aptconf"/* "$TMP/listas"/*
APT_SEM_LISTA=1 corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "snapshot que o apt nao leu: falha" "1" "$rc"
afirma "snapshot que o apt nao leu: o erro diz o que fazer" grep -q "nao leu o arquivo datado" "$TMP/err"

CORTE=20261214T000000Z; rm -f "$TMP/aptconf"/* "$TMP/listas"/*
APT_SEM_SEGURANCA=1 corte_sh >/dev/null 2>"$TMP/err"; rc=$?
igual "snapshot sem o indice de noble-security: falha" "1" "$rc"
afirma "sem noble-security: o erro diz o indice" grep -q "indice de seguranca (noble-security, amd64)" "$TMP/err"
nega "todo apt-get update da imagem usa --error-on=any" bash -c "grep -hv '^ *#' '$CF' '$REPO/container/'*.sh | grep -E 'apt-get update( *(&&|\\|\$))'"

echo "pacotes-urgentes.sh (apt e dpkg de mentira; a regra de versao e a do dpkg de verdade)"
U="$TMP/urg"; mkdir -p "$U"
# libfoo1t64: binario 2:1.5-1 da fonte foo 1.5-1 (a versao do binario difere da fonte).
cat >"$U/dpkg-query" <<'SH'
#!/bin/sh
# Depois de um apt-get install de mentira, o pacote mostra a versao instalada (arquivo em $APT_ESTADO).
for ult; do :; done
[ -z "${DPKG_ERRO:-}" ] || exit 2
if [ -e "$APT_ESTADO/$ult" ]; then
    b="$(cut -f1 "$APT_ESTADO/$ult")"; f="$(cut -f2 "$APT_ESTADO/$ult")"
    case "$*" in *'\t'*) printf '%s\t%s\n' "$b" "$f" ;; *) printf '%s' "$f" ;; esac
    exit 0
fi
case "$*" in
    *libfoo1t64) printf '2:1.2-1\t1.2-1\n' ;;
    *openssl) printf '3.0.13-0ubuntu3.4\t3.0.13-0ubuntu3.4\n' ;;
    *curl) printf '8.5.0-2ubuntu10.9\t8.5.0-2ubuntu10.9\n' ;;
    *semcandidata|*homonimo) printf '1.0-1\t1.0-1\n' ;;
    *) exit 1 ;;
esac
SH
cat >"$U/apt-cache" <<'SH'
#!/bin/sh
case "$1" in
madison)
    [ -z "${APT_MADISON_ERRO:-}" ] || exit 100
    case "$2" in
        libfoo1t64) printf ' libfoo1t64 | 2:1.9-1 | http://archive.ubuntu.com/ubuntu noble-updates/main amd64 Packages\n libfoo1t64 | 2:1.5-1 | http://security.ubuntu.com/ubuntu noble-security/main amd64 Packages\n libfoo1t64 | 2:1.2-1 | http://ports.ubuntu.com/ubuntu-ports noble/main arm64 Packages\n' ;;
        openssl) printf ' openssl | 3.0.13-0ubuntu3.9 | https://snapshot.ubuntu.com/ubuntu/1 x\n openssl | 3.0.13-0ubuntu3.6 | https://snapshot.ubuntu.com/ubuntu/1 x\n openssl | 3.0.13-0ubuntu3.4 | https://snapshot.ubuntu.com/ubuntu/1 x\n openssl | 3.0.13-0ubuntu3.5 | https://snapshot.ubuntu.com/ubuntu/1 x\n' ;;
        semcandidata) printf ' semcandidata | 1.0-2 | http://archive.ubuntu.com/ubuntu x\n' ;;
        homonimo) printf ' homonimo | 2.0-1 | https://deb.nodesource.com/node_22.x nodistro/main amd64 Packages\n homonimo | 2.0-2 | http://archive.ubuntu.com.exemplo.org/ubuntu x\n' ;;
    esac ;;
show)
    [ -z "${APT_SHOW_ERRO:-}" ] || exit 100
    case "$2" in
        libfoo1t64=2:1.5-1) printf 'Package: libfoo1t64\nVersion: 2:1.5-1\nSource: foo (1.5-1)\n' ;;
        libfoo1t64=2:1.9-1) printf 'Package: libfoo1t64\nVersion: 2:1.9-1\nSource: foo (1.9-1)\n' ;;
        libfoo1t64=2:1.2-1) printf 'Package: libfoo1t64\nVersion: 2:1.2-1\nSource: foo (1.2-1)\n' ;;
        libfoo-common=2:1.5-1) printf 'Package: libfoo-common\nVersion: 2:1.5-1\nSource: foo (1.5-1)\n' ;;
        libfoo-common=2:1.9-1) printf 'Package: libfoo-common\nVersion: 2:1.9-1\nSource: foo (1.9-1)\n' ;;
        libbar=3.0-1) printf 'Package: libbar\nVersion: 3.0-1\n' ;;
        openssl=*) printf 'Package: openssl\nVersion: %s\n' "${2#*=}" ;;
        semcandidata=*) printf 'Package: semcandidata\nVersion: %s\nSource: semcandidata (0.9-1)\n' "${2#*=}" ;;
        *) exit 100 ;;
    esac ;;
esac
SH
cat >"$U/apt-get" <<'SH'
#!/bin/sh
echo "apt-get $*" >>"$APT_LOG"
for ult; do :; done
case "$*" in
    *"install -s"*)
        if [ -n "${APT_SIM:-}" ]; then printf '%s\n' "$APT_SIM"
        else printf 'Inst %s [0] (%s Ubuntu:24.04/noble-security [amd64])\nConf %s\n' "${ult%%=*}" "${ult#*=}" "${ult%%=*}"; fi ;;
    *install*)
        [ -z "${APT_FALHA:-}" ] || { echo "E: falha de mentira" >&2; exit 100; }
        # grava a versao instalada: a do binario e a da fonte (campo Source do apt-cache show)
        if [ -z "${APT_NAO_ATUALIZA:-}" ]; then
            for alvo; do
                case "$alvo" in *=*) ;; *) continue ;; esac
                nome="${alvo%%=*}"; ver="${alvo#*=}"
                fonte="$(apt-cache show "$alvo" | sed -n 's/^Source: [^ ]* (\(.*\))$/\1/p' | head -n 1)"
                printf '%s\t%s\n' "$ver" "${fonte:-$ver}" >"$APT_ESTADO/$nome"
            done
        fi ;;
esac
SH
cat >"$U/dpkg" <<'SH'
#!/bin/sh
[ "$1" != --print-architecture ] || { echo "${ARQ:-amd64}"; exit 0; }
exec /usr/bin/dpkg "$@"
SH
chmod 755 "$U"/*
mkdir -p "$TMP/apt-estado"
urgentes_sh() { rm -f "$TMP/apt-estado"/*; env -i PATH="$U:/usr/bin:/bin" APT_LOG="$TMP/apt.log" APT_ESTADO="$TMP/apt-estado" APT_FALHA="${APT_FALHA:-}" APT_NAO_ATUALIZA="${APT_NAO_ATUALIZA:-}" APT_MADISON_ERRO="${APT_MADISON_ERRO:-}" APT_SHOW_ERRO="${APT_SHOW_ERRO:-}" DPKG_ERRO="${DPKG_ERRO:-}" PACOTES_CORTE="${PACOTES_CORTE:-}" APT_SIM="${APT_SIM:-}" ARQ="${ARQ:-}" PACOTES_URGENTES="$1" sh "$REPO/container/pacotes-urgentes.sh"; }
: >"$TMP/apt.log"
urgentes_sh "libfoo1t64=1.5-1" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "binario com versao diferente da fonte: termina com 0" "0" "$rc"
afirma "instala a menor versao binaria cuja FONTE chega a minima (2:1.5-1, nao a 2:1.9-1)" grep -q -- '--only-upgrade libfoo1t64=2:1.5-1$' "$TMP/apt.log"
nega "nao instala a mais nova" grep -q '2:1.9-1' "$TMP/apt.log"
: >"$TMP/apt.log"
urgentes_sh "openssl=3.0.13-0ubuntu3.6" >"$TMP/o.txt" 2>"$TMP/err"
afirma "sem Source: a fonte tem a versao do binario; instala a menor que atende (3.6, nao a 3.9)" grep -q -- '--only-upgrade openssl=3.0.13-0ubuntu3.6$' "$TMP/apt.log"
: >"$TMP/apt.log"
urgentes_sh "curl=8.5.0-2ubuntu10.9" >"$TMP/o.txt" 2>"$TMP/err"
nega "pacote ja corrigido: nao instala nada" grep -q 'install' "$TMP/apt.log"
afirma "pacote ja corrigido: diz que esta corrigido" grep -q "ja esta corrigido" "$TMP/o.txt"
: >"$TMP/apt.log"
urgentes_sh "semcandidata=1.1-1 openssl=3.0.13-0ubuntu3.9" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "sem candidata para pacote instalado: a construcao falha (1)" "1" "$rc"
afirma "sem candidata: o erro diz o pacote, que a imagem atual continua em uso e o que fazer" bash -c "grep -q 'nenhuma versao de semcandidata' '$TMP/err' && grep -q 'imagem atual continua em uso' '$TMP/err' && grep -q 'dgclaw imagem construir --agora' '$TMP/err'"
: >"$TMP/apt.log"
APT_MADISON_ERRO=1 urgentes_sh "openssl=3.0.13-0ubuntu3.9" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "apt-cache madison com erro: a construcao falha (nao e 'sem candidata')" "1" "$rc"
afirma "madison com erro: o erro cita o madison" grep -q "madison openssl falhou" "$TMP/err"
nega "madison com erro: nao instalou nada" grep -q 'install' "$TMP/apt.log"
APT_SHOW_ERRO=1 urgentes_sh "openssl=3.0.13-0ubuntu3.9" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "apt-cache show com erro: a construcao falha" "1" "$rc"
DPKG_ERRO=1 urgentes_sh "openssl=3.0.13-0ubuntu3.9" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "dpkg-query com erro (nao e 'nao instalado'): a construcao falha" "1" "$rc"
afirma "dpkg-query com erro: o erro cita o codigo" grep -q "dpkg-query falhou (codigo 2)" "$TMP/err"
: >"$TMP/apt.log"
urgentes_sh "naoinstalado=1.0" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "pacote que a imagem nao tem: segue" "0" "$rc"
: >"$TMP/apt.log"
APT_FALHA=1 urgentes_sh "openssl=3.0.13-0ubuntu3.6 curl=8.5.0-2ubuntu10.9" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "apt-get install que falha derruba a construcao" "1" "$rc"
afirma "install que falha: o erro diz o que fazer" grep -q "dgclaw imagem construir --agora" "$TMP/err"
: >"$TMP/apt.log"
APT_NAO_ATUALIZA=1 urgentes_sh "openssl=3.0.13-0ubuntu3.6" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "pacote que continua abaixo da minima depois do install derruba a construcao" "1" "$rc"
afirma "abaixo da minima: o erro cita a minima" grep -q "abaixo da minima 3.0.13-0ubuntu3.6" "$TMP/err"
: >"$TMP/apt.log"
urgentes_sh "homonimo=2.0-1" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
igual "correcao so em repositorio que nao e do Ubuntu: a construcao falha" "1" "$rc"
nega "repositorio alheio: nao instalou" grep -q 'install' "$TMP/apt.log"

echo "pacotes-urgentes.sh com corte: a instalacao e simulada antes e o que vem de fora da correcao para a construcao"
export PACOTES_CORTE=20261214T000000Z
inst() { printf 'Inst %s [0] (%s Ubuntu:24.04/noble-security [amd64])' "$1" "$2"; }
com_sim() {   # com_sim <lista de urgentes> <linhas da simulacao>
    : >"$TMP/apt.log"
    APT_SIM="$2" urgentes_sh "$1" >"$TMP/o.txt" 2>"$TMP/err"; rc=$?
}
instalou() { grep -v -- 'install -s' "$TMP/apt.log" | grep -q 'install'; }
pedido="$(inst libfoo1t64 2:1.5-1)"
com_sim "libfoo1t64=1.5-1" "$pedido"
igual "so o pedido: instala" "0" "$rc"
com_sim "libfoo1t64=1.5-1" "$pedido
$(inst libfoo-common 2:1.5-1)"
igual "binario da mesma fonte e versao: instala" "0" "$rc"
afirma "todas as linhas aprovadas vao fixadas, sem --only-upgrade" grep -q '^apt-get install -y --no-install-recommends libfoo1t64=2:1.5-1 libfoo-common=2:1.5-1$' "$TMP/apt.log"
com_sim "libfoo1t64=1.5-1" "$pedido
$(inst libfoo-common 2:1.9-1)"
igual "mesma fonte em outra versao: para" "1" "$rc"
nega "mesma fonte em outra versao: nao instalou" instalou
com_sim "libfoo1t64=1.5-1" "$pedido
$(inst libbar 3.0-1)"
igual "pacote de outra fonte: para" "1" "$rc"
afirma "outra fonte: o erro diz o nome e a versao do que entraria" grep -q 'libbar=3.0-1' "$TMP/err"
nega "outra fonte: nao instalou" instalou
com_sim "libfoo1t64=1.5-1 libbar=3.0-1" "$pedido
$(inst libbar 3.0-1)"
afirma "outra fonte que cumpre exatamente um item da lista: aceito" grep -q '^apt-get install -y --no-install-recommends libfoo1t64=2:1.5-1 libbar=3.0-1$' "$TMP/apt.log"
com_sim "libfoo1t64=1.5-1 libbar=2.0-1" "$pedido
$(inst libbar 3.0-1)"
igual "item da lista com versao acima da minima: nao cumpre exatamente, para" "1" "$rc"
com_sim "libfoo1t64=1.5-1" "$pedido
Remv libbar [2.0-1]"
igual "remocao: para" "1" "$rc"
afirma "remocao: o erro diz o que sairia" grep -q 'removeria pacotes: libbar' "$TMP/err"
com_sim "libfoo1t64=1.5-1" "Inst libfoo1t64 [0] (2:1.5-1 . nodistro:nodistro [amd64])"
igual "origem que nao e do Ubuntu na simulacao: para" "1" "$rc"
afirma "origem alheia: o erro diz o repositorio" grep -q "nao e do Ubuntu: libfoo1t64 (. nodistro:nodistro)" "$TMP/err"
nega "origem alheia: nao instalou" instalou
com_sim "libfoo1t64=1.5-1" "Inst libfoo1t64 [0] (2:1.5-1 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [amd64]) []"
igual "duas origens do Ubuntu: instala" "0" "$rc"
com_sim "libfoo1t64=1.5-1" "Inst linha-que-nao-entendo"
igual "simulacao ilegivel: para" "1" "$rc"
ARQ=arm64 com_sim "libfoo1t64=1.5-1" "$pedido
$(inst libbar 3.0-1)"
igual "fora do amd64 nao ha corte: segue como antes" "0" "$rc"
nega "fora do amd64: nao simula" grep -q 'install -s' "$TMP/apt.log"
unset PACOTES_CORTE

# shellcheck disable=SC2016 # o $(id) entre aspas simples e de proposito: tem de chegar ao script sem ser executado
for ruim in 'a;b=1' 'openssl=1.0;id' 'openssl' 'Openssl=1.0' 'openssl=1.0$(id)' 'openssl=*' '*=1.0'; do
    : >"$TMP/apt.log"
    urgentes_sh "$ruim" >/dev/null 2>"$TMP/err"; rc=$?
    igual "item fora do formato derruba a construcao: $ruim" "1" "$rc"
    nega "item fora do formato nao chama o apt: $ruim" test -s "$TMP/apt.log"
done
: >"$TMP/apt.log"
urgentes_sh "" >/dev/null 2>&1; rc=$?
igual "lista vazia: nao faz nada" "0" "$rc"
nega "lista vazia: nao chama o apt" test -s "$TMP/apt.log"

echo "Containerfile"
afirma "a base e fixada por digest nos dois estagios" bash -c "[ \"\$(grep -c '^FROM docker.io/library/ubuntu:24.04@sha256:[0-9a-f]\{64\} AS ' '$CF')\" = 2 ]"
afirma "a ronda ainda le 24.04 da linha FROM" bash -c "grep -E '^FROM .*(ubuntu):(\S+)' '$CF' | head -1 | grep -Eo 'ubuntu:[0-9.]+' | grep -qx 'ubuntu:24.04'"
afirma "PACOTES_CORTE nos dois estagios" bash -c "[ \"\$(grep -c '^ARG PACOTES_CORTE=\"\"' '$CF')\" = 2 ]"
afirma "PACOTES_SEMANA nos dois estagios, passada ao apt-corte.sh nos dois" bash -c "[ \"\$(grep -c '^ARG PACOTES_SEMANA=\"\"' '$CF')\" = 2 ] && [ \"\$(grep -c 'apt-corte.sh \"\$PACOTES_CORTE\" \"\$PACOTES_SEMANA\"' '$CF')\" = 2 ]"
afirma "os nomes de ARG que a conferencia de idade le" bash -c "grep -q '^ARG NODE_VERSAO=' '$CF' && grep -q '^ARG GH_VERSAO=' '$CF' && grep -q '^ARG NPM_VERSAO=' '$CF'"
# shellcheck disable=SC2016 # o texto tem ${...} de proposito: e o que esta escrito no Containerfile
afirma "o node entra com versao exata" grep -q 'nodejs=${NODE_VERSAO}-1nodesource1' "$CF"
afirma "o gh e conferido por hash" grep -q 'sha256sum -c' "$CF"
afirma "o npm global respeita 7 dias e exclui so nomes exatos" bash -c "grep -q -- '--min-release-age=7' '$CF' && grep -q 'min-release-age-exclude=@anthropic-ai/claude-code-linux-x64 ' '$CF' && ! grep -q 'min-release-age-exclude=.*\\*' '$CF'"
afirma "a configuracao global do npm da imagem tem min-release-age=7" grep -q 'npm config set min-release-age 7 --location=global' "$CF"
afirma "o painel instala com npm ci" grep -q 'cd /opt/dgclaw/app/panel && npm ci --omit=dev' "$CF"
# shellcheck disable=SC2016 # o texto da etiqueta tem ${...} de proposito: e o que esta escrito no Containerfile
afirma "a etiqueta dgclaw.pacotes-corte" grep -q '^LABEL dgclaw.pacotes-corte="${PACOTES_CORTE}"' "$CF"
afirma "o corte sai da imagem depois do ultimo uso do apt" bash -c "
  corte=\$(grep -n 'rm -f /etc/apt/apt.conf.d/50dgclaw-corte' '$CF' | head -1 | cut -d: -f1)
  ultimo=\$(grep -n 'playwright install --with-deps\\|google-chrome-stable;' '$CF' | tail -1 | cut -d: -f1)
  [ -n \"\$corte\" ] && [ \"\$corte\" -gt \"\$ultimo\" ]"
afirma "os urgentes rodam depois de o corte sair" bash -c "
  corte=\$(grep -n 'rm -f /etc/apt/apt.conf.d/50dgclaw-corte' '$CF' | head -1 | cut -d: -f1)
  urg=\$(grep -n 'pacotes-urgentes.sh && rm' '$CF' | head -1 | cut -d: -f1)
  [ \"\$urg\" -gt \"\$corte\" ]"
afirma "o pip da imagem usa so o arquivo travado de container/, com hashes, sem dependencias e so wheel, e depois confere" bash -c "grep -q '^COPY container/requisitos-pip.txt /tmp/' '$CF' && grep -q 'pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: -r /tmp/requisitos-pip.txt' '$CF' && grep -q '/opt/venv/bin/pip check' '$CF' && [ \"\$(grep -c '^[^#]*pip install' '$CF')\" = 1 ] && ! grep -E \"^[^#]*pip install[^&]*'[A-Za-z]+==\" '$CF' && [ ! -e '$REPO/container/requisitos-pip-ytdlp.txt' ]"
afirma "o ARG dos urgentes e declarado so antes do passo deles" bash -c "[ \"\$(grep -c 'ARG PACOTES_URGENTES' '$CF')\" = 1 ]"
afirma "os scripts da imagem sao executaveis e passam no sh -n" bash -c "sh -n '$REPO/container/apt-corte.sh' && sh -n '$REPO/container/pacotes-urgentes.sh'"

fim
