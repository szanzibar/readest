package com.bilingify.readest

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import java.io.File
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

// A start installs the release an earlier start downloaded, and Readest opens again afterwards, since a
// Boox stops apps in the background too eagerly for an install while the device sits idle.
object Update {
    private const val LATEST = "https://github.com/szanzibar/readest/releases/latest/download/latest.json"
    private const val FAILED = "updateFailed"
    // Not exported, so an intent that comes through it is the installer's and not another app's.
    private const val STATUS_ALIAS = "com.bilingify.readest.UpdateStatus"

    private val isBusy = AtomicBoolean(false)

    fun start(activity: Activity) {
        // Leaving and reopening Readest starts it again in the same process.
        if (!isBusy.compareAndSet(false, true)) return
        val apk = File(activity.cacheDir, "update.apk")
        @Suppress("DEPRECATION")
        val ready = activity.packageManager.getPackageArchiveInfo(apk.path, 0)?.longVersionCode ?: 0L
        val have = activity.packageManager.getPackageInfo(activity.packageName, 0).longVersionCode
        if (ready > have) {
            run("Install") { install(activity.applicationContext, apk) }
        } else {
            apk.delete()
            run("Download") { download(activity.applicationContext, apk, have) }
        }
    }

    // Offline, a full disk or a bad reply leaves it to the next start.
    private fun run(step: String, work: () -> Unit) = Thread {
        try {
            work()
        } catch (e: Exception) {
            Log.w("Update", "$step failed", e)
        } finally {
            isBusy.set(false)
        }
    }.start()

    // The installer reports back to the app it opens: a tap Android still wants, or a failure.
    fun onStatus(activity: Activity, intent: Intent) {
        if (!isStatus(intent)) return
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, Int.MIN_VALUE)
        // A cancelled install, or one Android stopped to ask for the permission, is asked again at the next start.
        if (status in listOf(Int.MIN_VALUE, PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED)) {
            return
        }
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val confirm = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            confirm?.let { activity.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            return
        }
        Log.w("Update", "Install failed: ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
        val apk = File(activity.cacheDir, "update.apk")
        @Suppress("DEPRECATION")
        val version = activity.packageManager.getPackageArchiveInfo(apk.path, 0)?.longVersionCode ?: return
        // Without this, every start would download the same release again.
        activity.getSharedPreferences(FAILED, Context.MODE_PRIVATE).edit().putLong(FAILED, version).apply()
        apk.delete()
    }

    fun isStatus(intent: Intent) = intent.component?.className == STATUS_ALIAS

    private fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            if (Build.VERSION.SDK_INT >= 31) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val session = installer.openSession(installer.createSession(params))
        session.openWrite("update", 0, apk.length()).use { out ->
            apk.inputStream().use { it.copyTo(out) }
            session.fsync(out)
        }
        // The installer fills in the result's extras.
        val reopen = PendingIntent.getActivity(
            context,
            0,
            Intent().setClassName(context, STATUS_ALIAS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        session.commit(reopen.intentSender)
    }

    private fun download(context: Context, apk: File, have: Long) {
        val latest = JSONObject(open(LATEST).reader().use { it.readText() })
        // Tauri's version code for 1.0.4556 is 1004556.
        val (major, minor, patch) = latest.getString("version").split(".").map { it.toLong() }
        val version = major * 1_000_000 + minor * 1_000 + patch
        val failed = context.getSharedPreferences(FAILED, Context.MODE_PRIVATE).getLong(FAILED, 0)
        if (version <= have || version == failed) return
        val url = latest.getJSONObject("platforms").getJSONObject("android-arm64").getString("url")
        val part = File(apk.path + ".part")
        open(url).use { input -> part.outputStream().use { input.copyTo(it) } }
        part.renameTo(apk)
    }

    private fun open(url: String) = URL(url).openConnection().apply {
        connectTimeout = 15_000
        readTimeout = 30_000
    }.getInputStream()
}
