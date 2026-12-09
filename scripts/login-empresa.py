"""Navegador exclusivo de um vínculo agente/serviço. Protocolo privado em stdin/stdout."""
import asyncio
import base64
import json
import html
import sys
from urllib.parse import parse_qsl, unquote, urljoin, urlsplit

from playwright.async_api import async_playwright, Error as BrowserError


def origem(url):
    u = urlsplit(url)
    if u.scheme != "https" or u.username or u.password or not u.hostname:
        return None
    return "https://" + u.netloc.lower()


def emitir(objeto):
    print(json.dumps(objeto, ensure_ascii=True), flush=True)


class Sessao:
    def __init__(self, navegador, perfil, credencial, autorizar=None):
        self.autorizar = autorizar
        self.navegador = navegador
        self.perfil = perfil
        self.usuario, self.senha = credencial
        self.origem = origem(perfil["entrada"])
        if not self.origem or origem(perfil["inicio"]) != self.origem:
            raise ValueError("origem")
        self.redes = {self.origem, *perfil.get("origensRecursos", [])}
        self.contexto = self.pagina = None
        self.estado = "abrindo"
        self.trava = asyncio.Lock()
        self.falhas = 0
        self.prazo = 0
        self.autenticando = False
        self.envio_inconclusivo = False
        self.caminhos_recusa = {urlsplit(perfil["entrada"]).path, *perfil.get("caminhosRecusa", [])}
        self.sem_marcador_desde = None

    def estado_novo(self, estado):
        if estado != self.estado:
            self.estado = estado
            emitir({"estado": estado})

    async def filtrar(self, rota):
        pedido = rota.request
        if self.senha in unquote(pedido.url) or any(self.senha in valor for _, valor in parse_qsl(urlsplit(pedido.url).query)):
            return await rota.abort()
        if self.autenticando and pedido.method not in ("GET", "HEAD", "OPTIONS"):
            endpoint = self.perfil.get("autenticar", self.perfil["entrada"])
            if (pedido.method != "POST" or origem(pedido.url) != self.origem
                    or urlsplit(pedido.url).path != urlsplit(endpoint).path):
                return await rota.abort()
        destino = origem(pedido.url)
        principal = pedido.is_navigation_request() and pedido.frame.parent_frame is None
        if (destino != self.origem and pedido.resource_type in ("script", "worker", "sharedworker")
                and origem(pedido.frame.url) != destino):
            return await rota.abort()
        if (destino not in self.redes or (principal and destino != self.origem)
                or (destino != self.origem and pedido.method not in ("GET", "HEAD"))):
            return await rota.abort()
        # A API de routing do Chromium não chama o handler para todos os saltos.
        # Fazemos UMA requisição sem seguir redirects e nunca entregamos um 30x
        # ao navegador. Toda navegação seguinte reentra na política de origens.
        resposta = None
        try:
            resposta = await rota.fetch(max_redirects=0, timeout=15000)
            if resposta.status in (301, 302, 303, 307, 308):
                proxima = urljoin(pedido.url, resposta.headers.get("location", ""))
                if (not pedido.is_navigation_request() or origem(proxima) != destino or
                        (resposta.status in (307, 308) and pedido.method not in ("GET", "HEAD"))):
                    return await rota.abort()
                # Uma navegação GET limpa também o corpo do formulário anterior.
                pagina = '<meta http-equiv="refresh" content="0;url=%s">' % html.escape(proxima, quote=True)
                return await rota.fulfill(status=200, content_type="text/html", body=pagina)
            await rota.fulfill(response=resposta)
        except BrowserError:
            await rota.abort()
        finally:
            if resposta is not None:
                await resposta.dispose()

    async def login(self):
        self.autenticando = True
        self.sem_marcador_desde = None
        self.estado_novo("renovando")
        self.prazo = asyncio.get_running_loop().time() + 30
        if self.contexto:
            await self.contexto.close()
        self.contexto = await self.navegador.new_context(
            service_workers="block", accept_downloads=False, viewport={"width": 960, "height": 700})
        await self.contexto.route("**/*", self.filtrar)
        # WebSockets têm um caminho próprio no Chromium. O perfil HTTP não os autoriza.
        await self.contexto.route_web_socket("**/*", lambda socket: socket.close())
        self.pagina = await self.contexto.new_page()
        self.pagina.set_default_timeout(9000)
        async def expirou(resposta):
            if (resposta.status == 401 and self.estado == "ativa" and
                    origem(resposta.url) == self.origem and
                    urlsplit(resposta.url).path == self.perfil.get("verificacao")):
                self.estado_novo("indisponivel")
        self.contexto.on("response", expirou)
        await self.pagina.goto(self.perfil["entrada"], wait_until="domcontentloaded")
        if origem(self.pagina.url) != self.origem:
            raise ValueError("origem")
        if self.autorizar:
            await self.autorizar()
        self.envio_inconclusivo = True
        await self.pagina.locator(self.perfil["usuario"]).fill(self.usuario)
        await self.pagina.locator(self.perfil["senha"]).fill(self.senha)
        await self.pagina.locator(self.perfil["enviar"]).click()
        await self.classificar()

    async def visivel(self, chave):
        return await self.pagina.locator(self.perfil[chave]).first.is_visible()

    async def classificar(self):
        if origem(self.pagina.url) != self.origem:
            raise ValueError("origem")
        if (self.autenticando and urlsplit(self.pagina.url).path in self.caminhos_recusa
                and await self.visivel("recusado")):
            self.estado_novo("senha-invalida")
        elif await self.visivel("desafio"):
            self.sem_marcador_desde = None
            self.estado_novo("desafio")
        elif await self.visivel("autenticado") and not await self.visivel("senha"):
            if self.estado != "ativa":
                # O formulário que recebeu a senha nunca é manipulado pelo agente.
                outra = await self.contexto.new_page()
                await outra.goto(self.perfil["inicio"], wait_until="domcontentloaded")
                await self.pagina.close()
                self.pagina = outra
                if origem(outra.url) != self.origem or not await self.visivel("autenticado"):
                    raise ValueError("sessao")
            self.falhas = 0
            self.sem_marcador_desde = None
            self.autenticando = False
            self.envio_inconclusivo = False
            self.estado_novo("ativa")
        elif self.estado == "ativa" and await self.visivel("senha"):
            await self.login()
        elif self.estado in ("ativa", "desafio"):
            # Uma sessão expirada também pode cair em uma página de aviso sem formulário.
            agora = asyncio.get_running_loop().time()
            if self.sem_marcador_desde is None:
                self.sem_marcador_desde = agora
            elif agora - self.sem_marcador_desde >= 2:
                self.estado_novo("revisar-login" if self.envio_inconclusivo else "indisponivel")
        elif self.estado == "renovando" and asyncio.get_running_loop().time() > self.prazo:
            raise ValueError("tempo")

    async def acompanhar(self):
        while True:
            try:
                async with self.trava:
                    if self.estado in ("abrindo", "indisponivel"):
                        await self.login()
                    elif self.estado not in ("senha-invalida", "revisar-login"):
                        await self.classificar()
            except (BrowserError, ValueError):
                self.falhas += 1
                self.estado_novo("revisar-login" if self.envio_inconclusivo else "indisponivel")
            await asyncio.sleep(min(60, 2 ** min(self.falhas, 6)))

    async def agir(self, p):
        async with self.trava:
            if self.pagina and self.estado in ("ativa", "desafio"):
                await self.classificar()
            desafio = p.get("humano") is True and self.estado == "desafio"
            if not desafio and (p.get("humano") or self.estado != "ativa"):
                return {"estado": self.estado}
            pagina = self.pagina
            if origem(pagina.url) != self.origem:
                return {"estado": "indisponivel"}
            # A captura aplica máscara visual. Alterar o formulário aqui quebraria
            # provedores que validam senha e segundo fator no mesmo envio.
            if not desafio and (await self.visivel("senha") or not await self.visivel("autenticado")):
                return {"estado": "renovando"}
            acao = p.get("acao")
            if desafio:
                quadro = pagina.locator(self.perfil["desafio"]).first
                caixa = await quadro.bounding_box()
                if not caixa or caixa["width"] > 960 or caixa["height"] > 700:
                    return {"erro": "Confira a região do desafio no perfil."}
                if acao == "clicar":
                    if not (0 <= p["x"] < caixa["width"] and 0 <= p["y"] < caixa["height"]):
                        return {"erro": "Toque dentro da região do desafio."}
                    await quadro.click(position={"x": p["x"], "y": p["y"]})
                elif acao in ("digitar", "enter"):
                    if not await quadro.evaluate("(el) => el.contains(document.activeElement)"):
                        return {"erro": "Selecione primeiro o campo do desafio."}
                    if acao == "digitar":
                        await pagina.keyboard.insert_text(p["texto"])
                    else:
                        await pagina.keyboard.press("Enter")
                elif acao == "ver":
                    # O provedor pode alternar o tipo do campo que recebeu a senha.
                    # Recuse se a região do desafio o contém ou se sobrepõe a ele.
                    campos = await pagina.locator("input").all()
                    if len(campos) > 128:
                        return {"erro": "A página mudou. Revise a região do desafio."}
                    for campo in campos:
                        if await campo.input_value() != self.senha:
                            continue
                        r = await campo.bounding_box()
                        if (r and caixa["x"] < r["x"] + r["width"] and r["x"] < caixa["x"] + caixa["width"]
                                and caixa["y"] < r["y"] + r["height"] and r["y"] < caixa["y"] + caixa["height"]):
                            return {"erro": "Separe o desafio do campo de senha no perfil."}
                    if self.senha in (await quadro.inner_text()):
                        return {"erro": "Conteúdo protegido."}
                    foto = await quadro.screenshot(type="jpeg", quality=60,
                        mask=[pagina.locator(self.perfil["senha"]), pagina.locator('input[type="password"]')])
                    return {"estado": "desafio", "imagem": base64.b64encode(foto).decode("ascii")}
            else:
                if acao == "ler":
                    conteudo = await pagina.locator("body").inner_text()
                    if self.senha in conteudo:
                        return {"erro": "Conteúdo protegido"}
                    return {"estado": "ativa", "conteudo": conteudo[:24000]}
                if acao == "clicar":
                    await pagina.get_by_role("button", name=p["nome"], exact=True).click(timeout=2500)
                elif acao == "abrir-link":
                    await pagina.get_by_role("link", name=p["nome"], exact=True).click(timeout=2500)
                elif acao == "preencher":
                    await pagina.get_by_label(p["nome"], exact=True).fill(p["texto"], timeout=2500)
            return {"estado": self.estado}


