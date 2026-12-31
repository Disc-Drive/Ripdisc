param(
    [string]$JobFile,
    [string]$discName,
    [string]$driveLetter,
    [string]$destinationType,
    [string]$localPath,
    [string]$nasPath,
    [bool]$IsTV
)

$ErrorActionPreference = 'Stop'
$jobRoot = $null
$scpFile = $null

function Stage([string]$Name, [string]$Message) {
    Write-Output ('RIPDISC_STAGE|{0}|{1}' -f $Name, $Message)
}
function Resolve-Tool([string]$Configured, [string]$Default, [string]$Name) {
    $selected = if ($Configured) { $Configured } else { $Default }
    if (-not (Test-Path -LiteralPath $selected -PathType Leaf)) {
        $command = Get-Command $selected -ErrorAction SilentlyContinue
        if (-not $command) { throw "$Name was not found. Configure its path in Settings." }
        return $command.Source
    }
    return $selected
}
function WinScp-Quote([string]$Value) {
    if ($Value -match '[\r\n]') { throw 'Invalid line break in NAS configuration.' }
    return '"' + $Value.Replace('"', '""') + '"'
}
function Safe-Title([string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.Length -gt 120 -or $Name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $Name -match '[. ]$' -or $Name -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)') {
        throw 'The disc title is not a valid Windows file name.'
    }
    return $Name.Trim()
}

