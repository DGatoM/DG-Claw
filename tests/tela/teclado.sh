#!/usr/bin/env bash
# O teclado da Tela do agente, de verdade: Xvfb + x11vnc (com as opcoes de teclado lidas da
# unidade dgclaw-tela-vnc.service) + um cliente RFB em python que digita + uma janela tkinter que
# recebe. Reproduz o defeito do Caps Lock (letras maiusculas e minusculas invertidas no VNC) e
# confere que as opcoes da unidade o resolvem. Sem Xvfb, x11vnc, xdotool ou tkinter, sai 0
# com "pulado: falta X" (nao conta como verificado).
set -uo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$AQUI/../.." && pwd)"
UNIDADE="$REPO/container/units/dgclaw-tela-vnc.service"

# Um Xvfb e um VNC sem senha, mesmo descartaveis, nao rodam com os poderes do root.
[ "$(id -u)" -ne 0 ] || { echo "pulado: falta um usuario comum (rode: runuser -u nobody -- bash tests/tela/teclado.sh)"; exit 0; }
for c in Xvfb x11vnc xdotool python3; do
    command -v "$c" >/dev/null 2>&1 || { echo "pulado: falta $c"; exit 0; }
done
python3 -I -c 'import tkinter' >/dev/null 2>&1 || { echo "pulado: falta tkinter (python3-tk)"; exit 0; }

# As opcoes de teclado vem da linha ExecStart real: tudo depois de -localhost.
OPCOES="$(grep -E '^ExecStart=' "$UNIDADE" | sed -n 's/.* -localhost //p')"
if [ -z "$OPCOES" ]; then echo "FALHOU: nao achei opcoes depois de -localhost no ExecStart de $UNIDADE"; exit 1; fi

TMP="$(mktemp -d)" || { echo "FALHOU: mktemp -d"; exit 1; }
PIDS=""
limpa() {
    # TERM primeiro, para o Xvfb apagar o socket dele; KILL so em quem sobrar.
    local p
    for p in $PIDS; do kill "$p" 2>/dev/null; done
    for p in $PIDS; do for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; kill -9 "$p" 2>/dev/null; wait "$p" 2>/dev/null; done
    rm -rf "$TMP"
}
trap limpa EXIT
FALHAS=0
TESTES=0
ok() { TESTES=$((TESTES + 1)); printf '  ok     %s\n' "$1"; }
mal() { TESTES=$((TESTES + 1)); FALHAS=$((FALHAS + 1)); printf '  FALHOU %s\n' "$1"; }

# espera <segundos> <comando...>: repete o comando ate dar certo, no maximo N segundos.
espera() {
    local fim=$((SECONDS + $1)); shift
    while ! "$@" >/dev/null 2>&1; do [ "$SECONDS" -ge "$fim" ] && return 1; sleep 0.1; done
}
arquivo_cheio() { [ -s "$1" ]; }
# O x11vnc imprime PORT= so depois de escutar; se a porta ja for de outro, ele sai.
vnc_pronto() { grep -qx "PORT=$PORTA" "$TMP/x11vnc.out" && kill -0 "$1"; }

# Display livre: o Xvfb escolhe o numero e o devolve em -displayfd.
Xvfb -displayfd 3 -screen 0 800x600x24 -nolisten tcp 3>"$TMP/display" >/dev/null 2>&1 &
PIDS="$PIDS $!"
# solta <pid>: encerra, recolhe e tira da lista, para a limpeza nunca usar um PID reaproveitado.
solta() { kill -9 "$1" 2>/dev/null; wait "$1" 2>/dev/null; PIDS="${PIDS/ $1/}"; }
if ! espera 10 arquivo_cheio "$TMP/display"; then echo "FALHOU: o Xvfb nao devolveu um display em 10 s"; exit 1; fi
DISPLAY=":$(tr -d '[:space:]' <"$TMP/display")"
export DISPLAY
PORTA="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"

# roda_opcoes <rotulo> <opcoes do x11vnc> <modo|esperado|texto>...
roda_opcoes() {
    local rotulo="$1" opcoes="$2"; shift 2
    echo "$rotulo (x11vnc $opcoes)"
    rm -f "$TMP/x11vnc.out"
    # shellcheck disable=SC2086  # as opcoes sao palavras separadas, de proposito
    x11vnc -display "$DISPLAY" -forever -shared -nopw -rfbport "$PORTA" -localhost -no6 -norc -safer $opcoes >"$TMP/x11vnc.out" 2>"$TMP/x11vnc.log" &
    local vnc=$!
    PIDS="$PIDS $vnc"
    if ! espera 15 vnc_pronto "$vnc"; then mal "o x11vnc nao abriu a porta $PORTA em 15 s ($(tail -2 "$TMP/x11vnc.log" | tr '\n' ' '))"; solta "$vnc"; return; fi
    local caso modo esperado texto
    for caso in "$@"; do
        IFS='|' read -r modo esperado texto <<<"$caso"
        rm -f "$TMP/pronto" "$TMP/saida"
        python3 -I "$AQUI/teclado_rx.py" "$TMP/pronto" "$TMP/saida" "${#esperado}" 10 &
        local rx=$!
        PIDS="$PIDS $rx"
        if ! espera 10 test -e "$TMP/pronto"; then mal "$modo '$texto': o receptor nao abriu em 10 s"; solta "$rx"; continue; fi
        xdotool mousemove 60 60
        python3 -I "$AQUI/teclado_rfb.py" "$PORTA" "$modo" "$texto" >"$TMP/rfb.log" 2>&1 || mal "$modo: o cliente RFB falhou: $(tail -1 "$TMP/rfb.log")"
        wait "$rx" 2>/dev/null; PIDS="${PIDS/ $rx/}"
        local veio; veio="$(cat "$TMP/saida" 2>/dev/null)"
        if [ "$veio" = "$esperado" ]; then ok "$modo '$texto' -> '$veio'"; else mal "$modo '$texto': esperado '$esperado', veio '$veio'"; fi
    done
    solta "$vnc"
}

# Com as opcoes da unidade: o que a pessoa digitar tem de chegar igual, com ou sem Caps Lock no aparelho.
roda_opcoes "opcoes da unidade" "$OPCOES" \
    'soft|aBcDZ!@_ção|aBcDZ!@_ção' \
    'fisico|aBcDZ!@|aBcDZ!@' \
    'caps|ABab|ABab' \
    'shiftcaps|abAB|abAB' \
    'num|789|789'

# Controle: so com -xkb o defeito aparece (Caps Lock inverte maiusculas e minusculas).
roda_opcoes "controle, so com -xkb (o defeito)" "-xkb" 'caps|abAB|ABab'

printf 'teclado: %s verificacoes, %s falharam\n' "$TESTES" "$FALHAS"
[ "$FALHAS" -eq 0 ]
