import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  clearSnippet,
  completionKeymap,
  nextSnippetField,
  prevSnippetField,
  snippetKeymap,
} from "@codemirror/autocomplete";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import {
  ArrowDown,
  ArrowUp,
  Code2,
  FileText,
  Pencil,
  Play,
  PlayCircle,
  RotateCcw,
  Save,
  Square,
  Trash2,
} from "lucide-react";
import { api, dirname, renderMarkdownWithMath, sanitizeHtml } from "../api";
import { useAppContext } from "../context";
import { buildCompletionSources, getEditorThemeExtension } from "../editor/cmSetup";
import type { FilePanelParams, NbOutput, ThemeMode } from "../types";

interface NotebookCell {
  id: string;
  cellType: "code" | "markdown" | "raw";
  source: string;
  executionCount: number | null;
  outputs: NbOutput[];
  editing?: boolean;
}

interface RawIpynb {
  nbformat?: number;
  nbformat_minor?: number;
  metadata?: Record<string, unknown>;
  cells?: Array<{
    id?: string;
    cell_type?: string;
    source?: string | string[];
    execution_count?: number | null;
    metadata?: Record<string, unknown>;
    outputs?: Array<Record<string, unknown>>;
  }>;
}

function joinSource(src: string | string[] | undefined): string {
  if (!src) return "";
  return Array.isArray(src) ? src.join("") : src;
}

function splitToLines(src: string): string[] {
  if (!src) return [];
  const parts = src.split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line));
}

function parseRawOutputs(rawOutputs: Array<Record<string, unknown>> | undefined): NbOutput[] {
  if (!Array.isArray(rawOutputs)) return [];
  const res: NbOutput[] = [];
  for (const o of rawOutputs) {
    const outputType = String(o.output_type ?? "") as NbOutput["outputType"];
    if (outputType === "stream") {
      res.push({
        outputType: "stream",
        name: String(o.name ?? "stdout"),
        text: joinSource(o.text as string | string[] | undefined),
      });
    } else if (outputType === "error") {
      res.push({
        outputType: "error",
        ename: String(o.ename ?? "Error"),
        evalue: String(o.evalue ?? ""),
        traceback: Array.isArray(o.traceback) ? o.traceback.map(String) : [],
      });
    } else if (outputType === "display_data" || outputType === "execute_result") {
      const rawData = (o.data ?? {}) as Record<string, string | string[]>;
      const data: Record<string, string> = {};
      for (const [mime, val] of Object.entries(rawData)) {
        data[mime] = joinSource(val);
      }
      res.push({ outputType, data });
    }
  }
  return res;
}

function serializeOutputs(
  outputs: NbOutput[],
  executionCount: number | null,
): Array<Record<string, unknown>> {
  return outputs.map((o) => {
    if (o.outputType === "stream") {
      return {
        output_type: "stream",
        name: o.name ?? "stdout",
        text: splitToLines(o.text ?? ""),
      };
    }
    if (o.outputType === "error") {
      return {
        output_type: "error",
        ename: o.ename ?? "Error",
        evalue: o.evalue ?? "",
        traceback: o.traceback ?? [],
      };
    }
    const data: Record<string, string | string[]> = {};
    for (const [mime, val] of Object.entries(o.data ?? {})) {
      data[mime] = mime.startsWith("image/") ? val : splitToLines(val);
    }
    return {
      output_type: o.outputType,
      ...(o.outputType === "execute_result" ? { execution_count: executionCount } : {}),
      data,
      metadata: {},
    };
  });
}

function makeCellId(): string {
  return `cell-${Math.random().toString(36).slice(2, 10)}`;
}

// ── Lightweight Cell CodeMirror Editor ───────────────────────────────────────
interface CellEditorProps {
  value: string;
  mode: "python" | "markdown";
  theme: ThemeMode;
  autoFocus?: boolean;
  onChange: (val: string) => void;
  onRunShortcut: () => void;
  onSaveShortcut: () => void;
  onFocus: () => void;
}

