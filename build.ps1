$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = $env:CSC_PATH
if (-not $csc) {
    $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
}
$fx = $env:DOTNET_FX_DIR
if (-not $fx) {
    $fx = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
}
$webviewSrc = $env:WEBVIEW2_DIR

if (-not (Test-Path $csc)) {
    throw "csc.exe not found. Set `$env:CSC_PATH to your Roslyn or .NET Framework csc.exe path."
}
if (-not $webviewSrc -or -not (Test-Path $webviewSrc)) {
    throw "WEBVIEW2_DIR not set or not found. Set `$env:WEBVIEW2_DIR to the folder containing Microsoft.Web.WebView2.Core.dll, Microsoft.Web.WebView2.WinForms.dll, and WebView2Loader.dll."
}

$binDir = Join-Path $root "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

# Copy WebView2 runtime assemblies
$wvFiles = @(
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll"
)
foreach ($f in $wvFiles) {
    $srcPath = Join-Path $webviewSrc $f
    if (-not (Test-Path $srcPath)) {
        throw "WebView2 file not found: $srcPath"
    }
    Copy-Item $srcPath (Join-Path $binDir $f) -Force
}

# Sync www folder
$srcWww = Join-Path $root "www"
$dstWww = Join-Path $binDir "www"
if (Test-Path $dstWww) {
    Remove-Item $dstWww -Recurse -Force
}
Copy-Item $srcWww $dstWww -Recurse -Force

# Compile C# WebView2 shell
$outExe = Join-Path $binDir "NeijingClassroom.exe"
$progCs = Join-Path $root "src\Program.cs"

$args = @(
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/codepage:65001",
    "/utf8output",
    "/out:$outExe",
    "/r:$fx\System.dll",
    "/r:$fx\System.Drawing.dll",
    "/r:$fx\System.Windows.Forms.dll",
    "/r:$fx\System.Web.Extensions.dll",
    "/r:$binDir\Microsoft.Web.WebView2.Core.dll",
    "/r:$binDir\Microsoft.Web.WebView2.WinForms.dll",
    $progCs
)

& $csc @args
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

# Create fallback browser launcher
$batPath = Join-Path $binDir "备用启动_浏览器.bat"
$batContent = "@echo off`r`nstart `"`" `"%~dp0www\index.html`"`r`n"
[System.IO.File]::WriteAllText($batPath, $batContent, [System.Text.Encoding]::Default)

# Build single-file offline mobile HTML
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$html = [System.IO.File]::ReadAllText((Join-Path $srcWww "index.html"), [System.Text.Encoding]::UTF8)
$css = [System.IO.File]::ReadAllText((Join-Path $srcWww "assets\style.css"), [System.Text.Encoding]::UTF8)
$dataJs = [System.IO.File]::ReadAllText((Join-Path $srcWww "data\neijing_t1.js"), [System.Text.Encoding]::UTF8)
$appJs = [System.IO.File]::ReadAllText((Join-Path $srcWww "assets\app.js"), [System.Text.Encoding]::UTF8)

$html = $html.Replace('<link rel="stylesheet" href="assets/style.css" />', "<style>`n$css`n</style>")
$html = $html.Replace('<script src="data/neijing_t1.js"></script>', "<script>`n$dataJs`n</script>")
$html = $html.Replace('<script src="assets/app.js"></script>', "<script>`n$appJs`n</script>")

$mobileOut = Join-Path $binDir "内经一起课堂_手机版.html"
[System.IO.File]::WriteAllText($mobileOut, $html, $utf8NoBom)

Write-Output "Build succeeded: $outExe"
Write-Output "Mobile single-file bundle: $mobileOut"
