mod agent;
pub mod harness;
mod bridge;
mod state;

use bridge::log_line;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use state::{ActiveRequest, AppState, PanelState};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const ORB_W: f64 = 112.0;
const ORB_H: f64 = 112.0;
const DIRECTORY_W: f64 = 252.0;
const PANEL_W: f64 = 404.0;
const READING_W: f64 = 620.0;
const PANEL_H: f64 = 792.0;
const ADAPTER_JS: &str = include_str!("adapter.js");

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct WindowPrefs {
    x: Option<i32>,
    y: Option<i32>,
    first_run_done: bool,
    panel_height: Option<f64>,
    panel_width: Option<f64>,
    #[serde(default)]
    full_height: bool,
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

fn preferred_height(app: &AppHandle, scale: f64, available: i32) -> i32 {
    let prefs = load_prefs(app);
    if prefs.full_height { return available; }
    ((prefs.panel_height.unwrap_or(PANEL_H).max(360.0) * scale).round() as i32).min(available)
}

fn reading_size(scale: f64, w: i32, h: i32) -> (i32, i32) {
    (((READING_W * scale).round() as i32).min(w), h)
}

#[test]
fn reading_fits_work_area() {
    assert_eq!(reading_size(1.5, 2560, 1368), (930, 1368));
    assert_eq!(reading_size(1.0, 540, 900), (540, 900));
}

fn preferred_width(app: &AppHandle, scale: f64) -> i32 {
    (load_prefs(app).panel_width.unwrap_or(PANEL_W).max(320.0) * scale).round() as i32
}

fn resize_axis(
    pos: i32,
    size: i32,
    delta: i32,
    from_start: bool,
    min: i32,
    start: i32,
    span: i32,
) -> (i32, i32) {
    let limit = if from_start {
        pos + size - start
    } else {
        start + span - pos
    };
    let next =
        (size + if from_start { -delta } else { delta }).clamp(min.min(size), limit.max(size));
    (if from_start { pos + size - next } else { pos }, next)
}

#[test]
fn anchored_edges() {
    assert_eq!(resize_axis(100, 404, -60, true, 320, 0, 900), (40, 464));
    assert_eq!(resize_axis(100, 404, 800, false, 320, 0, 900), (100, 800));
    assert_eq!(
        resize_axis(-800, 404, 200, true, 320, -1000, 1000),
        (-716, 320)
    );
}

#[tauri::command]
fn resize_panel(app: AppHandle, window: WebviewWindow, edge: String) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};
    let panel = panel_for(&app, &window)?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let (x, y, w, h) = current_work_rect(&app, &window);
    let (iw, ih) = (size.width as i32, size.height as i32);
    let reading = edge == "reading";
    if reading || edge == "reset" {
        let (width, height) = if reading {
            reading_size(scale, w, h)
        } else {
            (((PANEL_W * scale).round() as i32).min(w), ((PANEL_H * scale).round() as i32).min(h))
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        unsafe {
            SetWindowPos(
                hwnd,
                None,
                (pos.x + (iw - width) / 2).clamp(x, x + w - width),
                pos.y.clamp(y, y + h - height),
                width,
                height,
                SWP_NOACTIVATE | SWP_NOZORDER,
            )
        }
        .map_err(|e| e.to_string())?;
        let mut prefs = load_prefs(&app);
        prefs.full_height = reading;
        prefs.panel_width = reading.then_some(READING_W);
        prefs.panel_height = None;
        save_prefs(&app, &prefs);
        return Ok(());
    }
    let start = window.cursor_position().map_err(|e| e.to_string())?;
    let horizontal = edge.contains('w') || edge.contains('e');
    let vertical = edge.contains('n') || edge.contains('s');
    std::thread::spawn(move || {
        let mut last = (iw, ih);
        while panel.expanded.load(Ordering::SeqCst) {
            let held = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 };
            let Ok(cursor) = window.cursor_position() else {
                return;
            };
            let (nx, width) = resize_axis(
                pos.x,
                iw,
                if horizontal {
                    (cursor.x - start.x) as i32
                } else {
                    0
                },
                edge.contains('w'),
                (320.0 * scale).round() as i32,
                x,
                w,
            );
            let (ny, height) = resize_axis(
                pos.y,
                ih,
                if vertical {
                    (cursor.y - start.y) as i32
                } else {
                    0
                },
                edge.contains('n'),
                (360.0 * scale).round() as i32,
                y,
                h,
            );
            if last != (width, height) {
                let Ok(hwnd) = window.hwnd() else { return };
                if unsafe {
                    SetWindowPos(
                        hwnd,
                        None,
                        nx,
                        ny,
                        width,
                        height,
                        SWP_NOACTIVATE | SWP_NOZORDER,
                    )
                }
                .is_err()
                {
                    return;
                }
                last = (width, height);
            }
            if !held {
                if last != (iw, ih) {
                    let mut prefs = load_prefs(&app);
                    if width != iw {
                        prefs.panel_width = Some(width as f64 / scale);
                    }
                    if height != ih {
                        prefs.full_height = false;
                        prefs.panel_height = Some(height as f64 / scale);
                    }
                    save_prefs(&app, &prefs);
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(12));
        }
    });
    Ok(())
}

