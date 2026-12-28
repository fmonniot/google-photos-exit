const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('api', {
  settings: call('settings'),
  save: call('save'),
  hasBrowser: call('has-browser'),
  openLink: call('open-link'),
  chooseFolder: call('choose-folder'),
  folderInfo: call('folder-info'),
  signIn: call('sign-in'),
  signedIn: call('signed-in'),
  look: call('look'),
  startExport: call('export'),
  signOut: call('sign-out'),
  verify: call('verify'),
  cancel: call('cancel'),
  taskbar: call('taskbar'),
  showFolder: call('show-folder'),
  showReport: call('show-report'),
  onProgress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p)),
});
