param(
    [string]$CompilerPath,
    [string]$FrameworkPath = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskOutput = Join-Path $taskRoot 'addin\1.2.0'
New-Item -ItemType Directory -Path $taskOutput -Force | Out-Null
$taskSettings = Get-Content -LiteralPath (Join-Path $taskRoot 'settings.json') -Raw | ConvertFrom-Json
$taskPlugin = Split-Path -Parent $taskSettings.pluginDll
$taskRevit = Split-Path -Parent $taskSettings.revitExe
$taskCompiler = $CompilerPath
if (-not $taskCompiler) {
    $taskSdk = @(& dotnet --list-sdks) | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0 -or $taskSdk -notmatch '^([^ ]+) \[(.+)\]$') { throw 'Install a .NET SDK or pass -CompilerPath pointing to Roslyn csc.dll.' }
    $taskCompiler = Join-Path $Matches[2] ($Matches[1] + '\Roslyn\bincore\csc.dll')
}
$taskFramework = $FrameworkPath
foreach ($taskReference in @($taskCompiler, (Join-Path $taskFramework 'mscorlib.dll'), (Join-Path $taskRevit 'RevitAPI.dll'), (Join-Path $taskRevit 'RevitAPIUI.dll'), (Join-Path $taskPlugin 'Newtonsoft.Json.dll'))) {
    if (-not (Test-Path -LiteralPath $taskReference -PathType Leaf)) { throw ('Build prerequisite not found: ' + $taskReference) }
}
& dotnet $taskCompiler /nologo /target:library /platform:x64 /optimize+ /nostdlib+ /langversion:latest /out:"$taskOutput\RevitMcpAutomation.dll" /reference:"$taskFramework\mscorlib.dll" /reference:"$taskFramework\System.dll" /reference:"$taskFramework\System.Core.dll" /reference:"$taskFramework\System.Xml.dll" /reference:"$taskFramework\WindowsBase.dll" /reference:"$taskRevit\RevitAPI.dll" /reference:"$taskRevit\RevitAPIUI.dll" /reference:"$taskPlugin\Newtonsoft.Json.dll" (Join-Path $taskRoot 'src\AutomationHost.cs') (Join-Path $taskRoot 'src\DialogPolicy.cs') (Join-Path $taskRoot 'src\WorkSelection.cs') (Join-Path $taskRoot 'src\SelectionPolicy.cs')
if ($LASTEXITCODE -ne 0) { throw 'Revit automation host compilation failed.' }
Copy-Item -LiteralPath (Join-Path $taskPlugin 'Newtonsoft.Json.dll') -Destination $taskOutput -Force
Get-Item -LiteralPath (Join-Path $taskOutput 'RevitMcpAutomation.dll') | Select-Object FullName,Length
