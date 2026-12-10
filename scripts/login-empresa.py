"""Navegador exclusivo de um vínculo agente/serviço. Protocolo privado em stdin/stdout."""
import asyncio
import base64
import json
import html
import http.client
import hashlib
import socket
import secrets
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


def requisicao_https(url, metodo, cabecalhos, corpo):
    class CanalLocal(http.client.HTTPConnection):
        def connect(self):
            self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.sock.settimeout(15)
            self.sock.connect("/run/dgclaw-login-https.sock")

    headers = {k: v for k, v in cabecalhos.items() if k.lower() not in
               ("host", "content-length", "connection", "transfer-encoding", "x-dgclaw-url")}
    headers["x-dgclaw-url"] = url
    con = CanalLocal("localhost", timeout=15)
    try:
        con.request(metodo, "/recurso", body=corpo, headers=headers)
        resposta = con.getresponse()
        dados = resposta.read(8 * 1024 * 1024 + 1)
        if len(dados) > 8 * 1024 * 1024:
            raise ValueError("tamanho")
        saida = {}
        for chave, valor in resposta.getheaders():
            chave = chave.lower()
            if chave not in ("transfer-encoding", "content-length", "connection", "keep-alive"):
                saida[chave] = (saida[chave] + "\n" + valor) if chave == "set-cookie" and chave in saida else valor
        return resposta.status, saida, dados
    finally:
        con.close()


