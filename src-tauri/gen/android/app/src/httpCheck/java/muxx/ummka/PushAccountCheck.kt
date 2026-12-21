package muxx.ummka

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutManager
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.SystemClock
import muxx.ummka.push.Destination
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal fun checkPushAccounts(app: Context, port: String, vault: (String) -> Unit, stage: (String) -> Unit) {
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
        for (marker in listOf("g", "w", "x")) {
            check(PushAccounts.portrait(south, marker.repeat(26), true)?.direct != true)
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
        stage("push-normal-priority")
        val normal = "f".repeat(26)
        fun broadcast(message: String, priority: String) {
            val intent = Intent("com.google.android.c2dm.intent.RECEIVE")
                .setClassName(app, "com.google.firebase.iid.FirebaseInstanceIdReceiver")
                .putExtra("google.priority", "high")
                .putExtra("google.delivered_priority", priority)
            if (priority == "high") intent.addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
            payload(south, message).forEach { (key, value) -> intent.putExtra(key, value) }
            app.sendBroadcast(intent)
        }
        broadcast(normal, "normal")
        waitFor(1)
        val ordinary = messages().single().notification
        check(ordinary.shortcutId == null && ordinary.extras.getString("ummka.post") == normal)
        sessions.pushCards(south, normal)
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
            check(manager.getNotificationChannel("messages", id)?.importance == NotificationManager.IMPORTANCE_LOW)
            check(card.notification.extras.getString(Notification.EXTRA_TEMPLATE)?.endsWith("BigTextStyle") == true)
            check(sessions.pushCards(south, "") == slow)
            manager.cancel(card.tag, card.id)
            waitFor(0)
        } finally {
            manager.deleteNotificationChannel("quiet")
        }
        check(shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).any { it.id == id })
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
        stage("push-mixed-priority")
        broadcast(read, "high")
        vault("held:$port")
        val third = "l".repeat(26)
        broadcast(second, "normal")
        broadcast(third, "high")
        vault("receipt:$port")
        // The separate app-side post request is still pending. No removal IDs yet.
        check(read in sessions.pushCards(south, "").split(','))
        vault("release:$port")
        // These broadcasts were not visible to any earlier snapshot.
        val late = "d".repeat(26)
        broadcast(late, "normal")
        broadcast(newer, "high")
        // A foreground broadcast may overtake a normal one. Wait for a newer
        // delivery on each path before asserting the final pending and active sets.
        val ordinaryNew = "q".repeat(26)
        broadcast(ordinaryNew, "normal")
        waitFor(2)
        val expected = setOf(newer, ordinaryNew)
        check(messages().map { it.notification.extras.getString("ummka.post") }.toSet() == expected)
        check(sessions.pushCards(south, "").split(',').toSet() == expected)
        check(sessions.pushCards(south, expected.joinToString(",")).isEmpty())
        waitFor(0)
        fun submitted(message: String): Boolean {
            val preview = requireNotNull(PushAccounts.portrait(south, message, false))
            var posted = false
            PendingPush(Destination(south, message), "test").use { delivery ->
                delivery.publish(preview) { posted = true }
            }
            sessions.pushCards(south, message)
            return posted
        }
        check(!submitted(late))
        val reply = "u".repeat(26)
        check(submitted(reply))
        vault("thread-receipt:$port")
        check(!submitted(reply))

        stage("push-mark-unread")
        // The worker has the signed post, but must use the latest boundary at publication.
        val changed = PushAccounts.worker.submit { send(south, read) }
        vault("held:$port")
        vault("unread:$port")
        vault("release:$port")
        changed.get(5, TimeUnit.SECONDS)
        waitFor(1)
        check(messages().single().notification.extras.getString("ummka.post") == read)
        sessions.pushCards(south, read)
        waitFor(0)
        check(submitted(late) && !submitted(reply))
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
