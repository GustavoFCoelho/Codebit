<#
.SYNOPSIS
Gera o bloco RCLONE_CONF (Google Drive OAuth oficial) no seu Windows e copia direto
para a area de transferencia (sem exibir o token no terminal), pronto para colar no
Colab Secrets (chave RCLONE_CONF) e eliminar o popup de permissao do Google Drive.
#>
$ErrorActionPreference = "Stop"

$rcloneExe = (Get-Command rclone -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $rcloneExe) {
  $cacheDir = Join-Path $env:TEMP "codebit-rclone-bin"
  $candidate = Get-ChildItem -Path $cacheDir -Filter "rclone.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($candidate) {
    $rcloneExe = $candidate.FullName
  } else {
    Write-Host "Baixando rclone oficial portatil para autorizacao..."
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
    $zipPath = Join-Path $cacheDir "rclone.zip"
    Invoke-WebRequest -Uri "https://downloads.rclone.org/rclone-current-windows-amd64.zip" -OutFile $zipPath
    Expand-Archive -Path $zipPath -DestinationPath $cacheDir -Force
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    $candidate = Get-ChildItem -Path $cacheDir -Filter "rclone.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $candidate) { throw "Nao foi possivel localizar rclone.exe apos o download." }
    $rcloneExe = $candidate.FullName
  }
}

Write-Host ""
Write-Host "O navegador do Windows vai abrir agora para voce autorizar o Google Drive (rclone)."
Write-Host "Apos concluir o login no navegador, volte para esta janela."
Write-Host ""

# Usa arquivo de config vazio temporario e captura stdout/stderr via .NET Process
# (evita o falso erro NativeCommandError do Windows PowerShell 5.1 quando rclone escreve NOTICE no stderr)
$tmpConf = Join-Path $env:TEMP ("rclone-empty-" + [guid]::NewGuid().ToString("N") + ".conf")
Set-Content -LiteralPath $tmpConf -Value "" -Encoding ASCII

try {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $rcloneExe
  $psi.Arguments = "authorize `"drive`" --config `"$tmpConf`""
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  $proc.WaitForExit()

  $rawOut = $stdoutTask.Result + "`n" + $stderrTask.Result
  $exitCode = $proc.ExitCode
} finally {
  Remove-Item -LiteralPath $tmpConf -Force -ErrorAction SilentlyContinue
}

if ($exitCode -ne 0) {
  throw "rclone authorize falhou (codigo $exitCode)."
}

# Extrai apenas o JSON do token entre ---> e <--- sem imprimir no console
$tokenJson = ""
if ($rawOut -match '(?s)--->\s*(\{.*?\})\s*<---') {
  $tokenJson = ($Matches[1] -replace '\r?\n', '').Trim()
} elseif ($rawOut -match '(\{"access_token":[^\r\n]+\})') {
  $tokenJson = $Matches[1].Trim()
}

if (-not $tokenJson) {
  throw "Nao foi possivel extrair o token OAuth da saida do rclone."
}

$confBlock = @"
[gdrive]
type = drive
scope = drive
token = $tokenJson
"@

Set-Clipboard -Value $confBlock
Write-Host "OK! Configuracao [gdrive] copiada para a area de transferencia (Ctrl+V)."
Write-Host ""
Write-Host "Proximos passos (apenas 1 vez):"
Write-Host "  1. Abra seu notebook no Google Colab -> icone de chave (Secrets) na barra esquerda."
Write-Host "  2. Crie um secret chamado: RCLONE_CONF"
Write-Host "  3. No valor, pressione Ctrl+V e ative 'Acesso ao notebook'."
Write-Host "  4. A partir do proximo boot (PC ou celular), o Drive monta sozinho sem pedir permissao!"
