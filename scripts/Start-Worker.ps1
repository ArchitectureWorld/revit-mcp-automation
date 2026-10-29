param([switch]$DesktopTask)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
if ($DesktopTask) {
    $taskPending = Get-Content -LiteralPath (Join-Path $taskRoot 'state\pending.json') -Raw | ConvertFrom-Json
    $taskAge = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$taskPending.startedAt
    $taskSessionGuid = [Guid]::Empty
    if (-not $taskPending.managed -or $taskPending.version -ne '2020' -or $taskAge -lt 0 -or $taskAge -gt 600000 -or -not [Guid]::TryParse($taskPending.session,[ref]$taskSessionGuid) -or $taskPending.token -notmatch '^[a-f0-9]{64}$') { throw 'No current authenticated Revit startup request.' }
    if ($taskPending.pid -and (Get-Process -Id $taskPending.pid -ErrorAction SilentlyContinue)) { throw 'The pending worker process already exists.' }
    $env:REVIT_MCP_AUTOMATION_ROOT = $taskRoot
    $env:REVIT_MCP_AUTOMATION_SESSION = $taskPending.session
    $env:REVIT_MCP_AUTOMATION_TOKEN = $taskPending.token
}
if ([string]::IsNullOrWhiteSpace($taskRoot) -or [string]::IsNullOrWhiteSpace($env:REVIT_MCP_AUTOMATION_SESSION)) { throw 'Missing managed Revit session environment.' }
$taskSettings = Get-Content -LiteralPath (Join-Path $taskRoot 'settings.json') -Raw | ConvertFrom-Json
if (-not (Test-Path -LiteralPath $taskSettings.revitExe -PathType Leaf)) { throw 'Configured Revit 2020 executable was not found.' }
if (-not $DesktopTask) {
    Start-ScheduledTask -TaskName 'RevitMcpAutomation-2020' -ErrorAction Stop
    exit 0
}
# Keep the launcher hidden while running the CAD application in the logged-in desktop.
$taskProcess = Start-Process -FilePath $taskSettings.revitExe -WorkingDirectory (Split-Path -Parent $taskSettings.revitExe) -ArgumentList @('/language','CHS') -WindowStyle Normal -PassThru
$taskReceipt = [ordered]@{ pid = $taskProcess.Id; session = $env:REVIT_MCP_AUTOMATION_SESSION; launchedUtc = [DateTime]::UtcNow.ToString('o') }
$taskReceipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskRoot ('state\launch-' + $env:REVIT_MCP_AUTOMATION_SESSION + '.json')) -Encoding UTF8
