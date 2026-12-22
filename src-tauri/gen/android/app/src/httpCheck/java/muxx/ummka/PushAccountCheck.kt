package muxx.ummka

import android.app.Instrumentation
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutManager
import androidx.core.content.pm.ShortcutInfoCompat
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.SystemClock
import muxx.ummka.push.Destination
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal fun Instrumentation.checkPushAccounts(app: Context, port: String, vault: (String) -> Unit, stage: (String) -> Unit) {
    val north = "a".repeat(64)
    val south = "b".repeat(64)
    val post = "p".repeat(26)
    val manager = app.getSystemService(NotificationManager::class.java)
    // Android 16 can add its own group summary while a message becomes a conversation.
    fun messages() = manager.activeNotifications.filterNot {
        it.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0
    }
    fun payload(id: String, message: String) = buildMap {
        put("type", "message")
        put("event_id", "message_00000001")
        put("registration_id", id)
        put("post_id", message)
        if (id == south) {
            put("preview_title", "Anna")
            put("preview_body", "See you at ten?")
        }
    }
    fun send(id: String, message: String = post) = app.presentPush(payload(id, message))
    fun waitFor(count: Int) {
        val deadline = SystemClock.elapsedRealtime() + 5000
        while (messages().size != count && SystemClock.elapsedRealtime() < deadline) {
            SystemClock.sleep(50)
        }
        check(messages().size == count)
    }
    vault("push:$port")
    check(PushAccounts.sync("stop"))
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
    vault("enable:$port")
    for (mode in listOf("stop", "late", "timeout")) {
        stage("push-$mode")
        val stopped = AtomicBoolean()
        val running = PushAccounts.worker.submit<Boolean> { PushAccounts.sync(mode, stopped) }
        vault("held:$port")
        if (mode == "stop") stopped.set(true) else vault("unpush:$port")
        if (mode != "timeout") vault("release:$port")
        check(!running.get(15, TimeUnit.SECONDS))
        if (mode == "stop") {
            check(!PushAccounts.sync("")) // ETag conflict, then proxy rejects DELETE.
            check(PushAccounts.registered(north))
            check(PushAccounts.sync(""))
            check(!PushAccounts.registered(north))
        } else {
            vault("deleted:$port")
            vault("push:$port")
        }
    }
    stage("push-accounts")
    check(!PushAccounts.sync("lost"))
    vault("reject-probe:$port")
    check(!PushAccounts.sync("initial"))
    vault("allow-probe:$port")
    check(PushAccounts.sync(""))
    vault("deleted:$port")
    stage("push-probe")
    check(PushAccounts.sync("initial"))
    vault("reject-probe:$port")
    check(!PushAccounts.sync("initial"))
    check(PushAccounts.registered(north) && PushAccounts.registered(south))
    vault("allow-probe:$port")
    check(PushAccounts.sync(""))
    vault("deleted:$port")
    stage("push-rollback")
    check(PushAccounts.sync("initial"))
    val application = app.applicationContext as HttpCheckApplication
    application.acceptPushSync = false
    try {
        vault("refusal:$port")
    } finally {
        application.acceptPushSync = true
    }
    vault("rollback:$port")
    check(PushAccounts.registered(north))
    check(PushAccounts.sync("initial"))
    vault("bound:$port")
    stage("push-lookup")
    check(PushAccounts.registered(north) && PushAccounts.registered(south))
    send(north)
    stage("push-display")
    send(south)
    waitFor(2)
    if (Build.VERSION.SDK_INT >= 28) {
        val cards = messages().map { it.notification }
        check(cards.all { it.smallIcon.resId == R.drawable.ic_notification })
        check(cards.single { it.publicVersion != null }.publicVersion.smallIcon.resId == R.drawable.ic_notification)
    }
    if (Build.VERSION.SDK_INT >= 30) {
        val shortcuts = app.getSystemService(ShortcutManager::class.java)
        val preview = messages().single { it.notification.publicVersion != null }.notification
        val id = requireNotNull(preview.shortcutId)
        check(preview.contentIntent != null && preview.extras.getString("ummka.registration") == south)
        check(preview.extras.getString("ummka.post") == post)
        check(preview.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
        check(id.startsWith("ummka.dm.") && !id.contains(south))
        check(preview.publicVersion.shortcutId == null && preview.publicVersion.getLargeIcon() == null)
        check(preview.extras.getString(Notification.EXTRA_TEMPLATE)?.endsWith("MessagingStyle") == true)
        check(messages().single { it.notification.publicVersion == null }.notification.shortcutId == null)
        check(shortcuts.dynamicShortcuts.none { it.id == id })
        check(shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).any { it.id == id })
        stage("push-unavailable-store")
        SQLiteDatabase.openDatabase(SessionVault(application).databasePath(), null, SQLiteDatabase.OPEN_READWRITE).use { db ->
            val version = db.version
            try {
                db.version = version + 1
                check(!PushAccounts.registered(south) && !PushAccounts.retired(south))
                PushAccounts.prune(app)
            } finally {
                db.version = version
            }
        }
        check(PushAccounts.registered(south) && messages().size == 2)
        check(shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).any { it.id == id })
        stage("push-portrait-fallback")
        for (marker in listOf("u", "x")) {
            check(PushAccounts.portrait(south, marker.repeat(26), 3000) == null)
        }
    }
    stage("push-tags")
    check(messages().all { it.tag?.matches(Regex("push[.][0-9a-f]{64}")) == true })
    check(messages().map { it.notification.contentIntent }.distinct().size == 2)
    stage("push-read")
    val sessions = SessionVault(application)
    check(sessions.pushCards(north, "") == post)
    stage("push-remove")
    sessions.pushCards(north, post)
    waitFor(1)
    check(sessions.pushCards(south, "") == post)
    stage("push-repeat")
    send(north)
    waitFor(2)
    stage("push-commit")
    vault("interrupted:$port")
    check(messages().size == 2)
    stage("push-prune")
    PushAccounts.prune(app)
    waitFor(1)
    check(sessions.pushCards(south, "") == post)
    stage("push-restore")
    vault("restore:$port")
    if (Build.VERSION.SDK_INT >= 30) {
        sessions.pushCards(south, post)
        waitFor(0)
        val shortcuts = app.getSystemService(ShortcutManager::class.java)
        val id = shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).single { it.id.startsWith("ummka.dm.") }.id
        stage("push-shared-portraits")
        val hook = "w".repeat(26)
        val attachment = "h".repeat(26)
        val reply = "o".repeat(26)
        fun shared(postId: String, title: String, body: String, count: Int) {
            app.presentPush(payload(south, postId) + mapOf("preview_title" to title, "preview_body" to body))
            waitFor(count)
            val card = messages().single { it.notification.extras.getString("ummka.post") == postId }.notification
            check(card.shortcutId == null && card.contentIntent != null)
            check(card.extras.getCharSequence(Notification.EXTRA_TITLE).toString() == title)
            check(card.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString() == body)
            check(card.publicVersion.getLargeIcon() == null)
            val icon = requireNotNull(card.getLargeIcon())
            if (postId == hook || postId == attachment) check(icon.resId == R.drawable.ic_webhook)
            else check(icon.type == android.graphics.drawable.Icon.TYPE_BITMAP)
        }
        shared(hook, "releases", "Builds: Build is ready", 1)
        shared(reply, "Reply in releases", "Vera: See you at ten?", 2)
        sessions.pushCards(south, reply)
        waitFor(1)
        check(messages().single().notification.getLargeIcon().resId == R.drawable.ic_webhook)
        sessions.pushCards(south, hook)
        waitFor(0)
        shared(attachment, "releases", "Builds: Artifact ready", 1)
        sessions.pushCards(south, attachment)
        waitFor(0)
        for (marker in listOf("g", "c")) {
            val message = marker.repeat(26)
            shared(message, "Design", "Bot: New mockup", 1)
            sessions.pushCards(south, message)
            waitFor(0)
        }
        // The server lost the original webhook properties after dispatch.
        val edited = "e".repeat(26)
        app.presentPush(payload(south, edited) + mapOf(
            "preview_title" to "releases", "preview_body" to "Builds: Original preview"
        ))
        waitFor(1)
        val editedCard = messages().single().notification
        check(editedCard.getLargeIcon() == null && editedCard.shortcutId == null)
        check(editedCard.extras.getCharSequence(Notification.EXTRA_TITLE).toString() == "releases")
        check(editedCard.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString() == "Builds: Original preview")
        sessions.pushCards(south, edited)
        waitFor(0)
        stage("push-normal-priority")
        val normal = "f".repeat(26)
        val broadcast = Intent("com.google.android.c2dm.intent.RECEIVE")
            .setClassName(app, "com.google.firebase.iid.FirebaseInstanceIdReceiver")
            .putExtra("google.priority", "high")
            .putExtra("google.delivered_priority", "normal")
        payload(south, normal).forEach { (key, value) -> broadcast.putExtra(key, value) }
        app.sendBroadcast(broadcast)
        waitFor(1)
        val ordinary = messages().single().notification
        check(ordinary.shortcutId == null && ordinary.getLargeIcon() == null && ordinary.extras.getString("ummka.post") == normal)
        sessions.pushCards(south, normal)
        waitFor(0)
        val unrelated = "m".repeat(26)
        send(south, unrelated)
        waitFor(1)
        val fallback = messages().single().notification
        check(fallback.shortcutId == null && fallback.getLargeIcon() == null)
        check(fallback.extras.getString(Notification.EXTRA_TEMPLATE)?.endsWith("BigTextStyle") == true)
        sessions.pushCards(south, unrelated)
        waitFor(0)
        stage("push-read-pending")
        val read = "r".repeat(26)
        val service = object : PushService() {
            init { attachBaseContext(app) }
        }
        fun enqueue(message: String): Intent {
            val intent = Intent("com.google.android.c2dm.intent.RECEIVE")
            intent.putExtra("google.delivered_priority", "high")
            payload(south, message).forEach { (key, value) -> intent.putExtra(key, value) }
            check(!service.handleIntentOnMainThread(intent))
            return intent
        }
        val first = enqueue(read)
        val delayed = PushAccounts.worker.submit { service.handleIntent(first) }
        vault("held:$port")
        val second = "s".repeat(26)
        val queued = enqueue(second)
        val slow = "t".repeat(26)
        val later = enqueue(slow)
        val covered = "$read,$second"
        sessions.pushCards(north, covered)
        check(messages().isEmpty())
        check(sessions.pushCards(south, "").split(',').toSet() == setOf(read, second, slow))
        check(sessions.pushCards(south, covered) == slow)
        vault("release:$port")
        delayed.get(5, TimeUnit.SECONDS)
        PushAccounts.worker.submit { service.handleIntent(queued) }.get(5, TimeUnit.SECONDS)
        check(messages().isEmpty() && sessions.pushCards(south, "") == slow)
        // Changing a conversation channel can reclassify its existing notifications.
        // Exercise that policy after completing the original pair's read and tag checks.
        stage("push-quiet-conversation")
        val quiet = NotificationChannel("quiet", "Quiet", NotificationManager.IMPORTANCE_LOW)
        quiet.setConversationId("messages", id)
        manager.createNotificationChannel(quiet)
        try {
            PushAccounts.worker.submit { service.handleIntent(later) }.get(7, TimeUnit.SECONDS)
            waitFor(1)
            val card = messages().single { it.notification.extras.getString("ummka.post") == slow }
            check(card.notification.shortcutId == id)
            val channel = manager.getNotificationChannel(card.notification.channelId, id)
            check(channel?.id == quiet.id && channel.importance == NotificationManager.IMPORTANCE_LOW)
            // Check the actual first post on the pinned API 36 emulator, before cancellation.
            val dump = uiAutomation.executeShellCommand("dumpsys notification")
            val ranked = android.os.ParcelFileDescriptor.AutoCloseInputStream(dump).bufferedReader().useLines { lines ->
                lines.any { line -> line.contains("NotificationRecord(") &&
                    line.contains("importance=${NotificationManager.IMPORTANCE_LOW} key=${card.key}: ") }
            }
            check(ranked)
            check(card.notification.extras.getString(Notification.EXTRA_TEMPLATE)?.endsWith("BigTextStyle") == true)
            check(sessions.pushCards(south, "") == slow)
            manager.cancel(card.tag, card.id)
            waitFor(0)
        } finally {
            manager.deleteNotificationChannel("quiet")
        }
        check(shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).any { it.id == id })
        // A signed removal must not wait behind shortcut publication.
        val shortcut = ShortcutInfoCompat.Builder(app, id).setShortLabel("Anna")
            .setIntent(pushOpenIntent(app).setAction("tap")).build()
        val notified = AtomicBoolean()
        PendingPush(Destination(south, read), "blocked").use { delivery ->
            val worker = Thread { PushConversations.publish(app, shortcut, delivery) { notified.set(true) } }
            synchronized(PushConversations) {
                worker.start()
                val deadline = SystemClock.elapsedRealtime() + 3000
                while (worker.state != Thread.State.BLOCKED && SystemClock.elapsedRealtime() < deadline) {
                    SystemClock.sleep(10)
                }
                check(worker.state == Thread.State.BLOCKED)
                check(PushAccounts.worker.submit<String> { sessions.pushCards(south, read) }
                    .get(3, TimeUnit.SECONDS).isEmpty())
            }
            worker.join(3000)
            check(!worker.isAlive && !notified.get())
            check(shortcuts.dynamicShortcuts.none { it.id == id })
        }
        stage("push-enqueued")
        // Simulate notify returning before either tag is visible in the platform snapshot.
        val submitted = mutableSetOf<String>()
        val newer = "n".repeat(26)
        for ((key, message) in listOf("earlier" to read, "later" to newer)) {
            PendingPush(Destination(south, message), key).use { pending ->
                pending.publish { submitted.add(key) }
            }
        }
        fun snapshot(remove: String, active: Map<String, String> = emptyMap()) =
            PendingPush.reconcile(south, remove, active) { submitted.remove(it) }
        check(snapshot("").split(',').toSet() == setOf(read, newer))
        check(snapshot(read) == newer && submitted == setOf("later"))
        check(snapshot("", mapOf("later" to newer)) == newer)
        check(snapshot("").isEmpty())
    }
    stage("push-renew")
    check(PushAccounts.sync("renewed"))
    waitFor(0)
    if (Build.VERSION.SDK_INT >= 30) {
        val shortcuts = app.getSystemService(ShortcutManager::class.java)
        check(shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).none { it.id.startsWith("ummka.dm.") })
    }
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
    check(PushAccounts.registered("c".repeat(64)) && PushAccounts.registered("d".repeat(64)))
    check(PushAccounts.sync(""))
    check(!PushAccounts.registered("c".repeat(64)))
    check(PushAccounts.sync("initial"))
    stage("push-handoff")
    val changing = PushAccounts.worker.submit<Boolean> { PushAccounts.sync("handoff") }
    vault("held:$port")
    vault("replace:$port")
    vault("release:$port")
    check(changing.get(10, TimeUnit.SECONDS))
    check(PushAccounts.registered("e".repeat(64)))
    vault("original:$port")
    vault("stale:$port")
    check(PushAccounts.sync("initial"))
    stage("push-marker")
    vault("marker:$port")
    stage("push-cleanup")
    vault("cleanup:$port")
    check(!PushAccounts.registered(north))
    check(PushAccounts.sync("initial"))
    check(PushAccounts.registered(north))
    stage("push-logout")
    val held = PushAccounts.worker.submit<Boolean> { PushAccounts.sync("timeout") }
    vault("held:$port")
    vault("logout:$port")
    check(!held.get(10, TimeUnit.SECONDS))
    check(!PushAccounts.registered(north) && PushAccounts.registered(south))
    vault("unpush:$port")
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
}
