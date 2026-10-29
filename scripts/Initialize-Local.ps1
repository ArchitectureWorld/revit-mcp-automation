param(
    [string]$RevitExe = 'C:\Program Files\Autodesk\Revit 2020\Revit.exe',
    [string]$PluginDll = (Join-Path $env:APPDATA 'Autodesk\Revit\Addins\2020\revit_mcp_plugin\RevitMCPPlugin.dll'),
    [string]$NodeExe = 'node.exe'
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskSettingsPath = Join-Path $taskRoot 'settings.json'
if (Test-Path -LiteralPath $taskSettingsPath) { throw 'settings.json already exists. Review it instead of overwriting local settings.' }
foreach ($taskFile in @($RevitExe, $PluginDll)) {
    if (-not [IO.Path]::IsPathRooted($taskFile) -or -not (Test-Path -LiteralPath $taskFile -PathType Leaf)) { throw ('Required absolute file path not found: ' + $taskFile) }
}
$taskNode = (Get-Command $NodeExe -ErrorAction Stop).Source
$taskVersion = & $taskNode --version
if ($LASTEXITCODE -ne 0 -or $taskVersion -notmatch '^v24\.') { throw 'Use Node.js 24 x64 to match the verified SQLite native dependency.' }
$taskArchitecture = & $taskNode -p process.arch
if ($LASTEXITCODE -ne 0 -or $taskArchitecture -ne 'x64') { throw 'The runtime must be Windows x64 Node.js.' }
foreach ($taskDir in @('runtime','evidence','backups')) {
    New-Item -ItemType Directory -Path (Join-Path $taskRoot $taskDir) -Force | Out-Null
}
$taskRuntime = Join-Path $taskRoot 'runtime\node.exe'
if ([IO.Path]::GetFullPath($taskNode) -ne [IO.Path]::GetFullPath($taskRuntime)) { Copy-Item -LiteralPath $taskNode -Destination $taskRuntime -Force }
$taskSettings = [ordered]@{ revitExe=$RevitExe; pluginDll=$PluginDll; startupTimeoutMs=300000; commandTimeoutMs=120000 }
[IO.File]::WriteAllText($taskSettingsPath, ($taskSettings | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
Write-Output 'Created local settings and private Node runtime. No Revit instance, add-in registration, task or MCP configuration was changed.'
