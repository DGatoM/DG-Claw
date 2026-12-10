import io
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path


class ArquivoExtra(unittest.TestCase):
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
