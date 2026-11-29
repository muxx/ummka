package io.github.muxx.ummka.viewercheck

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.system.Os
import android.system.OsConstants
import android.widget.TextView
import java.io.FileNotFoundException
import java.security.MessageDigest

/** A separate disposable UID receives a single read grant from the real Android chooser. */
class ViewerActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        receive(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receive(intent)
    }

    private fun receive(intent: Intent) {
        val uri = requireNotNull(intent.data)
        check(intent.action == Intent.ACTION_VIEW && uri.scheme == "content")
        check(intent.clipData?.itemCount == 1 && intent.clipData?.getItemAt(0)?.uri == uri)
        val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        check(intent.flags and grants == Intent.FLAG_GRANT_READ_URI_PERMISSION)
        check(intent.type == "application/x-ummka-viewer-check" && contentResolver.getType(uri) == intent.type)
        val displayName = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)!!.use {
            check(it.moveToFirst() && it.getLong(1) == 2_097_161L)
            it.getString(0)
        }
        check(runCatching { contentResolver.openFileDescriptor(uri, "w")?.close() }.exceptionOrNull() is SecurityException)
        val sibling = uri.buildUpon().path(uri.path!!.substringBeforeLast('/') + "/other").build()
        check(runCatching { contentResolver.openFileDescriptor(sibling, "r")?.close() }.exceptionOrNull() is SecurityException)
        val descriptor = requireNotNull(contentResolver.openFileDescriptor(uri, "r"))
        check(descriptor.statSize == 2_097_161L)
        check(Os.lseek(descriptor.fileDescriptor, 331L, OsConstants.SEEK_SET) == 331L)
        val slice = ByteArray(1)
        check(Os.read(descriptor.fileDescriptor, slice, 0, 1) == 1 && slice[0] == (331 % 251).toByte())
        check(Os.lseek(descriptor.fileDescriptor, 0L, OsConstants.SEEK_SET) == 0L)
        val digest = MessageDigest.getInstance("SHA-256")
        contentResolver.openInputStream(uri)!!.use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val size = input.read(buffer)
                if (size < 0) break
                digest.update(buffer, 0, size)
            }
        }
        check(digest.digest().joinToString("") { "%02x".format(it) } == "454089c46ef943f193a6613c8a770d36cacaa91b88e24bee685cba4b788604c4")
        val message = when (displayName) {
            "Other account original.bin" -> {
                GrantCheck.other = uri
                descriptor.close()
                "Verified other account original"
            }
            "Receiver check.bin" -> {
                check(uri != GrantCheck.other)
                val previous = GrantCheck.uri
                check(uri != previous)
                GrantCheck.previous = previous
                GrantCheck.held?.close()
                GrantCheck.uri = uri
                // Retain the received file itself. ContentResolver's wrapper also owns a
                // stable provider reference, whose process death would kill this test app.
                GrantCheck.held = descriptor.use { ParcelFileDescriptor.dup(it.fileDescriptor) }
                if (previous == null) "Verified viewer original" else "Verified freshly downloaded original"
            }
            else -> error("Unrecognized fixture original")
        }
        setContentView(TextView(this).apply { text = message })
    }
}

class GrantCheck : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        try {
            verify(context, intent)
        } catch (failure: Exception) {
            val line = failure.stackTrace.firstOrNull { it.className == GrantCheck::class.java.name }?.lineNumber
            resultData = "fixture-failure-${failure.javaClass.simpleName}-$line"
        }
    }

    private fun verify(context: Context, intent: Intent) {
        val granted = requireNotNull(uri)
        if (intent.getStringExtra("phase") == "address") {
            resultData = granted.toString()
            return
        }
        val result = runCatching { context.contentResolver.openFileDescriptor(granted, "r")!!.use { check(it.statSize == 2_097_161L) } }
        context.contentResolver.openFileDescriptor(requireNotNull(other), "r")!!.use { check(it.statSize == 2_097_161L) }
        when (intent.getStringExtra("phase")) {
            "live" -> check(result.isSuccess)
            "evicted" -> check(result.exceptionOrNull() is FileNotFoundException)
            "renewed" -> {
                check(result.isSuccess)
                val old = requireNotNull(previous)
                val failure = runCatching { context.contentResolver.openFileDescriptor(old, "r")?.close() }.exceptionOrNull()
                check(failure is FileNotFoundException || failure is SecurityException)
            }
            "replaced" -> check(result.exceptionOrNull() is SecurityException)
            "retired" -> {
                check(result.exceptionOrNull() is SecurityException)
                ParcelFileDescriptor.AutoCloseInputStream(requireNotNull(held)).use { check(it.read() == 0 && it.read() == 1) }
                held = null
            }
            else -> error("Unknown viewer test phase")
        }
        resultData = "ummka-viewer-verified"
    }

    companion object {
        var other: Uri? = null
        var uri: Uri? = null
        var previous: Uri? = null
        var held: ParcelFileDescriptor? = null
    }
}
