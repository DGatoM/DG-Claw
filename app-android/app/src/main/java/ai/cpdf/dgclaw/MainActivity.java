package ai.cpdf.dgclaw;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

import com.google.androidbrowserhelper.trusted.TwaLauncher;

/**
 * Tela única do app. Com um endereço guardado, abre o DG Claw dessa pessoa em Trusted Web Activity (tela cheia, sem
 * barra de endereço, desde que o servidor publique o selo em /.well-known/assetlinks.json). Sem endereço, ou quando a
 * pessoa pede para trocar (atalho do ícone), mostra a tela de primeiro uso.
 */
public class MainActivity extends Activity {
    static final String ACAO_TROCAR = "ai.cpdf.dgclaw.TROCAR_ENDERECO";
    private static final String ESTADO_TWA = "twa_iniciado";
    private static final int COR_TEMA = Color.parseColor("#2F9E5E");
    private static final int LARGURA_MAXIMA_DP = 480;
    /** Navegadores com Trusted Web Activity aceitos para abrir o painel, em ordem de preferência. O app nunca deixa a biblioteca escolher outro. */
    private static final String[] NAVEGADORES = {"com.android.chrome", "com.sec.android.app.sbrowser", "com.chrome.beta", "com.microsoft.emmx"};

    private TwaLauncher twaLauncher;
    private boolean twaIniciado;
    private boolean conferindo;
    private Identificacao.Consulta consultaAtual;

    private View raiz;
    private LinearLayout conteudo;
    private EditText campo;
    private TextView erro;
    private Button botao;
    private ProgressBar progresso;

    @Override
    protected void onCreate(Bundle estado) {
        super.onCreate(estado);
        // Voltou de um processo morto com o DG Claw já aberto por cima: não há o que mostrar, sai.
        if (estado != null && estado.getBoolean(ESTADO_TWA, false)) {
            twaIniciado = true;
            finish();
            return;
        }
        String servidor = Armazenamento.ler(this);
        boolean trocar = ACAO_TROCAR.equals(getIntent().getAction());
        if (servidor != null && !trocar) {
            // Endereço já guardado: confere de novo que ali ainda há um DG Claw (o dono pode ter desligado o app oficial
            // ou o endereço pode ter passado a outro servidor) antes de abrir.
            mostrarTela(servidor);
            conferirEAbrir(servidor, false);
        } else {
            mostrarTela(servidor);
        }
    }

