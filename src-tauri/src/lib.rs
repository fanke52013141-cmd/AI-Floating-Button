mod bridge;
mod state;

use bridge::log_line;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use state::{ActiveRequest, AppState};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

// Constants below are logical pixels; geometry math converts with the window scale factor.
const ORB_W: f64 = 76.0;
const ORB_H: f64 = 76.0;
const PANEL_W: f64 = 404.0;
const PANEL_H: f64 = 648.0;

const ADAPTER_JS: &str = include_str!("adapter.js");

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct WindowPrefs {
    x: Option<i32>,
    y: Option<i32>,
    first_run_done: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendPayload {
    text: String,
    attachment_path: Option<String>,
    deep_think: bool,
    smart_search: bool,
}

fn prefs_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window.json"))
}

fn load_prefs(app: &AppHandle) -> WindowPrefs {
    prefs_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<WindowPrefs>(&s).ok())
        .unwrap_or_default()
}

fn save_prefs(app: &AppHandle, prefs: &WindowPrefs) {
    if let Some(path) = prefs_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(s) = serde_json::to_string_pretty(prefs) {
            let _ = std::fs::write(path, s);
        }
    }
}

fn boot_script() -> String {
    format!(
        "(function(){{ if (window.__DSF__) return; try {{ {ADAPTER_JS} }} catch (e) {{ console.error('[DSF] inject failed', e); }} }})();"
    )
}

fn start_adapter_injector(app: AppHandle) {
    std::thread::spawn(move || {
        let script = boot_script();
        loop {
            std::thread::sleep(Duration::from_millis(1100));
            let app_for_main = app.clone();
            let script_for_main = script.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = app_for_main.get_webview_window("deepseek") {
                    let _ = win.eval(script_for_main);
                }
            });
        }
    });
}

fn monitor_at(app: &AppHandle, x: i32, y: i32, w: i32, h: i32) -> Option<(i32, i32, i32, i32)> {
    let cx = x + w / 2;
    let cy = y + h / 2;
    if let Ok(monitors) = app.available_monitors() {
        for m in monitors {
            let p = m.position();
            let s = m.size();
            let mw = s.width as i32;
            let mh = s.height as i32;
            if cx >= p.x && cx < p.x + mw && cy >= p.y && cy < p.y + mh {
                return Some((p.x, p.y, mw, mh));
            }
        }
    }
    None
}

fn primary_work_rect(app: &AppHandle) -> (i32, i32, i32, i32) {
    if let Ok(Some(m)) = app.primary_monitor() {
        let wa = m.work_area();
        return (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32);
    }
    (0, 0, 1920, 1080)
}

fn current_work_rect(app: &AppHandle, win: &tauri::WebviewWindow) -> (i32, i32, i32, i32) {
    let monitor = win.current_monitor().ok().flatten().or_else(|| app.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let wa = m.work_area();
        return (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32);
    }
    (0, 0, 1920, 1080)
}

/// Dock the collapsed orb in the bottom-right corner of the work area (just
/// above the taskbar), so it stays easy to spot and click.
fn dock_orb_position(win: &tauri::WebviewWindow, wa: (i32, i32, i32, i32), orb_w: i32, orb_h: i32) -> (i32, i32) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let margin = (18.0 * scale).round() as i32;
    let (wx, wy, ww, wh) = wa;
    let nx = (wx + ww - orb_w - margin).max(wx);
    let ny = (wy + wh - orb_h - margin).max(wy);
    (nx, ny)
}

fn window_state_json(app: &AppHandle) -> Value {
    let state = app.state::<AppState>();
    let page = state.page.lock().unwrap().clone();
    json!({
        "expanded": state.expanded.load(Ordering::SeqCst),
        "page": page,
    })
}

// ---------------------------------------------------------------- window geometry

