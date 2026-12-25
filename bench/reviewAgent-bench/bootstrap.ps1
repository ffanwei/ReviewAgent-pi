#requires -Version 5.1
<#
.SYNOPSIS
  Bootstrap the CRB harness on Windows.

.DESCRIPTION
  Creates .venv, installs Python deps, seeds .env, verifies and extracts the
  checked-in data bundle, then runs doctor. Optionally clones/builds review-pi
  and runs the one-PR smoke.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File bootstrap.ps1
  powershell -ExecutionPolicy Bypass -File bootstrap.ps1 -Smoke
  powershell -ExecutionPolicy Bypass -File bootstrap.ps1 -CloneReviewPi -ReviewPiRef exp/review-mode
#>
param(
  [switch]$Smoke,
  [switch]$ForceData,
  [switch]$CloneReviewPi,
  [string]$ReviewPiRoot = $env:REVIEW_PI_ROOT,
  [string]$ReviewPiRef = "main"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$env:PYTHONUTF8 = "1"

function Require-Command([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "required command not found: $Name" }
  return $cmd.Source
}

$systemPython = Require-Command "python"
Require-Command "git" | Out-Null
Require-Command "node" | Out-Null

if (-not (Test-Path ".venv")) {
  Write-Host "creating .venv ..."
  & $systemPython -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw "python -m venv failed" }
}
$venvPython = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) { throw "missing $venvPython" }

Write-Host "installing Python dependencies ..."
& $venvPython -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed" }
& $venvPython -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

$rbPkg = Join-Path $Root "vendor\reviewbench\package.json"
$rbTsx = Join-Path $Root "vendor\reviewbench\node_modules\tsx\dist\cli.mjs"
if ((Test-Path $rbPkg) -and -not (Test-Path $rbTsx)) {
  $npm = Get-Command "npm" -ErrorAction SilentlyContinue
  if ($npm) {
    Write-Host "installing ReviewBench judge dependencies (npm ci) ..."
    Push-Location (Join-Path $Root "vendor\reviewbench")
    try {
      & npm ci --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed for vendor/reviewbench" }
    } finally { Pop-Location }
  } else {
    Write-Warning "npm not found; run npm ci in vendor/reviewbench"
  }
}

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Warning "created .env from .env.example - fill REVIEWER_API_KEY / JUDGE_* before running"
}

if ($ReviewPiRoot) { $env:REVIEW_PI_ROOT = $ReviewPiRoot }

if ($CloneReviewPi) {
  $pnpm = Get-Command "pnpm" -ErrorAction SilentlyContinue
  if (-not $pnpm) { throw "pnpm not found; install pnpm or set REVIEW_PI_ROOT to an existing checkout" }
  $target = Join-Path $Root "work\review-pi"
  if (-not (Test-Path $target)) {
    Write-Host "cloning review-pi ($ReviewPiRef) ..."
    & git clone --branch $ReviewPiRef https://github.com/MustacheXb/ReviewAgent-pi.git $target
    if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
  }
  Push-Location $target
  try {
    & pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }
    & pnpm build:dist
    if ($LASTEXITCODE -ne 0) { throw "pnpm build:dist failed" }
  } finally {
    Pop-Location
  }
  $env:REVIEW_PI_ROOT = $target
  Write-Host "review-pi: $target"
}

$dataArgs = @("scripts/extract_data.py")
if ($ForceData) { $dataArgs += "--force" }
Write-Host "verifying/extracting data bundle ..."
& $venvPython -X utf8 @dataArgs
if ($LASTEXITCODE -ne 0) { throw "data extraction failed" }

Write-Host "`npreflight:"
& $venvPython -X utf8 "scripts/doctor.py"
if ($LASTEXITCODE -ne 0) {
  Write-Warning "doctor reported failures; fill .env and rerun: .venv\Scripts\python.exe scripts\doctor.py"
}

if ($Smoke) {
  Write-Host "`nrunning one-PR smoke ..."
  & $venvPython -X utf8 "scripts/smoke.py"
  if ($LASTEXITCODE -ne 0) { throw "smoke failed" }
}

Write-Host "`nbootstrap done."
