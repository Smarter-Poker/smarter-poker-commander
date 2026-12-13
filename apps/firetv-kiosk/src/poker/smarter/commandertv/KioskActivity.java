package poker.smarter.commandertv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.hardware.display.DisplayManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;
import android.view.Display;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayOutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Enumeration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * First-party Smarter.Poker Club Commander Kiosk Activity for Amazon Fire TV
 * Stick and Android TV wall displays (v1.3.0).
 *
 * Guarantees:
 *  - Zero browser chrome / zero address bar (true immersive sticky fullscreen)
 *  - Hardware-level never-sleep (FLAG_KEEP_SCREEN_ON + PowerManager wake lock)
 *  - Auto-unlocks audio/PA playback without requiring a remote press
 *  - Injects window.__COMMANDER_NATIVE_TV_KIOSK__ = true so Commander skips
 *    redundant browser-fullscreen prompts and enables low-RAM Fire TV mode
 *  - Auto-recovers from Chromium WebView renderer OOM crashes (onRenderProcessGone)
 *    by cleanly recreating and reloading the WebView without ever stalling white
 *  - Reports live LAN IP, Wi-Fi RSSI, HDMI display power state (hdmi_connected),
 *    and on-demand scaled JPEG frame captures (captureThumbnailBase64)
 *  - Persists paired TV credentials and launch URL across power cycles
 *  - Shields accidental Back button clicks (5 quick presses exits for service)
 */
public class KioskActivity extends Activity {

    private static final String DEFAULT_START_URL = "https://commander.smarter.poker/tv";
    private static final String PREFS_NAME = "commander_kiosk_prefs";
    private static final String PREF_LAUNCH_URL = "persisted_commander_url";
    private static final String NATIVE_APP_VERSION = "1.3.0";
    private static final String ACTION_HDMI_AUDIO_PLUG = "android.media.action.HDMI_AUDIO_PLUG";
    private static final String EXTRA_AUDIO_PLUG_STATE = "android.media.extra.AUDIO_PLUG_STATE";
    private static final long INITIAL_RETRY_DELAY_MS = 5000L;
    private static final long MAX_RETRY_DELAY_MS = 30000L;
    private static final int MAX_THUMBNAIL_BASE64_CHARS = 30000;
    private static final String NATIVE_KIOSK_JS =
            "try{window.__COMMANDER_NATIVE_TV_KIOSK__=true;"
                    + "document.documentElement.dataset.tvFullscreenState='fullscreen';"
                    + "document.documentElement.dataset.tvLowPower='1';}catch(e){}";
    private static final String OFFLINE_RECOVERY_HTML =
            "<!DOCTYPE html><html><head><meta charset='utf-8'/>"
                    + "<style>html,body{margin:0;height:100%;background:#040D18;color:#F2F7FF;"
                    + "font-family:sans-serif;display:flex;align-items:center;justify-content:center;}"
                    + ".box{background:#0A1829;border:2px solid #1054AE;border-radius:18px;padding:36px 48px;text-align:center;max-width:560px;}"
                    + "h1{margin:0 0 12px;font-size:28px;}p{margin:0;color:#BDD0E2;font-size:18px;line-height:1.45;}</style></head>"
                    + "<body><div class='box'><h1>Reconnecting To Club Commander</h1>"
                    + "<p>Waiting for room Wi-Fi connectivity. Your wall display will resume automatically.</p>"
                    + "</div></body></html>";

    private FrameLayout rootContainer;
    private WebView webView;
    private PowerManager.WakeLock wakeLock;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private BroadcastReceiver hdmiReceiver;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private String lastTargetUrl = DEFAULT_START_URL;
    private long retryDelayMs = INITIAL_RETRY_DELAY_MS;
    private boolean showingOfflineRecovery = false;
    private boolean closedHoursDimmed = false;
    private volatile Boolean hdmiPlugConnected = null;
    private volatile int renderCrashCount = 0;
    private int backTapCount = 0;
    private long lastBackTapMs = 0L;

