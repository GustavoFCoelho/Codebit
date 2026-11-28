package br.dev.codebit.mobile

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

data class ApkReleaseInfo(
    val versionCode: Int,
    val versionName: String,
    val commit: String,
    val apkUrl: String,
    val builtAt: String
)

object ApkUpdater {
    private fun openFollowingRedirects(initialUrl: String, timeoutMs: Int = 15_000): HttpURLConnection {
        var current = initialUrl
        for (hop in 0..6) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "CodebitMobile/${BuildConfig.VERSION_NAME}")
                setRequestProperty("Cache-Control", "no-cache")
            }
            val code = conn.responseCode
            if (code in 301..308) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank()) throw IllegalStateException("Redirect sem Location ($code)")
                current = URL(URL(current), loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Muitos redirecionamentos ao consultar atualização.")
    }

    fun checkForUpdate(metadataUrl: String, currentVersionCode: Int): ApkReleaseInfo? {
        val conn = openFollowingRedirects(metadataUrl)
        try {
            if (conn.responseCode !in 200..299) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val remoteCode = json.optInt("versionCode", 0)
            val apkUrl = json.optString("apkUrl", "").trim()
            if (remoteCode <= currentVersionCode || !apkUrl.startsWith("https://")) {
                return null
            }
            return ApkReleaseInfo(
                versionCode = remoteCode,
                versionName = json.optString("versionName", "nova"),
                commit = json.optString("commit", ""),
                apkUrl = apkUrl,
                builtAt = json.optString("builtAt", "")
            )
        } finally {
            conn.disconnect()
        }
    }

    fun downloadApk(context: Context, apkUrl: String, onProgress: (Int) -> Unit): File {
        val dir = File(context.cacheDir, "updates")
        if (!dir.exists()) dir.mkdirs()
        val tmpFile = File(dir, "Codebit-Android.apk.part")
        val dstFile = File(dir, "Codebit-Android.apk")
        if (tmpFile.exists()) tmpFile.delete()

        val conn = openFollowingRedirects(apkUrl, timeoutMs = 45_000)
        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("Erro HTTP ${conn.responseCode} ao baixar APK.")
            }
            val total = conn.contentLengthLong
            var read = 0L
            conn.inputStream.use { input ->
                FileOutputStream(tmpFile).use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        read += n
                        if (total > 0) {
                            onProgress(((read * 100) / total).toInt().coerceIn(0, 100))
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
        }

        if (dstFile.exists()) dstFile.delete()
        if (!tmpFile.renameTo(dstFile)) {
            tmpFile.copyTo(dstFile, overwrite = true)
            tmpFile.delete()
        }
        return dstFile
    }

    fun installApk(context: Context, apkFile: File) {
        val uri = FileProvider.getUriForFile(
            context,
            "${BuildConfig.APPLICATION_ID}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}
