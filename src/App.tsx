import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type IWatermarkPanelProps,
} from "dockview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronDown,
  Columns2,
  Copy,
  Cpu,
  Eraser,
  ExternalLink,
  Files,
  FolderOpen,
  History,
  Layers,
  Minus,
  Moon,
  PanelLeft,
  Pencil,
  RefreshCw,
  RotateCw,
  Rows2,
  Search,
  Square,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import { api, basename, dirname, getExt, getFileKind } from "./api";
import { AppContext, useAppContext, type AppContextValue, type TerminalSummary } from "./context";
import { CodeEditorPanel } from "./components/CodeEditorPanel";
import { FileIcon } from "./components/FileIcon";
import { FileTree, SearchSidebar } from "./components/FileTree";
import { NotebookPanel } from "./components/NotebookPanel";
import { PreviewPanel } from "./components/PreviewPanel";
import { loadTermPreset, saveTermPreset, TerminalPanel, type TermPresetId } from "./components/TerminalPanel";
import type {
  EditorStatusInfo,
  FilePanelParams,
  OpenFileOptions,
  PythonEnv,
  SearchFileMatch,
  TerminalPanelParams,
  ThemeMode,
} from "./types";

const LS_THEME = "litedesk.theme";
const LS_RECENT = "litedesk.recentFolders";
const LS_PY_PATH = "litedesk.selectedPython";
const LS_FONT_SIZE = "litedesk.editorFontSize";
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 26;

interface PopoutParams {
  isPopout: boolean;
  file: string | null;
  termCwd: string | null;
  workspace: string | null;
}

function parsePopoutParams(): PopoutParams {
  try {
    const sp = new URLSearchParams(window.location.search);
    return {
      isPopout: sp.get("popout") === "1",
      file: sp.get("file"),
      termCwd: sp.get("termCwd"),
      workspace: sp.get("workspace"),
    };
  } catch {
    return { isPopout: false, file: null, termCwd: null, workspace: null };
  }
}

