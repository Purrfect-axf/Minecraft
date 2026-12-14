use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_updater::UpdaterExt;

const DEFAULT_FALLBACK_URL: &str = "http://127.0.0.1:3090";

struct SidecarState {
    child: Mutex<Option<CommandChild>>,
    ready_url: Mutex<String>,
    splash_url: Mutex<Option<tauri::Url>>,
    last_stderr: Mutex<Vec<String>>,
    data_dir: PathBuf,
    update_in_progress: AtomicBool,
}

const MAX_STDERR_LINES: usize = 6;
const MAX_STDERR_DETAIL_CHARS: usize = 180;

struct UpdateFlagGuard {
    app: AppHandle,
}

impl Drop for UpdateFlagGuard {
    fn drop(&mut self) {
        self.app
            .state::<SidecarState>()
            .update_in_progress
            .store(false, Ordering::SeqCst);
    }
}

fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_local_data_dir() {
        return dir;
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("Voxelyth")
}

fn copy_dir_no_overwrite(src: &Path, dst: &Path) {
    if let Err(err) = std::fs::create_dir_all(dst) {
        eprintln!("[migration] failed to create {}: {}", dst.display(), err);
        return;
    }
    let entries = match std::fs::read_dir(src) {
        Ok(e) => e,
        Err(err) => {
            eprintln!("[migration] failed to read {}: {}", src.display(), err);
            return;
        }
    };
    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(err) => {
                eprintln!("[migration] failed reading entry in {}: {}", src.display(), err);
                continue;
            }
        };
        let ft = match entry.file_type() {
            Ok(t) => t,
            Err(err) => {
                eprintln!(
                    "[migration] failed reading file type for {}: {}",
                    entry.path().display(),
                    err
                );
                continue;
            }
        };
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_no_overwrite(&src_path, &dst_path);
        } else if ft.is_file() && !dst_path.exists() {
            if let Err(err) = std::fs::copy(&src_path, &dst_path) {
                eprintln!(
                    "[migration] failed to copy {} -> {}: {}",
                    src_path.display(),
                    dst_path.display(),
                    err
                );
            }
        }
    }
}

fn migrate_legacy_data_if_needed(new_dir: &Path) {
    let Some(parent) = new_dir.parent() else {
        return;
    };
    let legacy_dir = parent.join("com.purrfect.mc-server-cockpit");
    if legacy_dir == new_dir {
        return;
    }

    let legacy_has_data = legacy_dir.join(".env").exists() || legacy_dir.join("data").exists();
    if !legacy_has_data {
        return;
    }

    let new_has_data =
        new_dir.join(".env").exists() || new_dir.join("data").join("dashboard.sqlite").exists();
    if new_has_data {
        return;
    }

    eprintln!(
        "[migration] copying legacy data from {} to {}",
        legacy_dir.display(),
        new_dir.display()
    );
    if let Err(err) = std::fs::create_dir_all(new_dir) {
        eprintln!("[migration] failed to create {}: {}", new_dir.display(), err);
        return;
    }

    let legacy_env = legacy_dir.join(".env");
    let new_env = new_dir.join(".env");
    if legacy_env.is_file() && !new_env.exists() {
        if let Err(err) = std::fs::copy(&legacy_env, &new_env) {
            eprintln!("[migration] failed to copy .env: {}", err);
        }
    }

    for folder in ["data", "runtimes", "servers"] {
        let src_folder = legacy_dir.join(folder);
        if src_folder.is_dir() {
            copy_dir_no_overwrite(&src_folder, &new_dir.join(folder));
        }
    }
}

fn push_stderr_lines(state: &SidecarState, chunk: &str) {
    if let Ok(mut guard) = state.last_stderr.lock() {
        for raw_line in chunk.lines() {
            let clean = raw_line.trim();
            if clean.is_empty() {
                continue;
            }
            guard.push(clean.to_string());
        }
        if guard.len() > MAX_STDERR_LINES {
            let excess = guard.len() - MAX_STDERR_LINES;
            guard.drain(..excess);
        }
    }
}

