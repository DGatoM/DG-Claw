#!/bin/sh
# Prepara o apt da imagem com a data de corte dos pacotes do Ubuntu (docs/ATUALIZACAO-DE-PACOTES.md).
#
#   apt-corte.sh <AAAAMMDDTHHMMSSZ | vazio> [<AAAAMMDDTHHMMSSZ da semana | vazio>]
#
# Com o corte e em amd64, o apt passa a ler o arquivo do Ubuntu como estava naquela data
# (snapshot.ubuntu.com), e nenhuma versao publicada depois dela entra. Sem corte, ou fora do amd64
# (o snapshot nao atende arm64), usa o arquivo atual e avisa no log. Nos dois casos atualiza o que a
# imagem base trouxe (ela tambem envelhece). O corte so vale ate o fim das instalacoes: o Containerfile
# apaga o arquivo de configuracao depois, para o agente usar o apt normal.
#
# O segundo argumento (a segunda-feira da semana de construcao) nao muda o que o script faz: ele existe para o
# texto do RUN no Containerfile mudar toda semana e a camada do apt ser refeita mesmo onde nao ha snapshot (arm64).
#
# DGCLAW_APT_CONF e DGCLAW_APT_LISTAS existem so para os testes.
set -eu

CONF="${DGCLAW_APT_CONF:-/etc/apt/apt.conf.d/50dgclaw-corte}"
LISTAS="${DGCLAW_APT_LISTAS:-/var/lib/apt/lists}"
corte="${1:-}"
semana="${2:-}"
export DEBIAN_FRONTEND=noninteractive

case "$semana" in
    "" | [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) ;;
    *)
        echo "ERRO: PACOTES_SEMANA='$semana' nao esta no formato AAAAMMDDTHHMMSSZ (exemplo: 20261214T000000Z). Corrija o --build-arg ou deixe vazio." >&2
        exit 1
        ;;
esac

if [ -n "$corte" ]; then
    case "$corte" in
        [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) ;;
        *)
            echo "ERRO: PACOTES_CORTE='$corte' nao esta no formato AAAAMMDDTHHMMSSZ (exemplo: 20261214T000000Z). Corrija o --build-arg ou deixe vazio." >&2
            exit 1
            ;;
    esac
    arq="$(dpkg --print-architecture)"
    if [ "$arq" != amd64 ]; then
        echo "AVISO: o arquivo datado do Ubuntu so atende amd64 (esta imagem e $arq); os pacotes do Ubuntu entram sem a espera de 7 dias" >&2
        corte=""
    fi
else
    echo "AVISO: sem PACOTES_CORTE; os pacotes do Ubuntu entram do arquivo atual, sem a espera de 7 dias" >&2
fi

# ca-certificates primeiro, do arquivo atual: o snapshot so atende por HTTPS e a base nao traz certificados.
apt-get update --error-on=any
apt-get install -y --no-install-recommends ca-certificates

if [ -n "$corte" ]; then
    printf 'APT::Snapshot "%s";\n' "$corte" >"$CONF"
    apt-get update --error-on=any
    achou=0
    for f in "$LISTAS"/snapshot.ubuntu.com_ubuntu_"${corte}"_*; do
        [ -e "$f" ] && achou=1 && break
    done
    if [ "$achou" = 0 ]; then
        echo "ERRO: o apt nao leu o arquivo datado $corte do Ubuntu (nenhuma lista de snapshot.ubuntu.com). Confira se https://snapshot.ubuntu.com responde e tente de novo, ou construa com PACOTES_CORTE vazio." >&2
        exit 1
    fi
    achou=0
    for f in "$LISTAS"/snapshot.ubuntu.com_ubuntu_"${corte}"_dists_noble-security_main_binary-"${arq}"_Packages*; do
        [ -e "$f" ] && achou=1 && break
    done
    if [ "$achou" = 0 ]; then
        echo "ERRO: o apt nao baixou o indice de seguranca (noble-security, $arq) do arquivo datado $corte do Ubuntu. Tente de novo mais tarde: dgclaw imagem construir --agora" >&2
        exit 1
    fi
fi

apt-get -y -o Dpkg::Options::=--force-confold upgrade
rm -rf "${LISTAS:?}"/*
