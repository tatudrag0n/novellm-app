// Novellm デスクトップ版（Windows / Linux）最小シェル
// UI本体はAndroid版と共通の単一HTML/JS（www/index.html、ビルド時に同期）。
// preload.js が Android版と同じ NovellmNative ブリッジを提供する。
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");

const OPENCODE_VERSION = "1.19.6";
const OC_PORT = 4097;
let win = null;
let ocProcess = null;

function ocDir() { return path.join(app.getPath("userData"), "opencode"); }
function ocBin() {
  return path.join(ocDir(), "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
}
function ocAsset() {
  if (process.platform === "win32") return "opencode-windows-x64.zip";
  if (process.arch === "arm64") return "opencode-linux-arm64.tar.gz";
  return "opencode-linux-x64.tar.gz";
}

async function ocHealth() {
  try {
    const r = await fetch(`http://127.0.0.1:${OC_PORT}/global/health`);
    return r.ok;
  } catch { return false; }
}

function sendProgress(percent, message) {
  if (win) win.webContents.send("oc-progress", percent, message);
}

async function ocSetup() {
  const asset = ocAsset();
  const url = `https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/${asset}`;
  fs.mkdirSync(path.join(ocDir(), "bin"), { recursive: true });
  const archive = path.join(ocDir(), asset);
  sendProgress(5, "OpenCodeをダウンロードしています");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ダウンロード失敗: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") || 0);
  const chunks = [];
  let done = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    done += chunk.length;
    if (total) sendProgress(5 + Math.floor(done / total * 80), "OpenCodeをダウンロードしています");
  }
  fs.writeFileSync(archive, Buffer.concat(chunks));
  sendProgress(88, "展開しています");
  // Windows 10以降とLinuxにはtarが標準搭載（zipも展開できる）
  await new Promise((resolve, reject) => {
    execFile("tar", ["-xf", archive, "-C", path.join(ocDir(), "bin")],
      (e) => e ? reject(e) : resolve());
  });
  fs.rmSync(archive, { force: true });
  if (!fs.existsSync(ocBin())) throw new Error("展開後にopencodeバイナリが見つかりません");
  if (process.platform !== "win32") fs.chmodSync(ocBin(), 0o755);
  // 認証情報は置かない。無料モデルだけが一覧に出る状態を維持する
  const cfgDir = path.join(ocDir(), "config", "opencode");
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, "opencode.json"),
    '{\n  "$schema": "https://opencode.ai/config.json",\n' +
    '  "autoupdate": false,\n  "share": "disabled"\n}\n');
  sendProgress(100, "セットアップ完了");
}

async function ocStart() {
  if (await ocHealth()) return;
  if (!fs.existsSync(ocBin())) throw new Error("OpenCodeが未セットアップです");
  const work = path.join(ocDir(), "work");
  fs.mkdirSync(work, { recursive: true });
  const env = { ...process.env };
  // 認証系の環境変数は渡さない（無料モデルのみ・課金経路なし）
  delete env.OPENCODE_API_KEY;
  env.XDG_CONFIG_HOME = path.join(ocDir(), "config");
  env.XDG_DATA_HOME = path.join(ocDir(), "data");
  const log = fs.openSync(path.join(ocDir(), "serve.log"), "a");
  ocProcess = spawn(ocBin(),
    ["serve", "--port", String(OC_PORT), "--hostname", "127.0.0.1"],
    { cwd: work, env, stdio: ["ignore", log, log] });
  ocProcess.on("exit", () => { ocProcess = null; });
  for (let i = 0; i < 60; i++) {
    if (await ocHealth()) return;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error("OpenCodeサーバーが起動しませんでした");
}

function registerBridge() {
  ipcMain.on("native-http", async (event, id, method, url, headersJson, body) => {
    try {
      const headers = JSON.parse(headersJson || "{}");
      const res = await fetch(url, {
        method, headers,
        body: body ? body : undefined,
      });
      event.sender.send("http-cb", id, res.status, await res.text());
    } catch (e) {
      event.sender.send("http-cb", id, 0, String(e));
    }
  });
  ipcMain.on("oc-status", async (event, id) => {
    const st = { installed: fs.existsSync(ocBin()), running: await ocHealth() };
    event.sender.send("oc-cb", id, true, JSON.stringify(st));
  });
  ipcMain.on("oc-setup", async (event, id) => {
    try { await ocSetup(); event.sender.send("oc-cb", id, true, "ok"); }
    catch (e) { event.sender.send("oc-cb", id, false, String(e.message || e)); }
  });
  ipcMain.on("oc-start", async (event, id) => {
    try { await ocStart(); event.sender.send("oc-cb", id, true, "ok"); }
    catch (e) { event.sender.send("oc-cb", id, false, String(e.message || e)); }
  });
  ipcMain.on("oc-stop", () => { if (ocProcess) ocProcess.kill(); });
  ipcMain.on("share-text", (_event, _title, text) => { clipboard.writeText(text); });
  ipcMain.on("save-file", async (event, fileName, text) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: fileName });
    if (r.canceled || !r.filePath) { event.sender.send("saved-cb", false); return; }
    try {
      fs.writeFileSync(r.filePath, text, "utf8");
      event.sender.send("saved-cb", true);
    } catch { event.sender.send("saved-cb", false); }
  });
}

app.whenReady().then(() => {
  registerBridge();
  win = new BrowserWindow({
    width: 1100, height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false, // NovellmNativeをwindowに直接生やすため
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.loadFile(path.join(__dirname, "www", "editor", "index.html"));
});

app.on("window-all-closed", () => {
  if (ocProcess) ocProcess.kill();
  app.quit();
});