fn format_sidecar_termination_error(code: Option<i32>, stderr_lines: &[String]) -> String {
    let joined = stderr_lines.join(" | ");
    let lower = joined.to_lowercase();
    if lower.contains("eaddrinuse")
        || lower.contains("address already in use")
        || lower.contains("failed to start server")
        || (lower.contains("port") && (lower.contains("in use") || lower.contains("listen")))
    {
        return "พอร์ต 3090 ถูกโปรแกรมอื่นใช้งานอยู่ (อาจมี Voxelyth หรือ MC Dashboard ตัวเก่าเปิดค้างไว้ กรุณาปิดก่อนแล้วลองใหม่)".to_string();
    }

    if let Some(last_line) = stderr_lines.last() {
        let mut truncated: String = last_line.chars().take(MAX_STDERR_DETAIL_CHARS).collect();
        if last_line.chars().count() > MAX_STDERR_DETAIL_CHARS {
            truncated.push_str("...");
        }
        return format!(
            "เซิร์ฟเวอร์เบื้องหลังปิดตัวลงก่อนพร้อมใช้งาน (code: {:?}) — {}",
            code, truncated
        );
    }

    format!(
        "เซิร์ฟเวอร์เบื้องหลังปิดตัวลงก่อนพร้อมใช้งาน (code: {:?})",
        code
    )
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn set_splash_status(
    app: &AppHandle,
    title: &str,
    subtitle: &str,
    progress_percent: Option<f64>,
) {
    if let Some(window) = app.get_webview_window("main") {
        let title_json = serde_json::to_string(title).unwrap_or_else(|_| "\"\"".to_string());
        let subtitle_json =
            serde_json::to_string(subtitle).unwrap_or_else(|_| "\"\"".to_string());
        let progress_js = match progress_percent {
            Some(p) if p.is_finite() => format!("{:.2}", p.clamp(0.0, 100.0)),
            _ => "null".to_string(),
        };
        let script = format!(
            "if (window.__setSplashStatus) window.__setSplashStatus({}, {}, {});",
            title_json, subtitle_json, progress_js
        );
        let _ = window.eval(&script);
    }
}

fn set_splash_version(app: &AppHandle, version: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(ver_json) = serde_json::to_string(version) {
            let script = format!(
                "if (window.__setSplashVersion) window.__setSplashVersion({});",
                ver_json
            );
            let _ = window.eval(&script);
        }
    }
}

fn navigate_when_ready(app: &AppHandle, url_str: &str) {
    let state = app.state::<SidecarState>();
    if let Ok(mut guard) = state.ready_url.lock() {
        if !guard.is_empty() {
            return;
        }
        *guard = url_str.to_string();
    }

    if let Ok(parsed) = url_str.parse::<tauri::Url>() {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.navigate(parsed);
        }
    }
}

fn show_splash_error(app: &AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(json_msg) = serde_json::to_string(message) {
            let script = format!(
                "if (window.__showStartupError) window.__showStartupError({});",
                json_msg
            );
            let _ = window.eval(&script);
        }
    }
}

fn kill_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    let child_opt = state.child.lock().ok().and_then(|mut g| g.take());
    if let Some(child) = child_opt {
        let _ = child.kill();
    }
}

fn is_default_health_ready() -> bool {
    let addr: SocketAddr = match "127.0.0.1:3090".parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(350)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:3090\r\nConnection: close\r\n\r\n";
    if stream.write_all(req).is_err() {
        return false;
    }
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    resp.contains("200 OK") && resp.contains("\"ok\":true")
}