class Sessao:
    def __init__(self, navegador, perfil, credencial, autorizar=None, requisitar=requisicao_https):
        self.requisitar = requisitar
        self.cdp = None
        self.documento_do_login = None
        self.geracao_pagina = self.geracao_login = None
        self.permissao_desafio = None
        self.captura = self.interacao = None
        self.tentativa = None
        self.post_enviado = None
        self.post_em_andamento = None
        self.resposta_do_envio = False
        self.redirecionamento_do_envio = None
        self.autorizar = autorizar
        self.navegador = navegador
        self.perfil = perfil
        self.usuario, self.senha = credencial
        self.origem = origem(perfil["entrada"])
        if not self.origem or origem(perfil["inicio"]) != self.origem:
            raise ValueError("origem")
        self.redes = {self.origem, *perfil.get("origensRecursos", [])}
        self.contexto = self.pagina = self.confirmacao = None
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
            self.permissao_desafio = self.captura = self.interacao = None
            self.estado = estado
            emitir({"estado": estado})

    async def filtrar(self, rota):
        pedido = rota.request
        tentativa = self.tentativa
        geracao = self.geracao_pagina
        post_do_login = self.autenticando and pedido.method == "POST"
        desafio = post_do_login and self.estado == "desafio"
        envio = post_do_login and not desafio and self.envio_inconclusivo
        gesto = self.interacao if desafio else None
        permissao = self.permissao_desafio if desafio else None
        if self.senha in unquote(pedido.url) or any(self.senha in valor for _, valor in parse_qsl(urlsplit(pedido.url).query)):
            return await rota.abort()
        if self.envio_inconclusivo and pedido.method in ("GET", "HEAD") and urlsplit(pedido.url).query:
            if not self.resposta_do_envio:
                return await rota.abort()
            try:
                quadro = pedido.frame
                if self.confirmacao is not None and quadro.page == self.confirmacao:
                    pass  # Aba criada por classificar; nunca recebeu os campos de login.
                elif not self.pagina or quadro.page != self.pagina:
                    return await rota.abort()
                elif quadro == self.pagina.main_frame and pedido.url == self.redirecionamento_do_envio and pedido.is_navigation_request():
                    self.redirecionamento_do_envio = None
                elif self.documento_do_login == await self.documento():
                    return await rota.abort()
            except BrowserError:
                return await rota.abort()
        try:
            if self.autenticando and pedido.method not in ("GET", "HEAD", "OPTIONS"):
                endpoint = self.perfil.get("autenticar", self.perfil["entrada"])
                if desafio:
                    endpoint = self.perfil.get("confirmarDesafio")
                    if not endpoint or not (gesto or permissao):
                        return await rota.abort()
                elif not envio:
                    return await rota.abort()
                if (pedido.method != "POST" or not self.pagina or pedido.frame != self.pagina.main_frame
                        or origem(pedido.url) != self.origem
                        or urlsplit(pedido.url)._replace(fragment="") != urlsplit(endpoint)._replace(fragment="")):
                    return await rota.abort()
            destino = origem(pedido.url)
            principal = pedido.is_navigation_request() and pedido.frame.parent_frame is None
            if (destino != self.origem and pedido.resource_type in ("script", "worker", "sharedworker")
                    and origem(pedido.frame.url) != destino):
                return await rota.abort()
            if (destino not in self.redes or (principal and destino != self.origem)
                    or (destino != self.origem and pedido.method not in ("GET", "HEAD"))):
                return await rota.abort()
        except BrowserError:
            return await rota.abort()
        # A API de routing do Chromium não chama o handler para todos os saltos.
        # Fazemos UMA requisição sem seguir redirects e nunca entregamos um 30x
        # ao navegador. Toda navegação seguinte reentra na política de origens.
        try:
            cabecalhos = await pedido.all_headers()
            if tentativa is not self.tentativa or (post_do_login and (not self.autenticando or geracao is not self.geracao_pagina)):
                return await rota.abort()
            if envio:
                if (not self.envio_inconclusivo or self.estado == "desafio" or geracao is None
                        or geracao is not self.geracao_login or self.post_enviado is not None):
                    return await rota.abort()
                self.post_enviado = self.post_em_andamento = pedido
            elif desafio:
                # O pedido pode chegar pelo CDP antes da confirmação de que o evento
                # terminou sem cancelamento. Só o gesto desta geração pode concluí-la.
                if permissao is None and gesto:
                    try:
                        await asyncio.wait_for(gesto[3].wait(), 1)
                    except TimeoutError:
                        return await rota.abort()
                    permissao = self.permissao_desafio
                if (not permissao or not self.autenticando or self.estado != "desafio" or self.permissao_desafio is not permissao
                        or geracao is not permissao[0] or geracao is self.geracao_login
                        or asyncio.get_running_loop().time() > permissao[1]):
                    return await rota.abort()
                corpo = pedido.post_data_buffer or b""
                if (not pedido.is_navigation_request() or pedido.resource_type != "document"
                        or cabecalhos.get("content-type", "").lower() != "application/x-www-form-urlencoded"
                        or not secrets.compare_digest(hashlib.sha256(corpo).digest(), permissao[2])):
                    return await rota.abort()
                self.permissao_desafio = None
            status, headers, dados = await asyncio.to_thread(
                self.requisitar, pedido.url, pedido.method, cabecalhos, pedido.post_data_buffer)
            if tentativa is not self.tentativa:
                return await rota.abort()
            if envio or desafio:
                self.resposta_do_envio = True
            if status in (301, 302, 303, 307, 308):
                if not headers.get("location"):
                    return await rota.abort()
                proxima = urljoin(pedido.url, headers["location"])
                if (not pedido.is_navigation_request() or origem(proxima) != destino or
                        (status in (307, 308) and pedido.method not in ("GET", "HEAD"))):
                    return await rota.abort()
                if envio or desafio:
                    self.redirecionamento_do_envio = proxima
                pagina = '<meta http-equiv="refresh" content="0;url=%s">' % html.escape(proxima, quote=True)
                cab = {"content-type": "text/html; charset=utf-8"}
                if "set-cookie" in headers:
                    cab["set-cookie"] = headers["set-cookie"]
                return await rota.fulfill(status=200, headers=cab, body=pagina)
            await rota.fulfill(status=status, headers=headers, body=dados)
        except (BrowserError, OSError, http.client.HTTPException, ValueError):
            await rota.abort()

        finally:
            if self.post_em_andamento is pedido:
                self.post_em_andamento = None

    async def login(self):
        if self.post_em_andamento is not None:
            return
        self.post_enviado = None
        self.tentativa = object()
        self.resposta_do_envio = False
        self.redirecionamento_do_envio = None
        self.confirmacao = None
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
        await self.observar(self.pagina)
        self.geracao_login = self.geracao_pagina
        self.documento_do_login = await self.documento()
        documento = await self.pagina.evaluate_handle("document")
        campos = []
        reserva = None
        try:
            for chave in ("usuario", "senha", "enviar"):
                campos.append(await self.pagina.locator(self.perfil[chave]).element_handle())
            async def conferir_documento():
                ok = await documento.evaluate("""(doc, [entrada, endpoint, usuario, senha, enviar]) => {
                    const destino = new URL(entrada);
                    if (doc !== document || location.origin !== destino.origin ||
                        location.pathname !== destino.pathname ||
                        ![usuario, senha, enviar].every(el => el && el.isConnected && el.ownerDocument === doc))
                        return false;
                    const form = senha.form;
                    if (!form) return !usuario.form && !(enviar.form || enviar.closest('form'));
                    if (form !== usuario.form || form !== (enviar.form || enviar.closest('form'))) return false;
                    const metodo = enviar.hasAttribute('formmethod') ? enviar.formMethod : form.method;
                    const url = new URL(enviar.hasAttribute('formaction') ? enviar.formAction : form.action);
                    url.hash = '';
                    return metodo.toLowerCase() === 'post' && url.href === new URL(endpoint).href;
                }""", [self.perfil["entrada"], self.perfil.get("autenticar", self.perfil["entrada"]), *campos])
                if not ok or self.documento_do_login != await self.documento():
                    raise ValueError("documento de login mudou")
            await conferir_documento()
            if self.autorizar:
                reserva = await self.autorizar()
            await conferir_documento()
            usuario, senha, enviar = campos
            await usuario.fill(self.usuario)
            await conferir_documento()
            self.envio_inconclusivo = True
            await senha.fill(self.senha)
            await conferir_documento()
            await enviar.click()
        finally:
            if reserva and not self.envio_inconclusivo:
                emitir({"loginNaoEnviado": reserva})
            for handle in [documento, *campos]:
                if handle:
                    await handle.dispose()
        await self.classificar()

    async def observar(self, pagina):
        cdp = await self.contexto.new_cdp_session(pagina)
        def navegou(evento):
            if self.cdp is cdp and not evento["frame"].get("parentId"):
                self.geracao_pagina = object()
                self.permissao_desafio = self.interacao = self.captura = None
        def ativou(evento):
            interacao = self.interacao
            if (self.cdp is cdp and interacao and self.estado == "desafio"
                    and evento.get("executionContextId") == interacao[0]
                    and evento.get("name") == "confirmacaoDaTela"
                    and self.geracao_pagina is interacao[2]):
                try:
                    chave, corpo = json.loads(evento["payload"])
                    if chave != interacao[1]:
                        return
                    if corpo is None:
                        interacao[3].set()
                        self.interacao = None
                        return
                    if not isinstance(corpo, str) or len(corpo) > 65536:
                        return
                    if any(self.senha in k or self.senha in v for k, v in parse_qsl(corpo, keep_blank_values=True)):
                        return
                    digest = hashlib.sha256(corpo.encode("ascii")).digest()
                except (TypeError, ValueError, KeyError):
                    return
                self.permissao_desafio = (interacao[2], asyncio.get_running_loop().time() + 3, digest)
                interacao[3].set()
                self.interacao = None
        cdp.on("Page.frameNavigated", navegou)
        cdp.on("Runtime.bindingCalled", ativou)
        await cdp.send("Page.enable")
        await cdp.send("Runtime.enable")
        self.cdp = cdp
        self.geracao_pagina = object()

    async def foto_desafio(self, pagina, quadro):
        return await quadro.screenshot(type="jpeg", quality=60,
            mask=[pagina.locator(self.perfil["senha"]), pagina.locator('input[type="password"]')])

    async def guardar_controles(self):
        arvore = await self.cdp.send("Page.getFrameTree")
        frame = arvore["frameTree"]["frame"]
        mundo = await self.cdp.send("Page.createIsolatedWorld", {"frameId": frame["id"], "worldName": "Tela DG Claw"})
        ctx = mundo["executionContextId"]
        configurar = """(seletor) => {
            const regiao = document.querySelector(seletor);
            if (!regiao) return false;
            const observar = () => [regiao, ...regiao.querySelectorAll('button,input,textarea,select,[role=button]')];
            // Campos de mesmo nome não substituem as propriedades nativas do formulário.
            globalThis.propriedadeDoForm = (form, nome) => form instanceof HTMLFormElement
                ? Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, nome).get.call(form) : null;
            const posicao = (el) => {
                const r = el.getBoundingClientRect();
                const form = el instanceof HTMLFormElement ? el : el.form;
                return [r.x,r.y,r.width,r.height,form,el.type,
                    ...['action','method','enctype','target','acceptCharset'].map(n => globalThis.propriedadeDoForm(form, n)),
                    el.formAction,el.formMethod,el.formEnctype,el.formTarget,el.disabled,el.matches(':disabled'),el.name,el.value,el.checked,
                    el.options ? JSON.stringify(Array.from(el.options, o => [o.value, o.selected, o.matches(':disabled')])) : null,
                    el.matches("button,[role=button]") ? el.textContent : null,
                    el.matches("input[type=submit]") ? el.value : null];
            };
            globalThis.exibidoNaRegiao = el => {
                const r = el.getBoundingClientRect(), area = regiao.getBoundingClientRect();
                if (!el.checkVisibility({opacityProperty:true, visibilityProperty:true})
                    || !r.width || !r.height || r.left < area.left || r.right > area.right
                    || r.top < area.top || r.bottom > area.bottom) return false;
                const centro = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return centro !== null && el.contains(centro);
            };
            const controles = observar();
            if (controles.length > 128) return false;
            const valores = controles.map(posicao);
            const textoExibido = regiao.innerText;
            const ocultos = new Map(controles.filter(el => el.matches('input[type=hidden]')).map(el => [el, el.value]));
            globalThis.controlesExibidos = controles;
            globalThis.ocultosDaCaptura = ocultos;
            globalThis.telaAtual = () => {
                if (document.querySelector(seletor) !== regiao || regiao.innerText !== textoExibido) return false;
                const agora = observar();
                return agora.length === controles.length && agora.every((el,i) =>
                    el === controles[i] && posicao(el).every((v,j) => v === valores[i][j]));
            };
            globalThis.regiaoTela = regiao;
            return true;
        }"""
        await self.no_mundo(ctx, "(" + configurar + ")(" + json.dumps(self.perfil["desafio"]) + ")")
        return ctx

    async def no_mundo(self, ctx, expressao):
        r = await self.cdp.send("Runtime.evaluate", {"contextId": ctx, "expression": expressao, "returnByValue": True})
        if r.get("exceptionDetails") or not r["result"].get("value"):
            raise ValueError("A Tela mudou")

    async def observar_gesto(self, acao, geracao):
        ctx = self.captura[2]
        await self.cdp.send("Runtime.addBinding", {"name": "confirmacaoDaTela", "executionContextId": ctx})
        chave = secrets.token_hex(16)
        # Só um evento confiável de Chromium no controle da região abre o envio.
        # O mundo isolado não disponibiliza a ligação nem a chave ao JavaScript do provedor.
        configurar = r"""([evento, chave, endpoint, permitidos]) => {
            if (globalThis.cancelarObservador) globalThis.cancelarObservador();
            if (!globalThis.telaAtual()) return false;
            const regiao = globalThis.regiaoTela;
            let controle;
            const ouvir = (e) => {
                if (!e.isTrusted || !globalThis.telaAtual() || !regiao.contains(e.target)
                    || e.target.closest(':disabled, [aria-disabled="true"]')) return;
                const botao = e.target.closest('button,input');
                if (evento === 'keydown' && e.key !== 'Enter') return;
                if (evento === 'click' && !['submit','image'].includes(botao?.type)) return;
                if (botao?.form) controle = botao;
            };
            const enviar = (e) => {
                if (!e.isTrusted || !controle || !globalThis.telaAtual() || e.target !== controle.form) return;
                if (evento === 'click' && e.submitter !== controle) return;
                const botao = e.submitter;
                if (botao && (!regiao.contains(botao) || botao.type === 'image')) return;
                const metodo = botao?.hasAttribute('formmethod') ? botao.formMethod : globalThis.propriedadeDoForm(e.target, 'method');
                const url = botao?.hasAttribute('formaction') ? botao.formAction : globalThis.propriedadeDoForm(e.target, 'action');
                const tipo = botao?.hasAttribute('formenctype') ? botao.formEnctype : globalThis.propriedadeDoForm(e.target, 'enctype');
                const destino = botao?.hasAttribute('formtarget') ? botao.formTarget : globalThis.propriedadeDoForm(e.target, 'target');
                if (destino && destino.toLowerCase() !== '_self') return;
                if (metodo.toLowerCase() !== 'post' || !endpoint || url !== new URL(endpoint).href
                    || tipo !== 'application/x-www-form-urlencoded') return;
                const charset = (globalThis.propriedadeDoForm(e.target, 'acceptCharset') || document.characterSet).toLowerCase();
                if (charset !== 'utf-8') return;
                const params = new URLSearchParams();
                const normalizar = valor => valor.replace(/\r\n|\r|\n/g, '\r\n');
                for (const el of globalThis.propriedadeDoForm(e.target, 'elements')) {
                    if (!el.name || el.disabled || el.tagName === 'FIELDSET') continue;
                    if (!globalThis.controlesExibidos.includes(el) || el.type === 'password') return;
                    if (el.type === 'hidden' && (!permitidos.includes(el.name)
                        || globalThis.ocultosDaCaptura.get(el) !== el.value)) return;
                    if (el.type !== 'hidden' && !globalThis.exibidoNaRegiao(el)) return;
                    if (el.name === '_charset_' || el.hasAttribute('dirname')) return;
                    if (el.matches(':disabled') || el.type === 'reset' || el.type === 'button'
                        || (el.type === 'submit' && el !== botao)
                        || (['checkbox','radio'].includes(el.type) && !el.checked)) continue;
                    if (!el.matches('input,select,textarea,button') || ['file','image'].includes(el.type)) return;
                    const valores = el.options ? Array.from(el.selectedOptions).filter(
                        o => !o.matches(':disabled')).map(o => o.value) : [el.value];
                    for (const valor of valores) params.append(normalizar(el.name), normalizar(valor));
                }
                const corpo = params.toString();
                if (corpo.length > 65536) return;
                globalThis.cancelarObservador();
                setTimeout(() => {
                    globalThis.confirmacaoDaTela(JSON.stringify([chave, e.defaultPrevented ? null : corpo]));
                }, 0);
            };
            globalThis.cancelarObservador = () => {
                window.removeEventListener(evento, ouvir, true);
                window.removeEventListener('submit', enviar, true);
            };
            window.addEventListener(evento, ouvir, true);
            window.addEventListener('submit', enviar, true);
            return true;
        }"""
        args = json.dumps(["click" if acao == "clicar" else "keydown", chave, self.perfil.get("confirmarDesafio"), self.perfil.get("camposOcultosDesafio", [])])
        await self.no_mundo(ctx, "(" + configurar + ")(" + args + ")")
        if geracao is not self.geracao_pagina:
            raise ValueError("A Tela mudou")
        self.permissao_desafio = None
        self.interacao = (ctx, chave, geracao, asyncio.Event())
        return self.interacao

    async def concluir_gesto(self, gesto):
        if self.interacao is gesto:
            try:
                await asyncio.wait_for(gesto[3].wait(), 1)
            except TimeoutError:
                pass
            if self.interacao is gesto:
                self.interacao = None

    async def documento(self):
        arvore = await self.cdp.send("Page.getFrameTree")
        return arvore["frameTree"]["frame"]["loaderId"]

    async def visivel(self, chave):
        return await self.pagina.locator(self.perfil[chave]).first.is_visible()

    async def classificar(self):
        if origem(self.pagina.url) != self.origem:
            raise ValueError("origem")
        if (self.autenticando and urlsplit(self.pagina.url).path in self.caminhos_recusa
                and await self.visivel("recusado")):
            self.estado_novo("senha-invalida")
        elif await self.visivel("desafio"):
            self.autenticando = True
            self.sem_marcador_desde = None
            self.estado_novo("desafio")
        elif await self.visivel("autenticado") and not await self.visivel("senha"):
            if self.estado != "ativa":
                # O formulário que recebeu a senha nunca é manipulado pelo agente.
                outra = await self.contexto.new_page()
                self.confirmacao = outra
                try:
                    await outra.goto(self.perfil["inicio"], wait_until="domcontentloaded")
                    if origem(outra.url) != self.origem or not await outra.locator(self.perfil["autenticado"]).first.is_visible():
                        raise ValueError("sessao")
                    anterior = self.pagina
                    await self.observar(outra)
                    self.pagina = outra
                    await anterior.close()
                finally:
                    self.confirmacao = None
                    if outra != self.pagina:
                        await outra.close()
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
            except (BrowserError, ValueError, TimeoutError):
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
                # O documento que recebeu a senha pode desenhá-la em qualquer posição.
                # Só um documento distinto pode produzir uma imagem para a Tela.
                geracao = self.geracao_pagina
                documento = await self.documento()
                if not self.documento_do_login or documento == self.documento_do_login or geracao is self.geracao_login or geracao is not self.geracao_pagina:
                    return {"erro": "Use uma página de verificação separada no perfil deste sistema."}
                quadro = pagina.locator(self.perfil["desafio"]).first
                caixa = await quadro.bounding_box()
                if not caixa or caixa["width"] > 960 or caixa["height"] > 700:
                    return {"erro": "Confira a região do desafio no perfil."}
                if acao != "ver" and (not self.captura or self.captura[:2] != (geracao, p.get("captura"))):
                    return {"erro": "A Tela mudou. Abra a imagem atual e repita a ação."}
                if acao in ("clicar", "enter"):
                    foto = await self.foto_desafio(pagina, quadro)
                    if not secrets.compare_digest(hashlib.sha256(foto).digest(), self.captura[3]):
                        return {"erro": "A imagem do desafio mudou. Abra a captura atual."}
                if acao == "clicar":
                    if not (0 <= p["x"] < caixa["width"] and 0 <= p["y"] < caixa["height"]):
                        return {"erro": "Toque dentro da região do desafio."}
                    if not await quadro.is_enabled():
                        return {"erro": "O controle ainda está desabilitado."}
                    try:
                        gesto = await self.observar_gesto(acao, geracao)
                    except (ValueError, BrowserError):
                        return {"erro": "A Tela mudou. Abra a imagem atual."}
                    try:
                        await quadro.click(position={"x": p["x"], "y": p["y"]}, timeout=2000)
                    finally:
                        await self.concluir_gesto(gesto)
                elif acao in ("digitar", "enter"):
                    if not await quadro.evaluate("(el) => el.contains(document.activeElement)"):
                        return {"erro": "Selecione primeiro o campo do desafio."}
                    if acao == "digitar":
                        digitar = """(texto) => {
                            const el = document.activeElement;
                            if (!globalThis.telaAtual() || !globalThis.regiaoTela.contains(el)
                                || !el.matches('input:not([type]),input[type=text],input[type=tel],input[type=number],textarea')
                                || el.disabled || el.readOnly) return false;
                            if (typeof el.selectionStart === 'number') el.setRangeText(texto, el.selectionStart, el.selectionEnd, 'end');
                            else el.value += texto;
                            el.dispatchEvent(new Event('input', {bubbles:true}));
                            return true;
                        }"""
                        await self.no_mundo(self.captura[2], "(" + digitar + ")(" + json.dumps(p["texto"]) + ")")
                    else:
                        gesto = await self.observar_gesto(acao, geracao)
                        try:
                            await pagina.keyboard.press("Enter")
                        finally:
                            await self.concluir_gesto(gesto)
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
                    await quadro.scroll_into_view_if_needed()
                    ctx = await self.guardar_controles()
                    foto = await self.foto_desafio(pagina, quadro)
                    if geracao is not self.geracao_pagina:
                        return {"erro": "A Tela mudou. Abra a imagem atual."}
                    await self.no_mundo(ctx, "globalThis.telaAtual()")
                    self.captura = (geracao, secrets.token_hex(16), ctx, hashlib.sha256(foto).digest())
                    return {"estado": "desafio", "captura": self.captura[1], "imagem": base64.b64encode(foto).decode("ascii")}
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


