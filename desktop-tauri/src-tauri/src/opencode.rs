use crate::http_proxy::safe_redirect_policy;
use reqwest::Client;
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const OPENCODE_VERSION: &str = "1.19.6";
pub const OPENCODE_PORT: u16 = 4097;
pub const OPENCODE_HOST: &str = "127.0.0.1";
const OPENCODE_CONFIG_JSON: &str =
    r#"{"$schema":"https://opencode.ai/config.json","autoupdate":false,"share":"disabled"}"#;
const PROGRESS_EVENT: &str = "oc-progress";
const HEALTH_POLL_INTERVAL_MS: u64 = 500;
const HEALTH_POLL_MAX_ATTEMPTS: usize = 60;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 認証系の環境変数か。接尾辞ベースで未知のキーも塞ぐ。
fn is_credential_env(name: &str) -> bool {
    const EXACT: &[&str] = &[
        "OPENCODE_API_KEY",
        "OPENCODE_AUTH_CONTENT",
        "AWS_ACCESS_KEY_ID",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "AWS_BEARER_TOKEN_BEDROCK",
        "AICORE_SERVICE_KEY",
    ];
    const SUFFIXES: &[&str] = &[
        "_API_KEY",
        "_APIKEY",
        "_TOKEN",
        "_SECRET",
        "_ACCESS_KEY",
        "_PASSWORD",
    ];
    let name = name.to_ascii_uppercase();
    EXACT.contains(&name.as_str()) || SUFFIXES.iter().any(|s| name.ends_with(s))
}

#[derive(Clone, Serialize)]
struct ProgressPayload {
    percent: u8,
    message: String,
}

pub struct OpencodeState {
    child: Mutex<Option<Child>>,
    setup_running: AtomicBool,
    health_client: Client,
    download_client: Client,
}

impl OpencodeState {
    pub fn new() -> Result<Self, String> {
        let health_client = Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(1))
            .timeout(Duration::from_secs(1))
            .build()
            .map_err(|e| format!("Failed to initialize health client: {}", e))?;

        let download_client = Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(600))
            .redirect(safe_redirect_policy())
            .build()
            .map_err(|e| format!("Failed to initialize download client: {}", e))?;

        Ok(Self {
            child: Mutex::new(None),
            setup_running: AtomicBool::new(false),
            health_client,
            download_client,
        })
    }
}

struct SetupGuard<'a>(&'a AtomicBool);

impl Drop for SetupGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

struct OpencodePaths {
    root: PathBuf,
    bin_dir: PathBuf,
    bin_path: PathBuf,
    config_dir: PathBuf,
    config_file: PathBuf,
    data_dir: PathBuf,
    work_dir: PathBuf,
    log_file: PathBuf,
}

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
fn platform_asset() -> Result<(&'static str, &'static str), String> {
    Ok(("opencode-windows-x64.zip", "opencode.exe"))
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn platform_asset() -> Result<(&'static str, &'static str), String> {
    Ok(("opencode-linux-x64.tar.gz", "opencode"))
}

#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
fn platform_asset() -> Result<(&'static str, &'static str), String> {
    Ok(("opencode-linux-arm64.tar.gz", "opencode"))
}

#[cfg(not(any(
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "aarch64")
)))]
fn platform_asset() -> Result<(&'static str, &'static str), String> {
    Err(format!(
        "Unsupported platform/architecture for OpenCode v{}",
        OPENCODE_VERSION
    ))
}

fn resolve_paths(app: &AppHandle) -> Result<OpencodePaths, String> {
    let (_, bin_name) = platform_asset()?;
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?;
    let root = base.join("opencode");
    let bin_dir = root.join("bin");
    let bin_path = bin_dir.join(bin_name);
    let config_dir = root.join("config");
    let config_file = config_dir.join("opencode").join("opencode.json");
    let data_dir = root.join("data");
    let work_dir = root.join("work");
    let log_file = root.join("serve.log");

    Ok(OpencodePaths {
        root,
        bin_dir,
        bin_path,
        config_dir,
        config_file,
        data_dir,
        work_dir,
        log_file,
    })
}

async fn ensure_dirs(paths: &OpencodePaths) -> Result<(), String> {
    tokio::fs::create_dir_all(&paths.root)
        .await
        .map_err(|e| format!("Failed to create opencode dir: {}", e))?;
    tokio::fs::create_dir_all(&paths.bin_dir)
        .await
        .map_err(|e| format!("Failed to create bin dir: {}", e))?;
    if let Some(parent) = paths.config_file.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create config dir: {}", e))?;
    }
    tokio::fs::create_dir_all(&paths.data_dir)
        .await
        .map_err(|e| format!("Failed to create data dir: {}", e))?;
    tokio::fs::create_dir_all(&paths.work_dir)
        .await
        .map_err(|e| format!("Failed to create work dir: {}", e))?;
    Ok(())
}

async fn write_config(paths: &OpencodePaths) -> Result<(), String> {
    if let Some(parent) = paths.config_file.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create config dir: {}", e))?;
    }
    tokio::fs::write(&paths.config_file, OPENCODE_CONFIG_JSON.as_bytes())
        .await
        .map_err(|e| format!("Failed to write opencode.json: {}", e))
}