fn start_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    if state.child.lock().map(|g| g.is_some()).unwrap_or(false) {
        return;
    }

    let data_dir = state.data_dir.clone();
    migrate_legacy_data_if_needed(&data_dir);
    let _ = std::fs::create_dir_all(&data_dir);
    if let Ok(mut guard) = state.last_stderr.lock() {
        guard.clear();
    }

    let spawn_result = app.shell().sidecar("mc-dashboard-server").and_then(|cmd| {
        cmd.args(["--no-browser", "--desktop-mode", "--exit-on-stdin-eof"])
            .env("MC_APP_ROOT", data_dir.to_string_lossy().as_ref())
            .env("MC_DESKTOP_MODE", "1")
            .env("NO_AUTO_OPEN", "1")
            .spawn()
    });

    match spawn_result {
        Ok((mut rx, child)) => {
            if let Ok(mut guard) = state.child.lock() {
                if guard.is_some() {
                    let _ = child.kill();
                    return;
                }
                *guard = Some(child);
            }

            let app_handle_stdout = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut stdout_buf = String::new();
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(bytes) => {
                            let chunk = String::from_utf8_lossy(&bytes);
                            stdout_buf.push_str(&chunk);
                            while let Some(pos) = stdout_buf.find('\n') {
                                let line = stdout_buf[..pos].trim().to_string();
                                stdout_buf.drain(..=pos);
                                if let Some(url_str) = line.strip_prefix("MC_COCKPIT_READY_URL=") {
                                    let clean_url = url_str.trim().to_string();
                                    if !clean_url.is_empty() {
                                        navigate_when_ready(&app_handle_stdout, &clean_url);
                                    }
                                }
                            }
                        }
                        CommandEvent::Stderr(bytes) => {
                            let text = String::from_utf8_lossy(&bytes);
                            let trimmed = text.trim_end();
                            if !trimmed.is_empty() {
                                eprintln!("[sidecar] {}", trimmed);
                                push_stderr_lines(&app_handle_stdout.state::<SidecarState>(), trimmed);
                            }
                        }
                        CommandEvent::Error(err) => {
                            eprintln!("[sidecar error] {}", err);
                            show_splash_error(
                                &app_handle_stdout,
                                &format!("เกิดข้อผิดพลาดจากเซิร์ฟเวอร์: {}", err),
                            );
                        }
                        CommandEvent::Terminated(payload) => {
                            if let Ok(mut guard) =
                                app_handle_stdout.state::<SidecarState>().child.lock()
                            {
                                *guard = None;
                            }
                            let state_ref = app_handle_stdout.state::<SidecarState>();
                            let ready_already = state_ref
                                .ready_url
                                .lock()
                                .map(|g| !g.is_empty())
                                .unwrap_or(false);
                            if !ready_already {
                                let stderr_snapshot = state_ref
                                    .last_stderr
                                    .lock()
                                    .map(|g| g.clone())
                                    .unwrap_or_default();
                                let msg = format_sidecar_termination_error(
                                    payload.code,
                                    &stderr_snapshot,
                                );
                                show_splash_error(&app_handle_stdout, &msg);
                            }
                            break;
                        }
                        _ => {}
                    }
                }
            });

            // Fallback HTTP /api/health check in case stdout buffering delays readiness line
            let app_handle_poll = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(800));
                for _ in 0..60 {
                    let ready_already = app_handle_poll
                        .state::<SidecarState>()
                        .ready_url
                        .lock()
                        .map(|g| !g.is_empty())
                        .unwrap_or(false);
                    if ready_already {
                        break;
                    }
                    let child_alive = app_handle_poll
                        .state::<SidecarState>()
                        .child
                        .lock()
                        .map(|g| g.is_some())
                        .unwrap_or(false);
                    if !child_alive {
                        break;
                    }
                    if is_default_health_ready() {
                        navigate_when_ready(&app_handle_poll, DEFAULT_FALLBACK_URL);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(500));
                }
            });
        }
        Err(err) => {
            show_splash_error(
                app,
                &format!("ไม่สามารถเปิดใช้งานเซิร์ฟเวอร์เบื้องหลังได้: {}", err),
            );
        }
    }
}

