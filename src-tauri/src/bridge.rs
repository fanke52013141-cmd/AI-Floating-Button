use crate::state::{AppState, PageState};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Controller, ICoreWebView2WebMessageReceivedEventArgs,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, WebMessageReceivedEventHandler};
use windows::Win32::System::Com::CoTaskMemFree;
use windows_core::{HSTRING, PWSTR};

const PREFIX: &str = "__DSF__";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn log_line(app: &AppHandle, line: &str) {
    // Structural logs only. Never log user text or file contents.
    let Ok(dir) = app.path().app_local_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("dsf.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = writeln!(f, "[{}] {}", now_ms(), line);
    }
}

/// Register the WebView2 message bridge on the DeepSeek window.
/// The handler captures the CoreWebView2 so it can invoke CDP on the UI thread
/// when the page asks for a file to be injected into its file input.
pub fn register_bridge(app: &AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window("deepseek") else {
        return Err("deepseek window not found".into());
    };
    let app_handle = app.clone();
    let _ = win.with_webview(move |webview: tauri::webview::PlatformWebview| {
        let controller: ICoreWebView2Controller = webview.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(c) => c,
            Err(e) => {
                log_line(&app_handle, &format!("bridge: CoreWebView2 failed: {e}"));
                return;
            }
        };
        let app_in_cb = app_handle.clone();
        let core_in_cb = core.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(
            move |_sender: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2WebMessageReceivedEventArgs>| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut pw = PWSTR::null();
                // Our adapter always posts a string. Non-string messages are
                // wry/Tauri internal IPC traffic and are ignored.
                if unsafe { args.TryGetWebMessageAsString(&mut pw) }.is_ok() {
                    if !pw.is_null() {
                        let raw = unsafe { pw.to_string() }.unwrap_or_default();
                        unsafe {
                            CoTaskMemFree(Some(pw.0 as *const core::ffi::c_void));
                        }
                        if raw.starts_with(PREFIX) {
                            handle_page_message(&app_in_cb, &core_in_cb, &raw);
                        }
                    }
                }
                Ok(())
            },
        ));
        let mut token: i64 = 0;
        if let Err(e) = unsafe { core.add_WebMessageReceived(&handler, &mut token) } {
            log_line(&app_handle, &format!("bridge: add_WebMessageReceived failed: {e}"));
        } else {
            log_line(&app_handle, "bridge: WebMessageReceived registered");
        }
    });
    Ok(())
}

fn emit_page_state(app: &AppHandle, page: &PageState) {
    let _ = app.emit_to("main", "dsf-page-state", page.clone());
}

fn update_page_state(app: &AppHandle, next: PageState, force_emit: bool) -> bool {
    let state = app.state::<AppState>();
    let mut guard = state.page.lock().unwrap();
    let same = guard.logged_in == next.logged_in
        && guard.composer == next.composer
        && guard.generating == next.generating
        && guard.deep_think == next.deep_think
        && guard.smart_search == next.smart_search
        && guard.deep_think_found == next.deep_think_found
        && guard.smart_search_found == next.smart_search_found
        && guard.adapter_version == next.adapter_version;
    let changed = !same || force_emit;
    *guard = next.clone();
    drop(guard);
    if changed {
        emit_page_state(app, &next);
    }
    changed
}

fn forward(app: &AppHandle, evt: Value) {
    let state = app.state::<AppState>();
    let guard = state.channel.lock().unwrap();
    if let Some(ch) = guard.as_ref() {
        let _ = ch.send(evt);
    }
}

fn active_matches(app: &AppHandle, id: &str) -> bool {
    let state = app.state::<AppState>();
    let guard = state.active.lock().unwrap();
    guard.as_ref().map(|a| a.id == id).unwrap_or(false)
}

fn clear_active_if(app: &AppHandle, id: &str) -> bool {
    let state = app.state::<AppState>();
    let mut guard = state.active.lock().unwrap();
    if guard.as_ref().map(|a| a.id == id).unwrap_or(false) {
        *guard = None;
        true
    } else {
        false
    }
}

