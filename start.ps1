param([switch]$NoBrowser)
$ErrorActionPreference = "Stop"
$Port = 18642
$Url = "http://127.0.0.1:$Port"
$HealthUrl = "$Url/api/health"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogFile = Join-Path $Root "server.log"
$ErrLogFile = Join-Path $Root "server.err.log"
$Entry = Join-Path $Root "dist\server\server\index.js"

function Test-ServerReady {
  try {
    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 1
    return ($resp.StatusCode -eq 200)
  } catch {
    return $false
  }
}

Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  Resource Grabber (Port $Port)" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan

if (Test-ServerReady) {
  Write-Host "[OK] Service is already running at $Url" -ForegroundColor Green
  if (-not $NoBrowser) { Start-Process $Url }
  exit 0
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "[ERROR] Node.js not found in PATH." -ForegroundColor Red
  Read-Host "Press Enter to exit"
  exit 1
}

if (-not (Test-Path $Entry)) {
  Write-Host "[INFO] Build output missing, running npm run build..." -ForegroundColor Yellow
  Push-Location $Root
  & npm run build
  Pop-Location
  if (-not (Test-Path $Entry)) {
    Write-Host "[ERROR] Build failed." -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
  }
}

Write-Host "[INFO] Starting background server..." -ForegroundColor Yellow
$proc = Start-Process -FilePath $nodeCmd.Source -ArgumentList "`"$Entry`"" -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrLogFile -PassThru

$ready = $false
for ($i = 0; $i -lt 50; $i++) {
  if ($proc.HasExited) { break }
  if (Test-ServerReady) { $ready = $true; break }
  Start-Sleep -Milliseconds 300
}

if ($ready) {
  Write-Host "[OK] Server started (PID: $($proc.Id)) at $Url" -ForegroundColor Green
  if (-not $NoBrowser) {
    Write-Host "[OK] Opening browser..." -ForegroundColor Green
    Start-Process $Url
  }
  Start-Sleep -Milliseconds 500
  exit 0
} else {
  Write-Host "[ERROR] Server failed to start within 15s." -ForegroundColor Red
  if (Test-Path $ErrLogFile) {
    Write-Host "--- server.err.log ---" -ForegroundColor DarkYellow
    Get-Content $ErrLogFile -Tail 30
  }
  if (Test-Path $LogFile) {
    Write-Host "--- server.log ---" -ForegroundColor DarkYellow
    Get-Content $LogFile -Tail 30
  }
  Read-Host "Press Enter to exit"
  exit 1
}
