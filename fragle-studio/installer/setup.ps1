# Fragle Studio one-click installer (embedded in "Fragle Studio Setup.cmd").
# Installs everything into %LOCALAPPDATA%\FragleStudio, with no admin rights and nothing system-wide:
# a private Python (via uv), portable Node.js, portable ffmpeg, the renderer's browser and Bella's voice.
# Running it again updates the app and keeps your videos.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Host.UI.RawUI.WindowTitle = 'Fragle Studio setup'

$D     = Join-Path $env:LOCALAPPDATA 'FragleStudio'
$App   = Join-Path $D 'app'
$Tools = Join-Path $D 'tools'
$Venv  = Join-Path $D 'venv'
$Tmp   = Join-Path $D 'download'
New-Item -ItemType Directory -Force -Path $D, $App, $Tools, $Tmp | Out-Null

$script:n = 0
function Step($msg) { $script:n++; Write-Host ''; Write-Host "  [$script:n/7] $msg" -ForegroundColor Cyan }
function Get-File($url, $out) {
    & curl.exe -L --fail --retry 3 --progress-bar -o $out $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
}
function Expand-Zip($zip, $dest) {
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force
}

Write-Host ''
Write-Host '  Fragle Studio setup' -ForegroundColor White
Write-Host '  This takes about 5-10 minutes the first time. Leave this window open.' -ForegroundColor Gray

