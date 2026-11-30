package ai.cpdf.dgclaw;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.SSLException;

/** Pergunta ao servidor digitado se ali tem um DG Claw. Bloqueia: chame fora da thread da tela. */
final class Identificacao {
    private Identificacao() { }

    /**
     * Resultado: {@code erro == null} quer dizer que é um DG Claw. {@code naoEhDgClaw} só é verdadeiro quando o servidor
     * respondeu e disse que ali não há (mais) um DG Claw; falta de internet e erro do servidor não contam.
     */
    static final class Resultado {
        final String erro;
        final boolean naoEhDgClaw;
        Resultado(String erro, boolean naoEhDgClaw) { this.erro = erro; this.naoEhDgClaw = naoEhDgClaw; }
    }

    private static final int TETO_BYTES = 1024;
    private static final long PRAZO_TOTAL_MS = 15000;

    /** Uma consulta em andamento: permite cancelar de outra thread (ao sair da tela). */
    static final class Consulta {
        private volatile HttpURLConnection con;
        private volatile boolean cancelada;
        private volatile boolean venceu;
        void cancelar() {
            cancelada = true;
            HttpURLConnection c = con;
            if (c != null) c.disconnect();
        }
        void vencer() {
            venceu = true;
            HttpURLConnection c = con;
            if (c != null) c.disconnect();
        }
        boolean cancelada() { return cancelada; }
    }

    static Resultado conferir(String servidor, Consulta consulta) {
        final long inicio = System.nanoTime();
        // Prazo total da consulta inteira (conexão, cabeçalhos e corpo): um vigia derruba a conexão se passar do prazo.
        final Thread vigia = new Thread(() -> {
            try { Thread.sleep(PRAZO_TOTAL_MS); consulta.vencer(); } catch (InterruptedException e) { /* consulta terminou antes */ }
        }, "dgclaw-prazo-endereco");
        vigia.setDaemon(true);
        vigia.start();
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(EnderecoDgClaw.urlIdentificacao(servidor)).openConnection();
            con.setInstanceFollowRedirects(false); // um redirecionamento levaria a outro servidor que a pessoa não digitou
            consulta.con = con;
            if (consulta.cancelada()) return new Resultado("Consulta cancelada.", false);
            con.setConnectTimeout(8000);
            con.setReadTimeout(8000);
            con.setUseCaches(false);
            con.setRequestProperty("Accept", "application/json");
            con.setRequestProperty("User-Agent", "DGClaw-App-Android");
            int status = con.getResponseCode();
            if (status == 404) return new Resultado("Esse endereço respondeu, mas não parece ser um DG Claw. Confira o endereço, ou se o seu DG Claw está atualizado.", true);
            if (status != 200) return new Resultado("Esse endereço respondeu com o código " + status + ", e não como um DG Claw. Confira o endereço.", false);
            String corpo = ler(con.getInputStream(), inicio);
            if (!EnderecoDgClaw.corpoEhDgClaw(corpo)) return new Resultado("Esse endereço respondeu, mas não parece ser um DG Claw. Confira o endereço.", true);
            return new Resultado(null, false);
        } catch (IOException e) {
            if (consulta.venceu) return new Resultado("O endereço demorou demais para responder. Confira a internet do celular e tente de novo.", false);
            if (e instanceof UnknownHostException) return new Resultado("Não encontrei esse endereço. Confira se digitou certo e se o celular está com internet.", false);
            if (e instanceof SocketTimeoutException) return new Resultado("O endereço demorou demais para responder. Confira a internet do celular e tente de novo.", false);
            if (e instanceof SSLException) return new Resultado("O certificado de segurança desse endereço não é válido, por isso o app não abre. Confira o endereço.", false);
            return new Resultado("Não consegui falar com esse endereço (" + e.getClass().getSimpleName() + "). Confira a internet do celular e o endereço.", false);
        } finally {
            vigia.interrupt();
            if (con != null) con.disconnect();
        }
    }

    private static String ler(InputStream in, long inicio) throws IOException {
        try (InputStream entrada = in) {
            ByteArrayOutputStream saida = new ByteArrayOutputStream();
            byte[] buf = new byte[256];
            int n;
            while ((n = entrada.read(buf)) > 0) {
                if ((System.nanoTime() - inicio) / 1_000_000 > PRAZO_TOTAL_MS) throw new SocketTimeoutException("prazo total");
                saida.write(buf, 0, n);
                if (saida.size() > TETO_BYTES) return "";
            }
            return new String(saida.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
