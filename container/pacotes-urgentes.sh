#!/bin/sh
# Passo da via urgente (docs/ATUALIZACAO-DE-PACOTES.md): para cada pacote da lista que a ronda de seguranca
# apontou, instala a MENOR versao que corrige, e nao a mais nova.
#
#   PACOTES_URGENTES="pacote=versaoMinima pacote2=versaoMinima2" pacotes-urgentes.sh
#
# versaoMinima e a versao do pacote FONTE (campo source:Version): alguns binarios tem versao propria.
# Roda sem o corte de data, do arquivo atual. Todo pacote urgente INSTALADO que termine abaixo da minima
# derruba a construcao (exit 1): sem candidata no arquivo do Ubuntu, consulta ao apt com erro,
# apt-get install que falha ou pacote ainda abaixo da minima depois dele. Como a camada falha, ela nao
# entra no cache e a imagem atual continua em uso. Pacote que nao esta instalado e ignorado. Item fora do
# formato tambem derruba, porque o valor vem de fora.
#
# Quando a imagem foi construida com o corte de data (PACOTES_CORTE, so em amd64), o apt-get install de uma
# versao exata ainda pode puxar dependencia do arquivo atual, publicada hoje. Por isso a instalacao e
# simulada antes: so passa o pacote pedido, os da mesma fonte e mesma versao de fonte e os que cumprem
# exatamente um item da lista. Qualquer outro, ou uma remocao, derruba a construcao.
#
# Erro nunca vale como "vazio" ou "nao existe": dpkg-query e apt-cache so contam como "nao instalado" e
# "sem candidata" quando respondem de verdade (codigo 1 do dpkg-query; lista vazia sem erro do apt-cache).
set -eu
set -f

lista="${PACOTES_URGENTES:-}"
[ -n "$lista" ] || exit 0
export DEBIAN_FRONTEND=noninteractive

# Valida tudo antes de mexer em qualquer coisa.
for item in $lista; do
    case "$item" in
        *=*) ;;
        *) echo "ERRO: item de PACOTES_URGENTES sem '=': '$item'. Formato: pacote=versaoMinima." >&2; exit 1 ;;
    esac
    nome="${item%%=*}"
    minima="${item#*=}"
    if ! printf '%s' "$nome" | grep -Eq '^[a-z0-9][a-z0-9+.-]{0,99}$' \
       || ! printf '%s' "$minima" | grep -Eq '^[0-9][A-Za-z0-9.+~:-]{0,99}$'; then
        echo "ERRO: item de PACOTES_URGENTES fora do formato: '$item'. Esperado: nome do pacote (minusculas, numeros, + . -) e versao minima (dpkg)." >&2
        exit 1
    fi
done

apt-get update --error-on=any

# parar <mensagem>: erro que derruba a construcao, com o que aconteceu e o que fazer.
parar() {
    echo "ERRO: urgente: $1. A construcao parou, a camada nao fica no cache e a imagem atual continua em uso. Tente de novo mais tarde (o arquivo do Ubuntu pode ainda nao ter publicado a correcao): dgclaw imagem construir --agora" >&2
    exit 1
}

corte=""
if [ -n "${PACOTES_CORTE:-}" ]; then
    arquitetura="$(dpkg --print-architecture)" || parar "o dpkg --print-architecture falhou"
    [ "$arquitetura" != amd64 ] || corte=1
fi

# fonte_de <pacote=versao>: "fonte versao-da-fonte", pelo apt-cache show. Sem o campo Source, a fonte e o proprio
# pacote na versao do binario; sem parenteses, a versao da fonte e a do binario.
fonte_de() {
    dados="$(apt-cache show "$1" 2>/dev/null)" || parar "o apt-cache show $1 falhou"
    [ -n "$dados" ] || parar "'apt-cache show $1' veio vazio"
    linha="$(printf '%s\n' "$dados" | sed -n 's/^Source: //p' | head -n 1)"
    case "$linha" in
        *" ("*")") f="${linha%% *}"; v="${linha#* (}"; v="${v%)}" ;;
        "") f="${1%%=*}"; v="${1#*=}" ;;
        *) f="$linha"; v="${1#*=}" ;;
    esac
    printf '%s %s\n' "$f" "$v"
}

