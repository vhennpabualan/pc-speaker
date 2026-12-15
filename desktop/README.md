# PC Speaker desktop app

## Run during development

From this folder:

```powershell
npm start
```

The app opens the hosted PC Speaker `/send` page in its own window. Click **Share system audio** to start capture, then choose which screen to use. Only audio is sent to connected devices; screen video is not forwarded. Screen capture is permitted only for the app's trusted site in its main frame.

Minimizing or closing the window keeps PC Speaker in the Windows system tray. Use **Show PC Speaker** or double-click the tray icon to reopen it. If the page stops responding, choose **Reload PC Speaker page** from the tray menu to restore it without exiting the app. Choose **Exit PC Speaker** to quit completely.

The app sizes its initial window to the available display area, adapts the page layout to narrow and short windows, and avoids throttling the hidden page while it is in the tray. New device approval requests appear as a focused modal dialog.

For each connected device, the sender provides independent volume and mute controls, a custom name, channel routing, and delay trim. Preferences are stored in the PC browser's local storage. Custom names and volume levels are not sent over the network; mute state and channel mode are signaled to the paired receiver, and audio remains peer-to-peer. Connection diagnostics show reported latency, WebRTC RTT, packet loss, and the adaptive bitrate cap when those stats are available.

The Windows desktop sender also reads the current Windows media session's title, artist, and available cover artwork, with play/pause controls on the PC and connected receivers. The receiver shows the artwork in its player card and offers it to iOS Media Session metadata for Lock Screen/Control Center display where supported. Media details and playback commands are shared only with approved connected devices. This works with media apps that publish a Windows media session; other audio sources may not expose artwork, track details, or playback commands. The browser-only sender does not have this Windows integration.

The desktop app loads the hosted website, so deploy the updated sender and receiver pages for these controls to appear in the installed app. The Windows desktop integration itself is included in the desktop installer build.

Launching PC Speaker again while it is already running brings the existing window to the front. The app shows an offline retry page if the hosted `/send` page cannot load within 15 seconds.

## Build the Windows installer

From this folder:

```powershell
npm run dist
```

The NSIS x64 installer is written to `dist/`. Run the `.exe` installer, then launch **PC Speaker** from the Start menu or desktop shortcut.

To uninstall, use Windows **Settings > Apps > Installed apps**, find **PC Speaker**, and select **Uninstall**. You can also run `dist/`'s installer and choose uninstall if Windows provides that option.

## Manual updates

The installed app checks GitHub Releases only when you right-click the tray icon and choose **Check for updates**; it does not check at startup or on a schedule. If an update is available, it downloads automatically after that manual check. Choose **Install update and restart** when the download is ready, or choose **Exit PC Speaker** to install it on exit.

The first updater-enabled release must be installed manually because earlier versions do not contain the updater. Future releases are built by pushing a version tag that matches `desktop/package.json`, for example `v1.0.3`; the GitHub Actions workflow publishes the Windows installer and update metadata. Update checks need a published GitHub Release containing `latest.yml` and the installer. If the release workflow is blocked by GitHub Actions billing, no update is available until billing is restored and the workflow completes (or the release assets are published manually). A manual check opens the Releases page when no release metadata is found.

The current Windows installers are unsigned, so update signature verification is disabled. Downloads rely on GitHub Releases over HTTPS and the updater's SHA-512 artifact verification. Code signing is recommended to strengthen update authenticity.

## Troubleshooting

- If `/send` does not load, check your internet connection and confirm `https://pc-speaker.vercel.app/send` is reachable.
- If the window is hidden, reopen it from the PC Speaker tray icon or launch the app again. Windows may place the tray icon under **Show hidden icons**.
- If no sharing starts, confirm Windows has allowed screen capture and audio loopback for Electron.
- If the page is replaced by the offline screen, click **Retry** after internet is restored.
- For a clean rebuild, delete `dist/` and run `npm run dist` again.
