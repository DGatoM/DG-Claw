"""Cliente RFB minimo do teste de teclado (teclado.sh): manda teclas ao x11vnc como o noVNC manda.

Uso: teclado_rfb.py <porta> <soft|fisico|caps|shiftcaps|num> <texto>
"""
import socket
import struct
import sys
import time

SHIFT, CAPS, NUM, KP_0 = 0xFFE1, 0xFFE5, 0xFF7F, 0xFFB0
porta, modo, texto = int(sys.argv[1]), sys.argv[2], sys.argv[3]

s = socket.create_connection(('127.0.0.1', porta), 5)
f = s.makefile('rb')
f.read(12)
s.sendall(b'RFB 003.008\n')
f.read(f.read(1)[0])
s.sendall(b'\x01')  # sem senha
if f.read(4) != b'\0\0\0\0':
    sys.exit('o x11vnc recusou a conexao')
s.sendall(b'\x01')  # compartilhado
cabeca = f.read(24)
f.read(min(struct.unpack('>I', cabeca[20:24])[0], 4096))


def tecla(keysym, desce):
    s.sendall(struct.pack('>BBHI', 4, desce, 0, keysym))
    time.sleep(0.04)


def toque(keysym):
    tecla(keysym, 1)
    tecla(keysym, 0)


trava = {'caps': CAPS, 'shiftcaps': CAPS, 'num': NUM}.get(modo)
if trava:
    toque(trava)
if modo == 'shiftcaps':
    tecla(SHIFT, 1)
for c in texto:
    shift = modo == 'fisico' and (c.isupper() or c in '!@')
    if shift:
        tecla(SHIFT, 1)
    toque(KP_0 + int(c) if modo == 'num' else ord(c))
    if shift:
        tecla(SHIFT, 0)
if modo == 'shiftcaps':
    tecla(SHIFT, 0)
if trava:
    toque(trava)
time.sleep(0.5)
