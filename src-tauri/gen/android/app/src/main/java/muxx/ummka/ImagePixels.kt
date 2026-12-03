package muxx.ummka

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import androidx.exifinterface.media.ExifInterface
import java.io.IOException
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.floor
import kotlin.math.sqrt

private const val OUTPUT_PIXELS = 1048576
private const val SOURCE_PIXELS = 33177600
private const val CARD_BYTES = 16L * 1024 * 1024
// Tags match the card raster header. WebP emits its tag in the native decoder.
private val cardFormats = mapOf("image/png" to 1, "image/jpeg" to 2, "image/gif" to 3, "image/avif" to 5, "image/heif" to 6, "image/heic" to 6, "image/bmp" to 7, "image/x-ms-bmp" to 7, "image/tiff" to 8)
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

internal fun readImageOrientation(file: ParcelFileDescriptor): ImageOrientation {
    val tag = try {
        ExifInterface(file.fileDescriptor).getAttributeInt(
            ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } catch (_: IOException) {
        throw PdfFailure("invalid")
    }
    // Reading metadata can advance the shared descriptor used for pixel decoding.
    try {
        Os.lseek(file.fileDescriptor, 0, OsConstants.SEEK_SET)
    } catch (_: android.system.ErrnoException) {
        throw PdfFailure("storage")
    }
    return ImageOrientation.entries.getOrElse(tag - 1) { ImageOrientation.NORMAL }
}

// In EXIF order. Transpose first, then mirror in the output axes.
// The bounded native WebP writer uses the same three flags.
internal enum class ImageOrientation(val transform: Int) {
    NORMAL(0), MIRROR_HORIZONTAL(1), ROTATE_180(3), MIRROR_VERTICAL(2),
    TRANSPOSE(4), ROTATE_90(5), TRANSVERSE(7), ROTATE_270(6);

    val swapsAxes: Boolean get() = transform and 4 != 0

    fun apply(bitmap: Bitmap): Bitmap {
        if (this == NORMAL) return bitmap
        val x = if (transform and 1 != 0) -1f else 1f
        val y = if (transform and 2 != 0) -1f else 1f
        val matrix = Matrix().apply {
            setValues(if (swapsAxes)
                floatArrayOf(0f, x, 0f, y, 0f, 0f, 0f, 0f, 1f)
            else
                floatArrayOf(x, 0f, 0f, 0f, y, 0f, 0f, 0f, 1f))
        }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, false)
    }
}

internal fun validateImageRequest(file: ParcelFileDescriptor, maxWidth: Int, maxHeight: Int, card: Boolean) {
    if (maxWidth <= 0 || maxHeight <= 0) throw PdfFailure("rasterBounds")
    val bytes = file.statSize
    if (card && bytes > CARD_BYTES) throw PdfFailure("rasterBounds")
    if (bytes < 0) throw PdfFailure("storage")
}

internal fun writeImagePixels(file: ParcelFileDescriptor, maxWidth: Int, maxHeight: Int, output: OutputStream, card: Boolean) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFileDescriptor(file.fileDescriptor, null, bounds)
    val rawWidth = bounds.outWidth
    val rawHeight = bounds.outHeight
    if (rawWidth <= 0 || rawHeight <= 0) throw PdfFailure("invalid")
    if (rawWidth.toLong() * rawHeight > SOURCE_PIXELS) throw PdfFailure("rasterBounds")
    val format = if (card) {
        cardFormats[bounds.outMimeType] ?: throw PdfFailure("invalid")
    } else {
        checkEnd(file, bounds.outMimeType)
        null
    }
    val orientation = if (card && bounds.outMimeType == "image/jpeg")
        readImageOrientation(file) else ImageOrientation.NORMAL
    val swapped = orientation.swapsAxes
    val w = if (swapped) rawHeight else rawWidth
    val h = if (swapped) rawWidth else rawHeight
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
        val fitted = Bitmap.createScaledBitmap(decoded,
            if (swapped) height else width, if (swapped) width else height, true)
        try {
            val frame = orientation.apply(fitted)
            try {
                val header = ByteBuffer.allocate(if (format != null) 20 else 8).order(ByteOrder.LITTLE_ENDIAN)
                if (format != null) header.putInt(w).putInt(h).putInt(format)
                output.write(header.putInt(width).putInt(height).array())
                writeRgba(frame, output)
            } finally {
                if (frame !== fitted) frame.recycle()
            }
        } finally {
            if (fitted !== decoded) fitted.recycle()
        }
    } finally {
        decoded.recycle()
    }
}

private fun writeRgba(frame: Bitmap, output: OutputStream) {
    // getPixels returns straight-alpha sRGB color ints from the platform bitmap.
    val colors = IntArray(minOf(frame.width, 2048))
    val rgba = ByteArray(colors.size * 4)
    for (y in 0 until frame.height) {
        var x = 0
        while (x < frame.width) {
            val count = minOf(frame.width - x, colors.size)
            frame.getPixels(colors, 0, count, x, y, count, 1)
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
}
