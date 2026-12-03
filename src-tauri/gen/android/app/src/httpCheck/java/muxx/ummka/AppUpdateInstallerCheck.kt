package muxx.ummka

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.content.pm.PackageInfoCompat
import java.io.File

@Suppress("DEPRECATION")
internal fun checkAppUpdateInstaller(context: Context) {
    val pm = context.packageManager
    val uri = Uri.parse("content://${context.packageName}.fileprovider/update.apk")
    val explicit = updateInstallerIntent(context, uri)
    val implicit = Intent(explicit).setComponent(null)
    val handlers = pm.queryIntentActivities(implicit, PackageManager.MATCH_DEFAULT_ONLY)
    check(handlers.any { it.activityInfo.packageName == context.packageName })
    val target = requireNotNull(explicit.resolveActivityInfo(pm, 0))
    check(target.packageName != context.packageName)
    check((target.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0)
    check(pm.checkPermission(android.Manifest.permission.INSTALL_PACKAGES, target.packageName) == PackageManager.PERMISSION_GRANTED)

    val installed = pm.getPackageInfo(context.packageName, 0)
    val code = PackageInfoCompat.getLongVersionCode(installed)
    val folder = File(context.cacheDir, "app-update-cache-check")
    check(folder.isDirectory || folder.mkdir())
    val apk = File(folder, "verified.apk")
    try {
        File(context.applicationInfo.sourceDir).copyTo(apk, overwrite = true)
        val interrupted = File.createTempFile("update-", ".part", folder)
        interrupted.writeBytes(byteArrayOf(1))
        retireInstalledUpdates(context, folder, code - 1)
        check(!interrupted.exists())
        check(apk.isFile)
        retireInstalledUpdates(context, folder, code)
        check(!apk.exists())
    } finally {
        folder.deleteRecursively()
    }
}
