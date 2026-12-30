$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskAssembly = Join-Path $taskRoot 'addin\1.2.0\RevitMcpAutomation.dll'
if (-not (Test-Path -LiteralPath $taskAssembly -PathType Leaf)) { throw 'Build the automation host before installing it.' }
$taskAddins = Join-Path $env:APPDATA 'Autodesk\Revit\Addins\2020'
$taskManifest = Join-Path $taskAddins 'zz.RevitMcpAutomation.addin'
$taskXmlPath = [System.Security.SecurityElement]::Escape($taskAssembly)
$taskXml = @"
<?xml version="1.0" encoding="utf-8"?>
<RevitAddIns>
  <AddIn Type="Application">
    <Name>Revit MCP Automation</Name>
    <Assembly>$taskXmlPath</Assembly>
    <AddInId>A1A095C2-0035-4B4B-9BEA-E29E45C24CBF</AddInId>
    <FullClassName>RevitMcpAutomation.AutomationHost</FullClassName>
    <VendorId>RMCA</VendorId>
    <VendorDescription>Local isolated MCP automation for Revit 2020</VendorDescription>
  </AddIn>
</RevitAddIns>
"@
if (Test-Path -LiteralPath $taskManifest) {
  $taskExisting = [xml](Get-Content -LiteralPath $taskManifest -Raw)
  if ($taskExisting.RevitAddIns.AddIn.AddInId -ne 'A1A095C2-0035-4B4B-9BEA-E29E45C24CBF' -or $taskExisting.RevitAddIns.AddIn.FullClassName -ne 'RevitMcpAutomation.AutomationHost') { throw 'A different automation manifest already exists; refusing to overwrite it.' }
  [IO.File]::WriteAllText($taskManifest,$taskXml,(New-Object Text.UTF8Encoding($false)))
} else { [IO.File]::WriteAllText($taskManifest,$taskXml,(New-Object Text.UTF8Encoding($false))) }
Write-Output ('Added manifest for future Revit starts: ' + $taskManifest)
