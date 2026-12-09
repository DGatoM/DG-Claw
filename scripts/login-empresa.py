"""Navegador exclusivo de um vínculo agente/serviço. Protocolo privado em stdin/stdout."""
import asyncio
import base64
import json
import sys
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, Error as BrowserError


def origem(url):
    u = urlsplit(url)
    if u.scheme != "https" or u.username or u.password or not u.hostname:
        return None
    return "https://" + u.netloc.lower()


def emitir(objeto):
    print(json.dumps(objeto, ensure_ascii=True), flush=True)


class Sessao:
    def __init__(self, navegador, perfil, credencial):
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

    def estado_novo(self, estado):
        if estado != self.estado:
            self.estado = estado
            emitir({"estado": estado})

    async def login(self):
        self.estado_novo("renovando")
        self.prazo = asyncio.get_running_loop().time() + 30
        if self.contexto:
            await self.contexto.close()
        self.contexto = await self.navegador.new_context(
            service_workers="block", accept_downloads=False, viewport={"width": 960, "height": 700})
        async def filtrar(rota):
            destino = origem(rota.request.url)
            principal = (rota.request.is_navigation_request() and
                         rota.request.frame.parent_frame is None)
            if destino not in self.redes or (principal and destino != self.origem):
                await rota.abort()
            else:
                await rota.continue_()
        await self.contexto.route("**/*", filtrar)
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
        await self.pagina.locator(self.perfil["usuario"]).fill(self.usuario)
        await self.pagina.locator(self.perfil["senha"]).fill(self.senha)
        await self.pagina.locator(self.perfil["enviar"]).click()
        await self.classificar()

    async def visivel(self, chave):
        return await self.pagina.locator(self.perfil[chave]).first.is_visible()

    async def classificar(self):
        if origem(self.pagina.url) != self.origem:
            raise ValueError("origem")
        if await self.visivel("recusado"):
            self.estado_novo("senha-invalida")
        elif await self.visivel("desafio"):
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
            self.estado_novo("ativa")
        elif self.estado == "ativa" and await self.visivel("senha"):
            await self.login()
        elif self.estado == "renovando" and asyncio.get_running_loop().time() > self.prazo:
            raise ValueError("tempo")

    async def acompanhar(self):
        while True:
            try:
                async with self.trava:
                    if self.estado in ("abrindo", "indisponivel"):
                        await self.login()
                    elif self.estado != "senha-invalida":
                        await self.classificar()
            except (BrowserError, ValueError):
                self.falhas += 1
                self.estado_novo("indisponivel")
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
            # Nunca mostra um formulário que ainda contenha a senha, inclusive se
            # o provedor apresentar o segundo fator sobre o próprio formulário.
            if desafio:
                await pagina.locator('input[type="password"]').evaluate_all(
                    "(campos) => campos.forEach(c => { c.value = ''; })")
            elif await self.visivel("senha") or not await self.visivel("autenticado"):
                return {"estado": "renovando"}
            acao = p.get("acao")
            if desafio:
                if acao == "clicar":
                    await pagina.mouse.click(p["x"], p["y"])
                elif acao == "digitar":
                    await pagina.keyboard.insert_text(p["texto"])
                elif acao == "enter":
                    await pagina.keyboard.press("Enter")
                elif acao == "ver":
                    foto = await pagina.screenshot(type="jpeg", quality=60,
                        mask=[pagina.locator('input[type="password"]')])
                    return {"estado": "desafio", "imagem": base64.b64encode(foto).decode("ascii")}
            else:
                if acao == "ler":
                    conteudo = (await pagina.locator("body").inner_text())[:24000]
                    if self.senha in conteudo:
                        return {"erro": "Conteúdo protegido"}
                    return {"estado": "ativa", "conteudo": conteudo}
                if acao == "clicar":
                    await pagina.get_by_role("button", name=p["nome"], exact=True).click(timeout=2500)
                elif acao == "abrir-link":
                    await pagina.get_by_role("link", name=p["nome"], exact=True).click(timeout=2500)
                elif acao == "preencher":
                    await pagina.get_by_label(p["nome"], exact=True).fill(p["texto"], timeout=2500)
            return {"estado": self.estado}


async def servir():
    # A primeira linha vem exclusivamente do Web no host. Nenhum segredo em argv,
    # diretório persistente, variável de ambiente ou canal entregue ao agente.
    entrada = asyncio.StreamReader(limit=100000)
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(entrada), sys.stdin)
    inicio = json.loads(await entrada.readline())
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-dev-shm-usage"])
        s = Sessao(browser, inicio["perfil"], inicio["credencial"])
        vigia = asyncio.create_task(s.acompanhar())
        try:
            while linha := await entrada.readline():
                p = json.loads(linha)
                try:
                    resultado = await s.agir(p)
                except (BrowserError, ValueError):
                    resultado = {"erro": "A página mudou. Releia a sessão e confira o controle solicitado."}
                emitir({"resposta": p["numero"], **resultado})
        finally:
            vigia.cancel()
            await asyncio.gather(vigia, return_exceptions=True)
            await browser.close()


if __name__ == "__main__":
    try:
        asyncio.run(servir())
    except Exception:
        # Erros do Playwright podem incluir URL, seletor ou conteúdo do formulário.
        sys.exit(1)
