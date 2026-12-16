import React, { useCallback, useEffect, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderOpen,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, basename, formatSize, formatTime, localFileUrl, sanitizeHtml } from "../api";
import { useAppContext } from "../context";
import type { FileEntry, FilePanelParams } from "../types";
import { FileIcon } from "./FileIcon";
import { PdfViewer } from "./PdfViewer";

interface SheetData {
  names: string[];
  rowsBySheet: Record<string, string[][]>;
}

interface SlideItem {
  index: number;
  lines: string[];
}

interface ArchiveEntry {
  name: string;
  isDir: boolean;
  size: number;
}

const SHEET_PAGE_SIZE = 200;

export const PreviewPanel: React.FC<IDockviewPanelProps<FilePanelParams>> = ({ api: panelApi, params }) => {
  const { path, ext, kind } = params;
  const { setStatusInfo, toast } = useAppContext();

  const [version, setVersion] = useState<number>(params.version ?? Date.now());
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [imgNatural, setImgNatural] = useState<{ w: number; h: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const imgStageRef = useRef<HTMLDivElement>(null);

  // Office / Archive / Binary states
  const [docxHtml, setDocxHtml] = useState("");
  const [sheetData, setSheetData] = useState<SheetData | null>(null);
  const [activeSheet, setActiveSheet] = useState("");
  const [sheetPage, setSheetPage] = useState(0);
  const [slides, setSlides] = useState<SlideItem[]>([]);
  const [archiveItems, setArchiveItems] = useState<ArchiveEntry[]>([]);
  const [meta, setMeta] = useState<FileEntry | null>(null);

  // Sync version when LaTeX "对照 PDF" updates panel params
  useEffect(() => {
    const disposable = panelApi.onDidParametersChange((ev) => {
      const nextV = (ev as Partial<FilePanelParams>).version;
      if (nextV) setVersion(nextV);
    });
    return () => disposable.dispose();
  }, [panelApi]);

  // Update status bar when focused
  useEffect(() => {
    const updateStatus = () => {
      setStatusInfo({
        language: ext ? ext.toUpperCase() : kind.toUpperCase(),
        encoding: kind === "pdf" ? "PDF" : kind.toUpperCase(),
      });
    };
    if (panelApi.isActive) updateStatus();
    const d = panelApi.onDidActiveChange((ev) => {
      if (ev.isActive) updateStatus();
    });
    return () => d.dispose();
  }, [panelApi, ext, kind, setStatusInfo]);

  const loadContent = useCallback(
    async (signal: AbortSignal, isCancelled: () => boolean) => {
      setError(null);
      if (kind === "binary") {
        setLoading(true);
        try {
          const m = await api.getFileMeta(path);
          if (!isCancelled()) setMeta(m);
        } catch (err) {
          if (!isCancelled()) setError(String(err));
        } finally {
          if (!isCancelled()) setLoading(false);
        }
        return;
      }

      if (kind !== "docx" && kind !== "sheet" && kind !== "pptx" && kind !== "archive") {
        return;
      }

      setLoading(true);
      try {
        const resp = await fetch(localFileUrl(path, version), { signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        if (isCancelled()) return;

        if (kind === "docx") {
          const mammoth = await import("mammoth");
          const result = await mammoth.convertToHtml({ arrayBuffer: buf });
          if (!isCancelled()) setDocxHtml(sanitizeHtml(result.value));
        } else if (kind === "sheet") {
          const XLSX = await import("xlsx");
          const wb = XLSX.read(buf, { type: "array" });
          const rowsBySheet: Record<string, string[][]> = {};
          for (const name of wb.SheetNames) {
            const sheet = wb.Sheets[name];
            const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" });
            rowsBySheet[name] = aoa.map((row) =>
              Array.isArray(row) ? row.map((cell) => (cell == null ? "" : String(cell))) : [],
            );
          }
          if (!isCancelled()) {
            setSheetData({ names: wb.SheetNames, rowsBySheet });
            setActiveSheet(wb.SheetNames[0] ?? "");
            setSheetPage(0);
          }
        } else if (kind === "pptx") {
          const JSZip = (await import("jszip")).default;
          const zip = await JSZip.loadAsync(buf);
          const slideFiles = Object.keys(zip.files)
            .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
            .sort((a, b) => {
              const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
              const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
              return na - nb;
            });
          const parser = new DOMParser();
          const parsedSlides: SlideItem[] = [];
          for (let i = 0; i < slideFiles.length; i++) {
            const xmlText = await zip.files[slideFiles[i]].async("string");
            if (isCancelled()) return;
            const doc = parser.parseFromString(xmlText, "application/xml");
            const paragraphs = Array.from(doc.getElementsByTagNameNS("*", "p"));
            const lines: string[] = [];
            for (const p of paragraphs) {
              const runs = Array.from(p.getElementsByTagNameNS("*", "t"))
                .map((n) => n.textContent ?? "")
                .join("")
                .trim();
              if (runs) lines.push(runs);
            }
            parsedSlides.push({ index: i + 1, lines });
          }
          if (!isCancelled()) setSlides(parsedSlides);
        } else if (kind === "archive") {
          const JSZip = (await import("jszip")).default;
          const zip = await JSZip.loadAsync(buf);
          const items: ArchiveEntry[] = [];
          zip.forEach((relativePath, file) => {
            const internal = file as unknown as { _data?: { uncompressedSize?: number } };
            items.push({
              name: relativePath,
              isDir: file.dir,
              size: internal._data?.uncompressedSize ?? 0,
            });
          });
          items.sort((a, b) => a.name.localeCompare(b.name));
          if (!isCancelled()) setArchiveItems(items);
        }
      } catch (err) {
        if (!isCancelled() && !(err instanceof DOMException && err.name === "AbortError")) {
          setError(String(err));
        }
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [kind, path, version],
  );

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    void loadContent(controller.signal, () => cancelled);
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [loadContent]);

  // Smooth Ctrl + Mouse Wheel zoom inside Image stage (15% - 800%)
  useEffect(() => {
    if (kind !== "image") return;
    const stage = imgStageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom((prev) => {
        const current = prev === "fit" ? 1 : prev;
        return Math.min(8.0, Math.max(0.15, Number((current * factor).toFixed(3))));
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [kind]);

  const openExternal = () => {
    void api.openWithDefault(path).catch((e) => toast(String(e), "error"));
  };

  const reveal = () => {
    void api.revealInExplorer(path).catch((e) => toast(String(e), "error"));
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      toast("已复制路径");
    } catch {
      toast("复制路径失败", "error");
    }
  };

  const fileUrl = localFileUrl(path, version);

  // ── PDF ────────────────────────────────────────────────────────────────────
  if (kind === "pdf") {
    return (
      <PdfViewer
        path={path}
        version={version}
        onReload={() => setVersion(Date.now())}
        onOpenExternal={openExternal}
      />
    );
  }

  // ── Image ──────────────────────────────────────────────────────────────────
  if (kind === "image") {
    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
            <FileIcon ext={ext} size={14} />
            <span className="ld-panel-path" title={path}>
              {basename(path)}
            </span>
          </div>
          <div className="ld-panel-toolbar-group">
            <button
              className="ld-btn ld-btn-icon"
              title="缩小"
              onClick={() => setZoom((z) => Math.max(0.15, Number(((z === "fit" ? 1 : z) / 1.2).toFixed(2))))}
            >
              <ZoomOut size={14} strokeWidth={1.6} />
            </button>
            <span className="ld-badge">{zoom === "fit" ? "适应" : `${Math.round(zoom * 100)}%`}</span>
            <button
              className="ld-btn ld-btn-icon"
              title="放大"
              onClick={() => setZoom((z) => Math.min(8.0, Number(((z === "fit" ? 1 : z) * 1.2).toFixed(2))))}
            >
              <ZoomIn size={14} strokeWidth={1.6} />
            </button>
            <button className="ld-btn ld-btn-sm ld-btn-outline" onClick={() => setZoom("fit")}>
              <Maximize2 size={12} strokeWidth={1.6} />
              适应窗口
            </button>
            <button className="ld-btn ld-btn-sm ld-btn-outline" onClick={openExternal}>
              <ExternalLink size={12} strokeWidth={1.6} />
              外部打开
            </button>
          </div>
        </div>
        <div
          ref={imgStageRef}
          className="ld-image-stage"
          onDoubleClick={() => setZoom("fit")}
          title="Ctrl+滚轮缩放，双击适应窗口"
        >
          <img
            src={fileUrl}
            alt={basename(path)}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth && el.naturalHeight) {
                setImgNatural({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
            style={
              zoom === "fit"
                ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }
                : imgNatural
                  ? {
                      width: `${Math.round(imgNatural.w * zoom)}px`,
                      height: `${Math.round(imgNatural.h * zoom)}px`,
                      maxWidth: "none",
                      maxHeight: "none",
                    }
                  : { zoom }
            }
          />
        </div>
      </div>
    );
  }

  // ── Video / Audio ──────────────────────────────────────────────────────────
  if (kind === "video" || kind === "audio") {
    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
            <FileIcon ext={ext} size={14} />
            <span className="ld-panel-path" title={path}>
              {basename(path)}
            </span>
          </div>
          <button className="ld-btn ld-btn-outline ld-btn-sm" onClick={openExternal}>
            <ExternalLink size={12} strokeWidth={1.6} />
            外部打开
          </button>
        </div>
        <div className="ld-media-stage">
          {kind === "video" ? (
            <video src={fileUrl} controls />
          ) : (
            <>
              <FileIcon ext={ext} size={36} />
              <div style={{ fontWeight: 500 }}>{basename(path)}</div>
              <audio src={fileUrl} controls />
            </>
          )}
        </div>
      </div>
    );
  }

  // ── DOCX ───────────────────────────────────────────────────────────────────
  if (kind === "docx") {
    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
            <FileIcon ext="docx" size={14} />
            <span className="ld-panel-path" title={path}>
              {basename(path)}
            </span>
          </div>
          <button className="ld-btn ld-btn-primary ld-btn-sm" onClick={openExternal}>
            <ExternalLink size={12} strokeWidth={1.6} />
            用 Word 打开
          </button>
        </div>
        {error && <div className="ld-banner error">解析失败：{error}</div>}
        <div className="ld-docx-body">
          {loading ? (
            <div style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
              正在解析 Word 文档...
            </div>
          ) : (
            <div className="ld-docx-page" dangerouslySetInnerHTML={{ __html: docxHtml }} />
          )}
        </div>
      </div>
    );
  }

  // ── XLSX / XLS ─────────────────────────────────────────────────────────────
  if (kind === "sheet") {
    const rows = sheetData?.rowsBySheet[activeSheet] ?? [];
    const totalPages = Math.max(1, Math.ceil(rows.length / SHEET_PAGE_SIZE));
    const pageRows = rows.slice(sheetPage * SHEET_PAGE_SIZE, (sheetPage + 1) * SHEET_PAGE_SIZE);
    const maxCols = pageRows.reduce((m, r) => Math.max(m, r.length), 0);

    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0, overflowX: "auto" }}>
            {sheetData?.names.map((name) => (
              <button
                key={name}
                className={`ld-btn ld-btn-sm${activeSheet === name ? " ld-btn-active" : ""}`}
                onClick={() => {
                  setActiveSheet(name);
                  setSheetPage(0);
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="ld-panel-toolbar-group">
            {rows.length > SHEET_PAGE_SIZE && (
              <>
                <button
                  className="ld-btn ld-btn-icon"
                  disabled={sheetPage === 0}
                  onClick={() => setSheetPage((p) => Math.max(0, p - 1))}
                >
                  <ChevronLeft size={14} strokeWidth={1.6} />
                </button>
                <span className="ld-badge">
                  {sheetPage + 1} / {totalPages} 页（共 {rows.length} 行）
                </span>
                <button
                  className="ld-btn ld-btn-icon"
                  disabled={sheetPage + 1 >= totalPages}
                  onClick={() => setSheetPage((p) => Math.min(totalPages - 1, p + 1))}
                >
                  <ChevronRight size={14} strokeWidth={1.6} />
                </button>
              </>
            )}
            <button className="ld-btn ld-btn-primary ld-btn-sm" onClick={openExternal}>
              <ExternalLink size={12} strokeWidth={1.6} />
              用 Excel 打开
            </button>
          </div>
        </div>
        {error && <div className="ld-banner error">解析失败：{error}</div>}
        <div className="ld-table-wrap">
          {loading ? (
            <div style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
              正在解析电子表格...
            </div>
          ) : (
            <table className="ld-data-table">
              <thead>
                <tr>
                  <th style={{ width: 46, color: "var(--text-faint)" }}>#</th>
                  {Array.from({ length: maxCols }).map((_, c) => (
                    <th key={c}>{String.fromCharCode(65 + (c % 26))}{c >= 26 ? Math.floor(c / 26) : ""}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    <td style={{ color: "var(--text-faint)" }}>{sheetPage * SHEET_PAGE_SIZE + rIdx + 1}</td>
                    {Array.from({ length: maxCols }).map((_, cIdx) => (
                      <td key={cIdx} title={row[cIdx] ?? ""}>
                        {row[cIdx] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  // ── PPTX ───────────────────────────────────────────────────────────────────
  if (kind === "pptx") {
    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
            <FileIcon ext="pptx" size={14} />
            <span className="ld-panel-path" title={path}>
              {basename(path)} · 共 {slides.length} 页幻灯片（纯文本预览）
            </span>
          </div>
          <button className="ld-btn ld-btn-primary ld-btn-sm" onClick={openExternal}>
            <ExternalLink size={12} strokeWidth={1.6} />
            用 PowerPoint 打开
          </button>
        </div>
        {error && <div className="ld-banner error">解析失败：{error}</div>}
        <div className="ld-slides-wrap">
          {loading ? (
            <div style={{ color: "var(--text-muted)", padding: 40 }}>正在提取幻灯片内容...</div>
          ) : slides.length === 0 ? (
            <div style={{ color: "var(--text-muted)", padding: 40 }}>未提取到文本内容</div>
          ) : (
            slides.map((slide) => (
              <div key={slide.index} className="ld-slide-card">
                <div className="ld-slide-num">Slide {slide.index}</div>
                {slide.lines.length === 0 ? (
                  <div style={{ color: "var(--text-faint)", fontSize: 12 }}>（无文本内容）</div>
                ) : (
                  slide.lines.map((line, i) => (
                    <div
                      key={i}
                      className="ld-slide-line"
                      style={i === 0 ? { fontWeight: 600, fontSize: 15 } : undefined}
                    >
                      {line}
                    </div>
                  ))
                )}
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // ── Archive (.zip) ─────────────────────────────────────────────────────────
  if (kind === "archive") {
    return (
      <div className="ld-panel">
        <div className="ld-panel-toolbar">
          <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
            <FileIcon ext="zip" size={14} />
            <span className="ld-panel-path" title={path}>
              {basename(path)} · {archiveItems.length} 项
            </span>
          </div>
          <button className="ld-btn ld-btn-outline ld-btn-sm" onClick={openExternal}>
            <ExternalLink size={12} strokeWidth={1.6} />
            外部打开
          </button>
        </div>
        {error && <div className="ld-banner error">解析失败：{error}</div>}
        <div className="ld-table-wrap">
          {loading ? (
            <div style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
              正在读取压缩包目录...
            </div>
          ) : (
            <table className="ld-data-table">
              <thead>
                <tr>
                  <th>路径</th>
                  <th style={{ width: 100 }}>类型</th>
                  <th style={{ width: 110 }}>原始大小</th>
                </tr>
              </thead>
              <tbody>
                {archiveItems.map((item) => (
                  <tr key={item.name}>
                    <td title={item.name}>{item.name}</td>
                    <td>{item.isDir ? "文件夹" : "文件"}</td>
                    <td>{item.isDir ? "-" : formatSize(item.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  // ── Binary / Fallback Card ─────────────────────────────────────────────────
  return (
    <div className="ld-panel">
      <div className="ld-binary-wrap">
        <div className="ld-binary-card">
          <div className="ld-binary-head">
            <FileIcon ext={ext} size={28} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis" }}>
                {basename(path)}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                二进制或暂不支持内嵌预览的文件类型
              </div>
            </div>
          </div>

          <div className="ld-binary-meta">
            <span className="ld-binary-meta-k">路径</span>
            <span className="ld-binary-meta-v">{path}</span>
            <span className="ld-binary-meta-k">大小</span>
            <span className="ld-binary-meta-v">{meta ? formatSize(meta.size) : loading ? "..." : "-"}</span>
            <span className="ld-binary-meta-k">修改时间</span>
            <span className="ld-binary-meta-v">{meta ? formatTime(meta.modified) : loading ? "..." : "-"}</span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button className="ld-btn ld-btn-primary" onClick={openExternal}>
              <ExternalLink size={13} strokeWidth={1.6} />
              用默认应用打开
            </button>
            <button className="ld-btn ld-btn-outline" onClick={reveal}>
              <FolderOpen size={13} strokeWidth={1.6} />
              在资源管理器中显示
            </button>
            <button className="ld-btn ld-btn-outline" onClick={() => void copyPath()}>
              <Copy size={13} strokeWidth={1.6} />
              复制路径
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
