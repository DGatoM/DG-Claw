"""Administração local de donos. A senha só passa pelo terminal e pelo socket privado."""
import getpass
import http.client
import json
import socket
import sys
import warnings


class WebLocal(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30)
        self.sock.connect(self.host_socket)


def executar(socket_path, argumentos):
    if argumentos == ["listar"]:
        metodo, pedido = "GET", None
    elif len(argumentos) == 2 and argumentos[0] in ("adicionar", "revogar"):
        metodo, pedido = "POST", {"acao": argumentos[0], "email": argumentos[1]}
        if argumentos[0] == "adicionar":
            with open("/dev/tty", "w") as tty, warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                senha = getpass.getpass("Senha do novo dono: ", stream=tty)
                if senha != getpass.getpass("Confirme a senha: ", stream=tty):
                    sys.exit("As senhas são diferentes. Nada foi cadastrado.")
            pedido["senha"] = senha
    else:
        sys.exit("Use dgclaw dono listar, adicionar <email> ou revogar <usuario>.")
    web = WebLocal("localhost")
    web.host_socket = socket_path
    try:
        web.request(metodo, "/api/v1/donos", json.dumps(pedido) if pedido else None, {"Content-Type": "application/json"})
        resposta = web.getresponse()
        dados = json.loads(resposta.read())
        if resposta.status != 200:
            sys.exit(dados.get("erro", "O Web recusou a operação."))
        for conta in dados["donos"]:
            print(conta["usuario"])
    finally:
        web.close()


if __name__ == "__main__":
    try:
        executar(sys.argv[1], sys.argv[2:])
    except (OSError, ValueError, getpass.GetPassWarning, http.client.HTTPException):
        sys.exit("Confira o serviço Web e o acesso ao terminal privado do servidor.")
