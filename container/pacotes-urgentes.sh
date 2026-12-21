#!/bin/sh
# Passo da via urgente (docs/ATUALIZACAO-DE-PACOTES.md): para cada pacote da lista que a ronda de seguranca
# apontou, instala a MENOR versao que corrige, e nao a mais nova.
#
#   PACOTES_URGENTES="pacote=versaoMinima pacote2=versaoMinima2" pacotes-urgentes.sh
#
# versaoMinima e a versao do pacote FONTE (campo source:Version): alguns binarios tem versao propria.
# Roda sem o corte de data, do arquivo atual. Candidata que nao existe no arquivo do Ubuntu vira aviso e a
# construcao segue; a ronda continua apontando o pacote. Ja o apt-get install que falha, ou o pacote que
# continua abaixo da minima depois dele, derruba a construcao. Item fora do formato tambem derruba,
# porque o valor vem de fora.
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

apt-get update

for item in $lista; do
    nome="${item%%=*}"
    minima="${item#*=}"
    atual="$(dpkg-query -W -f '${Version}\t${source:Version}\n' "$nome" 2>/dev/null || true)"
    if [ -z "$atual" ]; then
        echo "urgente: $nome nao esta instalado nesta imagem; nada a fazer"
        continue
    fi
    fonte_atual="$(printf '%s' "$atual" | cut -f2)"
    if dpkg --compare-versions "$fonte_atual" ge "$minima"; then
        echo "urgente: $nome ja esta corrigido (fonte $fonte_atual, minima $minima)"
        continue
    fi

    # madison lista "pacote | versao | origem"; ordena da menor para a maior pela regra do dpkg.
    candidatas="$(apt-cache madison "$nome" 2>/dev/null | awk -F'|' '{gsub(/ /,"",$2); print $2}' | awk '!v[$0]++')"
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
        mostra="$(apt-cache show "$nome=$menor" 2>/dev/null || true)"
        if [ -z "$mostra" ]; then
            echo "AVISO: urgente: $nome=$menor aparece na lista do apt mas 'apt-cache show' nao o resolve; pulando essa candidata" >&2
            continue
        fi
        # "Source: nome (versao)"; sem parenteses ou sem o campo, a fonte tem a versao do binario.
        fonte="$(printf '%s\n' "$mostra" | sed -n 's/^Source: [^ ]* (\(.*\))$/\1/p' | head -n 1)"
        [ -n "$fonte" ] || fonte="$menor"
        if dpkg --compare-versions "$fonte" ge "$minima"; then
            escolhida="$menor"
            break
        fi
    done

    if [ -z "$escolhida" ]; then
        echo "AVISO: urgente: nenhuma versao de $nome com fonte >= $minima esta disponivel no arquivo do Ubuntu; a imagem fica com $fonte_atual e a ronda continua apontando" >&2
        continue
    fi
    echo "urgente: $nome $fonte_atual -> $escolhida (menor versao com fonte >= $minima)"
    if ! apt-get install -y --no-install-recommends --only-upgrade "$nome=$escolhida"; then
        echo "ERRO: urgente: o apt-get install de $nome=$escolhida falhou. A construcao para para nao entregar uma imagem com o pacote vulneravel. Veja a mensagem do apt acima (espelho fora do ar ou dpkg com problema) e construa de novo: dgclaw imagem construir --agora" >&2
        exit 1
    fi
    final="$(dpkg-query -W -f '${source:Version}' "$nome" 2>/dev/null || true)"
    if [ -z "$final" ] || ! dpkg --compare-versions "$final" ge "$minima"; then
        echo "ERRO: urgente: depois da instalacao $nome esta na fonte '${final:-desconhecida}', abaixo da minima $minima. A construcao para para nao entregar uma imagem com o pacote vulneravel. Construa de novo: dgclaw imagem construir --agora" >&2
        exit 1
    fi
done

rm -rf /var/lib/apt/lists/*
