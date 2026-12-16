package ai.cpdf.dgclaw;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Normaliza o que a pessoa digitou ("Claw.Empresa.com.br", "https://claw.empresa.com.br/painel") para o nome do
 * servidor ("claw.empresa.com.br"). Classe pura, sem Android, para poder ser testada com o Java comum.
 * O app só abre endereços https de um nome de domínio: nada de IP, porta, usuário na frente ou caminho.
 */
public final class EnderecoDgClaw {
    private EnderecoDgClaw() { }

    /** Motivo de recusa, em português, mostrado na tela. */
    public static final class Recusa extends Exception {
        public Recusa(String motivo) { super(motivo); }
    }

    private static final Pattern ROTULO = Pattern.compile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$");
    private static final Pattern SO_NUMEROS = Pattern.compile("^[0-9]+$");

    /** Devolve o nome do servidor em minúsculas, ou lança {@link Recusa} com o que a pessoa deve corrigir. */
    public static String normalizar(String digitado) throws Recusa {
        if (digitado == null) throw new Recusa("Digite o endereço do seu DG Claw, por exemplo claw.suaempresa.com.br.");
        // Sem truncar em silêncio: entrada absurda é recusada inteira; o limite de 253 vale para o nome já extraído.
        if (digitado.length() > 2048) throw new Recusa("Esse endereço é comprido demais. Confira se digitou certo.");
        String s = digitado.trim().toLowerCase(Locale.ROOT);
        if (s.isEmpty()) throw new Recusa("Digite o endereço do seu DG Claw, por exemplo claw.suaempresa.com.br.");
        if (s.startsWith("https://")) s = s.substring(8);
        else if (s.startsWith("http://")) s = s.substring(7);
        else if (s.contains("://")) throw new Recusa("Só endereços https são aceitos. Digite apenas o nome do site, como claw.suaempresa.com.br.");
        // Só o nome do servidor interessa: o que vier depois de / ? ou # é descartado.
        int corte = s.length();
        for (char c : new char[] {'/', '?', '#'}) {
            int i = s.indexOf(c);
            if (i >= 0 && i < corte) corte = i;
        }
        s = s.substring(0, corte);
        if (s.contains("@")) throw new Recusa("O endereço não pode ter usuário nem senha na frente. Digite só o nome do site.");
        if (s.contains(":")) throw new Recusa("O endereço não pode ter porta. Digite só o nome do site, como claw.suaempresa.com.br.");
        while (s.endsWith(".")) s = s.substring(0, s.length() - 1);
        if (s.isEmpty()) throw new Recusa("Digite o endereço do seu DG Claw, por exemplo claw.suaempresa.com.br.");
        // Só ASCII. A conversão de nome com acento do Java (IDNA 2003) difere da do navegador (UTS 46) em alguns
        // caracteres e poderia levar o app a um servidor diferente do que a pessoa abre no Chrome. Quem tem domínio
        // com acento digita a forma com xn-- (a que o navegador mostra ao copiar o endereço).
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) > 0x7e || s.charAt(i) < 0x21) {
                throw new Recusa("Esse endereço tem espaço, acento ou caractere que um site não pode ter. Se o seu domínio tem acento, digite a forma com xn-- que o navegador mostra ao copiar o endereço.");
            }
        }
        String ascii = s;
        if (ascii.length() > 253) throw new Recusa("Esse endereço é comprido demais. Confira se digitou certo.");
        String[] rotulos = ascii.split("\\.", -1);
        if (rotulos.length < 2) throw new Recusa("Falta o final do endereço (como .com.br). Digite o endereço completo, por exemplo claw.suaempresa.com.br.");
        for (String r : rotulos) {
            if (!ROTULO.matcher(r).matches()) throw new Recusa("Esse endereço tem caracteres que um site não pode ter. Confira se digitou certo.");
        }
        // O navegador trata como endereço numérico (IPv4) um nome cujo último rótulo é só dígitos ou começa com 0x.
        if (SO_NUMEROS.matcher(rotulos[rotulos.length - 1]).matches() || rotulos[rotulos.length - 1].startsWith("0x")) {
            throw new Recusa("Endereço numérico (IP) não é aceito. Use o nome do site, como claw.suaempresa.com.br.");
        }
        return ascii;
    }

    /** Endereço que o app abre: sempre https, na raiz do servidor. */
    public static String urlInicial(String servidor) {
        return "https://" + servidor + "/";
    }

    /** Endereço público que responde "aqui tem um DG Claw". */
    public static String urlIdentificacao(String servidor) {
        return "https://" + servidor + "/.well-known/dgclaw.json";
    }

    private static final Pattern CORPO_IDENTIFICACAO =
            Pattern.compile("^\\s*\\{\\s*\"produto\"\\s*:\\s*\"dgclaw\"\\s*,\\s*\"identificacao\"\\s*:\\s*1\\s*\\}\\s*$");

    /** Confere o corpo da resposta de identificação: tem de ser exatamente o objeto {"produto":"dgclaw","identificacao":1}. */
    public static boolean corpoEhDgClaw(String corpo) {
        if (corpo == null || corpo.length() > 1024) return false;
        return CORPO_IDENTIFICACAO.matcher(corpo).matches();
    }
}
