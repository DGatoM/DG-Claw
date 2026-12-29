#!/usr/bin/env python3
"""sessao_leve.py: as tres listas que deixam a sessao de um agente Claude mais leve (dgclaw agente sessao-leve).

Roda no host, como o Admin: mostra as tres chaves do runner.json (conectoresClaudeAi, pluginsSincronizados,
ferramentasDesligadas) e, se o dono deu --conectores, --plugins ou --ferramentas, grava exatamente essas
listas. Nao le nada da casa do agente alem do runner.json.

Com --cards-codex (dgclaw agente cards-codex) mostra ou grava so a chave cardsCodexSemSandbox, pelo mesmo
caminho de leitura e gravacao; nao se combina com as tres listas.

    python3 -I sessao_leve.py --casa <pasta do agente> --slug <slug> [--conectores A,B] [--plugins A,B]
                              [--ferramentas A,B] [--ensaio]
    python3 -I sessao_leve.py --casa <pasta do agente> --slug <slug> --cards-codex mostrar|sim|nao|revogar [--ensaio]

So biblioteca padrao. Saida 0 = deu certo (ou nao se aplica), 1 = falha explicada na tela.
"""
import argparse
import decimal
import errno
import fcntl
import json
import os
import re
import stat
import sys
import tempfile
import time
from pathlib import Path

CHAVES = ("conectoresClaudeAi", "pluginsSincronizados", "ferramentasDesligadas")
OPCOES = {"conectoresClaudeAi": "conectores", "pluginsSincronizados": "plugins", "ferramentasDesligadas": "ferramentas"}
# Nome aceito pelo Admin ao gravar ("*" so vale sozinho, tratado a parte).
NOME_OK = re.compile(r"[^\W_][\w .()+-]{0,59}")   # letras com acento valem: o runner as aceita
ESPERA_TRAVA_SEG = 120
CHAVE_CARDS = "cardsCodexSemSandbox"


class Falha(Exception):
    def __init__(self, motivo, como_resolver):
        super().__init__(motivo)
        self.motivo = motivo
        self.como_resolver = como_resolver


def nome_valido(n):
    return isinstance(n, str) and (n == "*" or NOME_OK.fullmatch(n) is not None)


COMO_REFAZER = ("confira a entrada com: ls -l <caminho>; pare o agente, restaure o descritor de uma copia confiavel, confira as "
                "restricoes efetivas e religue o agente com o descritor restaurado (dgclaw agente iniciar <slug>); nao rode dgclaw "
                "agente criar de novo (ele recria o descritor com o padrao e perde denyTools e permissionMode personalizados)")


def recusar_link_na_casa(casa):
    """A pasta do agente e a runner/ nao podem ser link simbolico: nao leio nem gravo atras de um redirecionamento."""
    for pasta in (str(casa), os.path.join(str(casa), "runner")):
        if os.path.islink(pasta):
            raise Falha(f"{pasta} e um link simbolico; nao leio nem gravo o runner.json atras dele.",
                        f"pare o agente, restaure a pasta de uma copia confiavel (incluindo as restricoes), confira as restricoes efetivas e religue o agente com o descritor restaurado (dgclaw agente iniciar <slug>); nao rode dgclaw agente criar de novo (ele recria o descritor com o padrao e perde denyTools e permissionMode personalizados). Confira com: ls -ld {pasta}")


def ler_arquivo_comum(caminho, o_que):
    """Abre sem seguir link e sem esperar escritor (FIFO), confere que e arquivo comum e so entao le. Devolve (bytes, fstat)."""
    try:
        fd = os.open(str(caminho), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except FileNotFoundError:
        raise Falha(f"nao achei {caminho} ({o_que}).", "confira se o agente existe e foi criado: dgclaw agente listar")
    except OSError as e:
        try:
            comum = stat.S_ISREG(os.lstat(str(caminho)).st_mode)
        except OSError:
            comum = True
        raise Falha(f"nao consegui abrir {caminho} ({o_que}): {e.strerror}.",
                    "confira a permissao e rode como root" if comum and not os.path.islink(str(caminho)) else COMO_REFAZER)
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode):
        os.close(fd)
        raise Falha(f"{caminho} nao e um arquivo comum ({o_que}); nao leio nem gravo nele.", COMO_REFAZER)
    with os.fdopen(fd, "rb") as f:
        return f.read(), st