#[tauri::command]
fn expand_window(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<AppState>();
    if state.expanded.load(Ordering::SeqCst) {
        return Ok(true);
    }
    let win = app.get_webview_window("main").ok_or("主窗口不存在")?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let new_w = (PANEL_W * scale).round() as i32;
    let new_h = (PANEL_H * scale).round() as i32;
    let orb_w = (ORB_W * scale).round() as i32;
    let orb_h = (ORB_H * scale).round() as i32;

    let mut nx = pos.x - (new_w - orb_w);
    let mut ny = pos.y - (new_h - orb_h);
    if let Some((mx, my, mw, mh)) = monitor_at(&app, pos.x, pos.y, orb_w, orb_h) {
        nx = nx.clamp(mx, (mx + mw - new_w).max(mx));
        ny = ny.clamp(my, (my + mh - new_h).max(my));
    }

    win.set_size(PhysicalSize::new(new_w as u32, new_h as u32))
        .map_err(|e| e.to_string())?;
    win.set_position(PhysicalPosition::new(nx, ny))
        .map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    state.expanded.store(true, Ordering::SeqCst);
    bridge::mark_expanded(&app, true);
    let _ = app.emit_to("main", "dsf-expanded", true);

    let mut prefs = load_prefs(&app);
    prefs.x = Some(nx);
    prefs.y = Some(ny);
    prefs.first_run_done = true;
    save_prefs(&app, &prefs);
    Ok(true)
}

#[tauri::command]
fn collapse_window(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<AppState>();
    if !state.expanded.load(Ordering::SeqCst) {
        return Ok(false);
    }
    let win = app.get_webview_window("main").ok_or("主窗口不存在")?;
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let orb_w = (ORB_W * scale).round() as i32;
    let orb_h = (ORB_H * scale).round() as i32;
    let wa = current_work_rect(&app, &win);
    let (nx, ny) = dock_orb_position(&win, wa, orb_w, orb_h);

    win.set_size(PhysicalSize::new(orb_w as u32, orb_h as u32))
        .map_err(|e| e.to_string())?;
    win.set_position(PhysicalPosition::new(nx, ny))
        .map_err(|e| e.to_string())?;
    state.expanded.store(false, Ordering::SeqCst);
    bridge::mark_expanded(&app, false);
    let _ = app.emit_to("main", "dsf-expanded", false);

    let mut prefs = load_prefs(&app);
    prefs.x = Some(nx);
    prefs.y = Some(ny);
    prefs.first_run_done = true;
    save_prefs(&app, &prefs);
    Ok(false)
}

// ---------------------------------------------------------------- deepseek window

