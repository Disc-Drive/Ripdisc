'use strict';
/*
 * Runs only when explicitly opted in via CLI AND environment in CI.
 * Exercises the installed application's actual renderer, context bridge, IPC,
 * BrowserWindows and settings persistence. Native dialogs and inserted media
 * are fixture responses; no real rip or user data is touched.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(label, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { const result = await predicate(); if (result) return result; }
    catch (err) { lastError = err; }
    await delay(100);
  }
  throw new Error('Timed out: ' + label + (lastError ? ' (' + lastError.message + ')' : ''));
}
async function evaluate(win,js){
  let timer;
  try{return await Promise.race([win.webContents.executeJavaScript(js),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Renderer evaluation timed out')),8000);})]);}
  finally{clearTimeout(timer);}
}
async function desktopSmoke({ app, getMain, getSettings, getUpdate, fixture, diagnostics, probe }) {
  const report = { platform: process.platform, packaged: app.isPackaged, checks: [], diagnostics };
  const record = (check,data) => {
    report.checks.push({check,...(data===undefined?{}:{data})});
    console.log('Smoke check passed: '+check);
    // Preserve partial diagnostics even if a headless compositor stalls.
    fs.writeFileSync(process.env.RIPDISC_SMOKE_REPORT,JSON.stringify({...report,ok:false},null,2));
  };
  try {
    const main = await until('main window', () => getMain());
    await until('renderer and preload loaded', () => evaluate(main, 'document.readyState === "complete" && typeof window.api?.detectDiscs === "function"'));
    const descriptor = await evaluate(main, 'Object.getOwnPropertyDescriptor(window,"api")?.configurable');
    record('Electron preload bridge exposed', { configurable: descriptor });
    await until('initial drive detection rendered', () => evaluate(main, 'document.getElementById("driveSelect").value !== "" && document.getElementById("discName").value === "SMOKE_DISC"'));
    record('Initial drive detection and title');
    const before = fixture.scanCount;
    await evaluate(main,'document.getElementById("refresh").click()');
    await until('refresh IPC reached backend', () => fixture.scanCount > before, 3000);
    record('Refresh drives');
    await evaluate(main,'document.getElementById("browse").click()');
    await until('folder picker IPC returned and renderer updated', () => evaluate(main, 'document.getElementById("folderPath").value === ' + JSON.stringify(fixture.output)));
    assert.ok(fixture.folderCount > 0);
    await until('start button enabled with drive and output', () => evaluate(main,'!document.getElementById("startRip").disabled'));
    record('Browse output folder and start-button validation');
    await evaluate(main,'document.getElementById("settings").click()');
    const settings = await until('settings BrowserWindow opened', () => getSettings());
    await until('settings page loaded with drive options', () => evaluate(settings,'document.readyState === "complete" && Array.from(document.getElementById("driveLetter").options).some(o => o.value === ' + JSON.stringify(fixture.drive) + ')'));
    record('Settings opened and populated');
    await evaluate(settings,'document.getElementById("installTools").click()');
    await until('dependency installer button reached main process',()=>fixture.dependencySetupCount===1);
    await until('dependency installer button restored',()=>evaluate(settings,'!document.getElementById("installTools").disabled'));
    record('Dependency setup button routes to installer');
    await evaluate(settings,'document.getElementById("defaultFolder").value = ' + JSON.stringify(fixture.output) + '; setTimeout(()=>document.getElementById("saveSettings").click(),50)');
    await until('settings saved and window closed', () => !getSettings());
    const persisted = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'config.json'),'utf8'));
    assert.equal(persisted.defaultFolder,fixture.output);
    record('Settings persisted using real IPC');
    await evaluate(main,'document.getElementById("toggleActivity").click()');
    await until('activity pane hidden', () => evaluate(main,'document.getElementById("activityPanel").hidden'));
    await evaluate(main,'document.getElementById("toggleActivity").click()');
    await until('activity pane restored', () => evaluate(main,'!document.getElementById("activityPanel").hidden'));
    record('Activity toggle');
    // Exercise actual IPC log output and actual Chromium layout. A long log must
    // never grow the application window, and the live tail must remain visible.
    const layout = () => evaluate(main, `(() => {
      const log=document.getElementById('log'), footer=document.querySelector('.footer'), activity=document.getElementById('activityPanel');
      return {height:log.clientHeight, scrollHeight:log.scrollHeight, top:log.scrollTop, viewport:innerHeight, documentHeight:document.documentElement.scrollHeight, footerBottom:footer.getBoundingClientRect().bottom, activityHeight:activity.getBoundingClientRect().height, activityBottom:activity.getBoundingClientRect().bottom, footerTop:footer.getBoundingClientRect().top};
    })()`);
    const filled = async marker => {
      await until('log rendered '+marker,()=>evaluate(main,'document.getElementById("log").textContent.endsWith('+JSON.stringify(marker+'\n')+')'));
    };
    const atTail = () => evaluate(main,'(() => { const log=document.getElementById("log"); return log.scrollHeight-log.scrollTop-log.clientHeight < 3; })()');
    const sendLog = (marker,lines=10) => main.webContents.send('log',Array.from({length:lines},(_,i)=>'Fixture process output '+i+' '+marker+' '+('data '.repeat(7))+'\n').join('')+marker+'\n');
    const originalSize=main.getContentSize();
    main.setContentSize(1000,700);
    await until('desktop viewport sized',()=>evaluate(main,'innerWidth>650 && innerHeight>=650'));
    await delay(150);
    const initial=await layout();
    assert.ok(initial.height>100,'Process log must have a visible viewport');
    sendLog('LONG_LOG_END',1800);
    await filled('LONG_LOG_END');
    await until('live log follows latest line',atTail);
    const full=await layout();
    assert.ok(full.scrollHeight>full.height*10,'Long output should overflow inside log');
    assert.equal(full.height,initial.height,'Log content must not resize its viewport');
    assert.equal(full.documentHeight,initial.documentHeight,'Output must not extend document');
    assert.ok(full.documentHeight<=full.viewport+1 && full.footerBottom<=full.viewport+1 && full.activityBottom<=full.footerTop+1,'Header/footer and log stay in desktop window');
    await evaluate(main,'document.getElementById("log").scrollTop=100');
    await until('scrolling back pauses live tail',()=>evaluate(main,'!document.getElementById("followStatus").disabled'));
    const paused=await layout();
    sendLog('PAUSED_LOG_END',20);
    await filled('PAUSED_LOG_END');
    assert.ok(Math.abs((await layout()).top-paused.top)<3,'New output must preserve manual scroll position');
    await evaluate(main,'document.getElementById("followStatus").click()');
    await until('resume jumps to live tail',atTail);
    await until('resume re-enables follow mode',()=>evaluate(main,'document.getElementById("followStatus").disabled'));
    record('Long log stays inside fixed viewport, pauses when reading history and resumes at live tail');
    // At the stacked small-window breakpoint, the workspace can scroll to
    // the activity, but process output still cannot extend it.
    main.setContentSize(630,600);
    await until('compact viewport sized',()=>evaluate(main,'innerWidth<=650'));
    await delay(150);
    const compact=await layout();
    sendLog('COMPACT_LOG_END',25);
    await filled('COMPACT_LOG_END');
    await until('compact log follows latest line',atTail);
    const compactFull=await layout();
    assert.equal(compactFull.height,compact.height,'Compact log viewport stays bounded');
    assert.equal(compactFull.activityHeight,compact.activityHeight,'Compact activity cannot grow from log output');
    assert.ok(compactFull.documentHeight<=compactFull.viewport+1,'Compact shell stays in the window');
    main.setContentSize(...originalSize);
    await delay(150);
    await evaluate(main,'document.getElementById("clearLog").click()');
    record('Compact window log scrolls independently without growing the activity panel');

    await evaluate(main,`document.querySelector('input[value="tv"]').click(); document.getElementById("discName").value="Smoke Series"; document.getElementById("discName").dispatchEvent(new Event("input")); document.getElementById("season").value=2; document.getElementById("season").dispatchEvent(new Event("input")); document.getElementById("discNumber").value=2; document.getElementById("discNumber").dispatchEvent(new Event("input"));`);
    await until('second disc continues legacy season counter',()=>evaluate(main,'document.getElementById("startingEpisode").value==="5" && !document.getElementById("startRip").disabled'));
    record('TV season/disc/episode continuation via actual IPC');
    await evaluate(main,'document.getElementById("startingEpisode").value=8; document.getElementById("startingEpisode").dispatchEvent(new Event("input"));');
    await until('manual episode preview',()=>evaluate(main,'document.getElementById("episodeProgress").textContent.includes("S02E08")'));
    await until('Output folder preview contains title, season, disc and episode',()=>evaluate(main,'document.getElementById("outputPreview").textContent.includes("Smoke Series") && document.getElementById("outputPreview").textContent.includes("Season 02") && document.getElementById("outputPreview").textContent.includes("Disc 02 - E08")'));
    record('Starting episode override and organized output folder preview');
    fixture.label='SMOKE_SERIES_S2_DISC3';
    await evaluate(main,'document.getElementById("refresh").click()');
    await until('disc label updated without overwriting title',()=>evaluate(main,'document.getElementById("discName").value==="Smoke Series" && document.getElementById("discNumber").value==="3" && document.getElementById("startingEpisode").value==="5"'));
    record('Disc swap retains series title and suggests next episode');
    await evaluate(main,`window.api.getConfig().then(config=>window.api.saveConfig({...config,nas:{...config.nas,enabled:true,host:'fixture-nas',username:'fixture',paths:[{name:'Movies',path:'/archive/Plex Folders/Movies'},{name:'TV',path:'/archive/Plex Folders/TV Shows'},{name:'Criterion Collection',path:'/archive/Plex Folders/Criterion Collection'}]}}))`);
    await until('configured anime destinations populated',()=>evaluate(main,'document.getElementById("destType").options.length===7'));
    await evaluate(main,`document.querySelector('input[value="anime-series"]').click()`);
    await until('anime series uses tracker',()=>evaluate(main,'!document.getElementById("tvFields").hidden && document.getElementById("startingEpisode").value==="5" && !document.getElementById("startRip").disabled && document.getElementById("destType").value==="nas_4" && document.getElementById("destinationDetails").textContent==="/archive/Plex Folders/Anime/Shows"'));
    await until('NAS series preview uses standard show and season folders by default',()=>evaluate(main,'document.getElementById("outputPreview").textContent.endsWith("/archive/Plex Folders/Anime/Shows/Smoke Series/Season 02")'));
    record('NAS series defaults to standard Plex show/season folders');
    await evaluate(main,`document.querySelector('input[value="anime-movie"]').click()`);
    await until('anime movie hides episodic controls',()=>evaluate(main,'document.getElementById("tvFields").hidden && document.getElementById("destType").value==="nas_3" && document.getElementById("destinationDetails").textContent==="/archive/Plex Folders/Anime/Movies"'));
    const migrated=JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'config.json'),'utf8'));
    assert.equal(migrated.nas.paths[3].path,'/archive/Plex Folders/Anime/Movies');
    assert.equal(migrated.nas.paths[4].path,'/archive/Plex Folders/Anime/Shows');
    await until('Movie output preview includes the title under the anime movies root',()=>evaluate(main,'document.getElementById("outputPreview").textContent.includes("/archive/Plex Folders/Anime/Movies/Smoke Series")'));
    record('Existing NAS config migrates to actual nested anime folders and previews the title directory');
    await evaluate(main,'document.getElementById("settings").click()');
    const nasSettings=await until('NAS settings opened',()=>getSettings());
    await until('NAS form populated',()=>evaluate(nasSettings,'document.getElementById("host").value==="fixture-nas"'));
    await evaluate(nasSettings,'document.getElementById("detectNas").click()');
    await until('Detected host key shown',()=>evaluate(nasSettings,'!document.getElementById("nasDetected").hidden && !document.getElementById("trustNas").disabled'));
    await evaluate(nasSettings,'document.getElementById("trustNas").click()');
    await until('NAS verified and saved',()=>evaluate(nasSettings,'document.getElementById("nasSetupNotice").textContent.includes("Settings saved")'));
    assert.equal(fixture.nasTest.hostKey,'ssh-ed25519 255 SHA256:'+'A'.repeat(43));
    assert.equal(fixture.nasTest.paths.length,5);
    const nasSaved=JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'config.json'),'utf8'));
    assert.equal(nasSaved.nas.hostKey,fixture.nasTest.hostKey);
    await evaluate(nasSettings,'document.getElementById("closeSettings").click()');
    await until('NAS settings closed',()=>!getSettings());
    record('NAS setup detects host key, confirms trust, tests destinations, persists pin through actual IPC');

    await evaluate(main,'document.getElementById("updates").click()');
    await until('update IPC reached main process',()=>fixture.updateCount===1);
    const updates=await until('Updater BrowserWindow opened',()=>getUpdate());
    await until('Public update available without login',()=>evaluate(updates,'document.readyState==="complete" && !document.getElementById("downloadUpdate").hidden && !document.getElementById("downloadUpdate").disabled && document.getElementById("updateTitle").textContent.includes("9.0.0") && !document.getElementById("authPanel")'));
    await evaluate(updates,'document.getElementById("downloadUpdate").click()');
    await until('Download routed through updater IPC',()=>fixture.updateDownloadCount===1);
    await until('Update status rendered',()=>evaluate(updates,'document.getElementById("updateTitle").textContent==="Update package opened"'));
    await evaluate(updates,'setTimeout(()=>document.getElementById("closeUpdate").click(),50)');
    await until('Update window closed',()=>!getUpdate());
    record('Update window finds public release and downloads via actual IPC without sign-in');
    // Independent probe of the host adapter, without assuming a disc drive on CI.
    const actual = await probe();
    assert.ok(Array.isArray(actual));
    record('Native optical enumeration completed', { drives: actual.length });
    // Launch an in-memory fixture rip via the real UI, then close the window.
    // Closing must never prompt, refuse, or wait for the rip to finish.
    await until('start available for fixture rip',()=>evaluate(main,'!document.getElementById("startRip").disabled'));
    await evaluate(main,'document.getElementById("startRip").click()');
    await until('fixture rip is active',()=>evaluate(main,'document.getElementById("jobState").textContent.includes("Running") && document.getElementById("stageMessage").textContent==="Fixture rip in progress"'));
    main.close();
    await until('active rip does not block closing',()=>!getMain()&&fixture.ripAbortCount===1,3000);
    record('Main window closes immediately during a rip and aborts the active operation');
    assert.equal(diagnostics.length,0,'Electron renderer/preload reported errors: ' + diagnostics.join('; '));
    report.ok = true;
  } catch (err) {
    report.ok = false;
    report.error = err.stack || String(err);
  }
  try { fs.writeFileSync(process.env.RIPDISC_SMOKE_REPORT,JSON.stringify(report,null,2)); }
  catch (err) { console.error('Unable to write smoke report',err); app.exit(1); return; }
  app.exit(report.ok ? 0 : 1);
}
module.exports = { desktopSmoke };
