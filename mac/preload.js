/* The page talks to the Mac app through the same bridge, with the same names, as the Android app
   (window.MyNoteAndroid, see android/.../MainActivity.java), so every feature made for Android works here too.
   main.js refuses every call that does not come from MyNote's own page. */
const { contextBridge, ipcRenderer } = require('electron');

const ask = (name, ...args) => ipcRenderer.sendSync('mynote', name, ...args);

contextBridge.exposeInMainWorld('MyNoteAndroid', {
  platform: 'mac',
  deviceName: () => ask('deviceName'),
  appVersion: () => ask('appVersion'),
  checkUpdate: () => ask('checkUpdate'),
  setBars: dark => ask('setBars', !!dark),
  openWindow: payload => ask('openWindow', String(payload)),
  addAccount: id => ask('addAccount', String(id)),
  getToken: (id, email, interactive) => ask('getToken', String(id), String(email), !!interactive),
  forgetAccount: email => ask('forgetAccount', String(email)),
  saveBegin: name => ask('saveBegin', String(name)),
  saveChunk: b64 => ask('saveChunk', String(b64)),
  saveEnd: (id, mime) => ask('saveEnd', String(id), String(mime)),
  shareEnd: (mime, text) => ask('shareEnd', String(mime), String(text)),
});

// the name of this Mac, for the page's device-to-device sync
contextBridge.exposeInMainWorld('MyNoteDeviceName', ask('deviceName') || 'Mac');
