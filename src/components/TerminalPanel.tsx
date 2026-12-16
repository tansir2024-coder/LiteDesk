import React, { useCallback, useEffect, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview";
import { listen } from "@tauri-apps/api/event";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import {
  ChevronDown,
  ChevronUp,
  X,
} from "lucide-react";
import { api } from "../api";
import { useAppContext } from "../context";
import type { TerminalPanelParams, ThemeMode } from "../types";

export type TermPresetId = "auto" | "dark" | "github-light" | "one-dark";

const LS_TERM_PRESET = "litedesk_term_preset";

export function loadTermPreset(): TermPresetId {
  try {
    const v = localStorage.getItem(LS_TERM_PRESET);
    if (v === "auto" || v === "dark" || v === "github-light" || v === "one-dark") return v;
  } catch {
    // ignore
  }
  return "auto";
}

export function saveTermPreset(preset: TermPresetId): void {
  try {
    localStorage.setItem(LS_TERM_PRESET, preset);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent("ld-term-preset", { detail: preset }));
}

// Aligned with VS Code Modern Light syntax palette (commands/functions in crisp amber-brown #795E26, zero washed-out yellow)
const LIGHT_XTERM_THEME: ITheme = {
  background: "#FFFFFF",
  foreground: "#24292F",
  cursor: "#005FB8",
  cursorAccent: "#FFFFFF",
  selectionBackground: "rgba(0, 95, 184, 0.20)",
  black: "#24292F",
  red: "#CF222E",
  green: "#116329",
  yellow: "#795E26",
  blue: "#0550AE",
  magenta: "#8250DF",
  cyan: "#057996",
  white: "#4A5568",
  brightBlack: "#6E7781",
  brightRed: "#A40E26",
  brightGreen: "#1A7F37",
  brightYellow: "#9A6700",
  brightBlue: "#0969DA",
  brightMagenta: "#953800",
  brightCyan: "#1B7C83",
  brightWhite: "#1F2328",
};

const GITHUB_LIGHT_XTERM_THEME: ITheme = {
  background: "#FAFBFD",
  foreground: "#1F2328",
  cursor: "#0969DA",
  cursorAccent: "#FAFBFD",
  selectionBackground: "rgba(9, 105, 218, 0.18)",
  black: "#24292F",
  red: "#CF222E",
  green: "#116329",
  yellow: "#633C01",
  blue: "#0969DA",
  magenta: "#8250DF",
  cyan: "#1B7C83",
  white: "#57606A",
  brightBlack: "#6E7781",
  brightRed: "#A40E26",
  brightGreen: "#1A7F37",
  brightYellow: "#7D4E00",
  brightBlue: "#218BFF",
  brightMagenta: "#A475F9",
  brightCyan: "#3192AA",
  brightWhite: "#24292F",
};

// Aligned with VS Code Dark Modern (functions #DCDCAA, types #4EC9B0, strings #CE9178)
const DARK_XTERM_THEME: ITheme = {
  background: "#1E1E1E",
  foreground: "#D4D4D4",
  cursor: "#AEAFAD",
  cursorAccent: "#1E1E1E",
  selectionBackground: "rgba(55, 148, 255, 0.30)",
  black: "#1E1E1E",
  red: "#F14C4C",
  green: "#4EC9B0",
  yellow: "#DCDCAA",
  blue: "#569CD6",
  magenta: "#C586C0",
  cyan: "#4FC1FF",
  white: "#D4D4D4",
  brightBlack: "#767676",
  brightRed: "#F48771",
  brightGreen: "#6A9955",
  brightYellow: "#E5C07B",
  brightBlue: "#75BEFF",
  brightMagenta: "#D670D6",
  brightCyan: "#9CDCFE",
  brightWhite: "#FFFFFF",
};

const ONE_DARK_XTERM_THEME: ITheme = {
  background: "#21252B",
  foreground: "#ABB2BF",
  cursor: "#528BFF",
  cursorAccent: "#21252B",
  selectionBackground: "rgba(82, 139, 255, 0.28)",
  black: "#282C34",
  red: "#E06C75",
  green: "#98C379",
  yellow: "#E5C07B",
  blue: "#61AFEF",
  magenta: "#C678DD",
  cyan: "#56B6C2",
  white: "#ABB2BF",
  brightBlack: "#5C6370",
  brightRed: "#E06C75",
  brightGreen: "#98C379",
  brightYellow: "#D19A66",
  brightBlue: "#61AFEF",
  brightMagenta: "#C678DD",
  brightCyan: "#56B6C2",
  brightWhite: "#FFFFFF",
};

function getXtermTheme(mode: ThemeMode, preset: TermPresetId): ITheme {
  if (preset === "dark") return DARK_XTERM_THEME;
  if (preset === "github-light") return GITHUB_LIGHT_XTERM_THEME;
  if (preset === "one-dark") return ONE_DARK_XTERM_THEME;
  return mode === "dark" ? DARK_XTERM_THEME : LIGHT_XTERM_THEME;
}

export const TerminalPanel: React.FC<IDockviewPanelProps<TerminalPanelParams>> = ({ api: panelApi, params }) => {
  const {
    theme,
    editorFontSize,
    selectedPython,
    setStatusInfo,
    toast,
  } = useAppContext();
  const [searchOpen, setSearchOpen] = useState(false);
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;
  const [searchQuery, setSearchQuery] = useState("");
  const [restartSeq, setRestartSeq] = useState(0);
  const [termPreset, setTermPreset] = useState<TermPresetId>(() => loadTermPreset());

  const mountRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const termIdRef = useRef<string | null>(null);
  const pythonPathRef = useRef<string | null>(selectedPython?.path ?? null);
  pythonPathRef.current = selectedPython?.path ?? null;

  const cwd = params.cwd || ".";

  const fitAndResize = useCallback(() => {
    const fit = fitRef.current;
    const term = termRef.current;
    if (!fit || !term) return;
    try {
      fit.fit();
      if (termIdRef.current && term.cols > 0 && term.rows > 0) {
        void api.ptyResize(termIdRef.current, term.cols, term.rows);
      }
    } catch {
      // Container might be hidden during tab switch
    }
  }, []);

  // Mount xterm + spawn ConPTY
  useEffect(() => {
    if (!mountRef.current) return;
    let disposed = false;

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", "Consolas", "Noto Sans SC", "Microsoft YaHei UI", monospace',
      fontSize: Math.max(10, editorFontSize - 1),
      lineHeight: 1.0,
      customGlyphs: true,
      scrollback: 5000,
      theme: getXtermTheme(theme, termPreset),
    });
    const fit = new FitAddon();
    const searchAddon = new SearchAddon();
    const linksAddon = new WebLinksAddon();

    term.loadAddon(fit);
    term.loadAddon(searchAddon);
    term.loadAddon(linksAddon);
    term.open(mountRef.current);

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = searchAddon;

    // Intercept Ctrl+F for inline search, and pass global app shortcuts through without leaking control chars
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === "keydown" && (ev.ctrlKey || ev.metaKey)) {
        const k = ev.key.toLowerCase();
        if (k === "f" && !ev.shiftKey) {
          setSearchOpen(true);
          setTimeout(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          }, 20);
          return false;
        }
        if (
          (k === "p" && !ev.shiftKey) ||
          (k === "b" && !ev.shiftKey) ||
          (k === "f" && ev.shiftKey) ||
          ev.key === "\\" ||
          ev.code === "Backquote"
        ) {
          return false;
        }
      }
      return true;
    });

    const dataDisposable = term.onData((data) => {
      if (termIdRef.current) {
        void api.ptyWrite(termIdRef.current, data);
      }
    });

    // Sync terminal title set by CLI agents (Claude Code / Antigravity / Codex / PowerShell via ANSI OSC 0/2)
    const applyTerminalTitle = (rawTitle: string) => {
      if (disposed) return;
      let t = rawTitle.replace(/\s+/g, " ").trim();
      if (!t) return;
      // Strip generic Windows PowerShell executable prefix if an agent/subcommand follows it
      t = t.replace(/^(?:Administrator:\s*)?(?:[A-Za-z]:\\.*?\\)?(?:powershell|pwsh|cmd)(?:\.exe)?\s*[-–—:]\s*/i, "").trim();
      const lower = t.toLowerCase();
      if (
        !t ||
        lower.endsWith("powershell.exe") ||
        lower.endsWith("pwsh.exe") ||
        lower.endsWith("cmd.exe") ||
        lower === "windows powershell" ||
        lower === "administrator: windows powershell"
      ) {
        return;
      }
      const shortTitle = t.length > 36 ? t.slice(0, 35) + "…" : t;
      panelApi.setTitle(shortTitle);
    };
    const titleDisposable = term.onTitleChange(applyTerminalTitle);
    const osc0Disposable = term.parser.registerOscHandler(0, (data) => {
      applyTerminalTitle(data);
      return false;
    });
    const osc2Disposable = term.parser.registerOscHandler(2, (data) => {
      applyTerminalTitle(data);
      return false;
    });

    // ResizeObserver debounced 50ms
    let resizeTimer: number | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!disposed) fitAndResize();
      }, 50);
    });
    ro.observe(mountRef.current);

    let unlistenOut: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;

    const startPty = async () => {
      // Wait one layout frame so Dockview has settled panel dimensions before measuring cols/rows
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (disposed) return;
      try {
        fit.fit();
      } catch {
        // fallback cols/rows
      }
      const cols = Math.max(20, term.cols || 80);
      const rows = Math.max(8, term.rows || 24);

      const pendingOutputs: Array<{ id: string; data: string }> = [];
      const pendingExits = new Set<string>();

      try {
        const unOut = await listen<{ id: string; data: string }>("pty-output", (ev) => {
          if (termIdRef.current === null) {
            pendingOutputs.push(ev.payload);
          } else if (ev.payload.id === termIdRef.current) {
            term.write(ev.payload.data);
          }
        });
        const unExit = await listen<{ id: string }>("pty-exit", (ev) => {
          if (termIdRef.current === null) {
            pendingExits.add(ev.payload.id);
          } else if (ev.payload.id === termIdRef.current) {
            term.writeln("\r\n\x1b[90m[终端进程已退出]\x1b[0m");
          }
        });

        if (disposed) {
          unOut();
          unExit();
          return;
        }
        unlistenOut = unOut;
        unlistenExit = unExit;

        const id = await api.ptySpawn(cwd, cols, rows, pythonPathRef.current);
        if (disposed) {
          void api.ptyKill(id);
          return;
        }
        termIdRef.current = id;
        for (const item of pendingOutputs) {
          if (item.id === id) term.write(item.data);
        }
        pendingOutputs.length = 0;
        if (pendingExits.has(id)) {
          term.writeln("\r\n\x1b[90m[终端进程已退出]\x1b[0m");
        }
        pendingExits.clear();
        setTimeout(() => {
          if (!disposed) {
            fitAndResize();
            term.focus();
          }
        }, 80);
      } catch (err) {
        if (!disposed) {
          term.writeln(`\x1b[31m启动终端失败: ${String(err)}\x1b[0m`);
          toast(`启动终端失败: ${String(err)}`, "error");
        }
      }
    };

    void startPty();

    return () => {
      disposed = true;
      if (resizeTimer) window.clearTimeout(resizeTimer);
      ro.disconnect();
      dataDisposable.dispose();
      titleDisposable.dispose();
      osc0Disposable.dispose();
      osc2Disposable.dispose();
      unlistenOut?.();
      unlistenExit?.();
      if (termIdRef.current) {
        const killId = termIdRef.current;
        termIdRef.current = null;
        void api.ptyKill(killId);
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, restartSeq]);

  // Listen for terminal color preset changes across all terminal panels
  useEffect(() => {
    const onPreset = (e: Event) => {
      const p = (e as CustomEvent<TermPresetId>).detail;
      if (p) setTermPreset(p);
    };
    window.addEventListener("ld-term-preset", onPreset);
    return () => window.removeEventListener("ld-term-preset", onPreset);
  }, []);

  // Sync light/dark theme & color preset live without killing shell
  useEffect(() => {
    if (termRef.current) {
      const nextTheme = getXtermTheme(theme, termPreset);
      termRef.current.options.theme = nextTheme;
      if (mountRef.current) {
        mountRef.current.style.background = nextTheme.background ?? "";
      }
    }
  }, [theme, termPreset]);

  // Sync font size live on Ctrl+Wheel / Ctrl+0
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.fontSize = Math.max(10, editorFontSize - 1);
      fitAndResize();
    }
  }, [editorFontSize, fitAndResize]);

  // Refit & focus when Dockview activates this terminal panel
  useEffect(() => {
    const updateStatus = () => {
      setStatusInfo({ language: "PowerShell", encoding: "UTF-8" });
      setTimeout(() => {
        fitAndResize();
        if (!searchOpenRef.current && document.activeElement !== searchInputRef.current) {
          termRef.current?.focus();
        }
      }, 30);
    };
    if (panelApi.isActive) updateStatus();
    const d = panelApi.onDidActiveChange((ev) => {
      if (ev.isActive) updateStatus();
    });
    return () => d.dispose();
  }, [panelApi, fitAndResize, setStatusInfo]);

  // Handle actions dispatched from Terminal Tab right-click context menu
  useEffect(() => {
    const onTermAction = (e: Event) => {
      const detail = (e as CustomEvent<{ panelId: string; action: string }>).detail;
      if (!detail || detail.panelId !== panelApi.id) return;
      if (detail.action === "search") {
        setSearchOpen(true);
        setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 20);
      } else if (detail.action === "clear") {
        termRef.current?.clear();
      } else if (detail.action === "restart") {
        setRestartSeq((s) => s + 1);
      }
    };
    window.addEventListener("ld-term-action", onTermAction);
    return () => window.removeEventListener("ld-term-action", onTermAction);
  }, [panelApi.id]);

  const handleSearchNext = () => {
    if (searchQuery) searchRef.current?.findNext(searchQuery);
  };

  const handleSearchPrev = () => {
    if (searchQuery) searchRef.current?.findPrevious(searchQuery);
  };

  return (
    <div className="ld-panel">
      <div className="ld-term-body">
        <div className="ld-term-wrap">
          {searchOpen && (
            <div className="ld-term-floating-search">
              <input
                ref={searchInputRef}
                className="ld-input"
                style={{ height: 24, width: 180, fontSize: 12 }}
                placeholder="查找终端输出..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (e.target.value) searchRef.current?.findNext(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (e.shiftKey) handleSearchPrev();
                    else handleSearchNext();
                  } else if (e.key === "Escape") {
                    setSearchOpen(false);
                    termRef.current?.focus();
                  }
                }}
              />
              <button className="ld-btn ld-btn-icon" title="上一个 (Shift+Enter)" onClick={handleSearchPrev}>
                <ChevronUp size={13} strokeWidth={1.6} />
              </button>
              <button className="ld-btn ld-btn-icon" title="下一个 (Enter)" onClick={handleSearchNext}>
                <ChevronDown size={13} strokeWidth={1.6} />
              </button>
              <button
                className="ld-btn ld-btn-icon"
                title="关闭查找 (Esc)"
                onClick={() => {
                  setSearchOpen(false);
                  termRef.current?.focus();
                }}
              >
                <X size={13} strokeWidth={1.6} />
              </button>
            </div>
          )}
          <div ref={mountRef} className="ld-term-mount" />
        </div>
      </div>
    </div>
  );
};
