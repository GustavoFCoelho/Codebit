package br.dev.codebit.mobile

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import java.io.File
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var store: ServerStore
    private lateinit var webView: WebView
    private lateinit var topBar: LinearLayout
    private lateinit var serverChip: TextView
    private lateinit var btnShowBar: TextView
    private lateinit var loadingBar: ProgressBar
    private lateinit var offlineOverlay: LinearLayout
    private lateinit var offlineReason: TextView
    private lateinit var btnSwitchOther: TextView
    private lateinit var serverManagerOverlay: ScrollView
    private lateinit var btnCloseManager: TextView
    private lateinit var savedServersLabel: TextView
    private lateinit var savedServersContainer: LinearLayout
    private lateinit var inputName: EditText
    private lateinit var inputUrl: EditText
    private lateinit var inputToken: EditText
    private lateinit var versionLabel: TextView
    private lateinit var updateStatusLabel: TextView
    private lateinit var updateBanner: LinearLayout
    private lateinit var updateText: TextView
    private lateinit var btnInstallUpdate: TextView

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var pendingUpdate: ApkReleaseInfo? = null
    private var pendingInstallFile: File? = null
    private var downloadingUpdate = false
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents?.trim()
        if (raw.isNullOrBlank()) return@registerForActivityResult
        handleIncomingPairingText(raw)
    }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileChooserCallback
        fileChooserCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode != RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val clip = data.clipData
        val uris = if (clip != null) {
            Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
        } else {
            data.data?.let { arrayOf(it) }
        }
        cb.onReceiveValue(uris)
    }

    private val installPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        val file = pendingInstallFile ?: return@registerForActivityResult
        if (packageManager.canRequestPackageInstalls()) {
            pendingInstallFile = null
            ApkUpdater.installApk(this, file)
        } else {
            Toast.makeText(
                this,
                "Permita 'Instalar apps desconhecidos' para atualizar o Codebit.",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        store = ServerStore(this)
        bindViews()
        setupWebView()
        setupListeners()
        setupBackHandler()

        versionLabel.text = "Codebit APK v${BuildConfig.VERSION_NAME} (build #${BuildConfig.VERSION_CODE} · ${BuildConfig.GIT_SHA})"

        val shared = intent?.getStringExtra(Intent.EXTRA_TEXT)
        if (!shared.isNullOrBlank() && ServerStore.parsePairingText(shared) != null) {
            handleIncomingPairingText(shared)
        } else {
            val active = store.active()
            if (active != null) {
                loadServer(active)
            } else {
                openServerManager(allowClose = false)
            }
        }

        checkUpdates(silent = true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val shared = intent.getStringExtra(Intent.EXTRA_TEXT)
        if (!shared.isNullOrBlank() && ServerStore.parsePairingText(shared) != null) {
            handleIncomingPairingText(shared)
        }
    }

    private fun bindViews() {
        webView = findViewById(R.id.webView)
        topBar = findViewById(R.id.topBar)
        serverChip = findViewById(R.id.serverChip)
        btnShowBar = findViewById(R.id.btnShowBar)
        loadingBar = findViewById(R.id.loadingBar)
        offlineOverlay = findViewById(R.id.offlineOverlay)
        offlineReason = findViewById(R.id.offlineReason)
        btnSwitchOther = findViewById(R.id.btnSwitchOther)
        serverManagerOverlay = findViewById(R.id.serverManagerOverlay)
        btnCloseManager = findViewById(R.id.btnCloseManager)
        savedServersLabel = findViewById(R.id.savedServersLabel)
        savedServersContainer = findViewById(R.id.savedServersContainer)
        inputName = findViewById(R.id.inputName)
        inputUrl = findViewById(R.id.inputUrl)
        inputToken = findViewById(R.id.inputToken)
        versionLabel = findViewById(R.id.versionLabel)
        updateStatusLabel = findViewById(R.id.updateStatusLabel)
        updateBanner = findViewById(R.id.updateBanner)
        updateText = findViewById(R.id.updateText)
        btnInstallUpdate = findViewById(R.id.btnInstallUpdate)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.cb_bg))
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = true
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_NO_CACHE
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "$userAgentString CodebitAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val target = request?.url ?: return false
                val active = store.active()
                val activeHost = active?.let { Uri.parse(it.baseUrl).host }
                if (activeHost != null && target.host == activeHost) {
                    return false
                }
                if (target.scheme == "http" || target.scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, target))
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                loadingBar.visibility = View.GONE
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    showOffline(error?.description?.toString() ?: "Não foi possível conectar ao servidor.")
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    loadingBar.visibility = View.VISIBLE
                    loadingBar.progress = newProgress
                } else {
                    loadingBar.visibility = View.GONE
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    filePickerLauncher.launch(Intent.createChooser(intent, "Selecionar arquivo"))
                    true
                } catch (_: Exception) {
                    fileChooserCallback = null
                    false
                }
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            try {
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
                    val req = DownloadManager.Request(Uri.parse(url)).apply {
                        setMimeType(mimeType)
                        addRequestHeader("User-Agent", userAgent)
                        setTitle(fileName)
                        setDescription("Download do Codebit")
                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                    }
                    val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(req)
                    Toast.makeText(this, "Baixando $fileName…", Toast.LENGTH_SHORT).show()
                } else {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
            } catch (e: Exception) {
                Toast.makeText(this, "Erro no download: ${e.message}", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun setupListeners() {
        serverChip.setOnClickListener { openServerManager(allowClose = store.active() != null) }
        findViewById<View>(R.id.btnReload).setOnClickListener {
            val active = store.active()
            if (active != null) {
                webView.clearCache(true)
                loadServer(active)
            } else {
                openServerManager(allowClose = false)
            }
        }
        findViewById<View>(R.id.btnScanQuick).setOnClickListener { launchQrScanner() }
        findViewById<View>(R.id.btnHideBar).setOnClickListener {
            topBar.visibility = View.GONE
            btnShowBar.visibility = View.VISIBLE
        }
        btnShowBar.setOnClickListener {
            topBar.visibility = View.VISIBLE
            btnShowBar.visibility = View.GONE
        }

        findViewById<View>(R.id.btnRetry).setOnClickListener {
            store.active()?.let { loadServer(it) } ?: openServerManager(allowClose = false)
        }
        findViewById<View>(R.id.btnOpenServersFromOffline).setOnClickListener {
            openServerManager(allowClose = true)
        }
        btnCloseManager.setOnClickListener {
            serverManagerOverlay.visibility = View.GONE
        }
        findViewById<View>(R.id.btnScanQr).setOnClickListener { launchQrScanner() }
        findViewById<View>(R.id.btnSaveServer).setOnClickListener { saveManualServer() }
        findViewById<View>(R.id.btnCheckUpdate).setOnClickListener { checkUpdates(silent = false) }
        btnInstallUpdate.setOnClickListener { startDownloadAndInstall() }
    }

    private fun setupBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (serverManagerOverlay.visibility == View.VISIBLE && store.active() != null) {
                    serverManagerOverlay.visibility = View.GONE
                } else if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun launchQrScanner() {
        val opts = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("Aponte para o QR Code na aba Nuvem & VM do Codebit")
            setBeepEnabled(false)
            setOrientationLocked(false)
        }
        qrLauncher.launch(opts)
    }

    private fun handleIncomingPairingText(raw: String) {
        val parsed = ServerStore.parsePairingText(raw)
        if (parsed == null) {
            Toast.makeText(this, "QR Code não contém um link válido do Codebit.", Toast.LENGTH_LONG).show()
            return
        }
        val (baseUrl, token) = parsed
        val profile = store.upsert(ServerStore.guessName(baseUrl), baseUrl, token)
        Toast.makeText(this, "Conectado a ${profile.name}", Toast.LENGTH_SHORT).show()
        serverManagerOverlay.visibility = View.GONE
        loadServer(profile)
    }

    private fun saveManualServer() {
        val rawUrl = inputUrl.text.toString().trim()
        val parsed = ServerStore.parsePairingText(rawUrl)
        if (parsed == null) {
            Toast.makeText(this, "Informe uma URL válida (ex.: http://100.x.y.z:4789).", Toast.LENGTH_SHORT).show()
            return
        }
        val (baseUrl, urlToken) = parsed
        val token = inputToken.text.toString().trim().ifBlank { urlToken }
        val name = inputName.text.toString().trim().ifBlank { ServerStore.guessName(baseUrl) }
        val profile = store.upsert(name, baseUrl, token)
        inputName.setText("")
        inputUrl.setText("")
        inputToken.setText("")
        serverManagerOverlay.visibility = View.GONE
        loadServer(profile)
    }

    private fun loadServer(profile: ServerProfile) {
        store.setActive(profile.id)
        serverChip.text = "● ${profile.name} (${Uri.parse(profile.baseUrl).host ?: ""})"
        offlineOverlay.visibility = View.GONE
        serverManagerOverlay.visibility = View.GONE
        loadingBar.visibility = View.VISIBLE
        loadingBar.progress = 15
        webView.loadUrl(profile.launchUrl())
    }

    private fun showOffline(detail: String) {
        val active = store.active()
        val others = store.list().filterNot { it.id == active?.id }
        offlineReason.text = buildString {
            append("Não foi possível alcançar ")
            append(active?.name ?: "o servidor")
            append(" (")
            append(active?.baseUrl ?: "")
            append(").\n\n")
            append("Verifique se o Tailscale está ativo no celular e se a máquina está ligada.\n")
            append("Detalhe: $detail")
        }
        val fallback = others.firstOrNull()
        if (fallback != null) {
            btnSwitchOther.visibility = View.VISIBLE
            btnSwitchOther.text = "Trocar para ${fallback.name}"
            btnSwitchOther.setOnClickListener { loadServer(fallback) }
        } else {
            btnSwitchOther.visibility = View.GONE
        }
        offlineOverlay.visibility = View.VISIBLE
    }

    private fun openServerManager(allowClose: Boolean) {
        btnCloseManager.visibility = if (allowClose) View.VISIBLE else View.GONE
        renderSavedServers()
        serverManagerOverlay.visibility = View.VISIBLE
    }

    private fun renderSavedServers() {
        savedServersContainer.removeAllViews()
        val all = store.list()
        val activeId = store.activeId()
        savedServersLabel.visibility = if (all.isNotEmpty()) View.VISIBLE else View.GONE

        val dp = resources.displayMetrics.density
        for (p in all) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
                setPadding((12 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt())
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
                lp.bottomMargin = (8 * dp).toInt()
                layoutParams = lp
            }

            val infoCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                setOnClickListener { loadServer(p) }
            }
            val title = TextView(this).apply {
                text = if (p.id == activeId) "● ${p.name}" else p.name
                textSize = 14f
                setTextColor(
                    ContextCompat.getColor(
                        this@MainActivity,
                        if (p.id == activeId) R.color.cb_green else R.color.cb_text
                    )
                )
            }
            val sub = TextView(this).apply {
                text = p.baseUrl
                textSize = 11.5f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.cb_muted))
            }
            infoCol.addView(title)
            infoCol.addView(sub)

            val delBtn = TextView(this).apply {
                text = "✕"
                textSize = 14f
                gravity = Gravity.CENTER
                setTextColor(Color.parseColor("#E55353"))
                setPadding((10 * dp).toInt(), (6 * dp).toInt(), (10 * dp).toInt(), (6 * dp).toInt())
                setOnClickListener {
                    store.delete(p.id)
                    renderSavedServers()
                }
            }

            row.addView(infoCol)
            row.addView(delBtn)
            savedServersContainer.addView(row)
        }
    }

    private fun checkUpdates(silent: Boolean) {
        if (!silent) {
            updateStatusLabel.text = "Consultando GitHub Releases…"
        }
        ioExecutor.execute {
            try {
                val info = ApkUpdater.checkForUpdate(
                    BuildConfig.UPDATE_JSON_URL,
                    BuildConfig.VERSION_CODE
                )
                runOnUiThread {
                    pendingUpdate = info
                    if (info != null) {
                        val label = "Nova versão v${info.versionName} (#${info.versionCode}) disponível!"
                        updateText.text = label
                        updateStatusLabel.text = "$label · Commit ${info.commit}"
                        updateBanner.visibility = View.VISIBLE
                    } else if (!silent) {
                        updateStatusLabel.text = "Você já está na versão mais recente (build #${BuildConfig.VERSION_CODE})."
                    }
                }
            } catch (e: Exception) {
                if (!silent) {
                    runOnUiThread {
                        updateStatusLabel.text = "Não foi possível checar agora: ${e.message}"
                    }
                }
            }
        }
    }

    private fun startDownloadAndInstall() {
        val info = pendingUpdate ?: return
        if (downloadingUpdate) return
        downloadingUpdate = true
        btnInstallUpdate.text = "0%"
        ioExecutor.execute {
            try {
                val file = ApkUpdater.downloadApk(this, info.apkUrl) { pct ->
                    runOnUiThread { btnInstallUpdate.text = "$pct%" }
                }
                runOnUiThread {
                    downloadingUpdate = false
                    btnInstallUpdate.text = "Instalar"
                    triggerInstall(file)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    downloadingUpdate = false
                    btnInstallUpdate.text = "Tentar de novo"
                    Toast.makeText(this, "Falha ao baixar APK: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun triggerInstall(apkFile: File) {
        if (!packageManager.canRequestPackageInstalls()) {
            pendingInstallFile = apkFile
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:$packageName")
            )
            installPermissionLauncher.launch(intent)
            return
        }
        ApkUpdater.installApk(this, apkFile)
    }

    override fun onDestroy() {
        ioExecutor.shutdownNow()
        super.onDestroy()
    }
}
