#!/usr/bin/env bash
# construir-agente.sh <pasta do programa> <lista oficial> [opcoes do podman build]: constroi a imagem dos agentes.
# Usado pela unidade dgclaw-imagem.service e por `dgclaw imagem construir --agora`.
# A lista (gravar_lista_oficial, no install.sh) vai por --secret, entao nao fica na imagem. O cache do podman nao olha o
# conteudo de um secret, por isso a impressao digital dela vai junto: lista nova refaz a etapa. As duas coisas saem
# de uma copia so, para uma reinstalacao no meio nao trocar a lista entre uma e outra. Sem a lista, nada e aberto.
set -euo pipefail
app="$1"; lista="$2"; shift 2
oficiais=()
if [ -f "$lista" ]; then
    copia="$(mktemp)" # so quem constroi le
    trap 'rm -f "$copia"' EXIT
    cp "$lista" "$copia"
    digital="$(sha256sum <"$copia")"
    oficiais=(--secret "id=dgclaw-oficiais,src=$copia" --build-arg "OFICIAIS=${digital%% *}")
fi
# --http-proxy=false: um proxy local do host nao existe dentro do build, e o apt e o npm de la falhariam.
podman build --http-proxy=false "${oficiais[@]}" "$@" --ignorefile "$app/container/ignore" -f "$app/container/Containerfile" "$app"
