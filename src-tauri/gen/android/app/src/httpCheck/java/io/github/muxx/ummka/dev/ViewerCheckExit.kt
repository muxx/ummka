package io.github.muxx.ummka.dev

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Process
import java.io.File

/** Only the disposable httpCheck APK contains this entry point. A force-stop would revoke the OS grant. */
class ViewerCheckExit : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        check(context.packageName.endsWith(".httpcheck"))
        if (intent.action == "io.github.muxx.ummka.test.EVICT_ORIGINAL") {
            val scope = requireNotNull(intent.getStringExtra("scope"))
            check(scope.matches(Regex("[0-9a-f]{64}")))
            val id = "CacheRestart01234567890123".toByteArray().joinToString("") { "%02x".format(it) }
            check(File(context.cacheDir, "originals/$scope/ready/$id").delete())
            resultData = "ummka-evicted-fixture-original"
            return
        }
        resultData = "ummka-exiting-fixture-process"
        Handler(Looper.getMainLooper()).post { Process.killProcess(Process.myPid()) }
    }
}
