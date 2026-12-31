#!/usr/bin/env bash
# Os avisos que a plataforma digita no terminal do Admin: cada um numa linha de ate 256 caracteres (acima disso o runner
# cola em pedacos), sem emoji, apontando para uma secao de docs/AVISOS-AO-ADMIN.md. Gera todos com os valores mais longos.
#
# Uso: bash tests/avisos-admin/rodar.sh
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$AQUI/../.." && pwd)"
for c in node python3 jq; do
    command -v "$c" >/dev/null || { echo "avisos-admin: falta o $c no PATH; instale e rode de novo." >&2; exit 1; }
done

TMP="$(mktemp -d)" || { echo "avisos-admin: nao criei a pasta temporaria; confira o TMPDIR." >&2; exit 1; }
trap 'rm -rf "$TMP"' EXIT
SAIDA="$TMP/recados.jsonl"
: >"$SAIDA"

# --- 1. ronda
PYTHONDONTWRITEBYTECODE=1 python3 - "$REPO" >>"$SAIDA" <<'PY' || { echo "avisos-admin: nao gerei os recados da ronda (erro acima)." >&2; exit 1; }
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("ronda", sys.argv[1] + "/seguranca/ronda/ronda.py")
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
novos = [{"estado": r.ESTADO_ATUALIZACAO}] * 9999
achado = "A" * 61
for nome, texto in [
    ("ronda", r.texto_recado(novos[:80], True, "20261222T070000Z", 9999)),
    ("ronda, total de 5 digitos", r.texto_recado(novos[:80], True, "20261222T070000Z", 10000)),
    ("desfazer, o mais longo", r.texto_recado_desfazer_falhou(achado, "R" * 121 + ".json")),
    ("desfazer, registro real", r.texto_recado_desfazer_falhou("UBUNTU-CVE-2026-98432", "2026-10-31-UBUNTU-CVE-2026-98432-100000.json")),
    ("corte", r.texto_recado_corte_inconsistente()),
    ("vigia", r.texto_recado_vigia("23:59")),
    ("vigia economico", r.texto_recado_vigia_economico("23:59", "23:59")),
]:
    print(json.dumps({"nome": nome, "texto": texto}))
PY

