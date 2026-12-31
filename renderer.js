(() => {
'use strict';
const $ = id => document.getElementById(id);
const api = window.api;
if (!api || typeof api.detectDiscs !== 'function') {
  $('formNotice').textContent = 'Application connection failed. Close and reopen Ripdisc.';
  $('formNotice').classList.add('error');
  $('driveDetails').textContent = 'Electron backend unavailable.';
  $('driveStatus').textContent = 'Connection failed';
  console.error('Ripdisc preload bridge is unavailable');
  return;
}
function reportError(err) {
  const message = err?.message || String(err || 'Unknown application error');
  showNotice(message, true);
  console.error(message);
}
function action(callback) {
  return async (...args) => {
    try { await callback(...args); } catch (err) { reportError(err); }
  };
}
window.addEventListener('error', event => reportError(event.error || event.message));
window.addEventListener('unhandledrejection', event => reportError(event.reason));
function savedDestination() {
  try { return localStorage.getItem('ripdisc.destination'); }
  catch { return null; }
}
function storeDestination(value) {
  try { localStorage.setItem('ripdisc.destination', value); }
  catch { /* The selector still works when storage is unavailable. */ }
}

let config = { nas: { paths: [] } };
let drives = [], scanning = false, busy = false, activityVisible = true, startedAt = 0, titleDirty = false, follow = true;
let selectionKey = '', logBuffer = '', scanFailed = false, logFrame = null;
const steps = ['scan', 'rip', 'encode', 'transfer', 'complete'];
const drive = () => drives.find(d => d.letter === $('driveSelect').value);
const driveName = id => /^[A-Z]$/.test(id || '') ? id + ':' : id;
const mode = () => document.querySelector('input[name="mode"]:checked').value;
const dest = () => $('destType').value;
function option(value, label) { return new Option(label, value); }
function showNotice(msg, error = false) {
  $('formNotice').textContent = msg;
  $('formNotice').classList.toggle('error', error);
}
function setChip(el, text, state) {
  el.textContent = '';
  el.append(document.createElement('i'), document.createTextNode(text));
  el.dataset.state = state;
}
function updateAvailability() {
  const valid = !busy && !scanFailed && !!drive()?.loaded && !!$('discName').value.trim() &&
    (dest() === 'local' ? !!$('folderPath').value.trim() : !!config.nas?.paths?.[Number(dest().slice(4))]?.path);
  $('startRip').disabled = !valid;
  if (busy) return;
  if (scanFailed) showNotice('Drive detection failed. Refresh to retry.', true);
  else if (!drive()?.loaded) showNotice('Insert a disc in the selected drive.');
  else if (!$('discName').value.trim()) showNotice('Enter a title.');
  else if (dest() === 'local' && !$('folderPath').value.trim()) showNotice('Choose an output folder.');
  else showNotice('Ready to rip.');
}
function updateDrive(forceTitle = false) {
  const selected = drive();
  const nextKey = selected ? selected.letter + ':' + selected.label + ':' + selected.loaded : '';
  if (forceTitle || nextKey !== selectionKey) {
    if (!busy && (forceTitle || !titleDirty || nextKey !== selectionKey)) {
      $('discName').value = selected?.label || '';
      titleDirty = false;
    }
    selectionKey = nextKey;
  }
  const loaded = !!selected?.loaded;
  setChip($('driveStatus'), scanFailed ? 'Scan failed' : loaded ? 'Disc ready' : 'No disc', scanFailed ? 'failed' : loaded ? 'ready' : 'idle');
  $('driveDetails').textContent = selected ? selected.model + (loaded ? ' · Disc inserted' : ' · Empty') : 'No optical drive detected.';
  $('footerDrive').textContent = `Optical drives: ${drives.length} · ${drives.filter(d => d.loaded).length} loaded`;
  updateAvailability();
}
async function refreshDrives() {
  if (scanning || busy) return;
  scanning = true;
  $('refresh').disabled = true;
  try {
    const next = await api.detectDiscs();
    scanFailed = false;
    const current = $('driveSelect').value;
    const changed = JSON.stringify(next) !== JSON.stringify(drives) || !$('driveSelect').options.length || !current;
    drives = next;
    if (changed) {
      $('driveSelect').replaceChildren(...(drives.length ? drives.map(d => option(d.letter, driveName(d.letter) + '  ' + (d.loaded ? d.label || 'Disc inserted' : 'Empty'))) : [option('', 'No optical drives')]));
      const preferred = current || config.driveLetter?.replace(':', '');
      const preferredDrive = drives.find(d => d.letter === preferred);
      $('driveSelect').value = preferredDrive?.letter || drives.find(d => d.loaded)?.letter || drives[0]?.letter || '';
    }
    updateDrive();
  } catch (err) {
    scanFailed = true;
    setChip($('driveStatus'), 'Scan failed', 'failed');
    $('driveDetails').textContent = err.message || 'Drive detection failed.';
    updateAvailability();
  } finally {
    scanning = false;
    $('refresh').disabled = busy;
  }
}
function syncDestination() {
  const local = dest() === 'local';
  $('localFields').hidden = !local;
  const path = config.nas?.paths?.[Number(dest().slice(4))];
  $('destinationDetails').textContent = local ? 'Save directly to a local or mounted network folder.' : path?.path || '';
  $('footerDest').textContent = local ? 'Destination: local' : 'Destination: ' + (path?.name || 'NAS');
  updateAvailability();
}
async function loadConfig() {
  config = await api.getConfig();
  const current = $('destType').value;
  const opts = [option('local', 'Local folder')];
  if (config.nas?.enabled) for (const [i, p] of (config.nas.paths || []).entries()) {
    if (p.path) opts.push(option('nas_' + i, p.name || p.path));
  }
  $('destType').replaceChildren(...opts);
  // On first setup prefer configured NAS destinations, retaining existing choices later.
  const saved = savedDestination();
  const preferred = saved || (opts.length > 1 ? opts[1].value : current);
  $('destType').value = opts.some(o => o.value === preferred) ? preferred : 'local';
  if (!$('folderPath').value) $('folderPath').value = config.defaultFolder || '';
  syncDestination();
}
function setBusy(value) {
  busy = value;
  for (const el of $('ripForm').querySelectorAll('input, select, button')) el.disabled = value;
  $('refresh').disabled = value;
  $('clearLog').disabled = value;
  $('startRip').querySelector('span').textContent = value ? 'Ripping…' : 'Start rip';
  if (!value) updateAvailability();
}
function writeLog(text) {
  const el = $('log');
  logBuffer += String(text);
  if (logBuffer.length > 500000) logBuffer = '[Earlier output truncated]\n' + logBuffer.slice(-450000);
  if (logFrame === null) logFrame = requestAnimationFrame(() => {
    logFrame = null;
    el.textContent = logBuffer;
    if (follow) el.scrollTop = el.scrollHeight;
  });
}
function updateElapsed() {
  if (!startedAt || !busy) return;
  const s = Math.floor((Date.now() - startedAt) / 1000);
  $('elapsed').textContent = (s >= 3600 ? String(Math.floor(s / 3600)).padStart(2, '0') + ':' : '') + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function jobStatus(status) {
  const running = status.state === 'running';
  const complete = status.state === 'complete';
  const failed = status.state === 'failed';
  const stageIndex = steps.indexOf(status.stage);
  setChip($('jobState'), running ? 'Running' : complete ? 'Complete' : failed ? 'Failed' : 'Idle', status.state);
  for (const [i, item] of [...document.querySelectorAll('[data-stage]')].entries()) {
    item.classList.toggle('done', complete || i < stageIndex);
    item.classList.toggle('active', !complete && i === stageIndex);
  }
  const value = Number.isFinite(status.progress) ? Math.max(0, Math.min(100, status.progress)) : null;
  $('progressTrack').classList.toggle('indeterminate', running && value === null);
  $('progressFill').style.width = (value === null ? 0 : value) + '%';
  if (value === null) $('progressTrack').removeAttribute('aria-valuenow');
  else $('progressTrack').setAttribute('aria-valuenow', String(Math.round(value)));
  $('stagePercent').textContent = value === null ? '' : Math.round(value) + '%';
  $('stageMessage').textContent = status.message || '';
  if (complete || failed) {
    updateElapsed();
    setBusy(false);
    writeLog('\n' + status.message + '\n');
    showNotice(status.message, failed);
    refreshDrives();
  }
}
async function start(event) {
  event.preventDefault();
  if (busy || $('startRip').disabled) return;
  const data = { discName: $('discName').value, driveLetter: $('driveSelect').value, destinationType: dest() === 'local' ? 'local' : 'nas',
    localPath: $('folderPath').value, nasIndex: Number(dest().slice(4)), mode: mode(), season: $('season').value, minLength: $('minLength').value };
  setBusy(true);
  startedAt = Date.now();
  $('elapsed').textContent = '00:00';
  logBuffer = '';
  follow = true;
  writeLog('Starting ' + data.discName + ' from ' + driveName(data.driveLetter) + '\n');
  showNotice('Rip in progress.');
  jobStatus({ state: 'running', stage: 'scan', message: 'Preparing rip' });
  try { await api.startRip(data); } catch (err) { jobStatus({ state: 'failed', stage: 'scan', message: err.message || 'Unable to start rip.' }); }
}
function showActivity(visible) {
  activityVisible = visible;
  $('activityPanel').hidden = !visible;
  document.querySelector('.workspace').classList.toggle('activity-hidden', !visible);
  $('toggleActivity').textContent = visible ? 'Hide activity' : 'Show activity';
  $('toggleActivity').setAttribute('aria-pressed', String(visible));
}
$('refresh').addEventListener('click', refreshDrives);
$('settings').addEventListener('click', action(() => api.openSettings()));
$('driveSelect').addEventListener('change', () => updateDrive(true));
$('discName').addEventListener('input', () => { titleDirty = true; updateAvailability(); });
$('folderPath').addEventListener('input', updateAvailability);
$('destType').addEventListener('change', () => { storeDestination(dest()); syncDestination(); });
document.querySelectorAll('input[name="mode"]').forEach(el => el.addEventListener('change', () => { $('tvFields').hidden = mode() !== 'tv'; }));
$('browse').addEventListener('click', action(async () => { const folder = await api.selectFolder(); if (folder) { $('folderPath').value = folder; updateAvailability(); } }));
$('ripForm').addEventListener('submit', start);
$('toggleActivity').addEventListener('click', action(async () => { showActivity(!activityVisible); await api.toggleActivity(activityVisible); }));
$('copyLog').addEventListener('click', action(() => api.copyLog(logBuffer || $('log').textContent)));
$('clearLog').addEventListener('click', () => { if (!busy) { logBuffer = ''; if (logFrame !== null) { cancelAnimationFrame(logFrame); logFrame = null; } $('log').textContent = 'No activity to display.'; } });
$('log').addEventListener('scroll', () => {
  const el = $('log');
  follow = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
  $('followStatus').textContent = follow ? 'Auto-scroll on' : 'Auto-scroll paused';
});
// Keep initial drive/config loading independent of event subscriptions.
for (const [method, callback] of [
  ['onLog', writeLog],
  ['onJobStatus', jobStatus],
  ['onActivityToggle', showActivity],
  ['onConfigUpdate', action(async () => { await loadConfig(); await refreshDrives(); })]
]) {
  try { api[method](callback); } catch (err) { reportError(err); }
}
(async () => { try { await loadConfig(); } catch (err) { showNotice(err.message, true); } await refreshDrives(); })();
setInterval(refreshDrives, 3000);
setInterval(updateElapsed, 1000);
})();
