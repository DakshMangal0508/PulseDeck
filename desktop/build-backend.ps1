$ErrorActionPreference = 'Stop'

$desktopRoot = $PSScriptRoot
$projectRoot = Split-Path -Parent $desktopRoot
$pythonCandidates = @(
    (Join-Path $projectRoot '.venv314\Scripts\python.exe'),
    (Join-Path $projectRoot '.venv\Scripts\python.exe')
)
$python = $pythonCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$server = Join-Path $projectRoot 'backend\Server.py'
$dist = Join-Path $desktopRoot 'backend-dist'
$work = Join-Path $desktopRoot 'build'

if (-not $python) {
    throw "PulseDeck's project virtual environment was not found. Create .venv314 with Python 3.14 and install backend\requirements.txt plus PyInstaller."
}
if (-not (Test-Path -LiteralPath $server)) {
    throw "PulseDeck's backend was not found: $server"
}

$pythonVersion = & $python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
if ($LASTEXITCODE -ne 0) {
    throw "Could not read the Python version from $python"
}
$versionParts = $pythonVersion.Trim().Split('.')
if ($versionParts.Count -lt 2 -or [int]$versionParts[0] -ne 3 -or [int]$versionParts[1] -lt 10 -or [int]$versionParts[1] -gt 14) {
    throw "PulseDeck's Windows audio dependency supports Python 3.10 through 3.14. Found Python $pythonVersion at $python."
}

& $python -m PyInstaller --version | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller is not installed in $python. Install it with: $python -m pip install 'PyInstaller>=6.22,<7'"
}

& $python -m PyInstaller `
    --noconfirm `
    --clean `
    --onedir `
    --noconsole `
    --name PulseDeckHost `
    --distpath $dist `
    --workpath $work `
    --specpath $desktopRoot `
    --paths (Join-Path $projectRoot 'backend') `
    --collect-all winrt `
    --collect-all pycaw `
    --collect-all zeroconf `
    --collect-all websockets `
    --collect-all cryptography `
    --collect-all paho.mqtt `
    $server

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller failed with exit code $LASTEXITCODE"
}

Write-Output "Packaged PulseDeck backend at $(Join-Path $dist 'PulseDeckHost')"
