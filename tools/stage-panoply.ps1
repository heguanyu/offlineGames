# Called by Panoply's deploy script, after its own staging. No cloud mutations.
param([Parameter(Mandatory = $true)][string]$Destination)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$expected = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $root) 'panoply\_deploy\offline-games'))
if ([IO.Path]::GetFullPath($Destination) -ne $expected) { throw "Games must be staged at $expected" }

foreach ($tool in @('pack-voice.js', 'build-asset-manifest.mjs', 'gen-subhub.js')) {
  node (Join-Path $PSScriptRoot $tool)
  if ($LASTEXITCODE) { throw "$tool failed" }
}
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
# Explicit publish list: never ship local data, dependencies, tools, tests, or recordings.
foreach ($folder in @('games', 'icons', 'shared', 'mj', 'fileshare', 'server')) {
  robocopy (Join-Path $root $folder) (Join-Path $Destination $folder) /E /NFL /NDL /NJH /NJS /NP `
    /XD node_modules data /XF *.db *.db-journal *.legacy.bak scores.json | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "staging $folder failed with code $LASTEXITCODE" }
}
Get-ChildItem -LiteralPath $root -File | Where-Object {
  $_.Name -in @('index.html', 'app-nav.js', 'manifest.webmanifest', 'assets.json', 'sw.js') -or $_.Name -like 'sw-*.js'
} | Copy-Item -Destination $Destination
