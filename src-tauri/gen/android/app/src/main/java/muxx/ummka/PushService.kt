package muxx.ummka

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import muxx.ummka.push.Destination
import muxx.ummka.push.pushEvent

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        PushAccounts.schedule(this)
        // Make the channel configurable before the first message. The SDK owns the token.
        ensureChannel(getSystemService(NotificationManager::class.java))
    }

    override fun onMessageReceived(message: RemoteMessage) = presentPush(message.data)
}

private const val CHANNEL = "messages"

private fun Context.ensureChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.push_messages), NotificationManager.IMPORTANCE_HIGH)
        )
    }
}

internal fun Context.presentPush(data: Map<String, String>) {
    val event = pushEvent(data) ?: return
    if (PushVisibility.visible) return
    if (Build.VERSION.SDK_INT >= 33 &&
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    val manager = getSystemService(NotificationManager::class.java)
    if (!manager.areNotificationsEnabled()) return
    ensureChannel(manager)
    val target = event.destination
    if (target != null && !PushAccounts.registered(target.registration)) return
    val intent = pushOpenIntent(this).apply {
        // PendingIntent identity ignores extras. Each post must keep its own immutable target.
        action = event.tag
        if (target != null) {
            putExtra("registration", target.registration)
            putExtra("post", target.post)
        }
    }
    val tap = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    fun builder() = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_notification)
    val generic = builder()
        .setContentTitle(getString(R.string.app_name))
        .setContentText(getString(R.string.push_new_message))
    val card = if (event.title == null || event.body == null) generic else {
        builder()
            .setContentTitle(event.title)
            .setContentText(event.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(event.body))
            .setPublicVersion(generic.build())
    }
    if (target != null) {
        card.addExtras(android.os.Bundle().apply {
            putString("ummka.registration", target.registration)
            putString("ummka.post", target.post)
        })
    }
    card.setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setOnlyAlertOnce(true)
        .setAutoCancel(true)
        .setContentIntent(tap)
    if (target == null) {
        manager.notify(event.tag, 1, card.build())
        return
    }
    PendingPush(target, event.tag).use { delivery ->
        val shortcut = if (Build.VERSION.SDK_INT >= 30 && event.title != null) {
            runCatching { PushConversations.prepare(event, intent, card, this) }.getOrNull()
        } else null
        if (!PushAccounts.registered(target.registration)) return
        val notification = card.build()
        delivery.publish {
            if (Build.VERSION.SDK_INT >= 30 && shortcut != null) {
                PushConversations.publish(this, shortcut) { manager.notify(event.tag, 1, notification) }
            } else {
                manager.notify(event.tag, 1, notification)
            }
        }
    }
    // A database error does not prove that the account signed out.
    if (PushAccounts.retired(target.registration)) {
        manager.cancel(event.tag, 1)
        if (Build.VERSION.SDK_INT >= 30) PushConversations.prune(this, target.registration)
    }
}

// notify() returns before Android necessarily exposes the card in activeNotifications.
// Keep only its routing identity through that handoff, never the message or picture.
internal class PendingPush(private val target: Destination, private val tag: String) : AutoCloseable {
    private var submitted = false

    companion object {
        private val waiting = mutableSetOf<PendingPush>()
        private val cleanup = Handler(Looper.getMainLooper())

        // SessionVault holds this same lock while taking the platform snapshot.
        @Synchronized
        fun reconcile(
            registration: String, remove: String, active: Map<String, String>, cancel: (String) -> Unit
        ): String {
            val removing = remove.split(',').toSet()
            fun covered(post: String) = remove == "*" || post in removing
            val posts = mutableSetOf<String>()
            val cancelled = mutableSetOf<String>()
            for ((tag, post) in active) {
                if (covered(post)) cancelled.add(tag) else posts.add(post)
            }
            waiting.removeAll { delivery ->
                val target = delivery.target
                if (target.registration != registration) return@removeAll false
                if (covered(target.post)) {
                    if (delivery.submitted) cancelled.add(delivery.tag)
                    return@removeAll true
                }
                posts.add(target.post)
                delivery.submitted && delivery.tag in active
            }
            cancelled.forEach(cancel)
            return posts.joinToString(",")
        }
    }

    init {
        synchronized(Companion) { waiting.add(this) }
    }

    fun publish(post: () -> Unit) = synchronized(Companion) {
        if (this in waiting && !PushVisibility.visible) {
            post()
            submitted = true
            // A suppressed or quickly dismissed card might never be observed.
            cleanup.postDelayed({ synchronized(Companion) { waiting.remove(this) } }, 10_000)
        }
    }

    override fun close() {
        synchronized(Companion) { if (!submitted) waiting.remove(this) }
    }
}
