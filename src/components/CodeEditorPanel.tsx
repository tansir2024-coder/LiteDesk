import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  clearSnippet,
  completionKeymap,
  nextSnippetField,
  prevSnippetField,
  snippetKeymap,
} from "@codemirror/autocomplete";
import { search, searchKeymap } from "@codemirror/search";
import {
  AlertTriangle,
  Columns2,
  Eye,
  FileCode2,
  FileText,
  RefreshCw,
  Save,
  Search,
  Sigma,
  Table2,
  WrapText,
} from "lucide-react";
import { api, dirname, formatSize, renderMarkdownWithMath, sanitizeHtml } from "../api";
import { useAppContext } from "../context";
import {
  buildCompletionSources,
  extractWords,
  getEditorThemeExtension,
  getLanguageForExt,
  insertCmSnippet,
  loadQuickTemplates,
  smartPair,
  type QuickFormulaTemplate,
} from "../editor/cmSetup";
import type { FilePanelParams } from "../types";

type PreviewMode = "source" | "split" | "preview";

const HTML_SCROLL_SYNC_SCRIPT = `<script>(function(){var lk=0;window.addEventListener("message",function(e){if(e.data&&e.data.type==="ld-scroll"){lk=Date.now()+90;var max=Math.max(0,document.documentElement.scrollHeight-window.innerHeight);window.scrollTo(0,e.data.ratio*max);}});window.addEventListener("scroll",function(){if(Date.now()<lk)return;var max=Math.max(1,document.documentElement.scrollHeight-window.innerHeight);parent.postMessage({type:"ld-preview-scroll",ratio:window.scrollY/max},"*");},{passive:true});})();</script>`;

function buildHtmlSrcDoc(rawHtml: string): string {
  if (!rawHtml) return "";
  if (/<\/body>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/body>/i, `${HTML_SCROLL_SYNC_SCRIPT}</body>`);
  }
  return rawHtml + HTML_SCROLL_SYNC_SCRIPT;
}

function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  const lines = text.split(/\r?\n/);
  const limit = Math.min(lines.length, 500);
  for (let i = 0; i < limit; i++) {
    const line = lines[i];
    if (line === "" && i === lines.length - 1) continue;
    const cols: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inQuotes) {
        if (ch === '"' && line[j + 1] === '"') {
          cur += '"';
          j++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        cols.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    cols.push(cur);
    rows.push(cols);
  }
  return rows;
}

