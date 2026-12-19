const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('portalStudio', Object.freeze({
  openScene: () => ipcRenderer.invoke('portal:open-scene'),
  saveScene: (payload) => ipcRenderer.invoke('portal:save-scene', payload),
  confirm: (message) => ipcRenderer.invoke('portal:confirm', message),
  openPlaytest: (payload) => ipcRenderer.invoke('portal:open-playtest', payload),
  getPlaytestScene: () => ipcRenderer.invoke('portal:get-playtest-scene'),
  platform: process.platform
}));
