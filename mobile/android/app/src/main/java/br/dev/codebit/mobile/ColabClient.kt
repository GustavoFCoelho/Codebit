package br.dev.codebit.mobile

import android.net.Uri
import android.util.Base64
import okhttp3.Dns
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

data class ColabUsage(
    val currentBalance: Double,
    val consumptionRateHourly: Double,
    val assignmentsCount: Int
)

data class ColabAssignment(
    val endpoint: String,
    val accelerator: String,
    val machineShape: String,
    val proxyUrl: String,
    val proxyToken: String,
    // O token do proxy vale ~1 h e só para esta VM (não dá acesso à conta Google).
    val proxyExpiresAtMs: Long = System.currentTimeMillis() + 55 * 60_000L
)

data class MobileBootResult(
    val url: String,
    val dnsUrl: String?,
    val token: String,
    val gpu: String,
    val endpoint: String,
    // Ao conectar numa VM já ligada: se ela está protegida contra a ociosidade do Colab.
    val vmProtected: Boolean? = null
)

class ColabClient(private val store: ColabStore) {
    private val colabDomain = "https://colab.research.google.com"
    private val redirectUri = "https://sdk.cloud.google.com/applicationdefaultauthcode.html"
    private val scopes = listOf(
        "openid",
        "https://www.googleapis.com/auth/userinfo.profile",
        "https://www.googleapis.com/auth/userinfo.email",
        "https://www.googleapis.com/auth/cloud-platform",
        "https://www.googleapis.com/auth/colaboratory",
        "https://www.googleapis.com/auth/drive.file"
    ).joinToString(" ")

    private data class DnsCacheEntry(val addrs: List<InetAddress>, val expiresAtMs: Long)

    // Tiny dedicated client for raw-IP DNS-over-HTTPS fallback (8.8.8.8 / 1.1.1.1)
    // when Android Tailscale VPN / MagicDNS transiently drops system DNS queries.
    private val dohHttp = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .build()

    private val dnsCache = ConcurrentHashMap<String, DnsCacheEntry>()

    private val resilientDns = object : Dns {
        private val ipLiteralRegex = Regex("^(\\d{1,3}(\\.\\d{1,3}){3}|[0-9a-fA-F:]+)$")

        override fun lookup(hostname: String): List<InetAddress> {
            val host = hostname.trim()
            if (ipLiteralRegex.matches(host)) {
                return listOf(InetAddress.getByName(host))
            }
            // 1) Normal system DNS (preferring IPv4 first to avoid broken IPv6 routes over VPN).
            try {
                val sys = Dns.SYSTEM.lookup(host)
                if (sys.isNotEmpty()) {
                    val sorted = sys.sortedBy { it.address.size }
                    dnsCache[host] = DnsCacheEntry(sorted, System.currentTimeMillis() + 15 * 60_000L)
                    return sorted
                }
            } catch (_: UnknownHostException) {
            }

            // 2) Short retry on system DNS (catches brief Tailscale / Wi-Fi-to-5G handoffs).
            try {
                Thread.sleep(350L)
                val retrySys = Dns.SYSTEM.lookup(host)
                if (retrySys.isNotEmpty()) {
                    val sorted = retrySys.sortedBy { it.address.size }
                    dnsCache[host] = DnsCacheEntry(sorted, System.currentTimeMillis() + 15 * 60_000L)
                    return sorted
                }
            } catch (_: Exception) {
            }

            // 3) Return recently cached addresses if available.
            val cached = dnsCache[host]
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs && cached.addrs.isNotEmpty()) {
                return cached.addrs
            }

            // 4) Direct IP DNS-over-HTTPS fallback (bypasses Android VPN DNS stub completely).
            val dohAddrs = resolveViaDoh(host)
            if (dohAddrs.isNotEmpty()) {
                dnsCache[host] = DnsCacheEntry(dohAddrs, System.currentTimeMillis() + 15 * 60_000L)
                return dohAddrs
            }

            throw UnknownHostException("Não foi possível resolver DNS para $host (sistema + DoH falharam).")
        }

