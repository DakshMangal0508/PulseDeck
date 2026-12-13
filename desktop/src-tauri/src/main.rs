#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

struct Backend(Mutex<Option<Child>>);
static PHONE_BLE_RUNNING: AtomicBool = AtomicBool::new(false);

fn find_adb() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(path) = std::env::var_os("ANDROID_SDK_ROOT") {
        candidates.push(PathBuf::from(path).join("platform-tools/adb.exe"));
    }
    if let Some(path) = std::env::var_os("ANDROID_HOME") {
        candidates.push(PathBuf::from(path).join("platform-tools/adb.exe"));
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local_app_data).join("Android/Sdk/platform-tools/adb.exe"));
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(program_files).join("Android/Android Studio/platform-tools/adb.exe"));
    }
    candidates.push(PathBuf::from("adb.exe"));

    candidates
        .into_iter()
        .find(|path| path.components().count() == 1 || path.is_file())
        .ok_or_else(|| "Android Platform Tools (adb) were not found. Install them or set ANDROID_SDK_ROOT.".to_string())
}

#[tauri::command]
fn connect_usb_phone() -> Result<String, String> {
    let adb = find_adb()?;
    let output = Command::new(&adb)
        .args(["devices"])
        .output()
        .map_err(|error| format!("Could not start adb: {error}"))?;
    if !output.status.success() {
        return Err("ADB could not list USB devices. Check the Android Platform Tools installation.".into());
    }
    let listing = String::from_utf8_lossy(&output.stdout);
    let devices: Vec<&str> = listing
        .lines()
        .skip(1)
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let serial = parts.next()?;
            (parts.next() == Some("device") && !serial.contains(':')).then_some(serial)
        })
        .collect();
    if devices.is_empty() {
        let unauthorized = listing.lines().any(|line| line.contains("unauthorized"));
        return Err(if unauthorized {
            "Unlock your phone and accept the USB debugging prompt, then try again.".into()
        } else {
            "No authorized Android phone found. Connect it by USB and enable USB debugging.".into()
        });
    }

    let mut connected = Vec::new();
    for serial in devices {
        let result = Command::new(&adb)
            .args(["-s", serial, "reverse", "tcp:8002", "tcp:8002"])
            .output()
            .map_err(|error| format!("Could not configure the USB connection: {error}"))?;
        if result.status.success() {
            connected.push(serial.to_string());
        }
    }
    if connected.is_empty() {
        return Err("ADB found your phone but could not create the USB connection. Reconnect the cable and retry.".into());
    }
    Ok(format!("USB connection ready for {} phone(s). Open PulseDeck on your phone and retry host discovery.", connected.len()))
}

#[tauri::command]
fn start_phone_bluetooth(app: tauri::AppHandle) -> Result<(), String> {
    if PHONE_BLE_RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    #[cfg(windows)]
    std::thread::Builder::new()
        .name("pulsedeck-phone-ble".into())
        .spawn(move || {
            let result = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|error| error.to_string())
                .and_then(|runtime| runtime.block_on(phone_bluetooth_loop(app.clone())));
            PHONE_BLE_RUNNING.store(false, Ordering::SeqCst);
            if let Err(error) = result {
                let _ = app.emit("phone-ble-status", format!("Bluetooth scan stopped: {error}"));
            }
        })
        .map_err(|error| {
            PHONE_BLE_RUNNING.store(false, Ordering::SeqCst);
            error.to_string()
        })?;
    #[cfg(not(windows))]
    {
        PHONE_BLE_RUNNING.store(false, Ordering::SeqCst);
        return Err("Bluetooth phone discovery is available in the Windows app.".into());
    }
    Ok(())
}

#[tauri::command]
fn stop_phone_bluetooth() {
    PHONE_BLE_RUNNING.store(false, Ordering::SeqCst);
}

