<#
.SYNOPSIS
  Install `why` and integrate it directly as `git why` on Windows.
.DESCRIPTION
  Checks Node.js 20+ and Git, installs `why` and `git-why` wrappers into
  %LOCALAPPDATA%\why, adds that folder to your user PATH, and configures
  `git config --global alias.why`.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "why"),
  [switch]$SkipGui
)

$ErrorActionPreference = "Stop"

Write-Host "Installing why (Git-linked AI provenance)..." -ForegroundColor Cyan

# Check Node.js 20+
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw "Node.js 20+ is required. Install it from https://nodejs.org/ and re-run."
}
$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 20) {
  throw "Node.js 20+ is required (found v$nodeMajor)."
}

# Check Git
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "Git is required. Install it from https://git-scm.com/ and re-run."
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$binDir = Join-Path $InstallDir "bin"
New-Item -ItemType Directory -Force -Path $InstallDir, $binDir | Out-Null

# Copy minimal CLI runtime
Copy-Item -Force -Recurse (Join-Path $repoRoot "src") $InstallDir
Copy-Item -Force -Recurse (Join-Path $repoRoot "bin") $InstallDir
Copy-Item -Force (Join-Path $repoRoot "package.json") $InstallDir

$whyCmd = "@echo off`r`nnode `"%~dp0bin\why.js`" %*`r`n"
$gitWhyCmd = "@echo off`r`nnode `"%~dp0bin\git-why.js`" %*`r`n"
Set-Content -Path (Join-Path $InstallDir "why.cmd") -Value $whyCmd -Encoding ASCII
Set-Content -Path (Join-Path $InstallDir "git-why.cmd") -Value $gitWhyCmd -Encoding ASCII

# Add InstallDir to user PATH (idempotent)
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $userPath) { $userPath = "" }
if ($userPath.Split(";") -notcontains $InstallDir) {
  $newPath = if ($userPath.Trim()) { "$userPath;$InstallDir" } else { $InstallDir }
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  Write-Host "Added $InstallDir to your user PATH (open a new terminal to use directly)." -ForegroundColor Yellow
}

# Register native Git alias so `git why ...` works everywhere
git config --global alias.why "!node `"$($InstallDir.Replace('\','/'))/bin/why.js`""

Write-Host ""
Write-Host "Installed successfully!" -ForegroundColor Green
Write-Host "  why --help"
Write-Host "  git why --help"
Write-Host "  git why init"
Write-Host "  git why hooks install"
if (-not $SkipGui) {
  Write-Host ""
  Write-Host "Desktop GUI releases:" -ForegroundColor Cyan
  Write-Host "  https://github.com/sachinbr1305/why/releases"
}
