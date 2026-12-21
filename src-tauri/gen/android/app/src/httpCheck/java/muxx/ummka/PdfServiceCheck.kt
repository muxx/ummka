package muxx.ummka

import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.ServiceConnection
import android.os.ParcelFileDescriptor
import java.io.File
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.json.JSONObject

internal class TrackedBindings(context: Context) : ContextWrapper(context) {
    var binds = 0
    var releases = 0
    val bindings get() = binds - releases

    override fun bindService(service: Intent, connection: ServiceConnection, flags: Int): Boolean =
        super.bindService(service, connection, flags).also { if (it) binds++ }

    override fun unbindService(connection: ServiceConnection) {
        super.unbindService(connection)
        releases++
    }
}

private fun checkRegion(doc: PdfBinding, number: Int, x: Int, y: Int, size: Int) {
    val (source, output) = ParcelFileDescriptor.createPipe()
    val pixels = FutureTask {
        ParcelFileDescriptor.AutoCloseInputStream(source).use { it.readBytes() }
    }
    Thread(pixels, "test-pdf-region").start()
    val result = output.use { doc.render(number, 200, x, y, size, size, it.fd) }
    check(result == "null") { "Render failed: $result" }
    val rgba = pixels.get(5, TimeUnit.SECONDS)
    check(rgba.size == size * size * 4)
    check(rgba[0] == (-1).toByte() && rgba[1] == 0.toByte() && rgba[2] == 0.toByte() && rgba[3] == (-1).toByte())
}

internal fun checkPdfService(context: Context, bytes: ByteArray, wideImage: ByteArray, unicode: ByteArray, omitted: ByteArray) {
    val original = File.createTempFile("reader-", ".pdf", context.cacheDir)
    val tracked = TrackedBindings(context)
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
            for ((number, expected) in listOf(1 to (320 to 480), 2 to (200 to 300), 3 to (200 to 300), 4 to (14000 to 200), 5 to (14000 to 200))) {
                val size = JSONObject(doc.read(number, false))
                check(!size.has("text") && size.getDouble("width") == expected.first.toDouble() && size.getDouble("height") == expected.second.toDouble())
            }
            val second = JSONObject(doc.read(2))
            check(second.getString("text") == "Polar page two")
            check(second.getDouble("width") == 200.0 && second.getDouble("height") == 300.0)
            checkImageWhileReadingPdf(context, doc, wideImage)
            val (abandoned, output) = ParcelFileDescriptor.createPipe()
            abandoned.close()
            val failed = output.use { doc.render(2, 200, 40, 30, 2, 2, it.fd) }
            check(JSONObject(failed).getString("error") == "storage")
            checkRegion(doc, 2, 40, 30, 128)
            checkRegion(doc, 3, 160, 270, 16)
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
        original.writeBytes(unicode)
        val mapped = ParcelFileDescriptor.open(original, ParcelFileDescriptor.MODE_READ_ONLY).use { reader.open(it.fd) }
        try {
            check(JSONObject(mapped.read(1)).getString("text") == "𝄞Я\r\nxЯ𝄞")
            check(JSONObject(mapped.read(2)).getString("text") == "x".repeat(1023) + "𝄞Я")
            check(JSONObject(mapped.read(3)).getString("text") == "𝄞".repeat(32768))
            check(JSONObject(mapped.read(4)).getString("error") == "textLimit")
        } finally {
            mapped.close()
        }
        original.writeBytes(omitted)
        val filtered = ParcelFileDescriptor.open(original, ParcelFileDescriptor.MODE_READ_ONLY).use { reader.open(it.fd) }
        try {
            for ((number, units) in listOf(1 to 2049, 2 to 65536)) {
                check(JSONObject(filtered.read(number)).getString("text") == "x".repeat(units - 2) + "Яx")
            }
            check(JSONObject(filtered.read(3)).getString("error") == "textLimit")
        } finally {
            filtered.close()
        }
        check(tracked.bindings == 0)
    } finally {
        original.delete()
    }
}
