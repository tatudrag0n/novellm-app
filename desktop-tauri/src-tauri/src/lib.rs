mod http_proxy;
mod opencode;
#[cfg(windows)]
mod webview2;

use http_proxy::HttpState;
use opencode::OpencodeState;
use tauri::{
    webview::NewWindowResponse, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

fn is_internal_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "about" | "data" | "blob" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some("tauri.localhost") | Some("asset.localhost")
        ),
        _ => false,
    }
}

fn sanitize_file_name(raw: &str) -> String {
    let name = raw
        .replace('\0', "")
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() || name == "." || name == ".." {
        "untitled.txt".to_string()
    } else {
        name
    }
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "Invalid URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http and https URLs are allowed".to_string());
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn share_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_file(app: tauri::AppHandle, file_name: String, text: String) -> bool {
    let safe_name = sanitize_file_name(&file_name);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_dialog = app.clone();

    let dispatch = app.run_on_main_thread(move || {
        #[cfg(target_os = "windows")]
        let dialog = {
            let d = rfd::FileDialog::new().set_file_name(&safe_name);
            if let Some(win) = app_for_dialog.get_webview_window("main") {
                d.set_parent(&win)
            } else {
                d
            }
        };
        #[cfg(not(target_os = "windows"))]
        let dialog = {
            let _ = &app_for_dialog;
            rfd::FileDialog::new().set_file_name(&safe_name)
        };
        let _ = tx.send(dialog.save_file());
    });

    if dispatch.is_err() {
        return false;
    }

    match rx.await {
        Ok(Some(path)) => tokio::fs::write(&path, text.as_bytes()).await.is_ok(),
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if !webview2::ensure() {
        return;
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            http_proxy::http_request,
            opencode::oc_status,
            opencode::oc_setup,
            opencode::oc_start,
            opencode::oc_stop,
            share_text,
            save_file,
            open_external
        ])
        .setup(|app| {
            let http_state = HttpState::new()
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            let opencode_state = OpencodeState::new()
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            app.manage(http_state);
            app.manage(opencode_state);

            let nav_handle = app.handle().clone();
            WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("editor/index.html".into()),
            )
            .title("Novellm")
            .inner_size(1100.0, 800.0)
            .initialization_script(include_str!("bridge.js"))
            .disable_drag_drop_handler()
            .on_new_window(|url, _| {
                if url.scheme() == "http" || url.scheme() == "https" {
                    let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                }
                NewWindowResponse::Deny
            })
            .on_navigation(move |url| {
                if is_internal_url(url) {
                    return true;
                }
                if url.scheme() == "http" || url.scheme() == "https" {
                    let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                }
                false
            })
            .build()?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Novellm Tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            opencode::stop_process(app_handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_urls_are_allowed() {
        assert!(is_internal_url(&Url::parse("tauri://localhost/index.html").unwrap()));
        assert!(is_internal_url(&Url::parse("http://tauri.localhost/index.html").unwrap()));
        assert!(!is_internal_url(&Url::parse("https://example.com/").unwrap()));
        assert!(!is_internal_url(&Url::parse("file:///etc/passwd").unwrap()));
    }

    #[test]
    fn file_names_are_sanitized() {
        assert_eq!(sanitize_file_name("work.txt"), "work.txt");
        assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_file_name("..\\..\\evil.txt"), "evil.txt");
        assert_eq!(sanitize_file_name(""), "untitled.txt");
        assert_eq!(sanitize_file_name(".."), "untitled.txt");
    }
}
