$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$jdkHome = $env:JAVA_HOME
if (-not $jdkHome -or -not (Test-Path $jdkHome)) {
    throw "JAVA_HOME not set or not found. Set `$env:JAVA_HOME to your JDK 17+ directory."
}
$jdkBin = Join-Path $jdkHome "bin"
$sdkRoot = $env:ANDROID_SDK_ROOT
if (-not $sdkRoot) { $sdkRoot = $env:ANDROID_HOME }
if (-not $sdkRoot -or -not (Test-Path $sdkRoot)) {
    throw "ANDROID_SDK_ROOT (or ANDROID_HOME) not set or not found."
}
$bt = $env:ANDROID_BUILD_TOOLS
if (-not $bt) {
    $bt = Get-ChildItem (Join-Path $sdkRoot "build-tools") -Directory | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
}
$androidJar = $env:ANDROID_JAR
if (-not $androidJar) {
    $androidJar = Get-ChildItem (Join-Path $sdkRoot "platforms") -Directory | Sort-Object Name -Descending | Select-Object -First 1 | ForEach-Object { Join-Path $_.FullName "android.jar" }
}
if (-not (Test-Path $bt)) { throw "Android build-tools not found. Set `$env:ANDROID_BUILD_TOOLS." }
if (-not (Test-Path $androidJar)) { throw "android.jar not found. Set `$env:ANDROID_JAR." }

$env:JAVA_HOME = $jdkHome
$env:PATH = "$jdkBin;$env:PATH"

$androidDir = Join-Path $root "android"
$assetsDir = Join-Path $androidDir "assets"
$wwwDir = Join-Path $root "www"
$resDir = Join-Path $androidDir "res"
$iconDir = Join-Path $resDir "mipmap-xxxhdpi"
$iconPath = Join-Path $iconDir "ic_launcher.png"
$buildDir = Join-Path $androidDir "build"
$binDir = Join-Path $root "bin"

New-Item -ItemType Directory -Force -Path $binDir | Out-Null
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null

# 1. Clean android/assets and build single inline assets/index.html (avoids Windows backslash paths in aapt2)
if (Test-Path $assetsDir) {
    Remove-Item $assetsDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$html = [System.IO.File]::ReadAllText((Join-Path $wwwDir "index.html"), [System.Text.Encoding]::UTF8)
$css = [System.IO.File]::ReadAllText((Join-Path $wwwDir "assets\style.css"), [System.Text.Encoding]::UTF8)
$dataJs = [System.IO.File]::ReadAllText((Join-Path $wwwDir "data\neijing_t1.js"), [System.Text.Encoding]::UTF8)
$appJs = [System.IO.File]::ReadAllText((Join-Path $wwwDir "assets\app.js"), [System.Text.Encoding]::UTF8)

$html = $html.Replace('<link rel="stylesheet" href="assets/style.css" />', "<style>`n$css`n</style>")
$html = $html.Replace('<script src="data/neijing_t1.js"></script>', "<script>`n$dataJs`n</script>")
$html = $html.Replace('<script src="assets/app.js"></script>', "<script>`n$appJs`n</script>")

[System.IO.File]::WriteAllText((Join-Path $assetsDir "index.html"), $html, $utf8NoBom)

# 2. Generate launcher icon if missing
if (-not (Test-Path $iconPath)) {
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap(192, 192)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $rect = New-Object System.Drawing.RectangleF(8, 8, 176, 176)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 38
    $d = $r * 2
    $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
    $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
    $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
    $path.CloseFigure()

    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 46, 111, 100))
    $g.FillPath($bgBrush, $path)

    $font = New-Object System.Drawing.Font("Microsoft YaHei UI", 86, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $g.DrawString("经", $font, [System.Drawing.Brushes]::White, $rect, $sf)

    $bmp.Save($iconPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

# 3. Clean build dir
if (Test-Path $buildDir) {
    Remove-Item $buildDir -Recurse -Force
}
$genDir = Join-Path $buildDir "gen"
$clsDir = Join-Path $buildDir "classes"
$dexDir = Join-Path $buildDir "dex"
New-Item -ItemType Directory -Force -Path $genDir, $clsDir, $dexDir | Out-Null

# 4. aapt2 compile & link
$resZip = Join-Path $buildDir "res.zip"
$unsignedApk = Join-Path $buildDir "unsigned.apk"
& "$bt\aapt2.exe" compile --dir $resDir -o $resZip
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

& "$bt\aapt2.exe" link -I $androidJar --manifest (Join-Path $androidDir "AndroidManifest.xml") -A (Join-Path $androidDir "assets") -o $unsignedApk --java $genDir $resZip
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

# 5. javac compile
$javaFiles = @(Get-ChildItem (Join-Path $androidDir "src") -Recurse -Filter "*.java" | ForEach-Object { $_.FullName })
$genFiles = @(Get-ChildItem $genDir -Recurse -Filter "*.java" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$allJava = $javaFiles + $genFiles

& "$jdkBin\javac.exe" --release 11 -encoding UTF-8 -classpath $androidJar -d $clsDir @allJava
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

# 6. d8 -> classes.dex
$classFiles = @(Get-ChildItem $clsDir -Recurse -Filter "*.class" | ForEach-Object { $_.FullName })
& "$bt\d8.bat" --lib $androidJar --output $dexDir @classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

# 7. Package dex into unsigned.apk
& "$jdkBin\jar.exe" uf $unsignedApk -C $dexDir classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar uf failed" }

# 8. zipalign
$alignedApk = Join-Path $buildDir "aligned.apk"
& "$bt\zipalign.exe" -f -p 4 $unsignedApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

# 9. Keystore & apksigner
$keystore = Join-Path $androidDir "debug.keystore"
if (-not (Test-Path $keystore)) {
    & "$jdkBin\keytool.exe" -genkeypair -v -keystore $keystore -alias neijing -keyalg RSA -keysize 2048 -validity 10000 -storepass android -keypass android -dname "CN=NeijingClassroom, O=TCM, C=CN"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

$outApk = Join-Path $binDir "内经一起课堂.apk"
& "$bt\apksigner.bat" sign --min-sdk-version 24 --ks $keystore --ks-key-alias neijing --ks-pass pass:android --key-pass pass:android --out $outApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

& "$bt\apksigner.bat" verify --verbose $outApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

Write-Output "APK build succeeded: $outApk"
