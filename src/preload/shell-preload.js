'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Minimal, explicit bridge for the browser chrome UI. The visited page never
 * receives this object; only the local shell document can call these methods.
 */
contextBridge.exposeInMainWorld('sim', {
  getSnapshot: () => ipcRenderer.invoke('app:get-snapshot'),
  navigate: (tabId, input) => ipcRenderer.invoke('tab:navigate', { tabId, input }),
  goBack: (tabId) => ipcRenderer.invoke('tab:back', { tabId }),
  goForward: (tabId) => ipcRenderer.invoke('tab:forward', { tabId }),
  reload: (tabId) => ipcRenderer.invoke('tab:reload', { tabId }),
  stop: (tabId) => ipcRenderer.invoke('tab:stop', { tabId }),
  home: (tabId) => ipcRenderer.invoke('tab:home', { tabId }),
  newTab: () => ipcRenderer.invoke('tab:new'),
  closeTab: (tabId) => ipcRenderer.invoke('tab:close', { tabId }),
  activateTab: (tabId) => ipcRenderer.invoke('tab:activate', { tabId }),
  togglePanel: () => ipcRenderer.invoke('ui:toggle-panel'),
  openLogsFolder: () => ipcRenderer.invoke('logs:open-folder'),
  openNetworkMarkdown: () => ipcRenderer.invoke('logs:open-network-markdown'),
  openReport: () => ipcRenderer.invoke('logs:open-report'),
  focusAddress: () => ipcRenderer.invoke('ui:focus-address'),
  onState: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('app:state', (_event, state) => callback(state));
    }
  },
  onLogEntry: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('log:entry', (_event, payload) => callback(payload));
    }
  },
  onFocusAddress: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('ui:focus-address', () => callback());
    }
  },
  onPageFocused: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('ui:page-focused', () => callback());
    }
  },
  onNotification: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('ui:notification', (_event, notification) => callback(notification));
    }
  },
});
