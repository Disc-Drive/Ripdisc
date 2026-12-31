'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function runProcess(command, args, { input, timeout, onLine = () => {}, env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(command, args, { windowsHide: true, shell: false, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env: env || process.env }); }
    catch (err) { reject(err); return; }
    let stdout = '', stderr = '', timedOut = false;
    const buffers = { stdout: '', stderr: '' };
    const collect = (key, chunk) => {
      const text = chunk.toString();
      if (key === 'stdout') stdout = (stdout + text).slice(-2_000_000);
      else stderr = (stderr + text).slice(-2_000_000);
      buffers[key] += text;
      const parts = buffers[key].split(/\r\n|\n|\r/);
      buffers[key] = parts.pop();
      for (const line of parts) if (line) onLine(line, key);
      // A child can emit arbitrarily long lines; retain only a bounded tail.
      if (buffers[key].length > 100000) { onLine(buffers[key].slice(0, 100000), key); buffers[key] = buffers[key].slice(-10000); }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => collect('stdout', d));
    child.stderr.on('data', d => collect('stderr', d));
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    const timer = timeout ? setTimeout(() => { timedOut = true; child.kill(); }, timeout) : null;
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      for (const key of ['stdout', 'stderr']) if (buffers[key]) onLine(buffers[key], key);
      if (timedOut) reject(new Error(command + ' timed out.'));
      else resolve({ code, signal, stdout, stderr });
    });
  });
}

const WINDOWS_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$drives = @(Get-CimInstance Win32_CDROMDrive)
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=5')
$results = @($drives | Where-Object { $_.Drive } | ForEach-Object {
  $drive = $_
  $volume = $volumes | Where-Object DeviceID -eq $drive.Drive | Select-Object -First 1
  [pscustomobject]@{letter=$drive.Drive; label=$volume.VolumeName; model=$drive.Name; loaded=([bool]$drive.MediaLoaded -or [bool]$volume.VolumeName)}
})
ConvertTo-Json -InputObject $results -Compress
`;

function parseWindowsDrives(output) {
  const parsed = JSON.parse(String(output).trim().replace(/^\uFEFF/, '') || '[]');
  return (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []).filter(d => /^[A-Za-z]:?$/.test(d.letter || '')).map(d => ({
    letter: d.letter.replace(':', '').toUpperCase(), label: String(d.label || ''),
    model: String(d.model || 'Optical drive'), loaded: Boolean(d.loaded || d.label)
  }));
}
function parseLinuxDrives(output, udev = {}) {
  const { blockdevices = [] } = JSON.parse(output || '{"blockdevices":[]}');
  const result = [];
  function visit(dev) {
    const id = dev.path || '/dev/' + dev.name;
    if (dev.type === 'rom' && /^\/dev\/sr\d+$/.test(id)) {
      const props = udev[id] || {};
      const loaded = props.ID_CDROM_MEDIA === '1' || (props.ID_CDROM_MEDIA !== '0' &&
        (Boolean(dev.label) || Boolean(dev.fstype) || (!props.ID_CDROM && Number(dev.size) > 0)));
      result.push({ letter: id, label: String(dev.label || props.ID_FS_LABEL || ''), model: String(dev.model || 'Optical drive').trim(), loaded });
    }
    for (const child of dev.children || []) visit(child);
  }
  blockdevices.forEach(visit);
  return result;
}
async function detectDrives(platform = process.platform, run = runProcess) {
  if (platform === 'win32') {
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY], { timeout: 12000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'Windows drive detection failed.');
    return parseWindowsDrives(result.stdout);
  }
  if (platform === 'linux') {
    const result = await run('lsblk', ['--json', '--bytes', '--output', 'NAME,PATH,TYPE,MODEL,LABEL,FSTYPE,SIZE'], { timeout: 12000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'Linux drive detection failed.');
    const drives = parseLinuxDrives(result.stdout);
    const udev = {};
    // udev's CD-ROM media flag distinguishes an empty tray from a data/audio disc.
    await Promise.all(drives.map(async d => {
      try {
        const p = await run('udevadm', ['info', '--query=property', '--name=' + d.letter], { timeout: 5000 });
        if (p.code === 0) udev[d.letter] = Object.fromEntries(p.stdout.split(/\r?\n/).filter(line => line.includes('=')).map(line => { const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1)]; }));
      } catch { /* lsblk remains a useful fallback. */ }
    }));
    return parseLinuxDrives(result.stdout, udev);
  }
  throw new Error('Ripdisc supports Windows and Linux.');
}
function normalizeDrive(id, platform = process.platform) {
  if (platform === 'win32' && /^[A-Za-z]:?$/.test(id || '')) return id.replace(':', '').toUpperCase();
  if (platform === 'linux' && /^\/dev\/sr\d+$/.test(id || '')) return id;
  throw new Error('Select a valid optical drive.');
}
function driveDevice(id, platform = process.platform) {
  return normalizeDrive(id, platform) + (platform === 'win32' ? ':' : '');
}
function toolDefaults(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const x86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    return {
      makemkv: [path.win32.join(x86, 'MakeMKV', 'makemkvcon64.exe'), path.win32.join(pf, 'MakeMKV', 'makemkvcon64.exe'), 'makemkvcon64.exe', 'makemkvcon.exe'],
      handbrake: [path.win32.join(pf, 'HandBrake', 'HandBrakeCLI.exe'), 'HandBrakeCLI.exe'],
      winscp: [path.win32.join(x86, 'WinSCP', 'WinSCP.com'), path.win32.join(pf, 'WinSCP', 'WinSCP.com'), 'WinSCP.com'],
      sftp: ['sftp.exe']
    };
  }
  return { makemkv: ['makemkvcon'], handbrake: ['HandBrakeCLI'], sftp: ['sftp'], sshkeyscan: ['ssh-keyscan'], eject: ['eject'] };
}
function resolveTool(key, configured, platform = process.platform, env = process.env) {
  const choices = configured ? [configured] : (toolDefaults(platform, env)[key] || [key]);
  const p = platform === 'win32' ? path.win32 : path.posix;
  const search = String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const choice of choices) {
    const candidates = p.isAbsolute(choice) || choice.includes('/') || choice.includes('\\') ? [choice] : search.map(dir => p.join(dir, choice));
    for (const candidate of candidates) {
      try { if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, platform === 'linux' ? fs.constants.X_OK : fs.constants.F_OK); return candidate; } } catch { /* Check the next location. */ }
    }
  }
  throw new Error(key + ' was not found. Install it or set its executable path in Settings.');
}
function defaultWorkRoot(platform = process.platform, home = os.homedir()) {
  return platform === 'win32' ? 'C:\\Rips' : path.posix.join(home, 'Rips');
}
async function ejectDisc(id, platform = process.platform, run = runProcess) {
  const device = driveDevice(id, platform);
  if (platform === 'win32') {
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Shell.Application).NameSpace(17).ParseName('${device}').InvokeVerb('Eject')`], { timeout: 15000 });
    if (result.code !== 0) throw new Error(result.stderr || 'Disc eject failed.');
  } else {
    const result = await run('eject', [device], { timeout: 15000 });
    if (result.code !== 0) throw new Error(result.stderr || 'Disc eject failed.');
  }
}
module.exports = { runProcess, parseWindowsDrives, parseLinuxDrives, detectDrives, normalizeDrive, driveDevice, resolveTool, defaultWorkRoot, ejectDisc, toolDefaults };
