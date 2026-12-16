import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import { api, basename, dirname, getExt } from "../api";
import { useAppContext } from "../context";
import type { FileEntry, TextSearchMatch } from "../types";
import { FileIcon } from "./FileIcon";

// ── FileTree Component ───────────────────────────────────────────────────────
interface FileTreeProps {
  rootPath: string | null;
  refreshToken: number;
  onOpenFolder: () => void;
}

interface CtxMenuState {
  x: number;
  y: number;
  entry: FileEntry | null; // null = root background
}

type DialogState =
  | { kind: "create"; parentDir: string; isDir: boolean }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "delete"; entry: FileEntry }
  | null;

export const FileTree: React.FC<FileTreeProps> = ({ rootPath, refreshToken, onOpenFolder }) => {
  const { openFile, openTerminal, toast } = useAppContext();
  const [childrenMap, setChildrenMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [dialogInput, setDialogInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const loadDir = useCallback(
    async (dirPath: string) => {
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      try {
        const list = await api.listDir(dirPath);
        setChildrenMap((prev) => ({ ...prev, [dirPath]: list }));
      } catch (err) {
        toast(`读取目录失败: ${String(err)}`, "error");
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(dirPath);
          return next;
        });
      }
    },
    [toast],
  );

  // Initial load when rootPath changes
  useEffect(() => {
    setChildrenMap({});
    setExpanded(new Set());
    setSelectedPath(null);
    if (rootPath) {
      void loadDir(rootPath);
    }
  }, [rootPath, loadDir]);

  // Refresh currently visible directories on refreshToken increment
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const refreshVisible = useCallback(async () => {
    if (!rootPath) return;
    const dirs = [rootPath, ...Array.from(expandedRef.current)];
    await Promise.all(dirs.map((d) => loadDir(d)));
  }, [rootPath, loadDir]);

  useEffect(() => {
    if (refreshToken > 0) {
      void refreshVisible();
    }
  }, [refreshToken, refreshVisible]);

  // Close context menu on global click / escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (dialog && (dialog.kind === "create" || dialog.kind === "rename")) {
      setTimeout(() => {
        inputRef.current?.focus();
        if (dialog.kind === "rename") {
          const dot = dialog.entry.name.lastIndexOf(".");
          inputRef.current?.setSelectionRange(0, dot > 0 ? dot : dialog.entry.name.length);
        }
      }, 20);
    }
  }, [dialog]);

  const toggleDir = useCallback(
    (dirPath: string) => {
      const willExpand = !expandedRef.current.has(dirPath);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) next.delete(dirPath);
        else next.add(dirPath);
        return next;
      });
      if (willExpand && !childrenMap[dirPath]) {
        void loadDir(dirPath);
      }
    },
    [childrenMap, loadDir],
  );

  const collapseAll = () => setExpanded(new Set());

  const getTargetParentDir = (): string => {
    if (!rootPath) return "";
    if (!selectedPath) return rootPath;
    // Find if selectedPath is a directory
    for (const entries of Object.values(childrenMap)) {
      const hit = entries.find((e) => e.path === selectedPath);
      if (hit) return hit.isDir ? hit.path : dirname(hit.path);
    }
    return rootPath;
  };

  const openCreateDialog = (parentDir: string, isDir: boolean) => {
    setDialogInput("");
    setDialog({ kind: "create", parentDir, isDir });
  };

  const openRenameDialog = (entry: FileEntry) => {
    setDialogInput(entry.name);
    setDialog({ kind: "rename", entry });
  };

  const handleDialogConfirm = async () => {
    if (!dialog) return;
    try {
      if (dialog.kind === "create") {
        const name = dialogInput.trim();
        if (!name) return;
        const created = await api.createEntry(dialog.parentDir, name, dialog.isDir);
        setExpanded((prev) => new Set(prev).add(dialog.parentDir));
        await loadDir(dialog.parentDir);
        setSelectedPath(created.path);
        if (!created.isDir) openFile(created.path);
      } else if (dialog.kind === "rename") {
        const name = dialogInput.trim();
        if (!name || name === dialog.entry.name) {
          setDialog(null);
          return;
        }
        const parent = dirname(dialog.entry.path);
        await api.renameEntry(dialog.entry.path, name);
        await loadDir(parent || rootPath || "");
      } else if (dialog.kind === "delete") {
        const parent = dirname(dialog.entry.path);
        await api.deleteEntry(dialog.entry.path);
        await loadDir(parent || rootPath || "");
        if (selectedPath === dialog.entry.path) setSelectedPath(null);
      }
      setDialog(null);
    } catch (err) {
      toast(`操作失败: ${String(err)}`, "error");
    }
  };

  const copyPath = async (p: string) => {
    try {
      await navigator.clipboard.writeText(p);
      toast("已复制路径");
    } catch {
      toast("复制路径失败", "error");
    }
  };

  const handleContextMenu = (e: React.MouseEvent, entry: FileEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (entry) setSelectedPath(entry.path);
    const menuW = 204;
    const menuH = 260;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    setCtxMenu({ x, y, entry });
  };

  const renderNodes = (dirPath: string, depth: number): React.ReactNode => {
    const entries = childrenMap[dirPath];
    if (!entries) return null;
    return entries.map((entry) => {
      const isOpen = entry.isDir && expanded.has(entry.path);
      const isSelected = selectedPath === entry.path;
      const isLoading = loadingDirs.has(entry.path);
      return (
        <React.Fragment key={entry.path}>
          <div
            className={`ld-tree-row${isSelected ? " selected" : ""}`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            title={entry.path}
            onClick={() => {
              setSelectedPath(entry.path);
              if (entry.isDir) {
                void toggleDir(entry.path);
              } else {
                openFile(entry.path);
              }
            }}
            onContextMenu={(e) => handleContextMenu(e, entry)}
          >
            <span className="ld-tree-chevron">
              {entry.isDir ? (
                isOpen ? (
                  <ChevronDown size={13} strokeWidth={1.6} />
                ) : (
                  <ChevronRight size={13} strokeWidth={1.6} />
                )
              ) : null}
            </span>
            <FileIcon ext={entry.ext} isDir={entry.isDir} isOpen={isOpen} size={15} />
            <span className="ld-tree-label">{entry.name}</span>
            {isLoading && <span className="ld-badge">...</span>}
          </div>
          {isOpen && renderNodes(entry.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  if (!rootPath) {
    return (
      <div className="ld-tree-empty">
        <div>尚未打开文件夹</div>
        <button className="ld-btn ld-btn-primary" onClick={onOpenFolder}>
          <FolderOpen size={14} strokeWidth={1.6} />
          打开文件夹
        </button>
      </div>
    );
  }

  return (
    <div className="ld-tree-wrap">
      <div className="ld-tree-header">
        <span className="ld-tree-root-name" title={rootPath}>
          {basename(rootPath) || rootPath}
        </span>
        <div className="ld-tree-actions">
          <button
            className="ld-btn ld-btn-icon"
            title="新建文件"
            onClick={() => openCreateDialog(getTargetParentDir(), false)}
          >
            <FilePlus size={14} strokeWidth={1.6} />
          </button>
          <button
            className="ld-btn ld-btn-icon"
            title="新建文件夹"
            onClick={() => openCreateDialog(getTargetParentDir(), true)}
          >
            <FolderPlus size={14} strokeWidth={1.6} />
          </button>
          <button className="ld-btn ld-btn-icon" title="刷新文件树" onClick={() => void refreshVisible()}>
            <RefreshCw size={13} strokeWidth={1.6} />
          </button>
          <button className="ld-btn ld-btn-icon" title="折叠全部" onClick={collapseAll}>
            <ChevronsDownUp size={14} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      <div className="ld-tree-list" onContextMenu={(e) => handleContextMenu(e, null)}>
        {renderNodes(rootPath, 0)}
      </div>

      {/* Right-click context menu */}
      {ctxMenu && (
        <div
          className="ld-ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const targetDir = ctxMenu.entry
              ? ctxMenu.entry.isDir
                ? ctxMenu.entry.path
                : dirname(ctxMenu.entry.path) || rootPath
              : rootPath;
            const targetPath = ctxMenu.entry ? ctxMenu.entry.path : rootPath;
            return (
              <>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    openCreateDialog(targetDir, false);
                  }}
                >
                  <FilePlus size={14} strokeWidth={1.6} /> 新建文件
                </button>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    openCreateDialog(targetDir, true);
                  }}
                >
                  <FolderPlus size={14} strokeWidth={1.6} /> 新建文件夹
                </button>
                {ctxMenu.entry && (
                  <>
                    <div className="ld-dropdown-sep" />
                    <button
                      className="ld-ctx-item"
                      onClick={() => {
                        const ent = ctxMenu.entry!;
                        setCtxMenu(null);
                        openRenameDialog(ent);
                      }}
                    >
                      <Pencil size={14} strokeWidth={1.6} /> 重命名
                    </button>
                    <button
                      className="ld-ctx-item danger"
                      onClick={() => {
                        const ent = ctxMenu.entry!;
                        setCtxMenu(null);
                        setDialog({ kind: "delete", entry: ent });
                      }}
                    >
                      <Trash2 size={14} strokeWidth={1.6} /> 删除
                    </button>
                  </>
                )}
                <div className="ld-dropdown-sep" />
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    void copyPath(targetPath);
                  }}
                >
                  <Copy size={14} strokeWidth={1.6} /> 复制路径
                </button>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    void api.revealInExplorer(targetPath).catch((e) => toast(String(e), "error"));
                  }}
                >
                  <FolderOpen size={14} strokeWidth={1.6} /> 在资源管理器中显示
                </button>
                <button
                  className="ld-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    openTerminal(targetDir);
                  }}
                >
                  <Terminal size={14} strokeWidth={1.6} /> 在此打开终端
                </button>
              </>
            );
          })()}
        </div>
      )}

      {/* Create / Rename / Delete Modal */}
      {dialog && (
        <div className="ld-modal-backdrop" onClick={() => setDialog(null)}>
          <div className="ld-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="ld-modal-header">
              {dialog.kind === "create"
                ? dialog.isDir
                  ? "新建文件夹"
                  : "新建文件"
                : dialog.kind === "rename"
                  ? "重命名"
                  : "确认删除"}
            </div>
            <div className="ld-modal-body">
              {dialog.kind === "delete" ? (
                <div>
                  确定要永久删除 <strong>{dialog.entry.name}</strong> 吗？此操作无法撤销。
                </div>
              ) : (
                <>
                  {dialog.kind === "create" && (
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      位置：{dialog.parentDir}
                    </div>
                  )}
                  <input
                    ref={inputRef}
                    className="ld-input"
                    value={dialogInput}
                    placeholder={dialog.kind === "create" && dialog.isDir ? "文件夹名称" : "文件名，如 main.py"}
                    onChange={(e) => setDialogInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleDialogConfirm();
                      if (e.key === "Escape") setDialog(null);
                    }}
                  />
                </>
              )}
            </div>
            <div className="ld-modal-footer">
              <button className="ld-btn ld-btn-outline" onClick={() => setDialog(null)}>
                取消
              </button>
              <button
                className={`ld-btn ${dialog.kind === "delete" ? "ld-btn-danger" : "ld-btn-primary"}`}
                onClick={() => void handleDialogConfirm()}
              >
                {dialog.kind === "delete" ? "删除" : "确定"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ── SearchSidebar Component ──────────────────────────────────────────────────
interface SearchSidebarProps {
  rootPath: string | null;
  focusTrigger: number;
}

export const SearchSidebar: React.FC<SearchSidebarProps> = ({ rootPath, focusTrigger }) => {
  const { openFile, toast } = useAppContext();
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<TextSearchMatch[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusTrigger > 0) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 30);
    }
  }, [focusTrigger]);

  const runSearch = useCallback(async () => {
    if (!rootPath || !query.trim()) {
      setResults([]);
      setHasSearched(false);
      return;
    }
    setSearching(true);
    try {
      const matches = await api.searchInFiles(rootPath, query.trim(), caseSensitive, 300);
      setResults(matches);
      setHasSearched(true);
      setCollapsed(new Set());
    } catch (err) {
      toast(`搜索失败: ${String(err)}`, "error");
    } finally {
      setSearching(false);
    }
  }, [rootPath, query, caseSensitive, toast]);

  const grouped = useMemo(() => {
    const map = new Map<string, { path: string; relPath: string; items: TextSearchMatch[] }>();
    for (const m of results) {
      const existing = map.get(m.path);
      if (existing) {
        existing.items.push(m);
      } else {
        map.set(m.path, { path: m.path, relPath: m.relPath, items: [m] });
      }
    }
    return Array.from(map.values());
  }, [results]);

  if (!rootPath) {
    return <div className="ld-tree-empty">请先打开文件夹再进行全局搜索</div>;
  }

  return (
    <div className="ld-tree-wrap">
      <div className="ld-search-box">
        <div className="ld-search-input-row">
          <input
            ref={inputRef}
            className="ld-input"
            placeholder="在文件中搜索内容..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSearch();
            }}
          />
          <button
            className={`ld-btn ld-btn-icon${caseSensitive ? " ld-btn-active" : ""}`}
            title="区分大小写"
            onClick={() => setCaseSensitive((v) => !v)}
          >
            <CaseSensitive size={15} strokeWidth={1.6} />
          </button>
          <button
            className="ld-btn ld-btn-primary ld-btn-icon"
            title="搜索"
            disabled={searching}
            onClick={() => void runSearch()}
          >
            <Search size={14} strokeWidth={1.6} />
          </button>
        </div>
        {hasSearched && (
          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
            {searching ? "正在搜索..." : `${results.length} 条结果，共 ${grouped.length} 个文件`}
          </div>
        )}
      </div>

      <div className="ld-search-results">
        {hasSearched && !searching && grouped.length === 0 && (
          <div className="ld-tree-empty">未找到匹配内容</div>
        )}
        {grouped.map((group) => {
          const isCollapsed = collapsed.has(group.path);
          return (
            <div key={group.path} className="ld-search-file-group">
              <div
                className="ld-search-file-head"
                onClick={() => {
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(group.path)) next.delete(group.path);
                    else next.add(group.path);
                    return next;
                  });
                }}
              >
                {isCollapsed ? (
                  <ChevronRight size={13} strokeWidth={1.6} />
                ) : (
                  <ChevronDown size={13} strokeWidth={1.6} />
                )}
                <FileIcon ext={getExt(group.path)} size={14} />
                <span className="ld-tree-label" title={group.relPath}>
                  {group.relPath}
                </span>
                <span className="ld-badge">{group.items.length}</span>
              </div>
              {!isCollapsed &&
                group.items.map((m, idx) => (
                  <div
                    key={`${m.line}-${idx}`}
                    className="ld-search-match-row"
                    title={m.text}
                    onClick={() => openFile(m.path, { line: m.line })}
                  >
                    <span className="ld-search-line-no">{m.line}</span>
                    <span className="ld-search-line-text">{m.text.trim()}</span>
                  </div>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
};
