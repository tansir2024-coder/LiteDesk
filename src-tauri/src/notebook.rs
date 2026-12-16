use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::State;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const PROTOCOL_PREFIX: &str = "__LITEDESK_NB_JSON__:";

const WORKER_PY: &str = r#"
import ast
import base64
import io
import json
import os
import sys
import traceback

os.environ["MPLBACKEND"] = "Agg"

_orig_stdout = sys.stdout
_orig_stderr = sys.stderr

try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    _orig_stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_ns = {"__name__": "__main__"}
_exec_count = 0
_PREFIX = "__LITEDESK_NB_JSON__:"

for _raw_line in sys.stdin:
    _raw_line = _raw_line.strip()
    if not _raw_line:
        continue
    try:
        _req = json.loads(_raw_line)
    except Exception:
        continue

    _code = _req.get("code", "")
    _exec_count += 1
    _outputs = []
    _out_buf = io.StringIO()
    _err_buf = io.StringIO()
    _last_val = None
    _has_last = False

    sys.stdout = _out_buf
    sys.stderr = _err_buf

    try:
        _tree = ast.parse(_code, "<cell>", "exec")
        _last_expr = None
        if _tree.body and isinstance(_tree.body[-1], ast.Expr):
            _last_expr = _tree.body.pop()
        if _tree.body:
            exec(compile(_tree, "<cell>", "exec"), _ns)
        if _last_expr is not None:
            _expr_node = ast.Expression(_last_expr.value)
            ast.fix_missing_locations(_expr_node)
            _last_val = eval(compile(_expr_node, "<cell>", "eval"), _ns)
            _has_last = True
    except BaseException as _exc:
        if isinstance(_exc, (KeyboardInterrupt,)):
            raise
        _tb = traceback.format_exception(type(_exc), _exc, _exc.__traceback__)
        _outputs.append({
            "outputType": "error",
            "ename": type(_exc).__name__,
            "evalue": str(_exc),
            "traceback": _tb,
        })
    finally:
        sys.stdout = _orig_stdout
        sys.stderr = _orig_stderr

    _stdout_text = _out_buf.getvalue()
    if _stdout_text:
        _outputs.insert(0, {
            "outputType": "stream",
            "name": "stdout",
            "text": _stdout_text,
        })

    _stderr_text = _err_buf.getvalue()
    if _stderr_text:
        _insert_at = 1 if _stdout_text else 0
        _outputs.insert(_insert_at, {
            "outputType": "stream",
            "name": "stderr",
            "text": _stderr_text,
        })

    if _has_last and _last_val is not None:
        _data = {"text/plain": repr(_last_val)}
        _repr_html = getattr(_last_val, "_repr_html_", None)
        if callable(_repr_html):
            try:
                _html = _repr_html()
                if isinstance(_html, str) and _html:
                    _data["text/html"] = _html
            except Exception:
                pass
        _repr_png = getattr(_last_val, "_repr_png_", None)
        if callable(_repr_png):
            try:
                _png = _repr_png()
                if isinstance(_png, (bytes, bytearray)) and _png:
                    _data["image/png"] = base64.b64encode(_png).decode("ascii")
            except Exception:
                pass
        _outputs.append({
            "outputType": "execute_result",
            "data": _data,
        })

    if "matplotlib.pyplot" in sys.modules:
        try:
            _plt = sys.modules["matplotlib.pyplot"]
            _fignums = list(_plt.get_fignums())
            for _num in _fignums:
                _fig = _plt.figure(_num)
                _img_buf = io.BytesIO()
                _fig.savefig(_img_buf, format="png", bbox_inches="tight", dpi=110)
                _b64 = base64.b64encode(_img_buf.getvalue()).decode("ascii")
                _outputs.append({
                    "outputType": "display_data",
                    "data": {"image/png": _b64},
                })
            if _fignums:
                _plt.close("all")
        except Exception:
            pass

    _resp = json.dumps(
        {"executionCount": _exec_count, "outputs": _outputs},
        ensure_ascii=False,
    )
    _orig_stdout.write(_PREFIX + _resp + "\n")
    _orig_stdout.flush()