fn eval_on_page(app: &AppHandle, js: &str) {
    if let Some(win) = app.get_webview_window("deepseek") {
        if let Err(e) = win.eval(js.to_string()) {
            log_line(app, &format!("eval on deepseek failed: {e}"));
        }
    }
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

fn handle_page_message(app: &AppHandle, core: &ICoreWebView2, raw: &str) {
    let Some(body) = raw.strip_prefix(PREFIX) else {
        return;
    };
    let Ok(msg) = serde_json::from_str::<Value>(body) else {
        return;
    };
    let kind = msg.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let rid = msg
        .get("requestId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    match kind {
        "hello" => {
            let ver = msg.get("version").and_then(|v| v.as_str()).unwrap_or("");
            log_line(app, &format!("adapter hello v{ver}"));
        }
        "health" => {
            let page = PageState {
                logged_in: msg.get("loggedIn").and_then(|v| v.as_bool()).unwrap_or(false),
                composer: msg.get("composer").and_then(|v| v.as_bool()).unwrap_or(false),
                generating: msg.get("generating").and_then(|v| v.as_bool()).unwrap_or(false),
                deep_think: msg.get("deepThink").and_then(|v| v.as_bool()),
                smart_search: msg.get("smartSearch").and_then(|v| v.as_bool()),
                deep_think_found: msg.get("deepThinkFound").and_then(|v| v.as_bool()).unwrap_or(false),
                smart_search_found: msg.get("smartSearchFound").and_then(|v| v.as_bool()).unwrap_or(false),
                adapter_version: msg.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                updated_at: now_ms(),
            };
            update_page_state(app, page, false);
        }
        "mode_pending" => { /* the UI already shows a pending state */ }
        "mode_state" => {
            let page = {
                let state = app.state::<AppState>();
                let mut guard = state.page.lock().unwrap();
                guard.deep_think = msg.get("deepThink").and_then(|v| v.as_bool());
                guard.smart_search = msg.get("smartSearch").and_then(|v| v.as_bool());
                guard.deep_think_found = msg.get("deepThinkFound").and_then(|v| v.as_bool()).unwrap_or(guard.deep_think_found);
                guard.smart_search_found = msg.get("smartSearchFound").and_then(|v| v.as_bool()).unwrap_or(guard.smart_search_found);
                guard.updated_at = now_ms();
                guard.clone()
            };
            emit_page_state(app, &page);
        }
        "toast" => {
            let level = msg.get("level").and_then(|v| v.as_str()).unwrap_or("info");
            let message = msg.get("message").and_then(|v| v.as_str()).unwrap_or("");
            let _ = app.emit_to("main", "dsf-toast", json!({"level": level, "message": message}));
        }
        "need_files" => {
            let file_path = {
                let state = app.state::<AppState>();
                let guard = state.active.lock().unwrap();
                guard
                    .as_ref()
                    .filter(|a| a.id == rid)
                    .and_then(|a| a.file_path.clone())
            };
            match file_path {
                Some(path) => {
                    log_line(app, &format!("need_files {rid}: starting CDP injection"));
                    cdp_upload_file(core.clone(), app.clone(), rid, path);
                }
                None => {
                    fail_request(app, core, &rid, "internal_no_file", "内部状态缺少附件路径，请重试");
                }
            }
        }
        "accepted" => {
            if active_matches(app, &rid) {
                forward(app, json!({"type": "accepted", "requestId": rid}));
            }
        }
        "phase" => {
            if active_matches(app, &rid) {
                let phase = msg.get("phase").and_then(|v| v.as_str()).unwrap_or("");
                forward(app, json!({"type": "phase", "requestId": rid, "phase": phase}));
            }
        }
        "delta" => {
            if active_matches(app, &rid) {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    forward(app, json!({"type": "delta", "requestId": rid, "text": text}));
                }
            }
        }
        "replace" => {
            if active_matches(app, &rid) {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                forward(app, json!({"type": "replace", "requestId": rid, "text": text}));
            }
        }
        "thinking" => {
            if active_matches(app, &rid) {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    forward(app, json!({"type": "thinking", "requestId": rid, "text": text}));
                }
            }
        }
        "thinking_replace" => {
            if active_matches(app, &rid) {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                forward(app, json!({"type": "thinkingReplace", "requestId": rid, "text": text}));
            }
        }
        "attachment" => {
            if active_matches(app, &rid) {
                let state_str = msg.get("state").and_then(|v| v.as_str()).unwrap_or("");
                let detail = msg.get("detail").and_then(|v| v.as_str()).unwrap_or("");
                forward(app, json!({"type": "attachment", "requestId": rid, "state": state_str, "detail": detail}));
            }
        }
        "sent" => {
            if active_matches(app, &rid) {
                forward(app, json!({"type": "sent", "requestId": rid}));
            }
        }
        "stop_requested" => {
            if active_matches(app, &rid) {
                let clicked = msg.get("clicked").and_then(|v| v.as_bool()).unwrap_or(false);
                forward(app, json!({"type": "stopRequested", "requestId": rid, "clicked": clicked}));
            }
        }
        "done" => {
            if active_matches(app, &rid) {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let html = msg.get("html").and_then(|v| v.as_str()).unwrap_or("");
                let stopped = msg.get("stopped").and_then(|v| v.as_bool()).unwrap_or(false);
                forward(
                    app,
                    json!({"type": "done", "requestId": rid, "text": text, "html": html, "stopped": stopped}),
                );
                clear_active_if(app, &rid);
                log_line(app, &format!("done {rid}: text_len={} html_len={}", text.len(), html.len()));
            }
        }
        "error" => {
            if active_matches(app, &rid) {
                let code = msg.get("code").and_then(|v| v.as_str()).unwrap_or("adapter_error");
                let message = msg.get("message").and_then(|v| v.as_str()).unwrap_or("DeepSeek 网页操作失败");
                forward(app, json!({"type": "error", "requestId": rid, "code": code, "message": message}));
                clear_active_if(app, &rid);
                log_line(app, &format!("error {rid}: {code}"));
            }
        }
        "probe" => {
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            let token = msg.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if let Ok(dir) = app.path().app_local_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                let _ = std::fs::write(dir.join("probe.json"), serde_json::to_string_pretty(&data).unwrap_or_default());
            }
            let _ = app.emit_to("main", "dsf-probe", json!({"token": token, "data": data}));
        }
        "new_chat_result" => {
            let ok = msg.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let message = msg.get("message").and_then(|v| v.as_str()).unwrap_or("");
            let _ = app.emit_to("main", "dsf-new-chat-result", json!({"ok": ok, "message": message}));
        }
        "conversations" => {
            let token = msg.get("token").and_then(|v| v.as_str()).unwrap_or("");
            let items = msg.get("items").cloned().unwrap_or(json!([]));
            let _ = app.emit_to("main", "dsf-conversations", json!({"token": token, "items": items}));
        }
        "conversation_opened" => {
            let ok = msg.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let message = msg.get("message").and_then(|v| v.as_str()).unwrap_or("");
            let href = msg.get("href").and_then(|v| v.as_str()).unwrap_or("");
            let messages = msg.get("messages").cloned().unwrap_or(json!([]));
            let _ = app.emit_to(
                "main",
                "dsf-conversation-opened",
                json!({"ok": ok, "message": message, "href": href, "messages": messages}),
            );
        }
        _ => {}
    }
}