fn boot_script() -> String {
    format!(
        "(function(){{ if (window.__DSF__) return; try {{ {ADAPTER_JS} }} catch (e) {{ console.error('[DSF] inject failed', e); }} }})();"
    )
}

fn start_adapter_injector(app: AppHandle, deepseek_label: String) {
    std::thread::spawn(move || {
        let script = boot_script();
        loop {
            std::thread::sleep(Duration::from_millis(1100));
            if app.get_webview_window(&deepseek_label).is_none() {
                break;
            }
            let app_for_main = app.clone();
            let script_for_main = script.clone();
            let label = deepseek_label.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = app_for_main.get_webview_window(&label) {
                    if win.url().map(|url| bridge::trusted_deepseek(&url)).unwrap_or(false) {
                        let _ = win.eval(script_for_main);
                    }
                }
            });
        }
    });
}

fn primary_work_rect(app: &AppHandle) -> (i32, i32, i32, i32) {
    if let Ok(Some(m)) = app.primary_monitor() {
        let wa = m.work_area();
        return (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32);
    }
    (0, 0, 1920, 1080)
}

fn current_work_rect(app: &AppHandle, win: &WebviewWindow) -> (i32, i32, i32, i32) {
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let wa = m.work_area();
        return (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32);
    }
    primary_work_rect(app)
}

fn dock_orb_position(
    win: &WebviewWindow,
    wa: (i32, i32, i32, i32),
    orb_w: i32,
    orb_h: i32,
) -> (i32, i32) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let margin = (18.0 * scale).round() as i32;
    let (wx, wy, ww, wh) = wa;
    (
        (wx + ww - orb_w - margin).max(wx),
        (wy + wh - orb_h - margin).max(wy),
    )
}

fn emit_directory(app: &AppHandle) {
    let state = app.state::<AppState>();
    let infos = state.infos();
    let labels: Vec<String> = state.panels.lock().unwrap().keys().cloned().collect();
    for label in labels {
        let _ = app.emit_to(&label, "dsf-directory", infos.clone());
    }
}

fn panel_for(app: &AppHandle, window: &WebviewWindow) -> Result<std::sync::Arc<PanelState>, String> {
    app.state::<AppState>()
        .panel(window.label())
        .ok_or_else(|| format!("悬浮窗状态不存在：{}", window.label()))
}

// Native close and the toolbar both end here. Background WebViews are not chats.
fn panel_destroyed(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let owner = state.orb_owner();
    let Some(panel) = state.panels.lock().unwrap().remove(id) else { return };
    if let Some(page) = app.get_webview_window(&panel.deepseek_label) {
        if let Err(err) = page.destroy() {
            log_line(app, &format!("close background {id}: {err}"));
        }
    }
    let Some(next) = state.orb_owner() else {
        app.exit(0);
        return;
    };
    // A folded secondary window is normally hidden. Promote it to a visible orb.
    if owner.as_deref() == Some(id) {
        if let Some(successor) = state.panel(&next) {
            if !successor.expanded.load(Ordering::SeqCst) {
                let _ = collapse_panel_by_id(app, &next);
                if let Some(win) = app.get_webview_window(&next) {
                    let _ = win.show();
                }
            }
        }
    }
    emit_directory(app);
}

// WebView2 can leave an opaque resize square outside the CSS radius after a move.
// Clip only expanded chat windows. The orb and its hover menu need the full surface.
#[cfg(target_os = "windows")]
fn sync_panel_region(win: &WebviewWindow) {
    use std::ffi::c_void;
    type Handle = *mut c_void;
    #[link(name = "gdi32")]
    extern "system" {
        fn CreateRoundRectRgn(left:i32, top:i32, right:i32, bottom:i32, width:i32, height:i32) -> Handle;
        fn DeleteObject(obj: Handle) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowRgn(hwnd:Handle, region:Handle, redraw:i32) -> i32;
    }
    let (Ok(hwnd), Ok(size), Ok(scale)) = (win.hwnd(), win.inner_size(), win.scale_factor()) else { return };
    let (w,h) = (size.width as i32, size.height as i32);
    let mut region = std::ptr::null_mut();
    if w > (DIRECTORY_W * scale).round() as i32 && h > (ORB_H * scale).round() as i32 {
        // .app padding 6px, .panel radius 24px. Leave a pixel for antialiasing.
        let inset = (6.0 * scale).round() as i32 - 1;
        let d = (48.0 * scale).round() as i32 + 2;
        region = unsafe { CreateRoundRectRgn(inset, inset, w-inset+1, h-inset+1, d, d) };
        if region.is_null() { return; }
    }
    // Windows owns the region only on success.
    unsafe {
        // A forced non-client repaint can leave a classic caption on the transparent orb.
        // WebView2 repaints the client surface on resize.
        if SetWindowRgn(hwnd.0, region, 0) == 0 && !region.is_null() {
            DeleteObject(region);
        }
    }
}

