param([string]$PythonExe = 'python.exe')
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
if (Test-Path -LiteralPath (Join-Path $taskRoot 'backups\revit-section-before.toml')) {
    & $PythonExe (Join-Path $PSScriptRoot 'Configure-Codex.py') restore
    if ($LASTEXITCODE -ne 0) { throw 'Codex configuration restore failed.' }
}
$taskManifest = Join-Path $env:APPDATA 'Autodesk\Revit\Addins\2020\zz.RevitMcpAutomation.addin'
if (Test-Path -LiteralPath $taskManifest) {
    $taskXml = [xml](Get-Content -LiteralPath $taskManifest -Raw)
    if ($taskXml.RevitAddIns.AddIn.AddInId -ne 'A1A095C2-0035-4B4B-9BEA-E29E45C24CBF') { throw 'Manifest belongs to another integration.' }
    Remove-Item -LiteralPath $taskManifest
}
$taskScheduled = Get-ScheduledTask -TaskName 'RevitMcpAutomation-2020' -ErrorAction SilentlyContinue
if ($taskScheduled) {
    if ($taskScheduled.Description -ne ('On-demand Revit MCP worker; owner directory: ' + $taskRoot)) { throw 'Scheduled task belongs to another integration.' }
    Unregister-ScheduledTask -TaskName 'RevitMcpAutomation-2020' -Confirm:$false
}
Write-Output 'Automation disabled for future connections and Revit starts. Running Revit instances were not closed; loaded add-ins unload when those instances exit normally.'
