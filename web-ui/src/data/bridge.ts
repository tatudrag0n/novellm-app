// アプリ版シェル（Tauri / Electron / Android / iOS）の NovellmNative ブリッジ。
// 旧UI（www/index.html）と同じ契約: http は __httpCb、OpenCode は __ocCb / __ocProgress、
// saveFile は __novellmSaved で結果を受ける。ブリッジが無い通常ブラウザでは
// fetch / ダウンロードへフォールバックする。

export interface NovellmNativeBridge {
  http(id: string, method: string, url: string, headersJson: string, body: string): void;
  ocStatus(id: string): void;
  ocSetup(id: string): void;
  ocStart(id: string): void;
  ocStop(): void;
  shareText(title: string, text: string): void;
  saveFile(fileName: string, text: string): void;
}

declare global {
  interface Window {
    NovellmNative?: NovellmNativeBridge;
    __httpCb?: (id: string, status: number, body: string) => void;
    __ocCb?: (id: string, ok: boolean, message: string) => void;
    __ocProgress?: (percent: number, message: string) => void;
    __novellmSaved?: (ok: boolean) => void;
  }
}

export const hasBridge = (): boolean =>
  typeof window !== "undefined" && Boolean(window.NovellmNative);

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const httpWaiters = new Map<string, (r: { status: number; body: string }) => void>();
let httpCbInstalled = false;
function installHttpCb(): void {
  if (httpCbInstalled) return;
  httpCbInstalled = true;
  const prev = window.__httpCb;
  window.__httpCb = (id, status, body) => {
    const w = httpWaiters.get(id);
    if (w) {
      httpWaiters.delete(id);
      w({ status, body });
      return;
    }
    prev?.(id, status, body);
  };
}

/** CORS回避のためブリッジ経由でHTTPを送る。ブリッジが無ければ直接fetch。 */
export function nativeHttp(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  if (hasBridge()) {
    installHttpCb();
    return new Promise((resolve) => {
      const id = uid();
      httpWaiters.set(id, resolve);
      window.NovellmNative!.http(id, method, url, JSON.stringify(headers ?? {}), body ?? "");
    });
  }
  return fetch(url, { method, headers, body: body || undefined })
    .then(async (r) => ({ status: r.status, body: await r.text() }))
    .catch((e) => ({ status: 0, body: String(e) }));
}

const ocWaiters = new Map<
  string,
  { resolve: (m: string) => void; reject: (e: Error) => void }
>();
let ocCbInstalled = false;
function installOcCb(): void {
  if (ocCbInstalled) return;
  ocCbInstalled = true;
  const prev = window.__ocCb;
  window.__ocCb = (id, ok, message) => {
    const w = ocWaiters.get(id);
    if (w) {
      ocWaiters.delete(id);
      if (ok) w.resolve(message);
      else w.reject(new Error(message));
      return;
    }
    prev?.(id, ok, message);
  };
}

export type OcMethod = "ocStatus" | "ocSetup" | "ocStart";

export function ocCall(method: OcMethod): Promise<string> {
  if (!hasBridge() || !window.NovellmNative![method]) {
    return Promise.reject(new Error("OpenCode搭載はアプリ版でのみ使えます。"));
  }
  installOcCb();
  return new Promise((resolve, reject) => {
    const id = uid();
    ocWaiters.set(id, { resolve, reject });
    window.NovellmNative![method](id);
  });
}

export async function ocStatus(): Promise<{ installed: boolean; running: boolean }> {
  return JSON.parse(await ocCall("ocStatus")) as { installed: boolean; running: boolean };
}

/** 進捗コールバックを購読する。戻り値は解除関数。 */
export function onOcProgress(cb: (percent: number, message: string) => void): () => void {
  const prev = window.__ocProgress;
  window.__ocProgress = (percent, message) => {
    cb(percent, message);
    prev?.(percent, message);
  };
  return () => {
    window.__ocProgress = prev;
  };
}

/** テキストをファイル保存する。ブリッジがあれば保存ダイアログ、無ければダウンロード。 */
export function saveTextFile(fileName: string, text: string): Promise<boolean> {
  if (hasBridge()) {
    return new Promise((resolve) => {
      const prev = window.__novellmSaved;
      window.__novellmSaved = (ok) => {
        window.__novellmSaved = prev;
        resolve(ok);
      };
      window.NovellmNative!.saveFile(fileName, text);
    });
  }
  try {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}
