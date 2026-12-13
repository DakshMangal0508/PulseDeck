$ErrorActionPreference = 'Stop'

$mobileRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$repoRoot = Resolve-Path (Join-Path $mobileRoot '..')
$frontendRoot = Join-Path $repoRoot 'frontend'
$mobileWebBuild = Join-Path $mobileRoot '.web-build'
$mobileWebAssets = Join-Path $mobileRoot 'assets\web'

Push-Location $frontendRoot
try {
    npm run build -- --base=./ --outDir $mobileWebBuild --emptyOutDir
    if ($LASTEXITCODE -ne 0) {
        throw 'The PulseDeck web dashboard build failed.'
    }
}
finally {
    Pop-Location
}

New-Item -ItemType Directory -Path $mobileWebAssets -Force | Out-Null
if (Test-Path (Join-Path $mobileWebAssets 'assets')) {
    Remove-Item -LiteralPath (Join-Path $mobileWebAssets 'assets') -Recurse -Force
}
Copy-Item -Path (Join-Path $mobileWebBuild '*') -Destination $mobileWebAssets -Recurse -Force

$mobileIndex = Join-Path $mobileWebAssets 'index.html'
$html = [System.IO.File]::ReadAllText($mobileIndex)
$html = $html -replace "connect-src[^;]*;", "connect-src 'self' http: https: ws: wss:;"
[System.IO.File]::WriteAllText($mobileIndex, $html, [System.Text.UTF8Encoding]::new($false))

Write-Output "Bundled the PulseDeck dashboard into $mobileWebAssets"
