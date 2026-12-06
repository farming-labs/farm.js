package dev.farmjs.mobile.shell

import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.os.Bundle
import android.util.Log
import android.view.Menu
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.bottomnavigation.BottomNavigationView

/**
 * Launch options for `farm dev --mobile` builds only (adb shell am start -n <id>/dev.farmjs.mobile.shell.MainActivity ...):
 *   -e server http://10.0.2.2:3001   load a different Farm server
 *   --ei pool 0                       disable the warm pool (every push is cold)
 * Every other build ignores them: the launcher activity is exported, so any app could
 * otherwise start it with its own server and have that origin trusted by the bridge.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var navigator: Navigator
    private var night = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        // Remote debugging needs adb access to the device, so any debuggable build may have it.
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggable) WebView.setWebContentsDebuggingEnabled(true)

        // Launch overrides only under farm dev --mobile, never in a farm build --mobile APK.
        val dev = resources.getBoolean(R.bool.farm_dev)
        val config = RouteConfig.load(this, if (dev) intent.getStringExtra("server") else null)
        val poolSize = if (dev) intent.getIntExtra("pool", POOL_SIZE) else POOL_SIZE
        val startPath = getString(R.string.farm_start_path)
        // Debuggable builds (farm build --mobile --apk too) read one more, which only does what a
        // tapped link to the app's own server does:
        //   adb shell am start -n <id>/dev.farmjs.mobile.shell.MainActivity --es farmOpen /map
        // visits that path once the first screen shows content. CI opens a native screen with it.
        // Other apps can start this activity with extras, so a release build ignores it.
        val open = intent.takeIf { debuggable }?.getStringExtra("farmOpen")
            ?.takeIf { it.startsWith("/") && !it.startsWith("//") && '\\' !in it }
        Log.i(Navigator.TAG, "server=${config.server} pool=$poolSize rules=${config.rules.size}")
        // The device token native screens call the server with; issued after a web sign-in.
        MobileSession.init(this, config)
        // Files web screens received by reference in an earlier run of the app.
        FarmFiles.clearStale(this)

        // Device plugins reachable as native.<name>; none in this app, so calls reject as unavailable.
        val plugins = emptyMap<String, FarmPlugin>()
        val script = assets.open("farm-bridge.js").bufferedReader().use { it.readText() }

        val root = FrameLayout(this)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val tabsHost = FrameLayout(this)
        val poolHolder = FrameLayout(this)
        val bottomNav = BottomNavigationView(this)
        val modalLayer = FrameLayout(this).apply { visibility = View.GONE }

        tabsHost.addView(poolHolder, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        content.addView(tabsHost, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        content.addView(bottomNav, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(content, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(modalLayer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        // Edge to edge: native bars take the system insets, pages never see them.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottom = if (config.tabs.isEmpty()) maxOf(bars.bottom, ime.bottom) else 0
            content.setPadding(bars.left, bars.top, bars.right, bottom)
            modalLayer.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }

        // The mobile client's files, bundled by farm build --mobile; none under farm dev --mobile.
        val bundle = BundledAssets.load(assets, config)
        // Page shells, bundled by farm build --mobile with mobile.shells.
        val shells = PageShells.load(this, config)
        // The microphone, camera, and location for web screens, as mobile.permissions declares them.
        val permissions = WebPermissions(this)
        val newPage = { Page(this, config, plugins, script, ::openExternal, bundle, shells, permissions) }
        val warmPath = config.tabs.firstOrNull()?.path ?: startPath
        val pool = if (poolSize > 0) WebViewPool(config, poolHolder, poolSize, warmPath, newPage) else null
        // React Native when the app has page.native.tsx screens; started after the first screen shows.
        val engine = createFarmNativeEngine(this, config)
        FarmNativeScreens.engine = engine
        navigator = Navigator(this, config, startPath, tabsHost, bottomNav, modalLayer, pool, newPage, shells)
        navigator.onFirstReady = {
            pool?.start()
            engine?.warm()
            if (open != null) {
                Log.i(Navigator.TAG, "launch open $open")
                navigator.visitPath(open)
            }
        }

        if (config.tabs.isEmpty()) {
            bottomNav.visibility = View.GONE
        } else {
            val icons = resources.obtainTypedArray(R.array.farm_tab_icons)
            config.tabs.forEachIndexed { index, tab ->
                bottomNav.menu.add(Menu.NONE, index, index, tab.title).setIcon(icons.getResourceId(index, R.drawable.ic_tab))
            }
            icons.recycle()
            bottomNav.setOnItemSelectedListener { item ->
                navigator.onTabSelected(item.itemId)
                true
            }
            bottomNav.setOnItemReselectedListener { item -> navigator.popToRoot(item.itemId, animated = true) }
            navigator.applyTabBarTheme()
        }

        onBackPressedDispatcher.addCallback(this, navigator.backCallback)
        navigator.start()
    }

    /**
     * The shell keeps its screens and WebViews through a theme change (`uiMode` is in the
     * manifest's configChanges), so it repaints its own chrome in the new theme.
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val next = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK
        if (next == night || !::navigator.isInitialized) return
        night = next
        enableEdgeToEdge()
        // Behind the transparent status bar: the window's background, which the theme set once.
        window.decorView.setBackgroundColor(androidx.core.content.ContextCompat.getColor(this, R.color.farm_background))
        navigator.applyTheme()
    }

    private fun openExternal(url: android.net.Uri) = navigator.openExternal(url)

    companion object {
        private const val POOL_SIZE = 2
    }
}