# --- 2 e 3. checar-atualizacao e checar-boletins: o script sem a chamada principal, para pedir so o texto do recado
cat >"$TMP/mjs.mjs" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [repo, tmp] = process.argv.slice(2);
async function carrega(nome) {
  const fonte = fs.readFileSync(path.join(repo, 'scripts', nome), 'utf8');
  const corte = fonte.lastIndexOf('\ntry {\n  await principal();');
  if (corte < 0) throw new Error(`não achei a chamada principal em scripts/${nome}; ajuste o tests/avisos-admin`);
  const corpo = fonte.slice(0, corte).replace(/^#!.*\n/, '')
    // o caminho do clone entra como literal JSON: apostrofo ou outro caractere especial nele nao vira codigo
    .replace(/'\.\/([\w.-]+)'/g, (_, f) => JSON.stringify(pathToFileURL(path.join(repo, 'scripts', f)).href))
    .replace(/require\('\.\.\/([\w./-]+)'\)/g, (_, f) => `require(${JSON.stringify(path.join(repo, f))})`);
  const arq = path.join(tmp, nome);
  fs.writeFileSync(arq, `${corpo}\nexport { textoDoRecado };\n`);
  return (await import(arq)).textoDoRecado;
}
const sai = (nome, texto) => console.log(JSON.stringify({ nome, texto: texto ?? '' }));

const atualizacao = await carrega('checar-atualizacao.mjs');
const estado = (vi, vp, locais, ci = 'a'.repeat(40), cp = 'b'.repeat(40)) => ({
  instalado: { commit: ci, versao: vi }, publicado: { commit: cp, versao: vp }, commits_a_frente: 999999, personalizacoes_locais: locais,
});
sai('atualizacao, o mais longo', atualizacao(estado('v'.repeat(40), '9999.9999.9999.9999', 999999)));
sai('atualizacao, commits quase iguais', atualizacao(estado('1.0.0', '1.0.0', 999999, `${'0'.repeat(39)}1`, `${'0'.repeat(39)}2`)));
sai('atualizacao, sem numero de versao', atualizacao(estado(null, null, 999999)));

const boletim = await carrega('checar-boletins.mjs');
for (const acao of ['atualizar-dgclaw', 'atualizar-sistema', 'parar-servico', 'aguardar']) {
  for (const id of ['A'.repeat(61), 'GHSA-aaaa-bbbb-cccc']) {
    const texto = boletim({ id, severidade: 'desconhecida', acao });
    if (!texto?.includes(id)) throw new Error(`boletim ${acao}: o id de ${id.length} caracteres não saiu inteiro`);
    sai(`boletim ${acao} ${id.length}`, texto);
  }
  const um = boletim({ id: `${'A'.repeat(60)}1`, severidade: 'desconhecida', acao });
  const outro = boletim({ id: `${'A'.repeat(60)}2`, severidade: 'desconhecida', acao });
  if (um === outro) throw new Error(`boletim ${acao}: dois ids diferentes geraram o mesmo recado`);
}

// --- 6. pedido automático do Web
const { createRequire } = await import('node:module');
const require = createRequire(path.join(repo, 'web', 'lib', 'x.js'));
const { criarIntegracoesVigia } = require('./integracoes-vigia');
const catalogo = JSON.parse(fs.readFileSync(path.join(repo, 'templates/integracoes/catalogo.json'), 'utf8')).integracoes;
const maiorId = Object.keys(catalogo).sort((a, b) => b.length - a.length)[0];
for (const [nome, slug, integracao, filtro] of [['catálogo', 'a'.repeat(32), maiorId], ['própria', 'a'.repeat(32), 'z'.repeat(32)], ['slug curto', 'luna', maiorId], ['filtro que expande', 'luna', maiorId, (_s, t) => t.repeat(20)]]) {
  const dataDir = fs.mkdtempSync(path.join(tmp, 'vigia-'));
  fs.mkdirSync(path.join(dataDir, 'integracoes'));
  fs.writeFileSync(path.join(dataDir, 'integracoes', 'automatico.json'), JSON.stringify({ ligado: true, envios: [] }));
  const T0 = Date.parse('2026-12-22T12:00:00Z');
  const quando = new Date(T0).toISOString();
  let texto = '';
  const v = criarIntegracoesVigia({
    dataDir, filtro, agora: () => T0, log: () => {},
    registro: { estado: () => ({ ok: true, agentes: [{ slug: 'admin', tipo: 'admin' }, { slug, tipo: 'agente', home_host: '/x' }] }) },
    runner: { input: async (_a, corpo) => { texto = corpo.text; return { ok: true }; } },
    leitura: { lerEstado: () => ({ medido: true, itens: [{ id: integracao, estado: 'vermelho', ultimoEvento: quando, ultimaTentativaReal: quando, ultimaFalhaResultado: 'credencial_recusada' }] }) },
  });
  await v.reavaliar(T0);
  sai(`integracoes, ${nome}`, texto);
}

// --- 7. agente travado (watchdog e sentinela)
const { criarAvisoTravamento } = require('./aviso-travamento');
const passos = ['reiniciado', 'sessao_nova', 'voltou', 'desistiu'];
const acoes = [
  ...['tempo', 'memoria', 'outro'].map((motivo) => ({ tipo: 'processo-encerrado', ferramenta: 'x', motivo })),
  { tipo: 'processo-encerrado', ferramenta: 'soffice.bin', motivo: 'memoria' },
  { tipo: 'memoria-sufocada' },
];
for (const [nome, slug, filtro] of [['slug longo', 'a'.repeat(32)], ['filtro que expande', 'luna', (_s, t) => t.repeat(20)]]) {
  const dataDir = fs.mkdtempSync(path.join(tmp, 'travado-'));
  fs.mkdirSync(path.join(dataDir, 'sentinela'));
  let escada = null;
  let textos = [];
  let t = Date.parse('2026-12-22T12:00:00Z');
  const v = criarAvisoTravamento({
    dataDir, filtro, agora: () => t, log: () => {},
    lerArquivo: () => (escada ? { estado: 'ok', texto: JSON.stringify(escada) } : { estado: 'ausente' }),
    registro: { estado: () => ({ ok: true, agentes: [{ slug: 'admin', tipo: 'admin' }, { slug, tipo: 'agente', home_host: '/x' }] }) },
    runner: { input: async (_a, corpo) => { textos.push(corpo.text); return { ok: true }; } },
  });
  await v.verificar();
  for (const [i, passo] of passos.entries()) {
    escada = { passo, n: i + 1 };
    t += 25 * 3600 * 1000;
    await v.verificar();
  }
  // a primeira rodada, sem arquivo, já registrou a sentinela em n 0
  for (const [i, a] of acoes.entries()) {
    fs.writeFileSync(path.join(dataDir, 'sentinela', 'estado.json'), JSON.stringify({ ultimas_acoes: [{ ...a, slug, n: i + 1 }] }));
    t += 25 * 3600 * 1000;
    await v.verificar();
  }
  if (textos.length !== passos.length + acoes.length) throw new Error(`agente travado, ${nome}: saíram ${textos.length} recados`);
  textos.forEach((texto, i) => sai(`agente travado, ${nome} ${i}`, texto));
}
JS
node "$TMP/mjs.mjs" "$REPO" "$TMP" >>"$SAIDA" || { echo "avisos-admin: nao gerei os recados em JavaScript (erro acima)." >&2; exit 1; }

# --- 4. reiniciar-admin.sh, rodado de verdade com systemctl e curl falsos
mkdir "$TMP/stubs"
printf '#!/bin/sh\nexit 0\n' >"$TMP/stubs/systemctl"
cat >"$TMP/stubs/curl" <<'SH'
#!/bin/sh
case "$*" in
    */api/saude*) echo '{"agente":{"ptyVivo":true}}' ;;
    *) cat >"$CORPO"; printf '{"success":true,"data":{"enviado":true}}\n200' ;;
