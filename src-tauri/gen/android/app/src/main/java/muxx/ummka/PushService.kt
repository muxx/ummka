package muxx.ummka

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONArray
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import muxx.ummka.push.Destination
import muxx.ummka.push.pushEvent
import java.util.concurrent.ConcurrentHashMap

open class PushService : FirebaseMessagingService() {
    // Firebase queues the same intent on a serial worker after this hook. Reserve
    // its identity now so a signed read can cover the entire burst. Firebase
    // still owns duplicate filtering and decides whether to call onMessageReceived.
    private val queued = ConcurrentHashMap<Intent, PendingPush>()
    private val processing = ThreadLocal<PendingPush>()

    override fun handleIntentOnMainThread(intent: Intent): Boolean {
        if (super.handleIntentOnMainThread(intent)) return true
        val data = intent.extras?.let { RemoteMessage(it).data } ?: return false
        val event = pushEvent(data) ?: return false
        val target = event.destination ?: return false
        queued.put(intent, PendingPush(target, event.tag))?.close()
        return false
    }

    override fun handleIntent(intent: Intent) {
        queued.remove(intent).use { delivery ->
            processing.set(delivery)
            try {
                super.handleIntent(intent)
            } finally {
                processing.remove()
            }
        }
    }

    override fun onNewToken(token: String) {
        PushAccounts.schedule(this)
        // Make the channel configurable before the first message. The SDK owns the token.
        ensureChannel(getSystemService(NotificationManager::class.java))
    }

    // A normal-priority broadcast can hold the next delivery until this
    // callback returns. Skip artwork there, even when checking a recent signed read.
    override fun onMessageReceived(message: RemoteMessage) =
        presentPush(message.data, processing.get(), message.priority == RemoteMessage.PRIORITY_HIGH)
}

private const val CHANNEL = "messages"

private fun Context.ensureChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.push_messages), NotificationManager.IMPORTANCE_HIGH)
        )
    }
}

internal fun Context.presentPush(
    data: Map<String, String>, queued: PendingPush? = null, allowPortrait: Boolean = true
) {
    val event = pushEvent(data) ?: return
    if (PushVisibility.visible || queued?.accepts(event.tag) == false) return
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
    (queued ?: PendingPush(target, event.tag)).use { delivery ->
        val preview = if (Build.VERSION.SDK_INT >= 30 && event.title != null &&
            (allowPortrait || PendingPush.hasViews(target.registration))
        ) runCatching {
            PushAccounts.portrait(target.registration, target.post, allowPortrait)
        }.getOrNull() else null
        val shortcut = if (Build.VERSION.SDK_INT >= 30 && preview?.direct == true) {
            runCatching { PushConversations.prepare(event, intent, card, this, preview) }.getOrNull()
        } else null
        if (!PushAccounts.registered(target.registration)) return
        val notification = card.build()
        delivery.publish(preview) {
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
        // Android may still have the next broadcast outside the service at read time.
        // Order receipt updates and the final check with publication under this lock.
        private data class View(val registration: String, val revision: String, val channel: String, val thread: String)
        private data class Boundary(val through: Long, val expires: Long)
        private val views = linkedMapOf<View, Boundary>()

        private fun expire() {
            val now = SystemClock.elapsedRealtime()
            views.values.removeAll { it.expires <= now }
        }

        @Synchronized
        fun hasViews(registration: String): Boolean {
            expire()
            return views.keys.any { it.registration == registration }
        }

        @Synchronized
        fun remember(registration: String, revision: String, receipts: String, retired: Boolean) {
            if (retired) views.keys.removeAll { it.registration == registration }
            if (receipts == "[]") return
            expire()
            val rows = JSONArray(receipts)
            val expires = SystemClock.elapsedRealtime() + 30_000
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i)
                val thread = if (row.isNull("thread")) "" else row.getString("thread")
                // A thread ID is installation-wide. Local thread views can omit the channel.
                val channel = if (thread.isEmpty()) row.getString("channel") else ""
                val key = View(registration, revision, channel, thread)
                views.remove(key)
                views[key] = Boundary(row.getLong("through"), expires)
                if (views.size > 256) views.remove(views.keys.first())
            }
        }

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

    fun accepts(key: String) = synchronized(Companion) { key == tag && this in waiting }

    fun publish(preview: PushPortrait? = null, post: () -> Unit) = synchronized(Companion) {
        if (preview != null && preview.created > 0) {
            val channel = if (preview.root.isEmpty()) preview.channel else ""
            val view = views[View(target.registration, preview.revision, channel, preview.root)]
            if (view != null && view.expires > SystemClock.elapsedRealtime() && preview.created <= view.through) {
                return@synchronized
            }
        }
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