#[cfg(windows)]
async fn phone_bluetooth_loop(app: tauri::AppHandle) -> Result<(), String> {
    use btleplug::api::{Central, CharPropFlags, Manager as _, Peripheral, ScanFilter, WriteType};
    use btleplug::platform::Manager;
    use futures::StreamExt;
    use std::collections::HashMap;
    use tokio::time::{sleep, Duration};
    use uuid::Uuid;

    const SERVICE: &str = "81eee26b-a50b-4f4e-a6c1-e036712d2bc8";
    const TX: &str = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
    const RX: &str = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
    let service = Uuid::parse_str(SERVICE).map_err(|error| error.to_string())?;
    let tx_uuid = Uuid::parse_str(TX).map_err(|error| error.to_string())?;
    let rx_uuid = Uuid::parse_str(RX).map_err(|error| error.to_string())?;
    let manager = Manager::new().await.map_err(|error| error.to_string())?;
    let adapters = manager.adapters().await.map_err(|error| error.to_string())?;
    if adapters.is_empty() {
        return Err("No Bluetooth adapter is available on this PC.".into());
    }
    let _ = app.emit("phone-ble-status", "Searching for PulseDeck phones…");

    while PHONE_BLE_RUNNING.load(Ordering::SeqCst) {
        for adapter in &adapters {
            if !PHONE_BLE_RUNNING.load(Ordering::SeqCst) {
                break;
            }
            if let Err(error) = adapter
                .start_scan(ScanFilter { services: vec![service] })
                .await
            {
                let _ = app.emit("phone-ble-status", format!("Could not start Bluetooth scan: {error}"));
                sleep(Duration::from_secs(2)).await;
                continue;
            }
            sleep(Duration::from_secs(3)).await;
            let peripherals = adapter.peripherals().await.map_err(|error| error.to_string())?;
            for peripheral in peripherals {
                if !PHONE_BLE_RUNNING.load(Ordering::SeqCst) {
                    break;
                }
                let properties = match peripheral.properties().await {
                    Ok(Some(properties)) if properties.services.contains(&service) => properties,
                    _ => continue,
                };
                let device_name = properties.local_name.unwrap_or_else(|| "PulseDeck phone".into());
                if !peripheral.is_connected().await.unwrap_or(false) {
                    if let Err(error) = peripheral.connect().await {
                        let _ = app.emit("phone-ble-status", format!("Could not connect to {device_name}: {error}"));
                        continue;
                    }
                }
                if let Err(error) = peripheral.discover_services().await {
                    let _ = app.emit("phone-ble-status", format!("Could not open {device_name}: {error}"));
                    let _ = peripheral.disconnect().await;
                    continue;
                }
                let characteristics = peripheral.characteristics();
                let notify = characteristics.iter().find(|characteristic| {
                    characteristic.uuid == tx_uuid && characteristic.properties.contains(CharPropFlags::NOTIFY)
                });
                let write = characteristics.iter().find(|characteristic| {
                    characteristic.uuid == rx_uuid && (characteristic.properties.contains(CharPropFlags::WRITE) || characteristic.properties.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE))
                });
                let (Some(notify), Some(write)) = (notify, write) else {
                    let _ = app.emit("phone-ble-status", format!("{device_name} has an incompatible PulseDeck service."));
                    let _ = peripheral.disconnect().await;
                    continue;
                };
                if let Err(error) = peripheral.subscribe(notify).await {
                    let _ = app.emit("phone-ble-status", format!("Could not subscribe to {device_name}: {error}"));
                    let _ = peripheral.disconnect().await;
                    continue;
                }
                let _ = peripheral.write(write, b"PING", WriteType::WithResponse).await;
                let _ = app.emit("phone-ble-status", format!("Connected to {device_name} over Bluetooth LE."));
                let mut notifications = peripheral.notifications().await.map_err(|error| error.to_string())?;
                let mut fragments: HashMap<u8, (usize, Vec<Option<Vec<u8>>>)> = HashMap::new();
                loop {
                    tokio::select! {
                        notification = notifications.next() => {
                            let Some(notification) = notification else { break; };
                            if notification.uuid != tx_uuid || notification.value.len() < 6 { continue; }
                            let frame = &notification.value;
                            if frame[0..3] != [0x50, 0x44, 1] { continue; }
                            let id = frame[3];
                            let index = usize::from(frame[4]);
                            let total = usize::from(frame[5]);
                            if total == 0 || total > 64 || index >= total { continue; }
                            let entry = fragments.entry(id).or_insert_with(|| (total, vec![None; total]));
                            if entry.0 != total { fragments.remove(&id); continue; }
                            entry.1[index] = Some(frame[6..].to_vec());
                            if entry.1.iter().all(Option::is_some) {
                                let (_, chunks) = fragments.remove(&id).unwrap();
                                let payload: Vec<u8> = chunks.into_iter().flatten().flatten().collect();
                                if let Ok(message) = String::from_utf8(payload) {
                                    let _ = app.emit("phone-ble-data", message);
                                }
                            }
                        }
                        _ = sleep(Duration::from_secs(2)) => {
                            if !PHONE_BLE_RUNNING.load(Ordering::SeqCst) || !peripheral.is_connected().await.unwrap_or(false) {
                                break;
                            }
                        }
                    }
                }
                let _ = peripheral.unsubscribe(notify).await;
                let _ = peripheral.disconnect().await;
                let _ = app.emit("phone-ble-status", "Phone disconnected; searching again.");
            }
            let _ = adapter.stop_scan().await;
        }
        sleep(Duration::from_secs(1)).await;
    }
    let _ = app.emit("phone-ble-status", "Bluetooth phone search stopped.");
    Ok(())
}