def ler_json(caminho, o_que):
    dados, _ = ler_arquivo_comum(caminho, o_que)
    def recusar(c):   # NaN e Infinity: o json do Python aceita, e o runner (JSON.parse) nao sobe com eles
        raise ValueError(f"{c} nao e JSON valido")
    try:
        return json.loads(dados.decode("utf-8"), parse_constant=recusar)
    except (ValueError, UnicodeDecodeError) as e:
        raise Falha(f"nao consegui ler {caminho} ({o_que}): {e}.", f"confira so o formato (sem mostrar valores) com: jq -s length {caminho} (deve dar 1) e jq -r '.config | type' {caminho} (deve dar object)")


NOME_FERRAMENTA = re.compile(r"[A-Za-z]+")   # o runner so desliga nome puro de ferramenta; outro valor nao teria efeito


AUSENTE = object()   # chave que nao existe no runner.json (diferente de null, que existe e esta malformado)


def normalizar_nomes(v):
    """A unica normalizacao de nomes: tirar as pontas, como o runner faz ao ler a lista (runner/src/sessao/sessao-leve.ts).
    Vale na entrada pela CLI e na leitura do runner.json, para os dois julgarem o mesmo nome."""
    return [n.strip() if isinstance(n, str) else n for n in v]


def problemas_da_lista(opcao, nomes):
    """Os problemas de uma lista JA normalizada, como indices: (invalidos, nao_ferramenta, curinga_misturado, repetidos).
    A mesma regra serve para a CLI (lista_da_opcao) e para o que ja esta gravado (indices_ruins)."""
    invalidos = [i for i, n in enumerate(nomes) if not nome_valido(n)]
    nao_ferramenta = [i for i, n in enumerate(nomes) if opcao == "ferramentas" and nome_valido(n) and not NOME_FERRAMENTA.fullmatch(n)]
    curinga = [i for i, n in enumerate(nomes) if n == "*"] if "*" in nomes and len(nomes) > 1 else []
    vistos, repetidos = set(), []
    for i, n in enumerate(nomes):
        if isinstance(n, str):
            if n in vistos:
                repetidos.append(i)
            vistos.add(n)
    return invalidos, nao_ferramenta, curinga, repetidos


def lista_da_opcao(opcao, texto):
    """'A,B' vira ['A', 'B']; '' vira lista vazia. Nome fora do padrao falha antes de gravar qualquer coisa."""
    nomes = [] if texto == "" else normalizar_nomes(texto.split(","))
    invalidos, nao_ferramenta, curinga, repetidos = problemas_da_lista(opcao, nomes)
    if invalidos:
        raise Falha(f"um nome de --{opcao} (item {invalidos[0] + 1}) nao e aceito; nada foi gravado.",
                    "use so letras, numeros, espaco e . _ ( ) + - (ate 60 caracteres), separados por virgula; ou \"*\" sozinho")
    if nao_ferramenta:
        raise Falha(f"um nome de --ferramentas (item {nao_ferramenta[0] + 1}) nao desliga nada (o runner so aceita nome puro de ferramenta); nada foi gravado.",
                    "use so letras, como Artifact,ScheduleWakeup, separados por virgula; \"*\" nao vale aqui")
    if curinga:
        raise Falha(f"--{opcao} mistura \"*\" com outros nomes; nada foi gravado.",
                    "use \"*\" sozinho (libera tudo) ou so a lista de nomes")
    if repetidos:
        raise Falha(f"--{opcao} repete um nome (item {repetidos[0] + 1}); nada foi gravado.", "escreva cada nome uma vez")
    return nomes


def indices_ruins(opcao, v):
    """Indices de uma lista ja gravada que a entrada pela CLI (lista_da_opcao) recusaria. Compara depois do strip."""
    return sorted(set().union(*problemas_da_lista(opcao, normalizar_nomes(v))))


def mostrar(chave, v):
    """Texto seguro de uma chave do runner.json: so nomes validos; o malformado vira diagnostico, nunca o valor bruto.
    `v` e AUSENTE quando a chave nao existe no runner.json."""
    if v is AUSENTE:
        return "(nao definida)"
    if not isinstance(v, list):
        tipo = "null" if v is None else f"do tipo {type(v).__name__}"
        return f"(malformada: {chave} deveria ser uma lista de nomes, mas e {tipo}; valor nao mostrado)"
    ruins = indices_ruins(OPCOES.get(chave, chave), v)
    texto = json.dumps([n for i, n in enumerate(normalizar_nomes(v)) if i not in ruins], ensure_ascii=False)
    if ruins:
        texto += f" (malformada: {chave} deveria ter so nomes validos; itens nos indices {', '.join(str(i) for i in ruins)} nao mostrados)"
    return texto


