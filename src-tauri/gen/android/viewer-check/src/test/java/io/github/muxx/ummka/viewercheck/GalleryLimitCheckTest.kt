package io.github.muxx.ummka.viewercheck

import android.view.accessibility.AccessibilityEvent
import org.junit.Assert.assertEquals
import org.junit.Test

class GalleryLimitCheckTest {
    @Test fun queuedEventsBeforeTheAlertDoNotRequireATreeRead() {
        val picker = "com.android.providers.media.module"
        val state = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        val appeared = AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_APPEARED
        val disappeared = AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_DISAPPEARED
        data class Sample(val ms: Int, val pkg: String, val type: Int, val changes: Int, val text: List<String>)
        // Mirrored from the pinned picker's accessibility stream. Only the pane title is in the event.
        val queue = listOf(
            Sample(0, picker, AccessibilityEvent.TYPE_VIEW_CLICKED, 0, emptyList()),
            Sample(10, picker, AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, 1, emptyList()),
            Sample(20, picker, state, disappeared, listOf("Alert")),
            Sample(30, "other", state, appeared, listOf("Alert")),
            Sample(40, picker, state, appeared, listOf("Photos")),
            Sample(50, picker, state, appeared, listOf("Alert")),
        )
        val receipt = queue.first { isPickerAlert(picker, it.pkg, it.type, it.changes, it.text) }
        assertEquals(50, receipt.ms)
    }
}
