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
const evaluate = (win, js) => win.webContents.executeJavaScript(js);
async function desktopSmoke({ app, getMain, getSettings, fixture, diagnostics, probe }) {
  const report = { platform: process.platform, packaged: app.isPackaged, checks: [], diagnostics };
  const record = (check, data) => report.checks.push({ check, ...(data === undefined ? {} : { data }) });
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
    await evaluate(settings,'document.getElementById("defaultFolder").value = ' + JSON.stringify(fixture.output) + '; document.getElementById("saveSettings").click()');
    await until('settings saved and window closed', () => !getSettings());
    const persisted = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'config.json'),'utf8'));
    assert.equal(persisted.defaultFolder,fixture.output);
    record('Settings persisted using real IPC');
    await evaluate(main,'document.getElementById("toggleActivity").click()');
    await until('activity pane hidden', () => evaluate(main,'document.getElementById("activityPanel").hidden'));
    await evaluate(main,'document.getElementById("toggleActivity").click()');
    await until('activity pane restored', () => evaluate(main,'!document.getElementById("activityPanel").hidden'));
    record('Activity toggle');
    // Independent probe of the host adapter, without assuming a disc drive on CI.
    const actual = await probe();
    assert.ok(Array.isArray(actual));
    record('Native optical enumeration completed', { drives: actual.length });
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