def abrir_trava(casa):
    """A mesma trava das restricoes (lib/restricoes.sh, restricoes_com_trava): espera ate ESPERA_TRAVA_SEG segundos."""
    caminho = os.path.join(str(casa), ".restricoes.lock")
    try:
        fd = os.open(caminho, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    except OSError as e:
        raise Falha(f"nao consegui abrir a trava {caminho}: {e.strerror}.", "rode como root (sudo dgclaw ...) e confira a pasta do agente")
    limite = time.monotonic() + ESPERA_TRAVA_SEG
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.monotonic() >= limite:
                os.close(fd)
                raise Falha(f"outra alteracao das restricoes do agente esta segurando {caminho} ha mais de {ESPERA_TRAVA_SEG} segundos.",
                            f"espere ela terminar e rode de novo. Se nada estiver rodando, confira com: fuser {caminho}")
            time.sleep(0.05)


def validar_nao_pedidas(cfg, novas):
    """As listas presentes no descritor e nao pedidas valem as mesmas regras da CLI. Chave ausente passa; null e malformado."""
    for k in CHAVES:
        if k in novas or k not in cfg:
            continue
        v = cfg[k]
        ruins = indices_ruins(OPCOES[k], v) if isinstance(v, list) else []
        if not isinstance(v, list) or ruins:
            onde = " (itens nos indices " + ", ".join(str(i) for i in ruins) + ")" if ruins else ""
            raise Falha(f"a lista {k} do runner.json esta malformada{onde} e nao seria regravada nesta chamada; nao gravei.",
                        f"grave tambem essa lista na mesma chamada (ex.: --{OPCOES[k]} \"Gmail\") para corrigi-la")


def _recusar_chave_repetida(pares):
    """Chave repetida no mesmo objeto: o leitor padrao guardaria so a ultima, e gravar apagaria a outra em silencio."""
    d = {}
    for k, v in pares:
        if k in d:
            raise Falha("o runner.json tem uma chave repetida dentro de um objeto (a chave e o valor nao sao mostrados); nao gravei.",
                        "abra o arquivo num editor, deixe cada chave uma vez so (conferindo qual valor vale) e rode de novo")
        d[k] = v
    return d


def preparar_gravacao(original, arq_runner, novas, onde=""):
    """Aplica `novas` sobre o runner.json lido (bytes) e confere o resultado, sem gravar nada. Devolve (bytes finais ja codificados, antes).
    E o que a gravacao real e o --ensaio executam, para recusarem pelos mesmos motivos."""
    como_conferir = f"confira so o formato (sem mostrar valores) com: jq -r '.config | type' {arq_runner} (deve dar object)"
    try:
        runner = json.loads(original.decode("utf-8"), object_pairs_hook=_recusar_chave_repetida)
    except (ValueError, UnicodeDecodeError) as e:
        raise Falha(f"nao consegui ler {arq_runner}{onde}: {e}.", f"confira so o formato (sem mostrar valores) com: jq -s length {arq_runner} (deve dar 1) e jq -r '.config | type' {arq_runner} (deve dar object)")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", como_conferir)
    cfg = runner["config"]
    if any(k in novas for k in CHAVES):   # lista malformada nao impede mudar uma chave que nao e lista
        validar_nao_pedidas(cfg, novas)
    antes = {k: cfg.get(k, AUSENTE) for k in novas}
    for k, v in novas.items():
        if v is AUSENTE:
            cfg.pop(k, None)
        else:
            cfg[k] = v  # chave nova entra no fim do config; a existente troca no lugar, sem mexer na ordem
    try:
        try:
            dados = (json.dumps(runner, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        except UnicodeEncodeError:
            # Surrogate solto (ex.: "\ud800" escrito no arquivo) nao vira UTF-8: mantem o escape como estava.
            dados = (json.dumps(runner, indent=2, ensure_ascii=True, allow_nan=False) + "\n").encode("ascii")
    except ValueError:
        raise Falha("o runner.json tem um numero que nao cabe em JSON valido depois de lido (ex.: 1e309); nao gravei.",
                    f"corrija o campo com esse numero em {arq_runner} (veja com: jq -c 'paths(type == \"number\")' {arq_runner}) e rode de novo")
    # Fora das tres chaves nada pode mudar de valor: o leitor padrao arredonda numeros (1e-400, inteiros em float grandes).
    def sem_chaves(txt):
        d = json.loads(txt, parse_float=decimal.Decimal, parse_int=int)
        for k in novas:
            d["config"].pop(k, None)
        return d
    if sem_chaves(original.decode("utf-8")) != sem_chaves(dados.decode("utf-8")):
        raise Falha("gravar mudaria um numero de outro campo do runner.json (precisao que o leitor nao preserva); nao gravei.",
                    f"corrija o campo com esse numero em {arq_runner} (veja com: jq -c 'paths(type == \"number\")' {arq_runner}) e rode de novo")
    return dados, antes


def recusar_se_tem_acl(arq_runner):
    """Gravar troca o arquivo por um novo (os.replace), e o novo nasce sem a ACL do antigo: o acesso que ela dava se perderia.
    Lista os atributos pelo descritor aberto (sem seguir link). Sistema de arquivos sem atributos estendidos (ENOTSUP) segue."""
    try:
        fd = os.open(str(arq_runner), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except OSError as e:
        raise Falha(f"nao consegui abrir {arq_runner} para conferir se ele tem ACL: {e.strerror}; nao gravei.",
                    "confira a permissao e rode como root (sudo dgclaw ...)")
    try:
        try:
            nomes = os.listxattr(fd)
        except OSError as e:
            if e.errno in (errno.ENOTSUP, errno.EOPNOTSUPP):
                return
            raise Falha(f"nao consegui conferir se {arq_runner} tem ACL: {e.strerror}; nao gravei.",
                        "confira a permissao e rode como root (sudo dgclaw ...)")
    finally:
        os.close(fd)
    if "system.posix_acl_access" in nomes:
        raise Falha(f"{arq_runner} tem uma ACL (permissao extra de acesso), e gravar cria um arquivo novo que nao a herda; nao gravei.",
                    f"veja a ACL com: getfacl {arq_runner}. Se o dono nao a quer mais, remova com: setfacl -b {arq_runner} e rode de novo; "
                    "se ela e proposital, nao rode este comando e peca ajuda antes de mudar o arquivo")


def _tem_acl(fd):
    try:
        return "system.posix_acl_access" in os.listxattr(fd)
    except OSError as e:
        if e.errno in (errno.ENOTSUP, errno.EOPNOTSUPP):
            return False
        raise


def ajustar_dono_e_modo(fd, st, arq_runner):
    """O arquivo novo pode nascer com a ACL padrao da pasta (que muda os bits do modo). Tira a ACL, poe dono e grupo e so
    depois o modo, e confere o resultado pelo descritor antes de publicar."""
    try:
        if _tem_acl(fd):
            os.removexattr(fd, "system.posix_acl_access")
        os.fchown(fd, st.st_uid, st.st_gid)
        os.fchmod(fd, st.st_mode & 0o7777)
        novo = os.fstat(fd)
        certo = (novo.st_uid, novo.st_gid, novo.st_mode & 0o7777) == (st.st_uid, st.st_gid, st.st_mode & 0o7777)
        sem_acl = not _tem_acl(fd)
    except OSError as e:
        raise Falha(f"nao consegui ajustar dono, grupo, modo e ACL do arquivo novo de {arq_runner}: {e.strerror}; nao gravei.",
                    "rode como root (sudo dgclaw ...) e confira a pasta runner do agente (getfacl); o arquivo original nao foi alterado")
    if not certo or not sem_acl:
        raise Falha(f"o arquivo novo de {arq_runner} nao ficou com o mesmo dono, grupo e modo do original, ou ficou com ACL; nao gravei.",
                    "confira com: ls -l e getfacl na pasta runner do agente; o arquivo original nao foi alterado")


def sincronizar(caminho, tipo):
    """Leva ao disco o arquivo (tipo O_NOFOLLOW) ou a troca feita na pasta (tipo O_DIRECTORY), para resistir a uma queda de energia."""
    try:
        fd = os.open(str(caminho), os.O_RDONLY | os.O_CLOEXEC | tipo)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError as e:
        raise Falha(f"o runner.json tem o valor pedido, mas nao consegui confirmar a gravacao no disco: {e.strerror}.",
                    "rode o mesmo comando de novo; se o aviso repetir, confira o disco (df -h, dmesg)")


def gravar(casa, arq_runner, novas, ensaio, pular_se_igual=False):
    """Troca so as chaves de `novas`, sobre o que esta no disco dentro da trava. Devolve o valor de antes.
    Com `ensaio` faz a mesma preparacao e conferencia, sem trava e sem gravar.
    Com `pular_se_igual` (so para booleanos e AUSENTE, que remove a chave) nao toca no arquivo quando o valor gravado ja e o pedido."""
    recusar_link_na_casa(casa)
    if ensaio:
        original, _ = ler_arquivo_comum(arq_runner, "o descritor do agente")
        recusar_se_tem_acl(arq_runner)
        _, antes = preparar_gravacao(original, arq_runner, novas)
        if pular_se_igual and all(antes[k] is v for k, v in novas.items()):
            return antes
        print(f"[ensaio] gravaria {', '.join(novas)} em {arq_runner}.")
        return antes
    trava = abrir_trava(casa)
    tmp = None
    try:
        original, st = ler_arquivo_comum(arq_runner, "o descritor do agente")
        recusar_se_tem_acl(arq_runner)
        dados, antes = preparar_gravacao(original, arq_runner, novas, " dentro da trava")
        if pular_se_igual and all(antes[k] is v for k, v in novas.items()):
            sincronizar(arq_runner, os.O_NOFOLLOW)
            sincronizar(arq_runner.parent, os.O_DIRECTORY)
            return antes
        fd_tmp, tmp = tempfile.mkstemp(prefix=f".{arq_runner.name}.", dir=str(arq_runner.parent))
        with os.fdopen(fd_tmp, "wb") as ft:
            ft.write(dados)
            ft.flush()
            ajustar_dono_e_modo(ft.fileno(), st, arq_runner)
            os.fsync(ft.fileno())
        os.replace(tmp, arq_runner)
        tmp = None
        sincronizar(arq_runner.parent, os.O_DIRECTORY)
    except OSError as e:
        raise Falha(f"nao consegui gravar {arq_runner}: {e}.", "rode como root (sudo dgclaw ...) e confira o espaco em disco; o arquivo original nao foi alterado")
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        os.close(trava)
    return antes


def cards_codex(a, casa, arq_runner, cfg):
    """A opcao por agente dos cards do Codex (runner/src/provedores/codex.ts, cardDispensaSandbox)."""
    comando = f"dgclaw agente cards-codex {a.slug}"
    atual = cfg.get(CHAVE_CARDS, AUSENTE)
    if a.cards_codex == "mostrar":
        ligada = atual is True
        if atual is not AUSENTE and not isinstance(atual, bool):
            print(f"Atencao: o valor de config.{CHAVE_CARDS} no runner.json nao e true nem false, e conta como desligada. "
                  f"Para corrigir: {comando} --liberar nao")
        print(f"Liberacao dos cards do ChatGPT (Codex) gravada no runner.json do agente {a.slug}: {'ligada' if ligada else 'desligada'}")
        print("Este e o valor gravado, que o agente le quando reinicia. O comando nao confere o que esta em execucao: "
              f"se voce mudou a opcao e ainda nao reiniciou, rode dgclaw agente reiniciar {a.slug}")
        print(f"Para {'desligar' if ligada else 'ligar'}: {comando} --liberar {'nao' if ligada else 'sim'}")
        return 0
    valor = a.cards_codex == "sim"
    # `false` diz ao runner que a opcao ja foi ligada um dia, e muda a retomada dos cards. Por isso so entra no lugar de um
    # `true`; quem nunca ligou (chave ausente ou com valor invalido) fica sem a chave. O comando roda sob a trava do agente.
    # `revogar` grava `false` direto: tira o acesso que um card guardou, mesmo sem a chave dizer que a opcao foi ligada.
    pedido = valor if valor or isinstance(atual, bool) or a.cards_codex == "revogar" else AUSENTE
    antes = gravar(casa, arq_runner, {CHAVE_CARDS: pedido}, a.ensaio, pular_se_igual=True)
    if a.ensaio:
        nomes = {True: "ligada", False: "desligada"}
        print(f"[ensaio] a liberacao gravada hoje esta {nomes[antes[CHAVE_CARDS] is True]}; o comando a deixaria {nomes[valor]}. Nada mudou.")
        return 0
    if antes[CHAVE_CARDS] is pedido:
        print(f"O agente {a.slug} ja esta com esse valor; nao mexi no runner.json.")
    else:
        print(f"Gravei em {arq_runner}.")
    if valor:
        print("Ligada: os cards deste agente no ChatGPT (Codex), novos e antigos, passam a rodar comandos, mudar arquivos "
              "do agente e acessar a internet sem pedir aprovacao, e isso alcanca as chaves e os logins salvos nele.")
    elif pedido is AUSENTE:
        print("Desligada: a opcao nao esta ligada neste agente. Os cards novos seguem a configuracao do Codex dele, e os ja abertos "
              "continuam com a permissao que cada um guardou. Para tirar o acesso de um que ja tenha sido liberado, use "
              f"{comando} --liberar revogar.")
    else:
        print("Desligada: os cards deste agente deixam de abrir com a dispensa da protecao do Codex e dos pedidos de aprovacao, "
              "e volta a valer a configuracao do Codex daquele agente tambem nos cards ja abertos. No padrao dela, os comandos dos cards falham dentro da "
              "caixa. Desligar nao desfaz o que um card liberado ja tenha mudado: se desconfiar de algo, pare o agente e "
              "siga docs/SEGURANCA.md (Quem isola os comandos do agente).")
    print(f"So vale depois de: dgclaw agente reiniciar {a.slug} (este comando nao reinicia nada).")
    return 0


def host(a):
    novas = {}
    for k in CHAVES:
        texto = getattr(a, OPCOES[k])
        if texto is not None:
            novas[k] = lista_da_opcao(OPCOES[k], texto)
    casa = Path(a.casa)
    recusar_link_na_casa(casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira so o formato (sem mostrar valores) com: jq -r '.config | type' {arq_runner} (deve dar object)")
    cfg = runner["config"]
    if a.cards_codex:
        return cards_codex(a, casa, arq_runner, cfg)
    if not novas:
        print(f"Sessao leve do agente {a.slug}, como esta no runner.json:")
        for k in CHAVES:
            print(f"  {k}: {mostrar(k, cfg.get(k, AUSENTE))}")
        print("")
        print(f"Para gravar: dgclaw agente sessao-leve {a.slug} [--conectores A,B] [--plugins A,B] [--ferramentas A,B]")
        print("Grava so as listas que voce der (use \"\" para lista vazia). Vale na proxima sessao do agente.")
        return 0
    antes = gravar(casa, arq_runner, novas, a.ensaio)
    for k, v in novas.items():
        print(f"{k}: antes {mostrar(k, antes[k])}"
              f" -> depois {json.dumps(v, ensure_ascii=False)}")
    if not a.ensaio:
        print(f"Gravei em {arq_runner}.")
    print("Nada foi reiniciado. Vale na proxima sessao do agente:")
    print(f"  se ele estiver ligado, quando estiver ocioso rode: dgclaw agente reiniciar {a.slug}")
    print(f"  se ele estiver desligado e ja foi atualizado, rode: dgclaw agente iniciar {a.slug}")
    print("  se ele estava desligado quando voce rodou dgclaw atualizar, o container dele e o antigo e o runner dele ignora estas listas:")
    print(f"    rode dgclaw agente iniciar {a.slug} e depois dgclaw agente recriar {a.slug} (sem --forcar, que pula a conferencia do que existe so dentro do container)")
    print("    se ele ja foi recriado, o recriar avisa que nao ha nada a fazer")
    return 0


def main(argv):
    ap = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    ap.add_argument("--casa")
    ap.add_argument("--slug")
    ap.add_argument("--conectores", action="append")
    ap.add_argument("--plugins", action="append")
    ap.add_argument("--ferramentas", action="append")
    ap.add_argument("--cards-codex", choices=("mostrar", "sim", "nao", "revogar"))
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    for opcao in OPCOES.values():
        if len(getattr(a, opcao) or []) > 1:
            raise Falha(f"--{opcao} apareceu mais de uma vez; nada foi gravado.",
                        f"de uma vez so, com os nomes separados por virgula: --{opcao} A,B")
        if getattr(a, opcao) is not None:
            setattr(a, opcao, getattr(a, opcao)[0])
    if a.cards_codex and any(getattr(a, o) is not None for o in OPCOES.values()):
        raise Falha("--cards-codex nao se combina com --conectores, --plugins nem --ferramentas; nada foi gravado.",
                    "rode um comando de cada vez")
    if not a.casa or not a.slug:
        raise Falha("faltou --casa ou --slug.", "use: dgclaw agente sessao-leve <slug>")
    return host(a)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Falha as e:
        print(f"ERRO: {e.motivo}\nO que fazer: {e.como_resolver}", file=sys.stderr)
        sys.exit(1)
