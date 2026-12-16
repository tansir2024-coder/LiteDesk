import { invoke } from "@tauri-apps/api/core";
import { marked } from "marked";
import katex from "katex";
import type {
  FileEntry,
  FileKind,
  NbExecResult,
  PythonEnv,
  SearchFileMatch,
  TextFileResult,
  TextSearchMatch,
} from "./types";

// ── Streaming Local File Protocol ────────────────────────────────────────────
export function localFileUrl(path: string, v?: number): string {
  return `http://localfile.localhost/?path=${encodeURIComponent(path)}${v ? `&v=${v}` : ""}`;
}

// ── File Classification ──────────────────────────────────────────────────────
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mkv", "mov"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "flac", "m4a"]);
const SHEET_EXTS = new Set(["xlsx", "xls"]);
const BINARY_EXTS = new Set([
  "pt", "pth", "ckpt", "safetensors", "onnx", "bin", "npy", "npz", "pkl",
  "exe", "dll", "so", "dylib", "tar", "gz", "7z", "rar",
  "doc", "ppt", "db", "sqlite", "cok", "img", "iso",
]);

export function getFileKind(extRaw: string): FileKind {
  const ext = extRaw.toLowerCase().replace(/^\./, "");
  if (ext === "ipynb") return "notebook";
  if (ext === "pdf") return "pdf";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (ext === "docx") return "docx";
  if (SHEET_EXTS.has(ext)) return "sheet";
  if (ext === "pptx") return "pptx";
  if (ext === "zip") return "archive";
  if (BINARY_EXTS.has(ext)) return "binary";
  return "text";
}

// ── Path & Formatting Helpers ────────────────────────────────────────────────
export function basename(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function dirname(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  if (idx < 0) return "";
  if (idx === 2 && cleaned[1] === ":") return cleaned.slice(0, 3);
  return cleaned.slice(0, idx);
}

export function getExt(p: string): string {
  const name = basename(p);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[u]}`;
}

export function formatTime(unixMs: number): string {
  if (!unixMs) return "-";
  try {
    return new Date(unixMs).toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "-";
  }
}

// ── Local Path Resolver for Markdown/HTML Embedded Media ─────────────────────
function resolveLocalPath(rawSrc: string, baseDir: string): string | null {
  const trimmed = rawSrc.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:") ||
    lower.startsWith("blob:") ||
    lower.startsWith("//")
  ) {
    return null;
  }

  // Strip ?query / #hash and decode URI-encoded spaces/CJK characters
  let cleaned = trimmed.split(/[?#]/, 1)[0];
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep original if malformed percent-encoding
  }

  // Handle file:///D:/path or file://D:/path
  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/\/?/i, "");
  }

  // Normalize slashes
  const normBase = baseDir.replace(/\//g, "\\").replace(/\\+$/, "");
  const normSrc = cleaned.replace(/\//g, "\\");

  let combined: string;
  if (/^[A-Za-z]:\\/.test(normSrc) || normSrc.startsWith("\\\\")) {
    combined = normSrc;
  } else if (/^[A-Za-z]:/.test(normSrc)) {
    combined = normSrc.slice(0, 2) + "\\" + normSrc.slice(2);
  } else if (normSrc.startsWith("\\") && /^[A-Za-z]:/.test(normBase)) {
    combined = normBase.slice(0, 2) + normSrc;
  } else {
    combined = normBase ? `${normBase}\\${normSrc}` : normSrc;
  }

  // Resolve "." and ".." segments cleanly on Windows paths
  const driveMatch = /^([A-Za-z]:)\\(.*)$/.exec(combined);
  if (!driveMatch) return combined;
  const drive = driveMatch[1];
  const parts = driveMatch[2].split("\\");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return `${drive}\\${stack.join("\\")}`;
}

// ── HTML Sanitizer (Zero-Dependency DOMParser) ───────────────────────────────
const BLOCKED_TAGS = "script,iframe,object,embed,form,base,meta,link";
const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction"]);
const MEDIA_TAGS = new Set(["IMG", "VIDEO", "AUDIO", "SOURCE"]);

export function sanitizeHtml(html: string, baseDir?: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(BLOCKED_TAGS).forEach((el) => el.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc") {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name)) {
        const val = attr.value.trim().replace(/[\u0000-\u0020]+/g, "").toLowerCase();
        if (
          val.startsWith("javascript:") ||
          val.startsWith("vbscript:") ||
          (val.startsWith("data:") && !val.startsWith("data:image/"))
        ) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (baseDir && name === "src" && MEDIA_TAGS.has(el.tagName)) {
          const resolved = resolveLocalPath(attr.value, baseDir);
          if (resolved) {
            el.setAttribute("src", localFileUrl(resolved));
          }
        }
      }
    }
  });
  return doc.body.innerHTML;
}

// ── Markdown + KaTeX Rendering ───────────────────────────────────────────────
marked.setOptions({
  gfm: true,
  breaks: false,
});

export function renderMarkdownWithMath(src: string): string {
  if (!src) return "";
  const tokens: string[] = [];
  const stash = (html: string) => {
    const id = tokens.length;
    tokens.push(html);
    return `@@MATH_TOKEN_${id}@@`;
  };

  // Protect fenced code blocks & inline code from math substitution
  let text = src.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => stash(m));

  // Display math $$...$$
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    try {
      return stash(
        `<div class="katex-block">${katex.renderToString(expr.trim(), {
          displayMode: true,
          throwOnError: false,
        })}</div>`,
      );
    } catch {
      return stash(`<pre class="math-error">${expr}</pre>`);
    }
  });

  // Display math \[...\]
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr: string) => {
    try {
      return stash(
        `<div class="katex-block">${katex.renderToString(expr.trim(), {
          displayMode: true,
          throwOnError: false,
        })}</div>`,
      );
    } catch {
      return stash(`<pre class="math-error">${expr}</pre>`);
    }
  });

  // Inline math $...$ (avoid matching currency like $5 and $10 across newlines)
  text = text.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (full, prefix: string, expr: string) => {
    const trimmed = expr.trim();
    if (!trimmed) return full;
    try {
      return (
        prefix +
        stash(
          katex.renderToString(trimmed, {
            displayMode: false,
            throwOnError: false,
          }),
        )
      );
    } catch {
      return full;
    }
  });

  // Inline math \(...\)
  text = text.replace(/\\\((.+?)\\\)/g, (_, expr: string) => {
    try {
      return stash(
        katex.renderToString(expr.trim(), {
          displayMode: false,
          throwOnError: false,
        }),
      );
    } catch {
      return expr;
    }
  });

  // Restore code blocks before marked parses them, keep math HTML stashed
  const codeRestored = text.replace(/@@MATH_TOKEN_(\d+)@@/g, (placeholder, idxStr: string) => {
    const val = tokens[Number(idxStr)];
    return val.startsWith("`") ? val : placeholder;
  });

  const html = marked.parse(codeRestored, { async: false }) as string;

  return html.replace(/@@MATH_TOKEN_(\d+)@@/g, (_, idxStr: string) => {
    return tokens[Number(idxStr)] ?? "";
  });
}