esac
SH
chmod +x "$TMP/stubs/systemctl" "$TMP/stubs/curl"
# sem os substitutos, o script reiniciaria o Admin de verdade desta maquina
[ "$(PATH="$TMP/stubs:$PATH" command -v systemctl) $(PATH="$TMP/stubs:$PATH" command -v curl)" = "$TMP/stubs/systemctl $TMP/stubs/curl" ] \
    || { echo "avisos-admin: os substitutos de systemctl e curl nao ficaram no PATH; parei antes de chamar o script." >&2; exit 1; }
echo token-de-teste >"$TMP/token"
for nome in atualizar voltar; do
    CORPO="$TMP/corpo.json" PATH="$TMP/stubs:$PATH" bash "$REPO/lib/reiniciar-admin.sh" \
        "/var/log/dgclaw/dgclaw-$nome-20261231-235959.resumo.txt" "$TMP/reiniciar.log" "$TMP/token" \
        || { echo "avisos-admin: o reiniciar-admin.sh falhou:" >&2; cat "$TMP/reiniciar.log" >&2; exit 1; }
    jq -c --arg n "terminou ($nome)" '{nome: $n, texto: .text}' "$TMP/corpo.json" >>"$SAIDA"
done

# caminho longo, com emoji ou com quebra de linha: o recado aponta para um arquivo proprio de cada aviso, com o caminho dentro (600)
declare -A usados=()
for caso in "longo:/var/log/dgclaw/$(printf 'x%.0s' $(seq 1 200)).resumo.txt" "longo de novo:/var/log/dgclaw/$(printf 'y%.0s' $(seq 1 200)).resumo.txt" \
    "emoji:/var/log/dgclaw/a😀.resumo.txt" "quebra de linha:/var/log/dgclaw/a"$'\n'"b.resumo.txt"; do
    nome="${caso%%:*}"; caminho="${caso#*:}"
    CORPO="$TMP/corpo.json" DGCLAW_RAIZ="$TMP/raiz" PATH="$TMP/stubs:$PATH" bash "$REPO/lib/reiniciar-admin.sh" "$caminho" "$TMP/reiniciar.log" "$TMP/token" \
        || { echo "avisos-admin: o reiniciar-admin.sh falhou com caminho $nome:" >&2; cat "$TMP/reiniciar.log" >&2; exit 1; }
    citado="$(jq -r .text "$TMP/corpo.json" | grep -o '/var/lib/dgclaw/resumo-atualizacao-[A-Za-z0-9]*\.txt')" \
        || { echo "avisos-admin: o recado com caminho $nome nao aponta para o arquivo" >&2; exit 1; }
    [ -z "${usados[$citado]:-}" ] || { echo "avisos-admin: dois avisos usaram o mesmo arquivo $citado" >&2; exit 1; }
    usados[$citado]="$caminho"
    jq -c --arg n "terminou (caminho $nome)" '{nome: $n, texto: .text}' "$TMP/corpo.json" >>"$SAIDA"
done
# sem lugar para gravar o caminho, o aviso sai mesmo assim
mkdir -p "$TMP/raiz2/var/lib" && : >"$TMP/raiz2/var/lib/dgclaw"
if ! CORPO="$TMP/corpo.json" DGCLAW_RAIZ="$TMP/raiz2" PATH="$TMP/stubs:$PATH" bash "$REPO/lib/reiniciar-admin.sh" "/var/log/dgclaw/a😀.resumo.txt" "$TMP/reiniciar.log" "$TMP/token" \
    || ! grep -q 'Caminho do resumo indisponível' "$TMP/corpo.json"; then
    echo "avisos-admin: sem lugar para gravar o caminho, o aviso nao saiu" >&2; cat "$TMP/reiniciar.log" >&2; exit 1
fi
jq -c '{nome: "terminou (sem caminho)", texto: .text}' "$TMP/corpo.json" >>"$SAIDA"
for citado in "${!usados[@]}"; do
    [ "$(cat "$TMP/raiz$citado") $(stat -c %a "$TMP/raiz$citado")" = "${usados[$citado]} 600" ] \
        || { echo "avisos-admin: $citado nao tem o caminho do proprio aviso com modo 600" >&2; exit 1; }
done

