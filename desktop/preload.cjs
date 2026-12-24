const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('morai', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveVoiceInput: config => ipcRenderer.invoke('voice-input:save', config),
  refreshVoiceDevices: () => ipcRenderer.invoke('voice-input:refresh'),
  onVoiceSettings: callback => {
    const listener = () => callback();
    ipcRenderer.on('voice-input:settings', listener);
    return () => ipcRenderer.removeListener('voice-input:settings', listener);
  },
  checkMacAccess: () => ipcRenderer.invoke('mac-access:check'),
  openMacSettings: section => ipcRenderer.invoke('mac-access:settings', section),
  discoverEngines: () => ipcRenderer.invoke('engines:discover'),
  selectEngines: ids => ipcRenderer.invoke('engines:select', ids),
  connectEngine: id => ipcRenderer.invoke('engines:connect', id),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  groupUpdates: (action, value) => ipcRenderer.invoke('updates:group', action, value),
  setMode: mode => ipcRenderer.invoke('mode:set', mode),
  start: mode => ipcRenderer.invoke('server:start', mode),
  stop: () => ipcRenderer.invoke('server:stop'),
  restartCdp: () => ipcRenderer.invoke('desktop:restart-cdp'),
  restartAntigravityCdp: () => ipcRenderer.invoke('desktop:restart-antigravity-cdp'),
  setCloseAction: action => ipcRenderer.invoke('settings:close-action', action),
  speechPlans: () => ipcRenderer.invoke('speech:plans'),
  applySpeechPlan: (id, revision) => ipcRenderer.invoke('speech:apply', id, revision),
  configurationGet: () => ipcRenderer.invoke('configuration:get'),
  primaryStatus: refresh => ipcRenderer.invoke('configuration:primary-status', refresh === true),
  configurationSave: (revision, config) => ipcRenderer.invoke('configuration:save', revision, config),
  configurationPair: (action, revision, code) => ipcRenderer.invoke('configuration:pair', action, revision, code),
  configurationLongCode: () => ipcRenderer.invoke('configuration:long-code'),
  relayGet: () => ipcRenderer.invoke('relay:get'),
  relaySave: payload => ipcRenderer.invoke('relay:save', payload),
  relayRevokeDevice: id => ipcRenderer.invoke('relay:revoke-device', id),
  relayDeleteDevice: id => ipcRenderer.invoke('relay:delete-device', id),
  relayRotateIdentity: () => ipcRenderer.invoke('relay:rotate-identity'),
  selectQrOrigin: origin => ipcRenderer.invoke('pairing:origin', origin),
  openLink: kind => ipcRenderer.invoke('link:open', kind),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onMaximizedChange: callback => {
    const listener = (_event, maximized) => callback(Boolean(maximized));
    ipcRenderer.on('window:maximized', listener);
    return () => ipcRenderer.removeListener('window:maximized', listener);
  },
  onState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  }
});
