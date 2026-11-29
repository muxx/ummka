package io.github.muxx.ummka.dev

import android.app.Activity
import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

/** Captures only layout and input configuration in the isolated HTTP-check APK. */
class ImeLayoutCheckReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val activity = current?.get() ?: return
        val window = activity.window
        val decor = window.decorView
        val content = activity.findViewById<View>(android.R.id.content)
        val webView = findWebView(content)
        val insets = ViewCompat.getRootWindowInsets(content)
        val ime = WindowInsetsCompat.Type.ime()
        val frame = Rect().also { content.getWindowVisibleDisplayFrame(it) }
        val config = activity.resources.configuration
        val provider = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WebView.getCurrentWebViewPackage() else null
        resultData = listOf(
            "provider=${provider?.packageName}/${provider?.versionName}",
            "softInputMode=0x${window.attributes.softInputMode.toString(16)}",
            "windowFlags=0x${window.attributes.flags.toString(16)}",
            "orientation=${config.orientation} keyboard=${config.keyboard}" +
                " hardKeyboardHidden=${config.hardKeyboardHidden} keyboardHidden=${config.keyboardHidden}",
            "windowFocused=${decor.hasWindowFocus()} webViewFocused=${webView?.hasFocus()}",
            "imeVisible=${insets?.isVisible(ime)} imeInsets=${insets?.getInsets(ime)}",
            "visibleFrame=${frame.toShortString()}",
            "decor=[${layout(decor)}]",
            "content=[${layout(content)}]",
            "webView=[${webView?.let(::layout)}]",
        ).joinToString(" ")
        resultCode = Activity.RESULT_OK
    }

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) {
                findWebView(view.getChildAt(index))?.let { return it }
            }
        }
        return null
    }

    private fun layout(view: View): String {
        val position = IntArray(2)
        view.getLocationOnScreen(position)
        val (x, y) = position
        return "bounds=($x,$y)-(${x + view.width},${y + view.height}) " +
            "measured=${view.measuredWidth}x${view.measuredHeight} " +
            "padding=${view.paddingLeft},${view.paddingTop},${view.paddingRight},${view.paddingBottom}"
    }

    companion object {
        private var current: WeakReference<MainActivity>? = null

        fun install(app: Application) {
            app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
                override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
                override fun onActivityStarted(activity: Activity) = Unit
                override fun onActivityResumed(activity: Activity) {
                    if (activity is MainActivity) current = WeakReference(activity)
                }
                override fun onActivityPaused(activity: Activity) = Unit
                override fun onActivityStopped(activity: Activity) = Unit
                override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
                override fun onActivityDestroyed(activity: Activity) {
                    if (current?.get() === activity) current = null
                }
            })
        }
    }
}
