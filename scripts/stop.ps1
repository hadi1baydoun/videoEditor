$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRoot
$taskIdentityModule = Join-Path $taskRoot 'dist/packages/core/identity.js'
if (-not (Test-Path -LiteralPath $taskIdentityModule)) { throw 'Run npm run build before using this stop script.' }
$taskData = if ($env:AVF_DATA_DIR) { $env:AVF_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AlgonneyVideoFactory' }
$taskPort = if ($env:AVF_PORT) { $env:AVF_PORT } else { '4317' }
if ($taskPort -notmatch '^\d+$' -or [int]$taskPort -lt 1024 -or [int]$taskPort -gt 65535) { throw 'AVF_PORT must be between 1024 and 65535.' }
$taskUrl = "http://127.0.0.1:$taskPort"
$taskNode = (Get-Command node -ErrorAction Stop).Source
$taskIdentityJson = & $taskNode $taskIdentityModule --print $taskData $taskRoot
if ($LASTEXITCODE -ne 0) { throw 'The configured controller identity could not be verified. No shutdown was sent.' }
$taskIdentity = $taskIdentityJson | ConvertFrom-Json
$taskHealth = Invoke-RestMethod "$taskUrl/api/health" -TimeoutSec 5
if ($taskHealth.application -cne 'AlgonneyVideoFactory' -or $taskHealth.identity.scheme -cne $taskIdentity.scheme -or $taskHealth.identity.fingerprint -cne $taskIdentity.fingerprint) {
    throw 'This controller belongs to a different data folder or checkout, or cannot report its identity. No shutdown was sent.'
}
$taskSession = Invoke-WebRequest -UseBasicParsing "$taskUrl/api/session" -SessionVariable taskWebSession -TimeoutSec 5
$taskCsrf = ($taskSession.Content | ConvertFrom-Json).csrfToken
Invoke-RestMethod "$taskUrl/api/system/shutdown" -Method Post -WebSession $taskWebSession -Headers @{ 'X-CSRF-Token'=$taskCsrf; Origin=$taskUrl } -ContentType 'application/json' -Body '{}' | Out-Null
for ($taskAttempt=0; $taskAttempt -lt 30; $taskAttempt++) {
  Start-Sleep -Milliseconds 500
  try { Invoke-WebRequest -UseBasicParsing -DisableKeepAlive "$taskUrl/api/health" -TimeoutSec 1 | Out-Null } catch { Write-Output 'Stopped gracefully. Projects remain saved.'; exit 0 }
}
throw 'Shutdown is still pending. Inspect the local process logs; no unrelated process was terminated.'
