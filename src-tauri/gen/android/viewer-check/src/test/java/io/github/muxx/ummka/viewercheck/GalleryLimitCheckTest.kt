package io.github.muxx.ummka.viewercheck

import android.view.accessibility.AccessibilityEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeoutException

class GalleryLimitCheckTest {
    private val picker = "com.android.providers.media.module"
    private val receipt = GalleryCapacityReceipt(picker)
    private val state = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
    private val appeared = AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_APPEARED
    private fun pane(window: Int = 7, owner: String = picker, changes: Int = appeared, title: String = "Alert") =
        receipt.observe(owner, window, state, changes, null, listOf(title))

    @Test fun companionReadyAfterCutoffDoesNotInitiateTouch() {
        var deviceTime = 5000L
        val cutoff = deviceTime + 300L
        var tapped = false
        // Instrumentation starts in time but only obtains its picker root after the deadline.
        deviceTime += 350L
        assertThrows(TimeoutException::class.java) {
            tapWithinPickerBudget(cutoff, { deviceTime }) { tapped = true }
        }
        assertFalse(tapped)
    }

    @Test fun queuedClickAndAlertSurviveRemovalOfTheSnackbar() {
        // Recorded payloads are all that remains when the live picker tree has already cleared the notice.
        assertFalse(pane())
        assertFalse(receipt.observe(picker, 7, AccessibilityEvent.TYPE_VIEW_CLICKED, 0,
            "Photo taken on Dec 5, 2026", emptyList()))
        assertFalse(receipt.observe(picker, 7, AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, 1, null, emptyList()))
        assertFalse(pane(window = 9))
        assertFalse(pane(owner = "other"))
        assertFalse(pane(changes = AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_DISAPPEARED))
        assertFalse(pane(title = "Photos"))
        assertTrue(pane())
    }

    @Test fun anIgnoredTapOrATapOnAnotherControlCannotConfirmThePair() {
        assertFalse(pane())
        assertFalse(receipt.observe(picker, 7, AccessibilityEvent.TYPE_VIEW_CLICKED, 0, "Albums", emptyList()))
        assertFalse(pane())
    }
}
