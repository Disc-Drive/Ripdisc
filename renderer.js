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
let drives = [], scanning = false, busy = false, activityVisible = true, startedAt = 0, follow = true;
let episodeRevision = 0, episodeLoading = false, episodeError = '', episodeManual = false, episodeData = null, nextDisc = null;
let selectionKey = '', logBuffer = '', scanFailed = false, logFrame = null;
const steps = ['scan', 'rip', 'encode', 'transfer', 'complete'];
const drive = () => drives.find(d => d.letter === $('driveSelect').value);
const driveName = id => /^[A-Z]$/.test(id || '') ? id + ':' : id;
const mode = () => document.querySelector('input[name="mode"]:checked').value;
const episodic = () => ['tv','anime-series'].includes(mode());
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
function episodeFieldsValid() {
  return ['season','discNumber','startingEpisode','minLength'].every(id => $(id).validity.valid);
}
function episodePreview() {
  if (!episodic() || !episodeData || episodeLoading) return;
  if (!$('startingEpisode').validity.valid) { $('episodeProgress').textContent = 'Enter a valid starting episode.'; return; }
  const start = Number($('startingEpisode').value);
  const tag = 'S' + String($('season').value).padStart(2,'0') + 'E' + String(start).padStart(2,'0');
  const prior = episodeData.recorded;
  const note = prior ? 'Disc already recorded: E' + String(prior.firstEpisode).padStart(2,'0') + '–E' + String(prior.lastEpisode).padStart(2,'0') + '. ' : '';
  $('episodeProgress').textContent = note + 'Next unassigned episode: ' + episodeData.nextEpisode + '. Starting file: ' + tag + '.';
}
async function refreshEpisodeProgress(reset = false) {
  if (reset) episodeManual = false;
  const revision = ++episodeRevision;
  episodeData = null;
  episodeError = '';
  episodeLoading = false;
  if (!episodic()) { $('episodeProgress').textContent = ''; updateAvailability(); return; }
  if (!$('discName').value.trim() || !$('season').validity.valid || !$('discNumber').validity.valid) {
    $('episodeProgress').textContent = 'Enter the series title, season and disc number.';
    updateAvailability(); return;
  }
  episodeLoading = true;
  $('episodeProgress').textContent = 'Checking episode history…';
  updateAvailability();
  try {
    const progress = await api.getEpisodeProgress({discName:$('discName').value,season:$('season').value,discNumber:$('discNumber').value});
    if (revision !== episodeRevision) return;
    episodeData = progress;
    if (!episodeManual) $('startingEpisode').value = progress.suggestedEpisode;
  } catch (err) {
    if (revision !== episodeRevision) return;
    episodeError = err.message || 'Unable to read episode history.';
    $('episodeProgress').textContent = episodeError;
    $('episodeProgress').classList.add('error');
  } finally {
    if (revision === episodeRevision) {
      episodeLoading = false;
      if (!episodeError) { $('episodeProgress').classList.remove('error'); episodePreview(); }
      updateAvailability();
    }
  }
}
function applyDiscMetadata(label, fallback = false) {
  const season = /(?:^|[ _.-])(?:SEASON|S)[ _.-]*0*(\d{1,2})(?=$|[ _.-]|DISC|DISK)/i.exec(label || '');
  const disc = /(?:DISC|DISK|DVD)[ _.-]*0*(\d{1,3})(?=$|[ _.-])/i.exec(label || '');
  if (season && Number(season[1]) > 0) $('season').value = Number(season[1]);
  if (disc && Number(disc[1]) > 0) $('discNumber').value = Number(disc[1]);
  else if (fallback && nextDisc) $('discNumber').value = Math.min(999,nextDisc);
  nextDisc = null;
}
function modeDestinationIndex(type = mode()) {
  const names = {
    movie:/^(?:movies?|films?)$/i,
    tv:/^(?:tv(?: shows?| series)?|shows?|series)$/i,
    'anime-movie':/^(?:anime\s*(?:movies?|films?)|(?:movies?|films?)\s*anime)$/i,
    'anime-series':/^(?:anime\s*(?:tv(?: shows?)?|shows?|series)|(?:tv(?: shows?)?|shows?|series)\s*anime)$/i
  };
  const normalize = value => String(value||'').replace(/[_-]/g,' ').replace(/\s+/g,' ').trim();
  return (config.nas?.paths || []).findIndex(p=>{
    if (!p.path) return false;
    if (p.contentType) return p.contentType===type;
    const parts=p.path.replace(/\/+$/,'').split('/');
    const basename=normalize(parts.pop()), parent=normalize(parts.pop());
    if (/^anime$/i.test(parent)) return (type==='anime-movie' && names.movie.test(basename)) || (type==='anime-series' && names.tv.test(basename));
    const nameType=Object.keys(names).find(key=>names[key].test(normalize(p.name)));
    return nameType ? nameType===type : names[type]?.test(basename);
  });
}
function selectModeDestination() {
  if (!config.nas?.enabled) return;
  const index = modeDestinationIndex();
  if (index !== -1) {
    $('destType').value = 'nas_' + index;
    syncDestination(); storeDestination(dest());
  } else if (mode().startsWith('anime')) {
    // If the user's library structure is unknown, explicitly require a choice.
    // Never silently redirect an anime rip into the regular TV/Movie folder.
    $('destType').value = '';
    syncDestination();
  }
}
function syncMode(reset = false) {
  $('tvFields').hidden = !episodic();
  for (const el of $('tvFields').querySelectorAll('input')) el.disabled = !episodic() || busy;
  $('discName').placeholder = episodic() ? 'Series title' : 'Film title';
  if (episodic() && reset) applyDiscMetadata(drive()?.label);
  refreshEpisodeProgress(reset);
}
function previewOutputFolder() {
  if (busy) return;
  const title=$('discName').value.trim();
  const local=dest()==='local';
  const base=local?$('folderPath').value.trim():/^nas_\d+$/.test(dest())?config.nas?.paths?.[Number(dest().slice(4))]?.path:'';
  if(!base||!title||!window.ripdiscLayout||(episodic()&&!episodeFieldsValid())){
    $('outputPreview').textContent='';
    return;
  }
  const selected={discName:title,isTV:episodic(),season:Number($('season').value),discNumber:Number($('discNumber').value),destinationType:local?'local':'nas',nas:config.nas};
  const parts=window.ripdiscLayout.parts(selected,Number($('startingEpisode').value),null);
  const separator=local&&(/^[A-Za-z]:[\\/]/.test(base)||base.startsWith('\\\\'))?'\\':'/';
  $('outputPreview').textContent='Output folder: '+base.replace(/[\\/]+$/,'')+separator+parts.join(separator);
}
function updateAvailability() {
  previewOutputFolder();
  const valid = !busy && !scanFailed && (!episodic() || (episodeFieldsValid() && !!episodeData && !episodeLoading && !episodeError)) && !!drive()?.loaded && !!$('discName').value.trim() &&
    (dest() === 'local' ? !!$('folderPath').value.trim() : /^nas_\d+$/.test(dest()) && !!config.nas?.paths?.[Number(dest().slice(4))]?.path);
  $('startRip').disabled = !valid;
  if (busy) return;
  if (scanFailed) showNotice('Drive detection failed. Refresh to retry.', true);
  else if (!drive()?.loaded) showNotice('Insert a disc in the selected drive.');
  else if (!$('discName').value.trim()) showNotice('Enter a title.');
  else if (episodic() && !episodeFieldsValid()) showNotice('Enter a valid season, disc and starting episode.');
  else if (episodic() && episodeLoading) showNotice('Checking episode history…');
  else if (episodic() && episodeError) showNotice(episodeError, true);
  else if (!dest()) showNotice('Select an anime destination or configure its NAS folder in Settings.', true);
  else if (dest() === 'local' && !$('folderPath').value.trim()) showNotice('Choose an output folder.');
  else showNotice('Ready to rip.');
}
function updateDrive(forceTitle = false) {
  const selected = drive();
  const nextKey = selected ? selected.letter + ':' + selected.label + ':' + selected.loaded : '';
  if (forceTitle || nextKey !== selectionKey) {
    if (!busy) {
      if (!episodic() || !$('discName').value.trim()) {
        $('discName').value = selected?.label || '';
      }
      if (episodic() && selected?.loaded) {
        applyDiscMetadata(selected.label, true);
        refreshEpisodeProgress(true);
      }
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
  const path = /^nas_\d+$/.test(dest()) ? config.nas?.paths?.[Number(dest().slice(4))] : null;
  $('destinationDetails').textContent = !dest() ? 'Anime NAS folder is not configured. Choose a destination or add its path in Settings.' : local ? 'Save directly to a local or mounted network folder.' : path?.path || '';
  $('footerDest').textContent = !dest() ? 'Destination: not selected' : local ? 'Destination: local' : 'Destination: ' + (path?.name || 'NAS');
  updateAvailability();
}
async function loadConfig() {
  config = await api.getConfig();
  const current = $('destType').value;
  const opts = [option('local', 'Local folder')];
  if (config.nas?.enabled) { const placeholder = option('', 'Choose destination'); placeholder.disabled = true; opts.unshift(placeholder); }
  if (config.nas?.enabled) for (const [i, p] of (config.nas.paths || []).entries()) {
    if (p.path) opts.push(option('nas_' + i, p.name || p.path));
  }
  $('destType').replaceChildren(...opts);
  // On first setup prefer configured NAS destinations, retaining existing choices later.
  const saved = savedDestination();
  const standard = modeDestinationIndex();
  const savedIndex = /^nas_\d+$/.test(saved||'') ? Number(saved.slice(4)) : -1;
  const savedAnime = savedIndex >= 0 && ['anime-movie','anime-series'].some(type=>modeDestinationIndex(type)===savedIndex);
  const preferred = mode().startsWith('anime') || savedAnime ? (standard >= 0 ? 'nas_' + standard : '') : saved || (standard >= 0 ? 'nas_' + standard : opts.find(o=>o.value.startsWith('nas_'))?.value || current);
  $('destType').value = opts.some(o => o.value === preferred) ? preferred : 'local';
  if (!$('folderPath').value) $('folderPath').value = config.defaultFolder || '';
  syncDestination();
}
function setBusy(value) {
  busy = value;
  for (const el of $('ripForm').querySelectorAll('input, select, button')) el.disabled = value;
  $('refresh').disabled = value;
  $('updates').disabled = value;
  $('clearLog').disabled = value;
  $('startRip').querySelector('span').textContent = value ? 'Ripping…' : 'Start rip';
  if (!value) { for (const el of $('tvFields').querySelectorAll('input')) el.disabled = !episodic(); updateAvailability(); }
}
function setFollow(value) {
  follow = Boolean(value);
  const button = $('followStatus');
  button.textContent = follow ? 'Auto-scroll on' : 'Resume auto-scroll';
  button.disabled = follow;
}
function scrollToLatest() {
  const el = $('log');
  if (activityVisible && el.clientHeight > 0 && follow) el.scrollTop = el.scrollHeight;
}
function writeLog(text) {
  const el = $('log');
  logBuffer += String(text);
  if (logBuffer.length > 500000) logBuffer = '[Earlier output truncated]\n' + logBuffer.slice(-450000);
  if (logFrame === null) logFrame = requestAnimationFrame(() => {
    logFrame = null;
    const oldTop = el.scrollTop;
    el.textContent = logBuffer;
    if (follow) scrollToLatest();
    else if (activityVisible) el.scrollTop = oldTop;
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
  if(status.outputFolder) $('outputPreview').textContent='Output folder: '+status.outputFolder;
  if (complete || failed) {
    updateElapsed();
    setBusy(false);
    if (complete && status.tracking) {
      nextDisc = status.tracking.discNumber + 1;
      refreshEpisodeProgress(true);
    }
    writeLog('\n' + status.message + '\n');
    if(status.outputFolder)$('outputPreview').textContent='Output folder: '+status.outputFolder;
    showNotice(status.message, failed);
    refreshDrives();
  }
}
async function start(event) {
  event.preventDefault();
  if (busy || $('startRip').disabled) return;
  const data = { discName: $('discName').value, driveLetter: $('driveSelect').value, destinationType: dest() === 'local' ? 'local' : 'nas',
    localPath: $('folderPath').value, nasIndex: Number(dest().slice(4)), mode: mode(), season: $('season').value, discNumber: $('discNumber').value, startingEpisode: $('startingEpisode').value, minLength: $('minLength').value };
  setBusy(true);
  startedAt = Date.now();
  $('elapsed').textContent = '00:00';
  logBuffer = '';
  setFollow(true);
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
  if (visible) requestAnimationFrame(scrollToLatest);
}
$('refresh').addEventListener('click', refreshDrives);
$('settings').addEventListener('click', action(() => api.openSettings()));
$('driveSelect').addEventListener('change', () => updateDrive(true));
$('discName').addEventListener('input', () => { nextDisc = null; if (episodic()) refreshEpisodeProgress(true); else updateAvailability(); });
for (const id of ['season','discNumber']) $(id).addEventListener('input', () => { nextDisc = null; refreshEpisodeProgress(true); });
$('startingEpisode').addEventListener('input', () => { episodeManual = true; episodePreview(); updateAvailability(); });
$('minLength').addEventListener('input', updateAvailability);
$('updates').addEventListener('click', action(async () => {
  $('updates').disabled = true;
  $('updates').textContent = 'Checking…';
  try { await api.checkUpdates(); } finally { $('updates').disabled = busy; $('updates').textContent = 'Updates'; }
}));
$('folderPath').addEventListener('input', updateAvailability);
$('destType').addEventListener('change', () => { storeDestination(dest()); syncDestination(); });
document.querySelectorAll('input[name="mode"]').forEach(el => el.addEventListener('change', () => { syncMode(true); selectModeDestination(); }));
$('browse').addEventListener('click', action(async () => { const folder = await api.selectFolder(); if (folder) { $('folderPath').value = folder; updateAvailability(); } }));
$('ripForm').addEventListener('submit', start);
$('toggleActivity').addEventListener('click', action(async () => { showActivity(!activityVisible); await api.toggleActivity(activityVisible); }));
$('copyLog').addEventListener('click', action(() => api.copyLog(logBuffer || $('log').textContent)));
$('clearLog').addEventListener('click', () => { if (!busy) { logBuffer = ''; if (logFrame !== null) { cancelAnimationFrame(logFrame); logFrame = null; } $('log').textContent = 'No activity to display.'; setFollow(true); scrollToLatest(); } });
$('followStatus').addEventListener('click', () => { setFollow(true); scrollToLatest(); });
$('log').addEventListener('scroll', () => {
  const el = $('log');
  if (!activityVisible || !el.clientHeight) return;
  setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 12);
});
// A window resize or status-panel change can alter the log viewport. Keep
// following the latest line without scrolling the application itself.
const logResizeObserver = new ResizeObserver(scrollToLatest);
logResizeObserver.observe($('log'));
// Keep initial drive/config loading independent of event subscriptions.
for (const [method, callback] of [
  ['onLog', writeLog],
  ['onJobStatus', jobStatus],
  ['onActivityToggle', showActivity],
  ['onConfigUpdate', action(async () => { await loadConfig(); await refreshDrives(); await refreshEpisodeProgress(); })]
]) {
  try { api[method](callback); } catch (err) { reportError(err); }
}
(async () => { try { await loadConfig(); } catch (err) { showNotice(err.message, true); } await refreshDrives(); syncMode(); })();
setInterval(refreshDrives, 3000);
setInterval(updateElapsed, 1000);
})();
