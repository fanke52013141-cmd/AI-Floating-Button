// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Reserve one orb per Windows session before Tauri opens any windows or WebView profiles.
#[cfg(windows)]
fn acquire_instance() -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *mut c_void, owner: i32, name: *const u16) -> *mut c_void;
        fn GetLastError() -> u32;
    }
    const ERROR_ALREADY_EXISTS: u32 = 183;
    let name: Vec<u16> = r"Local\com.deepseek.float.instance".encode_utf16().chain([0]).collect();
    unsafe {
        let raw = CreateMutexW(std::ptr::null_mut(), 0, name.as_ptr());
        if raw.is_null() {
            panic!("CreateMutexW failed: {}", std::io::Error::last_os_error());
        }
        let existing = GetLastError() == ERROR_ALREADY_EXISTS;
        let handle = OwnedHandle::from_raw_handle(raw);
        (!existing).then_some(handle)
    }
}

fn main() {
    #[cfg(windows)]
    let Some(_instance) = acquire_instance() else { return };
    deepseek_float_lib::run()
}
