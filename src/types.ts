export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number; // unix ms
  ext: string;      // lowercase without dot, e.g. "py", "pdf", ""
}

export interface TextFileResult {
  content: string;
  size: number;
  modified: number;
  truncated: boolean;
  isBinary: boolean;
}

export interface SearchFileMatch {
  name: string;
  path: string;
  relPath: string;
  ext: string;
}

export interface TextSearchMatch {
  path: string;
  relPath: string;
  line: number;
  text: string;
}

export interface PythonEnv {
  label: string;
  path: string;
  version: string;
  kind: "venv" | "conda" | "system" | "custom";
}

export interface NbOutput {
  outputType: "stream" | "display_data" | "execute_result" | "error";
  name?: string;
  text?: string;
  data?: Record<string, string>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface NbExecResult {
  executionCount: number;
  outputs: NbOutput[];
}

export type FileKind =
  | "notebook"
  | "pdf"
  | "image"
  | "video"
  | "audio"
  | "docx"
  | "sheet"
  | "pptx"
  | "archive"
  | "binary"
  | "text";

export type ThemeMode = "light" | "dark";

export interface EditorStatusInfo {
  line?: number;
  col?: number;
  chars?: number;
  words?: number;
  language?: string;
  encoding?: string;
}

export interface FilePanelParams {
  path: string;
  ext: string;
  kind: FileKind;
  initialLine?: number;
  version?: number;
}

export interface TerminalPanelParams {
  cwd: string;
  title?: string;
}

export interface OpenFileOptions {
  splitRight?: boolean;
  line?: number;
  forceReload?: boolean;
}