/// Notify the panel and tell the adapter to clear its pending upload state.
fn fail_request(app: &AppHandle, core: &ICoreWebView2, request_id: &str, code: &str, message: &str) {
    if active_matches(app, request_id) {
        forward(
            app,
            json!({"type": "error", "requestId": request_id, "code": code, "message": message}),
        );
        clear_active_if(app, request_id);
    }
    let js = format!(
        "window.__DSF__ && window.__DSF__.filesFailed({}, {})",
        js_str(request_id),
        js_str(message)
    );
    let _ = core;
    eval_on_page(app, &js);
    log_line(app, &format!("fail_request {request_id}: {code}"));
}

fn cdp_call<F>(core: &ICoreWebView2, method: &str, params: &str, cb: F)
where
    F: FnOnce(Result<Value, String>) + 'static,
{
    let method_h = HSTRING::from(method);
    let params_h = HSTRING::from(params);
    let slot = Rc::new(RefCell::new(Some(cb)));
    let slot_cb = slot.clone();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        move |hr, json: String| {
            if let Some(cb) = slot_cb.borrow_mut().take() {
                let outcome = match hr {
                    Ok(()) => serde_json::from_str::<Value>(&json).map_err(|e| e.to_string()),
                    Err(e) => Err(format!("{e}")),
                };
                cb(outcome);
            }
            Ok(())
        },
    ));
    let res = unsafe { core.CallDevToolsProtocolMethod(&method_h, &params_h, &handler) };
    if let Err(e) = res {
        if let Some(cb) = slot.borrow_mut().take() {
            cb(Err(format!("CDP call failed: {e}")));
        }
    }
}

