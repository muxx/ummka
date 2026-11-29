package io.github.muxx.ummka.dev

import android.content.Context
import android.os.ParcelFileDescriptor
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

// Exercise the same Binder client and binary pipe on Android 24 and the current target.
internal fun checkImageService(context: Context, png: ByteArray) {
    val file = File.createTempFile("sample-image", null, context.cacheDir)
    try {
        file.writeBytes(png)
        val (source, output) = ParcelFileDescriptor.createPipe()
        val read = FutureTask {
            ParcelFileDescriptor.AutoCloseInputStream(source).use { it.readBytes() }
        }
        Thread(read, "test-attachment-image").start()
        val result = output.use {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { input ->
                PdfClient(context).image(input.fd, 200, 200, output.fd)
            }
        }
        check(result == "null") { "Image service returned $result" }
        val bytes = read.get(5, TimeUnit.SECONDS)
        val header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        check(bytes.size == 40 && header.int == 4 && header.int == 2)
        check(bytes.sliceArray(8..15).contentEquals(byteArrayOf(-1, 0, 0, -1, 0, -1, 0, -128)))
        check(bytes.sliceArray(24..27).contentEquals(byteArrayOf(12, 50, 100, -1)))
    } finally {
        file.delete()
    }
}
