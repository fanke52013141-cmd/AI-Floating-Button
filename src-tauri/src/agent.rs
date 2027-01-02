use super::*;
use std::{fs,io::{Read,Write},path::PathBuf};
fn rpc(mut q:Value)->Result<Value,String>{
 let dir=PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("找不到本地目录")?).join("com.deepseek.float");
 let mut candidates=vec![];
 for e in fs::read_dir(dir).map_err(|_|"请先启动 Harness")?.flatten(){
  let p=e.path();
  let Some(id)=p.file_stem().and_then(|n|n.to_str()).and_then(|n|n.strip_prefix("agent-")).and_then(|n|n.parse::<u32>().ok()) else{continue};
  let Some(info)=fs::read(&p).ok().and_then(|d|serde_json::from_slice::<Value>(&d).ok()) else{continue};
  let Some(name)=info["pipe"].as_str() else{continue};
  if !name.starts_with("dsf-")||!name.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'){continue}
  let Ok(f)=fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\{}",name)) else {continue};
  use std::os::windows::io::AsRawHandle;
  extern "system" {fn GetNamedPipeServerProcessId(h:*mut std::ffi::c_void,p:*mut u32)->i32;}
  let mut pid=0;
  if unsafe{GetNamedPipeServerProcessId(f.as_raw_handle(),&mut pid)}==0||pid!=id{continue}
  extern "system" {
    fn OpenProcess(access:u32, inherit:i32, pid:u32)->*mut std::ffi::c_void;
    fn QueryFullProcessImageNameW(h:*mut std::ffi::c_void,flags:u32,name:*mut u16,size:*mut u32)->i32;
    fn CloseHandle(h:*mut std::ffi::c_void)->i32;
  }
  let mut buf=[0u16;2048];
  let mut size=buf.len() as u32;
  unsafe{
   let proc=OpenProcess(0x1000,0,pid);
   if proc.is_null(){continue}
   let ok=QueryFullProcessImageNameW(proc,0,buf.as_mut_ptr(),&mut size);
   CloseHandle(proc);
   if ok==0||!String::from_utf16_lossy(&buf[..size as usize]).eq_ignore_ascii_case(&harness::exe()?.to_string_lossy()){continue}
  }
  candidates.push((f,info));
 }
 if candidates.len()>1{return Err("检测到多个 Harness 实例，请只保留目标实例".into())}
 let (mut f,info)=candidates.pop().ok_or("未连接。请启动已启用 Float 插件的 Harness，然后重试。")?;
 q["nonce"]=info["nonce"].clone();
 writeln!(f,"{}",q).map_err(|_|"连接中断，请核对原端记录")?;
 let mut raw=vec![];
 if let Err(e)=f.take(16*1024*1024).read_to_end(&mut raw){if e.kind()!=std::io::ErrorKind::BrokenPipe{return Err(e.to_string())}}
 let mut res:Value=serde_json::from_slice(&raw).map_err(|_|"未收到完整回执，请核对原端记录")?;
 if res["ok"]==true {Ok(res["value"].take())}else{Err(res["error"].as_str().unwrap_or("Harness 请求失败").into())}
}
fn connect(app:&AppHandle,repair:bool)->Result<Value,String>{
 if let Err(message)=harness::prepare(app,None,repair){
  log_line(app,&format!("agent: setup {}",message.split_whitespace().next().unwrap_or("failed")));
  return Err(message)
 }
 let result=rpc(json!({"op":"list"}));
 harness::status(app,&result)?;
 result
}
#[tauri::command]
pub async fn agent_call(app:AppHandle,window:WebviewWindow,mut q:Value)->Result<Value,String>{
 super::panel_for(&app,&window)?;
 if !matches!(window.url().map_err(|e|e.to_string())?.host_str(),Some("tauri.localhost"|"127.0.0.1")){return Err("请在 Float 中操作".into())}
 match q["op"].as_str(){
  Some("connect"|"repair")=>{
   let repair=q["op"]=="repair";
   return tauri::async_runtime::spawn_blocking(move||connect(&app,repair)).await.map_err(|e|e.to_string())?
  }
  Some("diagnostics")=>return harness::diagnostics(),
  Some("pickHarness")=>{
   let Some(p)=rfd::FileDialog::new().set_parent(&window).set_title("选择 DeepSeek Harness.exe").add_filter("应用程序",&["exe"]).pick_file() else{return Ok(Value::Null)};
   return tauri::async_runtime::spawn_blocking(move||harness::prepare(&app,Some(&p),true).map(|_|Value::Null)).await.map_err(|e|e.to_string())?
  }
  Some("launch")=>{std::process::Command::new(harness::exe()?).spawn().map_err(|e|e.to_string())?;return Ok(Value::Null)}
  Some("add")=>{
   let Some(path)=rfd::FileDialog::new().set_parent(&window).set_title("选择或新建要加入 Harness 的项目文件夹").pick_folder() else{return Ok(Value::Null)};
   q=json!({"op":"add","path":path});
  }
  _=>{}
 }
 tauri::async_runtime::spawn_blocking(move||rpc(q)).await.map_err(|e|e.to_string())?
}
#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 #[ignore = "read-only check against local Harness"]
 fn live_catalog(){
 let v=rpc(json!({"op":"list"})).unwrap();
 assert!(v["projects"].is_array() && v["rows"].is_array() && v["agentSettings"]==true);
 println!("protocol: {}, projects: {}",v["protocolVersion"],v["projects"].as_array().unwrap().len());
 let models=rpc(json!({"op":"models"})).unwrap();
 println!("models: {}",models.as_array().unwrap().len());
 }
 #[test]
 #[ignore = "requires isolated QA desktop"] fn live_qa(){
 let v=rpc(json!({"op":"list"})).unwrap();
 let w=v["projects"].as_array().unwrap().iter().find(|w|w["name"]=="qa" && w["path"].as_str().unwrap().contains("floatQA-")).unwrap();
 assert!(w["enabled"]==true);
 let h=rpc(json!({"op":"history","project":w["id"],"id":w["sessions"][0]})).unwrap();
 assert!(h["messages"].as_array().unwrap().len()>=4);
 }
}
