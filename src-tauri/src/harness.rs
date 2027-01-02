use super::*;
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
type R<T> = Result<T, String>;
const PLUGIN: &[u8] = include_bytes!("../../bridge/index.mjs");
const MARK: &str = "# DeepSeek Float Agent";
const VERSION: &str = env!("CARGO_PKG_VERSION");
static STATE: Mutex<State> = Mutex::new(State {
    exe: None,
    last_start: None,
    checked: None,
    status: "",
    version: String::new(),
    pending: false,
});
struct State {
    exe: Option<PathBuf>,
    last_start: Option<Instant>,
    checked: Option<Instant>,
    status: &'static str,
    version: String,
    pending: bool,
}
fn base(var: &str) -> R<PathBuf> {
    std::env::var_os(var)
        .map(PathBuf::from)
        .ok_or_else(|| format!("AG003 缺少 {var}"))
}
fn home() -> R<PathBuf> {
    Ok(base("LOCALAPPDATA")?
        .join("com.deepseek.float")
        .join("bridge"))
}
fn profile() -> R<PathBuf> {
    Ok(base("USERPROFILE")?.join(".dsh/profiles/desktop"))
}
fn io(e: std::io::Error) -> String {
    format!("AG012 无法读写连接组件或配置：{e}")
}
fn atomic(path: &Path, bytes: &[u8]) -> R<()> {
    use std::io::Write;
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(io)?;
    let result = (|| {
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result.map_err(io)
}
fn discover(s: &mut State, pick: Option<&Path>) -> R<PathBuf> {
    let dir = home()?;
    let cache = dir.join("location.txt");
    let result = std::process::Command::new(
        base("SystemRoot")?.join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    )
    .args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        include_str!("discover.ps1"),
    ])
    .env("DSF_CACHE", fs::read_to_string(&cache).unwrap_or_default())
    .env("DSF_PICK", pick.unwrap_or(Path::new("")))
    .creation_flags(0x08000000)
    .output()
    .map_err(|_| "AG001 系统无法运行安装检测")?;
    let info: Value = serde_json::from_slice(&result.stdout)
        .map_err(|_| "AG001 未找到 DeepSeek Harness，请安装或选择程序位置")?;
    let path = PathBuf::from(info["path"].as_str().ok_or("AG001 未识别安装目录")?);
    if !path.is_absolute() || !path.is_file() {
        return Err("AG001 程序位置无效".into());
    }
    fs::create_dir_all(&dir).map_err(io)?;
    if fs::read_to_string(&cache).ok().as_deref() != path.to_str() {
        atomic(&cache, path.to_string_lossy().as_bytes())?;
    }
    s.version = info["version"].as_str().unwrap_or_default().to_owned();
    s.exe = Some(path.clone());
    s.checked = None;
    Ok(path)
}
pub fn exe() -> R<PathBuf> {
    let mut s = STATE.lock().map_err(|_| "AG007 连接状态异常")?;
    if let Some(p) = &s.exe {
        if p.is_file() {
            return Ok(p.clone());
        }
    }
    discover(&mut s, None)
}
fn validate(text: &str) -> R<()> {
    if text
        .lines()
        .all(|l| l.trim().is_empty() || l.trim_start().starts_with('#'))
    {
        return Ok(());
    }
    let doc = serde_yaml::from_str::<serde_yaml::Value>(text)
        .map_err(|_| "AG005 配置格式无法识别，未覆盖原文件")?;
    if !doc.is_sequence() {
        return Err("AG005 配置不是补丁列表，未覆盖原文件".into());
    }
    Ok(())
}
// Edit only our own marked registration. Keep unrelated YAML, comments and tags byte-for-byte.
fn patch(old: &str, file: Option<&Path>) -> R<String> {
    validate(old)?;
    let nl = if old.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<_> = old.split_inclusive('\n').collect();
    let mut out = String::new();
    let mut i = 0;
    while i < lines.len() {
        if lines[i].trim_end() == MARK
            && lines
                .get(i + 1)
                .is_some_and(|l| l.trim_end() == "- insert:")
            && lines
                .get(i + 2)
                .is_some_and(|l| l.trim_end() == "    - id: float-agent")
            && lines.get(i + 3).is_some_and(|l| {
                l.starts_with("      name: '") && l.trim_end().ends_with("/index.mjs'")
            })
        {
            if lines
                .get(i + 4)
                .is_some_and(|l| l.starts_with(' ') && !l.trim().is_empty())
            {
                return Err("AG005 插件配置含有其他项目，已保留".into());
            }
            i += 4;
            continue;
        }
        out.push_str(lines[i]);
        i += 1;
    }
    if let Some(path) = file {
        if out.contains("float-agent") {
            return Err("AG005 已存在自定义 float-agent 配置，请检查注册项".into());
        }
        if out.trim() == "[]" {
            out.clear();
        }
        if !out.is_empty() && !out.ends_with('\n') {
            out.push_str(nl)
        }
        let name = path
            .to_string_lossy()
            .replace('\\', "/")
            .replace('\'', "''");
        out.push_str(&format!(
            "{MARK}{nl}- insert:{nl}    - id: float-agent{nl}      name: '{name}'{nl}"
        ));
    }
    validate(&out)?;
    Ok(out)
}
fn deploy(dir: &Path, prof: &Path, remove: bool) -> R<bool> {
    let config = prof.join("cordis.patch.yml");
    if !prof.join("cordis.yml").is_file() && !config.is_file() {
        return Err("AG003 等待 Harness 初始化桌面配置，请完成首次启动".into());
    }
    let path = dir.join("index.mjs");
    if config.is_symlink() || path.is_symlink() {
        return Err("AG005 自定义链接配置需手动确认".into());
    }
    let old = match fs::read_to_string(&config) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(io(e)),
    };
    let next = patch(&old, (!remove).then_some(path.as_path()))?;
    let update = !remove && fs::read(&path).ok().as_deref() != Some(PLUGIN);
    if next == old && !update {
        return Ok(false);
    }
    let backups = dir.join("backups");
    fs::create_dir_all(&backups).map_err(io)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let backup = backups.join(stamp.to_string());
    fs::create_dir(&backup).map_err(io)?;
    fs::write(backup.join("before.yml"), &old).map_err(io)?;
    fs::write(backup.join("after.yml"), &next).map_err(io)?;
    if path.exists() {
        fs::copy(&path, backup.join("previous.mjs")).map_err(io)?;
    }
    if update {
        atomic(&path, PLUGIN)?;
    }
    if next != old {
        let changed = match fs::read_to_string(&config) {
            Ok(current) => current != old,
            Err(e) => e.kind() != std::io::ErrorKind::NotFound || !old.is_empty(),
        };
        let write = if changed {
            Err("AG005 配置已被修改，稍后重试".into())
        } else {
            atomic(&config, next.as_bytes())
        };
        if let Err(e) = write {
            if update {
                if let Ok(bytes) = fs::read(backup.join("previous.mjs")) {
                    atomic(&path, &bytes)?
                } else {
                    let _ = fs::remove_file(&path);
                }
            }
            return Err(e);
        }
    }
    let mut entries: Vec<_> = fs::read_dir(backups)
        .map_err(io)?
        .flatten()
        .filter(|e| {
            e.file_name().to_string_lossy().parse::<u128>().is_ok()
                && e.file_type().is_ok_and(|f| f.is_dir())
        })
        .map(|e| e.path())
        .collect();
    entries.sort();
    for item in entries.iter().rev().skip(5) {
        for f in ["before.yml", "after.yml", "previous.mjs"] {
            let _ = fs::remove_file(item.join(f));
        }
        let _ = fs::remove_dir(item);
    }
    Ok(true)
}
fn running() -> R<bool> {
    let out = std::process::Command::new(base("SystemRoot")?.join("System32/tasklist.exe"))
        .args([
            "/FI",
            "IMAGENAME eq DeepSeek Harness.exe",
            "/FO",
            "CSV",
            "/NH",
        ])
        .creation_flags(0x08000000)
        .output()
        .map_err(io)?;
    if !out.status.success() {
        return Err("AG002 无法确定 Harness 运行状态".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .to_ascii_lowercase()
        .contains("deepseek harness.exe"))
}
pub fn prepare(app: &AppHandle, pick: Option<&Path>, repair: bool) -> R<()> {
    let mut s = STATE.lock().map_err(|_| "AG007 连接状态异常")?;
    if repair {
        s.exe = None;
    }
    if repair || pick.is_some() || s.exe.as_ref().is_none_or(|p| !p.is_file()) {
        discover(&mut s, pick)?;
    }
    if s.checked.is_some_and(|t| t.elapsed().as_secs() < 15) {
        return Ok(());
    }
    let result = deploy(&home()?, &profile()?, false);
    if let Err(e) = &result {
        if !e.starts_with("AG003") {
            return Err(e.clone());
        }
    }
    if result == Ok(true) {
        s.pending = true;
        log_line(app, "agent: installed managed plugin + registration");
    }
    if s.last_start.is_none_or(|i| i.elapsed().as_secs() >= 30) && !running()? {
        std::process::Command::new(s.exe.as_ref().unwrap())
            .spawn()
            .map_err(|_| "AG002 无法启动 Harness")?;
        s.last_start = Some(Instant::now());
        s.pending = false;
        log_line(app, "agent: started Harness");
    }
    result?;
    s.checked = Some(Instant::now());
    Ok(())
}
// An already running Harness can keep the previous plugin until its next normal restart.
fn connection_state(result: &R<Value>, pending: bool) -> &'static str {
    match result {
        Ok(v) if v["protocolVersion"].as_u64().unwrap_or(0) > 2 => "incompatible",
        Ok(v) if v["agentSettings"] == true && v["projects"].is_array() && v["rows"].is_array() => {
            match v.get("protocolVersion") {
                Some(protocol) if protocol == 2 => "ready",
                None => "legacy",
                _ => "incompatible",
            }
        }
        Ok(_) => "reload",
        Err(e) if pending && e.starts_with("未连接") => "reload",
        Err(_) => "offline",
    }
}

