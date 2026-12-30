package com.anbarrpay.app;

import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.LayerDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The Anbarr Pay app: anbarrpay.com in a native window. Capacitor already sends tel: links to the
 * phone's dialler and other sites to the browser; this adds the Back button, fingerprint sign-in,
 * links that open the app, coloured system bars and the share sheet.
 */
public class MainActivity extends BridgeActivity {

    private static final String SITE = "https://anbarrpay.com";

    /** Colours for the strip behind the phone's bottom bar, the same as the wallet's own bottom bar. */
    private static final int BOTTOM_LIGHT = Color.WHITE;
    private static final int BOTTOM_DARK = Color.rgb(0x11, 0x25, 0x26);

    /** A deeper shade than the header, so the strip behind the clock reads as the phone's, not the app's. */
    private static final int STATUS_STRIP = Color.rgb(0x0A, 0x56, 0x53);

    /** The thin line between the app and the strip behind the phone's buttons. */
    private static final int LINE_LIGHT = Color.rgb(0xDC, 0xE5, 0xE3);
    private static final int LINE_DARK = Color.rgb(0x1F, 0x3A, 0x3B);

    private Insets barInsets = Insets.NONE;
    private int keyboardBottom = 0;
    private boolean dark = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (bridge == null) {
            return;
        }

        WebView webView = bridge.getWebView();
        webView.getSettings().setSupportMultipleWindows(true);
        webView.getSettings().setGeolocationEnabled(false);
        bridge.setWebViewClient(new AppWebViewClient());
        webView.setWebChromeClient(new AppChromeClient());

