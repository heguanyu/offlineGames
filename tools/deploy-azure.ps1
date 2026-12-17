# Offline Games is part of Panoply's deployment. Never publish this repository over Panoply's root.
# -PrepareOnly builds the combined archive without changing Azure.
param([switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$panoplyDeploy = Join-Path (Split-Path -Parent $root) 'panoply/tools/deploy-azure.ps1'
if (-not (Test-Path -LiteralPath $panoplyDeploy)) { throw 'The sibling panoply checkout is required for deployment.' }
& $panoplyDeploy -SkipDesktop -SkipAgent -PrepareOnly:$PrepareOnly
