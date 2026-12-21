package muxx.ummka

import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.ServiceConnection
import android.os.DeadObjectException
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.json.JSONObject

// Exercise the same Binder client and binary pipe on Android 24 and the current target.
internal fun checkImageService(context: Context, png: ByteArray) {
    val file = File.createTempFile("sample-image", null, context.cacheDir)
    try {
        file.writeBytes(png)
        checkReaderReconnect(context, file)
        val tracked = TrackedBindings(context)
        val client = PdfClient(tracked)
        val (abandoned, brokenOutput) = ParcelFileDescriptor.createPipe()
        abandoned.close()
        val brokenResult = brokenOutput.use {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { input ->
                client.image(input.fd, 200, 200, brokenOutput.fd)
            }
        }
        check(brokenResult != "null" && JSONObject(brokenResult).getString("error") == "storage") {
            "Expected an image storage error when the consumer closed the pipe, received $brokenResult"
        }

        check(tracked.binds == 1 && tracked.releases == 1)
        client.imageBinding().use { binding ->
            repeat(2) {
                val (source, output) = ParcelFileDescriptor.createPipe()
                val read = FutureTask {
                    ParcelFileDescriptor.AutoCloseInputStream(source).use { it.readBytes() }
                }
                Thread(read, "test-attachment-image").start()
                val result = output.use {
                    ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { input ->
                        binding.image(input.fd, 200, 200, output.fd, false)
                    }
                }
                check(result == "null") { "Image service returned $result" }
                val bytes = read.get(5, TimeUnit.SECONDS)
                val header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
                check(bytes.size == 40 && header.int == 4 && header.int == 2)
                check(bytes.sliceArray(8..15).contentEquals(byteArrayOf(-1, 0, 0, -1, 0, -1, 0, -128)))
                check(bytes.sliceArray(24..27).contentEquals(byteArrayOf(12, 50, 100, -1)))
                check(tracked.binds == 2 && tracked.releases == 1)
            }
        }
        check(tracked.binds == 2 && tracked.releases == 2)
    } finally {
        file.delete()
    }
}

// Simulate Android restarting the service on a still-bound connection.
private fun checkReaderReconnect(context: Context, file: File) {
    val name = ComponentName(context, PdfReaderService::class.java)
    var calls = 0
    fun reader(expected: Int) = object : IPdfReader.Stub() {
        override fun open(file: ParcelFileDescriptor, result: PdfOpenResult) = error("Unexpected PDF")
        override fun image(file: ParcelFileDescriptor, width: Int, height: Int, output: ParcelFileDescriptor, card: Boolean): String? {
            check(++calls == expected) { "Used a stale reader after reconnect" }
            return null
        }
    }
    var binds = 0
    var active: ReaderConnection? = null
    val local = object : ContextWrapper(context) {
        override fun bindService(service: Intent, connection: ServiceConnection, flags: Int): Boolean {
            check(active == null && connection is ReaderConnection)
            active = connection
            when (++binds) {
                1 -> connection.onServiceConnected(name, reader(1))
                2 -> connection.onServiceConnected(name, reader(3))
                3 -> connection.onNullBinding(name)
                else -> error("Unexpected bind")
            }
            return true
        }
        override fun unbindService(connection: ServiceConnection) {
            check(active === connection)
            active = null
        }
    }
    PdfBinding(local).use { binding ->
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
            fun read() = binding.image(fd.fd, 1, 1, fd.fd, false)
            check(read() == "null")
            val original = checkNotNull(active)
            original.onServiceDisconnected(name)
            original.onServiceConnected(name, reader(2))
            check(read() == "null" && binds == 1)
            original.onServiceDisconnected(name)
            check(read() == "null" && binds == 2)
            checkNotNull(active).onBindingDied(name)
            original.onServiceConnected(name, reader(99))
            check(JSONObject(read()).getString("error") == "closed")
        }
    }
    check(calls == 3 && binds == 3 && active == null)
}

// Wait for pixels to reach the pipe, then read an already-open PDF while its consumer pauses.
internal fun checkImageWhileReadingPdf(context: Context, doc: PdfBinding, png: ByteArray) {
    val file = File.createTempFile("wide-image", ".png", context.cacheDir)
    try {
        file.writeBytes(png)
        val (source, output) = ParcelFileDescriptor.createPipe()
        val writing = FutureTask {
            output.use {
                ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { input ->
                    PdfClient(context).image(input.fd, 4096, 4096, output.fd)
                }
            }
        }
        Thread(writing, "test-wide-image").start()
        DataInputStream(ParcelFileDescriptor.AutoCloseInputStream(source)).use { pixels ->
            val bytes = ByteArray(8)
            pixels.readFully(bytes)
            val header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            check(header.int == 2896 && header.int == 362)

            val reading = FutureTask { JSONObject(doc.read(2)).getString("text") }
            Thread(reading, "test-pdf-during-image").start()
            check(reading.get(5, TimeUnit.SECONDS) == "Polar page two")
            check(!writing.isDone) { "The image should still be waiting for its consumer" }

            check(pixels.readBytes().size == 2896 * 362 * 4)
            check(writing.get(5, TimeUnit.SECONDS) == "null")
        }
    } finally {
        file.delete()
    }
}

// No disconnect callback. The proxy still looks alive at the second dispatch.
internal class DyingReader : IPdfReader.Stub() {
    var calls = 0

    override fun open(file: ParcelFileDescriptor, result: PdfOpenResult) = error("Unexpected PDF")

    override fun image(file: ParcelFileDescriptor, width: Int, height: Int, output: ParcelFileDescriptor, card: Boolean): String? {
        val frame = ByteBuffer.allocate(40).order(ByteOrder.LITTLE_ENDIAN).putInt(4).putInt(2).array()
        if (++calls == 1) {
            Os.write(output.fileDescriptor, frame, 0, frame.size)
            return null
        }
        Os.lseek(file.fileDescriptor, 0, OsConstants.SEEK_END)
        Os.write(output.fileDescriptor, frame, 0, 4)
        throw DeadObjectException()
    }
}
