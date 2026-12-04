#!/usr/bin/env bash
# scripts/frota/dgclaw-frota com ssh e curl de mentira (tests/frota/stubs). Nada abre conexao e nada encosta em servidor:
# a lista, o log e o estado dos stubs vivem numa pasta temporaria.
# Os bash -c e os ecos recebem texto de proposito entre aspas simples.
# shellcheck disable=SC2016
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$AQUI/../.." && pwd)"
FROTA="$REPO/scripts/frota/dgclaw-frota"
command -v jq >/dev/null || { echo "falta o jq no PATH" >&2; exit 1; }

TMP="$(mktemp -d)" || { echo "frota: o mktemp -d falhou" >&2; exit 1; }
case "$TMP" in /*) ;; *) echo "frota: mktemp devolveu '$TMP'" >&2; exit 1 ;; esac
trap 'rm -rf "$TMP"' EXIT
export STUB_ESTADO="$TMP/estado" STUB_LOG="$TMP/stub.log"
export HOME="$TMP/home" XDG_STATE_HOME="$TMP/state" DGCLAW_FROTA_LISTA="$TMP/clientes.json"
mkdir -p "$STUB_ESTADO" "$HOME"
PATH="$AQUI/stubs:$PATH"; export PATH

FALHAS=0; TESTES=0
ok() { TESTES=$((TESTES + 1)); printf '  ok     %s\n' "$1"; }
mal() { TESTES=$((TESTES + 1)); FALHAS=$((FALHAS + 1)); printf '  FALHOU %s\n' "$1"; }
igual() { if [ "$2" = "$3" ]; then ok "$1"; else mal "$1 (esperado '$2', veio '$3')"; fi; }
afirma() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else mal "$d"; fi; }
nega() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then mal "$d"; else ok "$d"; fi; }

ZERO="$(printf 'a%.0s' $(seq 1 40))"
# Valor de mentira, gerado a cada rodada: serve so para conferir que o conteudo do arquivo de token chega pela entrada
# padrao do curl e nunca em argv, saida ou log.
SEGREDO_DO_TESTE="teste-$(date +%s%N)-${RANDOM}${RANDOM}"

# lista <json>: grava a lista com permissao 600.
lista() { printf '%s\n' "$1" >"$DGCLAW_FROTA_LISTA"; chmod 600 "$DGCLAW_FROTA_LISTA"; }
cliente() { # cliente <slug> <ssh> [sudo] [ativo]
    jq -cn --arg s "$1" --arg h "$2" --arg u "${3:-sudo}" --argjson a "${4:-true}" '{slug: $s, ssh: $h, porta: 22, sudo: $u, ativo: $a}'
}
lista_de() { lista "{\"clientes\": [$(IFS=,; echo "$*")]}"; }
reset() {
    find "$STUB_ESTADO" -mindepth 1 -delete
    : >"$STUB_LOG"; rm -f "$STUB_LOG".*
    rm -rf "$XDG_STATE_HOME"
    lista_de "$(cliente alfa host-alfa)" "$(cliente beta host-beta)"
}
# estado_out <disponivel> <afrente> <pers> <idade em horas> <erro: nulo|texto> [motivo]: o que o cliente devolve no roteiro estado.
estado_out() {
    local agora epoca erro='null' motivo='null'
    agora="$(date -u +%s)"; epoca=$((agora - $4 * 3600))
    [ "$5" = nulo ] || erro='{"motivo":"o GitHub nao respondeu"}'
    [ -z "${6:-}" ] || motivo="\"$6\""
    printf 'versao=1.2.3\ncommit=%s\nbranch=main\nagora=%s\nestado={"disponivel":%s,"commits_a_frente":%s,"personalizacoes_locais":%s,"motivo":%s,"erro":%s,"verificado_em":"%s"}\n' \
        "$ZERO" "$agora" "$1" "$2" "$3" "$motivo" "$erro" "$(date -u -d "@$epoca" +%Y-%m-%dT%H:%M:%S.000Z)"
}
frota() { "$FROTA" "$@" >"$TMP/o.txt" 2>"$TMP/e.txt"; }
frota_n() { "$FROTA" "$@" >"$TMP/o.txt" 2>"$TMP/e.txt" <&-; }   # sem entrada: nao ha terminal para a confirmacao
chamadas_ssh() { grep -c '^ssh' "$STUB_LOG" 2>/dev/null || true; }

echo "lista: permissao, dono e formato"
reset
chmod 644 "$DGCLAW_FROTA_LISTA"
frota listar
igual "permissao 644: recusa com 2" "2" "$?"
afirma "permissao 644: diz como corrigir" grep -q "chmod 600" "$TMP/e.txt"
afirma "permissao 644: diz a permissao que achou" grep -q "tem permissao 644" "$TMP/e.txt"
chmod 660 "$DGCLAW_FROTA_LISTA"
frota estado alfa
igual "permissao 660: recusa com 2" "2" "$?"
igual "recusada: nenhum ssh" "0" "$(chamadas_ssh)"
chmod 640 "$DGCLAW_FROTA_LISTA"; frota listar
igual "permissao 640: recusa" "2" "$?"
chmod 700 "$DGCLAW_FROTA_LISTA"; frota listar
igual "permissao 700 (executavel): recusa" "2" "$?"
chmod 400 "$DGCLAW_FROTA_LISTA"; frota listar
igual "permissao 400: aceita" "0" "$?"
chmod 600 "$DGCLAW_FROTA_LISTA"
if [ "$(id -u)" -eq 0 ]; then
    chown 65534 "$DGCLAW_FROTA_LISTA"
    frota listar
    igual "lista de outro usuario: recusa com 2" "2" "$?"
    afirma "lista de outro usuario: diz o motivo" grep -q "nao e do seu usuario" "$TMP/e.txt"
    chown 0 "$DGCLAW_FROTA_LISTA"
else
    echo "  (pulado: o teste de dono precisa de root para trocar o dono do arquivo)"
fi
rm -f "$DGCLAW_FROTA_LISTA"; mkdir "$DGCLAW_FROTA_LISTA"; frota listar
igual "lista que e uma pasta: recusa com 2" "2" "$?"
afirma "lista que e uma pasta: diz que nao e arquivo comum" grep -q "nao e um arquivo comum" "$TMP/e.txt"
rmdir "$DGCLAW_FROTA_LISTA"; frota listar
igual "lista ausente: 2" "2" "$?"
afirma "lista ausente: aponta o exemplo" grep -q "clientes.exemplo.json" "$TMP/e.txt"
echo 'isto nao e json' >"$DGCLAW_FROTA_LISTA"; chmod 600 "$DGCLAW_FROTA_LISTA"; frota listar
igual "JSON ruim: 2" "2" "$?"
lista '{"clientes": "nao e lista"}'; frota listar
igual "clientes que nao e lista: 2" "2" "$?"
lista "{\"clientes\": [$(cliente alfa h1), $(cliente alfa h2)]}"; frota listar
igual "slug repetido: 2" "2" "$?"
afirma "slug repetido: diz o motivo" grep -q "aparece duas vezes" "$TMP/e.txt"
lista '{"clientes": [{"slug": "alfa", "ssh": "h", "porta": 22, "sudo": "sudo", "url_painel": "http://inseguro.exemplo.com.br"}]}'; frota listar
igual "url_painel sem https: 2" "2" "$?"
afirma "url_painel sem https: diz que precisa comecar por https://" grep -q "https://" "$TMP/e.txt"
lista '{"clientes": [{"slug": "alfa", "ssh": "h", "porta": 70000, "sudo": "sudo"}]}'; frota listar
igual "porta fora da faixa: 2" "2" "$?"
lista '{"clientes": [{"slug": "alfa", "ssh": "h", "porta": "22; rm", "sudo": "sudo"}]}'; frota listar
igual "porta nao numerica: 2" "2" "$?"
lista '{"clientes": [{"slug": "alfa", "ssh": "h", "sudo": "su"}]}'; frota listar
igual "sudo desconhecido: 2" "2" "$?"
lista '{"clientes": [{"slug": "alfa", "ssh": "h", "diagnostico_token_arquivo": "relativo/arquivo"}]}'; frota listar
igual "caminho de arquivo relativo: 2" "2" "$?"

echo "lista: o arquivo e aberto uma vez (a conferencia e a leitura usam o mesmo descritor)"
nega "o programa nao reabre a lista por caminho depois de conferir" grep -nE 'jq[^<]*"\$arq"' "$FROTA"
afirma "dono, modo e tipo saem do descritor aberto" grep -q 'stat -Lc .%F|%u|%a. "/proc/self/fd/\$fd"' "$FROTA"

echo "lista: slug invalido"
for ruim in "Alfa" "a" "-alfa" "alfa beta" "alfa;rm" "alfa/../x" "$(printf 'a%.0s' $(seq 1 41))" ""; do
    lista "{\"clientes\": [$(jq -cn --arg s "$ruim" '{slug: $s, ssh: "h"}')]}"
    frota listar
    igual "slug '${ruim:0:12}' recusado" "2" "$?"
done
reset
frota estado 'x;rm'
igual "slug invalido na linha de comando: 2" "2" "$?"
frota estado naoexiste
igual "slug que nao esta na lista: 2" "2" "$?"
igual "nenhum dos dois chegou ao ssh" "0" "$(chamadas_ssh)"

echo "lista: destino ssh malicioso e recusado, e nenhum ssh roda"
for ruim in '-oProxyCommand=touch /tmp/pwned' '-v' 'a b' 'host;rm -rf /' 'host$(id)' 'host`id`' 'user@host name' 'x|y' 'a&b' "a'b" 'a"b' 'user@-oFoo' 'u@h@h' '@host' 'a>b' 'a\b' 'host
touch'; do
    reset
    lista "{\"clientes\": [$(jq -cn --arg h "$ruim" '{slug: "alfa", ssh: $h}')]}"
    frota estado alfa; rc=$?
    igual "destino '$(printf '%s' "$ruim" | tr '\n' ' ' | head -c 24)' recusado" "2" "$rc"
    igual "destino recusado: nenhum ssh" "0" "$(chamadas_ssh)"
done
nega "o -oProxyCommand nao virou arquivo" test -e /tmp/pwned

echo "listar"
reset
lista "{\"clientes\": [$(cliente alfa host-alfa), $(cliente beta host-beta sudo-senha false)]}"
frota listar
igual "listar sai com 0" "0" "$?"
afirma "listar mostra os dois" bash -c 'grep -q "^alfa " "$1" && grep -q "^beta " "$1"' _ "$TMP/o.txt"
igual "listar nao toca em servidor" "0" "$(chamadas_ssh)"

echo "estado"
reset
frota estado alfa
igual "estado sai com 0" "0" "$?"
afirma "mostra versao, commit curto e branch" grep -q "versao: 1.2.3 (aaaaaaa), branch main" "$TMP/o.txt"
afirma "mostra a versao nova a frente" grep -q "ha versao nova, 3 mudanca(s) a frente da main" "$TMP/o.txt"
afirma "mostra que nao ha personalizacao" grep -q "personalizacoes: nenhuma registrada" "$TMP/o.txt"
afirma "mostra que nao cruzam" grep -q "cruzam com a versao nova: nao" "$TMP/o.txt"
afirma "mostra a verificacao" grep -q "verificacao: ok" "$TMP/o.txt"
nega "so um cliente foi lido" grep -q "host-beta" "$STUB_LOG"
afirma "ssh com BatchMode" grep -q "\[BatchMode=yes\]" "$STUB_LOG"
afirma "ssh com StrictHostKeyChecking=yes" grep -q "\[StrictHostKeyChecking=yes\]" "$STUB_LOG"
afirma "ssh com ConnectTimeout=15" grep -q "\[ConnectTimeout=15\]" "$STUB_LOG"
afirma "o destino vem logo depois do --" grep -q "\[--\] \[host-alfa\] \[sudo -n bash -s\]" "$STUB_LOG"
afirma "a verificacao do estado e so leitura (--so-ler)" grep -q "host-alfa vsl" "$STUB_LOG.roteiros"
nega "o estado nunca roda a verificacao que checa a versao (vsp)" grep -q " vsp " "$STUB_LOG.roteiros"
nega "o estado nunca pede a prova (vcp)" grep -q " vcp " "$STUB_LOG.roteiros"
afirma "o estado mostra a data da ultima checagem" grep -q "ultima checagem de versao: 20" "$TMP/o.txt"
nega "o estado nunca roda o atualizar de verdade" grep -q " atualizar " "$STUB_LOG.roteiros"
afirma "so roda a simulacao, que e leitura" grep -q "host-alfa simular" "$STUB_LOG.roteiros"
reset
estado_out true 5 2 1 nulo | sed 's/branch=main/branch=personalizacoes/' >"$STUB_ESTADO/host-alfa.estado.out"
printf 'Nao deu certo: a versao nova mexe em arquivo que uma personalizacao sua tambem mexeu, entao nao reaplico sozinho.\nNada foi mudado.\n' >"$STUB_ESTADO/host-alfa.simular.out"
echo 21 >"$STUB_ESTADO/host-alfa.simular.rc"
frota estado alfa
igual "conflito confirmado nao derruba o estado: sai com 0" "0" "$?"
afirma "personalizacoes e branch" grep -q "personalizacoes: sim (2 commit(s) locais)" "$TMP/o.txt"
afirma "cruzam: SIM" grep -q "cruzam com a versao nova: SIM" "$TMP/o.txt"
echo 255 >"$STUB_ESTADO/host-alfa.simular.rc"
frota estado alfa
igual "simulacao que nao concluiu: o estado sai com 1" "1" "$?"
afirma "simulacao que nao concluiu: diz que nao deu para saber" grep -q "nao deu para saber" "$TMP/o.txt"
reset
estado_out false 0 0 1 nulo >"$STUB_ESTADO/host-alfa.estado.out"
frota estado alfa
afirma "em dia (checagem recente, sem erro): nao simula" grep -q "nao se aplica (nada novo)" "$TMP/o.txt"
afirma "em dia: diz em dia com a main" grep -q "atualizacao: em dia com a main" "$TMP/o.txt"
nega "em dia: nenhuma simulacao no cliente" grep -q "simular" "$STUB_LOG.roteiros"
reset
estado_out false 0 0 240 nulo >"$STUB_ESTADO/host-alfa.estado.out"
frota estado alfa
nega "checagem de 10 dias atras: NAO diz em dia" grep -q "em dia com a main" "$TMP/o.txt"
afirma "checagem de 10 dias atras: diz que esta velha e mostra a data" grep -q "sem estado atual (ultima checagem em 20.*velha ou com erro)" "$TMP/o.txt"
reset
estado_out false 0 0 1 erro >"$STUB_ESTADO/host-alfa.estado.out"
frota estado alfa
nega "checagem com erro: NAO diz em dia" grep -q "em dia com a main" "$TMP/o.txt"
afirma "checagem com erro: diz velha ou com erro" grep -q "velha ou com erro" "$TMP/o.txt"
reset
estado_out false 0 0 1 nulo >"$STUB_ESTADO/host-alfa.estado.out"
sed -i 's/"verificado_em":"[^"]*"/"verificado_em":"isto nao e data"/' "$STUB_ESTADO/host-alfa.estado.out"
frota estado alfa
nega "data ilegivel: NAO diz em dia" grep -q "em dia com a main" "$TMP/o.txt"
reset
printf '{"ok":false,"versao":"1.2.3","commit":"%s","itens":[{"id":"seguranca","estado":"falha","motivo":"janela de risco","o_que_fazer":"aplicar"},{"id":"prova","agente":"ana","estado":"falha","motivo":"sem resposta","o_que_fazer":"ver"}]}\n' "$ZERO" >"$STUB_ESTADO/host-alfa.vsl.out"
echo 1 >"$STUB_ESTADO/host-alfa.vsl.rc"
frota estado alfa
igual "verificacao com FALHA no cliente: estado sai com 1" "1" "$?"
afirma "lista os itens com falha" grep -q "verificacao: falhou: FALHA em prova:ana,seguranca" "$TMP/o.txt"
afirma "mostra o motivo e o que fazer de cada um" grep -q "\[seguranca\] janela de risco | O que fazer: aplicar" "$TMP/o.txt"
reset
printf 'esta ferramenta nao existe\n' >"$STUB_ESTADO/host-alfa.vsl.out"; echo 127 >"$STUB_ESTADO/host-alfa.vsl.rc"
frota estado alfa
igual "verificacao indisponivel: o estado sai com 1" "1" "$?"
afirma "cliente antigo sem o comando: diz para atualizar primeiro" grep -q "indisponivel: o DG Claw do cliente nao respondeu em JSON" "$TMP/o.txt"
reset
lista_de "$(cliente alfa host-alfa root)"
frota estado alfa
afirma "sudo root: sem sudo no comando remoto" grep -q "\[--\] \[host-alfa\] \[bash -s\]" "$STUB_LOG"

echo "verificar"
reset
frota verificar alfa
igual "verificar sai com 0" "0" "$?"
afirma "verificar pede a prova por padrao" grep -q "host-alfa vcp" "$STUB_LOG.roteiros"
reset
frota verificar --todos --sem-prova
nega "--sem-prova nao pede a prova" grep -q " vcp " "$STUB_LOG.roteiros"
igual "--sem-prova verifica os dois clientes" "2" "$(grep -c ' vsp ' "$STUB_LOG.roteiros")"
reset
echo 255 >"$STUB_ESTADO/host-alfa.rc"
frota verificar --todos
igual "um cliente fora do ar: sai com 1" "1" "$?"
afirma "o seguinte foi verificado" grep -q "host-beta vcp" "$STUB_LOG.roteiros"
afirma "explica o ssh" grep -q "o ssh nao conectou" "$TMP/o.txt"

echo "verificar: os estados dos itens chegam ate a equipe"
reset
printf '{"ok":true,"itens":[{"id":"versao","estado":"ok","motivo":"x","o_que_fazer":""}]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
afirma "tudo ok: verificacao: ok" grep -q "verificacao: ok$" "$TMP/o.txt"
printf '{"ok":true,"itens":[{"id":"atualizacao","estado":"aviso","motivo":"x","o_que_fazer":"y"}]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
igual "aviso nao derruba o codigo" "0" "$?"
afirma "aviso: com avisos" grep -q "verificacao: com avisos: 1 aviso(s)" "$TMP/o.txt"
printf '{"ok":true,"itens":[{"id":"seguranca","estado":"inconclusivo","motivo":"x","o_que_fazer":"y"},{"id":"atualizacao","estado":"aviso","motivo":"x","o_que_fazer":"y"}]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
igual "inconclusivo nao derruba o codigo" "0" "$?"
afirma "inconclusivo: inconclusiva, e nao ok" grep -q "verificacao: inconclusiva: 1 item(ns) inconclusivo(s) e 1 aviso(s)" "$TMP/o.txt"
nega "inconclusivo nunca aparece como ok" grep -q "verificacao: ok" "$TMP/o.txt"
printf '{"ok":false,"itens":[{"id":"seguranca","estado":"falha","motivo":"x","o_que_fazer":"y"}]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
igual "falha: sai com 1" "1" "$?"
afirma "falha: falhou" grep -q "verificacao: falhou: FALHA em seguranca" "$TMP/o.txt"
printf 'isto nao e json\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
igual "resposta que nao e JSON: sai com 1" "1" "$?"
afirma "resposta que nao e JSON: indisponivel" grep -q "verificacao: indisponivel" "$TMP/o.txt"
printf '{"ok":false,"itens":[]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota verificar alfa
igual "ok falso sem item de falha: ainda sai com 1" "1" "$?"

echo "atualizar: sem --sim nao executa nada"
reset
frota_n atualizar alfa
igual "sem --sim e sem terminal: sai com 2" "2" "$?"
afirma "mostra o plano" grep -q "Plano: rodar \"sudo dgclaw atualizar\" em 1 cliente(s)" "$TMP/o.txt"
afirma "diz que nada foi feito" grep -q "Nada foi feito em nenhum cliente" "$TMP/e.txt"
igual "nenhum ssh foi aberto" "0" "$(chamadas_ssh)"
frota atualizar alfa --ensaio --sim
igual "--ensaio com --sim se contradizem: 2" "2" "$?"
frota estado alfa --sim
igual "--sim so em atualizar: 2" "2" "$?"

echo "atualizar --ensaio: so le"
reset
frota atualizar --todos --ensaio
igual "ensaio sai com 0" "0" "$?"
afirma "o ensaio nao pede confirmacao e roda a simulacao" grep -q "host-alfa simular" "$STUB_LOG.roteiros"
nega "o ensaio nunca roda o atualizar de verdade" grep -q " atualizar " "$STUB_LOG.roteiros"
afirma "tem a tabela de resumo" grep -q "^CLIENTE .*ANTES .*DEPOIS .*VERIFICACAO .*MOTIVO" "$TMP/o.txt"
afirma "simulacao livre: diz isso" grep -q "ensaio: simulacao livre, nenhuma personalizacao cruza" "$TMP/o.txt"
reset
printf 'Nao deu certo: conflito.\nNada foi mudado.\n' >"$STUB_ESTADO/host-alfa.simular.out"; echo 21 >"$STUB_ESTADO/host-alfa.simular.rc"
frota atualizar alfa --ensaio
igual "ensaio com conflito confirmado: sai com 0" "0" "$?"
afirma "conflito confirmado: diz isso" grep -q "ensaio: conflito de personalizacao confirmado" "$TMP/o.txt"
nega "conflito confirmado: nao diz sem bloqueio" grep -q "sem bloqueio" "$TMP/o.txt"
reset
echo 255 >"$STUB_ESTADO/host-alfa.simular.rc"
printf 'ssh: connect to host: Connection refused\n' >"$STUB_ESTADO/host-alfa.simular.out"
frota atualizar alfa --ensaio
igual "simulacao nao concluida: o lote sai com 1" "1" "$?"
afirma "simulacao nao concluida: FALHA" grep -q "FALHA: a simulacao nao foi concluida" "$TMP/o.txt"
afirma "simulacao nao concluida: na tabela" grep -q "ensaio: simulacao nao concluida" "$TMP/o.txt"

echo "atualizar --sim: parado, atualizado, em dia"
reset
printf 'Nao deu certo: a atualizacao muda o que esta instalado e eu ainda nao tenho o ok do dono.\nO que fazer: mostre ao dono.\n Nada foi mudado (parei antes do backup).\n' >"$STUB_ESTADO/host-alfa.atualizar.out"
echo 20 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
igual "parado (codigo 20, falta parecer/ok do dono): sai com 0" "0" "$?"
afirma "registra parado com o motivo" grep -q "parado: falta o parecer ou o ok do dono" "$TMP/o.txt"
afirma "a tabela mostra o motivo" grep -q "^alfa .*parado: " "$TMP/o.txt"
igual "um atualizar so, sem repetir nem forcar" "1" "$(grep -c ' atualizar | ' "$STUB_LOG.roteiros")"
reset
printf 'Nao deu certo: conflito.\nNada foi mudado.\n' >"$STUB_ESTADO/host-alfa.atualizar.out"; echo 21 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
igual "parado (codigo 21, conflito de personalizacao): sai com 0" "0" "$?"
afirma "registra o conflito" grep -q "parado: uma personalizacao cruza com a versao nova" "$TMP/o.txt"
reset
printf 'Nao deu certo: o git fetch falhou.\nO que fazer: confira a internet.\nNada foi mudado ainda: o backup nem chegou a ser feito.\n' >"$STUB_ESTADO/host-alfa.atualizar.out"; echo 1 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
igual "erro operacional antes do backup (codigo 1, mesmo com a frase Nada foi mudado): FALHA, sai com 1" "1" "$?"
afirma "erro operacional: nao e registrado como parado" grep -q "FALHA: o dgclaw atualizar nao terminou (codigo 1)" "$TMP/o.txt"
nega "erro operacional: nao diz parado" grep -q "^   parado:" "$TMP/o.txt"
reset
printf 'Nao deu certo: o ok do dono.\n' >"$STUB_ESTADO/host-alfa.atualizar.out"; echo 20 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
nega "nunca passa --ok-do-dono nem --forcar" grep -q -- "--ok-do-dono\|--forcar\|--sem-personalizacoes\|--apesar" "$STUB_LOG" "$STUB_LOG.roteiros"
reset
frota atualizar alfa --sim
igual "atualizado: sai com 0" "0" "$?"
afirma "diz atualizado" grep -q "atualizado: o dgclaw atualizar terminou sem erro" "$TMP/o.txt"
afirma "roda a verificacao depois, com prova" grep -q "host-alfa vcp" "$STUB_LOG.roteiros"
reset
estado_out false 0 0 1 nulo >"$STUB_ESTADO/host-alfa.estado.out"
frota atualizar alfa --sim --sem-prova
nega "em dia (checagem recente e sem erro): nao roda o atualizar" grep -q " atualizar | " "$STUB_LOG.roteiros"
afirma "em dia: o motivo da tabela" grep -q "^alfa .* em dia" "$TMP/o.txt"
afirma "--sem-prova vai para a verificacao" grep -q "host-alfa vsp" "$STUB_LOG.roteiros"
reset
estado_out false 0 0 240 nulo >"$STUB_ESTADO/host-alfa.estado.out"
frota atualizar alfa --sim --sem-prova
afirma "checagem de 10 dias atras: NAO pula, roda o atualizar" grep -q " atualizar | " "$STUB_LOG.roteiros"
afirma "checagem velha: diz que nao tem estado atual" grep -q "sem estado atual (ultima checagem em 20" "$TMP/o.txt"
nega "checagem velha: nao diz em dia" grep -q "em dia: nada a atualizar" "$TMP/o.txt"
reset
estado_out false 0 0 1 erro >"$STUB_ESTADO/host-alfa.estado.out"
frota atualizar alfa --sim --sem-prova
afirma "checagem com erro (GitHub nao respondeu): NAO pula" grep -q " atualizar | " "$STUB_LOG.roteiros"
reset
printf '{"ok":true,"itens":[{"id":"seguranca","estado":"inconclusivo","motivo":"x","o_que_fazer":"y"}]}\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota atualizar alfa --sim
igual "verificacao inconclusiva depois de atualizar: sai com 0" "0" "$?"
afirma "a tabela mostra inconclusiva, nao ok" grep -q "^alfa .*inconclusiva" "$TMP/o.txt"
reset
printf 'isto nao e json\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota atualizar alfa --sim
igual "verificacao indisponivel depois de atualizar: sai com 1" "1" "$?"
reset
echo 255 >"$STUB_ESTADO/host-alfa.vcp.rc"
printf 'x\n' >"$STUB_ESTADO/host-alfa.vcp.out"
frota atualizar alfa --sim
igual "ssh que caiu na verificacao posterior: sai com 1" "1" "$?"
reset
printf 'A atualizacao parou em: baixando a versao nova.\nSeus dados estao salvos no backup /var/backups/x.\n' >"$STUB_ESTADO/host-alfa.atualizar.out"
echo 1 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
igual "falhou de verdade (depois do backup): sai com 1" "1" "$?"
afirma "diz que falhou, nao que parou" grep -q "FALHA: o dgclaw atualizar nao terminou (codigo 1)" "$TMP/o.txt"

echo "atualizar --sim: um cliente falha e o seguinte continua"
reset
lista_de "$(cliente alfa host-alfa)" "$(cliente beta host-beta)" "$(cliente gama host-gama)"
echo 255 >"$STUB_ESTADO/host-alfa.rc"
frota atualizar --todos --sim
igual "saida 1 no fim" "1" "$?"
afirma "o segundo cliente foi atualizado" grep -q "host-beta atualizar" "$STUB_LOG.roteiros"
afirma "o terceiro tambem" grep -q "host-gama atualizar" "$STUB_LOG.roteiros"
afirma "a tabela traz os tres" bash -c 'grep -q "^alfa .*falhou" "$1" && grep -q "^beta " "$1" && grep -q "^gama " "$1"' _ "$TMP/o.txt"
afirma "diz que algum falhou" grep -q "Algum cliente falhou" "$TMP/o.txt"

echo "atualizar: cliente com sudo que pede senha e pulado"
reset
lista_de "$(cliente alfa host-alfa sudo-senha)" "$(cliente beta host-beta)"
frota atualizar --todos --sim
igual "pulado nao e falha: sai com 0" "0" "$?"
afirma "diz o motivo" grep -q "pulado: o sudo pede senha; atualize junto com o TI" "$TMP/o.txt"
nega "nenhuma chamada ao cliente pulado" grep -q "host-alfa" "$STUB_LOG"
afirma "o seguinte segue" grep -q "host-beta atualizar" "$STUB_LOG.roteiros"
frota estado alfa
afirma "estado tambem pula" grep -q "pulado: o sudo pede senha" "$TMP/o.txt"
frota verificar alfa
afirma "verificar tambem pula" grep -q "pulado: o sudo pede senha" "$TMP/o.txt"

echo "--todos so pega os ativos"
reset
lista_de "$(cliente alfa host-alfa)" "$(cliente beta host-beta sudo false)"
frota verificar --todos --sem-prova
nega "o inativo nao e tocado" grep -q "host-beta" "$STUB_LOG"
frota verificar beta --sem-prova
igual "pedir o inativo pelo nome: 2" "2" "$?"

echo "diagnostico: o conteudo do arquivo de token so vai pela entrada padrao do curl"
reset
mkdir -p "$TMP/arquivos-de-token"; printf '%s\n' "$SEGREDO_DO_TESTE" >"$TMP/arquivos-de-token/alfa"; chmod 600 "$TMP/arquivos-de-token/alfa"
lista "{\"clientes\": [{\"slug\": \"alfa\", \"ssh\": \"host-alfa\", \"sudo\": \"sudo\", \"url_painel\": \"https://painel.exemplo.com.br/\", \"diagnostico_token_arquivo\": \"$TMP/arquivos-de-token/alfa\", \"observacoes\": \"\$(touch $TMP/pwned-obs)\"}]}"
frota atualizar alfa --sim
igual "com token: sai com 0" "0" "$?"
afirma "o curl foi chamado" test -s "$STUB_LOG.curl"
afirma "a URL e a do diagnostico, sem a barra dupla" grep -q "\[https://painel.exemplo.com.br/api/v1/diagnostico\]" "$STUB_LOG.curl"
afirma "o curl roda com -q (ignora o .curlrc)" grep -q "^curl \[-q\]" "$STUB_LOG.curl"
afirma "o curl limita o tamanho do corpo" grep -q "\[--max-filesize\] \[65536\]" "$STUB_LOG.curl"
afirma "o curl so fala https" grep -q "\[--proto\] \[=https\]" "$STUB_LOG.curl"
afirma "o curl le o cabecalho da entrada padrao (-H @-)" grep -q "\[-H\] \[@-\]" "$STUB_LOG.curl"
afirma "o segredo chegou pela entrada padrao" grep -q "Authorization: Bearer $SEGREDO_DO_TESTE" "$STUB_LOG.curl-stdin"
nega "o segredo NAO esta no argv do curl" grep -q "$SEGREDO_DO_TESTE" "$STUB_LOG.curl"
nega "o segredo NAO esta no argv do ssh" grep -q "$SEGREDO_DO_TESTE" "$STUB_LOG"
nega "o segredo NAO esta nos roteiros mandados ao cliente" grep -q "$SEGREDO_DO_TESTE" "$STUB_LOG.roteiros"
nega "o segredo NAO aparece na saida" grep -q "$SEGREDO_DO_TESTE" "$TMP/o.txt" "$TMP/e.txt"
nega "o segredo NAO esta no log" grep -rq "$SEGREDO_DO_TESTE" "$XDG_STATE_HOME"
afirma "o resumo do diagnostico e montado so com estado e contagens" grep -q "diagnostico OK: 5 ok, 0 pedindo atencao, 0 quebrado(s), 1 sem medida" "$TMP/o.txt"
nega "nenhum texto da resposta (a frase que reflete o Bearer) vai para a tela" grep -q "Tudo de pe" "$TMP/o.txt" "$TMP/e.txt"
nega "nem para o log" grep -rq "Tudo de pe\|Bearer" "$XDG_STATE_HOME"
nega "o texto da observacao nunca virou comando" test -e "$TMP/pwned-obs"
nega "a observacao nao foi parar no ssh" grep -q "pwned-obs" "$STUB_LOG" "$STUB_LOG.roteiros"
echo 22 >"$STUB_ESTADO/curl-rc"
frota atualizar alfa --sim
afirma "curl com erro: diz o codigo e uma frase fixa" grep -q "diagnostico INCONCLUSIVO: o curl saiu com codigo 22 (o painel respondeu com erro HTTP" "$TMP/o.txt"
nega "o erro do curl nao deixa passar a credencial" grep -q "dgc_vazou" "$TMP/o.txt"
rm -f "$STUB_ESTADO/curl-rc"; : >"$STUB_LOG.curl"
chmod 644 "$TMP/arquivos-de-token/alfa"
frota atualizar alfa --sim
afirma "arquivo com permissao 644: nao usa" grep -q "tem permissao 644 e precisa ser 600 ou menor" "$TMP/o.txt"
nega "arquivo com permissao 644: nenhuma chamada ao curl" test -s "$STUB_LOG.curl"
chmod 600 "$TMP/arquivos-de-token/alfa"; printf 'texto com espaco\ne outra linha\n' >"$TMP/arquivos-de-token/alfa"
frota atualizar alfa --sim
afirma "conteudo fora do formato: nao usa" grep -q "nao tem um token no formato esperado" "$TMP/o.txt"
nega "conteudo fora do formato: nenhuma chamada ao curl" test -s "$STUB_LOG.curl"
nega "o conteudo estranho do arquivo nao e impresso" grep -q "outra linha" "$TMP/o.txt" "$TMP/e.txt"

chmod 600 "$TMP/arquivos-de-token/alfa"; printf '%s\n' "$SEGREDO_DO_TESTE" >"$TMP/arquivos-de-token/alfa"
: >"$STUB_LOG.curl"; : >"$STUB_LOG.curl-stdin"
: >"$STUB_ESTADO/curl-lixo"
frota atualizar alfa --sim
afirma "corpo acima de 64 KiB: INCONCLUSIVO, descartado" grep -q "diagnostico INCONCLUSIVO: a resposta passou de 64 KiB e foi descartada" "$TMP/o.txt"
nega "o corpo gigante nao vai para a tela" grep -q "xxxxxxxxxx" "$TMP/o.txt"
rm -f "$STUB_ESTADO/curl-lixo"
rm "$TMP/arquivos-de-token/alfa"; ln -s "$TMP/arquivos-de-token/outro" "$TMP/arquivos-de-token/alfa"
frota atualizar alfa --sim
afirma "token que e link para arquivo inexistente: nao usa" grep -q "diagnostico: o arquivo do token" "$TMP/o.txt"
rm -f "$TMP/arquivos-de-token/alfa"; mkdir "$TMP/arquivos-de-token/alfa"
frota atualizar alfa --sim
afirma "token que e pasta: nao usa" grep -q "nao e um arquivo comum" "$TMP/o.txt"

echo "o que volta do cliente e dado nao confiavel"
reset
ESC=$'\033'
{ printf 'versao=1.2.3%s[31m\n' "$ESC"; estado_out true 1 0 1 nulo | tail -n +2; } >"$STUB_ESTADO/host-alfa.estado.out"
printf '{"ok":false,"itens":[{"id":"seguranca","estado":"falha","motivo":"x%s[2Jy\\u001b]0;titulo\\u0007 $(touch %s/pwned-motivo)","o_que_fazer":"ok"}]}\n' "$ESC" "$TMP" >"$STUB_ESTADO/host-alfa.vsl.out"
echo 1 >"$STUB_ESTADO/host-alfa.vsl.rc"
frota estado alfa
nega "nenhum caractere de escape chega ao terminal" grep -q "$ESC" "$TMP/o.txt" "$TMP/e.txt"
nega "o motivo vindo do cliente nunca foi executado" test -e "$TMP/pwned-motivo"
nega "nenhum escape no log" grep -rq "$ESC" "$XDG_STATE_HOME"
reset
{ printf 'Nao deu certo: '; head -c 3000 /dev/zero | tr '\0' 'z'; printf '\nNada foi mudado\n'; } >"$STUB_ESTADO/host-alfa.atualizar.out"
echo 1 >"$STUB_ESTADO/host-alfa.atualizar.rc"
frota atualizar alfa --sim
afirma "motivo gigante e cortado" bash -c 'test "$(wc -c < "$1")" -lt 3000' _ "$TMP/o.txt"
reset
frota estado --todos extra
igual "dois alvos: 2" "2" "$?"
frota estado
igual "sem alvo: 2" "2" "$?"
frota coisa
igual "comando desconhecido: 2" "2" "$?"
frota ajuda
igual "ajuda sai com 0" "0" "$?"

echo "log"
reset
frota verificar alfa --sem-prova
LOGDIA="$XDG_STATE_HOME/dgclaw-frota/$(date -u +%Y-%m-%d).log"
afirma "o log do dia existe" test -s "$LOGDIA"
igual "log com permissao 600" "600" "$(stat -c %a "$LOGDIA")"
igual "pasta do log 700" "700" "$(stat -c %a "$XDG_STATE_HOME/dgclaw-frota")"
afirma "o log diz o cliente" grep -q " alfa verificar " "$LOGDIA"

echo "log: pasta de estado privada, sem fallback para /tmp"
reset
env -u HOME -u XDG_STATE_HOME "$FROTA" verificar alfa --sem-prova >"$TMP/o.txt" 2>"$TMP/e.txt"
igual "sem HOME e sem XDG_STATE_HOME: sai com 2" "2" "$?"
afirma "diz que nao tem onde gravar o log" grep -q "nao tenho onde gravar o log" "$TMP/e.txt"
igual "nenhum ssh foi aberto" "0" "$(chamadas_ssh)"
nega "nenhum log em /tmp" bash -c 'ls /tmp/.local/state/dgclaw-frota 2>/dev/null | grep -q .'
env -u XDG_STATE_HOME HOME=relativo "$FROTA" verificar alfa --sem-prova >"$TMP/o.txt" 2>"$TMP/e.txt"
igual "HOME relativo: sai com 2" "2" "$?"
reset
mkdir -p "$XDG_STATE_HOME/dgclaw-frota"; chmod 755 "$XDG_STATE_HOME/dgclaw-frota"
frota verificar alfa --sem-prova
igual "pasta do log com modo 755: sai com 2" "2" "$?"
afirma "diz o modo e como corrigir" grep -q "permissao 755 e precisa ser 700" "$TMP/e.txt"
igual "nenhum ssh foi aberto" "0" "$(chamadas_ssh)"
chmod 700 "$XDG_STATE_HOME/dgclaw-frota"
if [ "$(id -u)" -eq 0 ]; then
    chown 65534 "$XDG_STATE_HOME/dgclaw-frota"
    frota verificar alfa --sem-prova
    igual "pasta do log de outro usuario: sai com 2" "2" "$?"
    afirma "diz que a pasta nao e sua" grep -q "nao e do seu usuario" "$TMP/e.txt"
    chown 0 "$XDG_STATE_HOME/dgclaw-frota"
fi
reset
mkdir -p "$TMP/alvo-do-link"; mkdir -p "$XDG_STATE_HOME"; ln -s "$TMP/alvo-do-link" "$XDG_STATE_HOME/dgclaw-frota"
frota verificar alfa --sem-prova
igual "pasta do log que e link: sai com 2" "2" "$?"
afirma "diz que nao e uma pasta comum" grep -q "nao e uma pasta comum" "$TMP/e.txt"
nega "nada foi gravado no destino do link" bash -c 'ls "$1" | grep -q .' _ "$TMP/alvo-do-link"
reset
mkdir -p "$XDG_STATE_HOME/dgclaw-frota"; chmod 700 "$XDG_STATE_HOME/dgclaw-frota"
printf 'alvo\n' >"$TMP/alvo-do-arquivo"; chmod 666 "$TMP/alvo-do-arquivo"
ln -s "$TMP/alvo-do-arquivo" "$XDG_STATE_HOME/dgclaw-frota/$(date -u +%Y-%m-%d).log"
frota verificar --todos --sem-prova
igual "arquivo de log que e link: o trabalho segue (so o log para)" "0" "$?"
afirma "avisa que parou de gravar" grep -q "e um link simbolico; parei de gravar o log" "$TMP/e.txt"
igual "o destino do link nao foi tocado" "alvo" "$(cat "$TMP/alvo-do-arquivo")"
igual "nem teve a permissao alterada" "666" "$(stat -c %a "$TMP/alvo-do-arquivo")"
igual "o aviso sai uma vez so (nada mais e gravado)" "1" "$(grep -c 'link simbolico' "$TMP/e.txt")"

printf '\nfrota: %s verificacoes, %s falharam\n' "$TESTES" "$FALHAS"
[ "$FALHAS" -eq 0 ]
