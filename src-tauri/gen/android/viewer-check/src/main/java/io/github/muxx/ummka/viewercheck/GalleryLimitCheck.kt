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
    private var x = 0f
    private var y = 0f

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        x = requireNotNull(arguments.getString("x")).toFloat()
        y = requireNotNull(arguments.getString("y")).toFloat()
        start()
    }

    private fun awaitPicker(automation: UiAutomation): String? {
        // A newly connected accessibility service can see no active root yet.
        val until = SystemClock.uptimeMillis() + 3_000
        while (SystemClock.uptimeMillis() < until) {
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
        val notice = "Select up to 2 items"
        val result = Bundle()
        val code = try {
            automation.executeAndWaitForEvent({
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
            }, { event ->
                isPickerAlert(picker, event.packageName, event.eventType, event.contentChangeTypes, event.text)
            }, 10_000)
            // Android 16 emits the pane title "Alert". The notice text is on its node.
            // Read the tree only after the pane event has been dequeued.
            val showsLimit = automation.rootInActiveWindow?.findAccessibilityNodeInfosByText(notice)?.any {
                it.packageName?.toString() == picker && it.text?.toString() == notice
            } == true
            if (!showsLimit) {
                finish(Activity.RESULT_CANCELED, Bundle().apply { putString("galleryLimit", "missing limit text") })
                return
            }
            result.putString("galleryLimit", "observed")
            Activity.RESULT_OK
        } catch (_: TimeoutException) {
            result.putString("galleryLimit", "missing")
            Activity.RESULT_CANCELED
        }
        finish(code, result)
    }
}


internal fun isPickerAlert(
    picker: String, owner: CharSequence?, type: Int, changes: Int, text: List<CharSequence>
): Boolean =
    owner?.toString() == picker && type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
        changes and AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_APPEARED != 0 && text.any { it.toString() == "Alert" }
