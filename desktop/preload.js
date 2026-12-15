const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pcSpeakerMedia', {
  subscribe(callback) {
    if (typeof callback !== 'function')
      throw new TypeError('A media-session update callback is required.');
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('pc-speaker:media-session-update', listener);
    return () => ipcRenderer.removeListener('pc-speaker:media-session-update', listener);
  },
  control(action) {
    if (!['play', 'pause'].includes(action))
      return Promise.reject(new TypeError('The requested media control action is not supported.'));
    return ipcRenderer.invoke('pc-speaker:media-session-control', action);
  }
});
