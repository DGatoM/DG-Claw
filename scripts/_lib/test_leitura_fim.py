#!/usr/bin/env python3
"""Testes da leitura do transcript pelo fim: fim_arquivo.ultimas_linhas, turn_snapshot, a marca de canal
do poke e o channels-tokens-logger, que antes carregavam o arquivo inteiro na memoria a cada rodada.

"Ler so o fim" e conferido pelos bytes pedidos ao kernel (rchar em /proc/self/io), sem depender de relogio.

Rodar:  python3 scripts/_lib/test_leitura_fim.py
"""
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

AQUI = Path(__file__).resolve().parent
SCRIPTS = AQUI.parent
sys.path.insert(0, str(AQUI))

from auto_compact.poke import usa_canal_dgchat  # noqa: E402
from auto_compact.tarefas import turn_snapshot  # noqa: E402

spec = importlib.util.spec_from_file_location("logger_tokens", SCRIPTS / "channels-tokens-logger.py")
lg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lg)

MB = 1024 * 1024


def bytes_lidos():
    for linha in Path("/proc/self/io").read_text().splitlines():
        if linha.startswith("rchar:"):
            return int(linha.split()[1])
    raise RuntimeError("sem rchar")


def fala(n, req=None, texto="ok"):
    return json.dumps({"type": "assistant", "uuid": f"u{n}", "requestId": req or f"r{n}",
                       "timestamp": "2026-12-29T10:00:00Z",
                       "message": {"model": "claude-opus-4-8", "usage": {"input_tokens": 5, "output_tokens": 7},
                                   "content": [{"type": "text", "text": texto}]}}, ensure_ascii=False) + "\n"


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.arq = Path(d.name) / "sessao.jsonl"

    def grava(self, texto):
        self.arq.write_bytes(texto.encode())

    def acrescenta(self, texto):
        with self.arq.open("ab") as f:
            f.write(texto.encode())

    def enche(self, tamanho):
        """Transcript grande; devolve quantas linhas tem."""
        n = total = 0
        with self.arq.open("w") as f:
            while total < tamanho:
                linha = fala(n, texto="x" * 4000)
                f.write(linha)
                total += len(linha)
                n += 1
        return n


class UltimasLinhas(Base):
    def test_igual_a_leitura_inteira(self):
        from auto_compact.fim_arquivo import ultimas_linhas
        bloco = 64 * 1024
        casos = {
            "vazio": "",
            "so quebra": "\n",
            "menos que n": "a\nb\n",
            "sem quebra no fim": "a\nb\nc",
            "linhas em branco": "a\n\n\nb\n\n",
            "crlf": "a\r\nb\r\nc\r\n",
            "linha maior que o bloco": "a\n" + "y" * 300_000 + "\nb\n",
            "so uma linha grande": "z" * 300_000,
            "quebra na fronteira": ("q" * (bloco - 1) + "\n") * 5,
        }
        # o "é" e o emoji caem partidos na fronteira do bloco em alguma destas posicoes
        for desloca in range(6):
            casos[f"acento e emoji {desloca}"] = "ini\n" + "é🙂" * 30_000 + "a" * desloca + "\nfim é 🙂\n"
        for nome, texto in casos.items():
            self.grava(texto)
            for n in (1, 2, 3, 600):
                with self.subTest(nome, n=n):
                    self.assertEqual(ultimas_linhas(self.arq, n), self.arq.read_text().splitlines()[-n:])

    def test_u2028_cru_nao_quebra_a_linha(self):
        from auto_compact.fim_arquivo import ultimas_linhas
        self.grava(fala(1) + fala(2, texto="antes\u2028depois"))
        ultima = ultimas_linhas(self.arq, 1)[0]
        self.assertEqual(json.loads(ultima)["uuid"], "u2")
        self.assertEqual(turn_snapshot(self.arq)["last_assistant_text"], "antes\u2028depois")