async fn perform_update_install(
    app: &AppHandle,
    update: tauri_plugin_updater::Update,
) -> Result<(), String> {
    let version_label = update.version.clone();
    set_splash_status(
        app,
        &format!("พบเวอร์ชันใหม่ v{}", version_label),
        "กำลังดาวน์โหลดอัปเดตอัตโนมัติ...",
        Some(0.0),
    );

    let mut downloaded: u64 = 0;
    let mut last_eval = Instant::now() - Duration::from_millis(200);
    let mut last_pct: i32 = -1;
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();
    let chunk_version = version_label.clone();

    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded += chunk_len as u64;
                let now = Instant::now();
                let (pct, subtitle) = if let Some(total) = content_len.filter(|&t| t > 0) {
                    let p = ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 100.0);
                    let dl_mb = downloaded as f64 / (1024.0 * 1024.0);
                    let total_mb = total as f64 / (1024.0 * 1024.0);
                    (
                        p,
                        format!("กำลังดาวน์โหลดอัปเดต ({:.1} MB / {:.1} MB)", dl_mb, total_mb),
                    )
                } else {
                    let dl_mb = downloaded as f64 / (1024.0 * 1024.0);
                    (0.0, format!("กำลังดาวน์โหลดอัปเดต ({:.1} MB)...", dl_mb))
                };
                let pct_int = pct.round() as i32;
                if now.duration_since(last_eval) >= Duration::from_millis(80)
                    || (pct_int != last_pct && pct_int == 100)
                {
                    last_eval = now;
                    last_pct = pct_int;
                    set_splash_status(
                        &app_for_chunk,
                        &format!("พบเวอร์ชันใหม่ v{}", chunk_version),
                        &subtitle,
                        Some(pct),
                    );
                }
            },
            move || {
                set_splash_status(
                    &app_for_finish,
                    "กำลังติดตั้งอัปเดต...",
                    "โปรแกรมจะเปิดใหม่โดยอัตโนมัติ",
                    Some(100.0),
                );
                kill_sidecar(&app_for_finish);
            },
        )
        .await
        .map_err(|e| e.to_string())
}

async fn run_startup_update_and_launch(app: AppHandle) {
    let _flag_guard = UpdateFlagGuard { app: app.clone() };
    let app_version = app.package_info().version.to_string();
    set_splash_version(&app, &app_version);
    set_splash_status(
        &app,
        "กำลังตรวจสอบอัปเดต Voxelyth...",
        "กำลังเชื่อมต่อ GitHub Releases",
        None,
    );

    let check_result = match app.updater() {
        Ok(updater) => match tokio::time::timeout(Duration::from_secs(5), updater.check()).await {
            Ok(Ok(maybe_update)) => Ok(maybe_update),
            Ok(Err(err)) => Err(format!("update check failed: {}", err)),
            Err(_) => Err("update check timed out after 5s".to_string()),
        },
        Err(err) => Err(format!("updater unavailable: {}", err)),
    };

    match check_result {
        Ok(Some(update)) => {
            if let Err(err) = perform_update_install(&app, update).await {
                eprintln!("[updater] startup install failed: {}", err);
                set_splash_status(
                    &app,
                    "ไม่สามารถอัปเดตได้ในขณะนี้",
                    "กำลังเปิดโปรแกรมเวอร์ชันเดิม...",
                    None,
                );
                tokio::time::sleep(Duration::from_millis(1200)).await;
            } else {
                app.restart();
            }
        }
        Ok(None) => {}
        Err(err) => {
            eprintln!("[updater] {}", err);
        }
    }

    set_splash_status(
        &app,
        "กำลังเปิด Voxelyth...",
        "กำลังเตรียมระบบจัดการเซิร์ฟเวอร์ Minecraft บนเครื่องของคุณ",
        None,
    );
    start_sidecar(&app);
}