        private fun resolveViaDoh(host: String): List<InetAddress> {
            val endpoints = listOf(
                "https://8.8.8.8/resolve?name=${Uri.encode(host)}&type=A",
                "https://1.1.1.1/dns-query?name=${Uri.encode(host)}&type=A"
            )
            for (url in endpoints) {
                try {
                    val req = Request.Builder()
                        .url(url)
                        .header("Accept", "application/dns-json")
                        .get()
                        .build()
                    dohHttp.newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) return@use
                        val raw = resp.body?.string() ?: return@use
                        val ans = JSONObject(raw).optJSONArray("Answer") ?: return@use
                        val out = mutableListOf<InetAddress>()
                        for (i in 0 until ans.length()) {
                            val item = ans.getJSONObject(i)
                            if (item.optInt("type", -1) == 1) {
                                val ip = item.optString("data").trim()
                                if (ip.isNotBlank()) {
                                    out.add(InetAddress.getByName(ip))
                                }
                            }
                        }
                        if (out.isNotEmpty()) return out
                    }
                } catch (_: Exception) {
                }
            }
            return emptyList()
        }
    }

    private val http = OkHttpClient.Builder()
        .dns(resilientDns)
        .retryOnConnectionFailure(true)
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val wsHttp = OkHttpClient.Builder()
        .dns(resilientDns)
        .retryOnConnectionFailure(true)
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(45, TimeUnit.SECONDS)
        .build()

    fun hasOAuthClientConfig(): Boolean =
        BuildConfig.COLAB_OAUTH_CLIENT_ID.isNotBlank() &&
            BuildConfig.COLAB_OAUTH_CLIENT_SECRET.isNotBlank()

    fun isAuthenticated(): Boolean = store.loadTokens() != null

    private fun randomUrlSafe(byteCount: Int): String {
        val bytes = ByteArray(byteCount)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun pkceChallengeS256(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(verifier.toByteArray(Charsets.US_ASCII))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun buildAuthorizeUrl(): String {
        require(hasOAuthClientConfig()) { "Configuração OAuth do Colab não embutida neste build." }
        val verifier = randomUrlSafe(48)
        val challenge = pkceChallengeS256(verifier)
        val state = randomUrlSafe(24)
        store.savePendingCodeVerifier(verifier)
        return Uri.parse("https://accounts.google.com/o/oauth2/auth").buildUpon()
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("client_id", BuildConfig.COLAB_OAUTH_CLIENT_ID)
            .appendQueryParameter("redirect_uri", redirectUri)
            .appendQueryParameter("scope", scopes)
            .appendQueryParameter("state", state)
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("access_type", "offline")
            .appendQueryParameter("prompt", "consent")
            .appendQueryParameter("token_usage", "remote")
            .build()
            .toString()
    }

    fun exchangeAuthCode(code: String): ColabOAuthTokens {
        val verifier = store.loadPendingCodeVerifier()
        val form = FormBody.Builder()
            .add("code", code.trim())
            .add("client_id", BuildConfig.COLAB_OAUTH_CLIENT_ID)
            .add("client_secret", BuildConfig.COLAB_OAUTH_CLIENT_SECRET)
            .add("redirect_uri", redirectUri)
            .add("grant_type", "authorization_code")
        if (verifier.isNotBlank()) {
            form.add("code_verifier", verifier)
        }
        val req = Request.Builder()
            .url("https://oauth2.googleapis.com/token")
            .post(form.build())
            .build()
        http.newCall(req).execute().use { resp ->
            val raw = resp.body?.string() ?: ""
            if (!resp.isSuccessful) {
                throw IllegalStateException("Código OAuth recusado (HTTP ${resp.code}): $raw")
            }
            val json = JSONObject(raw)
            val access = json.getString("access_token")
            val refresh = json.optString("refresh_token", "")
            val expiresIn = json.optLong("expires_in", 3600L)
            val tokens = ColabOAuthTokens(
                accessToken = access,
                refreshToken = refresh.ifBlank { store.loadTokens()?.refreshToken ?: "" },
                expiresAtMs = System.currentTimeMillis() + expiresIn * 1000L
            )
            store.saveTokens(tokens)
            store.clearPendingCodeVerifier()
            return tokens
        }
    }

    private fun ensureAccessToken(): String {
        val saved = store.loadTokens()
            ?: throw IllegalStateException("Conta Google Colab não conectada no celular.")
        if (saved.accessToken.isNotBlank() && System.currentTimeMillis() < saved.expiresAtMs - 60_000L) {
            return saved.accessToken
        }
        if (saved.refreshToken.isBlank()) {
            store.clearTokens()
            throw IllegalStateException("Sessão Google expirada. Conecte novamente.")
        }
        val body = FormBody.Builder()
            .add("client_id", BuildConfig.COLAB_OAUTH_CLIENT_ID)
            .add("client_secret", BuildConfig.COLAB_OAUTH_CLIENT_SECRET)
            .add("refresh_token", saved.refreshToken)
            .add("grant_type", "refresh_token")
            .build()
        val req = Request.Builder()
            .url("https://oauth2.googleapis.com/token")
            .post(body)
            .build()
        http.newCall(req).execute().use { resp ->
            val raw = resp.body?.string() ?: ""
            if (!resp.isSuccessful) {
                if (resp.code == 400 || resp.code == 401) store.clearTokens()
                throw IllegalStateException("Falha ao renovar login Google (HTTP ${resp.code}). Conecte novamente.")
            }
            val json = JSONObject(raw)
            val next = ColabOAuthTokens(
                accessToken = json.getString("access_token"),
                refreshToken = json.optString("refresh_token", saved.refreshToken).ifBlank { saved.refreshToken },
                expiresAtMs = System.currentTimeMillis() + json.optLong("expires_in", 3600L) * 1000L
            )
            store.saveTokens(next)
            return next.accessToken
        }
    }

    private fun stripXssi(raw: String): String {
        val trimmed = raw.trimStart()
        return if (trimmed.startsWith(")]}'")) {
            trimmed.substringAfter('\n', "")
        } else {
            raw
        }
    }

    private fun colabRequest(
        url: String,
        method: String = "GET",
        extraHeaders: Map<String, String> = emptyMap()
    ): Pair<Int, String> {
        val token = ensureAccessToken()
        var lastIo: IOException? = null
        for (attempt in 1..3) {
            val builder = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $token")
                .header("Accept", "application/json")
                .header("X-Colab-Client-Agent", "colab-cli")
            for ((k, v) in extraHeaders) {
                builder.header(k, v)
            }
            if (method == "POST") {
                builder.post("".toRequestBody(null))
            } else {
                builder.get()
            }
            try {
                val result: Pair<Int, String>? = http.newCall(builder.build()).execute().use { resp ->
                    val body = resp.body?.string() ?: ""
                    if (resp.code in setOf(502, 503, 504) && attempt < 3) {
                        null
                    } else {
                        resp.code to stripXssi(body)
                    }
                }
                if (result != null) return result
                Thread.sleep(attempt * 1200L)
            } catch (e: IOException) {
                lastIo = e
                if (attempt < 3) {
                    Thread.sleep(attempt * 1000L)
                }
            }
        }
        throw lastIo ?: IOException("Falha de conexão com o Google Colab.")
    }

    fun getUsage(): ColabUsage {
        val (code, body) = colabRequest("$colabDomain/tun/m/ccu-info?authuser=0")
        if (code !in 200..299) {
            throw IllegalStateException("Falha ao ler Compute Units (HTTP $code).")
        }
        val json = JSONObject(body)
        return ColabUsage(
            currentBalance = json.optDouble("currentBalance", 0.0),
            consumptionRateHourly = json.optDouble("consumptionRateHourly", 0.0),
            assignmentsCount = json.optInt("assignmentsCount", 0)
        )
    }

    fun listAssignments(): List<ColabAssignment> {
        val (code, body) = colabRequest("$colabDomain/tun/m/assignments?authuser=0")
        if (code !in 200..299) {
            throw IllegalStateException("Falha ao listar sessões Colab (HTTP $code).")
        }
        val json = JSONObject(body)
        val arr = json.optJSONArray("assignments") ?: JSONArray()
        val out = mutableListOf<ColabAssignment>()
        for (i in 0 until arr.length()) {
            val a = arr.getJSONObject(i)
            val proxy = a.optJSONObject("runtimeProxyInfo") ?: continue
            val shapeInt = a.optInt("machineShape", 0)
            out.add(
                ColabAssignment(
                    endpoint = a.optString("endpoint"),
                    accelerator = a.optString("accelerator", "NONE").let { if (it == "NONE") "CPU" else it },
                    machineShape = if (shapeInt == 1) "High-RAM" else "Standard",
                    proxyUrl = proxy.optString("url"),
                    proxyToken = proxy.optString("token"),
                    proxyExpiresAtMs = proxyExpiry(proxy)
                )
            )
        }
        return out
    }

    private fun proxyExpiry(proxy: JSONObject): Long =
        System.currentTimeMillis() + proxy.optLong("tokenExpiresInSeconds", 3600L) * 1000L

    // Linhas Python que deixam na VM o que o keeper dela precisa para ficar conectado aos
    // próprios kernels pelo túnel do Colab — a única coisa que impede o Colab de recolher a VM
    // por ociosidade ~20 min depois que o último cliente do túnel sai:
    //  - /tmp/codebit-colab-proxy.json: endereço e token do proxy desta VM (vale 1 h, só nela);
    //  - /run/codebit-colab-keepalive.json (só root): a credencial OAuth da conta Colab, usada
    //    apenas para pedir ao Colab um token de proxy novo quando o atual vence e nenhum
    //    Codebit está conectado.
    private fun proxyFilePython(assignment: ColabAssignment?): String {
        if (assignment == null || assignment.proxyUrl.isBlank() || assignment.proxyToken.isBlank()) {
            return ""
        }
        val files = mutableListOf<Pair<String, JSONObject>>()
        files.add(
            "/tmp/codebit-colab-proxy.json" to JSONObject()
                .put("url", assignment.proxyUrl)
                .put("token", assignment.proxyToken)
                .put("expiresAtMs", assignment.proxyExpiresAtMs)
        )
        try {
            ensureAccessToken()
        } catch (_: Exception) {
        }
        val tokens = store.loadTokens()
        if (tokens != null && tokens.refreshToken.isNotBlank()) {
            files.add(
                "/run/codebit-colab-keepalive.json" to JSONObject()
                    .put("endpoint", assignment.endpoint)
                    .put("accessToken", tokens.accessToken)
                    .put("refreshToken", tokens.refreshToken)
                    .put("expiresAtMs", tokens.expiresAtMs)
                    .put("clientId", BuildConfig.COLAB_OAUTH_CLIENT_ID)
                    .put("clientSecret", BuildConfig.COLAB_OAUTH_CLIENT_SECRET)
            )
        }
        val lines = mutableListOf("import base64 as _cb_b64, os as _cb_os")
        for ((file, json) in files) {
            val encoded = Base64.encodeToString(json.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            lines.add("_cb_fd = _cb_os.open('$file', _cb_os.O_WRONLY | _cb_os.O_CREAT | _cb_os.O_TRUNC, 0o600)")
            lines.add("with _cb_os.fdopen(_cb_fd, 'wb') as _cb_f:")
            lines.add("    _cb_f.write(_cb_b64.b64decode('$encoded'))")
        }
        lines.add("")
        return lines.joinToString("\n")
    }

    private fun nbh(): String {
        val s = UUID.randomUUID().toString().replace("-", "_")
        return s + ".".repeat((44 - s.length).coerceAtLeast(0))
    }

    private fun assignSingle(gpu: String, highMem: Boolean): ColabAssignment {
        val ub = Uri.parse("$colabDomain/tun/m/assign").buildUpon()
            .appendQueryParameter("authuser", "0")
            .appendQueryParameter("nbh", nbh())
        if (gpu != "CPU") {
            ub.appendQueryParameter("variant", "GPU")
            ub.appendQueryParameter("accelerator", gpu)
        } else {
            ub.appendQueryParameter("variant", "DEFAULT")
        }
        if (highMem && gpu !in setOf("L4", "V5E1", "V6E1")) {
            ub.appendQueryParameter("shape", "hm")
        }
        val url = ub.build().toString()

        val (getCode, getBody) = colabRequest(url, "GET")
        if (getCode !in 200..299) {
            throw IllegalStateException("Colab recusou consulta $gpu (HTTP $getCode).")
        }
        val getJson = JSONObject(getBody)
        getJson.optJSONObject("runtimeProxyInfo")?.let { proxy ->
            return ColabAssignment(
                endpoint = getJson.getString("endpoint"),
                accelerator = getJson.optString("accelerator", gpu).let { if (it == "NONE" || it.isBlank()) gpu else it },
                machineShape = if (highMem) "High-RAM" else "Standard",
                proxyUrl = proxy.getString("url"),
                proxyToken = proxy.getString("token"),
                proxyExpiresAtMs = proxyExpiry(proxy)
            )
        }
        val xsrf = getJson.optString("token")
        if (xsrf.isBlank()) {
            val outcome = getJson.optInt("outcome", -1)
            throw IllegalStateException(describeOutcome(gpu, outcome))
        }
        val (postCode, postBody) = colabRequest(
            url,
            "POST",
            mapOf("X-Goog-Colab-Token" to xsrf)
        )
        if (postCode == 412) {
            throw IllegalStateException("Sem capacidade ou limite de sessões para $gpu (HTTP 412).")
        }
        if (postCode !in 200..299) {
            throw IllegalStateException("Colab recusou $gpu (HTTP $postCode).")
        }
        val postJson = JSONObject(postBody)
        val proxy = postJson.optJSONObject("runtimeProxyInfo")
            ?: throw IllegalStateException(describeOutcome(gpu, postJson.optInt("outcome", -1)))
        return ColabAssignment(
            endpoint = postJson.getString("endpoint"),
            accelerator = postJson.optString("accelerator", gpu).let { if (it == "NONE" || it.isBlank()) gpu else it },
            machineShape = if (highMem) "High-RAM" else "Standard",
            proxyUrl = proxy.getString("url"),
            proxyToken = proxy.getString("token"),
            proxyExpiresAtMs = proxyExpiry(proxy)
        )
    }

    private fun describeOutcome(gpu: String, outcome: Int): String = when (outcome) {
        1 -> "Sem cota de Compute Units disponível para $gpu."
        2 -> "Conta sem permissão para $gpu."
        4 -> "Sem capacidade disponível para $gpu no momento."
        5 -> "Limite de sessões simultâneas atingido no Google Colab."
        else -> "Google Colab não alocou $gpu (outcome=$outcome)."
    }

    fun unassign(endpoint: String) {
        val url = "$colabDomain/tun/m/unassign/$endpoint?authuser=0"
        val (getCode, getBody) = colabRequest(url, "GET")
        if (getCode == 404) return
        if (getCode !in 200..299) {
            throw IllegalStateException("Falha ao solicitar unassign (HTTP $getCode).")
        }
        val xsrf = JSONObject(getBody).getString("token")
        val (postCode, _) = colabRequest(url, "POST", mapOf("X-Goog-Colab-Token" to xsrf))
        if (postCode == 404) return
        if (postCode !in 200..299) {
            throw IllegalStateException("Falha ao encerrar runtime (HTTP $postCode).")
        }
    }

    private fun refreshAssignment(current: ColabAssignment): ColabAssignment {
        return try {
            listAssignments().firstOrNull { it.endpoint == current.endpoint } ?: current
        } catch (_: Exception) {
            current
        }
    }

    private fun ensureKernelId(
        proxyUrl: String,
        proxyToken: String,
        forceNew: Boolean = false
    ): String {
        val base = proxyUrl.trimEnd('/')
        var lastErr: Exception? = null
        for (attempt in 1..4) {
            try {
                if (!forceNew) {
                    val getReq = Request.Builder()
                        .url("$base/api/kernels")
                        .header("Accept", "application/json")
                        .header("X-Colab-Client-Agent", "colab-cli")
                        .header("X-Colab-Runtime-Proxy-Token", proxyToken)
                        .header("Authorization", "Bearer $proxyToken")
                        .get()
                        .build()
                    val existingId = http.newCall(getReq).execute().use { resp ->
                        if (resp.isSuccessful) {
                            val arr = JSONArray(resp.body?.string() ?: "[]")
                            var found = ""
                            for (i in 0 until arr.length()) {
                                val k = arr.getJSONObject(i)
                                val state = k.optString("execution_state", "")
                                val id = k.optString("id", "")
                                // Só reaproveita kernel livre. Um kernel ocupado (como o do keeper,
                                // que mantém a VM viva com execução contínua) deixaria o comando
                                // parado na fila; sem nenhum livre, cria-se um novo logo abaixo.
                                if (id.isNotBlank() && (state == "idle" || state == "starting")) {
                                    found = id
                                    break
                                }
                            }
                            found
                        } else {
                            ""
                        }
                    }
                    if (existingId.isNotBlank()) return existingId
                }
                val postReq = Request.Builder()
                    .url("$base/api/kernels")
                    .header("Accept", "application/json")
                    .header("X-Colab-Client-Agent", "colab-cli")
                    .header("X-Colab-Runtime-Proxy-Token", proxyToken)
                    .header("Authorization", "Bearer $proxyToken")
                    .post("{}".toRequestBody("application/json; charset=utf-8".toMediaType()))
                    .build()
                val createdId = http.newCall(postReq).execute().use { resp ->
                    val raw = resp.body?.string() ?: ""
                    if (resp.isSuccessful) {
                        JSONObject(raw).optString("id", "")
                    } else {
                        throw IllegalStateException("Falha ao iniciar kernel (HTTP ${resp.code}): $raw")
                    }
                }
                if (createdId.isNotBlank()) return createdId
            } catch (e: Exception) {
                lastErr = e
                Thread.sleep(attempt * 2000L)
            }
        }
        throw lastErr ?: IllegalStateException("Kernel Colab não respondeu.")
    }

    private fun decodeBinaryJupyterJson(bytes: ByteArray): JSONObject? {
        if (bytes.size < 8) return null
        val buf = ByteBuffer.wrap(bytes)
        val nbufs = buf.int
        if (nbufs < 1 || bytes.size < 4 * (nbufs + 1)) return null
        val start = buf.int
        val stop = if (nbufs >= 2) buf.int else bytes.size
        if (start < 0 || stop > bytes.size || start >= stop) return null
        val text = String(bytes, start, stop - start, Charsets.UTF_8)
        return JSONObject(text)
    }

    private data class WsExecAttemptResult(
        val opened: Boolean,
        val httpCode: Int?,
        val error: String?
    )

    private fun executePythonOnce(
        proxyUrl: String,
        proxyToken: String,
        kernelId: String,
        code: String,
        timeoutMinutes: Long,
        onLine: (String) -> Unit
    ): WsExecAttemptResult {
        val sessionId = UUID.randomUUID().toString()
        val msgId = UUID.randomUUID().toString()
        val wsBase = proxyUrl.trimEnd('/')
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val encodedToken = Uri.encode(proxyToken)
        val wsUrl = "$wsBase/api/kernels/$kernelId/channels?session_id=$sessionId&token=$encodedToken&colab-runtime-proxy-token=$encodedToken"

        val latch = CountDownLatch(1)
        val opened = AtomicBoolean(false)
        val gotIdle = AtomicBoolean(false)
        val gotReply = AtomicBoolean(false)
        val errorRef = AtomicReference<String?>(null)
        val httpCodeRef = AtomicReference<Int?>(null)
        val lineBuf = StringBuilder()

        fun maybeDone() {
            if (gotIdle.get() && gotReply.get()) {
                latch.countDown()
            }
        }

        fun emitText(chunk: String) {
            synchronized(lineBuf) {
                lineBuf.append(chunk)
                while (true) {
                    val idx = lineBuf.indexOf("\n")
                    if (idx < 0) break
                    val line = lineBuf.substring(0, idx)
                        .replace(Regex("\\x1B\\[[0-9;]*[a-zA-Z]"), "")
                        .replace("\r", "")
                    lineBuf.delete(0, idx + 1)
                    if (line.isNotBlank()) onLine(line)
                }
            }
        }

        fun handleJson(msg: JSONObject) {
            val header = msg.optJSONObject("header") ?: return
            val parent = msg.optJSONObject("parent_header")
            val msgType = header.optString("msg_type")
            val content = msg.optJSONObject("content") ?: JSONObject()
            val parentId = parent?.optString("msg_id") ?: ""

            if (msgType == "status") {
                val execState = content.optString("execution_state")
                if (execState == "dead" || execState == "restarting") {
                    errorRef.compareAndSet(null, "Kernel Colab reiniciou ou encerrou ($execState).")
                    latch.countDown()
                    return
                }
                if (parentId == msgId && execState == "idle") {
                    gotIdle.set(true)
                    maybeDone()
                    return
                }
            }

            if (parentId != msgId) return

            when (msgType) {
                "stream" -> emitText(content.optString("text", ""))
                "error" -> {
                    val ename = content.optString("ename", "Error")
                    val evalue = content.optString("evalue", "")
                    val full = "$ename: $evalue"
                    errorRef.compareAndSet(null, full)
                    onLine("[erro] $full")
                }
                "execute_reply" -> {
                    if (content.optString("status") == "error") {
                        val ename = content.optString("ename", "Error")
                        val evalue = content.optString("evalue", "")
                        errorRef.compareAndSet(null, "$ename: $evalue")
                    }
                    gotReply.set(true)
                    maybeDone()
                }
            }
        }

        val req = Request.Builder()
            .url(wsUrl)
            .header("X-Colab-Client-Agent", "colab-cli")
            .header("X-Colab-Runtime-Proxy-Token", proxyToken)
            .header("Authorization", "Bearer $proxyToken")
            .build()

        val ws = wsHttp.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                opened.set(true)
                val frame = JSONObject()
                    .put("channel", "shell")
                    .put(
                        "header",
                        JSONObject()
                            .put("msg_id", msgId)
                            .put("username", "codebit")
                            .put("session", sessionId)
                            .put("date", Instant.now().toString())
                            .put("msg_type", "execute_request")
                            .put("version", "5.3")
                    )
                    .put("parent_header", JSONObject())
                    .put("metadata", JSONObject())
                    .put(
                        "content",
                        JSONObject()
                            .put("code", code)
                            .put("silent", false)
                            .put("store_history", false)
                            .put("user_expressions", JSONObject())
                            .put("allow_stdin", false)
                            .put("stop_on_error", true)
                    )
                    .put("buffers", JSONArray())
                webSocket.send(frame.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    handleJson(JSONObject(text))
                } catch (_: Exception) {
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                try {
                    decodeBinaryJupyterJson(bytes.toByteArray())?.let { handleJson(it) }
                } catch (_: Exception) {
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                if (code != null) httpCodeRef.compareAndSet(null, code)
                val httpPart = if (code != null) "HTTP $code ${response.message}".trim() else ""
                val errPart = listOfNotNull(
                    t.javaClass.simpleName.takeIf { it.isNotBlank() },
                    t.message?.takeIf { it.isNotBlank() }
                ).joinToString(": ")
                val detail = listOf(httpPart, errPart).filter { it.isNotBlank() }.joinToString(" · ")
                    .ifBlank { "queda de rede" }
                errorRef.compareAndSet(null, "Conexão WebSocket falhou ($detail)")
                latch.countDown()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!gotReply.get()) {
                    val extra = reason.takeIf { it.isNotBlank() }?.let { ": $it" } ?: ""
                    errorRef.compareAndSet(null, "Conexão WebSocket encerrada pelo Colab (código $code$extra)")
                }
                latch.countDown()
            }
        })

        val finished = latch.await(timeoutMinutes, TimeUnit.MINUTES)
        ws.close(1000, "done")
        synchronized(lineBuf) {
            val rest = lineBuf.toString().trim()
            if (rest.isNotBlank()) onLine(rest)
        }
        if (!finished) {
            return WsExecAttemptResult(
                opened = opened.get(),
                httpCode = httpCodeRef.get(),
                error = "Tempo esgotado executando comando na VM Colab."
            )
        }
        return WsExecAttemptResult(
            opened = opened.get(),
            httpCode = httpCodeRef.get(),
            error = errorRef.get()
        )
    }

    private fun interruptKernel(proxyUrl: String, proxyToken: String, kernelId: String) {
        if (kernelId.isBlank()) return
        try {
            val req = Request.Builder()
                .url("${proxyUrl.trimEnd('/')}/api/kernels/$kernelId/interrupt")
                .header("Accept", "application/json")
                .header("X-Colab-Client-Agent", "colab-cli")
                .header("X-Colab-Runtime-Proxy-Token", proxyToken)
                .header("Authorization", "Bearer $proxyToken")
                .post("".toRequestBody(null))
                .build()
            http.newCall(req).execute().use { }
        } catch (_: Exception) {
        }
    }

    fun executePython(
        proxyUrl: String,
        proxyToken: String,
        code: String,
        timeoutMinutes: Long = 12,
        onKernelId: ((String) -> Unit)? = null,
        onLine: (String) -> Unit
    ) {
        var forceNewKernel = false
        var lastError = "Conexão WebSocket falhou."
        for (attempt in 1..4) {
            val kernelId = ensureKernelId(proxyUrl, proxyToken, forceNew = forceNewKernel)
            onKernelId?.invoke(kernelId)
            val res = executePythonOnce(proxyUrl, proxyToken, kernelId, code, timeoutMinutes, onLine)
            if (res.error == null) return
            lastError = res.error
            // Retry automatically when the WebSocket handshake itself failed before execution began
            // (common on brand-new Colab runtimes returning 502/503/504 or stale 404 kernel IDs).
            if (!res.opened && attempt < 4) {
                if (res.httpCode == 404 || res.httpCode == 410 || attempt >= 2) {
                    forceNewKernel = true
                }
                onLine("[codebit] Reconectando WebSocket ao kernel Colab (tentativa ${attempt + 1}/4)…")
                Thread.sleep(attempt * 2000L)
            } else {
                throw IllegalStateException(lastError)
            }
        }
        throw IllegalStateException(lastError)
    }

    private fun normalizeRcloneConf(raw: String): String {
        var text = raw.replace("\r\n", "\n").trim()
        if (text.isBlank()) return ""
        if (text.startsWith("{") && text.endsWith("}")) {
            return "[gdrive]\ntype = drive\nscope = drive\ntoken = $text"
        }
        if (!text.contains("\n")) {
            text = text
                .replace(Regex("^(\\[[^\\]]+\\])\\s+"), "$1\n")
                .replace(
                    Regex("\\s+(type|scope|token|client_id|client_secret|team_drive|root_folder_id)\\s*=", RegexOption.IGNORE_CASE),
                    "\n$1 ="
                )
        }
        return text.trim()
    }

    private fun buildBootstrapPython(cfg: ColabBootConfig, assignment: ColabAssignment): String {
        val proxyLines = proxyFilePython(assignment)
        val jsonObj = JSONObject()
            .put("repo", cfg.repo)
            .put("branch", cfg.branch)
            .put("tsHostname", cfg.tsHostname)
            .put("idleMinutes", cfg.idleMinutes.toString())
            .put("vaultPassphrase", cfg.vaultPassphrase)
            .put("tsAuthKey", cfg.tsAuthKey)
            .put("githubToken", cfg.githubToken)
            .put("rcloneConf", normalizeRcloneConf(cfg.rcloneConf))
        val payload = Base64.encodeToString(jsonObj.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

        return proxyLines + """
import base64, json, os, re, shutil, subprocess, time

cfg = json.loads(base64.b64decode("$payload").decode("utf-8"))

def run_stream(cmd, env=None):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, env=env)
    for line in p.stdout:
        print(line, end="", flush=True)
    rc = p.wait()
    if rc != 0:
        raise RuntimeError(f"Comando falhou ({rc}): {' '.join(cmd)}")

rclone_conf = cfg.get("rcloneConf", "").strip()
drive_root = "/content/drive/MyDrive/CodebitCloud"
already_mounted = (
    subprocess.run(["mountpoint", "-q", drive_root], check=False).returncode == 0
    or subprocess.run(["mountpoint", "-q", "/content/drive"], check=False).returncode == 0
)
if not already_mounted and rclone_conf:
    print("[codebit-boot] Montando Google Drive via rclone (zero popup)...", flush=True)
    m = re.search(r"^\[([^\]]+)\]", rclone_conf, re.M)
    remote_name = m.group(1).strip() if m else "gdrive"
    conf_path = "/run/codebit-rclone.conf"
    with open(conf_path, "w", encoding="utf-8") as f:
        f.write(rclone_conf + "\n")
    os.chmod(conf_path, 0o600)
    if not shutil.which("rclone"):
        run_stream(["bash", "-lc", "apt-get update -qq && apt-get install -y -qq fuse3 unzip >/dev/null 2>&1; (curl -fsSL https://rclone.org/install.sh | bash >/dev/null 2>&1) || apt-get install -y -qq rclone >/dev/null 2>&1"])
    os.makedirs(drive_root, exist_ok=True)
    subprocess.run(["bash", "-lc", f"fusermount3 -uz '{drive_root}' 2>/dev/null || fusermount -uz '{drive_root}' 2>/dev/null || true"], check=False)
    subprocess.run(["bash", "-lc", 'grep -q "^user_allow_other" /etc/fuse.conf 2>/dev/null || echo user_allow_other >> /etc/fuse.conf'], check=False)
    rc_mk = subprocess.run(["rclone", "mkdir", f"{remote_name}:CodebitCloud", "--config", conf_path], capture_output=True, text=True, check=False)
    if rc_mk.returncode != 0:
        mk_err = (rc_mk.stderr or rc_mk.stdout or "").strip()
        if mk_err:
            print(f"[codebit-boot] rclone erro de autenticação/Drive: {mk_err}", flush=True)
            if any(k in mk_err.lower() for k in ("invalid_grant", "expired", "revoked", "unauthorized_client", "invalid_client")):
                raise RuntimeError(f"Token do Google Drive (RCLONE_CONF) expirado ou revogado! Renove no Codebit Desktop (Nuvem & VM -> Conectar Google Drive) e reimporte o QR no celular. Detalhe: {mk_err}")
    mount_cmd = [
        "rclone", "mount", f"{remote_name}:CodebitCloud", drive_root,
        "--config", conf_path,
        "--vfs-cache-mode", "writes",
        "--vfs-write-back", "1s",
        "--vfs-cache-max-age", "10m",
        "--dir-cache-time", "30s",
        "--poll-interval", "15s",
        "--rc", "--rc-addr", "127.0.0.1:5572",
        "--allow-non-empty",
        "--allow-other",
        "--daemon",
    ]
    rc_mnt = subprocess.run(mount_cmd, capture_output=True, text=True, check=False)
    if rc_mnt.returncode != 0:
        mount_cmd = [a for a in mount_cmd if a != "--allow-other"]
        rc_mnt = subprocess.run(mount_cmd, capture_output=True, text=True, check=False)
    mounted = False
    for _ in range(30):
        if subprocess.run(["mountpoint", "-q", drive_root], check=False).returncode == 0:
            mounted = True
            break
        time.sleep(0.5)
    if not mounted:
        err = (rc_mnt.stderr or rc_mnt.stdout or rc_mk.stderr or "").strip()
        raise RuntimeError(f"Falha ao montar Google Drive via rclone: {err}")
    print(f"[codebit-boot] Google Drive montado em {drive_root}.", flush=True)
elif already_mounted:
    print("[codebit-boot] Google Drive já montado.", flush=True)
else:
    print("[codebit-boot] Aviso: RCLONE_CONF não configurado; Drive não montado.", flush=True)
    os.makedirs(drive_root, exist_ok=True)

env = os.environ.copy()
env["CODEBIT_REPO"] = cfg["repo"]
env["CODEBIT_BRANCH"] = cfg["branch"]
env["CODEBIT_TS_HOSTNAME"] = cfg["tsHostname"]
env["CODEBIT_IDLE_MINUTES"] = cfg["idleMinutes"]
env["CODEBIT_IDLE_POLICY"] = "${ColabStore.IDLE_POLICY}"
env["CODEBIT_DRIVE_CACHE"] = "1"
env["CODEBIT_TOOLCHAIN_BG"] = "1"
if cfg.get("vaultPassphrase"):
    env["CODEBIT_VAULT_PASSPHRASE"] = cfg["vaultPassphrase"]
if cfg.get("tsAuthKey"):
    env["TS_AUTHKEY"] = cfg["tsAuthKey"]
if cfg.get("githubToken"):
    env["GITHUB_TOKEN"] = cfg["githubToken"]
    askpass = "/tmp/codebit-git-askpass.sh"
    with open(askpass, "w", encoding="utf-8") as f:
        f.write("#!/usr/bin/env bash\ncase \"${'$'}1\" in *Username*) echo x-access-token ;; *) echo \"${'$'}GITHUB_TOKEN\" ;; esac\n")
    os.chmod(askpass, 0o700)
    env["GIT_ASKPASS"] = askpass
    env["GIT_TERMINAL_PROMPT"] = "0"

print("[codebit-boot] Sincronizando repositório Codebit...", flush=True)
if not os.path.exists("/content/codebit/.git"):
    run_stream(["git", "clone", "--depth", "1", "--branch", cfg["branch"], cfg["repo"], "/content/codebit"], env=env)
else:
    run_stream(["git", "-C", "/content/codebit", "fetch", "--depth", "1", "origin", cfg["branch"]], env=env)
    run_stream(["git", "-C", "/content/codebit", "reset", "--hard", f"origin/{cfg['branch']}"], env=env)

print("[codebit-boot] Executando bootstrap.sh...", flush=True)
run_stream(["bash", "/content/codebit/cloud/colab/bootstrap.sh"], env=env)

ts_ip = subprocess.check_output(
    ["bash", "-lc", "tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1 || true"],
    text=True,
).strip()
token = ""
token_path = "/tmp/codebit-data/server.token"
if os.path.exists(token_path):
    with open(token_path, "r", encoding="utf-8") as f:
        token = f.read().strip()
gpu_name = subprocess.check_output(
    ["bash", "-lc", "nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1 || echo CPU"],
    text=True,
).strip()
port = env.get("CODEBIT_SERVER_PORT", "4789")
print(f"CODEBIT_READY_GPU={gpu_name}", flush=True)
if ts_ip:
    print(f"CODEBIT_READY_URL=http://{ts_ip}:{port}", flush=True)
print(f"CODEBIT_READY_DNS=http://{cfg['tsHostname']}:{port}", flush=True)
if token:
    print(f"CODEBIT_READY_TOKEN={token}", flush=True)
        """.trimIndent()
    }

    fun startVm(
        requestedGpu: String,
        fallbackByVram: Boolean,
        highMem: Boolean,
        onLog: (String) -> Unit
    ): MobileBootResult {
        val cfg = store.loadConfig()
        val queue = mutableListOf(requestedGpu)
        if (fallbackByVram) {
            when (requestedGpu) {
                "G4" -> queue.addAll(listOf("A100", "H100", "L4", "T4"))
                "A100" -> queue.addAll(listOf("H100", "G4", "L4", "T4"))
                "H100" -> queue.addAll(listOf("G4", "A100", "L4", "T4"))
                "L4" -> queue.add("T4")
            }
        }
        var assigned: ColabAssignment? = null
        var lastError = ""
        for (gpu in queue) {
            val useHm = highMem || (fallbackByVram && gpu == "A100")
            onLog("[codebit] Solicitando GPU $gpu${if (useHm) " (High-RAM)" else ""} no Google Colab…")
            try {
                assigned = assignSingle(gpu, useHm)
                onLog("[codebit] Runtime ${assigned.accelerator} alocado (${assigned.endpoint})!")
                break
            } catch (e: IOException) {
                // Network/DNS failure should not skip G4 and burn through fallback GPUs.
                val msg = "Falha de rede/DNS ao falar com o Google Colab: ${e.message}"
                onLog("[erro] $msg")
                throw IllegalStateException(msg, e)
            } catch (e: Exception) {
                lastError = e.message ?: "Indisponível"
                onLog("[codebit] $gpu indisponível: $lastError")
            }
        }
        val target = assigned
            ?: throw IllegalStateException(lastError.ifBlank { "Não foi possível alocar GPU no Colab." })
        return runBootstrap(target, cfg, onLog)
    }

    fun restartServiceOnAssignment(
        assignment: ColabAssignment,
        onLog: (String) -> Unit
    ): MobileBootResult {
        onLog("[codebit] Reiniciando serviço na VM ativa (${assignment.accelerator} · ${assignment.endpoint}) mantendo a GPU…")
        val fresh = refreshAssignment(assignment)
        return runBootstrap(fresh, store.loadConfig(), onLog)
    }

    private fun buildDetachedLaunchPython(bootScript: String): String {
        val wrapped = buildString {
            appendLine("import os, sys, traceback")
            appendLine("DONE_PATH = '/tmp/codebit-mobile-boot.done'")
            appendLine("PID_PATH = '/tmp/codebit-mobile-boot.pid'")
            appendLine("SCRIPT_PATH = '/tmp/codebit-mobile-boot.py'")
            appendLine("try:")
            for (line in bootScript.lines()) {
                append("    ")
                appendLine(line)
            }
            appendLine("    with open(DONE_PATH, 'w', encoding='utf-8') as _f:")
            appendLine("        _f.write('OK\\n')")
            appendLine("except Exception as _exc:")
            appendLine("    _msg = f'{type(_exc).__name__}: {_exc}'")
            appendLine("    print(f'[erro] {_msg}', flush=True)")
            appendLine("    with open(DONE_PATH, 'w', encoding='utf-8') as _f:")
            appendLine("        _f.write('ERR:' + _msg.replace('\\n', ' ') + '\\n')")
            appendLine("finally:")
            appendLine("    for _p in (SCRIPT_PATH, PID_PATH):")
            appendLine("        try:")
            appendLine("            os.remove(_p)")
            appendLine("        except OSError:")
            appendLine("            pass")
        }
        val scriptB64 = Base64.encodeToString(wrapped.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        return """
import base64, os, signal, subprocess, sys

LOG_PATH = "/tmp/codebit-mobile-boot.log"
DONE_PATH = "/tmp/codebit-mobile-boot.done"
PID_PATH = "/tmp/codebit-mobile-boot.pid"
SCRIPT_PATH = "/tmp/codebit-mobile-boot.py"

if os.path.exists(PID_PATH):
    try:
        old_pid = int(open(PID_PATH, "r", encoding="utf-8").read().strip())
        if old_pid > 1:
            os.killpg(old_pid, signal.SIGTERM)
    except Exception:
        pass

for p in (LOG_PATH, DONE_PATH, PID_PATH, SCRIPT_PATH):
    try:
        os.remove(p)
    except OSError:
        pass

with open(SCRIPT_PATH, "wb") as f:
    f.write(base64.b64decode("$scriptB64"))
os.chmod(SCRIPT_PATH, 0o600)

log_fd = os.open(LOG_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
try:
    proc = subprocess.Popen(
        [sys.executable, "-u", SCRIPT_PATH],
        stdout=log_fd,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
        close_fds=True,
    )
finally:
    os.close(log_fd)

with open(PID_PATH, "w", encoding="utf-8") as f:
    f.write(str(proc.pid))
os.chmod(PID_PATH, 0o600)
print("CODEBIT_BOOT_LAUNCHED=1", flush=True)
        """.trimIndent()
    }

    private fun buildTailBootstrapPython(startOffset: Long, maxSeconds: Long): String {
        return """
import os, time

LOG_PATH = "/tmp/codebit-mobile-boot.log"
DONE_PATH = "/tmp/codebit-mobile-boot.done"
PID_PATH = "/tmp/codebit-mobile-boot.pid"
pos = $startOffset
deadline = time.time() + $maxSeconds
last_emit = time.time()

def flush_chunk(final=False):
    global pos, last_emit
    if not os.path.exists(LOG_PATH):
        return
    with open(LOG_PATH, "rb") as f:
        f.seek(pos)
        data = f.read()
    if not data:
        return
    if final:
        to_emit = data
        pos += len(data)
    else:
        nl = data.rfind(b"\n")
        if nl < 0:
            return
        to_emit = data[:nl + 1]
        pos += nl + 1
    text = to_emit.decode("utf-8", "replace")
    if text:
        print(text, end="" if text.endswith("\n") else "\n", flush=True)
        print(f"CODEBIT_LOG_OFFSET={pos}", flush=True)
        last_emit = time.time()

while time.time() < deadline:
    flush_chunk(final=False)
    if os.path.exists(DONE_PATH):
        flush_chunk(final=True)
        status = open(DONE_PATH, "r", encoding="utf-8", errors="replace").read().strip() or "OK"
        print(f"CODEBIT_BOOT_DONE={status}", flush=True)
        break
    if os.path.exists(PID_PATH):
        try:
            pid = int(open(PID_PATH, "r", encoding="utf-8").read().strip())
            os.kill(pid, 0)
        except ProcessLookupError:
            time.sleep(0.3)
            if os.path.exists(DONE_PATH):
                flush_chunk(final=True)
                status = open(DONE_PATH, "r", encoding="utf-8", errors="replace").read().strip() or "OK"
                print(f"CODEBIT_BOOT_DONE={status}", flush=True)
            else:
                flush_chunk(final=True)
                print("CODEBIT_BOOT_DONE=ERR:Processo de bootstrap encerrou inesperadamente na VM.", flush=True)
            break
        except Exception:
            pass
    if time.time() - last_emit >= 15:
        print("CODEBIT_WS_KEEPALIVE", flush=True)
        last_emit = time.time()
    time.sleep(0.4)
else:
    flush_chunk(final=False)
    print("CODEBIT_TAIL_CONTINUE=1", flush=True)
        """.trimIndent()
    }

    private fun runBootstrap(
        assignment: ColabAssignment,
        cfg: ColabBootConfig,
        onLog: (String) -> Unit
    ): MobileBootResult {
        var liveAssignment = assignment
        var readyUrl = ""
        var readyDns = ""
        var readyToken = ""
        var readyGpu = assignment.accelerator
        var logOffset = 0L
        var bootDoneStatus: String? = null
        var activeKernelId = ""

        val bootScript = buildBootstrapPython(cfg, liveAssignment)
        val launchScript = buildDetachedLaunchPython(bootScript)

        // Phase 1: launch detached bootstrap runner so mid-boot WebSocket drops never kill bootstrap.sh.
        var launched = false
        var lastLaunchErr: Exception? = null
        for (attempt in 1..3) {
            try {
                executePython(
                    liveAssignment.proxyUrl,
                    liveAssignment.proxyToken,
                    launchScript,
                    timeoutMinutes = 2,
                    onKernelId = { activeKernelId = it }
                ) { line ->
                    if (line.trim() == "CODEBIT_BOOT_LAUNCHED=1") {
                        launched = true
                    } else if (line.isNotBlank()) {
                        onLog(line)
                    }
                }
                if (launched) break
            } catch (e: Exception) {
                lastLaunchErr = e
                if (attempt < 3) {
                    onLog("[codebit] WebSocket oscilou ao iniciar bootstrap (${e.message}); tentando novamente ($attempt/3)…")
                    Thread.sleep(attempt * 2000L)
                    liveAssignment = refreshAssignment(liveAssignment)
                }
            }
        }
        if (!launched) {
            throw lastLaunchErr ?: IllegalStateException("Não foi possível iniciar o bootstrap na VM Colab.")
        }

        // Phase 2: stream bootstrap log in short 45s WebSocket slices with automatic reconnect & resume.
        val deadlineMs = System.currentTimeMillis() + 12 * 60_000L
        var reconnectAttempt = 0
        val maxReconnects = 8
        while (bootDoneStatus == null && System.currentTimeMillis() < deadlineMs) {
            val remainingSec = ((deadlineMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(10L)
            val sliceSec = remainingSec.coerceAtMost(45L)
            val tailScript = buildTailBootstrapPython(logOffset, sliceSec)
            try {
                executePython(
                    liveAssignment.proxyUrl,
                    liveAssignment.proxyToken,
                    tailScript,
                    timeoutMinutes = 2,
                    onKernelId = { activeKernelId = it }
                ) { line ->
                    when {
                        line == "CODEBIT_WS_KEEPALIVE" || line == "CODEBIT_TAIL_CONTINUE=1" -> Unit
                        line.startsWith("CODEBIT_LOG_OFFSET=") -> {
                            line.removePrefix("CODEBIT_LOG_OFFSET=").trim().toLongOrNull()?.let {
                                if (it > logOffset) logOffset = it
                            }
                        }
                        line.startsWith("CODEBIT_BOOT_DONE=") -> {
                            bootDoneStatus = line.removePrefix("CODEBIT_BOOT_DONE=").trim()
                        }
                        line.startsWith("CODEBIT_READY_URL=") -> {
                            readyUrl = line.removePrefix("CODEBIT_READY_URL=").trim()
                            onLog("[codebit] Servidor pronto em $readyUrl")
                        }
                        line.startsWith("CODEBIT_READY_DNS=") -> {
                            readyDns = line.removePrefix("CODEBIT_READY_DNS=").trim()
                        }
                        line.startsWith("CODEBIT_READY_TOKEN=") -> {
                            readyToken = line.removePrefix("CODEBIT_READY_TOKEN=").trim()
                            onLog("[codebit] Token recebido com segurança.")
                        }
                        line.startsWith("CODEBIT_READY_GPU=") -> {
                            readyGpu = line.removePrefix("CODEBIT_READY_GPU=").trim().ifBlank { liveAssignment.accelerator }
                        }
                        line.contains("Token de acesso:", ignoreCase = true) -> Unit
                        else -> onLog(line)
                    }
                }
                reconnectAttempt = 0
            } catch (e: Exception) {
                reconnectAttempt += 1
                if (reconnectAttempt > maxReconnects || System.currentTimeMillis() >= deadlineMs) {
                    throw IllegalStateException(
                        e.message ?: "Conexão WebSocket com a VM Colab falhou durante o boot.",
                        e
                    )
                }
                onLog("[codebit] WebSocket oscilou (${e.message}); reconectando e retomando log ($reconnectAttempt/$maxReconnects)…")
                interruptKernel(liveAssignment.proxyUrl, liveAssignment.proxyToken, activeKernelId)
                Thread.sleep((reconnectAttempt * 2000L).coerceAtMost(8000L))
                liveAssignment = refreshAssignment(liveAssignment)
            }
        }

        val status = bootDoneStatus
            ?: throw IllegalStateException("Tempo esgotado executando bootstrap na VM Colab.")
        if (status.startsWith("ERR:")) {
            throw IllegalStateException(status.removePrefix("ERR:").trim().ifBlank { "Erro durante o bootstrap na VM Colab." })
        }

        val finalUrl = readyUrl.ifBlank { readyDns }
        if (finalUrl.isBlank() || readyToken.isBlank()) {
            throw IllegalStateException("Bootstrap concluiu, mas não retornou URL Tailscale ou token. Verifique TS_AUTHKEY.")
        }
        return MobileBootResult(
            url = finalUrl,
            dnsUrl = readyDns.ifBlank { null },
            token = readyToken,
            gpu = readyGpu,
            endpoint = liveAssignment.endpoint
        )
    }

    private fun buildAttachPython(tsHostname: String, assignment: ColabAssignment): String {
        val host = JSONObject.quote(tsHostname)
        // Um token novo permite ao keeper da VM rearmar o que tiver perdido.
        return proxyFilePython(assignment) + """
import json, os, subprocess, time, urllib.request

port = os.environ.get("CODEBIT_SERVER_PORT", "4789")
health = "down"
try:
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=6) as resp:
        if 200 <= resp.status < 300:
            health = "ok"
except Exception:
    pass
print(f"CODEBIT_ATTACH_HEALTH={health}", flush=True)

def sh(cmd):
    try:
        return subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception:
        return ""

ts_ip = sh("tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1")
gpu_name = sh("nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1") or "CPU"
token = ""
try:
    with open("/tmp/codebit-data/server.token", "r", encoding="utf-8") as f:
        token = f.read().strip()
except OSError:
    pass
print(f"CODEBIT_READY_GPU={gpu_name}", flush=True)
if ts_ip:
    print(f"CODEBIT_READY_URL=http://{ts_ip}:{port}", flush=True)
print("CODEBIT_READY_DNS=http://" + $host + f":{port}", flush=True)
if token:
    print(f"CODEBIT_READY_TOKEN={token}", flush=True)

protection = "desconhecida"
for _ in range(15):
    try:
        with open("/tmp/codebit-keeper.status", "r", encoding="utf-8") as f:
            st = json.load(f)
        fresh = time.time() - float(st.get("updatedAt") or 0) < 180
        protection = f"{st.get('state', 'desconhecida')}:{st.get('cells', 0)}/{st.get('cellsWanted', 0)}" if fresh else "keeper-parado"
        if st.get("state") != "desprotegida" or not fresh:
            break
    except Exception:
        protection = "sem-keeper"
        break
    time.sleep(2)
print(f"CODEBIT_VM_PROTECTION={protection}", flush=True)
        """.trimIndent()
    }

    // Entra numa VM que já está ligada (pelo PC, por este celular ou por outro aparelho)
    // lendo o endereço e o token direto dela, sem reiniciar nada: agentes em execução seguem.
    fun attachToAssignment(
        assignment: ColabAssignment,
        onLog: (String) -> Unit
    ): MobileBootResult {
        val fresh = refreshAssignment(assignment)
        val cfg = store.loadConfig()
        onLog("[codebit] Conectando à VM ativa (${fresh.accelerator} · ${fresh.endpoint}) sem reiniciar o serviço…")
        var readyUrl = ""
        var readyDns = ""
        var readyToken = ""
        var readyGpu = fresh.accelerator
        var health = ""
        var protection = ""
        executePython(
            fresh.proxyUrl,
            fresh.proxyToken,
            buildAttachPython(cfg.tsHostname, fresh),
            timeoutMinutes = 3
        ) { line ->
            when {
                line.startsWith("CODEBIT_VM_PROTECTION=") -> {
                    protection = line.removePrefix("CODEBIT_VM_PROTECTION=").trim()
                }
                line.startsWith("CODEBIT_ATTACH_HEALTH=") -> {
                    health = line.removePrefix("CODEBIT_ATTACH_HEALTH=").trim()
                }
                line.startsWith("CODEBIT_READY_URL=") -> {
                    readyUrl = line.removePrefix("CODEBIT_READY_URL=").trim()
                }
                line.startsWith("CODEBIT_READY_DNS=") -> {
                    readyDns = line.removePrefix("CODEBIT_READY_DNS=").trim()
                }
                line.startsWith("CODEBIT_READY_TOKEN=") -> {
                    readyToken = line.removePrefix("CODEBIT_READY_TOKEN=").trim()
                }
                line.startsWith("CODEBIT_READY_GPU=") -> {
                    readyGpu = line.removePrefix("CODEBIT_READY_GPU=").trim().ifBlank { fresh.accelerator }
                }
                else -> onLog(line)
            }
        }
        val finalUrl = readyUrl.ifBlank { readyDns }
        if (health != "ok" || finalUrl.isBlank() || readyToken.isBlank()) {
            throw IllegalStateException(
                "A VM está ligada, mas o Codebit não está respondendo nela. Toque em Reiniciar serviço."
            )
        }
        val vmProtected = protection.startsWith("protegida")
        onLog(
            if (vmProtected) {
                "[codebit] Proteção contra a ociosidade do Colab ativa (${protection.substringAfter(':', "ok")} vigílias conectadas)."
            } else {
                "[aviso] VM sem proteção contra a ociosidade do Colab (${protection.ifBlank { "sem resposta" }}): ela pode ser recolhida em ~20 min. Use Reiniciar serviço."
            }
        )
        return MobileBootResult(
            url = finalUrl,
            dnsUrl = readyDns.ifBlank { null },
            token = readyToken,
            gpu = readyGpu,
            endpoint = fresh.endpoint,
            vmProtected = vmProtected
        )
    }

    fun stopAssignmentGracefully(assignment: ColabAssignment, onLog: (String) -> Unit) {
        val fresh = refreshAssignment(assignment)
        onLog("[codebit] Salvando backup no Google Drive (stop.sh)…")
        try {
            // A saída é transmitida linha a linha: o salvamento do trabalho em Git, o backup e
            // a espera dos envios ao Drive podem levar vários minutos, e o runtime só é
            // liberado depois.
            val stopCode = """
import os, subprocess
script = '/content/codebit/cloud/colab/stop.sh'
if os.path.exists(script):
    env = os.environ.copy()
    env['CODEBIT_SKIP_UNASSIGN'] = '1'
    p = subprocess.Popen(['bash', script, 'cliente'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    for line in p.stdout:
        print(line, end='', flush=True)
    p.wait()
""".trimIndent()
            executePython(fresh.proxyUrl, fresh.proxyToken, stopCode, timeoutMinutes = 35) {
                onLog(it)
            }
        } catch (_: Exception) {
            onLog("[codebit] Aviso: não foi possível rodar stop.sh; encerrando runtime diretamente.")
        }
        onLog("[codebit] Encerrando runtime ${fresh.endpoint} no Google Colab…")
        unassign(fresh.endpoint)
        onLog("[codebit] VM encerrada e cobrança de Compute Units parada!")
    }
}
