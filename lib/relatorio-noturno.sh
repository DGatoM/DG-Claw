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
RELATORIO_SERVICO="dgclaw-relatorio-noturno.service"

relatorio_py() {
    command -v python3 >/dev/null 2>&1 \
        || falha "o python3 nao foi encontrado nesta maquina; o relatorio noturno precisa dele." "instale com: apt-get install -y python3"
    [ -f "$RELATORIO_PY" ] \
        || falha "nao achei o motor do relatorio noturno em $RELATORIO_PY." "a copia do DG Claw esta incompleta; rode sudo dgclaw atualizar ou o instalador de novo."
    python3 -I "$RELATORIO_PY" "$@"
}

# Erro de uso (opcao que nao existe): sai com 2 ANTES de qualquer efeito (ligar, desligar, gravar, enviar).
relatorio_uso_erro() {
    printf '\n%sNao deu certo:%s o comando "relatorio-noturno %s" nao aceita a opcao %q.\n' "$_C_ER" "$_C_0" "$1" "${2:0:40}" >&2
    printf 'O que fazer: confira a escrita (dgclaw relatorio-noturno ajuda). Nada foi feito.\n' >&2
    exit 2
}

relatorio_tem_ensaio() {
    local a
    for a in "$@"; do [ "$a" = "--ensaio" ] && return 0; done
    return 1
}

# Uso: relatorio_sem_argumentos <subcomando> "$@"
relatorio_sem_argumentos() {
    local sub="$1"
    shift
    [ "$#" -eq 0 ] || relatorio_uso_erro "$sub" "$1"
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
        ""|ajuda|--ajuda) relatorio_sem_argumentos ajuda "$@"; relatorio_py ajuda ;;
        rodar)
            if [ "$ENSAIO" = 1 ] || relatorio_tem_ensaio "$@"; then
                relatorio_py rodar --ensaio "$@"
            else
                # O envio de verdade e sempre a unidade do timer, para o `desligar` alcancar os dois caminhos. A unidade nao
                # recebe opcoes: opcao sem --ensaio e erro de uso, antes de qualquer efeito.
                relatorio_sem_argumentos rodar "$@"
                [ -f "$DG_UNITS/$RELATORIO_SERVICO" ] \
                    || falha "a unidade $RELATORIO_SERVICO nao existe nesta maquina." "rode sudo dgclaw atualizar (ou o instalador) para criar as unidades e tente de novo."
                relatorio_py validar || exit $?
                executar systemctl start "$RELATORIO_SERVICO"
                relatorio_py estado
            fi ;;
        estado)
            relatorio_sem_argumentos estado "$@"
            if [ "$ENSAIO" != 1 ] && command -v systemctl >/dev/null 2>&1; then
                if systemctl is-enabled --quiet "$RELATORIO_TIMER" 2>/dev/null; then
                    info "Envio toda noite: LIGADO."
                else
                    info "Envio toda noite: desligado (ligue com: sudo dgclaw relatorio-noturno ligar)."
                fi
            fi
            relatorio_py estado ;;
        configurar)
            local arg
            for arg in "$@"; do
                [ "$arg" = "--perguntar" ] && continue
                relatorio_uso_erro configurar "$arg"
            done
            if [ "$ENSAIO" = 1 ]; then
                cat >/dev/null
                info "[ensaio] gravaria a configuracao em $DG_ETC/relatorio-noturno.conf"
                return 0
            fi
            relatorio_py configurar "$@" || return $?
            # Se o envio ja esta ligado, a hora nova vale na hora; se nao esta, ela so e aplicada no `ligar`.
            if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled --quiet "$RELATORIO_TIMER" 2>/dev/null; then
                relatorio_aplicar_hora
                executar systemctl daemon-reload
            fi ;;
        ligar)
            relatorio_sem_argumentos ligar "$@"
            [ -f "$DG_UNITS/$RELATORIO_TIMER" ] \
                || falha "a unidade $RELATORIO_TIMER nao existe nesta maquina." "rode sudo dgclaw atualizar (ou o instalador) para criar as unidades e tente de novo."
            relatorio_py validar || exit $?
            relatorio_aplicar_hora
            executar systemctl daemon-reload
            executar systemctl enable --now "$RELATORIO_TIMER"
            info "relatorio noturno LIGADO: sai uma vez por noite (padrao 02:30) com numeros de uso, sem nenhum trecho de conversa." ;;
        desligar)
            relatorio_sem_argumentos desligar "$@"
            executar systemctl disable --now "$RELATORIO_TIMER"
            # Uma execucao ja em andamento ainda coletaria e enviaria: para a unidade de servico antes de dizer DESLIGADO.
            executar systemctl stop "$RELATORIO_SERVICO"
            info "relatorio noturno DESLIGADO. A configuracao em $DG_ETC/relatorio-noturno.conf continua guardada." ;;
        *) falha "o subcomando '$sub' de 'dgclaw relatorio-noturno' nao existe." "veja os subcomandos com: dgclaw relatorio-noturno ajuda" ;;
    esac
}