fn cdp_upload_file(core: ICoreWebView2, app: AppHandle, request_id: String, path: String) {
    let core1 = core.clone();
    let app1 = app.clone();
    let rid1 = request_id.clone();
    let path1 = path.clone();
    cdp_call(
        &core,
        "DOM.getDocument",
        r#"{"depth":0,"pierce":false}"#,
        move |res| {
            let root = res
                .as_ref()
                .ok()
                .and_then(|v| v.pointer("/root/nodeId").and_then(|n| n.as_i64()));
            let Some(root) = root else {
                fail_request(&app1, &core1, &rid1, "cdp_document_failed", "未能读取 DeepSeek 页面结构");
                return;
            };
            let params = json!({
                "nodeId": root,
                "selector": r#"[data-dsf-file-input="1"]"#
            })
            .to_string();
            let core2 = core1.clone();
            let app2 = app1.clone();
            let rid2 = rid1.clone();
            let path2 = path1.clone();
            cdp_call(&core1, "DOM.querySelector", &params, move |res2| {
                let node_id = res2
                    .as_ref()
                    .ok()
                    .and_then(|v| v.get("nodeId").and_then(|n| n.as_i64()))
                    .unwrap_or(0);
                if node_id == 0 {
                    fail_request(&app2, &core2, &rid2, "cdp_input_missing", "未找到网页文件输入控件，可能需要更新适配层");
                    return;
                }
                let params3 = json!({ "files": [path2.clone()], "nodeId": node_id }).to_string();
                let core3 = core2.clone();
                let app3 = app2.clone();
                let rid3 = rid2.clone();
                let path3 = path2.clone();
                cdp_call(&core2, "DOM.setFileInputFiles", &params3, move |res3| {
                    match res3 {
                        Ok(_) => {
                            log_line(&app3, &format!("cdp setFileInputFiles ok {rid3}"));
                            let js = format!(
                                "window.__DSF__ && window.__DSF__.filesInjected({}, {})",
                                js_str(&rid3),
                                js_str(&path3)
                            );
                            eval_on_page(&app3, &js);
                        }
                        Err(e) => {
                            fail_request(&app3, &core3, &rid3, "cdp_set_files_failed", &format!("网页文件注入失败：{e}"));
                        }
                    }
                });
            });
        },
    );
}

pub fn set_channel(app: &AppHandle, channel: tauri::ipc::Channel<Value>) {
    let state = app.state::<AppState>();
    let mut guard = state.channel.lock().unwrap();
    *guard = Some(channel);
}

pub fn mark_expanded(app: &AppHandle, expanded: bool) {
    let state = app.state::<AppState>();
    state.expanded.store(expanded, Ordering::SeqCst);
}
