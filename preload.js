'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  detectDiscs: () => ipcRenderer.invoke('detect-discs'),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  startRip: data => ipcRenderer.invoke('start-rip', data),
  openSettings: () => ipcRenderer.invoke('open-settings'),
  toggleActivity: visible => ipcRenderer.invoke('toggle-activity', visible),
  copyLog: content => ipcRenderer.invoke('copy-log', content),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectFile: () => ipcRenderer.invoke('select-file'),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: config => ipcRenderer.invoke('save-config', config),
  onLog: cb => ipcRenderer.on('log', (_, data) => cb(data)),
  onJobStatus: cb => ipcRenderer.on('job-status', (_, status) => cb(status)),
  onConfigUpdate: cb => ipcRenderer.on('config-updated', () => cb()),
  onActivityToggle: cb => ipcRenderer.on('toggle-activity', (_, visible) => cb(visible))
});
