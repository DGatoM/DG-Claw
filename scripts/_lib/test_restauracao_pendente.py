import io
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path


class ArquivoExtra(unittest.TestCase):
    def test_interrupcao_antes_do_backup_preserva_a_intencao(self):
        with tempfile.TemporaryDirectory() as tmp:
            raiz = Path(tmp)
            area = raiz / 'backups' / 'antes'
            area.mkdir(parents=True)
            cli = [sys.executable, '-I', Path(__file__).parents[1] / 'restauracao-pendente.py']
            args = [raiz, area, area]
            subprocess.run(cli + ['pausar', *args, '1'], input=b'primeiro segundo', check=True)
            outra = area.parent / 'outra'
            outra.mkdir()
            segunda = subprocess.run(cli + ['pausar', raiz, outra, outra, '0'], input=b'',
                                     capture_output=True)
            self.assertNotEqual(segunda.returncode, 0)
            self.assertIn(str(area).encode(), segunda.stderr)
            legado = area.parent / '.restauracao-pendente-17-23'
            legado.write_text('{}')
            recusa = subprocess.run(cli + ['estado', *args], capture_output=True)
            self.assertNotEqual(recusa.returncode, 0)
            legado.unlink()
            for acao, esperado in [('estado', 'preparando'), ('ligados', 'primeiro segundo'), ('web', '1')]:
                self.assertEqual(subprocess.check_output(cli + [acao, *args], text=True).strip(), esperado)
            subprocess.run(cli + ['concluir', *args], check=True)
            self.assertEqual(subprocess.check_output(cli + ['estado', *args]), b'')

    def test_origem_compartilhada_fica_fixada_antes_da_conferencia(self):
        with tempfile.TemporaryDirectory() as tmp:
            raiz = Path(tmp)
            origem, backups = raiz / 'origem', raiz / 'backups'
            origem.mkdir()
            backups.mkdir()
            (origem / 'MANIFESTO.txt').write_text('manifesto')
            pacote = origem / 'dados.tar.gz'
            pacote.write_bytes(b'primeira copia')
            cli = [sys.executable, '-I', Path(__file__).parents[1] / 'restauracao-pendente.py']
            fixa = Path(subprocess.check_output(cli + ['fixar', raiz, backups, origem], text=True).strip())
            pacote.write_bytes(b'segunda copia')
            self.assertEqual((fixa / pacote.name).read_bytes(), b'primeira copia')
            incorreta = subprocess.run(cli + ['encerrar-importacao', raiz, backups, origem], capture_output=True)
            self.assertNotEqual(incorreta.returncode, 0)
            self.assertTrue(fixa.is_dir())
            subprocess.run(cli + ['encerrar-importacao', raiz, backups, fixa], check=True)
            self.assertFalse(fixa.exists())

    def test_interrupcao_e_retomada_com_extra_em_diretorio_novo(self):
        with tempfile.TemporaryDirectory() as tmp:
            raiz = Path(tmp)
            base = raiz / 'srv' / 'extensao'
            area = raiz / 'backups' / 'antes'
            area.mkdir(parents=True)
            backup = raiz / 'entrada'
            backup.mkdir()
            with tarfile.open(backup / 'extras.tar.gz', 'w:gz') as tar:
                membro = tarfile.TarInfo('srv/extensao/arquivado')
                membro.size = 1
                tar.addfile(membro, io.BytesIO(b'x'))
            cli = [sys.executable, '-I', Path(__file__).parents[1] / 'restauracao-pendente.py']
            args = [raiz, area, backup, 'srv/extensao']
            subprocess.run(cli + ['iniciar', *args], input=b'', check=True)
            subprocess.run(cli + ['publicar', *args], check=True)
            self.assertEqual((base / 'arquivado').read_bytes(), b'x')
            (base / 'posterior').write_bytes(b'y')
            for _ in range(2):
                subprocess.run(cli + ['recuperar', *args], check=True, capture_output=True)
            self.assertFalse((base / 'arquivado').exists())
            self.assertEqual((base / 'posterior').read_bytes(), b'y')
            (base / 'arquivado').write_bytes(b'outro')
            subprocess.run(cli + ['recuperar', *args], check=True, capture_output=True)
            self.assertEqual((base / 'arquivado').read_bytes(), b'outro')
            subprocess.run(cli + ['concluir', *args], check=True)
            self.assertEqual([p.read_bytes() for p in area.glob('.dgclaw-recuperacao-*/*')], [b'x'])


if __name__ == '__main__':
    unittest.main()
