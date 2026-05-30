use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

//track if clipboard monitoring is active or paused
pub struct MonitorState {
    pub paused: Arc<AtomicBool>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct AppSettings {
    pub target_folder: String,
    pub summary_engine: String, // "disabled", "local-wasm", "ollama", "api"
    pub ollama_model: String,
    pub api_key: String,
}

#[derive(serde::Serialize)]
pub struct MdFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
    pub excerpt: String,
}

// IPC Command: Toggle clipboard monitoring pause state
#[tauri::command]
fn toggle_monitoring(paused: bool, state: State<'_, MonitorState>) {
    state.paused.store(paused, Ordering::Relaxed);
}

// IPC Command: Check if clipboard monitoring is paused
#[tauri::command]
fn is_monitoring_paused(state: State<'_, MonitorState>) -> bool {
    state.paused.load(Ordering::Relaxed)
}

// IPC Command: Choose target folder using native file dialog
#[tauri::command]
fn select_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|path| path.to_string_lossy().to_string())
}

// IPC Command: Read settings from app data directory
#[tauri::command]
fn load_settings(app: AppHandle) -> AppSettings {
    let default_settings = AppSettings {
        target_folder: "".to_string(),
        summary_engine: "disabled".to_string(),
        ollama_model: "llama3.2".to_string(),
        api_key: "".to_string(),
    };

    let config_dir = match app.path().app_config_dir() {
        Ok(dir) => dir,
        Err(_) => return default_settings,
    };

    let config_path = config_dir.join("settings.json");
    if !config_path.exists() {
        return default_settings;
    }

    let mut file = match File::open(config_path) {
        Ok(f) => f,
        Err(_) => return default_settings,
    };

    let mut contents = String::new();
    if file.read_to_string(&mut contents).is_err() {
        return default_settings;
    }

    serde_json::from_str(&contents).unwrap_or(default_settings)
}

// IPC Command: Save settings to app data directory
#[tauri::command]
fn save_settings(settings: AppSettings, app: AppHandle) -> Result<(), String> {
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;

    // Ensure config directory exists
    fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;

    let config_path = config_dir.join("settings.json");
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;

    let mut file = File::create(config_path).map_err(|e| e.to_string())?;
    file.write_all(json.as_bytes()).map_err(|e| e.to_string())?;

    Ok(())
}

// IPC Command: List all markdown files in the target directory
#[tauri::command]
fn list_markdown_files(dir_path: String) -> Result<Vec<MdFile>, String> {
    let path = Path::new(&dir_path);
    if !path.exists() || !path.is_dir() {
        return Err("Directory does not exist".to_string());
    }

    let mut files = Vec::new();
    let entries = fs::read_dir(path).map_err(|e| e.to_string())?;

    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let entry_path = entry.path();

        if entry_path.is_file() && entry_path.extension().map_or(false, |ext| ext == "md") {
            let metadata = fs::metadata(&entry_path).map_err(|e| e.to_string())?;
            let name = entry_path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();

            let modified = metadata
                .modified()
                .unwrap_or(SystemTime::UNIX_EPOCH)
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();

            // Extract the first ~150 chars as a preview excerpt
            let mut excerpt = String::new();
            if let Ok(mut f) = File::open(&entry_path) {
                let mut buffer = vec![0; 200];
                if let Ok(bytes_read) = f.read(&mut buffer) {
                    excerpt = String::from_utf8_lossy(&buffer[..bytes_read])
                        .trim()
                        .chars()
                        .take(150)
                        .collect();
                    if excerpt.len() >= 150 {
                        excerpt.push_str("...");
                    }
                }
            }

            files.push(MdFile {
                name,
                path: entry_path.to_string_lossy().to_string(),
                size: metadata.len(),
                modified,
                excerpt,
            });
        }
    }

    // Sort files by modification date descending (newest first)
    files.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(files)
}

// IPC Command: Read markdown file content
#[tauri::command]
fn read_markdown_file(file_path: String) -> Result<String, String> {
    fs::read_to_string(file_path).map_err(|e| e.to_string())
}

// IPC Command: Write/Overwrite a markdown file
#[tauri::command]
fn write_markdown_file(file_path: String, content: String) -> Result<(), String> {
    let path = Path::new(&file_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, content).map_err(|e| e.to_string())
}

// IPC Command: Append text to a markdown file
#[tauri::command]
fn append_markdown_file(file_path: String, content: String) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file_path)
        .map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|e| e.to_string())
}

// IPC Command: Open path in Explorer / Finder
#[tauri::command]
fn open_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn start_clipboard_monitor(app: AppHandle, paused: Arc<AtomicBool>) {
    thread::spawn(move || {
        let mut clipboard = match arboard::Clipboard::new() {
            Ok(cb) => cb,
            Err(e) => {
                eprintln!("Failed to initialize clipboard: {}", e);
                return;
            }
        };

        let mut last_text = String::new();

        loop {
            if !paused.load(Ordering::Relaxed) {
                if let Ok(text) = clipboard.get_text() {
                    let trimmed = text.trim().to_string();
                    if !trimmed.is_empty() && trimmed != last_text {
                        last_text = trimmed.clone();
                        // Send clipboard text event to frontend
                        if let Err(e) = app.emit("new-clip", trimmed) {
                            eprintln!("Failed to emit new-clip event: {}", e);
                        }
                    }
                }
            }
            thread::sleep(Duration::from_millis(500));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paused_flag = Arc::new(AtomicBool::new(false));
    let paused_flag_clone = paused_flag.clone();

    tauri::Builder::default()
        .setup(move |app| {
            let app_handle = app.handle().clone();

            // Manage custom state
            app.manage(MonitorState {
                paused: paused_flag_clone,
            });

            // Start background clipboard polling thread
            start_clipboard_monitor(app_handle, paused_flag);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            toggle_monitoring,
            is_monitoring_paused,
            select_folder,
            load_settings,
            save_settings,
            list_markdown_files,
            read_markdown_file,
            write_markdown_file,
            append_markdown_file,
            open_in_explorer
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
