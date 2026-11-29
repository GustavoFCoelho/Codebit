package br.dev.codebit.mobile

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var store: ServerStore
    private lateinit var colabStore: ColabStore
    private lateinit var colabClient: ColabClient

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

    // Autonomous Colab VM controls
    private lateinit var colabOverlay: ScrollView
    private lateinit var colabCuCard: LinearLayout
    private lateinit var colabCuTitle: TextView
    private lateinit var colabCuSub: TextView
    private lateinit var colabFeedback: TextView
    private lateinit var colabAuthCard: LinearLayout
    private lateinit var inputColabAuthCode: EditText
    private lateinit var colabSecretsStatus: TextView
    private lateinit var colabManualSecretsForm: LinearLayout
    private lateinit var inputMobileBundle: EditText
    private lateinit var inputMobileTsKey: EditText
    private lateinit var inputMobileVaultPass: EditText
    private lateinit var inputMobileRclone: EditText
    private lateinit var colabControlsCard: LinearLayout
    private lateinit var gpuRow1: LinearLayout
    private lateinit var gpuRow2: LinearLayout
    private lateinit var checkFallbackVram: CheckBox
    private lateinit var btnMobileStartVm: TextView
    private lateinit var colabActiveSessionsLabel: TextView
    private lateinit var colabActiveSessionsList: LinearLayout
    private lateinit var colabLogCard: LinearLayout
    private lateinit var colabLogText: TextView

    private val ioExecutor = Executors.newCachedThreadPool()
    private var pendingUpdate: ApkReleaseInfo? = null
    private var pendingInstallFile: File? = null
    private var downloadingUpdate = false
    private var colabBusy = false
    private var pausedAtMs = 0L
    private var selectedGpu = "G4"
    private val logLines = ArrayDeque<String>()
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
        colabStore = ColabStore(this)
        colabClient = ColabClient(colabStore)
        selectedGpu = colabStore.loadConfig().gpu

        bindViews()
        setupWebView()
        setupListeners()
        setupBackHandler()
        renderGpuChips()

        versionLabel.text = "Codebit APK v${BuildConfig.VERSION_NAME} (build #${BuildConfig.VERSION_CODE} · ${BuildConfig.GIT_SHA})"

        val incoming = intent?.dataString ?: intent?.getStringExtra(Intent.EXTRA_TEXT)
        if (!incoming.isNullOrBlank() && (ColabStore.isAutonomousBundle(incoming) || ServerStore.parsePairingText(incoming) != null)) {
            handleIncomingPairingText(incoming)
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
        val incoming = intent.dataString ?: intent.getStringExtra(Intent.EXTRA_TEXT)
        if (!incoming.isNullOrBlank() && (ColabStore.isAutonomousBundle(incoming) || ServerStore.parsePairingText(incoming) != null)) {
            handleIncomingPairingText(incoming)
        }
    }

    override fun onPause() {
        super.onPause()
        pausedAtMs = System.currentTimeMillis()
    }

    override fun onResume() {
        super.onResume()
        val sleptMs = if (pausedAtMs > 0L) System.currentTimeMillis() - pausedAtMs else 0L
        pausedAtMs = 0L
        if (sleptMs < 15_000L || colabBusy) return
        if (colabOverlay.visibility == View.VISIBLE || serverManagerOverlay.visibility == View.VISIBLE) return
        val active = store.active() ?: return
        ioExecutor.execute {
            val healthUrl = "${active.baseUrl.trimEnd('/')}/api/health"
            var reachable = false
            for (attempt in 1..2) {
                try {
                    val conn = (URL(healthUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 4000
                        readTimeout = 4000
                        requestMethod = "GET"
                    }
                    try {
                        if (conn.responseCode in 200..299) {
                            reachable = true
                            break
                        }
                    } finally {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                }
                if (attempt == 1) {
                    try {
                        Thread.sleep(1500L)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
            runOnUiThread {
                if (isFinishing || isDestroyed || colabBusy) return@runOnUiThread
                if (store.active()?.id != active.id) return@runOnUiThread
                if (reachable && offlineOverlay.visibility == View.VISIBLE) {
                    loadServer(active)
                } else if (reachable) {
                    // Voltou do bloqueio com a página ainda carregada: confere a proteção da VM.
                    protectVmIfNeeded(active)
                }
            }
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

        colabOverlay = findViewById(R.id.colabOverlay)
        colabCuCard = findViewById(R.id.colabCuCard)
        colabCuTitle = findViewById(R.id.colabCuTitle)
        colabCuSub = findViewById(R.id.colabCuSub)
        colabFeedback = findViewById(R.id.colabFeedback)
        colabAuthCard = findViewById(R.id.colabAuthCard)
        inputColabAuthCode = findViewById(R.id.inputColabAuthCode)
        colabSecretsStatus = findViewById(R.id.colabSecretsStatus)
        colabManualSecretsForm = findViewById(R.id.colabManualSecretsForm)
        inputMobileBundle = findViewById(R.id.inputMobileBundle)
        inputMobileTsKey = findViewById(R.id.inputMobileTsKey)
        inputMobileVaultPass = findViewById(R.id.inputMobileVaultPass)
        inputMobileRclone = findViewById(R.id.inputMobileRclone)
        colabControlsCard = findViewById(R.id.colabControlsCard)
        gpuRow1 = findViewById(R.id.gpuRow1)
        gpuRow2 = findViewById(R.id.gpuRow2)
        checkFallbackVram = findViewById(R.id.checkFallbackVram)
        btnMobileStartVm = findViewById(R.id.btnMobileStartVm)
        colabActiveSessionsLabel = findViewById(R.id.colabActiveSessionsLabel)
        colabActiveSessionsList = findViewById(R.id.colabActiveSessionsList)
        colabLogCard = findViewById(R.id.colabLogCard)
        colabLogText = findViewById(R.id.colabLogText)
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
            // O servidor já marca os arquivos versionados como imutáveis e o index.html como
            // no-cache: com o cache padrão, reabrir o app não baixa a interface inteira de novo.
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "$userAgentString CodebitAndroid/${BuildConfig.VERSION_NAME}"
        }

        // Mantém o processo de renderização prioritário mesmo com a tela bloqueada, para o
        // Android não descartar a página carregada na primeira falta de memória.
        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        webView.webViewClient = object : WebViewClient() {
            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                // Se ainda assim o Android encerrar o processo de renderização, o app inteiro
                // fecharia. Recriar a tela devolve a mesma VM em poucos segundos.
                if (view != null) {
                    (view.parent as? ViewGroup)?.removeView(view)
                    view.destroy()
                }
                // Duas mortes seguidas indicam uma página que não cabe na memória: fecha a tela
                // em vez de recriá-la em laço.
                val now = SystemClock.elapsedRealtime()
                val looping = lastRendererRecoveryMs > 0L && now - lastRendererRecoveryMs < 15_000L
                lastRendererRecoveryMs = now
                if (!isFinishing && !isDestroyed) {
                    if (looping) finish() else recreate()
                }
                return true
            }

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
        findViewById<View>(R.id.btnColabVm).setOnClickListener { openColabPanel() }
        findViewById<View>(R.id.btnOpenColabFromOffline).setOnClickListener { openColabPanel() }
        findViewById<View>(R.id.btnOpenColabFromManager).setOnClickListener { openColabPanel() }
        findViewById<View>(R.id.btnCloseColab).setOnClickListener {
            colabOverlay.visibility = View.GONE
            if (store.active() == null) openServerManager(allowClose = false)
        }
        findViewById<View>(R.id.btnColabRefresh).setOnClickListener { refreshColabStatus() }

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

        // Autonomous Colab actions
        findViewById<View>(R.id.btnColabOpenOAuth).setOnClickListener {
            try {
                val url = colabClient.buildAuthorizeUrl()
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                showColabFeedback("Faça login no navegador, copie o código exibido pelo Google e cole abaixo.", isError = false)
            } catch (e: Exception) {
                showColabFeedback(e.message ?: "Erro ao abrir OAuth.", isError = true)
            }
        }
        findViewById<View>(R.id.btnColabConfirmCode).setOnClickListener {
            val code = inputColabAuthCode.text.toString().trim()
            if (code.isBlank()) {
                showColabFeedback("Cole o código de autorização exibido pelo Google.", isError = true)
                return@setOnClickListener
            }
            if (colabBusy) return@setOnClickListener
            colabBusy = true
            showColabFeedback("Validando código no Google Colab…", isError = false)
            ioExecutor.execute {
                try {
                    colabClient.exchangeAuthCode(code)
                    runOnUiThread {
                        colabBusy = false
                        inputColabAuthCode.setText("")
                        showColabFeedback("Conta Google Colab conectada no celular!", isError = false)
                        syncColabUi()
                        refreshColabStatus()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        colabBusy = false
                        showColabFeedback(e.message ?: "Falha ao autenticar.", isError = true)
                    }
                }
            }
        }
        findViewById<View>(R.id.btnScanAutonomousQr).setOnClickListener { launchQrScanner() }
        findViewById<View>(R.id.btnToggleManualSecrets).setOnClickListener {
            colabManualSecretsForm.visibility =
                if (colabManualSecretsForm.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        }
        findViewById<View>(R.id.btnImportMobileBundle).setOnClickListener {
            val raw = inputMobileBundle.text.toString().trim()
            if (raw.isBlank()) {
                showColabFeedback("Cole o código copiado da aba Autônomo no APK do PC.", isError = true)
                return@setOnClickListener
            }
            inputMobileBundle.setText("")
            colabManualSecretsForm.visibility = View.GONE
            handleIncomingPairingText(raw)
        }
        findViewById<View>(R.id.btnSaveMobileSecrets).setOnClickListener {
            val cur = colabStore.loadConfig()
            val next = cur.copy(
                tsAuthKey = inputMobileTsKey.text.toString().trim().ifBlank { cur.tsAuthKey },
                vaultPassphrase = inputMobileVaultPass.text.toString().trim().ifBlank { cur.vaultPassphrase },
                rcloneConf = inputMobileRclone.text.toString().trim().ifBlank { cur.rcloneConf }
            )
            colabStore.saveConfig(next)
            inputMobileTsKey.setText("")
            inputMobileVaultPass.setText("")
            inputMobileRclone.setText("")
            colabManualSecretsForm.visibility = View.GONE
            syncColabUi()
            showColabFeedback("Segredos de boot salvos no celular!", isError = false)
        }
        btnMobileStartVm.setOnClickListener { startColabVmFromPhone() }
        findViewById<View>(R.id.btnColabSignOut).setOnClickListener {
            colabStore.clearTokens()
            colabCuCard.visibility = View.GONE
            syncColabUi()
            showColabFeedback("Conta desconectada. Faça login novamente quando quiser.", isError = false)
        }
    }

    private fun setupBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (colabOverlay.visibility == View.VISIBLE && !colabBusy) {
                    colabOverlay.visibility = View.GONE
                } else if (serverManagerOverlay.visibility == View.VISIBLE && store.active() != null) {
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

    private fun openColabPanel() {
        serverManagerOverlay.visibility = View.GONE
        colabOverlay.visibility = View.VISIBLE
        syncColabUi()
        if (colabClient.isAuthenticated()) {
            refreshColabStatus()
        }
    }

    private fun syncColabUi() {
        val authed = colabClient.isAuthenticated()
        val cfg = colabStore.loadConfig()
        selectedGpu = cfg.gpu
        checkFallbackVram.isChecked = cfg.fallbackGpu

        colabAuthCard.visibility = if (authed) View.GONE else View.VISIBLE
        colabControlsCard.visibility = if (authed) View.VISIBLE else View.GONE

        val rcloneOk = if (cfg.rcloneConf.isNotBlank()) "OK ✓" else "pendente"
        val tsOk = if (cfg.tsAuthKey.isNotBlank()) "OK ✓" else "pendente"
        val vaultOk = if (cfg.vaultPassphrase.isNotBlank()) "OK ✓" else "pendente"
        colabSecretsStatus.text = "Drive rclone: $rcloneOk · Tailscale: $tsOk · Vault CLIs: $vaultOk"

        renderGpuChips()
        btnMobileStartVm.text = if (colabBusy) "Ligando VM…" else "▶ Ligar VM ($selectedGpu)"
        btnMobileStartVm.isEnabled = !colabBusy
        btnMobileStartVm.alpha = if (colabBusy) 0.6f else 1f
        if (colabBusy) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun renderGpuChips() {
        gpuRow1.removeAllViews()
        gpuRow2.removeAllViews()
        val dp = resources.displayMetrics.density
        val row1 = listOf("G4" to "G4 96GB", "A100" to "A100 80GB", "H100" to "H100 80GB")
        val row2 = listOf("L4" to "L4 24GB", "T4" to "T4 16GB", "CPU" to "CPU")

        fun populate(container: LinearLayout, items: List<Pair<String, String>>) {
            items.forEachIndexed { idx, (id, label) ->
                val active = selectedGpu == id
                val chip = TextView(this).apply {
                    text = label
                    gravity = Gravity.CENTER
                    textSize = 12f
                    background = ContextCompat.getDrawable(
                        this@MainActivity,
                        if (active) R.drawable.bg_btn_primary else R.drawable.bg_btn_quiet
                    )
                    setTextColor(
                        ContextCompat.getColor(
                            this@MainActivity,
                            if (active) R.color.cb_bg else R.color.cb_text
                        )
                    )
                    val lp = LinearLayout.LayoutParams(0, (36 * dp).toInt(), 1f)
                    if (idx > 0) lp.marginStart = (6 * dp).toInt()
                    layoutParams = lp
                    setOnClickListener {
                        if (colabBusy) return@setOnClickListener
                        selectedGpu = id
                        colabStore.saveConfig(colabStore.loadConfig().copy(gpu = id))
                        syncColabUi()
                    }
                }
                container.addView(chip)
            }
        }
        populate(gpuRow1, row1)
        populate(gpuRow2, row2)
    }

    private fun showColabFeedback(msg: String, isError: Boolean) {
        colabFeedback.visibility = View.VISIBLE
        colabFeedback.text = msg
        colabFeedback.setTextColor(
            ContextCompat.getColor(
                this,
                if (isError) R.color.cb_red else R.color.cb_green
            )
        )
    }

    private fun clearLogs() {
        logLines.clear()
        colabLogText.text = ""
        colabLogCard.visibility = View.VISIBLE
        colabOverlay.post { colabOverlay.fullScroll(View.FOCUS_DOWN) }
    }

    private fun appendLog(line: String) {
        runOnUiThread {
            colabLogCard.visibility = View.VISIBLE
            logLines.addLast(line.take(1200))
            while (logLines.size > 80) logLines.removeFirst()
            colabLogText.text = logLines.joinToString("\n")
            colabOverlay.post { colabOverlay.fullScroll(View.FOCUS_DOWN) }
        }
    }

    private fun refreshColabStatus() {
        if (!colabClient.isAuthenticated()) return
        ioExecutor.execute {
            try {
                val usage = colabClient.getUsage()
                val sessions = colabClient.listAssignments()
                runOnUiThread {
                    colabCuCard.visibility = View.VISIBLE
                    colabCuTitle.text = String.format(Locale.US, "%.2f CU disponíveis", usage.currentBalance)
                    val est = if (usage.consumptionRateHourly > 0.01) {
                        val h = usage.currentBalance / usage.consumptionRateHourly
                        String.format(Locale.US, " · ~%.1fh rest.", h)
                    } else ""
                    colabCuSub.text = String.format(
                        Locale.US,
                        "Taxa: %.2f CU/h%s · VMs ativas: %d",
                        usage.consumptionRateHourly,
                        est,
                        usage.assignmentsCount
                    )
                    renderActiveAssignments(sessions)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    showColabFeedback(e.message ?: "Erro ao consultar Colab.", isError = true)
                    syncColabUi()
                }
            }
        }
    }

    private fun renderActiveAssignments(list: List<ColabAssignment>) {
        colabActiveSessionsList.removeAllViews()
        colabActiveSessionsLabel.visibility = if (list.isNotEmpty()) View.VISIBLE else View.GONE
        val dp = resources.displayMetrics.density

        for (a in list) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_quiet)
                setPadding((10 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt())
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
                lp.bottomMargin = (8 * dp).toInt()
                layoutParams = lp
            }
            val title = TextView(this).apply {
                text = "● ${a.accelerator} (${a.machineShape}) · ${a.endpoint}"
                textSize = 12.5f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.cb_text))
            }
            val btnConnect = TextView(this).apply {
                text = "⚡ Conectar a esta VM"
                gravity = Gravity.CENTER
                textSize = 12.5f
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_primary)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.cb_bg))
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    (36 * dp).toInt()
                )
                lp.topMargin = (8 * dp).toInt()
                layoutParams = lp
                setOnClickListener { connectToActiveVmFromPhone(a) }
            }
            val actions = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
                lp.topMargin = (8 * dp).toInt()
                layoutParams = lp
            }
            val btnRestart = TextView(this).apply {
                text = "↻ Reiniciar serviço"
                gravity = Gravity.CENTER
                textSize = 12f
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.cb_green))
                layoutParams = LinearLayout.LayoutParams(0, (34 * dp).toInt(), 1f)
                setOnClickListener { restartColabServiceFromPhone(a) }
            }
            val btnStop = TextView(this).apply {
                text = "⏻ Desligar VM"
                gravity = Gravity.CENTER
                textSize = 12f
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.cb_red))
                val lp = LinearLayout.LayoutParams(0, (34 * dp).toInt(), 1f)
                lp.marginStart = (8 * dp).toInt()
                layoutParams = lp
                setOnClickListener { confirmAndStopAssignment(a) }
            }
            actions.addView(btnRestart)
            actions.addView(btnStop)
            card.addView(title)
            card.addView(btnConnect)
            card.addView(actions)
            colabActiveSessionsList.addView(card)
        }
    }

    // Entra numa VM que já está ligada (pelo PC ou por este celular) sem reiniciar nada nela.
    private fun connectToActiveVmFromPhone(assignment: ColabAssignment) {
        if (colabBusy) return
        colabBusy = true
        clearLogs()
        syncColabUi()
        showColabFeedback("Conectando à VM ${assignment.accelerator} que já está ligada…", isError = false)

        ioExecutor.execute {
            try {
                val res = colabClient.attachToAssignment(assignment) { appendLog(it) }
                runOnUiThread {
                    colabBusy = false
                    val profile = store.upsert("VM Colab (${res.gpu.substringBefore(" ")})", res.url, res.token)
                    syncColabUi()
                    if (res.vmProtected == false) {
                        Toast.makeText(
                            this,
                            "Conectado, mas a VM está sem proteção contra a ociosidade do Colab. Use Reiniciar serviço.",
                            Toast.LENGTH_LONG
                        ).show()
                    } else {
                        Toast.makeText(this, "Conectado à VM ${res.gpu}!", Toast.LENGTH_SHORT).show()
                    }
                    colabOverlay.visibility = View.GONE
                    loadServer(profile)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    colabBusy = false
                    appendLog("[erro] ${e.message}")
                    showColabFeedback(e.message ?: "Falha ao conectar à VM ativa.", isError = true)
                    syncColabUi()
                }
            }
        }
    }

    private fun startColabVmFromPhone(skipActiveCheck: Boolean = false) {
        if (colabBusy) return
        val cfg = colabStore.loadConfig().copy(
            gpu = selectedGpu,
            fallbackGpu = checkFallbackVram.isChecked
        )
        colabStore.saveConfig(cfg)
        if (cfg.tsAuthKey.isBlank()) {
            showColabFeedback(
                "Importe primeiro o QR Autônomo do PC (ou informe TS_AUTHKEY) para a VM entrar no seu Tailscale.",
                isError = true
            )
            return
        }
        if (!skipActiveCheck) {
            // Antes de alugar outra VM, confere se já existe uma ligada na conta (pelo PC, por
            // exemplo): conectar a ela evita pagar Compute Units em dobro.
            colabBusy = true
            syncColabUi()
            showColabFeedback("Verificando se já existe uma VM ligada…", isError = false)
            ioExecutor.execute {
                val active = try {
                    colabClient.listAssignments()
                } catch (_: Exception) {
                    emptyList()
                }
                runOnUiThread {
                    colabBusy = false
                    syncColabUi()
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val running = active.firstOrNull()
                    if (running == null) {
                        startColabVmFromPhone(skipActiveCheck = true)
                    } else {
                        renderActiveAssignments(active)
                        AlertDialog.Builder(this)
                            .setTitle("Já existe uma VM ligada")
                            .setMessage(
                                "Há uma VM ${running.accelerator} ativa na sua conta (${running.endpoint}). " +
                                    "Conectar a ela não reinicia nada e evita pagar por duas VMs."
                            )
                            .setNegativeButton("Ligar outra") { _, _ ->
                                startColabVmFromPhone(skipActiveCheck = true)
                            }
                            .setPositiveButton("Conectar") { _, _ ->
                                connectToActiveVmFromPhone(running)
                            }
                            .show()
                    }
                }
            }
            return
        }
        colabBusy = true
        clearLogs()
        syncColabUi()
        showColabFeedback("Provisionando GPU $selectedGpu e iniciando Codebit…", isError = false)

        ioExecutor.execute {
            try {
                val res = colabClient.startVm(
                    requestedGpu = cfg.gpu,
                    fallbackByVram = cfg.fallbackGpu,
                    highMem = cfg.highMem,
                    onLog = { appendLog(it) }
                )
                runOnUiThread {
                    colabBusy = false
                    val profile = store.upsert("VM Colab (${res.gpu.substringBefore(" ")})", res.url, res.token)
                    syncColabUi()
                    refreshColabStatus()
                    Toast.makeText(this, "VM ${res.gpu} ligada! Conectando…", Toast.LENGTH_LONG).show()
                    colabOverlay.visibility = View.GONE
                    loadServer(profile)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    colabBusy = false
                    appendLog("[erro] ${e.message}")
                    showColabFeedback(e.message ?: "Falha ao ligar VM.", isError = true)
                    syncColabUi()
                    refreshColabStatus()
                }
            }
        }
    }

    private fun restartColabServiceFromPhone(assignment: ColabAssignment) {
        if (colabBusy) return
        colabBusy = true
        clearLogs()
        syncColabUi()
        showColabFeedback("Reiniciando serviço mantendo ${assignment.accelerator}…", isError = false)

        ioExecutor.execute {
            try {
                val res = colabClient.restartServiceOnAssignment(assignment) { appendLog(it) }
                runOnUiThread {
                    colabBusy = false
                    val profile = store.upsert("VM Colab (${res.gpu.substringBefore(" ")})", res.url, res.token)
                    syncColabUi()
                    refreshColabStatus()
                    Toast.makeText(this, "Serviço reiniciado! Conectando…", Toast.LENGTH_SHORT).show()
                    colabOverlay.visibility = View.GONE
                    loadServer(profile)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    colabBusy = false
                    appendLog("[erro] ${e.message}")
                    showColabFeedback(e.message ?: "Falha ao reiniciar serviço.", isError = true)
                    syncColabUi()
                }
            }
        }
    }

    private fun confirmAndStopAssignment(assignment: ColabAssignment) {
        if (colabBusy) return
        AlertDialog.Builder(this)
            .setTitle("Desligar VM Colab?")
            .setMessage("Salva backup no Google Drive e encerra ${assignment.accelerator} (${assignment.endpoint}) para parar o consumo de Compute Units.")
            .setNegativeButton("Cancelar", null)
            .setPositiveButton("Desligar") { _, _ ->
                colabBusy = true
                clearLogs()
                syncColabUi()
                showColabFeedback("Salvando Drive e encerrando VM…", isError = false)
                ioExecutor.execute {
                    try {
                        colabClient.stopAssignmentGracefully(assignment) { appendLog(it) }
                        runOnUiThread {
                            colabBusy = false
                            showColabFeedback("VM ${assignment.accelerator} desligada! Consumo de CU encerrado.", isError = false)
                            syncColabUi()
                            refreshColabStatus()
                        }
                    } catch (e: Exception) {
                        runOnUiThread {
                            colabBusy = false
                            appendLog("[erro] ${e.message}")
                            showColabFeedback(e.message ?: "Erro ao desligar VM.", isError = true)
                            syncColabUi()
                            refreshColabStatus()
                        }
                    }
                }
            }
            .show()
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
        if (ColabStore.isAutonomousBundle(raw)) {
            try {
                val cfg = colabStore.importAutonomousBundle(raw)
                val summary = listOf(
                    if (cfg.rcloneConf.isNotBlank()) "Drive ✓" else "Drive pendente",
                    if (cfg.tsAuthKey.isNotBlank()) "Tailscale ✓" else "Tailscale pendente",
                    if (cfg.vaultPassphrase.isNotBlank()) "Vault ✓" else "Vault pendente"
                ).joinToString(" · ")
                Toast.makeText(this, "Importado! $summary", Toast.LENGTH_LONG).show()
                openColabPanel()
                showColabFeedback("Segredos importados ($summary)! Conecte sua conta Google Colab (1 vez) e clique em Ligar VM.", isError = false)
            } catch (e: Exception) {
                Toast.makeText(this, "Erro ao importar QR autônomo: ${e.message}", Toast.LENGTH_LONG).show()
            }
            return
        }
        if (raw.trim().endsWith(".apk", ignoreCase = true)) {
            Toast.makeText(this, "Esse QR é do instalador do APK. Use a aba 'Autônomo no APK' ou 'VM Colab direto'.", Toast.LENGTH_LONG).show()
            checkUpdates(silent = false)
            return
        }
        val parsed = ServerStore.parsePairingText(raw)
        if (parsed == null) {
            Toast.makeText(this, "QR Code não contém um link válido do Codebit.", Toast.LENGTH_LONG).show()
            return
        }
        val (baseUrl, token) = parsed
        val profile = store.upsert(ServerStore.guessName(baseUrl), baseUrl, token)
        Toast.makeText(this, "Conectado a ${profile.name}", Toast.LENGTH_SHORT).show()
        serverManagerOverlay.visibility = View.GONE
        colabOverlay.visibility = View.GONE
        loadServer(profile)
    }

    private fun saveManualServer() {
        val rawUrl = inputUrl.text.toString().trim()
        if (ColabStore.isAutonomousBundle(rawUrl)) {
            inputUrl.setText("")
            handleIncomingPairingText(rawUrl)
            return
        }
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
        colabOverlay.visibility = View.GONE
        loadingBar.visibility = View.VISIBLE
        loadingBar.progress = 15
        webView.loadUrl(profile.launchUrl())
        protectVmIfNeeded(profile)
    }

    // Se a VM perdeu a proteção contra a ociosidade do Colab (ou foi ligada por um app antigo,
    // que não a armava), leva um token novo do túnel para o keeper dela rearmar. É silencioso:
    // só avisa se, mesmo assim, a VM continuar desprotegida.
    private fun protectVmIfNeeded(profile: ServerProfile) {
        if (colabBusy || !colabClient.isAuthenticated()) return
        val isVm = profile.name.contains("Colab", ignoreCase = true) ||
            Uri.parse(profile.baseUrl).port == 4789
        if (!isVm) return
        try {
            ioExecutor.execute {
                try {
                    if (!vmNeedsProtection(profile)) return@execute
                    val running = colabClient.listAssignments().firstOrNull() ?: return@execute
                    val res = colabClient.attachToAssignment(running) { }
                    if (res.vmProtected == false) {
                        runOnUiThread {
                            if (!isFinishing && !isDestroyed) {
                                Toast.makeText(
                                    this,
                                    "VM sem proteção contra a ociosidade do Colab. Abra VM Colab e toque em Reiniciar serviço.",
                                    Toast.LENGTH_LONG
                                ).show()
                            }
                        }
                    }
                } catch (_: Exception) {
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
        }
    }

    // Pergunta ao servidor da VM (server.info) se o keeper dela está sem células de vigília.
    private fun vmNeedsProtection(profile: ServerProfile): Boolean {
        val conn = (URL("${profile.baseUrl.trimEnd('/')}/api/call").openConnection() as HttpURLConnection).apply {
            connectTimeout = 6000
            readTimeout = 8000
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer ${profile.token}")
        }
        try {
            conn.outputStream.use {
                it.write("{\"method\":\"server.info\",\"args\":{}}".toByteArray(Charsets.UTF_8))
            }
            if (conn.responseCode !in 200..299) return false
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val protection = org.json.JSONObject(body)
                .optJSONObject("result")
                ?.optJSONObject("vmProtection")
                ?: return false
            return protection.optString("state") != "protegida" ||
                (protection.optInt("cells") < protection.optInt("cellsWanted") &&
                    !protection.optBoolean("canRearm"))
        } finally {
            conn.disconnect()
        }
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
            append("Você pode ligar a VM Colab diretamente aqui pelo celular (sem precisar do PC) ou conferir o Tailscale.\n")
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
        explainOfflineVm(active)
    }

    // "Servidor inacessível" sozinho não diz se a VM foi desligada ou se é só a rede/Tailscale
    // do celular. A conta Colab responde isso: há ou não uma VM ligada agora.
    private fun explainOfflineVm(active: ServerProfile?) {
        if (active == null || !colabClient.isAuthenticated()) return
        val isVm = active.name.contains("Colab", ignoreCase = true) ||
            Uri.parse(active.baseUrl).port == 4789
        if (!isVm) return
        val base = offlineReason.text.toString()
        try {
            ioExecutor.execute {
                val hint = try {
                    val running = colabClient.listAssignments().firstOrNull()
                    if (running == null) {
                        "Nenhuma VM está ligada na sua conta Colab: ela foi desligada (1 hora sem agente " +
                            "atuando, desligamento manual ou limite do próprio Colab). Toque em VM Colab para ligar."
                    } else {
                        "Há uma VM ${running.accelerator} ligada na sua conta: o problema é de rede/Tailscale " +
                            "ou de endereço. Toque em VM Colab e depois em Conectar a esta VM."
                    }
                } catch (_: Exception) {
                    null
                }
                if (hint != null) {
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        if (offlineOverlay.visibility == View.VISIBLE && store.active()?.id == active.id) {
                            offlineReason.text = "$base\n\n$hint"
                        }
                    }
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
        }
    }

    private fun openServerManager(allowClose: Boolean) {
        colabOverlay.visibility = View.GONE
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

    companion object {
        // Sobrevive à recriação da Activity (o processo do app continua o mesmo).
        private var lastRendererRecoveryMs = 0L
    }
}