#[tauri::command]
fn show_deepseek(app: AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 窗口尚未创建")?;
    let _ = win.unminimize();
    win.show().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
fn hide_deepseek(app: AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 窗口尚未创建")?;
    win.hide().map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------- chat commands

#[tauri::command]
fn get_initial_state(app: AppHandle) -> Value {
    window_state_json(&app)
}

#[tauri::command]
fn chat_send(
    app: AppHandle,
    payload: SendPayload,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<String, String> {
    let state = app.state::<AppState>();
    {
        let page = state.page.lock().unwrap();
        if page.adapter_version.is_empty() {
            return Err("DeepSeek 网页还在连接中，请稍候重试，或点右上角打开网页".into());
        }
        if !page.logged_in {
            return Err("请先登录 DeepSeek（点右上角打开网页完成登录）".into());
        }
    }
    let id = {
        let mut active = state.active.lock().unwrap();
        if active.is_some() {
            return Err("上一轮回复还在进行中，请稍候".into());
        }
        let id = format!("req-{}", state.seq.fetch_add(1, Ordering::SeqCst) + 1);
        *active = Some(ActiveRequest {
            id: id.clone(),
            file_path: payload.attachment_path.clone(),
        });
        id
    };
    bridge::set_channel(&app, on_event);

    let msg = json!({
        "requestId": id,
        "text": payload.text,
        "deepThink": payload.deep_think,
        "smartSearch": payload.smart_search,
        "hasAttachment": payload.attachment_path.is_some(),
    });
    let js = format!(
        "window.__DSF__ ? window.__DSF__.submit({}) : null;",
        msg
    );
    if let Some(win) = app.get_webview_window("deepseek") {
        if let Err(e) = win.eval(js) {
            let mut active = state.active.lock().unwrap();
            *active = None;
            return Err(format!("无法调用 DeepSeek 页面：{e}"));
        }
    } else {
        let mut active = state.active.lock().unwrap();
        *active = None;
        return Err("DeepSeek 网页窗口不存在".into());
    }
    log_line(&app, &format!("chat_send {id}"));
    Ok(id)
}

#[tauri::command]
fn set_mode(app: AppHandle, mode: String, value: bool) -> Result<(), String> {
    if mode != "deepThink" && mode != "smartSearch" {
        return Err("未知的模式按钮".into());
    }
    let js = format!(
        "window.__DSF__ ? window.__DSF__.setMode({}, {}) : null;",
        serde_json::to_string(&mode).unwrap_or_else(|_| "\"\"".into()),
        value
    );
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    win.eval(js).map_err(|e| e.to_string())
}

#[tauri::command]
fn stop_generation(app: AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    win.eval("window.__DSF__ ? window.__DSF__.stop() : null;")
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn new_chat(app: AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    win.eval("window.__DSF__ ? window.__DSF__.newChat() : null;")
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_conversations(app: AppHandle) -> Result<String, String> {
    let state = app.state::<AppState>();
    let token = format!("c{}", state.probe_token.fetch_add(1, Ordering::SeqCst) + 1);
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    let js = format!(
        "window.__DSF__ ? window.__DSF__.listConversations({}) : null;",
        serde_json::to_string(&token).unwrap_or_else(|_| "\"\"".into())
    );
    win.eval(js).map_err(|e| e.to_string())?;
    Ok(token)
}

#[tauri::command]
fn open_conversation(app: AppHandle, href: String) -> Result<(), String> {
    if !href.starts_with("/a/chat/s/") {
        return Err("对话地址无效".into());
    }
    if app
        .state::<AppState>()
        .active
        .lock()
        .unwrap()
        .is_some()
    {
        return Err("上一轮回复还在进行中，请先停止再切换对话".into());
    }
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    let js = format!(
        "window.__DSF__ ? window.__DSF__.openConversation({}) : null;",
        serde_json::to_string(&href).unwrap_or_else(|_| "\"\"".into())
    );
    win.eval(js).map_err(|e| e.to_string())
}

#[tauri::command]
fn probe_page(app: AppHandle) -> Result<String, String> {
    let state = app.state::<AppState>();
    let token = format!("p{}", state.probe_token.fetch_add(1, Ordering::SeqCst) + 1);
    let win = app.get_webview_window("deepseek").ok_or("DeepSeek 网页窗口不存在")?;
    let js = format!(
        "window.__DSF__ ? window.__DSF__.probe({}) : null;",
        serde_json::to_string(&token).unwrap_or_else(|_| "\"p\"".into())
    );
    win.eval(js).map_err(|e| e.to_string())?;
    Ok(token)
}

#[tauri::command]
fn pick_file(app: AppHandle) -> Result<Option<String>, String> {
    let mut dialog = rfd::FileDialog::new()
        .set_title("选择要发送给 DeepSeek 的文档")
        .add_filter(
            "支持的文档",
            &[
                "pdf", "doc", "docx", "ppt", "pptx", "txt", "md", "csv", "xlsx", "xls", "png", "jpg",
                "jpeg", "webp",
            ],
        );
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    Ok(dialog.pick_file().map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "链接无效".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {
            open::that(parsed.as_str()).map_err(|e| e.to_string())?;
            Ok(())
        }
        _ => Err("只允许打开 http/https 链接".into()),
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// ---------------------------------------------------------------- global hotkey

#[cfg(target_os = "windows")]
fn start_hotkey_listener(app: AppHandle) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    std::thread::spawn(move || {
        let hotkey_id = 1;
        let mods = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT;
        // VK_H = 0x48
        if let Err(e) = unsafe { RegisterHotKey(None, hotkey_id, mods, 0x48) } {
            log_line(&app, &format!("hotkey Ctrl+Alt+H register failed: {e}"));
            return;
        }
        log_line(&app, "hotkey Ctrl+Alt+H registered");
        let mut msg = MSG::default();
        loop {
            let res = unsafe { GetMessageW(&mut msg, None, 0, 0) };
            if res.0 <= 0 {
                break;
            }
            if msg.message == WM_HOTKEY && msg.wParam.0 as i32 == hotkey_id {
                let app_toggle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let expanded = app_toggle
                        .state::<AppState>()
                        .expanded
                        .load(Ordering::SeqCst);
                    if expanded {
                        // Let the panel play its closing animation before the
                        // window shrinks back to the orb.
                        let _ = app_toggle.emit_to("main", "dsf-collapse-start", ());
                        log_line(&app_toggle, "hotkey collapse");
                        let app_later = app_toggle.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(150));
                            let app_call = app_later.clone();
                            let _ = app_later.run_on_main_thread(move || {
                                if let Err(e) = collapse_window(app_call.clone()) {
                                    log_line(&app_call, &format!("hotkey collapse failed: {e}"));
                                }
                            });
                        });
                    } else {
                        log_line(&app_toggle, "hotkey expand");
                        if let Err(e) = expand_window(app_toggle.clone()) {
                            log_line(&app_toggle, &format!("hotkey expand failed: {e}"));
                        }
                    }
                });
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn start_hotkey_listener(_app: AppHandle) {}

// ---------------------------------------------------------------- setup

fn setup_windows(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let main = app.get_webview_window("main").ok_or("main window missing")?;
    let mut prefs = load_prefs(app);
    let first_run = !prefs.first_run_done;

    // Always start docked in the bottom-right corner of the work area so the orb
    // is easy to find (above the taskbar, at the screen edge).
    let wa = primary_work_rect(app);
    let scale = main.scale_factor().unwrap_or(1.0);
    let orb_w = (ORB_W * scale).round() as i32;
    let orb_h = (ORB_H * scale).round() as i32;
    let (x, y) = dock_orb_position(&main, wa, orb_w, orb_h);
    let _ = main.set_size(PhysicalSize::new(orb_w as u32, orb_h as u32));
    let _ = main.set_position(PhysicalPosition::new(x, y));

    // Create the DeepSeek web window (visible on first run for login).
    let data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("webview2-deepseek");
    let _ = std::fs::create_dir_all(&data_dir);
    let url = url::Url::parse("https://chat.deepseek.com/")?;
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "deepseek",
        tauri::WebviewUrl::External(url),
    )
    .title("DeepSeek 网页版（登录 / 主页面）")
    .inner_size(1200.0, 860.0)
    .min_inner_size(900.0, 620.0)
    .visible(first_run)
    .data_directory(data_dir)
    .additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
    );
    if first_run {
        builder = builder.center();
    }
    match builder.build() {
        Ok(ds_win) => {
            let w = ds_win.clone();
            ds_win.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = w.hide();
                }
            });
            if let Err(e) = bridge::register_bridge(app) {
                log_line(app, &format!("register_bridge error: {e}"));
            }
            start_adapter_injector(app.clone());
            if first_run {
                let _ = ds_win.set_focus();
            }
        }
        Err(e) => {
            log_line(app, &format!("failed to create deepseek window: {e}"));
            let _ = app.emit_to("main", "dsf-toast", json!({"level": "error", "message": format!("DeepSeek 网页窗口创建失败：{e}")}));
        }
    }

    prefs.x = Some(x);
    prefs.y = Some(y);
    prefs.first_run_done = true;
    save_prefs(app, &prefs);
    log_line(
        app,
        &format!("started: first_run={first_run} pos=({x},{y}) scale={scale}"),
    );
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            get_initial_state,
            expand_window,
            collapse_window,
            show_deepseek,
            hide_deepseek,
            chat_send,
            set_mode,
            stop_generation,
            new_chat,
            list_conversations,
            open_conversation,
            probe_page,
            pick_file,
            open_external,
            quit_app
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            if let Err(e) = setup_windows(&handle) {
                log_line(&handle, &format!("setup failed: {e}"));
                eprintln!("[dsf] setup failed: {e}");
            }
            start_hotkey_listener(handle.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running deepseek-float");
}
