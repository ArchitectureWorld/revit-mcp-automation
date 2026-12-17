$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskOutput = Join-Path $taskRoot 'evidence\policy-tests'
New-Item -ItemType Directory -Path $taskOutput -Force | Out-Null
$taskCompiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $taskCompiler -PathType Leaf)) { throw 'The Windows .NET Framework C# compiler is required.' }
$taskExe = Join-Path $taskOutput 'SelectionPolicyTests.exe'
& $taskCompiler /nologo /target:exe /out:"$taskExe" (Join-Path $taskRoot 'src\SelectionPolicy.cs') (Join-Path $taskRoot 'scripts\SelectionPolicyTests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Selection policy test compilation failed.' }
& $taskExe
if ($LASTEXITCODE -ne 0) { throw 'Selection policy tests failed.' }
