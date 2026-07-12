const { contextBridge, ipcRenderer } = require("electron");

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld("baharDesktop", {
  loadState: call("db:load"),
  saveState: call("db:save"),
  backupNow: call("db:backup"),
  listBackups: call("db:listBackups"),
  restoreBackup: call("db:restore"),
  health: call("db:health"),
  getInfo: call("db:info"),
  importState: call("db:import"),
  getPriceSources: call("prices:sources"),
  syncSupplierPrices: call("prices:sync"),
  onFlushRequest(callback) {
    const listener = () => callback();
    ipcRenderer.on("desktop:flush-request", listener);
    return () => ipcRenderer.removeListener("desktop:flush-request", listener);
  },
  flushComplete: () => ipcRenderer.send("desktop:flush-done"),
});