"#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PythonEnv {
    pub label: String,
    pub path: String,
    pub version: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NbOutput {
    pub output_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evalue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub traceback: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NbExecResult {
    pub execution_count: u32,
    pub outputs: Vec<NbOutput>,
}

struct KernelIo {
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

struct NotebookKernel {
    python_path: String,
    cwd: String,
    child: Mutex<Child>,
    io: Mutex<KernelIo>,
}

impl NotebookKernel {
    fn spawn(python_path: &str, cwd: &str) -> Result<Self, String> {
        let mut cmd = Command::new(python_path);
        cmd.args(["-u", "-c", WORKER_PY])
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .env("MPLBACKEND", "Agg")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        if !cwd.is_empty() && Path::new(cwd).is_dir() {
            cmd.current_dir(cwd);
        }

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start Python kernel '{}': {}", python_path, e))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open kernel stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open kernel stdout".to_string())?;

        Ok(Self {
            python_path: python_path.to_string(),
            cwd: cwd.to_string(),
            child: Mutex::new(child),
            io: Mutex::new(KernelIo {
                stdin,
                stdout: BufReader::new(stdout),
            }),
        })
    }

    fn is_alive(&self) -> bool {
        self.child
            .lock()
            .map(|mut c| matches!(c.try_wait(), Ok(None)))
            .unwrap_or(false)
    }

    fn execute(&self, code: &str) -> Result<NbExecResult, String> {
        let mut io = self
            .io
            .lock()
            .map_err(|_| "Notebook kernel I/O lock poisoned".to_string())?;

        let payload = serde_json::json!({ "code": code }).to_string();
        writeln!(io.stdin, "{}", payload)
            .and_then(|_| io.stdin.flush())
            .map_err(|e| format!("Failed to send code to kernel: {}", e))?;

        let mut stray_stdout = String::new();
        let mut line = String::new();

        loop {
            line.clear();
            let n = io
                .stdout
                .read_line(&mut line)
                .map_err(|e| format!("Failed to read kernel output: {}", e))?;
            if n == 0 {
                return Err("Python kernel exited unexpectedly".to_string());
            }

            if let Some(json_str) = line.trim_end_matches(['\r', '\n']).strip_prefix(PROTOCOL_PREFIX)
            {
                let mut result: NbExecResult = serde_json::from_str(json_str)
                    .map_err(|e| format!("Invalid kernel response: {}", e))?;
                if !stray_stdout.is_empty() {
                    result.outputs.insert(
                        0,
                        NbOutput {
                            output_type: "stream".to_string(),
                            name: Some("stdout".to_string()),
                            text: Some(stray_stdout),
                            data: None,
                            ename: None,
                            evalue: None,
                            traceback: None,
                        },
                    );
                }
                return Ok(result);
            } else {
                stray_stdout.push_str(&line);
            }
        }
    }

    fn kill(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub struct NotebookManager {
    kernels: Arc<Mutex<HashMap<String, Arc<NotebookKernel>>>>,
}

impl Default for NotebookManager {
    fn default() -> Self {
        Self {
            kernels: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl NotebookManager {
    pub fn stop_all(&self) {
        let list: Vec<Arc<NotebookKernel>> = if let Ok(mut map) = self.kernels.lock() {
            map.drain().map(|(_, k)| k).collect()
        } else {
            Vec::new()
        };
        for kernel in list {
            kernel.kill();
        }
    }
}

fn canonical_key(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = resolved.to_string_lossy().to_lowercase();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn query_python_version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let raw = if !stdout.is_empty() { stdout } else { stderr };
    if raw.is_empty() {
        return None;
    }
    Some(raw)
}

fn push_candidate(
    candidates: &mut Vec<(String, PathBuf, &'static str)>,
    seen: &mut HashSet<String>,
    label: String,
    path: PathBuf,
    kind: &'static str,
) {
    if !path.is_file() {
        return;
    }
    let path_lower = path.to_string_lossy().to_lowercase();
    if path_lower.contains(r"\microsoft\windowsapps\") {
        return;
    }
    let key = canonical_key(&path);
    if seen.insert(key) {
        candidates.push((label, path, kind));
    }
}

fn scan_conda_root(
    root: &Path,
    prefix_label: &str,
    candidates: &mut Vec<(String, PathBuf, &'static str)>,
    seen: &mut HashSet<String>,
) {
    let base_py = root.join("python.exe");
    push_candidate(
        candidates,
        seen,
        format!("conda: {} base", prefix_label).replace("  ", " "),
        base_py,
        "conda",
    );

    let envs_dir = root.join("envs");
    if let Ok(entries) = fs::read_dir(&envs_dir) {
        let mut env_paths: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.is_dir() {
                    let py = p.join("python.exe");
                    let name = e.file_name().to_string_lossy().into_owned();
                    Some((name, py))
                } else {
                    None
                }
            })
            .collect();
        env_paths.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
        for (name, py) in env_paths {
            push_candidate(candidates, seen, format!("conda: {}", name), py, "conda");
        }
    }
}

#[tauri::command]
pub async fn discover_python_envs(
    workspace_root: Option<String>,
) -> Result<Vec<PythonEnv>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut candidates: Vec<(String, PathBuf, &'static str)> = Vec::new();
        let mut seen = HashSet::new();

        // 1. Workspace local venvs
        if let Some(root) = workspace_root.filter(|s| !s.trim().is_empty()) {
            let root_path = PathBuf::from(&root);
            push_candidate(
                &mut candidates,
                &mut seen,
                ".venv (workspace)".to_string(),
                root_path.join(".venv").join("Scripts").join("python.exe"),
                "venv",
            );
            push_candidate(
                &mut candidates,
                &mut seen,
                "venv (workspace)".to_string(),
                root_path.join("venv").join("Scripts").join("python.exe"),
                "venv",
            );
        }

        // 2. D:\Python\python.exe
        push_candidate(
            &mut candidates,
            &mut seen,
            "Python (D:\\Python)".to_string(),
            PathBuf::from(r"D:\Python\python.exe"),
            "system",
        );

        // 3. D:\miniconda3 and its envs
        scan_conda_root(Path::new(r"D:\miniconda3"), "", &mut candidates, &mut seen);

        // 4. %USERPROFILE%\miniconda3 and its envs
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let user_conda = PathBuf::from(user_profile).join("miniconda3");
            scan_conda_root(&user_conda, "user", &mut candidates, &mut seen);
        }

        // 5. `where python` on PATH
        let mut where_cmd = Command::new("where");
        where_cmd
            .arg("python")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        where_cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(output) = where_cmd.output() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let p = PathBuf::from(trimmed);
                let parent_name = p
                    .parent()
                    .and_then(|d| d.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "System".to_string());
                push_candidate(
                    &mut candidates,
                    &mut seen,
                    format!("System Python ({})", parent_name),
                    p,
                    "system",
                );
            }
        }

        let mut envs = Vec::new();
        for (label, path, kind) in candidates {
            let version = query_python_version(&path).unwrap_or_else(|| "Python".to_string());
            envs.push(PythonEnv {
                label: label.trim().to_string(),
                path: path.to_string_lossy().into_owned(),
                version,
                kind: kind.to_string(),
            });
        }

        Ok(envs)
    })
    .await
    .map_err(|e| format!("Python discovery failed: {}", e))?
}

#[tauri::command]
pub async fn nb_execute_cell(
    state: State<'_, NotebookManager>,
    notebook_id: String,
    python_path: String,
    cwd: String,
    code: String,
) -> Result<NbExecResult, String> {
    let kernels = Arc::clone(&state.kernels);
    tauri::async_runtime::spawn_blocking(move || {
        let existing = {
            let map = kernels
                .lock()
                .map_err(|_| "Notebook manager lock poisoned".to_string())?;
            map.get(&notebook_id).cloned()
        };

        let needs_new = match existing {
            Some(ref k) => {
                !k.is_alive()
                    || !k.python_path.eq_ignore_ascii_case(&python_path)
                    || (!cwd.is_empty() && !k.cwd.eq_ignore_ascii_case(&cwd))
            }
            None => true,
        };

        let kernel_arc = if needs_new {
            let spawned = Arc::new(NotebookKernel::spawn(&python_path, &cwd)?);
            let old = {
                let mut map = kernels
                    .lock()
                    .map_err(|_| "Notebook manager lock poisoned".to_string())?;
                map.insert(notebook_id.clone(), Arc::clone(&spawned))
            };
            if let Some(old_k) = old {
                old_k.kill();
            }
            spawned
        } else {
            existing.unwrap()
        };

        let res = kernel_arc.execute(&code);
        if res.is_err() {
            kernel_arc.kill();
            if let Ok(mut map) = kernels.lock() {
                if map
                    .get(&notebook_id)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &kernel_arc))
                {
                    map.remove(&notebook_id);
                }
            }
        }
        res
    })
    .await
    .map_err(|e| format!("Notebook execution task failed: {}", e))?
}

