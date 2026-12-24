param([Parameter(Mandatory=$true)][string]$StateFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$up = Join-Path $root 'upstream\muse2api'
function State($status, $message) {
  @{ status=$status; message=$message; finishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } |
    ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding utf8
}
function GitRun {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'git'
  $psi.WorkingDirectory = $up
  $psi.Arguments = ($args -join ' ')
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $process = [System.Diagnostics.Process]::Start($psi)
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  if (!$process.WaitForExit(120000)) {
    $process.Kill()
    throw 'Git 操作超时'
  }
  $output = $stdout.GetAwaiter().GetResult()
  $errText = $stderr.GetAwaiter().GetResult()
  if ($process.ExitCode -ne 0) { throw "Git $($args -join ' ') 失败，退出码 $($process.ExitCode)：$errText $output" }
  return $output.Trim()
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
    $before = ''
    if (Test-Path (Join-Path $up '.git/refs/stash')) { $before = GitRun rev-parse refs/stash }
    GitRun stash push -m Mua-scheduling-backup -- app.py store.py | Out-Null
    $saved = GitRun rev-parse refs/stash
    if (!$saved -or $saved -eq $before) { throw '无法备份本地调度修改' }
  }
  GitRun merge --ff-only origin/main | Out-Null
  $advanced = $true
  if ($saved) {
    try { GitRun stash apply $saved | Out-Null }
    catch {
      # Keep the original changes in the stash and reapply the known Mua scheduling integration.
      GitRun restore --source=HEAD --staged --worktree -- app.py store.py | Out-Null
      $python = Join-Path $up '.venv/Scripts/python.exe'
      & $python (Join-Path $PSScriptRoot 'apply-mua-scheduling.py') $up
      if ($LASTEXITCODE -ne 0) { throw '调度补丁无法适配新版本' }
    }
  }
  $python = Join-Path $up '.venv/Scripts/python.exe'
  & $python (Join-Path $PSScriptRoot 'patch-mua-scheduler.py') $up
  if ($LASTEXITCODE -ne 0) { throw '并发接口适配失败' }
} catch {
  $reason = $_.Exception.Message
  if ($advanced -or $saved) {
    try {
      if ($advanced) { GitRun reset --hard $old | Out-Null }
      elseif ((GitRun diff --name-only HEAD)) { GitRun reset --hard $old | Out-Null }
      if ($saved) { GitRun stash apply $saved | Out-Null }
    } catch { $reason += '；恢复失败，请检查 Git 状态和 stash 备份' }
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
    if ($proc.Name -notmatch '^python') { throw '上游端口被其他进程占用' }
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)"
    $command = $proc.CommandLine + ' ' + $parent.CommandLine
    if ($command.Trim()) {
      if ($command -notmatch 'uvicorn\s+app:app' -or $command -notlike "*$up*") { throw '无法确认上游进程归属' }
    } else {
      $spec = Invoke-RestMethod 'http://127.0.0.1:18610/openapi.json' -TimeoutSec 10
      if ($spec.info.title -ne 'muse2api' -or !$spec.paths.'/v1/videos') { throw '无法确认上游服务' }
    }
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
