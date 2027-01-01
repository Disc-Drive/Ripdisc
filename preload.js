'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Never return ipcRenderer or Electron event objects through contextBridge.
// Electron 29+ actively restricts exposing ipcRenderer to web content.
function subscribe(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError('Expected a callback');
  ipcRenderer.on(channel, (_event, payload) => { callback(payload); });
}
contextBridge.exposeInMainWorld('api', {
  detectDiscs: () => ipcRenderer.invoke('detect-discs'),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  getEpisodeProgress: data => ipcRenderer.invoke('get-episode-progress', data),
  installDependencies: () => ipcRenderer.invoke('install-dependencies'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateConnect: (token,remember) => ipcRenderer.invoke('update-connect',token,remember),
  updateLogin: () => ipcRenderer.invoke('update-login'),
  updateForget: () => ipcRenderer.invoke('update-forget'),
  updateOpenTokenPage: () => ipcRenderer.invoke('update-open-token'),
  updateOpenDevice: () => ipcRenderer.invoke('update-open-device'),
  updateDownload: () => ipcRenderer.invoke('update-download'),
  updateCancel: () => ipcRenderer.invoke('update-cancel'),
  updateClose: () => ipcRenderer.invoke('update-close'),
  onUpdateProgress: cb => { subscribe('update-progress',cb); },
  startRip: data => ipcRenderer.invoke('start-rip', data),
  openSettings: () => ipcRenderer.invoke('open-settings'),
  closeSettings: () => ipcRenderer.invoke('close-settings'),
  toggleActivity: visible => ipcRenderer.invoke('toggle-activity', visible),
  copyLog: content => ipcRenderer.invoke('copy-log', content),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectFile: () => ipcRenderer.invoke('select-file'),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: config => ipcRenderer.invoke('save-config', config),
  onLog: cb => { subscribe('log', cb); },
  onJobStatus: cb => { subscribe('job-status', cb); },
  onConfigUpdate: cb => { subscribe('config-updated', cb); },
  onActivityToggle: cb => { subscribe('toggle-activity', cb); }
});