async def servir():
    # A primeira linha vem exclusivamente do Web no host. Nenhum segredo em argv,
    # diretório persistente, variável de ambiente ou canal entregue ao agente.
    entrada = asyncio.StreamReader(limit=100000)
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(entrada), sys.stdin)
    inicio = json.loads(await entrada.readline())
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, chromium_sandbox=True,
            args=["--disable-dev-shm-usage", "--disable-quic"])
        permissoes = {}
        async def autorizar_envio():
            pedido = secrets.token_hex(16)
            resposta = asyncio.get_running_loop().create_future()
            permissoes[pedido] = resposta
            try:
                emitir({"pedirLogin": pedido})
                if not await asyncio.wait_for(resposta, 30):
                    raise ValueError("envio ocupado")
                return pedido
            except (ValueError, TimeoutError):
                emitir({"loginNaoEnviado": pedido})
                raise
            finally:
                permissoes.pop(pedido, None)
        s = Sessao(browser, inicio["perfil"], inicio["credencial"], autorizar_envio)
        vigia = asyncio.create_task(s.acompanhar())
        async def responder(p):
            try:
                resultado = await s.agir(p)
            except (BrowserError, ValueError, KeyError, TypeError, TimeoutError):
                resultado = {"erro": "A página mudou. Releia a sessão e confira o controle solicitado."}
            emitir({"resposta": p["numero"], **resultado})
        operacoes = set()
        try:
            while linha := await entrada.readline():
                p = json.loads(linha)
                if "permitirLogin" in p:
                    futuro = permissoes.get(p.get("pedido"))
                    if futuro and not futuro.done():
                        futuro.set_result(p["permitirLogin"] is True)
                elif len(operacoes) >= 2:
                    emitir({"resposta": p.get("numero"), "erro": "Aguarde a operação em andamento."})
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