try {
    # Close a running copy first so its files can be replaced
    try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8790/api/quit' -TimeoutSec 2 | Out-Null; Start-Sleep -Seconds 2 } catch {}

    # 1. App files (embedded in the .cmd)
    Step 'Unpacking the app'
    $raw = [IO.File]::ReadAllText($env:FRAGLE_SELF)
    $b64 = ($raw -split ('#ZIP' + '-DATA#'))[1]
    $zip = Join-Path $Tmp 'app.zip'
    [IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String(($b64 -replace '\s', '')))
    $stage = Join-Path $Tmp 'app'
    Expand-Zip $zip $stage
    # app code: replaced; videos: only ones you don't have yet are added (keeps your 'posted' marks)
    & robocopy $stage $App /E /XD (Join-Path $stage 'library') /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Could not copy the app files.' }
    New-Item -ItemType Directory -Force -Path (Join-Path $App 'library') | Out-Null
    Get-ChildItem -Directory (Join-Path $stage 'library') | ForEach-Object {
        $dest = Join-Path (Join-Path $App 'library') $_.Name
        if (-not (Test-Path (Join-Path $dest 'reel.json')) -or $_.Name -eq '_img') {
            & robocopy $_.FullName $dest /E /NFL /NDL /NJH /NJS /NP | Out-Null
        }
    }
    $global:LASTEXITCODE = 0

    # 2. Python (private copy, managed by uv)
    Step 'Installing Python'
    $uv = Join-Path $Tools 'uv\uv.exe'
    if (-not (Test-Path $uv)) {
        Get-File 'https://github.com/astral-sh/uv/releases/download/0.5.11/uv-x86_64-pc-windows-msvc.zip' (Join-Path $Tmp 'uv.zip')
        Expand-Zip (Join-Path $Tmp 'uv.zip') (Join-Path $Tools 'uv')
    }
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $Tools 'python'
    $env:UV_CACHE_DIR = Join-Path $D 'cache'
    if (-not (Test-Path (Join-Path $Venv 'Scripts\python.exe'))) {
        & $uv venv --python 3.12 --quiet $Venv
        if ($LASTEXITCODE -ne 0) { throw 'Could not set up Python.' }
    }
    $py  = Join-Path $Venv 'Scripts\python.exe'
    $pyw = Join-Path $Venv 'Scripts\pythonw.exe'

    # 3. Python packages (voice)
    Step 'Installing the voice engine'
    & $uv pip install --python $py --quiet -r (Join-Path $App 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the voice packages.' }

    # 4. ffmpeg (portable)
    Step 'Installing ffmpeg'
    $ffBin = Join-Path $Tools 'ffmpeg\bin'
    if (-not (Test-Path (Join-Path $ffBin 'ffmpeg.exe'))) {
        Get-File 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' (Join-Path $Tmp 'ffmpeg.zip')
        Expand-Zip (Join-Path $Tmp 'ffmpeg.zip') (Join-Path $Tmp 'ffmpeg')
        $exe = Get-ChildItem -Recurse -Filter ffmpeg.exe (Join-Path $Tmp 'ffmpeg') | Select-Object -First 1
        New-Item -ItemType Directory -Force -Path $ffBin | Out-Null
        Copy-Item (Join-Path $exe.DirectoryName '*') $ffBin -Force
        Remove-Item -Recurse -Force (Join-Path $Tmp 'ffmpeg')
    }

    # 5. Node.js (portable) + the renderer
    Step 'Installing the video renderer'
    $nodeDir = Join-Path $Tools 'node'
    if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) {
        $nv = 'v20.18.1'
        Get-File "https://nodejs.org/dist/$nv/node-$nv-win-x64.zip" (Join-Path $Tmp 'node.zip')
        Expand-Zip (Join-Path $Tmp 'node.zip') (Join-Path $Tmp 'node')
        if (Test-Path $nodeDir) { Remove-Item -Recurse -Force $nodeDir }
        Move-Item (Join-Path $Tmp "node\node-$nv-win-x64") $nodeDir
        Remove-Item -Recurse -Force (Join-Path $Tmp 'node')
    }
    $env:PATH = "$nodeDir;$ffBin;$env:PATH"
    Push-Location $App
    & (Join-Path $nodeDir 'npm.cmd') install --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'Could not install the renderer.' }
    # a setup that was cut off earlier can leave a lock behind that blocks the download
    $lock = Join-Path $env:LOCALAPPDATA 'ms-playwright\__dirlock'
    if (Test-Path $lock) { Remove-Item -Recurse -Force $lock -ErrorAction SilentlyContinue }
    & (Join-Path $nodeDir 'npx.cmd') playwright install chromium
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Could not download the renderer's browser." }
    Pop-Location

    # 6. Bella's voice model
    Step "Downloading Bella's voice"
    $models = Join-Path $App 'models'
    New-Item -ItemType Directory -Force -Path $models | Out-Null
    foreach ($f in 'kokoro-v1.0.onnx', 'voices-v1.0.bin') {
        $out = Join-Path $models $f
        if (-not (Test-Path $out) -or (Get-Item $out).Length -lt 1000000) {
            Get-File "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f" $out
        }
    }

    # 7. Desktop + Start menu icon
    Step 'Adding the Fragle Studio icon'
    $sh = New-Object -ComObject WScript.Shell
    foreach ($dir in [Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')) {
        $s = $sh.CreateShortcut((Join-Path $dir 'Fragle Studio.lnk'))
        $s.TargetPath = $pyw
        $s.Arguments = '"' + (Join-Path $App 'server.py') + '"'
        $s.WorkingDirectory = $App
        $s.IconLocation = (Join-Path $App 'ui\fragle.ico')
        $s.Description = 'Fragle Studio'
        $s.Save()
    }
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue

    Write-Host ''
    Write-Host '  All done! Fragle Studio is opening now.' -ForegroundColor Green
    Write-Host '  Next time, just click the Fragle Studio icon on your desktop.' -ForegroundColor Gray
    $claude = Get-Command claude -ErrorAction SilentlyContinue
    if (-not $claude -and -not (Test-Path (Join-Path $HOME '.local\bin\claude.exe'))) {
        Write-Host ''
        Write-Host '  Note: Claude Code was not found. To make NEW videos, install Claude Code and log in once.' -ForegroundColor Yellow
    }
    Start-Process -FilePath $pyw -ArgumentList ('"' + (Join-Path $App 'server.py') + '"') -WorkingDirectory $App
    Start-Sleep -Seconds 6
}
catch {
    Write-Host ''
    Write-Host "  Setup stopped: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '  Take a screenshot of this window and send it to Claude. Running setup again is safe.' -ForegroundColor Yellow
    Write-Host ''
    Read-Host '  Press Enter to close'
}
