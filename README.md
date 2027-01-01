# Ripdisc Terminal

Ripdisc is a desktop media-ripping application for Windows and Ubuntu/Kubuntu. It retains the original MakeMKV, HandBrake and NAS workflow, with a cross-platform Node backend instead of a PowerShell script.

## Download and run

On the terminal-redesign branch, the desktop packaging workflow builds four x64 files and uploads directly to a draft release and publishes the development prerelease when both platform jobs pass (no Actions artifact storage required):

- Windows installer: Ripdisc-1.1.3-windows-setup.exe
- Windows portable: Ripdisc-1.1.3-windows-portable.exe
- Linux AppImage: Ripdisc-1.1.3-linux-x64.AppImage
- Debian/Ubuntu package: Ripdisc-1.1.3-linux-x64.deb

Install the Windows installer or Debian package and open Ripdisc from the application menu. The portable EXE runs directly. For AppImage, use your file manager to allow execution, then double-click; on systems lacking FUSE support the Debian package is the simplest alternative. Packages are unsigned. No Node.js, npm or manually launched PowerShell script is required after installation.

## One-time ripping prerequisites

Windows Setup checks for missing MakeMKV, HandBrake CLI and WinSCP during installation and offers to download them. Portable Windows and Linux builds offer setup on first launch; Settings > Install missing tools retries it. Existing installations are detected, including both MakeMKV CLI filenames, WinGet packages and registered install locations. HandBrake GUI alone does not include the CLI. WinGet downloads packages using its verified manifests; the fallback MakeMKV and HandBrake CLI downloads use pinned SHA-256 digests from their official releases. MakeMKV licensing and supported optical hardware still apply.

Windows: existing MakeMKV/HandBrake installation locations are detected. SFTP uses WinSCP, retaining the existing NAS configuration and PPK option.

Ubuntu/Kubuntu: the DEB declares HandBrake CLI, OpenSSH client and eject as dependencies. The automatic setup installs missing system packages via APT with system authentication and builds the verified MakeMKV vendor source/binary archives after explicit license acceptance. AppImage users can run the same setup. An Internet connection and system package-manager permissions are required. The optical drive must be accessible to your user (typically via the desktop session/udev and the optical-drive group). Ripdisc runs as your normal desktop user, not root.

Linux SFTP uses OpenSSH with strict host verification. Set your existing OpenSSH private key or use your SSH agent. The PuTTY PPK format used by WinSCP is not accepted by OpenSSH: configure an OpenSSH-format key on Linux. Pin the NAS SHA256 host key fingerprint in Settings or use the system's already trusted known_hosts entry. No NAS password is stored in Ripdisc.

## Workflow

1. Insert a supported movie/TV disc; choose the optical drive and edit the title if necessary.
2. Select Movie, TV series, Anime movie, or Anime series. For either series type, declare the season, disc number and starting episode. Ripdisc suggests the next episode from existing season history and recognizes season/disc identifiers when present in optical volume labels. A different disc keeps the series title; change it when switching shows. Override the starting episode whenever needed. Titles that pass the minimum length filter are numbered in natural MakeMKV filename order. A tracked disc suggests its previously recorded range; an overlapping range belonging to another disc is rejected. History advances only after successful output transfer.
3. Select local output or a configured NAS destination. Matching named destinations (Movies, TV, Anime Movies, Anime Shows/Series) are automatically selected when changing content type. Existing configurations with sibling Movies and TV Shows are automatically migrated to the confirmed nested Anime/Movies and Anime/Shows paths, retaining custom anime destinations. The default config includes both destinations. Ripdisc checks the selected anime NAS folder before it begins ripping.
4. Start the rip and view the stage progress and log. Settings lets you choose the encoding engine and working directory.

The default HEVC encoder uses NVIDIA NVENC when detected and falls back to CPU x265 if unavailable. Explicit NVIDIA/CPU choices are available. The original quality 18, 1080p MP4 workflow is retained.

Configuration seeds from the repository's existing config.json and is saved to per-user application data. The default working path is C:\Rips on Windows and ~/Rips on Linux. A local file is SHA-256 verified and will not overwrite a different existing file. Successful NAS uploads are not independently remote-checksum-verified. The application retains the working files of failed jobs and removes only the successful job's temporary files. Windows NAS configuration without a fingerprint retains the legacy unpinned-host warning; Linux always verifies host identity.

This release does not yet add audio CD, game disc, cartridge, or OmniDrive support.

## Updates

Use Updates or Settings > Check for updates. The updater accesses the private GitHub release channel using existing GitHub CLI credentials, environment credentials, or a one-time sign-in with an account authorized to access Disc-Drive/Ripdisc. If GitHub CLI is missing, Ripdisc offers to install it through the OS package manager. Alternatively, connect a fine-grained personal access token restricted to Ripdisc with Contents: Read access. Ripdisc only saves a token securely using the OS credential store when requested and available; otherwise it is session-only. No browser release-page fallback is used. It picks the correct Windows installed/portable or Linux Debian/AppImage package, downloads to Downloads/Ripdisc-updates, and verifies SHA-256 before opening it. Portable builds launch the new executable; Debian packages use the system package manager.

## Build from source

Node.js 22 is recommended for development only:

```sh
npm ci
npm test
npm start
```

On Windows run `npm run build:win`; on Ubuntu/Kubuntu run `npm run build:linux`. Packages are placed in dist/. The private GitHub Actions workflow builds natively on both platforms and creates a prerelease from the development branch only.

Tests run with Node's built-in test runner, using mocked drive and external-command adapters plus real local file copying/hash verification. CI also launches the packaged Electron application on each platform, clicks drive refresh, opens settings, selects a fixture output folder, saves settings, checks episode continuation, anime modes and destinations, update-button IPC, and verifies native drive enumeration without assuming a physical optical drive. No build is published unless these desktop tests pass. Hardware/MakeMKV/HandBrake/NAS integration still requires verification on an actual workstation. If the UI cannot connect to its backend, it now displays an error and writes local diagnostics to ripdisc-diagnostics.log in the application's user-data folder.
