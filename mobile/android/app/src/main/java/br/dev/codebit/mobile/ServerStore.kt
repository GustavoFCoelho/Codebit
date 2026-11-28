package br.dev.codebit.mobile

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class ServerProfile(
    val id: String,
    val name: String,
    val baseUrl: String,
    val token: String
) {
    fun launchUrl(): String {
        val clean = baseUrl.trimEnd('/')
        return if (token.isNotBlank()) {
            "$clean/?token=${Uri.encode(token)}"
        } else {
            clean
        }
    }
}

class ServerStore(context: Context) {
    private val prefs = context.getSharedPreferences("codebit_mobile_v1", Context.MODE_PRIVATE)

    fun list(): List<ServerProfile> {
        val raw = prefs.getString("servers", "[]") ?: "[]"
        val out = mutableListOf<ServerProfile>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.getJSONObject(i)
                val id = obj.optString("id")
                val baseUrl = obj.optString("baseUrl")
                if (id.isNotBlank() && baseUrl.isNotBlank()) {
                    out.add(
                        ServerProfile(
                            id = id,
                            name = obj.optString("name", guessName(baseUrl)),
                            baseUrl = baseUrl.trimEnd('/'),
                            token = obj.optString("token", "")
                        )
                    )
                }
            }
        } catch (_: Exception) {
        }
        return out
    }

    fun activeId(): String? = prefs.getString("active_id", null)

    fun active(): ServerProfile? {
        val all = list()
        val id = activeId()
        return all.firstOrNull { it.id == id } ?: all.firstOrNull()
    }

    fun setActive(id: String) {
        prefs.edit().putString("active_id", id).apply()
    }

    fun upsert(name: String, baseUrl: String, token: String): ServerProfile {
        val normalized = normalizeBaseUrl(baseUrl)
        val existing = list().toMutableList()
        val idx = existing.indexOfFirst { it.baseUrl.equals(normalized, ignoreCase = true) }
        val profile = if (idx >= 0) {
            val old = existing[idx]
            val updated = ServerProfile(
                id = old.id,
                name = name.ifBlank { old.name },
                baseUrl = normalized,
                token = token.ifBlank { old.token }
            )
            existing[idx] = updated
            updated
        } else {
            val created = ServerProfile(
                id = UUID.randomUUID().toString(),
                name = name.ifBlank { guessName(normalized) },
                baseUrl = normalized,
                token = token.trim()
            )
            existing.add(0, created)
            created
        }
        saveList(existing)
        setActive(profile.id)
        return profile
    }

    fun delete(id: String) {
        val next = list().filterNot { it.id == id }
        saveList(next)
        if (activeId() == id) {
            prefs.edit().putString("active_id", next.firstOrNull()?.id).apply()
        }
    }

    private fun saveList(items: List<ServerProfile>) {
        val arr = JSONArray()
        for (p in items) {
            arr.put(
                JSONObject()
                    .put("id", p.id)
                    .put("name", p.name)
                    .put("baseUrl", p.baseUrl)
                    .put("token", p.token)
            )
        }
        prefs.edit().putString("servers", arr.toString()).apply()
    }

    companion object {
        fun normalizeBaseUrl(raw: String): String {
            val trimmed = raw.trim()
            val withScheme = if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
                trimmed
            } else {
                "http://$trimmed"
            }
            val uri = Uri.parse(withScheme)
            val scheme = uri.scheme ?: "http"
            val host = uri.host ?: return withScheme.trimEnd('/')
            val port = if (uri.port != -1) ":${uri.port}" else ""
            return "$scheme://$host$port"
        }

        fun parsePairingText(raw: String): Pair<String, String>? {
            val match = Regex("""https?://[^\s"'<>]+""").find(raw.trim())
            val candidate = match?.value ?: raw.trim()
            if (candidate.isBlank()) return null
            val withScheme = if (candidate.startsWith("http://", true) || candidate.startsWith("https://", true)) {
                candidate
            } else if (candidate.contains(":") || candidate.contains(".")) {
                "http://$candidate"
            } else {
                return null
            }
            val uri = Uri.parse(withScheme)
            if (uri.host.isNullOrBlank()) return null
            val token = uri.getQueryParameter("token")?.trim() ?: ""
            val base = normalizeBaseUrl(withScheme)
            return base to token
        }

        fun guessName(baseUrl: String): String {
            val uri = Uri.parse(baseUrl)
            return when {
                uri.port == 4790 -> "Ponte do PC"
                uri.port == 4789 || baseUrl.contains("colab", ignoreCase = true) -> "VM Colab"
                !uri.host.isNullOrBlank() -> uri.host!!
                else -> "Servidor Codebit"
            }
        }
    }
}
