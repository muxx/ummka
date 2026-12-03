package muxx.ummka

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import androidx.annotation.Keep
import java.io.IOException

@Keep
internal class SaveDocument(private val activity: Activity) {
    private var pending: String? = null
    private external fun nativeWaiting(id: String): Boolean
    private external fun nativeResult(id: String, fd: Int)

    fun show(id: String, name: String, mime: String) {
        if (!nativeWaiting(id)) return
        if (pending != null || activity.isFinishing || activity.isDestroyed) {
            nativeResult(id, -2)
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, name)
        pending = id
        try {
            activity.startActivityForResult(intent, REQUEST_CODE)
            return
        } catch (_: ActivityNotFoundException) {
        } catch (_: SecurityException) {
        }
        pending = null
        nativeResult(id, -2)
    }

    fun receive(request: Int, result: Int, intent: Intent?): Boolean {
        if (request != REQUEST_CODE) return false
        val id = pending ?: return true
        pending = null
        if (!nativeWaiting(id)) return true
        val uri = intent?.data
        if (result != Activity.RESULT_OK || uri?.scheme != "content") {
            nativeResult(id, if (result == Activity.RESULT_CANCELED) -1 else -2)
            return true
        }
        Thread {
            val fd = try {
                activity.contentResolver.openFileDescriptor(uri, "w")?.use { it.detachFd() } ?: -2
            } catch (_: IOException) { -2 } catch (_: SecurityException) { -2 }
            nativeResult(id, fd)
        }.start()
        return true
    }

    fun save(state: Bundle) = state.putString(STATE, pending)
    fun restore(state: Bundle?) {
        pending = state?.getString(STATE)
        pending?.let { if (!nativeWaiting(it)) dismiss(it) }
    }
    fun dismiss(id: String) {
        if (pending == id) activity.finishActivity(REQUEST_CODE)
    }
    fun ownerClosed() {
        pending?.let { nativeResult(it, -1); dismiss(it) }
        pending = null
    }
    companion object {
        private const val REQUEST_CODE = 0x554E
        private const val STATE = "ummka.save-document.request"
    }
}
