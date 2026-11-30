package ai.cpdf.dgclaw;

import android.content.Context;
import android.content.SharedPreferences;

/** Guarda o endereço do DG Claw da pessoa (só o nome do servidor), no armazenamento privado do app. */
final class Armazenamento {
    private Armazenamento() { }

    private static final String ARQUIVO = "dgclaw_app";
    private static final String CHAVE = "servidor";

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(ARQUIVO, Context.MODE_PRIVATE);
    }

    /** O servidor guardado, ou null se não há nenhum (ou se o que está guardado não passa mais na conferência). */
    static String ler(Context c) {
        String guardado = prefs(c).getString(CHAVE, null);
        if (guardado == null) return null;
        try {
            return EnderecoDgClaw.normalizar(guardado);
        } catch (EnderecoDgClaw.Recusa e) {
            return null;
        }
    }

    static void gravar(Context c, String servidor) {
        prefs(c).edit().putString(CHAVE, servidor).apply();
    }
}
