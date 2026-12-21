package muxx.ummka

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import androidx.annotation.Keep
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.json.JSONObject

@Keep
class PdfClient(private val context: Context) {
    fun open(fd: Int): PdfBinding = PdfBinding(context).also { it.open(fd) }

    fun imageBinding(): PdfBinding = PdfBinding(context)

    fun image(fd: Int, width: Int, height: Int, output: Int, card: Boolean = false): String =
        imageBinding().use { it.image(fd, width, height, output, card) }
}

@Keep
class PdfBinding(private val context: Context) : ServiceConnection, AutoCloseable {
    @Volatile private var ready = CompletableFuture<IPdfReader>()
    private var document: IPdfDocument? = null
    private var bound = false
    private var count = 0
    private var failure: String? = null

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        ready.complete(IPdfReader.Stub.asInterface(binder))
    }
    override fun onServiceDisconnected(name: ComponentName) {
        // Android keeps the binding and can deliver a new proxy on this connection.
        if (ready.isDone) ready = CompletableFuture()
    }
    override fun onBindingDied(name: ComponentName) = ready.obtrudeException(RemoteException())
    override fun onNullBinding(name: ComponentName) = ready.obtrudeException(RemoteException())

    // Rust calls open, read and close on a blocking worker. Android delivers
    // ServiceConnection callbacks on the application's main thread.
    internal fun open(fd: Int) {
        failure = withReader { reader ->
            val info = PdfOpenResult()
            document = ParcelFileDescriptor.fromFd(fd).use { reader.open(it, info) }
            count = info.pages
            if (count > 0 && document != null && info.error == null) null else fixedReason(info.error)
        }
        if (failure != null) close()
    }

    // The Rust decoder serializes calls and releases the binding when its queue drains.
    fun image(fd: Int, width: Int, height: Int, output: Int, card: Boolean): String {
        val error = withReader { reader ->
            ParcelFileDescriptor.fromFd(fd).use { source ->
                ParcelFileDescriptor.fromFd(output).use { sink ->
                    reader.image(source, width, height, sink, card)?.let { fixedReason(it) }
                }
            }
        }
        return error?.let { errorJson(it) } ?: "null"
    }

    private fun withReader(action: (IPdfReader) -> String?): String? = try {
        if (!bound && !context.bindService(Intent(context, PdfReaderService::class.java), this, Context.BIND_AUTO_CREATE)) {
            "storage"
        } else {
            bound = true
            action(ready.get(10, TimeUnit.SECONDS))
        }
    } catch (_: RemoteException) {
        "closed"
    } catch (_: ExecutionException) {
        "closed"
    } catch (_: TimeoutException) {
        "storage"
    } catch (_: java.io.IOException) {
        "storage"
    } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        "closed"
    }

    fun result(): String = failure?.let { errorJson(it) }
        ?: JSONObject().put("pages", count).toString()

    fun read(number: Int, includeText: Boolean = true): String {
        val active = document ?: return errorJson("closed")
        if (number !in 1..count) return errorJson("page")
        return try {
            val page = active.readPage(number, includeText)
            page.error?.let { return errorJson(fixedReason(it)) }
            val text = page.text
            if (!page.width.isFinite() || page.width <= 0 || !page.height.isFinite() || page.height <= 0)
                return errorJson("invalid")
            val result = JSONObject().put("width", page.width.toDouble()).put("height", page.height.toDouble())
            if (includeText) {
                if (text == null) return errorJson("invalid")
                if (text.length > 65536) return errorJson("textLimit")
                result.put("text", text)
            }
            result.toString()
        } catch (_: RemoteException) {
            errorJson("closed")
        }
    }

    fun render(number: Int, pageWidth: Int, x: Int, y: Int, width: Int, height: Int, fd: Int): String {
        val active = document ?: return errorJson("closed")
        return try {
            val failure = ParcelFileDescriptor.fromFd(fd).use { active.render(number, pageWidth, x, y, width, height, it) }
            failure?.let { errorJson(fixedReason(it)) } ?: "null"
        } catch (_: RemoteException) {
            errorJson("closed")
        } catch (_: java.io.IOException) {
            errorJson("storage")
        }
    }

    override fun close() {
        try {
            document?.close()
        } catch (_: RemoteException) {
            // Process death has already closed its handles.
        } finally {
            document = null
            if (bound) {
                bound = false
                context.unbindService(this)
            }
        }
    }

    private fun fixedReason(reason: String?): String = when (reason) {
        "invalid", "password", "size", "textLimit", "page", "rasterBounds", "closed" -> reason
        else -> "storage"
    }

    private fun errorJson(reason: String) = JSONObject().put("error", reason).toString()
}