    private final Runnable retryLoadRunnable = new Runnable() {
        @Override
        public void run() {
            if (webView != null && !isFinishing()) {
                webView.loadUrl(lastTargetUrl);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_FULLSCREEN
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
        );

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(Color.parseColor("#040D18"));
        setContentView(rootContainer);

        createAndAttachWebView();
        installImmersiveRelockListeners();
        applyImmersiveMode();
        registerNetworkRecoveryCallback();
        registerHdmiReceiver();

        String launchUrl = resolveAndPersistLaunchUrl(getIntent());
        if (launchUrl != null) {
            lastTargetUrl = launchUrl;
        }
        if (webView != null) {
            webView.loadUrl(lastTargetUrl);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void createAndAttachWebView() {
        if (rootContainer == null || isFinishing()) return;
        if (webView != null) {
            try {
                rootContainer.removeView(webView);
                webView.stopLoading();
                webView.destroy();
            } catch (Throwable ignored) {
                // Best-effort cleanup of crashed or old WebView instance.
            }
            webView = null;
        }

        WebView view = new WebView(this);
        view.setBackgroundColor(Color.parseColor("#040D18"));
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setKeepScreenOn(!closedHoursDimmed);

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " CommanderTvKiosk/" + NATIVE_APP_VERSION);
        view.addJavascriptInterface(new NativeKioskBridge(), "CommanderNativeKiosk");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookies.setAcceptThirdPartyCookies(view, false);
        }

        view.setWebChromeClient(new WebChromeClient());
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                return !isAllowedHost(uri);
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return !isAllowedHost(url != null ? Uri.parse(url) : null);
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                super.onPageStarted(v, url, favicon);
                if (url != null && url.startsWith("https://")) {
                    lastTargetUrl = url;
                }
                injectKioskFlag(v);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                super.onPageFinished(v, url);
                if (url != null && url.startsWith("https://")) {
                    showingOfflineRecovery = false;
                    retryDelayMs = INITIAL_RETRY_DELAY_MS;
                    mainHandler.removeCallbacks(retryLoadRunnable);
                }
                injectKioskFlag(v);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    CookieManager.getInstance().flush();
                }
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showOfflineRecoveryAndRetry();
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView v, int errorCode, String description, String failingUrl) {
                // On API 22 (Fire OS 5), the 4-arg callback fires for subresources too;
                // only enter offline recovery when the main page URL itself failed.
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                    String currentUrl = v != null ? v.getUrl() : null;
                    if (failingUrl != null && (failingUrl.equals(currentUrl) || failingUrl.equals(lastTargetUrl))) {
                        showOfflineRecoveryAndRetry();
                    }
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                // Auto-recover from Chromium renderer OOM crashes on 24/7 low-RAM Fire TV Sticks
                // instead of leaving a permanently blank white screen on the wall.
                renderCrashCount = Math.min(999, renderCrashCount + 1);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (isFinishing()) return;
                        createAndAttachWebView();
                        applyImmersiveMode();
                        if (webView != null) {
                            webView.loadUrl(lastTargetUrl);
                        }
                    }
                });
                return true;
            }
        });

        webView = view;
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String nextUrl = resolveAndPersistLaunchUrl(intent);
        if (nextUrl != null && !nextUrl.equals(lastTargetUrl)) {
            lastTargetUrl = nextUrl;
            if (webView != null && !isFinishing()) {
                webView.loadUrl(lastTargetUrl);
            }
        }
    }

    private String resolveAndPersistLaunchUrl(Intent intent) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String fromIntent = intent != null ? intent.getStringExtra("commander_url") : null;
        if (fromIntent != null && isAllowedHost(Uri.parse(fromIntent))) {
            prefs.edit().putString(PREF_LAUNCH_URL, fromIntent).apply();
            return fromIntent;
        }
        String saved = prefs.getString(PREF_LAUNCH_URL, null);
        if (saved != null && isAllowedHost(Uri.parse(saved))) {
            return saved;
        }
        return null;
    }

    private boolean isAllowedHost(Uri uri) {
        if (uri == null) return false;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lower = host.toLowerCase();
        return lower.equals("commander.smarter.poker")
                || lower.equals("smarter.poker")
                || lower.endsWith(".smarter.poker");
    }

    private void registerHdmiReceiver() {
        try {
            hdmiReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null) return;
                    if (ACTION_HDMI_AUDIO_PLUG.equals(intent.getAction())) {
                        int state = intent.getIntExtra(EXTRA_AUDIO_PLUG_STATE, -1);
                        if (state == 0 || state == 1) {
                            hdmiPlugConnected = (state == 1);
                        }
                    }
                }
            };
            IntentFilter filter = new IntentFilter(ACTION_HDMI_AUDIO_PLUG);
            Intent sticky;
            if (Build.VERSION.SDK_INT >= 33) {
                sticky = registerReceiver(hdmiReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                sticky = registerReceiver(hdmiReceiver, filter);
            }
            if (sticky != null) {
                int state = sticky.getIntExtra(EXTRA_AUDIO_PLUG_STATE, -1);
                if (state == 0 || state == 1) {
                    hdmiPlugConnected = (state == 1);
                }
            }
        } catch (Throwable ignored) {
            // Non-fatal on emulators or non-HDMI Android tablets.
        }
    }

    private void unregisterHdmiReceiver() {
        if (hdmiReceiver != null) {
            try {
                unregisterReceiver(hdmiReceiver);
            } catch (Throwable ignored) {
                // ignore
            }
            hdmiReceiver = null;
        }
    }

    private boolean isHdmiDisplayConnected() {
        if (hdmiPlugConnected != null) {
            return hdmiPlugConnected;
        }
        try {
            DisplayManager dm = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
            if (dm != null) {
                Display display = dm.getDisplay(Display.DEFAULT_DISPLAY);
                if (display != null) {
                    int state = display.getState();
                    if (state == Display.STATE_OFF) {
                        return false;
                    }
                }
            }
        } catch (Throwable ignored) {
            // Default true when display manager state is unavailable.
        }
        return true;
    }

    private void injectKioskFlag(WebView view) {
        if (view == null) return;
        String infoJson = buildNativeDeviceInfoJson();
        String js = NATIVE_KIOSK_JS + "try{window.__commanderNativeInfo=" + infoJson + ";}catch(e){}";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            view.evaluateJavascript(js, null);
        } else {
            view.loadUrl("javascript:" + js);
        }
    }

    private String escapeJsonString(String raw) {
        if (raw == null) return "";
        return raw.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ");
    }

    private String getLocalIpv4Address() {
        String fallbackIp = "";
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (iface == null || iface.isLoopback() || !iface.isUp()) continue;
                String ifName = iface.getName() != null ? iface.getName().toLowerCase() : "";
                if (ifName.startsWith("tun") || ifName.startsWith("tap") || ifName.startsWith("dummy")) continue;
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs != null && addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                        String hostAddr = addr.getHostAddress();
                        if (hostAddr != null && !hostAddr.isEmpty()) {
                            if (addr.isSiteLocalAddress() && (ifName.startsWith("wlan") || ifName.startsWith("eth"))) {
                                return hostAddr;
                            }
                            if (fallbackIp.isEmpty()) fallbackIp = hostAddr;
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            // Non-fatal on restricted network configurations.
        }
        return fallbackIp;
    }

    private Integer getWifiRssi() {
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                WifiInfo info = wm.getConnectionInfo();
                if (info != null) {
                    int rssi = info.getRssi();
                    if (rssi > -120 && rssi <= 0) return rssi;
                }
            }
        } catch (Throwable ignored) {
            // Ethernet Fire TV adapters have no Wi-Fi RSSI.
        }
        return null;
    }

    private String buildNativeDeviceInfoJson() {
        String ip = escapeJsonString(getLocalIpv4Address());
        Integer rssi = getWifiRssi();
        String model = escapeJsonString(Build.MODEL != null ? Build.MODEL : "FireTV");
        boolean hdmi = isHdmiDisplayConnected();
        return "{\"lan_ip\":\"" + ip + "\",\"wifi_rssi\":" + (rssi != null ? rssi : "null")
                + ",\"app_version\":\"" + NATIVE_APP_VERSION + "\",\"model\":\"" + model
                + "\",\"hdmi_connected\":" + (hdmi ? "true" : "false")
                + ",\"render_crashes\":" + renderCrashCount + "}";
    }

    private String captureScaledThumbnailDataUrl(final int requestedWidth, final int requestedQuality) {
        final int targetW = Math.max(160, Math.min(360, requestedWidth > 0 ? requestedWidth : 320));
        final int quality = Math.max(30, Math.min(75, requestedQuality > 0 ? requestedQuality : 58));
        final AtomicReference<String> resultRef = new AtomicReference<>("");
        final CountDownLatch latch = new CountDownLatch(1);
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                Bitmap full = null;
                Bitmap scaled = null;
                try {
                    if (webView == null || isFinishing()) return;
                    int vw = webView.getWidth();
                    int vh = webView.getHeight();
                    if (vw <= 0 || vh <= 0) return;
                    int targetH = Math.max(90, Math.round((float) vh * targetW / (float) vw));
                    full = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.RGB_565);
                    Canvas canvas = new Canvas(full);
                    float scaleX = (float) targetW / (float) vw;
                    float scaleY = (float) targetH / (float) vh;
                    canvas.scale(scaleX, scaleY);
                    webView.draw(canvas);
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    full.compress(Bitmap.CompressFormat.JPEG, quality, out);
                    byte[] jpegBytes = out.toByteArray();
                    if (jpegBytes != null && jpegBytes.length > 0) {
                        String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(jpegBytes, Base64.NO_WRAP);
                        if (dataUrl.length() <= MAX_THUMBNAIL_BASE64_CHARS) {
                            resultRef.set(dataUrl);
                        }
                    }
                } catch (Throwable ignored) {
                    // Low-RAM sticks fall back gracefully to DOM live proof metadata.
                } finally {
                    if (scaled != null && !scaled.isRecycled()) scaled.recycle();
                    if (full != null && !full.isRecycled()) full.recycle();
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(1500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return resultRef.get();
    }

    private final class NativeKioskBridge {
        @JavascriptInterface
        public String getDeviceInfoJson() {
            return buildNativeDeviceInfoJson();
        }

        @JavascriptInterface
        public String captureThumbnailBase64(int maxWidth, int quality) {
            return captureScaledThumbnailDataUrl(maxWidth, quality);
        }

        @JavascriptInterface
        public void setClosedHoursWakeLock(final boolean dimmed) {
            closedHoursDimmed = dimmed;
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    if (isFinishing()) return;
                    try {
                        if (dimmed) {
                            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        } else {
                            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        }
                        if (webView != null) {
                            webView.setKeepScreenOn(!dimmed);
                        }
                        WindowManager.LayoutParams lp = getWindow().getAttributes();
                        lp.screenBrightness = dimmed ? 0.01f : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                        getWindow().setAttributes(lp);
                    } catch (Throwable ignored) {
                        // Ignore on devices that do not support window brightness overrides.
                    }
                }
            });
        }
    }

    private void showOfflineRecoveryAndRetry() {
        if (webView == null || isFinishing()) return;
        showingOfflineRecovery = true;
        webView.loadDataWithBaseURL(
                "https://commander.smarter.poker/",
                OFFLINE_RECOVERY_HTML,
                "text/html",
                "utf-8",
                null
        );
        mainHandler.removeCallbacks(retryLoadRunnable);
        long delay = retryDelayMs;
        retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2L);
        mainHandler.postDelayed(retryLoadRunnable, delay);
    }

    private void registerNetworkRecoveryCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (showingOfflineRecovery && webView != null && !isFinishing()) {
                                retryDelayMs = INITIAL_RETRY_DELAY_MS;
                                mainHandler.removeCallbacks(retryLoadRunnable);
                                webView.loadUrl(lastTargetUrl);
                            }
                        }
                    });
                }
            };
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
        } catch (Throwable ignored) {
            // Exponential backoff retry timer still recovers cleanly.
        }
    }

    private void unregisterNetworkRecoveryCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Throwable ignored) {
                // ignore
            }
        }
        networkCallback = null;
    }

    @SuppressWarnings("deprecation")
    private void installImmersiveRelockListeners() {
        final View decor = getWindow().getDecorView();
        if (decor == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            decor.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    if (insets != null && (insets.isVisible(WindowInsets.Type.statusBars())
                            || insets.isVisible(WindowInsets.Type.navigationBars()))) {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                applyImmersiveMode();
                            }
                        });
                    }
                    return v.onApplyWindowInsets(insets);
                }
            });
        } else {
            decor.setOnSystemUiVisibilityChangeListener(new View.OnSystemUiVisibilityChangeListener() {
                @Override
                public void onSystemUiVisibilityChange(int visibility) {
                    if ((visibility & View.SYSTEM_UI_FLAG_FULLSCREEN) == 0) {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                applyImmersiveMode();
                            }
                        });
                    }
                }
            });
        }
    }

    private void applyImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            @SuppressWarnings("deprecation")
            int flags = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE;
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    @SuppressLint("WakelockTimeout")
    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CommanderTv:WallDisplayWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
        } catch (Throwable ignored) {
            // FLAG_KEEP_SCREEN_ON still protects active screen wakefulness.
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
            // ignore
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveMode();
        acquireWakeLock();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
    }

    @Override
    protected void onPause() {
        releaseWakeLock();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        unregisterNetworkRecoveryCallback();
        unregisterHdmiReceiver();
        releaseWakeLock();
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveMode();
        }
    }

    private void dispatchJsKey(String keyName) {
        if (webView == null) return;
        String js = "document.dispatchEvent(new KeyboardEvent('keydown',{key:'" + keyName + "',bubbles:true}));";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            webView.evaluateJavascript(js, null);
        } else {
            webView.loadUrl("javascript:" + js);
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
            int code = event.getKeyCode();
            // Forward Fire TV Remote Menu, Info, and Media FF/RW keys directly to Commander.
            if (code == KeyEvent.KEYCODE_MENU) {
                dispatchJsKey("Menu");
                return true;
            }
            if (code == KeyEvent.KEYCODE_INFO) {
                dispatchJsKey("Info");
                return true;
            }
            if (code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) {
                dispatchJsKey("MediaFastForward");
                return true;
            }
            if (code == KeyEvent.KEYCODE_MEDIA_REWIND) {
                dispatchJsKey("MediaRewind");
                return true;
            }
            // Protect wall TVs against accidental single Back clicks; 5 rapid Back taps exits for admin.
            if (code == KeyEvent.KEYCODE_BACK) {
                long now = System.currentTimeMillis();
                if (now - lastBackTapMs > 2500L) {
                    backTapCount = 1;
                } else {
                    backTapCount += 1;
                }
                lastBackTapMs = now;
                if (backTapCount >= 5) {
                    finish();
                    return true;
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }
}
