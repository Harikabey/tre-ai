import electron from 'electron';

const { contextBridge, ipcRenderer } = electron;

contextBridge.exposeInMainWorld('electronAPI', {
  runCommand: (command, cwd) => ipcRenderer.invoke('run-command', { command, cwd }),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  captureScreen: () => ipcRenderer.invoke('capture-screen'),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', { title, body }),
  getLocalEngineStatus: () => ipcRenderer.invoke('get-local-engine-status'),
  downloadLocalModel: () => ipcRenderer.invoke('download-local-model'),
  startLocalEngine: () => ipcRenderer.invoke('start-local-engine'),
  onLocalEngineProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('local-engine-progress', listener);
    return () => ipcRenderer.removeListener('local-engine-progress', listener);
  },
});
