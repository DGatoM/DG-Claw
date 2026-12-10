import importlib.util
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("config_backup", Path(__file__).parents[1] / "empresa-config-backup.py")
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class Montagens(unittest.TestCase):
    def test_fonte_raiz_e_visibilidade_da_pasta_do_web(self):
        with tempfile.TemporaryDirectory() as raiz_temp:
            raiz = Path(raiz_temp)
            (raiz / "etc").mkdir()
            (raiz / "etc/fstab").write_text("servidor:/dados /srv/web nfs defaults 0 0\n")
            alvo = raiz / "srv/web"
            configurada = {"target": "/srv/web", "source": "servidor:/dados", "fstype": "nfs", "options": "defaults"}
            ativa = {"id": 1, "target": str(alvo), "source": "servidor:/dados", "fstype": "nfs", "fsroot": "/", "fs-options": ""}

            def consultar(args, **_):
                volume = configurada if "--fstab" in args else ativa
                return subprocess.CompletedProcess(args, 0, json.dumps({"filesystems": [volume]}).encode(), b"")

            with patch.object(backup.subprocess, "run", side_effect=consultar), patch.object(backup, "id_montagem", return_value="1"):
                backup.montagens(raiz, alvo / "empresa")
                ativa["source"] = "servidor:/outros"
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, alvo)
                ativa["source"] = configurada["source"]
                ativa["fsroot"] = "/subdiretorio"
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, alvo)
                ativa["fsroot"] = "/"
                with patch.object(backup, "id_montagem", return_value="2"), self.assertRaises(ValueError):
                    backup.montagens(raiz, alvo)

    def test_bind_depende_da_montagem_de_origem_e_volume_filho(self):
        with tempfile.TemporaryDirectory() as tmp:
            raiz = Path(tmp)
            (raiz / "etc").mkdir()
            (raiz / "etc/fstab").write_text("tmpfs /origem tmpfs defaults 0 0\n")
            origem = raiz / "origem"
            origem.mkdir()
            (origem / "cofre").mkdir()
            destino = raiz / "agentes/prova/cofre"
            destino.parent.mkdir(parents=True)
            destino.mkdir()
            cfg = [{"target": "/origem", "source": "tmpfs", "fstype": "tmpfs", "options": "defaults"},
                   {"target": "/agentes/prova/cofre", "source": "/origem/cofre", "fstype": "none", "options": "bind"}]
            ativas = [{"id": 1, "target": str(destino), "fstype": "tmpfs", "source": "tmpfs"}]

            def consultar(args, **_):
                volumes = cfg if "--fstab" in args else ativas
                return subprocess.CompletedProcess(args, 0, json.dumps({"filesystems": volumes}).encode(), b"")

            with (patch.object(backup.subprocess, "run", side_effect=consultar),
                  patch.object(backup, "id_montagem", return_value="1"),
                  patch.object(os.path, "samefile", return_value=True)):
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, raiz / "agentes")
                ativas.append({"id": 1, "target": str(origem), "fstype": "tmpfs", "source": "tmpfs", "fsroot": "/", "fs-options": ""})
                backup.montagens(raiz, raiz / "agentes")

    def test_bind_recursivo_exige_mesmos_filhos_visiveis(self):
        with tempfile.TemporaryDirectory() as tmp:
            raiz = Path(tmp)
            (raiz / "etc").mkdir()
            (raiz / "etc/fstab").write_text("/origem /dados none rbind 0 0\n")
            (raiz / "origem").mkdir()
            (raiz / "alias").symlink_to(raiz / "origem")
            cfg = [{"target": "/dados", "source": "/alias", "fstype": "none", "options": "rbind"}]
            volumes = [{"target": str(raiz / nome), "id": 1} for nome in ("dados", "origem/filho")]

            def consultar(args, **_):
                resultado = cfg if "--fstab" in args else volumes
                return subprocess.CompletedProcess(args, 0, json.dumps({"filesystems": resultado}).encode(), b"")

            with (patch.object(backup.subprocess, "run", side_effect=consultar),
                  patch.object(backup, "id_montagem", return_value="1"),
                  patch.object(os.path, "samefile", return_value=True)):
                with self.assertRaises(ValueError):
                    backup.montagens(raiz, raiz / "dados")
                volumes.append({"target": str(raiz / "dados/filho"), "id": 1})
                backup.montagens(raiz, raiz / "dados")

    def test_dispositivo_inteiro_e_subvolume_btrfs(self):
        cfg = {"target": "/dados", "source": "/dev/disco", "fstype": "ext4", "options": "defaults"}
        ativa = {"source": "/dev/disco", "fstype": "ext4", "maj:min": "8:1", "fsroot": "/", "fs-options": ""}
        st = SimpleNamespace(st_mode=stat.S_IFBLK, st_rdev=os.makedev(8, 1))
        with patch.object(Path, "stat", return_value=st):
            backup.conferir_volume(Path("/"), cfg, ativa)
            ativa["fsroot"] = "/outra"
            with self.assertRaises(ValueError):
                backup.conferir_volume(Path("/"), cfg, ativa)
            ativa.update(fstype="btrfs", fsroot="/empresa", **{"maj:min": "0:12", "fs-options": "subvolid=256"})
            cfg.update(fstype="btrfs", options="subvol=empresa,subvolid=256")
            with patch.object(os.path, "samefile", return_value=True):
                backup.conferir_volume(Path("/"), cfg, ativa)
                ativa["fsroot"] = "/outra"
                with self.assertRaises(ValueError):
                    backup.conferir_volume(Path("/"), cfg, ativa)

    def test_prefixo_cifs_e_versao_menor_nfs(self):
        cfg = {"target": "/dados", "source": "//arquivos/dados", "fstype": "cifs", "options": "prefixpath=empresa"}
        ativa = {"source": "//arquivos/dados", "fstype": "cifs", "fsroot": "/", "fs-options": ""}
        with self.assertRaises(ValueError):
            backup.conferir_volume(Path("/"), cfg, ativa)
        ativa["fsroot"] = "/empresa"
        backup.conferir_volume(Path("/"), cfg, ativa)
        cfg.update(source="servidor:/dados", fstype="nfs4", options="minorversion=1")
        ativa.update(source="servidor:/dados", fstype="nfs4", fsroot="/", **{"fs-options": "vers=4.2"})
        with self.assertRaises(ValueError):
            backup.conferir_volume(Path("/"), cfg, ativa)
        ativa["fs-options"] = "vers=4.1"
        backup.conferir_volume(Path("/"), cfg, ativa)
