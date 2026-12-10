import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


class Reserva(unittest.TestCase):
    def test_cria_tabelas_na_raiz_de_instalacao_vazia(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta) / 'etc'
            script = Path(__file__).parents[1] / 'podman-subids.py'
            subprocess.run([sys.executable, '-I', script, etc], check=True)
            for tabela in ('subuid', 'subgid'):
                self.assertEqual((etc / tabela).read_text(), 'containers:100000:65536\n')

    def test_respeita_fonte_externa_antes_de_criar_as_tabelas(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta)
            (etc / 'nsswitch.conf').write_text('subid: sss\n')
            script = Path(__file__).parents[1] / 'podman-subids.py'
            resultado = subprocess.run([sys.executable, '-I', script, etc], capture_output=True)
            self.assertNotEqual(resultado.returncode, 0)
            self.assertFalse((etc / 'subuid').exists())
            self.assertFalse((etc / 'subgid').exists())

    def test_recusa_duas_tabelas_com_o_mesmo_inode(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta)
            uid = etc / 'subuid'
            uid.write_text('# cadastro local\n')
            (etc / 'subgid').hardlink_to(uid)
            script = Path(__file__).parents[1] / 'podman-subids.py'
            resultado = subprocess.run([sys.executable, '-I', script, etc], capture_output=True, timeout=3)
            self.assertNotEqual(resultado.returncode, 0)
            self.assertEqual(uid.read_text(), '# cadastro local\n')

    def test_preserva_as_duas_tabelas_e_pula_colisoes(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta)
            script = Path(__file__).parents[1] / 'podman-subids.py'
            uid, gid = etc / 'subuid', etc / 'subgid'
            uid.write_bytes(b'# local\noutra:100000:65536')
            gid.write_bytes(b'outra:165536:10\n')
            for _ in range(2):
                subprocess.run([sys.executable, '-I', script, etc], check=True)
            self.assertEqual(uid.read_bytes(), b'# local\noutra:100000:65536\ncontainers:231072:65536\n')
            self.assertEqual(gid.read_bytes(), b'outra:165536:10\ncontainers:231072:65536\n')


    def test_recusa_sobreposicao_sem_alterar_o_outro_arquivo(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta)
            uid = etc / 'subuid'
            gid = etc / 'subgid'
            uid.write_text('containers:100000:65536\noutra:110000:10\n')
            gid.write_text('# reservado\n')
            script = Path(__file__).parents[1] / 'podman-subids.py'
            self.assertNotEqual(subprocess.run([sys.executable, '-I', script, etc], capture_output=True).returncode, 0)
            self.assertEqual(gid.read_text(), '# reservado\n')

    def test_completa_apenas_a_tabela_ausente(self):
        with TemporaryDirectory() as pasta:
            etc = Path(pasta)
            (etc / 'subuid').write_bytes(b'containers:165536:65536\n')
            script = Path(__file__).parents[1] / 'podman-subids.py'
            subprocess.run([sys.executable, '-I', script, etc], check=True)
            self.assertEqual((etc / 'subuid').read_bytes(), (etc / 'subgid').read_bytes())


if __name__ == '__main__':
    unittest.main()
