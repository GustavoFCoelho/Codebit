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
    val proxyToken: String
)

data class MobileBootResult(
    val url: String,
    val dnsUrl: String?,
    val token: String,
    val gpu: String,
    val endpoint: String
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
        .pingInterval(20, TimeUnit.SECONDS)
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
                    proxyToken = proxy.optString("token")
                )
            )
        }
        return out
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
                proxyToken = proxy.getString("token")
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
            proxyToken = proxy.getString("token")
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
        if (getCode !in 200..299) {
            throw IllegalStateException("Falha ao solicitar unassign (HTTP $getCode).")
        }
        val xsrf = JSONObject(getBody).getString("token")
        val (postCode, _) = colabRequest(url, "POST", mapOf("X-Goog-Colab-Token" to xsrf))
        if (postCode !in 200..299) {
            throw IllegalStateException("Falha ao encerrar runtime (HTTP $postCode).")
        }
    }

    private fun ensureKernelId(proxyUrl: String, proxyToken: String): String {
        val base = proxyUrl.trimEnd('/')
        var lastErr: Exception? = null
        for (attempt in 1..4) {
            try {
                val getReq = Request.Builder()
                    .url("$base/api/kernels")
                    .header("Accept", "application/json")
                    .header("X-Colab-Client-Agent", "colab-cli")
                    .header("X-Colab-Runtime-Proxy-Token", proxyToken)
                    .header("Authorization", "Bearer $proxyToken")
                    .get()
                    .build()
                http.newCall(getReq).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val arr = JSONArray(resp.body?.string() ?: "[]")
                        if (arr.length() > 0) {
                            val id = arr.getJSONObject(0).optString("id")
                            if (id.isNotBlank()) return id
                        }
                    }
                }
                val postReq = Request.Builder()
                    .url("$base/api/kernels")
                    .header("Accept", "application/json")
                    .header("X-Colab-Client-Agent", "colab-cli")
                    .header("X-Colab-Runtime-Proxy-Token", proxyToken)
                    .header("Authorization", "Bearer $proxyToken")
                    .post("{}".toRequestBody("application/json; charset=utf-8".toMediaType()))
                    .build()
                http.newCall(postReq).execute().use { resp ->
                    val raw = resp.body?.string() ?: ""
                    if (resp.isSuccessful) {
                        val id = JSONObject(raw).getString("id")
                        if (id.isNotBlank()) return id
                    }
                    throw IllegalStateException("Falha ao iniciar kernel (HTTP ${resp.code}): $raw")
                }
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

    fun executePython(
        proxyUrl: String,
        proxyToken: String,
        code: String,
        timeoutMinutes: Long = 12,
        onLine: (String) -> Unit
    ) {
        val kernelId = ensureKernelId(proxyUrl, proxyToken)
        val sessionId = UUID.randomUUID().toString()
        val msgId = UUID.randomUUID().toString()
        val wsBase = proxyUrl.trimEnd('/')
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val wsUrl = "$wsBase/api/kernels/$kernelId/channels?session_id=$sessionId&colab-runtime-proxy-token=${Uri.encode(proxyToken)}"

        val latch = CountDownLatch(1)
        val gotIdle = AtomicBoolean(false)
        val gotReply = AtomicBoolean(false)
        val errorRef = AtomicReference<String?>(null)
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
            .build()

        val ws = wsHttp.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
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
                errorRef.compareAndSet(null, "Conexão WebSocket falhou: ${t.message}")
                latch.countDown()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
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
            throw IllegalStateException("Tempo esgotado executando bootstrap na VM Colab.")
        }
        errorRef.get()?.let { throw IllegalStateException(it) }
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

    private fun buildBootstrapPython(cfg: ColabBootConfig): String {
        val json = JSONObject()
            .put("repo", cfg.repo)
            .put("branch", cfg.branch)
            .put("tsHostname", cfg.tsHostname)
            .put("idleMinutes", cfg.idleMinutes.toString())
            .put("vaultPassphrase", cfg.vaultPassphrase)
            .put("tsAuthKey", cfg.tsAuthKey)
            .put("githubToken", cfg.githubToken)
            .put("rcloneConf", normalizeRcloneConf(cfg.rcloneConf))
            .toString()
        val payload = Base64.encodeToString(json.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

        return """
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
        return runBootstrap(assignment, store.loadConfig(), onLog)
    }

    private fun runBootstrap(
        assignment: ColabAssignment,
        cfg: ColabBootConfig,
        onLog: (String) -> Unit
    ): MobileBootResult {
        var readyUrl = ""
        var readyDns = ""
        var readyToken = ""
        var readyGpu = assignment.accelerator

        val script = buildBootstrapPython(cfg)
        executePython(assignment.proxyUrl, assignment.proxyToken, script, timeoutMinutes = 12) { line ->
            when {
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
                    readyGpu = line.removePrefix("CODEBIT_READY_GPU=").trim().ifBlank { assignment.accelerator }
                }
                line.contains("Token de acesso:", ignoreCase = true) -> Unit
                else -> onLog(line)
            }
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
            endpoint = assignment.endpoint
        )
    }

    fun stopAssignmentGracefully(assignment: ColabAssignment, onLog: (String) -> Unit) {
        onLog("[codebit] Salvando backup no Google Drive (stop.sh)…")
        try {
            val stopCode = """
import os, subprocess
if os.path.exists('/content/codebit/cloud/colab/stop.sh'):
    subprocess.run(['bash', '/content/codebit/cloud/colab/stop.sh'], check=False)
""".trimIndent()
            executePython(assignment.proxyUrl, assignment.proxyToken, stopCode, timeoutMinutes = 2) {
                onLog(it)
            }
        } catch (_: Exception) {
            onLog("[codebit] Aviso: não foi possível rodar stop.sh; encerrando runtime diretamente.")
        }
        onLog("[codebit] Encerrando runtime ${assignment.endpoint} no Google Colab…")
        unassign(assignment.endpoint)
        onLog("[codebit] VM encerrada e cobrança de Compute Units parada!")
    }
}
