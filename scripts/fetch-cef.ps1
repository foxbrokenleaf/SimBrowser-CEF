<#
.SYNOPSIS
  Downloads and installs the pinned CEF binary distribution used by SimBrowser.

.DESCRIPTION
  The archive is downloaded to a temporary directory, verified with SHA1,
  extracted, and moved into third_party\cef. The temporary download and
  extraction directories are always removed afterwards. If third_party\cef
  already contains a valid distribution, no download is performed.
#>
[CmdletBinding()]
param(
  [string]$Destination = '',
  [string]$ArchivePath = '',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$CefUrl = 'https://cef-builds.spotifycdn.com/cef_binary_156.0.34%2Bg69a489b%2Bchromium-156.0.8078.129_windows64_minimal.tar.xz'
$CefSha1 = 'e349d652bb2762df551f9b67535475ec89947841'
$CefFileName = 'cef_binary_156.0.34+g69a489b+chromium-156.0.8078.129_windows64_minimal.tar.xz'

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Destination) {
  $Destination = Join-Path $RepoRoot 'third_party\cef'
}
$Destination = [IO.Path]::GetFullPath($Destination)

if (-not $ArchivePath) {
  $ArchivePath = $env:SIM_BROWSER_CEF_ARCHIVE
}
if ($ArchivePath) {
  $ArchivePath = [IO.Path]::GetFullPath($ArchivePath)
}

function Test-CefRoot {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return $false }
  $required = @(
    'cmake\cef_variables.cmake',
    'include\cef_version.h',
    'libcef_dll\CMakeLists.txt',
    'Release\libcef.lib',
    'Release\libcef.dll'
  )
  foreach ($relative in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $Path $relative) -PathType Leaf)) {
      return $false
    }
  }
  return $true
}

function Invoke-Download {
  param([string]$Url, [string]$Output)
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    Write-Host "Downloading CEF with curl..."
    & $curl.Source --location --fail --retry 3 --retry-delay 2 --progress-bar --output $Output $Url
    if ($LASTEXITCODE -ne 0) {
      throw "CEF download failed (curl exit code $LASTEXITCODE)."
    }
    return
  }

  Write-Host "Downloading CEF with Invoke-WebRequest..."
  try {
    [Net.ServicePointManager]::SecurityProtocol =
      [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch {
    # Newer runtimes do not need (and may reject) this setting.
  }
  Invoke-WebRequest -Uri $Url -OutFile $Output -UseBasicParsing
}

$tempRoot = $null
$exitCode = 0
$existingValid = Test-CefRoot -Path $Destination
try {
  if (-not $Force -and $existingValid) {
    Write-Host "Using existing CEF at $Destination"
  } else {
  $tempBase = Join-Path $RepoRoot 'build\.tmp'
  $tempRoot = Join-Path $tempBase ('cef-' + [Guid]::NewGuid().ToString('N'))
  $extractDir = Join-Path $tempRoot 'extract'
  New-Item -ItemType Directory -Force -Path $extractDir | Out-Null

  $archive = $ArchivePath
  if ($archive) {
    if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
      throw "The CEF archive supplied with SIM_BROWSER_CEF_ARCHIVE does not exist: $archive"
    }
    Write-Host "Using local CEF archive: $archive"
  } else {
    $archive = Join-Path $tempRoot $CefFileName
    Invoke-Download -Url $CefUrl -Output $archive
  }

  $actualSha1 = (Get-FileHash -LiteralPath $archive -Algorithm SHA1).Hash
  if ($actualSha1 -ne $CefSha1.ToUpperInvariant()) {
    throw "CEF archive SHA1 mismatch. Expected $CefSha1, got $actualSha1."
  }

  $tar = Get-Command tar.exe -ErrorAction SilentlyContinue
  if (-not $tar) {
    $tar = Get-Command tar -ErrorAction SilentlyContinue
  }
  if (-not $tar) {
    throw "tar.exe was not found. Windows 10 1803+ includes it; alternatively extract the archive manually and set CEF_ROOT."
  }
  Write-Host "Extracting CEF archive..."
  & $tar.Source -xf $archive -C $extractDir
  if ($LASTEXITCODE -ne 0) {
    throw "CEF archive extraction failed (tar exit code $LASTEXITCODE)."
  }

  $sourceRoot = $null
  if (Test-CefRoot -Path $extractDir) {
    $sourceRoot = $extractDir
  } else {
    $candidates = @(Get-ChildItem -LiteralPath $extractDir -Directory |
      Where-Object { Test-CefRoot -Path $_.FullName })
    if ($candidates.Count -ne 1) {
      throw "Could not identify the extracted CEF directory."
    }
    $sourceRoot = $candidates[0].FullName
  }

  $destinationParent = Split-Path -Parent $Destination
  if ($destinationParent) {
    New-Item -ItemType Directory -Force -Path $destinationParent | Out-Null
  }

  $backup = $null
  if (Test-Path -LiteralPath $Destination) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "${Destination}.old-$stamp"
    if (Test-Path -LiteralPath $backup) {
      $backup = "${backup}-" + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    }
    Move-Item -LiteralPath $Destination -Destination $backup
  }

  try {
    Move-Item -LiteralPath $sourceRoot -Destination $Destination
  } catch {
    if ($backup -and -not (Test-Path -LiteralPath $Destination)) {
      Move-Item -LiteralPath $backup -Destination $Destination -ErrorAction SilentlyContinue
    }
    throw
  }

  if ($backup) {
    if ($existingValid) {
      Write-Host "Previous CEF directory kept at $backup"
    } else {
      Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  if (-not (Test-CefRoot -Path $Destination)) {
    throw "CEF installation validation failed at $Destination."
  }
  Write-Host "CEF is ready at $Destination"
  }
}
catch {
  $exitCode = 1
  Write-Host ""
  Write-Host ("CEF setup failed: " + $_.Exception.Message) -ForegroundColor Red
}
finally {
  if ($tempRoot -and (Test-Path -LiteralPath $tempRoot)) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
  $tempBase = Join-Path $RepoRoot 'build\.tmp'
  if (Test-Path -LiteralPath $tempBase) {
    $remaining = @(Get-ChildItem -LiteralPath $tempBase -Force)
    if ($remaining.Count -eq 0) {
      Remove-Item -LiteralPath $tempBase -Force -ErrorAction SilentlyContinue
    }
  }
}
exit $exitCode
