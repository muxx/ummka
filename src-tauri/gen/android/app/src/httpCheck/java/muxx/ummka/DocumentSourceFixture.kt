package muxx.ummka

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Installed only in the isolated HTTP-check APK. No device documents are read. */
class DocumentSourceFixture : ContentProvider() {
    override fun onCreate(): Boolean {
        ImeLayoutCheckReceiver.install(requireNotNull(context).applicationContext as Application)
        return true
    }
    override fun getType(uri: Uri) = when (val key = uri.lastPathSegment.orEmpty()) {
        "draft-composer-slow" -> "image/bmp"
        "draft-composer-video" -> "video/mp4"
        else -> if (isImage(key)) "image/png" else "application/octet-stream"
    }
    private val openState = AtomicInteger()
    private val absentRestored = AtomicBoolean()
    private val absentOpens = AtomicInteger()
    @Volatile private var writer: ParcelFileDescriptor? = null

    private val video by lazy {
        requireNotNull(context).resources.openRawResource(R.raw.ummka_gallery).use { it.readBytes() }
    }

    private fun isImage(key: String) = key in setOf("draft-draft-photo", "draft-composer-slow", "draft-composer-ready", "draft-composer-held", "draft-composer-gallery")

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, order: String?): Cursor {
        val key = uri.lastPathSegment.orEmpty()
        val size: Long? = when (uri.lastPathSegment) {
            "range" -> 5L
            "short" -> 9L
            "open-state" -> openState.get().toLong()
            "pipe-closed" -> {
                val fd = writer
                if (fd == null) 0L else {
                    val poll = StructPollfd().apply {
                        this.fd = fd.fileDescriptor
                        events = OsConstants.POLLOUT.toShort()
                    }
                    Os.poll(arrayOf(poll), 0)
                    if ((poll.revents.toInt() and OsConstants.POLLERR) != 0) {
                        fd.close()
                        writer = null
                        1L
                    } else 0L
                }
            }
            "draft-draft-photo", "draft-composer-ready", "draft-composer-held", "draft-composer-gallery" -> 72L
            "draft-composer-video" -> video.size.toLong()
            "draft-composer-slow" -> null
            "draft-reading", "draft-stream" -> null
            "draft-absent-opens" -> absentOpens.get().toLong()
            "draft-restore" -> {
                absentRestored.set(true)
                null
            }
            else -> if (key.startsWith("draft-")) key.removePrefix("draft-").length.toLong() else null
        }
        return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE, Document.COLUMN_MIME_TYPE)).apply {
            val name = when (key) {
                "draft-composer-slow" -> "composer-slow.bmp"
                "draft-composer-video" -> "composer-video.mp4"
                else -> if (isImage(key)) key.removePrefix("draft-") + ".png" else if (key.startsWith("draft-")) "${key.removePrefix("draft-")}.txt" else "облако.bin"
            }
            addRow(arrayOf<Any?>(name, size, getType(uri)))
        }
    }

    // ContentResolver routes openAssetFileDescriptor("r") through typed assets.
    override fun openTypedAssetFile(uri: Uri, mimeTypeFilter: String, opts: Bundle?, signal: CancellationSignal?): AssetFileDescriptor {
        require(mimeTypeFilter == "*/*")
        val key = uri.lastPathSegment.orEmpty()
        if (key.startsWith("draft-")) {
            val name = key.removePrefix("draft-")
            if (name == "absent") {
                absentOpens.incrementAndGet()
                if (!absentRestored.get()) throw FileNotFoundException()
            }
            val pipe = ParcelFileDescriptor.createReliablePipe()
            if (name == "reading") {
                Os.write(pipe[1].fileDescriptor, "chunk".toByteArray(), 0, 5)
                writer = pipe[1]
            } else {
                ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use {
                    if (key == "draft-composer-slow") it.write(android.util.Base64.decode("Qk0+AAAAAAAAADYAAAAoAAAAAgAAAAEAAAABABgAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AP8AAAA=", android.util.Base64.DEFAULT))
                    else if (key == "draft-composer-video") it.write(video)
                    else if (isImage(key)) it.write(android.util.Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC", android.util.Base64.DEFAULT))
                    else it.write((if (name == "stream") "cloud" else name).toByteArray())
                }
            }
            return AssetFileDescriptor(pipe[0], 0, AssetFileDescriptor.UNKNOWN_LENGTH)
        }
        if (uri.lastPathSegment == "await-open") {
            val stopped = CountDownLatch(1)
            val cancel = requireNotNull(signal)
            cancel.setOnCancelListener {
                openState.set(2)
                stopped.countDown()
            }
            openState.set(1)
            check(stopped.await(10, TimeUnit.SECONDS))
            cancel.throwIfCanceled()
            throw FileNotFoundException()
        }
        if (uri.lastPathSegment in setOf("range", "unknown-range", "whole")) {
            val file = File(requireNotNull(context).cacheDir, "ummka-document-fixture.bin")
            file.writeBytes("PRIVATEhelloTRAILER".toByteArray())
            val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            return if (uri.lastPathSegment != "whole") AssetFileDescriptor(fd, 7, 5)
                else AssetFileDescriptor(fd, 0, AssetFileDescriptor.UNKNOWN_LENGTH)
        }
        val pipe = ParcelFileDescriptor.createReliablePipe()
        when (uri.lastPathSegment) {
            "paused" -> writer = pipe[1]
            "failure" -> pipe[1].closeWithError("fixture document unavailable")
            "stream", "short" -> ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { it.write("cloud".toByteArray()) }
            else -> {
                pipe.forEach { it.close() }
                throw FileNotFoundException()
            }
        }
        return AssetFileDescriptor(pipe[0], 0, AssetFileDescriptor.UNKNOWN_LENGTH)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?): Int = throw UnsupportedOperationException()
}
