'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { readConfig, validateJob, parseDrives } = require('./lib/workflow');

let mainWindow;
let settingsWindow;
let activeJob;
let detection;
let configPath;
let activityVisible = true;
let quitting = false;
const PS = 'powershell.exe';

function getConfig() {
  return readConfig(configPath, path.join(__dirname, 'config.json'));
}
function send(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}
function windowOptions() {
  return { backgroundColor: '#111416', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } };
}
function secureWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
}
function createWindow() {
  mainWindow = new BrowserWindow({ ...windowOptions(), width: 1040, height: 760, minWidth: 620, minHeight: 620, title: 'Ripdisc', autoHideMenuBar: true, show: false });
  secureWindow(mainWindow);
  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', event => {
    if (activeJob && !quitting) {
      event.preventDefault();
      dialog.showMessageBox(mainWindow, { type: 'info', title: 'Rip in progress', message: 'Wait for the current rip to finish before closing Ripdisc.' });
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}
function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.focus(); return; }
  settingsWindow = new BrowserWindow({ ...windowOptions(), parent: mainWindow, width: 710, height: 750, minWidth: 520, minHeight: 520, title: 'Ripdisc Settings', autoHideMenuBar: true, show: false });
  secureWindow(settingsWindow);
  settingsWindow.loadFile('settings.html');
  settingsWindow.once('ready-to-show', () => settingsWindow.show());
  settingsWindow.on('closed', () => { settingsWindow = null; });
}
function toggleActivity(visible) {
  activityVisible = Boolean(visible);
  const item = Menu.getApplicationMenu()?.getMenuItemById('activity');
  if (item) item.checked = activityVisible;
  send('toggle-activity', activityVisible);
}
app.whenReady().then(() => {
  configPath = path.join(app.getPath('userData'), 'config.json');
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ id: 'activity', label: 'Show Activity', type: 'checkbox', checked: true, click: item => toggleActivity(item.checked) }, { role: 'toggleDevTools' }] },
    { label: 'Settings', submenu: [{ label: 'Configuration', click: openSettings }] }
  ]));
  createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => { if (activeJob) { event.preventDefault(); } else quitting = true; });

function detectDrives() {
  if (detection) return detection;
  const query = `
$ErrorActionPreference = 'Stop'
$drives = @(Get-CimInstance Win32_CDROMDrive)
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=5')
$results = @($drives | Where-Object { $_.Drive } | ForEach-Object {
  $drive = $_
  $volume = $volumes | Where-Object DeviceID -eq $drive.Drive | Select-Object -First 1
  [pscustomobject]@{letter=$drive.Drive; label=$volume.VolumeName; model=$drive.Name; loaded=([bool]$drive.MediaLoaded -or [bool]$volume.VolumeName)}
})
ConvertTo-Json -InputObject $results -Compress
`;
  detection = new Promise((resolve, reject) => {
    const child = spawn(PS, ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Drive detection timed out.')); }, 12000);
    child.stdout.on('data', d => stdout += d);
    child.stderr.on('data', d => stderr += d);
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr.trim() || 'Drive detection failed.'));
      try { resolve(parseDrives(stdout)); } catch (err) { reject(err); }
    });
  }).finally(() => { detection = null; });
  return detection;
}
ipcMain.handle('detect-discs', () => detectDrives());
ipcMain.handle('open-settings', openSettings);
ipcMain.handle('toggle-activity', (_, visible) => toggleActivity(visible));
ipcMain.handle('copy-log', (_, content) => { clipboard.writeText(String(content || '')); });
ipcMain.handle('select-folder', async event => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('select-file', async event => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openFile'] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('get-config', getConfig);
ipcMain.handle('save-config', async (_, config) => {
  if (!config || typeof config !== 'object') throw new Error('Invalid configuration.');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const temp = configPath + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(temp, configPath);
  send('config-updated');
});
ipcMain.handle('start-rip', async (_, args) => {
  if (activeJob) throw new Error('A rip is already running.');
  const config = getConfig();
  const job = validateJob(args, config);
  const scriptPath = app.isPackaged ? path.join(process.resourcesPath, 'ripdisc.ps1') : path.join(__dirname, 'ripdisc.ps1');
  if (!fs.existsSync(scriptPath)) throw new Error('Ripping script not found: ' + scriptPath);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ripdisc-job-'));
  const jobFile = path.join(temp, 'job.json');
  fs.writeFileSync(jobFile, JSON.stringify(job), { mode: 0o600 });
  const child = spawn(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-JobFile', jobFile], { windowsHide: true });
  activeJob = child;
  let carry = '', completed = false, cleaned = false, stage = 'scan';
  const notify = (state, message, progress) => send('job-status', { state, stage, message, progress });
  notify('running', 'Checking source and destination');
  function handleLine(line) {
    const marker = /^RIPDISC_STAGE\|([^|]+)\|(.*)$/.exec(line);
    if (marker) {
      stage = marker[1];
      completed = stage === 'complete';
      notify('running', marker[2], completed ? 100 : undefined);
      send('log', '[ ' + stage.toUpperCase() + ' ] ' + marker[2] + '\n');
      return;
    }
    const mkv = /^PRGV:\d+,(\d+),(\d+)/.exec(line);
    const hb = /Encoding:.*?(\d+(?:\.\d+)?)\s*%/i.exec(line);
    if (stage === 'rip' && mkv && Number(mkv[2]) > 0) notify('running', 'Reading disc', Math.min(100, Number(mkv[1]) / Number(mkv[2]) * 100));
    if (stage === 'encode' && hb) notify('running', 'Encoding current title', Math.min(100, Number(hb[1])));
    if (line) send('log', line + '\n');
  }
  function feed(chunk) {
    carry += chunk.toString();
    const lines = carry.split(/\r\n|\r|\n/);
    carry = lines.pop();
    lines.forEach(handleLine);
  }
  function finish(code, error) {
    if (cleaned) return;
    cleaned = true;
    if (carry) handleLine(carry);
    activeJob = null;
    fs.rmSync(temp, { recursive: true, force: true });
    if (error) send('log', error.message + '\n');
    const ok = code === 0 && completed && !error;
    notify(ok ? 'complete' : 'failed', ok ? 'Rip complete' : (error?.message || `Rip failed (exit ${code ?? 'unknown'}). See the activity log.`), ok ? 100 : undefined);
  }
  child.stdout.on('data', feed);
  // Keep stderr separate so it cannot corrupt stdout's line protocol.
  child.stderr.on('data', chunk => {
    const msg = chunk.toString();
    const progress = /Encoding:.*?(\d+(?:\.\d+)?)\s*%/i.exec(msg);
    if (stage === 'encode' && progress) notify('running', 'Encoding current title', Math.min(100, Number(progress[1])));
    send('log', msg);
  });
  child.once('error', err => finish(null, err));
  child.once('close', code => finish(code));
  return { accepted: true };
});
