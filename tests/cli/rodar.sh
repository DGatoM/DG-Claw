#!/usr/bin/env bash
# Roda todos os testes da CLI e sai com erro se algum falhar.
set -uo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
falhou=0
for t in "$AQUI"/versao.sh "$AQUI"/backup.sh "$AQUI"/criar.sh "$AQUI"/validacao.sh "$AQUI"/gestao.sh "$AQUI"/ligar-parados.sh "$AQUI"/boot-autorizacao.sh "$AQUI"/boot-falhas.sh "$AQUI"/boot-partida.sh "$AQUI"/boot-r6.sh "$AQUI"/cofre.sh "$AQUI"/chave-api.sh "$AQUI"/tela.sh "$AQUI"/tela-diagnostico.sh "$AQUI"/inotify.sh "$AQUI"/dominio.sh "$AQUI"/proxy.sh "$AQUI"/api.sh "$AQUI"/recriar.sh "$AQUI"/assinatura.sh "$AQUI"/atualizar.sh "$AQUI"/aviso-atualizacao.sh "$AQUI"/personalizacoes.sh "$AQUI"/personalizacoes-assinadas.sh "$AQUI"/instalacao-remota.sh "$AQUI"/restricoes.sh "$AQUI"/restricoes-suporte.sh "$AQUI"/restricoes-consulta.sh "$AQUI"/restricoes-conta.sh "$AQUI"/restricoes-ligar.sh "$AQUI"/restricoes-gancho.sh "$AQUI"/restricoes-rotinas.sh "$AQUI"/rotinas-seguras.sh "$AQUI"/suporte.sh "$AQUI"/grupo-diario.sh "$AQUI"/colaborador.sh "$AQUI"/repasse.sh "$AQUI"/limites.sh "$AQUI"/smoke-entrega.sh "$AQUI"/youtube.sh "$AQUI"/relatorio-noturno.sh "$AQUI"/implantacao.sh "$AQUI"/sessao-leve.sh "$AQUI"/gravacao-casa.sh "$AQUI"/cards-codex.sh "$AQUI"/apps-web.sh; do
    printf '\n== %s\n' "$(basename "$t")"
    bash "$t" || falhou=1
done
if [ "$falhou" -ne 0 ]; then
    printf '\nHOUVE FALHAS nos testes da CLI.\n' >&2
    exit 1
fi
printf '\nTestes da CLI: tudo certo.\n'
