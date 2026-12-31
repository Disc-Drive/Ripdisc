# Ripdisc — Terminal redesign
Windows desktop video disc ripping application with a compact terminal interface and the existing MakeMKV / HandBrake / WinSCP workflow.

This development branch keeps the original project's video ripping pipeline. It does not add game dumping, audio CD extraction, or OmniDrive firmware flashing yet.

## Run
Install Node.js, MakeMKV, HandBrake CLI, and (if using SFTP) WinSCP. Then:
```powershell
npm ci
npm start
```

Build the Windows installer:
```powershell
npm run build
```

## Workflow
1. Insert a disc and choose its optical drive. The detected title can be edited.
2. Select Movie or TV series. TV mode retains per-season episode numbering, with a configurable minimum title length.
3. Select a configured NAS destination or a local folder. Settings retains the original NAS connection fields and adds optional tool locations, a preferred drive, a default local folder, private-key path and host-key fingerprint.
4. Start the rip. The activity panel reports the current stage and tool output. It can be hidden, copied or cleared when idle.

The original HEVC/NVENC, quality 18, 1080p maximum, MP4 encoding preferences are retained. A compatible NVIDIA encoder is required. Multiple movie titles receive distinct file names.

The app seeds settings from config.json and saves subsequent changes to Electron's userData directory. NAS uploads retain the previous unpinned SSH configuration if a host key is not supplied; pin your NAS fingerprint in Settings. The legacy PPK filename is detected under the user's .ssh directory if present.

Each job uses an isolated temporary directory under C:\Rips\Jobs. Failed jobs retain their files. Local copies are SHA-256 verified before they replace a partial file. NAS transfers still rely on WinSCP's successful result and are not independently remote-checksum-verified. Successful jobs advance TV episode state, clean their own working files and eject the disc.

## Tests
```powershell
npm test
```
The unit tests cover configuration migration, drive enumeration parsing, drive selection, destination routing, TV options, and input validation. Live optical-drive and NAS testing requires Windows and the actual external tools.