fn backend_is_ready() -> bool {
    let address: SocketAddr = "127.0.0.1:8000".parse().expect("valid local address");
    TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok()
}

fn backend_paths(app: &tauri::App) -> Result<(PathBuf, PathBuf), Box<dyn std::error::Error>> {
    if cfg!(debug_assertions) {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let preferred_python = repo.join(".venv314/Scripts/python.exe");
        let python = if preferred_python.exists() {
            preferred_python
        } else {
            repo.join(".venv/Scripts/python.exe")
        };
        Ok((
            python,
            repo.join("backend/Server.py"),
        ))
    } else {
        let executable = app.path().resource_dir()?.join("backend/PulseDeckHost.exe");
        let working_dir = executable
            .parent()
            .ok_or("backend executable has no parent directory")?
            .to_path_buf();
        Ok((executable, working_dir))
    }
}

fn start_backend(app: &tauri::App) -> Result<Option<Child>, Box<dyn std::error::Error>> {
    if backend_is_ready() {
        return Ok(None);
    }

    let (executable, server_or_dir) = backend_paths(app)?;
    let mut command = Command::new(executable);
    if cfg!(debug_assertions) {
        command.arg(server_or_dir).current_dir(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../backend"));
    } else {
        command.current_dir(server_or_dir);
        let user_data_dir = app.path().app_local_data_dir()?.join("PulseDeck");
        command.env("PULSEDECK_DATA_DIR", &user_data_dir);
        command.env("PULSEDECK_CONFIG_DIR", user_data_dir);
        command.env("PULSEDECK_FRONTEND_DIR", app.path().resource_dir()?.join("frontend/dist"));
        command.env("PULSEDECK_ALLOWED_ORIGINS", "http://tauri.localhost");
    }

    let mut child = command
        .env("PORT", "8000")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;

    let deadline = Instant::now() + Duration::from_secs(45);
    while Instant::now() < deadline {
        if backend_is_ready() {
            return Ok(Some(child));
        }
        if let Some(status) = child.try_wait()? {
            return Err(format!("PulseDeck backend exited during startup with {status}").into());
        }
        thread::sleep(Duration::from_millis(250));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("PulseDeck backend did not start within 45 seconds".into())
}

#[cfg(windows)]
fn enable_start_on_login() {
    use std::os::windows::process::CommandExt;

    let Ok(executable) = std::env::current_exe() else { return; };
    let command = format!("\"{}\" --background", executable.display());
    let status = Command::new("reg.exe")
        .arg("add")
        .arg("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .arg("/v")
        .arg("PulseDeck")
        .arg("/t")
        .arg("REG_SZ")
        .arg("/d")
        .arg(&command)
        .arg("/f")
        .creation_flags(0x08000000)
        .status();
    let _ = status;
}

#[cfg(not(windows))]
fn enable_start_on_login() {}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![connect_usb_phone, start_phone_bluetooth, stop_phone_bluetooth])
        .setup(|app| {
            enable_start_on_login();
            if std::env::args().any(|argument| argument == "--background") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            let child = start_backend(app)?;
            app.manage(Backend(Mutex::new(child)));

            let open = MenuItem::with_id(app, "open", "Open PulseDeck", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit PulseDeck", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let icon = app.default_window_icon().cloned().ok_or("PulseDeck tray icon is missing")?;
            TrayIconBuilder::new()
                .icon(icon)
                .tooltip("PulseDeck")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building PulseDeck");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(backend) = handle.try_state::<Backend>() {
                if let Ok(mut child) = backend.0.lock() {
                    if let Some(mut process) = child.take() {
                        let _ = process.kill();
                        let _ = process.wait();
                    }
                }
            }
        }
    });
}