class SoOFim(Base):
    def test_linha_grande_anterior_fica_de_fora(self):
        """Com ou sem \\n no fim, a linha enorme logo antes das n pedidas nao e carregada."""
        from auto_compact.fim_arquivo import ultimas_linhas
        for fim in ("\n", ""):
            self.grava("g" * (8 * MB) + "\n" + "\n".join(f"l{i}" for i in range(600)) + fim)
            antes = bytes_lidos()
            linhas = ultimas_linhas(self.arq, 600)
            self.assertLess(bytes_lidos() - antes, 1 * MB)
            self.assertEqual((len(linhas), linhas[0], linhas[-1]), (600, "l0", "l599"))

    def test_turn_snapshot_e_marca_de_canal(self):
        self.enche(20 * MB)
        self.acrescenta(fala("fim", texto="ultima fala <dgchat "))
        antes = bytes_lidos()
        snap = turn_snapshot(self.arq)
        self.assertLess(bytes_lidos() - antes, 4 * MB)
        self.assertEqual(snap["last_assistant_text"], "ultima fala <dgchat")
        antes = bytes_lidos()
        self.assertTrue(usa_canal_dgchat(None, self.arq))
        self.assertLess(bytes_lidos() - antes, 4 * MB)

    def test_segunda_rodada_do_logger_nao_rele_o_comeco(self):
        n = self.enche(20 * MB)
        state = {}
        self.assertEqual(lg.process_session(self.arq, state, io.StringIO(), "t", lg.DEFAULT_PRICING), n)
        for novo in ([], [fala("novo")]):
            self.acrescenta("".join(novo))
            antes = bytes_lidos()
            self.assertEqual(lg.process_session(self.arq, state, io.StringIO(), "t", lg.DEFAULT_PRICING), len(novo))
            self.assertLess(bytes_lidos() - antes, 1 * MB)


class Logger(Base):
    def rodar(self, state):
        saida = io.StringIO()
        n = lg.process_session(self.arq, state, saida, "t", lg.DEFAULT_PRICING)
        tags = [json.loads(l)["tag"] for l in saida.getvalue().splitlines()]
        self.assertEqual(n, len(tags))
        return tags

    def inicio_de(self, uuid):
        dados = self.arq.read_bytes()
        return dados.rfind(b"\n", 0, dados.index(f'"uuid": "{uuid}"'.encode())) + 1

    def test_duas_rodadas(self):
        self.grava(fala(1, texto="é🙂\u2028") + fala(2))
        state = {}
        self.assertEqual(self.rodar(state), ["r1", "r2"])
        self.assertEqual(state["sessao"], {"uuid": "u2", "last_req": "r2", "pos": self.inicio_de("u2")})
        self.acrescenta("\n" + fala(3) + fala(4))
        self.assertEqual(self.rodar(state), ["r3", "r4"])
        self.assertEqual(state["sessao"]["pos"], self.inicio_de("u4"))
        self.assertEqual(self.rodar(state), [])

    def test_state_antigo_ganha_pos_mesmo_sem_linha_nova(self):
        self.grava(fala(1) + fala(2))
        for antigo in ("u2", {"uuid": "u2", "last_req": "r2"}):
            with self.subTest(antigo=antigo):
                state = {"sessao": antigo}
                self.assertEqual(self.rodar(state), [])
                self.assertEqual(state["sessao"]["uuid"], "u2")
                self.assertEqual(state["sessao"]["pos"], self.inicio_de("u2"))

    def test_state_antigo_com_linha_nova(self):
        self.grava(fala(1) + fala(2) + fala(3))
        for antigo in ("u2", {"uuid": "u2", "last_req": "r2"}):
            with self.subTest(antigo=antigo):
                self.assertEqual(self.rodar({"sessao": antigo}), ["r3"])

    def test_arquivo_reescrito_ou_truncado(self):
        self.grava(fala(1) + fala(2) + fala(3))
        for pos in (0, 5, 10_000_000, -1, "12", None, True):
            with self.subTest(pos=pos):
                state = {"sessao": {"uuid": "u2", "last_req": "r2", "pos": pos}}
                self.assertEqual(self.rodar(state), ["r3"])
                self.assertEqual(state["sessao"]["pos"], self.inicio_de("u3"))
        # reescrito menor: o pos guardado passa do fim e a varredura do comeco acha o uuid
        state = {}
        self.rodar(state)
        self.grava(fala(3) + fala(4))
        self.assertEqual(self.rodar(state), ["r4"])
        # uuid sumiu: nada e contado e o state fica como estava (regra de sempre)
        antes = dict(state["sessao"])
        self.grava(fala(9))
        self.assertEqual(self.rodar(state), [])
        self.assertEqual(state["sessao"], antes)

    def test_mesmo_request_atravessando_duas_rodadas(self):
        self.grava(fala(1, req="a") + fala(2, req="a"))
        state = {}
        self.assertEqual(self.rodar(state), ["a"])
        self.acrescenta(fala(3, req="a") + fala(4, req="b"))
        self.assertEqual(self.rodar(state), ["b"])

    def test_linha_ainda_sendo_escrita(self):
        inteira = fala(2, texto="é🙂")
        meio = inteira.encode().index("é".encode()) + 1  # corta no meio de um caractere
        self.grava(fala(1))
        with self.arq.open("ab") as f:
            f.write(inteira.encode()[:meio])
        state = {}
        self.assertEqual(self.rodar(state), ["r1"])
        self.assertEqual(state["sessao"]["uuid"], "u1")
        with self.arq.open("ab") as f:
            f.write(inteira.encode()[meio:])
        self.assertEqual(self.rodar(state), ["r2"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
