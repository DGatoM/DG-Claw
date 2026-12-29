"""Liga as skills na casa do agente: as de fabrica e as da empresa. Roda como o agente, dentro do container, sem escrita do host.

Chamado pelo dgclaw-runner.service antes de abrir a sessao, pelo Web ao conceder ou retirar uma skill da empresa e pelo reparo
(vida_script, em bin/dgclaw). Pode rodar quantas vezes for: ele leva os links ao estado certo.

O Claude Code so enxerga ~/.claude/skills e o Codex so ~/.agents/skills. As duas sempre, porque o dono pode trocar o motor
depois: a do Codex e um atalho para a do Claude. Se a pessoa ja tem uma pasta separada ali, ela recebe os mesmos links.
Link (e nao copia): a imagem nova traz a versao nova sozinha. A skill da empresa vence a de fabrica de mesmo nome, e a de
fabrica volta quando a concessao sai. O que e da pessoa nunca e tocado.
"""
import os
import secrets
import sys
from pathlib import Path

FABRICA = Path("/opt/dgclaw/app/skills")
# As do Admin (criar-agente, uninstall, trocar-dominio...) ficam de fora.
DE_FABRICA = (
    "agenda", "lembretes", "aprender", "avisos", "memory", "foco", "avatar", "report", "slide-animado", "site-animado",
    "video-animado", "groq-audio", "gemini-gratuito", "visuais-na-conversa", "whatsapp-enviar",
)


def destino_de(link):
    return link.readlink() if link.is_symlink() else None


def ligar(pasta, destinos, biblioteca, fabrica):
    """Acerta os links de uma pasta e devolve os nomes em que ha algo da pessoa."""
    ocupados = []
    antigos = {p.name for p in pasta.iterdir() if destino_de(p) == biblioteca / p.name}
    for nome in sorted(antigos | set(destinos)):
        alvo, atual, certo = pasta / nome, destino_de(pasta / nome), destinos.get(nome)
        if certo and atual == certo:
            continue
        if atual == biblioteca / nome or (nome in DE_FABRICA and atual == fabrica / nome):
            if not certo:
                alvo.unlink()
                continue
            # Troca de uma vez so: uma parada no meio nao deixa o nome vazio.
            novo = pasta / f".dgclaw-{nome}-{secrets.token_hex(8)}"
            novo.symlink_to(certo)
            try:
                novo.replace(alvo)
            except OSError:
                novo.unlink()
                raise
        elif os.path.lexists(alvo):
            ocupados.append(nome)
        elif certo:
            try:
                alvo.symlink_to(certo)
            except FileExistsError:  # a partida e o reparo podem rodar juntos
                if destino_de(alvo) != certo:
                    ocupados.append(nome)
    return ocupados


def sincronizar(casa, biblioteca, fabrica=FABRICA):
    empresa = {p.name for p in biblioteca.iterdir() if p.is_dir()} if biblioteca.is_dir() else set()
    destinos = {n: fabrica / n for n in DE_FABRICA if os.path.isfile(fabrica / n / "SKILL.md")}
    destinos.update({n: biblioteca / n for n in empresa})
    claude, codex = casa / ".claude/skills", casa / ".agents/skills"
    try:
        claude.mkdir(mode=0o700, parents=True, exist_ok=True)
    except OSError:
        pass  # um atalho quebrado da pessoa: se a pasta nao abrir, o laco abaixo acusa
    try:
        if not os.path.lexists(codex):
            codex.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if claude.is_dir():
                codex.symlink_to(claude)
            else:
                codex.mkdir(mode=0o700)
    except OSError:
        pass  # idem, ou a partida e o reparo rodaram juntos
    pastas = [claude] if claude.is_dir() and codex.is_dir() and claude.samefile(codex) else [claude, codex]
    problemas = []
    for pasta in pastas:
        try:
            ocupados = ligar(pasta, destinos, biblioteca, fabrica)
        except OSError as erro:
            problemas.append(f"{pasta}: {erro.strerror or erro}")
            continue
        problemas += [f"{pasta / n}: uma skill pessoal tem o mesmo nome da skill da empresa" for n in ocupados if n in empresa]
    if problemas:
        raise OSError("; ".join(problemas))


if __name__ == "__main__":
    try:
        sincronizar(Path.home(), Path("/etc/dgclaw-runner/biblioteca"))
    except OSError as erro:
        sys.exit(f"Nem todas as skills foram ligadas. Confira a pasta de skills e os nomes pessoais repetidos. {erro}")