try {
    Stage 'scan' 'Checking disc and required tools'
    if ($JobFile) {
        $job = Get-Content -LiteralPath $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $discName = [string]$job.discName
        $driveLetter = [string]$job.driveLetter
        $destinationType = [string]$job.destinationType
        $destination = [string]$job.destination
        $IsTV = [bool]$job.isTV
        $seasonNum = [int]$job.season
        $minLengthSeconds = [int]$job.minLengthSeconds
        $nas = $job.nas
        $tools = $job.tools
    } else {
        # Keep compatibility with the original command-line parameters.
        $destination = if ($destinationType -eq 'nas') { $nasPath } else { $localPath }
        $seasonNum = 1
        $minLengthSeconds = 3600
        $nas = [pscustomobject]@{host='pi-nas'; username='disc_drive'; port=22; privateKey=''; hostKey=''}
        $tools = [pscustomobject]@{makemkv=''; handbrake=''; winscp=''}
    }
    if ($driveLetter -notmatch '^[a-zA-Z]:?$') { throw 'Invalid optical drive.' }
    $DriveLetter = ($driveLetter.TrimEnd(':')) + ':'
    if (-not (Test-Path -LiteralPath ($DriveLetter + '\'))) { throw "No readable disc detected in drive $DriveLetter" }
    $rawLabel = (Get-Volume -DriveLetter $DriveLetter.TrimEnd(':') -ErrorAction SilentlyContinue).FileSystemLabel
    if (-not $discName) { $discName = ($rawLabel -replace '[^\w\s\-\(\)]','').Trim() }
    $discName = Safe-Title $discName
    if (-not $destination) { throw 'No output destination set.' }

    $MakeMKV = Resolve-Tool $tools.makemkv 'C:\Program Files (x86)\MakeMKV\makemkvcon64.exe' 'MakeMKV'
    $HandBrake = Resolve-Tool $tools.handbrake 'C:\Program Files\HandBrake\HandBrakeCLI.exe' 'HandBrake CLI'
    if ($destinationType -eq 'nas') {
        $WinSCP = Resolve-Tool $tools.winscp 'C:\Program Files (x86)\WinSCP\WinSCP.com' 'WinSCP'
        if ([string]::IsNullOrWhiteSpace([string]$nas.host) -or [string]::IsNullOrWhiteSpace([string]$nas.username)) { throw 'Configure your NAS host and username first.' }
    } else {
        New-Item -ItemType Directory -Force -Path $destination | Out-Null
    }
    $root = 'C:\Rips'
    $stateRoot = Join-Path $root 'State'
    $jobRoot = Join-Path (Join-Path $root 'Jobs') ([Guid]::NewGuid().ToString('N'))
    $MKVDir = Join-Path $jobRoot 'MKV'
    $MP4Dir = Join-Path $jobRoot 'Final'
    New-Item -ItemType Directory -Force -Path $stateRoot, $MKVDir, $MP4Dir | Out-Null
    Write-Output "Disc: $rawLabel"
    Write-Output "Title: $discName"
    Write-Output "Working directory: $jobRoot"
    if ($IsTV) {
        $seasonStr = '{0:D2}' -f $seasonNum
        $stateFile = Join-Path $stateRoot "$discName`_S$seasonStr.txt"
        $episodeNum = 1
        if (Test-Path -LiteralPath $stateFile) { $episodeNum = [int](Get-Content -LiteralPath $stateFile -Raw) + 1 }
    }

    Stage 'rip' 'Reading the selected disc with MakeMKV'
    & $MakeMKV --robot --progress=-same "--minlength=$minLengthSeconds" mkv "dev:$DriveLetter" all $MKVDir
    if ($LASTEXITCODE -ne 0) { throw "MakeMKV failed (exit $LASTEXITCODE)." }
    $mkvFiles = @(Get-ChildItem -LiteralPath $MKVDir -Filter *.mkv -File | Sort-Object Name)
    if (-not $mkvFiles.Count) { throw 'MakeMKV produced no MKV files. Check disc type and minimum title length.' }

    Stage 'encode' "Encoding $($mkvFiles.Count) title(s)"
    $fileIndex = 0
    foreach ($mainMKV in $mkvFiles) {
        $fileIndex++
        if ($IsTV) {
            $epTag = 'S{0:D2}E{1:D2}' -f $seasonNum, $episodeNum
            $mp4Name = "$discName $epTag.mp4"
        } elseif ($fileIndex -eq 1) {
            $mp4Name = "$discName.mp4"
        } else {
            $mp4Name = '{0} - Title {1:D2}.mp4' -f $discName, $fileIndex
        }
        $mp4Path = Join-Path $MP4Dir $mp4Name
        Write-Output "Encoding $fileIndex/$($mkvFiles.Count): $mp4Name"
        $hbArgs = @('-i', $mainMKV.FullName, '-o', $mp4Path, '--encoder', 'nvenc_h265', '--quality', '18', '--vfr',
                    '--width', '1920', '--height', '1080', '--keep-display-aspect', '--audio', '1', '--subtitle', 'foreign', '--markers')
        & $HandBrake @hbArgs
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $mp4Path -PathType Leaf) -or (Get-Item -LiteralPath $mp4Path).Length -eq 0) {
            throw "HandBrake failed on $($mainMKV.Name) (exit $LASTEXITCODE)."
        }
        if ($IsTV) { $lastWritten = $episodeNum; $episodeNum++ }
    }

    Stage 'transfer' 'Saving output'
    $outputs = @(Get-ChildItem -LiteralPath $MP4Dir -Filter *.mp4 -File)
    if ($destinationType -eq 'nas') {
        $privateKey = [string]$nas.privateKey
        if (-not $privateKey) {
            $legacyKey = Join-Path $env:USERPROFILE '.ssh\pi_drive_ed25519.ppk'
            if (Test-Path -LiteralPath $legacyKey -PathType Leaf) { $privateKey = $legacyKey }
        }
        if ($privateKey -and -not (Test-Path -LiteralPath $privateKey -PathType Leaf)) { throw 'Configured NAS private key does not exist.' }
        $hostKey = [string]$nas.hostKey
        if (-not $hostKey) { $hostKey = '*'; Write-Output 'Warning: NAS host key is not pinned. Configure its fingerprint in Settings.' }
        $port = if ($nas.port) { [int]$nas.port } else { 22 }
        $remoteHost = [string]$nas.host
        if ($remoteHost -notmatch '^[a-zA-Z0-9.\-]+$' -and $remoteHost -notmatch '^\[[a-fA-F0-9:]+\]$') { throw 'Invalid NAS hostname or IP.' }
        if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid SSH port.' }
        $remoteUser = [Uri]::EscapeDataString([string]$nas.username)
        $url = "sftp://${remoteUser}@${remoteHost}:${port}/"
        $open = 'open ' + (WinScp-Quote $url) + ' -hostkey=' + (WinScp-Quote $hostKey) + ' -rawsettings AddressFamily=inet'
        if ($privateKey) { $open += ' -privatekey=' + (WinScp-Quote $privateKey) }
        $scpFile = Join-Path $jobRoot 'transfer.txt'
        $scp = @(
            'option batch abort',
            'option confirm off',
            $open,
            ('lcd ' + (WinScp-Quote $MP4Dir)),
            ('put -transfer=binary "*.mp4" ' + (WinScp-Quote ($destination.TrimEnd('/') + '/'))),
            'exit'
        )
        # UTF-8 with BOM for paths containing non-ASCII characters on Windows PowerShell.
        $scp | Set-Content -LiteralPath $scpFile -Encoding UTF8
        & $WinSCP '/ini=nul' "/script=$scpFile"
        if ($LASTEXITCODE -ne 0) { throw "WinSCP upload failed (exit $LASTEXITCODE)." }
        Write-Output 'WinSCP reported successful transfer. Remote checksum was not independently verified.'
    } else {
        foreach ($file in $outputs) {
            $target = Join-Path $destination $file.Name
            if (Test-Path -LiteralPath $target) {
                $sourceHash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
                $targetHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
                if ($sourceHash -ne $targetHash) { throw "Destination already contains a different file: $target" }
                Write-Output "Already verified: $($file.Name)"
                continue
            }
            $partial = "$target.ripdisc-partial"
            if (Test-Path -LiteralPath $partial) { throw "An incomplete transfer already exists: $partial" }
            Copy-Item -LiteralPath $file.FullName -Destination $partial
            if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash) { throw "Checksum mismatch for $($file.Name)" }
            Move-Item -LiteralPath $partial -Destination $target
            Write-Output "Verified: $($file.Name)"
        }
    }
    if ($IsTV -and $lastWritten) { Set-Content -LiteralPath $stateFile -Value $lastWritten }
    # Only remove this job's directory, never other pending/failed jobs.
    if ($scpFile -and (Test-Path -LiteralPath $scpFile)) { Remove-Item -LiteralPath $scpFile -Force }
    Remove-Item -LiteralPath $jobRoot -Recurse -Force
    $jobRoot = $null

    try {
        (New-Object -ComObject Shell.Application).NameSpace(17).ParseName($DriveLetter).InvokeVerb('Eject')
    } catch { Write-Output "Warning: could not eject $DriveLetter. $($_.Exception.Message)" }
    Stage 'complete' 'Output saved'
    exit 0
} catch {
    Write-Output ('ERROR: ' + $_.Exception.Message)
    if ($jobRoot -and (Test-Path -LiteralPath $jobRoot)) { Write-Output "Working files retained: $jobRoot" }
    exit 1
} finally {
    if ($scpFile -and (Test-Path -LiteralPath $scpFile)) { Remove-Item -LiteralPath $scpFile -Force -ErrorAction SilentlyContinue }
}