fn track_panel_focus(app: &AppHandle, window: &WebviewWindow, panel: std::sync::Arc<PanelState>) {
    let app = app.clone();
    #[cfg(target_os = "windows")]
    sync_panel_region(window);
    window.on_window_event(move |event| {
        #[cfg(target_os = "windows")]
        if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }) {
            if let Some(win) = app.get_webview_window(&panel.label) {
                sync_panel_region(&win);
            }
        }
        if matches!(event, tauri::WindowEvent::Destroyed) {
            panel_destroyed(&app, &panel.id);
            return;
        }
        if matches!(event, tauri::WindowEvent::Focused(true)) {
            panel.touch();
            let expanded = panel.expanded.load(Ordering::SeqCst);
            let _ = app.emit_to(&panel.label, "dsf-expanded", expanded);
            emit_directory(&app);
        }
    });
}

fn expand_panel_by_id(app: &AppHandle, id: &str) -> Result<bool, String> {
    let panel = app
        .state::<AppState>()
        .panel(id)
        .ok_or_else(|| "悬浮窗不存在".to_string())?;
    let win = app
        .get_webview_window(&panel.label)
        .ok_or_else(|| "主窗口不存在".to_string())?;
    if panel.expanded.load(Ordering::SeqCst) {
        let _ = win.show();
        let _ = win.set_focus();
        panel.touch();
        let _ = app.emit_to(&panel.label, "dsf-expanded", true);
        emit_directory(app);
        return Ok(true);
    }

    let scale = win.scale_factor().unwrap_or(1.0);
    let wa = current_work_rect(app, &win);
    let new_w = preferred_width(app,scale).min(wa.2);
    let new_h = preferred_height(app, scale, wa.3);
    let pos = win.outer_position().unwrap_or_default();
    let size = win.outer_size().unwrap_or_default();
    let margin = (18.0 * scale).round() as i32;
    let (mut nx, mut ny) = if app.state::<AppState>().orb_owner().as_deref() == Some(id) {
        (
            pos.x + size.width as i32 - new_w,
            pos.y + size.height as i32 - new_h,
        )
    } else {
        let number = id
            .strip_prefix("panel-")
            .and_then(|value| value.parse::<i32>().ok())
            .unwrap_or(2);
        let offset = ((number - 2).max(0) % 5) as f64 * 28.0;
        (
            wa.0 + wa.2 - new_w - margin - (offset * scale) as i32,
            wa.1 + wa.3 - new_h - margin - (offset * scale) as i32,
        )
    };
    nx = nx.clamp(wa.0, (wa.0 + wa.2 - new_w).max(wa.0));
    ny = ny.clamp(wa.1, (wa.1 + wa.3 - new_h).max(wa.1));

    win.set_size(PhysicalSize::new(new_w.max(280) as u32, new_h.max(1) as u32))
        .map_err(|e| e.to_string())?;
    win.set_position(PhysicalPosition::new(nx, ny))
        .map_err(|e| e.to_string())?;
    win.show().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    panel.expanded.store(true, Ordering::SeqCst);
    panel.touch();
    let _ = app.emit_to(&panel.label, "dsf-expanded", true);
    emit_directory(app);
    Ok(true)
}

fn collapse_panel_by_id(app: &AppHandle, id: &str) -> Result<bool, String> {
    let panel = app
        .state::<AppState>()
        .panel(id)
        .ok_or_else(|| "悬浮窗不存在".to_string())?;
    let win = app
        .get_webview_window(&panel.label)
        .ok_or_else(|| "主窗口不存在".to_string())?;
    if app.state::<AppState>().orb_owner().as_deref() == Some(id) {
        let scale = win.scale_factor().unwrap_or(1.0);
        let orb_w = (ORB_W * scale).round() as i32;
        let orb_h = (ORB_H * scale).round() as i32;
        let (nx, ny) = dock_orb_position(&win, current_work_rect(app, &win), orb_w, orb_h);
        win.set_size(PhysicalSize::new(orb_w as u32, orb_h as u32))
            .map_err(|e| e.to_string())?;
        win.set_position(PhysicalPosition::new(nx, ny))
            .map_err(|e| e.to_string())?;
        let mut prefs = load_prefs(app);
        prefs.x = Some(nx);
        prefs.y = Some(ny);
        prefs.first_run_done = true;
        save_prefs(app, &prefs);
    } else {
        win.hide().map_err(|e| e.to_string())?;
    }
    panel.expanded.store(false, Ordering::SeqCst);
    let _ = app.emit_to(&panel.label, "dsf-expanded", false);
    emit_directory(app);
    Ok(false)
}

