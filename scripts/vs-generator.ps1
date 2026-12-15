[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) {
  Write-Error "vswhere.exe was not found. Install Visual Studio Build Tools (C++ workload, x64)."
  exit 1
}

$installationVersion = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationVersion 2>$null
if (-not $installationVersion) {
  Write-Error "No Visual Studio installation with the MSVC x64 toolchain was found."
  exit 1
}
$major = ($installationVersion | Select-Object -First 1).Split('.')[0]
switch ($major) {
  '17' { Write-Output 'Visual Studio 17 2022' }
  '16' { Write-Output 'Visual Studio 16 2019' }
  '15' { Write-Output 'Visual Studio 15 2017' }
  default {
    Write-Error "Unsupported Visual Studio major version: $major"
    exit 1
  }
}
