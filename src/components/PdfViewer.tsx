import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ListTree,
  Maximize2,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/types/src/display/api";
import { basename, localFileUrl } from "../api";
import { FileIcon } from "./FileIcon";

type PdfJsModule = typeof import("pdfjs-dist");

let pdfjsLoader: Promise<PdfJsModule> | null = null;

function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsLoader) {
    pdfjsLoader = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]).then(([mod, workerMod]) => {
      mod.GlobalWorkerOptions.workerSrc = workerMod.default;
      return mod;
    });
  }
  return pdfjsLoader;
}

interface OutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items?: OutlineNode[];
}

interface PdfPageViewProps {
  pdfjs: PdfJsModule;
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  isNear: boolean;
  registerEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

const PdfPageView: React.FC<PdfPageViewProps> = React.memo(
  ({ pdfjs, pdfDoc, pageNumber, scale, baseWidth, baseHeight, isNear, registerEl }) => {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textLayerRef = useRef<HTMLDivElement>(null);
    const [pageDims, setPageDims] = useState<{ w: number; h: number } | null>(null);

    const cssWidth = Math.round((pageDims?.w ?? baseWidth) * scale);
    const cssHeight = Math.round((pageDims?.h ?? baseHeight) * scale);

    useEffect(() => {
      registerEl(pageNumber, wrapRef.current);
      return () => registerEl(pageNumber, null);
    }, [pageNumber, registerEl]);

    useEffect(() => {
      const canvas = canvasRef.current;
      const textDiv = textLayerRef.current;

      if (!isNear) {
        // Release backing store when far from viewport to keep RAM low
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        if (textDiv) textDiv.innerHTML = "";
        return;
      }

      let cancelled = false;
      let renderTask: RenderTask | null = null;
      let textLayerInstance: { cancel: () => void } | null = null;
      let loadedPage: PDFPageProxy | null = null;

      const draw = async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;
          loadedPage = page;

          const baseVp = page.getViewport({ scale: 1 });
          setPageDims((prev) =>
            prev && Math.abs(prev.w - baseVp.width) < 0.5 && Math.abs(prev.h - baseVp.height) < 0.5
              ? prev
              : { w: baseVp.width, h: baseVp.height },
          );

          const viewport = page.getViewport({ scale });
          const dpr = Math.min(window.devicePixelRatio || 1, 2);

          if (canvas) {
            canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
            canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
            canvas.style.width = `${Math.round(viewport.width)}px`;
            canvas.style.height = `${Math.round(viewport.height)}px`;

            renderTask = page.render({
              canvas,
              viewport,
              transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            });
            await renderTask.promise;
          }

          if (cancelled) return;

          if (textDiv && pdfjs.TextLayer) {
            textDiv.innerHTML = "";
            textDiv.style.setProperty("--total-scale-factor", String(scale));
            const textContent = await page.getTextContent();
            if (cancelled) return;
            const tl = new pdfjs.TextLayer({
              textContentSource: textContent,
              container: textDiv,
              viewport,
            });
            textLayerInstance = tl;
            await tl.render();
          }
        } catch (err) {
          if (!cancelled && (err as { name?: string })?.name !== "RenderingCancelledException") {
            // Silently ignore transient cancellation errors during fast scroll/zoom
          }
        }
      };

      void draw();

      return () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          // ignore
        }
        try {
          textLayerInstance?.cancel();
        } catch {
          // ignore
        }
        void loadedPage;
      };
    }, [pdfjs, pdfDoc, pageNumber, scale, isNear]);

    return (
      <div
        ref={wrapRef}
        className="ld-pdf-page"
        data-page-number={pageNumber}
        style={{ width: `${cssWidth}px`, height: `${cssHeight}px` }}
      >
        <canvas ref={canvasRef} className="ld-pdf-canvas" />
        <div ref={textLayerRef} className="textLayer" />
      </div>
    );
  },
);

