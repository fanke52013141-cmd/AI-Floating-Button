use super::*;

type Rect = (i32, i32, i32, i32);

fn fit((x, y): (i32, i32), edge: i8, (l, t, w, h): Rect, n: i32) -> (i32, i32) {
    let right = (l + w - n).max(l);
    (
        match edge {
            -1 => l,
            1 => right,
            _ => x.clamp(l, right),
        },
        y.clamp(t, (t + h - n).max(t)),
    )
}

fn release(pos: (i32, i32), wa: Rect, n: i32, threshold: i32) -> (i32, i32, i8) {
    let edge = if pos.0 <= wa.0 + threshold {
        -1
    } else if pos.0 + n >= wa.0 + wa.2 - threshold {
        1
    } else {
        0
    };
    let (x, y) = fit(pos, edge, wa, n);
    (x, y, edge)
}

pub(super) fn placement(app: &AppHandle, win: &WebviewWindow, p: &WindowPrefs) -> (i32, i32, i32) {
    let mut wa = current_work_rect(app, win);
    let mut scale = win.scale_factor().unwrap_or(1.);
    let saved = p.x.zip(p.y);
    if let Some((x, y)) = saved {
        if let Some(m) = app
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .find(|m| {
                let a = m.work_area();
                (a.position.x..a.position.x + a.size.width as i32).contains(&x)
                    && (a.position.y..a.position.y + a.size.height as i32).contains(&y)
            })
        {
            let a = m.work_area();
            wa = (
                a.position.x,
                a.position.y,
                a.size.width as i32,
                a.size.height as i32,
            );
            scale = m.scale_factor();
        }
    }
    let n = (ORB_W * scale).round() as i32;
    let margin = (18. * scale).round() as i32;
    let (x, y) = fit(
        saved.unwrap_or((wa.0 + wa.2 - n - margin, wa.1 + wa.3 - n - margin)),
        p.orb_edge,
        wa,
        n,
    );
    (x, y, n)
}

pub(super) fn restore(app: &AppHandle, win: &WebviewWindow) -> Result<(), String> {
    let prefs = load_prefs(app);
    let (x, y, n) = placement(app, win, &prefs);
    win.set_size(PhysicalSize::new(n as u32, n as u32))
        .map_err(|e| e.to_string())?;
    win.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    let _ = app.emit_to(win.label(), "dsf-orb-edge", prefs.orb_edge);
    Ok(())
}

#[tauri::command]
pub(crate) fn drag_orb(
    app: AppHandle,
    window: WebviewWindow,
    grab_x: f64,
    grab_y: f64,
) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    let panel = panel_for(&app, &window)?;
    if panel.expanded.load(Ordering::SeqCst)
        || app.state::<AppState>().orb_owner().as_deref() != Some(window.label())
    {
        return Ok(());
    }
    let (_, _, n) = placement(&app, &window, &load_prefs(&app));
    let scale = window.scale_factor().unwrap_or(1.);
    let _ = app.emit_to(window.label(), "dsf-orb-directory", false);
    window
        .set_size(PhysicalSize::new(n as u32, n as u32))
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        while !panel.expanded.load(Ordering::SeqCst) {
            let held = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 };
            let Ok(cursor) = window.cursor_position() else {
                break;
            };
            let pos = (
                (cursor.x - grab_x * scale).round() as i32,
                (cursor.y - grab_y * scale).round() as i32,
            );
            if !held {
                let mut wa = current_work_rect(&app, &window);
                let mut dpi = scale;
                if let Ok(Some(m)) = app.monitor_from_point(cursor.x, cursor.y) {
                    let a = m.work_area();
                    wa = (
                        a.position.x,
                        a.position.y,
                        a.size.width as i32,
                        a.size.height as i32,
                    );
                    dpi = m.scale_factor();
                }
                let size = (ORB_W * dpi).round() as i32;
                let (nx, ny, edge) = release(pos, wa, size, (8. * dpi).round() as i32);
                if panel.expanded.load(Ordering::SeqCst) {
                    break;
                }
                let mut p = load_prefs(&app);
                p.x = Some(nx);
                p.y = Some(ny);
                p.orb_edge = edge;
                save_prefs(&app, &p);
                let _ = restore(&app, &window);
                break;
            }
            if window
                .set_position(PhysicalPosition::new(pos.0, pos.1))
                .is_err()
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(12));
        }
    });
    Ok(())
}

#[test]
fn position_roundtrip() {
    let wa = (0, 0, 1920, 1040);
    assert_eq!(release((312, 215), wa, 112, 8), (312, 215, 0));
    assert_eq!(release((1803, 215), wa, 112, 8), (1808, 215, 1));
    assert_eq!(release((5, -10), wa, 112, 8), (0, 0, -1));
    assert_eq!(release((18, 995), wa, 112, 8), (18, 928, 0));
    assert_eq!(fit((1808, 215), 1, (-1600, 0, 1600, 900), 140), (-140, 215));
    assert_eq!(fit((-700, 900), 0, wa, 112), (0, 900));
}
