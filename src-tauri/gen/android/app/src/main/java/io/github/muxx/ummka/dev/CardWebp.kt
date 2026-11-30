package io.github.muxx.ummka.dev

import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import androidx.annotation.Keep
import java.nio.ByteBuffer

internal fun isCardWebp(source: ParcelFileDescriptor): Boolean {
    val prefix = ByteArray(12)
    val count = try {
        Os.pread(source.fileDescriptor, prefix, 0, prefix.size, 0)
    } catch (_: ErrnoException) {
        throw PdfFailure("storage")
    }
    if (count != prefix.size) return false
    val header = ByteBuffer.wrap(prefix)
    return header.getInt(0) == 0x52494646 && header.getInt(8) == 0x57454250  // RIFF, WEBP
}

@Keep
internal object CardWebp {
    init { System.loadLibrary("ummka_card_webp") }

    @JvmStatic private external fun render(source: Int, width: Int, height: Int, transform: Int, output: Int): Int

    fun write(source: ParcelFileDescriptor, width: Int, height: Int, output: ParcelFileDescriptor) {
        val orientation = readImageOrientation(source)
        when (render(source.fd, width, height, orientation.transform, output.fd)) {
            0 -> Unit
            1 -> throw PdfFailure("invalid")
            7 -> throw PdfFailure("rasterBounds")
            else -> throw PdfFailure("storage")
        }
    }
}