#[test]
fn bridge_compatibility() {
    let mut v = json!({"agentSettings":true,"projects":[],"rows":[]});
    assert_eq!(connection_state(&Ok(v.clone()), true), "legacy");
    v["protocolVersion"] = json!(2);
    v["pluginVersion"] = json!("0.3.1");
    assert_eq!(connection_state(&Ok(v.clone()), false), "ready");
    v["protocolVersion"] = json!(3);
    assert_eq!(connection_state(&Ok(v), true), "incompatible");
    assert_eq!(connection_state(&Ok(json!({})), false), "reload");
    assert_eq!(connection_state(&Err("RPC error".into()), true), "offline");
}

pub fn status(app: &AppHandle, result: &R<Value>) -> R<()> {
    let mut s = STATE.lock().map_err(|_| "AG007 连接状态异常")?;
    let state = connection_state(result, s.pending);
    if s.status != state {
        log_line(app, &format!("agent: {state}"));
        s.status = state;
    }
    if matches!(state, "ready" | "legacy") {
        s.pending = false;
        return Ok(());
    }
    if state == "incompatible" {
        return Err("AG009 插件协议不兼容，请更新 Float".into());
    }
    if state == "reload" {
        s.checked = None;
        return Err(
            "AG006 请先保存任务，从系统托盘退出 Harness。浮窗将自动启动并重新连接。".into(),
        );
    }
    if s.last_start.is_none_or(|i| i.elapsed().as_secs() > 5) {
        s.checked = None;
    }
    Ok(())
}
pub fn diagnostics() -> R<Value> {
    let s = STATE.lock().map_err(|_| "AG007 连接状态异常")?;
    Ok(
        json!({"float":VERSION,"harness":s.version,"status":s.status,"plugin":fs::read(home()?.join("index.mjs")).ok().as_deref()==Some(PLUGIN),"profile":profile()?.join("cordis.patch.yml").exists()}),
    )
}
pub fn detach() -> R<()> {
    let dir = home()?;
    if !dir.exists() {
        return Ok(());
    }
    if profile()?.join("cordis.patch.yml").is_file() {
        deploy(&dir, &profile()?, true)?;
    }
    let grants = dir.join("grants.json");
    if grants.is_file() {
        fs::remove_file(grants).map_err(io)?;
    }
    if fs::read(dir.join("index.mjs")).ok().as_deref() == Some(PLUGIN) {
        fs::remove_file(dir.join("index.mjs")).map_err(io)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actual_format_read_only() {
        let Ok(old) = fs::read_to_string(profile().unwrap().join("cordis.patch.yml")) else {
            return;
        };
        let path = home().unwrap().join("index.mjs");
        let next = patch(&old, Some(&path)).unwrap();
        assert_eq!(patch(&next, Some(&path)).unwrap(), next);
    }
    #[test]
    fn registration_edges() {
        let path = Path::new("D:/test/index.mjs");
        let single = patch("[]", Some(path)).unwrap();
        assert_eq!(
            patch(&format!("{single}{single}"), Some(path)).unwrap(),
            single
        );
        assert!(patch("- id: float-agent\n  name: custom", Some(path)).is_err());
        assert!(patch("key: 1", Some(path)).is_err());
    }
    #[test]
    fn isolated() {
        let dir = std::env::temp_dir().join(format!(
            "浮窗 QA '{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let prof = dir.join("desktop");
        fs::create_dir_all(&prof).unwrap();
        let cfg = prof.join("cordis.patch.yml");
        let old = "# 保留\r\n- id: other\r\n";
        fs::write(&cfg, old).unwrap();
        let dest = dir.join("bridge");
        assert!(deploy(&dest, &prof, false).unwrap());
        assert!(!deploy(&dest, &prof, false).unwrap());
        let next = fs::read_to_string(&cfg).unwrap();
        assert!(next.starts_with(old));
        assert!(next.contains("QA ''"));
        fs::write(dest.join("index.mjs"), "bad").unwrap();
        assert!(deploy(&dest, &prof, false).unwrap());
        assert_eq!(fs::read(dest.join("index.mjs")).unwrap(), PLUGIN);
        assert!(deploy(&dest, &prof, true).unwrap());
        assert_eq!(fs::read_to_string(&cfg).unwrap(), old);
        fs::write(&cfg, "[invalid").unwrap();
        assert!(deploy(&dest, &prof, false).is_err());
        assert_eq!(fs::read_to_string(&cfg).unwrap(), "[invalid");
        fs::remove_dir_all(dir).unwrap();
    }
}