interface PdfViewerProps {
  path: string;
  version: number;
  onReload: () => void;
  onOpenExternal: () => void;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({ path, version, onReload, onOpenExternal }) => {
  const [pdfjs, setPdfjs] = useState<PdfJsModule | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [baseSize, setBaseSize] = useState({ w: 612, h: 792 });
  const [scale, setScale] = useState(1.2);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [nearPages, setNearPages] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const ioRef = useRef<IntersectionObserver | null>(null);
  const visibleMapRef = useRef<Map<number, number>>(new Map());

  const fitToWidth = useCallback((pageWidth: number) => {
    const stage = stageRef.current;
    if (!stage || !pageWidth) return;
    const avail = Math.max(240, stage.clientWidth - 48);
    const next = Math.min(3.0, Math.max(0.5, Number((avail / pageWidth).toFixed(2))));
    setScale(next);
  }, []);

  // Load PDF document lazily via pdfjs-dist
  useEffect(() => {
    let cancelled = false;
    let activeTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setOutline([]);
    setCurrentPage(1);
    setPageInput("1");
    setNearPages(new Set([1, 2, 3]));

    const load = async () => {
      try {
        const mod = await loadPdfJs();
        if (cancelled) return;
        setPdfjs(mod);

        const loadingTask = mod.getDocument({
          url: localFileUrl(path, version),
        });
        activeTask = loadingTask;
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);

        if (doc.numPages > 0) {
          const p1 = await doc.getPage(1);
          if (!cancelled) {
            const vp = p1.getViewport({ scale: 1 });
            setBaseSize({ w: vp.width, h: vp.height });
            fitToWidth(vp.width);
          }
        }

        const rawOutline = await doc.getOutline().catch(() => null);
        if (!cancelled && Array.isArray(rawOutline) && rawOutline.length > 0) {
          setOutline(rawOutline as OutlineNode[]);
        }
      } catch (err) {
        if (!cancelled) setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
      if (activeTask) {
        void activeTask.destroy().catch(() => {});
      }
    };
  }, [path, version, fitToWidth]);

  // IntersectionObserver for lazy page rendering & current page tracking
  useEffect(() => {
    const root = stageRef.current;
    if (!root || numPages === 0) return;

    visibleMapRef.current.clear();
    const observer = new IntersectionObserver(
      (entries) => {
        setNearPages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const pg = Number((entry.target as HTMLElement).dataset.pageNumber);
            if (!pg) continue;
            if (entry.isIntersecting) {
              visibleMapRef.current.set(pg, entry.intersectionRatio);
              if (!next.has(pg)) {
                next.add(pg);
                changed = true;
              }
            } else {
              visibleMapRef.current.delete(pg);
              if (next.has(pg)) {
                next.delete(pg);
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });

        let bestPage = 0;
        let bestRatio = -1;
        for (const [pg, ratio] of visibleMapRef.current.entries()) {
          if (ratio > bestRatio || (ratio === bestRatio && pg < bestPage)) {
            bestRatio = ratio;
            bestPage = pg;
          }
        }
        if (bestPage > 0) {
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
        }
      },
      { root, rootMargin: "650px 0px", threshold: [0, 0.25, 0.6, 1] },
    );

    ioRef.current = observer;
    for (const el of pageElsRef.current.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      ioRef.current = null;
    };
  }, [numPages]);

  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    const prev = pageElsRef.current.get(pageNumber);
    if (prev && ioRef.current) ioRef.current.unobserve(prev);
    if (el) {
      pageElsRef.current.set(pageNumber, el);
      ioRef.current?.observe(el);
    } else {
      pageElsRef.current.delete(pageNumber);
    }
  }, []);

  // Smooth Ctrl + Mouse Wheel zoom inside PDF stage
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale((prev) => Math.min(4.0, Math.max(0.4, Number((prev * factor).toFixed(2)))));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  const scrollToPage = useCallback(
    (pageNum: number) => {
      const clamped = Math.min(numPages, Math.max(1, pageNum));
      const el = pageElsRef.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      setCurrentPage(clamped);
      setPageInput(String(clamped));
    },
    [numPages],
  );

  const jumpToDest = useCallback(
    async (dest: string | unknown[] | null) => {
      if (!pdfDoc || !dest) return;
      try {
        const resolved = typeof dest === "string" ? await pdfDoc.getDestination(dest) : dest;
        if (Array.isArray(resolved) && resolved[0]) {
          const ref = resolved[0];
          const idx =
            typeof ref === "number"
              ? ref
              : await pdfDoc.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
          scrollToPage(idx + 1);
        }
      } catch {
        // Ignore unresolvable outline destinations
      }
    },
    [pdfDoc, scrollToPage],
  );

  const renderOutline = (nodes: OutlineNode[], depth = 0): React.ReactNode =>
    nodes.map((node, i) => (
      <React.Fragment key={`${depth}-${i}-${node.title}`}>
        <button
          className="ld-pdf-outline-item"
          style={{ paddingLeft: `${10 + depth * 12}px` }}
          title={node.title}
          onClick={() => void jumpToDest(node.dest)}
        >
          {node.title}
        </button>
        {node.items && node.items.length > 0 && renderOutline(node.items, depth + 1)}
      </React.Fragment>
    ));

  return (
    <div className="ld-panel ld-pdf-viewer">
      <div className="ld-panel-toolbar">
        <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
          {outline.length > 0 && (
            <button
              className={`ld-btn ld-btn-icon${outlineOpen ? " ld-btn-active" : ""}`}
              title="切换目录大纲"
              onClick={() => setOutlineOpen((v) => !v)}
            >
              <ListTree size={14} strokeWidth={1.6} />
            </button>
          )}
          <FileIcon ext="pdf" size={14} />
          <span className="ld-panel-path" title={path}>
            {basename(path)}
          </span>
        </div>

        <div className="ld-panel-toolbar-group">
          <button
            className="ld-btn ld-btn-icon"
            title="上一页"
            disabled={currentPage <= 1}
            onClick={() => scrollToPage(currentPage - 1)}
          >
            <ChevronLeft size={14} strokeWidth={1.6} />
          </button>
          <input
            className="ld-input ld-pdf-page-input"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={() => setPageInput(String(currentPage))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const n = Number.parseInt(pageInput, 10);
                if (Number.isFinite(n)) scrollToPage(n);
              }
            }}
          />
          <span style={{ fontSize: 12, color: "var(--text-muted)", marginRight: 2 }}>
            / {numPages || "-"}
          </span>
          <button
            className="ld-btn ld-btn-icon"
            title="下一页"
            disabled={currentPage >= numPages}
            onClick={() => scrollToPage(currentPage + 1)}
          >
            <ChevronRight size={14} strokeWidth={1.6} />
          </button>
        </div>

        <div className="ld-panel-toolbar-group">
          <button
            className="ld-btn ld-btn-icon"
            title="缩小"
            onClick={() => setScale((s) => Math.max(0.4, Number((s / 1.15).toFixed(2))))}
          >
            <ZoomOut size={14} strokeWidth={1.6} />
          </button>
          <span className="ld-badge">{Math.round(scale * 100)}%</span>
          <button
            className="ld-btn ld-btn-icon"
            title="放大"
            onClick={() => setScale((s) => Math.min(4.0, Number((s * 1.15).toFixed(2))))}
          >
            <ZoomIn size={14} strokeWidth={1.6} />
          </button>
          <button
            className="ld-btn ld-btn-outline ld-btn-sm"
            title="适应宽度"
            onClick={() => fitToWidth(baseSize.w)}
          >
            <Maximize2 size={12} strokeWidth={1.6} />
            适应宽度
          </button>
          <button
            className="ld-btn ld-btn-icon"
            title="刷新 PDF（适用于 LaTeX 重新编译后）"
            onClick={onReload}
          >
            <RefreshCw size={13} strokeWidth={1.6} />
          </button>
          <button className="ld-btn ld-btn-outline ld-btn-sm" onClick={onOpenExternal}>
            <ExternalLink size={12} strokeWidth={1.6} />
            外部打开
          </button>
        </div>
      </div>

      {error && <div className="ld-banner error">PDF 加载失败：{error}</div>}

      <div className="ld-pdf-layout">
        {outlineOpen && outline.length > 0 && (
          <aside className="ld-pdf-outline">
            <div className="ld-pdf-outline-title">目录</div>
            <div className="ld-pdf-outline-list">{renderOutline(outline)}</div>
          </aside>
        )}

        <div ref={stageRef} className="ld-pdf-stage">
          {loading ? (
            <div style={{ color: "var(--text-muted)", padding: 40 }}>正在加载 PDF 文档...</div>
          ) : pdfjs && pdfDoc ? (
            Array.from({ length: numPages }, (_, i) => i + 1).map((pageNumber) => (
              <PdfPageView
                key={`${version}-${pageNumber}`}
                pdfjs={pdfjs}
                pdfDoc={pdfDoc}
                pageNumber={pageNumber}
                scale={scale}
                baseWidth={baseSize.w}
                baseHeight={baseSize.h}
                isNear={nearPages.has(pageNumber)}
                registerEl={registerPageEl}
              />
            ))
          ) : null}
        </div>
      </div>
    </div>
  );
};
