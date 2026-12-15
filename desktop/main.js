const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, nativeImage, screen, session, shell, Tray } = require('electron');
const { autoUpdater } = require('electron-updater');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');

const SITE_URL = 'https://pc-speaker.vercel.app/send';
const SITE_ORIGIN = new URL(SITE_URL).origin;
const RELEASES_URL = 'https://github.com/vhennpabualan/pc-speaker/releases';
const EXTERNAL_URL_HOSTS = new Set(['github.com', 'pc-speaker.vercel.app']);
const PAGE_LOAD_TIMEOUT_MS = 15000;
const MEDIA_SESSION_RESTART_MS = 3000;

function isTrustedOrigin(origin) {
  try {
    return new URL(origin).origin === SITE_ORIGIN;
  } catch {
    return false;
  }
}

function openExternalUrl(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch (error) {
    console.error('Could not open an invalid external URL:', error);
    return;
  }
  if (parsedUrl.protocol !== 'https:' || !EXTERNAL_URL_HOSTS.has(parsedUrl.hostname)) {
    console.warn('Blocked an external URL with an unapproved destination:', parsedUrl.origin);
    return;
  }
  shell.openExternal(parsedUrl.href).catch(error => {
    console.error('Could not open external URL:', parsedUrl.origin, error);
  });
}

const DESKTOP_UI_CSS = `
  body {
    min-height: 100dvh !important;
    overflow: auto !important;
  }
  @media (max-width: 600px) {
    body { padding: 10px !important; }
    main { padding: 18px !important; }
    .connection-details dl {
      grid-template-columns: minmax(64px, 88px) minmax(0, 1fr) !important;
    }
  }
  @media (max-width: 380px) {
    main { padding: 14px !important; }
  }
  #approval:not([hidden]) {
    position: fixed !important;
    inset: 0 !important;
    z-index: 9999 !important;
    display: flex !important;
    flex-direction: column !important;
    align-items: center !important;
    justify-content: center !important;
    gap: 0 !important;
    margin: 0 !important;
    padding: 24px !important;
    max-width: none !important;
    border: 0 !important;
    border-radius: 0 !important;
    background: rgba(5, 10, 20, .76) !important;
    backdrop-filter: blur(7px);
    text-align: center !important;
  }
  #approval:not([hidden])::before {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: min(380px, calc(100vw - 32px));
    height: min(300px, calc(100vh - 32px));
    transform: translate(-50%, -50%);
    border: 1px solid #52617b;
    border-radius: 18px;
    background: #202d42;
    box-shadow: 0 24px 80px rgba(0, 0, 0, .48);
  }
  #approval:not([hidden]) > * {
    position: relative;
    z-index: 1;
    width: min(320px, 100%);
  }
  #approval:not([hidden]) h2 { margin: 0 0 8px; }
  #approval:not([hidden]) p { margin: 0 0 10px; }
  #approval:not([hidden]) button { margin-top: 8px; }
`;

let mainWindow;
let tray;
let isQuitting = false;
let pageLoadTimeout;
let showingOffline = false;
let updateStatus = 'idle';
let updateProgress = 0;
let manualUpdateCheck = false;
let mediaSessionProcess;
let mediaSessionRestartTimer;
const mediaActionProcesses = new Set();
let mediaSessionSnapshot = {
  available: false,
  title: '',
  artist: '',
  artwork: '',
  playback: 'none',
  canPlay: false,
  canPause: false
};
let mediaSessionSnapshotJson = JSON.stringify(mediaSessionSnapshot);

function mediaSessionScriptPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'media-session.ps1')
    : path.join(__dirname, 'media-session.ps1');
}

function runMediaSessionAction(action) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      mediaSessionScriptPath(),
      '-Action',
      action
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    mediaActionProcesses.add(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error('The Windows media control command timed out.'));
    }, 10000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      mediaActionProcesses.delete(child);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      mediaActionProcesses.delete(child);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || 'The Windows media-session helper exited with code ' + code + '.'));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (error) {
        reject(new Error('The Windows media-session helper returned invalid JSON: ' + error.message));
      }
    });
  });
}

function normalizeMediaSessionSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('The Windows media-session snapshot was invalid.');
  const artwork = typeof snapshot.artwork === 'string'
    && snapshot.artwork.length <= 45000
    && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(snapshot.artwork)
    ? snapshot.artwork : '';
  return {
    available: snapshot.available === true,
    title: typeof snapshot.title === 'string' ? snapshot.title.trim().slice(0, 200) : '',
    artist: typeof snapshot.artist === 'string' ? snapshot.artist.trim().slice(0, 200) : '',
    artwork,
    playback: ['playing', 'paused', 'stopped', 'changing', 'closed'].includes(snapshot.playback)
      ? snapshot.playback : 'none',
    canPlay: snapshot.canPlay === true,
    canPause: snapshot.canPause === true
  };
}

