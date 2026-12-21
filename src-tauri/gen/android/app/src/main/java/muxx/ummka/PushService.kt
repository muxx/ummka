package muxx.ummka

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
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

// Serialize card replacement with local read/logout removal, never with network I/O.
internal val pushCardLock = Any()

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
    val delivery = SystemClock.elapsedRealtimeNanos()
    if (target != null) {
        card.addExtras(android.os.Bundle().apply {
            putString("ummka.registration", target.registration)
            putString("ummka.post", target.post)
            putLong("ummka.delivery", delivery)
        })
    }
    card.setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setOnlyAlertOnce(true)
        .setAutoCancel(true)
        .setContentIntent(tap)
    // Never hold the alert behind profile I/O. Only decorate this delivery,
    // even if the same post arrives again while the first lookup is running.
    synchronized(pushCardLock) { manager.notify(event.tag, 1, card.build()) }
    if (target == null) return
    if (!PushAccounts.registered(target.registration)) {
        manager.cancel(event.tag, 1)
        return
    }
    if (Build.VERSION.SDK_INT >= 30 && event.title != null) {
        runCatching { PushPortraitJob.enqueue(this, delivery) }
    }
}