# --- 5. install.sh
boot="$(sed -n "s/.*--arg t '\(<plataforma recado=\"primeiro-boot\">.*<\/plataforma>\)'.*/\1/p" "$REPO/install.sh")"
jq -cn --arg t "$boot" '{nome: "primeiro boot", texto: $t}' >>"$SAIDA"

# --- 6. pedidos entre agentes: um recado por rotulo, pela funcao do Web, com o maior numero de pedido
node - "$REPO" >>"$SAIDA" <<'JS' || { echo "avisos-admin: nao gerei os recados dos pedidos entre agentes, ou os rotulos diferem da tabela de docs/AVISOS-AO-ADMIN.md (erro acima)." >&2; exit 1; }
const fs = require('node:fs');
const [repo] = process.argv.slice(2);
const { recadoAoAdmin, ROTULOS_ADMIN } = require(`${repo}/web/lib/repasses.js`);
const doc = fs.readFileSync(`${repo}/docs/AVISOS-AO-ADMIN.md`, 'utf8');
const secao = (doc.split(/^## pedido-entre-agentes$/m)[1] || '').split(/^## /m)[0];
const tabela = [...secao.matchAll(/^\| ([^|]+?) \|/gm)].map((m) => m[1]).filter((r) => r !== 'Rótulo' && !/^-+$/.test(r));
const usados = [...new Set(Object.values(ROTULOS_ADMIN))];
if (JSON.stringify([...usados].sort()) !== JSON.stringify([...tabela].sort())) {
  throw new Error(`rótulos do Web: ${usados.join(' | ')}\nrótulos do documento: ${tabela.join(' | ')}`);
}
for (const [evento, rotulo] of Object.entries(ROTULOS_ADMIN)) {
  console.log(JSON.stringify({ nome: `pedido entre agentes, ${rotulo}`, texto: recadoAoAdmin(999999999, evento) }));
}
JS

# --- conferencia
python3 - "$REPO" "$SAIDA" <<'PY'
import json, re, sys
repo, arq = sys.argv[1:]
doc = open(f"{repo}/docs/AVISOS-AO-ADMIN.md", encoding="utf-8").read()
secoes = set(re.findall(r"^## ([a-z0-9-]+)$", doc, re.M))
emoji = re.compile("[\U00002190-\U00002BFF\U0001F000-\U0001FAFF\uFE0F\u200D]")
falhas, vistos = [], set()
linhas = [json.loads(l) for l in open(arq, encoding="utf-8")]
for item in linhas:
    nome, texto = item["nome"], item["texto"]
    antes = len(falhas)
    tamanho = len(texto.encode("utf-16-le")) // 2
    m = re.fullmatch(r'<plataforma recado="([a-z0-9-]+)">([^<>\r\n\u2028\u2029]+)</plataforma>', texto)
    if tamanho > 256:
        falhas.append(f"{nome}: {tamanho} caracteres (limite 256)")
    if emoji.search(texto):
        falhas.append(f"{nome}: tem emoji")
    if not m:
        falhas.append(f"{nome}: envelope malformado ou com quebra de linha: {texto!r}")
    else:
        recado = m.group(1)
        vistos.add(recado)
        if recado not in secoes:
            falhas.append(f"{nome}: falta a seção '## {recado}' em docs/AVISOS-AO-ADMIN.md")
        fim = f"Siga a seção {recado} de /opt/dgclaw/app/docs/AVISOS-AO-ADMIN.md."
        if not m.group(2).startswith("Aviso da plataforma, não do dono. ") or not m.group(2).endswith(fim):
            falhas.append(f"{nome}: não começa dizendo que é da plataforma ou não termina apontando a seção")
    if len(falhas) == antes:
        print(f"  ok     {tamanho:3d}  {nome}")
# um recado novo nos arquivos que falam com o Admin precisa de seção no documento e de entrar nesta bancada
for f in ["seguranca/ronda/ronda.py", "scripts/checar-atualizacao.mjs", "scripts/checar-boletins.mjs", "lib/reiniciar-admin.sh",
          "install.sh", "web/lib/integracoes-vigia.js", "web/lib/aviso-travamento.js", "web/lib/repasses.js"]:
    fonte = open(f"{repo}/{f}", encoding="utf-8").read()
    for m in re.finditer(r"<plataforma recado=", fonte):
        n = re.match(r'\\?"([a-z0-9-]+)\\?"', fonte[m.end():])
        if not n or n.group(1) not in secoes or n.group(1) not in vistos:
            falhas.append(f"{f}: recado sem seção no documento ou fora desta bancada: {fonte[m.start():m.start() + 70]!r}")
for x in falhas:
    print(f"  FALHOU {x}")
print(f"{len(linhas)} recados, {len(falhas)} falha(s)")
sys.exit(1 if falhas else 0)
PY
