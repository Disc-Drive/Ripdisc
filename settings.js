(() => {
'use strict';
const $ = id => document.getElementById(id);
const api = window.api;
function reportError(err) {
  const message = err?.message || String(err || 'Unknown application error');
  $('settingsNotice').textContent = message;
  $('settingsNotice').classList.add('error');
  console.error(message);
}
if (!api || typeof api.getConfig !== 'function') {
  reportError('Application connection failed. Close and reopen Ripdisc.');
  return;
}
function action(callback) { return async (...args) => { try { await callback(...args); } catch (err) { reportError(err); } }; }
window.addEventListener('error', event => reportError(event.error || event.message));
window.addEventListener('unhandledrejection', event => reportError(event.reason));

let config = {}, paths = [];
function showNas() {
  $('nasFields').hidden = !$('enableNAS').checked;
  $('destinationsPanel').hidden = !$('enableNAS').checked;
}
function renderPaths() {
  $('pathList').replaceChildren();
  for (const [index, p] of paths.entries()) {
    const row = document.createElement('div'); row.className = 'path-row';
    for (const [key, title, placeholder] of [['name', 'Name', 'Movies'], ['path', 'Remote folder', '/media/movies']]) {
      const field = document.createElement('div');
      const label = document.createElement('label'); label.htmlFor = 'path-' + index + '-' + key; label.textContent = title;
      const input = document.createElement('input'); input.id = label.htmlFor; input.value = p[key] || ''; input.placeholder = placeholder;
      input.addEventListener('input', () => { p[key] = input.value; });
      field.append(label, input); row.append(field);
    }
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button ghost'; remove.textContent = 'Remove'; remove.setAttribute('aria-label', 'Remove destination ' + (index + 1));
    remove.addEventListener('click', () => { paths.splice(index, 1); renderPaths(); });
    row.append(remove); $('pathList').append(row);
  }
  if (!paths.length) { const p = document.createElement('p'); p.className = 'field-note'; p.textContent = 'No NAS destinations configured.'; $('pathList').append(p); }
}
async function load() {
  config = await api.getConfig();
  const linux = await api.getPlatform() === 'linux';
  $('workRoot').value = config.workRoot || '';
  $('encoder').value = config.encoder || 'auto';
  $('workHint').textContent = linux ? 'Default: ~/Rips' : 'Default: C:\\Rips';
  $('winScpRow').hidden = linux;
  $('sftpRow').hidden = !linux;
  $('privateKeyLabel').textContent = linux ? 'OpenSSH private key (not PPK)' : 'Private key (PPK or configured agent)';
  $('hostKeyHint').textContent = linux ? 'Use SHA256:… to pin the host. If blank, the server must already be trusted in OpenSSH known_hosts.' : 'Pin the NAS fingerprint to verify its identity. Blank preserves legacy connection behavior.';
  $('makemkv').placeholder = linux ? 'makemkvcon' : 'makemkvcon64.exe';
  $('handbrake').placeholder = linux ? 'HandBrakeCLI' : 'HandBrakeCLI.exe';
  const nas = config.nas || {};
  $('enableNAS').checked = !!nas.enabled;
  $('nasDiscFolders').checked = nas.discFolders !== false;
  $('host').value = nas.host || '';
  $('user').value = nas.username || '';
  $('port').value = nas.port || 22;
  $('privateKey').value = nas.privateKey || '';
  $('hostKey').value = nas.hostKey || '';
  $('defaultFolder').value = config.defaultFolder || '';
  for (const key of ['makemkv', 'handbrake', 'winscp', 'sftp']) $(key).value = config.tools?.[key] || '';
  paths = (nas.paths || []).map(p => ({ ...p }));
  renderPaths(); showNas();
  try {
    const drives = await api.detectDiscs();
    for (const d of drives) $('driveLetter').append(new Option((/^[A-Z]$/.test(d.letter) ? d.letter + ':' : d.letter) + ' · ' + d.model, d.letter));
  } catch { /* Retain the configured drive if enumeration is unavailable. */ }
  const saved = (config.driveLetter || '').replace(':', '');
  if (saved && ![...$('driveLetter').options].some(o => o.value === saved)) $('driveLetter').append(new Option(saved + ' · Not connected', saved));
  $('driveLetter').value = saved;
}
$('installTools').addEventListener('click',action(async()=>{
  const button=$('installTools');
  button.disabled=true;button.textContent='Checking/installing…';
  try{
    const result=await api.installDependencies();
    const updated=await api.getConfig();
    config={...config,tools:updated.tools,dependencySetupVersion:updated.dependencySetupVersion};
    for(const key of ['makemkv','handbrake','winscp','sftp'])if(updated.tools?.[key])$(key).value=updated.tools[key];
    const notice=$('settingsNotice');
    notice.textContent=result.errors?.length?result.errors.join(' · '):'Tools are ready.';
    notice.classList.toggle('error',Boolean(result.errors?.length));
  }finally{button.disabled=false;button.textContent='Install missing tools';}
}));
$('enableNAS').addEventListener('change', showNas);
$('addPath').addEventListener('click', () => { paths.push({ name: '', path: '' }); renderPaths(); $('path-' + (paths.length - 1) + '-name').focus(); });
$('closeSettings').addEventListener('click', action(() => api.closeSettings()));
$('cancelSettings').addEventListener('click', action(() => api.closeSettings()));
$('browseWork').addEventListener('click', action(async () => { const folder = await api.selectFolder(); if (folder) $('workRoot').value = folder; }));
$('browseDefault').addEventListener('click', action(async () => { const folder = await api.selectFolder(); if (folder) $('defaultFolder').value = folder; }));
$('browseKey').addEventListener('click', action(async () => { const file = await api.selectFile(); if (file) $('privateKey').value = file; }));
document.querySelectorAll('.browse-tool').forEach(el => el.addEventListener('click', action(async () => { const file = await api.selectFile(); if (file) $(el.dataset.target).value = file; })));
$('settingsForm').addEventListener('submit', async event => {
  event.preventDefault();
  const enabled = $('enableNAS').checked;
  const host = $('host').value.trim();
  const username = $('user').value.trim();
  const validPaths = paths.filter(p => p.name.trim() || p.path.trim());
  const notice = $('settingsNotice');
  if (enabled && (!host || !username || !validPaths.length || validPaths.some(p => !p.name.trim() || !p.path.trim()))) {
    notice.textContent = 'Provide a host, username and complete NAS destinations.'; notice.classList.add('error'); return;
  }
  const next = { ...config, driveLetter: $('driveLetter').value, defaultFolder: $('defaultFolder').value.trim(), workRoot: $('workRoot').value.trim(), encoder: $('encoder').value,
    nas: { ...config.nas, enabled, host, username, discFolders:$('nasDiscFolders').checked, port: Number($('port').value), privateKey: $('privateKey').value.trim(), hostKey: $('hostKey').value.trim(), paths: validPaths },
    tools: Object.fromEntries(['makemkv', 'handbrake', 'winscp', 'sftp'].map(k => [k, $(k).value.trim()])) };
  $('saveSettings').disabled = true;
  try { await api.saveConfig(next); await api.closeSettings(); }
  catch (err) { notice.textContent = err.message || 'Unable to save settings.'; notice.classList.add('error'); $('saveSettings').disabled = false; }
});
load().catch(err => { $('settingsNotice').textContent = err.message || 'Unable to load settings.'; $('settingsNotice').classList.add('error'); });

})();