        // Fingerprint unlock is the website's own passkey, so one works in both places. It needs
        // anbarrpay.com/.well-known/assetlinks.json to name the key this app was signed with.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(
                webView.getSettings(),
                WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP
            );
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView,
                "anbarrApp",
                Collections.singleton(SITE),
                (view, message, sourceOrigin, isMainFrame, reply) -> {
                    if (isMainFrame) {
                        onPageMessage(message.getData());
                    }
                }
            );
        }

        dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        keepPageClearOfSystemBars();
        getOnBackPressedDispatcher().addCallback(this, new BackButton());

        if (savedInstanceState == null) {
            openLink(getIntent());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openLink(intent);
    }

    @Override
    public void onPause() {
        super.onPause();
        // Android may end the app at any time after this; keep the sign-in.
        CookieManager.getInstance().flush();
    }

    /** Opens a tapped anbarrpay.com link, such as a fundraiser or payment request, inside the app. */
    private void openLink(Intent intent) {
        if (intent == null || bridge == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        Uri url = intent.getData();
        if (url == null || !"https".equals(url.getScheme()) || !"anbarrpay.com".equals(url.getAuthority())) {
            return;
        }
        bridge.getWebView().loadUrl(url.toString());
    }

    private void onPageMessage(String data) {
        try {
            JSONObject message = new JSONObject(data);
            switch (message.optString("type")) {
                case "theme" -> {
                    dark = "dark".equals(message.optString("value"));
                    paintSystemBars();
                }
                case "share" -> {
                    Intent send = new Intent(Intent.ACTION_SEND)
                        .setType("text/plain")
                        .putExtra(Intent.EXTRA_SUBJECT, message.optString("title"))
                        .putExtra(Intent.EXTRA_TEXT, message.optString("text"));
                    startActivity(Intent.createChooser(send, null));
                }
                default -> {}
            }
        } catch (JSONException ignored) {
            // Not a message this version knows.
        }
    }

    /**
     * Keeps every screen between the phone's status bar (clock, battery) and its Back, Home and
     * Recent apps buttons. The window's frame is padded by the size of those bars, so the page is
     * laid out in the space left between them and nothing of it runs underneath.
     */
    private void keepPageClearOfSystemBars() {
        View root = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets keyboard = insets.getInsets(WindowInsetsCompat.Type.ime());
            barInsets = bars;
            keyboardBottom = keyboard.bottom;
            paintSystemBars();
            // Zeroed, not consumed: the page must not add the same space again.
            return new WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .build();
        });
        ViewCompat.requestApplyInsets(root);
    }

    /**
     * Paints the two bars as strips of their own: a deeper teal behind the clock, and below
     * the page a strip with a thin line on top, so the app visibly ends where the phone's buttons
     * begin.
     */
    private void paintSystemBars() {
        View root = getWindow().getDecorView();
        int bottom = barInsets.bottom;
        int hairline = Math.max(1, Math.round(getResources().getDisplayMetrics().density));
        LayerDrawable strips = new LayerDrawable(
            new Drawable[] {
                new ColorDrawable(dark ? BOTTOM_DARK : BOTTOM_LIGHT),
                new ColorDrawable(STATUS_STRIP),
                new ColorDrawable(bottom == 0 ? Color.TRANSPARENT : dark ? LINE_DARK : LINE_LIGHT),
            }
        );
        strips.setLayerInset(1, 0, 0, 0, bottom);
        strips.setLayerGravity(2, Gravity.BOTTOM | Gravity.FILL_HORIZONTAL);
        strips.setLayerHeight(2, hairline);
        strips.setLayerInsetBottom(2, bottom);
        // A new window background resets the frame's padding to none, so the room for the bars is
        // set again right after it. Without this the page ran under both bars.
        root.setBackground(strips);
        root.setPadding(barInsets.left, barInsets.top, barInsets.right, Math.max(barInsets.bottom, keyboardBottom));
        WindowInsetsControllerCompat icons = WindowCompat.getInsetsController(getWindow(), root);
        icons.setAppearanceLightStatusBars(false);
        icons.setAppearanceLightNavigationBars(!dark);
    }

    /** Opens a page beside the app, always in a real browser, so our own links do not loop back here. */
    private void openInBrowser(Uri url) {
        String browser = CustomTabsClient.getPackageName(this, null);
        if (browser != null && ("https".equals(url.getScheme()) || "http".equals(url.getScheme()))) {
            CustomTabsIntent tab = new CustomTabsIntent.Builder().build();
            tab.intent.setPackage(browser);
            tab.launchUrl(this, url);
        } else if (!bridge.launchIntent(url)) {
            bridge.getWebView().loadUrl(url.toString());
        }
    }

    private class BackButton extends OnBackPressedCallback {

        BackButton() {
            super(true);
        }

        @Override
        public void handleOnBackPressed() {
            bridge
                .getWebView()
                .evaluateJavascript("window.anbarrBack ? window.anbarrBack() : false", (handled) -> {
                    // Nothing left to close: step out to the home screen and keep the wallet where it was.
                    if (!"true".equals(handled)) {
                        moveTaskToBack(true);
                    }
                });
        }
    }

    private class AppWebViewClient extends BridgeWebViewClient {

        AppWebViewClient() {
            super(bridge);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            // The site has its own "not found" pages; only a site that is down gets the app's offline page.
            if (response.getStatusCode() >= 500) {
                super.onReceivedHttpError(view, request, response);
            }
        }
    }

    private class AppChromeClient extends BridgeWebChromeClient {

        AppChromeClient() {
            super(bridge);
        }

        /** Links marked "new window": WhatsApp, Facebook, and the Terms beside the sign-up form. */
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message result) {
            if (!isUserGesture) {
                return false;
            }
            WebView popup = new WebView(MainActivity.this);
            popup.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView window, WebResourceRequest request) {
                        Uri url = request.getUrl();
                        if ("anbarrpay.com".equals(url.getHost())) {
                            openInBrowser(url);
                        } else {
                            bridge.launchIntent(url);
                        }
                        window.post(window::destroy);
                        return true;
                    }
                }
            );
            ((WebView.WebViewTransport) result.obj).setWebView(popup);
            result.sendToTarget();
            return true;
        }
    }
}
