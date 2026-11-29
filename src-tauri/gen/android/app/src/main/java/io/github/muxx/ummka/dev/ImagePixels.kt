package io.github.muxx.ummka.dev

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.ParcelFileDescriptor
import android.system.Os
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.floor
import kotlin.math.sqrt

private const val OUTPUT_PIXELS = 1048576
private const val SOURCE_PIXELS = 33177600
private val pngEnd = byteArrayOf(0, 0, 0, 0, 73, 69, 78, 68, -82, 66, 96, -126)
private val jpegEnd = byteArrayOf(-1, -39)

// BitmapFactory on older Android versions can still return pixels for a truncated image.
// The Mattermost encoder finishes each PNG/JPEG with its standard end marker.
private fun checkEnd(file: ParcelFileDescriptor, type: String?) {
    val expected = when (type) {
        "image/png" -> pngEnd
        "image/jpeg" -> jpegEnd
        else -> throw PdfFailure("invalid")
    }
    val offset = file.statSize - expected.size
    if (offset < 0) throw PdfFailure("invalid")
    val actual = ByteArray(expected.size)
    val count = try {
        Os.pread(file.fileDescriptor, actual, 0, actual.size, offset)
    } catch (_: android.system.ErrnoException) {
        throw PdfFailure("storage")
    }
    if (count != actual.size || !actual.contentEquals(expected)) throw PdfFailure("invalid")
}

internal fun writeImagePixels(file: ParcelFileDescriptor, maxWidth: Int, maxHeight: Int, output: OutputStream) {
    if (maxWidth <= 0 || maxHeight <= 0) throw PdfFailure("rasterBounds")
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFileDescriptor(file.fileDescriptor, null, bounds)
    val w = bounds.outWidth
    val h = bounds.outHeight
    if (w <= 0 || h <= 0) throw PdfFailure("invalid")
    if (w.toLong() * h > SOURCE_PIXELS) throw PdfFailure("rasterBounds")
    checkEnd(file, bounds.outMimeType)
    val scale = minOf(1.0, maxWidth.toDouble() / w, maxHeight.toDouble() / h,
        sqrt(OUTPUT_PIXELS.toDouble() / (w.toLong() * h)), OUTPUT_PIXELS.toDouble() / maxOf(w, h))
    val width = maxOf(1, floor(w * scale).toInt())
    val height = maxOf(1, floor(h * scale).toInt())
    var sample = 1
    while (sample * 2L * maxOf(width, height) <= maxOf(w, h)) sample *= 2
    val options = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = BitmapFactory.decodeFileDescriptor(file.fileDescriptor, null, options)
        ?: throw PdfFailure("invalid")
    try {
        val fitted = Bitmap.createScaledBitmap(decoded, width, height, true)
        try {
            output.write(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
                .putInt(width).putInt(height).array())
            // getPixels returns straight-alpha sRGB color ints from the platform bitmap.
            val colors = IntArray(minOf(width, 2048))
            val rgba = ByteArray(colors.size * 4)
            for (y in 0 until height) {
                var x = 0
                while (x < width) {
                    val count = minOf(width - x, colors.size)
                    fitted.getPixels(colors, 0, count, x, y, count, 1)
                    for (i in 0 until count) {
                        val c = colors[i]
                        rgba[4 * i] = (c ushr 16).toByte()
                        rgba[4 * i + 1] = (c ushr 8).toByte()
                        rgba[4 * i + 2] = c.toByte()
                        rgba[4 * i + 3] = (c ushr 24).toByte()
                    }
                    output.write(rgba, 0, count * 4)
                    x += count
                }
            }
        } finally {
            if (fitted !== decoded) fitted.recycle()
        }
    } finally {
        decoded.recycle()
    }
}
