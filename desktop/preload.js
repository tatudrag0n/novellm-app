// Android版と同じ NovellmNative ブリッジをElectronで提供する
const { ipcRenderer } = require("electron");

window.NovellmNative = {
  http(id, method, url, headersJson, body) {
    ipcRenderer.send("native-http", id, method, url, headersJson, body);
  },
  ocStatus(id) { ipcRenderer.send("oc-status", id); },
  ocSetup(id) { ipcRenderer.send("oc-setup", id); },
  ocStart(id) { ipcRenderer.send("oc-start", id); },
  ocStop() { ipcRenderer.send("oc-stop"); },
  shareText(title, text) { ipcRenderer.send("share-text", title, text); },
  saveFile(fileName, text) { ipcRenderer.send("save-file", fileName, text); },
};

ipcRenderer.on("http-cb", (_e, id, status, body) => {
  if (window.__httpCb) window.__httpCb(id, status, body);
});
ipcRenderer.on("oc-cb", (_e, id, ok, message) => {
  if (window.__ocCb) window.__ocCb(id, ok, message);
});
ipcRenderer.on("oc-progress", (_e, percent, message) => {
  if (window.__ocProgress) window.__ocProgress(percent, message);
});
ipcRenderer.on("saved-cb", (_e, ok) => {
  if (window.__novellmSaved) window.__novellmSaved(ok);
});
