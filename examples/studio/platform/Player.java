package org.simwren.player;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.*;
import android.widget.FrameLayout;
import java.io.IOException;
import java.io.ByteArrayInputStream;

public final class Player extends Activity {
    private WebView game;
    private static final String LOCAL = "https://player.invalid/";
    private static final String DESKTOP = "http://127.0.0.1:3185/";

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        game = new WebView(this);
        FrameLayout frame = new FrameLayout(this);
        frame.addView(game);
        setContentView(frame);
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        WebSettings settings = game.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        game.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.isForMainFrame() || !request.getUrl().toString().equals(DESKTOP);
            }

            // Load the whole paired client from the host so its level and rules always match.
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request.getUrl().toString().startsWith(DESKTOP)) return null;
                if (!request.isForMainFrame() && "data".equals(request.getUrl().getScheme())) return null;
                String path = request.getUrl().getPath();
                if (path != null && path.matches("/[a-zA-Z0-9_./-]*") && !path.contains("..")
                        && request.getUrl().toString().startsWith(LOCAL)) {
                    String mime = path.equals("/") ? "text/html" :
                        path.endsWith(".js") ? "text/javascript" : "application/json";
                    try {
                        return new WebResourceResponse(mime, "UTF-8",
                            getAssets().open(path.equals("/") ? "index.html" : path.substring(1)));
                    } catch (IOException missing) { /* Return a local error below. */ }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not found", null,
                    new ByteArrayInputStream(new byte[0]));
            }
        });
        game.loadUrl(LOCAL);
    }

    @Override public void onBackPressed() {
        if (!LOCAL.equals(game.getUrl())) game.loadUrl(LOCAL);
        else super.onBackPressed();
    }

    @Override protected void onPause() {
        game.evaluateJavascript("document.getElementById('pause')?.click()", null);
        game.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        game.onResume();
    }

    @Override protected void onDestroy() {
        game.destroy();
        super.onDestroy();
    }
}
