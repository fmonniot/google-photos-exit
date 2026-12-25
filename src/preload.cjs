const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('api', {
  settings: call('settings'),
  save: call('save'),
  openLink: call('open-link'),
  scanDownloads: call('scan-downloads'),
  chooseFiles: call('choose-files'),
  chooseFolder: call('choose-folder'),
  folderInfo: call('folder-info'),
  startImport: call('import'),
  verify: call('verify'),
  cancel: call('cancel'),
  taskbar: call('taskbar'),
  showFolder: call('show-folder'),
  showReport: call('show-report'),
  describeFiles: call('describe'),
  describeDropped: (files) => ipcRenderer.invoke('describe', [...files].map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  onProgress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p)),
});
