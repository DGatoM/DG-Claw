#!/usr/bin/env bash
# construir-agente.sh <pasta do programa> <lista oficial> [opcoes do podman build]: constroi a imagem dos agentes.
# Usado pela unidade dgclaw-imagem.service e por `dgclaw imagem construir --agora`.
# A lista (gravar_lista_oficial, no install.sh) vai por --secret, entao nao fica na imagem. O cache do podman nao olha o
# conteudo de um secret, por isso a impressao digital dela vai junto: lista nova refaz a etapa. Sem a lista, nada e aberto.
set -euo pipefail
app="$1"; lista="$2"; shift 2
oficiais=()
if [ -f "$lista" ]; then
    digital="$(sha256sum <"$lista")"
    oficiais=(--secret "id=dgclaw-oficiais,src=$lista" --build-arg "OFICIAIS=${digital%% *}")
fi
# --http-proxy=false: um proxy local do host nao existe dentro do build, e o apt e o npm de la falhariam.
exec podman build --http-proxy=false "${oficiais[@]}" "$@" --ignorefile "$app/container/ignore" -f "$app/container/Containerfile" "$app"