#[tauri::command]
pub async fn nb_restart_kernel(
    state: State<'_, NotebookManager>,
    notebook_id: String,
    python_path: String,
    cwd: String,
) -> Result<(), String> {
    let kernels = Arc::clone(&state.kernels);
    tauri::async_runtime::spawn_blocking(move || {
        let old = {
            let mut map = kernels
                .lock()
                .map_err(|_| "Notebook manager lock poisoned".to_string())?;
            map.remove(&notebook_id)
        };
        if let Some(old_k) = old {
            old_k.kill();
        }

        let spawned = Arc::new(NotebookKernel::spawn(&python_path, &cwd)?);
        let replaced = {
            let mut map = kernels
                .lock()
                .map_err(|_| "Notebook manager lock poisoned".to_string())?;
            map.insert(notebook_id, spawned)
        };
        if let Some(prev_k) = replaced {
            prev_k.kill();
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Kernel restart task failed: {}", e))?
}

#[tauri::command]
pub async fn nb_stop_kernel(
    state: State<'_, NotebookManager>,
    notebook_id: String,
) -> Result<(), String> {
    let kernels = Arc::clone(&state.kernels);
    tauri::async_runtime::spawn_blocking(move || {
        let old = {
            let mut map = kernels
                .lock()
                .map_err(|_| "Notebook manager lock poisoned".to_string())?;
            map.remove(&notebook_id)
        };
        if let Some(old_k) = old {
            old_k.kill();
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Kernel stop task failed: {}", e))?
}
