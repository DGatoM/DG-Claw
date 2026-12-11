# QA do modo Resultados

## O que foi exercitado

Em 11/12/2026, o Chromium abriu o DG Claw Web do branch em um ambiente temporário, com o servidor HTTP e os arquivos de interface do produto. A conta, o agente e a conversa da oficina eram fictícios. O runner de teste registrou o texto que a interface enviou. O teste usou login no formulário e cliques no painel.

| Ação | Computador, 1440 × 900 | Celular, 390 × 844 |
| --- | --- | --- |
| Abrir a prancheta e conferir um resultado e uma pergunta, sem a mensagem de andamento | Passou | Passou |
| Conferir as duas bordas de 3 px e abrir o dia anterior | Passou | Passou |
| Voltar com Esc e tocar em uma pergunta para destacar a mensagem e retirar seu aviso | Passou | Passou |
| Responder pela seta e conferir no runner a citação seguida do texto digitado | Passou | Passou |
| Abrir no balão enviado a citação recebida pelo servidor e voltar à mensagem | Passou | Passou |
| Marcar uma mensagem pela API e ver a borda aparecer pela conexão ao vivo | Passou | Passou |
| Ligar o modo escondido e conferir que tanto a lista quanto a barra de resposta protegem o conteúdo | Passou | Passou |
| Desligar os avisos nas configurações e recarregar, com a prancheta disponível | Passou | Passou |
| Abrir um aviso individual com o resumo na tela e voltar à conversa | Passou | Passou |
| Tentar citar uma mensagem em quarentena, escolher “Enviar sem citação” e conferir o texto recebido | Passou | Passou |
| Abrir um visual do dia anterior em tela cheia, usar Esc para voltar à lista e Esc para voltar à conversa | Passou | Passou |
| Abrir o Acervo sobre a lista do dia anterior e fechar com Esc sem perder o dia | Passou | Passou |
| Conferir a largura das telas e os erros de JavaScript durante o uso | Sem rolagem horizontal ou erro | Sem rolagem horizontal ou erro |

O [guia ilustrado dos alunos](../../docs/modo-resultados/README.md) mostra o painel desse teste.

## Testes automatizados do recurso

Os 66 testes de resultados, alertas, conversa, transcript, mídia e cache passaram. Entre os casos de regressão estão respostas “sim” simultâneas para perguntas diferentes, a confirmação de uma resposta cujo texto foi anonimizado e o bloqueio de um download arquivado após a troca de política ou instância. O runner passou no typecheck e no build.

## Suíte completa

O comando `bash tests/rodar.sh` terminou com código 0 nas 31 baterias, incluindo 174 casos do instalador e 1.971 testes Web. Foi executado em um namespace de montagem privado, que ocultou o runner já instalado na VPS para reproduzir o caso de instalação do zero. A suíte usou quatro CPUs e o painel de testes carregou suas dependências locais.

O runner registrou 743 testes aprovados e um caso opcional que precisa de Bun. A bateria oficial de hooks foi repetida com Bun e seus 51 testes passaram, incluindo o caso opcional. O bloco de provedores do painel foi repetido com os dois valores fictícios usados pela CI e terminou com “TUDO CERTO”.

Na primeira execução, o caso de CLI que esperava a ausência do runner encontrou a instalação da VPS e quatro cenários do runner ultrapassaram seus prazos. Todos passaram na execução completa isolada, com os testes originais. O lint terminou sem erros e com 24 avisos.

## Instalação como aluno

**Pendente.** O teste local usou um runner simulado. A instalação do zero conforme a aula, o login de uma conta de teste separada e o uso dos motores reais na KVM 8 dependem da disponibilização dessa conta pelo responsável. A KVM 8 ficou intacta.

## Roteiro geral de navegação

O roteiro `qa/roteiro-navegacao.mjs` parou em 1440 px ao esperar a classe `abre` no menu lateral. Esse estado identifica a gaveta do celular. Repetido com a mesma versão do Playwright e do Chromium sobre a base `9e45bc87`, o roteiro parou na mesma verificação. O teste de navegador acima abriu o menu pelo estado observado em cada largura.


## Revisão de segurança e credenciais

A busca no diff e nos commits desde `9e45bc87` cobriu chaves privadas, tokens, senhas, IPs privados, endereços de e-mail, telefones, nomes internos e arquivos de ambiente. As ocorrências de rede e e-mail foram classificadas no código de teste. O runner usa loopback. Um exemplo antigo de e-mail foi substituído pelo domínio reservado `example.org`. A autoria dos commits usa endereços noreply do GitHub. Os prints mostram somente a conversa fictícia da oficina. Gitleaks e TruffleHog estavam indisponíveis nesta máquina.

O parecer independente do Codex para o código em `fcdcafc5` foi **LIMPO**. As rodadas de revisão levaram a correções no isolamento entre agentes recriados, na consulta às permissões, na proteção de conteúdo anonimizado, nas citações da quarentena e na identificação dos avisos. O teste de regressão conferiu que uma nova instância com o mesmo nome começa sem acesso aos resultados da anterior.