#[tauri::command]
fn get_initial_state(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    let panel = panel_for(&app, &window)?;
    Ok(json!({
        "id": panel.id,
        "expanded": panel.expanded.load(Ordering::SeqCst),
        "page": panel.page.lock().unwrap().clone(),
        "directory": app.state::<AppState>().infos(),
    }))
}

#[tauri::command]
fn expand_window(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    expand_panel_by_id(&app, window.label())
}

#[tauri::command]
fn collapse_window(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    collapse_panel_by_id(&app, window.label())
}

#[tauri::command]
fn open_panel(app: AppHandle, id: String) -> Result<bool, String> {
    expand_panel_by_id(&app, &id)
}

#[tauri::command(async)]
fn create_panel(app: AppHandle, window: WebviewWindow) -> Result<String, String> {
    let result = create_panel_inner(app.clone(), window);
    if let Err(error) = &result {
        log_line(&app, &format!("create_panel failed: {error}"));
    }
    result
}

fn create_panel_inner(app: AppHandle, window: WebviewWindow) -> Result<String, String> {
    log_line(&app, "create_panel invoked");
    let number = app
        .state::<AppState>()
        .next_panel
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let id = format!("panel-{number}");
    let deepseek_label = format!("deepseek-{number}");
    let panel = app.state::<AppState>().insert(PanelState::new(
        id.clone(),
        deepseek_label.clone(),
        format!("新对话 {number}"),
        true,
    ));

    let main = tauri::WebviewWindowBuilder::new(
        &app,
        &id,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(format!("DeepSeek 悬浮助手 {number}"))
    .inner_size(PANEL_W, PANEL_H)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
    log_line(&app, &format!("panel window built: {id}"));
    track_panel_focus(&app, &main, panel.clone());

    let data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("webview2-deepseek");
    let _ = std::fs::create_dir_all(&data_dir);
    let url = url::Url::parse("https://chat.deepseek.com/").map_err(|e| e.to_string())?;
    let ds_win = tauri::WebviewWindowBuilder::new(
        &app,
        &deepseek_label,
        tauri::WebviewUrl::External(url),
    )
    .title("DeepSeek 后台连接")
    .inner_size(1200.0, 860.0)
    .min_inner_size(900.0, 620.0)
    .visible(false)
    .skip_taskbar(true)
    .data_directory(data_dir)
    .additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
    )
    .build()
    .map_err(|e| e.to_string())?;
    log_line(&app, &format!("deepseek window built: {deepseek_label}"));
    let w = ds_win.clone();
    ds_win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = w.hide();
        }
    });
    bridge::register_bridge(&app, panel.id.clone(), panel.deepseek_label.clone())?;
    log_line(&app, &format!("panel bridge registered: {id}"));
    start_adapter_injector(app.clone(), panel.deepseek_label.clone());
    // Position the hidden window on the source monitor before its first paint.
    let (wx, wy, ww, wh) = current_work_rect(&app, &window);
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let gap = (8.0 * scale).round() as i32;
    let height = preferred_height(&app, scale, wh);
    let width = preferred_width(&app, scale).min(ww);
    let size = PhysicalSize::new(width as u32, height as u32);
    let occupied: Vec<_> = app.state::<AppState>().infos().into_iter()
        .filter(|p| p.expanded && p.id != id)
        .filter_map(|p| app.get_webview_window(&p.id))
        .filter_map(|w| Some((w.outer_position().ok()?, w.outer_size().ok()?)))
        .collect();
    let y = pos.y.clamp(wy, (wy + wh - height).max(wy));
    let right = (wx + ww - width).max(wx);
    let step = width + gap;
    let x = (1..=ww / step + 1)
        .flat_map(|n| [pos.x + n * step, pos.x - n * step])
        .map(|x| x.clamp(wx, right))
        .min_by_key(|x| occupied.iter().map(|(p,s)| {
            let dx = (*x + width).min(p.x + s.width as i32) - (*x).max(p.x);
            let dy = (y + height).min(p.y + s.height as i32) - y.max(p.y);
            i64::from(dx.max(0)) * i64::from(dy.max(0))
        }).sum::<i64>())
        .unwrap_or(wx);
    main.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    main.set_size(size).map_err(|e| e.to_string())?;
    panel.expanded.store(true, Ordering::SeqCst);
    expand_panel_by_id(&app, &id)?;
    log_line(&app, &format!("panel created: {id}"));
    Ok(id)
}

