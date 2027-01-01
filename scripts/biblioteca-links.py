"""Liga as skills na casa do agente: as de fabrica e as da empresa. Roda como o agente, dentro do container, sem escrita do host.

Chamado pelo dgclaw-runner.service antes de abrir a sessao, pelo Web ao conceder ou retirar uma skill da empresa e pelo reparo
(vida_script, em bin/dgclaw). Pode rodar quantas vezes for: ele leva os links ao estado certo.

O Claude Code so enxerga ~/.claude/skills e o Codex so ~/.agents/skills. As duas sempre, porque o dono pode trocar o motor
depois: a do Codex e um atalho para a do Claude. Se a pessoa ja tem uma pasta separada ali, ela recebe os mesmos links.
Link (e nao copia): a imagem nova traz a versao nova sozinha. A skill da empresa vence a de fabrica de mesmo nome, e a de
fabrica volta quando a concessao sai. O que e da pessoa nunca e tocado.
"""
import ctypes
import fcntl
import os
import re
import secrets
import sys
import time
from pathlib import Path

FABRICA = Path("/opt/dgclaw/app/skills")
LIBC = ctypes.CDLL(None, use_errno=True)
SEM_COBRIR, TROCAR = 1, 2  # RENAME_NOREPLACE e RENAME_EXCHANGE
SEM_BIBLIOTECA = "a biblioteca da empresa nao abre; os atalhos dela ficam como estao"
# As do Admin (criar-agente, uninstall, trocar-dominio...) ficam de fora.
DE_FABRICA = (
    "agenda", "lembretes", "aprender", "avisos", "memory", "foco", "avatar", "report", "slide-animado", "site-animado",
    "video-animado", "groq-audio", "gemini-gratuito", "visuais-na-conversa", "whatsapp-enviar", "revisar-aprendizado",
)


def destino_de(link):
    try:
        return link.readlink()
    except OSError:  # nao e um link, ou a pessoa o tirou agora
        return None


def renomear(de, para, modo):
    """renameat2: o sistema troca os dois nomes de uma vez (TROCAR) ou falha se o destino existe (SEM_COBRIR)."""
    if LIBC.renameat2(-100, os.fsencode(de), -100, os.fsencode(para), modo) != 0:
        numero = ctypes.get_errno()
        raise OSError(numero, os.strerror(numero), str(para))


def trocar(alvo, esperado, certo, trabalho):
    """Poe em `alvo` um link para `certo`, ou so tira o que ha ali se `certo` e None, sem deixar o nome vazio no meio.

    A troca passa por `trabalho`, fora das pastas de skills: o que uma parada deixar la nao aparece para o agente.
    Devolve False, sem perder nada, se nesse instante a pessoa pos outra coisa no lugar do link `esperado`.
    """
    trabalho.mkdir(mode=0o700, parents=True, exist_ok=True)
    lado = trabalho / f"{alvo.name}-{secrets.token_hex(8)}"
    modo = TROCAR if certo else SEM_COBRIR
    if certo:
        lado.symlink_to(certo)
    try:
        renomear(*((lado, alvo) if certo else (alvo, lado)), modo)
        if destino_de(lado) == esperado:
            return True
        renomear(lado, alvo, modo)  # o que era da pessoa volta
    finally:
        if destino_de(lado) in {esperado, certo} - {None}:
            lado.unlink()
        elif os.path.lexists(lado):
            print(f"aviso: {alvo} mudou durante a ligacao; a versao anterior ficou em {lado}.", file=sys.stderr)
    return False


def ligar(pasta, destinos, biblioteca, aberta, fabrica, trabalho):
    """Acerta os links de uma pasta e devolve os nomes em que ha algo da pessoa e o que falhou. Sem a biblioteca `aberta`, os links dela ficam."""
    ocupados, falhas = [], []
    # So os nomes que o painel aceita: outro nome nao veio dele, e iria com quebra de linha e tudo para a tela do reparo.
    antigos = {p.name for p in pasta.iterdir() if re.fullmatch(r"[a-z][a-z0-9-]{0,31}", p.name) and destino_de(p) == biblioteca / p.name}
    for nome in sorted(set(destinos) | (antigos if aberta else set())):
        alvo, atual, certo = pasta / nome, destino_de(pasta / nome), destinos.get(nome)
        if certo and atual == certo:
            continue
        if (aberta and atual == biblioteca / nome) or (nome in DE_FABRICA and atual == fabrica / nome):
            try:
                if not trocar(alvo, atual, certo, trabalho):
                    ocupados.append(nome)
            except OSError as erro:  # um nome que falha nao segura os outros
                falhas.append(f"{nome}: {erro.strerror or erro}")
        elif os.path.lexists(alvo):
            ocupados.append(nome)
            if not os.path.exists(alvo):
                print(f"aviso: {alvo} e um atalho que nao abre; deixo como esta.", file=sys.stderr)
        elif certo:
            try:
                alvo.symlink_to(certo)
            except FileExistsError:  # a partida e o reparo podem rodar juntos
                if destino_de(alvo) != certo:
                    ocupados.append(nome)
            except OSError as erro:
                falhas.append(f"{nome}: {erro.strerror or erro}")
    if antigos and not aberta:
        falhas.append(SEM_BIBLIOTECA)
    return ocupados, falhas


