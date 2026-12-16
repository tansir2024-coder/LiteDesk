use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri_plugin_opener::OpenerExt;
use walkdir::{DirEntry, WalkDir};

const DEFAULT_MAX_BYTES: u64 = 5_242_880; // 5 MB
const BINARY_CHECK_BYTES: usize = 8_192;
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB
const MAX_MATCH_LINE_CHARS: usize = 300;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    "target",
    "runs",
    "full_runs",
    "models",
    ".cache",
    "dist",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: u64,
    pub ext: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFileResult {
    pub content: String,
    pub size: u64,
    pub modified: u64,
    pub truncated: bool,
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchFileMatch {
    pub name: String,
    pub path: String,
    pub rel_path: String,
    pub ext: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSearchMatch {
    pub path: String,
    pub rel_path: String,
    pub line: usize,
    pub text: String,
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn entry_from_path(path: &Path, meta: &fs::Metadata) -> FileEntry {
    let is_dir = meta.is_dir();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let ext = if is_dir {
        String::new()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    };

    FileEntry {
        name,
        path: path.to_string_lossy().into_owned(),
        is_dir,
        size: if is_dir { 0 } else { meta.len() },
        modified: modified_ms(meta),
        ext,
    }
}

fn validate_entry_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains(':')
        || name.chars().any(|c| c.is_control())
    {
        return Err(format!("Invalid entry name: '{}'", name));
    }
    Ok(trimmed)
}

fn is_ignored_dir(entry: &DirEntry) -> bool {
    if entry.depth() == 0 {
        return false;
    }
    if !entry.file_type().is_dir() {
        return false;
    }
    entry
        .file_name()
        .to_str()
        .map(|s| IGNORED_DIRS.iter().any(|&ig| s.eq_ignore_ascii_case(ig)))
        .unwrap_or(false)
}

fn rel_path_unix(root: &Path, full: &Path) -> String {
    let rel = full.strip_prefix(root).unwrap_or(full);
    rel.to_string_lossy().replace('\\', "/")
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let truncated: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", truncated)
    } else {
        truncated
    }
}

#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<FileEntry>, String> {
    let read_dir = fs::read_dir(&path).map_err(|e| format!("Failed to read directory: {}", e))?;
    let mut entries = Vec::new();

    for item in read_dir {
        let Ok(entry) = item else {
            continue;
        };
        let entry_path = entry.path();
        let Ok(meta) = fs::metadata(&entry_path) else {
            continue;
        };
        entries.push(entry_from_path(&entry_path, &meta));
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

#[tauri::command]
pub fn read_text_file(path: String, max_bytes: Option<u64>) -> Result<TextFileResult, String> {
    let limit = max_bytes.unwrap_or(DEFAULT_MAX_BYTES);
    let file = File::open(&path).map_err(|e| format!("Failed to open file: {}", e))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Failed to read metadata: {}", e))?;
    let size = meta.len();
    let modified = modified_ms(&meta);

    let initial_cap = size.min(limit).min(1024 * 1024) as usize;
    let mut buf = Vec::with_capacity(initial_cap);
    file.take(limit)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read file: {}", e))?;

    let check_len = buf.len().min(BINARY_CHECK_BYTES);
    if buf[..check_len].contains(&0) {
        return Ok(TextFileResult {
            content: String::new(),
            size,
            modified,
            truncated: false,
            is_binary: true,
        });
    }

    let truncated = size > limit;
    let content = String::from_utf8_lossy(&buf).into_owned();

    Ok(TextFileResult {
        content,
        size,
        modified,
        truncated,
        is_binary: false,
    })
}

#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<u64, String> {
    fs::write(&path, content.as_bytes()).map_err(|e| format!("Failed to write file: {}", e))?;
    let meta = fs::metadata(&path).map_err(|e| format!("Failed to read metadata: {}", e))?;
    Ok(modified_ms(&meta))
}

#[tauri::command]
pub fn get_file_meta(path: String) -> Result<FileEntry, String> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p).map_err(|e| format!("Failed to read metadata: {}", e))?;
    Ok(entry_from_path(&p, &meta))
}

#[tauri::command]
pub fn create_entry(parent_dir: String, name: String, is_dir: bool) -> Result<FileEntry, String> {
    let valid_name = validate_entry_name(&name)?;
    let target = Path::new(&parent_dir).join(valid_name);
    if target.exists() {
        return Err(format!("Entry already exists: {}", valid_name));
    }

    if is_dir {
        fs::create_dir(&target).map_err(|e| format!("Failed to create directory: {}", e))?;
    } else {
        File::create(&target).map_err(|e| format!("Failed to create file: {}", e))?;
    }

    let meta = fs::metadata(&target).map_err(|e| format!("Failed to read metadata: {}", e))?;
    Ok(entry_from_path(&target, &meta))
}

#[tauri::command]
pub fn rename_entry(old_path: String, new_name: String) -> Result<FileEntry, String> {
    let valid_name = validate_entry_name(&new_name)?;
    let old = Path::new(&old_path);
    let parent = old
        .parent()
        .ok_or_else(|| "Cannot determine parent directory".to_string())?;
    let new_path = parent.join(valid_name);

    let same_case_insensitive = old
        .to_string_lossy()
        .eq_ignore_ascii_case(&new_path.to_string_lossy());
    if new_path.exists() && !same_case_insensitive {
        return Err(format!("Target already exists: {}", valid_name));
    }

    fs::rename(old, &new_path).map_err(|e| format!("Failed to rename: {}", e))?;
    let meta = fs::metadata(&new_path).map_err(|e| format!("Failed to read metadata: {}", e))?;
    Ok(entry_from_path(&new_path, &meta))
}

