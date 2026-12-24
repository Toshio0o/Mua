param([Parameter(Mandatory=$true)][string]$StateFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$up = Join-Path $root 'upstream\muse2api'
function State($status, $message) {
  @{ status=$status; message=$message; finishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } |
    ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding utf8
}
function GitRun {
  $result = & git -C $up @args 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Git 操作失败：$result" }
  return ($result -join "`n").Trim()
}
$saved = $null
$old = $null
$advanced = $false
try {
  $old = GitRun rev-parse HEAD
  $changes = GitRun diff --name-only HEAD
  $unexpected = @($changes -split "`n" | Where-Object { $_ -and $_ -notin @('app.py','store.py') })
  if ($unexpected.Count) { throw '上游有额外本地修改，请先处理后再同步' }
  GitRun fetch origin | Out-Null
  & git -C $up merge-base --is-ancestor HEAD origin/main
  if ($LASTEXITCODE -ne 0) { throw '本地与上游已分叉，无法自动合并' }
  if ($changes) {
    $before = (& git -C $up rev-parse -q --verify refs/stash 2>$null)
    GitRun stash push -m 'Mua update scheduling backup' -- app.py store.py | Out-Null
    $saved = GitRun rev-parse refs/stash
    if (!$saved -or $saved -eq $before) { throw '无法备份本地调度修改' }
  }
  GitRun merge --ff-only origin/main | Out-Null
  $advanced = $true
  if ($saved) {
    GitRun stash apply $saved | Out-Null
  }
} catch {
  $reason = $_.Exception.Message
  if ($saved) {
    try {
      if ($advanced) { GitRun reset --hard $old | Out-Null }
      elseif ((GitRun diff --name-only HEAD)) { GitRun reset --hard $old | Out-Null }
      GitRun stash apply $saved | Out-Null
    } catch { $reason += '；恢复失败，备份保留在 Git stash 中' }
  }
  State 'failed' $reason
  exit 1
}
try {
  # Stop only this checkout's uvicorn listener. The Mua server stays running.
  $line = netstat -ano | Select-String '127\.0\.0\.1:18610\s+.*LISTENING' | Select-Object -First 1
  if ($line) {
    $listener = [int](($line.ToString().Trim() -split '\s+')[-1])
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$listener"
    if ($proc.CommandLine -notmatch 'uvicorn\s+app:app' -or $proc.Name -notmatch '^python') {
      throw '上游端口被其他进程占用'
    }
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)"
    if (($proc.CommandLine + ' ' + $parent.CommandLine) -notlike "*$up*") { throw '无法确认上游进程归属' }
    Stop-Process -Id $listener -Force
    Start-Sleep -Seconds 2
  }
  & (Join-Path $root 'start.ps1') | Out-Null
  Invoke-RestMethod 'http://127.0.0.1:18610/healthz' -TimeoutSec 15 | Out-Null
  State 'success' '上游已同步并重启，调度修改已保留'
} catch {
  State 'failed' ('代码已同步，服务重启失败：' + $_.Exception.Message)
  exit 1
}