fn trigger_manual_update_check(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    if state
        .update_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _flag_guard = UpdateFlagGuard {
            app: app_handle.clone(),
        };

        let updater = match app_handle.updater() {
            Ok(u) => u,
            Err(err) => {
                eprintln!("[updater] tray updater init failed: {}", err);
                return;
            }
        };

        let maybe_update =
            match tokio::time::timeout(Duration::from_secs(10), updater.check()).await {
                Ok(Ok(u)) => u,
                Ok(Err(err)) => {
                    eprintln!("[updater] tray update check failed: {}", err);
                    return;
                }
                Err(_) => {
                    eprintln!("[updater] tray update check timed out");
                    return;
                }
            };

        let Some(update) = maybe_update else {
            return;
        };

        show_main_window(&app_handle);

        let previous_url = app_handle
            .state::<SidecarState>()
            .ready_url
            .lock()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_default();

        if !previous_url.is_empty() {
            let splash_url = app_handle
                .state::<SidecarState>()
                .splash_url
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(url) = splash_url {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.navigate(url);
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }

        let app_version = app_handle.package_info().version.to_string();
        set_splash_version(&app_handle, &app_version);

        match perform_update_install(&app_handle, update).await {
            Ok(()) => {
                app_handle.restart();
            }
            Err(err) => {
                eprintln!("[updater] tray install failed: {}", err);
                set_splash_status(
                    &app_handle,
                    "ไม่สามารถอัปเดตได้ในขณะนี้",
                    "กำลังกลับไปยังหน้าหลัก...",
                    None,
                );
                tokio::time::sleep(Duration::from_millis(1500)).await;
                if !previous_url.is_empty() {
                    let sidecar_alive = app_handle
                        .state::<SidecarState>()
                        .child
                        .lock()
                        .map(|g| g.is_some())
                        .unwrap_or(false);
                    if !sidecar_alive {
                        if let Ok(mut guard) = app_handle.state::<SidecarState>().ready_url.lock() {
                            guard.clear();
                        }
                        start_sidecar(&app_handle);
                    } else if let Ok(parsed) = previous_url.parse::<tauri::Url>() {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            let _ = window.navigate(parsed);
                        }
                    }
                } else {
                    start_sidecar(&app_handle);
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = resolve_data_dir(app.handle());
            let _ = std::fs::create_dir_all(&data_dir);

            let splash_url = app
                .get_webview_window("main")
                .and_then(|window| window.url().ok());

            app.manage(SidecarState {
                child: Mutex::new(None),
                ready_url: Mutex::new(String::new()),
                splash_url: Mutex::new(splash_url),
                last_stderr: Mutex::new(Vec::new()),
                data_dir: data_dir.clone(),
                update_in_progress: AtomicBool::new(true),
            });

            // Build system tray menu
            let show_item = MenuItem::with_id(
                app,
                "show",
                "เปิดหน้าต่าง (Show)",
                true,
                None::<&str>,
            )?;
            let open_browser_item = MenuItem::with_id(
                app,
                "open_browser",
                "เปิดในเบราว์เซอร์",
                true,
                None::<&str>,
            )?;
            let open_data_item = MenuItem::with_id(
                app,
                "open_data",
                "เปิดโฟลเดอร์ข้อมูล",
                true,
                None::<&str>,
            )?;
            let check_update_item = MenuItem::with_id(
                app,
                "check_update",
                "ตรวจสอบอัปเดต (Check Updates)",
                true,
                None::<&str>,
            )?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(
                app,
                "quit",
                "ออกจากโปรแกรม (Quit)",
                true,
                None::<&str>,
            )?;

            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &open_browser_item,
                    &open_data_item,
                    &check_update_item,
                    &separator,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .tooltip("Voxelyth")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        show_main_window(app);
                    }
                    "open_browser" => {
                        let url = {
                            let state = app.state::<SidecarState>();
                            let guard = state.ready_url.lock().ok();
                            guard
                                .as_deref()
                                .map(String::as_str)
                                .filter(|s| !s.is_empty())
                                .unwrap_or(DEFAULT_FALLBACK_URL)
                                .to_string()
                        };
                        let _ = app.opener().open_url(&url, None::<&str>);
                    }
                    "open_data" => {
                        let dir = app.state::<SidecarState>().data_dir.clone();
                        let _ = std::fs::create_dir_all(&dir);
                        let _ = app
                            .opener()
                            .open_path(dir.to_string_lossy().as_ref(), None::<&str>);
                    }
                    "check_update" => {
                        trigger_manual_update_check(app);
                    }
                    "quit" => {
                        kill_sidecar(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            // Run startup auto-updater check before spawning sidecar
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                run_startup_update_and_launch(app_handle).await;
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Voxelyth");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            kill_sidecar(app_handle);
        }
    });
}
