package io.github.muxx.ummka.viewercheck

import android.app.Activity
import android.app.Instrumentation
import android.app.UiAutomation
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityEvent
import java.util.concurrent.TimeoutException

/** Observe the system picker's transient rejection at the instant we tap the third tile. */
class GalleryLimitCheck : Instrumentation() {
    private var cutoff = 0L
    private var x = 0f
    private var y = 0f

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        cutoff = requireNotNull(arguments.getString("cutoff")).toLong()
        x = requireNotNull(arguments.getString("x")).toFloat()
        y = requireNotNull(arguments.getString("y")).toFloat()
        start()
    }

    private fun awaitPicker(automation: UiAutomation): String? {
        // A newly connected accessibility service can see no active root yet.
        val until = minOf(cutoff, SystemClock.elapsedRealtime() + 3_000)
        while (SystemClock.elapsedRealtime() < until) {
            val owner = automation.rootInActiveWindow?.packageName?.toString()
            if (owner?.contains("providers.media") == true) return owner
            SystemClock.sleep(50)
        }
        return null
    }

    override fun onStart() {
        val automation = checkNotNull(uiAutomation)
        val picker = awaitPicker(automation)
        if (picker == null) {
            finish(Activity.RESULT_CANCELED, Bundle().apply { putString("galleryLimit", "picker unavailable") })
            return
        }
        val receipt = GalleryCapacityReceipt(picker)
        val result = Bundle()
        val code = try {
            val eventBudget = minOf(10_000L, cutoff - SystemClock.elapsedRealtime())
            if (eventBudget <= 0) throw TimeoutException()
            automation.executeAndWaitForEvent({
                tapWithinPickerBudget(cutoff, SystemClock::elapsedRealtime) {
                    val down = SystemClock.uptimeMillis()
                    for (action in intArrayOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                        val motion = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
                        try {
                            motion.source = InputDevice.SOURCE_TOUCHSCREEN
                            check(automation.injectInputEvent(motion, false))
                        } finally {
                            motion.recycle()
                        }
                    }
                }
            }, { event ->
                receipt.observe(event.packageName, event.windowId, event.eventType, event.contentChangeTypes,
                    event.contentDescription, event.text)
            }, eventBudget)
            result.putString("galleryLimit", "observed")
            Activity.RESULT_OK
        } catch (_: TimeoutException) {
            result.putString("galleryLimit", "missing")
            Activity.RESULT_CANCELED
        }
        finish(code, result)
    }
}

internal inline fun tapWithinPickerBudget(cutoff: Long, now: () -> Long, tap: () -> Unit) {
    if (now() >= cutoff) throw TimeoutException("Picker input cutoff expired")
    tap()
}

/** The pinned picker emits a photo click followed by an Alert pane in that window when it refuses the third item. */
internal class GalleryCapacityReceipt(private val picker: String) {
    private var clickedWindow: Int? = null

    fun observe(owner: CharSequence?, window: Int, type: Int, changes: Int, description: CharSequence?,
                text: List<CharSequence>): Boolean {
        if (owner?.toString() != picker) return false
        if (type == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            clickedWindow = window.takeIf { description?.startsWith("Photo taken") == true }
        }
        return clickedWindow == window && type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            changes and AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_APPEARED != 0 && text.any { it.toString() == "Alert" }
    }
}
