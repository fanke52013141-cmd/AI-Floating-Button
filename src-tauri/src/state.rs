use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;
use tauri::ipc::Channel;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageState {
    pub logged_in: bool,
    pub composer: bool,
    pub generating: bool,
    pub deep_think: Option<bool>,
    pub smart_search: Option<bool>,
    pub deep_think_found: bool,
    pub smart_search_found: bool,
    pub adapter_version: String,
    pub updated_at: u64,
}

impl Default for PageState {
    fn default() -> Self {
        Self {
            logged_in: false,
            composer: false,
            generating: false,
            deep_think: None,
            smart_search: None,
            deep_think_found: false,
            smart_search_found: false,
            adapter_version: String::new(),
            updated_at: 0,
        }
    }
}

pub struct ActiveRequest {
    pub id: String,
    pub file_path: Option<String>,
}

pub struct AppState {
    pub channel: Mutex<Option<Channel<serde_json::Value>>>,
    pub active: Mutex<Option<ActiveRequest>>,
    pub page: Mutex<PageState>,
    pub seq: AtomicU64,
    pub probe_token: AtomicU64,
    pub expanded: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            channel: Mutex::new(None),
            active: Mutex::new(None),
            page: Mutex::new(PageState::default()),
            seq: AtomicU64::new(0),
            probe_token: AtomicU64::new(0),
            expanded: AtomicBool::new(false),
        }
    }
}