const CellEditor: React.FC<CellEditorProps> = ({
  value,
  mode,
  theme,
  autoFocus,
  onChange,
  onRunShortcut,
  onSaveShortcut,
  onFocus,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunShortcut);
  const onSaveRef = useRef(onSaveShortcut);
  const onFocusRef = useRef(onFocus);
  onChangeRef.current = onChange;
  onRunRef.current = onRunShortcut;
  onSaveRef.current = onSaveShortcut;
  onFocusRef.current = onFocus;

  useEffect(() => {
    if (!mountRef.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        mode === "python" ? python() : markdown(),
        autocompletion({
          override: buildCompletionSources(mode === "python" ? "py" : "md"),
          activateOnTyping: true,
          maxRenderedOptions: 30,
          icons: true,
        }),
        keymap.of([
          {
            key: "Shift-Enter",
            run: () => {
              onRunRef.current();
              return true;
            },
          },
          {
            key: "Mod-s",
            run: () => {
              onSaveRef.current();
              return true;
            },
          },
          { key: "Mod-/", run: toggleComment },
          { key: "Tab", run: acceptCompletion },
          indentWithTab,
          ...historyKeymap,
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
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            onChangeRef.current(u.state.doc.toString());
          }
          if (u.focusChanged && u.view.hasFocus) {
            onFocusRef.current();
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: mountRef.current });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (viewRef.current) {
      viewRef.current.dispatch({
        effects: themeCompRef.current.reconfigure(getEditorThemeExtension(theme)),
      });
    }
  }, [theme]);

  return <div ref={mountRef} className="ld-nb-cell-editor" />;
};

// ── Main Notebook Panel ──────────────────────────────────────────────────────
export const NotebookPanel: React.FC<IDockviewPanelProps<FilePanelParams>> = ({ api: panelApi, params }) => {
  const { path } = params;
  const { theme, selectedPython, setPanelDirty, setStatusInfo, toast } = useAppContext();

  const notebookId = useMemo(() => `nb-${panelApi.id}`, [panelApi.id]);
  const [cells, setCells] = useState<NotebookCell[]>([]);
  const [activeCellId, setActiveCellId] = useState<string | null>(null);
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [kernelState, setKernelState] = useState<"stopped" | "idle" | "busy">("stopped");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const rawMetaRef = useRef<RawIpynb>({ nbformat: 4, nbformat_minor: 5, metadata: {} });
  const mountedRef = useRef(true);

  const markDirty = useCallback(
    (next: boolean) => {
      setDirty(next);
      setPanelDirty(panelApi.id, next);
    },
    [panelApi.id, setPanelDirty],
  );

  // Load .ipynb JSON
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.readTextFile(path);
        const parsed = (res.content.trim() ? JSON.parse(res.content) : {}) as RawIpynb;
        rawMetaRef.current = {
          nbformat: parsed.nbformat ?? 4,
          nbformat_minor: parsed.nbformat_minor ?? 5,
          metadata: parsed.metadata ?? {},
        };
        const loaded: NotebookCell[] = (parsed.cells ?? []).map((c) => ({
          id: c.id || makeCellId(),
          cellType: c.cell_type === "markdown" ? "markdown" : c.cell_type === "raw" ? "raw" : "code",
          source: joinSource(c.source),
          executionCount: c.execution_count ?? null,
          outputs: parseRawOutputs(c.outputs),
          editing: false,
        }));
        if (!cancelled) {
          setCells(loaded);
          setActiveCellId(loaded[0]?.id ?? null);
          markDirty(false);
        }
      } catch (err) {
        if (!cancelled) setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();

    return () => {
      mountedRef.current = false;
      cancelled = true;
      setPanelDirty(panelApi.id, false);
      // Free Python kernel RAM when notebook tab closes
      void api.nbStopKernel(notebookId).catch(() => {});
    };
  }, [path, notebookId, panelApi.id, markDirty, setPanelDirty]);

  // Update status bar when focused
  useEffect(() => {
    const updateStatus = () => {
      setStatusInfo({
        language: "Jupyter Notebook",
        encoding: "UTF-8",
      });
    };
    if (panelApi.isActive) updateStatus();
    const d = panelApi.onDidActiveChange((ev) => {
      if (ev.isActive) updateStatus();
    });
    return () => d.dispose();
  }, [panelApi, setStatusInfo]);

  const cellsRef = useRef(cells);
  cellsRef.current = cells;

  const saveNotebook = useCallback(async () => {
    try {
      const payload = {
        nbformat: rawMetaRef.current.nbformat ?? 4,
        nbformat_minor: rawMetaRef.current.nbformat_minor ?? 5,
        metadata: rawMetaRef.current.metadata ?? {},
        cells: cellsRef.current.map((c) => {
          if (c.cellType === "code") {
            return {
              id: c.id,
              cell_type: "code",
              execution_count: c.executionCount,
              metadata: {},
              source: splitToLines(c.source),
              outputs: serializeOutputs(c.outputs, c.executionCount),
            };
          }
          return {
            id: c.id,
            cell_type: c.cellType,
            metadata: {},
            source: splitToLines(c.source),
          };
        }),
      };
      await api.writeTextFile(path, JSON.stringify(payload, null, 1) + "\n");
      markDirty(false);
      toast("Notebook 已保存");
    } catch (err) {
      toast(`保存失败: ${String(err)}`, "error");
    }
  }, [path, markDirty, toast]);

  const executeCell = useCallback(
    async (cellId: string): Promise<boolean> => {
      if (!mountedRef.current) return false;
      const cell = cellsRef.current.find((c) => c.id === cellId);
      if (!cell) return false;
      if (cell.cellType === "markdown") {
        setCells((prev) => prev.map((c) => (c.id === cellId ? { ...c, editing: false } : c)));
        return true;
      }
      if (!selectedPython?.path) {
        toast("请先在顶部工具栏选择一个 Python 环境", "error");
        return false;
      }
      setRunningCellId(cellId);
      setKernelState("busy");
      try {
        const cwd = dirname(path) || ".";
        const result = await api.nbExecuteCell(notebookId, selectedPython.path, cwd, cell.source);
        if (!mountedRef.current) return false;
        setCells((prev) =>
          prev.map((c) =>
            c.id === cellId
              ? {
                  ...c,
                  executionCount: result.executionCount,
                  outputs: result.outputs,
                }
              : c,
          ),
        );
        markDirty(true);
        setKernelState("idle");
        return !result.outputs.some((o) => o.outputType === "error");
      } catch (err) {
        if (!mountedRef.current) return false;
        setCells((prev) =>
          prev.map((c) =>
            c.id === cellId
              ? {
                  ...c,
                  outputs: [
                    {
                      outputType: "error",
                      ename: "KernelError",
                      evalue: String(err),
                      traceback: [String(err)],
                    },
                  ],
                }
              : c,
          ),
        );
        setKernelState("stopped");
        toast(`执行失败: ${String(err)}`, "error");
        return false;
      } finally {
        if (mountedRef.current) setRunningCellId(null);
      }
    },
    [notebookId, path, selectedPython, markDirty, toast],
  );

  const runAllCells = async () => {
    for (const c of cellsRef.current) {
      if (!mountedRef.current) break;
      if (c.cellType === "code") {
        const ok = await executeCell(c.id);
        if (!ok || !mountedRef.current) break;
      }
    }
  };

  const restartKernel = async () => {
    if (!selectedPython?.path) {
      toast("请先选择一个 Python 环境", "error");
      return;
    }
    setKernelState("busy");
    try {
      await api.nbRestartKernel(notebookId, selectedPython.path, dirname(path) || ".");
      setKernelState("idle");
      toast("Python 内核已重启");
    } catch (err) {
      setKernelState("stopped");
      toast(`重启内核失败: ${String(err)}`, "error");
    }
  };

  const stopKernel = async () => {
    try {
      await api.nbStopKernel(notebookId);
      setKernelState("stopped");
      toast("已停止内核并释放内存");
    } catch (err) {
      toast(`停止内核失败: ${String(err)}`, "error");
    }
  };

  const addCell = (cellType: "code" | "markdown", afterId?: string) => {
    const newCell: NotebookCell = {
      id: makeCellId(),
      cellType,
      source: "",
      executionCount: null,
      outputs: [],
      editing: cellType === "markdown",
    };
    setCells((prev) => {
      if (!afterId) return [...prev, newCell];
      const idx = prev.findIndex((c) => c.id === afterId);
      if (idx < 0) return [...prev, newCell];
      const next = [...prev];
      next.splice(idx + 1, 0, newCell);
      return next;
    });
    setActiveCellId(newCell.id);
    markDirty(true);
  };

  const moveCell = (cellId: string, dir: -1 | 1) => {
    setCells((prev) => {
      const idx = prev.findIndex((c) => c.id === cellId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
    markDirty(true);
  };

  const deleteCell = (cellId: string) => {
    setCells((prev) => prev.filter((c) => c.id !== cellId));
    markDirty(true);
  };

  const updateCellSource = (cellId: string, source: string) => {
    setCells((prev) => prev.map((c) => (c.id === cellId ? { ...c, source } : c)));
    markDirty(true);
  };

  const renderOutputs = (outputs: NbOutput[]) => {
    if (!outputs.length) return null;
    return (
      <div className="ld-nb-outputs">
        {outputs.map((out, i) => {
          if (out.outputType === "stream") {
            return (
              <pre
                key={i}
                className={`ld-nb-out-pre${out.name === "stderr" ? " ld-nb-out-stderr" : ""}`}
              >
                {out.text}
              </pre>
            );
          }
          if (out.outputType === "error") {
            const tb = out.traceback?.length
              ? out.traceback.map((l) => l.replace(/\r?\n$/, "")).join("\n")
              : `${out.ename}: ${out.evalue}`;
            // Strip ANSI escape codes cleanly
            const cleanTb = tb.replace(/\x1b\[[0-9;]*m/g, "");
            return (
              <pre key={i} className="ld-nb-out-pre ld-nb-out-error">
                {cleanTb}
              </pre>
            );
          }
          const data = out.data ?? {};
          if (data["image/png"]) {
            return (
              <img
                key={i}
                className="ld-nb-out-img"
                src={`data:image/png;base64,${data["image/png"].trim()}`}
                alt="plot output"
              />
            );
          }
          if (data["image/svg+xml"]) {
            return (
              <div
                key={i}
                className="ld-nb-out-html"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(data["image/svg+xml"]) }}
              />
            );
          }
          if (data["text/html"]) {
            return (
              <div
                key={i}
                className="ld-nb-out-html"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(data["text/html"]) }}
              />
            );
          }
          if (data["text/plain"]) {
            return (
              <pre key={i} className="ld-nb-out-pre">
                {data["text/plain"]}
              </pre>
            );
          }
          return null;
        })}
      </div>
    );
  };

  return (
    <div
      className="ld-panel"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void saveNotebook();
        }
      }}
    >
      {/* Notebook Toolbar */}
      <div className="ld-panel-toolbar">
        <div className="ld-panel-toolbar-group">
          <button
            className="ld-btn ld-btn-primary ld-btn-sm"
            disabled={runningCellId !== null}
            onClick={() => void runAllCells()}
            title="顺序运行全部代码单元"
          >
            <PlayCircle size={13} strokeWidth={1.6} />
            全部运行
          </button>
          <button
            className="ld-btn ld-btn-outline ld-btn-sm"
            onClick={() => void restartKernel()}
            title="重启 Python 内核"
          >
            <RotateCcw size={12} strokeWidth={1.6} />
            重启内核
          </button>
          <button
            className="ld-btn ld-btn-outline ld-btn-sm"
            onClick={() => void stopKernel()}
            disabled={kernelState === "stopped"}
            title="停止 Python 内核并释放内存"
          >
            <Square size={11} strokeWidth={1.7} />
            停止内核
          </button>
          <div className="ld-divider-v" />
          <button className="ld-btn ld-btn-sm" onClick={() => addCell("code", activeCellId ?? undefined)}>
            <Code2 size={13} strokeWidth={1.6} />
            + 代码
          </button>
          <button className="ld-btn ld-btn-sm" onClick={() => addCell("markdown", activeCellId ?? undefined)}>
            <FileText size={13} strokeWidth={1.6} />
            + Markdown
          </button>
        </div>

        <div className="ld-panel-toolbar-group">
          <span
            className="ld-status-item"
            title={selectedPython?.path ?? "未选择 Python 环境"}
            style={{ fontSize: 11.5, color: "var(--text-muted)", marginRight: 6 }}
          >
            <span className={`ld-kernel-dot ${kernelState}`} />
            {selectedPython ? selectedPython.label : "未选择 Python"} ·{" "}
            {kernelState === "busy" ? "运行中" : kernelState === "idle" ? "就绪" : "已停止"}
          </span>
          <button
            className="ld-btn ld-btn-outline ld-btn-sm"
            disabled={!dirty}
            onClick={() => void saveNotebook()}
          >
            <Save size={12} strokeWidth={1.6} />
            保存
          </button>
        </div>
      </div>

      {error && <div className="ld-banner error">解析 Notebook 失败：{error}</div>}

      <div className="ld-nb-scroll">
        {loading ? (
          <div style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
            正在加载 Notebook...
          </div>
        ) : (
          <div className="ld-nb-inner">
            {cells.length === 0 && (
              <div className="ld-tree-empty">
                <div>当前 Notebook 为空</div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="ld-btn ld-btn-outline" onClick={() => addCell("code")}>
                    <Code2 size={13} strokeWidth={1.6} /> 添加代码单元
                  </button>
                  <button className="ld-btn ld-btn-outline" onClick={() => addCell("markdown")}>
                    <FileText size={13} strokeWidth={1.6} /> 添加 Markdown 单元
                  </button>
                </div>
              </div>
            )}

            {cells.map((cell, index) => {
              const isActive = activeCellId === cell.id;
              const isRunning = runningCellId === cell.id;
              return (
                <div
                  key={cell.id}
                  className={`ld-nb-cell${isActive ? " active" : ""}`}
                  onClick={() => setActiveCellId(cell.id)}
                >
                  <div className="ld-nb-cell-bar">
                    <div className="ld-panel-toolbar-group">
                      {cell.cellType === "code" ? (
                        <>
                          <button
                            className="ld-btn ld-btn-icon ld-btn-sm"
                            disabled={runningCellId !== null}
                            title="运行单元 (Shift+Enter)"
                            onClick={(e) => {
                              e.stopPropagation();
                              void executeCell(cell.id);
                            }}
                          >
                            <Play size={12} strokeWidth={1.8} style={{ color: "var(--accent)" }} />
                          </button>
                          <span className="ld-nb-exec-count">
                            [{isRunning ? "*" : cell.executionCount ?? " "}]
                          </span>
                          <span className="ld-badge">Python</span>
                        </>
                      ) : (
                        <>
                          <span className="ld-badge">Markdown</span>
                          <button
                            className="ld-btn ld-btn-icon ld-btn-sm"
                            title={cell.editing ? "渲染预览 (Shift+Enter)" : "编辑 Markdown"}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCells((prev) =>
                                prev.map((c) => (c.id === cell.id ? { ...c, editing: !c.editing } : c)),
                              );
                            }}
                          >
                            <Pencil size={12} strokeWidth={1.6} />
                          </button>
                        </>
                      )}
                    </div>

                    <div className="ld-panel-toolbar-group">
                      <button
                        className="ld-btn ld-btn-icon ld-btn-sm"
                        title="上移单元"
                        disabled={index === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveCell(cell.id, -1);
                        }}
                      >
                        <ArrowUp size={12} strokeWidth={1.6} />
                      </button>
                      <button
                        className="ld-btn ld-btn-icon ld-btn-sm"
                        title="下移单元"
                        disabled={index === cells.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveCell(cell.id, 1);
                        }}
                      >
                        <ArrowDown size={12} strokeWidth={1.6} />
                      </button>
                      <button
                        className="ld-btn ld-btn-icon ld-btn-sm"
                        title="在下方插入代码单元"
                        onClick={(e) => {
                          e.stopPropagation();
                          addCell("code", cell.id);
                        }}
                      >
                        <Code2 size={12} strokeWidth={1.6} />
                      </button>
                      <button
                        className="ld-btn ld-btn-icon ld-btn-sm"
                        title="删除单元"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteCell(cell.id);
                        }}
                      >
                        <Trash2 size={12} strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>

                  {cell.cellType === "markdown" && !cell.editing ? (
                    <div
                      className="ld-md-preview ld-nb-cell-md"
                      onDoubleClick={() =>
                        setCells((prev) =>
                          prev.map((c) => (c.id === cell.id ? { ...c, editing: true } : c)),
                        )
                      }
                      dangerouslySetInnerHTML={{
                        __html: cell.source.trim()
                          ? sanitizeHtml(renderMarkdownWithMath(cell.source), dirname(path))
                          : '<span style="color: var(--text-faint); font-size: 12px;">双击编辑 Markdown...</span>',
                      }}
                    />
                  ) : (
                    <CellEditor
                      value={cell.source}
                      mode={cell.cellType === "markdown" ? "markdown" : "python"}
                      theme={theme}
                      autoFocus={cell.editing}
                      onChange={(val) => updateCellSource(cell.id, val)}
                      onRunShortcut={() => void executeCell(cell.id)}
                      onSaveShortcut={() => void saveNotebook()}
                      onFocus={() => setActiveCellId(cell.id)}
                    />
                  )}

                  {cell.cellType === "code" && renderOutputs(cell.outputs)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
