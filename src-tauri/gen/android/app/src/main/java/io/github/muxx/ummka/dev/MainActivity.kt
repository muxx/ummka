package io.github.muxx.ummka.dev

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.annotation.Keep
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var content: WebView? = null
  private val documents = DocumentPicker(this)

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    content = webView
    focusLinkWindow(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    focusLinkWindow(intent)
  }

  private fun focusLinkWindow(intent: Intent?) {
    if (intent?.action != Intent.ACTION_VIEW) return
    // Wry attaches its WebView after onWebViewCreate. An OS-opened link has no
    // preceding touch to give the WebView native input focus on a cold start.
    content?.let { view -> view.post { view.requestFocus() } }
  }

  @Keep
  fun presentBrowserSignIn(id: String, url: String, scheme: String) {
    startActivity(Intent(this, BrowserSignInActivity::class.java)
      .putExtra("request", id).putExtra("start", url).putExtra("scheme", scheme))
  }

  @Keep
  fun dismissBrowserSignIn(id: String) {
    BrowserSignInActivity.dismiss(id)
  }

  @Keep
  fun presentDocumentPicker(id: String, multiple: Boolean) = runOnUiThread { documents.show(id, multiple) }

  @Keep
  fun dismissDocumentPicker(id: String) = runOnUiThread { documents.dismiss(id) }

  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    if (!documents.receive(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    documents.save(outState)
  }

  override fun onDestroy() {
    if (!isChangingConfigurations) {
      documents.ownerClosed()
      BrowserSignInActivity.ownerClosed()
    }
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    giveKeyboardFirstBack()
    documents.restore(savedInstanceState)
  }

  private fun giveKeyboardFirstBack() {
    val root = findViewById<View>(android.R.id.content)
    val ime = WindowInsetsCompat.Type.ime()
    // Moving focus off an editor can send Back to the Activity while the IME
    // is still on screen. Insets report target visibility before it animates out.
    val keyboard = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        WindowCompat.getInsetsController(window, root).hide(ime)
      }
    }
    var registered = false
    var visible = false
    val transitions = mutableSetOf<WindowInsetsAnimationCompat>()
    fun updateKeyboardBack() {
      val active = visible || transitions.isNotEmpty()
      if (active == registered) return
      registered = active
      if (active) onBackPressedDispatcher.addCallback(this, keyboard)
      else keyboard.remove()
    }
    ViewCompat.setWindowInsetsAnimationCallback(root, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
      override fun onPrepare(animation: WindowInsetsAnimationCompat) {
        if (animation.typeMask and ime == 0) return
        transitions.add(animation)
        updateKeyboardBack()
      }

      override fun onProgress(
        insets: WindowInsetsCompat,
        runningAnimations: List<WindowInsetsAnimationCompat>,
      ): WindowInsetsCompat = insets

      override fun onEnd(animation: WindowInsetsAnimationCompat) {
        if (transitions.remove(animation)) updateKeyboardBack()
      }
    })
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      visible = insets.isVisible(ime)
      updateKeyboardBack()
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    ViewCompat.requestApplyInsets(root)
  }
}
