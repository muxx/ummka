package muxx.ummka

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

@Suppress("DEPRECATION")
internal fun updateInstallerIntent(context: Context, apk: Uri): Intent {
    val pm = context.packageManager
    val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(apk, "application/vnd.android.package-archive")
    val matches = pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY or PackageManager.MATCH_SYSTEM_ONLY)
    val installer = matches.first { match ->
        pm.checkPermission(android.Manifest.permission.INSTALL_PACKAGES, match.activityInfo.packageName) ==
            PackageManager.PERMISSION_GRANTED
    }.activityInfo
    return intent.setClassName(installer.packageName, installer.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}

@Suppress("DEPRECATION")
internal fun retireInstalledUpdates(context: Context, folder: File, installedCode: Long) {
    folder.listFiles()?.forEach { file ->
        if (file.extension == "part") {
            check(file.delete())
            return@forEach
        }
        if (file.extension != "apk") return@forEach
        val archive = context.packageManager.getPackageArchiveInfo(file.path, 0)
        if (archive == null || archive.packageName != context.packageName ||
            PackageInfoCompat.getLongVersionCode(archive) <= installedCode) {
            check(file.delete())
        }
    }
}

@TauriPlugin
class AppUpdatesPlugin(private val host: Activity) : Plugin(host) {
    private val worker = Executors.newSingleThreadExecutor()
    private val releases = "https://github.com/muxx/ummka/releases"
    private data class Offer(val version: String, val code: Long, val sha256: String)
    // Read and mutate only on the serial worker. A consented version stays pinned until a new check.
    private var offer: Offer? = null

    private fun <T> read(url: String, consume: (java.io.InputStream) -> T): T {
        val connection = URL(url).openConnection() as HttpsURLConnection
        connection.connectTimeout = 15000
        connection.readTimeout = 30000
        try {
            check(connection.responseCode == 200)
            return connection.inputStream.use(consume)
        } finally {
            connection.disconnect()
        }
    }

    private fun perform(invoke: Invoke, action: () -> Unit) {
        worker.execute {
            try { action() } catch (_: Exception) { invoke.reject("Update unavailable") }
        }
    }

    @Suppress("DEPRECATION")
    @Command
    fun check(invoke: Invoke) = perform(invoke) {
        val installed = host.packageManager.getPackageInfo(host.packageName, 0)
        val installedCode = PackageInfoCompat.getLongVersionCode(installed)
        retireInstalledUpdates(host, File(host.cacheDir, "app-updates"), installedCode)
        val manifest = read("$releases/latest/download/latest.json") {
            JSONObject(it.bufferedReader().readText())
        }
        val version = manifest.getString("version")
        require(Regex("[0-9]+\\.[0-9]+\\.[0-9]+").matches(version))
        val apk = manifest.getJSONObject("android")
        val hash = apk.getString("sha256")
        require(Regex("[0-9a-f]{64}").matches(hash))
        val code = apk.getLong("versionCode")
        offer = if (code > installedCode)
            Offer(version, code, hash) else null
        val result = JSObject()
        offer?.let { result.put("version", it.version); result.put("downloaded", packageFile(it).isFile) }
        invoke.resolve(result)
    }

    @Suppress("DEPRECATION")
    private fun verify(file: File, update: Offer) {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        require(digest.digest().joinToString("") { "%02x".format(it) } == update.sha256)
        val pm = host.packageManager
        val apk = requireNotNull(pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES))
        val installed = pm.getPackageInfo(host.packageName, PackageManager.GET_SIGNATURES)
        require(apk.packageName == installed.packageName && apk.versionName == update.version)
        require(PackageInfoCompat.getLongVersionCode(apk) == update.code && update.code > PackageInfoCompat.getLongVersionCode(installed))
        val signers = requireNotNull(installed.signatures)
        require(signers.isNotEmpty() && signers.toSet() == apk.signatures?.toSet())
    }

    private fun packageFile(update: Offer) = File(File(host.cacheDir, "app-updates"), "${update.sha256}.apk")

    @Command
    fun download(invoke: Invoke) = perform(invoke) {
        val update = requireNotNull(offer)
        require(update.version == invoke.getArgs().getString("version"))
        val apk = packageFile(update)
        val folder = requireNotNull(apk.parentFile)
        check(folder.isDirectory || folder.mkdir())
        folder.listFiles()?.filter { it != apk }?.forEach { check(it.delete()) }
        if (!apk.exists()) {
            val part = File.createTempFile("update-", ".part", folder)
            try {
                read("$releases/download/v${update.version}/ummka-android-arm64.apk") { input ->
                    part.outputStream().use { output -> input.copyTo(output) }
                }
                verify(part, update)
                check(part.renameTo(apk))
            } finally { part.delete() }
        } else {
            try { verify(apk, update) } catch (e: Exception) { apk.delete(); throw e }
        }
        invoke.resolve()
    }

    @Command
    fun install(invoke: Invoke) = perform(invoke) {
        val update = requireNotNull(offer)
        require(update.version == invoke.getArgs().getString("version"))
        val apk = packageFile(update)
        try {
            verify(apk, update)
        } catch (_: Exception) {
            apk.delete()
            invoke.resolve(JSObject().put("status", "missingDownload"))
            return@perform
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !host.packageManager.canRequestPackageInstalls()) {
            invoke.resolve(JSObject().put("status", "permission"))
        } else {
            val uri = FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", apk)
            show(invoke, updateInstallerIntent(host, uri), "installer")
        }
    }

    private fun show(invoke: Invoke, intent: Intent, status: String) {
        host.runOnUiThread {
            try { host.startActivity(intent); invoke.resolve(JSObject().put("status", status)) }
            catch (_: RuntimeException) { invoke.reject("System action unavailable") }
        }
    }

    @Command
    fun openSettings(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) { invoke.reject("Unavailable"); return }
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${host.packageName}"))
        host.runOnUiThread {
            try { startActivityForResult(invoke, intent, "returnedFromSettings") }
            catch (_: RuntimeException) { invoke.reject("Settings unavailable") }
        }
    }

    @Suppress("UNUSED_PARAMETER")
    @ActivityCallback
    fun returnedFromSettings(invoke: Invoke, result: ActivityResult) {
        val allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || host.packageManager.canRequestPackageInstalls()
        invoke.resolve(JSObject().put("allowed", allowed))
    }
}
