import { app, BrowserWindow, ipcMain } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDatabase } from "./db.mjs";
import {
  PRICE_SOURCE_DIRECTORY,
  syncPublicPriceSources,
} from "./price-monitor.mjs";
import { enqueueRecoveringOperation } from "./operation-queue.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
let store,saveQueue=Promise.resolve(),flushed=false,priceSyncPromise=null;
if(!app.requestSingleInstanceLock())app.quit();else app.on("second-instance",()=>{const w=BrowserWindow.getAllWindows()[0];if(w){if(w.isMinimized())w.restore();w.focus()}});
function window() {
  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 650,
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault();
  });
  w.once("ready-to-show", () => w.show());
  let closeAllowed=false,closeTimer;w.on('close',e=>{if(closeAllowed)return;e.preventDefault();w.webContents.send('desktop:flush-request');clearTimeout(closeTimer);closeTimer=setTimeout(()=>{closeAllowed=true;w.close()},3000)});ipcMain.once('desktop:flush-done',()=>{clearTimeout(closeTimer);closeAllowed=true;w.close()});
  w.loadFile(path.join(here, "..", "desktop-dist", "index.html"));
}
app.whenReady().then(async () => {
  store = new DesktopDatabase(app.getPath("userData"));
  await store.startupBackup();
  const enqueue=(task)=>{const queued=enqueueRecoveringOperation(saveQueue,task);saveQueue=queued.tail;return queued.operation};
  const queued=(s,r,action)=>enqueue(async()=>{const result=store.saveState(s,r,action);await store.backupNow("auto");return result});
  const queuedRestore=(p)=>enqueue(()=>store.restoreBackup(p));
  const api = {
    load: () => store.loadState(),
    save: (_, s, r) => queued(s,r,"save"),
    backup: () => store.backupNow("manual"),
    listBackups: () => store.listBackups(),
    restore: (_, p) => queuedRestore(p),
    health: () => store.health(),
    info: () => store.info(),
    import: (_, s, r) => queued(s,r,"import"),
  };
  for (const [k, v] of Object.entries(api)) ipcMain.handle(`db:${k}`, v);
  ipcMain.handle("prices:sources", () =>
    PRICE_SOURCE_DIRECTORY.map((source) => ({ ...source })),
  );
  ipcMain.handle("prices:sync", () => {
    if (!priceSyncPromise)
      priceSyncPromise = syncPublicPriceSources().finally(() => {
        priceSyncPromise = null;
      });
    return priceSyncPromise;
  });
  window();
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) window();
  });
});
app.on("before-quit",e=>{if(store&&!flushed){e.preventDefault();flushed=true;saveQueue.then(()=>store.backupNow("exit")).catch(()=>{}).finally(()=>{store.close();app.quit()})}});
app.on("window-all-closed",()=>{if(process.platform!=="darwin")app.quit()});
