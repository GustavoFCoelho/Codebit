<#
.SYNOPSIS
Empacota apenas os arquivos de referência locais (não versionados no Git do Codebit)
em um arquivo enxuto codebit-cloud-assets.zip para enviar a:
  Google Drive -> MyDrive/CodebitCloud/assets/codebit-cloud-assets.zip

NUNCA inclui segredos, tokens de login, saves (.sl2) nem arquivos pesados do jogo.
#>
param(
  [string]$OutZip = (Join-Path $env:USERPROFILE "Desktop\codebit-cloud-assets.zip")
)

$ErrorActionPreference = "Stop"
$stage = Join-Path $env:TEMP ("codebit-assets-stage-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $stage -Force | Out-Null

function Copy-Safe($src, $dst, [string[]]$excludeDirs = @("__pycache__", ".git", ".venv", "venv", "node_modules", "bin", "obj", "cache", "backups")) {
  if (-not (Test-Path $src)) {
    Write-Host "  [skip] não encontrado: $src" -ForegroundColor DarkGray
    return
  }
  $item = Get-Item $src
  if (-not $item.PSIsContainer) {
    New-Item -ItemType Directory -Path (Split-Path $dst -Parent) -Force | Out-Null
    Copy-Item $src $dst -Force
    Write-Host "  [ok] $src" -ForegroundColor Green
    return
  }
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
  $args = @($src, $dst, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS", "/NP")
  if ($excludeDirs.Count -gt 0) {
    $args += "/XD"
    $args += $excludeDirs
  }
  $args += @("/XF", "*.sl2", "*.bak", "*.log", "*token*", "*secret*", "*.key", "*.env")
  & robocopy @args | Out-Null
  if ($LASTEXITCODE -gt 7) {
    throw "Robocopy falhou ($LASTEXITCODE) ao copiar $src"
  }
  Write-Host "  [ok] $src" -ForegroundColor Green
}

try {
  Write-Host "=== Empacotando assets leves de referência para a VM Colab ===" -ForegroundColor Cyan

  # 1. Bodyref v003 (Elden Ring armaduras)
  Copy-Safe "D:\AI\GameDev\Bodyref\corpo_padrao_feminino_v003.blend" (Join-Path $stage "Bodyref\corpo_padrao_feminino_v003.blend")

  # 2. Docs técnicos de Elden Ring (fatos confirmados, armadilhas, formatos)
  Copy-Safe "D:\AI\GameDev\docs\elden-ring" (Join-Path $stage "docs\elden-ring")

  # 3. Ferramentas Elden Ring (chronotool C#, scripts genéricos, templates WitchyBND / HKLibCLI)
  $chronoRoot = "D:\Modlists\Chronomancer\weapon\tools"
  Copy-Safe (Join-Path $chronoRoot "chronotool") (Join-Path $stage "tools\chronotool") @("__pycache__", ".git", "obj")
  foreach ($py in @("erlib.py", "taelib.py", "animlib.py", "behavior.py", "icons.py", "view_clips.py", "preview.py", "blender_export.py")) {
    Copy-Safe (Join-Path $chronoRoot $py) (Join-Path $stage "tools\elden-ring\$py")
  }
  $thirdTools = "D:\Modlists\Chronomancer\weapon\_tools"
  Copy-Safe (Join-Path $thirdTools "WitchyBND\Assets\Templates") (Join-Path $stage "tools\WitchyBND\Assets\Templates")
  Copy-Safe (Join-Path $thirdTools "WitchyBND\Assets\Paramdex\ER") (Join-Path $stage "tools\WitchyBND\Assets\Paramdex\ER")
  Copy-Safe (Join-Path $thirdTools "HKLibCLI") (Join-Path $stage "tools\HKLibCLI")

  # 4. Skills locais do Codebit (ex.: armor-modelling)
  Copy-Safe "D:\Git\Codebit-Skills\skills" (Join-Path $stage "skills")

  # 5. Plugins customizados do Blockbench
  Copy-Safe (Join-Path $env:APPDATA "Blockbench\plugins") (Join-Path $stage "blockbench-plugins")

  # 6. Extensão higgsfield_blender (zip pronto para blender --command extension install-file)
  $hfExt = Join-Path $env:APPDATA "Blender Foundation\Blender\5.2\extensions\user_default\higgsfield_blender"
  if (Test-Path $hfExt) {
    $hfStage = Join-Path $stage "_hf_tmp\higgsfield_blender"
    Copy-Safe $hfExt $hfStage @("__pycache__", ".git", ".cache")
    $hfZip = Join-Path $stage "higgsfield_blender.zip"
    Compress-Archive -Path $hfStage -DestinationPath $hfZip -Force
    Remove-Item (Join-Path $stage "_hf_tmp") -Recurse -Force
    Write-Host "  [ok] higgsfield_blender.zip criado" -ForegroundColor Green
  }

  # Gera o zip final
  if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
  New-Item -ItemType Directory -Path (Split-Path $OutZip -Parent) -Force | Out-Null
  Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $OutZip -Force

  $mb = [math]::Round((Get-Item $OutZip).Length / 1MB, 2)
  Write-Host ""
  Write-Host "Pronto! Arquivo gerado ($mb MB): $OutZip" -ForegroundColor Green
  Write-Host "Envie este arquivo para o Google Drive em:" -ForegroundColor Yellow
  Write-Host "  MyDrive/CodebitCloud/assets/codebit-cloud-assets.zip" -ForegroundColor White
} finally {
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