#[tauri::command]
fn expand_all_panels(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if let Ok(panel) = panel_for(&app, &window) {
        panel.touch();
    }
    let infos = app.state::<AppState>().infos();
    if infos.is_empty() {
        return Ok(());
    }
    let (wx, wy, ww, wh) = current_work_rect(&app, &window);
    let scale = window.scale_factor().unwrap_or(1.0);
    let n = infos.len() as i32;
    let margin = (14.0 * scale).round() as i32;
    let gap = (12.0 * scale).round() as i32;
    let min_cell = (300.0 * scale).round() as i32;
    let cols = n.min(((ww - margin * 2 + gap) / (min_cell + gap)).max(1));
    let rows = (n + cols - 1) / cols;
    let pw = ((ww - margin * 2 - gap * (cols - 1)) / cols)
        .min(preferred_width(&app,scale))
        .max(240);
    let ph = ((wh - margin * 2 - gap * (rows - 1)) / rows)
        .min(preferred_height(&app, scale, wh))
        .max(360);

    for (index, info) in infos.iter().enumerate() {
        if let Some(panel) = app.state::<AppState>().panel(&info.id) {
            if let Some(win) = app.get_webview_window(&panel.label) {
                let col = index as i32 % cols;
                let row = index as i32 / cols;
                let total_row_w = pw * cols + gap * (cols - 1);
                let x = wx + ((ww - total_row_w) / 2).max(margin) + col * (pw + gap);
                let y = wy + margin + row * (ph + gap);
                win.set_size(PhysicalSize::new(pw as u32, ph as u32))
                    .map_err(|e| e.to_string())?;
                win.set_position(PhysicalPosition::new(x, y))
                    .map_err(|e| e.to_string())?;
                win.show().map_err(|e| e.to_string())?;
                panel.expanded.store(true, Ordering::SeqCst);
                let _ = app.emit_to(&panel.label, "dsf-expanded", true);
            }
        }
    }
    if let Some(first) = infos.first() {
        if let Some(win) = app.get_webview_window(&first.id) {
            let _ = win.set_focus();
        }
    }
    emit_directory(&app);
    Ok(())
}

#[tauri::command]
fn collapse_all_panels(app: AppHandle) -> Result<(), String> {
    let mut panels: Vec<_> = app
        .state::<AppState>()
        .panels
        .lock()
        .unwrap()
        .values()
        .cloned()
        .collect();
    let owner = app.state::<AppState>().orb_owner();
    panels.sort_by_key(|panel| owner.as_ref() != Some(&panel.id));

    for panel in panels {
        if panel.expanded.load(Ordering::SeqCst) {
            collapse_panel_by_id(&app, &panel.id)?;
        }
    }
    if let Some(main) = owner.and_then(|label| app.get_webview_window(&label)) {
        let _ = main.set_focus();
    }
    emit_directory(&app);
    Ok(())
}

#[tauri::command]
fn show_orb_directory(app: AppHandle, window: WebviewWindow, rows: Option<usize>) -> Result<(), String> {
    if app.state::<AppState>().orb_owner().as_deref() != Some(window.label()) {
        return Ok(());
    }
    let panel = panel_for(&app, &window)?;
    if panel.expanded.load(Ordering::SeqCst) {
        return Ok(());
    }
    let count = rows.unwrap_or_else(|| app.state::<AppState>().infos().len());
    if count <= 1 {
        return Ok(());
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let right = pos.x + size.width as i32;
    let bottom = pos.y + size.height as i32;
    let width = (DIRECTORY_W * scale).round() as i32;
    let logical_height = ORB_H + 64.0 + 46.0 * count as f64;
    let height = (logical_height.min(ORB_H + 400.0) * scale).round() as i32;
    window
        .set_size(PhysicalSize::new(width as u32, height as u32))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(right - width, bottom - height))
        .map_err(|e| e.to_string())?;
    let _ = app.emit_to(window.label(), "dsf-orb-directory", true);
    Ok(())
}

#[tauri::command]
fn hide_orb_directory(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if app.state::<AppState>().orb_owner().as_deref() != Some(window.label()) {
        return Ok(());
    }
    let panel = panel_for(&app, &window)?;
    if panel.expanded.load(Ordering::SeqCst) {
        return Ok(());
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let right = pos.x + size.width as i32;
    let bottom = pos.y + size.height as i32;
    let width = (ORB_W * scale).round() as i32;
    let height = (ORB_H * scale).round() as i32;
    window
        .set_size(PhysicalSize::new(width as u32, height as u32))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(right - width, bottom - height))
        .map_err(|e| e.to_string())?;
    let _ = app.emit_to(window.label(), "dsf-orb-directory", false);
    Ok(())
}

