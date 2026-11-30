package io.github.muxx.ummka.viewercheck

import android.app.Activity.RESULT_OK
import android.app.Instrumentation
import android.app.UiAutomation
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.util.Base64
import android.util.Xml
import android.view.accessibility.AccessibilityNodeInfo
import org.xmlpull.v1.XmlSerializer
import java.io.StringWriter

class ViewerAutomation : Instrumentation() {
    private lateinit var action: String

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        action = requireNotNull(arguments.getString("viewerAction"))
        require(action.startsWith("${targetContext.packageName}.ui."))
        start()
    }

    override fun onStart() {
        val automation = checkNotNull(uiAutomation)
        val fixture = targetContext
        val pid = Process.myPid()
        val thread = HandlerThread("viewer-accessibility").apply { start() }
        val handler = Handler(thread.looper)
        // A snapshot can ask the viewer Activity for its own tree. Do not block its UI thread.
        val commands = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                resultData = when (intent.getStringExtra("command")) {
                    "ready" -> "ready:$pid"
                    "snapshot" -> "snapshot:$pid:${snapshot(automation)}"
                    "stop" -> {
                        // Report on the instrumentation watcher before Android stops this package.
                        sendStatus(RESULT_OK, Bundle().apply {
                            putString("viewerAutomation", "stopping:$pid")
                        })
                        fixture.unregisterReceiver(this)
                        thread.quitSafely()
                        finish(RESULT_OK, Bundle().apply {
                            putString("viewerAutomation", "finished:$pid")
                        })
                        return
                    }
                    else -> error("Unexpected viewer automation command")
                }
                resultCode = RESULT_OK
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= 33) {
            fixture.registerReceiver(commands, filter, null, handler, Context.RECEIVER_EXPORTED)
        } else {
            fixture.registerReceiver(commands, filter, null, handler)
        }
    }

    @Suppress("DEPRECATION")
    private fun snapshot(automation: UiAutomation): String {
        // Match the platform dump's idle boundary. Focus can return before the
        // chooser's closing surface stops blocking native touch input.
        automation.waitForIdle(1_000, 10_000)
        val root = automation.rootInActiveWindow ?: return ""
        try {
            val window = Rect().also(root::getBoundsInScreen)
            val document = StringWriter()
            Xml.newSerializer().apply {
                setOutput(document)
                startDocument("UTF-8", true)
                startTag(null, "hierarchy")
                node(root, window)
                endTag(null, "hierarchy")
                endDocument()
            }
            return Base64.encodeToString(document.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        } finally {
            root.recycle()
        }
    }

    @Suppress("DEPRECATION")
    private fun XmlSerializer.node(current: AccessibilityNodeInfo, window: Rect) {
        val bounds = Rect().also(current::getBoundsInScreen)
        if (!bounds.intersect(window)) bounds.setEmpty()
        startTag(null, "node")
        attribute(null, "package", current.packageName?.toString().orEmpty())
        attribute(null, "text", current.text?.toString().orEmpty())
        attribute(null, "content-desc", current.contentDescription?.toString().orEmpty())
        attribute(null, "bounds", "[${bounds.left},${bounds.top}][${bounds.right},${bounds.bottom}]")
        for (index in 0 until current.childCount) {
            val child = current.getChild(index) ?: continue
            try {
                if (child.isVisibleToUser) node(child, window)
            } finally {
                child.recycle()
            }
        }
        endTag(null, "node")
    }
}
