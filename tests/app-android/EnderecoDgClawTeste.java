import ai.cpdf.dgclaw.EnderecoDgClaw;

/** Teste da normalização do endereço do app Android (Java comum, sem Android). Sai com 1 se algo falhar. */
public class EnderecoDgClawTeste {
    static int falhas = 0;

    static void aceita(String entrada, String esperado) {
        try {
            String r = EnderecoDgClaw.normalizar(entrada);
            if (!esperado.equals(r)) { falhas++; System.out.println("  FALHOU: '" + entrada + "' deu '" + r + "', esperado '" + esperado + "'"); }
            else System.out.println("  ok     '" + entrada + "' -> " + r);
        } catch (EnderecoDgClaw.Recusa e) {
            falhas++; System.out.println("  FALHOU: '" + entrada + "' foi recusado: " + e.getMessage());
        }
    }

    static void recusa(String entrada) {
        try {
            String r = EnderecoDgClaw.normalizar(entrada);
            falhas++; System.out.println("  FALHOU: '" + entrada + "' devia ser recusado e deu '" + r + "'");
        } catch (EnderecoDgClaw.Recusa e) {
            if (e.getMessage() == null || e.getMessage().isEmpty()) { falhas++; System.out.println("  FALHOU: recusa sem motivo para '" + entrada + "'"); }
            else System.out.println("  ok     '" + entrada + "' recusado: " + e.getMessage());
        }
    }

    static void confere(boolean cond, String nome) {
        if (cond) System.out.println("  ok     " + nome); else { falhas++; System.out.println("  FALHOU " + nome); }
    }

    public static void main(String[] a) {
        aceita("claw.empresa.com.br", "claw.empresa.com.br");
        aceita("  Claw.Empresa.COM.br  ", "claw.empresa.com.br");
        aceita("https://claw.empresa.com.br", "claw.empresa.com.br");
        aceita("HTTPS://claw.empresa.com.br/painel/login?x=1#a", "claw.empresa.com.br");
        aceita("http://claw.empresa.com.br/", "claw.empresa.com.br");
        aceita("claw.empresa.com.br.", "claw.empresa.com.br");
        aceita("meu-claw.exemplo.com", "meu-claw.exemplo.com");
        aceita("claw.exemplo.com.br?a=b", "claw.exemplo.com.br");
        aceita("xn--clw-nla.exemplo.com.br", "xn--clw-nla.exemplo.com.br");

        recusa(null);
        recusa("");
        recusa("   ");
        recusa("localhost");
        recusa("claw");
        recusa("192.168.0.10");
        recusa("10.0.0.1");
        recusa("claw.empresa.com.br:8300");
        recusa("https://usuario:senha@claw.empresa.com.br");
        recusa("usuario@claw.empresa.com.br");
        recusa("ftp://claw.empresa.com.br");
        recusa("javascript://claw.empresa.com.br");
        recusa("-claw.empresa.com.br");
        recusa("claw-.empresa.com.br");
        recusa("claw..empresa.com.br");
        recusa("claw empresa.com.br");
        recusa("claw_empresa.com.br");
        recusa(".com.br");
        recusa("/claw.empresa.com.br");
        recusa("https://");
        recusa("a".repeat(64) + ".com.br");
        recusa(("a".repeat(60) + ".").repeat(5) + "com");
        recusa("https://claw.empresa.com.br\\@outro.com");
        recusa("[::1]");
        recusa("https://" + ("a".repeat(60) + ".").repeat(4) + "a".repeat(10) + ".com.br");
        recusa("x".repeat(3000));
        aceita("https://" + ("a".repeat(50) + ".").repeat(4) + "com", ("a".repeat(50) + ".").repeat(4) + "com");
        recusa("claw.exemplo.0x7f");
        recusa("1.2.3.0x4");
        recusa("0x7f.1");
        recusa("clãw.exemplo.com.br");
        recusa("faß.de");
        recusa("claw\u200b.exemplo.com.br");

        confere("https://claw.empresa.com.br/".equals(EnderecoDgClaw.urlInicial("claw.empresa.com.br")), "urlInicial é https na raiz");
        confere("https://claw.empresa.com.br/.well-known/dgclaw.json".equals(EnderecoDgClaw.urlIdentificacao("claw.empresa.com.br")), "urlIdentificacao");
        confere(EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"dgclaw\",\"identificacao\":1}"), "corpo de identificação válido");
        confere(EnderecoDgClaw.corpoEhDgClaw(" { \"produto\" : \"dgclaw\" , \"identificacao\" : 1 } "), "corpo válido com espaços");
        confere(!EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"outro\",\"identificacao\":1}"), "outro produto recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"dgclaw\"}"), "sem identificacao recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"dgclaw\",\"identificacao\":1.5}"), "identificacao 1.5 recusada");
        confere(!EnderecoDgClaw.corpoEhDgClaw("<html>{\"produto\":\"dgclaw\"}{\"identificacao\":1}</html>"), "html com os dois trechos recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"dgclaw\",\"identificacao\":12}"), "identificacao 12 recusada");
        confere(!EnderecoDgClaw.corpoEhDgClaw("{\"produto\":\"dgclaw\",\"identificacao\":1,\"x\":2}"), "campo extra recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw("<html>dgclaw</html>"), "html recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw(null), "null recusado");
        confere(!EnderecoDgClaw.corpoEhDgClaw("x".repeat(2000)), "corpo grande demais recusado");

        System.out.println(falhas == 0 ? "\napp-android: tudo certo" : "\napp-android: " + falhas + " falha(s)");
        System.exit(falhas == 0 ? 0 : 1);
    }
}
