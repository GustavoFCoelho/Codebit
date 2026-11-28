<#
.SYNOPSIS
Exporta SOMENTE as configuracoes de canais e contas conectadas (YouTube/Instagram/TikTok)
do Quadro (%APPDATA%\Quadro) em um unico arquivo JSON portavel para importar no Codebit Nuvem.

NAO exporta episodios, videos, renders, catalogo nem caches.
ATENCAO: o arquivo gerado contem tokens OAuth de publicacao. Nunca faca commit dele no Git
e apague-o apos importar no Codebit (na nuvem os tokens ficam cifrados em AES-256-GCM).
#>
param(
  [string]$QuadroDataDir = (Join-Path $env:APPDATA "Quadro"),
  [string]$OutputFile = "D:\Video Works\quadro-config-import.json"
)

$ErrorActionPreference = "Stop"

function Read-JsonUtf8([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
  if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
  return $raw | ConvertFrom-Json
}

$cfgPath = Join-Path $QuadroDataDir "config.json"
$contasPath = Join-Path $QuadroDataDir "contas.json"

if (-not (Test-Path -LiteralPath $cfgPath)) {
  throw "Arquivo nao encontrado: $cfgPath"
}

$cfg = Read-JsonUtf8 $cfgPath
$contasDoc = Read-JsonUtf8 $contasPath

# Carrega client_secret padrao (e eventuais origens adicionais)
$originsMap = @{}
$defaultOriginPath = Join-Path $QuadroDataDir "youtube\origens\padrao.json"
if (Test-Path -LiteralPath $defaultOriginPath) {
  $origJson = Read-JsonUtf8 $defaultOriginPath
  if ($origJson.installed) {
    $originsMap["padrao"] = @{
      name = "Origem padrao"
      clientId = [string]$origJson.installed.client_id
      clientSecret = [string]$origJson.installed.client_secret
      tokenUri = if ($origJson.installed.token_uri) { [string]$origJson.installed.token_uri } else { "https://oauth2.googleapis.com/token" }
    }
  }
}
if ($contasDoc -and $contasDoc.origens) {
  foreach ($o in $contasDoc.origens) {
    if ($o.id -and $o.arquivo -and (Test-Path -LiteralPath $o.arquivo)) {
      $oj = Read-JsonUtf8 $o.arquivo
      if ($oj.installed) {
        $originsMap[[string]$o.id] = @{
          name = if ($o.nome) { [string]$o.nome } else { [string]$o.id }
          clientId = [string]$oj.installed.client_id
          clientSecret = [string]$oj.installed.client_secret
          tokenUri = if ($oj.installed.token_uri) { [string]$oj.installed.token_uri } else { "https://oauth2.googleapis.com/token" }
        }
      }
    }
  }
}

$accountsOut = @()
if ($contasDoc -and $contasDoc.contas) {
  foreach ($c in $contasDoc.contas) {
    $plat = [string]$c.plataforma
    if ($plat -eq "youtube") {
      $tok = if ($c.tokenArq) { Read-JsonUtf8 ([string]$c.tokenArq) } else { $null }
      if (-not $tok -or -not $tok.refresh_token) {
        Write-Warning "Token do YouTube ausente ou invalido para conta $($c.nome) ($($c.id)); ignorada."
        continue
      }
      $origKey = if ($c.origem) { [string]$c.origem } else { "padrao" }
      $orig = $originsMap[$origKey]
      $clientId = if ($tok.client_id) { [string]$tok.client_id } elseif ($orig) { $orig.clientId } else { "" }
      $clientSecret = if ($tok.client_secret) { [string]$tok.client_secret } elseif ($orig) { $orig.clientSecret } else { "" }
      $tokenUri = if ($tok.token_uri) { [string]$tok.token_uri } elseif ($orig) { $orig.tokenUri } else { "https://oauth2.googleapis.com/token" }
      if (-not $clientId -or -not $clientSecret) {
        Write-Warning "client_id/client_secret ausentes para conta $($c.nome); ignorada."
        continue
      }
      $accountsOut += [ordered]@{
        id = [string]$c.id
        platform = "youtube"
        name = [string]$c.nome
        channelExternalId = if ($c.canalId) { [string]$c.canalId } else { $null }
        originName = if ($orig) { $orig.name } else { $origKey }
        secret = [ordered]@{
          platform = "youtube"
          clientId = $clientId
          clientSecret = $clientSecret
          refreshToken = [string]$tok.refresh_token
          tokenUri = $tokenUri
          channelId = if ($c.canalId) { [string]$c.canalId } else { $null }
        }
      }
    } elseif ($plat -eq "instagram" -and $c.token -and $c.igUserId) {
      $accountsOut += [ordered]@{
        id = [string]$c.id
        platform = "instagram"
        name = [string]$c.nome
        channelExternalId = [string]$c.igUserId
        secret = [ordered]@{
          platform = "instagram"
          accessToken = [string]$c.token
          igUserId = [string]$c.igUserId
        }
      }
    } elseif ($plat -eq "tiktok" -and $c.refreshToken) {
      $accountsOut += [ordered]@{
        id = [string]$c.id
        platform = "tiktok"
        name = [string]$c.nome
        secret = [ordered]@{
          platform = "tiktok"
          accessToken = if ($c.token) { [string]$c.token } else { $null }
          refreshToken = [string]$c.refreshToken
          clientKey = if ($c.clientKey) { [string]$c.clientKey } else { $null }
          clientSecret = if ($c.clientSecret) { [string]$c.clientSecret } else { $null }
        }
      }
    }
  }
}

$channelsOut = @()
if ($cfg.canais) {
  foreach ($ch in $cfg.canais) {
    $accLinks = [ordered]@{}
    if ($ch.contas) {
      if ($ch.contas.youtube) { $accLinks["youtube"] = [string]$ch.contas.youtube }
      if ($ch.contas.instagram) { $accLinks["instagram"] = [string]$ch.contas.instagram }
      if ($ch.contas.tiktok) { $accLinks["tiktok"] = [string]$ch.contas.tiktok }
    }
    # Mesmo fallback do Quadro (publicacao.mjs): vincula conta do YouTube cujo nome bate com o canal
    if (-not $accLinks.Contains("youtube")) {
      $match = $accountsOut | Where-Object { $_.platform -eq "youtube" -and $_.name.ToLowerInvariant() -eq ([string]$ch.nome).ToLowerInvariant() } | Select-Object -First 1
      if ($match) { $accLinks["youtube"] = [string]$match.id }
    }
    $channelsOut += [ordered]@{
      id = [string]$ch.id
      name = [string]$ch.nome
      handle = if ($ch.arroba) { [string]$ch.arroba } else { $null }
      language = if ($ch.idioma) { [string]$ch.idioma } else { "pt-BR" }
      color = if ($ch.cor) { [string]$ch.cor } else { "#64ce8e" }
      rules = if ($ch.regras) { [string]$ch.regras } else { $null }
      scheduleHint = if ($ch.horario) { [string]$ch.horario } else { $null }
      accounts = $accLinks
    }
  }
}

$bundle = [ordered]@{
  version = 1
  exportedAt = (Get-Date).ToUniversalTime().ToString("o")
  channels = $channelsOut
  accounts = $accountsOut
}

$outDir = Split-Path -Parent $OutputFile
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
  New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}
$jsonText = $bundle | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($OutputFile, $jsonText, [System.Text.UTF8Encoding]::new($false))

Write-Host "Pacote de configuracao do Quadro gerado com sucesso:"
Write-Host "  Arquivo: $OutputFile"
Write-Host "  Canais exportados: $($channelsOut.Count)"
Write-Host "  Contas conectadas (envio automatico): $($accountsOut.Count)"
Write-Host "  (Sem catalogo de episodios, sem videos e sem caches.)"
