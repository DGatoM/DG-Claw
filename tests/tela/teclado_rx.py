"""Receptor do teste de teclado: uma janela tkinter com um campo de texto.

Uso: teclado_rx.py <arquivo-pronto> <arquivo-saida> <tamanho-esperado> [limite-em-segundos]
Cria <arquivo-pronto> quando o campo ganhou o foco, e grava o texto em <arquivo-saida> assim que
chega ao tamanho esperado (ou quando o limite acaba, para o teste falhar com o que veio).
"""
import sys
import time
import tkinter as tk

pronto, saida, esperado = sys.argv[1], sys.argv[2], int(sys.argv[3])
limite = float(sys.argv[4]) if len(sys.argv) > 4 else 10.0
inicio = time.monotonic()

raiz = tk.Tk()
raiz.geometry('600x400+0+0')
campo = tk.Entry(raiz)
campo.pack()
raiz.update()
campo.focus_force()
raiz.update()
open(pronto, 'w').close()


def vigia():
    if len(campo.get()) >= esperado or time.monotonic() - inicio > limite:
        # Uma folga curta: se vier tecla a mais, o resultado tem de mostrar.
        raiz.after(300, fim)
    else:
        raiz.after(50, vigia)


def fim():
    with open(saida, 'w') as f:
        f.write(campo.get())
    raiz.destroy()


raiz.after(50, vigia)
raiz.mainloop()
