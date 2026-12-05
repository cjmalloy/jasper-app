const { contextBridge, ipcRenderer } = require('electron')

// Only the local management pages may use the privileged API; embedded content must never see it.
const pagesArg = process.argv.find(a => a.startsWith('--jasper-management-pages='));
const managementPages = pagesArg ? JSON.parse(pagesArg.substring('--jasper-management-pages='.length)) : [];
const isManagementPage = process.isMainFrame &&
  window.location.protocol === 'file:' &&
  managementPages.includes(window.location.href.split(/[?#]/)[0]);

// Strip the raw event so pages cannot reach event.sender
const listen = (channel, callback) => ipcRenderer.on(channel, (_event, ...args) => callback(...args));

if (isManagementPage) {
  contextBridge.exposeInMainWorld('electronAPI', {
    handleSettings: (callback) => listen('update-settings', callback),
    updateImageTags: (callback) => listen('image-tags', callback),
    streamLogs: (callback) => listen('stream-logs', callback),
    handleLogServices: (callback) => listen('log-services', callback),
    notifyFinished: (callback) => listen('finished', callback),
    handleLocale: (callback) => listen('locale', callback),

    fetchLogs: () => ipcRenderer.send('fetch-logs'),
    resizePty: (size) => ipcRenderer.send('resize-pty', size),
    setLogServices: (services) => ipcRenderer.send('set-log-services', services),
    fetchSettings: () => ipcRenderer.send('fetch-settings'),
    saveSettings: (settings) => ipcRenderer.send('settings-value', settings),
    patchSettings: (patch) => ipcRenderer.send('settings-patch', patch),
    openDir: (dir) => ipcRenderer.send('open-dir', dir),
    command: (id, args) => ipcRenderer.send('command', id, args),
    updateVersion: (name, value) => ipcRenderer.send('update-version', name, value),
  });
} else if (process.isMainFrame &&
  (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
  // The Jasper UI only gets file saving; main checks it comes from the Jasper window and origin
  contextBridge.exposeInMainWorld('electronAPI', {
    saveAs: (buffer, defaultFilename) => ipcRenderer.invoke('save-as', buffer, defaultFilename),
  });
}
