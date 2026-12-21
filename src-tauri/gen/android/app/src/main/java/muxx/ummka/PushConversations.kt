package muxx.ummka

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ShortcutManager
import android.graphics.BitmapFactory
import android.os.SystemClock
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import muxx.ummka.push.destination
import java.security.MessageDigest

@Keep
internal class PushPortrait(val channel: String, val image: ByteArray)

@RequiresApi(30)
internal object PushConversations {
    private const val PREFIX = "ummka.dm."
    private fun hash(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).toHexString()
    private fun scope(registration: String) = PREFIX + hash(registration) + "."

    private fun icon(bytes: ByteArray): IconCompat? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        if (options.outWidth !in 1..2048 || options.outHeight !in 1..2048) return null
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 192) {
            options.inSampleSize *= 2
        }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
        return IconCompat.createWithAdaptiveBitmap(bitmap)
    }

    fun decorate(context: Context, delivery: Long, running: () -> Boolean) {
        val manager = context.getSystemService(NotificationManager::class.java)
        fun remaining() = 3000 - (SystemClock.elapsedRealtimeNanos() - delivery) / 1_000_000
        fun current() = if (!running() || PushVisibility.visible || remaining() <= 0) null else
            manager.activeNotifications.firstOrNull {
                it.id == 1 && it.notification.extras.getLong("ummka.delivery") == delivery
            }
        val card = current() ?: return
        if (card.notification.shortcutId != null) return
        val tag = card.tag ?: return
        val extras = card.notification.extras
        val (registration, post) = destination(
            extras.getString("ummka.registration"), extras.getString("ummka.post")
        ) ?: return
        val name = extras.getCharSequence(Notification.EXTRA_TITLE) ?: return
        val text = extras.getCharSequence(Notification.EXTRA_TEXT) ?: return
        val portrait = PushAccounts.portrait(registration, post, remaining()) ?: return
        val icon = icon(portrait.image) ?: return
        val intent = pushOpenIntent(context).setAction(tag)
            .putExtra("registration", registration).putExtra("post", post)
        val id = scope(registration) + hash("$registration.${portrait.channel}")
        val sender = Person.Builder().setKey(id).setName(name).setIcon(icon).build()
        val style = NotificationCompat.MessagingStyle(Person.Builder().setName("Me").build())
            .addMessage(text, card.notification.`when`, sender)
        val shortcut = ShortcutInfoCompat.Builder(context, id)
            .setShortLabel(name).setPerson(sender).setIcon(icon)
            .setIntent(intent).setLongLived(true).setLocusId(LocusIdCompat(id)).build()
        // Keep the conversation in Android's notification cache, but not in the launcher menu.
        synchronized(pushCardLock) {
            if (current() == null || !PushAccounts.registered(registration)) return
            try {
                if (!ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)) return
                val update = NotificationCompat.Builder(context, card.notification)
                    .setOnlyAlertOnce(true).setStyle(style).setShortcutInfo(shortcut).build()
                if (current() != null) manager.notify(tag, card.id, update)
            } finally {
                runCatching { ShortcutManagerCompat.removeDynamicShortcuts(context, listOf(id)) }
                if (!PushAccounts.registered(registration)) {
                    manager.cancel(tag, card.id)
                    prune(context, registration)
                }
            }
        }
    }

    // Retire cached conversations even after the user dismissed all notifications.
    // At startup also undo a process death between pushDynamicShortcut and removal.
    fun prune(context: Context, retired: String? = null): Unit = synchronized(pushCardLock) {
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