// ── Tauri Filesystem Commands ────────────────────────────────────────────────
export const api = {
  listDir: (path: string) => invoke<FileEntry[]>("list_dir", { path }),

  readTextFile: (path: string, maxBytes?: number) =>
    invoke<TextFileResult>("read_text_file", maxBytes !== undefined ? { path, maxBytes } : { path }),

  writeTextFile: (path: string, content: string) =>
    invoke<number>("write_text_file", { path, content }),

  getFileMeta: (path: string) => invoke<FileEntry>("get_file_meta", { path }),

  createEntry: (parentDir: string, name: string, isDir: boolean) =>
    invoke<FileEntry>("create_entry", { parentDir, name, isDir }),

  renameEntry: (oldPath: string, newName: string) =>
    invoke<FileEntry>("rename_entry", { oldPath, newName }),

  deleteEntry: (path: string) => invoke<void>("delete_entry", { path }),

  revealInExplorer: (path: string) => invoke<void>("reveal_in_explorer", { path }),

  openWithDefault: (path: string) => invoke<void>("open_with_default", { path }),

  searchFiles: (root: string, query: string, maxResults = 100) =>
    invoke<SearchFileMatch[]>("search_files", { root, query, maxResults }),

  searchInFiles: (root: string, query: string, caseSensitive = false, maxResults = 300) =>
    invoke<TextSearchMatch[]>("search_in_files", { root, query, caseSensitive, maxResults }),

  // ── Terminal (ConPTY) ────────────────────────────────────────────────────
  ptySpawn: (cwd: string, cols: number, rows: number, pythonPath?: string | null) =>
    invoke<string>("pty_spawn", { cwd, cols, rows, pythonPath: pythonPath ?? null }),

  ptyWrite: (termId: string, data: string) => invoke<void>("pty_write", { termId, data }),

  ptyResize: (termId: string, cols: number, rows: number) =>
    invoke<void>("pty_resize", { termId, cols, rows }),

  ptyKill: (termId: string) => invoke<void>("pty_kill", { termId }),

  // ── Python & Notebook ────────────────────────────────────────────────────
  discoverPythonEnvs: (workspaceRoot?: string | null) =>
    invoke<PythonEnv[]>("discover_python_envs", { workspaceRoot: workspaceRoot ?? null }),

  nbExecuteCell: (notebookId: string, pythonPath: string, cwd: string, code: string) =>
    invoke<NbExecResult>("nb_execute_cell", { notebookId, pythonPath, cwd, code }),

  nbRestartKernel: (notebookId: string, pythonPath: string, cwd: string) =>
    invoke<void>("nb_restart_kernel", { notebookId, pythonPath, cwd }),

  nbStopKernel: (notebookId: string) => invoke<void>("nb_stop_kernel", { notebookId }),

  // ── App Utility ──────────────────────────────────────────────────────────
  getAppMemoryMb: () => invoke<number>("get_app_memory_mb", {}),

  getStartupPath: () => invoke<string | null>("get_startup_path", {}),

  openPopoutWindow: (opts: {
    filePath?: string | null;
    terminalCwd?: string | null;
    workspaceRoot?: string | null;
    title?: string | null;
  }) =>
    invoke<void>("open_popout_window", {
      filePath: opts.filePath ?? null,
      terminalCwd: opts.terminalCwd ?? null,
      workspaceRoot: opts.workspaceRoot ?? null,
      title: opts.title ?? null,
    }),
};
