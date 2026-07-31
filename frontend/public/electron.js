const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("path");
const fs = require("fs/promises");

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "RGLawz",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

function getCauseListCachePath() {
  return path.join(app.getPath("userData"), "causelist-cache.json");
}

ipcMain.handle("causelist:save-cache", async (_event, payload) => {
  try {
    const filePath = getCauseListCachePath();
    const tmpPath = `${filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(payload), "utf-8");
    await fs.rename(tmpPath, filePath);
    return { success: true };
  } catch (err) {
    console.error("Failed to save cause list cache:", err);
    return { success: false, error: err.message };
  }
});

ipcMain.handle("causelist:load-cache", async () => {
  try {
    const raw = await fs.readFile(getCauseListCachePath(), "utf-8");
    return { success: true, data: JSON.parse(raw) };
  } catch (err) {
    return { success: false, error: err.code === "ENOENT" ? "no-cache" : err.message };
  }
});

function setupAutoUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", (info) => {
    dialog
      .showMessageBox(mainWindow, {
        type: "info",
        title: "Update Available",
        message: `RGLawz v${info.version} is available. Would you like to download and install it now?`,
        buttons: ["Download Now", "Later"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.downloadUpdate();
        }
      });
  });

  autoUpdater.on("update-downloaded", () => {
    dialog
      .showMessageBox(mainWindow, {
        type: "info",
        title: "Update Ready",
        message: "The update has been downloaded. RGLawz will restart to apply the update.",
        buttons: ["Restart Now", "Later"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      });
  });

  autoUpdater.on("error", (err) => {
    console.error("Auto-updater error:", err);
    dialog.showMessageBox(mainWindow, {
      type: "error",
      title: "Update Failed",
      message: "RGLawz could not check for or install an update.",
      detail: err.message,
      buttons: ["OK"],
    });
  });

  // Check for updates 5 seconds after launch
  setTimeout(() => {
    autoUpdater.checkForUpdates();
  }, 5000);
}

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdater();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