#[tauri::command]
pub fn delete_entry(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    let meta = fs::symlink_metadata(p).map_err(|e| format!("Failed to inspect path: {}", e))?;
    if meta.file_type().is_symlink() {
        if fs::remove_file(p).is_err() {
            fs::remove_dir(p).map_err(|e| format!("Failed to delete symlink: {}", e))?;
        }
    } else if meta.is_dir() {
        fs::remove_dir_all(p).map_err(|e| format!("Failed to delete directory: {}", e))?;
    } else {
        fs::remove_file(p).map_err(|e| format!("Failed to delete file: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub fn reveal_in_explorer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(&path)
        .map_err(|e| format!("Failed to reveal in explorer: {}", e))
}

#[tauri::command]
pub fn open_with_default(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(&path, None::<&str>)
        .map_err(|e| format!("Failed to open file: {}", e))
}

#[tauri::command]
pub async fn search_files(
    root: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<SearchFileMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let max = max_results.unwrap_or(100);
        if max == 0 {
            return Ok(Vec::new());
        }

        let root_path = PathBuf::from(&root);
        if !root_path.is_dir() {
            return Err("Search root is not a directory".to_string());
        }

        let q = query.trim().to_lowercase();
        let mut results = Vec::new();

        for entry in WalkDir::new(&root_path)
            .into_iter()
            .filter_entry(|e| !is_ignored_dir(e))
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let full = entry.path();
            let rel_path = rel_path_unix(&root_path, full);
            if !q.is_empty() && !rel_path.to_lowercase().contains(&q) {
                continue;
            }

            let name = entry.file_name().to_string_lossy().into_owned();
            let ext = full
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();

            results.push(SearchFileMatch {
                name,
                path: full.to_string_lossy().into_owned(),
                rel_path,
                ext,
            });

            if results.len() >= max {
                break;
            }
        }

        Ok(results)
    })
    .await
    .map_err(|e| format!("Search task failed: {}", e))?
}

#[tauri::command]
pub async fn search_in_files(
    root: String,
    query: String,
    case_sensitive: Option<bool>,
    max_results: Option<usize>,
) -> Result<Vec<TextSearchMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let max = max_results.unwrap_or(200);
        if query.is_empty() || max == 0 {
            return Ok(Vec::new());
        }

        let root_path = PathBuf::from(&root);
        if !root_path.is_dir() {
            return Err("Search root is not a directory".to_string());
        }

        let sensitive = case_sensitive.unwrap_or(false);
        let needle = if sensitive {
            query
        } else {
            query.to_lowercase()
        };

        let mut results = Vec::new();

        'walk: for entry in WalkDir::new(&root_path)
            .into_iter()
            .filter_entry(|e| !is_ignored_dir(e))
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() == 0 || meta.len() > MAX_SEARCH_FILE_BYTES {
                continue;
            }

            let full = entry.path();
            let Ok(bytes) = fs::read(full) else {
                continue;
            };

            let check_len = bytes.len().min(BINARY_CHECK_BYTES);
            if bytes[..check_len].contains(&0) {
                continue;
            }

            let content = String::from_utf8_lossy(&bytes);
            let rel_path = rel_path_unix(&root_path, full);
            let full_str = full.to_string_lossy().into_owned();

            for (idx, line) in content.lines().enumerate() {
                let matched = if sensitive {
                    line.contains(&needle)
                } else {
                    line.to_lowercase().contains(&needle)
                };

                if matched {
                    results.push(TextSearchMatch {
                        path: full_str.clone(),
                        rel_path: rel_path.clone(),
                        line: idx + 1,
                        text: truncate_chars(line.trim(), MAX_MATCH_LINE_CHARS),
                    });

                    if results.len() >= max {
                        break 'walk;
                    }
                }
            }
        }

        Ok(results)
    })
    .await
    .map_err(|e| format!("Text search task failed: {}", e))?
}

#[cfg(windows)]
#[repr(C)]
#[allow(non_snake_case)]
struct ProcessMemoryCounters {
    cb: u32,
    PageFaultCount: u32,
    PeakWorkingSetSize: usize,
    WorkingSetSize: usize,
    QuotaPeakPagedPoolUsage: usize,
    QuotaPagedPoolUsage: usize,
    QuotaPeakNonPagedPoolUsage: usize,
    QuotaNonPagedPoolUsage: usize,
    PagefileUsage: usize,
    PeakPagefileUsage: usize,
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> *mut std::ffi::c_void;
    fn K32GetProcessMemoryInfo(
        process: *mut std::ffi::c_void,
        ppsmem_counters: *mut ProcessMemoryCounters,
        cb: u32,
    ) -> i32;
}

#[tauri::command]
pub fn get_app_memory_mb() -> f64 {
    #[cfg(windows)]
    {
        let mut counters = ProcessMemoryCounters {
            cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
            PageFaultCount: 0,
            PeakWorkingSetSize: 0,
            WorkingSetSize: 0,
            QuotaPeakPagedPoolUsage: 0,
            QuotaPagedPoolUsage: 0,
            QuotaPeakNonPagedPoolUsage: 0,
            QuotaNonPagedPoolUsage: 0,
            PagefileUsage: 0,
            PeakPagefileUsage: 0,
        };
        let ok = unsafe {
            K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb)
        };
        if ok != 0 {
            let mb = counters.WorkingSetSize as f64 / (1024.0 * 1024.0);
            (mb * 10.0).round() / 10.0
        } else {
            0.0
        }
    }

    #[cfg(not(windows))]
    {
        0.0
    }
}

#[tauri::command]
pub fn get_startup_path() -> Option<String> {
    std::env::args()
        .nth(1)
        .filter(|arg| !arg.is_empty() && Path::new(arg).exists())
}
