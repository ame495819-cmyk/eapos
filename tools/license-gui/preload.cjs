'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('eaposLicense', {
  status: () => ipcRenderer.invoke('license:status'),
  chooseKey: () => ipcRenderer.invoke('license:choose-key'),
  issue: data => ipcRenderer.invoke('license:issue', data),
  copy: value => ipcRenderer.invoke('license:copy', value),
  openFolder: () => ipcRenderer.invoke('license:open-folder')
});