function publishMediaSessionSnapshot() {
  if (!mainWindow || mainWindow.isDestroyed()
    || !isTrustedOrigin(mainWindow.webContents.getURL())) return;
  mainWindow.webContents.send('pc-speaker:media-session-update', mediaSessionSnapshot);
}

function handleMediaSessionMessage(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    console.error('The Windows media-session helper returned invalid JSON:', error);
    return;
  }

  if (!message || typeof message !== 'object' || message.type !== 'state') return;
  const snapshot = normalizeMediaSessionSnapshot(message);
  const snapshotJson = JSON.stringify(snapshot);
  if (snapshotJson !== mediaSessionSnapshotJson) {
    mediaSessionSnapshot = snapshot;
    mediaSessionSnapshotJson = snapshotJson;
    publishMediaSessionSnapshot();
  }
}

function scheduleMediaSessionRestart() {
  if (isQuitting || mediaSessionRestartTimer) return;
  mediaSessionRestartTimer = setTimeout(() => {
    mediaSessionRestartTimer = null;
    startMediaSessionPolling();
  }, MEDIA_SESSION_RESTART_MS);
}

function startMediaSessionPolling() {
  if (process.platform !== 'win32' || mediaSessionProcess || isQuitting) return;
  const child = spawn('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    mediaSessionScriptPath(),
    '-Action',
    'watch'
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  mediaSessionProcess = child;

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  const output = createInterface({ input: child.stdout });
  output.on('line', handleMediaSessionMessage);
  const errors = createInterface({ input: child.stderr });
  errors.on('line', line => console.error('Windows media-session helper:', line));

  child.on('error', error => {
    if (mediaSessionProcess !== child) return;
    console.error('Could not start the Windows media-session helper:', error);
    mediaSessionProcess = null;
    scheduleMediaSessionRestart();
  });
  child.on('close', (code, signal) => {
    if (mediaSessionProcess !== child) return;
    mediaSessionProcess = null;
    if (!isQuitting)
      console.error('The Windows media-session helper stopped unexpectedly:', { code, signal });
    scheduleMediaSessionRestart();
  });
}

function sendMediaSessionCommand(action) {
  return runMediaSessionAction(action).then(result => ({ success: result.success === true }));
}

ipcMain.handle('pc-speaker:media-session-control', async (event, action) => {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !isTrustedOrigin(frame.url))
    throw new Error('Blocked a media control request from an untrusted frame.');
  if (!['play', 'pause'].includes(action))
    throw new Error('The requested media control action is not supported.');

  return sendMediaSessionCommand(action);
});

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function reloadPage() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  showingOffline = false;
  startPageLoadTimeout();
  mainWindow.loadURL(SITE_URL).catch(error => {
    console.error('Could not reload the PC Speaker page:', error);
    showOffline();
  });
  showWindow();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function refreshTrayMenu() {
  if (!tray) return;
  const updateLabel = updateStatus === 'checking' ? 'Checking for updates...'
    : updateStatus === 'downloading' ? 'Downloading update (' + updateProgress + '%)'
    : updateStatus === 'downloaded' ? 'Install update and restart'
    : 'Check for updates';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show PC Speaker', click: showWindow },
    { label: 'Reload PC Speaker page', click: reloadPage },
    { type: 'separator' },
    {
      label: updateLabel,
      enabled: !['checking', 'downloading'].includes(updateStatus),
      click: () => {
        if (updateStatus === 'downloaded') autoUpdater.quitAndInstall();
        else checkForUpdates();
      }
    },
    { type: 'separator' },
    { label: 'Exit PC Speaker', click: quitApp }
  ]));
  tray.setToolTip(updateStatus === 'downloaded'
    ? 'PC Speaker update ready to install' : 'PC Speaker');
}

function reportUpdateError(error) {
  const notifyUser = manualUpdateCheck;
  manualUpdateCheck = false;
  updateStatus = 'idle';
  updateProgress = 0;
  refreshTrayMenu();
  console.error('PC Speaker update check failed:', error);
  if (notifyUser) {
    const noPublishedRelease = error.statusCode === 404
      || error.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND';
    dialog.showMessageBox({
      type: 'error',
      title: 'Update check failed',
      message: noPublishedRelease
        ? 'No desktop update has been published yet.'
        : 'PC Speaker could not check for or download an update.',
      detail: noPublishedRelease
        ? 'A GitHub Release with the Windows installer and update metadata must be published before updates can be checked. You can check the release page for availability.'
        : error.message,
      buttons: ['Open GitHub Releases', 'Close'],
      defaultId: 0,
      cancelId: 1
    }).then(({ response }) => {
      if (response === 0) {
        openExternalUrl(RELEASES_URL);
      }
    }).catch(dialogError => {
      console.error('Could not show the update error:', dialogError);
    });
  }
}

