param([string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$resolvedRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$compilerPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compilerPath)) { $compilerPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$sourcePath = Join-Path $resolvedRoot 'desktop\SourceryOfficeLauncher.cs'
$outputPath = Join-Path $resolvedRoot 'SourceryOffice.exe'
if (-not (Test-Path -LiteralPath $sourcePath)) { throw 'Launcher source missing' }
if (-not (Test-Path -LiteralPath $compilerPath)) { throw '.NET Framework C# compiler missing' }
& $compilerPath /nologo /target:winexe /platform:anycpu /reference:System.Windows.Forms.dll "/out:$outputPath" $sourcePath
if ($LASTEXITCODE -ne 0) { throw 'SourceryOffice launcher compilation failed' }
Get-Item -LiteralPath $outputPath | Select-Object FullName, Length
