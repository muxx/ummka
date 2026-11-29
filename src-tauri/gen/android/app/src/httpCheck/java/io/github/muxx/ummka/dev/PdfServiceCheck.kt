package io.github.muxx.ummka.dev

import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.ServiceConnection
import android.os.ParcelFileDescriptor
import java.io.File
import org.json.JSONObject

internal fun checkPdfService(context: Context, bytes: ByteArray) {
    val original = File.createTempFile("reader-", ".pdf", context.cacheDir)
    val tracked = object : ContextWrapper(context) {
        var bindings = 0
        override fun bindService(service: Intent, connection: ServiceConnection, flags: Int): Boolean {
            return super.bindService(service, connection, flags).also { if (it) bindings++ }
        }
        override fun unbindService(connection: ServiceConnection) {
            super.unbindService(connection)
            bindings--
        }
    }
    val reader = PdfClient(tracked)
    try {
        original.writeBytes(bytes)
        val doc = ParcelFileDescriptor.open(original, ParcelFileDescriptor.MODE_READ_ONLY).use { reader.open(it.fd) }
        try {
            val opened = JSONObject(doc.result())
            check(!opened.has("error")) { "Open fixture PDF returned ${opened.getString("error")}" }
            check(opened.getInt("pages") == 5 && tracked.bindings == 1)
            check(original.delete())
            original.writeText("different file")
            val second = JSONObject(doc.read(2))
            check(second.getString("text") == "Polar page two")
            check(second.getDouble("width") == 200.0 && second.getDouble("height") == 300.0)
            check(JSONObject(doc.read(3)).getString("text").isEmpty())
            check(JSONObject(doc.read(4)).getString("error") == "textLimit")
            check(JSONObject(doc.read(5)).getString("text") == "x".repeat(65536))
        } finally {
            doc.close()
        }
        doc.close()
        check(tracked.bindings == 0 && JSONObject(doc.read(1)).getString("error") == "closed")
        val damaged = ParcelFileDescriptor.open(original, ParcelFileDescriptor.MODE_READ_ONLY).use { reader.open(it.fd) }
        check(JSONObject(damaged.result()).getString("error") == "invalid" && tracked.bindings == 0)
    } finally {
        original.delete()
    }
}
