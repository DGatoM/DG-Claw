"""Prova de renovação com Chromium e provedor em memória, sem conta externa."""
import asyncio
import importlib.util
import os
from pathlib import Path
import secrets
import unittest

from playwright.async_api import async_playwright

spec = importlib.util.spec_from_file_location("robo", Path(__file__).parents[1] / "scripts/login-empresa.py")
robo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(robo)

PERFIL = {"entrada": "https://sistema.invalid/entrar", "inicio": "https://sistema.invalid/app",
          "usuario": "#usuario", "senha": "#senha", "enviar": "#enviar", "recusado": "#recusado",
          "desafio": "#desafio", "autenticado": "#autenticado"}


class Renovacao(unittest.IsolatedAsyncioTestCase):
    async def test_queda_desafio_e_recusa(self):
        modo = "aceitar"
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(chromium_sandbox=os.getuid() != 0)
            self.addAsyncCleanup(browser.close)
            async def pagina(rota):
                if rota.request.url.endswith("/fim"):
                    return '<main>Sessão expirada</main>'
                if rota.request.url.endswith("/app"):
                    html = """<main id="autenticado">Sistema aberto</main>
                    <script>if (!sessionStorage.ok && !localStorage.ok) location.replace('/entrar')</script>"""
                else:
                    ao_enviar = {
                        "aceitar": "localStorage.ok='1';location='/app'",
                        "desafio": """document.body.insertAdjacentHTML('beforeend','<button id="desafio">Verificar</button>');
                        desafio.onclick=()=>{if(senha.value && usuario.value){localStorage.ok='1';location='/app'}}""",
                        "recusar": "document.body.innerHTML='<p id=recusado>Recusado</p>'",
                    }[modo]
                    html = """<input id="usuario"><input id="senha" type="password">
                    <button id="enviar">Entrar</button><script>enviar.onclick=()=>{%s}</script>""" % ao_enviar
                return html

            class NavegadorLocal:
                async def new_context(self, **opcoes):
                    contexto = await browser.new_context(**opcoes)
                    # Mantém a filtragem real do robô. A saída permitida é atendida em memória.
                    registrar = contexto.route
                    async def instalar(padrao, filtro):
                        async def atender(rota):
                            class RedeSimulada:
                                request = rota.request
                                abort = rota.abort

                                async def fetch(self, *, max_redirects, timeout):
                                    if max_redirects != 0:
                                        raise AssertionError("A rede só permite uma requisição por vez")
                                    class Resposta:
                                        status = 200
                                        async def dispose(self):
                                            pass
                                    return Resposta()

                                async def fulfill(self, **opcoes):
                                    await rota.fulfill(status=200, content_type="text/html", body=await pagina(rota))
                            await filtro(RedeSimulada())
                        await registrar(padrao, atender)
                    contexto.route = instalar
                    return contexto

            s = robo.Sessao(NavegadorLocal(), PERFIL, [secrets.token_hex(12), secrets.token_hex(24)])
            tarefa = asyncio.create_task(s.acompanhar())
            async def esperar(estado):
                async with asyncio.timeout(15):
                    while s.estado != estado:
                        await asyncio.sleep(.05)
            try:
                await esperar("ativa")
                self.assertEqual((await s.agir({"acao": "ler"}))["conteudo"], "Sistema aberto")
                pagina_anterior = s.pagina
                await s.pagina.evaluate("localStorage.clear()")
                await s.pagina.goto(PERFIL["entrada"])
                async with asyncio.timeout(15):
                    while s.pagina == pagina_anterior or s.estado != "ativa":
                        await asyncio.sleep(.05)
                self.assertEqual((await s.agir({"acao": "ler"}))["conteudo"], "Sistema aberto")
                anterior = s.pagina
                await s.pagina.goto("https://sistema.invalid/fim")
                async with asyncio.timeout(15):
                    while s.pagina == anterior or s.estado != "ativa":
                        await asyncio.sleep(.05)
                modo = "desafio"
                await s.pagina.evaluate("localStorage.clear()")
                await s.pagina.goto(PERFIL["entrada"])
                await esperar("desafio")
                self.assertEqual(await s.agir({"acao": "ler"}), {"estado": "desafio"})
                await s.pagina.locator("#senha").evaluate("(el) => { el.type = 'text'; }")
                original = s.perfil["desafio"]
                s.perfil["desafio"] = "body"
                self.assertNotIn("imagem", await s.agir({"acao": "ver", "humano": True}))
                s.perfil["desafio"] = original
                self.assertIn("imagem", await s.agir({"acao": "ver", "humano": True}))
                await s.agir({"acao": "clicar", "humano": True, "x": 2, "y": 2})
                await esperar("ativa")
                await s.pagina.evaluate("document.body.insertAdjacentHTML('beforeend','<p id=recusado>Ação recusada</p>')")
                self.assertEqual((await s.agir({"acao": "ler"}))["estado"], "ativa")
                modo = "recusar"
                await s.pagina.goto(PERFIL["entrada"])
                await esperar("senha-invalida")
                self.assertEqual(await s.agir({"acao": "ler"}), {"estado": "senha-invalida"})
            finally:
                tarefa.cancel()
                await asyncio.gather(tarefa, return_exceptions=True)
                if s.contexto:
                    await s.contexto.close()


if __name__ == "__main__":
    unittest.main()
