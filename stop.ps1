$Port = 18642
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $conns) {
  Write-Host "[INFO] No service is currently listening on port $Port." -ForegroundColor Yellow
  Start-Sleep -Seconds 1
  exit 0
}
$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($p in $pids) {
  try {
    Stop-Process -Id $p -Force -ErrorAction Stop
    Write-Host "[OK] Stopped Resource Grabber server (PID: $p)." -ForegroundColor Green
  } catch {
    Write-Host "[WARN] Failed to stop PID $p : $_" -ForegroundColor Red
  }
}
Start-Sleep -Seconds 1
