use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

struct PtySession {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
}

pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, Arc<PtySession>>>>,
    counter: AtomicU64,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            counter: AtomicU64::new(0),
        }
    }
}

impl PtyManager {
    pub fn kill_all(&self) {
        let sessions: Vec<Arc<PtySession>> = if let Ok(mut map) = self.sessions.lock() {
            map.drain().map(|(_, s)| s).collect()
        } else {
            Vec::new()
        };
        for session in sessions {
            if let Ok(mut child) = session.child.lock() {
                let _ = child.kill();
            }
        }
    }
}

#[derive(Clone, Serialize)]
struct PtyOutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct PtyExitPayload {
    id: String,
}

fn decode_utf8_streaming(pending: &mut Vec<u8>) -> String {
    let mut output = String::new();
    let mut idx = 0;

    while idx < pending.len() {
        match std::str::from_utf8(&pending[idx..]) {
            Ok(valid) => {
                output.push_str(valid);
                idx = pending.len();
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(valid) = std::str::from_utf8(&pending[idx..idx + valid_up_to]) {
                        output.push_str(valid);
                    }
                    idx += valid_up_to;
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        output.push('\u{FFFD}');
                        idx += invalid_len;
                    }
                    None => {
                        // Incomplete multi-byte sequence at end of chunk: wait for next read.
                        break;
                    }
                }
            }
        }
    }

    if idx > 0 {
        pending.drain(..idx);
    }
    output
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    cwd: String,
    cols: u16,
    rows: u16,
    python_path: Option<String>,
) -> Result<String, String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let mut cmd = CommandBuilder::new("powershell.exe");
    cmd.arg("-NoLogo");
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "vscode");
    cmd.env("TERM_PROGRAM_VERSION", "1.99.0");
    cmd.env("PYTHONIOENCODING", "utf-8");
    cmd.env("PYTHONUTF8", "1");

    let resolved_cwd = {
        let trimmed = cwd.trim();
        if !trimmed.is_empty() && trimmed != "." && Path::new(trimmed).is_dir() {
            Some(PathBuf::from(trimmed))
        } else {
            std::env::var("USERPROFILE")
                .ok()
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
                .or_else(|| {
                    if !trimmed.is_empty() && Path::new(trimmed).is_dir() {
                        Some(PathBuf::from(trimmed))
                    } else {
                        None
                    }
                })
        }
    };
    if let Some(dir) = resolved_cwd {
        cmd.cwd(dir);
    }

    if let Some(py) = python_path.filter(|s| !s.trim().is_empty()) {
        if let Some(py_dir) = Path::new(&py).parent() {
            let mut prepend = Vec::new();
            let scripts = py_dir.join("Scripts");
            if scripts.is_dir() {
                prepend.push(scripts.to_string_lossy().into_owned());
            }
            prepend.push(py_dir.to_string_lossy().into_owned());
            let lib_bin = py_dir.join("Library").join("bin");
            if lib_bin.is_dir() {
                prepend.push(lib_bin.to_string_lossy().into_owned());
            }

            let existing = std::env::var("PATH").unwrap_or_default();
            let new_path = if existing.is_empty() {
                prepend.join(";")
            } else {
                format!("{};{}", prepend.join(";"), existing)
            };
            cmd.env("PATH", new_path);
        }
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn PowerShell: {}", e))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to take PTY writer: {}", e))?;

    let term_id = format!(
        "term-{}",
        state.counter.fetch_add(1, Ordering::Relaxed) + 1
    );

    {
        let mut map = state
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        map.insert(
            term_id.clone(),
            Arc::new(PtySession {
                master: Mutex::new(pair.master),
                writer: Mutex::new(writer),
                child: Mutex::new(child),
            }),
        );
    }

    let sessions_arc = Arc::clone(&state.sessions);
    let emit_id = term_id.clone();

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending = Vec::new();

        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let data = decode_utf8_streaming(&mut pending);
                    if !data.is_empty() {
                        let _ = app.emit(
                            "pty-output",
                            PtyOutputPayload {
                                id: emit_id.clone(),
                                data,
                            },
                        );
                    }
                }
                Err(_) => break,
            }
        }

        if !pending.is_empty() {
            let tail = String::from_utf8_lossy(&pending).into_owned();
            if !tail.is_empty() {
                let _ = app.emit(
                    "pty-output",
                    PtyOutputPayload {
                        id: emit_id.clone(),
                        data: tail,
                    },
                );
            }
        }

        if let Ok(mut map) = sessions_arc.lock() {
            map.remove(&emit_id);
        }
        let _ = app.emit("pty-exit", PtyExitPayload { id: emit_id });
    });

    Ok(term_id)
}

#[tauri::command]
pub fn pty_write(
    state: State<'_, PtyManager>,
    term_id: String,
    data: String,
) -> Result<(), String> {
    let session = {
        let map = state
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        map.get(&term_id)
            .cloned()
            .ok_or_else(|| format!("Terminal not found: {}", term_id))?
    };

    let mut writer = session
        .writer
        .lock()
        .map_err(|_| "PTY writer lock poisoned".to_string())?;
    writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Failed to write to PTY: {}", e))?;
    writer
        .flush()
        .map_err(|e| format!("Failed to flush PTY: {}", e))?;
    Ok(())
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    term_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = {
        let map = state
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        map.get(&term_id)
            .cloned()
            .ok_or_else(|| format!("Terminal not found: {}", term_id))?
    };

    let master = session
        .master
        .lock()
        .map_err(|_| "PTY master lock poisoned".to_string())?;
    master
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize PTY: {}", e))?;
    Ok(())
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, term_id: String) -> Result<(), String> {
    let session = {
        let mut map = state
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        map.remove(&term_id)
    };
    if let Some(session) = session {
        if let Ok(mut child) = session.child.lock() {
            let _ = child.kill();
        }
    }
    Ok(())
}