function loadFontSize(): number {
  try {
    const raw = Number(localStorage.getItem(LS_FONT_SIZE));
    if (Number.isFinite(raw) && raw >= MIN_FONT_SIZE && raw <= MAX_FONT_SIZE) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_FONT_SIZE;
}

function loadRecentFolders(): string[] {
  try {
    const raw = localStorage.getItem(LS_RECENT);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentFolders(folders: string[]) {
  try {
    localStorage.setItem(LS_RECENT, JSON.stringify(folders.slice(0, 10)));
  } catch {
    // ignore storage errors
  }
}

// ── Custom Dockview Tab Header ───────────────────────────────────────────────
const DockTab: React.FC<IDockviewPanelHeaderProps> = ({ api: tabApi, params }) => {
  const { dirtyPanels, onTabContextMenu } = useAppContext();
  const [title, setTitle] = useState(tabApi.title ?? "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const isDirty = Boolean(dirtyPanels[tabApi.id]);

  useEffect(() => {
    const d = tabApi.onDidTitleChange((ev) => setTitle(ev.title));
    return () => d.dispose();
  }, [tabApi]);

  const isTerminal = tabApi.id.startsWith("term-");
  const ext = typeof params?.ext === "string" ? params.ext : getExt(title);

  useEffect(() => {
    if (!isTerminal) return;
    const onRename = (e: Event) => {
      if ((e as CustomEvent<string>).detail === tabApi.id) {
        setDraft(tabApi.title ?? title);
        setEditing(true);
      }
    };
    window.addEventListener("ld-tab-rename", onRename);
    return () => window.removeEventListener("ld-tab-rename", onRename);
  }, [isTerminal, tabApi, title]);

  const commitRename = () => {
    const trimmed = draft.trim();
    if (trimmed) tabApi.setTitle(trimmed);
    setEditing(false);
  };

  return (
    <div
      className="ld-custom-tab"
      title={isTerminal ? `${title}（双击可重命名）` : typeof params?.path === "string" ? params.path : title}
      onDoubleClick={(e) => {
        if (!isTerminal) return;
        e.stopPropagation();
        setDraft(title);
        setEditing(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onTabContextMenu(e, tabApi.id);
      }}
    >
      <FileIcon ext={ext} isTerminal={isTerminal} size={14} />
      {editing ? (
        <input
          className="ld-input"
          style={{ height: 20, width: 112, padding: "0 5px", fontSize: 12 }}
          autoFocus
          value={draft}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setEditing(false);
          }}
        />
      ) : (
        <span className="ld-custom-tab-title">{title}</span>
      )}
      {isDirty && <span className="ld-dirty-dot" title="未保存的更改" />}
      <button
        className="ld-tab-close"
        title="关闭标签页"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          tabApi.close();
        }}
      >
        <X size={13} strokeWidth={1.7} />
      </button>
    </div>
  );
};

// ── Empty State Welcome Watermark ────────────────────────────────────────────
interface WatermarkExtras {
  recentFolders: string[];
  onPickFolder: () => void;
  onSelectFolder: (path: string) => void;
  onNewTerminal: () => void;
}

const WatermarkContext = React.createContext<WatermarkExtras | null>(null);

const WelcomeWatermark: React.FC<IWatermarkPanelProps> = () => {
  const wm = React.useContext(WatermarkContext);
  if (!wm) return null;

  return (
    <div className="ld-welcome">
      <div className="ld-welcome-card">
        <div>
          <div className="ld-welcome-title">
            <span className="ld-brand-mark" style={{ width: 26, height: 26 }}>
              <Layers size={15} strokeWidth={1.8} />
            </span>
            LiteDesk
          </div>
          <div className="ld-welcome-sub">轻量、现代、全能的科研与开发本地工作台</div>
        </div>

        <div className="ld-welcome-actions">
          <button className="ld-btn ld-btn-primary" onClick={wm.onPickFolder}>
            <FolderOpen size={14} strokeWidth={1.6} />
            打开文件夹
          </button>
          <button className="ld-btn ld-btn-outline" onClick={wm.onNewTerminal}>
            <Terminal size={14} strokeWidth={1.6} />
            新建终端
          </button>
        </div>

        {wm.recentFolders.length > 0 && (
          <div className="ld-welcome-recent">
            <div className="ld-welcome-recent-title">最近打开的目录</div>
            {wm.recentFolders.slice(0, 5).map((folder) => (
              <button
                key={folder}
                className="ld-welcome-recent-item"
                onClick={() => wm.onSelectFolder(folder)}
              >
                <FolderOpen size={14} strokeWidth={1.6} style={{ color: "var(--icon-folder)", flexShrink: 0 }} />
                <span style={{ fontWeight: 500 }}>{basename(folder) || folder}</span>
                <span
                  style={{
                    fontSize: 11.5,
                    color: "var(--text-muted)",
                    marginLeft: "auto",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    maxWidth: "58%",
                  }}
                >
                  {folder}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="ld-welcome-shortcuts">
          <div className="ld-welcome-sc-row">
            <span>快速打开文件</span>
            <span className="ld-kbd">Ctrl+P</span>
          </div>
          <div className="ld-welcome-sc-row">
            <span>全局内容搜索</span>
            <span className="ld-kbd">Ctrl+Shift+F</span>
          </div>
          <div className="ld-welcome-sc-row">
            <span>新建 / 聚焦终端</span>
            <span className="ld-kbd">Ctrl+`</span>
          </div>
          <div className="ld-welcome-sc-row">
            <span>切换侧边栏</span>
            <span className="ld-kbd">Ctrl+B</span>
          </div>
          <div className="ld-welcome-sc-row">
            <span>向右拆分当前标签</span>
            <span className="ld-kbd">Ctrl+\</span>
          </div>
        </div>
      </div>
    </div>
  );
};

// Dockview panel registry (stable module-level reference so Dockview never remounts panels)
const DOCK_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps<any>>> = {
  editor: CodeEditorPanel as React.FunctionComponent<IDockviewPanelProps<any>>,
  preview: PreviewPanel as React.FunctionComponent<IDockviewPanelProps<any>>,
  notebook: NotebookPanel as React.FunctionComponent<IDockviewPanelProps<any>>,
  terminal: TerminalPanel as React.FunctionComponent<IDockviewPanelProps<any>>,
};

// ── Main Application ─────────────────────────────────────────────────────────
export const App: React.FC = () => {
  const initialPopout = useMemo(() => parsePopoutParams(), []);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(LS_THEME);
    return saved === "dark" ? "dark" : "light";
  });
  const [editorFontSize, setEditorFontSize] = useState<number>(() => loadFontSize());
  const [isMaximized, setIsMaximized] = useState(false);

  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(initialPopout.workspace);
  const [recentFolders, setRecentFolders] = useState<string[]>(() => loadRecentFolders());
  const [sidebarOpen, setSidebarOpen] = useState(!initialPopout.isPopout);
  const [sidebarTab, setSidebarTab] = useState<"files" | "search">("files");
  const [sidebarWidth, setSidebarWidth] = useState(252);
  const [draggingResizer, setDraggingResizer] = useState(false);
  const [treeRefreshToken, setTreeRefreshToken] = useState(0);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);

  // Dropdowns, Context Menus & Modals
  const [recentMenuOpen, setRecentMenuOpen] = useState(false);
  const [pyMenuOpen, setPyMenuOpen] = useState(false);
  const [tabCtxMenu, setTabCtxMenu] = useState<{ x: number; y: number; panelId: string } | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState("");
  const [quickResults, setQuickResults] = useState<SearchFileMatch[]>([]);
  const [quickIndex, setQuickIndex] = useState(0);

  // Python Envs & Status Bar
  const [pythonEnvs, setPythonEnvs] = useState<PythonEnv[]>([]);
  const [selectedPython, setSelectedPython] = useState<PythonEnv | null>(null);
  const [dirtyPanels, setDirtyPanels] = useState<Record<string, boolean>>({});
  const [terminals, setTerminals] = useState<TerminalSummary[]>([]);
  const [statusInfo, setStatusInfo] = useState<EditorStatusInfo>({ encoding: "UTF-8" });
  const [memoryMb, setMemoryMb] = useState<number | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; tone: "info" | "error" } | null>(null);

  const dockApiRef = useRef<DockviewApi | null>(null);
  const dockHostRef = useRef<HTMLElement>(null);
  const termCounterRef = useRef(0);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const openWordsRef = useRef<Map<string, string[]>>(new Map());
  const popoutHandledRef = useRef(false);

  // Apply theme attribute to root HTML
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(LS_THEME, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Apply --editor-font-size CSS variable and persist
  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-size", `${editorFontSize}px`);
    try {
      localStorage.setItem(LS_FONT_SIZE, String(editorFontSize));
    } catch {
      // ignore
    }
  }, [editorFontSize]);

  // Track Tauri window maximize state for frameless titlebar button
  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    void win.isMaximized().then(setIsMaximized).catch(() => {});
    void win
      .onResized(() => {
        void win.isMaximized().then(setIsMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  // Block WebView2 default browser context menu everywhere except text inputs/textareas
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Global Ctrl + Mouse Wheel zoom (always block browser page zoom; zoom editorFontSize outside image/PDF stages)
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".ld-image-stage") || target?.closest(".ld-pdf-stage")) {
        return;
      }
      e.preventDefault();
      if (target?.closest(".ld-pdf-viewer")) {
        return;
      }
      const delta = e.deltaY < 0 ? 1 : -1;
      setEditorFontSize((prev) => Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, prev + delta)));
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  const toast = useCallback((text: string, tone: "info" | "error" = "info") => {
    setToastMsg({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2800);
  }, []);

  const setPanelDirty = useCallback((panelId: string, dirty: boolean) => {
    setDirtyPanels((prev) => {
      if (Boolean(prev[panelId]) === dirty) return prev;
      const next = { ...prev };
      if (dirty) next[panelId] = true;
      else delete next[panelId];
      return next;
    });
  }, []);

  const selectWorkspace = useCallback((folderPath: string) => {
    setWorkspaceRoot(folderPath);
    setRecentFolders((prev) => {
      const next = [folderPath, ...prev.filter((p) => p !== folderPath)].slice(0, 10);
      saveRecentFolders(next);
      return next;
    });
    setRecentMenuOpen(false);
    setSidebarOpen(true);
    setSidebarTab("files");
  }, []);

  const pickFolder = useCallback(async () => {
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: "选择工作区文件夹" });
      if (typeof selected === "string" && selected) {
        selectWorkspace(selected);
      }
    } catch (err) {
      toast(`打开文件夹失败: ${String(err)}`, "error");
    }
  }, [selectWorkspace, toast]);

  // Discover Python environments whenever workspaceRoot changes
  const refreshPythonEnvs = useCallback(
    async (root: string | null) => {
      try {
        const envs = await api.discoverPythonEnvs(root);
        setPythonEnvs((prev) => {
          const customOnes = prev.filter((e) => e.kind === "custom");
          const merged = [...envs];
          for (const c of customOnes) {
            if (!merged.some((m) => m.path === c.path)) merged.push(c);
          }
          return merged;
        });
        setSelectedPython((curr) => {
          if (curr && envs.some((e) => e.path === curr.path)) return curr;
          const savedPath = localStorage.getItem(LS_PY_PATH);
          if (savedPath) {
            const match = envs.find((e) => e.path === savedPath);
            if (match) return match;
          }
          return envs[0] ?? curr ?? null;
        });
      } catch {
        // Ignore discovery failure if no Python installed
      }
    },
    [],
  );

  useEffect(() => {
    void refreshPythonEnvs(workspaceRoot);
  }, [workspaceRoot, refreshPythonEnvs]);

  const browsePythonExe = async () => {
    setPyMenuOpen(false);
    try {
      const picked = await openDialog({
        multiple: false,
        title: "选择 python.exe",
        filters: [{ name: "Python Executable", extensions: ["exe"] }],
      });
      if (typeof picked === "string" && picked) {
        const env: PythonEnv = {
          label: `Custom (${basename(dirname(picked)) || "python"})`,
          path: picked,
          version: "",
          kind: "custom",
        };
        setPythonEnvs((prev) => (prev.some((e) => e.path === picked) ? prev : [env, ...prev]));
        setSelectedPython(env);
        localStorage.setItem(LS_PY_PATH, picked);
      }
    } catch (err) {
      toast(`选择 Python 失败: ${String(err)}`, "error");
    }
  };

  // Poll live RAM usage every 10s
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const mb = await api.getAppMemoryMb();
        if (alive) setMemoryMb(mb);
      } catch {
        // ignore
      }
    };
    void poll();
    const timer = window.setInterval(poll, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // Open file into Dockview
  const openFile = useCallback((filePath: string, opts?: OpenFileOptions) => {
    const dock = dockApiRef.current;
    if (!dock) return;

    const ext = getExt(filePath);
    const kind = getFileKind(ext);
    const component = kind === "notebook" ? "notebook" : kind === "text" ? "editor" : "preview";
    const panelId = `file:${filePath.toLowerCase()}`;

    const existing = dock.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      if (opts?.line || opts?.forceReload) {
        existing.api.updateParameters({
          ...(opts.line ? { initialLine: opts.line } : {}),
          ...(opts.forceReload ? { version: Date.now() } : {}),
        });
      }
      return;
    }

    const activePanel = dock.activePanel;
    const position =
      opts?.splitRight && activePanel
        ? { referencePanel: activePanel.id, direction: "right" as const }
        : undefined;

    const params: FilePanelParams = {
      path: filePath,
      ext,
      kind,
      initialLine: opts?.line,
      version: Date.now(),
    };

    dock.addPanel({
      id: panelId,
      component,
      title: basename(filePath) || filePath,
      params,
      position,
    });
  }, []);

  // Open new Terminal panel in Dockview (defaults to VS Code-style bottom ~34% split when files are open)
  const openTerminal = useCallback(
    (cwdOverride?: string, splitRight = false) => {
      const dock = dockApiRef.current;
      if (!dock) return;
      termCounterRef.current += 1;
      const n = termCounterRef.current;
      const cwd = cwdOverride || workspaceRoot || ".";
      const existingTerm = dock.panels.find((p) => p.id.startsWith("term-"));
      const activePanel = dock.activePanel;

      const params: TerminalPanelParams = {
        cwd,
        title: `PowerShell ${n}`,
      };

      let position:
        | { referencePanel: string; direction: "right" | "within" }
        | { referenceGroup: string; direction: "below" }
        | undefined;
      let createdBottomSplit = false;

      if (splitRight && activePanel) {
        position = { referencePanel: activePanel.id, direction: "right" };
      } else if (existingTerm) {
        position = { referencePanel: existingTerm.id, direction: "within" };
      } else if (dock.groups.length > 0) {
        const refGroup = activePanel?.group ?? dock.groups[0];
        position = { referenceGroup: refGroup.id, direction: "below" };
        createdBottomSplit = true;
      }

      const panel = dock.addPanel({
        id: `term-${n}-${Date.now()}`,
        component: "terminal",
        title: `PowerShell ${n}`,
        params,
        position,
      });

      if (createdBottomSplit) {
        const hostHeight = dockHostRef.current?.clientHeight ?? window.innerHeight - 62;
        const targetHeight = Math.max(180, Math.round(hostHeight * 0.34));
        setTimeout(() => {
          panel.group.api.setSize({ height: targetHeight });
        }, 0);
      }
    },
    [workspaceRoot],
  );

  // LaTeX companion PDF split-right & refresh
  const openCompanionPdf = useCallback(
    async (texPath: string) => {
      const pdfPath = texPath.replace(/\.tex$/i, ".pdf");
      try {
        await api.getFileMeta(pdfPath);
        openFile(pdfPath, { splitRight: true, forceReload: true });
      } catch {
        toast(`未找到同名 PDF：${basename(pdfPath)}，请先在终端编译 LaTeX`, "error");
      }
    },
    [openFile, toast],
  );

  // Check CLI startup path on mount (skipped in popout windows)
  useEffect(() => {
    if (initialPopout.isPopout) return;
    const checkStartup = async () => {
      try {
        const startPath = await api.getStartupPath();
        if (!startPath) return;
        const meta = await api.getFileMeta(startPath);
        if (meta.isDir) {
          selectWorkspace(meta.path);
        } else {
          const parent = dirname(meta.path);
          if (parent) selectWorkspace(parent);
          setTimeout(() => openFile(meta.path), 120);
        }
      } catch {
        // ignore if no startup arg
      }
    };
    void checkStartup();
  }, [initialPopout.isPopout, selectWorkspace, openFile]);

  // Quick Open search effect
  useEffect(() => {
    if (!quickOpen || !workspaceRoot) {
      setQuickResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const matches = await api.searchFiles(workspaceRoot, quickQuery.trim(), 80);
        if (!cancelled) {
          setQuickResults(matches);
          setQuickIndex(0);
        }
      } catch {
        if (!cancelled) setQuickResults([]);
      }
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [quickOpen, quickQuery, workspaceRoot]);

  // Close topbar dropdowns & tab context menu on outside click / Escape
  useEffect(() => {
    if (!recentMenuOpen && !pyMenuOpen && !tabCtxMenu) return;
    const close = () => {
      setRecentMenuOpen(false);
      setPyMenuOpen(false);
      setTabCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [recentMenuOpen, pyMenuOpen, tabCtxMenu]);

  // Sidebar drag resize
  useEffect(() => {
    if (!draggingResizer) return;
    const onMove = (e: MouseEvent) => {
      setSidebarWidth(Math.min(480, Math.max(180, e.clientX)));
    };
    const onUp = () => setDraggingResizer(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingResizer]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.code === "Backquote") {
        e.preventDefault();
        const dock = dockApiRef.current;
        const existingTerm = dock?.panels.find((p) => p.id.startsWith("term-"));
        if (existingTerm && !e.shiftKey) {
          existingTerm.api.setActive();
        } else {
          openTerminal(undefined, false);
        }
      } else if (key === "0" && !e.shiftKey) {
        e.preventDefault();
        setEditorFontSize(DEFAULT_FONT_SIZE);
      } else if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        setQuickOpen(true);
        setQuickQuery("");
        setTimeout(() => quickInputRef.current?.focus(), 20);
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarTab("search");
        setSearchFocusTrigger((n) => n + 1);
      } else if (e.key === "\\") {
        e.preventDefault();
        const dock = dockApiRef.current;
        const active = dock?.activePanel;
        if (dock && active && active.group.panels.length > 1) {
          const newGroup = dock.addGroup({
            referenceGroup: active.group,
            direction: "right",
          });
          active.api.moveTo({ group: newGroup });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openTerminal]);

  const syncTerminals = useCallback(() => {
    const dock = dockApiRef.current;
    if (!dock) {
      setTerminals([]);
      return;
    }
    const activeId = dock.activePanel?.id ?? null;
    const list: TerminalSummary[] = dock.panels
      .filter((p) => p.id.startsWith("term-"))
      .map((p) => ({
        id: p.id,
        title: p.title || "PowerShell",
        isActive: p.id === activeId || p.api.isActive,
      }));
    setTerminals(list);
  }, []);

  const focusPanel = useCallback(
    (panelId: string) => {
      dockApiRef.current?.getPanel(panelId)?.api.setActive();
      syncTerminals();
    },
    [syncTerminals],
  );

  const renamePanel = useCallback(
    (panelId: string, newTitle: string) => {
      const trimmed = newTitle.trim();
      if (!trimmed) return;
      dockApiRef.current?.getPanel(panelId)?.api.setTitle(trimmed);
      syncTerminals();
    },
    [syncTerminals],
  );

  const closePanel = useCallback(
    (panelId: string) => {
      dockApiRef.current?.getPanel(panelId)?.api.close();
      syncTerminals();
    },
    [syncTerminals],
  );

  const onDockReady = useCallback(
    (event: DockviewReadyEvent) => {
      dockApiRef.current = event.api;
      event.api.onDidAddPanel(() => syncTerminals());
      event.api.onDidRemovePanel(() => syncTerminals());
      event.api.onDidActivePanelChange(() => syncTerminals());
      if (initialPopout.isPopout && !popoutHandledRef.current) {
        popoutHandledRef.current = true;
        if (initialPopout.file) {
          openFile(initialPopout.file);
        } else if (initialPopout.termCwd) {
          openTerminal(initialPopout.termCwd, false);
        }
      }
      syncTerminals();
    },
    [initialPopout, openFile, openTerminal, syncTerminals],
  );

  const onTabContextMenu = useCallback((e: React.MouseEvent, panelId: string) => {
    const menuW = 228;
    const menuH = 360;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    setRecentMenuOpen(false);
    setPyMenuOpen(false);
    setTabCtxMenu({ x, y, panelId });
  }, []);

  const refreshTree = useCallback(() => setTreeRefreshToken((n) => n + 1), []);

  const appCtxValue = useMemo<AppContextValue>(
    () => ({
      theme,
      editorFontSize,
      workspaceRoot,
      pythonEnvs,
      selectedPython,
      dirtyPanels,
      terminals,
      setPanelDirty,
      setStatusInfo,
      openFile,
      openTerminal,
      focusPanel,
      renamePanel,
      closePanel,
      openCompanionPdf,
      onTabContextMenu,
      refreshTree,
      toast,
      openWordsRef,
    }),
    [
      theme,
      editorFontSize,
      workspaceRoot,
      pythonEnvs,
      selectedPython,
      dirtyPanels,
      terminals,
      setPanelDirty,
      openFile,
      openTerminal,
      focusPanel,
      renamePanel,
      closePanel,
      openCompanionPdf,
      onTabContextMenu,
      refreshTree,
      toast,
    ],
  );

  const watermarkExtras = useMemo<WatermarkExtras>(
    () => ({
      recentFolders,
      onPickFolder: () => void pickFolder(),
      onSelectFolder: selectWorkspace,
      onNewTerminal: () => openTerminal(undefined, false),
    }),
    [recentFolders, pickFolder, selectWorkspace, openTerminal],
  );

  return (
    <AppContext.Provider value={appCtxValue}>
      <WatermarkContext.Provider value={watermarkExtras}>
        <div className="ld-app">
          {/* ── Top Bar (38px Frameless Titlebar) ──────────────────────── */}
          <header
            className="ld-topbar"
            data-tauri-drag-region
            onDoubleClick={(e) => {
              const target = e.target as HTMLElement | null;
              if (target?.closest("button, input, .ld-dropdown-menu")) return;
              void getCurrentWindow().toggleMaximize();
            }}
          >
            <div className="ld-topbar-left">
              <div className="ld-brand" data-tauri-drag-region>
                <span className="ld-brand-mark" data-tauri-drag-region>
                  <Layers size={11} strokeWidth={2} />
                </span>
                <span className="ld-brand-name" data-tauri-drag-region>LiteDesk</span>
              </div>

              <button
                className={`ld-btn ld-btn-icon${sidebarOpen ? " ld-btn-active" : ""}`}
                title="切换侧边栏 (Ctrl+B)"
                onClick={() => setSidebarOpen((v) => !v)}
              >
                <PanelLeft size={15} strokeWidth={1.6} />
              </button>

              <div className="ld-divider-v" />

              <button className="ld-btn" onClick={() => void pickFolder()} title="打开工作区文件夹">
                <FolderOpen size={14} strokeWidth={1.6} />
                <span className="ld-topbar-label">打开文件夹</span>
              </button>

              <div className="ld-dropdown-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  className="ld-btn ld-btn-icon"
                  title="最近打开的文件夹"
                  onClick={() => {
                    setRecentMenuOpen((v) => !v);
                    setPyMenuOpen(false);
                  }}
                >
                  <History size={14} strokeWidth={1.6} />
                </button>
                {recentMenuOpen && (
                  <div className="ld-dropdown-menu">
                    <div className="ld-dropdown-label">最近打开的目录</div>
                    {recentFolders.length === 0 ? (
                      <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--text-muted)" }}>
                        暂无历史记录
                      </div>
                    ) : (
                      recentFolders.map((f) => (
                        <button
                          key={f}
                          className={`ld-dropdown-item${f === workspaceRoot ? " selected" : ""}`}
                          onClick={() => selectWorkspace(f)}
                        >
                          <FolderOpen size={14} strokeWidth={1.6} style={{ color: "var(--icon-folder)" }} />
                          <div className="ld-dropdown-item-meta">
                            <span className="ld-dropdown-item-title">{basename(f) || f}</span>
                            <span className="ld-dropdown-item-sub">{f}</span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <button
                className="ld-btn"
                title="新建独立终端面板 (Ctrl+~)"
                onClick={() => openTerminal(undefined, false)}
              >
                <Terminal size={14} strokeWidth={1.6} />
                <span className="ld-topbar-label">新建终端</span>
              </button>
            </div>

            <div className="ld-topbar-center" data-tauri-drag-region>
              <button
                className="ld-quick-trigger"
                title="搜索并快速打开文件 (Ctrl+P)"
                onClick={() => {
                  setQuickOpen(true);
                  setQuickQuery("");
                  setTimeout(() => quickInputRef.current?.focus(), 20);
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <Search size={13} strokeWidth={1.6} style={{ flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {workspaceRoot ? `搜索文件 · ${basename(workspaceRoot)}` : "搜索文件..."}
                  </span>
                </span>
                <span className="ld-kbd">Ctrl+P</span>
              </button>
            </div>

            <div className="ld-topbar-right">
              <button
                className="ld-btn ld-btn-icon"
                title="全局内容搜索 (Ctrl+Shift+F)"
                onClick={() => {
                  setSidebarOpen(true);
                  setSidebarTab("search");
                  setSearchFocusTrigger((n) => n + 1);
                }}
              >
                <Search size={14} strokeWidth={1.6} />
              </button>

              {/* Python Env Selector */}
              <div className="ld-dropdown-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  className="ld-btn ld-btn-outline ld-py-btn"
                  title={selectedPython?.path ?? "选择 Python 环境"}
                  onClick={() => {
                    setPyMenuOpen((v) => !v);
                    setRecentMenuOpen(false);
                  }}
                >
                  <Cpu size={13} strokeWidth={1.6} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {selectedPython ? selectedPython.label : "Python 环境"}
                  </span>
                  <ChevronDown size={12} strokeWidth={1.6} style={{ flexShrink: 0 }} />
                </button>

                {pyMenuOpen && (
                  <div className="ld-dropdown-menu align-right">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingRight: 4,
                      }}
                    >
                      <span className="ld-dropdown-label">Python 解释器</span>
                      <button
                        className="ld-btn ld-btn-icon ld-btn-sm"
                        title="重新扫描环境"
                        onClick={() => void refreshPythonEnvs(workspaceRoot)}
                      >
                        <RefreshCw size={12} strokeWidth={1.6} />
                      </button>
                    </div>
                    {pythonEnvs.length === 0 ? (
                      <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--text-muted)" }}>
                        未自动检测到 Python，请手动指定
                      </div>
                    ) : (
                      pythonEnvs.map((env) => (
                        <button
                          key={env.path}
                          className={`ld-dropdown-item${selectedPython?.path === env.path ? " selected" : ""}`}
                          onClick={() => {
                            setSelectedPython(env);
                            localStorage.setItem(LS_PY_PATH, env.path);
                            setPyMenuOpen(false);
                          }}
                        >
                          <div className="ld-dropdown-item-meta">
                            <span className="ld-dropdown-item-title">
                              {env.label} {env.version ? `(${env.version})` : ""}
                            </span>
                            <span className="ld-dropdown-item-sub">{env.path}</span>
                          </div>
                          <span className="ld-badge">{env.kind}</span>
                        </button>
                      ))
                    )}
                    <div className="ld-dropdown-sep" />
                    <button className="ld-dropdown-item" onClick={() => void browsePythonExe()}>
                      <FolderOpen size={13} strokeWidth={1.6} />
                      手动选择 python.exe...
                    </button>
                  </div>
                )}
              </div>

              <button
                className="ld-btn ld-btn-icon"
                title={theme === "light" ? "切换到深色主题" : "切换到浅色主题"}
                onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              >
                {theme === "light" ? (
                  <Moon size={14} strokeWidth={1.6} />
                ) : (
                  <Sun size={14} strokeWidth={1.6} />
                )}
              </button>

              <div className="ld-win-controls">
                <button
                  className="ld-win-btn"
                  title="最小化"
                  onClick={() => void getCurrentWindow().minimize()}
                >
                  <Minus size={14} strokeWidth={1.6} />
                </button>
                <button
                  className="ld-win-btn"
                  title={isMaximized ? "还原" : "最大化"}
                  onClick={() => void getCurrentWindow().toggleMaximize()}
                >
                  {isMaximized ? (
                    <Copy size={12} strokeWidth={1.6} />
                  ) : (
                    <Square size={12} strokeWidth={1.6} />
                  )}
                </button>
                <button
                  className="ld-win-btn close"
                  title="关闭窗口"
                  onClick={() => void getCurrentWindow().close()}
                >
                  <X size={15} strokeWidth={1.6} />
                </button>
              </div>
            </div>
          </header>

          {/* ── Main Body ──────────────────────────────────────────────── */}
          <div className="ld-body">
            {sidebarOpen && (
              <>
                <aside className="ld-sidebar" style={{ width: sidebarWidth }}>
                  <div className="ld-sidebar-tabs">
                    <div className="ld-sidebar-tab-group">
                      <button
                        className={`ld-sidebar-tab${sidebarTab === "files" ? " active" : ""}`}
                        onClick={() => setSidebarTab("files")}
                      >
                        <Files size={13} strokeWidth={1.6} />
                        资源管理器
                      </button>
                      <button
                        className={`ld-sidebar-tab${sidebarTab === "search" ? " active" : ""}`}
                        onClick={() => {
                          setSidebarTab("search");
                          setSearchFocusTrigger((n) => n + 1);
                        }}
                      >
                        <Search size={13} strokeWidth={1.6} />
                        搜索
                      </button>
                    </div>
                  </div>

                  {sidebarTab === "files" ? (
                    <FileTree
                      rootPath={workspaceRoot}
                      refreshToken={treeRefreshToken}
                      onOpenFolder={() => void pickFolder()}
                    />
                  ) : (
                    <SearchSidebar rootPath={workspaceRoot} focusTrigger={searchFocusTrigger} />
                  )}
                </aside>

                <div
                  className={`ld-resizer${draggingResizer ? " dragging" : ""}`}
                  onMouseDown={() => setDraggingResizer(true)}
                />
              </>
            )}

            <main ref={dockHostRef} className="ld-dock-host">
              <DockviewReact
                className={`ld-dockview ${theme === "dark" ? "dockview-theme-dark" : "dockview-theme-light"}`}
                components={DOCK_COMPONENTS}
                defaultTabComponent={DockTab}
                watermarkComponent={WelcomeWatermark}
                onReady={onDockReady}
              />
            </main>
          </div>

          {/* ── Bottom Slim Status Bar (24px) ──────────────────────────── */}
          <footer className="ld-statusbar">
            <div className="ld-status-left">
              <span className="ld-status-item" title={workspaceRoot ?? ""}>
                <FolderOpen size={12} strokeWidth={1.6} />
                {workspaceRoot ? basename(workspaceRoot) || workspaceRoot : "未打开工作区"}
              </span>
              {selectedPython && (
                <span className="ld-status-item" title={selectedPython.path}>
                  <Cpu size={12} strokeWidth={1.6} />
                  {selectedPython.label}
                </span>
              )}
            </div>

            <div className="ld-status-right">
              {statusInfo.line != null && statusInfo.col != null && (
                <span className="ld-status-item">
                  行 {statusInfo.line}, 列 {statusInfo.col}
                </span>
              )}
              {statusInfo.chars != null && (
                <span className="ld-status-item">{statusInfo.chars} 字符</span>
              )}
              {statusInfo.language && <span className="ld-status-item">{statusInfo.language}</span>}
              {statusInfo.encoding && <span className="ld-status-item">{statusInfo.encoding}</span>}
              {memoryMb != null && (
                <span className="ld-status-item" title="主进程内存占用">
                  RAM {Math.round(memoryMb)} MB
                </span>
              )}
            </div>
          </footer>

          {/* ── Quick Open Modal (Ctrl+P) ──────────────────────────────── */}
          {quickOpen && (
            <div className="ld-modal-backdrop" onClick={() => setQuickOpen(false)}>
              <div className="ld-quick-modal" onClick={(e) => e.stopPropagation()}>
                <div className="ld-quick-input-wrap">
                  <Search size={15} strokeWidth={1.6} style={{ color: "var(--text-muted)" }} />
                  <input
                    ref={quickInputRef}
                    className="ld-quick-input"
                    placeholder={workspaceRoot ? "输入文件名以快速打开..." : "请先打开一个文件夹"}
                    value={quickQuery}
                    onChange={(e) => setQuickQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setQuickOpen(false);
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setQuickIndex((i) => Math.min(quickResults.length - 1, i + 1));
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setQuickIndex((i) => Math.max(0, i - 1));
                      } else if (e.key === "Enter") {
                        const hit = quickResults[quickIndex];
                        if (hit) {
                          openFile(hit.path);
                          setQuickOpen(false);
                        }
                      }
                    }}
                  />
                  <span className="ld-kbd">ESC</span>
                </div>

                <div className="ld-quick-list">
                  {!workspaceRoot ? (
                    <div className="ld-tree-empty">请先打开一个工作区文件夹</div>
                  ) : quickResults.length === 0 ? (
                    <div className="ld-tree-empty">无匹配文件</div>
                  ) : (
                    quickResults.map((item, idx) => (
                      <div
                        key={item.path}
                        className={`ld-quick-item${idx === quickIndex ? " active" : ""}`}
                        onMouseEnter={() => setQuickIndex(idx)}
                        onClick={() => {
                          openFile(item.path);
                          setQuickOpen(false);
                        }}
                      >
                        <FileIcon ext={item.ext} size={14} />
                        <span className="ld-quick-item-name">{item.name}</span>
                        <span className="ld-quick-item-path">{item.relPath}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── Tab Context Menu ───────────────────────────────────────── */}
          {tabCtxMenu && (() => {
            const dock = dockApiRef.current;
            const panel = dock?.getPanel(tabCtxMenu.panelId);
            if (!dock || !panel) return null;
            const isTerm = panel.id.startsWith("term-");
            const panelParams = panel.params as Partial<FilePanelParams & TerminalPanelParams> | undefined;
            const filePath = !isTerm && typeof panelParams?.path === "string" ? panelParams.path : null;
            const termCwd = isTerm && typeof panelParams?.cwd === "string" ? panelParams.cwd : null;
            const groupPanels = [...panel.group.panels];
            const idx = groupPanels.findIndex((p) => p.id === panel.id);
            const canSplit = groupPanels.length > 1;

            const splitPanel = (direction: "right" | "below") => {
              setTabCtxMenu(null);
              if (!canSplit) {
                toast("当前分组只有 1 个标签页，拖拽或打开其他标签即可分屏");
                return;
              }
              const newGroup = dock.addGroup({ referenceGroup: panel.group, direction });
              panel.api.moveTo({ group: newGroup });
            };

            const moveToNewWindow = async () => {
              setTabCtxMenu(null);
              if (dirtyPanels[panel.id]) {
                toast("请先按 Ctrl+S 保存当前文件再移动到新窗口", "error");
                return;
              }
              try {
                await api.openPopoutWindow({
                  filePath,
                  terminalCwd: isTerm ? termCwd || workspaceRoot || "." : null,
                  workspaceRoot,
                  title: panel.title || "LiteDesk",
                });
                panel.api.close();
              } catch (err) {
                toast(`打开新窗口失败: ${String(err)}`, "error");
              }
            };

            return (
              <div
                className="ld-ctx-menu"
                style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
                onClick={(e) => e.stopPropagation()}
              >
                <button className="ld-ctx-item" onClick={() => splitPanel("right")}>
                  <Columns2 size={14} strokeWidth={1.6} /> 向右分屏
                </button>
                <button className="ld-ctx-item" onClick={() => splitPanel("below")}>
                  <Rows2 size={14} strokeWidth={1.6} /> 向下分屏
                </button>
                <button className="ld-ctx-item" onClick={() => void moveToNewWindow()}>
                  <ExternalLink size={14} strokeWidth={1.6} /> 移动到新窗口
                </button>

                {isTerm && (
                  <>
                    <div className="ld-dropdown-sep" />
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        panel.api.setActive();
                        window.dispatchEvent(
                          new CustomEvent("ld-term-action", { detail: { panelId: panel.id, action: "search" } }),
                        );
                      }}
                    >
                      <Search size={14} strokeWidth={1.6} /> 搜索终端内容 (Ctrl+F)
                    </button>
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        window.dispatchEvent(
                          new CustomEvent("ld-term-action", { detail: { panelId: panel.id, action: "clear" } }),
                        );
                      }}
                    >
                      <Eraser size={14} strokeWidth={1.6} /> 清空终端
                    </button>
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        window.dispatchEvent(new CustomEvent("ld-tab-rename", { detail: panel.id }));
                      }}
                    >
                      <Pencil size={14} strokeWidth={1.6} /> 重命名终端
                    </button>
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        window.dispatchEvent(
                          new CustomEvent("ld-term-action", { detail: { panelId: panel.id, action: "restart" } }),
                        );
                      }}
                    >
                      <RotateCw size={14} strokeWidth={1.6} /> 重启终端
                    </button>
                    <div className="ld-dropdown-sep" />
                    <div style={{ padding: "4px 8px 6px" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>终端配色方案</div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                        {(
                          [
                            ["auto", "跟随主题"],
                            ["dark", "深色黑底"],
                            ["github-light", "GitHub 浅"],
                            ["one-dark", "One Dark"],
                          ] as Array<[TermPresetId, string]>
                        ).map(([pid, label]) => {
                          const activePreset = loadTermPreset() === pid;
                          return (
                            <button
                              key={pid}
                              className="ld-btn"
                              style={{
                                height: 24,
                                fontSize: 11.5,
                                justifyContent: "center",
                                background: activePreset ? "var(--bg-selected)" : "var(--bg-header)",
                                color: activePreset ? "var(--accent)" : "var(--text)",
                                borderColor: activePreset ? "var(--accent)" : "var(--border)",
                              }}
                              onClick={() => {
                                saveTermPreset(pid);
                                setTabCtxMenu(null);
                              }}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {filePath && (
                  <>
                    <div className="ld-dropdown-sep" />
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        void api.revealInExplorer(filePath).catch((e) => toast(String(e), "error"));
                      }}
                    >
                      <FolderOpen size={14} strokeWidth={1.6} /> 在文件资源管理器中打开
                    </button>
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        setTabCtxMenu(null);
                        void navigator.clipboard
                          .writeText(filePath)
                          .then(() => toast("已复制路径"))
                          .catch(() => toast("复制路径失败", "error"));
                      }}
                    >
                      <Copy size={14} strokeWidth={1.6} /> 复制路径
                    </button>
                  </>
                )}

                <div className="ld-dropdown-sep" />
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setTabCtxMenu(null);
                    panel.api.close();
                  }}
                >
                  <X size={14} strokeWidth={1.6} /> 关闭
                </button>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setTabCtxMenu(null);
                    groupPanels.filter((p) => p.id !== panel.id).forEach((p) => p.api.close());
                  }}
                >
                  关闭其他标签
                </button>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setTabCtxMenu(null);
                    if (idx >= 0) groupPanels.slice(idx + 1).forEach((p) => p.api.close());
                  }}
                >
                  关闭右侧标签
                </button>
                <button
                  className="ld-ctx-item danger"
                  onClick={() => {
                    setTabCtxMenu(null);
                    groupPanels.forEach((p) => p.api.close());
                  }}
                >
                  关闭全部
                </button>
              </div>
            );
          })()}

          {/* ── Toast Feedback ─────────────────────────────────────────── */}
          {toastMsg && (
            <div className={`ld-toast${toastMsg.tone === "error" ? " error" : ""}`}>
              {toastMsg.text}
            </div>
          )}
        </div>
      </WatermarkContext.Provider>
    </AppContext.Provider>
  );
};
