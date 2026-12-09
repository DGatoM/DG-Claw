// Bancada do painel com as rotas reais e um registro temporário. A ativação do container é substituída.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ajuda from '../web/test/ajuda.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const saida = process.argv[2];
const browser = await chromium.launch();
try {
  for (const width of [1440, 390]) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-empresa-'));
    for (const item of ['runner', 'cofre', 'config', 'home']) fs.mkdirSync(path.join(temp, item));
    if (process.getuid() === 0) fs.chownSync(path.join(temp, 'home'), 1001, 1001);
    const senha = crypto.randomUUID();
    const t = await ajuda.subirWeb({ senha, agentes: [
      { slug: 'admin', nome: 'Admin', agente_id: 'a0', runner: 'http://127.0.0.1:1' },
      { slug: 'teste', nome: 'Agente de teste', agente_id: 'a1', instancia: crypto.randomUUID(),
        runner: 'http://127.0.0.1:1', home_host: path.join(temp, 'home'), cofre_arquivo: path.join(temp, 'cofre/cofre.env') }],
    opcoesServidor: { publicDir: path.join(raiz, 'web/public'), ativarRecursosEmpresa: async () => {}, semSocketAdmin: true } });
    const protegida = 'http://localhost:' + t.porta;
    t.web.config.env.DGCLAW_EMPRESA_ORIGEM = protegida;
    t.web.config.env.DGCLAW_PAINEL_ORIGEM = 'http://127.0.0.1:' + t.porta;
    const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, baseURL: 'http://127.0.0.1:' + t.porta });
    try {
      const page = await ctx.newPage();
      const login = await ctx.request.post('/login', { data: { usuario: 'dono', senha }, headers: { Origin: 'http://127.0.0.1:' + t.porta } });
      assert.equal(login.status(), 200);
      const segundo = await ctx.request.post(protegida + '/login', { data: { usuario: 'dono', senha }, headers: { Origin: protegida } });
      assert.equal(segundo.status(), 200);
      assert.equal((await ctx.request.get(protegida + '/p/teste/')).status(), 404);
      assert.equal((await ctx.request.get('/api/v1/empresa')).status(), 403);
      await page.goto('/a/admin');
      if (width === 390) await page.locator('#btnMenu').click();
      const grupo = page.locator('#mlG-seguranca-b');
      if (await grupo.getAttribute('aria-expanded') !== 'true') await grupo.click();
      await page.getByRole('link', { name: 'Recursos da empresa', exact: true }).click();
      await page.waitForURL(protegida + '/empresa?agente=admin');
      await page.getByText('Nova skill', { exact: true }).waitFor({ state: 'attached' });
      await page.locator('#btnTutorial').click();
      assert.ok(await page.locator('details').evaluate(d => d.open));
      await page.getByText('Tutorial desta tela', { exact: true }).click();
      for (const input of await page.locator('[data-sensivel]').all()) {
        assert.equal(await input.evaluate(c => c.form.method), 'post');
      }
      const form = page.locator('#skill');
      await form.getByLabel('Identificador').fill('resumo');
      await form.getByLabel('Roteiro SKILL.md').fill('Primeira versão de teste');
      await form.getByRole('button', { name: 'Publicar versão' }).click();
      await page.waitForFunction(() => document.querySelector('#mensagem').textContent === 'Alteração aplicada.');
      await page.locator('#skills input[value=resumo]').check();
      await page.getByRole('button', { name: 'Salvar atribuição' }).click();
      await page.waitForFunction(() => document.querySelector('#efetivos').textContent.includes('resumo'));
      assert.equal(fs.readFileSync(path.join(temp, 'runner/biblioteca/resumo/SKILL.md'), 'utf8'), 'Primeira versão de teste');
      await page.locator('#skillEscolhida').selectOption('resumo');
      await page.waitForFunction(() => document.querySelector('[name=roteiro]').value.startsWith('Primeira'));
      await form.getByLabel('Roteiro SKILL.md').fill('Segunda versão de teste');
      await form.getByRole('button', { name: 'Publicar versão' }).click();
      await page.waitForFunction(() => document.querySelectorAll('#historico option').length === 2);
      assert.equal(fs.readFileSync(path.join(temp, 'runner/biblioteca/resumo/SKILL.md'), 'utf8'), 'Segunda versão de teste');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (saida) {
        fs.mkdirSync(saida, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(saida, 'empresa-' + width + '.png') });
      }
      await page.goto(protegida + '/a/admin');
      assert.equal(new URL(page.url()).origin, t.web.config.env.DGCLAW_PAINEL_ORIGEM);
      console.log(width + ' px: tutorial, publicação, atribuição, edição e largura aprovados.');
    } finally {
      await ctx.close();
      await t.fechar();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
} finally { await browser.close(); }
