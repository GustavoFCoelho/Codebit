package br.dev.codebit.mobile

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.zip.GZIPInputStream

data class ColabOAuthTokens(
    val accessToken: String,
    val refreshToken: String,
    val expiresAtMs: Long
)

data class ColabBootConfig(
    val gpu: String = "G4",
    val highMem: Boolean = false,
    val fallbackGpu: Boolean = true,
    val repo: String = "https://github.com/GustavoFCoelho/Codebit.git",
    val branch: String = "main",
    val tsHostname: String = "codebit-colab",
    val idleMinutes: Int = ColabStore.DEFAULT_IDLE_MINUTES,
    val tsAuthKey: String = "",
    val vaultPassphrase: String = "",
    val githubToken: String = "",
    val rcloneConf: String = ""
)

class ColabStore(context: Context) {
    private val prefs = context.getSharedPreferences("codebit_colab_v1", Context.MODE_PRIVATE)

    fun loadTokens(): ColabOAuthTokens? {
        val refresh = prefs.getString("oauth_refresh", "") ?: ""
        val access = prefs.getString("oauth_access", "") ?: ""
        val exp = prefs.getLong("oauth_expires", 0L)
        if (refresh.isBlank() && access.isBlank()) return null
        return ColabOAuthTokens(access, refresh, exp)
    }

    fun saveTokens(tokens: ColabOAuthTokens) {
        prefs.edit()
            .putString("oauth_access", tokens.accessToken)
            .putString("oauth_refresh", tokens.refreshToken)
            .putLong("oauth_expires", tokens.expiresAtMs)
            .apply()
    }

    fun clearTokens() {
        prefs.edit()
            .remove("oauth_access")
            .remove("oauth_refresh")
            .remove("oauth_expires")
            .apply()
    }

    fun savePendingCodeVerifier(verifier: String) {
        prefs.edit().putString("oauth_code_verifier", verifier).apply()
    }

    fun loadPendingCodeVerifier(): String =
        prefs.getString("oauth_code_verifier", "") ?: ""

    fun clearPendingCodeVerifier() {
        prefs.edit().remove("oauth_code_verifier").apply()
    }

    fun loadConfig(): ColabBootConfig {
        return ColabBootConfig(
            gpu = prefs.getString("gpu", "G4") ?: "G4",
            highMem = prefs.getBoolean("high_mem", false),
            fallbackGpu = prefs.getBoolean("fallback_gpu", true),
            repo = prefs.getString("repo", "https://github.com/GustavoFCoelho/Codebit.git")
                ?: "https://github.com/GustavoFCoelho/Codebit.git",
            branch = prefs.getString("branch", "main") ?: "main",
            tsHostname = prefs.getString("ts_hostname", "codebit-colab") ?: "codebit-colab",
            idleMinutes = loadIdleMinutes(),
            tsAuthKey = prefs.getString("ts_auth_key", "") ?: "",
            vaultPassphrase = prefs.getString("vault_passphrase", "") ?: "",
            githubToken = prefs.getString("github_token", "") ?: "",
            rcloneConf = prefs.getString("rclone_conf", "") ?: ""
        )
    }

    // Política de ociosidade 2: a VM só desliga após 1 hora sem agente atuando. O valor
    // guardado pela política anterior era o antigo padrão de 25 min, que ninguém escolheu
    // (o app nunca teve esse campo), então ele passa para o novo padrão uma única vez.
    private fun loadIdleMinutes(): Int {
        val stored = prefs.getInt("idle_minutes", DEFAULT_IDLE_MINUTES)
        return if (prefs.getInt("idle_policy", 1) < IDLE_POLICY && stored == 25) {
            DEFAULT_IDLE_MINUTES
        } else {
            stored
        }
    }

    fun saveConfig(cfg: ColabBootConfig) {
        prefs.edit()
            .putString("gpu", cfg.gpu)
            .putBoolean("high_mem", cfg.highMem)
            .putBoolean("fallback_gpu", cfg.fallbackGpu)
            .putString("repo", cfg.repo)
            .putString("branch", cfg.branch)
            .putString("ts_hostname", cfg.tsHostname)
            .putInt("idle_minutes", cfg.idleMinutes)
            .putInt("idle_policy", IDLE_POLICY)
            .putString("ts_auth_key", cfg.tsAuthKey)
            .putString("vault_passphrase", cfg.vaultPassphrase)
            .putString("github_token", cfg.githubToken)
            .putString("rclone_conf", cfg.rcloneConf)
            .apply()
    }

    fun importAutonomousBundle(raw: String): ColabBootConfig {
        val trimmed = raw.trim()
        val match = Regex("codebit-colab://v1/([A-Za-z0-9_\\-+/=\\s]+)").find(trimmed)
            ?: throw IllegalArgumentException("Formato de pareamento inválido.")
        val encoded = match.groupValues[1].replace(Regex("\\s+"), "")
        val normalized = encoded.replace('-', '+').replace('_', '/')
        val padded = when (normalized.length % 4) {
            2 -> "$normalized=="
            3 -> "$normalized="
            else -> normalized
        }
        val gzBytes = Base64.decode(padded, Base64.DEFAULT)
        val jsonStr = GZIPInputStream(ByteArrayInputStream(gzBytes)).bufferedReader(Charsets.UTF_8).use {
            it.readText()
        }
        val obj = JSONObject(jsonStr)
        val cur = loadConfig()
        val next = ColabBootConfig(
            gpu = obj.optString("gpu").ifBlank { cur.gpu },
            highMem = if (obj.has("highMem")) obj.optBoolean("highMem") else cur.highMem,
            fallbackGpu = if (obj.has("fallbackGpu")) obj.optBoolean("fallbackGpu") else cur.fallbackGpu,
            repo = obj.optString("repo").ifBlank { cur.repo },
            branch = obj.optString("branch").ifBlank { cur.branch },
            tsHostname = obj.optString("tsHostname").ifBlank { cur.tsHostname },
            idleMinutes = if (obj.has("idleMinutes")) obj.optInt("idleMinutes", cur.idleMinutes) else cur.idleMinutes,
            tsAuthKey = obj.optString("tsAuthKey").ifBlank { cur.tsAuthKey },
            vaultPassphrase = obj.optString("vaultPassphrase").ifBlank { cur.vaultPassphrase },
            githubToken = obj.optString("githubToken").ifBlank { cur.githubToken },
            rcloneConf = obj.optString("rcloneConf").ifBlank { cur.rcloneConf }
        )
        saveConfig(next)
        return next
    }

    companion object {
        const val IDLE_POLICY = 2
        const val DEFAULT_IDLE_MINUTES = 60

        fun isAutonomousBundle(raw: String): Boolean =
            raw.contains("codebit-colab://v1/")
    }
}
