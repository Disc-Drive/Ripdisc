# Ripdisc Terminal

Ripdisc is a desktop media-ripping application for Windows and Ubuntu/Kubuntu. It retains the original MakeMKV, HandBrake and NAS workflow, with a cross-platform Node backend instead of a PowerShell script.

## Download and run

On the terminal-redesign branch, the desktop packaging workflow builds four x64 files and uploads directly to a draft release and publishes the development prerelease when both platform jobs pass (no Actions artifact storage required):

- Windows installer: Ripdisc-1.1.8-windows-setup.exe
- Windows portable: Ripdisc-1.1.8-windows-portable.exe
- Linux AppImage: Ripdisc-1.1.8-linux-x64.AppImage
- Debian/Ubuntu package: Ripdisc-1.1.8-linux-x64.deb

Install the Windows installer or Debian package and open Ripdisc from the application menu. The portable EXE runs directly. For AppImage, use your file manager to allow execution, then double-click; on systems lacking FUSE support the Debian package is the simplest alternative. Packages are unsigned. No Node.js, npm or manually launched PowerShell script is required after installation.

## One-time ripping prerequisites

Windows Setup checks for missing MakeMKV, HandBrake CLI and WinSCP during installation and offers to download them. Portable Windows and Linux builds offer setup on first launch; Settings > Install missing tools retries it. Existing installations are detected, including both MakeMKV CLI filenames, WinGet packages and registered install locations. HandBrake GUI alone does not include the CLI. WinGet downloads packages using its verified manifests; the fallback MakeMKV and HandBrake CLI downloads use pinned SHA-256 digests from their official releases. MakeMKV licensing and supported optical hardware still apply.

Windows: existing MakeMKV/HandBrake installation locations are detected. SFTP uses WinSCP, retaining the existing NAS configuration and PPK option.

Ubuntu/Kubuntu: the DEB declares HandBrake CLI, OpenSSH client and eject as dependencies. The automatic setup installs missing system packages via APT with system authentication and builds the verified MakeMKV vendor source/binary archives after explicit license acceptance. AppImage users can run the same setup. An Internet connection and system package-manager permissions are required. The optical drive must be accessible to your user (typically via the desktop session/udev and the optical-drive group). Ripdisc runs as your normal desktop user, not root.

In Settings → NAS connection, enter the host, SSH port, username and private key if needed, then select **Detect NAS host key**. Verify the displayed fingerprint against a trusted copy from your NAS, then select **Trust & test connection**. Ripdisc tests SSH authentication and every configured destination without writing to the NAS, and saves the verified fingerprint and settings. Use **Test & save NAS** to retest a previously pinned connection. Changed fingerprints are not automatically trusted.

Linux SFTP uses OpenSSH with strict host verification. Set your existing OpenSSH private key or use your SSH agent. The PuTTY PPK format used by WinSCP is not accepted by OpenSSH: configure an OpenSSH-format key on Linux. Pin the NAS SHA256 host key fingerprint in Settings or use the system's already trusted known_hosts entry. No NAS password is stored in Ripdisc.

## Workflow

1. Insert a supported movie/TV disc; choose the optical drive and edit the title if necessary.
2. Select Movie, TV series, Anime movie, or Anime series. For either series type, declare the season, disc number and starting episode. Ripdisc suggests the next episode from existing season history and recognizes season/disc identifiers when present in optical volume labels. A different disc keeps the series title; change it when switching shows. Override the starting episode whenever needed. Titles that pass the minimum length filter are numbered in natural MakeMKV filename order. A tracked disc suggests its previously recorded range; an overlapping range belonging to another disc is rejected. History advances only after successful output transfer.
3. Select local output or a configured NAS destination. Matching named destinations (Movies, TV, Anime Movies, Anime Shows/Series) are automatically selected when changing content type. Existing configurations with sibling Movies and TV Shows are automatically migrated to the confirmed nested Anime/Movies and Anime/Shows paths, retaining custom anime destinations. The default config includes both destinations. Ripdisc verifies the selected NAS root before it begins ripping. The destination panel previews the named output folder; once title scanning finishes, the exact episode range appears in the activity log.
4. Start the rip and view the stage progress and log. Settings lets you choose the encoding engine and working directory.

### Output folders

Each movie or anime movie goes in its own title folder. A series uses a title folder, then a season and disc folder named for the episodes actually found. The range is finalized once MakeMKV has read the disc.

- Movie: `Movies/Example Movie/Example Movie.mp4`
- Local series: `TV Shows/Example Show/Season 01/Disc 02 - E05-E08/Example Show S01E05.mp4`
- NAS series: `TV Shows/Example Show/Season 01/Example Show S01E05.mp4`
- Working files: `Rips/Jobs/Example Show/Season 01/Disc 02 - E05-E08 - <unique attempt>/MKV/` and `Final/`.

NAS output defaults to standard Plex show and season folders. For other NAS libraries, enable **Organize series output by disc and episode range** in Settings to add disc folders. Local and working folders always identify the disc and episode range. Retrying a disc does not overwrite a different local file. Existing output is not moved or renamed.

The default HEVC encoder uses NVIDIA NVENC when detected and falls back to CPU x265 if unavailable. Explicit NVIDIA/CPU choices are available. The original quality 18, 1080p MP4 workflow is retained.

Configuration seeds from the repository's existing config.json and is saved to per-user application data. The default working path is C:\Rips on Windows and ~/Rips on Linux. A local file is SHA-256 verified and will not overwrite a different existing file. Successful NAS uploads are not independently remote-checksum-verified. The application retains the working files of failed or canceled jobs and removes only the successful job's temporary files. Closing Ripdisc at any point aborts its active subprocess and exits immediately without a confirmation dialog. Windows NAS configuration without a fingerprint retains the legacy unpinned-host warning; Linux always verifies host identity.

This release does not yet add audio CD, game disc, cartridge, or OmniDrive support.

## Updates

Use Updates or Settings > Check for updates. The updater reads the public GitHub release channel without an account, token, or GitHub CLI. It selects the correct Windows installed/portable or Linux Debian/AppImage package, downloads the matching public release assets to Downloads/Ripdisc-updates, and verifies SHA-256 before opening the package. Portable builds launch the new executable; Debian packages use the system package manager.

## Build from source

Node.js 22 is recommended for development only:

```sh
npm ci
npm test
npm start
```

On Windows run `npm run build:win`; on Ubuntu/Kubuntu run `npm run build:linux`. Packages are placed in dist/. The GitHub Actions workflow builds natively on both platforms and creates a prerelease from the development branch only.

Tests run with Node's built-in test runner, using mocked drive and external-command adapters plus real local file copying/hash verification. CI also launches the packaged Electron application on each platform, clicks drive refresh, opens settings, selects a fixture output folder, saves settings, checks episode continuation, anime modes and destinations, update-button IPC, fixed-size process output with automatic live scrolling and paused manual scrolling, and verifies native drive enumeration without assuming a physical optical drive. No build is published unless these desktop tests pass. Hardware/MakeMKV/HandBrake/NAS integration still requires verification on an actual workstation. If the UI cannot connect to its backend, it now displays an error and writes local diagnostics to ripdisc-diagnostics.log in the application's user-data folder.