#[tauri::command]
fn update_panel_title(app: AppHandle, window: WebviewWindow, title: String) -> Result<(), String> {
    let panel = panel_for(&app, &window)?;
    let clean = title.trim().chars().take(40).collect::<String>();
    if !clean.is_empty() {
        let next_title = if clean == "新对话" {
            match panel.id.as_str() {
                "main" => "新对话 1".to_string(),
                id => id
                    .strip_prefix("panel-")
                    .map(|number| format!("新对话 {number}"))
                    .unwrap_or(clean),
            }
        } else {
            clean
        };
        *panel.title.lock().unwrap() = next_title;
        panel.touch();
        emit_directory(&app);
    }
    Ok(())
}

#[tauri::command]
fn show_deepseek(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let panel = panel_for(&app, &window)?;
    let win = app
        .get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 窗口尚未创建")?;
    let _ = win.unminimize();
    win.show().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
fn hide_deepseek(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let panel = panel_for(&app, &window)?;
    let win = app
        .get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 窗口尚未创建")?;
    win.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn chat_send(
    app: AppHandle,
    window: WebviewWindow,
    payload: SendPayload,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<String, String> {
    let panel = panel_for(&app, &window)?;
    {
        let page = panel.page.lock().unwrap();
        if page.adapter_version.is_empty() {
            return Err("DeepSeek 网页还在连接中，请稍候重试".into());
        }
        if !page.logged_in {
            return Err("请先登录 DeepSeek".into());
        }
    }
    let id = {
        let mut active = panel.active.lock().unwrap();
        if active.is_some() {
            return Err("上一轮回复还在进行中，请稍候".into());
        }
        let id = format!(
            "req-{}",
            app.state::<AppState>().seq.fetch_add(1, Ordering::SeqCst) + 1
        );
        *active = Some(ActiveRequest {
            id: id.clone(),
            file_path: payload.attachment_path.clone(),
            accepted: AtomicBool::new(false),
        });
        id
    };
    *panel.channel.lock().unwrap() = Some(on_event);
    panel.touch();
    emit_directory(&app);

    let msg = json!({
        "requestId": id,
        "text": payload.text,
        "deepThink": payload.deep_think,
        "smartSearch": payload.smart_search,
        "hasAttachment": payload.attachment_path.is_some(),
    });
    let js = format!("window.__DSF__ ? window.__DSF__.submit({}) : null;", msg);
    if let Some(win) = app.get_webview_window(&panel.deepseek_label) {
        if let Err(e) = win.eval(js) {
            *panel.active.lock().unwrap() = None;
            return Err(format!("无法调用 DeepSeek 页面：{e}"));
        }
    } else {
        *panel.active.lock().unwrap() = None;
        return Err("DeepSeek 网页窗口不存在".into());
    }
    let watch_panel = panel.clone();
    let watch_id = id.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        let timed_out = {
            let mut active = watch_panel.active.lock().unwrap();
            match active.as_ref() {
                Some(request) if request.id == watch_id && !request.accepted.load(Ordering::SeqCst) => {
                    *active = None;
                    true
                }
                _ => false,
            }
        };
        if timed_out {
            if let Some(channel) = watch_panel.channel.lock().unwrap().as_ref() {
                let _ = channel.send(json!({
                    "type": "error",
                    "requestId": watch_id,
                    "code": "adapter_unavailable",
                    "message": "DeepSeek 页面尚未响应，可能正在刷新，请重试"
                }));
            }
        }
    });
    log_line(&app, &format!("{} chat_send {id}", panel.id));
    Ok(id)
}

#[tauri::command]
fn set_mode(app: AppHandle, window: WebviewWindow, mode: String, value: bool) -> Result<(), String> {
    if mode != "deepThink" && mode != "smartSearch" {
        return Err("未知的模式按钮".into());
    }
    let panel = panel_for(&app, &window)?;
    let js = format!(
        "window.__DSF__ ? window.__DSF__.setMode({}, {}) : null;",
        serde_json::to_string(&mode).unwrap_or_else(|_| "\"\"".into()),
        value
    );
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval(js)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn stop_generation(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let panel = panel_for(&app, &window)?;
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval("window.__DSF__ ? window.__DSF__.stop() : null;")
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn new_chat(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let panel = panel_for(&app, &window)?;
    if panel.active.lock().unwrap().is_some() {
        return Err("请先等待当前回复结束或停止生成".into());
    }
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval("window.__DSF__ ? window.__DSF__.newChat() : null;")
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_conversations(app: AppHandle, window: WebviewWindow) -> Result<String, String> {
    let panel = panel_for(&app, &window)?;
    let token = format!(
        "c{}",
        app.state::<AppState>()
            .probe_token
            .fetch_add(1, Ordering::SeqCst)
            + 1
    );
    let js = format!(
        "window.__DSF__ ? window.__DSF__.listConversations({}) : null;",
        serde_json::to_string(&token).unwrap_or_else(|_| "\"\"".into())
    );
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval(js)
        .map_err(|e| e.to_string())?;
    Ok(token)
}

#[tauri::command]
fn open_conversation(app: AppHandle, window: WebviewWindow, href: String) -> Result<(), String> {
    if !href.starts_with("/a/chat/s/") {
        return Err("对话地址无效".into());
    }
    let panel = panel_for(&app, &window)?;
    if panel.active.lock().unwrap().is_some() {
        return Err("上一轮回复还在进行中，请先停止再切换对话".into());
    }
    let js = format!(
        "window.__DSF__ ? window.__DSF__.openConversation({}) : null;",
        serde_json::to_string(&href).unwrap_or_else(|_| "\"\"".into())
    );
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval(js)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn probe_page(app: AppHandle, window: WebviewWindow) -> Result<String, String> {
    let panel = panel_for(&app, &window)?;
    let token = format!(
        "p{}",
        app.state::<AppState>()
            .probe_token
            .fetch_add(1, Ordering::SeqCst)
            + 1
    );
    let js = format!(
        "window.__DSF__ ? window.__DSF__.probe({}) : null;",
        serde_json::to_string(&token).unwrap_or_else(|_| "\"p\"".into())
    );
    app.get_webview_window(&panel.deepseek_label)
        .ok_or("DeepSeek 网页窗口不存在")?
        .eval(js)
        .map_err(|e| e.to_string())?;
    Ok(token)
}

#[tauri::command]
async fn save_ip_sample(window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<bool,String> {
    panel_for(window.app_handle(), &window)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("示例数据无效".into()) };
    if bytes.len()>32*1024*1024 || !bytes.starts_with(b"PK\x03\x04") {return Err("示例包格式无效".into())}
    let Some(file) = rfd::AsyncFileDialog::new().set_parent(&window)
        .set_title("保存形象包").add_filter("ZIP", &["zip"])
        .set_file_name("Float-IP.zip").save_file().await else {return Ok(false)};
    if !file.path().extension().is_some_and(|ext|ext.eq_ignore_ascii_case("zip")) {
        return Err("请使用 .zip 文件名".into());
    }
    file.write(bytes).await.map_err(|e|e.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn export_chat_txt(window: WebviewWindow, text: String) -> Result<bool, String> {
    panel_for(window.app_handle(), &window)?;
    if text.trim().is_empty() { return Err("请选择消息".into()); }
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("导出对话")
        .add_filter("文本文档", &["txt"])
        .set_file_name("对话记录.txt")
        .save_file().await else { return Ok(false) };
    if !file.path().extension().is_some_and(|ext| ext.eq_ignore_ascii_case("txt")) {
        return Err("请使用 .txt 文件名".into());
    }
    let content = text.replace("\r\n", "\n").replace('\n', "\r\n");
    file.write(content.as_bytes()).await.map_err(|e| e.to_string())?;
    Ok(true)
}

const DOCUMENT_TYPES: &[&str] = &[
    "pdf", "doc", "docx", "ppt", "pptx", "txt", "md", "csv", "xlsx", "xls", "png", "jpg", "jpeg",
    "webp",
];

#[tauri::command]
async fn dropped_files(
    window: WebviewWindow,
    paths: Vec<String>,
    project: Option<String>,
) -> Result<Vec<String>, String> {
    panel_for(window.app_handle(), &window)?;
    tauri::async_runtime::spawn_blocking(move || validate_drop(paths, project))
        .await
        .map_err(|e| e.to_string())?
}

fn validate_drop(paths: Vec<String>, project: Option<String>) -> Result<Vec<String>, String> {
    use std::path::Path;
    if paths.is_empty() || paths.len() > 50 {
        return Err("请拖入 1 至 50 个文件".into());
    }
    if project.is_none() && paths.len() != 1 {
        return Err("普通对话一次只能添加一个附件".into());
    }
    let root = project
        .map(|p| std::fs::canonicalize(p).map_err(|_| "无法读取项目目录"))
        .transpose()?;
    paths
        .into_iter()
        .map(|file| {
            let p = Path::new(&file);
            if !p.is_absolute() || !p.is_file() {
                return Err("请拖入可读取的文件，不支持文件夹".into());
            }
            if let Some(root) = &root {
                let real = p.canonicalize().map_err(|_| "无法读取文件")?;
                let rel = real.strip_prefix(root).map_err(|_| {
                    format!(
                        "{} 不在当前项目内，请先移入项目",
                        p.file_name().unwrap_or_default().to_string_lossy()
                    )
                })?;
                return Ok(rel.to_string_lossy().replace('\\', "/"));
            }
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or_default();
            if !DOCUMENT_TYPES.iter().any(|t| ext.eq_ignore_ascii_case(t)) {
                return Err("格式不支持，请拖入 PDF、Office 文档、TXT、MD、CSV 或常用图片".into());
            }
            Ok(file)
        })
        .collect()
}

#[cfg(test)]
#[test]
fn validate_composer_files() {
    let dir = std::env::current_dir().unwrap();
    let src = dir.join("src");
    let root = Some(src.to_string_lossy().to_string());
    let file = src.join("lib.rs").to_string_lossy().to_string();
    assert!(validate_drop(vec![file.clone()], None).is_err());
    assert!(validate_drop(vec![src.to_string_lossy().to_string()], root.clone()).is_err());
    assert!(validate_drop(
        vec![dir.join("Cargo.toml").to_string_lossy().to_string()],
        root.clone()
    )
    .is_err());
    assert_eq!(
        validate_drop(
            vec![
                file.clone(),
                src.join("main.rs").to_string_lossy().to_string()
            ],
            root
        )
        .unwrap(),
        ["lib.rs", "main.rs"]
    );
    let pdf = std::env::temp_dir().join(format!("浮窗测试-{}.PDF", std::process::id()));
    std::fs::File::create_new(&pdf).unwrap();
    let name = pdf.to_string_lossy().to_string();
    let single = validate_drop(vec![name.clone()], None);
    let multi = validate_drop(vec![name.clone(), name.clone()], None);
    std::fs::remove_file(pdf).unwrap();
    assert_eq!(single.unwrap(), [name]);
    assert!(multi.is_err());
}

#[tauri::command]
fn pick_file(window: WebviewWindow) -> Result<Option<String>, String> {
    let dialog = rfd::FileDialog::new()
        .set_title("选择要发送给 DeepSeek 的文档")
        .add_filter(
            "支持的文档",
            DOCUMENT_TYPES,
        )
        .set_parent(&window);
    Ok(dialog.pick_file().map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "链接无效".to_string())?;
    match parsed.scheme() {
        "http" | "https" => open::that(parsed.as_str()).map_err(|e| e.to_string()),
        _ => Err("只允许打开 http/https 链接".into()),
    }
}

#[tauri::command]
fn close_panel(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    panel_for(&app, &window)?;
    window.close().map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn start_hotkey_listener(app: AppHandle) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    std::thread::spawn(move || {
        let hotkey_id = 1;
        let mods = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT;
        let mut reported_failure = false;
        loop {
            match unsafe { RegisterHotKey(None, hotkey_id, mods, 0x48) } {
                Ok(_) => break,
                Err(e) => {
                    if !reported_failure {
                        log_line(&app, &format!("hotkey Ctrl+Alt+H register failed, retrying: {e}"));
                        reported_failure = true;
                    }
                    std::thread::sleep(Duration::from_millis(1500));
                }
            }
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
                    let info = app_toggle.state::<AppState>().infos().into_iter().next();
                    let Some(info) = info else { return };
                    if info.expanded {
                        let _ = app_toggle.emit_to(&info.id, "dsf-collapse-start", ());
                        let app_later = app_toggle.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(150));
                            let app_call = app_later.clone();
                            let _ = app_later.run_on_main_thread(move || {
                                let _ = collapse_panel_by_id(&app_call, &info.id);
                            });
                        });
                    } else {
                        let _ = expand_panel_by_id(&app_toggle, &info.id);
                    }
                });
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn start_hotkey_listener(_app: AppHandle) {}

fn setup_windows(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let main = app.get_webview_window("main").ok_or("main window missing")?;
    if let Some(panel) = app.state::<AppState>().panel("main") {
        track_panel_focus(app, &main, panel);
    }
    let mut prefs = load_prefs(app);
    let first_run = !prefs.first_run_done;
    let scale = main.scale_factor().unwrap_or(1.0);
    let orb_w = (ORB_W * scale).round() as i32;
    let orb_h = (ORB_H * scale).round() as i32;
    let (x, y) = dock_orb_position(&main, primary_work_rect(app), orb_w, orb_h);
    let _ = main.set_size(PhysicalSize::new(orb_w as u32, orb_h as u32));
    let _ = main.set_position(PhysicalPosition::new(x, y));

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
    .title("DeepSeek 首次登录")
    .inner_size(1200.0, 860.0)
    .min_inner_size(900.0, 620.0)
    .visible(first_run)
    .skip_taskbar(true)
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
            bridge::register_bridge(app, "main".into(), "deepseek".into())?;
            start_adapter_injector(app.clone(), "deepseek".into());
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
    log_line(app, &format!("started: first_run={first_run} pos=({x},{y}) scale={scale}"));
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            agent::agent_call,
            get_initial_state,
            expand_window,
            collapse_window,
            resize_panel,
            open_panel,
            create_panel,
            expand_all_panels,
            collapse_all_panels,
            show_orb_directory,
            hide_orb_directory,
            update_panel_title,
            show_deepseek,
            hide_deepseek,
            chat_send,
            set_mode,
            stop_generation,
            new_chat,
            list_conversations,
            open_conversation,
            probe_page,
            save_ip_sample,
            export_chat_txt,
            dropped_files,
            pick_file,
            open_external,
            close_panel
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