# conferir_transacao <pacote> <versao>: simula a instalacao e deixa em $aprovados os "pacote=versao" que ela faria.
conferir_transacao() {
    simulacao="$(apt-get install -s -y --no-install-recommends --only-upgrade "$1=$2")" \
        || parar "a simulacao (apt-get install -s) de $1=$2 falhou"
    removidos="$(printf '%s\n' "$simulacao" | sed -n 's/^Remv //p' | tr '\n' ' ')"
    [ -z "$removidos" ] || parar "instalar $1=$2 removeria pacotes: $removidos"
    aprovados="$(printf '%s\n' "$simulacao" | sed -n 's/^Inst \([^ ]*\) [^(]*(\([^ )]*\) .*/\1=\2/p')"
    total="$(printf '%s\n' "$simulacao" | grep -c '^Inst ' || true)"
    lidos="$(printf '%s\n' "$aprovados" | grep -c '=' || true)"
    if [ "$total" -eq 0 ] || [ "$total" != "$lidos" ]; then parar "nao entendi a simulacao de $1=$2 ($lidos de $total linhas Inst)"; fi
    # "Inst nome [atual] (versao Origem:versao/suite, Origem2:... [arq])": toda origem tem de ser do Ubuntu
    alheios="$(printf '%s\n' "$simulacao" | awk '/^Inst /{s=$0; sub(/^[^(]*\([^ ]* /,"",s); sub(/ *\[.*/,"",s); n=split(s,o,/, */); for(i=1;i<=n;i++) if(o[i] !~ /^Ubuntu:/){printf " %s (%s)", $2, s; break}}')"
    [ -z "$alheios" ] || parar "instalar $1=$2 traria pacote de um repositorio que nao e do Ubuntu:$alheios"
    pedido="$(fonte_de "$1=$2")" || exit 1
    fora=""
    for inst in $aprovados; do
        [ "$inst" != "$1=$2" ] || continue
        origem="$(fonte_de "$inst")" || exit 1
        [ "$origem" != "$pedido" ] || continue
        cumpre=""
        for outro in $lista; do
            if [ "${outro%%=*}" = "${inst%%=*}" ] && dpkg --compare-versions "${origem#* }" eq "${outro#*=}"; then cumpre=1; fi
        done
        [ -n "$cumpre" ] || fora="$fora $inst"
    done
    [ -z "$fora" ] || parar "instalar $1=$2 traria junto pacote que nao e desta correcao nem esta na lista de urgentes, sem a espera de 7 dias:$fora"
}

for item in $lista; do
    nome="${item%%=*}"
    minima="${item#*=}"
    rc=0
    atual="$(dpkg-query -W -f '${Version}\t${source:Version}\n' "$nome" 2>/dev/null)" || rc=$?
    case "$rc" in
        0|1) ;;
        *) parar "o dpkg-query falhou (codigo $rc) ao consultar $nome" ;;
    esac
    if [ "$rc" = 1 ] || [ -z "$atual" ]; then
        echo "urgente: $nome nao esta instalado nesta imagem; nada a fazer"
        continue
    fi
    fonte_atual="$(printf '%s' "$atual" | cut -f2)"
    if dpkg --compare-versions "$fonte_atual" ge "$minima"; then
        echo "urgente: $nome ja esta corrigido (fonte $fonte_atual, minima $minima)"
        continue
    fi

    # madison lista "pacote | versao | origem"; so vale a origem oficial do Ubuntu (a imagem tambem tem os repositorios da
    # NodeSource e do Google). Ordena da menor para a maior pela regra do dpkg.
    madison="$(apt-cache madison "$nome" 2>/dev/null)" || parar "o apt-cache madison $nome falhou"
    candidatas="$(printf '%s\n' "$madison" | awk -F'|' '$3 ~ /^ *https?:\/\/(archive|security|ports|snapshot)\.ubuntu\.com\// {gsub(/ /,"",$2); print $2}' | awk '!v[$0]++')"
    escolhida=""
    restante="$candidatas"
    while [ -n "$(printf %s "$restante" | tr -d ' \n')" ]; do
        menor=""
        for c in $restante; do
            if [ -z "$menor" ] || dpkg --compare-versions "$c" lt "$menor"; then menor="$c"; fi
        done
        novo=""
        for c in $restante; do [ "$c" = "$menor" ] || novo="$novo $c"; done
        restante="$novo"
        mostra="$(apt-cache show "$nome=$menor" 2>/dev/null)" || parar "$nome=$menor aparece na lista do apt mas 'apt-cache show' nao o resolve"
        [ -n "$mostra" ] || parar "$nome=$menor aparece na lista do apt mas 'apt-cache show' veio vazio"
        # "Source: nome (versao)"; sem parenteses ou sem o campo, a fonte tem a versao do binario.
        fonte="$(printf '%s\n' "$mostra" | sed -n 's/^Source: [^ ]* (\(.*\))$/\1/p' | head -n 1)"
        [ -n "$fonte" ] || fonte="$menor"
        if dpkg --compare-versions "$fonte" ge "$minima"; then
            escolhida="$menor"
            break
        fi
    done

    if [ -z "$escolhida" ]; then
        parar "nenhuma versao de $nome com fonte >= $minima esta disponivel no arquivo do Ubuntu; a imagem ficaria com $fonte_atual"
    fi
    echo "urgente: $nome $fonte_atual -> $escolhida (menor versao com fonte >= $minima)"
    so_atualiza="--only-upgrade"
    alvos="$nome=$escolhida"
    if [ -n "$corte" ]; then
        conferir_transacao "$nome" "$escolhida"
        # todas as linhas aprovadas vao fixadas; sem --only-upgrade, que pularia um binario novo da mesma fonte
        so_atualiza=""
        alvos="$aprovados"
    fi
    # shellcheck disable=SC2086 # listas sem curinga (set -f): cada palavra e um argumento
    if ! apt-get install -y --no-install-recommends $so_atualiza $alvos; then
        parar "o apt-get install de $nome=$escolhida falhou (veja a mensagem do apt acima: espelho fora do ar ou dpkg com problema)"
    fi
    final="$(dpkg-query -W -f '${source:Version}' "$nome" 2>/dev/null || true)"
    if [ -z "$final" ] || ! dpkg --compare-versions "$final" ge "$minima"; then
        parar "depois da instalacao $nome esta na fonte '${final:-desconhecida}', abaixo da minima $minima"
    fi
done

rm -rf /var/lib/apt/lists/*
