package io.github.muxx.ummka.dev

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.DataInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.RandomAccessFile

/** A grant names one private record. Only the native cache can select the backing original. */
class OriginalViewerProvider : ContentProvider() {
    override fun onCreate() = true
    override fun getType(uri: Uri): String? = uri.getQueryParameter("media")
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw SecurityException("The original is read-only")
        return openOriginal(requireNotNull(context), uri)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val requested = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val columns = requested.filter { it == OpenableColumns.DISPLAY_NAME || it == OpenableColumns.SIZE }.toTypedArray()
        return openOriginal(requireNotNull(context), uri).use { file ->
            MatrixCursor(columns, 1).apply {
                val row = newRow()
                columns.forEach { name -> if (name == OpenableColumns.SIZE) row.add(file.statSize) else row.add(uri.getQueryParameter("name")) }
            }
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()

    companion object {
        private const val CANCELLED = 0
        private const val NO_VIEWER = 1
        private const val CHOOSER_OPENED = 2
        private fun authority(context: Context) = "${context.packageName}.original-viewer"
        private fun unavailable(): Nothing = throw FileNotFoundException("Original is unavailable")
        private fun String.isHex(size: Int) = length == size && all { it in '0'..'9' || it in 'a'..'f' }

        private fun record(file: File): String {
            val bytes = ByteArray(84)
            DataInputStream(file.inputStream()).use { input ->
                input.readFully(bytes)
                if (input.read() != -1) unavailable()
            }
            return String(bytes, Charsets.US_ASCII)
        }

        private fun openOriginal(context: Context, uri: Uri): ParcelFileDescriptor {
            val p = uri.pathSegments
            if (uri.authority != authority(context) || p.size != 5 || p[0] != "original" ||
                !p[1].isHex(64) || !p[2].isHex(32) || !p[3].isHex(64) || !p[4].isHex(32)) unavailable()
            val ticket = File(context.cacheDir, "viewer-originals/${p[1]}/${p[2]}/${p[3]}")
            val first = record(ticket)
            val name = first.substring(32)
            if (first.substring(0, 32) != p[4] || !name.isHex(52)) unavailable()
            val source = File(context.cacheDir, "originals/${p[1]}/ready/$name")
            val fd = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY)
            try {
                // Publication/rotation drops the ticket before replacing the source pathname.
                // Verify after open so a racing replacement cannot lend new bytes to an old URI.
                if (record(ticket) != first) unavailable()
                return fd
            } catch (error: Exception) {
                fd.close()
                throw error
            }
        }

        @Synchronized
        private fun <T> duringGrantChange(context: Context, action: () -> T): T =
            RandomAccessFile(File(context.noBackupFilesDir, "original-viewer.lock"), "rw").use { writer ->
                writer.channel.lock().use { action() }
            }

        fun show(activity: Activity, grant: String, displayName: String, mimeType: String): Int = duringGrantChange(activity) {
            if (activity.isFinishing || activity.isDestroyed) return@duringGrantChange CANCELLED
            val builder = Uri.Builder().scheme("content").authority(authority(activity)).appendPath("original")
            grant.split('/').forEach { builder.appendPath(it) }
            val uri = builder.appendQueryParameter("name", displayName).appendQueryParameter("media", mimeType).build()
            try {
                openOriginal(activity, uri).close()
            } catch (_: FileNotFoundException) {
                return@duringGrantChange CANCELLED
            }
            val view = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType)
                clipData = ClipData.newRawUri(displayName, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (view.resolveActivity(activity.packageManager) == null) return@duringGrantChange NO_VIEWER
            try {
                activity.startActivity(Intent.createChooser(view, null))
                CHOOSER_OPENED
            } catch (_: ActivityNotFoundException) {
                NO_VIEWER
            }
        }

        fun revoke(context: Context, scope: String) {
            val account = Uri.Builder().scheme("content").authority(authority(context))
                .appendPath("original").appendPath(scope).build()
            val directory = File(context.cacheDir, "viewer-originals")
            val active = File(directory, scope)
            val retired = File(directory, "$scope.retired")
            check(!retired.exists() || retired.deleteRecursively())
            duringGrantChange(context) {
                check(!active.exists() || active.renameTo(retired))
                context.revokeUriPermission(account, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            check(!retired.exists() || retired.deleteRecursively())
        }
    }
}
