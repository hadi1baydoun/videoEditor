param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRoot
$taskIdentityModule = Join-Path $taskRoot 'dist/packages/core/identity.js'
if (-not (Test-Path -LiteralPath 'dist/apps/server/main.js') -or -not (Test-Path -LiteralPath $taskIdentityModule)) { throw 'The app is not built yet. Run setup.cmd first.' }
$taskData = if ($env:AVF_DATA_DIR) { $env:AVF_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AlgonneyVideoFactory' }
[IO.Directory]::CreateDirectory($taskData) | Out-Null
$taskPort = if ($env:AVF_PORT) { $env:AVF_PORT } else { '4317' }
if ($taskPort -notmatch '^\d+$' -or [int]$taskPort -lt 1024 -or [int]$taskPort -gt 65535) { throw 'AVF_PORT must be between 1024 and 65535.' }
$taskUrl = "http://127.0.0.1:$taskPort"
$taskNode = (Get-Command node -ErrorAction Stop).Source
$taskIdentityJson = & $taskNode $taskIdentityModule --print $taskData $taskRoot
if ($LASTEXITCODE -ne 0) { throw 'The configured controller identity could not be verified. No controller was started.' }
$taskIdentity = $taskIdentityJson | ConvertFrom-Json

function Assert-ControllerIdentity($Health) {
    if ($Health.application -cne 'AlgonneyVideoFactory' -or $Health.identity.scheme -cne $taskIdentity.scheme -or $Health.identity.fingerprint -cne $taskIdentity.fingerprint) {
        throw "A different or older controller is using $taskUrl. Verify its data folder and checkout before continuing. No controller was started or reused."
    }
}

# Only an explicitly refused connection means the port is available. A timeout
# or an unrecognized HTTP response must not be treated as a missing controller.
$taskReachable = $false
$taskConnection = [Net.Sockets.TcpClient]::new()
try {
    $taskConnect = $taskConnection.ConnectAsync('127.0.0.1', [int]$taskPort)
    if (-not $taskConnect.Wait(5000)) { throw 'The controller port check timed out. No controller was started.' }
    $taskReachable = $true
} catch {
    $taskCause = $_.Exception.GetBaseException()
    if ($taskCause -isnot [Net.Sockets.SocketException] -or $taskCause.SocketErrorCode -ne [Net.Sockets.SocketError]::ConnectionRefused) { throw }
} finally { $taskConnection.Dispose() }

if ($taskReachable) {
    $taskHealth = Invoke-RestMethod "$taskUrl/api/health" -TimeoutSec 3
    Assert-ControllerIdentity $taskHealth
    if (-not $NoBrowser) { Start-Process $taskUrl }
    Write-Output "Already running: $taskUrl"
    exit 0
}

# A controller that was just asked to stop may still be finishing its work and holding the data-folder lock: wait for it.
$taskInstance = Join-Path $taskData 'instance.json'
if (Test-Path -LiteralPath $taskInstance) {
    try { $taskPrevious = Get-Content -LiteralPath $taskInstance -Raw | ConvertFrom-Json; $taskOld = Get-Process -Id ([int]$taskPrevious.pid) -ErrorAction SilentlyContinue
        if ($taskOld -and $taskOld.ProcessName -eq 'node') { [void]$taskOld.WaitForExit(20000) } } catch { }
}
$taskProcess = Start-Process -FilePath $taskNode -ArgumentList 'dist/apps/server/main.js' -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskData 'server.stdout.log') -RedirectStandardError (Join-Path $taskData 'server.stderr.log') -PassThru
@{ pid=$taskProcess.Id; root=$taskRoot; identity=$taskIdentity; startedAt=(Get-Date).ToUniversalTime().ToString('o'); url=$taskUrl } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $taskData 'instance.json')
for ($taskAttempt=0; $taskAttempt -lt 30; $taskAttempt++) {
    Start-Sleep -Milliseconds 500
    $taskProcess.Refresh()
    if ($taskProcess.HasExited) { throw "The controller exited before becoming ready. Inspect $taskData/server.stderr.log." }
    $taskHealth = $null
    try { $taskHealth = Invoke-RestMethod "$taskUrl/api/health" -TimeoutSec 2 } catch { }
    if ($null -ne $taskHealth) {
        Assert-ControllerIdentity $taskHealth
        Write-Output "Running: $taskUrl"
        if (-not $NoBrowser) { Start-Process $taskUrl }
        exit 0
    }
}
throw "Application did not become ready. Inspect $taskData/server.stderr.log."