async def ponte_https(leitor, escritor):
    remoto = None
    tarefas = set()
    async def copiar(entrada, saida):
        while bloco := await entrada.read(65536):
            saida.write(bloco)
            await saida.drain()
    try:
        leitor_remoto, remoto = await asyncio.open_unix_connection("/run/dgclaw-login-https.sock")
        tarefas = {asyncio.create_task(copiar(leitor, remoto)), asyncio.create_task(copiar(leitor_remoto, escritor))}
        await asyncio.wait(tarefas, return_when=asyncio.FIRST_COMPLETED)
    except (ConnectionError, OSError):
        pass
    finally:
        for t in tarefas:
            t.cancel()
        await asyncio.gather(*tarefas, return_exceptions=True)
        escritor.close()
        if remoto:
            remoto.close()


async def servir():
    # A primeira linha vem exclusivamente do Web no host. Nenhum segredo em argv,
    # diretório persistente, variável de ambiente ou canal entregue ao agente.
    entrada = asyncio.StreamReader(limit=100000)
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(entrada), sys.stdin)
    inicio = json.loads(await entrada.readline())
    ponte = await asyncio.start_server(ponte_https, "127.0.0.1", 0)
    porta = ponte.sockets[0].getsockname()[1]
    async with ponte, async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, chromium_sandbox=True,
            proxy={"server": f"http://127.0.0.1:{porta}"},
            args=["--disable-dev-shm-usage", "--disable-quic", "--proxy-bypass-list=<-loopback>"])
        permissoes = asyncio.Queue(maxsize=1)
        async def autorizar_envio():
            while True:
                emitir({"pedirLogin": True})
                if await asyncio.wait_for(permissoes.get(), 30):
                    return
                await asyncio.sleep(2)
        s = Sessao(browser, inicio["perfil"], inicio["credencial"], autorizar_envio)
        vigia = asyncio.create_task(s.acompanhar())
        async def responder(p):
            try:
                resultado = await s.agir(p)
            except (BrowserError, ValueError):
                resultado = {"erro": "A página mudou. Releia a sessão e confira o controle solicitado."}
            emitir({"resposta": p["numero"], **resultado})
        operacoes = set()
        try:
            while linha := await entrada.readline():
                p = json.loads(linha)
                if "permitirLogin" in p:
                    permissoes.put_nowait(p["permitirLogin"] is True)
                else:
                    tarefa = asyncio.create_task(responder(p))
                    operacoes.add(tarefa)
                    tarefa.add_done_callback(operacoes.discard)
        finally:
            for tarefa in operacoes:
                tarefa.cancel()
            await asyncio.gather(*operacoes, return_exceptions=True)
            vigia.cancel()
            await asyncio.gather(vigia, return_exceptions=True)
            await browser.close()


if __name__ == "__main__":
    try:
        asyncio.run(servir())
    except Exception:
        # Erros do Playwright podem incluir URL, seletor ou conteúdo do formulário.
        sys.exit(1)
