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
    $candidate = Get-ChildItem -Path $cacheDir -Filter "rclone.exe" -Recurse | Select-Object -First 1
    if (-not $candidate) { throw "Nao foi possivel localizar rclone.exe apos o download." }
    $rcloneExe = $candidate.FullName
  }
}

Write-Host ""
Write-Host "O navegador do Windows vai abrir agora para voce autorizar o Google Drive (rclone)."
Write-Host "Apos concluir o login no navegador, volte para esta janela."
Write-Host ""

$rawOut = (& $rcloneExe authorize "drive" 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
  throw "rclone authorize falhou (codigo $LASTEXITCODE)."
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
