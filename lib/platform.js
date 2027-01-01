'use strict';
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function runProcess(command, args, { input, timeout, onLine = () => {}, env, cwd, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(command, args, { windowsHide: true, shell: false, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env: env || process.env, cwd, signal }); }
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
    const local = env.LOCALAPPDATA || '';
    const roots = [...new Set([env.ProgramW6432,pf,x86,local && path.win32.join(local,'Programs')].filter(Boolean))];
    const winGetLinks = local ? path.win32.join(local,'Microsoft','WinGet','Links') : '';
    const candidates = (folder, names) => [
      ...roots.flatMap(root=>names.map(name=>path.win32.join(root,folder,name))),
      ...names.flatMap(name=>winGetLinks?[path.win32.join(winGetLinks,name)]:[]),
      ...names
    ];
    return {
      makemkv: candidates('MakeMKV',['makemkvcon64.exe','makemkvcon.exe']),
      handbrake: candidates('HandBrake',['HandBrakeCLI.exe']),
      winscp: candidates('WinSCP',['WinSCP.com']),
      gh: candidates('GitHub CLI',['gh.exe']),
      winget: [...(local?[path.win32.join(local,'Microsoft','WindowsApps','winget.exe')]:[]),'winget.exe'],
      sftp: ['sftp.exe']
    };
  }
  return { gh: ['/usr/bin/gh','/usr/local/bin/gh','gh'], makemkv: ['/usr/bin/makemkvcon','/usr/local/bin/makemkvcon','makemkvcon'], handbrake: ['/usr/bin/HandBrakeCLI','/usr/local/bin/HandBrakeCLI','HandBrakeCLI'], sftp: ['/usr/bin/sftp','sftp'], sshkeyscan: ['/usr/bin/ssh-keyscan','ssh-keyscan'], eject: ['/usr/bin/eject','eject'] };
}
const WINDOWS_PACKAGES = {
  gh: { folders:['GitHub CLI'], names:['gh.exe'], id:'GitHub.cli' },
  makemkv: { folders:['MakeMKV'], names:['makemkvcon64.exe','makemkvcon.exe'], id:'GuinpinSoft.MakeMKV' },
  handbrake: { folders:['HandBrake'], names:['HandBrakeCLI.exe'], id:'HandBrake.HandBrake.CLI' },
  winscp: { folders:['WinSCP'], names:['WinSCP.com'], id:'WinSCP.WinSCP' }
};
function windowsExtraCandidates(key,env) {
  const spec = WINDOWS_PACKAGES[key];
  if (!spec) return [];
  const p=path.win32, found=[];
  // WinGet portable packages may install before the running process receives a new PATH.
  const packages = [env.LOCALAPPDATA && p.join(env.LOCALAPPDATA,'Microsoft','WinGet','Packages'),env.ProgramFiles && p.join(env.ProgramFiles,'WinGet','Packages')].filter(Boolean);
  function walk(directory, depth) {
    if (depth<0) return;
    try {
      for (const entry of fs.readdirSync(directory,{withFileTypes:true})) {
        const file=p.join(directory,entry.name);
        if (entry.isDirectory()) walk(file,depth-1);
        else if(spec.names.some(n=>n.toLowerCase()===entry.name.toLowerCase())) found.push(file);
      }
    } catch {}
  }
  for(const root of packages) {
    try { for(const entry of fs.readdirSync(root,{withFileTypes:true})) if(entry.isDirectory() && entry.name.toLowerCase().startsWith(spec.id.toLowerCase()+'_')) walk(p.join(root,entry.name),3); } catch {}
  }
  // Read registered install locations without launching MakeMKV or the GUI.
  if(process.platform==='win32') {
    for (const hive of ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall']) {
      try {
        const output=execFileSync('reg.exe',['query',hive,'/s','/v','InstallLocation'],{encoding:'utf8',windowsHide:true,timeout:3000});
        for(const match of output.matchAll(/InstallLocation\s+REG_\w+\s+([^\r\n]+)/gi)){
          const directory=match[1].trim().replace(/^"|"$/g,'');
          if(spec.folders.some(folder=>directory.toLowerCase().includes(folder.toLowerCase())) && p.isAbsolute(directory)) found.push(...spec.names.map(name=>p.join(directory,name)));
        }
      } catch {}
    }
  }
  return found;
}
function resolveTool(key, configured, platform = process.platform, env = process.env) {
  const choices = [...(configured?[configured]:[]),...(toolDefaults(platform, env)[key] || [key])];
  const p = platform === 'win32' ? path.win32 : path.posix;
  const search = String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').map(dir=>dir.replace(/^"|"$/g,'')).filter(Boolean);
  function find(candidates) {
    for (const choice of candidates) {
      const files = p.isAbsolute(choice) || choice.includes('/') || choice.includes('\\') ? [choice] : search.map(dir => p.join(dir, choice));
      for (const candidate of files) {
        try {
          // Windows App Execution Aliases are reparse points; access alone is
          // sufficient for winget, regular tools must be actual files.
          if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, platform === 'linux' ? fs.constants.X_OK : fs.constants.F_OK); return candidate; }
        } catch {}
      }
    }
  }
  const found = find(choices) || (platform === 'win32' ? find(windowsExtraCandidates(key,env)) : null);
  if (found) return found;
  throw new Error(key + ' executable was not found. Use Settings > Install missing tools.');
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
