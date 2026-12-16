import React, { createContext, useContext } from "react";
import type { EditorStatusInfo, OpenFileOptions, PythonEnv, ThemeMode } from "./types";

export interface TerminalSummary {
  id: string;
  title: string;
  isActive: boolean;
}

export interface AppContextValue {
  theme: ThemeMode;
  editorFontSize: number;
  workspaceRoot: string | null;
  pythonEnvs: PythonEnv[];
  selectedPython: PythonEnv | null;
  dirtyPanels: Record<string, boolean>;
  terminals: TerminalSummary[];
  setPanelDirty: (panelId: string, dirty: boolean) => void;
  setStatusInfo: (info: EditorStatusInfo) => void;
  openFile: (path: string, opts?: OpenFileOptions) => void;
  openTerminal: (cwd?: string, splitRight?: boolean) => void;
  focusPanel: (panelId: string) => void;
  renamePanel: (panelId: string, newTitle: string) => void;
  closePanel: (panelId: string) => void;
  openCompanionPdf: (texPath: string) => Promise<void>;
  onTabContextMenu: (e: React.MouseEvent, panelId: string) => void;
  refreshTree: () => void;
  toast: (message: string, tone?: "info" | "error") => void;
  openWordsRef: React.MutableRefObject<Map<string, string[]>>;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useAppContext must be used within AppContext.Provider");
  return ctx;
}
