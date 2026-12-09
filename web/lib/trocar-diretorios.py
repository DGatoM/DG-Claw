"""Publica a árvore nova e retira a antiga no mesmo renameat2 do Linux."""
import ctypes
import os
import sys

if __name__ == "__main__":
    rename = ctypes.CDLL(None, use_errno=True).renameat2
    if rename(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
        raise OSError(ctypes.get_errno(), "Falha ao trocar os diretórios da biblioteca")
