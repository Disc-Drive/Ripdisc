'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { readConfig, validateJob } = require('./lib/workflow');
const { detectDrives, resolveTool, runProcess } = require('./lib/platform');
const { runRip } = require('./lib/ripper');
const { episodeProgress } = require('./lib/episodes');
const { checkUpdate, checkWithCredentials, downloadUpdate, AuthRequired, TOKEN_PAGE, packageFor } = require('./lib/updates');
const { credentialStore, credentials, githubCli, cliToken, githubLogin, tokenLike } = require('./lib/update-auth');
const { dependencyStatus, installDependencies } = require('./lib/dependencies');
const { spawn } = require('node:child_process');

let updateWindow, updateSession, updateStore;
let mainWindow, settingsWindow, activeJob = false, detection, configPath;
let activityVisible = true, quitting = false, updateInProgress = false, dependencyInProgress = false;
const smokeMode = process.env.RIPDISC_SMOKE_TEST === '1' && process.argv.includes('--ripdisc-smoke-test') && Boolean(process.env.RIPDISC_SMOKE_REPORT);
const diagnostics = [];
let fixture;
if (smokeMode) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'ripdisc-desktop-test-'));
  app.setPath('userData',profile);
  const drive = process.platform === 'win32' ? 'D' : '/dev/sr0';
  fixture = { drive, output:path.join(profile,'output'), work:path.join(profile,'work'), label:'SMOKE_DISC', scanCount:0, folderCount:0 };
  fs.mkdirSync(fixture.output,{recursive:true});
  fs.mkdirSync(path.join(fixture.work,'State'),{recursive:true});
  fs.writeFileSync(path.join(fixture.work,'State','Smoke Series_S02.txt'),'4\n');
  fs.writeFileSync(path.join(profile,'config.json'),JSON.stringify({nas:{enabled:false,paths:[]},driveLetter:drive,defaultFolder:'',workRoot:fixture.work}));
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
function getConfig() { return readConfig(configPath, path.join(__dirname, 'config.json'), {persistMigration:true}); }
function writeConfig(config) {
  fs.mkdirSync(path.dirname(configPath),{recursive:true});
  const temp=configPath+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(config,null,2),{mode:0o600});
  fs.renameSync(temp,configPath);
}
async function setupDependencies({parent,onlyRequired=false,automatic=false}={}) {
  if(smokeMode){fixture.dependencySetupCount=(fixture.dependencySetupCount||0)+1;return {status:[],errors:[]};}
  if(dependencyInProgress || activeJob || updateInProgress)return {status:[],errors:['Another Ripdisc operation is running.']};
  dependencyInProgress=true;
  const ask=options=>parent&&!parent.isDestroyed()?dialog.showMessageBox(parent,options):dialog.showMessageBox(options);
  let config=getConfig(), result;
  try {
    const installed=dependencyStatus(config,process.platform,undefined,onlyRequired);
    const missing=installed.filter(s=>!s.installed);
    if(!missing.length) {
      if(!automatic)await ask({type:'info',title:'Ripdisc tools',message:'All required tools are installed.',detail:installed.map(s=>s.label+': '+s.executable).join('\n'),buttons:['OK']});
      result={status:installed,errors:[]};
      return result;
    }
    const confirmation=await ask({type:'question',title:'Ripdisc dependency setup',message:'Install missing media tools?',detail:missing.map(s=>s.label).join('\n')+'\n\n'+(process.platform==='win32'?'Downloads use Windows Package Manager and official MakeMKV installer when needed. Installing accepts the listed package agreements; you may be asked to approve Windows elevation.':'System packages are installed using Ubuntu/Kubuntu APT. MakeMKV is downloaded from its official website and built locally; you will be asked to approve system authentication and its license.'),buttons:['Install missing tools','Skip'],cancelId:1,defaultId:0});
    if(confirmation.response!==0) return {status:installed,errors:['Installation skipped.']};
    const log=message=>{
      send('log','[ SETUP ] '+message+'\n');
      // Store setup output separately from renderer diagnostics.
      try{fs.appendFileSync(path.join(app.getPath('userData'),'dependency-setup.log'),String(message)+'\n');}catch{}
    };
    if(parent&&!parent.isDestroyed())parent.setProgressBar(2);
    result=await installDependencies(config,{onlyRequired,log,toolsRoot:path.join(app.getPath('userData'),'tools'),confirmEula:async file=>{
      const error=await shell.openPath(file);
      const detail=error?fs.readFileSync(file,'utf8').slice(0,20000):'The official MakeMKV Linux license has been opened for review. Confirm only if you agree to its terms.';
      const answer=await ask({type:'question',title:'MakeMKV license',message:'Accept MakeMKV license?',detail,buttons:['Accept','Decline'],cancelId:1,defaultId:1});
      return answer.response===0;
    }});
    config=getConfig();
    const tools={...config.tools};
    for(const item of result.status)if(item.installed&&['makemkv','handbrake','winscp','sftp'].includes(item.key))tools[item.key]=item.executable;
    writeConfig({...config,tools,dependencySetupVersion:app.getVersion()});
    send('config-updated');
    await ask({type:result.errors.length?'warning':'info',title:'Ripdisc dependency setup',message:result.errors.length?'Some tools could not be installed.':'Media tools are ready.',detail:result.errors.length?result.errors.join('\n')+'\n\nSee dependency-setup.log in the Ripdisc application data folder.':result.status.map(s=>s.label+': '+s.executable).join('\n'),buttons:['OK']});
    return result;
  } catch(err) {
    await ask({type:'error',title:'Ripdisc dependency setup',message:'Installation could not be completed.',detail:err.message,buttons:['OK']});
    return {status:[],errors:[err.message]};
  } finally {
    if(automatic)try {writeConfig({...getConfig(),dependencySetupVersion:app.getVersion()});}catch{}
    if(parent&&!parent.isDestroyed())parent.setProgressBar(-1);
    dependencyInProgress=false;
  }
}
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
app.whenReady().then(async()=>{
  configPath=path.join(app.getPath('userData'),'config.json');
  if(process.argv.includes('--dependency-setup')&&!smokeMode) {
    await setupDependencies({automatic:true});
    app.exit(0);return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'File',submenu:[{role:'quit'}]},
    {label:'Edit',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},
    {label:'View',submenu:[{id:'activity',label:'Show Activity',type:'checkbox',checked:true,click:item=>toggleActivity(item.checked)},{role:'toggleDevTools'}]},
    {label:'Settings',submenu:[{label:'Configuration',click:openSettings},{label:'Install missing tools',click:()=>setupDependencies({parent:mainWindow})},{label:'Check for updates',click:updateDialog}]}
  ]));
  createWindow();
  if(!smokeMode&&getConfig().dependencySetupVersion!==app.getVersion()) {
    mainWindow.once('ready-to-show',()=>setTimeout(()=>{if(mainWindow&&!mainWindow.isDestroyed()&&!activeJob)setupDependencies({parent:mainWindow,automatic:true}).catch(err=>diagnostic('Dependency setup: '+err.message));},500));
  }
  if (smokeMode) require('./lib/desktop-smoke').desktopSmoke({app,getMain:()=>mainWindow,getSettings:()=>settingsWindow,getUpdate:()=>updateWindow,fixture,diagnostics,probe:detectDrives});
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
    return Promise.resolve([{letter:fixture.drive,label:fixture.label,model:'CI fixture optical drive',loaded:true}]);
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
ipcMain.handle('install-dependencies',event=>setupDependencies({parent:BrowserWindow.fromWebContents(event.sender)}));
ipcMain.handle('get-episode-progress',(_,args)=>episodeProgress(args,getConfig().workRoot));
async function openDownloadedUpdate(file) {
  // A portable package is an executable, not an installer. Launch the new copy
  // directly from Downloads; do not delete or overwrite the old executable.
  if (/\.AppImage$|\.exe$/i.test(file)) {
    await new Promise((resolve,reject)=>{
      const env={...process.env};
      if(file.endsWith('.AppImage'))for(const key of ['APPIMAGE','APPDIR','ARGV0','OWD'])delete env[key];
      const child=spawn(file,[],{detached:true,stdio:'ignore',windowsHide:false,env});
      child.once('error',reject);
      child.once('spawn',()=>{child.unref();resolve();});
    });
  } else {
    const error=await shell.openPath(file);
    if(error) { shell.showItemInFolder(file); throw new Error('The package was downloaded and verified. Open it with your package manager: '+file); }
  }
}
function updateDialog() {
  if (updateWindow && !updateWindow.isDestroyed()) {updateWindow.focus();return;}
  if(activeJob || dependencyInProgress) return;
  updateInProgress=true;
  if(smokeMode) fixture.updateCount=(fixture.updateCount||0)+1;
  updateStore ||= credentialStore(app.getPath('userData'),safeStorage);
  const session={candidate:null,credential:null,controller:null};
  updateSession=session;
  const win=updateWindow=new BrowserWindow({...windowOptions(),parent:mainWindow,modal:true,width:610,height:700,minWidth:460,minHeight:480,title:'Ripdisc Updates',autoHideMenuBar:true,show:false});
  secureWindow(win);
  win.loadFile('update.html');
  win.once('ready-to-show',()=>{if(!win.isDestroyed())win.show();});
  win.on('closed',()=>{
    session.controller?.abort();
    if(updateWindow===win){updateWindow=null;updateSession=null;updateInProgress=false;}
  });
}
const portable=()=>Boolean(process.env.PORTABLE_EXECUTABLE_FILE||process.env.APPIMAGE);
const updateState=(state,message)=>({state,current:app.getVersion(),message});
function resultFor(session,update,credential,notice=''){
  session.candidate=update;
  session.credential=credential;
  return {state:update?'available':'current',current:app.getVersion(),version:update?.version,name:update?.name,size:update?.size,source:credential.source,notice};
}
function updateError(error,session){
  if(session.controller?.signal.aborted)return updateState(session.candidate?'available':'auth-required','Operation canceled.');
  if(error instanceof AuthRequired)return updateState('auth-required',error.message);
  return updateState('error',error.message||'Update operation failed.');
}
function reportUpdate(session,payload){
  if(updateSession===session&&updateWindow&&!updateWindow.isDestroyed())updateWindow.webContents.send('update-progress',payload);
}
function registerUpdate(channel, action){
  ipcMain.handle(channel,async(event,...args)=>{
    if(!updateWindow||updateWindow.isDestroyed()||BrowserWindow.fromWebContents(event.sender)!==updateWindow)throw new Error('Invalid update request.');
    return action(updateSession,...args);
  });
}
async function operation(session,fn){
  if(session.controller)return updateState('error','Another update operation is running.');
  const controller=session.controller=new AbortController();
  try{return await fn(controller.signal);}
  catch(err){
    if(controller.signal.aborted){
      if(session.candidate&&session.credential)return resultFor(session,session.candidate,session.credential,'Operation canceled.');
      return updateState('auth-required','Operation canceled.');
    }
    return updateError(err,session);
  }finally{session.controller=null;}
}
function fixtureUpdate(session){
  return resultFor(session,{version:'9.0.0',...packageFor('9.0.0',process.platform,portable()),size:512},{token:'',source:'CI fixture'});
}
registerUpdate('update-check',session=>operation(session,async()=>{
  session.candidate=null;session.credential=null;
  if(smokeMode)return updateState('auth-required','Fixture: GitHub authorization required.');
  const result=await checkWithCredentials(app.getVersion(),process.platform,portable(),await credentials(updateStore));
  return resultFor(session,result.update,result.credential);
}));
registerUpdate('update-connect',(session,token,remember)=>operation(session,async signal=>{
  if(!tokenLike(token))return updateState('auth-required','Enter a valid GitHub access token.');
  if(smokeMode)return fixtureUpdate(session);
  const update=await checkUpdate(app.getVersion(),process.platform,portable(),token);
  if(signal.aborted)return updateState('auth-required','Operation canceled.');
  let persisted=false;
  try{persisted=updateStore.save(token,Boolean(remember));}catch{/* The verified token still works for the open update window. */}
  return resultFor(session,update,{token,source:'Ripdisc'},remember&&!persisted?'System credential storage unavailable. This sign-in is temporary.':'');
}));
registerUpdate('update-login',session=>operation(session,async signal=>{
  if(smokeMode)return fixtureUpdate(session);
  let installed;
  // resolveTool may return an executable name for PATH lookup even when
  // absent. Verify it before offering installation.
  try{installed=githubCli();const probe=await runProcess(installed,['--version'],{timeout:10000,signal});if(probe.code!==0)installed='';}catch{installed='';}
  if(!installed){
    const answer=await dialog.showMessageBox(updateWindow,{type:'question',title:'GitHub sign-in',message:'Install GitHub CLI to sign in?',detail:'Ripdisc uses the official GitHub CLI to authorize downloads. You can instead connect a read-only repository token without installing anything.',buttons:['Install and sign in','Cancel'],cancelId:1,defaultId:0});
    if(answer.response!==0||signal.aborted)return updateState('auth-required','Sign in with GitHub or connect a read-only token.');
    reportUpdate(session,{message:'Installing GitHub CLI…'});
    try{
      if(process.platform==='win32'){
        const r=await runProcess(resolveTool('winget',null,process.platform),['install','--id','GitHub.cli','--exact','--source','winget','--accept-package-agreements','--accept-source-agreements','--disable-interactivity','--silent'],{timeout:600000,signal});
        if(r.code!==0)throw new Error('Installation failed.');
      }else{
        for(const args of [['/usr/bin/apt-get','update'],['/usr/bin/apt-get','install','-y','gh']]){
          const r=await runProcess('pkexec',args,{timeout:600000,signal});
          if(r.code!==0)throw new Error('Installation failed.');
        }
      }
    }catch{ return updateState('auth-required','GitHub CLI could not be installed. Use a read-only access token instead.'); }
  }
  if(signal.aborted)return updateState('auth-required','Operation canceled.');
  try {
    reportUpdate(session,{message:'Complete GitHub sign-in in your browser.'});
    await githubLogin({signal,onCode:code=>reportUpdate(session,{code,message:'Enter the displayed device code on GitHub to authorize Ripdisc updates.'})});
    const token=await cliToken();
    if(!token)throw new AuthRequired('GitHub did not return a credential. Try a read-only access token.');
    const update=await checkUpdate(app.getVersion(),process.platform,portable(),token);
    return resultFor(session,update,{token,source:'GitHub CLI'});
  }catch(err){return updateState('auth-required',signal.aborted?'Sign-in canceled.':err instanceof AuthRequired?err.message:'GitHub sign-in was not completed. Try again or connect a read-only access token.');}
}));
registerUpdate('update-forget',session=>{
  updateStore.clear();session.candidate=null;session.credential=null;return true;
});
registerUpdate('update-open-token',()=>shell.openExternal(TOKEN_PAGE));
registerUpdate('update-open-device',()=>shell.openExternal('https://github.com/login/device'));
registerUpdate('update-cancel',session=>{session.controller?.abort();return true;});
registerUpdate('update-close',()=>{const win=updateWindow;setImmediate(()=>{if(!win.isDestroyed())win.close();});return true;});
registerUpdate('update-download',session=>operation(session,async signal=>{
  if(!session.candidate||!session.credential)throw new Error('Check for updates first.');
  if(smokeMode){fixture.updateDownloadCount=(fixture.updateDownloadCount||0)+1;return updateState('installed','Fixture package verified.');}
  let last=0;
  const file=await downloadUpdate(session.candidate,app.getPath('downloads'),session.credential.token,{signal,progress:(bytes,total)=>{
    if(Date.now()-last>=150||bytes===total){last=Date.now();reportUpdate(session,{bytes,total,message:'Downloading and verifying the release package…'});}
  }});
  if(signal.aborted||updateSession!==session)return updateState('error','Download canceled.');
  send('log','Verified update: '+file+'\n');
  await openDownloadedUpdate(file);
  if(/\.AppImage$|\.exe$/i.test(file))setImmediate(()=>app.quit());
  return updateState('installed','Finish installation if prompted, then restart Ripdisc.');
}));
ipcMain.handle('check-updates',updateDialog);
ipcMain.handle('save-config',async(_,config)=>{
  if(!config||typeof config!=='object')throw new Error('Invalid configuration.');
  writeConfig(config);
  send('config-updated');
});
ipcMain.handle('start-rip',async(_,args)=>{
  if (smokeMode) throw new Error('Physical ripping is disabled in the desktop smoke test.');
  if(activeJob)throw new Error('A rip is already running.');
  if(updateInProgress || dependencyInProgress)throw new Error('Finish the update or dependency setup before starting a rip.');
  let config=getConfig();
  validateJob(args,config);
  const required=()=>dependencyStatus({...config,nas:{...config.nas,enabled:args?.destinationType==='nas'}},process.platform,undefined,true).filter(s=>!s.installed&&s.key!=='eject');
  if(required().length){
    await setupDependencies({parent:mainWindow,onlyRequired:true});
    config=getConfig();
    const missing=required();
    if(missing.length)throw new Error('Missing tools: '+missing.map(s=>s.label).join(', ')+'. Use Settings > Install missing tools.');
  }
  const job=validateJob(args,config);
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
