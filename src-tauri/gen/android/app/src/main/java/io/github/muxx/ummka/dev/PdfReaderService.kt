package io.github.muxx.ummka.dev

import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.Process
import androidx.annotation.Keep
import java.io.IOException

@Keep
internal class PdfFailure(message: String) : RuntimeException(message)

@Keep
private object IsolatedPdf {
    init { System.loadLibrary("ummka_pdf_reader") }

    @JvmStatic external fun open(fd: Int, pageCount: IntArray): Long
    @JvmStatic external fun read(handle: Long, number: Int, dimensions: FloatArray, includeText: Boolean): String?
    @JvmStatic external fun render(handle: Long, number: Int, pageWidth: Int, x: Int, y: Int, width: Int, height: Int, output: Int)
    @JvmStatic external fun close(handle: Long)
}

class PdfReaderService : Service() {
    // PDFium requires serialized calls even when documents differ.
    private val documents = mutableSetOf<Document>()
    @Volatile private var stopped = false

    private fun <T> withEngine(action: () -> T): T = synchronized(documents) {
        if (stopped) throw PdfFailure("closed")
        action()
    }

    private inner class Document(private val handle: Long) : IPdfDocument.Stub() {
        override fun readPage(number: Int, includeText: Boolean): PdfPageResult = PdfPageResult().also { result ->
            try {
                withEngine {
                    if (this !in documents) throw PdfFailure("closed")
                    val dimensions = FloatArray(2)
                    result.text = IsolatedPdf.read(handle, number, dimensions, includeText)
                    result.width = dimensions[0]
                    result.height = dimensions[1]
                }
            } catch (failure: PdfFailure) {
                result.error = failure.message
            }
        }

        override fun render(page: Int, pageWidth: Int, x: Int, y: Int, width: Int, height: Int, output: ParcelFileDescriptor): String? = output.use {
            try {
                withEngine {
                    if (this !in documents) throw PdfFailure("closed")
                    IsolatedPdf.render(handle, page, pageWidth, x, y, width, height, output.fd)
                }
                null
            } catch (failure: PdfFailure) {
                failure.message ?: "storage"
            }
        }

        override fun close() = synchronized(documents) {
            if (documents.remove(this)) IsolatedPdf.close(handle)
        }
    }

    private val reader = object : IPdfReader.Stub() {
        override fun image(file: ParcelFileDescriptor, width: Int, height: Int, output: ParcelFileDescriptor, card: Boolean): String? =
            try {
                file.use {
                    output.use {
                        if (stopped) throw PdfFailure("closed")
                        validateImageRequest(file, width, height, card)
                        // The shared Rust decoder holds its permit until the pipe is drained.
                        if (card && isCardWebp(file)) {
                            CardWebp.write(file, width, height, output)
                        } else {
                            ParcelFileDescriptor.AutoCloseOutputStream(output).buffered().use { sink ->
                                writeImagePixels(file, width, height, sink, card)
                                // Android 7 FilterOutputStream.close swallows IOException from flush.
                                sink.flush()
                            }
                        }
                    }
                }
                null
            } catch (failure: PdfFailure) {
                failure.message ?: "invalid"
            } catch (_: IOException) {
                "storage"
            }

        override fun open(file: ParcelFileDescriptor, result: PdfOpenResult): IPdfDocument? = file.use {
            try {
                withEngine {
                    val pages = IntArray(1)
                    val doc = Document(IsolatedPdf.open(file.fd, pages))
                    documents.add(doc)
                    result.pages = pages[0]
                    doc
                }
            } catch (failure: PdfFailure) {
                result.error = failure.message
                null
            }
        }
    }

    override fun onBind(intent: Intent): IBinder {
        check(!Process.isApplicationUid(Process.myUid()))
        return reader
    }

    override fun onDestroy() {
        synchronized(documents) {
            stopped = true
            documents.toList().forEach { it.close() }
        }
        super.onDestroy()
    }
}
