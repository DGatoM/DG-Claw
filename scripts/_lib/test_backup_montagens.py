import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("config_backup", Path(__file__).parents[1] / "empresa-config-backup.py")
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class Montagens(unittest.TestCase):
    def test_fonte_e_subvolume_da_pasta_do_web(self):
        with tempfile.TemporaryDirectory() as raiz_temp:
            raiz = Path(raiz_temp)
            (raiz / "etc").mkdir()
            (raiz / "etc/fstab").write_text("servidor:/dados /srv/web nfs defaults 0 0\n")
            alvo = raiz / "srv/web"
            configurada = {"target": "/srv/web", "source": "servidor:/dados", "fstype": "nfs", "options": "defaults"}
            ativa = {"target": str(alvo), "source": "servidor:/dados", "fstype": "nfs", "fsroot": "/", "fs-options": ""}

            def consultar(args, **_):
                volume = configurada if "--fstab" in args else ativa
                return json.dumps({"filesystems": [volume]}).encode()

            with patch.object(backup.subprocess, "check_output", side_effect=consultar):
                backup.montagens(raiz, alvo / "empresa")
                ativa["source"] = "servidor:/outros"
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, alvo)
                ativa["source"] = configurada["source"]
                configurada["options"] = "subvol=empresa"
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, alvo)
                ativa["fsroot"] = "/empresa"
                backup.montagens(raiz, alvo)
