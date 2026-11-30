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

    static Resultado conferir(String servidor) {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(EnderecoDgClaw.urlIdentificacao(servidor)).openConnection();
            con.setInstanceFollowRedirects(false); // um redirecionamento levaria a outro servidor que a pessoa não digitou
            con.setConnectTimeout(8000);
            con.setReadTimeout(8000);
            con.setUseCaches(false);
            con.setRequestProperty("Accept", "application/json");
            con.setRequestProperty("User-Agent", "DGClaw-App-Android");
            int status = con.getResponseCode();
            if (status == 404) return new Resultado("Esse endereço respondeu, mas não parece ser um DG Claw. Confira o endereço, ou se o seu DG Claw está atualizado.", true);
            if (status != 200) return new Resultado("Esse endereço respondeu com o código " + status + ", e não como um DG Claw. Confira o endereço.", false);
            String corpo = ler(con.getInputStream());
            if (!EnderecoDgClaw.corpoEhDgClaw(corpo)) return new Resultado("Esse endereço respondeu, mas não parece ser um DG Claw. Confira o endereço.", true);
            return new Resultado(null, false);
        } catch (UnknownHostException e) {
            return new Resultado("Não encontrei esse endereço. Confira se digitou certo e se o celular está com internet.", false);
        } catch (SocketTimeoutException e) {
            return new Resultado("O endereço demorou demais para responder. Confira a internet do celular e tente de novo.", false);
        } catch (SSLException e) {
            return new Resultado("O certificado de segurança desse endereço não é válido, por isso o app não abre. Confira o endereço.", false);
        } catch (IOException e) {
            return new Resultado("Não consegui falar com esse endereço (" + e.getClass().getSimpleName() + "). Confira a internet do celular e o endereço.", false);
        } finally {
            if (con != null) con.disconnect();
        }
    }

    private static String ler(InputStream in) throws IOException {
        try (InputStream entrada = in) {
            ByteArrayOutputStream saida = new ByteArrayOutputStream();
            byte[] buf = new byte[256];
            int n;
            while ((n = entrada.read(buf)) > 0) {
                saida.write(buf, 0, n);
                if (saida.size() > TETO_BYTES) return "";
            }
            return new String(saida.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
