# LiteDesk Frontend <-> Rust Backend API Contract

All Tauri commands use `snake_case` names and camelCase/snake_case matching the TypeScript & Rust structs below.
Note: Tauri v2 automatically converts JS camelCase invoke arguments to Rust snake_case parameter names (e.g. JS `{ parentDir, isDir }` -> Rust `parent_dir, is_dir`). To prevent any mismatch, ALL Rust command parameters use `snake_case` and JS `invoke()` calls MUST pass the matching `camelCase` keys listed below, while returned JSON structs use `camelCase` (`#[serde(rename_all = "camelCase")]`).

## 1. Custom Streaming Protocol (`localfile`)
- Registered in Rust as `register_uri_scheme_protocol("localfile", ...)`.
- Frontend URL helper (Windows Tauri v2):
  `http://localfile.localhost/?path=${encodeURIComponent(absPath)}&v=${cacheBust}`
- Rust decodes `path` query param, validates file exists, sets `Content-Type` by extension (`application/pdf`, `image/*`, `video/*`, `audio/*`, `application/octet-stream`), adds `Access-Control-Allow-Origin: *`, and supports HTTP `Range` (`206 Partial Content`) for video/audio streaming.

## 2. Filesystem Commands
### Types (`#[serde(rename_all = "camelCase")]`)
```ts
export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number; // unix ms
  ext: string;      // lowercase without dot, e.g. "py", "pdf", ""
}

export interface TextFileResult {
  content: string;
  size: number;
  modified: number;
  truncated: boolean;
  isBinary: boolean;
}

export interface SearchFileMatch {
  name: string;
  path: string;
  relPath: string;
  ext: string;
}

export interface TextSearchMatch {
  path: string;
  relPath: string;
  line: number;
  text: string;
}
```

### Commands
- `list_dir` args: `{ path: string }` -> `FileEntry[]` (dirs first, alpha case-insensitive)
- `read_text_file` args: `{ path: string, maxBytes?: number }` -> `TextFileResult` (default `maxBytes = 5_242_880`)
- `write_text_file` args: `{ path: string, content: string }` -> `number` (new `modified` unix ms)
- `get_file_meta` args: `{ path: string }` -> `FileEntry`
- `create_entry` args: `{ parentDir: string, name: string, isDir: boolean }` -> `FileEntry`
- `rename_entry` args: `{ oldPath: string, newName: string }` -> `FileEntry`
- `delete_entry` args: `{ path: string }` -> `void`
- `reveal_in_explorer` args: `{ path: string }` -> `void`
- `open_with_default` args: `{ path: string }` -> `void`
- `search_files` args: `{ root: string, query: string, maxResults?: number }` -> `SearchFileMatch[]`
- `search_in_files` args: `{ root: string, query: string, caseSensitive?: boolean, maxResults?: number }` -> `TextSearchMatch[]`

## 3. Terminal (ConPTY) Commands & Events
- `pty_spawn` args: `{ cwd: string, cols: number, rows: number, pythonPath?: string | null }` -> `string` (`termId`)
- `pty_write` args: `{ termId: string, data: string }` -> `void`
- `pty_resize` args: `{ termId: string, cols: number, rows: number }` -> `void`
- `pty_kill` args: `{ termId: string }` -> `void`
- Event `"pty-output"`: `{ id: string, data: string }`
- Event `"pty-exit"`: `{ id: string }`

## 4. Python Env & Lightweight Notebook (`.ipynb`) Commands
### Types (`#[serde(rename_all = "camelCase")]`)
```ts
export interface PythonEnv {
  label: string;
  path: string;
  version: string;
  kind: "venv" | "conda" | "system" | "custom";
}

export interface NbOutput {
  outputType: "stream" | "display_data" | "execute_result" | "error";
  name?: string;
  text?: string;
  data?: Record<string, string>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface NbExecResult {
  executionCount: number;
  outputs: NbOutput[];
}
```
### Commands
- `discover_python_envs` args: `{ workspaceRoot?: string | null }` -> `PythonEnv[]`
- `nb_execute_cell` args: `{ notebookId: string, pythonPath: string, cwd: string, code: string }` -> `NbExecResult` (auto-starts worker if not running; captures stdout/stderr, last expression repr & `_repr_html_`, and `matplotlib` figures as `image/png` base64!)
- `nb_restart_kernel` args: `{ notebookId: string, pythonPath: string, cwd: string }` -> `void`
- `nb_stop_kernel` args: `{ notebookId: string }` -> `void`

## 5. App Utility Commands
- `get_app_memory_mb` args: `{}` -> `number` (working set MB of main process)
- `get_startup_path` args: `{}` -> `string | null`
