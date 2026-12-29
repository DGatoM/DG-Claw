#!/usr/bin/env bash
# ligar-skills.sh: liga as skills de fabrica (agenda, memoria...) na casa do agente. Roda como o agente, dentro do container.
# Chamado pelo dgclaw-runner.service antes de abrir a sessao, e de novo no reparo (vida_script, em bin/dgclaw).
# O Claude Code so as enxerga em ~/.claude/skills e o Codex so em ~/.agents/skills. Sem isto, "me lembra daqui a 2 minutos"
# fica sem o roteiro da agenda. As duas pastas sempre, porque o dono pode trocar o motor depois.
# A pasta do Codex e um atalho para a do Claude. Se a pessoa ja tem uma pasta separada ali, os nomes livres recebem o link
# da imagem. Link (e nao copia): a imagem nova traz a versao nova sozinha. Nome ja ocupado nunca e tocado.
# As do Admin (criar-agente, uninstall, trocar-dominio...) ficam de fora.
set -uo pipefail
rc=0; claude="$HOME/.claude/skills"; codex="$HOME/.agents/skills"
ligar() { # <destino> <link>
    if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then return 0; fi
    if [ -e "$2" ] || [ -L "$2" ]; then echo "aviso: $2 ja existe e nao e a skill de fabrica; deixo como esta." >&2; return 0; fi
    ln -sT -- "$1" "$2" || rc=1
}
mkdir -p "$claude" 2>/dev/null || true # se ela nao abrir, o laco abaixo acusa
mkdir -p "$HOME/.agents" || rc=1
if [ ! -e "$codex" ] && [ ! -L "$codex" ]; then
    # Se a do Claude nao abre (um atalho da pessoa, talvez para esta mesma), o Codex ganha uma pasta de verdade.
    if [ -d "$claude" ]; then ln -sT -- "$claude" "$codex" || rc=1; else mkdir "$codex" || rc=1; fi
fi
pastas=("$claude"); [ "$codex" -ef "$claude" ] || pastas+=("$codex")
for pasta in "${pastas[@]}"; do
    [ -d "$pasta" ] || { echo "aviso: $pasta nao abre; sigo sem ligar as skills ali." >&2; rc=1; continue; }
    for s in agenda lembretes aprender avisos memory foco avatar report slide-animado site-animado video-animado groq-audio gemini-gratuito visuais-na-conversa whatsapp-enviar; do
        [ ! -d "/etc/dgclaw-runner/biblioteca/$s" ] || continue # nome de uma skill da empresa: quem liga e o biblioteca-links.py
        origem="/opt/dgclaw/app/skills/$s"
        [ -f "$origem/SKILL.md" ] || { echo "aviso: a skill $s nao esta na imagem ($origem); sigo sem ela." >&2; continue; }
        ligar "$origem" "$pasta/$s"
    done
done
exit "$rc"
