mod fs_ops;
mod notebook;
mod pty;

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::Manager;

static POPOUT_COUNTER: AtomicU64 = AtomicU64::new(0);

const RANGE_CHUNK_SIZE: u64 = 4 * 1024 * 1024; // 4 MB max per open-ended range response
const MAX_EXPLICIT_RANGE_SIZE: u64 = 16 * 1024 * 1024; // 16 MB cap for explicit range requests

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("ogv") => "video/ogg",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("flac") => "audio/flac",
        Some("ogg") | Some("oga") => "audio/ogg",
        Some("m4a") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("txt") | Some("md") | Some("csv") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn parse_byte_range(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
    let spec = range_header.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (start_str, end_str) = first_range.split_once('-')?;

    if total_len == 0 {
        return None;
    }

    if start_str.is_empty() {
        // Suffix range: bytes=-500
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }

    let end = if end_str.trim().is_empty() {
        (start + RANGE_CHUNK_SIZE - 1).min(total_len - 1)
    } else {
        let requested_end: u64 = end_str.trim().parse().ok()?;
        let clamped = requested_end.min(total_len - 1);
        if clamped < start {
            return None;
        }
        clamped.min(start + MAX_EXPLICIT_RANGE_SIZE - 1)
    };

    Some((start, end))
}

fn handle_localfile_request(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.method() == tauri::http::Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let query = request.uri().query().unwrap_or("");
    let raw_path = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("path="));

    let Some(raw_path) = raw_path else {
        return error_response(StatusCode::BAD_REQUEST, "Missing path query parameter");
    };

    let Ok(decoded) = urlencoding::decode(raw_path) else {
        return error_response(StatusCode::BAD_REQUEST, "Invalid percent-encoding in path");
    };

    let file_path = Path::new(decoded.as_ref());
    let Ok(mut file) = File::open(file_path) else {
        return error_response(StatusCode::NOT_FOUND, "File not found");
    };
    let Ok(meta) = file.metadata() else {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file metadata");
    };
    if !meta.is_file() {
        return error_response(StatusCode::NOT_FOUND, "Path is not a file");
    }

    let total_len = meta.len();
    let mime = mime_for_path(file_path);

    if request.method() == tauri::http::Method::HEAD {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::CONTENT_DISPOSITION, "inline")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Accept-Ranges, Content-Length",
            )
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    if let Some(range_val) = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
    {
        let Some((start, end)) = parse_byte_range(range_val, total_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", total_len))
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        };

        let chunk_len = end - start + 1;
        if file.seek(SeekFrom::Start(start)).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to seek file");
        }

        let mut buf = Vec::with_capacity(chunk_len as usize);
        if file.take(chunk_len).read_to_end(&mut buf).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file range");
        }
        if buf.is_empty() {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", total_len))
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        }

        let actual_end = start + (buf.len() as u64) - 1;
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
            .header(
                header::CONTENT_RANGE,
                format!("bytes {}-{}/{}", start, actual_end, total_len),
            )
            .header(header::CONTENT_LENGTH, buf.len().to_string())
            .header(header::CONTENT_DISPOSITION, "inline")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Accept-Ranges, Content-Length",
            )
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let mut buf = Vec::with_capacity(total_len.min(8 * 1024 * 1024) as usize);
    if file.read_to_end(&mut buf).is_err() {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, buf.len().to_string())
        .header(header::CONTENT_DISPOSITION, "inline")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Accept-Ranges, Content-Length",
        )
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

#[tauri::command]
async fn open_popout_window(
    app: tauri::AppHandle,
    file_path: Option<String>,
    terminal_cwd: Option<String>,
    workspace_root: Option<String>,
    title: Option<String>,
) -> Result<(), String> {
    let id = POPOUT_COUNTER.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("popout-{}", id);

    let mut url = String::from("index.html?popout=1");
    if let Some(file) = file_path.filter(|s| !s.is_empty()) {
        url.push_str("&file=");
        url.push_str(&urlencoding::encode(&file));
    }
    if let Some(cwd) = terminal_cwd.filter(|s| !s.is_empty()) {
        url.push_str("&termCwd=");
        url.push_str(&urlencoding::encode(&cwd));
    }
    if let Some(ws) = workspace_root.filter(|s| !s.is_empty()) {
        url.push_str("&workspace=");
        url.push_str(&urlencoding::encode(&ws));
    }

    let win_title = title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "LiteDesk".to_string());

    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(url.into()))
        .title(win_title)
        .inner_size(1040.0, 740.0)
        .min_inner_size(640.0, 440.0)
        .resizable(true)
        .center()
        .decorations(false)
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| format!("Failed to open popout window: {}", e))?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(pty::PtyManager::default())
        .manage(notebook::NotebookManager::default())
        .register_asynchronous_uri_scheme_protocol("localfile", |_ctx, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(handle_localfile_request(request));
            });
        })
        .invoke_handler(tauri::generate_handler![
            open_popout_window,
            fs_ops::list_dir,
            fs_ops::read_text_file,
            fs_ops::write_text_file,
            fs_ops::get_file_meta,
            fs_ops::create_entry,
            fs_ops::rename_entry,
            fs_ops::delete_entry,
            fs_ops::reveal_in_explorer,
            fs_ops::open_with_default,
            fs_ops::search_files,
            fs_ops::search_in_files,
            fs_ops::get_app_memory_mb,
            fs_ops::get_startup_path,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            notebook::discover_python_envs,
            notebook::nb_execute_cell,
            notebook::nb_restart_kernel,
            notebook::nb_stop_kernel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building LiteDesk");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            app_handle.state::<pty::PtyManager>().kill_all();
            app_handle.state::<notebook::NotebookManager>().stop_all();
        }
    });
}
