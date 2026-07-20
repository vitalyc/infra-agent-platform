# Build injecto-helpers.zip into commands/win/ (or repo commands/)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$scripts = Join-Path $here "scripts"
$repoRoot = Resolve-Path (Join-Path $here "..\..")
$outDir = Join-Path $repoRoot "commands\win"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$zip = Join-Path $outDir "injecto-helpers.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($scripts, $zip)
Write-Host "Wrote $zip"
