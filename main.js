'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { readConfig, validateJob } = require('./lib/workflow');
const { detectDrives } = require('./lib/platform');
const { runRip } = require('./lib/ripper');

let mainWindow, settingsWindow, activeJob = false, detection, configPath;
let activityVisible = true, quitting = false;
const smokeMode = process.env.RIPDISC_SMOKE_TEST === '1' && process.argv.includes('--ripdisc-smoke-test') && Boolean(process.env.RIPDISC_SMOKE_REPORT);
const diagnostics = [];
let fixture;
if (smokeMode) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'ripdisc-desktop-test-'));
  app.setPath('userData',profile);
  const drive = process.platform === 'win32' ? 'D' : '/dev/sr0';
  fixture = { drive, output:path.join(profile,'output'), scanCount:0, folderCount:0 };
  fs.mkdirSync(fixture.output,{recursive:true});
  fs.writeFileSync(path.join(profile,'config.json'),JSON.stringify({nas:{enabled:false,paths:[]},driveLetter:drive,defaultFolder:''}));
}
function diagnostic(message) {
  const line = new Date().toISOString() + ' ' + String(message);
  if (smokeMode) diagnostics.push(line);
  try {
    const profile = app.getPath('userData');
    fs.mkdirSync(profile,{recursive:true});
    const file = path.join(profile,'ripdisc-diagnostics.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 500000) fs.rmSync(file,{force:true});
    fs.appendFileSync(file,line + '\n','utf8');
  } catch { /* Diagnostic failure should not prevent launching the app. */ }
}
function getConfig() { return readConfig(configPath, path.join(__dirname, 'config.json')); }
function send(channel, ...args) { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args); }
function windowOptions() { return { backgroundColor:'#111416',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true} }; }
function secureWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('preload-error',(_event,preloadPath,error)=>diagnostic('Preload error: ' + preloadPath + ': ' + error.message));
  win.webContents.on('render-process-gone',(_event,details)=>diagnostic('Renderer exited: ' + details.reason));
  win.webContents.on('did-fail-load',(_event,code,description)=>diagnostic('Page load failed: ' + code + ' ' + description));
  win.webContents.on('console-message',(_event,level,message,line,sourceId)=>{
    if (level >= 3) diagnostic(sourceId + ':' + line + ' ' + message);
  });
}
function createWindow() {
  mainWindow = new BrowserWindow({...windowOptions(),width:1040,height:760,minWidth:620,minHeight:620,title:'Ripdisc',autoHideMenuBar:true,show:false});
  secureWindow(mainWindow);
  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('close', event => {
    if (activeJob && !quitting) {
      event.preventDefault();
      dialog.showMessageBox(mainWindow,{type:'info',title:'Rip in progress',message:'Wait for the current rip to finish before closing Ripdisc.'});
    }
  });
  mainWindow.on('closed',()=>{mainWindow=null;});
}
function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {settingsWindow.focus();return;}
  settingsWindow = new BrowserWindow({...windowOptions(),parent:mainWindow,width:710,height:750,minWidth:520,minHeight:520,title:'Ripdisc Settings',autoHideMenuBar:true,show:false});
  secureWindow(settingsWindow);
  settingsWindow.loadFile('settings.html');
  settingsWindow.once('ready-to-show',()=>settingsWindow?.show());
  settingsWindow.on('closed',()=>{settingsWindow=null;});
}
function toggleActivity(visible) {
  activityVisible=Boolean(visible);
  const item=Menu.getApplicationMenu()?.getMenuItemById('activity');
  if(item)item.checked=activityVisible;
  send('toggle-activity',activityVisible);
}
app.whenReady().then(()=>{
  configPath=path.join(app.getPath('userData'),'config.json');
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'File',submenu:[{role:'quit'}]},
    {label:'Edit',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},
    {label:'View',submenu:[{id:'activity',label:'Show Activity',type:'checkbox',checked:true,click:item=>toggleActivity(item.checked)},{role:'toggleDevTools'}]},
    {label:'Settings',submenu:[{label:'Configuration',click:openSettings}]}
  ]));
  createWindow();
  if (smokeMode) require('./lib/desktop-smoke').desktopSmoke({app,getMain:()=>mainWindow,getSettings:()=>settingsWindow,fixture,diagnostics,probe:detectDrives});
}).catch(err=>{
  diagnostic('Startup error: ' + err.stack);
  if (smokeMode) {
    fs.writeFileSync(process.env.RIPDISC_SMOKE_REPORT,JSON.stringify({ok:false,error:err.stack,diagnostics},null,2));
    app.exit(1);
  } else dialog.showErrorBox('Ripdisc startup error',err.message);
});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{if(activeJob)event.preventDefault();else quitting=true;});
function enumerate() {
  if (smokeMode) {
    fixture.scanCount++;
    return Promise.resolve([{letter:fixture.drive,label:'SMOKE_DISC',model:'CI fixture optical drive',loaded:true}]);
  }
  if (!detection) detection=detectDrives().finally(()=>{detection=null;});
  return detection;
}
ipcMain.handle('detect-discs',enumerate);
ipcMain.handle('get-platform',()=>process.platform);
ipcMain.handle('open-settings',openSettings);
ipcMain.handle('close-settings',event=>{
  const win=BrowserWindow.fromWebContents(event.sender);
  if (win && win===settingsWindow) { setImmediate(()=>{if(!win.isDestroyed())win.close();}); return true; }
  return false;
});
ipcMain.handle('toggle-activity',(_,visible)=>toggleActivity(visible));
ipcMain.handle('copy-log',(_,content)=>clipboard.writeText(String(content||'')));
ipcMain.handle('select-folder',async event=>{
  if (smokeMode) { fixture.folderCount++; return fixture.output; }
  const res=await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender),{properties:['openDirectory','createDirectory']});
  return res.canceled?null:res.filePaths[0];
});
ipcMain.handle('select-file',async event=>{
  const res=await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender),{properties:['openFile']});
  return res.canceled?null:res.filePaths[0];
});
ipcMain.handle('get-config',getConfig);
ipcMain.handle('save-config',async(_,config)=>{
  if(!config||typeof config!=='object')throw new Error('Invalid configuration.');
  fs.mkdirSync(path.dirname(configPath),{recursive:true});
  const temp=configPath+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(config,null,2),{mode:0o600});
  fs.renameSync(temp,configPath);
  send('config-updated');
});
ipcMain.handle('start-rip',async(_,args)=>{
  if (smokeMode) throw new Error('Physical ripping is disabled in the desktop smoke test.');
  if(activeJob)throw new Error('A rip is already running.');
  const job=validateJob(args,getConfig());
  activeJob=true;
  // Re-check that the chosen drive still exists. Never silently switch to another drive.
  try {
    const drives=await enumerate();
    const selected=drives.find(d=>d.letter===job.driveLetter);
    if(!selected?.loaded)throw new Error('The selected optical drive no longer contains a disc.');
  }catch(err){activeJob=false;throw err;}
  runRip(job,{
    log: message=>send('log',message),
    status: status=>{if(status.state==='complete'||status.state==='failed')activeJob=false;send('job-status',status);}
  }).catch(err=>{
    activeJob=false;
    send('log','ERROR: '+err.message+'\n');
    send('job-status',{state:'failed',stage:'scan',message:err.message});
  });
  return {accepted:true};
});
