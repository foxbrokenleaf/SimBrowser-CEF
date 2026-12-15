<#
.SYNOPSIS
  One-click build script for SimBrowser (C++/CEF).

.DESCRIPTION
  Downloads and verifies the pinned CEF binary distribution if it is missing,
  configures the project with CMake, builds the Release configuration, and
  optionally installs a self-contained distribution into dist\. Temporary
  download/extraction directories are removed by fetch-cef.ps1.
#>
[CmdletBinding()]
param(
  [switch]$Clean,
  [switch]$ForceDeps,
  [switch]$NoInstall,
  [switch]$DepsOnly,
  [string]$BuildDir = '',
  [string]$DistDir = ''
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Resolve-RepoPath {
  param([string]$Value)
  if ([IO.Path]::IsPathRooted($Value)) {
    return [IO.Path]::GetFullPath($Value)
  }
  return [IO.Path]::GetFullPath((Join-Path $RepoRoot $Value))
}

if (-not $BuildDir) { $BuildDir = 'build\cmake' }
if (-not $DistDir) { $DistDir = 'dist' }
$BuildDir = Resolve-RepoPath $BuildDir
$DistDir = Resolve-RepoPath $DistDir

function Find-CMake {
  $command = Get-Command cmake.exe -ErrorAction SilentlyContinue
  if (-not $command) {
    $command = Get-Command cmake -ErrorAction SilentlyContinue
  }
  if ($command) { return $command.Source }

  $candidates = @()
  if ($env:ProgramFiles) {
    $candidates += (Join-Path $env:ProgramFiles 'CMake\bin\cmake.exe')
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'CMake\bin\cmake.exe')
  }
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (Test-Path -LiteralPath $vswhere) {
    $vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
    if ($vsPath) {
      $candidates += (Join-Path $vsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe')
    }
  }
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      return $candidate
    }
  }
  return $null
}

function Invoke-Checked {
  param([string]$Tool, [string[]]$Arguments)
  Write-Host ("> " + $Tool + " " + ($Arguments -join ' '))
  & $Tool @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed with exit code $LASTEXITCODE`: $Tool"
  }
}

$exitCode = 0
try {
  Write-Host "=== SimBrowser C++/CEF build ===" -ForegroundColor Cyan

  if ($DepsOnly) {
    $fetchScript = Join-Path $PSScriptRoot 'fetch-cef.ps1'
    if ($ForceDeps) {
      & $fetchScript -Force
    } else {
      & $fetchScript
    }
    if ($LASTEXITCODE -ne 0) {
      throw "CEF dependency setup failed."
    }
    Write-Host "Dependencies are ready."
    exit 0
  }

  $cmake = Find-CMake
  if (-not $cmake) {
    throw "CMake 3.21 or newer was not found. Install CMake and add it to PATH."
  }

  $generatorScript = Join-Path $PSScriptRoot 'vs-generator.ps1'
  $generator = & $generatorScript
  $generator = @($generator | Where-Object { $_ })[0]
  if (-not $generator) {
    throw "A Visual Studio installation with the MSVC x64 toolchain was not found. Install Visual Studio Build Tools with the C++ workload."
  }
  $generator = ([string]$generator).Trim()
  Write-Host "CMake: $cmake"
  Write-Host "Generator: $generator"

  if ($Clean -and (Test-Path -LiteralPath $BuildDir)) {
    $repoPrefix = $RepoRoot.TrimEnd('\') + '\'
    $sameAsRepo = $BuildDir.TrimEnd('\').Equals($RepoRoot.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
    if ($sameAsRepo -or -not ($BuildDir + '\').StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw "Refusing to clean a build directory outside the project: $BuildDir"
    }
    Write-Host "Removing build directory: $BuildDir"
    Remove-Item -LiteralPath $BuildDir -Recurse -Force
  }

  $cachePath = Join-Path $BuildDir 'CMakeCache.txt'
  if (Test-Path -LiteralPath $cachePath) {
    $existingGenerator = Select-String -LiteralPath $cachePath -Pattern '^CMAKE_GENERATOR:INTERNAL=(.+)$' |
      Select-Object -First 1
    if ($existingGenerator) {
      $configured = $existingGenerator.Matches[0].Groups[1].Value.Trim()
      if ($configured -ne $generator) {
        throw "The existing build directory uses '$configured', but this script selected '$generator'. Re-run with -Clean."
      }
    }
  }

  $fetchScript = Join-Path $PSScriptRoot 'fetch-cef.ps1'
  if ($ForceDeps) {
    & $fetchScript -Force
  } else {
    & $fetchScript
  }
  if ($LASTEXITCODE -ne 0) {
    throw "CEF dependency setup failed."
  }

  if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot 'third_party\cef\cmake\cef_variables.cmake'))) {
    throw "CEF is still missing at third_party\cef."
  }

  Invoke-Checked -Tool $cmake -Arguments @(
    '-S', $RepoRoot,
    '-B', $BuildDir,
    '-G', $generator,
    '-A', 'x64',
    '-DUSE_SANDBOX=OFF'
  )

  Invoke-Checked -Tool $cmake -Arguments @(
    '--build', $BuildDir,
    '--config', 'Release',
    '--parallel'
  )

  if (-not $NoInstall) {
    New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
    Invoke-Checked -Tool $cmake -Arguments @(
      '--install', $BuildDir,
      '--prefix', $DistDir,
      '--config', 'Release'
    )
  }

  Write-Host ""
  Write-Host "Build completed successfully." -ForegroundColor Green
  if ($NoInstall) {
    $candidates = @(
      (Join-Path $BuildDir 'bin\SimBrowser.exe'),
      (Join-Path $BuildDir 'bin\Release\SimBrowser.exe')
    )
    $builtExe = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if ($builtExe) {
      Write-Host "Executable: $builtExe"
    } else {
      Write-Host "Executable built under: $BuildDir"
    }
  } else {
    $exePath = Join-Path $DistDir 'SimBrowser.exe'
    if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
      throw "The build finished, but $exePath was not found."
    }
    Write-Host "Ready to run: $exePath"
    Write-Host "Session logs are written to the logs folder next to the executable by default."
  }
}
catch {
  $exitCode = 1
  Write-Host ""
  Write-Host ("BUILD FAILED: " + $_.Exception.Message) -ForegroundColor Red
}
exit $exitCode