    private void mostrarTela(String servidorAtual) {
        setContentView(R.layout.activity_endereco);
        raiz = findViewById(R.id.raiz);
        conteudo = findViewById(R.id.conteudo);
        campo = findViewById(R.id.campo_endereco);
        erro = findViewById(R.id.texto_erro);
        botao = findViewById(R.id.botao_continuar);
        progresso = findViewById(R.id.progresso);
        if (servidorAtual != null) campo.setText(servidorAtual);
        ajustarLargura();
        raiz.setOnApplyWindowInsetsListener((v, insets) -> {
            int embaixo = insets.getSystemWindowInsetBottom();
            if (Build.VERSION.SDK_INT >= 30) embaixo = Math.max(embaixo, insets.getInsets(WindowInsets.Type.ime()).bottom);
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), embaixo);
            return insets;
        });
        botao.setOnClickListener(v -> continuar());
        campo.setOnEditorActionListener((v, acao, ev) -> {
            if (acao == EditorInfo.IME_ACTION_GO) { continuar(); return true; }
            return false;
        });
    }

    /** Em tela larga (dobrável aberto, tablet, celular deitado) o formulário fica numa coluna centralizada. */
    private void ajustarLargura() {
        if (conteudo == null) return;
        int largura = getResources().getDisplayMetrics().widthPixels;
        int maxima = Math.round(LARGURA_MAXIMA_DP * getResources().getDisplayMetrics().density);
        conteudo.setLayoutParams(new FrameLayout.LayoutParams(Math.min(largura, maxima), FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));
    }

    @Override
    public void onConfigurationChanged(Configuration nova) {
        super.onConfigurationChanged(nova);
        ajustarLargura();
    }

    private void continuar() {
        if (conferindo) return;
        final String servidor;
        try {
            servidor = EnderecoDgClaw.normalizar(campo.getText().toString());
        } catch (EnderecoDgClaw.Recusa r) {
            mostrarErro(r.getMessage());
            return;
        }
        campo.setText(servidor);
        esconderTeclado();
        conferirEAbrir(servidor, true);
    }

    /**
     * Pergunta ao servidor se ali há um DG Claw e só abre o painel se a resposta for a esperada. Qualquer problema
     * (sem internet, certificado, redirecionamento, outro servidor) volta para a tela com o motivo; o botão
     * "Continuar" tenta de novo e o campo permite trocar o endereço. Só o primeiro uso grava o endereço.
     */
    private void conferirEAbrir(final String servidor, final boolean primeiraVez) {
        definirConferindo(true);
        final Identificacao.Consulta consulta = new Identificacao.Consulta();
        consultaAtual = consulta;
        new Thread(() -> {
            Identificacao.Resultado r = Identificacao.conferir(servidor, consulta);
            runOnUiThread(() -> {
                if (consulta.cancelada() || isFinishing() || isDestroyed()) return;
                definirConferindo(false);
                if (r.erro != null) {
                    mostrarErro(primeiraVez ? r.erro : r.erro + " Toque em Continuar para tentar de novo, ou corrija o endereço.");
                    return;
                }
                if (primeiraVez) Armazenamento.gravar(this, servidor);
                abrirDgClaw(servidor);
            });
        }, "dgclaw-conferir-endereco").start();
    }

    private void definirConferindo(boolean sim) {
        conferindo = sim;
        botao.setEnabled(!sim);
        campo.setEnabled(!sim);
        progresso.setVisibility(sim ? View.VISIBLE : View.GONE);
        if (sim) erro.setVisibility(View.GONE);
    }

    private void mostrarErro(String texto) {
        erro.setText(texto);
        erro.setVisibility(View.VISIBLE);
        erro.announceForAccessibility(texto);
    }

    private void esconderTeclado() {
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(campo.getWindowToken(), 0);
    }

    private void abrirDgClaw(String servidor) {
        String navegador = escolherNavegador();
        if (navegador == null) {
            mostrarErro("Para abrir o DG Claw o app precisa do Chrome (ou do Samsung Internet) instalado e ativo neste celular.");
            return;
        }
        if (twaLauncher == null) twaLauncher = new TwaLauncher(this, navegador);
        CustomTabColorSchemeParams cores = new CustomTabColorSchemeParams.Builder()
                .setToolbarColor(COR_TEMA)
                .setNavigationBarColor(COR_TEMA)
                .build();
        TrustedWebActivityIntentBuilder construtor = new TrustedWebActivityIntentBuilder(Uri.parse(EnderecoDgClaw.urlInicial(servidor)))
                .setDefaultColorSchemeParams(cores);
        twaIniciado = true;
        twaLauncher.launch(construtor, null, null, null, TwaLauncher.CCT_FALLBACK_STRATEGY);
    }

    /** O navegador padrão, se estiver na lista aceita; senão o primeiro da lista que estiver instalado; senão null. */
    private String escolherNavegador() {
        PackageManager pm = getPackageManager();
        ResolveInfo padrao = pm.resolveActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")), PackageManager.MATCH_DEFAULT_ONLY);
        if (padrao != null && padrao.activityInfo != null) {
            for (String n : NAVEGADORES) if (n.equals(padrao.activityInfo.packageName)) return n;
        }
        for (String n : NAVEGADORES) {
            try { pm.getPackageInfo(n, 0); return n; } catch (PackageManager.NameNotFoundException e) { /* próximo */ }
        }
        return null;
    }

    /** Quem sai da tela no meio da conferência cancela a consulta: nada é gravado nem aberto depois. */
    @Override
    protected void onStop() {
        super.onStop();
        if (conferindo && consultaAtual != null) {
            consultaAtual.cancelar();
            definirConferindo(false);
        }
    }

    /** Quando a pessoa volta do DG Claw (botão voltar), o app fecha em vez de ficar parado na tela vazia. */
    @Override
    protected void onRestart() {
        super.onRestart();
        if (twaIniciado) finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle saida) {
        super.onSaveInstanceState(saida);
        saida.putBoolean(ESTADO_TWA, twaIniciado);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (consultaAtual != null) consultaAtual.cancelar();
        if (twaLauncher != null) { twaLauncher.destroy(); twaLauncher = null; }
    }
}
