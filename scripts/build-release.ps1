param(
    [string]$Version = "1.1.0",
    [string]$OutDir = ".runtime/release",
    [switch]$SkipWeb,
    [switch]$SkipWasm
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Push-Location $RepoRoot

try {
    if (-not $SkipWeb) {
        Write-Host "==> Building Vite SPA (web/out)..."
        pnpm -C web build
        if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
    }

    if (-not $SkipWasm) {
        Write-Host "==> Building WASM example plugin..."
        Push-Location "examples/plugins/tag-translator-wasm"
        try {
            $env:GOOS = "wasip1"
            $env:GOARCH = "wasm"
            $env:CGO_ENABLED = "0"
            go build -o plugin.wasm .
            if ($LASTEXITCODE -ne 0) { throw "wasm build failed" }
        } finally {
            Pop-Location
        }
    }

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $Targets = @(
        @{ OS = "windows"; Arch = "amd64"; Ext = ".exe" },
        @{ OS = "windows"; Arch = "arm64"; Ext = ".exe" },
        @{ OS = "linux";   Arch = "amd64"; Ext = "" },
        @{ OS = "linux";   Arch = "arm64"; Ext = "" },
        @{ OS = "darwin";  Arch = "amd64"; Ext = "" },
        @{ OS = "darwin";  Arch = "arm64"; Ext = "" }
    )

    $AppVersion = $Version.TrimStart('v', 'V')
    $ChecksumLines = @()
    foreach ($t in $Targets) {
        $Name = "nyagallery-$Version-$($t.OS)-$($t.Arch)$($t.Ext)"
        $Dest = Join-Path $OutDir $Name
        Write-Host "==> Building $Name (CGO_ENABLED=0, -tags embed_web)..."
        $env:CGO_ENABLED = "0"
        $env:GOOS = $t.OS
        $env:GOARCH = $t.Arch
        go build -tags embed_web -trimpath -ldflags="-s -w -X main.appCLIVersion=$AppVersion" -o $Dest ./cmd/nyagallery
        if ($LASTEXITCODE -ne 0) { throw "go build failed for $($t.OS)/$($t.Arch)" }
        $Hash = (Get-FileHash -Algorithm SHA256 $Dest).Hash.ToLowerInvariant()
        $ChecksumLines += "$Hash  $Name"
    }

    $ChecksumFile = Join-Path $OutDir "SHA256SUMS.txt"
    Set-Content -Path $ChecksumFile -Value ($ChecksumLines -join "`n") -Encoding UTF8
    Write-Host "==> Release binaries written to $OutDir"
} finally {
    Remove-Item Env:GOOS -ErrorAction SilentlyContinue
    Remove-Item Env:GOARCH -ErrorAction SilentlyContinue
    Pop-Location
}