function checkForUpdates() {
  if (!app.isPackaged) {
    dialog.showMessageBox({
      type: 'info',
      title: 'Updates unavailable',
      message: 'Update checks are available in the installed app.'
    }).catch(error => {
      console.error('Could not show the update message:', error);
    });
    return;
  }
  if (['checking', 'downloading', 'downloaded'].includes(updateStatus)) return;

  manualUpdateCheck = true;
  updateStatus = 'checking';
  updateProgress = 0;
  refreshTrayMenu();
  autoUpdater.checkForUpdates().catch(error => {
    if (updateStatus !== 'idle') reportUpdateError(error);
  });
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', info => {
    console.log('PC Speaker update available:', info.version);
    updateStatus = 'downloading';
    updateProgress = 0;
    refreshTrayMenu();
  });
  autoUpdater.on('update-not-available', info => {
    const notifyUser = manualUpdateCheck;
    manualUpdateCheck = false;
    updateStatus = 'idle';
    updateProgress = 0;
    refreshTrayMenu();
    console.log('PC Speaker is up to date:', info.version);
    if (notifyUser) {
      dialog.showMessageBox({
        type: 'info',
        title: 'No updates available',
        message: 'PC Speaker is up to date.',
        detail: 'Installed version: ' + app.getVersion()
      }).catch(error => {
        console.error('Could not show the update status:', error);
      });
    }
  });
  autoUpdater.on('download-progress', progress => {
    const percent = Math.floor(progress.percent);
    if (percent === updateProgress) return;
    updateProgress = percent;
    refreshTrayMenu();
  });
  autoUpdater.on('update-downloaded', info => {
    manualUpdateCheck = false;
    updateStatus = 'downloaded';
    updateProgress = 100;
    refreshTrayMenu();
    console.log('PC Speaker update downloaded:', info.version);
    if (tray && process.platform === 'win32') {
      tray.displayBalloon({
        title: 'PC Speaker update ready',
        content: 'Right-click the tray icon and choose Install update and restart.'
      });
    }
  });
  autoUpdater.on('error', error => {
    if (updateStatus !== 'idle') reportUpdateError(error);
    else console.error('PC Speaker updater error:', error);
  });
}

function createTray() {
  if (tray) return;

  try {
    const iconPath = app.isPackaged
      ? path.join(process.resourcesPath, 'tray-icon.png')
      : path.join(__dirname, 'build', 'icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      console.error('Could not create the PC Speaker tray icon:', iconPath);
      return;
    }

    tray = new Tray(icon);
    tray.setToolTip('PC Speaker');
    refreshTrayMenu();
    tray.on('click', showWindow);
  } catch (error) {
    tray = null;
    console.error('Could not create the PC Speaker tray icon:', error);
  }
}

function clearPageLoadTimeout() {
  clearTimeout(pageLoadTimeout);
  pageLoadTimeout = null;
}

function startPageLoadTimeout() {
  clearPageLoadTimeout();
  const loadingWindow = mainWindow;
  pageLoadTimeout = setTimeout(() => {
    if (!loadingWindow || loadingWindow.isDestroyed() || mainWindow !== loadingWindow) return;
    console.error('PC Speaker page load timed out.');
    showOffline();
  }, PAGE_LOAD_TIMEOUT_MS);
}