export const CodeEditorPanel: React.FC<IDockviewPanelProps<FilePanelParams>> = ({ api: panelApi, params }) => {
  const { path, ext, initialLine } = params;
  const {
    theme,
    setPanelDirty,
    setStatusInfo,
    openCompanionPdf,
    toast,
    openWordsRef,
  } = useAppContext();

  const isMarkdown = ext === "md" || ext === "markdown";
  const isHtml = ext === "html" || ext === "htm";
  const isLatex = ext === "tex";
  const isCsv = ext === "csv" || ext === "tsv";
  const supportsSplitPreview = isMarkdown || isHtml;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [isBinary, setIsBinary] = useState(false);
  const [fileSize, setFileSize] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [externalChanged, setExternalChanged] = useState(false);
  const [wordWrap, setWordWrap] = useState(isMarkdown || isLatex || isHtml);
  const [previewMode, setPreviewMode] = useState<PreviewMode>(supportsSplitPreview ? "split" : "source");
  const [csvTableView, setCsvTableView] = useState(false);
  const [docContent, setDocContent] = useState("");
  const [debouncedHtml, setDebouncedHtml] = useState("");
  const [htmlReloadSeq, setHtmlReloadSeq] = useState(0);

  // Formula QuickPick Modal (Ctrl+Alt+A)
  const [formulaOpen, setFormulaOpen] = useState(false);
  const [formulaQuery, setFormulaQuery] = useState("");
  const [formulaTemplates, setFormulaTemplates] = useState<QuickFormulaTemplate[]>([]);
  const [formulaIdx, setFormulaIdx] = useState(0);

  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const mdPreviewRef = useRef<HTMLDivElement>(null);
  const htmlFrameRef = useRef<HTMLIFrameElement>(null);
  const formulaInputRef = useRef<HTMLInputElement>(null);
  const scrollLockRef = useRef<{ owner: "editor" | "preview" | null; until: number }>({
    owner: null,
    until: 0,
  });
  const themeCompRef = useRef(new Compartment());
  const wrapCompRef = useRef(new Compartment());
  const savedModifiedRef = useRef<number>(0);
  const dirtyRef = useRef(false);
  const truncatedRef = useRef(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const langInfo = useMemo(() => getLanguageForExt(ext), [ext]);

  const openFormulaPicker = useCallback(() => {
    setFormulaOpen(true);
    setFormulaQuery("");
    setFormulaIdx(0);
    void loadQuickTemplates().then((tpls) => {
      if (mountedRef.current) setFormulaTemplates(tpls);
    });
    setTimeout(() => formulaInputRef.current?.focus(), 20);
  }, []);
  const openFormulaRef = useRef(openFormulaPicker);
  openFormulaRef.current = openFormulaPicker;

  dirtyRef.current = dirty;
  truncatedRef.current = truncated;

  const markDirty = useCallback(
    (next: boolean) => {
      setDirty(next);
      setPanelDirty(panelApi.id, next);
    },
    [panelApi.id, setPanelDirty],
  );

  const updateStatusFromView = useCallback(
    (view: EditorView) => {
      const head = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(head);
      setStatusInfo({
        line: lineObj.number,
        col: head - lineObj.from + 1,
        chars: view.state.doc.length,
        language: langInfo.label,
        encoding: "UTF-8",
      });
    },
    [langInfo.label, setStatusInfo],
  );

  const saveFile = useCallback(async () => {
    const view = viewRef.current;
    if (!view || savingRef.current) return;
    if (truncatedRef.current) {
      toast("大文件以截断只读模式打开，无法直接覆写保存", "error");
      return;
    }
    savingRef.current = true;
    try {
      const text = view.state.doc.toString();
      const newMod = await api.writeTextFile(path, text);
      savedModifiedRef.current = newMod;
      markDirty(false);
      setExternalChanged(false);
      openWordsRef.current.set(path, extractWords(text));
    } catch (err) {
      toast(`保存失败: ${String(err)}`, "error");
    } finally {
      savingRef.current = false;
    }
  }, [path, markDirty, toast, openWordsRef]);

  const saveRef = useRef(saveFile);
  saveRef.current = saveFile;

  const scrollToLine = useCallback((lineNo: number) => {
    const view = viewRef.current;
    if (!view || lineNo <= 0) return;
    const clamped = Math.min(lineNo, view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.focus();
  }, []);

  const loadFile = useCallback(
    async (preserveScroll = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.readTextFile(path);
        if (!mountedRef.current) return;
        savedModifiedRef.current = res.modified;
        setFileSize(res.size);
        setTruncated(res.truncated);
        setIsBinary(res.isBinary);
        setExternalChanged(false);
        markDirty(false);
        setDocContent(res.content);
        if (!res.isBinary) {
          openWordsRef.current.set(path, extractWords(res.content));
        }

        const view = viewRef.current;
        if (view && !res.isBinary) {
          const prevScroll = preserveScroll ? view.scrollDOM.scrollTop : 0;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: res.content },
          });
          if (preserveScroll) {
            view.scrollDOM.scrollTop = prevScroll;
          }
          markDirty(false);
        }
      } catch (err) {
        if (mountedRef.current) setError(String(err));
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [path, markDirty, openWordsRef],
  );

  // Initial load
  useEffect(() => {
    mountedRef.current = true;
    void loadFile(false);
    return () => {
      mountedRef.current = false;
      setPanelDirty(panelApi.id, false);
      openWordsRef.current.delete(path);
    };
  }, [path, loadFile, panelApi.id, setPanelDirty, openWordsRef]);

  // Mount CodeMirror once file is loaded (non-binary)
  useEffect(() => {
    if (loading || error || isBinary || !mountRef.current) return;
    if (viewRef.current) return;

    const extensions = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      foldGutter(),
      drawSelection(),
      rectangularSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      search({ top: true }),
      autocompletion({
        override: buildCompletionSources(ext, openWordsRef, path),
        activateOnTyping: true,
        maxRenderedOptions: 40,
        icons: true,
      }),
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            void saveRef.current();
            return true;
          },
        },
        { key: "Mod-/", run: toggleComment },
        ...(isMarkdown || isLatex
          ? [
              { key: "F13", run: (v: EditorView) => smartPair(v, "$", "$") },
              { key: "Ctrl-Alt-m", run: (v: EditorView) => smartPair(v, "$", "$") },
              {
                key: "Ctrl-Alt-f",
                run: (v: EditorView) => {
                  insertCmSnippet(v, "\\frac{$1}{$2}$0");
                  return true;
                },
              },
              {
                key: "Ctrl-Alt-a",
                run: () => {
                  openFormulaRef.current();
                  return true;
                },
              },
            ]
          : []),
        ...(isMarkdown
          ? [
              { key: "F14", run: (v: EditorView) => smartPair(v, "**", "**") },
              { key: "F15", run: (v: EditorView) => smartPair(v, "_", "_") },
              { key: "F16", run: (v: EditorView) => smartPair(v, "~~", "~~") },
              { key: "F17", run: (v: EditorView) => smartPair(v, '"', '"') },
            ]
          : []),
        { key: "Tab", run: acceptCompletion },
        indentWithTab,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        ...defaultKeymap,
      ]),
      snippetKeymap.of([
        {
          key: "Tab",
          run: (v) => acceptCompletion(v) || nextSnippetField(v),
          shift: prevSnippetField,
        },
        { key: "Escape", run: clearSnippet },
      ]),
      themeCompRef.current.of(getEditorThemeExtension(theme)),
      wrapCompRef.current.of(wordWrap ? EditorView.lineWrapping : []),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          markDirty(true);
          if (isMarkdown || isHtml || isCsv) {
            setDocContent(update.state.doc.toString());
          }
        }
        if (update.selectionSet || update.docChanged || update.focusChanged) {
          if (update.view.hasFocus || update.selectionSet) {
            updateStatusFromView(update.view);
          }
        }
      }),
    ];

    if (langInfo.extension) {
      extensions.push(langInfo.extension);
    }
    if (truncated) {
      extensions.push(EditorState.readOnly.of(true));
    }

    const state = EditorState.create({
      doc: docContent,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: mountRef.current,
    });
    viewRef.current = view;
    updateStatusFromView(view);

    if (initialLine && initialLine > 1) {
      setTimeout(() => scrollToLine(initialLine), 40);
    }

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally mount once ready; theme & wrap are reconfigured via Compartments
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, isBinary]);

  // Listen for param updates (e.g., jumping to a line from Global Search)
  useEffect(() => {
    const disposable = panelApi.onDidParametersChange((ev) => {
      const nextLine = (ev as Partial<FilePanelParams>).initialLine;
      if (nextLine && nextLine > 0) {
        scrollToLine(nextLine);
      }
    });
    return () => disposable.dispose();
  }, [panelApi, scrollToLine]);

  // Update status bar when panel becomes active
  useEffect(() => {
    const disposable = panelApi.onDidActiveChange((ev) => {
      if (ev.isActive && viewRef.current) {
        updateStatusFromView(viewRef.current);
      }
    });
    return () => disposable.dispose();
  }, [panelApi, updateStatusFromView]);

  // Sync CodeMirror theme compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(getEditorThemeExtension(theme)),
    });
  }, [theme]);

  // Sync word wrap compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // External change detection on window focus
  useEffect(() => {
    const checkExternal = async () => {
      if (loading || isBinary || savingRef.current) return;
      try {
        const meta = await api.getFileMeta(path);
        if (savedModifiedRef.current && meta.modified > savedModifiedRef.current) {
          if (!dirtyRef.current) {
            await loadFile(true);
          } else {
            setExternalChanged(true);
          }
        }
      } catch {
        // Ignore transient errors if file was moved/deleted
      }
    };
    window.addEventListener("focus", checkExternal);
    return () => window.removeEventListener("focus", checkExternal);
  }, [path, loading, isBinary, loadFile]);

  // Debounce HTML live preview updates (250ms)
  useEffect(() => {
    if (!isHtml || previewMode === "source") return;
    const timer = window.setTimeout(() => {
      setDebouncedHtml(docContent);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [isHtml, previewMode, docContent]);

  // Bidirectional Scroll Sync for Markdown & HTML split modes (80ms direction lock)
  useEffect(() => {
    if (previewMode !== "split" || loading || isBinary) return;
    const view = viewRef.current;
    if (!view) return;
    const editorScroller = view.scrollDOM;

    const getRatio = (el: HTMLElement) => {
      const max = el.scrollHeight - el.clientHeight;
      return max > 0 ? el.scrollTop / max : 0;
    };

    const setRatio = (el: HTMLElement, ratio: number) => {
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = ratio * max;
    };

    const onEditorScroll = () => {
      const now = Date.now();
      if (scrollLockRef.current.owner === "preview" && now < scrollLockRef.current.until) return;
      scrollLockRef.current = { owner: "editor", until: now + 80 };
      const ratio = getRatio(editorScroller);

      if (isMarkdown && mdPreviewRef.current) {
        setRatio(mdPreviewRef.current, ratio);
      } else if (isHtml && htmlFrameRef.current?.contentWindow) {
        htmlFrameRef.current.contentWindow.postMessage({ type: "ld-scroll", ratio }, "*");
      }
    };

    const onMdPreviewScroll = () => {
      const mdEl = mdPreviewRef.current;
      if (!mdEl) return;
      const now = Date.now();
      if (scrollLockRef.current.owner === "editor" && now < scrollLockRef.current.until) return;
      scrollLockRef.current = { owner: "preview", until: now + 80 };
      setRatio(editorScroller, getRatio(mdEl));
    };

    const onIframeMessage = (e: MessageEvent) => {
      if (!isHtml || e.source !== htmlFrameRef.current?.contentWindow) return;
      if (e.data && e.data.type === "ld-preview-scroll" && typeof e.data.ratio === "number") {
        const now = Date.now();
        if (scrollLockRef.current.owner === "editor" && now < scrollLockRef.current.until) return;
        scrollLockRef.current = { owner: "preview", until: now + 80 };
        setRatio(editorScroller, e.data.ratio);
      }
    };

    editorScroller.addEventListener("scroll", onEditorScroll, { passive: true });
    const mdEl = mdPreviewRef.current;
    if (isMarkdown && mdEl) {
      mdEl.addEventListener("scroll", onMdPreviewScroll, { passive: true });
    }
    if (isHtml) {
      window.addEventListener("message", onIframeMessage);
    }

    return () => {
      editorScroller.removeEventListener("scroll", onEditorScroll);
      if (mdEl) mdEl.removeEventListener("scroll", onMdPreviewScroll);
      if (isHtml) window.removeEventListener("message", onIframeMessage);
    };
  }, [previewMode, isMarkdown, isHtml, loading, isBinary]);

  const renderedMarkdown = useMemo(() => {
    if (!isMarkdown || previewMode === "source") return "";
    return sanitizeHtml(renderMarkdownWithMath(docContent), dirname(path));
  }, [isMarkdown, previewMode, docContent, path]);

  const htmlSrcDoc = useMemo(() => {
    if (!isHtml || previewMode === "source") return "";
    return buildHtmlSrcDoc(debouncedHtml);
  }, [isHtml, previewMode, debouncedHtml]);

  const filteredFormulas = useMemo(() => {
    const q = formulaQuery.trim().toLowerCase();
    if (!q) return formulaTemplates;
    return formulaTemplates.filter(
      (t) => t.label.toLowerCase().includes(q) || t.detail.toLowerCase().includes(q),
    );
  }, [formulaTemplates, formulaQuery]);

  const csvRows = useMemo(() => {
    if (!isCsv || !csvTableView) return [];
    return parseDelimited(docContent, ext === "tsv" ? "\t" : ",");
  }, [isCsv, csvTableView, docContent, ext]);

  if (error) {
    return (
      <div className="ld-panel">
        <div className="ld-banner error">
          <span>无法读取文件：{error}</span>
          <button className="ld-btn ld-btn-sm ld-btn-outline" onClick={() => void loadFile(false)}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (isBinary) {
    return (
      <div className="ld-panel">
        <div className="ld-binary-wrap">
          <div className="ld-binary-card">
            <div className="ld-binary-head">
              <AlertTriangle size={22} strokeWidth={1.6} style={{ color: "var(--text-warn)" }} />
              <div>
                <div style={{ fontWeight: 600 }}>检测到二进制文件</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  为避免乱码，文本编辑器已跳过渲染（{formatSize(fileSize)}）
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="ld-btn ld-btn-primary"
                onClick={() => void api.openWithDefault(path).catch((e) => toast(String(e), "error"))}
              >
                用默认应用打开
              </button>
              <button
                className="ld-btn ld-btn-outline"
                onClick={() => void api.revealInExplorer(path).catch((e) => toast(String(e), "error"))}
              >
                在资源管理器中显示
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const showEditorPane =
    !(supportsSplitPreview && previewMode === "preview") && !(isCsv && csvTableView);
  const showMdPreview = isMarkdown && (previewMode === "split" || previewMode === "preview");
  const showHtmlPreview = isHtml && (previewMode === "split" || previewMode === "preview");

  return (
    <div className="ld-panel">
      {/* Slim Editor Toolbar */}
      <div className="ld-panel-toolbar">
        <div className="ld-panel-toolbar-group" style={{ minWidth: 0 }}>
          <span className="ld-panel-path" title={path}>
            {path}
          </span>
          {dirty && <span className="ld-badge">未保存</span>}
        </div>

        <div className="ld-panel-toolbar-group">
          {supportsSplitPreview && (
            <div className="ld-segmented">
              <button
                className={previewMode === "source" ? "active" : ""}
                onClick={() => setPreviewMode("source")}
                title="源码模式"
              >
                <FileCode2 size={12} strokeWidth={1.6} style={{ verticalAlign: "-2px", marginRight: 3 }} />
                源码
              </button>
              <button
                className={previewMode === "split" ? "active" : ""}
                onClick={() => setPreviewMode("split")}
                title="左右分栏预览（双向滚动同步）"
              >
                <Columns2 size={12} strokeWidth={1.6} style={{ verticalAlign: "-2px", marginRight: 3 }} />
                分栏
              </button>
              <button
                className={previewMode === "preview" ? "active" : ""}
                onClick={() => setPreviewMode("preview")}
                title="纯预览模式"
              >
                <Eye size={12} strokeWidth={1.6} style={{ verticalAlign: "-2px", marginRight: 3 }} />
                预览
              </button>
            </div>
          )}

          {isHtml && previewMode !== "source" && (
            <button
              className="ld-btn ld-btn-icon"
              title="刷新 HTML 预览"
              onClick={() => {
                setDebouncedHtml(docContent);
                setHtmlReloadSeq((n) => n + 1);
              }}
            >
              <RefreshCw size={13} strokeWidth={1.6} />
            </button>
          )}

          {(isMarkdown || isLatex) && (
            <button
              className="ld-btn ld-btn-outline ld-btn-sm"
              title="插入公式模板 (Ctrl+Alt+A)"
              onClick={openFormulaPicker}
            >
              <Sigma size={12} strokeWidth={1.6} />
              公式
            </button>
          )}

          {isLatex && (
            <button
              className="ld-btn ld-btn-outline ld-btn-sm"
              title="在右侧分屏打开/刷新同名 PDF"
              onClick={() => void openCompanionPdf(path)}
            >
              <FileText size={13} strokeWidth={1.6} />
              对照 PDF
            </button>
          )}

          {isCsv && (
            <button
              className={`ld-btn ld-btn-outline ld-btn-sm${csvTableView ? " ld-btn-active" : ""}`}
              onClick={() => setCsvTableView((v) => !v)}
              title="切换源码与表格预览"
            >
              <Table2 size={13} strokeWidth={1.6} />
              {csvTableView ? "源码视图" : "表格预览"}
            </button>
          )}

          <button
            className={`ld-btn ld-btn-icon${wordWrap ? " ld-btn-active" : ""}`}
            title="切换自动换行"
            onClick={() => setWordWrap((w) => !w)}
          >
            <WrapText size={14} strokeWidth={1.6} />
          </button>

          <button
            className="ld-btn ld-btn-sm ld-btn-outline"
            disabled={!dirty || truncated}
            title="保存 (Ctrl+S)"
            onClick={() => void saveFile()}
          >
            <Save size={13} strokeWidth={1.6} />
            保存
          </button>
        </div>
      </div>

      {/* Truncated >5MB Warning Banner */}
      {truncated && (
        <div className="ld-banner warn">
          <span>
            <AlertTriangle size={13} strokeWidth={1.7} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            文件较大（{formatSize(fileSize)}），仅加载前 5 MB 并切换为只读模式以保证流畅。
          </span>
          <button
            className="ld-btn ld-btn-sm ld-btn-outline"
            onClick={() => void api.openWithDefault(path).catch((e) => toast(String(e), "error"))}
          >
            用默认应用打开
          </button>
        </div>
      )}

      {/* External Modification Banner */}
      {externalChanged && (
        <div className="ld-banner info">
          <span>文件已在外部修改，当前标签页存在未保存更改。</span>
          <button className="ld-btn ld-btn-sm ld-btn-primary" onClick={() => void loadFile(true)}>
            <RefreshCw size={12} strokeWidth={1.6} />
            重新加载
          </button>
        </div>
      )}

      {/* Editor + Optional Preview Split */}
      <div className="ld-editor-body">
        <div
          ref={mountRef}
          className={`ld-editor-pane${showMdPreview || showHtmlPreview ? " split-left" : ""}`}
          style={{ display: showEditorPane ? "block" : "none" }}
        />

        {showMdPreview && (
          <div
            ref={mdPreviewRef}
            className="ld-md-preview"
            dangerouslySetInnerHTML={{ __html: renderedMarkdown }}
          />
        )}

        {showHtmlPreview && (
          <iframe
            key={htmlReloadSeq}
            ref={htmlFrameRef}
            className="ld-html-preview"
            srcDoc={htmlSrcDoc}
            sandbox="allow-scripts allow-forms allow-popups"
            title={path}
          />
        )}

        {isCsv && csvTableView && (
          <div className="ld-table-wrap">
            <table className="ld-data-table">
              {csvRows.length > 0 && (
                <thead>
                  <tr>
                    <th style={{ width: 42, color: "var(--text-faint)" }}>#</th>
                    {csvRows[0].map((cell, idx) => (
                      <th key={idx}>{cell}</th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {csvRows.slice(1).map((row, rIdx) => (
                  <tr key={rIdx}>
                    <td style={{ color: "var(--text-faint)" }}>{rIdx + 1}</td>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} title={cell}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {/* Formula QuickPick Modal (Ctrl+Alt+A) */}
      {formulaOpen && (
        <div
          className="ld-modal-backdrop"
          onClick={() => {
            setFormulaOpen(false);
            viewRef.current?.focus();
          }}
        >
          <div className="ld-quick-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ld-quick-input-wrap">
              <Search size={15} strokeWidth={1.6} style={{ color: "var(--text-muted)" }} />
              <input
                ref={formulaInputRef}
                className="ld-quick-input"
                placeholder="搜索并插入公式模板（aligned / pmatrix / cases / sum...）"
                value={formulaQuery}
                onChange={(e) => {
                  setFormulaQuery(e.target.value);
                  setFormulaIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setFormulaOpen(false);
                    viewRef.current?.focus();
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setFormulaIdx((i) => Math.min(filteredFormulas.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setFormulaIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const hit = filteredFormulas[formulaIdx];
                    if (hit && viewRef.current) {
                      setFormulaOpen(false);
                      insertCmSnippet(viewRef.current, hit.snippet);
                    }
                  }
                }}
              />
              <span className="ld-kbd">ESC</span>
            </div>
            <div className="ld-quick-list">
              {filteredFormulas.length === 0 ? (
                <div className="ld-tree-empty">无匹配公式模板</div>
              ) : (
                filteredFormulas.map((tpl, idx) => (
                  <div
                    key={tpl.label}
                    className={`ld-quick-item${idx === formulaIdx ? " active" : ""}`}
                    onMouseEnter={() => setFormulaIdx(idx)}
                    onClick={() => {
                      setFormulaOpen(false);
                      if (viewRef.current) insertCmSnippet(viewRef.current, tpl.snippet);
                    }}
                  >
                    <Sigma size={14} strokeWidth={1.6} style={{ color: "var(--accent)", flexShrink: 0 }} />
                    <span className="ld-quick-item-name">{tpl.label}</span>
                    <span className="ld-quick-item-path" style={{ fontFamily: "var(--font-mono)" }}>
                      {tpl.detail}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
