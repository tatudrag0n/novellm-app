//! ポータブル版向け: WebView2 ランタイムが無い場合は、黙って終了せず案内を出す。

use std::{ffi::c_void, ptr::null_mut};

const DOWNLOAD_PAGE: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";
const MB_OKCANCEL: u32 = 0x1;
const MB_ICONWARNING: u32 = 0x30;
const IDOK: i32 = 1;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(window: *mut c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
}

/// ランタイムがあれば true。無ければ案内を表示して false。
pub fn ensure() -> bool {
    if tauri::webview_version().is_ok_and(|v| !v.is_empty()) {
        return true;
    }
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let text = wide(
        "Novellm の実行には Microsoft Edge WebView2 ランタイムが必要です。\n\n\
         「OK」を押すとダウンロードページを開きます。インストール後にもう一度起動してください。",
    );
    let caption = wide("Novellm");
    // SAFETY: どちらも NUL 終端の UTF-16 で、呼び出しの間は生きている
    let answer = unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            caption.as_ptr(),
            MB_OKCANCEL | MB_ICONWARNING,
        )
    };
    if answer == IDOK {
        let _ = tauri_plugin_opener::open_url(DOWNLOAD_PAGE, None::<&str>);
    }
    false
}
