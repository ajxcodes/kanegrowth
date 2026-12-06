package com.kanegrowth.app

import android.os.Bundle
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

/** Read-only picture of the window insets the web layer pulls on every document load. */
class SystemInsetsBridge(private val read: () -> String) {
  @JavascriptInterface
  fun getSystemInsets(): String = read()
}

class MainActivity : TauriActivity() {
  private var systemInsetsJson = ZERO_INSETS_JSON

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(SystemInsetsBridge { systemInsetsJson }, "KaneGrowthInsets")

    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, windowInsets ->
      val bars = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val density = view.context.resources.displayMetrics.density
      val json = """{"top":${(bars.top / density).roundToInt()},"right":${(bars.right / density).roundToInt()},"bottom":${(bars.bottom / density).roundToInt()},"left":${(bars.left / density).roundToInt()}}"""
      if (json != systemInsetsJson) {
        systemInsetsJson = json
        Log.i(TAG, json)
      }
      webView.evaluateJavascript("window.__kgApplyInsets&&window.__kgApplyInsets($json)", null)
      windowInsets
    }
    ViewCompat.requestApplyInsets(webView)
  }

  private companion object {
    const val TAG = "KaneGrowthInsets"
    const val ZERO_INSETS_JSON = """{"top":0,"right":0,"bottom":0,"left":0}"""
  }
}
