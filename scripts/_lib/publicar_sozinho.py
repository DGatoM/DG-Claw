#!/usr/bin/env python3
"""publicar_sozinho.py: libera ou tira a liberacao de um agente publicar sem o dono (dgclaw agente publicar-sozinho).

Roda no host, como o Admin. Mostra a chave publicarSozinho do runner.json do agente e, com `ligar` ou `desligar`, grava
so ela (true ou false), no mesmo caminho de gravacao do sessao_leve.py: sob a trava das restricoes, sem seguir link,
preservando todas as outras chaves, o dono, o grupo e o modo do arquivo. O agente so le esse arquivo.

    python3 -I publicar_sozinho.py --casa <pasta do agente> --slug <slug> [--acao ligar|desligar] [--ensaio]

So biblioteca padrao. Saida 0 = deu certo, 1 = falha explicada na tela.
"""
import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sessao_leve import AUSENTE, Falha, gravar, ler_json, recusar_link_na_casa  # noqa: E402

CHAVE = "publicarSozinho"


def mostrar(v):
    if v is AUSENTE:
        return "desligado (a chave nao existe: vale o padrao)"
    if v is True:
        return "ligado"
    if v is False:
        return "desligado"
    return "desligado (valor invalido no runner.json; o runner so aceita true)"


def main(argv):
    ap = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    ap.add_argument("--casa")
    ap.add_argument("--slug")
    ap.add_argument("--acao", choices=["ligar", "desligar"])
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    if not a.casa or not a.slug:
        raise Falha("faltou --casa ou --slug.", "use: dgclaw agente publicar-sozinho <slug> [ligar|desligar]")
    casa = Path(a.casa)
    recusar_link_na_casa(casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".",
                    f"confira so o formato (sem mostrar valores) com: jq -r '.config | type' {arq_runner} (deve dar object)")
    atual = runner["config"].get(CHAVE, AUSENTE)
    if a.acao is None:
        print(f"Publicar sozinho do agente {a.slug}: {mostrar(atual)}.")
        print("")
        print("Ligado, o agente (inclusive cards e subagentes) pode dar push no branch principal, juntar pull request,")
        print("criar release e publicar pacote sem o dono presente na conversa. Desligado (o padrao), ele prepara tudo e a")
        print("publicacao espera o dono.")
        print(f"Para mudar: dgclaw agente publicar-sozinho {a.slug} ligar|desligar")
        return 0
    novo = a.acao == "ligar"
    antes = gravar(casa, arq_runner, {CHAVE: novo}, a.ensaio)[CHAVE]
    print(f"{CHAVE}: antes {mostrar(antes)} -> depois {mostrar(novo)}")
    if not a.ensaio:
        print(f"Gravei em {arq_runner}.")
    print("Nada foi reiniciado. So vale depois de reiniciar o agente: ate la, a conversa e os cards seguem com a permissao anterior.")
    print(f"  se ele estiver ligado, quando estiver ocioso rode: dgclaw agente reiniciar {a.slug}")
    print(f"  se ele estiver desligado e ja foi atualizado, rode: dgclaw agente iniciar {a.slug}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Falha as e:
        print(f"ERRO: {e.motivo}\nO que fazer: {e.como_resolver}", file=sys.stderr)
        sys.exit(1)
