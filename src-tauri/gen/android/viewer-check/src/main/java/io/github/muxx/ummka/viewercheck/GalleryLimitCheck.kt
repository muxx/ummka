package io.github.muxx.ummka.viewercheck

import android.app.Activity
import android.app.Instrumentation
import android.app.UiAutomation
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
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
                event.packageName?.toString() == picker && (
                    event.text.any { it.toString() == notice } ||
                    automation.rootInActiveWindow?.findAccessibilityNodeInfosByText(notice)?.any {
                        it.packageName?.toString() == picker && it.text?.toString() == notice
                    } == true
                )
            }, 10_000)
            result.putString("galleryLimit", "observed")
            Activity.RESULT_OK
        } catch (_: TimeoutException) {
            result.putString("galleryLimit", "missing")
            Activity.RESULT_CANCELED
        }
        finish(code, result)
    }
}
