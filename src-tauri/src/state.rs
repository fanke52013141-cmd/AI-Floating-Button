use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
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
    pub page_id: String,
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
            page_id: String::new(),
            updated_at: 0,
        }
    }
}

pub struct ActiveRequest {
    pub id: String,
    pub file_path: Option<String>,
    pub accepted: AtomicBool,
}

pub struct PanelState {
    pub id: String,
    pub label: String,
    pub deepseek_label: String,
    pub channel: Mutex<Option<Channel<serde_json::Value>>>,
    pub active: Mutex<Option<ActiveRequest>>,
    pub page: Mutex<PageState>,
    pub expanded: AtomicBool,
    pub title: Mutex<String>,
    pub last_used: AtomicU64,
    pub needs_new_chat: AtomicBool,
}

impl PanelState {
    pub fn new(id: String, deepseek_label: String, title: String, needs_new_chat: bool) -> Self {
        Self {
            label: id.clone(),
            id,
            deepseek_label,
            channel: Mutex::new(None),
            active: Mutex::new(None),
            page: Mutex::new(PageState::default()),
            expanded: AtomicBool::new(false),
            title: Mutex::new(title),
            last_used: AtomicU64::new(now_ms()),
            needs_new_chat: AtomicBool::new(needs_new_chat),
        }
    }

    pub fn touch(&self) {
        self.last_used.store(now_ms(), Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelInfo {
    pub orb_owner: bool,
    pub id: String,
    pub title: String,
    pub expanded: bool,
    pub connected: bool,
    pub last_used: u64,
}

pub struct AppState {
    pub panels: Mutex<HashMap<String, Arc<PanelState>>>,
    pub seq: AtomicU64,
    pub probe_token: AtomicU64,
    pub next_panel: AtomicU64,
}

impl AppState {
    pub fn panel(&self, id: &str) -> Option<Arc<PanelState>> {
        self.panels.lock().unwrap().get(id).cloned()
    }

    pub fn insert(&self, panel: PanelState) -> Arc<PanelState> {
        let panel = Arc::new(panel);
        self.panels
            .lock()
            .unwrap()
            .insert(panel.id.clone(), panel.clone());
        panel
    }

    // The oldest surviving chat owns the single desktop orb, independently of focus.
    pub fn orb_owner(&self) -> Option<String> {
        self.panels.lock().unwrap().keys().min_by_key(|id| {
            id.strip_prefix("panel-").and_then(|n| n.parse::<u64>().ok()).unwrap_or(0)
        }).cloned()
    }

    pub fn infos(&self) -> Vec<PanelInfo> {
        let owner = self.orb_owner();
        let mut infos: Vec<_> = self
            .panels
            .lock()
            .unwrap()
            .values()
            .map(|panel| PanelInfo {
                orb_owner: owner.as_deref() == Some(panel.id.as_str()),
                id: panel.id.clone(),
                title: panel.title.lock().unwrap().clone(),
                expanded: panel.expanded.load(Ordering::SeqCst),
                connected: panel.page.lock().unwrap().logged_in,
                last_used: panel.last_used.load(Ordering::SeqCst),
            })
            .collect();
        infos.sort_by(|a, b| b.last_used.cmp(&a.last_used).then_with(|| a.id.cmp(&b.id)));
        infos
    }
}

impl Default for AppState {
    fn default() -> Self {
        let state = Self {
            panels: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            probe_token: AtomicU64::new(0),
            next_panel: AtomicU64::new(1),
        };
        state.insert(PanelState::new(
            "main".into(),
            "deepseek".into(),
            "新对话 1".into(),
            false,
        ));
        state
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}


#[cfg(test)]
mod panel_tests {
    use super::*;

    #[test]
    fn orb_passes_to_oldest_surviving_chat() {
        let state = AppState::default();
        for n in [10, 2, 3] {
            state.insert(PanelState::new(format!("panel-{n}"), format!("deepseek-{n}"), String::new(), false));
        }
        for id in ["main", "panel-2", "panel-3", "panel-10"] {
            assert_eq!(state.orb_owner().as_deref(), Some(id));
            assert_eq!(state.infos().iter().filter(|p| p.orb_owner).count(), 1);
            state.panels.lock().unwrap().remove(id);
        }
        assert!(state.orb_owner().is_none());
    }
}
