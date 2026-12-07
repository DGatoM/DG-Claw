# Erros conhecidos do DG Claw

Registro curto dos erros que já foram resolvidos, para não serem investigados de novo.
Antes de corrigir um erro, procure o sintoma aqui (`grep -i "<trecho da mensagem>" docs/ERROS.md`).
Depois de resolver, acrescente uma entrada no topo.

Formato: `### AAAA-MM-DD - <sintoma curto>` + Sintoma / Causa / Correção / Regra.

---

### 2026-12-07 - Rotina injetada fica parada na caixa de entrada sem enviar
- **Sintoma:** o journal do timer da rotina diz `[dgclaw-inject] injetado em /dev/pts/N (pid P)`,
  mas o turno não começa. O texto fica escrito na caixa do Claude Code e só é enviado quando a
  injeção seguinte, no mesmo pts, dá Enter (no caso observado, a rotina das 07:00, com cerca de
  1.100 caracteres e `--require-idle`, só saiu às 08:30). Intermitente: três vezes em quatro semanas.
- **Causa:** no modo tiocsti, `scripts/_lib/inject.py` digitava o texto inteiro por TIOCSTI,
  esperava 1 s fixo e mandava um único `\r`. Com texto longo, o TUI trata a rajada como colagem e
  às vezes ainda está processando quando o `\r` chega, e o Enter se perde. Nada conferia se a
  mensagem tinha saído, então o log dizia "injetado" mesmo assim.
- **Correção:** a espera antes do Enter passou a ser proporcional ao tamanho do texto
  (`espera_antes_do_enter`: 1 s + 2 s a cada 1.000 bytes, teto de 8 s). Depois do Enter,
  `enter_conferido` lê o transcript vivo (`live_transcript`) por até 5 s
  (`DGCLAW_INJECT_CONFIRM_SEC`, de 0,1 a 30 s) procurando a linha do usuário com o próprio texto.
  Só repete o Enter (no máximo duas vezes) quando o transcript ficou totalmente parado; conversa
  alheia, arquivo trocado ou erro de leitura encerram sem repetir, para não mandar outra coisa.
  Se os três Enters não aparecem, sai com o código 6 (envio não confirmado) em vez de dizer
  "injetado". A leitura é incremental e com teto, e só abre arquivo regular (sem atalho e sem
  travar em FIFO). No tmux, antes de repetir, confere na tela que o texto ainda está na caixa.
  Teste: `scripts/_lib/test_inject_enter.py`.
- **Regra:** toda injeção de teclado numa sessão viva confere o efeito no transcript antes de
  dizer que entregou. Espera fixa entre digitar e dar Enter não serve para texto de tamanho
  variável.
