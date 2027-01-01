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

let config = {}, paths = [], nasScan = null, nasBusy = false;
function showNas() {
  $('nasFields').hidden = !$('enableNAS').checked;
  $('destinationsPanel').hidden = !$('enableNAS').checked;
  if (!$('enableNAS').checked) clearDetection();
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
  $('hostKeyHint').textContent = 'Use Detect NAS host key to automatically obtain the fingerprint, or enter it manually.';
  $('makemkv').placeholder = linux ? 'makemkvcon' : 'makemkvcon64.exe';
  $('handbrake').placeholder = linux ? 'HandBrakeCLI' : 'HandBrakeCLI.exe';
  const nas = config.nas || {};
  $('enableNAS').checked = !!nas.enabled;
  $('nasDiscFolders').checked = nas.discFolders === true;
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
function collectSettings(allowEmptyPaths=false) {
  const enabled = $('enableNAS').checked;
  const host = $('host').value.trim(), username = $('user').value.trim();
  const validPaths = paths.filter(p => p.name.trim() || p.path.trim()).map(p=>({...p}));
  if (enabled && (!host || !username || (!allowEmptyPaths && !validPaths.length) || validPaths.some(p => !p.name.trim() || !p.path.trim()))) throw new Error('Provide a host, username and complete NAS destinations.');
  return { ...config, driveLetter: $('driveLetter').value, defaultFolder: $('defaultFolder').value.trim(), workRoot: $('workRoot').value.trim(), encoder: $('encoder').value,
    nas: { ...config.nas, enabled, host, username, discFolders:$('nasDiscFolders').checked, port: Number($('port').value), privateKey: $('privateKey').value.trim(), hostKey: $('hostKey').value.trim(), paths: validPaths },
    tools: Object.fromEntries(['makemkv', 'handbrake', 'winscp', 'sftp'].map(k => [k, $(k).value.trim()])) };
}
function connectionFields() {
  return {nas:{host:$('host').value.trim(),port:Number($('port').value)},tools:Object.fromEntries(['winscp','sftp'].map(k=>[k,$(k).value.trim()]))};
}
function address() { return JSON.stringify(connectionFields().nas); }
function clearDetection() {nasScan=null;$('nasDetected').hidden=true;}
function nasNotice(message,error=false) {
  $('nasSetupNotice').textContent=message;
  $('nasSetupNotice').classList.toggle('error',error);
}
function setNasBusy(busy) {
  nasBusy=busy;
  for (const id of ['detectNas','testNas','trustNas','saveSettings','enableNAS','host','port','user','privateKey','browseKey','hostKey','nasFingerprint','winscp','sftp','installTools','addPath']) $(id).disabled=busy;
  for (const el of $('pathList').querySelectorAll('input,button')) el.disabled=busy;
}
function showFingerprint() {
  if (!nasScan) return;
  const key=nasScan.keys[Number($('nasFingerprint').value)]?.fingerprint || '';
  $('nasFingerprintText').textContent=key;
  const current=$('hostKey').value.trim();
  const changed=current && current!=='*' && current.split(' ').at(-1).replace(/^SHA256:/,'').replace(/=$/,'')!==key.split(' ').at(-1).replace(/^SHA256:/,'').replace(/=$/,'');
  $('nasTrustHint').textContent=(changed?'Warning: this differs from the currently pinned fingerprint. Verify the change before trusting. ':'')+'Compare the fingerprint with your NAS’s trusted SSH fingerprint before accepting.';
  $('nasTrustHint').classList.toggle('error',Boolean(changed));
}
$('nasFingerprint').addEventListener('change',showFingerprint);
for (const id of ['host','port']) $(id).addEventListener('input',()=>{
  clearDetection();
  // A saved key belongs to the original host/port, not a newly typed server.
  $('hostKey').value='';
  nasNotice('Detect the host key for this NAS.');
});
$('hostKey').addEventListener('input',showFingerprint);
$('detectNas').addEventListener('click',async()=>{
  if(nasBusy)return;
  clearDetection();
  setNasBusy(true);nasNotice('Detecting SSH host key…');
  try {
    const request=connectionFields(), current=address();
    const keys=await api.discoverNas(request);
    if(current!==address() || !$('enableNAS').checked)return;
    if(!keys.length)throw new Error('No SSH host key detected.');
    nasScan={address:current,keys};
    $('nasFingerprint').replaceChildren(...keys.map((key,i)=>new Option(key.algorithm,String(i))));
    $('nasDetected').hidden=false;showFingerprint();
    nasNotice('Host key detected. Trust it to test the connection.');
  } catch(err){nasNotice(err.message,true);}
  finally{setNasBusy(false);}
});
async function testAndSave(trust) {
  if(nasBusy)return;
  if(trust) {
    if(!nasScan || nasScan.address!==address()) {nasNotice('Detect the NAS host key again.',true);return;}
    $('hostKey').value=nasScan.keys[Number($('nasFingerprint').value)].fingerprint;
  }
  let next;
  try{next=collectSettings(true);}catch(err){nasNotice(err.message,true);return;}
  if(!next.nas.hostKey || next.nas.hostKey==='*'){nasNotice('Detect and trust the host key first.',true);return;}
  setNasBusy(true);nasNotice('Testing SSH connection and NAS destinations…');
  try {
    const result=await api.testNas({nas:next.nas,tools:next.tools});
    await api.saveConfig(next);
    config=next;
    clearDetection();
    nasNotice('NAS connected. '+result.count+' destination(s) verified. Settings saved.');
  }catch(err){nasNotice(err.message + '\nThe detected fingerprint is in the host key field. Correct the connection settings and retry, or save manually.',true);}
  finally{setNasBusy(false);}
}
$('trustNas').addEventListener('click',()=>testAndSave(true));
$('testNas').addEventListener('click',()=>testAndSave(false));
$('settingsForm').addEventListener('submit', async event => {
  event.preventDefault();
  if(nasBusy)return;
  const notice = $('settingsNotice');
  try {
    const next = collectSettings();
    $('saveSettings').disabled = true;
    await api.saveConfig(next); await api.closeSettings();
  } catch(err) { notice.textContent = err.message || 'Unable to save settings.'; notice.classList.add('error'); $('saveSettings').disabled = false; }
});
load().catch(err => { $('settingsNotice').textContent = err.message || 'Unable to load settings.'; $('settingsNotice').classList.add('error'); });

})();
