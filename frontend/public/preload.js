const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  saveCauseListCache: (payload) => ipcRenderer.invoke("causelist:save-cache", payload),
  loadCauseListCache: () => ipcRenderer.invoke("causelist:load-cache"),
});