function showOffline() {
  if (!mainWindow || mainWindow.isDestroyed() || showingOffline) return;
  clearPageLoadTimeout();
  showingOffline = true;
  mainWindow.loadFile(path.join(__dirname, 'offline.html'), {
    query: { target: SITE_URL }
  }).catch(error => {
    showingOffline = false;
    console.error('Could not show the offline page:', error);
  });
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    width: Math.min(1000, Math.max(320, screenWidth - 80)),
    height: Math.min(900, Math.max(400, screenHeight - 80)),
    backgroundColor: '#0b1220',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  mainWindow.webContents.on('unresponsive', () => {
    console.error('PC Speaker renderer stopped responding.');
    if (tray && process.platform === 'win32') {
      tray.displayBalloon({
        title: 'PC Speaker is not responding',
        content: 'Right-click the tray icon and choose Reload PC Speaker page to restore it.'
      });
    }
  });
  mainWindow.webContents.on('responsive', () => {
    console.log('PC Speaker renderer is responsive again.');
  });

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      if (new URL(navigationUrl).origin !== SITE_ORIGIN) {
        event.preventDefault();
        return;
      }
      showingOffline = false;
      startPageLoadTimeout();
    } catch (error) {
      event.preventDefault();
      console.error('Blocked an invalid navigation URL:', error);
    }
  });

  mainWindow.webContents.on('will-redirect', (event, navigationUrl, isInPlace, isMainFrame) => {
    if (!isMainFrame) return;
    try {
      const redirectOrigin = new URL(navigationUrl).origin;
      if (redirectOrigin !== SITE_ORIGIN) {
        event.preventDefault();
        console.warn('Blocked a redirect to an untrusted origin:', redirectOrigin);
      }
    } catch (error) {
      event.preventDefault();
      console.error('Blocked an invalid redirect URL:', error);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-finish-load', () => {
    clearPageLoadTimeout();
    if (mainWindow.webContents.getURL() === SITE_URL) showingOffline = false;
    publishMediaSessionSnapshot();
    mainWindow.webContents.insertCSS(DESKTOP_UI_CSS).catch(error => {
      console.error('Could not apply desktop layout styles:', error);
    });
    mainWindow.webContents.executeJavaScript(`(() => {
      const dialog = document.getElementById('approval');
      if (!dialog) return;
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('tabindex', '-1');

      let wasOpen = false;
      let previousFocus = null;
      const syncDialog = () => {
        const isOpen = !dialog.hidden;
        if (isOpen && !wasOpen) {
          previousFocus = document.activeElement;
          const firstButton = dialog.querySelector('button:not([disabled])');
          (firstButton || dialog).focus();
        } else if (!isOpen && wasOpen && previousFocus && previousFocus.isConnected) {
          previousFocus.focus();
        } else if (isOpen && (document.activeElement === dialog ||
                              document.activeElement.matches('button[disabled]'))) {
          const availableButton = dialog.querySelector('button:not([disabled])');
          if (availableButton) availableButton.focus();
        }
        wasOpen = isOpen;
      };

      dialog.addEventListener('keydown', event => {
        if (dialog.hidden || event.key !== 'Tab') return;
        const buttons = Array.from(dialog.querySelectorAll('button:not([disabled])'));
        if (!buttons.length) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });

      new MutationObserver(syncDialog).observe(dialog, {
        attributes: true,
        attributeFilter: ['hidden', 'disabled'],
        subtree: true
      });
      syncDialog();
    })();`).catch(error => {
      console.error('Could not enable the device approval dialog:', error);
    });
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (errorCode === -3 || !isMainFrame) return;
    console.error('PC Speaker page failed to load:', errorCode, errorDescription, validatedURL);
    showOffline();
  });

  mainWindow.on('closed', () => {
    clearPageLoadTimeout();
    mainWindow = null;
  });

  mainWindow.on('minimize', () => {
    if (tray && !mainWindow.isDestroyed()) mainWindow.hide();
  });

  mainWindow.on('close', event => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  startPageLoadTimeout();
  mainWindow.loadURL(SITE_URL).catch(error => {
    console.error('Could not load the PC Speaker page:', error);
    showOffline();
  });
  return mainWindow;
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    app.whenReady().then(showWindow).catch(error => {
      console.error('Could not reopen the PC Speaker window:', error);
    });
  });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      callback(permission === 'display-capture'
        && details.isMainFrame
        && isTrustedOrigin(details.requestingUrl));
    });
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      return permission === 'display-capture'
        && details.isMainFrame
        && isTrustedOrigin(requestingOrigin);
    });

    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      if (!mainWindow
        || mainWindow.isDestroyed()
        || !request.videoRequested
        || !request.frame
        || request.frame !== request.frame.top
        || request.frame !== mainWindow.webContents.mainFrame
        || !isTrustedOrigin(request.securityOrigin)) {
        callback(null);
        return;
      }
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 0, height: 0 }
        });
        if (sources.length === 0) {
          callback(null);
          return;
        }
        const selection = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          title: 'Choose a screen',
          message: 'Choose the screen to use for system-audio sharing.',
          detail: 'Only audio is sent to connected devices; screen video is not forwarded.',
          buttons: [
            ...sources.map((source, index) => source.name || 'Screen ' + (index + 1)),
            'Cancel'
          ],
          defaultId: 0,
          cancelId: sources.length
        });
        if (selection.response < 0 || selection.response >= sources.length
          || !mainWindow
          || mainWindow.isDestroyed()
          || request.frame !== mainWindow.webContents.mainFrame) {
          callback(null);
          return;
        }
        const source = sources[selection.response];
        callback({
          video: { id: source.id, name: source.name },
          audio: 'loopback'
        });
      } catch (error) {
        console.error('Could not enumerate screens for audio capture:', error);
        callback(null);
      }
    });

    createTray();
    startMediaSessionPolling();
    createWindow();
    setupAutoUpdater();
  }).catch(error => {
    console.error('Could not initialize PC Speaker:', error);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  showWindow();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (mediaSessionRestartTimer) clearTimeout(mediaSessionRestartTimer);
  if (mediaSessionProcess) mediaSessionProcess.kill();
  mediaActionProcesses.forEach(child => child.kill());
});