def sincronizar(casa, biblioteca, fabrica=FABRICA, prazo=20):
    # Uma por vez: a partida, o reparo e o painel podem rodar juntos, e quem leu a concessao antiga desfaria a nova.
    trava = os.open(casa, os.O_RDONLY | os.O_DIRECTORY)
    try:
        # Com prazo: qualquer programa do agente pode segurar esta trava, e o reparo segura a do servidor enquanto espera.
        fim = time.monotonic() + prazo
        while True:
            try:
                fcntl.flock(trava, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > fim:
                    raise OSError("outra ligacao das skills nao terminou; rode de novo com: sudo dgclaw agente reparar <nome>") from None
                time.sleep(0.1)
        _sincronizar(casa, biblioteca, fabrica)
    finally:
        os.close(trava)


def _sincronizar(casa, biblioteca, fabrica):
    """So termina em erro se uma skill concedida nao ficou ligada ou se a biblioteca nao abre: o painel nao conclui a alteracao da
    empresa (nem a retirada de uma chave) enquanto houver erro. A retirada de uma skill ja vale quando ela sai da biblioteca.
    """
    problemas, grave = [], False
    # So uma pasta lida ate o fim diz o que foi retirado: sem concessao nenhuma, ela fica vazia. Se ela nao abre, as de fabrica
    # entram assim mesmo. Ela faltar e normal em quem nunca teve recurso da empresa, e ai so acusa se ja houver link para ela.
    empresa, aberta = set(), False
    try:
        empresa, aberta = {p.name for p in biblioteca.iterdir() if p.is_dir()}, True
    except FileNotFoundError:
        pass
    except OSError as erro:
        problemas.append(f"{biblioteca}: {erro.strerror or erro}")
        grave = True
    destinos = {n: fabrica / n for n in DE_FABRICA if os.access(fabrica / n / "SKILL.md", os.R_OK)}
    for nome in sorted(set(DE_FABRICA) - set(destinos) - empresa):
        print(f"aviso: o agente nao le a skill {nome} na imagem ({fabrica / nome}); sigo sem ela.", file=sys.stderr)
    destinos.update({n: biblioteca / n for n in empresa})
    claude, codex = casa / ".claude/skills", casa / ".agents/skills"
    try:
        claude.mkdir(mode=0o700, parents=True, exist_ok=True)
    except OSError:
        pass  # um atalho quebrado da pessoa: se a pasta nao abrir, o laco abaixo acusa
    try:
        if not os.path.lexists(codex):
            codex.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if os.path.isdir(claude) and os.access(claude, os.R_OK | os.W_OK | os.X_OK):
                codex.symlink_to(claude)
            else:
                codex.mkdir(mode=0o700)
    except OSError:
        pass  # idem, ou a partida e o reparo rodaram juntos
    uma_so = os.path.isdir(claude) and os.path.isdir(codex) and os.path.samefile(claude, codex)
    pastas = [claude] if uma_so else [claude, codex]
    for pasta in pastas:
        try:
            ocupados, falhas = ligar(pasta, destinos, biblioteca, aberta, fabrica, casa / ".dgclaw/troca-de-skills")
        except OSError as erro:
            problemas.append(f"{pasta}: {erro.strerror or erro}")
            continue
        problemas += [f"{pasta}: {f}" for f in falhas]
        grave = grave or SEM_BIBLIOTECA in falhas
        problemas += [f"{pasta / n}: uma skill pessoal tem o mesmo nome da skill da empresa" for n in ocupados if n in empresa]
    if grave or any(destino_de(pasta / n) != biblioteca / n for pasta in pastas for n in empresa):
        raise OSError("; ".join(problemas))
    for problema in problemas:
        print(f"aviso: {problema}", file=sys.stderr)


if __name__ == "__main__":
    try:
        sincronizar(Path.home(), Path("/etc/dgclaw-runner/biblioteca"))
    except OSError as erro:
        sys.exit(f"Nem todas as skills foram ligadas. Confira a pasta de skills e os nomes pessoais repetidos. {erro}")
