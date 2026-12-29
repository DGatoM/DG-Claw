"""Prova de renovação com Chromium e provedor em memória, sem conta externa."""
import asyncio
import importlib.util
import os
from pathlib import Path
import secrets
import unittest
from unittest.mock import patch

from playwright.async_api import async_playwright

spec = importlib.util.spec_from_file_location("robo", Path(__file__).parents[1] / "scripts/login-empresa.py")
robo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(robo)

PERFIL = {"entrada": "https://sistema.invalid/entrar", "inicio": "https://sistema.invalid/app",
          "usuario": "#usuario", "senha": "#senha", "enviar": "#enviar", "recusado": "#recusado",
          "desafio": "#desafio", "autenticado": "#autenticado"}


class Renovacao(unittest.IsolatedAsyncioTestCase):
    async def test_troca_do_documento_durante_autorizacao(self):
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(chromium_sandbox=os.getuid() != 0)
            self.addAsyncCleanup(browser.close)
            def servir(*_):
                return 200, {"content-type": "text/html"}, b'<input id="usuario"><input id="senha"><button id="enviar"></button>'
            async def autorizar():
                await s.pagina.reload()
            s = robo.Sessao(browser, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], autorizar, servir)
            with self.assertRaises((robo.BrowserError, ValueError)):
                await s.login()
            self.assertEqual(await s.pagina.locator("#senha").input_value(), "")
            self.assertFalse(s.envio_inconclusivo)
            await s.contexto.close()

    async def test_metodo_alterado_durante_autorizacao(self):
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(chromium_sandbox=os.getuid() != 0)
            self.addAsyncCleanup(browser.close)
            pedidos = []
            def servir(url, *_):
                pedidos.append(url)
                return 200, {"content-type": "text/html"}, (
                    b'<form method="post"><input id="usuario"><input id="senha">'
                    b'<button id="enviar">Entrar</button></form>')
            async def alterar():
                await s.pagina.locator("#enviar").evaluate("(b) => b.formMethod = 'get'")
                return reserva
            reserva = secrets.token_hex(16)
            s = robo.Sessao(browser, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], alterar, servir)
            with patch.object(robo, "emitir") as aviso:
                with self.assertRaises(ValueError):
                    await s.login()
                aviso.assert_any_call({"loginNaoEnviado": reserva})
            self.assertEqual(await s.pagina.locator("#senha").input_value(), "")
            self.assertEqual(pedidos, [PERFIL["entrada"]])
            await s.contexto.close()

    async def test_requisicao_de_navegacao_durante_envio(self):
        from unittest.mock import AsyncMock, Mock
        rota = AsyncMock()
        rota.request = Mock(url="https://sistema.invalid/entrar?campo=teste", method="GET")
        rota.request.is_navigation_request.return_value = False
        s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=Mock())
        s.envio_inconclusivo = True
        await s.filtrar(rota)
        rota.abort.assert_awaited_once()
        s.requisitar.assert_not_called()

    async def test_consulta_de_outra_aba_aguarda_confirmacao(self):
        from unittest.mock import AsyncMock, Mock
        s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=Mock())
        s.envio_inconclusivo = s.resposta_do_envio = True
        s.pagina = Mock()
        rota = AsyncMock()
        rota.request = Mock(url=PERFIL["inicio"] + "?pagina=1", method="GET", frame=Mock())
        await s.filtrar(rota)
        rota.abort.assert_awaited_once()
        s.requisitar.assert_not_called()

    async def test_resposta_de_pedido_anterior_nao_confirma_envio(self):
        from unittest.mock import AsyncMock, Mock
        s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)],
                        requisitar=Mock(return_value=(200, {}, b"")))
        s.autenticando = True
        s.tentativa = object()
        rota = AsyncMock()
        async def durante_o_pedido():
            s.envio_inconclusivo = True
            return {}
        rota.request = Mock(url=PERFIL["entrada"], method="POST", resource_type="document",
                            post_data_buffer=b"", all_headers=durante_o_pedido)
        s.pagina = Mock(main_frame=rota.request.frame)
        rota.request.frame.parent_frame = None
        await s.filtrar(rota)
        rota.abort.assert_awaited_once()
        s.requisitar.assert_not_called()
        self.assertFalse(s.resposta_do_envio)

    async def test_confere_os_bytes_do_formulario_antes_da_rede(self):
        import hashlib
        from unittest.mock import AsyncMock, Mock
        provedor = Mock()
        perfil = {**PERFIL, "confirmarDesafio": PERFIL["inicio"]}
        s = robo.Sessao(None, perfil, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=provedor)
        s.autenticando, s.estado = True, "desafio"
        s.geracao_login, s.geracao_pagina = object(), object()
        s.pagina = Mock()
        s.permissao_desafio = (s.geracao_pagina, asyncio.get_running_loop().time() + 3,
                               hashlib.sha256(b"etapa=1").digest())
        rota = AsyncMock()
        rota.request = Mock(url=perfil["inicio"], method="POST", resource_type="document", post_data_buffer=b"etapa=2",
                            frame=s.pagina.main_frame, all_headers=AsyncMock(return_value={"content-type":"application/x-www-form-urlencoded"}))
        await s.filtrar(rota)
        rota.abort.assert_awaited_once()
        provedor.assert_not_called()

    async def test_documento_novo_precisa_de_outra_autorizacao(self):
        from unittest.mock import AsyncMock, Mock
        provedor = Mock()
        s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=provedor)
        s.autenticando = s.envio_inconclusivo = True
        s.geracao_login, s.geracao_pagina = object(), object()
        s.pagina = Mock()
        rota = AsyncMock()
        rota.request = Mock(url=PERFIL["entrada"], method="POST", resource_type="document",
                            frame=s.pagina.main_frame, all_headers=AsyncMock(return_value={}))
        await s.filtrar(rota)
        rota.abort.assert_awaited_once()
        provedor.assert_not_called()

    async def test_uma_autorizacao_entrega_um_post(self):
        from unittest.mock import AsyncMock, Mock
        provedor = Mock(return_value=(200, {}, b""))
        s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=provedor)
        s.autenticando = s.envio_inconclusivo = True
        s.tentativa = object()
        s.pagina = Mock()
        s.geracao_pagina = s.geracao_login = object()
        for indice in range(2):
            rota = AsyncMock()
            rota.request = Mock(url=PERFIL["entrada"], method="POST", resource_type="document",
                                frame=s.pagina.main_frame, post_data_buffer=b"", all_headers=AsyncMock(return_value={}))
            rota.request.frame.parent_frame = None
            await s.filtrar(rota)
            if indice:
                rota.abort.assert_awaited_once()
            else:
                rota.fulfill.assert_awaited_once()
        provedor.assert_called_once()

    async def test_redirecionamento_de_post_permanece_no_intermediario(self):
        from unittest.mock import AsyncMock, Mock
        for status, destino in ((307, "/interno"), (308, "/interno"), (307, "https://outro.invalid/"), (308, "")):
            provedor = Mock(return_value=(status, {"location": destino}, b""))
            s = robo.Sessao(None, PERFIL, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=provedor)
            s.autenticando = s.envio_inconclusivo = True
            s.geracao_pagina = s.geracao_login = object()
            rota = AsyncMock()
            rota.request = Mock(url=PERFIL["entrada"], method="POST", resource_type="document",
                                post_data_buffer=b"", all_headers=AsyncMock(return_value={}))
            s.pagina = Mock(main_frame=rota.request.frame)
            rota.request.frame.parent_frame = None
            await s.filtrar(rota)
            rota.abort.assert_awaited_once()
            rota.fulfill.assert_not_called()
            provedor.assert_called_once_with(PERFIL["entrada"], "POST", {}, b"")

    async def test_sessao_confirmada_com_redirecionamento_e_script_versionado(self):
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(chromium_sandbox=os.getuid() != 0)
            self.addAsyncCleanup(browser.close)
            pedidos = []
            def servir(url, metodo, cabecalhos, corpo):
                pedidos.append((metodo, url))
                if metodo == "POST":
                    return 303, {"location": "/app?retorno=1"}, b""
                if url.endswith("/app?retorno=1"):
                    return 200, {"content-type": "text/html"}, b'<main>Sessao ativa</main><script src="/app.js?v=3"></script>'
                if url.endswith("/app.js?v=3"):
                    return 200, {"content-type": "application/javascript"}, b"document.querySelector('main').id='autenticado'"
                return 200, {"content-type": "text/html"}, (
                    b'<form method="post"><input name="usuario" id="usuario">'
                    b'<input name="senha" type="password" id="senha"><button id="enviar">Entrar</button></form>')
            perfil = {**PERFIL, "inicio": "https://sistema.invalid/app?retorno=1"}
            s = robo.Sessao(browser, perfil, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=servir)
            try:
                await s.login()
                await s.pagina.wait_for_selector("#autenticado", state="attached")
                await s.classificar()
                self.assertEqual(s.estado, "ativa")
                self.assertIn(("POST", PERFIL["entrada"]), pedidos)
                self.assertIn(("GET", "https://sistema.invalid/app.js?v=3"), pedidos)
            finally:
                await s.contexto.close()

    async def test_campo_associado_fora_da_tela(self):
        await self.exercitar_desafio(campo_externo=True)

    async def test_queda_desafio_e_recusa(self):
        await self.exercitar_desafio(campo_externo=False)

    async def test_confirmacao_com_clique(self):
        await self.exercitar_desafio(False, usar_enter=False)

    async def exercitar_desafio(self, campo_externo, usar_enter=True):
        modo = "aceitar"
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(chromium_sandbox=os.getuid() != 0)
            self.addAsyncCleanup(browser.close)
            confirmados = []
            def pagina(url, metodo, cabecalhos, corpo):
                if url.endswith("/fim"):
                    return 200, {'content-type':'text/html'}, b'<main>Expirada</main>'
                if url.endswith("/validar") and metodo == "POST":
                    confirmados.append(corpo)
                    return 303, {"location": "/concluido?retorno=1"}, b""
                if url.endswith("/concluido?retorno=1"):
                    return 200, {"content-type":"text/html"}, b"<script>localStorage.ok='1';location='/app'</script>"
                if url.endswith("/confirmar"):
                    return 200, {"content-type":"text/html"}, b'<form id="quadro" action="/validar" method="post" accept-charset="UTF-8"><input type="hidden" name="action" value="pagina 1"><button name="acao" value="ok" id="desafio">Verificar</button></form>'
                if url.endswith("/app"):
                    html = """<main id="autenticado">Sistema aberto</main>
                    <script>if (!sessionStorage.ok && !localStorage.ok) location.replace('/entrar')</script>"""
                else:
                    ao_enviar = {
                        "aceitar": "localStorage.ok='1';location='/app'",
                        "desafio": """document.body.insertAdjacentHTML('beforeend','<button id="desafio">Verificar</button>')""",
                        "recusar": "document.body.innerHTML='<p id=recusado>Recusado</p>'",
                    }[modo]
                    html = """<input id="usuario"><input id="senha" type="password">
                    <button id="enviar">Entrar</button><script>enviar.onclick=()=>{%s}</script>""" % ao_enviar
                return 200, {"content-type":"text/html; charset=utf-8"}, html.encode()

            perfil = {**PERFIL, "desafio": "#quadro, #desafio", "camposOcultosDesafio": ["action"], "confirmarDesafio": "https://sistema.invalid/validar"}
            s = robo.Sessao(browser, perfil, [secrets.token_hex(12), secrets.token_hex(24)], requisitar=pagina)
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
                self.assertNotIn("imagem", await s.agir({"acao": "ver", "humano": True}))
                await s.pagina.goto("https://sistema.invalid/confirmar")
                imagem = await s.agir({"acao": "ver", "humano": True})
                self.assertIn("imagem", imagem)
                clique = {"acao": "clicar", "humano": True, "x": 2, "y": 2, "captura": imagem["captura"]}
                await s.pagina.reload()
                self.assertIn("erro", await s.agir(clique))
                clique["captura"] = (await s.agir({"acao": "ver", "humano": True}))["captura"]
                await s.pagina.locator("#desafio").evaluate("(botao) => botao.disabled = true")
                self.assertIn("erro", await s.agir(clique))
                self.assertIsNone(s.permissao_desafio)
                await s.pagina.locator("#desafio").evaluate("(botao) => botao.disabled = false")
                await s.pagina.locator("#desafio").evaluate("(b) => b.replaceWith(b.cloneNode(true))")
                self.assertIn("erro", await s.agir(clique))
                clique["captura"] = (await s.agir({"acao": "ver", "humano": True}))["captura"]
                # O mesmo formulário e botão podem continuar na tela após a troca do destino.
                await s.pagina.locator("form").evaluate("(f) => f.action = '/outro-destino'")
                self.assertIn("erro", await s.agir(clique))
                await s.pagina.locator("form").evaluate("(f) => f.action = '/validar'")
                clique["captura"] = (await s.agir({"acao": "ver", "humano": True}))["captura"]
                await s.pagina.locator("form").evaluate("(f) => f.addEventListener('submit', e => e.preventDefault(), {once:true})")
                await s.agir(clique)
                await s.pagina.wait_for_timeout(50)
                self.assertEqual(confirmados, [])
                self.assertIsNone(s.permissao_desafio)
                if campo_externo:
                    await s.pagina.locator("body").evaluate("""b => {
                        const el = document.createElement('input'); el.name = 'externo';
                        el.setAttribute('form', 'quadro'); b.append(el);
                    }""")
                    await s.agir(clique)
                    self.assertEqual(confirmados, [])
                    return
                if usar_enter:
                    await s.pagina.locator("#desafio").focus()
                    enter = {"acao": "enter", "humano": True, "captura": (await s.agir({"acao": "ver", "humano": True}))["captura"]}
                    await s.pagina.locator("form").evaluate("(f) => f.addEventListener('submit', e => e.preventDefault(), {once:true})")
                    await s.agir(enter)
                    self.assertEqual(confirmados, [])
                    enter["captura"] = (await s.agir({"acao": "ver", "humano": True}))["captura"]
                    self.assertNotIn("erro", await s.agir(enter))
                else:
                    await s.pagina.locator("#desafio").evaluate("b => b.style.backgroundColor = 'orange'")
                    self.assertIn("erro", await s.agir(clique))
                    clique["captura"] = (await s.agir({"acao": "ver", "humano": True}))["captura"]
                    self.assertNotIn("erro", await s.agir(clique))
                await esperar("ativa")
                self.assertEqual(confirmados, [b"action=pagina+1&acao=ok"])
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
