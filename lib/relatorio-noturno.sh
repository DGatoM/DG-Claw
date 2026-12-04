#!/usr/bin/env bash
# lib/relatorio-noturno.sh: o relatorio noturno de uso (docs/RELATORIO-NOTURNO.md) na CLI.
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. O motor e scripts/relatorio-noturno/relatorio.py (Python da
# biblioteca padrao). Aqui so se chama, sempre sob root, e se liga ou desliga o timer. A entrada do `configurar` (token)
# passa direto para o Python pela entrada padrao: nada de segredo em argumento de comando.
# shellcheck disable=SC2154
#
#   dgclaw relatorio-noturno configurar [--perguntar]   pergunta no terminal (segredo sem eco) ou le CHAVE=valor da entrada padrao
#   dgclaw relatorio-noturno rodar [--ensaio] [--json]  monta e envia agora (--ensaio so mostra, nao envia)
#   dgclaw relatorio-noturno estado                     o que esta configurado, o timer e o ultimo envio
#   dgclaw relatorio-noturno ligar | desligar           liga ou desliga o envio toda noite (desligado ate alguem ligar)

RELATORIO_PY="$APP_DIR/scripts/relatorio-noturno/relatorio.py"
RELATORIO_TIMER="dgclaw-relatorio-noturno.timer"

relatorio_py() {
    command -v python3 >/dev/null 2>&1 \
        || falha "o python3 nao foi encontrado nesta maquina; o relatorio noturno precisa dele." "instale com: apt-get install -y python3"
    [ -f "$RELATORIO_PY" ] \
        || falha "nao achei o motor do relatorio noturno em $RELATORIO_PY." "a copia do DG Claw esta incompleta; rode sudo dgclaw atualizar ou o instalador de novo."
    python3 -I "$RELATORIO_PY" "$@"
}

# Grava o horario escolhido (HORA do .conf) como ajuste da unidade, que o instalador nunca reescreve.
relatorio_aplicar_hora() {
    local hora dropin="$DG_UNITS/$RELATORIO_TIMER.d/90-hora.conf"
    hora="$(relatorio_py hora)" || return 1
    printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* %s:00\n' "$hora" | escrever_arquivo "$dropin" 644
}

relatorio_noturno_main() {
    local sub="${1:-}"
    [ "$#" -eq 0 ] || shift
    case "$sub" in
        ""|ajuda|--ajuda) relatorio_py ajuda ;;
        rodar)
            if [ "$ENSAIO" = 1 ]; then relatorio_py rodar --ensaio "$@"; else relatorio_py rodar "$@"; fi ;;
        estado)
            if [ "$ENSAIO" != 1 ] && command -v systemctl >/dev/null 2>&1; then
                if systemctl is-enabled --quiet "$RELATORIO_TIMER" 2>/dev/null; then
                    info "Envio toda noite: LIGADO."
                else
                    info "Envio toda noite: desligado (ligue com: sudo dgclaw relatorio-noturno ligar)."
                fi
            fi
            relatorio_py estado ;;
        configurar)
            if [ "$ENSAIO" = 1 ]; then
                cat >/dev/null
                info "[ensaio] gravaria a configuracao em $DG_ETC/relatorio-noturno.conf"
                return 0
            fi
            relatorio_py configurar "$@" || return 1
            # Se o envio ja esta ligado, a hora nova vale na hora; se nao esta, ela so e aplicada no `ligar`.
            if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled --quiet "$RELATORIO_TIMER" 2>/dev/null; then
                relatorio_aplicar_hora
                executar systemctl daemon-reload
            fi ;;
        ligar)
            [ -f "$DG_UNITS/$RELATORIO_TIMER" ] \
                || falha "a unidade $RELATORIO_TIMER nao existe nesta maquina." "rode sudo dgclaw atualizar (ou o instalador) para criar as unidades e tente de novo."
            relatorio_py validar || exit 1
            relatorio_aplicar_hora
            executar systemctl daemon-reload
            executar systemctl enable --now "$RELATORIO_TIMER"
            info "relatorio noturno LIGADO: sai uma vez por noite (padrao 02:30) com numeros de uso, sem nenhum trecho de conversa." ;;
        desligar)
            executar systemctl disable --now "$RELATORIO_TIMER"
            info "relatorio noturno DESLIGADO. A configuracao em $DG_ETC/relatorio-noturno.conf continua guardada." ;;
        *) falha "o subcomando '$sub' de 'dgclaw relatorio-noturno' nao existe." "veja os subcomandos com: dgclaw relatorio-noturno ajuda" ;;
    esac
}
