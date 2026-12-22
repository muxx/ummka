package muxx.ummka

import android.content.Context
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.content.Intent
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import muxx.ummka.push.PushEvent
import java.security.MessageDigest

@Keep
internal class PushPortrait(val directChannel: String?, val image: ByteArray, val webhook: Boolean)

@RequiresApi(30)
internal object PushConversations {
    private const val PREFIX = "ummka.dm."
    private fun hash(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).toHexString()
    private fun scope(registration: String) = PREFIX + hash(registration) + "."

    private fun decode(bytes: ByteArray): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        if (options.outWidth !in 1..2048 || options.outHeight !in 1..2048) return null
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 192) {
            options.inSampleSize *= 2
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    }

    // Look up the conversation before the single alert. Android chooses its channel
    // at notify time and treats a later update to a dismissed card as a new alert.
    fun prepare(event: PushEvent, intent: Intent, card: NotificationCompat.Builder, context: Context): ShortcutInfoCompat? {
        val (registration, post) = event.destination ?: return null
        val name = event.title ?: return null
        val text = event.body ?: return null
        val portrait = PushAccounts.portrait(registration, post, 3000) ?: return null
        // Shared channels have many authors. Keep the image on this post only.
        if (portrait.webhook) {
            card.setLargeIcon(Icon.createWithResource(context, R.drawable.ic_webhook))
            return null
        }
        val channel = portrait.directChannel
        if (channel == null) {
            decode(portrait.image)?.let { card.setLargeIcon(it) }
            return null
        }
        val id = scope(registration) + hash("$registration.$channel")
        card.setShortcutId(id)
        if (portrait.image.isEmpty()) return null
        val icon = IconCompat.createWithAdaptiveBitmap(decode(portrait.image) ?: return null)
        val sender = Person.Builder().setKey(id).setName(name).setIcon(icon).build()
        card.setStyle(NotificationCompat.MessagingStyle(Person.Builder().setName("Me").build())
            .addMessage(text, System.currentTimeMillis(), sender))
        return ShortcutInfoCompat.Builder(context, id)
            .setShortLabel(name).setPerson(sender).setIcon(icon)
            .setIntent(intent).setLongLived(true).setLocusId(LocusIdCompat(id)).build()
    }

    @Synchronized
    fun publish(context: Context, shortcut: ShortcutInfoCompat, delivery: PendingPush, post: () -> Unit) {
        if (!delivery.accepts()) return
        try {
            runCatching { ShortcutManagerCompat.pushDynamicShortcut(context, shortcut) }
            // The shortcut service can block. A read may have cancelled this post in the meantime.
            delivery.publish(post)
        } finally {
            runCatching { ShortcutManagerCompat.removeDynamicShortcuts(context, listOf(shortcut.id)) }
        }
    }

    // Retire cached conversations even after the user dismissed all notifications.
    // At startup also undo a process death between pushDynamicShortcut and removal.
    @Synchronized
    fun prune(context: Context, retired: String? = null) {
        runCatching {
            val manager = context.getSystemService(ShortcutManager::class.java)
            val shortcuts = manager.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED or
                ShortcutManager.FLAG_MATCH_DYNAMIC or ShortcutManager.FLAG_MATCH_PINNED)
                .filter { it.id.startsWith(PREFIX) }
            if (shortcuts.isEmpty()) return
            val old = if (retired != null) {
                val prefix = scope(retired)
                shortcuts.filter { it.id.startsWith(prefix) }
            } else {
                val dynamic = shortcuts.filter { it.isDynamic }.map { it.id }
                if (dynamic.isNotEmpty()) manager.removeDynamicShortcuts(dynamic)
                val active = PushAccounts.registrations()?.split(',')?.map(::scope) ?: return
                shortcuts.filter { item -> active.none { item.id.startsWith(it) } }
            }
            if (old.isEmpty()) return
            val ids = old.map { it.id }
            manager.removeLongLivedShortcuts(ids)
            if (old.any { it.isPinned }) manager.disableShortcuts(ids)
        }
    }
}