fn emit_progress(app: &AppHandle, percent: u8, message: &str) {
    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressPayload {
            percent,
            message: message.to_string(),
        },
    );
}

fn health_url() -> String {
    format!("http://{}:{}/global/health", OPENCODE_HOST, OPENCODE_PORT)
}

async fn is_healthy(client: &Client) -> bool {
    match client.get(health_url()).send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

fn tar_command() -> Command {
    #[cfg(target_os = "windows")]
    {
        // Prefer System32\tar.exe (bsdtar, zip+tar.gz capable) over GNU tar from Git/MSYS.
        let mut system_tar = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        system_tar.push("System32");
        system_tar.push("tar.exe");
        if system_tar.is_file() {
            return Command::new(system_tar);
        }
    }
    Command::new("tar")
}

fn find_file_recursive(dir: &Path, target_name: &str, depth: usize) -> Option<PathBuf> {
    if depth == 0 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.eq_ignore_ascii_case(target_name) {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, target_name, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

fn extract_archive(archive_path: &Path, bin_dir: &Path, bin_path: &Path, bin_name: &str) -> Result<(), String> {
    if bin_path.exists() {
        let _ = fs::remove_file(bin_path);
    }

    let mut cmd = tar_command();
    cmd.arg("-xf").arg(archive_path).arg("-C").arg(bin_dir);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute tar: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("tar extraction failed: {}", stderr.trim()));
    }

    if !bin_path.is_file() {
        if let Some(found) = find_file_recursive(bin_dir, bin_name, 3) {
            if found != bin_path {
                fs::rename(&found, bin_path)
                    .map_err(|e| format!("Failed to move extracted binary: {}", e))?;
            }
        }
    }

    if !bin_path.is_file() {
        return Err(format!("Extracted binary '{}' not found in bin directory", bin_name));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(bin_path)
            .map_err(|e| format!("Failed to read binary metadata: {}", e))?
            .permissions();
        perms.set_mode(0o755);
        fs::set_permissions(bin_path, perms)
            .map_err(|e| format!("Failed to set executable permission: {}", e))?;
    }

    Ok(())
}

pub fn stop_process(app: &AppHandle) {
    let state = app.state::<OpencodeState>();
    let maybe_child = {
        match state.child.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => return,
        }
    };
    if let Some(mut child) = maybe_child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[tauri::command]
pub async fn oc_status(
    app: AppHandle,
    state: tauri::State<'_, OpencodeState>,
) -> Result<String, String> {
    let installed = match resolve_paths(&app) {
        Ok(paths) => paths.bin_path.is_file(),
        Err(_) => false,
    };
    let running = is_healthy(&state.health_client).await;
    Ok(serde_json::json!({
        "installed": installed,
        "running": running
    })
    .to_string())
}

#[tauri::command]
pub async fn oc_setup(
    app: AppHandle,
    state: tauri::State<'_, OpencodeState>,
) -> Result<String, String> {
    if state
        .setup_running
        .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
        .is_err()
    {
        return Err("OpenCode setup is already in progress".to_string());
    }
    let _guard = SetupGuard(&state.setup_running);

    let (asset_name, bin_name) = platform_asset()?;
    let paths = resolve_paths(&app)?;
    ensure_dirs(&paths).await?;

    // Stop any running managed instance before overwriting the binary (important on Windows).
    stop_process(&app);

    let download_url = format!(
        "https://github.com/anomalyco/opencode/releases/download/v{}/{}",
        OPENCODE_VERSION, asset_name
    );
    let archive_path = paths.root.join(format!("{}.download", asset_name));

    emit_progress(&app, 5, "OpenCodeをダウンロードしています");

    let mut resp = state
        .download_client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Download request failed: {}", e.without_url()))?;

    if !resp.status().is_success() {
        return Err(format!("Download failed with HTTP {}", resp.status().as_u16()));
    }

    let total_bytes = resp.content_length();
    let mut file = tokio::fs::File::create(&archive_path)
        .await
        .map_err(|e| format!("Failed to create temporary archive file: {}", e))?;

    let mut downloaded: u64 = 0;
    let mut last_percent: u8 = 5;

    let download_result: Result<(), String> = async {
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Download stream error: {}", e.without_url()))?
        {
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Failed to write archive chunk: {}", e))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);

            let pct = match total_bytes {
                Some(total) if total > 0 => {
                    let ratio = (downloaded as f64 / total as f64).clamp(0.0, 1.0);
                    (5.0 + ratio * 80.0).floor() as u8
                }
                _ => {
                    let approx = downloaded / (512 * 1024);
                    (5u64.saturating_add(approx)).min(80) as u8
                }
            };
            if pct > last_percent {
                last_percent = pct;
                emit_progress(&app, pct, "OpenCodeをダウンロードしています");
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("Failed to flush archive file: {}", e))?;
        Ok(())
    }
    .await;

    drop(file);

    if let Err(err) = download_result {
        let _ = tokio::fs::remove_file(&archive_path).await;
        return Err(err);
    }

    if last_percent < 85 {
        emit_progress(&app, 85, "OpenCodeをダウンロードしています");
    }

    emit_progress(&app, 88, "展開しています");

    let arch_clone = archive_path.clone();
    let bin_dir_clone = paths.bin_dir.clone();
    let bin_path_clone = paths.bin_path.clone();
    let bin_name_owned = bin_name.to_string();

    let extract_res = tokio::task::spawn_blocking(move || {
        extract_archive(&arch_clone, &bin_dir_clone, &bin_path_clone, &bin_name_owned)
    })
    .await
    .map_err(|e| format!("Extraction task panicked: {}", e))?;

    let _ = tokio::fs::remove_file(&archive_path).await;
    extract_res?;

    write_config(&paths).await?;

    emit_progress(&app, 100, "セットアップ完了");
    Ok("セットアップ完了".to_string())
}

#[tauri::command]
pub async fn oc_start(
    app: AppHandle,
    state: tauri::State<'_, OpencodeState>,
) -> Result<String, String> {
    if is_healthy(&state.health_client).await {
        return Ok("OpenCode is already running".to_string());
    }

    let paths = resolve_paths(&app)?;
    if !paths.bin_path.is_file() {
        return Err("OpenCode is not installed".to_string());
    }

    ensure_dirs(&paths).await?;
    if !paths.config_file.is_file() {
        write_config(&paths).await?;
    }

    // Spawn only if no managed child is currently alive.
    let should_spawn = {
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "Failed to lock OpenCode process state".to_string())?;
        match guard.as_mut() {
            Some(existing) => match existing.try_wait() {
                Ok(None) => false,
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                    true
                }
            },
            None => true,
        }
    };

    if should_spawn {
        let log_out = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&paths.log_file)
            .map_err(|e| format!("Failed to open serve.log: {}", e))?;
        let log_err = log_out
            .try_clone()
            .map_err(|e| format!("Failed to clone serve.log handle: {}", e))?;

        let mut cmd = Command::new(&paths.bin_path);
        cmd.arg("serve")
            .arg("--port")
            .arg(OPENCODE_PORT.to_string())
            .arg("--hostname")
            .arg(OPENCODE_HOST)
            .current_dir(&paths.work_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_out))
            .stderr(Stdio::from(log_err))
            .env("XDG_CONFIG_HOME", &paths.config_dir)
            .env("XDG_DATA_HOME", &paths.data_dir);

        for (name, _) in std::env::vars_os() {
            if name.to_str().is_some_and(is_credential_env) {
                cmd.env_remove(&name);
            }
        }
        cmd.env_remove("OPENCODE_API_KEY");

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start OpenCode: {}", e))?;

        let mut guard = state
            .child
            .lock()
            .map_err(|_| "Failed to lock OpenCode process state".to_string())?;
        *guard = Some(child);
    }

    for _ in 0..HEALTH_POLL_MAX_ATTEMPTS {
        if is_healthy(&state.health_client).await {
            return Ok("OpenCode started".to_string());
        }

        // Fail fast if our child process exited before passing health checks.
        let exited_status = {
            let mut guard = state
                .child
                .lock()
                .map_err(|_| "Failed to lock OpenCode process state".to_string())?;
            if let Some(child) = guard.as_mut() {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        *guard = None;
                        Some(status.to_string())
                    }
                    Ok(None) => None,
                    Err(_) => {
                        *guard = None;
                        Some("unknown".to_string())
                    }
                }
            } else {
                None
            }
        };

        if let Some(code) = exited_status {
            return Err(format!(
                "OpenCode exited unexpectedly ({}). Check opencode/serve.log.",
                code
            ));
        }

        tokio::time::sleep(Duration::from_millis(HEALTH_POLL_INTERVAL_MS)).await;
    }

    stop_process(&app);
    Err("Timed out waiting for OpenCode health check (30s)".to_string())
}

#[tauri::command]
pub fn oc_stop(app: AppHandle) {
    stop_process(&app);
}

#[cfg(test)]
mod tests {
    use super::is_credential_env;

    #[test]
    fn credential_env_vars_are_stripped() {
        for name in [
            "OPENCODE_API_KEY",
            "OPENAI_API_KEY",
            "SOME_NEW_PROVIDER_API_KEY",
            "GITHUB_TOKEN",
            "GH_TOKEN",
            "AWS_SESSION_TOKEN",
            "AWS_SECRET_ACCESS_KEY",
            "MY_APP_SECRET",
            "DB_PASSWORD",
            "OPENCODE_AUTH_CONTENT",
            "GOOGLE_APPLICATION_CREDENTIALS",
            "lowercase_api_key",
        ] {
            assert!(is_credential_env(name), "{name}");
        }
    }

    #[test]
    fn normal_env_vars_are_kept() {
        for name in ["PATH", "HOME", "LANG", "XDG_CONFIG_HOME", "TOKENIZERS_PARALLELISM"] {
            assert!(!is_credential_env(name), "{name}");
        }
    }
}
