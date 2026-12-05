package muxx.ummka

import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File

/** Only present in the disposable emulator test package. */
class DocumentPickerSignal : BroadcastReceiver() {
    private external fun signal(command: Int)
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            "ummka.fixture.DOCUMENTS_SEED" -> {
                check(android.os.Build.VERSION.SDK_INT >= 29)
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val bitmap = android.graphics.Bitmap.createBitmap(32, 32, android.graphics.Bitmap.Config.ARGB_8888)
                for (name in listOf("ummka-gallery.png", "ummka-another.png")) {
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, name)
                    values.put(MediaStore.Images.Media.IS_PENDING, 1)
                    val image = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
                    checkNotNull(resolver.openOutputStream(image)).use { check(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)) }
                    val published = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                    check(resolver.update(image, published, null, null) == 1)
                }
                values.clear()
                values.put(MediaStore.Video.Media.DISPLAY_NAME, "ummka-gallery.mp4")
                values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                values.put(MediaStore.Video.Media.IS_PENDING, 1)
                val video = checkNotNull(resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values))
                context.resources.openRawResource(R.raw.ummka_gallery).use { input ->
                    checkNotNull(resolver.openOutputStream(video)).use { output -> input.copyTo(output) }
                }
                values.clear()
                values.put(MediaStore.Video.Media.IS_PENDING, 0)
                check(resolver.update(video, values, null, null) == 1)
            }
            START -> {
                if (android.os.Build.VERSION.SDK_INT < 29) error("This fixture requires MediaStore Downloads")
                check(!File(context.cacheDir, "composer-camera/IMG_orphan.jpg").exists())
                val canary = File(context.cacheDir, "picker-private-canary.txt")
                canary.writeText("fixture")
                val ownUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", canary)
                // The negative test below must hit a URI our resolver could otherwise read.
                check(context.contentResolver.openInputStream(ownUri)?.use { it.read() } == 'f'.code)
                for (name in listOf("ummka-first.txt", "ummka-second.txt")) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, "text/plain")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val resolver = context.contentResolver
                    val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
                    checkNotNull(resolver.openOutputStream(uri)).use { it.write(name.toByteArray()) }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    check(resolver.update(uri, values, null, null) == 1)
                }
                signal(0)
            }
            CANCEL -> signal(1)
            REOPEN -> signal(2)
        }
    }
    companion object {
        private const val START = "ummka.fixture.DOCUMENTS_START"
        private const val CANCEL = "ummka.fixture.DOCUMENTS_CANCEL"
        private const val REOPEN = "ummka.fixture.DOCUMENTS_REOPEN"
    }
}
